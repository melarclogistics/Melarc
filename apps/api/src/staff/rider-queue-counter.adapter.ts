import { sql, type SQL } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { QueueCounter, QueueFilter } from '../platform/domain-ports/queue-counter.port.js';
import { readCount } from '../platform/queue-summary/read-count.js';
import { riderCriteria } from './rider-criteria.js';
import { RIDER_SOURCE } from './rider-view.js';

/**
 * The rider side of `QueueCounter` (SLICE-008, D-08-12; reporting-data-dictionary.md section 5.5.10; the staff domain owns the rider tables): the approver's
 * queue of rider applications waiting for approval, counted by the filter of the list the screen reads (`listRiders` with `status=PENDING_APPROVAL`) and by the
 * very function that list calls (`riderCriteria`), over the very source it reads. The list's key (`dispatch.read`) decides the scope: the caller opens the
 * transaction under the context of that grant, and row-level security shows a Senior Ops user the riders of its hub and a holder of the all-hub grant every one.
 * The decision key (`staff.identity.approve`, which `approveRiderIdentity` takes) decides that the queue is the session's work; it decides nothing about scope.
 * Whether this approver may decide this application (the maker's own is refused by the act) is not part of the count: the list shows it.
 *
 * **By hub (`AC-HUBF-04`)**: the filter's hub is the list's own `hub_id`, which the criteria apply to the rider's **primary hub**, a column every rider has, so
 * the counts of the hubs add up to the count of all hubs.
 */
export const RIDER_QUEUE_STATEMENT = (filter: QueueFilter): SQL => sql`
    select count(*)::int as count, min(r.created_at) as oldest
      from ${RIDER_SOURCE} where ${riderCriteria({ status: 'PENDING_APPROVAL', hubId: filter.hubId, pattern: null })}`;

export function riderQueueCounters(): readonly QueueCounter[] {
  return [
    {
      queue: 'RIDER_AWAITING_APPROVAL',
      listKey: 'dispatch.read',
      decisionKey: 'staff.identity.approve',
      count: (handle: TransactionHandle, filter: QueueFilter) =>
        readCount(handle, RIDER_QUEUE_STATEMENT(filter)),
    },
  ];
}
