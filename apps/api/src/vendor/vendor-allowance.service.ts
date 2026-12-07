import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { VendorAllowanceState } from '../platform/auth/vendor/vendor-vocabulary.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { checkedNote } from '../staff/staff-note.js';
import { staleDecision } from './vendor-administration-metrics.js';

export interface VendorAllowanceOptions {
  readonly runner: OperationRunner;
  readonly audit: AuditWriter;
  /** Counts the decisions refused as stale (`vendor_decision_conflicts_total`, S8.30); an application composed with no registry counts nothing. */
  readonly metrics?: Metrics;
}

/** What `VendorAccountAllowance` says (contract 5.128.0): the decision and the version the next act is made on. No amount and no word about credit. */
export interface VendorAllowanceView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: VendorAllowanceState;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly reason: string | null;
  readonly version: string;
}

export type AllowanceDirection = 'enable' | 'disable';

interface AllowanceRow {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: string;
  readonly decided_by: string | null;
  readonly decided_at: Date | string | null;
  readonly reason: string | null;
  readonly operational_status: string;
  readonly responsible_hub_id: string;
}

const DOMAIN = 'melarc.vendor-allowance-etag.v1';
const ALLOWANCE_ETAG = /^"[A-Za-z0-9_-]{43}"$/;
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

const TARGET: Readonly<Record<AllowanceDirection, VendorAllowanceState>> = {
  enable: 'ENABLED',
  disable: 'DISABLED_PREPAYMENT_ONLY',
};

const stateOf = (text: string): VendorAllowanceState => {
  if (text === 'ENABLED' || text === 'DISABLED_PREPAYMENT_ONLY') return text;
  throw new Error('An allowance was read in a state the table does not allow');
};

/** The version of an allowance: an opaque strong validator of what the read returned, the digest of its fields; it moves when the decision moves and for nothing else. */
export function allowanceEtagOf(view: Omit<VendorAllowanceView, 'version'>): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        DOMAIN,
        view.id,
        view.vendor_organization_id,
        view.state,
        view.decided_by,
        view.decided_at,
        view.reason,
      ]),
    )
    .digest('base64url');
  return `"${digest}"`;
}

const viewOf = (row: AllowanceRow): VendorAllowanceView => {
  const base = {
    id: row.id,
    vendor_organization_id: row.vendor_organization_id,
    state: stateOf(row.state),
    decided_by: row.decided_by,
    decided_at: row.decided_at === null ? null : timestampOf(row.decided_at).toISOString(),
    reason: row.reason,
  };
  return { ...base, version: allowanceEtagOf(base) };
};

const COLUMNS = sql`a.id, a.vendor_organization_id, a.state, a.decided_by, a.decided_at, a.reason, o.operational_status, o.responsible_hub_id`;
const SOURCE = sql`vendor_account_allowance a join vendor_organization o on o.id = a.vendor_organization_id`;

/**
 * The account allowance of a vendor (SLICE-008, S8.18 and S8.19; contract 5.128.0; the Product Owner's decision of 30 November 2026, **D-08-10 option (b), D-12 retained**):
 *
 * - **It records a decision and changes no order.** No order reads the flag: every vendor portion above zero is still paid before dispatch, whatever the allowance says, and an enabled
 *   allowance reprices, reverses and voids nothing. Credit reservation, billing and statements are the later financial work's. Nothing here reads an order, a price or an obligation.
 * - **`getVendorAllowance`** (`vendor.read`, at all hubs only): the state and the version the acts take. A reader whose `vendor.read` is at one hub is `PERMISSION_DENIED`, because the
 *   allowance is a global commercial control (data-scope-registry.md section 4.3); the table's own policy gives such a reader no row as well.
 * - **`enableVendorAllowance` and `disableVendorAllowance`** (`vendor.allowance.enable` and `.disable`, Platform Admin at every hub): a reason in both directions (`REASON_REQUIRED`), on the
 *   version read (`If-Match`), for an organisation that is `ACTIVE`, or, to turn it off, `SUSPENDED` (D-08-03, the Product Owner's correction of 6 December 2026: a suspension does not move the allowance,
 *   and it is turned off while the vendor is suspended; turning it on still needs `ACTIVE`); the order of refusal is the reason, then, under the row's lock, the version, the organisation's standing and the state
 *   (a call that would change nothing is `STATE_CONFLICT`). The act writes who, when and why on the row and one enhanced event (`vendor.allowance.enabled` or `.disabled`) with the state
 *   either side and the reason, and no amount.
 */
