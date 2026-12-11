import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { hub } from '../platform/database/schema/reference-data.js';
import { deliveryRun } from './delivery-run.schema.js';

export const DELIVERY_STOP_STATES = [
  'PENDING',
  'ARRIVED',
  'AWAITING_RECIPIENT',
  'DELIVERED',
  'FAILED',
  'SKIPPED',
  'HANDED_OVER',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * A stop of a delivery run: one order on one run (SLICE-002, task A2; domain-model.md section 6.10 `DeliveryStop`; state-machines.md section
 * 12.1; data-scope-registry.md `DeliveryStop`).
 *
 * - **The claim: one order, one path** (section 35.7.5). An order is held by at most one stop whose claim is not released
 *   (`delivery_stop_order_claim`), and the release (`released_at`) is one-way: a stop taken off a draft or left pending when its draft is
 *   cancelled is skipped with the system's reason and released, never deleted (the Product Owner's decision of 6 December 2026).
 * - **The hub is the run's and the order's**: composite foreign keys to `delivery_run (id, responsible_hub_id)` and to
 *   `"order" (id, responsible_hub_id)`, so a stop can name neither another hub than its run's nor another hub than its order's.
 * - **The places of a run's stops are distinct at the end of a transaction** (a deferred constraint, written by hand in the migration), so a
 *   complete reordering is one statement that may pass through two stops sharing a number.
 * - **The seven states are the contract's**; the moves, and the columns of the door (arrival, the failure reason, payment, the OTP), arrive
 *   with the operations that make them (SLICE-002 C and D, SLICE-003). `skip_snapshot` is the reason a skipped stop was skipped (a reason of
 *   the catalogue, or the system's `STOP_REMOVED` or `RUN_CANCELLED`), present exactly on a skipped stop.
 *
 * The rider's call card is a view of the order read when it is asked for, never a copy here; the landmark note of the call is copied
 * (`refined_location_note`, section 24.4).
 */
export const deliveryStop = pgTable(
  'delivery_stop',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    sequence: integer('sequence').notNull(),
    state: text('state').notNull().default('PENDING'),
    refinedLocationNote: text('refined_location_note'),
    skipSnapshot: jsonb('skip_snapshot'),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_stop_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_stop_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_stop_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    // The target of a contact attempt's foreign key to its stop **and its hub**.
    uniqueIndex('delivery_stop_id_hub_key').on(table.id, table.responsibleHubId),
    // One order, one path: one unreleased stop per order.
    uniqueIndex('delivery_stop_order_claim')
      .on(table.orderId)
      .where(sql`${table.releasedAt} IS NULL`),
    index('delivery_stop_run_idx').on(table.deliveryRunId, table.sequence),
    index('delivery_stop_order_idx').on(table.orderId),
    index('delivery_stop_hub_idx').on(table.responsibleHubId, table.state),
    check('delivery_stop_sequence_positive', sql`${table.sequence} >= 1`),
    check(
      'delivery_stop_state_closed',
      sql.raw(`"delivery_stop"."state" IN (${quoted(DELIVERY_STOP_STATES)})`),
    ),
    check(
      'delivery_stop_skip_facts',
      sql`(${table.state} = 'SKIPPED') = (${table.skipSnapshot} IS NOT NULL) AND (${table.skipSnapshot} IS NULL OR jsonb_typeof(${table.skipSnapshot}) = 'object')`,
    ),
  ],
);
