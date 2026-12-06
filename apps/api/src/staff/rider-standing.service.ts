import { sql } from 'drizzle-orm';

import {
  countingFailedRemoval,
  staleDecisionOf,
  type StaleRefusal,
} from '../platform/auth/identity-administration/identity-administration-metrics.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { SessionStore } from '../platform/auth/ports/session-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { RIDER_DEVICE_KIND } from '../platform/auth/rider/rider-vocabulary.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { readRiderDetail } from './rider-detail.js';
import { lockRider, requireRiderVersion, type LockedRider } from './rider-locked-identity.js';
import type { RiderAnswer } from './rider-onboarding.service.js';
import { checkedNote } from './staff-note.js';
import { isSuspensionGrounds } from './suspension-grounds.js';

/** What `setRiderAvailability` takes (`RiderAvailabilityChange`): a status among the three availability statuses and an optional note. */
export interface RiderAvailabilityRequest {
  readonly status: string;
  readonly note?: string;
}

/** What `suspendRider` takes (`RiderSuspension`): one of the four grounds and a reason. */
export interface RiderSuspensionRequest {
  readonly grounds: string;
  readonly reason: string;
}

/** What `reactivateRider` and `offboardRider` take (`RiderReactivation`, `RiderOffboarding`): a reason and nothing else. */
export interface RiderReasonRequest {
  readonly reason: string;
}

export interface RiderStandingOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'requireLiveSession'>;
  readonly audit: AuditWriter;
  /** Ends the live sessions of the rider in the transaction of the act that moves it out of `ACTIVE` (D-09-05). */
  readonly sessions: Pick<SessionStore, 'terminate'>;
  /**
   * Counts the decisions refused as stale and the acts that end a rider's access and failed (`identity_decision_conflicts_total`, `identity_access_removals_failed_total`, S9.33); an application composed with no registry counts
   * nothing.
   */
  readonly metrics?: Metrics;
}

/** The three statuses a rider moves among by `setRiderAvailability`, and the statuses a suspension and an offboarding start from (state-machines.md section 27). */
const AVAILABILITY = ['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'] as const;
const isAvailability = (status: string): boolean =>
  (AVAILABILITY as readonly string[]).includes(status);

const violation = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

/** The words of the termination of a session, as the audit snapshots them: what ended it, in the officer's terms. */
const SESSION_ENDED: Readonly<Record<string, string>> = {
  ADMIN_REVOKED: 'The rider was made unavailable',
  SUSPENDED: 'The rider was suspended',
  OFFBOARDED: 'The rider was offboarded',
};

/**
 * The four acts of a rider's standing (SLICE-009, Milestone B, S9.15 to S9.17; `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider`; state-machines.md section 27; rider-administration.md; the Product Owner's decisions of 4 December
 * 2026, D-09-03 and D-09-05 to D-09-07; migrations 0160 to 0162 state the mechanism). Each runs through `OperationRunner.mutate` in the caller's own staff context under the key of the act (the shared policy locks first, the session judged again under
 * them), **under the rider's lock** (`melarc.rider_locked_facts`, the identity lock the sign-in and the device acts take, so that every writer of the rider is put in an order against it) and **on the version the caller read** (`If-Match`).
 *
 * - **The order of refusal is the contract's** (permission-enforcement.md section 5.1): the guard has answered the key and the rider's scope (`HUB_SCOPE_VIOLATION`, `NOT_FOUND`) and the schema before this runs. Here, before the transaction, the body (a
 *   ground outside the four is `VALIDATION_FAILED`, a blank reason `REASON_REQUIRED`: **both before the record is read**); then, under the lock, the version and the state (`STATE_CONFLICT`: a stale or missing version, a status the act does not
 *   start from, and for the availability a status the rider already holds), and nothing is written for a refusal.
 * - **Every move out of `ACTIVE` ends the rider's sessions in the same transaction** (D-09-05), with the reason of the act (`ADMIN_REVOKED`, `SUSPENDED`, `OFFBOARDED`); **none is restored** on the way back, and the lift issues none. A sign-in racing the act is
 *   ordered by the rider's lock: it either commits first and the act ends its session, or the act commits first and the sign-in finds a status that refuses it.
 * - **Goods in hand refuse nothing** (D-09-06): a rider with a run in progress is made unavailable, suspended or offboarded like any other. The answer and the event carry the fact (`standing.holds_run_in_progress`), and **custody moves only by the existing
 *   run custody handover**, which Ops opens: no act here opens it, assigns a replacement or tells anyone. A tripwire (`rider-standing-adds-no-refusal.test.ts`) fails if a source of the pickup, fleet or hub domains reads a rider's standing to refuse a
 *   record of goods Melarc holds.
 * - **A suspension keeps the handset and the PIN** (a reactivation lets the rider sign in again on the same device); **an offboarding ends the binding**: the `ACTIVE` device is `REVOKED` and a pending enrolment grant `SUPERSEDED` in the same transaction,
 *   and nothing is deleted. The reason of each act is free text and lives on its audit event alone (D-09-04).
 * - **What the acts count** (S9.33; OBSERVABILITY_AND_RECOVERY.md section 4.3f): **every `STATE_CONFLICT` the acts raise is a stale decision** (the version, or the state the act needs, is no longer what the officer read) and is counted under the act
 *   (`identity_decision_conflicts_total`), because the refusal is made through `staleDecisionOf` and no other way; and **an act that ends the rider's access and fails operationally** (the availability to any status but `ACTIVE`, a suspension, an
 *   offboarding: an error that is not a refusal, so that the transaction rolled back and the rider keeps the access it was to lose) is counted once and rethrown unchanged (`identity_access_removals_failed_total`). A reactivation ends nothing and counts no such failure.
 */
