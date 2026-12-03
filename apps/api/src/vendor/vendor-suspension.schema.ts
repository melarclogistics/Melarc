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
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';

import {
  SECURITY_HOLD_STATES,
  SUSPENDER_TIERS,
  VENDOR_HOLD_STATES,
  VENDOR_SUSPENSION_GROUNDS,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import { orderRecord } from '../hub/order.schema.js';
import { vendorOrganization } from './vendor-organization.schema.js';

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * One suspension of a vendor (SLICE-008, Milestone D, S8.20; domain-model.md section 6.16, state-machines.md section 14; the owner's decision of 29 November 2026 that **every suspension is recorded even when it
 * holds no parcel**): who suspended, **at which tier**, why and under which of the four grounds, and, once it ends, who lifted it. The tier is what makes the lift symmetric (`MSC-DEC-397`: a suspension
 * made by a Platform Admin is lifted only by one), and the domain model has no field for it, so the suspension is a row of its own. **At most one is open for an organisation.**
 *
 * The vendor never reads it, and no hub's staff reads its reason or its maker through the worklist of held items (D-08-11): it is read by an all-hub `vendor.read`, and by the acts that move it.
 * The migration (`0149`) adds by hand: the owner, `ENABLE` and `FORCE ROW LEVEL SECURITY`, the policies, the grants and the one function that makes the holds.
 */
export const vendorSuspension = pgTable(
  'vendor_suspension',
  {
    id: uuid('id').primaryKey(),
    vendorOrganizationId: uuid('vendor_organization_id').notNull(),
    /** The hub that answered for the organisation when it was suspended. */
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    grounds: text('grounds').notNull(),
    reason: text('reason').notNull(),
    suspendedBy: uuid('suspended_by').notNull(),
    suspendedTier: text('suspended_tier').notNull(),
    suspendedAt: timestamp('suspended_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    liftedBy: uuid('lifted_by'),
    liftedTier: text('lifted_tier'),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftReason: text('lift_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'vendor_suspension_organization_fkey',
      columns: [table.vendorOrganizationId],
      foreignColumns: [vendorOrganization.id],
    }).onDelete('restrict'),
    index('vendor_suspension_organization_idx').on(table.vendorOrganizationId),
    // At most one suspension is open for an organisation at a time.
    uniqueIndex('vendor_suspension_one_open')
      .on(table.vendorOrganizationId)
      .where(sql`${table.liftedAt} IS NULL`),
    check(
      'vendor_suspension_grounds_closed',
      sql.raw(`"vendor_suspension"."grounds" IN (${quoted(VENDOR_SUSPENSION_GROUNDS)})`),
    ),
    check(
      'vendor_suspension_tier_closed',
      sql.raw(
        `"vendor_suspension"."suspended_tier" IN (${quoted(SUSPENDER_TIERS)}) AND ("vendor_suspension"."lifted_tier" IS NULL OR "vendor_suspension"."lifted_tier" IN (${quoted(SUSPENDER_TIERS)}))`,
      ),
    ),
    check('vendor_suspension_reason_not_blank', sql`length(btrim(${table.reason})) > 0`),
    // The lift is whole or absent: who, which tier, when and why come together.
    check(
      'vendor_suspension_lift_whole',
      sql`(${table.liftedBy} IS NULL) = (${table.liftedAt} IS NULL) AND (${table.liftedBy} IS NULL) = (${table.liftedTier} IS NULL) AND (${table.liftedBy} IS NULL) = (${table.liftReason} IS NULL)`,
    ),
    check(
      'vendor_suspension_lift_reason_not_blank',
      sql`${table.liftReason} IS NULL OR length(btrim(${table.liftReason})) > 0`,
    ),
  ],
);

/**
 * One held work item of a suspension (domain-model.md section 6.17): **one row for each non-terminal order at the moment of suspension**, and none for a terminal one. `responsible_hub_id` says who answers for the
 * item (the order's hub, immutable: it is the composite key to the order that holds it), and `custody_location` says where it actually is: null where the responsible hub holds it, and words where a rider does
 * (**never invented**: only what the order's own state says). The grounds and the reason are the suspension's, snapshotted, so a row answers why it is held without a join. **Only orders get a hold** (the owner's decision of
 * 30 November 2026, D-08-01): a request or a parcel that is not yet an order stays where its own record puts it.
 *
 * **The worklist of a hub reads this row without its reason and its maker** (D-08-11): the grant of `SELECT` to the application's login leaves those two columns out, so that no statement of the
 * worklist can read them.
 */
export const vendorSuspensionHold = pgTable(
  'vendor_suspension_hold',
  {
    id: uuid('id').primaryKey(),
    vendorSuspensionId: uuid('vendor_suspension_id').notNull(),
    vendorOrganizationId: uuid('vendor_organization_id').notNull(),
    /** The vendor's name as it was when the item was held, so that the worklist of a hub says whose item it is without reading an organisation it has no key for (D-08-11). */
    vendorName: text('vendor_name').notNull(),
    orderId: uuid('order_id').notNull(),
    /** The order's operational code as it was, for the same reason as the vendor's name: the worklist of a hub names the item without reading an order, which no key of staff opens. */
    orderCode: text('order_code').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    custodyLocation: text('custody_location'),
    state: text('state').notNull().default('HELD'),
    grounds: text('grounds').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'vendor_suspension_hold_suspension_fkey',
      columns: [table.vendorSuspensionId],
      foreignColumns: [vendorSuspension.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'vendor_suspension_hold_organization_fkey',
      columns: [table.vendorOrganizationId],
      foreignColumns: [vendorOrganization.id],
    }).onDelete('restrict'),
    // The hub is the order's own, by the composite key, so it cannot be written to disagree.
    foreignKey({
      name: 'vendor_suspension_hold_order_fkey',
      columns: [table.orderId, table.responsibleHubId],
      foreignColumns: [orderRecord.id, orderRecord.responsibleHubId],
    }).onDelete('restrict'),
    index('vendor_suspension_hold_suspension_idx').on(table.vendorSuspensionId),
    index('vendor_suspension_hold_hub_idx').on(table.responsibleHubId, table.state),
    // An order is held once at a time.
    uniqueIndex('vendor_suspension_hold_one_held_per_order')
      .on(table.orderId)
      .where(sql`${table.state} = 'HELD'`),
    check(
      'vendor_suspension_hold_state_closed',
      sql.raw(`"vendor_suspension_hold"."state" IN (${quoted(VENDOR_HOLD_STATES)})`),
    ),
    check(
      'vendor_suspension_hold_grounds_closed',
      sql.raw(`"vendor_suspension_hold"."grounds" IN (${quoted(VENDOR_SUSPENSION_GROUNDS)})`),
    ),
    check('vendor_suspension_hold_reason_not_blank', sql`length(btrim(${table.reason})) > 0`),
    // A decision is whole (who, when and why together) and its reason is not blank; a hold that was escalated has one.
    check(
      'vendor_suspension_hold_decision_whole',
      sql`(${table.decidedBy} IS NULL) = (${table.decidedAt} IS NULL) AND (${table.decidedBy} IS NULL) = (${table.decisionReason} IS NULL)`,
    ),
    check(
      'vendor_suspension_hold_decision_reason_not_blank',
      sql`${table.decisionReason} IS NULL OR length(btrim(${table.decisionReason})) > 0`,
    ),
    check(
      'vendor_suspension_hold_escalated_is_decided',
      sql`${table.state} <> 'AUTHORIZED_EXCEPTION_DISPOSITION' OR ${table.decidedBy} IS NOT NULL`,
    ),
    check(
      'vendor_suspension_hold_custody_not_blank',
      sql`${table.custodyLocation} IS NULL OR length(btrim(${table.custodyLocation})) > 0`,
    ),
  ],
);

