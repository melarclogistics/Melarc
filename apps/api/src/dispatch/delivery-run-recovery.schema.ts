import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { riderIdentity } from '../staff/rider-identity.schema.js';
import { deliveryRunReceipt } from './delivery-run-receipt.schema.js';
import { deliveryRun } from './delivery-run.schema.js';
import { parcelHold } from './parcel-hold.schema.js';

/** What a rider reports against the load it was shown (R4 §4.1 Q5, §4.2.1 Q3): a parcel missing, one it did not expect, one damaged (with photographs), or another fault. */
export const DISCREPANCY_KINDS = ['MISSING', 'UNEXPECTED', 'DAMAGED', 'OTHER'] as const;
export const DISCREPANCY_STATES = ['OPEN', 'RESOLVED'] as const;
/** What an identified unexpected parcel waits for before its report closes: its return to be verified, or its addition to the load. */
export const DISCREPANCY_PENDING_ACTIONS = ['RETURN', 'ADD'] as const;
/**
 * How a discrepancy was closed (the owner's words are pending: the proposed names, held in one place). Before the receipt: a missing parcel is taken off the load and held
 * (`REMOVED_AND_HELD`), a damaged one is taken off and isolated for Senior Ops (`ISOLATED_FOR_SENIOR`), an unexpected one is identified and goes back to its own assignment
 * (`IDENTIFIED_RETURNED`) or is to be added after the checks (`IDENTIFIED_TO_ADD`), another fault is noted. After the receipt: a verified outcome (`VERIFIED`), or the recall that
 * completed (`RECALLED`).
 */
export const DISCREPANCY_RESOLUTIONS = [
  'REMOVED_AND_HELD',
  'ISOLATED_FOR_SENIOR',
  'IDENTIFIED_RETURNED',
  'IDENTIFIED_TO_ADD',
  'RETURN_VERIFIED',
  'ADDED',
  'NOTED',
  'VERIFIED',
  'RECALLED',
] as const;
export const RECALL_STATES = ['OPEN', 'COMPLETED'] as const;
/** What became of a parcel of a recalled load: the hub verified it back, or a Senior Ops placed it under a hold as not recovered. */
export const RECALL_PARCEL_OUTCOMES = ['VERIFIED', 'HELD'] as const;
/** The most photographs one report may cite, a technical bound and never a rule of the business. */
export const MAX_DISCREPANCY_EVIDENCE = 5;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * A report against an approved load (SLICE-002, task D2 part 2; R4 §4.1 Q5, §4.2.1 Q3; AC-SLICE-002-62): **before the receipt** it ends the approval (the corrected list is a
 * new approval) and a parcel it names is Ops's to resolve; **after the receipt** it is a dispute: it is linked to the receipt, keeps the receipt and its recorder, and **blocks
 * the start** until a verified outcome or a recall. It is never a second acknowledgement and never a silent reversal.
 *
 * - **Written by `melarc.report_load_discrepancy` and closed by `melarc.resolve_load_discrepancy` (or by the recall that completes) alone**, as the system under `delivery_plan`; a
 *   report is never changed but by its closing, which is final.
 * - A parcel the report names is **a parcel of the load** (the approval's, before; the receipt's, after). A damaged one cites photographs (`evidence_ids`: stored records the
 *   reporting rider captured of that parcel); a count that matches proves nothing and is never a reason to close one.
 */
