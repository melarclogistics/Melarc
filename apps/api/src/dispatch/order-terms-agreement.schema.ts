import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { orderTermsChange } from '../hub/order-terms-change.schema.js';
import { payerCorrection } from '../hub/payer-correction.schema.js';
import { recipientContactVersion } from './recipient-contact-version.schema.js';

/** Who agrees to a dearer change: the payer whose share rises. Only the recipient's agreement is recorded here (the Vendor's consent is given at the decision: `order_terms_change.vendor_consent`, `payer_correction.vendor_consent`). */
export const TERMS_AGREEMENT_PAYERS = ['RECIPIENT'] as const;

/**
 * The channels an officer may record an agreement as received over, **told as they were** (the owner's decision 1 of 22 December 2026): a phone call and a message on WhatsApp are two things, and a record of
 * one is never the other. No integration, screenshot, recording, code or upload is part of it: the officer who received the agreement says how.
 */
export const TERMS_AGREEMENT_CHANNELS = ['PHONE_CALL', 'WHATSAPP'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * **What an officer recorded of a payer's agreement to a dearer change** (SLICE-002, the owner's decisions 1 and 7 of 22 December 2026, migration `0264`): the evidence that lets the approval of a change that raises
 * the recipient's share take effect when **no call of the delivery** carries the agreement (a correction an officer makes on their own, a place or a day nobody asked for on a call, or a call that never said the amount).
 *
 * - **It is financial consent only.** It confirms nothing about delivery (the parcel's call, its code and its checkpoint are as they were), and it is no call: no attempt, no rider evidence and no claim of one is made.
 * - **It is for one change and its exact terms**: the change, the recipient's own new amount, the terms the checker reviews (`terms_digest`, the database's) and the version of the recipient's facts in force. A later
 *   material change (another amount, another request, other facts) is another change or a version that moved, and the record then stands for nothing.
 * - **Who, how, when**: the payer's role (`RECIPIENT`), the channel the officer received it over (`PHONE_CALL` or `WHATSAPP`, never the one for the other), the authenticated officer who recorded it and the database's
 *   own time. It is never changed or removed: a version of the facts that moved, or a refusal or a dispute of the price said since, ends its standing and the officer records another (the one that stands is the latest that
 *   nothing has overtaken, `melarc.agreement_standing`), and the officer who decides the change is not the one who recorded the agreement it rests on, unless a Platform Admin.
 * - **For a repricing or for a payer correction** (migration `0266`, the review of PR #158, finding 1): the same record, the same channels, the same separation of duties and the same standing, for the other
 *   route by which a payer's share can rise. A correction moves who pays a price that stays the same, and the recipient who is made to pay what the Vendor paid has agreed to it as the recipient of a repricing has.
 *   Exactly one of `change_id` and `correction_id` names what the record is for (`order_terms_agreement_one_subject`), and for a correction `terms_digest` is the database's digest of the proposal it was made for.
 * - Written only by `melarc.record_terms_agreement` and `melarc.record_correction_agreement`; read only by the functions that judge the approval (`melarc.agreement_standing`,
 *   `melarc.correction_agreement_standing`), as the owner; no login holds a grant on it.
 */
export const orderTermsAgreement = pgTable(
  'order_terms_agreement',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The repricing the record is for; null for a record made for a payer correction. */
    changeId: uuid('change_id'),
    /** The payer correction the record is for; null for a record made for a repricing. */
    correctionId: uuid('correction_id'),
    agreedBy: text('agreed_by').notNull().default('RECIPIENT'),
    channel: text('channel').notNull(),
    /** The recipient's own amount after the change, in pesewas: exactly the share the change proposes for them. */
    recipientAmountMinor: bigint('recipient_amount_minor', { mode: 'number' }).notNull(),
    /**
     * The version of the recipient's facts in force when it was recorded (told by the database): a version that moved since makes the record stand for nothing. **Null for an order whose confirmation is not opened yet** (it has no
     * version): the record then stands while the order has none, and stands for nothing once its first version is written.
     */
    baseVersionId: uuid('base_version_id'),
    /** The digest of the terms the checker reviews, copied from the change by the database. */
    termsDigest: text('terms_digest').notNull(),
    /** The authenticated officer who recorded it (the database takes it from the session, never from a request). */
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'order_terms_agreement_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'order_terms_agreement_change_fkey',
      columns: [table.changeId],
      foreignColumns: [orderTermsChange.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'order_terms_agreement_base_version_fkey',
      columns: [table.baseVersionId, table.orderId],
      foreignColumns: [recipientContactVersion.id, recipientContactVersion.orderId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'order_terms_agreement_correction_fkey',
      columns: [table.correctionId],
      foreignColumns: [payerCorrection.id],
    }).onDelete('restrict'),
    // More than one record may exist for a change (a refusal said since ends one, and the officer records another); the one that stands is the latest that nothing has overtaken (`melarc.agreement_standing`).
    index('order_terms_agreement_change_idx').on(table.changeId, table.recordedAt),
    // The same for a payer correction (`melarc.correction_agreement_standing`).
    index('order_terms_agreement_correction_idx').on(table.correctionId, table.recordedAt),
    check(
      'order_terms_agreement_one_subject',
      sql`num_nonnulls(${table.changeId}, ${table.correctionId}) = 1`,
    ),
    check(
      'order_terms_agreement_payer_closed',
      sql.raw(`"order_terms_agreement"."agreed_by" IN (${quoted(TERMS_AGREEMENT_PAYERS)})`),
    ),
    check(
      'order_terms_agreement_channel_closed',
      sql.raw(`"order_terms_agreement"."channel" IN (${quoted(TERMS_AGREEMENT_CHANNELS)})`),
    ),
    check('order_terms_agreement_amount', sql`${table.recipientAmountMinor} > 0`),
  ],
);
