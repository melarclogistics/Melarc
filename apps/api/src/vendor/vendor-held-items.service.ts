import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import {
  VENDOR_HOLD_STATES,
  VENDOR_SUSPENSION_GROUNDS,
  type VendorHoldState,
  type VendorSuspensionGrounds,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { guardReasonIn, guardRuleIn } from '../platform/database/database-failures.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../staff/staff-identity-page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../staff/staff-identity-schemas.js';
import { checkedNote } from '../staff/staff-note.js';
import { countEscalationRefusal, staleDecision } from './vendor-administration-metrics.js';

export interface VendorHeldItemsOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
  /** Counts the decisions refused as stale and the escalations refused for want of a notice (`vendor_decision_conflicts_total`, `vendor_escalations_refused_total`, S8.30); an application composed with no registry counts nothing. */
  readonly metrics?: Metrics;
}

/** What the hub that answers for a held item reads of it (contract 5.130.0, `HeldItem`; D-08-11): **never the suspension's reason and never who suspended**. */
export interface HeldItemView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly vendor_name: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly responsible_hub_id: string;
  readonly custody_location: string | null;
  readonly state: VendorHoldState;
  readonly grounds: VendorSuspensionGrounds;
  readonly held_since: string;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly version: string;
}

export interface HeldItemFilter {
  readonly state?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

interface HoldRow {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly vendor_name: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly responsible_hub_id: string;
  readonly custody_location: string | null;
  readonly state: string;
  readonly grounds: string;
  readonly created_at: Date | string;
  readonly created_at_text: string;
  readonly decided_at: Date | string | null;
  readonly decision_reason: string | null;
}

const DOMAIN = 'melarc.vendor-held-item-etag.v1';
const HELD_ETAG = /^"[A-Za-z0-9_-]{43}"$/;
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

/** Only the columns the application's login may read: **the reason and the maker of the suspension are not among them**, so no statement of the worklist can read them. */
const COLUMNS = sql`h.id, h.vendor_organization_id, h.vendor_name, h.order_id, h.order_code, h.responsible_hub_id, h.custody_location, h.state, h.grounds,
  h.created_at, h.created_at::text as created_at_text, h.decided_at, h.decision_reason`;

const invalidQuery = (name: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer: `/${name}`, rule }],
  });

const stateConflict = (message: string, rule?: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message, rule === undefined ? undefined : { rule });

/** What the database refused of the notices of an escalation, as the answer the contract names: a notice that is part of the rule and cannot be recorded (`NOTIFICATION_FAILED`, with the rule the database gave). */
function noticeRefusal(error: unknown): ApiException | undefined {
  if (guardReasonIn(error) !== 'NOTIFICATION_FAILED') return undefined;
  const rule = guardRuleIn(error);
  return ApiException.of(
    ErrorCode.NotificationFailed,
    'A notice that this escalation needs cannot be recorded, so nothing was changed',
    rule === undefined ? undefined : { rule },
  );
}

/** What the function that writes the notices answered, as the closed facts the audit event keeps: the channel of the vendor's notice and whether the recipient was told. Nothing else of it is kept. */
function noticesRecorded(recorded: unknown): { vendor_notice: string; recipient_notice: boolean } {
  const answer = (typeof recorded === 'string' ? (JSON.parse(recorded) as unknown) : recorded) as
    { vendor?: unknown; recipient?: unknown } | null | undefined;
  const vendor = answer?.vendor === 'SMS' || answer?.vendor === 'EMAIL' ? answer.vendor : null;
  if (vendor === null || typeof answer?.recipient !== 'boolean') {
    throw new Error('The notices of an escalation were recorded and not told');
  }
  return { vendor_notice: vendor, recipient_notice: answer.recipient };
}

const holdState = (text: string): VendorHoldState => {
  const found = VENDOR_HOLD_STATES.find((state) => state === text);
  if (found === undefined) throw new Error('A hold was read in a state the table does not allow');
  return found;
};
const holdGrounds = (text: string): VendorSuspensionGrounds => {
  const found = VENDOR_SUSPENSION_GROUNDS.find((grounds) => grounds === text);
  if (found === undefined)
    throw new Error('A hold was read under grounds the table does not allow');
  return found;
};

