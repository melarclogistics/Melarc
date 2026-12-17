import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  type PgTableExtraConfigValue,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from '../hub/order.schema.js';
import { hub } from '../platform/database/schema/reference-data.js';
import { deliveryRun } from './delivery-run.schema.js';
import { deliveryStop } from './delivery-stop.schema.js';
import { locationChangeRequest } from './location-change-request.schema.js';
import { recipientConfirmation } from './recipient-confirmation.schema.js';
import { recipientContactVersion } from './recipient-contact-version.schema.js';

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
 * - **It names the version of the facts it was made about** (`contact_version_id`; SLICE-002, task B4): an attempt made before versions names none.
 *   A call whose version was no longer the order's when it was recorded is kept, marked `superseded`: it moves nothing and counts for nothing.
 * - **The delivery day** (task B6): the run the call was made for, whether an officer took it over, the conversation it was part of, the day and
 *   window a reschedule asked for (preferred or strict), and, for a callback after a removal, whether the parcel came back and, if not, why.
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
    contactVersionId: uuid('contact_version_id'),
    superseded: boolean('superseded').notNull().default(false),
    deliveryRunId: uuid('delivery_run_id'),
    takeover: boolean('takeover').notNull().default(false),
    conversationId: uuid('conversation_id'),
    requestedDate: date('requested_date', { mode: 'string' }),
    requestedWindowStart: time('requested_window_start'),
    requestedWindowEnd: time('requested_window_end'),
    windowStrict: boolean('window_strict'),
    restoration: text('restoration'),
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
    // The version the call was made about is a version of the attempt's own order.
    foreignKey({
      name: 'recipient_contact_attempt_contact_version_fkey',
      columns: [table.contactVersionId, table.orderId],
      foreignColumns: [recipientContactVersion.id, recipientContactVersion.orderId],
    }).onDelete('restrict'),
    // The target of an agreement's key, which names a call of its own order.
    unique('recipient_contact_attempt_id_order_key').on(table.id, table.orderId),
    uniqueIndex('recipient_contact_attempt_location_change_key')
      .on(table.locationChangeRequestId)
      .where(sql`${table.locationChangeRequestId} IS NOT NULL`),
    index('recipient_contact_attempt_order_idx').on(table.orderId, table.performedAt),
    // The calls that opened a dispute, in identifier order of their parcel (`hold_clock_candidates`).
    index('recipient_contact_attempt_dispute_idx')
      .on(table.orderId)
      .where(
        sql`${table.checkpoint} = 'PRE_DISPATCH' AND NOT ${table.superseded} AND ${table.reasonSnapshot} ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')`,
      ),
    index('recipient_contact_attempt_conversation_idx')
      .on(table.conversationId, table.performedAt)
      .where(sql`${table.conversationId} IS NOT NULL`),
    // The run a call was made for is a run of the attempt's own hub.
    foreignKey({
      name: 'recipient_contact_attempt_run_fkey',
      columns: [table.deliveryRunId, table.responsibleHubId],
      foreignColumns: [deliveryRun.id, deliveryRun.responsibleHubId],
    }).onDelete('restrict'),
    check(
      'recipient_contact_attempt_requested_facts',
      sql`${table.preDispatchOutcome} IS NOT DISTINCT FROM 'reschedule' OR (${table.requestedDate} IS NULL AND ${table.requestedWindowStart} IS NULL AND ${table.requestedWindowEnd} IS NULL AND ${table.windowStrict} IS NULL)`,
    ),
    check(
      'recipient_contact_attempt_window_whole',
      sql`(${table.requestedWindowStart} IS NULL) = (${table.requestedWindowEnd} IS NULL) AND (${table.requestedWindowStart} IS NULL) = (${table.windowStrict} IS NULL) AND ${table.requestedWindowStart} < ${table.requestedWindowEnd}`,
    ),
    check(
      'recipient_contact_attempt_restoration_closed',
      sql`${table.restoration} IS NULL OR ${table.restoration} IN ('RESTORED', 'RUN_NOT_OPEN', 'RUN_FULL', 'CLAIMED', 'HELD', 'NOT_ELIGIBLE')`,
    ),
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
    // A PRE_DISPATCH address correction names its request, and no other PRE_DISPATCH outcome names one (the door's are SLICE-003's). A superseded
    // call corrects nothing, so it names none.
    check(
      'recipient_contact_attempt_location_change_facts',
      // An address correction names its request; a reschedule may name one (a new day at a new place); no other outcome does, and a superseded call never.
      sql`${table.preDispatchOutcome} IS NULL OR (((${table.preDispatchOutcome} = 'address_correction' AND NOT ${table.superseded}) <= (${table.locationChangeRequestId} IS NOT NULL)) AND ((${table.locationChangeRequestId} IS NOT NULL) <= (${table.preDispatchOutcome} IN ('address_correction', 'reschedule') AND NOT ${table.superseded})))`,
    ),
    check(
      'recipient_contact_attempt_superseded_versioned',
      sql`NOT ${table.superseded} OR ${table.contactVersionId} IS NOT NULL`,
    ),
  ],
);
