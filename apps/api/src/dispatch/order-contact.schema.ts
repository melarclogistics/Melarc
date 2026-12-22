import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';

/**
 * What a contact of an order is for (SLICE-002, task B7; D-02-47; R1 section 1.5, R2 section 2.4): **an alternative line** (delivery coordination), **a directions helper** (directions only)
 * or **a designated receiver** (a person the recipient names, whom the rider may call at the next stop and who may be the recipient's authority for a change of the destination, never of the OTP).
 */
export const ORDER_CONTACT_PURPOSES = [
  'ALTERNATIVE_LINE',
  'DIRECTIONS_HELPER',
  'DESIGNATED_RECEIVER',
] as const;
/** From whom the contact came: the recipient, the Vendor, the individual sender, or Ops's own knowledge. */
export const ORDER_CONTACT_SOURCES = ['RECIPIENT', 'VENDOR', 'INDIVIDUAL_SENDER', 'OPS'] as const;
export const ORDER_CONTACT_STATES = ['ACTIVE', 'ENDED'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * A contact kept with one parcel (SLICE-002, task B7). **It is never the number the delivery code goes to** (only the recorded recipient number is, and adding a contact redirects nothing: not a
 * code, not a place, not a price, not a handover): it is another way to reach someone about this parcel, with who it came from and who recorded it.
 *
 * - **Append-only but for its end**: a contact is written once (`melarc.add_order_contact`), ended once by Ops (`melarc.end_order_contact`, with the moment and the officer) and never changed or removed.
 * - **The number is screened as every number is** (`normalisePhone`: the canonical form is kept, and the form it was given in) and **appears in no event, log, label or queue**: the audit events name the
 *   contact and the parcel and nothing of the number.
 * - **One active contact for a number and a purpose on a parcel**; a number may be a contact of any number of parcels (a shared line). It is never the recipient's own number (that is the official one).
 * - **A contact is reconfirmed for each delivery day** (`order_contact_confirmation`): only a contact reconfirmed for the day is offered to the rider that day.
 */
export const orderContact = pgTable(
  'order_contact',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    purpose: text('purpose').notNull(),
    /** The canonical (E.164) form of the number; the form it was given in is `phoneAsEntered`. */
    phoneE164: text('phone_e164').notNull(),
    phoneAsEntered: text('phone_as_entered').notNull(),
    name: text('name'),
    source: text('source').notNull(),
    recordedByType: text('recorded_by_type').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    state: text('state').notNull().default('ACTIVE'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: uuid('ended_by'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'order_contact_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    unique('order_contact_id_order_key').on(table.id, table.orderId, table.responsibleHubId),
    // One active contact for a number and a purpose on a parcel: the same again is the same contact, which the day's reconfirmation says.
    uniqueIndex('order_contact_one_active')
      .on(table.orderId, table.purpose, table.phoneE164)
      .where(sql`${table.state} = 'ACTIVE'`),
    index('order_contact_order_idx').on(table.orderId, table.recordedAt),
    check(
      'order_contact_purpose_closed',
      sql.raw(`"order_contact"."purpose" IN (${quoted(ORDER_CONTACT_PURPOSES)})`),
    ),
    check(
      'order_contact_source_closed',
      sql.raw(`"order_contact"."source" IN (${quoted(ORDER_CONTACT_SOURCES)})`),
    ),
    check(
      'order_contact_state_closed',
      sql.raw(`"order_contact"."state" IN (${quoted(ORDER_CONTACT_STATES)})`),
    ),
    check('order_contact_recorder_closed', sql`${table.recordedByType} IN ('STAFF', 'RIDER')`),
    check(
      'order_contact_end_facts',
      sql`(${table.state} = 'ENDED') = (${table.endedAt} IS NOT NULL) AND (${table.endedAt} IS NULL) = (${table.endedBy} IS NULL)`,
    ),
    check('order_contact_number_not_blank', sql`length(btrim(${table.phoneE164})) > 0`),
  ],
);

/**
 * The reconfirmation of a contact for one delivery day (SLICE-002, task B7; R2 section 2.4): **a contact is reconfirmed each delivery day**, by Ops or by the caller that holds the parcel's call,
 * and only a contact reconfirmed for the day is offered that day. One row for a contact and a day, appended and never changed.
 */
export const orderContactConfirmation = pgTable(
  'order_contact_confirmation',
  {
    contactId: uuid('contact_id').notNull(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    deliveryDate: date('delivery_date', { mode: 'string' }).notNull(),
    confirmedByType: text('confirmed_by_type').notNull(),
    confirmedBy: uuid('confirmed_by').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({
      name: 'order_contact_confirmation_pkey',
      columns: [table.contactId, table.deliveryDate],
    }),
    foreignKey({
      name: 'order_contact_confirmation_contact_fkey',
      columns: [table.contactId, table.orderId, table.responsibleHubId],
      foreignColumns: [orderContact.id, orderContact.orderId, orderContact.responsibleHubId],
    }).onDelete('restrict'),
    check(
      'order_contact_confirmation_by_closed',
      sql`${table.confirmedByType} IN ('STAFF', 'RIDER')`,
    ),
  ],
);
