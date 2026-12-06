import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { RIDER_PHONE_PATTERN, RIDER_STATUSES } from '../platform/auth/rider/rider-vocabulary.js';
import { hub } from '../platform/database/schema/reference-data.js';
import { SUSPENSION_GROUNDS } from './suspension-grounds.js';

const quoted = (values: readonly string[]): string =>
  values.map((value) => `'${value}'`).join(', ');

/**
 * The rider identity, **minimal** (S0.53; domain-model.md section 6.8 `RiderIdentity`; data-scope-registry.md `RiderIdentity`): who the
 * rider is, where the rider belongs, and the PIN the rider sets privately at enrolment. It is the second use of the `staff` domain folder
 * for an identity (staff and rider identities and devices are that domain's, plan section 3, placement). **`SLICE-000` created no rider**; `SLICE-009` made them
 * (OQ-089): Milestone A creates and decides a rider, Milestone B sets its availability and suspends, reactivates and offboards it (migrations 0157 to 0162), and a
 * rider's name, phone, hub and maker are written by nobody after the creation. The rows of a demonstration may still come from the non-production fixture
 * (MIGRATION_AND_SEEDING.md section 4a, `db:seed --rider-fixture`, which is refused in production).
 *
 * - **The phone is E.164 and held by one rider that is not `REJECTED`** (section 3.4; SLICE-009, migration 0157): what the rider types at sign-in and
 *   what the challenge is bound to. It is a number no real person holds in the fixture. A rejection releases it, so two rows may hold one number,
 *   one of them rejected, and whatever finds a rider by its phone finds the one that is not. **The collision with an ad-hoc sender (section 30) is
 *   held in both directions by the database** (migration 0159), for every writer.
 * - **The status** is `PENDING_APPROVAL` until `approveRiderIdentity` decides it (`ACTIVE` or `REJECTED`), and then moves only by the acts of Milestone B
 *   (`setRiderAvailability` among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`; `suspendRider`; `reactivateRider`; `offboardRider`: state-machines.md
 *   section 27), **the table holding the same machine for every writer** (migration 0162). A suspension carries one of four grounds, set exactly while the rider is
 *   `SUSPENDED` (`suspension_grounds`, migration 0161).
 *   Authentication readiness is derived and never stored: `ACTIVE`, an established PIN and an `ACTIVE` device that carries a public key.
 * - **The application** (SLICE-009, D-09-02 option (a), migration 0157): `created_by` is the maker, `approved_by` the checker (whoever approved **or
 *   rejected** the profile, non-null exactly when the status has left `PENDING_APPROVAL`), `decided_at` the moment of the decision and
 *   `decision_reason_code` the reason of a rejection. The riders the seed makes carry the reserved system actor as both actors. No foreign key: the
 *   reserved actor is no identity of any table (reserved-system-actor.ts). **The checker is not the maker** unless the maker holds the approval at tier P
 *   (migration 0158, the trigger of `vendor_organization` in 0138 and of `staff_identity` in 0032).
 * - **The hub is the primary hub** and is stable: a temporary assignment is another entity and never overwrites it (section 34.9).
 * - **The PIN is a hash, the moment it was established and its generation**, null (and zero) until the rider sets it at enrolment, and together.
 *   The generation says which PIN a sign-in verified: it rises by one when the PIN is set or replaced (a first enrolment, a replacement
 *   handset), and a rehash at a new cost keeps it, exactly as the staff credential's does. **The registering officer never sees or chooses it.**
 * - **The lockout** (`failed_attempt_count`, `locked_until`) lives on the PIN record, is never returned by any operation and is no part of the
 *   record's version, so an identifier that does not exist has no counter. It counts only a wrong PIN after a valid signature
 *   (SECURITY_DESIGN.md section 13.4b).
 * - **The hash is not readable through the table by the API runtime**: that login holds `SELECT` on every column but `pin_hash`, so no
 *   statement under it, in any context, can select it; the authentication capability reads it through `melarc.rider_pin_hash`.
 *
 * This file is the *shape*. The migration (`0040_rider_identity_and_devices.sql`) adds by hand, in the same change: the owner (`melarc_owner`),
 * `ENABLE` and `FORCE ROW LEVEL SECURITY`, the policies, the grants, the guard, the functions and the fixture's entry point.
 */
