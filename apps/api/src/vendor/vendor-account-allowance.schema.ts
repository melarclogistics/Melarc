import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { VENDOR_ALLOWANCE_STATES } from '../platform/auth/vendor/vendor-vocabulary.js';
import { vendorOrganization } from './vendor-organization.schema.js';

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The vendor's account allowance (SLICE-008, S8.8; domain-model.md section 6.16 `VendorAccountAllowance`, state-machines.md section 8 for what it later
 * decides): **exactly one row for each organisation**, made with it, `DISABLED_PREPAYMENT_ONLY` from the first day. It records the decision of a Platform Admin
 * and **enforces nothing**: no order reads it yet (a vendor pays before dispatch, whatever this says), and a screen or a read never says that credit can be used
 * because of it (D-08-10). The limit is one platform figure (`global_vendor_account_limit_amount`) and the per-vendor state is a flag, so the table holds **no amount**.
 *
 * - **Who, when and why it last moved** are empty until it moves: `decided_by`, `decided_at` and `reason` come together or not at all, and an `ENABLED` row has
 *   all three (a decision always says why). A row that was enabled and disabled again keeps the last move.
 * - **The row is a global commercial control**, read by an all-hub `vendor.read` and not by an ordinary hub's staff (data-scope-registry.md section 4.3), and by the
 *   vendor it is about.
 *
 * This file is the *shape*. The migration (`0139_vendor_account_allowance.sql`) adds by hand, in the same change: the owner, `ENABLE` and `FORCE ROW LEVEL SECURITY`,
 * the policies (the creation's insert, the all-hub staff read, the vendor's own, the seed's), the grants (the API reads and inserts), the row of every organisation
 * that already exists and the fixture's row.
 */
export const vendorAccountAllowance = pgTable(
  'vendor_account_allowance',
  {
    id: uuid('id').primaryKey(),
    vendorOrganizationId: uuid('vendor_organization_id').notNull(),
    state: text('state').notNull().default('DISABLED_PREPAYMENT_ONLY'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // No cascade: an organisation is terminated, never removed, and its allowance stays with it.
    foreignKey({
      name: 'vendor_account_allowance_organization_fkey',
      columns: [table.vendorOrganizationId],
      foreignColumns: [vendorOrganization.id],
    }).onDelete('restrict'),
    uniqueIndex('vendor_account_allowance_organization_key').on(table.vendorOrganizationId),
    check(
      'vendor_account_allowance_state_closed',
      sql.raw(`"vendor_account_allowance"."state" IN (${quoted(VENDOR_ALLOWANCE_STATES)})`),
    ),
    check(
      'vendor_account_allowance_decision_whole',
      sql`(${table.decidedBy} IS NULL) = (${table.decidedAt} IS NULL) AND (${table.decidedBy} IS NULL) = (${table.reason} IS NULL)`,
    ),
    check(
      'vendor_account_allowance_enabled_is_decided',
      sql`${table.state} <> 'ENABLED' OR ${table.decidedBy} IS NOT NULL`,
    ),
    check(
      'vendor_account_allowance_reason_not_blank',
      sql`${table.reason} IS NULL OR length(btrim(${table.reason})) > 0`,
    ),
  ],
);
