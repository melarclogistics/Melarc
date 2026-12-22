import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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

import { hub } from '../platform/database/schema/reference-data.js';
import { riderIdentity } from '../staff/rider-identity.schema.js';

export const READINESS_STATUSES = ['CHECKED_IN', 'NOT_AVAILABLE'] as const;
export const READINESS_ACTORS = ['RIDER', 'STAFF'] as const;
export const ALLOCATION_END_REASONS = ['RETURNED', 'SUBSTITUTED'] as const;
/** A motorcycle registration as it is kept: capitals and digits alone (the service strips spaces and punctuation). */
export const REGISTRATION_PATTERN = '^[A-Z0-9]{2,16}$';

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * A rider's check-in for one day (SLICE-002, task C4; the owner's rounds R3 §3.2 and R4 §4.4.1; data-scope-registry.md `RiderDayReadiness`): whether
 * the rider is in, the motorcycle it was checked with and whether that manual check passed, who recorded it and when. **One for a rider and a date**;
 * Ops corrects it, and each correction is audited.
 */
export const riderDayReadiness = pgTable(
  'rider_day_readiness',
  {
    id: uuid('id').primaryKey(),
    riderId: uuid('rider_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    serviceDate: date('service_date', { mode: 'string' }).notNull(),
    status: text('status').notNull(),
    motorcycleRegistration: text('motorcycle_registration'),
    motorcycleServiceable: boolean('motorcycle_serviceable'),
    note: text('note'),
    recordedByActorType: text('recorded_by_actor_type').notNull(),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    version: integer('version').notNull().default(1),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'rider_day_readiness_rider_fkey',
      columns: [table.riderId],
      foreignColumns: [riderIdentity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'rider_day_readiness_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    uniqueIndex('rider_day_readiness_rider_date_key').on(table.riderId, table.serviceDate),
    index('rider_day_readiness_hub_idx').on(table.responsibleHubId, table.serviceDate),
    check(
      'rider_day_readiness_status_closed',
      sql.raw(`"rider_day_readiness"."status" IN (${quoted(READINESS_STATUSES)})`),
    ),
    check(
      'rider_day_readiness_actor_closed',
      sql.raw(`"rider_day_readiness"."recorded_by_actor_type" IN (${quoted(READINESS_ACTORS)})`),
    ),
    check(
      'rider_day_readiness_registration_grammar',
      sql.raw(
        `"rider_day_readiness"."motorcycle_registration" IS NULL OR "rider_day_readiness"."motorcycle_registration" ~ '${REGISTRATION_PATTERN}'`,
      ),
    ),
    check(
      'rider_day_readiness_check_of_a_bike',
      sql`${table.motorcycleServiceable} IS NULL OR ${table.motorcycleRegistration} IS NOT NULL`,
    ),
  ],
);

/**
 * Who holds a motorcycle of the shared pool, from when until it is given back (task C4; data-scope-registry.md `MotorcycleAllocation`). **At most one
 * live allocation for a bike and one for a rider**, across days too: a bike kept overnight is no spare. Issue, return and substitution are rows,
 * never overwritten; no register of motorcycles exists yet (`SLICE-011`), so a bike is named by its registration.
 */
export const motorcycleAllocation = pgTable(
  'motorcycle_allocation',
  {
    id: uuid('id').primaryKey(),
    registration: text('registration').notNull(),
    riderId: uuid('rider_id').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    allocatedOn: date('allocated_on', { mode: 'string' }).notNull(),
    allocatedAt: timestamp('allocated_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    allocatedByActorType: text('allocated_by_actor_type').notNull(),
    allocatedBy: uuid('allocated_by').notNull(),
    releasedOn: date('released_on', { mode: 'string' }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedByActorType: text('released_by_actor_type'),
    releasedBy: uuid('released_by'),
    releaseReason: text('release_reason'),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'motorcycle_allocation_rider_fkey',
      columns: [table.riderId],
      foreignColumns: [riderIdentity.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'motorcycle_allocation_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    uniqueIndex('motorcycle_allocation_one_rider_per_bike')
      .on(table.registration)
      .where(sql`${table.releasedAt} IS NULL`),
    uniqueIndex('motorcycle_allocation_one_bike_per_rider')
      .on(table.riderId)
      .where(sql`${table.releasedAt} IS NULL`),
    index('motorcycle_allocation_rider_idx').on(table.riderId, table.releasedOn),
    check(
      'motorcycle_allocation_registration_grammar',
      sql.raw(`"motorcycle_allocation"."registration" ~ '${REGISTRATION_PATTERN}'`),
    ),
    check(
      'motorcycle_allocation_actor_closed',
      sql.raw(
        `"motorcycle_allocation"."allocated_by_actor_type" IN (${quoted(READINESS_ACTORS)}) AND ("motorcycle_allocation"."released_by_actor_type" IS NULL OR "motorcycle_allocation"."released_by_actor_type" IN (${quoted(READINESS_ACTORS)}))`,
      ),
    ),
    check(
      'motorcycle_allocation_release_whole',
      sql`(${table.releasedAt} IS NULL) = (${table.releasedOn} IS NULL) AND (${table.releasedAt} IS NULL) = (${table.releasedByActorType} IS NULL) AND (${table.releasedAt} IS NULL) = (${table.releasedBy} IS NULL) AND (${table.releasedAt} IS NULL) = (${table.releaseReason} IS NULL)`,
    ),
    check(
      'motorcycle_allocation_reason_closed',
      sql.raw(
        `"motorcycle_allocation"."release_reason" IS NULL OR "motorcycle_allocation"."release_reason" IN (${quoted(ALLOCATION_END_REASONS)})`,
      ),
    ),
  ],
);

/**
 * A reported problem with a motorcycle (task C4; data-scope-registry.md `MotorcycleReport`): **while one is open the bike is blocked** from every new
 * release, approval and start, whoever holds it; only Senior Ops or above clears it, with a reason, and a substitute clears nothing.
 */
export const motorcycleReport = pgTable(
  'motorcycle_report',
  {
    id: uuid('id').primaryKey(),
    registration: text('registration').notNull(),
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    reference: text('reference').notNull(),
    description: text('description').notNull(),
    reportedByActorType: text('reported_by_actor_type').notNull(),
    reportedBy: uuid('reported_by').notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    clearedBy: uuid('cleared_by'),
    clearReason: text('clear_reason'),
    version: integer('version').notNull().default(1),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'motorcycle_report_hub_fkey',
      columns: [table.responsibleHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    index('motorcycle_report_open_idx')
      .on(table.registration)
      .where(sql`${table.clearedAt} IS NULL`),
    index('motorcycle_report_hub_idx').on(table.responsibleHubId, table.reportedAt),
    check(
      'motorcycle_report_registration_grammar',
      sql.raw(`"motorcycle_report"."registration" ~ '${REGISTRATION_PATTERN}'`),
    ),
    check('motorcycle_report_reference_not_blank', sql`length(btrim(${table.reference})) > 0`),
    check('motorcycle_report_description_not_blank', sql`length(btrim(${table.description})) > 0`),
    check(
      'motorcycle_report_actor_closed',
      sql.raw(`"motorcycle_report"."reported_by_actor_type" IN (${quoted(READINESS_ACTORS)})`),
    ),
    check(
      'motorcycle_report_clear_whole',
      sql`(${table.clearedAt} IS NULL) = (${table.clearedBy} IS NULL) AND (${table.clearedAt} IS NULL) = (${table.clearReason} IS NULL) AND (${table.clearReason} IS NULL OR length(btrim(${table.clearReason})) > 0)`,
    ),
  ],
);