export class VendorAllowanceService {
  readonly #options: VendorAllowanceOptions;

  constructor(options: VendorAllowanceOptions) {
    this.#options = options;
  }

  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<VendorAllowanceView> {
    if (authorized.scope.hubScopeMode !== 'ALL') {
      throw ApiException.of(
        ErrorCode.PermissionDenied,
        'The allowance is read by an authority at every hub',
      );
    }
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const found = await transactionOf(handle).execute(
          sql`select ${COLUMNS} from ${SOURCE} where a.vendor_organization_id = ${id}::uuid`,
        );
        const row = found.rows[0] as unknown as AllowanceRow | undefined;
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
    direction: AllowanceDirection,
    ifMatch: string | undefined,
    body: { readonly reason: string },
  ): Promise<VendorAllowanceView> {
    // The reason is judged before the record is read: one the audit would refuse is a request that is not valid, and a blank one is `REASON_REQUIRED` in both directions.
    const reason = checkedNote(body.reason, 'reason');
    if (reason === undefined) {
      throw ApiException.of(
        ErrorCode.ReasonRequired,
        'A decision on the allowance needs its reason',
      );
    }
    const actor = authorized.session.principalId;
    const target = TARGET[direction];
    const { runner, audit, metrics } = this.#options;

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const found = await tx.execute(
        sql`select ${COLUMNS} from ${SOURCE} where a.vendor_organization_id = ${id}::uuid for no key update of a`,
      );
      const before = found.rows[0] as unknown as AllowanceRow | undefined;
      if (before === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const beforeView = viewOf(before);

      if (
        ifMatch === undefined ||
        !ALLOWANCE_ETAG.test(ifMatch) ||
        ifMatch !== beforeView.version
      ) {
        throw staleDecision(metrics, 'ALLOWANCE', 'The allowance has changed since it was read');
      }
      // A suspension does not move the allowance, so it may be turned off while the vendor is suspended (D-08-03, the Product Owner's correction of 6 December 2026); turning it on needs the vendor approved.
      const decidable =
        before.operational_status === 'ACTIVE' ||
        (direction === 'disable' && before.operational_status === 'SUSPENDED');
      if (!decidable) {
        throw staleDecision(
          metrics,
          'ALLOWANCE',
          direction === 'enable'
            ? 'The allowance of a vendor that is not approved is not turned on'
            : 'The allowance of a vendor that is neither approved nor suspended is not decided',
        );
      }
      if (beforeView.state === target) {
        throw staleDecision(
          metrics,
          'ALLOWANCE',
          direction === 'enable'
            ? 'The allowance is already enabled'
            : 'The allowance is already disabled',
        );
      }

      const updated = await tx.execute(sql`
        update vendor_account_allowance
           set state = ${target}, decided_by = ${actor}::uuid, decided_at = clock_timestamp(), reason = ${reason}
         where id = ${before.id}::uuid
     returning id`);
      if (updated.rows.length !== 1) throw new Error('The allowance was locked and not changed');

      const reread = await tx.execute(
        sql`select ${COLUMNS} from ${SOURCE} where a.vendor_organization_id = ${id}::uuid`,
      );
      const afterRow = reread.rows[0] as unknown as AllowanceRow | undefined;
      if (afterRow === undefined) throw new Error('The allowance was changed and not read again');
      const after = viewOf(afterRow);

      await audit.write(handle, {
        code: direction === 'enable' ? 'vendor.allowance.enabled' : 'vendor.allowance.disabled',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'VendorAccountAllowance', id: before.id },
        responsibleHubId: before.responsible_hub_id,
        vendorOrganizationId: id,
        note: reason,
        // The state either side, and nothing else: the act records no amount, and no order is touched.
        beforeAfter: { state: { before: beforeView.state, after: target } },
        relatedIds: { vendor_organization_id: id, decided_by: actor },
        detail: { changes_no_order: true },
      });
      return after;
    });
  }
}