/**
 * A vendor-level security or risk hold (domain-model.md; state-machines.md section 21, **signed**, `MSC-DEC-414`, closing `OQ-128`): the fourth of the four vendor conditions that never collapse into one flag. A Platform
 * Admin opens and clears it with a reason each way; while **any** hold on the vendor is `OPEN` the eligibility says it may not book or confirm a vendor-paid order, and work already moving continues. **The vendor
 * never reads it** and no suspension hold is made for it. Holds may coexist, and a cleared hold stays on the record with who cleared it and why.
 */
export const securityRiskHold = pgTable(
  'security_risk_hold',
  {
    id: uuid('id').primaryKey(),
    vendorOrganizationId: uuid('vendor_organization_id').notNull(),
    state: text('state').notNull().default('OPEN'),
    openedBy: uuid('opened_by').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    openReason: text('open_reason').notNull(),
    clearedBy: uuid('cleared_by'),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    clearReason: text('clear_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'security_risk_hold_organization_fkey',
      columns: [table.vendorOrganizationId],
      foreignColumns: [vendorOrganization.id],
    }).onDelete('restrict'),
    index('security_risk_hold_organization_idx').on(table.vendorOrganizationId, table.state),
    check(
      'security_risk_hold_state_closed',
      sql.raw(`"security_risk_hold"."state" IN (${quoted(SECURITY_HOLD_STATES)})`),
    ),
    check('security_risk_hold_open_reason_not_blank', sql`length(btrim(${table.openReason})) > 0`),
    // A cleared hold has who, when and why; an open one has none of them.
    check(
      'security_risk_hold_clear_whole',
      sql`(${table.state} = 'CLEARED') = (${table.clearedBy} IS NOT NULL) AND (${table.clearedBy} IS NULL) = (${table.clearedAt} IS NULL) AND (${table.clearedBy} IS NULL) = (${table.clearReason} IS NULL)`,
    ),
    check(
      'security_risk_hold_clear_reason_not_blank',
      sql`${table.clearReason} IS NULL OR length(btrim(${table.clearReason})) > 0`,
    ),
  ],
);
