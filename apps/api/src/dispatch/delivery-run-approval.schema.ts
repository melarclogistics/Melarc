import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  type PgTableExtraConfigValue,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { deliveryRun } from './delivery-run.schema.js';

/** `RECEIVED`: the rider's load was received on this approval (task D2); the approval is consumed and kept as history. */
export const APPROVAL_STATES = ['APPROVED', 'SUPERSEDED', 'WITHDRAWN', 'RECEIVED'] as const;

/** What ended an approval: an officer, a newer approval, or the change that made a judged fact untrue. */
export const APPROVAL_END_CAUSES = [
  'OFFICER',
  'REPLACED',
  'STOPS_CHANGED',
  'RIDER_CHANGED',
  'RUN_CHANGED',
  'RIDER_NOT_READY',
  'CONTACT_CHANGED',
  'CALL_RECORDED',
  'CONFIRMATION_CHANGED',
  'CHANGE_REQUESTED',
  'ORDER_CHANGED',
  'PARCEL_HELD',
  'VENDOR_HELD',
  'INTAKE_REOPENED',
  // Task D2: the receipt consumed it; its day ended (the end of the day in force, once reached, stays reached); the receipt found a judged fact changed.
  'RECEIVED',
  'DAY_ENDED',
  'FACTS_CHANGED',
  // Task D2 part 2: the rider reported a discrepancy against the load it was shown, which ends the approval it was shown.
  'LOAD_DISCREPANCY',
] as const;

/** How a parcel of the load was cleared to go: the rider's delivery-day call, or a carry chosen by Ops on a path the facts met. */
export const APPROVAL_CLEARANCES = ['RIDER_CONFIRMED', 'CARRIED'] as const;

export const CARRY_PATH_VALUES = [
  'NOBODY_REACHED',
  'REACHED_BY_OPS',
  'THIRD_PARTY_ANSWERED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * An approval of a run's load (SLICE-002, task D1; R4 §4.1 to §4.2.1): a record of the facts Ops judged, one live at a time. It moves no state of the
 * run, the orders or the parcels, sends nothing and starts no custody: the rider's receipt does (task D2). A change of a judged fact ends it.
 */
export const deliveryRunApproval = pgTable(
  'delivery_run_approval',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    riderId: uuid('rider_id').notNull(),
    serviceDate: date('service_date').notNull(),
    approvedBy: uuid('approved_by').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    replacesId: uuid('replaces_id'),
    state: text('state').notNull().default('APPROVED'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedBy: uuid('ended_by'),
    endedCause: text('ended_cause'),
    endNote: text('end_note'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_run_approval_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_approval_replaces_fkey',
      columns: [table.replacesId],
      foreignColumns: [table.id],
    }).onDelete('restrict'),
    uniqueIndex('delivery_run_approval_live_key')
      .on(table.deliveryRunId)
      .where(sql`${table.state} = 'APPROVED'`),
    // The target of the parcels' key to their approval and its hub.
    uniqueIndex('delivery_run_approval_id_hub_key').on(table.id, table.responsibleHubId),
    index('delivery_run_approval_run_idx').on(table.deliveryRunId, table.approvedAt),
    index('delivery_run_approval_rider_idx')
      .on(table.riderId)
      .where(sql`${table.state} = 'APPROVED'`),
    check(
      'delivery_run_approval_state_closed',
      sql.raw(`"delivery_run_approval"."state" IN (${quoted(APPROVAL_STATES)})`),
    ),
    check(
      'delivery_run_approval_cause_closed',
      sql.raw(
        `"delivery_run_approval"."ended_cause" IS NULL OR "delivery_run_approval"."ended_cause" IN (${quoted(APPROVAL_END_CAUSES)})`,
      ),
    ),
    check(
      'delivery_run_approval_end_facts',
      sql`(${table.state} = 'APPROVED') = (${table.endedAt} IS NULL) AND (${table.endedAt} IS NULL) = (${table.endedCause} IS NULL) AND coalesce(${table.endedCause} = 'OFFICER', false) = (${table.endNote} IS NOT NULL) AND (${table.endedCause} IS DISTINCT FROM 'OFFICER' OR ${table.endedBy} IS NOT NULL)`,
    ),
  ],
);

/** The facts of one parcel as the approval judged it. The sequence is not recorded: a reorder leaves an approval standing (R4 §4.2 Q4). */
export const deliveryRunApprovalParcel = pgTable(
  'delivery_run_approval_parcel',
  {
    approvalId: uuid('approval_id').notNull(),
    orderId: uuid('order_id').notNull(),
    stopId: uuid('stop_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    committedDate: date('committed_date').notNull(),
    contactVersionId: uuid('contact_version_id').notNull(),
    commercialState: text('commercial_state').notNull(),
    recipientMinor: bigint('recipient_minor', { mode: 'number' }).notNull(),
    payerAllocation: jsonb('payer_allocation').notNull(),
    confirmationState: text('confirmation_state').notNull(),
    clearance: text('clearance').notNull(),
    keptReason: text('kept_reason'),
    /** Every path the facts met when Ops chose to carry the parcel. */
    keptPaths: text('kept_paths').array(),
    evidenceAttemptIds: uuid('evidence_attempt_ids').array().notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({
      name: 'delivery_run_approval_parcel_pkey',
      columns: [table.approvalId, table.orderId],
    }),
    foreignKey({
      name: 'delivery_run_approval_parcel_approval_fkey',
      columns: [table.approvalId, table.responsibleHubId],
      foreignColumns: [deliveryRunApproval.id, deliveryRunApproval.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_approval_parcel_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    check(
      'delivery_run_approval_parcel_clearance_closed',
      sql.raw(`"delivery_run_approval_parcel"."clearance" IN (${quoted(APPROVAL_CLEARANCES)})`),
    ),
    check(
      'delivery_run_approval_parcel_path_closed',
      sql.raw(
        `"delivery_run_approval_parcel"."kept_paths" IS NULL OR (cardinality("delivery_run_approval_parcel"."kept_paths") >= 1 AND "delivery_run_approval_parcel"."kept_paths" <@ ARRAY[${quoted(CARRY_PATH_VALUES)}]::text[])`,
      ),
    ),
    check(
      'delivery_run_approval_parcel_carry_facts',
      sql`(${table.clearance} = 'CARRIED') = (${table.keptReason} IS NOT NULL) AND (${table.keptReason} IS NULL) = (${table.keptPaths} IS NULL) AND cardinality(${table.evidenceAttemptIds}) >= 1`,
    ),
    check('delivery_run_approval_parcel_amount', sql`${table.recipientMinor} >= 0`),
  ],
);

/** An approval that was refused, with every violation and the facts judged (R4 §4.2 Q7): appended, never changed. */
export const deliveryRunApprovalAttempt = pgTable(
  'delivery_run_approval_attempt',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    attemptedBy: uuid('attempted_by').notNull(),
    attemptedAt: timestamp('attempted_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    violations: jsonb('violations').notNull(),
    facts: jsonb('facts').notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_run_approval_attempt_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    index('delivery_run_approval_attempt_run_idx').on(table.deliveryRunId, table.attemptedAt),
    check(
      'delivery_run_approval_attempt_shapes',
      sql`jsonb_typeof(${table.violations}) = 'array' AND jsonb_array_length(${table.violations}) >= 1 AND jsonb_typeof(${table.facts}) = 'array'`,
    ),
  ],
);