export const deliveryLoadDiscrepancy = pgTable(
  'delivery_load_discrepancy',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The approval the rider was acting on: the live one before the receipt, the receipt's own after it. */
    approvalId: uuid('approval_id').notNull(),
    /** Set when the report is a dispute of a receipt. */
    receiptId: uuid('receipt_id'),
    reportedBy: uuid('reported_by').notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    kind: text('kind').notNull(),
    /** The parcel of the load a missing or damaged report is about (an other-fault report may name one). */
    orderId: uuid('order_id'),
    /** What the rider read on a parcel it did not expect (its order reference as written): the identity is Ops's to establish. */
    parcelReference: text('parcel_reference'),
    note: text('note'),
    evidenceIds: uuid('evidence_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    state: text('state').notNull().default('OPEN'),
    resolution: text('resolution'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    /** The order an unexpected parcel was identified as. */
    identifiedOrderId: uuid('identified_order_id'),
    /** The hold a missing or damaged parcel was placed under. */
    parcelHoldId: uuid('parcel_hold_id'),
    /** What an identified unexpected parcel still waits for: its physical return to be verified (`RETURN`) or its addition through the checks (`ADD`). The report stays open until it has its evidence. */
    pendingAction: text('pending_action'),
    identifiedBy: uuid('identified_by'),
    identifiedAt: timestamp('identified_at', { withTimezone: true }),
    /** The reference of the physical verification that closed a return or found a parcel reported missing. */
    verificationReference: text('verification_reference'),
    /** When the report was handed to Senior Ops by the cancellation of its run: the report stays open. */
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    escalatedBy: uuid('escalated_by'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_load_discrepancy_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_load_discrepancy_receipt_fkey',
      columns: [table.receiptId, table.responsibleHubId],
      foreignColumns: [deliveryRunReceipt.id, deliveryRunReceipt.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_load_discrepancy_rider_fkey',
      columns: [table.reportedBy],
      foreignColumns: [riderIdentity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_load_discrepancy_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_load_discrepancy_hold_fkey',
      columns: [table.parcelHoldId],
      foreignColumns: [parcelHold.id],
    }).onDelete('restrict'),
    index('delivery_load_discrepancy_run_idx').on(table.deliveryRunId, table.reportedAt),
    // One open report of a kind for a parcel: a second report of the same parcel is the first one.
    uniqueIndex('delivery_load_discrepancy_one_open')
      .on(table.deliveryRunId, table.kind, table.orderId)
      .where(sql`${table.state} = 'OPEN' AND ${table.orderId} IS NOT NULL`),
    check(
      'delivery_load_discrepancy_kind_closed',
      sql.raw(`"delivery_load_discrepancy"."kind" IN (${quoted(DISCREPANCY_KINDS)})`),
    ),
    check(
      'delivery_load_discrepancy_state_closed',
      sql.raw(`"delivery_load_discrepancy"."state" IN (${quoted(DISCREPANCY_STATES)})`),
    ),
    check(
      'delivery_load_discrepancy_resolution_closed',
      sql.raw(
        `"delivery_load_discrepancy"."resolution" IS NULL OR "delivery_load_discrepancy"."resolution" IN (${quoted(DISCREPANCY_RESOLUTIONS)})`,
      ),
    ),
    check(
      'delivery_load_discrepancy_kind_facts',
      sql`(${table.kind} IN ('MISSING', 'DAMAGED') AND ${table.orderId} IS NOT NULL) OR (${table.kind} = 'UNEXPECTED' AND ${table.orderId} IS NULL AND ${table.parcelReference} IS NOT NULL) OR (${table.kind} = 'OTHER' AND ${table.note} IS NOT NULL)`,
    ),
    check(
      'delivery_load_discrepancy_damage_photographs',
      sql.raw(
        `"delivery_load_discrepancy"."kind" <> 'DAMAGED' OR (cardinality("delivery_load_discrepancy"."evidence_ids") BETWEEN 1 AND ${String(MAX_DISCREPANCY_EVIDENCE)})`,
      ),
    ),
    check(
      'delivery_load_discrepancy_pending_action_closed',
      sql`${table.pendingAction} IS NULL OR ${table.pendingAction} IN ('RETURN', 'ADD')`,
    ),
    check(
      'delivery_load_discrepancy_identified_facts',
      sql`(${table.pendingAction} IS NULL) = (${table.identifiedBy} IS NULL) AND (${table.pendingAction} IS NULL) = (${table.identifiedAt} IS NULL) AND (${table.pendingAction} IS NULL OR ${table.identifiedOrderId} IS NOT NULL)`,
    ),
    check(
      'delivery_load_discrepancy_escalated_facts',
      sql`(${table.escalatedAt} IS NULL) = (${table.escalatedBy} IS NULL)`,
    ),
    check(
      'delivery_load_discrepancy_resolved_facts',
      sql`(${table.state} = 'RESOLVED') = (${table.resolution} IS NOT NULL) AND (${table.state} = 'RESOLVED') = (${table.resolvedAt} IS NOT NULL) AND (${table.state} = 'RESOLVED') = (${table.resolvedBy} IS NOT NULL)`,
    ),
  ],
);

/**
 * The recall of a received load before its start (SLICE-002, task D2 part 2; R3 §3.2; AC-SLICE-002-66): **one for a receipt**, opened by the first request and repeated as the hub
 * verifies parcels back. While it is open the load is frozen (no start, no edit, no reissue) and the rider stays accountable for every parcel not yet verified. An escalation to
 * Senior Ops records the gap (`escalated_at`) and clears nothing. It completes only when every parcel is verified or a Senior Ops has held it as not recovered.
 */
export const deliveryRunRecall = pgTable(
  'delivery_run_recall',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    receiptId: uuid('receipt_id').notNull(),
    openedBy: uuid('opened_by').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    state: text('state').notNull().default('OPEN'),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    escalatedBy: uuid('escalated_by'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_run_recall_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_recall_receipt_fkey',
      columns: [table.receiptId, table.responsibleHubId],
      foreignColumns: [deliveryRunReceipt.id, deliveryRunReceipt.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('delivery_run_recall_receipt_key').on(table.receiptId),
    uniqueIndex('delivery_run_recall_open_key')
      .on(table.deliveryRunId)
      .where(sql`${table.state} = 'OPEN'`),
    uniqueIndex('delivery_run_recall_id_hub_key').on(table.id, table.responsibleHubId),
    check(
      'delivery_run_recall_state_closed',
      sql.raw(`"delivery_run_recall"."state" IN (${quoted(RECALL_STATES)})`),
    ),
    check(
      'delivery_run_recall_completed_facts',
      sql`(${table.state} = 'COMPLETED') = (${table.completedAt} IS NOT NULL) AND (${table.completedAt} IS NULL) = (${table.completedBy} IS NULL)`,
    ),
    check(
      'delivery_run_recall_escalated_facts',
      sql`(${table.escalatedAt} IS NULL) = (${table.escalatedBy} IS NULL)`,
    ),
  ],
);

/**
 * What became of one parcel of a recalled load: **verified back by an officer** (the officer, the moment and the reference of the verification) or **held by a Senior Ops** as not
 * recovered (the hold and its incident). Written once for a parcel and never changed: a parcel verified is verified, and the rider's accountability for a held one stays with the
 * hold until its recorded disposition.
 */
export const deliveryRunRecallParcel = pgTable(
  'delivery_run_recall_parcel',
  {
    recallId: uuid('recall_id').notNull(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    outcome: text('outcome').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** The reference of the verification (a counter's note, a bin label) or the incident the hold was opened under. */
    reference: text('reference').notNull(),
    parcelHoldId: uuid('parcel_hold_id'),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({
      name: 'delivery_run_recall_parcel_pkey',
      columns: [table.recallId, table.orderId],
    }),
    foreignKey({
      name: 'delivery_run_recall_parcel_recall_fkey',
      columns: [table.recallId, table.responsibleHubId],
      foreignColumns: [deliveryRunRecall.id, deliveryRunRecall.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_recall_parcel_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_recall_parcel_hold_fkey',
      columns: [table.parcelHoldId],
      foreignColumns: [parcelHold.id],
    }).onDelete('restrict'),
    check(
      'delivery_run_recall_parcel_outcome_closed',
      sql.raw(`"delivery_run_recall_parcel"."outcome" IN (${quoted(RECALL_PARCEL_OUTCOMES)})`),
    ),
    check(
      'delivery_run_recall_parcel_hold_facts',
      sql`(${table.outcome} = 'HELD') = (${table.parcelHoldId} IS NOT NULL)`,
    ),
    check('delivery_run_recall_parcel_reference', sql`length(btrim(${table.reference})) > 0`),
  ],
);
