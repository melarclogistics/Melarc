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
  SUSPENDER_TIERS,
  VENDOR_SUSPENSION_GROUNDS,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import { hub } from '../platform/database/schema/reference-data.js';
import { adHocSender } from './ad-hoc-sender.schema.js';

/** The reach of a block: exactly two values (domain-model.md section 6.9; `MSC-DEC-296`). It is stored, never inferred from the absence of a hub. */
export const AD_HOC_BLOCK_SCOPES = ['HUB_LOCAL', 'PLATFORM_WIDE'] as const;
export type AdHocBlockScope = (typeof AD_HOC_BLOCK_SCOPES)[number];

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * One block on an ad-hoc sender (SLICE-008, D-08-09; the Product Owner's approval of the design on 9 December 2026; domain-model.md section 6.9 `AdHocSenderBlock`; `MSC-DEC-258` and `MSC-DEC-296`): **a
 * sender who may not book pickups**, on one of §29.6's four grounds and with a reason, blocked by a Senior Ops in its own hub (`HUB_LOCAL`, which binds that hub alone) or by a Platform Admin for every
 * hub (`PLATFORM_WIDE`). It attaches to the sender, whose identity is the verified phone and never a name. A booking already made is not touched: only a new booking is refused.
 *
 * - **Reach is a discriminator, never an inference** (`GBT-R7`, `GBT-R8`): `scope` is stored and checked against `hub_id` (a hub for a hub-local block, none for a platform-wide one), so that a
 *   defect that forgets the hub is an invalid row and never the widest ban; and **the tier of the maker fixes the scope** (a Senior Ops blocks one hub, a Platform Admin the platform), for every writer.
 * - **The lift is on the same record** (the owner's design of 9 December 2026): who lifted, at which tier, when and why come together, a block a Platform Admin made is lifted by a Platform Admin alone
 *   (symmetric or higher, as `vendor_suspension` is), and a lifted block stays on the record, final and never deleted. **At most one block is active for a sender and a reach.**
 *
 * Read follows reach (data-scope-registry.md): a hub-local block is read by the staff of its hub and by an all-hub reader, a platform-wide one by any staff reader of vendors; the vendor and the rider read none.
 * The migration (`0189`) adds by hand: the owner, `ENABLE` and `FORCE ROW LEVEL SECURITY`, the policies, the grants, the guard that holds the block as it was made, and the one function that answers a booking.
 */
export const adHocSenderBlock = pgTable(
  'ad_hoc_sender_block',
  {
    id: uuid('id').primaryKey(),
    adHocSenderId: uuid('ad_hoc_sender_id').notNull(),
    scope: text('scope').notNull(),
    /** The hub a hub-local block binds; null for a platform-wide one. */
    hubId: uuid('hub_id'),
    grounds: text('grounds').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdTier: text('created_tier').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    liftedBy: uuid('lifted_by'),
    liftedTier: text('lifted_tier'),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
    liftReason: text('lift_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'ad_hoc_sender_block_sender_fkey',
      columns: [table.adHocSenderId],
      foreignColumns: [adHocSender.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'ad_hoc_sender_block_hub_fkey',
      columns: [table.hubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    index('ad_hoc_sender_block_sender_idx').on(table.adHocSenderId),
    // At most one block is active for a sender in one hub, and one for the platform.
    uniqueIndex('ad_hoc_sender_block_one_active_local')
      .on(table.adHocSenderId, table.hubId)
      .where(sql`${table.liftedAt} IS NULL AND ${table.scope} = 'HUB_LOCAL'`),
    uniqueIndex('ad_hoc_sender_block_one_active_platform')
      .on(table.adHocSenderId)
      .where(sql`${table.liftedAt} IS NULL AND ${table.scope} = 'PLATFORM_WIDE'`),
    check(
      'ad_hoc_sender_block_scope_closed',
      sql.raw(`"ad_hoc_sender_block"."scope" IN (${quoted(AD_HOC_BLOCK_SCOPES)})`),
    ),
    // The discriminator is explicit: a hub for a hub-local block and none for a platform-wide one (`GBT-R7`).
    check(
      'ad_hoc_sender_block_scope_hub',
      sql`(${table.scope} = 'HUB_LOCAL' AND ${table.hubId} IS NOT NULL) OR (${table.scope} = 'PLATFORM_WIDE' AND ${table.hubId} IS NULL)`,
    ),
    check(
      'ad_hoc_sender_block_grounds_closed',
      sql.raw(`"ad_hoc_sender_block"."grounds" IN (${quoted(VENDOR_SUSPENSION_GROUNDS)})`),
    ),
    check(
      'ad_hoc_sender_block_tier_closed',
      sql.raw(
        `"ad_hoc_sender_block"."created_tier" IN (${quoted(SUSPENDER_TIERS)}) AND ("ad_hoc_sender_block"."lifted_tier" IS NULL OR "ad_hoc_sender_block"."lifted_tier" IN (${quoted(SUSPENDER_TIERS)}))`,
      ),
    ),
    // The tier of the maker fixes the reach (`MSC-DEC-296`): a Senior Ops blocks a hub, a Platform Admin the platform.
    check(
      'ad_hoc_sender_block_scope_by_tier',
      sql`(${table.createdTier} = 'S' AND ${table.scope} = 'HUB_LOCAL') OR (${table.createdTier} = 'P' AND ${table.scope} = 'PLATFORM_WIDE')`,
    ),
    check('ad_hoc_sender_block_reason_not_blank', sql`length(btrim(${table.reason})) > 0`),
    // The lift is whole or absent: who, which tier, when and why come together.
    check(
      'ad_hoc_sender_block_lift_whole',
      sql`(${table.liftedBy} IS NULL) = (${table.liftedAt} IS NULL) AND (${table.liftedBy} IS NULL) = (${table.liftedTier} IS NULL) AND (${table.liftedBy} IS NULL) = (${table.liftReason} IS NULL)`,
    ),
    check(
      'ad_hoc_sender_block_lift_reason_not_blank',
      sql`${table.liftReason} IS NULL OR length(btrim(${table.liftReason})) > 0`,
    ),
    // Symmetric or higher: a block a Platform Admin made is lifted at the Platform Admin's tier alone.
    check(
      'ad_hoc_sender_block_lift_by_tier',
      sql`${table.createdTier} = 'S' OR ${table.liftedTier} IS NULL OR ${table.liftedTier} = 'P'`,
    ),
  ],
);
