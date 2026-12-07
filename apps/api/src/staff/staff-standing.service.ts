import { sql } from 'drizzle-orm';

import {
  countingFailedRemoval,
  countSuccessorRefusal,
  staleDecisionOf,
  type StaleRefusal,
} from '../platform/auth/identity-administration/identity-administration-metrics.js';
import {
  writesInBatches,
  type AuditEventInput,
  type AuditWriter,
} from '../platform/auth/ports/audit-writer.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { SessionStore } from '../platform/auth/ports/session-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { TrustedBrowserStore } from '../platform/auth/trusted-browsers/trusted-browser-store.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import type { StaffIdentityAnswer } from './staff-identity-administration.service.js';
import { lockStaffIdentity, requireVersion, type LockedIdentity } from './staff-locked-identity.js';
import { checkedNote } from './staff-note.js';
import { isSuspensionGrounds } from './suspension-grounds.js';

/** What `suspendStaffIdentity` takes (`StaffIdentitySuspension`): one of the four grounds and a reason. */
export interface StaffSuspensionRequest {
  readonly grounds: string;
  readonly reason: string;
}

/** What `reactivateStaffIdentity` and `offboardStaffIdentity` take (`StaffIdentityReactivation`, `StaffIdentityOffboarding`): a reason and nothing else. */
export interface StaffReasonRequest {
  readonly reason: string;
}

export interface StaffStandingOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'requireLiveSession' | 'requireTargetTier'>;
  readonly audit: AuditWriter;
  /** Ends the live sessions of the person in the transaction of the act that suspends or offboards them (`SUSPENDED`, `OFFBOARDED`). */
  readonly sessions: Pick<SessionStore, 'terminate'>;
  /** Removes the person's valid trusted browsers in that transaction (the causes `SUSPENDED` and `OFFBOARDED`, state-machines.md section 23). */
  readonly browsers: Pick<TrustedBrowserStore, 'revokeAll'>;
  /**
   * Counts the decisions refused as stale, the retirements of a bootstrap administrator refused for want of successors and the acts that end a person's access and failed (`identity_decision_conflicts_total`,
   * `staff_offboarding_refused_total`, `identity_access_removals_failed_total`, S9.33); an application composed with no registry counts nothing.
   */
  readonly metrics?: Metrics;
}

/** What `melarc.staff_standing_facts` (migration 0164) answers for the identity the act has locked. */
interface StandingFacts {
  readonly target_is_platform_admin: boolean;
  readonly other_active_platform_admins: number;
  readonly target_is_bootstrap: boolean;
  readonly approved_successors: number;
  readonly credentialed_successors: number;
  readonly factored_successors: number;
  readonly ready_successors: number;
  readonly signed_in_successors: number;
}

/** What `melarc.end_staff_outstanding_credentials` (migration 0164) answers: what the offboarding ended, by identifier. */
interface EndedCredentials {
  readonly setup_grants: readonly {
    readonly id: string;
    readonly purpose: string;
    readonly state: string;
  }[];
  readonly recovery_requests: readonly { readonly id: string; readonly state: string }[];
  readonly delivery_jobs: readonly string[] | string;
}

/** The successors a bootstrap administrator's retirement needs (MIGRATION_AND_SEEDING.md section 3.4): two, and the condition is not multiplied by the number of bootstrap identities retired. */
const REQUIRED_SUCCESSORS = 2;

/**
 * The five conditions of a successor, in the order they are answered and named (MIGRATION_AND_SEEDING.md section 3.4; state-machines.md section 13.3): the refusal names the first that **fewer than two** candidates meet, and each count is the number of
 * candidates that meet it **and every condition before it**.
 */
const SUCCESSOR_CONDITIONS = [
  [
    'approved_successors',
    'bootstrap_successor_not_approved',
    'created through the normal approval process and approved',
  ],
  [
    'credentialed_successors',
    'bootstrap_successor_no_credential',
    'holding a permanent credential',
  ],
  [
    'factored_successors',
    'bootstrap_successor_no_active_factor',
    'holding an active second factor',
  ],
  ['ready_successors', 'bootstrap_successor_not_ready', 'active and able to sign in'],
  [
    'signed_in_successors',
    'bootstrap_successor_no_sign_in',
    'who have signed in through the second factor',
  ],
] as const satisfies readonly (readonly [keyof StandingFacts, string, string])[];

