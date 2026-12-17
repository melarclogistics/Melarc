import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { CONTACT_ACTOR_TYPES } from './recipient-contact-attempt.schema.js';

export const CLAIM_END_REASONS = [
  'CALLED',
  'EXPIRED',
  'TAKEN_OVER',
  'RENEWED',
  'REASSIGNED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * Who is calling a recipient (SLICE-002, task B6; R1 §1.1, R6 §6.2): a short marker on an order so that two people do not ring one recipient, which
 * an officer may take over. It blocks no call and confirms nothing. One live marker for an order; it ends by the call, its expiry, a takeover, a
 * renewal or the replacement of the rider it marked, and is never removed.
 */
export const recipientCallClaim = pgTable(
  'recipient_call_claim',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    claimedByActorType: text('claimed_by_actor_type').notNull(),
    claimedBy: uuid('claimed_by').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    takeover: boolean('takeover').notNull().default(false),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endedReason: text('ended_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_call_claim_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    uniqueIndex('recipient_call_claim_live_key')
      .on(table.orderId)
      .where(sql`${table.endedAt} IS NULL`),
    index('recipient_call_claim_order_idx').on(table.orderId, table.claimedAt),
    check(
      'recipient_call_claim_actor_type_closed',
      sql.raw(`"recipient_call_claim"."claimed_by_actor_type" IN (${quoted(CONTACT_ACTOR_TYPES)})`),
    ),
    check('recipient_call_claim_lasts', sql`${table.expiresAt} > ${table.claimedAt}`),
    check(
      'recipient_call_claim_end_facts',
      sql`(${table.endedAt} IS NULL) = (${table.endedReason} IS NULL)`,
    ),
    check(
      'recipient_call_claim_end_reason_closed',
      sql.raw(
        `"recipient_call_claim"."ended_reason" IS NULL OR "recipient_call_claim"."ended_reason" IN (${quoted(CLAIM_END_REASONS)})`,
      ),
    ),
  ],
);
