import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
import { orderContact } from './order-contact.schema.js';
import { recipientContactAttempt } from './recipient-contact-attempt.schema.js';
import { recipientContactVersion } from './recipient-contact-version.schema.js';

/** Who gave the agreement on a call: the recipient, or a receiver the recipient had named (never a helper, a sender or an unverified answerer). */
export const AGREEMENT_SPEAKERS = ['RECIPIENT', 'DESIGNATED_RECEIVER'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * **What one call agreed** (SLICE-002, Batch 5 correction; the Product Owner, 16 December 2026: one conversation can settle a change of place): the call, who spoke, the version of the facts the call was about,
 * the day, the exact destination and the terms the recipient was told. **It is linked to the facts that later take effect exactly as agreed** (`applied_version_id`), by the reconciliation alone, without any
 * change of the call itself: an agreement that the applied facts do not match exactly (another place, day, receiver or amount, or a change in between) is never applied, and the parcel is called again.
 */
export const recipientAgreement = pgTable(
  'recipient_agreement',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    agreedBy: text('agreed_by').notNull(),
    receiverContactId: uuid('receiver_contact_id'),
    /** The recorder's assessment that the place is workable on the day's route; never a time of day. */
    routeWorkable: boolean('route_workable'),
    serviceDate: date('service_date').notNull(),
    destination: jsonb('destination').notNull(),
    /** The amount the recipient was told it would pay, where the call spoke of money. */
    recipientAmountMinor: bigint('recipient_amount_minor', { mode: 'number' }),
    /** The recipient's own amount in force when the call was recorded, written by the database: a call that spoke of no money agrees to nothing higher. */
    amountInForceMinor: bigint('amount_in_force_minor', { mode: 'number' }),
    baseVersionId: uuid('base_version_id').notNull(),
    appliedVersionId: uuid('applied_version_id'),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_agreement_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_agreement_attempt_fkey',
      columns: [table.attemptId, table.orderId],
      foreignColumns: [recipientContactAttempt.id, recipientContactAttempt.orderId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_agreement_receiver_fkey',
      columns: [table.receiverContactId, table.orderId, table.responsibleHubId],
      foreignColumns: [orderContact.id, orderContact.orderId, orderContact.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_agreement_base_version_fkey',
      columns: [table.baseVersionId, table.orderId],
      foreignColumns: [recipientContactVersion.id, recipientContactVersion.orderId],
    }).onDelete('restrict'),
    unique('recipient_agreement_attempt_key').on(table.attemptId),
    index('recipient_agreement_order_idx').on(table.orderId, table.recordedAt),
    check(
      'recipient_agreement_speaker_closed',
      sql.raw(`"recipient_agreement"."agreed_by" IN (${quoted(AGREEMENT_SPEAKERS)})`),
    ),
    check(
      'recipient_agreement_receiver_named',
      sql`(${table.agreedBy} = 'DESIGNATED_RECEIVER') <= (${table.receiverContactId} IS NOT NULL)`,
    ),
    check(
      'recipient_agreement_destination',
      sql`jsonb_typeof(${table.destination}) = 'object' AND length(btrim(coalesce(${table.destination} ->> 'address', ''))) > 0`,
    ),
    check(
      'recipient_agreement_amount',
      sql`${table.recipientAmountMinor} IS NULL OR ${table.recipientAmountMinor} >= 0`,
    ),
    check(
      'recipient_agreement_amount_in_force',
      sql`${table.amountInForceMinor} IS NULL OR ${table.amountInForceMinor} >= 0`,
    ),
    check(
      'recipient_agreement_applied_together',
      sql`(${table.appliedVersionId} IS NULL) = (${table.appliedAt} IS NULL)`,
    ),
  ],
);