const violation = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

/**
 * A refusal by a **rule of the act**: `STATE_CONFLICT` with the rule it names (`details.rule`: an act on oneself, the last active Platform Admin, a bootstrap administrator's missing successors). It is the platform's rule working and is **never a
 * stale decision**: it is not counted by `identity_decision_conflicts_total`. A refusal because the record is no longer as the officer read it is made through `staleDecisionOf` and no other way, so that the refusal and its count are one.
 */
const ruleRefusal = (message: string, rule: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message, { rule });

/** The words of the termination of a session, as the audit snapshots them: what ended it, in the officer's terms. */
const SESSION_ENDED: Readonly<Record<string, string>> = {
  SUSPENDED: 'The person was suspended',
  OFFBOARDED: 'The person was offboarded',
};

/** A `uuid[]` as the driver returns it: an array, or the text form of one. */
const uuidList = (value: readonly string[] | string): readonly string[] =>
  typeof value === 'string'
    ? value
        .replace(/^\{|\}$/g, '')
        .split(',')
        .filter((each) => each !== '')
    : value;

/**
 * The three acts of a staff member's standing (SLICE-009, Milestone C, S9.22 and S9.23; `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`; state-machines.md section 13.3 and 23; staff-administration.md; the Product Owner's decisions of 4 December
 * 2026, D-09-03, D-09-07 and D-09-08; migrations 0163 and 0164 state the mechanism). Each runs through `OperationRunner.mutate` in the caller's own staff context under the key of the act (the shared policy locks first, the session judged again under them), **under the
 * identity's lock** (`melarc.staff_locked_facts`, the identity lock a sign-in and a recovery take, so that every writer of the person is put in an order against it) and **on the version the caller read** (`If-Match`).
 *
 * - **The order of refusal is the contract's** (permission-enforcement.md section 5.1): the guard has answered the key, the tier the target's bundle needs (`INSUFFICIENT_AUTHORITY`), the person's scope (`HUB_SCOPE_VIOLATION`, `NOT_FOUND`) and the schema before this
 *   runs. Here, before the transaction, the body (a ground outside the four is `VALIDATION_FAILED`, a blank reason `REASON_REQUIRED`: **both before the record is read**); then, in the transaction, the lock on the set of administrators (a suspension and an offboarding
 *   alone), the identity's lock, the tier again, the version and the state (`STATE_CONFLICT`), the two refusals of the platform (**an act on oneself**, **the last active Platform Admin**, `STATE_CONFLICT` with a rule that names them) and, for a bootstrap administrator's
 *   offboarding, **the succession**. Nothing is written for a refusal.
 * - **The order of the locks is the set, then the identity** for every act that can reduce the set of active administrators, so that two administrators who act on each other at once are decided one way (the loser finds the winner's status and is refused with the
 *   second rule), and no other writer takes the lock on the set.
 * - **A suspension and an offboarding end the person's sessions and trusted browsers in the same transaction** (`SUSPENDED`, `OFFBOARDED`; the browsers with the same cause), and an offboarding also **supersedes every pending setup grant and recovery request and cancels every message
 *   that carries one, with its payload erased**: a link already in a message arrives dead. A sign-in or a completion of recovery racing the act is ordered by the identity's lock. **A reactivation ends and restores nothing.** The credential and the factor are never touched, and
 *   nothing is deleted.
 * - **The grounds and the reason live on the audit event, not on the record** (`StaffIdentity` gains no field). No message is sent to the person by any act here.
 * - **What the acts count** (S9.33; OBSERVABILITY_AND_RECOVERY.md section 4.3f): **every `STATE_CONFLICT` without a rule is a stale decision** (the version, or the state the act needs, is no longer what the officer read: a person who is no longer active, an offboarding made stale by a
 *   recovery completion) and is counted under the act (`identity_decision_conflicts_total`), because it is made through `staleDecisionOf` and no other way; **a refusal by a rule** (`ruleRefusal`: an act on oneself, the last active Platform Admin, the missing successors) is not, and the
 *   missing successors are counted by the rule they name (`staff_offboarding_refused_total`); and **a suspension or an offboarding that fails operationally** (an error that is not a refusal, so that the transaction rolled back and the person keeps the access they were to lose) is counted
 *   once and rethrown unchanged (`identity_access_removals_failed_total`). A reactivation ends nothing and counts no such failure.
 */