export class RiderStanding {
  readonly #options: RiderStandingOptions;

  constructor(options: RiderStandingOptions) {
    this.#options = options;
  }

  async setAvailability(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: RiderAvailabilityRequest,
  ): Promise<RiderAnswer> {
    if (!isAvailability(body.status)) throw violation('/status', 'enum');
    const note = checkedNote(body.note);
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'RIDER_AVAILABILITY');

    // A move out of `ACTIVE` ends access, and its failure is counted; the move back to `ACTIVE` ends nothing.
    return countingFailedRemoval(metrics, 'RIDER_AVAILABILITY', body.status !== 'ACTIVE', () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
        const from = locked.facts.status;
        if (!isAvailability(from)) {
          throw stale(
            'The availability of a rider changes only while it is active, inactive or temporarily unavailable',
          );
        }
        if (from === body.status) throw stale('The rider is already in that status');

        await this.#move(handle, id, from, body.status, null, stale);
        // A move out of `ACTIVE` ends the session in the same transaction (D-09-05); a move back restores none, and a move between the two unavailable statuses has none to end.
        const ended =
          from === 'ACTIVE' ? await this.#endSessions(handle, locked, 'ADMIN_REVOKED') : [];

        const after = await readRiderDetail(handle, authorized, id);
        await audit.write(handle, {
          code: 'staff.rider.availability_set',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'RiderIdentity', id },
          responsibleHubId: locked.row.primary_hub_id,
          previousState: from,
          resultingState: body.status,
          ...(note === undefined ? {} : { note }),
          beforeAfter: { status: { before: from, after: body.status } },
          relatedIds: { ended_session_ids: ended },
          detail: { holds_run_in_progress: after.detail.standing.holds_run_in_progress },
        });
        return { detail: after.detail, etag: after.etag };
      }),
    );
  }

  async suspend(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: RiderSuspensionRequest,
  ): Promise<RiderAnswer> {
    if (!isSuspensionGrounds(body.grounds)) throw violation('/grounds', 'enum');
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A suspension needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'RIDER_SUSPENSION');

    return countingFailedRemoval(metrics, 'RIDER_SUSPENSION', true, () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
        const from = locked.facts.status;
        if (!isAvailability(from)) {
          throw stale(
            'Only a rider that is active, inactive or temporarily unavailable is suspended',
          );
        }

        await this.#move(handle, id, from, 'SUSPENDED', body.grounds, stale);
        const ended = await this.#endSessions(handle, locked, 'SUSPENDED');

        const after = await readRiderDetail(handle, authorized, id);
        await audit.write(handle, {
          code: 'staff.rider.suspended',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'RiderIdentity', id },
          responsibleHubId: locked.row.primary_hub_id,
          previousState: from,
          resultingState: 'SUSPENDED',
          note: reason,
          beforeAfter: {
            status: { before: from, after: 'SUSPENDED' },
            suspension_grounds: { before: null, after: body.grounds },
          },
          relatedIds: { ended_session_ids: ended },
          // The grounds are the category an auditor filters on; whether the rider held a run is a fact the act refused nothing for.
          detail: {
            grounds: body.grounds,
            holds_run_in_progress: after.detail.standing.holds_run_in_progress,
          },
        });
        return { detail: after.detail, etag: after.etag };
      }),
    );
  }

  async reactivate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: RiderReasonRequest,
  ): Promise<RiderAnswer> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Lifting a suspension needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'RIDER_REACTIVATION');

    return runner.mutate(authorized, correlationId, async (handle) => {
      const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
      if (locked.facts.status !== 'SUSPENDED') {
        throw stale('Only a rider that is suspended is reactivated');
      }
      const lifted = locked.row.suspension_grounds;

      // The grounds leave the record (the event of the suspension keeps them). No session is restored and none is issued: the rider signs in afresh on its bound handset.
      await this.#move(handle, id, 'SUSPENDED', 'ACTIVE', null, stale);

      const after = await readRiderDetail(handle, authorized, id);
      await audit.write(handle, {
        code: 'staff.rider.reactivated',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'RiderIdentity', id },
        responsibleHubId: locked.row.primary_hub_id,
        previousState: 'SUSPENDED',
        resultingState: 'ACTIVE',
        note: reason,
        beforeAfter: {
          status: { before: 'SUSPENDED', after: 'ACTIVE' },
          suspension_grounds: { before: lifted, after: null },
        },
        detail: { holds_run_in_progress: after.detail.standing.holds_run_in_progress },
      });
      return { detail: after.detail, etag: after.etag };
    });
  }

  async offboard(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: RiderReasonRequest,
  ): Promise<RiderAnswer> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'An offboarding needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'RIDER_OFFBOARDING');

    return countingFailedRemoval(metrics, 'RIDER_OFFBOARDING', true, () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
        const from = locked.facts.status;
        if (!isAvailability(from) && from !== 'SUSPENDED') {
          throw stale(
            'Only a rider that has been approved and is not yet offboarded is offboarded',
          );
        }

        // Access ends immediately and for good, in this transaction: the status, the sessions, the handset and any enrolment still waiting for it. Nothing is deleted (30.10).
        await this.#move(handle, id, from, 'OFFBOARDED', null, stale);
        const ended = await this.#endSessions(handle, locked, 'OFFBOARDED');
        const revoked = await this.#revokeDevice(handle, locked);
        const superseded = await this.#supersedeGrants(handle, locked);

        const after = await readRiderDetail(handle, authorized, id);
        if (revoked !== undefined) {
          await audit.write(handle, {
            code: 'auth.device.revoked',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'RegisteredDevice', id: revoked },
            responsibleHubId: locked.row.primary_hub_id,
            previousState: 'ACTIVE',
            resultingState: 'REVOKED',
            beforeAfter: { status: { before: 'ACTIVE', after: 'REVOKED' } },
            note: reason,
            relatedIds: { principal_id: id, ended_session_ids: ended },
            detail: { device_kind: RIDER_DEVICE_KIND, cause: 'OFFBOARDED' },
          });
        }
        for (const grant of superseded) {
          await audit.write(handle, {
            code: 'auth.setup_grant.superseded',
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'SetupGrant', id: grant.id },
            responsibleHubId: locked.row.primary_hub_id,
            previousState: 'PENDING',
            resultingState: 'SUPERSEDED',
            relatedIds: { principal_id: id },
            detail: { purpose: grant.purpose, principal_type: 'RIDER', cause: 'OFFBOARDED' },
          });
        }
        await audit.write(handle, {
          code: 'staff.rider.offboarded',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'RiderIdentity', id },
          responsibleHubId: locked.row.primary_hub_id,
          previousState: from,
          resultingState: 'OFFBOARDED',
          note: reason,
          beforeAfter: {
            status: { before: from, after: 'OFFBOARDED' },
            ...(from === 'SUSPENDED'
              ? { suspension_grounds: { before: locked.row.suspension_grounds, after: null } }
              : {}),
          },
          relatedIds: {
            ended_session_ids: ended,
            revoked_device_id: revoked ?? null,
            superseded_grant_ids: superseded.map((grant) => grant.id),
          },
          detail: { holds_run_in_progress: after.detail.standing.holds_run_in_progress },
        });
        return { detail: after.detail, etag: after.etag };
      }),
    );
  }

  /**
   * The rider locked in the caller's scope, **the acting officer's own session judged again under that lock** and the version compared under it: a rider that is not shown is `NOT_FOUND`, an officer whose session ended while the act waited for the row (another officer's suspension or
   * offboarding of them commits first, and ends it in its own transaction) is `SESSION_INVALID` and nothing is read of the rider or written, a stale or missing version `STATE_CONFLICT` (counted, as every stale decision of the act is). The same order as a staff member's standing (`StaffStanding`).
   */
  async #lockedOn(
    authorized: AuthorizedRequest,
    handle: TransactionHandle,
    id: string,
    ifMatch: string | undefined,
    stale: StaleRefusal,
  ): Promise<LockedRider> {
    const locked = await lockRider(handle, id);
    await this.#options.runner.requireLiveSession(authorized, handle);
    requireRiderVersion(ifMatch, locked.etag, stale);
    return locked;
  }

  /** The move itself, written only from the status the act read under the lock (a row that is no longer there is a conflict, never a silent no-op). */
  async #move(
    handle: TransactionHandle,
    id: string,
    from: string,
    to: string,
    grounds: string | null,
    stale: StaleRefusal,
  ): Promise<void> {
    const moved = await transactionOf(handle).execute(sql`
      update rider_identity set status = ${to}, suspension_grounds = ${grounds}
       where id = ${id}::uuid and status = ${from}`);
    if (moved.rowCount !== 1) throw stale('The rider is no longer in the status the act read');
  }

  /** Ends every live session of the rider with the reason of the act and records each (the sessions are the rider's own, ended in the rider's lock). */
  async #endSessions(
    handle: TransactionHandle,
    locked: LockedRider,
    reason: 'ADMIN_REVOKED' | 'SUSPENDED' | 'OFFBOARDED',
  ): Promise<readonly string[]> {
    const { sessions, audit } = this.#options;
    const ended = await sessions.terminate(
      handle,
      { by: 'principal', principalType: 'RIDER', principalId: locked.row.id },
      reason,
    );
    for (const sessionId of ended) {
      await audit.write(handle, {
        code: 'auth.session.terminated',
        enhanced: false,
        enhancedBasis: 'ROUTINE_TERMINATION',
        outcome: 'SUCCEEDED',
        object: { type: 'Session', id: sessionId },
        responsibleHubId: locked.row.primary_hub_id,
        reason: { code: reason, label: SESSION_ENDED[reason] ?? reason },
        relatedIds: { principal_id: locked.row.id },
      });
    }
    return ended;
  }

  /** The `ACTIVE` device of the rider ends `REVOKED` (the database holds that there is at most one, and that only the offboarding may end it so); the answer is its identifier, or none when the rider was never bound. */
  async #revokeDevice(handle: TransactionHandle, locked: LockedRider): Promise<string | undefined> {
    const deviceId = locked.facts.active_device_id;
    if (deviceId === null) return undefined;
    const ended = await transactionOf(handle).execute(sql`
      update registered_device set status = 'REVOKED', ended_at = clock_timestamp()
       where id = ${deviceId}::uuid and principal_type = 'RIDER' and rider_identity_id = ${locked.row.id}::uuid and status = 'ACTIVE'
   returning id`);
    if (ended.rows.length !== 1) {
      throw new Error('A rider’s active device could not be revoked under the rider’s lock');
    }
    return deviceId;
  }

  /** Every pending enrolment or re-registration grant of the rider ends `SUPERSEDED`: the code a pending grant stands for is never usable once the rider is offboarded (the database erases its sealed replay in the same statement). */
  async #supersedeGrants(
    handle: TransactionHandle,
    locked: LockedRider,
  ): Promise<readonly { readonly id: string; readonly purpose: string }[]> {
    const ended = await transactionOf(handle).execute(sql`
      update setup_grant set state = 'SUPERSEDED'
       where principal_type = 'RIDER' and principal_id = ${locked.row.id}::uuid and state = 'PENDING'
   returning id, purpose`);
    return ended.rows as unknown as { id: string; purpose: string }[];
  }
}
