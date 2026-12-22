import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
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

/**
 * **Where the day-end lane's check of the recipient's texts stopped** (one row, ever; SLICE-002, Batch 8 A3): a check looks at a bounded page of parcels and goes on after the last one it looked at, so that a
 * parcel that cannot be told never keeps the ones behind it waiting. The morning's place is for one delivery day. The row's lock keeps two workers from checking at once. What a check failed to decide is
 * not kept here but for each parcel (`recipientNoticeMiss`).
 */
export const recipientNoticeClock = pgTable(
  'recipient_notice_clock',
  {
    id: integer('id').primaryKey(),
    morningServiceDate: date('morning_service_date'),
    morningAfterOrderId: uuid('morning_after_order_id'),
    headsUpAfterOrderId: uuid('heads_up_after_order_id'),
  },
  (table): PgTableExtraConfigValue[] => [
    check('recipient_notice_clock_one_row', sql`${table.id} = 1`),
  ],
);

/**
 * **A parcel's morning text that a check failed to decide** (SLICE-002, Batch 9, F2 of the Batch 8 review): one row for a parcel and a delivery day, written when a check's decision for the parcel fails and
 * kept until a later check actually decides it again (a text decided, or the parcel found not to be one: `resolved_at`) or the day ends (the row names its day, so tomorrow's read ignores it). It stands in
 * place of the day's one array of at most a hundred identifiers, which lost a failure when a retry only met the parcel's lock and stopped recording at the hundredth: **a parcel no check has decided since it
 * failed is MISSED, whatever else failed that day**, and the work of a check stays bounded by its page. An identifier and two instants, never a business record: nothing reads it but `melarc.morning_notice_state`.
 */
export const recipientNoticeMiss = pgTable(
  'recipient_notice_miss',
  {
    orderId: uuid('order_id').notNull(),
    /** The delivery day of the text the check failed to decide. */
    serviceDate: date('service_date').notNull(),
    /** The last check that failed to decide it. */
    failedAt: timestamp('failed_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** A later check decided the parcel (a text, or not eligible): the failure no longer stands. Null while it does. */
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({ name: 'recipient_notice_miss_pkey', columns: [table.orderId, table.serviceDate] }),
    foreignKey({
      name: 'recipient_notice_miss_order_fkey',
      columns: [table.orderId],
      foreignColumns: [orderRecord.id],
    }).onDelete('restrict'),
    check(
      'recipient_notice_miss_resolved_after',
      sql`${table.resolvedAt} IS NULL OR ${table.resolvedAt} >= ${table.failedAt}`,
    ),
  ],
);
