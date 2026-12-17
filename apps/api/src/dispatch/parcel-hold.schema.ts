import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';

export const PARCEL_HOLD_KINDS = ['MISSING', 'DAMAGED'] as const;
/** Who is accountable for the parcel: the rider who held it (after a receipt), the hub (before one: custody has not moved) or, for a record that names a person, staff. */
export const PARCEL_HOLD_HOLDER_TYPES = ['RIDER', 'STAFF', 'HUB'] as const;
/** How the holder was established, never guessed: the hub's custody before any receipt, or the receipt of the load the parcel was in. */
export const PARCEL_HOLD_HOLDER_BASES = ['HUB_CUSTODY', 'RECEIPT'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The minimum record of a parcel that is missing or damaged (SLICE-002, task C1; the owner's rounds R1 §1.2 and R4 §4.3.6; data-scope-registry.md
 * `ParcelHold`): what it is, who is accountable for the parcel, the incident it was reported as, who recorded it and when, when it was escalated, and
 * the disposition that released it. **While it is live the order is in no ready pool and on no run that is planned** (D1's approval and D2's receipt
 * refuse it too). **D2 is its first writer**: until then nothing writes it, and only the database's readers read it. The hub's counts and the
 * investigation of physical stock are not this slice's.
 */
export const parcelHold = pgTable(
  'parcel_hold',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    kind: text('kind').notNull(),
    accountableHolderType: text('accountable_holder_type').notNull(),
    accountableHolderId: uuid('accountable_holder_id').notNull(),
    /** How the holder was established (null for a record that names none of the two). The officer who recorded the incident is `recordedBy`, never the holder for being the recorder. */
    holderBasis: text('holder_basis'),
    incidentReference: text('incident_reference').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedBy: uuid('released_by'),
    disposition: text('disposition'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'parcel_hold_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    // One live hold for an order: a second report of the same parcel is the first one, not another.
    uniqueIndex('parcel_hold_one_live')
      .on(table.orderId)
      .where(sql`${table.releasedAt} IS NULL`),
    index('parcel_hold_order_idx').on(table.orderId),
    check(
      'parcel_hold_kind_closed',
      sql.raw(`"parcel_hold"."kind" IN (${quoted(PARCEL_HOLD_KINDS)})`),
    ),
    check(
      'parcel_hold_holder_basis_closed',
      sql.raw(
        `"parcel_hold"."holder_basis" IS NULL OR "parcel_hold"."holder_basis" IN (${quoted(PARCEL_HOLD_HOLDER_BASES)})`,
      ),
    ),
    check(
      'parcel_hold_holder_type_closed',
      sql.raw(`"parcel_hold"."accountable_holder_type" IN (${quoted(PARCEL_HOLD_HOLDER_TYPES)})`),
    ),
    check('parcel_hold_incident_not_blank', sql`length(btrim(${table.incidentReference})) > 0`),
    check(
      'parcel_hold_release_whole',
      sql`(${table.releasedAt} IS NULL) = (${table.releasedBy} IS NULL) AND (${table.releasedAt} IS NULL) = (${table.disposition} IS NULL) AND (${table.disposition} IS NULL OR length(btrim(${table.disposition})) > 0)`,
    ),
  ],
);
