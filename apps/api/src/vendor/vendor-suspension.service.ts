import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { SessionStore } from '../platform/auth/ports/session-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  VENDOR_SUSPENSION_GROUNDS,
  type SuspenderTier,
  type VendorSuspensionGrounds,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { checkedNote } from '../staff/staff-note.js';
import { countSuspension, staleDecision } from './vendor-administration-metrics.js';
import { lockVendorAccount, type LockedVendorFacts } from './vendor-locked-account.js';
import {
  ORGANIZATION_COLUMNS,
  ORGANIZATION_SOURCE,
  namesOf,
  vendorOrganizationEtagMatches,
  vendorOrganizationEtagOf,
  viewOf,
  withFacts,
  type OrganizationBase,
  type VendorOrganizationView,
} from './vendor-organization-view.js';

export interface VendorSuspensionOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
  readonly sessions: SessionStore;
  readonly clock: Clock;
  /** Counts the decisions refused as stale and what a suspension held (`vendor_decision_conflicts_total`, `vendor_suspensions_total`, S8.30); an application composed with no registry counts nothing. */
  readonly metrics?: Metrics;
}

export interface SuspendVendorRequest {
  readonly grounds: VendorSuspensionGrounds;
  readonly reason: string;
}

const stateConflict = (message: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message);

const violation = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

interface OpenSuspension {
  readonly id: string;
  readonly responsible_hub_id: string;
  readonly grounds: string;
  readonly suspended_by: string;
  readonly suspended_tier: SuspenderTier;
}

/**
 * Suspending a vendor and lifting the suspension (SLICE-008, Milestone D, S8.21 and S8.24; `AC-VSUSP-01` to `-07`, `-11` to `-13`; the Product Owner's decisions of 30 November 2026: **D-08-01, only orders get a hold row**;
 * D-08-07, the vendor reads nothing of it). Each is one transaction in the caller's own staff context, **under the account's lock** (which every act on the account takes first) and on the version the caller read.
 *
 * - **`suspendVendor`** (`vendor.suspension.create`: Senior Ops at the organisation's hub, a Platform Admin at every hub): a reason (`REASON_REQUIRED`) and one of the four grounds; an organisation of another hub is
 *   `PERMISSION_DENIED` (`AC-VSUSP-06`), one that does not exist `NOT_FOUND`, one that is not `ACTIVE` `STATE_CONFLICT`. It writes **the record of the suspension** (who, at which tier, why: every suspension, whether it holds
 *   an item or not), moves the organisation and its account to `SUSPENDED`, **ends every live session of the vendor with `SUSPENDED`**, and has the database hold **one item for each non-terminal order of the vendor** (the one
 *   function `melarc.create_vendor_suspension_holds`, which reads the orders as the owner): it reads and writes no order, price, obligation or allowance, and records no return. One enhanced event, with the grounds, the reason and
 *   **the count of items held**.
 * - **`reactivateVendor`** (`vendor.suspension.lift`): **symmetric or higher** (`MSC-DEC-397`): a suspension a Platform Admin made is lifted by a Platform Admin alone (`INSUFFICIENT_AUTHORITY`), one a hub's Senior Ops made
 *   by that hub's Senior Ops or a Platform Admin. **One act resumes every `HELD` item**, the organisation and the account return to `ACTIVE`, **the allowance is not touched**, no session is issued, and one event
 *   carries both actors and the count resumed.
 */
export class VendorSuspensionService {
  readonly #options: VendorSuspensionOptions;

  constructor(options: VendorSuspensionOptions) {
    this.#options = options;
  }

  async suspend(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: SuspendVendorRequest,
  ): Promise<VendorOrganizationView> {
    if (!(VENDOR_SUSPENSION_GROUNDS as readonly string[]).includes(body.grounds)) {
      throw violation('/grounds', 'enum');
    }
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A suspension needs its reason');
    }
    const actor = authorized.session.principalId;
    const tier: SuspenderTier = meetsTier(authorized.grant?.tier ?? null, 'P') ? 'P' : 'S';
    const { runner, audit, sessions, clock, metrics } = this.#options;
    // What the suspension held, known inside the transaction and counted after it has committed.
    let itemsHeld: number | undefined;

