import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';

/** Why a held parcel was given a follow-up: a reminder to Ops, or Round 6.2's *flag for dispatch review*. Neither gives any dispatch authority. */
export const HOLD_FOLLOW_UP_PURPOSES = ['FOLLOW_UP', 'DISPATCH_REVIEW'] as const;
/** Why a record entered the senior queue: the three an officer states, and the two the clock states (D-02-13). The words shown are the owner's. */
export const ESCALATION_REASONS = [
  'NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE',
  'RECIPIENT_NO_DATE',
  'ADDRESS_UNRESOLVED',
  'HOLD_REVIEW_14_DAYS',
  'HOLD_EXTENSION_EXPIRED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/** A follow-up an officer set on a held parcel (SLICE-002, B9): appended, the latest of the current hold standing; never a delivery date and never an authority. */
export const recipientHoldFollowUp = pgTable(
  'recipient_hold_follow_up',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    purpose: text('purpose').notNull(),
    followUpDate: date('follow_up_date'),
    note: text('note').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_hold_follow_up_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_hold_follow_up_order_idx').on(table.orderId, table.recordedAt),
    check(
      'recipient_hold_follow_up_purpose_closed',
      sql.raw(`"recipient_hold_follow_up"."purpose" IN (${quoted(HOLD_FOLLOW_UP_PURPOSES)})`),
    ),
    check(
      'recipient_hold_follow_up_dated',
      sql`${table.purpose} <> 'FOLLOW_UP' OR ${table.followUpDate} IS NOT NULL`,
    ),
    check('recipient_hold_follow_up_note_not_blank', sql`length(btrim(${table.note})) > 0`),
  ],
);

/** One entry into the senior queue (SLICE-002, B2): by an officer's judgement, or by the clock (no officer). Appended; a call by Senior Ops is its exit. */
export const recipientEscalation = pgTable(
  'recipient_escalation',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    reasonCode: text('reason_code').notNull(),
    note: text('note'),
    escalatedBy: uuid('escalated_by'),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }).notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_escalation_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_escalation_order_idx').on(table.orderId, table.escalatedAt),
    check(
      'recipient_escalation_reason_closed',
      sql.raw(`"recipient_escalation"."reason_code" IN (${quoted(ESCALATION_REASONS)})`),
    ),
    check(
      'recipient_escalation_officer_note',
      sql`${table.escalatedBy} IS NULL OR length(btrim(coalesce(${table.note}, ''))) > 0`,
    ),
  ],
);

