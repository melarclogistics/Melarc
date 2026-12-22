import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';

/**
 * The visit revision (SLICE-002, Batch 12, finding F1 of the independent review of Batch 11; openapi.yaml 5.192.0 `ReadyPoolOrder.revision`, `DeliveryRunCreate.reviewed`, `DeliveryStopsAdd.reviewed`;
 * migration 0245). A planner saves a run from what the pool showed, and a parcel may change after the last read. **The server, not the page, reconciles the selection at the save**: the pool gives each order an opaque
 * revision of what a planner reviews of it, the save sends back the revisions it reviewed, and under the locks the operation already takes any difference refuses the whole save.
 *
 * - **One source of the facts**: the revision is `melarc.order_planning_revision`, called by the pool's read and by the check of a save, so that no list of what a planner reviews is written twice.
 * - **All or nothing**: a parcel that changed refuses the whole save (`STATE_CONFLICT`, rule `parcel_changed`, each changed parcel named at its place in `order_ids`); the refusal comes after the orders are
 *   judged eligible (so a parcel that left the pool, or is claimed, is told by the older rules that say why) and before anything is written, and the transaction that refuses holds no run and no stop.
 * - **A request with no list behaves as it always did**; a list that is not the request's is `VALIDATION_FAILED` and judged before any work.
 */

/** A parcel as a planner reviewed it: the order and the revision the pool gave of it. */
export interface ReviewedParcel {
  readonly order_id: string;
  readonly revision: string;
}

export type ReviewedRule = 'reviewed_incomplete' | 'reviewed_foreign' | 'reviewed_duplicate';

export interface ReviewedViolation {
  readonly in: 'body';
  readonly pointer: string;
  readonly rule: ReviewedRule;
}

/**
 * Whether the list names every order of the request exactly once: an order with no entry is `reviewed_incomplete` (at the list), an entry for an order the request does not name is
 * `reviewed_foreign` and an order named twice is `reviewed_duplicate` (each at its entry). An order the request itself names twice is the request's own refusal, judged with the orders.
 */
export function judgeReviewed(
  ids: readonly string[],
  reviewed: readonly ReviewedParcel[],
): readonly ReviewedViolation[] {
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  const named = new Set<string>();
  const violations: ReviewedViolation[] = [];
  reviewed.forEach((entry, position) => {
    const id = entry.order_id.toLowerCase();
    const pointer = `/reviewed/${String(position)}`;
    if (named.has(id)) violations.push({ in: 'body', pointer, rule: 'reviewed_duplicate' });
    else if (!wanted.has(id)) violations.push({ in: 'body', pointer, rule: 'reviewed_foreign' });
    named.add(id);
  });
  if ([...wanted].some((id) => !named.has(id))) {
    violations.push({ in: 'body', pointer: '/reviewed', rule: 'reviewed_incomplete' });
  }
  return violations;
}

/** The list of a request, judged before any work: `VALIDATION_FAILED` where it is not the request's, and the list with its identifiers in lower case where it is. */
export function checkedReviewed(
  ids: readonly string[],
  reviewed: readonly ReviewedParcel[] | undefined,
): readonly ReviewedParcel[] | undefined {
  if (reviewed === undefined) return undefined;
  const violations = judgeReviewed(ids, reviewed);
  if (violations.length > 0) {
    throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
      violations,
    });
  }
  return reviewed.map((entry) => ({
    order_id: entry.order_id.toLowerCase(),
    revision: entry.revision,
  }));
}

/**
 * The revision of each order now (`melarc.order_planning_revision`), keyed by order. An order the caller's hubs do not reach has none; a read of the pool and a check of a save are of the same function, under
 * the key of their own operation.
 */
export async function revisionsOf(
  handle: TransactionHandle,
  orderIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  if (orderIds.length === 0) return new Map();
  const read = await transactionOf(handle).execute(
    sql`select o.id as order_id, melarc.order_planning_revision(o.id) as revision
          from unnest(${`{${orderIds.join(',')}}`}::uuid[]) as o(id)`,
  );
  return new Map(
    (read.rows as unknown as { order_id: string; revision: string | null }[]).map(
      (row) => [row.order_id, row.revision] as const,
    ),
  );
}

/** A parcel that changed after the planner reviewed it, at its place in the request's `order_ids`. */
export interface ChangedParcel {
  readonly in: 'body';
  readonly pointer: string;
  readonly rule: 'parcel_changed';
  readonly code: 'STATE_CONFLICT';
}

/**
 * Refuses the whole save when any parcel of it is not as the planner reviewed it. Called with the orders locked and judged eligible, and before anything is written: the refusal rolls the transaction back, so
 * nothing is created and nothing is added, and the planner who reads the pool again and saves what it shows is not refused.
 */
export async function requireParcelsUnchanged(
  handle: TransactionHandle,
  ids: readonly string[],
  reviewed: readonly ReviewedParcel[],
): Promise<void> {
  const current = await revisionsOf(handle, [...new Set(ids)]);
  const seen = new Map(reviewed.map((entry) => [entry.order_id, entry.revision] as const));
  const changed: ChangedParcel[] = ids.flatMap((id, position) => {
    const now = current.get(id);
    return now !== undefined && now !== null && seen.get(id) === now
      ? []
      : [
          {
            in: 'body',
            pointer: `/order_ids/${String(position)}`,
            rule: 'parcel_changed',
            code: 'STATE_CONFLICT',
          } as const,
        ];
  });
  if (changed.length > 0) {
    throw new ApiException(
      ErrorCode.StateConflict,
      statusOf(ErrorCode.StateConflict),
      'A parcel changed after it was reviewed: read the pool again',
      { rule: 'parcel_changed', violations: changed },
    );
  }
}
