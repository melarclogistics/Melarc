import { sql } from 'drizzle-orm';
import {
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
import { recipientContactAttempt } from './recipient-contact-attempt.schema.js';

/** The two reasons of a call that record a dispute the parcel is held for until it is resolved (R1 §1.6): a fee disputed and an order denied. */
export const DISPUTE_REASONS = ['FEE_DISPUTED', 'ORDER_DENIED'] as const;

/**
 * What an authorised person recorded to resolve one dispute (SLICE-002, the repair of the audit's H1; R1 §1.6): **a dispute holds its parcel from the
 * call that recorded it until a row of this table names that call**, whatever a later call says, whichever number the recipient has now and whichever
 * run the parcel is on. A later confirmation, a corrected number, a withdrawal of an approval or the removal of the stop resolves nothing.
 *
 * **Nothing writes this table yet.** The act that resolves a dispute (the Vendor's clarification of a denial, the payer change and fresh commercial
 * clearance of a fee) belongs to the holding area (task B9) and awaits the Product Owner's signature; its proposed row is in the plan. Until then
 * only a test fixture writes a row, so what is proved here is the reading of a resolution and never a way to make one. A row is kept as it was
 * written and never removed.
 */
export const recipientDisputeResolution = pgTable(
  'recipient_dispute_resolution',
  {
    /** The call that recorded the dispute. One resolution closes one dispute. */
    attemptId: uuid('attempt_id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    resolvedBy: uuid('resolved_by').notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    note: text('note').notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_dispute_resolution_attempt_fkey',
      columns: [table.attemptId],
      foreignColumns: [recipientContactAttempt.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_dispute_resolution_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_dispute_resolution_order_idx').on(table.orderId),
    check('recipient_dispute_resolution_note_not_blank', sql`length(btrim(${table.note})) > 0`),
  ],
);
