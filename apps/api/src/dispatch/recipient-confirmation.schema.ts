import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { hub } from '../platform/database/schema/reference-data.js';

export const RECIPIENT_CONFIRMATION_STATES = [
  'AWAITING_ATTEMPT',
  'ATTEMPTED_NO_ANSWER',
  'CONFIRMED',
  'DETAILS_CORRECTION_REQUIRED',
  'REFUSED',
  'ESCALATED',
  'MAX_ATTEMPTS_REACHED',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The recipient confirmation of a doorstep order: the one canonical record of the `PRE_DISPATCH` call, whoever makes it (SLICE-002, task A2;
 * domain-model.md section 6.10 `RecipientConfirmation`; state-machines.md section 11; data-scope-registry.md `RecipientConfirmation`;
 * features/dispatch/recipient-confirmation.md).
 *
 * - **One per doorstep order, made when the hub closes the intake** (state-machines.md section 9, `→ AWAITING_RECIPIENT_CONFIRMATION`:
 *   *Intake CLOSED; lane = DOORSTEP*): `melarc.close_intake` writes it in the transaction of the close (migration 0173), for the orders the close
 *   counts; an intake closed before then gets it from the backfill (migration 0174). A third-party order takes no call and has none.
 * - **The assigned rider makes the first call; Ops may call, and need not** (the Product Owner's ruling of 6 December 2026). The rider reads
 *   the confirmations of the orders on the stops of a run assigned to it, **a draft included**, never the draft itself
 *   (`melarc.rider_holds_call`); staff read by hub under a key of the dispatch domain.
 * - **The attempts are rows of their own** (`recipient_contact_attempt`), never a counter, and the outcome of the call is the latest
 *   attempt's, not stored twice. `MAX_ATTEMPTS_REACHED` stays in the closed list of states (section 36.8) and no move enters it.
 * - **Nothing changes its state yet**: each move (the outcomes of a call, the reset when what it confirmed changes, an escalation and its
 *   exits) arrives with the operation that makes it (SLICE-002, B), its grant, its policy and its branch of the guard.
 */
export const recipientConfirmation = pgTable(
  'recipient_confirmation',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    state: text('state').notNull().default('AWAITING_ATTEMPT'),
    refinedLocationNote: text('refined_location_note'),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_confirmation_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_confirmation_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    uniqueIndex('recipient_confirmation_order_key').on(table.orderId),
    index('recipient_confirmation_hub_idx').on(table.responsibleHubId, table.state),
    // The holding area walks the parcels not confirmed, in identifier order (`hold_clock_candidates`): the confirmed history is not in it.
    index('recipient_confirmation_unconfirmed_idx')
      .on(table.orderId)
      .where(sql`${table.state} <> 'CONFIRMED'`),
    check(
      'recipient_confirmation_state_closed',
      sql.raw(`"recipient_confirmation"."state" IN (${quoted(RECIPIENT_CONFIRMATION_STATES)})`),
    ),
    // Escalation is Ops judgement, dated: an escalated record says when.
    check(
      'recipient_confirmation_escalation_facts',
      sql`${table.state} <> 'ESCALATED' OR ${table.escalatedAt} IS NOT NULL`,
    ),
  ],
);
