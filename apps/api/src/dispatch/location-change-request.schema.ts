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

/** Who asked for the different place (openapi.yaml `DeliveryLocationChangeRequest.requested_by`). */
export const LOCATION_CHANGE_REQUESTERS = ['RECIPIENT', 'VENDOR'] as const;
/** Who recorded the request: the rider or Ops, as for a call (`recipient_contact_attempt.performed_by_actor_type`; the attempt's schema imports this one, so the list is written here). */
export const LOCATION_CHANGE_RECORDERS = ['RIDER', 'OPS'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * A recipient's request to be delivered somewhere else (SLICE-002, task B1; domain-model.md section 6.12 "Location change — the original
 * destination survives", MSC-DEC-348; openapi.yaml `DeliveryLocationChangeRequest`; the Product Owner's choice of 7 December 2026, option B:
 * the address a call is given is kept from the day the call is recorded).
 *
 * - **What was asked for, never what was decided.** The request keeps the destination the order had when it was asked (`original_location`,
 *   never overwritten), the place asked for (`requested_location`), who asked (`requested_by`) and who recorded it and when. **Ops decides it**
 *   (`decideDeliveryLocationChange`, SLICE-002 B5), which adds the decision's own columns (the authorised place, the decider, the moment, the
 *   reason and the serviceability assessment); until then nothing of a request changes, and **the parcel never travels to a place nobody
 *   authorised**: the order's destination is untouched by a request.
 * - **Made by a call**: the `address_correction` outcome of a `PRE_DISPATCH` call (`recordConfirmationAttempt`) writes one, and the attempt names
 *   it (`recipient_contact_attempt.location_change_request_id`); the door's request (`requestDeliveryLocationChange`, SLICE-003) will write one too.
 * - **Its order's hub**: the composite key to the order holds it to the order's own hub.
 */
export const locationChangeRequest = pgTable(
  'location_change_request',
  {
    id: uuid('id').primaryKey(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    originalLocation: jsonb('original_location').notNull(),
    requestedLocation: jsonb('requested_location').notNull(),
    requestedBy: text('requested_by').notNull(),
    recordedByActorType: text('recorded_by_actor_type').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    /** The decision, written once: by rule in the call's own transaction, by an officer, or by the change that made the requested place the one in force. */
    decision: text('decision'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedByType: text('decided_by_type'),
    decidedBy: uuid('decided_by'),
    decisionNote: text('decision_note'),
    resolvedVersionId: uuid('resolved_version_id'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'location_change_request_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'location_change_request_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    // The target of the attempt's key, which names the request and the attempt's own order together.
    uniqueIndex('location_change_request_id_order_key').on(table.id, table.orderId),
    index('location_change_request_order_idx').on(table.orderId, table.recordedAt),
    check(
      'location_change_request_requested_by_closed',
      sql.raw(
        `"location_change_request"."requested_by" IN (${quoted(LOCATION_CHANGE_REQUESTERS)})`,
      ),
    ),
    check(
      'location_change_request_recorded_by_actor_type_closed',
      sql.raw(
        `"location_change_request"."recorded_by_actor_type" IN (${quoted(LOCATION_CHANGE_RECORDERS)})`,
      ),
    ),
    // Both places are a place: an object with an address in words (openapi.yaml `Location`: coordinates are never required).
    check(
      'location_change_request_decision_closed',
      sql`${table.decision} IS NULL OR ${table.decision} IN ('APPLIED_BY_RULE', 'ACCEPTED', 'DECLINED', 'APPLIED_BY_CHANGE')`,
    ),
    check(
      'location_change_request_decision_facts',
      sql`(${table.decision} IS NULL) = (${table.decidedAt} IS NULL) AND (${table.decision} IS NULL) = (${table.decidedByType} IS NULL) AND (${table.decision} IS DISTINCT FROM 'DECLINED' OR ${table.decisionNote} IS NOT NULL)`,
    ),
    check(
      'location_change_request_places',
      sql`jsonb_typeof(${table.originalLocation}) = 'object' AND jsonb_typeof(${table.requestedLocation}) = 'object'
        AND length(btrim(coalesce(${table.originalLocation} ->> 'address', ''))) > 0
        AND length(btrim(coalesce(${table.requestedLocation} ->> 'address', ''))) > 0`,
    ),
  ],
);
