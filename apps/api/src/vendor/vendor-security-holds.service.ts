import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { decodePageToken, encodePageToken } from '../staff/staff-identity-page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../staff/staff-identity-schemas.js';
import { checkedNote } from '../staff/staff-note.js';

export interface VendorSecurityHoldsOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

/** `SecurityRiskHold` (contract; state-machines.md section 21): who opened it and why, and, once cleared, who cleared it and why. **Never read by the vendor it concerns.** */
export interface SecurityHoldView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: 'OPEN' | 'CLEARED';
  readonly opened_by: string;
  readonly opened_at: string;
  readonly open_reason: string;
  readonly cleared_by: string | null;
  readonly cleared_at: string | null;
  readonly clear_reason: string | null;
}

interface HoldRow {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: string;
  readonly opened_by: string;
  readonly opened_at: Date | string;
  readonly opened_at_text: string;
  readonly open_reason: string;
  readonly cleared_by: string | null;
  readonly cleared_at: Date | string | null;
  readonly clear_reason: string | null;
}

const COLUMNS = sql`h.id, h.vendor_organization_id, h.state, h.opened_by, h.opened_at, h.opened_at::text as opened_at_text, h.open_reason, h.cleared_by, h.cleared_at, h.clear_reason`;
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;
const OPERATION_OPEN = 'openSecurityRiskHold';
const OPERATION_CLEAR = 'clearSecurityRiskHold';

