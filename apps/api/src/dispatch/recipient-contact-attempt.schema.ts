import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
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
import { deliveryStop } from './delivery-stop.schema.js';
import { locationChangeRequest } from './location-change-request.schema.js';
import { recipientConfirmation } from './recipient-confirmation.schema.js';

export const CONTACT_CHECKPOINTS = ['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP'] as const;
export const CONTACT_ACTOR_TYPES = ['RIDER', 'OPS'] as const;
export const CONTACT_OUTCOMES = ['SUCCESSFUL', 'UNSUCCESSFUL'] as const;
export const PRE_DISPATCH_OUTCOMES = [
  'confirmed',
  'reschedule',
  'address_correction',
  'unreachable',
] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * One call to a recipient, at one of the three checkpoints (SLICE-002, task A2; domain-model.md section 6.12; openapi.yaml
 * `RecipientContactAttempt`; state-machines.md section 11; data-scope-registry.md `RecipientContactAttempt`; MSC-DEC-409).
 *
 * - **A record of what happened, never a counter**: each attempt is a row, never changed or removed by any writer, and its moment is the
 *   database's (`melarc.recipient_contact_attempt_insert`).
 * - **The canonical outcome is two-valued** (`SUCCESSFUL`, `UNSUCCESSFUL`: the person was reached, or not), and a `PRE_DISPATCH` attempt also
 *   keeps which of the four outcomes it was (`pre_dispatch_outcome`): `confirmed`, `reschedule` and `address_correction` reached the person,
 *   `unreachable` did not.
 * - **A reason exactly where the call failed** (`reason_snapshot`): mandatory on `unreachable`, never on a call that reached the person, and
 *   held by the insert guard to an active reason of the `RECIPIENT_CONTACT` catalogue whose checkpoints include the attempt's, worded as the
 *   catalogue words it, with the note the reason requires.
 * - **It belongs to its order's confirmation and to its order's hub**, and a `NEXT_STOP` or `DOORSTEP` attempt names its stop (SLICE-003, which
 *   also adds the columns of the door: the doorstep wait and the follow-up).
 * - **Who made the call**: `RIDER` or `OPS` and the principal; the vendor's notice is the operation's to record (SLICE-002, B3).
 * - **An address correction names the request it made** (`location_change_request_id`; SLICE-002, task B1; domain-model.md section 6.12): the
 *   place the recipient gave is kept as a location-change request of the same order, which Ops decides (B5), and no other outcome names one.
 */
export const recipientContactAttempt = pgTable(
  'recipient_contact_attempt',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    checkpoint: text('checkpoint').notNull(),
    deliveryStopId: uuid('delivery_stop_id'),
    performedByActorType: text('performed_by_actor_type').notNull(),
    performedBy: uuid('performed_by').notNull(),
    performedAt: timestamp('performed_at', { withTimezone: true }).notNull().defaultNow(),
    outcome: text('outcome').notNull(),
    preDispatchOutcome: text('pre_dispatch_outcome'),
    reasonSnapshot: jsonb('reason_snapshot'),
    contactNumberUsed: text('contact_number_used'),
    note: text('note'),
    locationChangeRequestId: uuid('location_change_request_id'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'recipient_contact_attempt_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_contact_attempt_confirmation_fkey',
      columns: [table.orderId],
      foreignColumns: [recipientConfirmation.orderId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_contact_attempt_stop_fkey',
      columns: [table.deliveryStopId, table.responsibleHubId],
      foreignColumns: [deliveryStop.id, deliveryStop.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'recipient_contact_attempt_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    // The request an address correction made is a request of the attempt's own order, and one attempt made it.
    foreignKey({
      name: 'recipient_contact_attempt_location_change_fkey',
      columns: [table.locationChangeRequestId, table.orderId],
      foreignColumns: [locationChangeRequest.id, locationChangeRequest.orderId],
    }).onDelete('restrict'),
    uniqueIndex('recipient_contact_attempt_location_change_key')
      .on(table.locationChangeRequestId)
      .where(sql`${table.locationChangeRequestId} IS NOT NULL`),
    index('recipient_contact_attempt_order_idx').on(table.orderId, table.performedAt),
    check(
      'recipient_contact_attempt_checkpoint_closed',
      sql.raw(`"recipient_contact_attempt"."checkpoint" IN (${quoted(CONTACT_CHECKPOINTS)})`),
    ),
    check(
      'recipient_contact_attempt_actor_type_closed',
      sql.raw(
        `"recipient_contact_attempt"."performed_by_actor_type" IN (${quoted(CONTACT_ACTOR_TYPES)})`,
      ),
    ),
    check(
      'recipient_contact_attempt_outcome_closed',
      sql.raw(`"recipient_contact_attempt"."outcome" IN (${quoted(CONTACT_OUTCOMES)})`),
    ),
    check(
      'recipient_contact_attempt_pre_dispatch_outcome_closed',
      sql.raw(
        `"recipient_contact_attempt"."pre_dispatch_outcome" IS NULL OR "recipient_contact_attempt"."pre_dispatch_outcome" IN (${quoted(PRE_DISPATCH_OUTCOMES)})`,
      ),
    ),
    // The four outcomes are the PRE_DISPATCH call's alone.
    check(
      'recipient_contact_attempt_pre_dispatch_outcome_facts',
      sql`(${table.checkpoint} = 'PRE_DISPATCH') = (${table.preDispatchOutcome} IS NOT NULL)`,
    ),
    // Three of the four reached the person; `unreachable` did not (openapi.yaml `ConfirmationAttempt`).
    check(
      'recipient_contact_attempt_outcome_agrees',
      sql`${table.preDispatchOutcome} IS NULL OR ((${table.preDispatchOutcome} = 'unreachable') = (${table.outcome} = 'UNSUCCESSFUL'))`,
    ),
    // A reason where the call failed and nowhere else; mandatory on `unreachable`.
    check(
      'recipient_contact_attempt_reason_facts',
      sql`${table.reasonSnapshot} IS NULL OR (${table.outcome} = 'UNSUCCESSFUL' AND jsonb_typeof(${table.reasonSnapshot}) = 'object')`,
    ),
    check(
      'recipient_contact_attempt_reason_on_unreachable',
      sql`${table.preDispatchOutcome} IS DISTINCT FROM 'unreachable' OR ${table.reasonSnapshot} IS NOT NULL`,
    ),
    // A PRE_DISPATCH address correction names its request, and no other PRE_DISPATCH outcome names one (the door's are SLICE-003's).
    check(
      'recipient_contact_attempt_location_change_facts',
      sql`${table.preDispatchOutcome} IS NULL OR ((${table.preDispatchOutcome} = 'address_correction') = (${table.locationChangeRequestId} IS NOT NULL))`,
    ),
  ],
);