    const suspended = await runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const { hub, accountId } = await this.#locate(handle, authorized, id);
      const locked = await lockVendorAccount(handle, accountId);
      const before = await this.#organization(handle, id, locked.facts);
      if (!vendorOrganizationEtagMatches(ifMatch, before.etag)) {
        throw staleDecision(metrics, 'SUSPENSION', 'The vendor changed after it was read');
      }
      if (before.view.operational_status !== 'ACTIVE') {
        throw staleDecision(metrics, 'SUSPENSION', 'Only a vendor that is active is suspended');
      }

      const suspensionId = randomUUIDv7(clock);
      await tx.execute(sql`
        insert into vendor_suspension (id, vendor_organization_id, responsible_hub_id, grounds, reason, suspended_by, suspended_tier)
        values (${suspensionId}::uuid, ${id}::uuid, ${hub}::uuid, ${body.grounds}, ${reason}, ${actor}::uuid, ${tier})`);
      await tx.execute(
        sql`update vendor_organization set operational_status = 'SUSPENDED' where id = ${id}::uuid and operational_status = 'ACTIVE'`,
      );
      await tx.execute(
        sql`update vendor_account set status = 'SUSPENDED' where id = ${accountId}::uuid`,
      );
      // Every live session of the vendor ends, in this transaction; a sign-in after it is refused as it refuses any account that is not active.
      const ended = await sessions.terminate(
        handle,
        { by: 'principal', principalType: 'VENDOR', principalId: accountId },
        'SUSPENDED',
      );
      // One item for each non-terminal order, held by the one function that may read them. The suspension writes no order, price or obligation.
      const held = await tx.execute(
        sql`select melarc.create_vendor_suspension_holds(${suspensionId}::uuid) as held`,
      );
      const heldCount = Number((held.rows[0] as { held: number | string } | undefined)?.held ?? -1);
      if (!Number.isSafeInteger(heldCount) || heldCount < 0) {
        throw new Error('The items of a suspension were held and not counted');
      }
      itemsHeld = heldCount;

