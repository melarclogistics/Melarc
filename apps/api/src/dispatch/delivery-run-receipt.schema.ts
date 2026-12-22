import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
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
import { deliveryRunApproval } from './delivery-run-approval.schema.js';
import { deliveryRun } from './delivery-run.schema.js';
import { deliveryStop } from './delivery-stop.schema.js';

export const RECEIPT_METHODS = ['RIDER', 'OPS_ASSISTED'] as const;
export const RECEIPT_STATES = ['ACTIVE', 'RECALLED'] as const;
/** How Ops had the rider's own word: the rider in person or on a call to the officer. A supervisor's word is neither. */
export const ASSISTED_CONFIRMATION_METHODS = ['IN_PERSON', 'PHONE_CALL'] as const;
/** The only reasons an officer may record a receipt for the rider: a connectivity loss or a temporary technical problem. */
export const ASSISTED_REASONS = ['CONNECTIVITY_LOSS', 'TEMPORARY_TECHNICAL_PROBLEM'] as const;
/** The state a parcel held before the receipt, which a recall restores it to. */
export const RECEIPT_PREVIOUS_STATES = [
  'READY_FOR_DISPATCH',
  'AWAITING_RECIPIENT_CONFIRMATION',
] as const;
export const CUSTODY_STATES = [
  'EXPECTED',
  'COLLECTED_BY_RIDER',
  'HANDED_TO_HUB',
  'RECONCILED',
  'EXCEPTION_OPEN',
  'RESOLVED',
] as const;
/** Why an expectation was resolved without cash (state-machines.md §16.3, proposed): only a recall is this slice's. */
export const CUSTODY_RESOLUTION_REASONS = [
  'RECALLED',
  'PAID_NOT_BY_CASH',
  'UNDELIVERED_RETURNED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The receipt of an approved load (SLICE-002, task D2; R3 §3.2, R4 §4.2, §4.2.1): **the commit**. The assigned rider acknowledges the exact list Ops
 * approved, or an officer records the rider's own direct word for a connectivity loss or a temporary technical problem; the run is dispatched, its
 * orders assigned and its amounts recorded in the same transaction (`melarc.receive_delivery_run_load`).
 *
 * - **One receipt for one approval** (a unique key), whoever asks and however often: a retry, a simultaneous request and an officer's act after the
 *   rider's are answered with the receipt that exists and its **actual recorder**. At most one is active for a run; a recall marks it `RECALLED` and
 *   keeps it, and a reissue is a new approval and a new receipt.
 * - Written by the database's function alone and never changed but by the recall's mark. The rider reads its own receipt of the run it holds.
 */
export const deliveryRunReceipt = pgTable(
  'delivery_run_receipt',
  {
    id: uuid('id').primaryKey(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    approvalId: uuid('approval_id').notNull(),
    riderId: uuid('rider_id').notNull(),
    method: text('method').notNull(),
    recordedByType: text('recorded_by_type').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    confirmationMethod: text('confirmation_method'),
    assistedReason: text('assisted_reason'),
    /** The digest of the facts of the load the act was made on. */
    reviewToken: text('review_token').notNull(),
    parcelCount: integer('parcel_count').notNull(),
    /** The transaction's own moment: the proof that a move of a run, a stop or an order stands beside its receipt. */
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    state: text('state').notNull().default('ACTIVE'),
    recalledAt: timestamp('recalled_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'delivery_run_receipt_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_receipt_approval_fkey',
      columns: [table.approvalId, table.responsibleHubId],
      foreignColumns: [deliveryRunApproval.id, deliveryRunApproval.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('delivery_run_receipt_approval_key').on(table.approvalId),
    uniqueIndex('delivery_run_receipt_active_key')
      .on(table.deliveryRunId)
      .where(sql`${table.state} = 'ACTIVE'`),
    // The target of the parcels' key to their receipt and its hub.
    uniqueIndex('delivery_run_receipt_id_hub_key').on(table.id, table.responsibleHubId),
    index('delivery_run_receipt_run_idx').on(table.deliveryRunId, table.receivedAt),
    check(
      'delivery_run_receipt_method_closed',
      sql.raw(`"delivery_run_receipt"."method" IN (${quoted(RECEIPT_METHODS)})`),
    ),
    check(
      'delivery_run_receipt_state_closed',
      sql.raw(`"delivery_run_receipt"."state" IN (${quoted(RECEIPT_STATES)})`),
    ),
    check(
      'delivery_run_receipt_recorder_facts',
      sql`(${table.method} = 'RIDER') = (${table.recordedByType} = 'RIDER') AND ${table.recordedByType} IN ('RIDER', 'STAFF')`,
    ),
    check(
      'delivery_run_receipt_assisted_facts',
      sql.raw(
        `("delivery_run_receipt"."method" = 'OPS_ASSISTED') = ("delivery_run_receipt"."confirmation_method" IS NOT NULL) AND ("delivery_run_receipt"."confirmation_method" IS NULL) = ("delivery_run_receipt"."assisted_reason" IS NULL) AND ("delivery_run_receipt"."confirmation_method" IS NULL OR "delivery_run_receipt"."confirmation_method" IN (${quoted(ASSISTED_CONFIRMATION_METHODS)})) AND ("delivery_run_receipt"."assisted_reason" IS NULL OR "delivery_run_receipt"."assisted_reason" IN (${quoted(ASSISTED_REASONS)}))`,
      ),
    ),
    check('delivery_run_receipt_parcels', sql`${table.parcelCount} >= 1`),
    check(
      'delivery_run_receipt_recall_facts',
      sql`(${table.state} = 'RECALLED') = (${table.recalledAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * One parcel of a receipt: the state the order held before it (what a recall returns it to), whether it left conditionally, and the amount the recipient
 * owes at the door as the receipt recorded it. The lifecycle columns are written once, beside the act that makes each move: a recall's restoration, a
 * parcel not recovered, the start's departure. **The amount and the payer split are a snapshot and are never changed.** The rider never reads this
 * table: its split holds the delivery fee.
 */
export const deliveryRunReceiptParcel = pgTable(
  'delivery_run_receipt_parcel',
  {
    receiptId: uuid('receipt_id').notNull(),
    orderId: uuid('order_id').notNull(),
    stopId: uuid('stop_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    previousFulfilmentState: text('previous_fulfilment_state').notNull(),
    conditional: boolean('conditional').notNull(),
    recipientMinor: integer('recipient_minor').notNull(),
    payerAllocation: jsonb('payer_allocation').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    restoredTo: text('restored_to'),
    notRecoveredAt: timestamp('not_recovered_at', { withTimezone: true }),
    departedAt: timestamp('departed_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({
      name: 'delivery_run_receipt_parcel_pkey',
      columns: [table.receiptId, table.orderId],
    }),
    foreignKey({
      name: 'delivery_run_receipt_parcel_receipt_fkey',
      columns: [table.receiptId, table.responsibleHubId],
      foreignColumns: [deliveryRunReceipt.id, deliveryRunReceipt.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_receipt_parcel_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'delivery_run_receipt_parcel_stop_fkey',
      columns: [table.stopId],
      foreignColumns: [deliveryStop.id],
    }).onDelete('restrict'),
    index('delivery_run_receipt_parcel_order_idx').on(table.orderId),
    check(
      'delivery_run_receipt_parcel_previous_closed',
      sql.raw(
        `"delivery_run_receipt_parcel"."previous_fulfilment_state" IN (${quoted(RECEIPT_PREVIOUS_STATES)})`,
      ),
    ),
    check(
      'delivery_run_receipt_parcel_restored_closed',
      sql.raw(
        `("delivery_run_receipt_parcel"."restored_at" IS NULL) = ("delivery_run_receipt_parcel"."restored_to" IS NULL) AND ("delivery_run_receipt_parcel"."restored_to" IS NULL OR "delivery_run_receipt_parcel"."restored_to" IN (${quoted(RECEIPT_PREVIOUS_STATES)}))`,
      ),
    ),
    check(
      'delivery_run_receipt_parcel_one_outcome',
      sql`num_nonnulls(${table.restoredAt}, ${table.notRecoveredAt}, ${table.departedAt}) <= 1`,
    ),
    check('delivery_run_receipt_parcel_amount', sql`${table.recipientMinor} >= 0`),
  ],
);

/**
 * The amount a rider is to collect at the door for one issue of a parcel (SLICE-002, task D2; domain-model.md §6.11, state-machines.md §16.3, decision
 * D-02-43): **an expectation, not cash**. Written at the receipt, once for each parcel whose recipient owes an amount, as a snapshot that is never
 * recomputed; it creates no custody and moves no money. **At most one is live for a parcel** (a unique key), earlier ones are kept; a recall that
 * verifies the parcel back resolves it (`RECALLED`, proposed and unsigned), and a parcel not handed back keeps it open beside its hold. The collection
 * and every later state are `SLICE-003`'s and the cash owner's. Read by staff of the hub; **the rider never reads it** (the split holds the fee).
 */
export const riderCashCustody = pgTable(
  'rider_cash_custody',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The rider who holds it. Not read from the run: the cash follows the person. */
    riderId: uuid('rider_id').notNull(),
    deliveryRunId: uuid('delivery_run_id').notNull(),
    /** The issue: the receipt this expectation was written for. */
    receiptId: uuid('receipt_id').notNull(),
    expectedMinor: integer('expected_minor').notNull(),
    payerAllocation: jsonb('payer_allocation').notNull(),
    /** Whether the parcel left the hub conditionally (not confirmed by its recipient). */
    conditional: boolean('conditional').notNull().default(false),
    state: text('state').notNull().default('EXPECTED'),
    collectedMinor: integer('collected_minor'),
    cashReceiptIds: uuid('cash_receipt_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    cashHandoverId: uuid('cash_handover_id'),
    collectedAt: timestamp('collected_at', { withTimezone: true }),
    resolutionReasonCode: text('resolution_reason_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'rider_cash_custody_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'rider_cash_custody_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'rider_cash_custody_receipt_fkey',
      columns: [table.receiptId, table.responsibleHubId],
      foreignColumns: [deliveryRunReceipt.id, deliveryRunReceipt.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('rider_cash_custody_live_key')
      .on(table.orderId)
      .where(
        sql`${table.state} IN ('EXPECTED', 'COLLECTED_BY_RIDER', 'HANDED_TO_HUB', 'EXCEPTION_OPEN')`,
      ),
    uniqueIndex('rider_cash_custody_issue_key').on(table.receiptId, table.orderId),
    index('rider_cash_custody_rider_idx').on(table.riderId, table.state),
    check(
      'rider_cash_custody_state_closed',
      sql.raw(`"rider_cash_custody"."state" IN (${quoted(CUSTODY_STATES)})`),
    ),
    check('rider_cash_custody_amount', sql`${table.expectedMinor} > 0`),
    check(
      'rider_cash_custody_resolution_facts',
      sql.raw(
        `("rider_cash_custody"."state" = 'RESOLVED') = ("rider_cash_custody"."resolution_reason_code" IS NOT NULL) AND ("rider_cash_custody"."resolution_reason_code" IS NULL OR "rider_cash_custody"."resolution_reason_code" IN (${quoted(CUSTODY_RESOLUTION_REASONS)}))`,
      ),
    ),
  ],
);