/** The version of a held item: an opaque strong validator of what the read returned; it moves when the state or the decision moves, and for nothing else. */
export function heldItemEtagOf(view: Omit<HeldItemView, 'version'>): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        DOMAIN,
        view.id,
        view.state,
        view.custody_location,
        view.decided_at,
        view.decision_reason,
      ]),
    )
    .digest('base64url');
  return `"${digest}"`;
}

const viewOf = (row: HoldRow): HeldItemView => {
  const base = {
    id: row.id,
    vendor_organization_id: row.vendor_organization_id,
    vendor_name: row.vendor_name,
    order_id: row.order_id,
    order_code: row.order_code,
    responsible_hub_id: row.responsible_hub_id,
    custody_location: row.custody_location,
    state: holdState(row.state),
    grounds: holdGrounds(row.grounds),
    held_since: timestampOf(row.created_at).toISOString(),
    decided_at: row.decided_at === null ? null : timestampOf(row.decided_at).toISOString(),
    decision_reason: row.decision_reason,
  };
  return { ...base, version: heldItemEtagOf(base) };
};

/**
 * The held items a hub answers for (SLICE-008, Milestone D, S8.22; `AC-VSUSP-08`, `-09`; D-08-11 approved on 30 November 2026): **the worklist** of the items whose accountable hub is in the caller's grant (a Platform Admin's at
 * every hub), and **the decision** on one. The scope is the order's **accountable hub, never where the parcel is** (`MSC-DEC-142`): an item with a rider is decided by the hub that answers for it, and an item of another hub is
 * `PERMISSION_DENIED` (told by the one function that gives the hub of an item and nothing else), one that does not exist `NOT_FOUND`.
 *
 * - **`CONTINUE_HOLD`** with a reason: the item stays `HELD`, **with no expiry**, and the decision, its moment and its reason are written on it and in one enhanced event that says where the item physically is. It moves no order.
 * - **`RETURN_TO_VENDOR`** is in the contract's enum and the return record is `SLICE-006`'s (D-08-02): the call is refused `STATE_CONFLICT`, rule `return_not_available`, and **writes nothing**.
 * - **Nothing here reads or answers the suspension's reason or its maker**: the columns are the worklist's, and the application's login holds no privilege on the other two.
 * - **`escalate`** (S8.23; `AC-VSUSP-10`): Platform Admin only, with a reason, to `AUTHORIZED_EXCEPTION_DISPOSITION`, and **in the same transaction the notices 29.6 requires**: one to the vendor's business contact and, where a delivery
 *   attempt had already started, one to the recipient (`melarc.record_escalation_notices`, which writes nothing for any other item or any other caller). **A notice that is part of the rule and cannot be recorded refuses the escalation**
 *   (`NOTIFICATION_FAILED`) and nothing changes. The escalation promises no return, claim or refund and changes no order, price or amount owed.
 */
export class VendorHeldItemsService {
  readonly #options: VendorHeldItemsOptions;

