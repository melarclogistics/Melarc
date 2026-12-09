import { sql, type SQL } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { QueueCounter, QueueFilter } from '../platform/domain-ports/queue-counter.port.js';
import { readCount } from '../platform/queue-summary/read-count.js';
import { vendorOrganizationCriteria } from './vendor-organization-criteria.js';
import { ORGANIZATION_SOURCE } from './vendor-organization-view.js';

/**
 * The vendor domain's side of `QueueCounter` (SLICE-008, D-08-12; reporting-data-dictionary.md section 5.5.9): the approver's queue of vendor applications
 * waiting for approval, counted by the filter of the list the screen reads (`listVendorOrganizations` with `operational_status=PENDING_SENIOR_OPS_REVIEW`)
 * and by the very function that list calls (`vendorOrganizationCriteria`), over the very source it reads (an organisation through its account). The list's key
 * (`vendor.read`) decides the scope: the caller opens the transaction under the context of that grant, and row-level security shows a Senior Ops user the
 * applications of its hub and a holder of the all-hub grant every one. The decision key (`vendor.organization.approve`) decides that the queue is the session's
 * work; it decides nothing about scope. Whether this approver may decide this application (the maker's own is refused by the act) is not part of the count: the
 * list shows it.
 *
 * **By hub (`AC-HUBF-04`)**: the filter's hub is the list's own `hub_id`, which the criteria apply to the organisation's **responsible hub**, a column every
 * application has, so the counts of the hubs add up to the count of all hubs.
 */
export const VENDOR_QUEUE_STATEMENT = (filter: QueueFilter): SQL => sql`
    select count(*)::int as count, min(o.created_at) as oldest
      from ${ORGANIZATION_SOURCE}
     where ${vendorOrganizationCriteria({ status: 'PENDING_SENIOR_OPS_REVIEW', hubId: filter.hubId, pattern: null })}`;

export function vendorQueueCounters(): readonly QueueCounter[] {
  return [
    {
      queue: 'VENDOR_AWAITING_APPROVAL',
      listKey: 'vendor.read',
      decisionKey: 'vendor.organization.approve',
      count: (handle: TransactionHandle, filter: QueueFilter) =>
        readCount(handle, VENDOR_QUEUE_STATEMENT(filter)),
    },
  ];
}
