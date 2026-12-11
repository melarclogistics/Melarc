import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type pg from 'pg';

import { runSeed, type SeedPlan } from '../../../src/platform/database/seed/seed-helper.js';
import { PROVISIONING_ROLE } from '../../../src/platform/database/technical-roles.js';
import { SLICE_000_GRANTS } from '../../../src/tools/seed/bundles.js';
import { IDENTITY_REASONS, reasonCodeRow } from '../../../src/tools/seed/reasons.js';
import { referenceSeedPlan } from '../../../src/tools/seed/reference-seed.js';
import { EARLIER_PERMISSION_KEYS } from './earlier-permission-keys.js';
import { buildService } from './service.js';
import type { TestDatabase } from './test-database.js';

/**
 * A database as it was seeded before SLICE-001 (27 October 2026, the owner's), and a migration applied to it the way the migrator
 * applies it (S1.8; migrations 0043 and 0044). Test support: a test of what a later migration does to a database that is already seeded starts here.
 */

/** The permission SLICE-001 added to the catalogue: absent from a database seeded before it. */
export const SLICE_001_PERMISSION = 'pickup.handshake.resolve';

const MIGRATIONS = resolve(import.meta.dirname, '../../../migrations');

/**
 * The seed plan of a database as it was seeded on 27 October 2026: **the catalogue of that day** (`EARLIER_PERMISSION_KEYS`, frozen: no `pickup.handshake.resolve`, no key of a later slice), the
 * SLICE-000 grants, the twelve identity reasons only (the workflow reasons came with SLICE-001, and the two of a rider's rejection, the three of a bundle change's proposal and the one of a first
 * authenticator's link, whose domains a schema of that day does not allow, with SLICE-009) and the fixed policy at revision 1. *Until 7 December 2026 the catalogue was today's less one key, so a migration that granted a key of a later slice without
 * inserting it (`0160`) passed here and failed on the owner's database (the SLICE-009 findings, item 8).*
 */
export function earlierSeedPlan(): SeedPlan {
  const plan = referenceSeedPlan();
  const earlier = new Set(EARLIER_PERMISSION_KEYS);
  return {
    ...plan,
    payload: {
      ...plan.payload,
      permission: (plan.payload.permission ?? []).filter(
        (row) => typeof row.key === 'string' && earlier.has(row.key),
      ),
      reason_code: IDENTITY_REASONS.filter(
        (reason) =>
          !(
            ['RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE', 'STAFF_MFA_ENROLMENT'] as readonly string[]
          ).includes(reason.domain),
      ).map((reason) => reasonCodeRow(reason)),
      // The old seed named no revision: a fixed policy started at 1, whatever the build declared (migration 0046 changed that).
      fixed_permission_policy: (plan.payload.fixed_permission_policy ?? []).map((row) => ({
        principal_type: row.principal_type,
      })),
      role_bundle_grant: SLICE_000_GRANTS.map((grant) => ({
        bundle_id: grant.bundleId,
        permission_key: grant.permissionKey,
        hub_scope: grant.hubScope,
        ownership_scope: grant.ownershipScope,
        tier: grant.tier,
      })),
    },
  };
}

/** The two keys `0160` grants and does not insert: **the one known exception** to the rule of a slice's keys (MIGRATION_AND_SEEDING.md section 4; the SLICE-009 findings, item 8, 7 December 2026). */
export const KEYS_0160_DOES_NOT_INSERT: readonly string[] = [
  'staff.suspension.lift',
  'staff.rider_availability.set',
];

/**
 * What a database seeded before SLICE-009 needs before `0160` can run: the two keys in its catalogue. A real one gets them from its reset (a fresh migrate and seed, the tested way, as the owner's took
 * on 6 December 2026); here they are written as the administrator, so that a test of the migrations after `0160` can go on. **No other migration may need this**: one that does fails where it is applied.
 */
export async function insertKeysOf0160(client: Pick<pg.Client, 'query'>): Promise<void> {
  for (const key of KEYS_0160_DOES_NOT_INSERT) {
    await client.query(
      `insert into permission (key, domain) values ($1, $2) on conflict do nothing`,
      [key, key.split('.')[0] ?? ''],
    );
  }
}

/** Seeds a freshly migrated database with the earlier content, as the provisioning login, in one transaction. */
export async function seedEarlierContent(database: TestDatabase): Promise<void> {
  const { service, close } = buildService(database, { login: PROVISIONING_ROLE });
  try {
    await runSeed(service, earlierSeedPlan());
  } finally {
    await close();
  }
}

/**
 * Applies one migration file as the migration login, the way the migrator applies it: the file's statements, in order, in one
 * transaction at the server's default isolation (read committed). `client` is a connection of the migration login.
 */
export async function applyMigration(client: pg.Client, fileName: string): Promise<void> {
  const statements = readFileSync(resolve(MIGRATIONS, fileName), 'utf8')
    .replaceAll('\r\n', '\n')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  await client.query('BEGIN');
  try {
    for (const statement of statements) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/**
 * The statements of the migration `*_failure_category_and_photo.sql` that give the eight failure reasons their categories in a database seeded before it (D-A4): the update policy
 * that exists for the migration alone, the backfill under the seed capability, the dropping of that policy, and the check that makes a category mandatory for the failure domain. Read
 * from the migration file itself (found by its name, whatever its number), so that a test of "a database seeded earlier" runs the very text the migrator runs. A database migrated to
 * the head already holds the check, and the migrations that wrote the failure reasons (0054) write them with no category, so a test that applies those again drops the check first and
 * puts it back after the backfill (`applyReasonMigrations` of `pickup-reasons.db.test.ts`).
 */
export interface FailureCategoryMigration {
  readonly backfill: readonly string[];
  readonly constraint: string;
}

export function failureCategoryMigration(): FailureCategoryMigration {
  const files = readdirSync(MIGRATIONS).filter((name) =>
    name.endsWith('_failure_category_and_photo.sql'),
  );
  if (files.length !== 1 || files[0] === undefined) {
    throw new Error(
      `there are ${String(files.length)} migrations named *_failure_category_and_photo`,
    );
  }
  const statements = readFileSync(resolve(MIGRATIONS, files[0]), 'utf8')
    .replaceAll('\r\n', '\n')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  const one = (needle: string): string => {
    const found = statements.filter((statement) => statement.includes(needle));
    if (found.length !== 1 || found[0] === undefined) {
      throw new Error(
        `${files[0] ?? 'the migration'} holds ${String(found.length)} statements with ${needle}`,
      );
    }
    return found[0];
  };
  return {
    backfill: [
      one('CREATE POLICY "reason_code_seed_category"'),
      one('DO $failure_categories$'),
      one('DROP POLICY "reason_code_seed_category"'),
    ],
    constraint: one('ADD CONSTRAINT "reason_code_failure_category_by_domain"'),
  };
}
