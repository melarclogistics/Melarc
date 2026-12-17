import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';

/** The kinds of a notice to the sender of a parcel (SLICE-002, B3 and the Batch 5 correction; D-02-50, R5 section 5.1). One routine missed call is no kind: it tells nobody. */
export const VENDOR_NOTICE_KINDS = [
  'ORDER_CHANGED',
  'PARCEL_HELD_STATUS',
  'ASSISTANCE_REQUESTED',
  'PARCEL_ISSUE_RAISED',
  'HOLD_REMINDER',
  'SENDER_HELP_REQUIRED',
] as const;
export const VENDOR_NOTICE_AUDIENCES = ['VENDOR', 'INDIVIDUAL_SENDER'] as const;
export const VENDOR_NOTICE_CHANNELS = ['PORTAL', 'SMS'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * **The decision to notify, apart from any call** (R5 section 5.1 decision 1; D-02-50): one row for a parcel, a kind and a cause, written once by the act that decides it, never changed. What became of each
 * channel is read from the notification lane, never written back here. The facts are customer-safe (the reference, what changed, the reason): no telephone number, code or internal note.
 */
export const vendorContactNotice = pgTable(
  'vendor_contact_notice',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    audience: text('audience').notNull(),
    vendorOrganizationId: uuid('vendor_organization_id'),
    kind: text('kind').notNull(),
    /** What makes this decision one: the version of the facts, or the day, or the hold's start and reminder day. */
    causeKey: text('cause_key').notNull(),
    serviceDate: date('service_date'),
    channels: text('channels').array().notNull(),
    facts: jsonb('facts').notNull(),
    decidedByType: text('decided_by_type').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'vendor_contact_notice_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    unique('vendor_contact_notice_once').on(table.orderId, table.kind, table.causeKey),
    index('vendor_contact_notice_vendor_idx').on(table.vendorOrganizationId, table.decidedAt),
    index('vendor_contact_notice_order_idx').on(table.orderId, table.decidedAt),
    check(
      'vendor_contact_notice_kind_closed',
      sql.raw(`"vendor_contact_notice"."kind" IN (${quoted(VENDOR_NOTICE_KINDS)})`),
    ),
    check(
      'vendor_contact_notice_audience_closed',
      sql.raw(`"vendor_contact_notice"."audience" IN (${quoted(VENDOR_NOTICE_AUDIENCES)})`),
    ),
    check(
      'vendor_contact_notice_audience_vendor',
      sql`(${table.audience} = 'VENDOR') = (${table.vendorOrganizationId} IS NOT NULL)`,
    ),
    check(
      'vendor_contact_notice_channels',
      sql.raw(
        `"vendor_contact_notice"."channels" <@ ARRAY[${quoted(VENDOR_NOTICE_CHANNELS)}]::text[]`,
      ),
    ),
    check('vendor_contact_notice_facts_object', sql`jsonb_typeof(${table.facts}) = 'object'`),
  ],
);