      const after = await this.#organization(handle, id, locked.facts);
      await audit.write(handle, {
        code: 'vendor.suspension.created',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorSuspension', id: suspensionId },
        responsibleHubId: hub,
        vendorOrganizationId: id,
        previousState: 'ACTIVE',
        resultingState: 'SUSPENDED',
        note: reason,
        beforeAfter: { operational_status: { before: 'ACTIVE', after: 'SUSPENDED' } },
        relatedIds: {
          suspended_by: actor,
          vendor_account_id: accountId,
          ended_session_ids: [...ended],
        },
        detail: { grounds: body.grounds, suspended_tier: tier, items_held: heldCount },
      });
      for (const sessionId of ended) {
        await audit.write(handle, {
          code: 'auth.session.terminated',
          enhanced: false,
          enhancedBasis: 'ROUTINE_TERMINATION',
          outcome: 'SUCCEEDED',
          object: { type: 'Session', id: sessionId },
          responsibleHubId: hub,
          reason: { code: 'SUSPENDED', label: 'The vendor was suspended' },
          relatedIds: { principal_id: accountId },
        });
      }
      return after.view;
    });
    countSuspension(metrics, itemsHeld);
    return suspended;
  }

  async reactivate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: { readonly reason: string },
  ): Promise<VendorOrganizationView> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Lifting a suspension needs its reason');
    }
    const actor = authorized.session.principalId;
    const tier: SuspenderTier = meetsTier(authorized.grant?.tier ?? null, 'P') ? 'P' : 'S';
    const { runner, audit, metrics } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const { hub, accountId } = await this.#locate(handle, authorized, id);
      const locked = await lockVendorAccount(handle, accountId);
      const before = await this.#organization(handle, id, locked.facts);
      if (!vendorOrganizationEtagMatches(ifMatch, before.etag)) {
        throw staleDecision(metrics, 'REACTIVATION', 'The vendor changed after it was read');
      }
      if (before.view.operational_status !== 'SUSPENDED') {
        throw staleDecision(
          metrics,
          'REACTIVATION',
          'Only a vendor that is suspended is reactivated',
        );
      }
      const open = await tx.execute(sql`
        select id, responsible_hub_id, grounds, suspended_by, suspended_tier
          from vendor_suspension where vendor_organization_id = ${id}::uuid and lifted_at is null for no key update`);
      const suspension = open.rows[0] as unknown as OpenSuspension | undefined;
      // A suspension with no record (an organisation made `SUSPENDED` by a fixture) is a Platform Admin's to lift: the narrower reading, never the wider.
      const madeBy: SuspenderTier = suspension?.suspended_tier ?? 'P';
      if (madeBy === 'P' && tier !== 'P') {
        throw ApiException.of(
          ErrorCode.InsufficientAuthority,
          'A suspension made by a Platform Admin is lifted by a Platform Admin',
        );
      }

      let resumed = 0;
      if (suspension !== undefined) {
        const moved = await tx.execute(sql`
          update vendor_suspension_hold set state = 'RESUMED'
           where vendor_suspension_id = ${suspension.id}::uuid and state = 'HELD'
       returning id`);
        resumed = moved.rows.length;
        await tx.execute(sql`
          update vendor_suspension
             set lifted_by = ${actor}::uuid, lifted_tier = ${tier}, lifted_at = clock_timestamp(), lift_reason = ${reason}
           where id = ${suspension.id}::uuid`);
      }
      await tx.execute(
        sql`update vendor_organization set operational_status = 'ACTIVE' where id = ${id}::uuid and operational_status = 'SUSPENDED'`,
      );
      await tx.execute(
        sql`update vendor_account set status = 'ACTIVE' where id = ${accountId}::uuid`,
      );

      const after = await this.#organization(handle, id, locked.facts);
      await audit.write(handle, {
        code: 'vendor.suspension.lifted',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorSuspension', id: suspension?.id ?? id },
        responsibleHubId: hub,
        vendorOrganizationId: id,
        previousState: 'SUSPENDED',
        resultingState: 'ACTIVE',
        note: reason,
        beforeAfter: { operational_status: { before: 'SUSPENDED', after: 'ACTIVE' } },
        // Both actors: the suspender and the reactivator, which is what makes the symmetric rule auditable and not merely enforced.
        relatedIds: {
          suspended_by: suspension?.suspended_by ?? null,
          lifted_by: actor,
          vendor_account_id: accountId,
        },
        detail: { suspended_tier: madeBy, lifted_tier: tier, items_resumed: resumed },
      });
      return after.view;
    });
  }

  /**
   * `terminateVendor` (`vendor.organization.terminate`, a Platform Admin at every hub; `AC-VSUSP-14`, `-15`; S8.25): **the relationship ends and the debt does not**. Only from `SUSPENDED` and **only with no item still `HELD`**
   * (`STATE_CONFLICT` for either: a relationship is not ended while someone's goods are held with no decision on them), on the version read and with a reason. In the same transaction, under the account's lock, the
   * account's outstanding setup grants and recovery requests end, their delivery jobs are cancelled and its registered browsers are revoked, so that a terminated organisation's account cannot recover or sign in.
   * **No order, price, balance, statement or obligation is read or written**: a balance is neither closed nor written off, and settlement is not a precondition. Nothing is deleted. One enhanced event, with the reason
   * and the assertion that no item was held.
   */
  async terminate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: { readonly reason: string },
  ): Promise<VendorOrganizationView> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A termination needs its reason');
    }
    const actor = authorized.session.principalId;
    const { runner, audit, metrics } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const { hub, accountId } = await this.#locate(handle, authorized, id);
      const locked = await lockVendorAccount(handle, accountId);
      const before = await this.#organization(handle, id, locked.facts);
      if (!vendorOrganizationEtagMatches(ifMatch, before.etag)) {
        throw staleDecision(metrics, 'TERMINATION', 'The vendor changed after it was read');
      }
      if (before.view.operational_status !== 'SUSPENDED') {
        throw staleDecision(
          metrics,
          'TERMINATION',
          'Only a vendor that is suspended is terminated',
        );
      }
      const held = await tx.execute(
        sql`select count(*)::int as held from vendor_suspension_hold where vendor_organization_id = ${id}::uuid and state = 'HELD'`,
      );
      if (((held.rows[0] as { held: number } | undefined)?.held ?? 1) !== 0) {
        throw stateConflict('A vendor with an item still held is not terminated');
      }
      await tx.execute(
        sql`update vendor_organization set operational_status = 'TERMINATED' where id = ${id}::uuid and operational_status = 'SUSPENDED'`,
      );
      const ended = await tx.execute(
        sql`select * from melarc.end_vendor_outstanding_credentials(${accountId}::uuid)`,
      );
      const counts = ended.rows[0] as
        | {
            ended_setup_grants: number;
            ended_recovery_requests: number;
            cancelled_delivery_jobs: number;
            revoked_devices: number;
          }
        | undefined;

      const after = await this.#organization(handle, id, locked.facts);
      await audit.write(handle, {
        code: 'vendor.organization.terminated',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorOrganization', id },
        responsibleHubId: hub,
        vendorOrganizationId: id,
        previousState: 'SUSPENDED',
        resultingState: 'TERMINATED',
        note: reason,
        beforeAfter: { operational_status: { before: 'SUSPENDED', after: 'TERMINATED' } },
        relatedIds: { terminated_by: actor, vendor_account_id: accountId },
        // The assertion the event exists to carry: nothing was held, and no obligation was touched.
        detail: {
          holds_held: 0,
          obligations_untouched: true,
          ended_setup_grants: counts?.ended_setup_grants ?? 0,
          ended_recovery_requests: counts?.ended_recovery_requests ?? 0,
          cancelled_delivery_jobs: counts?.cancelled_delivery_jobs ?? 0,
          revoked_devices: counts?.revoked_devices ?? 0,
        },
      });
      return after.view;
    });
  }

  /**
   * The organisation, its account and the hub that answers for it, as the existence rule tells them: **one that does not exist is `NOT_FOUND` and one of another hub is `PERMISSION_DENIED`** (the keys of these acts read an
   * organisation with no hub clause, as the approval's does, and the act judges the hub itself).
   */
  async #locate(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    id: string,
  ): Promise<{ readonly hub: string; readonly accountId: string }> {
    const tx = transactionOf(handle);
    const found = await tx.execute(
      sql`select responsible_hub_id from vendor_organization where id = ${id}::uuid`,
    );
    const hub = (found.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    if (hub === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    if (!scopeIncludesHub(authorized.scope, hub)) {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'The vendor is answered for by a hub your account does not work in',
      );
    }
    const account = await tx.execute(
      sql`select a.id as account_id from vendor_account a where a.vendor_organization_id = ${id}::uuid`,
    );
    const accountId = (account.rows[0] as { account_id: string } | undefined)?.account_id;
    if (accountId === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    return { hub, accountId };
  }

  /** The organisation as `getVendorOrganization` would answer it now, with the credential's indicators the account's lock gave: what `If-Match` is compared with. */
  async #organization(
    handle: TransactionHandle,
    id: string,
    facts: LockedVendorFacts,
  ): Promise<{ readonly view: VendorOrganizationView; readonly etag: string }> {
    const found = await transactionOf(handle).execute(
      sql`select ${ORGANIZATION_COLUMNS} from ${ORGANIZATION_SOURCE} where o.id = ${id}::uuid`,
    );
    const base = found.rows[0] as unknown as OrganizationBase | undefined;
    if (base === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const names = await namesOf(handle, [id]);
    const view = viewOf(
      withFacts(base, {
        has_recovery_phone: facts.has_recovery_phone,
        has_recovery_email: facts.has_recovery_email,
        delivery_channel: facts.delivery_channel,
      }),
      names,
    );
    return { view, etag: vendorOrganizationEtagOf(view) };
  }
}
