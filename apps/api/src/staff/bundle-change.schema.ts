import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { reasonCode, roleBundle } from '../platform/database/schema/reference-data.js';
import { staffIdentity } from './staff-identity.schema.js';

/** The states of a bundle change (state-machines.md section 28): proposed, then decided once. */
export const BUNDLE_CHANGE_STATES = ['PROPOSED', 'APPROVED', 'REJECTED'] as const;

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The bundle change (domain-model.md section 6.8.2; state-machines.md section 28; staff-administration.md section 5.2; SLICE-009, Milestone D, S9.27; the Product Owner's decision D-09-09 of 5 December 2026): **one human decision on one staff member's assigned bundle**,
 * the permission-review record 30.3 requires. A change is proposed in `PROPOSED`, decided once (`APPROVED` or `REJECTED`) and never edited; it is the only thing that can move `staff_identity.role_bundle_id`.
 *
 * - **`from_role_bundle_id` is read from the record under the person's lock and never sent**, so a proposal cannot be made against a bundle the person no longer holds; `to_role_bundle_id` is an assignable bundle and never the one in force.
 * - **At most one change is `PROPOSED` for a person** (`bundle_change_one_open_per_person`, a partial unique index: the table holds it for every writer).
 * - **The decider is written with the decision and with nothing else** (`approved_by` and `decided_at` are null exactly while the change is `PROPOSED`); it may equal the proposer only where the deciding grant is at tier P (permissions.md section 6), which a trigger holds.
 * - **No free text lives on the row**: the optional notes of a proposal and of a decision are on their audit events, so that a broad read of the history carries a code and a label and nothing a person typed.
 *
 * This file is the *shape*. The migration that follows (`0168_bundle_change_write_path.sql`) adds by hand: the owner, `ENABLE` and `FORCE ROW LEVEL SECURITY`, the policies (a hub's officer through the person's hub and the key of the act), the column-level grants, the guard
 * triggers (the shapes, the exclusion of the proposer and the tier a privileged bundle needs), the grant of `staff_identity.role_bundle_id`'s update to the approval and nothing else, the session arm that ends the person's sessions with `AUTHORITY_CHANGED`, and the functions.
 */
export const bundleChange = pgTable(
  'bundle_change',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    staffIdentityId: uuid('staff_identity_id').notNull(),
    fromRoleBundleId: uuid('from_role_bundle_id').notNull(),
    toRoleBundleId: uuid('to_role_bundle_id').notNull(),
    state: text('state').notNull().default('PROPOSED'),
    proposedBy: uuid('proposed_by').notNull(),
    approvedBy: uuid('approved_by'),
    reasonCode: text('reason_code').notNull(),
    proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => [
    // No cascade: a person, a bundle or an officer a decision refers to is never removed under it.
    foreignKey({
      name: 'bundle_change_person_fkey',
      columns: [table.staffIdentityId],
      foreignColumns: [staffIdentity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bundle_change_from_fkey',
      columns: [table.fromRoleBundleId],
      foreignColumns: [roleBundle.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bundle_change_to_fkey',
      columns: [table.toRoleBundleId],
      foreignColumns: [roleBundle.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bundle_change_proposer_fkey',
      columns: [table.proposedBy],
      foreignColumns: [staffIdentity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'bundle_change_decider_fkey',
      columns: [table.approvedBy],
      foreignColumns: [staffIdentity.id],
    }).onDelete('restrict'),
    // The reason is a row of the catalogue for as long as the change exists (the review of 6 December 2026, finding 8): the catalogue's own words are what the history shows, even when the reason is retired later. That the reason is one of the proposal's domain, and active when the change is proposed, is the
    // guard's (migration 0170): a foreign key cannot say it, and no writer is spared it.
    foreignKey({
      name: 'bundle_change_reason_fkey',
      columns: [table.reasonCode],
      foreignColumns: [reasonCode.code],
    }).onDelete('restrict'),
    check(
      'bundle_change_state_closed',
      sql.raw(`"bundle_change"."state" IN (${quoted(BUNDLE_CHANGE_STATES)})`),
    ),
    check(
      'bundle_change_bundles_differ',
      sql`${table.fromRoleBundleId} <> ${table.toRoleBundleId}`,
    ),
    check(
      'bundle_change_decision_whole',
      sql`(${table.approvedBy} IS NOT NULL) = (${table.state} <> 'PROPOSED') AND (${table.decidedAt} IS NOT NULL) = (${table.approvedBy} IS NOT NULL)`,
    ),
    check('bundle_change_reason_not_blank', sql`length(btrim(${table.reasonCode})) > 0`),
    // Nobody proposes or decides a change on their own account (state-machines.md section 28; D-09-21, decided 6 December 2026: the specifications say nothing of a self-promotion, so it stays refused, for any writer). The application refuses it first (`act_on_oneself`);
    // the table holds it for every other. When the Product Owner decides it, this constraint is the one thing to drop or to narrow.
    check(
      'bundle_change_not_on_oneself',
      sql`${table.proposedBy} <> ${table.staffIdentityId} AND (${table.approvedBy} IS NULL OR ${table.approvedBy} <> ${table.staffIdentityId})`,
    ),
    uniqueIndex('bundle_change_one_open_per_person')
      .on(table.staffIdentityId)
      .where(sql`${table.state} = 'PROPOSED'`),
    index('bundle_change_person_idx').on(table.staffIdentityId, table.proposedAt),
  ],
);
