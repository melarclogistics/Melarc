import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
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
import { recipientConfirmation } from './recipient-confirmation.schema.js';

/** Why a version was written: the confirmation opened, the records made before versions, or the writer that changed a fact. */
export const CONTACT_VERSION_CAUSES = [
  'OPENED',
  'BACKFILL',
  'RECIPIENT_CORRECTION',
  'TERMS_CHANGE',
  'PAYER_CORRECTION',
  // SLICE-002, tasks C5 and B5: the promised date moved (the system's rollover at the day's end, a routine reschedule on the call, or Ops's revision).
  'COMMITMENT_REVISION',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * One version of the facts a recipient's call is made about (SLICE-002, task B4): the official number, the destination in force (an approved change of
 * terms laid over it) and the committed date.
 *
 * - **Written when a fact changes and never changed or removed**: the version of an order is the one of the highest generation, so there is no
 *   pointer to keep in step and a number corrected back to what it was is a new version, never the old one revived.
 * - **Written by the database alone**: at the insert of the confirmation (`melarc.recipient_contact_version_open`), by the reconciliation the writers
 *   of those facts end with (`melarc.reconcile_recipient_confirmation`) and by the backfill of migration 0201.
 * - **A call names the version it was made about** (`recipient_contact_attempt.contact_version_id`); the application's login reads which version an
 *   order is at and never the number or the place it holds (column grants, migration 0200).
 */
export const recipientContactVersion = pgTable(
  'recipient_contact_version',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    generation: integer('generation').notNull(),
    officialPhone: text('official_phone'),
    destination: jsonb('destination').notNull(),
    committedDate: date('committed_date'),
    cause: text('cause').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_contact_version_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_contact_version_confirmation_fkey',
      columns: [table.orderId],
      foreignColumns: [recipientConfirmation.orderId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_contact_version_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    uniqueIndex('recipient_contact_version_generation_key').on(table.orderId, table.generation),
    // What an attempt's key names: a version of its own order.
    uniqueIndex('recipient_contact_version_id_order_key').on(table.id, table.orderId),
    check('recipient_contact_version_generation_positive', sql`${table.generation} >= 1`),
    check(
      'recipient_contact_version_cause_closed',
      sql.raw(`"recipient_contact_version"."cause" IN (${quoted(CONTACT_VERSION_CAUSES)})`),
    ),
  ],
);