const invalid = (location: 'query' | 'header', pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

const viewOf = (row: HoldRow): SecurityHoldView => {
  if (row.state !== 'OPEN' && row.state !== 'CLEARED') {
    throw new Error('A security hold was read in a state the table does not allow');
  }
  return {
    id: row.id,
    vendor_organization_id: row.vendor_organization_id,
    state: row.state,
    opened_by: row.opened_by,
    opened_at: timestampOf(row.opened_at).toISOString(),
    open_reason: row.open_reason,
    cleared_by: row.cleared_by,
    cleared_at: row.cleared_at === null ? null : timestampOf(row.cleared_at).toISOString(),
    clear_reason: row.clear_reason,
  };
};

/**
 * The vendor-level security and risk holds (SLICE-008, Milestone D, S8.26; `AC-VSUSP-18`, `-19`; `MSC-DEC-414`, closing `OQ-128`; state-machines.md section 21): **a Platform Admin opens and clears them, with a reason each
 * way**, and holds may coexist. An open hold stops **new business** and nothing in flight, which the derived eligibility says as one boolean and never as a hold; **the vendor keeps signing in, cannot read the hold, and no
 * suspension hold is made for it**; the organisation's own status is not moved. A cleared hold stays on the record with who cleared it and why (`STATE_CONFLICT` to clear it again), and the restriction lifts only when
 * the last open one is cleared. The read is an all-hub reader of vendors', and the opening and clearing take an `Idempotency-Key`.
 */
export class VendorSecurityHoldsService {
  readonly #options: VendorSecurityHoldsOptions;

  constructor(options: VendorSecurityHoldsOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    organisationId: string,
    paging: { readonly pageSize?: number; readonly pageToken?: string },
  ): Promise<{
    readonly items: readonly SecurityHoldView[];
    readonly next_page_token: string | null;
  }> {
    if (authorized.scope.hubScopeMode !== 'ALL') {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'The security holds of a vendor are read by an authority at every hub',
      );
    }
    const size = paging.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalid('query', '/page_size', 'range');
    }
    const after = paging.pageToken === undefined ? undefined : decodePageToken(paging.pageToken);
    if (paging.pageToken !== undefined && after === undefined) {
      throw invalid('query', '/page_token', 'format');
    }
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        await this.#organisationExists(handle, organisationId);
        const result = await transactionOf(handle).execute(sql`
          select ${COLUMNS} from security_risk_hold h
           where h.vendor_organization_id = ${organisationId}::uuid
             and (${afterMoment}::timestamptz is null or (h.opened_at, h.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
           order by h.opened_at, h.id
           limit ${size + 1}`);
        const read = result.rows as unknown as HoldRow[];
        const page = read.slice(0, size);
        const last = page.at(-1);
        return {
          items: page.map(viewOf),
          next_page_token:
            read.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.opened_at_text, id: last.id })
              : null,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async open(
    authorized: AuthorizedRequest,
    correlationId: string,
    organisationId: string,
    request: {
      readonly body: { readonly reason: string };
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<SecurityHoldView> {
    const reason = checkedNote(request.body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A security hold needs its reason');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const actor = authorized.session.principalId;
    const { runner, audit, idempotency, clock } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId: actor,
        operationId: OPERATION_OPEN,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as SecurityHoldView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW')
        throw new Error('An idempotency record of this command is stranded');

      const hub = await this.#organisationExists(handle, organisationId);
      const id = randomUUIDv7(clock);
      const inserted = await tx.execute(sql`
        insert into security_risk_hold (id, vendor_organization_id, state, opened_by, open_reason)
        values (${id}::uuid, ${organisationId}::uuid, 'OPEN', ${actor}::uuid, ${reason})
        returning id, vendor_organization_id, state, opened_by, opened_at, opened_at::text as opened_at_text, open_reason, cleared_by, cleared_at, clear_reason`);
      const view = viewOf(inserted.rows[0] as unknown as HoldRow);
      await audit.write(handle, {
        code: 'vendor.security_hold.opened',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'SecurityRiskHold', id },
        responsibleHubId: hub,
        vendorOrganizationId: organisationId,
        resultingState: 'OPEN',
        note: reason,
        beforeAfter: { state: { before: null, after: 'OPEN' } },
        relatedIds: { opened_by: actor },
        // It restricts new business and nothing in flight; the vendor's status is not moved and no suspension hold is made.
        detail: { restricts: 'NEW_BUSINESS', suspension_holds_created: 0 },
      });
      await idempotency.complete(handle, scope, {
        status: 201,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  async clear(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: { readonly reason: string };
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<SecurityHoldView> {
    const reason = checkedNote(request.body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Clearing a security hold needs its reason');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const actor = authorized.session.principalId;
    const { runner, audit, idempotency } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId: actor,
        operationId: OPERATION_CLEAR,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as SecurityHoldView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW')
        throw new Error('An idempotency record of this command is stranded');

      if (!isUuid(id)) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // Read first, as the policy that admits a lock shows an open hold alone: a cleared one is told as the state it is in, not as one that is not there.
      const found = await tx.execute(
        sql`select ${COLUMNS} from security_risk_hold h where h.id = ${id}::uuid`,
      );
      const before = found.rows[0] as unknown as HoldRow | undefined;
      if (before === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (before.state !== 'OPEN') {
        throw ApiException.of(ErrorCode.StateConflict, 'The hold is already cleared');
      }
      const locked = await tx.execute(
        sql`select h.id from security_risk_hold h where h.id = ${id}::uuid and h.state = 'OPEN' for no key update`,
      );
      if (locked.rows.length !== 1) {
        throw ApiException.of(ErrorCode.StateConflict, 'The hold is already cleared');
      }
      const hub = await this.#organisationExists(handle, before.vendor_organization_id);
      await tx.execute(sql`
        update security_risk_hold
           set state = 'CLEARED', cleared_by = ${actor}::uuid, cleared_at = clock_timestamp(), clear_reason = ${reason}
         where id = ${id}::uuid and state = 'OPEN'`);
      const reread = await tx.execute(
        sql`select ${COLUMNS} from security_risk_hold h where h.id = ${id}::uuid`,
      );
      const view = viewOf(reread.rows[0] as unknown as HoldRow);
      const remaining = await tx.execute(sql`
        select count(*)::int as open from security_risk_hold
         where vendor_organization_id = ${view.vendor_organization_id}::uuid and state = 'OPEN'`);
      const stillOpen = (remaining.rows[0] as { open: number } | undefined)?.open ?? 1;
      await audit.write(handle, {
        code: 'vendor.security_hold.cleared',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'SecurityRiskHold', id },
        responsibleHubId: hub,
        vendorOrganizationId: view.vendor_organization_id,
        previousState: 'OPEN',
        resultingState: 'CLEARED',
        note: reason,
        beforeAfter: { state: { before: 'OPEN', after: 'CLEARED' } },
        relatedIds: { cleared_by: actor, opened_by: before.opened_by },
        // Whether the vendor's restriction lifted with this one: it lifts only when no other hold is open.
        detail: { restriction_lifted: stillOpen === 0, other_holds_open: stillOpen },
      });
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  /** The organisation, which must exist (`NOT_FOUND`), and the hub that answers for it, for the event. */
  async #organisationExists(handle: TransactionHandle, id: string): Promise<string> {
    if (!isUuid(id)) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const found = await transactionOf(handle).execute(
      sql`select responsible_hub_id from vendor_organization where id = ${id}::uuid`,
    );
    const hub = (found.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    if (hub === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    return hub;
  }
}
