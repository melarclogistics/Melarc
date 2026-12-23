import {
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { orderContact } from './order-contact.schema.js';
import { recipientContactAttempt } from './recipient-contact-attempt.schema.js';

/**
 * **Who answered a call that agreed nothing** (SLICE-002, the independent review of PR #158 of 23 December 2026, finding 3; migration `0267`): a call recorded as *No arrangement agreed* that a receiver the recipient
 * named answered, kept as the history it is. A receiver named on such a call spoke; the recipient did not, and nothing was agreed by anyone.
 *
 * - **It is staff-only history, never an agreement.** It is no `recipient_agreement` (that is a promise a change may rest on, `melarc.consenting_agreement`), it moves no state, date, fee, notice, hold, refusal or
 *   confirmation, and no Rider, Vendor or public read of it exists. A parcel held for arrangement stays held and undated, with its reason and its age as they were (D-02-56), and the attempt is recorded as it always was.
 * - **One for a call**, of a receiver who was an active designated receiver of that parcel when the call was recorded, by the officer who made the call (the database takes it from the session); a call that records
 *   nobody here says nothing of who answered, and is never told as the recipient's.
 * - Written only by `melarc.record_call_speaker` (after the call, in its transaction); never changed or removed.
 */
export const recipientCallSpeaker = pgTable(
  'recipient_call_speaker',
  {
    attemptId: uuid('attempt_id').primaryKey().notNull(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    receiverContactId: uuid('receiver_contact_id').notNull(),
    /** The officer who made the call (the database takes it from the session, never from a request). */
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_call_speaker_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_call_speaker_attempt_fkey',
      columns: [table.attemptId, table.orderId],
      foreignColumns: [recipientContactAttempt.id, recipientContactAttempt.orderId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_call_speaker_receiver_fkey',
      columns: [table.receiverContactId, table.orderId, table.responsibleHubId],
      foreignColumns: [orderContact.id, orderContact.orderId, orderContact.responsibleHubId],
    }).onDelete('restrict'),
    index('recipient_call_speaker_order_idx').on(table.orderId, table.recordedAt),
  ],
);