export class StaffStanding {
  readonly #options: StaffStandingOptions;

  constructor(options: StaffStandingOptions) {
    this.#options = options;
  }

  async suspend(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: StaffSuspensionRequest,
  ): Promise<StaffIdentityAnswer> {
    if (!isSuspensionGrounds(body.grounds)) throw violation('/grounds', 'enum');
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A suspension needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'STAFF_SUSPENSION');

    return countingFailedRemoval(metrics, 'STAFF_SUSPENSION', true, () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        await this.#holdAdministrators(handle);
        const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
        if (locked.row.status !== 'ACTIVE') {
          throw stale('Only a person who is active is suspended');
        }
        this.#refuseOneself(authorized, locked);
        await this.#refuseLastAdministrator(handle, id);

        await this.#move(handle, id, 'ACTIVE', 'SUSPENDED', stale);
        const ended = await this.#endSessions(handle, locked, 'SUSPENDED');
        const removed = await this.#endBrowsers(handle, authorized, locked, 'SUSPENDED');

        await audit.write(handle, {
          code: 'staff.identity.suspended',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'StaffIdentity', id },
          ...(locked.row.primary_hub_id === null
            ? {}
            : { responsibleHubId: locked.row.primary_hub_id }),
          previousState: 'ACTIVE',
          resultingState: 'SUSPENDED',
          note: reason,
          beforeAfter: { status: { before: 'ACTIVE', after: 'SUSPENDED' } },
          // The grounds are the category an auditor filters on; the reason is what a reviewer reads. **What ended is counted, never listed**: a staff member's sessions have no cap and an abandoned one is never marked, so the number a person leaves with is the history they accumulated, and the
          // writer refuses a list above 64 entries or a field above 4096 bytes, which would roll the whole act back and leave the person with their access. Each session and each browser has an event of its own (below), which is where its identifier is recorded.
          detail: {
            grounds: body.grounds,
            ended_sessions: ended.length,
            revoked_trusted_browsers: removed.length,
          },
        });
        return this.#answer(handle, id);
      }),
    );
  }

  async reactivate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: StaffReasonRequest,
  ): Promise<StaffIdentityAnswer> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Lifting a suspension needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'STAFF_REACTIVATION');

    return runner.mutate(authorized, correlationId, async (handle) => {
      const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
      if (locked.row.status !== 'SUSPENDED') {
        throw stale('Only a person who is suspended is reactivated');
      }

      // No session is restored and none is issued, and no trusted browser comes back: the person signs in afresh, with a code if their bundle is privileged.
      await this.#move(handle, id, 'SUSPENDED', 'ACTIVE', stale);

      await audit.write(handle, {
        code: 'staff.identity.reactivated',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'StaffIdentity', id },
        ...(locked.row.primary_hub_id === null
          ? {}
          : { responsibleHubId: locked.row.primary_hub_id }),
        previousState: 'SUSPENDED',
        resultingState: 'ACTIVE',
        note: reason,
        beforeAfter: { status: { before: 'SUSPENDED', after: 'ACTIVE' } },
      });
      return this.#answer(handle, id);
    });
  }

  async offboard(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: StaffReasonRequest,
  ): Promise<StaffIdentityAnswer> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'An offboarding needs its reason');
    }
    const { runner, audit, metrics } = this.#options;
    const stale = staleDecisionOf(metrics, 'STAFF_OFFBOARDING');

    return countingFailedRemoval(metrics, 'STAFF_OFFBOARDING', true, () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        await this.#holdAdministrators(handle);
        const locked = await this.#lockedOn(authorized, handle, id, ifMatch, stale);
        const from = locked.row.status;
        if (from !== 'ACTIVE' && from !== 'SUSPENDED') {
          throw stale('Only a person who is active or suspended is offboarded');
        }
        this.#refuseOneself(authorized, locked);
        const facts = await this.#standingFacts(handle, id);
        // A person who is already suspended is no longer one of the active, so retiring them reduces nothing.
        if (from === 'ACTIVE') this.#refuseLastAdministratorOn(facts);
        if (facts.target_is_bootstrap) this.#requireSuccessors(facts);

        // Access ends immediately and for good, in this transaction: the status, the sessions, the trusted browsers and every link, setup and message the person was sent. Nothing is deleted (30.10).
        await this.#move(handle, id, from, 'OFFBOARDED', stale);
        const ended = await this.#endSessions(handle, locked, 'OFFBOARDED');
        const removed = await this.#endBrowsers(handle, authorized, locked, 'OFFBOARDED');
        const outstanding = await this.#endOutstanding(handle, id);
        const superseded = outstanding.setup_grants.filter((grant) => grant.state === 'SUPERSEDED');
        const jobs = uuidList(outstanding.delivery_jobs);
        await this.#recordAll(
          handle,
          superseded.map((grant): AuditEventInput => ({
            code: 'auth.setup_grant.superseded',
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'SetupGrant', id: grant.id },
            ...(locked.row.primary_hub_id === null
              ? {}
              : { responsibleHubId: locked.row.primary_hub_id }),
            previousState: 'PENDING',
            resultingState: 'SUPERSEDED',
            relatedIds: { principal_id: locked.row.id },
            detail: { purpose: grant.purpose, principal_type: 'STAFF', cause: 'OFFBOARDED' },
          })),
        );
        if (facts.target_is_bootstrap) {
          // Written once for each bootstrap identity retired, in the transaction that retires it, and never again (a second offboarding is refused above).
          await audit.write(handle, {
            code: 'auth.bootstrap.succeeded',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'StaffIdentity', id },
            previousState: from,
            resultingState: 'OFFBOARDED',
            beforeAfter: { status: { before: from, after: 'OFFBOARDED' } },
            relatedIds: { principal_id: locked.row.id },
            detail: { proven_successors: facts.signed_in_successors },
          });
        }
        await audit.write(handle, {
          code: 'staff.identity.offboarded',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'StaffIdentity', id },
          ...(locked.row.primary_hub_id === null
            ? {}
            : { responsibleHubId: locked.row.primary_hub_id }),
          previousState: from,
          resultingState: 'OFFBOARDED',
          note: reason,
          beforeAfter: { status: { before: from, after: 'OFFBOARDED' } },
          // What ended is counted, never listed (see the suspension): the lists together can pass the writer's 4096 bytes long before any passes its 64 entries, and an offboarding must commit whatever the person's history. The identifier of each session, browser and setup grant is in the
          // event of its own (above and below); a recovery request and a message are rows that hold their own end (`SUPERSEDED`/`EXPIRED`, `CANCELLED` with the payload erased), and nothing about either is a secret.
          detail: {
            bootstrap: facts.target_is_bootstrap,
            ended_sessions: ended.length,
            revoked_trusted_browsers: removed.length,
            superseded_setup_grants: superseded.length,
            ended_recovery_requests: outstanding.recovery_requests.length,
            cancelled_delivery_jobs: jobs.length,
          },
        });
        return this.#answer(handle, id);
      }),
    );
  }

  /** The lock on the set of administrators, taken before the identity's lock by the two acts that can reduce it (migration 0164). */
  async #holdAdministrators(handle: TransactionHandle): Promise<void> {
    await transactionOf(handle).execute(sql`select melarc.hold_administrator_set()`);
  }

  /**
   * The identity locked in the caller's scope, **the acting officer's own session judged again under every lock the act has now waited for**, the tier the target's bundle needs judged again on the record as it now is, and the version compared under the lock: an identity that is not
   * shown is `NOT_FOUND`, an officer whose session ended while the act waited (another officer's suspension or offboarding of them commits first, and ends it in its own transaction) is `SESSION_INVALID`, a stale or missing version `STATE_CONFLICT` (counted, as every stale decision of the
   * act is). **The officer is judged after the last of the locks** (the set's, then the identity's) **and before anything of the target is read or written**, so that the answer is the one for the moment the decision is made, and a suspended officer's decision changes nothing and
   * reveals nothing of the target. A suspension or an offboarding of the officer takes the lock on the set first, so none can commit between this judgement and the end of the transaction that holds it; a reactivation (which takes no lock on the set: it cannot reduce it) is
   * ordered after any that committed before it got the person's row.
   */
  async #lockedOn(
    authorized: AuthorizedRequest,
    handle: TransactionHandle,
    id: string,
    ifMatch: string | undefined,
    stale: StaleRefusal,
  ): Promise<LockedIdentity> {
    const { runner } = this.#options;
    const locked = await lockStaffIdentity(handle, id);
    await runner.requireLiveSession(authorized, handle);
    await runner.requireTargetTier(authorized, handle);
    requireVersion(ifMatch, locked.etag, stale);
    return locked;
  }

  /** The record read again after the act, with the ETag it now has: what the act answers. */
  async #answer(handle: TransactionHandle, id: string): Promise<StaffIdentityAnswer> {
    const after = await lockStaffIdentity(handle, id);
    return { identity: after.view, etag: after.etag };
  }

  /**
   * Nobody suspends or offboards their own record, a Platform Admin included (D-09-08). **The record is the one the identity's lock returned, so its identifier is the database's own** whatever spelling the route used (the contract accepts a UUID in either case and the database reads them as one
   * account); the signed-in person's is put in the same form, so that the rule is about the account and never about the text of the address.
   */
  #refuseOneself(authorized: AuthorizedRequest, locked: LockedIdentity): void {
    if (locked.row.id.toLowerCase() === authorized.session.principalId.toLowerCase()) {
      throw ruleRefusal('Nobody suspends or offboards their own account', 'act_on_oneself');
    }
  }

  async #refuseLastAdministrator(handle: TransactionHandle, id: string): Promise<void> {
    this.#refuseLastAdministratorOn(await this.#standingFacts(handle, id));
  }

  /**
   * The last active Platform Admin is never suspended or offboarded (D-09-08): someone who can reset a factor and recover a credential always remains. **Another counts only if they can sign in** (the
   * Product Owner's ruling of 7 December 2026; `other_active_platform_admins`, migration 0177): `ACTIVE`, a password set and a proved authenticator, a lockout of the moment not taking one out.
   */
  #refuseLastAdministratorOn(facts: StandingFacts): void {
    if (facts.target_is_platform_admin && facts.other_active_platform_admins === 0) {
      throw ruleRefusal(
        'This is the last Platform Admin who can sign in: another must be able to sign in first',
        'last_platform_admin',
      );
    }
  }

  /** A bootstrap administrator is retired only against two proven successors: the refusal names the first condition that fewer than two meet, and counts it by that rule (`staff_offboarding_refused_total`). */
  #requireSuccessors(facts: StandingFacts): void {
    for (const [count, rule, words] of SUCCESSOR_CONDITIONS) {
      if (facts[count] < REQUIRED_SUCCESSORS) {
        countSuccessorRefusal(this.#options.metrics, rule);
        throw ruleRefusal(
          `A bootstrap administrator is retired only after ${String(REQUIRED_SUCCESSORS)} other Platform Admins are ${words}`,
          rule,
        );
      }
    }
  }

  async #standingFacts(handle: TransactionHandle, id: string): Promise<StandingFacts> {
    const answered = await transactionOf(handle).execute(
      sql`select * from melarc.staff_standing_facts(${id}::uuid)`,
    );
    const facts = answered.rows[0] as unknown as StandingFacts | undefined;
    if (facts === undefined)
      throw new Error('The standing facts of a locked identity were not answered');
    return facts;
  }

  /** The move itself, written only from the status the act read under the lock (a row that is no longer there is a conflict, never a silent no-op). */
  async #move(
    handle: TransactionHandle,
    id: string,
    from: string,
    to: string,
    stale: StaleRefusal,
  ): Promise<void> {
    const moved = await transactionOf(handle).execute(
      sql`update staff_identity set status = ${to} where id = ${id}::uuid and status = ${from}`,
    );
    if (moved.rowCount !== 1) {
      throw stale('The profile is no longer in the status the act read');
    }
  }

  /** Ends every live session of the person with the reason of the act and records each (the sessions are the person's own, ended in the identity's lock). */
  async #endSessions(
    handle: TransactionHandle,
    locked: LockedIdentity,
    reason: 'SUSPENDED' | 'OFFBOARDED',
  ): Promise<readonly string[]> {
    const { sessions } = this.#options;
    const ended = await sessions.terminate(
      handle,
      { by: 'principal', principalType: 'STAFF', principalId: locked.row.id },
      reason,
    );
    await this.#recordAll(
      handle,
      ended.map((sessionId): AuditEventInput => ({
        code: 'auth.session.terminated',
        enhanced: false,
        enhancedBasis: 'ROUTINE_TERMINATION',
        outcome: 'SUCCEEDED',
        object: { type: 'Session', id: sessionId },
        ...(locked.row.primary_hub_id === null
          ? {}
          : { responsibleHubId: locked.row.primary_hub_id }),
        reason: { code: reason, label: SESSION_ENDED[reason] ?? reason },
        relatedIds: { principal_id: locked.row.id },
      })),
    );
    return ended;
  }

  /**
   * The events of an act that are **as many as the rows it changed**, written in as few statements as the writer allows (`writeAll`: one statement for each hundred; a writer that has only `write` is written to one at a time). A staff member's sessions have no cap and end lazily, and the cost
   * of an event is almost all its statement's round trip, so an act that wrote one statement for each session would run past the transaction's time for a person who has hundreds, and leave them their access.
   */
  async #recordAll(handle: TransactionHandle, events: readonly AuditEventInput[]): Promise<void> {
    const { audit } = this.#options;
    if (writesInBatches(audit)) {
      await audit.writeAll(handle, events);
      return;
    }
    for (const event of events) await audit.write(handle, event);
  }

  /** Removes every valid trusted browser of the person with the cause of the act, in the officer's name, and records each. */
  async #endBrowsers(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    locked: LockedIdentity,
    cause: 'SUSPENDED' | 'OFFBOARDED',
  ): Promise<readonly string[]> {
    const { browsers } = this.#options;
    const removed = await browsers.revokeAll(handle, {
      staffIdentityId: locked.row.id,
      cause,
      revokedBy: authorized.session.principalId,
    });
    await this.#recordAll(
      handle,
      removed.map((browserId): AuditEventInput => ({
        code: 'auth.trusted_browser.revoked',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'StaffIdentity', id: locked.row.id },
        ...(locked.row.primary_hub_id === null
          ? {}
          : { responsibleHubId: locked.row.primary_hub_id }),
        relatedIds: { trusted_browser_id: browserId },
        detail: { cause },
      })),
    );
    return removed;
  }

  /** Ends the pending setup grants and recovery requests and cancels the messages that carry them, as the system, for this identity alone (migration 0164). */
  async #endOutstanding(handle: TransactionHandle, id: string): Promise<EndedCredentials> {
    const ended = await transactionOf(handle).execute(
      sql`select * from melarc.end_staff_outstanding_credentials(${id}::uuid)`,
    );
    const row = ended.rows[0] as unknown as EndedCredentials | undefined;
    if (row === undefined)
      throw new Error('The outstanding credentials of an offboarded identity were not ended');
    return row;
  }
}