/** **The one extension of a parcel's hold** (SLICE-002, B2; D-02-13 (f), D-02-40 (e)): one row for an order, ever, so a second is refused even when two ask at once. */
export const recipientHoldExtension = pgTable(
  'recipient_hold_extension',
  {
    orderId: uuid('order_id').primaryKey(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    reason: text('reason').notNull(),
    vendorAgreement: text('vendor_agreement').notNull(),
    approvedBy: uuid('approved_by').notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    /** The deadline the extension is measured from, kept so that a late approval is visible. */
    originalDeadline: date('original_deadline').notNull(),
    expiresOn: date('expires_on').notNull(),
    lateApproval: boolean('late_approval').notNull(),
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    /** Whether the new date's extra days were still open when it was approved (null on a grant made before `0229`, which the judgement derives). */
    dateRelief: boolean('date_relief'),
    /** The last service date a new day may be agreed for, inclusive, in Accra: fixed at approval and never recalculated from a later setting. */
    deliveryDateLimit: date('delivery_date_limit'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_hold_extension_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_hold_extension_hub_idx').on(table.responsibleHubId, table.expiresOn),
    check(
      'recipient_hold_extension_facts',
      sql`length(btrim(${table.reason})) > 0 AND length(btrim(${table.vendorAgreement})) > 0 AND ${table.expiresOn} > ${table.originalDeadline}`,
    ),
  ],
);

/** How many parcels a check of the holding area may carry over to try again because another writer held them: beyond it the check stops at the first one it could not keep, and takes it up next time. */
export const HOLD_CLOCK_RETRY_MAX = 100;

/**
 * **Where the check of the holding area stopped** (one row, ever): the cycle continues after the last parcel it took, so that every held parcel is reached however many there are; a restart resumes, a
 * parcel another writer held is tried again, and the end of a cycle starts the next one. Its lock is what keeps two workers from checking the same parcels at once.
 */
export const recipientHoldClock = pgTable(
  'recipient_hold_clock',
  {
    id: integer('id').primaryKey(),
    afterOrderId: uuid('after_order_id'),
    retryOrderIds: uuid('retry_order_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    cycleStartedAt: timestamp('cycle_started_at', { withTimezone: true }),
    cycleCompletedAt: timestamp('cycle_completed_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    check('recipient_hold_clock_one_row', sql`${table.id} = 1`),
    check(
      'recipient_hold_clock_retries_bounded',
      sql.raw(
        `cardinality("recipient_hold_clock"."retry_order_ids") <= ${String(HOLD_CLOCK_RETRY_MAX)}`,
      ),
    ),
  ],
);

/**
 * **The two-party way back from a refusal** (SLICE-002, B9 and B3; R1 section 1.6): the recipient's fresh agreement and the Vendor's confirmation, recorded in either order; when both are in, the refusal is
 * answered and the parcel returns to the call. A Vendor's request alone never lifts a refusal.
 */
export const recipientRefusalReinstatement = pgTable(
  'recipient_refusal_reinstatement',
  {
    attemptId: uuid('attempt_id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    recipientAgreedAt: timestamp('recipient_agreed_at', { withTimezone: true }),
    recipientRecordedBy: uuid('recipient_recorded_by'),
    recipientNote: text('recipient_note'),
    vendorConfirmedAt: timestamp('vendor_confirmed_at', { withTimezone: true }),
    vendorRecordedBy: uuid('vendor_recorded_by'),
    vendorNote: text('vendor_note'),
    reinstatedAt: timestamp('reinstated_at', { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_refusal_reinstatement_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_refusal_reinstatement_order_idx').on(table.orderId),
    check(
      'recipient_refusal_reinstatement_recipient_together',
      sql`(${table.recipientAgreedAt} IS NULL) = (${table.recipientRecordedBy} IS NULL)`,
    ),
    check(
      'recipient_refusal_reinstatement_vendor_together',
      sql`(${table.vendorConfirmedAt} IS NULL) = (${table.vendorRecordedBy} IS NULL)`,
    ),
    check(
      'recipient_refusal_reinstatement_both',
      sql`${table.reinstatedAt} IS NULL OR (${table.recipientAgreedAt} IS NOT NULL AND ${table.vendorConfirmedAt} IS NOT NULL)`,
    ),
  ],
);

/** What a Vendor may tell Melarc to do about a held parcel (SLICE-002, B3; D-02-20 (i)). A note alone is none of these, and recording one acts on nothing. */
export const VENDOR_HOLD_INSTRUCTION_TYPES = [
  'RETURN_REQUESTED',
  'RESOLUTION_CONFIRMED',
  'FEE_COVERED',
  'MORE_TIME_REQUESTED',
] as const;
/** Where a contact instruction came from: the Vendor's portal, or what an officer received outside the app. */
export const CONTACT_INSTRUCTION_SOURCES = [
  'PORTAL',
  'WHATSAPP',
  'TELEPHONE',
  'SMS_REPLY',
] as const;
export const CONTACT_INSTRUCTION_KINDS = [
  'CORRECTED_NUMBER',
  'ALTERNATIVE_CONTACT',
  'DIRECTIONS_HELPER',
  'CLARIFICATION',
  'NOTE',
  'NO_FURTHER_INFORMATION',
] as const;

/** A Vendor's instruction about its own held parcel: appended, shown to Ops, never acting by itself. */
export const vendorHoldInstruction = pgTable(
  'vendor_hold_instruction',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    vendorOrganizationId: uuid('vendor_organization_id').notNull(),
    instructionType: text('instruction_type').notNull(),
    note: text('note'),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'vendor_hold_instruction_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('vendor_hold_instruction_order_idx').on(table.orderId, table.recordedAt),
    check(
      'vendor_hold_instruction_type_closed',
      sql.raw(
        `"vendor_hold_instruction"."instruction_type" IN (${quoted(VENDOR_HOLD_INSTRUCTION_TYPES)})`,
      ),
    ),
  ],
);

/**
 * **What a sender told Melarc about the recipient's contact** (SLICE-002, B3; D-02-51): from the portal or received by an officer on WhatsApp, the telephone or an SMS reply, all of the same weight. It changes
 * nothing: an officer applies it by the existing act, which links it to what it made (`applied_*`, written once).
 */
export const contactInstruction = pgTable(
  'contact_instruction',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    fromName: text('from_name'),
    fromRole: text('from_role'),
    contactNumber: text('contact_number'),
    contactName: text('contact_name'),
    note: text('note'),
    recordedByType: text('recorded_by_type').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    appliedBy: uuid('applied_by'),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    /** What the applying act made: the contact kept, or the version of the facts the correction wrote. */
    appliedRecordId: uuid('applied_record_id'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'contact_instruction_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('contact_instruction_order_idx').on(table.orderId, table.recordedAt),
    check(
      'contact_instruction_source_closed',
      sql.raw(`"contact_instruction"."source" IN (${quoted(CONTACT_INSTRUCTION_SOURCES)})`),
    ),
    check(
      'contact_instruction_kind_closed',
      sql.raw(`"contact_instruction"."kind" IN (${quoted(CONTACT_INSTRUCTION_KINDS)})`),
    ),
    check(
      'contact_instruction_recorder',
      sql`${table.recordedByType} IN ('STAFF', 'VENDOR') AND (${table.recordedByType} = 'VENDOR') = (${table.source} = 'PORTAL')`,
    ),
    check(
      'contact_instruction_number',
      sql`${table.contactNumber} IS NULL OR ${table.contactNumber} ~ '^\\+[1-9][0-9]{7,14}$'`,
    ),
    check(
      'contact_instruction_applied_together',
      sql`(${table.appliedBy} IS NULL) = (${table.appliedAt} IS NULL) AND (${table.appliedRecordId} IS NULL OR ${table.appliedAt} IS NOT NULL)`,
    ),
  ],
);
