import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { orderRecord } from './order.schema.js';

export const ORDER_TERMS_CHANGE_STATES = ['REQUESTED', 'APPROVED', 'REJECTED'] as const;
/**
 * The two kinds of change of where a confirmed order goes, **classified by the server and checked by the database**: the exact zone moves within the same service area and the same commercial mode, so the price
 * stays (`ROUTE_ONLY`: requested under `hub.intake.itemize`, decided under `pricing.correction.approve`); or the service area or the commercial mode changes (`REPRICE`, controlled repricing, `MSC-DEC-207`:
 * requested under `pricing.reprice.request`, decided under `pricing.reprice.approve`).
 */
export const ORDER_TERMS_CHANGE_KINDS = ['ROUTE_ONLY', 'REPRICE'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The maker-checker record of a change of the terms of a confirmed order (S1.39g, `SLICE-001`; the Product Owner's brief of 27 November 2026; state-machines.md section 8, *reprice*; domain-model.md
 * `reprice_history`; `MSC-DEC-207`). **The frozen price, its components and its snapshots are never rewritten.** An approved change is **a linked debit or credit** beside them: this row, with the signed
 * `price_delta_minor` of its proposed terms, and the terms in force (the route, the price and the portions of the payers) come from the one shared calculation of the database
 * (`melarc.order_terms_in_force`) that every authorized read and the commercial gate call. The original terms stay in the order and in `previous_terms` here.
 *
 * - **One request is open for an order at a time** (a partial unique index), and none beside an open payer correction.
 * - **Complete before and after.** `previous_terms` is the terms in force as the database found them when the request was made; `proposed_terms` is the route and the price the server worked out from the address
 *   and the hub's configuration (the database checks it is consistent with the kind) and the portions the arrangement in force gives it. `terms_digest` is the database's digest of both, bound to the order's
 *   version: the checker approves **the terms they reviewed**, and a decision that names another is refused.
 * - **The checker is not the maker**, unless a Platform Admin: held by the guard for every writer (migration `0129`). Decided rows are kept as they were; an approved row takes the next `sequence` of its order.
 * - Written only by `melarc.request_order_terms_change` and `melarc.decide_order_terms_change`; the runtime login holds `SELECT` alone.
 */
export const orderTermsChange = pgTable(
  'order_terms_change',
  {
    id: uuid('id').primaryKey().notNull(),
    orderId: uuid('order_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The order's sender where it is a registered vendor, so that a vendor reads the history of its own order's terms. */
    vendorOrganizationId: uuid('vendor_organization_id'),
    kind: text('kind').notNull(),
    state: text('state').notNull().default('REQUESTED'),
    requestedBy: uuid('requested_by').notNull(),
    decidedBy: uuid('decided_by'),
    /** The version of the order the maker read: the decision is judged against it. */
    orderVersion: integer('order_version').notNull(),
    /** The address the order is to go to: its text and its landmark. */
    proposedLocation: jsonb('proposed_location').notNull(),
    /**
     * A change of the day that changes the price (SLICE-002, task B5 and the Batch 5 correction: a premium day of a corridor, or back to its batch day), through the same maker and checker: the new day, why and
     * at whose request. The approval moves the promise with the price, both price versions kept; the place may stay as it was.
     */
    newCommittedDate: date('new_committed_date'),
    newDateReason: text('new_date_reason'),
    newDateParty: text('new_date_party'),
    /** The sender's consent recorded before its own portion grows: the channel, who gave it and the officer who recorded it. */
    vendorConsent: jsonb('vendor_consent'),
    /**
     * **What an approval rested on, kept as it stood at the decision** (migration `0266`; staff only): the recipient's agreement that stood for the amount the approval gave them (a call's or an officer's record) and the Vendor's
     * consent, as the database found them under the locks, never worked out again from today's facts. Null for a rejection, for a change that raised no one's share and for every change decided before this release (never backfilled).
     */
    decisionEvidence: jsonb('decision_evidence'),
    /**
     * The request for a place that was waiting for Ops when this change was asked (SLICE-002, Batch 14's repairs): **a change a call governs stays governed** when that request is declined, applied or replaced, so
     * that closing it never turns the change into a free-standing correction that raises a price with nothing agreed. Null where no request waited (a correction an officer makes on their own). Written by the guard
     * from the order's waiting request (never by a writer), and no reference to its table: the hub does not name the dispatch's schema.
     */
    governingRequestId: uuid('governing_request_id'),
    previousTerms: jsonb('previous_terms').notNull(),
    proposedTerms: jsonb('proposed_terms').notNull(),
    /** The digest of what the checker reviews; computed by the database. */
    termsDigest: text('terms_digest').notNull(),
    /** What an approval wrote to the order: the portions and the commercial state; null until approved and for a rejection. */
    resultingAllocation: jsonb('resulting_allocation'),
    resultingCommercialState: text('resulting_commercial_state'),
    /** The order of the approved changes of one order, from 1; null until approved. */
    sequence: integer('sequence'),
    note: text('note').notNull(),
    decisionNote: text('decision_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
  },
  (table) => [
    foreignKey({
      columns: [table.orderId],
      foreignColumns: [orderRecord.id],
      name: 'order_terms_change_order_fkey',
    }),
    uniqueIndex('order_terms_change_open_key')
      .on(table.orderId)
      .where(sql`${table.state} = 'REQUESTED'`),
    uniqueIndex('order_terms_change_sequence_key')
      .on(table.orderId, table.sequence)
      .where(sql`${table.sequence} IS NOT NULL`),
    index('order_terms_change_order_idx').on(table.orderId, table.createdAt),
    index('order_terms_change_hub_idx').on(table.responsibleHubId, table.state, table.createdAt),
    check(
      'order_terms_change_state_closed',
      sql.raw(`"order_terms_change"."state" IN (${quoted(ORDER_TERMS_CHANGE_STATES)})`),
    ),
    check(
      'order_terms_change_kind_closed',
      sql.raw(`"order_terms_change"."kind" IN (${quoted(ORDER_TERMS_CHANGE_KINDS)})`),
    ),
    check(
      'order_terms_change_decision_facts',
      sql`(${table.state} = 'REQUESTED' AND ${table.decidedBy} IS NULL AND ${table.decidedAt} IS NULL AND ${table.sequence} IS NULL AND ${table.resultingAllocation} IS NULL AND ${table.resultingCommercialState} IS NULL AND ${table.decisionNote} IS NULL)
       OR (${table.state} = 'APPROVED' AND ${table.decidedBy} IS NOT NULL AND ${table.decidedAt} IS NOT NULL AND ${table.sequence} IS NOT NULL AND ${table.resultingAllocation} IS NOT NULL AND ${table.resultingCommercialState} IS NOT NULL)
       OR (${table.state} = 'REJECTED' AND ${table.decidedBy} IS NOT NULL AND ${table.decidedAt} IS NOT NULL AND ${table.sequence} IS NULL AND ${table.resultingAllocation} IS NULL AND ${table.resultingCommercialState} IS NULL)`,
    ),
    check(
      'order_terms_change_date_facts',
      sql`(${table.newCommittedDate} IS NULL) = (${table.newDateReason} IS NULL) AND (${table.newCommittedDate} IS NULL) = (${table.newDateParty} IS NULL) AND (${table.newCommittedDate} IS NULL OR ${table.kind} = 'REPRICE')`,
    ),
    check(
      'order_terms_change_objects',
      sql`jsonb_typeof(${table.proposedLocation}) = 'object' AND jsonb_typeof(${table.previousTerms}) = 'object' AND jsonb_typeof(${table.proposedTerms}) = 'object'`,
    ),
  ],
);