export const riderIdentity = pgTable(
  'rider_identity',
  {
    id: uuid('id').primaryKey(),
    /** E.164, unique. */
    phone: text('phone').notNull(),
    fullName: text('full_name').notNull(),
    status: text('status').notNull(),
    /** Stable: a temporary assignment never overwrites it. */
    primaryHubId: uuid('primary_hub_id').notNull(),
    /** The Argon2id hash string of the PIN: null until the rider establishes it at enrolment. */
    pinHash: text('pin_hash'),
    pinEstablishedAt: timestamp('pin_established_at', { withTimezone: true }),
    /** 0 while there is no PIN; 1 or more once there is, raised by one on every replacement and unchanged by a rehash. */
    credentialGeneration: bigint('credential_generation', { mode: 'number' }).notNull().default(0),
    failedAttemptCount: integer('failed_attempt_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The maker: the officer who created the rider, or the reserved system actor for a fixture. Written once, at creation. */
    createdBy: uuid('created_by').notNull(),
    /** The checker: whoever approved or rejected the profile. Null exactly while the rider is `PENDING_APPROVAL`. */
    approvedBy: uuid('approved_by'),
    /** The moment of that decision, the database's. Null exactly while the rider is `PENDING_APPROVAL`. */
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    /** The reason code of a rejection (the `RIDER_PROFILE_REJECTION` domain). Null for an approval and while pending. */
    decisionReasonCode: text('decision_reason_code'),
    /** The grounds of the suspension in force: one of four, set while `status` is `SUSPENDED` and null otherwise (the audit event of a lifted suspension keeps them). Milestone B, migration 0161. */
    suspensionGrounds: text('suspension_grounds'),
  },
  (table) => [
    // No cascade: a hub that a rider belongs to is never removed under it.
    foreignKey({
      name: 'rider_identity_primary_hub_fkey',
      columns: [table.primaryHubId],
      foreignColumns: [hub.id],
    }).onDelete('restrict'),
    // One holder at a time: a rejected application releases its number (SLICE-009, state-machines.md section 27).
    uniqueIndex('rider_identity_phone_key')
      .on(table.phone)
      .where(sql`${table.status} <> 'REJECTED'`),
    check(
      'rider_identity_status_closed',
      sql.raw(`"rider_identity"."status" IN (${quoted(RIDER_STATUSES)})`),
    ),
    check(
      'rider_identity_phone_shape',
      sql.raw(`"rider_identity"."phone" ~ '${RIDER_PHONE_PATTERN}'`),
    ),
    check('rider_identity_name_not_empty', sql`length(btrim(${table.fullName})) > 0`),
    check(
      'rider_identity_pin_whole',
      sql`(${table.pinHash} IS NULL) = (${table.pinEstablishedAt} IS NULL)
        AND (${table.pinHash} IS NULL) = (${table.credentialGeneration} = 0)`,
    ),
    check('rider_identity_generation_non_negative', sql`${table.credentialGeneration} >= 0`),
    check(
      'rider_identity_pin_bounded',
      sql`${table.pinHash} IS NULL OR length(${table.pinHash}) BETWEEN 1 AND 1024`,
    ),
    check('rider_identity_failed_attempts_non_negative', sql`${table.failedAttemptCount} >= 0`),
    // A checker and a moment exactly when the rider has left pending: a decision is whole, and an application that was never decided has none.
    check(
      'rider_identity_decision_whole',
      sql`(${table.approvedBy} IS NOT NULL) = (${table.status} <> 'PENDING_APPROVAL')
        AND (${table.decidedAt} IS NOT NULL) = (${table.approvedBy} IS NOT NULL)`,
    ),
    // A rejection says why, and nothing else carries a reason.
    check(
      'rider_identity_rejection_has_reason',
      sql`(${table.decisionReasonCode} IS NOT NULL) = (${table.status} = 'REJECTED')`,
    ),
    check(
      'rider_identity_reason_not_blank',
      sql`${table.decisionReasonCode} IS NULL OR length(btrim(${table.decisionReasonCode})) > 0`,
    ),
    // A pending or a rejected rider grants nothing: it holds no PIN and no lockout (the PIN is set at an enrolment, which neither reaches).
    check(
      'rider_identity_unapproved_holds_nothing',
      sql`${table.status} NOT IN ('PENDING_APPROVAL', 'REJECTED')
        OR (${table.pinHash} IS NULL AND ${table.failedAttemptCount} = 0 AND ${table.lockedUntil} IS NULL)`,
    ),
    // A lock is a consequence of failures: it exists only while the count is above zero, and only for a rider who holds a PIN to lock.
    check(
      'rider_identity_lock_has_failures',
      sql`${table.lockedUntil} IS NULL OR (${table.failedAttemptCount} > 0 AND ${table.credentialGeneration} > 0)`,
    ),
    // The grounds of a suspension are one of the four of the closed set (SLICE-009, Milestone B), and exist only while the rider is suspended: a reactivation or an offboarding takes them off the record.
    check(
      'rider_identity_grounds_closed',
      sql.raw(
        `"rider_identity"."suspension_grounds" IS NULL OR "rider_identity"."suspension_grounds" IN (${quoted(SUSPENSION_GROUNDS)})`,
      ),
    ),
    check(
      'rider_identity_grounds_while_suspended',
      sql`${table.suspensionGrounds} IS NULL OR ${table.status} = 'SUSPENDED'`,
    ),
  ],
);
