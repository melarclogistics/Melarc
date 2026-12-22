import { sql } from 'drizzle-orm';
import {
  check,
  date,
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

import { hub } from '../platform/database/schema/reference-data.js';
import { riderIdentity } from '../staff/rider-identity.schema.js';

export const DELIVERY_RUN_STATES = [
  'DRAFT',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The delivery run (SLICE-002, task A2; domain-model.md section 6.10 `DeliveryRun`; state-machines.md section 12; data-scope-registry.md
 * `DeliveryRun`; features/dispatch/delivery-run-build.md and atomic-dispatch.md). Ops builds it from the ready pool; its rider works it.
 *
 * - **Hub-scoped and never vendor-visible**: a run carries the parcels of many vendors. Staff read the runs of the hubs of the operation's grant;
 *   a rider reads a run only while it is **assigned** to it **and has been dispatched** (`dispatched_at` is set). A draft is never its rider's
 *   read: the rider sees the draft's **calls** (the Product Owner's ruling of 6 December 2026), through `recipient_confirmation`.
 * - **Rider assignment is not a state.** `assigned_rider_id` and `assigned_at` are set together, and the run is `DRAFT` before and after.
 * - **A draft is cancelled before it is dispatched, never after** (state-machines.md section 12: what a dispatched run may still become is a
 *   later decision), so a cancelled run was never dispatched; the CHECK constraints hold what each state implies of its moments.
 * - **`code` is `HUB-DR-XXXXXX`** (MSC-DEC-202), and **`version` is the record's ETag source**, moved by the database on every change.
 *
 * This file is the *shape*. Migration `0172_dispatch_tables.sql` adds by hand, in the same change: the owner, `ENABLE` and `FORCE ROW LEVEL
 * SECURITY`, the read policy, the grant of `SELECT`, the guard (the identity, and no move of the state until the operation that makes it) and
 * the version trigger. Each move arrives with its operation (SLICE-002, C and D), its grant, its policy and its branch of the guard.
 */
export const deliveryRun = pgTable(
  'delivery_run',
  {
    id: uuid('id').primaryKey(),
    code: text('code').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    serviceDate: date('service_date', { mode: 'string' }).notNull(),
    state: text('state').notNull().default('DRAFT'),
    assignedRiderId: uuid('assigned_rider_id'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    /** Released for confirmation calls (task C4): when, and by whom; written once. Until then the rider holds no call of the draft. */
    releasedForConfirmationAt: timestamp('released_for_confirmation_at', { withTimezone: true }),
    releasedForConfirmationBy: uuid('released_for_confirmation_by'),
    /** Cancelled (task C2): when, and the reason as it was given; set together, and cleared by a reopen (the history stays in the events). */
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancellationSnapshot: jsonb('cancellation_snapshot'),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_run_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_rider_fkey',
      columns: [table.assignedRiderId],
      foreignColumns: [riderIdentity.id],
    }).onDelete('restrict'),
    uniqueIndex('delivery_run_code_key').on(table.code),
    // The target of the stop's foreign key to its run **and its hub**: a stop can never name another hub than its run's.
    uniqueIndex('delivery_run_id_hub_key').on(table.id, table.responsibleHubId),
    index('delivery_run_hub_idx').on(table.responsibleHubId, table.state, table.serviceDate),
    index('delivery_run_rider_idx')
      .on(table.assignedRiderId, table.state)
      .where(sql`${table.assignedRiderId} IS NOT NULL`),
    check(
      'delivery_run_code_format',
      sql`${table.code} ~ '^[A-Z]{3}-DR-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$'`,
    ),
    check(
      'delivery_run_state_closed',
      sql.raw(`"delivery_run"."state" IN (${quoted(DELIVERY_RUN_STATES)})`),
    ),
    // Assignment is one moment: the rider and the instant are set together, or neither is.
    check(
      'delivery_run_assignment_pair',
      sql`(${table.assignedRiderId} IS NULL) = (${table.assignedAt} IS NULL)`,
    ),
    // A cancelled run says when and why; no other run says either.
    check(
      'delivery_run_cancellation_facts',
      sql`(${table.state} = 'CANCELLED') = (${table.cancelledAt} IS NOT NULL) AND (${table.cancelledAt} IS NULL) = (${table.cancellationSnapshot} IS NULL) AND (${table.cancellationSnapshot} IS NULL OR jsonb_typeof(${table.cancellationSnapshot}) = 'object')`,
    ),
    // What each state implies. A draft, and a draft cancelled before dispatch (the only cancellation there is), were not dispatched; a
    // dispatched, started or completed run was, and has its rider.
    // A release is one moment with its officer, of a run that has its rider.
    check(
      'delivery_run_release_facts',
      sql`(${table.releasedForConfirmationAt} IS NULL) = (${table.releasedForConfirmationBy} IS NULL) AND (${table.releasedForConfirmationAt} IS NULL OR ${table.assignedRiderId} IS NOT NULL)`,
    ),
    check(
      'delivery_run_dispatch_facts',
      sql`(${table.state} IN ('DRAFT', 'CANCELLED') AND ${table.dispatchedAt} IS NULL) OR (${table.state} IN ('DISPATCHED', 'IN_PROGRESS', 'COMPLETED') AND ${table.dispatchedAt} IS NOT NULL AND ${table.assignedRiderId} IS NOT NULL)`,
    ),
    check(
      'delivery_run_start_facts',
      sql`(${table.state} IN ('IN_PROGRESS', 'COMPLETED')) = (${table.startedAt} IS NOT NULL)`,
    ),
    check(
      'delivery_run_completion_facts',
      sql`(${table.state} = 'COMPLETED') = (${table.completedAt} IS NOT NULL)`,
    ),
  ],
);