  constructor(options: VendorHeldItemsOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: HeldItemFilter,
  ): Promise<{ readonly items: readonly HeldItemView[]; readonly next_page_token: string | null }> {
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalidQuery('page_size', 'range');
    }
    const state = filter.state ?? 'HELD';
    if (!(VENDOR_HOLD_STATES as readonly string[]).includes(state)) {
      throw invalidQuery('state', 'enum');
    }
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined) {
      throw invalidQuery('page_token', 'format');
    }
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const result = await transactionOf(handle).execute(sql`
          select ${COLUMNS} from vendor_suspension_hold h
           where h.state = ${state}
             and (${afterMoment}::timestamptz is null or (h.created_at, h.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
           order by h.created_at, h.id
           limit ${size + 1}`);
        const read = result.rows as unknown as HoldRow[];
        const page = read.slice(0, size);
        const last = page.at(-1);
        return {
          items: page.map(viewOf),
          next_page_token:
            read.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.created_at_text, id: last.id })
              : null,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<HeldItemView> {
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        await this.#refuseUnseen(handle, authorized, id);
        const found = await transactionOf(handle).execute(
          sql`select ${COLUMNS} from vendor_suspension_hold h where h.id = ${id}::uuid`,
        );
        const row = found.rows[0] as unknown as HoldRow | undefined;
        if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        return viewOf(row);
      },
      ONE_SNAPSHOT,
    );
  }

  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: { readonly outcome: string; readonly reason: string },
  ): Promise<HeldItemView> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A decision on a held item needs its reason');
    }
    if (body.outcome !== 'CONTINUE_HOLD' && body.outcome !== 'RETURN_TO_VENDOR') {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'body', pointer: '/outcome', rule: 'enum' }],
      });
    }
    const actor = authorized.session.principalId;
    const { runner, audit } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      await this.#refuseUnseen(handle, authorized, id);
      const found = await tx.execute(
        sql`select ${COLUMNS} from vendor_suspension_hold h where h.id = ${id}::uuid`,
      );
      const row = found.rows[0] as unknown as HoldRow | undefined;
      if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const before = viewOf(row);
      if (ifMatch === undefined || !HELD_ETAG.test(ifMatch) || ifMatch !== before.version) {
        throw staleDecision(
          this.#options.metrics,
          'HELD_ITEM',
          'The item changed after it was read',
        );
      }
      if (before.state !== 'HELD') {
        throw staleDecision(
          this.#options.metrics,
          'HELD_ITEM',
          'Only an item that is held is decided',
        );
      }
      // The return is the return record's, which is `SLICE-006`'s: refused, and nothing is written (D-08-02).
      if (body.outcome === 'RETURN_TO_VENDOR') {
        throw stateConflict(
          'A return to the vendor is not available for a held item yet',
          'return_not_available',
        );
      }
      const locked = await tx.execute(
        sql`select h.id from vendor_suspension_hold h where h.id = ${id}::uuid and h.state = 'HELD' for no key update`,
      );
      if (locked.rows.length !== 1) {
        throw staleDecision(
          this.#options.metrics,
          'HELD_ITEM',
          'The item changed after it was read',
        );
      }
      await tx.execute(sql`
        update vendor_suspension_hold
           set decided_by = ${actor}::uuid, decided_at = clock_timestamp(), decision_reason = ${reason}
         where id = ${id}::uuid and state = 'HELD'`);
      const reread = await tx.execute(
        sql`select ${COLUMNS} from vendor_suspension_hold h where h.id = ${id}::uuid`,
      );
      const afterRow = reread.rows[0] as unknown as HoldRow | undefined;
      if (afterRow === undefined) throw new Error('A held item was decided and not read again');
      const after = viewOf(afterRow);

      await audit.write(handle, {
        code: 'vendor.held_parcel.decided',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorSuspensionHold', id },
        responsibleHubId: before.responsible_hub_id,
        vendorOrganizationId: before.vendor_organization_id,
        previousState: 'HELD',
        resultingState: 'HELD',
        note: reason,
        // The change the event records: the decision on the item, and nothing of its state, which stays HELD.
        beforeAfter: { decision_reason: { before: before.decision_reason, after: reason } },
        relatedIds: { order_id: before.order_id, decided_by: actor },
        // Where the item physically is, which the decision asserts nothing about and rewrites nothing of (`MSC-DEC-142`).
        detail: {
          outcome: 'CONTINUE_HOLD',
          custody_location: before.custody_location,
          expires: false,
        },
      });
      return after;
    });
  }

  async escalate(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: { readonly reason: string },
  ): Promise<HeldItemView> {
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'An escalation needs its reason');
    }
    const actor = authorized.session.principalId;
    const { runner, audit } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      await this.#refuseUnseen(handle, authorized, id);
      const found = await tx.execute(
        sql`select ${COLUMNS} from vendor_suspension_hold h where h.id = ${id}::uuid`,
      );
      const row = found.rows[0] as unknown as HoldRow | undefined;
      if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const before = viewOf(row);
      if (ifMatch === undefined || !HELD_ETAG.test(ifMatch) || ifMatch !== before.version) {
        throw staleDecision(
          this.#options.metrics,
          'ESCALATION',
          'The item changed after it was read',
        );
      }
      if (before.state !== 'HELD') {
        throw staleDecision(
          this.#options.metrics,
          'ESCALATION',
          'Only an item that is held is escalated',
        );
      }
      const locked = await tx.execute(
        sql`select h.id from vendor_suspension_hold h where h.id = ${id}::uuid and h.state = 'HELD' for no key update`,
      );
      if (locked.rows.length !== 1) {
        throw staleDecision(
          this.#options.metrics,
          'ESCALATION',
          'The item changed after it was read',
        );
      }
      // The moment of the escalation is the transaction's, which the function that writes the notices compares with: it notices the item **this transaction** escalated and no other.
      await tx.execute(sql`
        update vendor_suspension_hold
           set state = 'AUTHORIZED_EXCEPTION_DISPOSITION', decided_by = ${actor}::uuid, decided_at = transaction_timestamp(), decision_reason = ${reason}
         where id = ${id}::uuid and state = 'HELD'`);
      // The notices 29.6 requires, in this transaction: a notice that is part of the rule and cannot be recorded refuses the escalation, and nothing changes.
      let recorded: unknown;
      try {
        const written = await tx.execute(
          sql`select melarc.record_escalation_notices(${id}::uuid) as notices`,
        );
        recorded = (written.rows[0] as { notices: unknown } | undefined)?.notices;
      } catch (error) {
        const refusal = noticeRefusal(error);
        if (refusal === undefined) throw error;
        // Counted by the rule the database gave: the item is as it was, and nobody was told.
        countEscalationRefusal(this.#options.metrics, guardRuleIn(error));
        throw refusal;
      }
      const reread = await tx.execute(
        sql`select ${COLUMNS} from vendor_suspension_hold h where h.id = ${id}::uuid`,
      );
      const afterRow = reread.rows[0] as unknown as HoldRow | undefined;
      if (afterRow === undefined) throw new Error('A held item was escalated and not read again');
      const after = viewOf(afterRow);

      await audit.write(handle, {
        code: 'vendor.held_parcel.escalated',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorSuspensionHold', id },
        responsibleHubId: before.responsible_hub_id,
        vendorOrganizationId: before.vendor_organization_id,
        previousState: 'HELD',
        resultingState: 'AUTHORIZED_EXCEPTION_DISPOSITION',
        note: reason,
        // The change the event records: the state the item reached and the reason it was given.
        beforeAfter: {
          state: { before: 'HELD', after: 'AUTHORIZED_EXCEPTION_DISPOSITION' },
          decision_reason: { before: before.decision_reason, after: reason },
        },
        relatedIds: { order_id: before.order_id, escalated_by: actor },
        // Where the item physically is, which the escalation asserts nothing about and rewrites nothing of (`MSC-DEC-142`), and what was told to whom: the channel of the vendor's notice and whether the recipient was
        // told. Nothing of a number, an address or a wording.
        detail: {
          custody_location: before.custody_location,
          ...noticesRecorded(recorded),
        },
      });
      return after;
    });
  }

  /** An item of another hub is `PERMISSION_DENIED` and one that does not exist `NOT_FOUND`, told by the one function that gives the hub of an item and nothing else. */
  async #refuseUnseen(
    handle: Parameters<typeof transactionOf>[0],
    authorized: AuthorizedRequest,
    id: string,
  ): Promise<void> {
    if (!isUuid(id)) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const found = await transactionOf(handle).execute(
      sql`select melarc.vendor_hold_hub(${id}::uuid) as hub`,
    );
    const hub = (found.rows[0] as { hub: string | null } | undefined)?.hub ?? null;
    if (hub === null) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    if (!scopeIncludesHub(authorized.scope, hub)) {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'The item is answered for by a hub your account does not work in',
      );
    }
  }
}
