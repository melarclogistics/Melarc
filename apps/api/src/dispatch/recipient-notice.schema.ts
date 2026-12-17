import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';

/** The recipient's texts of SLICE-002 task B8 (R5 section 5.3): the delivery-morning SMS and the optional heads-up of a batch day. */
export const RECIPIENT_NOTICE_KINDS = ['DELIVERY_MORNING', 'HEADS_UP'] as const;
export type RecipientNoticeKind = (typeof RECIPIENT_NOTICE_KINDS)[number];

/** Who decided it: the delivery worker's lane, or an officer who sent the morning SMS early (`sendPreDeliverySms`). */
export const RECIPIENT_NOTICE_ACTORS = ['SYSTEM', 'STAFF'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * **The decision to text a recipient**, apart from what became of it: written once, never changed, and the business key of the send. The morning SMS is **one for a parcel and a delivery day** (an officer's
 * early send and the lane write the same row, so that neither doubles the other); the heads-up is **one for a parcel**, whatever its date becomes. It holds no number, name, amount or word: the
 * notification lane reads them for the one send, judged again at that moment. It is not the sender's notice (`vendor_contact_notice`), which a Vendor reads: **nothing here is shown to a Vendor**.
 */
export const recipientNotice = pgTable(
  'recipient_notice',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    kind: text('kind').notNull(),
    /** The morning SMS: its delivery day. The heads-up: the committed date it first announced. */
    serviceDate: date('service_date').notNull(),
    decidedByType: text('decided_by_type').notNull(),
    /** The officer of an early send; null for the lane. */
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_notice_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('recipient_notice_morning_once')
      .on(table.orderId, table.serviceDate)
      .where(sql`${table.kind} = 'DELIVERY_MORNING'`),
    uniqueIndex('recipient_notice_heads_up_once')
      .on(table.orderId)
      .where(sql`${table.kind} = 'HEADS_UP'`),
    index('recipient_notice_order_idx').on(table.orderId, table.serviceDate),
    check(
      'recipient_notice_kind_closed',
      sql.raw(`"recipient_notice"."kind" IN (${quoted(RECIPIENT_NOTICE_KINDS)})`),
    ),
    check(
      'recipient_notice_actor_closed',
      sql.raw(`"recipient_notice"."decided_by_type" IN (${quoted(RECIPIENT_NOTICE_ACTORS)})`),
    ),
    check(
      'recipient_notice_actor_named',
      sql`(${table.decidedByType} = 'STAFF') = (${table.decidedBy} IS NOT NULL)`,
    ),
  ],
);

/** How many parcels whose text a check failed to decide are remembered for the day; beyond it the failure is in the worker's log alone. */
export const RECIPIENT_NOTICE_FAILED_MAX = 100;

/**
 * **Where the day-end lane's check of the recipient's texts stopped** (one row, ever; SLICE-002, Batch 8 A3): a check looks at a bounded page of parcels and goes on after the last one it looked at, so that a
 * parcel that cannot be told never keeps the ones behind it waiting. The morning's place is for one delivery day. The row's lock keeps two workers from checking at once.
 */
export const recipientNoticeClock = pgTable(
  'recipient_notice_clock',
  {
    id: integer('id').primaryKey(),
    morningServiceDate: date('morning_service_date'),
    morningAfterOrderId: uuid('morning_after_order_id'),
    headsUpAfterOrderId: uuid('heads_up_after_order_id'),
    /** The parcels of the morning's day a check failed to decide: a miss Ops is told, not a wait for the next check. */
    morningFailedOrderIds: uuid('morning_failed_order_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
  },
  (table): PgTableExtraConfigValue[] => [
    check('recipient_notice_clock_one_row', sql`${table.id} = 1`),
    check(
      'recipient_notice_clock_failed_bounded',
      sql.raw(
        `cardinality("recipient_notice_clock"."morning_failed_order_ids") <= ${String(RECIPIENT_NOTICE_FAILED_MAX)}`,
      ),
    ),
  ],
);
