import { sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { deliveryRunApproval } from './delivery-run-approval.schema.js';
import { deliveryRun } from './delivery-run.schema.js';

/**
 * A parcel approved for conditional carry on a run that was then cancelled is held to its next eligible service day (SLICE-002, the repair of the
 * audit's H4; R3 §3.7·5, `AC-SLICE-002-28`): **it takes no run of the cancelled run's day or of any earlier day**, though a call confirms it afresh the
 * same day. One row for each parcel of each cancellation, written by the cancellation itself (a trigger on the run, so that the day-end expiry of task
 * C5 writes it too) from the latest approval of that run that judged the parcel, whether or not that approval was still standing. Never changed or
 * removed; **nothing here moves a promise**: the commitment keeps its date and its history, and the parcel is plannable again for any later day its
 * commitment names, which is the work of the task that re-promises it (B5, B9, C5).
 */
export const deliveryCarryRestriction = pgTable(
  'delivery_carry_restriction',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The service date of the cancelled run: the parcel takes no run of this date or an earlier one. */
    heldThrough: date('held_through', { mode: 'string' }).notNull(),
    sourceRunId: uuid('source_run_id').notNull(),
    /** The approval whose carry of the parcel this keeps. */
    sourceApprovalId: uuid('source_approval_id').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_carry_restriction_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_carry_restriction_approval_fkey',
      columns: [table.sourceApprovalId],
      foreignColumns: [deliveryRunApproval.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_carry_restriction_run_fkey',
      columns: [table.sourceRunId],
      foreignColumns: [deliveryRun.id],
    }).onDelete('restrict'),
    uniqueIndex('delivery_carry_restriction_order_run_key').on(table.orderId, table.sourceRunId),
    index('delivery_carry_restriction_order_idx').on(table.orderId, table.heldThrough),
  ],
);
