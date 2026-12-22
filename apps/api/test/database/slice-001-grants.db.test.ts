import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUILD_FIXED_POLICY } from '../../src/app.module.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import {
  BUNDLE_CHANGE_GRANTS,
  BUNDLE_IDS,
  CONTACT_CORRECTION_GRANTS,
  FIRST_AUTHENTICATOR_GRANTS,
  GRANTS,
  INTAKE_REOPEN_GRANTS,
  NOTIFICATION_READ_GRANTS,
  RECIPIENT_CALL_GRANTS,
  DELIVERY_PLAN_GRANTS,
  DELIVERY_READINESS_GRANTS,
  DELIVERY_COMMITMENT_GRANTS,
  CONTACT_ASSISTANCE_GRANTS,
  REPRICE_GRANTS,
  RIDER_STANDING_GRANTS,
  RUN_CLOSE_GRANTS,
  SENDER_BLOCK_GRANTS,
  SLICE_000_GRANTS,
  SLICE_001_GRANTS,
  VENDOR_ALLOWANCE_GRANTS,
  VENDOR_SUSPENSION_GRANTS,
  VENDOR_CREATE_GRANTS,
  type GrantSeed,
} from '../../src/tools/seed/bundles.js';
import { PERMISSION_KEYS } from '../../src/tools/seed/permission-keys.js';
import { EARLIER_PERMISSION_KEYS } from './support/earlier-permission-keys.js';
import {
  applyMigration,
  insertKeysOf0160,
  seedEarlierContent,
  SLICE_001_PERMISSION,
} from './support/earlier-seed.js';
import { observe, type Observer } from './support/observe.js';
import { assemble, staffPersona, type Machinery } from './support/personas.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S1.8, Gate 1: the grants of SLICE-001 reach a database that was seeded before them (migration 0043), and a new database gets the same
 * from the seed (`tools/seed/bundles.ts`), by one rule. The owner's database is the first case: seeded on 27 October 2026 with the
 * SLICE-000 keys, then migrated. The claims, each against a real PostgreSQL:
 *
 * - **Only an addition.** The bundles rise one revision, keep their floor (so no session is ended), lose no grant and change none; the
 *   fixed policy of the Vendor and the Rider rises one revision and keeps its floor.
 * - **Converge.** An earlier seed plus the migration holds exactly the grants a new seed writes: the two cannot drift.
 * - **Nothing to do is nothing done.** An unseeded database is untouched (the seed writes everything there); a seeded one that
 *   already holds the grants is untouched; and the file may run again.
 * - **OB-S1-03.** A session issued before the migration keeps its snapshot and stays live; a sign-in after it carries the new keys.
 *
 * Migration 0057 (S1.12e) adds the one key of the Ops message log, `notification.read`, to the three staff bundles the catalogue gives it
 * to, by the same rule and under the same claims; it is tested after 0043, as the owner's database meets them.
 *
 * Migration 0075 (task P1; the Product Owner's decision of 5 November 2026) widens the Platform Admin's operational grants from their own
 * hub to all hubs, `staff.device.reregister` excepted, as an addition that ends no session (`AC-SLICE-001-84`); it is tested after 0057.
 * The three lists the earlier migrations carry (`SLICE_000_GRANTS`, `SLICE_001_GRANTS`, `NOTIFICATION_READ_GRANTS`) are the content as first
 * written, and `GRANTS` is what a new seed writes with the decisions applied.
 *
 * Migration 0077 (task P1.1; the Product Owner's decision of 6 November 2026) widens the one grant 0075 left at the Platform Admin's own hub,
 * `staff.device.reregister`, to all hubs, the same way (`AC-SLICE-000-23`); it is tested after 0075, where a database seeded on 5 November is.
 *
 * Migration 0136 (S8.5, SLICE-008 Milestone A) adds the one key that lets Ops create a vendor, `vendor.organization.create`, to the three staff bundles
 * the catalogue gives it to (A S P: own hub, the Platform Admin's at every hub), by the same rule and under the same claims; it is tested after 0130.
 *
 * Migration 0160 (S9.13, SLICE-009 Milestone B) adds the four keys of a rider's standing (the Product Owner's decision of 4 December 2026, D-09-03), by the same rule and under the same claims; it is tested last,
 * after 0151.
 *
 * Migration 0169 (S9.27, SLICE-009 Milestone D) adds the two keys of a staff member's bundle change (the Product Owner's decision of 5 December 2026, D-09-09), to Senior Ops and the Platform Admin and not to Ops Staff, by the same rule and under the same claims; it is tested after 0160.
 *
 * Migration 0183 (SLICE-001 Stage 5, 1c; D-CL2, the Product Owner's decisions of 5 and 8 December 2026) inserts the key of an officer's close of a run in the hub's name, `hub.handover.record`, and gives it to
 * Senior Ops at its own hub and the Platform Admin at every hub and to no one else, by the same rule and under the same claims; it is tested after 0169.
 *
 * Migration 0186 (D-09-22, the Product Owner's decision of 8 December 2026) puts the key of a first authenticator, `staff.mfa.enrol`, in the catalogue and gives it to Senior Ops at its hub and the Platform Admin at
 * every hub, by the same rule and under the same claims, and writes the reason of the act; it is tested after 0183.
 *
 * Migration 0188 (D-08-15 (4), SLICE-008; the Product Owner's approval of 9 December 2026) puts the key of the correction of a vendor's business contact, `vendor.contact.correct`, in the catalogue and gives it
 * to Senior Ops at its hub and the Platform Admin at every hub, and to no one else (Ops Staff do not hold it), by the same rule and under the same claims; it is tested after 0186.
 *
 * Migration 0190 (D-08-09, SLICE-008; the Product Owner's approval of 9 December 2026) gives the two keys of a sender's block, `vendor.sender_block.create` (in the catalogue since the first seed and granted to nobody)
 * and `vendor.sender_block.lift` (new, put in the catalogue first), to Senior Ops at its hub and the Platform Admin at every hub, and to no one else, by the same rule and under the same claims; it is tested last, after 0188.
 *
 * Migration 0192 (SLICE-001 Stage 5, item 2; D-CL9, the Product Owner's decisions of 5 and 9 December 2026) gives the key of the reopen of a closed intake, `hub.intake.reopen` (in the catalogue since the first seed and
 * granted to nobody), to Senior Ops at its hub and the Platform Admin at every hub, and to no one else, by the same rule and under the same claims; it is tested last, after 0190.
 *
 * Migration 0195 (SLICE-002, task B1) gives the key of the recipient's call before dispatch, `dispatch.recipient_confirmation.work`, to Ops Staff and Senior Ops at their hub, the Platform Admin at every hub and the
 * Rider on its assigned parcels, and releases the Rider's fixed policy (revision 3) as an addition; it is tested after 0192.
 *
 * Migration 0223 (SLICE-002) gives `delivery.commitment.revise` to Ops Staff, Senior Ops and the Platform Admin, `delivery.read` to the same officers, the Rider and the Vendor, and releases both fixed policies as an
 * addition; it is applied with the other grant migrations and tested after 0206.
 *
 * The migration is applied here as the migrator applies it: the file's statements, as the migration login, in one transaction.
 */
const MIGRATION = '0043_slice_001_grants.sql';
const NOTIFICATION_MIGRATION = '0057_notification_read_grant.sql';
const PLATFORM_ADMIN_MIGRATION = '0075_platform_admin_every_hub.sql';
const DEVICE_REPLACEMENT_MIGRATION = '0077_platform_admin_device_replacement.sql';
const REPRICE_MIGRATION = '0130_reprice_grants.sql';
const VENDOR_CREATE_MIGRATION = '0136_vendor_organization_create_grant.sql';
const VENDOR_ALLOWANCE_MIGRATION = '0148_vendor_allowance_grants.sql';
const VENDOR_SUSPENSION_MIGRATION = '0151_vendor_suspension_grants.sql';
const RIDER_STANDING_MIGRATION = '0160_rider_standing_grants.sql';
const BUNDLE_CHANGE_MIGRATION = '0169_bundle_change_grants.sql';
const RUN_CLOSE_MIGRATION = '0183_close_in_the_hubs_name_grants.sql';
const FIRST_AUTHENTICATOR_MIGRATION = '0186_first_authenticator_grants.sql';
const CONTACT_CORRECTION_MIGRATION = '0188_vendor_contact_correction_grants.sql';
const SENDER_BLOCK_MIGRATION = '0190_ad_hoc_sender_block_grants.sql';
const INTAKE_REOPEN_MIGRATION = '0192_reopen_a_closed_intake_grants.sql';
const RECIPIENT_CALL_MIGRATION = '0195_recipient_call_grants.sql';
const DELIVERY_PLAN_MIGRATION = '0204_delivery_run_grants.sql';
const DELIVERY_READINESS_MIGRATION = '0206_delivery_readiness_grants.sql';
const DELIVERY_COMMITMENT_MIGRATION = '0223_delivery_commitment_grants.sql';
const CONTACT_ASSISTANCE_MIGRATION = '0228_contact_assistance_grant.sql';
/** The revisions of the fixed policies SLICE-001's release recorded (migration 0043), which hold until the release of the recipient's call (0195) raises the Rider's. */
const RELEASE_0043 = { VENDOR: 2, RIDER: 2 } as const;

/** The grants as the first two migrations leave them: what the owner's database held before the decision of 5 November 2026. */
const HISTORY: readonly GrantSeed[] = [
  ...SLICE_000_GRANTS,
  ...SLICE_001_GRANTS,
  ...NOTIFICATION_READ_GRANTS,
];

const bundleIds = Object.values(BUNDLE_IDS);
const NEW_PERMISSION = SLICE_001_PERMISSION;
const applyMigrationFile = (client: pg.Client): Promise<void> => applyMigration(client, MIGRATION);
const applyNotificationFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, NOTIFICATION_MIGRATION);
const applyPlatformAdminFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, PLATFORM_ADMIN_MIGRATION);
const applyDeviceReplacementFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, DEVICE_REPLACEMENT_MIGRATION);
const applyRepriceFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, REPRICE_MIGRATION);
const applyVendorCreateFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, VENDOR_CREATE_MIGRATION);
const applyVendorAllowanceFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, VENDOR_ALLOWANCE_MIGRATION);
const applyVendorSuspensionFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, VENDOR_SUSPENSION_MIGRATION);
const applyRiderStandingFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, RIDER_STANDING_MIGRATION);
const applyBundleChangeFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, BUNDLE_CHANGE_MIGRATION);
const applyRunCloseFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, RUN_CLOSE_MIGRATION);
const applyFirstAuthenticatorFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, FIRST_AUTHENTICATOR_MIGRATION);
const applyContactCorrectionFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, CONTACT_CORRECTION_MIGRATION);
const applySenderBlockFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, SENDER_BLOCK_MIGRATION);
const applyIntakeReopenFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, INTAKE_REOPEN_MIGRATION);
const applyRecipientCallFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, RECIPIENT_CALL_MIGRATION);
const applyDeliveryPlanFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, DELIVERY_PLAN_MIGRATION);
const applyDeliveryReadinessFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, DELIVERY_READINESS_MIGRATION);
const applyDeliveryCommitmentFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, DELIVERY_COMMITMENT_MIGRATION);
const applyContactAssistanceFile = (client: pg.Client): Promise<void> =>
  applyMigration(client, CONTACT_ASSISTANCE_MIGRATION);
/** Every migration that carries grants, in the order the migrator runs them. */
const applyBoth = async (client: pg.Client): Promise<void> => {
  await applyMigrationFile(client);
  await applyNotificationFile(client);
  await applyPlatformAdminFile(client);
  await applyDeviceReplacementFile(client);
  await applyRepriceFile(client);
  await applyVendorCreateFile(client);
  await applyVendorAllowanceFile(client);
  await applyVendorSuspensionFile(client);
  await applyRiderStandingFile(client);
  await applyBundleChangeFile(client);
  await applyRunCloseFile(client);
  await applyFirstAuthenticatorFile(client);
  await applyContactCorrectionFile(client);
  await applySenderBlockFile(client);
  await applyIntakeReopenFile(client);
  await applyRecipientCallFile(client);
  await applyDeliveryPlanFile(client);
  await applyDeliveryReadinessFile(client);
  await applyDeliveryCommitmentFile(client);
  await applyContactAssistanceFile(client);
};

/**
 * What a new seed wrote on 5 November 2026, after migration 0075: the Platform Admin's operational grants at all hubs but `staff.device.reregister`,
 * which the decision of 6 November 2026 (migration 0077) then widened. `GRANTS` is the content since.
 */
/** What a new seed wrote before the Vendor's submissions (migration 0228): `GRANTS` without `CONTACT_ASSISTANCE_GRANTS`. */
const GRANTS_BEFORE_CONTACT_ASSISTANCE: readonly GrantSeed[] = GRANTS.filter(
  (grant) =>
    !CONTACT_ASSISTANCE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the keys of a delivery promise (migration 0223): `GRANTS` without `DELIVERY_COMMITMENT_GRANTS`. */
const GRANTS_BEFORE_DELIVERY_COMMITMENT: readonly GrantSeed[] =
  GRANTS_BEFORE_CONTACT_ASSISTANCE.filter(
    (grant) =>
      !DELIVERY_COMMITMENT_GRANTS.some(
        (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
      ),
  );
/** What a new seed wrote before the keys of a day's readiness (SLICE-002, task C4, migration 0206): `GRANTS` without `DELIVERY_READINESS_GRANTS`. */
const GRANTS_BEFORE_DELIVERY_READINESS: readonly GrantSeed[] =
  GRANTS_BEFORE_DELIVERY_COMMITMENT.filter(
    (grant) =>
      !DELIVERY_READINESS_GRANTS.some(
        (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
      ),
  );
/** What a new seed wrote before the keys of a draft run (SLICE-002, task C1, migration 0204): `GRANTS` without the keys of `DELIVERY_PLAN_GRANTS` (nor the later keys of 0206). */
const GRANTS_BEFORE_DELIVERY_PLAN: readonly GrantSeed[] = GRANTS_BEFORE_DELIVERY_READINESS.filter(
  (grant) =>
    !DELIVERY_PLAN_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the key of the recipient's call (SLICE-002, task B1, migration 0195): `GRANTS` without the keys of `RECIPIENT_CALL_GRANTS` (nor the later keys of 0204). */
const GRANTS_BEFORE_RECIPIENT_CALL: readonly GrantSeed[] = GRANTS_BEFORE_DELIVERY_PLAN.filter(
  (grant) =>
    !RECIPIENT_CALL_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the key of the reopen of a closed intake (SLICE-001 Stage 5, item 2, migration 0192): `GRANTS` without the key of `INTAKE_REOPEN_GRANTS` (nor the later keys of 0195). */
const GRANTS_BEFORE_INTAKE_REOPEN: readonly GrantSeed[] = GRANTS_BEFORE_RECIPIENT_CALL.filter(
  (grant) =>
    !INTAKE_REOPEN_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the keys of a sender's block (D-08-09, migration 0190): `GRANTS` without the keys of `SENDER_BLOCK_GRANTS` (nor the later key of 0192). */
const GRANTS_BEFORE_SENDER_BLOCK: readonly GrantSeed[] = GRANTS_BEFORE_INTAKE_REOPEN.filter(
  (grant) =>
    !SENDER_BLOCK_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the key of the correction of a vendor's business contact (D-08-15 (4), migration 0188): `GRANTS` without the key of `CONTACT_CORRECTION_GRANTS` (nor the later keys of 0190). */
const GRANTS_BEFORE_CONTACT_CORRECTION: readonly GrantSeed[] = GRANTS_BEFORE_SENDER_BLOCK.filter(
  (grant) =>
    !CONTACT_CORRECTION_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the key of a first authenticator (D-09-22, migration 0186): `GRANTS` without the key of `FIRST_AUTHENTICATOR_GRANTS` (nor the later key of 0188). */
const GRANTS_BEFORE_FIRST_AUTHENTICATOR: readonly GrantSeed[] =
  GRANTS_BEFORE_CONTACT_CORRECTION.filter(
    (grant) =>
      !FIRST_AUTHENTICATOR_GRANTS.some(
        (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
      ),
  );
/** What a new seed wrote before the key of the close in the hub's name (SLICE-001 Stage 5, 1c, migration 0183): `GRANTS` without the key of `RUN_CLOSE_GRANTS` (nor the later key of 0186). */
const GRANTS_BEFORE_RUN_CLOSE: readonly GrantSeed[] = GRANTS_BEFORE_FIRST_AUTHENTICATOR.filter(
  (grant) =>
    !RUN_CLOSE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the two keys of a bundle change (S9.27, migration 0169): `GRANTS` without the keys of `BUNDLE_CHANGE_GRANTS` (nor the later keys of 0183 and 0186). */
const GRANTS_BEFORE_BUNDLE_CHANGE: readonly GrantSeed[] = GRANTS_BEFORE_RUN_CLOSE.filter(
  (grant) =>
    !BUNDLE_CHANGE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the four keys of a rider's standing (S9.13, migration 0160): `GRANTS` without the keys of `RIDER_STANDING_GRANTS` (nor the later keys of 0169). */
const GRANTS_BEFORE_RIDER_STANDING: readonly GrantSeed[] = GRANTS_BEFORE_BUNDLE_CHANGE.filter(
  (grant) =>
    !RIDER_STANDING_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the six keys of suspension (S8.20 to S8.26, migration 0151): `GRANTS` without the keys of `VENDOR_SUSPENSION_GRANTS` (nor the later keys of 0160). */
const GRANTS_BEFORE_SUSPENSION: readonly GrantSeed[] = GRANTS_BEFORE_RIDER_STANDING.filter(
  (grant) =>
    !VENDOR_SUSPENSION_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the two keys of the account allowance (S8.18, migration 0148): `GRANTS` without the keys of `VENDOR_ALLOWANCE_GRANTS` (nor the later ones of 0151). */
const GRANTS_BEFORE_ALLOWANCE: readonly GrantSeed[] = GRANTS_BEFORE_SUSPENSION.filter(
  (grant) =>
    !VENDOR_ALLOWANCE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before the grant that lets Ops create a vendor (S8.5, migration 0136): `GRANTS` without the key of `VENDOR_CREATE_GRANTS` (nor the later keys of 0148). */
const GRANTS_BEFORE_VENDOR_CREATE: readonly GrantSeed[] = GRANTS_BEFORE_ALLOWANCE.filter(
  (grant) =>
    !VENDOR_CREATE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);
/** What a new seed wrote before controlled repricing (S1.39g, migration 0130) was granted: `GRANTS` without the two keys of `REPRICE_GRANTS` (nor the later key of 0136). */
const GRANTS_BEFORE_REPRICE: readonly GrantSeed[] = GRANTS_BEFORE_VENDOR_CREATE.filter(
  (grant) =>
    !REPRICE_GRANTS.some(
      (added) => added.bundleId === grant.bundleId && added.permissionKey === grant.permissionKey,
    ),
);

const AFTER_0075: readonly GrantSeed[] = GRANTS_BEFORE_REPRICE.map((grant) =>
  grant.bundleId === BUNDLE_IDS.platformAdmin && grant.permissionKey === 'staff.device.reregister'
    ? { ...grant, hubScope: 'own' as const }
    : grant,
);

const labelOf = (grant: GrantSeed): string =>
  [
    grant.bundleId,
    grant.permissionKey,
    grant.hubScope,
    grant.ownershipScope,
    grant.tier ?? '-',
  ].join('|');

interface World {
  readonly database: TestDatabase;
  readonly migration: pg.Client;
  readonly observer: Observer;
  close(): Promise<void>;
}

async function world(): Promise<World> {
  const database = await createTestDatabase();
  const migration = clientFor(database.urlFor(MIGRATION_ROLE));
  await migration.connect();
  const observer = await observe(database);
  return {
    database,
    migration,
    observer,
    close: async () => {
      await migration.end();
      await observer.close();
      await database.drop();
    },
  };
}

const bundles = (observer: Observer) =>
  observer.rows<{ id: string; revision: number; reduction_floor: number }>(
    `select id, revision, reduction_floor from role_bundle order by id`,
  );
const policies = (observer: Observer) =>
  observer.rows<{ principal_type: string; revision: number; minimum_revision: number }>(
    `select principal_type, revision, minimum_revision from fixed_permission_policy order by principal_type`,
  );
const grantsHeld = async (observer: Observer): Promise<string[]> =>
  (
    await observer.rows<{
      bundle_id: string;
      permission_key: string;
      hub_scope: string;
      ownership_scope: string;
      tier: string | null;
    }>(`select bundle_id, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant`)
  )
    .map((row) =>
      [row.bundle_id, row.permission_key, row.hub_scope, row.ownership_scope, row.tier ?? '-'].join(
        '|',
      ),
    )
    .toSorted();
const permissionCount = async (observer: Observer): Promise<number> => observer.count('permission');

/**
 * The event a widening writes (audit finding A3, `AC-SLICE-001-85`; migration 0078): the bundle-change primitive, as 0078 replaced it, records an
 * addition. These migrations are applied here, one file at a time, to a database that already holds 0078, so the primitive is the new one and the
 * events are its own. (What 0078 writes for a database that applied them under the old primitive is `platform-admin-widening-record.db.test.ts`.)
 */
const wideningsOf = (observer: Observer, bundleId: string, correlationId: string) =>
  observer.rows<{
    enhanced: boolean;
    outcome: string;
    actor_type: string;
    actor_id: string | null;
    object_type: string;
    related_ids: unknown;
    before_after: unknown;
    detail: unknown;
  }>(
    `select enhanced, outcome, actor_type, actor_id, object_type, related_ids, before_after, detail from audit_event
      where event_code = 'permission.bundle.widened' and object_id = $1 and correlation_id = $2`,
    [bundleId, correlationId],
  );
/** A grant as the event writes it: permission_key|hub_scope|ownership_scope|tier. */
const eventText = (grant: GrantSeed, hubScope: string): string =>
  [grant.permissionKey, hubScope, grant.ownershipScope, grant.tier ?? '-'].join('|');
/** The grants of the Platform Admin at their own hub as first written, by key: the 34 that 0075 and 0077 widened between them. */
const PLATFORM_ADMIN_OWN: readonly GrantSeed[] = HISTORY.filter(
  (grant) => grant.bundleId === BUNDLE_IDS.platformAdmin && grant.hubScope === 'own',
).toSorted((left, right) => (left.permissionKey < right.permissionKey ? -1 : 1));
const REREGISTER = 'staff.device.reregister';
const LABEL_0075 = 'release-p1#platform-admin-every-hub';
const LABEL_0077 = 'release-p1-1#platform-admin-device-replacement';

describe('a database that has not been seeded', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => {
    await w.close();
  });

  // Break caught: the migration failing on an empty database (NOT_FOUND from the bundle change) and so stopping every new database
  // at its first migrate, or filling the tables before the seed, which would then refuse a table that is not empty.
  it('is left empty by the migration, whether it ran at creation or runs again', async () => {
    expect(await permissionCount(w.observer)).toBe(0);
    expect(await bundles(w.observer)).toEqual([]);
    await applyBoth(w.migration);
    expect(await permissionCount(w.observer)).toBe(0);
    expect(await bundles(w.observer)).toEqual([]);
    expect(await policies(w.observer)).toEqual([]);
    expect(await w.observer.count('role_bundle_grant')).toBe(0);
  });

  // Break caught: a new database seeded at one revision and then migrated into a different one, or the seed refused because the
  // migration had already written part of what it writes.
  // Break caught (the release of SLICE-001 found a gap): a new database seeded at revision 1 while its build declares 2. The next reduction
  // raises the floor from the stored revision, so it would end no session issued under 2, and a reduction would silently not reduce.
  it('is seeded with the whole content, its fixed policy at the revision of the build that seeds it, and a migration after the seed changes nothing', async () => {
    await seedReferenceData(w.database);
    expect(await permissionCount(w.observer)).toBe(PERMISSION_KEYS.length);
    expect(await grantsHeld(w.observer)).toEqual(GRANTS.map(labelOf).toSorted());
    const before = await bundles(w.observer);
    // A bundle starts at revision 1 and floor 1 whatever it holds: its sessions record the revision they were issued from.
    expect(before.map((row) => [row.revision, row.reduction_floor])).toEqual(
      bundleIds.map(() => [1, 1]),
    );

    await applyBoth(w.migration);

    expect(await bundles(w.observer)).toEqual(before);
    expect(await grantsHeld(w.observer)).toEqual(GRANTS.map(labelOf).toSorted());
    expect(await policies(w.observer)).toEqual([
      { principal_type: 'RIDER', revision: BUILD_FIXED_POLICY.RIDER, minimum_revision: 1 },
      { principal_type: 'VENDOR', revision: BUILD_FIXED_POLICY.VENDOR, minimum_revision: 1 },
    ]);
    expect(await permissionCount(w.observer)).toBe(PERMISSION_KEYS.length);
  });
});

describe('a database seeded before SLICE-001 (the owner’s)', () => {
  let w: World;
  let built: BuiltService;
  let machinery: Machinery;
  let admin: pg.Client;
  let held: { readonly sessionId: string; readonly snapshotBefore: unknown };

  beforeAll(async () => {
    w = await world();
    await seedEarlierContent(w.database);
    built = buildService(w.database, { poolMax: 2 });
    machinery = assemble(built);
    admin = clientFor(w.database.urlFor('postgres'));
    await admin.connect();

    // A session of an Ops Staff member, issued by the real protocol before the migration (OB-S1-03).
    const persona = await staffPersona(machinery, admin, { roleBundleId: BUNDLE_IDS.opsStaff });
    const row = await w.observer.one<{ id: string; bundle_snapshot: unknown }>(
      `select id, bundle_snapshot from session where principal_id = $1`,
      [persona.identity.id],
    );
    if (row === undefined) throw new Error('the session was not issued');
    held = { sessionId: row.id, snapshotBefore: row.bundle_snapshot };
  });
  afterAll(async () => {
    await built.close();
    await admin.end();
    await w.close();
  });

  it('starts as the owner’s database is: 127 keys, SLICE-000 grants, every bundle at revision 1', async () => {
    // The catalogue of 27 October 2026, frozen (the SLICE-009 findings, item 8): until then this was today's catalogue less one key, and called 127.
    expect(EARLIER_PERMISSION_KEYS).toHaveLength(127);
    expect(await permissionCount(w.observer)).toBe(EARLIER_PERMISSION_KEYS.length);
    expect(await grantsHeld(w.observer)).toEqual(SLICE_000_GRANTS.map(labelOf).toSorted());
    expect((await bundles(w.observer)).map((row) => row.revision)).toEqual(bundleIds.map(() => 1));
  });

  describe('once migration 0043 is applied', () => {
    beforeAll(async () => {
      await applyMigrationFile(w.migration);
    });

    // Break caught: the new key left out of the permission table, so that a grant of it is refused or the key is unknown (denied).
    it('knows the key SLICE-001 added to the catalogue', async () => {
      expect(await permissionCount(w.observer)).toBe(EARLIER_PERMISSION_KEYS.length + 1);
      expect(
        await w.observer.rows(`select key, domain from permission where key = $1`, [
          NEW_PERMISSION,
        ]),
      ).toEqual([{ key: NEW_PERMISSION, domain: 'pickup' }]);
    });

    // Break caught: a grant that differs from the seed's (a scope, a tier, an ownership), which the two ways to a database would
    // then hand to different people; or a grant of SLICE-000 changed or lost.
    it('holds exactly the grants a new seed writes up to it: SLICE-000’s unchanged, SLICE-001’s added', async () => {
      const held = await grantsHeld(w.observer);
      // The key of the Ops message log comes with migration 0057, below.
      expect(held).toEqual([...SLICE_000_GRANTS, ...SLICE_001_GRANTS].map(labelOf).toSorted());
      for (const grant of SLICE_000_GRANTS) expect(held).toContain(labelOf(grant));
      for (const grant of SLICE_001_GRANTS) expect(held).toContain(labelOf(grant));
      for (const grant of NOTIFICATION_READ_GRANTS) expect(held).not.toContain(labelOf(grant));
    });

    // Break caught: an addition declared a reduction (the floor rises and every session of the bundle is ended), or a bundle that
    // gained grants without a new revision (a session cannot tell its snapshot is behind).
    it('raises every bundle by one revision and none of their floors', async () => {
      expect(await bundles(w.observer)).toEqual(
        bundleIds.toSorted().map((id) => ({ id, revision: 2, reduction_floor: 1 })),
      );
    });

    // Break caught: the fixed policy of the Vendor or the Rider not recorded as released, or declared a reduction.
    it('records the release of the fixed Vendor and Rider policy as an addition: the revision of this build, floor 1', async () => {
      // The build that carries the slice's keys declares the revision the database is told of (BUILD_FIXED_POLICY, app.module.ts).
      // The Rider's revisions 3 to 5 are the releases of the recipient's call (migration 0195), of a day's readiness (0206) and of the delivery read (0223, which also releases the Vendor's 3), below; this step records SLICE-001's.
      expect(BUILD_FIXED_POLICY).toEqual({ VENDOR: 4, RIDER: 5 });
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // Break caught: the addition ending a session (the authority-revoked event, a terminated row) of someone who lost nothing.
    it('ends no session and writes no revocation', async () => {
      const live = await w.observer.one<{ n: number }>(
        `select count(*)::int as n from session where terminated_at is null`,
      );
      expect(live?.n).toBe(1);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // OB-S1-03. Break caught: a held session rewritten to carry keys it was not issued with, or ended; and a sign-in that does not
    // read the bundle as it now is.
    it('leaves a session issued before it as issued, and gives a sign-in after it the new keys', async () => {
      const after = await w.observer.one<{
        terminated_at: Date | null;
        bundle_snapshot: unknown;
        bundle_revision: number;
      }>(`select terminated_at, bundle_snapshot, bundle_revision from session where id = $1`, [
        held.sessionId,
      ]);
      expect(after?.terminated_at).toBeNull();
      expect(after?.bundle_revision).toBe(1);
      expect(after?.bundle_snapshot).toEqual(held.snapshotBefore);
      expect(JSON.stringify(after?.bundle_snapshot)).not.toContain('pickup.request.confirm');

      const fresh = await staffPersona(machinery, admin, { roleBundleId: BUNDLE_IDS.opsStaff });
      const signedIn = await w.observer.one<{ bundle_revision: number; bundle_snapshot: unknown }>(
        `select bundle_revision, bundle_snapshot from session where principal_id = $1`,
        [fresh.identity.id],
      );
      expect(signedIn?.bundle_revision).toBe(2);
      const snapshot = JSON.stringify(signedIn?.bundle_snapshot);
      for (const key of [
        'pickup.request.confirm',
        'pickup.exception.approve',
        'hub.intake.count',
      ]) {
        expect(snapshot, key).toContain(key);
      }
      // Ops Staff do not hold the keys that start at Senior Ops (the catalogue's S P rows).
      for (const key of ['pickup.handshake.resolve', 'pickup.cancellation_charge.waive']) {
        expect(snapshot, key).not.toContain(key);
      }
    });

    // Break caught: a migration that cannot run twice (a deployment that repeats a step, a restore followed by a migrate), or that
    // raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const policiesBefore = await policies(w.observer);
      const grantsBefore = await grantsHeld(w.observer);

      await applyMigrationFile(w.migration);

      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await policies(w.observer)).toEqual(policiesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(EARLIER_PERMISSION_KEYS.length + 1);
    });
  });

  describe('once migration 0057 is applied (the key of the Ops message log)', () => {
    let liveBefore: string[];
    beforeAll(async () => {
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyNotificationFile(w.migration);
    });

    // Break caught: the key left out of a bundle the catalogue gives it to, given to one it does not (Finance reads no log), or a scope or
    // a tier that differs from the seed's, which the two ways to a database would then hand to different people.
    it('holds exactly the grants a new seed wrote up to it: the key at the own hub of Ops Staff, Senior Ops and Platform Admin, and of no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(HISTORY.map(labelOf).toSorted());
      const holders = held.filter((label) => label.split('|')[1] === 'notification.read');
      expect(holders).toEqual(NOTIFICATION_READ_GRANTS.map(labelOf).toSorted());
      expect(holders).toEqual([
        `${BUNDLE_IDS.opsStaff}|notification.read|own|any|A`,
        `${BUNDLE_IDS.seniorOps}|notification.read|own|any|S`,
        `${BUNDLE_IDS.platformAdmin}|notification.read|own|any|P`,
      ]);
    });

    // Break caught: a bundle that gained a grant without a new revision (a session cannot tell its snapshot is behind), a bundle raised
    // that did not change (Finance, the Rider, the Vendor), or a floor that rose (every session of the bundle would be ended).
    it('raises the three bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        bundleIds
          .toSorted()
          .map((id) => ({ id, revision: gained.has(id) ? 3 : 2, reduction_floor: 1 })),
      );
    });

    // Break caught: the fixed Vendor and Rider policy declared released again by a change that did not touch it.
    it('does not touch the fixed Vendor and Rider policy', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // Break caught: an addition ending a session of someone who lost nothing; and a sign-in after it that does not read the bundle as it
    // now is, or one of a bundle that did not gain the key given it.
    it('ends no session, and gives a sign-in after it the key only where the bundle gained it', async () => {
      expect(liveBefore.length).toBeGreaterThanOrEqual(2);
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);

      const ops = await staffPersona(machinery, admin, { roleBundleId: BUNDLE_IDS.opsStaff });
      const opsSession = await w.observer.one<{
        bundle_revision: number;
        bundle_snapshot: unknown;
      }>(`select bundle_revision, bundle_snapshot from session where principal_id = $1`, [
        ops.identity.id,
      ]);
      expect(opsSession?.bundle_revision).toBe(3);
      expect(JSON.stringify(opsSession?.bundle_snapshot)).toContain('notification.read');

      const finance = await staffPersona(machinery, admin, { roleBundleId: BUNDLE_IDS.finance });
      const financeSession = await w.observer.one<{
        bundle_revision: number;
        bundle_snapshot: unknown;
      }>(`select bundle_revision, bundle_snapshot from session where principal_id = $1`, [
        finance.identity.id,
      ]);
      expect(financeSession?.bundle_revision).toBe(2);
      expect(JSON.stringify(financeSession?.bundle_snapshot)).not.toContain('notification.read');
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);

      await applyNotificationFile(w.migration);

      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0075 is applied (the Platform Admin at every hub, AC-SLICE-001-84)', () => {
    let liveBefore: string[];
    let adminBefore: { readonly sessionId: string; readonly snapshotBefore: unknown };
    beforeAll(async () => {
      // A session of the Platform Admin, issued by the real protocol before the migration (OB-S1-03): its snapshot holds the grants of its own hub.
      const persona = await staffPersona(machinery, admin, {
        roleBundleId: BUNDLE_IDS.platformAdmin,
      });
      const row = await w.observer.one<{ id: string; bundle_snapshot: unknown }>(
        `select id, bundle_snapshot from session where principal_id = $1`,
        [persona.identity.id],
      );
      if (row === undefined) throw new Error('the session was not issued');
      adminBefore = { sessionId: row.id, snapshotBefore: row.bundle_snapshot };
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((each) => each.id);
      await applyPlatformAdminFile(w.migration);
    });

    // Break caught: a grant widened that the decision does not name, one left at its own hub, a tier or an ownership changed (the
    // maker-checker exception reads the tier), a key added or lost, or another bundle's grant touched; and a database seeded earlier and then
    // migrated that holds other grants than a new seed writes, which the two ways to a database would then hand to different people.
    it('holds exactly the grants a new seed wrote on 5 November: the Platform Admin at all hubs but for the one the decision of 8 October kept at its own hub, and no one else changed', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(AFTER_0075.map(labelOf).toSorted());
      const platformAdmin = BUNDLE_IDS.platformAdmin;
      const ofAdmin = held.filter((label) => label.startsWith(`${platformAdmin}|`));
      expect(ofAdmin.filter((label) => label.split('|')[2] === 'own')).toEqual([
        `${platformAdmin}|staff.device.reregister|own|any|P`,
      ]);
      expect(ofAdmin.filter((label) => label.split('|')[2] === 'none')).toEqual([
        `${platformAdmin}|permission.assignable_bundle.read|none|any|P`,
      ]);
      for (const label of ofAdmin) {
        expect(label.split('|')[3], label).toBe('any');
        expect(label.split('|')[4], label).toBe('P');
      }
      // The same keys the Platform Admin held before, none added and none lost; every other bundle's grants exactly as they were.
      expect(ofAdmin.map((label) => label.split('|')[1]).toSorted()).toEqual(
        HISTORY.filter((grant) => grant.bundleId === platformAdmin)
          .map((grant) => grant.permissionKey)
          .toSorted(),
      );
      expect(held.filter((label) => !label.startsWith(`${platformAdmin}|`))).toEqual(
        HISTORY.filter((grant) => grant.bundleId !== platformAdmin)
          .map(labelOf)
          .toSorted(),
      );
    });

    // Break caught: a widening declared a reduction (the floor rises and every session of the bundle is ended), a bundle that gained scope
    // without a new revision (a session cannot tell its snapshot is behind), or a bundle raised that did not change.
    it('raises the Platform Admin bundle by one revision, no other bundle, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        bundleIds.toSorted().map((id) => ({
          id,
          revision: id === BUNDLE_IDS.platformAdmin ? 4 : gained.has(id) ? 3 : 2,
          reduction_floor: 1,
        })),
      );
    });

    // Break caught: the fixed Vendor and Rider policy declared released again by a change that did not touch it.
    it('does not touch the fixed Vendor and Rider policy', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // OB-S1-03. Break caught: a widening that ends a session of someone who lost nothing, a held session rewritten to carry a scope it was not
    // issued with, or a sign-in after it that does not read the bundle as it now is.
    it('ends no session, leaves the session issued before as issued, and gives a sign-in after it the new scope', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((each) => each.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);

      const after = await w.observer.one<{
        terminated_at: Date | null;
        bundle_snapshot: unknown;
        bundle_revision: number;
      }>(`select terminated_at, bundle_snapshot, bundle_revision from session where id = $1`, [
        adminBefore.sessionId,
      ]);
      expect(after?.terminated_at).toBeNull();
      expect(after?.bundle_revision).toBe(3);
      expect(after?.bundle_snapshot).toEqual(adminBefore.snapshotBefore);

      const fresh = await staffPersona(machinery, admin, {
        roleBundleId: BUNDLE_IDS.platformAdmin,
      });
      const signedIn = await w.observer.one<{ bundle_revision: number; bundle_snapshot: unknown }>(
        `select bundle_revision, bundle_snapshot from session where principal_id = $1`,
        [fresh.identity.id],
      );
      expect(signedIn?.bundle_revision).toBe(4);
      const scopeOf = (snapshot: unknown, key: string): string | undefined =>
        (snapshot as { grants: { permission: string; hubScope: string }[] }).grants.find(
          (grant) => grant.permission === key,
        )?.hubScope;
      expect(scopeOf(adminBefore.snapshotBefore, 'dispatch.read')).toBe('own');
      expect(scopeOf(signedIn?.bundle_snapshot, 'dispatch.read')).toBe('all');
      expect(scopeOf(signedIn?.bundle_snapshot, 'pickup.read')).toBe('all');
      expect(scopeOf(signedIn?.bundle_snapshot, 'staff.device.reregister')).toBe('own');
    });

    // Break caught (audit finding A3, AC-SLICE-001-85): the widening left no event, because the primitive audited only a reduction; or an
    // event that names other grants than the ones the migration widened, another label, a person for the actor, or the wrong revision.
    it('puts the widening on record: one enhanced permission.bundle.widened, with the migration’s label and the 33 grants it widened as they were and as they are', async () => {
      const widened = PLATFORM_ADMIN_OWN.filter((grant) => grant.permissionKey !== REREGISTER);
      expect(widened).toHaveLength(33);

      const events = await wideningsOf(w.observer, BUNDLE_IDS.platformAdmin, LABEL_0075);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_type: 'SYSTEM',
        actor_id: null,
        object_type: 'RoleBundle',
      });
      // The revision the migration raised the bundle to (the first three steps made it 2 and 3, this one 4).
      expect(events[0]?.related_ids).toEqual({
        bundle_id: BUNDLE_IDS.platformAdmin,
        revision: 4,
        reduction_floor: 1,
      });
      expect(events[0]?.before_after).toEqual({
        grants: {
          before: widened.map((grant) => eventText(grant, 'own')),
          after: widened.map((grant) => eventText(grant, 'all')),
        },
      });
      expect(events[0]?.detail).toEqual({ bundle_name: 'Platform Admin', added: 0, widened: 33 });
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);

      await applyPlatformAdminFile(w.migration);

      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      // A change that changes nothing is on record nowhere: the second run adds no event to the one the first wrote.
      expect(await wideningsOf(w.observer, BUNDLE_IDS.platformAdmin, LABEL_0075)).toHaveLength(1);
    });
  });

  describe('once migration 0077 is applied (the Platform Admin replaces a rider’s device at every hub, AC-SLICE-000-23)', () => {
    let liveBefore: string[];
    let heldBefore: string[];
    let adminBefore: { readonly sessionId: string; readonly snapshotBefore: unknown };
    beforeAll(async () => {
      // A session of the Platform Admin issued after 0075 and before this migration, by the real protocol: its snapshot holds the device
      // replacement at the administrator's own hub.
      const persona = await staffPersona(machinery, admin, {
        roleBundleId: BUNDLE_IDS.platformAdmin,
      });
      const row = await w.observer.one<{ id: string; bundle_snapshot: unknown }>(
        `select id, bundle_snapshot from session where principal_id = $1`,
        [persona.identity.id],
      );
      if (row === undefined) throw new Error('the session was not issued');
      adminBefore = { sessionId: row.id, snapshotBefore: row.bundle_snapshot };
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((each) => each.id);
      heldBefore = await grantsHeld(w.observer);
      await applyDeviceReplacementFile(w.migration);
    });

    // Break caught: another grant widened with it, Senior Ops widened too, a tier or an ownership changed, or a database seeded earlier and
    // migrated that holds other grants than a new seed writes.
    it('holds exactly the grants a new seed writes: the one grant widened, for the Platform Admin alone, and nothing else changed', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_REPRICE.map(labelOf).toSorted());
      const label = (bundle: string): string | undefined =>
        held.find((each) => each.startsWith(`${bundle}|staff.device.reregister|`));
      expect(label(BUNDLE_IDS.platformAdmin)).toBe(
        `${BUNDLE_IDS.platformAdmin}|staff.device.reregister|all|any|P`,
      );
      expect(label(BUNDLE_IDS.seniorOps)).toMatch(/\|staff\.device\.reregister\|own\|/);
      // Nothing else differs from what the database held just before the migration (the state after 0075): one grant of one bundle changed, and
      // no other row did.
      expect(heldBefore).toEqual(AFTER_0075.map(labelOf).toSorted());
      expect(held.filter((each) => !heldBefore.includes(each))).toEqual([
        `${BUNDLE_IDS.platformAdmin}|staff.device.reregister|all|any|P`,
      ]);
      expect(heldBefore.filter((each) => !held.includes(each))).toEqual([
        `${BUNDLE_IDS.platformAdmin}|staff.device.reregister|own|any|P`,
      ]);
      expect(
        held.filter(
          (each) => each.split('|')[2] === 'own' && each.startsWith(`${BUNDLE_IDS.platformAdmin}|`),
        ),
      ).toEqual([]);
    });

    // Break caught: a widening declared a reduction (every session of the bundle ended), the revision not raised, or another bundle raised.
    it('raises the Platform Admin bundle by one revision, no other bundle, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.opsStaff, BUNDLE_IDS.seniorOps]);
      expect(await bundles(w.observer)).toEqual(
        bundleIds.toSorted().map((id) => ({
          id,
          revision: id === BUNDLE_IDS.platformAdmin ? 5 : gained.has(id) ? 3 : 2,
          reduction_floor: 1,
        })),
      );
    });

    it('does not touch the fixed Vendor and Rider policy', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // OB-S1-03. Break caught: a session ended or rewritten by a widening, or a sign-in after it that does not read the bundle as it now is.
    it('ends no session, leaves the session issued before as issued, and gives a sign-in after it the new scope', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((each) => each.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);

      const after = await w.observer.one<{
        terminated_at: Date | null;
        bundle_snapshot: unknown;
        bundle_revision: number;
      }>(`select terminated_at, bundle_snapshot, bundle_revision from session where id = $1`, [
        adminBefore.sessionId,
      ]);
      expect(after?.terminated_at).toBeNull();
      expect(after?.bundle_revision).toBe(4);
      expect(after?.bundle_snapshot).toEqual(adminBefore.snapshotBefore);

      const fresh = await staffPersona(machinery, admin, {
        roleBundleId: BUNDLE_IDS.platformAdmin,
      });
      const signedIn = await w.observer.one<{ bundle_revision: number; bundle_snapshot: unknown }>(
        `select bundle_revision, bundle_snapshot from session where principal_id = $1`,
        [fresh.identity.id],
      );
      expect(signedIn?.bundle_revision).toBe(5);
      const scopeOf = (snapshot: unknown, key: string): string | undefined =>
        (snapshot as { grants: { permission: string; hubScope: string }[] }).grants.find(
          (grant) => grant.permission === key,
        )?.hubScope;
      expect(scopeOf(adminBefore.snapshotBefore, 'staff.device.reregister')).toBe('own');
      expect(scopeOf(signedIn?.bundle_snapshot, 'staff.device.reregister')).toBe('all');
    });

    // Break caught (audit finding A3, AC-SLICE-001-85): the widening of the one grant left no event, or an event that names another grant or
    // revision, or the label of the first widening.
    it('puts the widening on record: one enhanced permission.bundle.widened for staff.device.reregister, from own to all', async () => {
      const reregister = PLATFORM_ADMIN_OWN.filter((grant) => grant.permissionKey === REREGISTER);
      expect(reregister).toHaveLength(1);

      const events = await wideningsOf(w.observer, BUNDLE_IDS.platformAdmin, LABEL_0077);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_type: 'SYSTEM',
        actor_id: null,
        object_type: 'RoleBundle',
      });
      expect(events[0]?.related_ids).toEqual({
        bundle_id: BUNDLE_IDS.platformAdmin,
        revision: 5,
        reduction_floor: 1,
      });
      expect(events[0]?.before_after).toEqual({
        grants: {
          before: reregister.map((grant) => eventText(grant, 'own')),
          after: reregister.map((grant) => eventText(grant, 'all')),
        },
      });
      expect(events[0]?.detail).toEqual({ bundle_name: 'Platform Admin', added: 0, widened: 1 });
      // The first widening's event is the first's alone.
      expect(await wideningsOf(w.observer, BUNDLE_IDS.platformAdmin, LABEL_0075)).toHaveLength(1);
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);

      await applyDeviceReplacementFile(w.migration);

      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await wideningsOf(w.observer, BUNDLE_IDS.platformAdmin, LABEL_0077)).toHaveLength(1);
    });
  });

  describe('once migration 0130 is applied (controlled repricing, S1.39g)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyRepriceFile(w.migration);
    });

    // Break caught: a key left out of a bundle that holds it, given to one that does not (Finance, the Rider, the Vendor, Ops Staff for the approval), or a scope or a tier
    // that differs from the seed's, which the two ways to a database would then hand to different people.
    it('holds exactly the grants a new seed wrote then: the request for Ops Staff, Senior Ops and Platform Admin, the approval for Senior Ops and Platform Admin, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_VENDOR_CREATE.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1]?.startsWith('pricing.reprice.'))).toEqual(
        [
          `${BUNDLE_IDS.opsStaff}|pricing.reprice.request|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|pricing.reprice.approve|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|pricing.reprice.request|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|pricing.reprice.approve|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|pricing.reprice.request|all|any|P`,
        ].toSorted(),
      );
    });

    // Break caught: a bundle that gained a grant without a new revision, a bundle raised that did not change, or a floor that rose (every session of the bundle would be ended).
    it('raises the three bundles that gained a key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyRepriceFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0136 is applied (the grant that lets Ops create a vendor, S8.5)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyVendorCreateFile(w.migration);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Finance, the Rider, the Vendor), the creation given to the Platform Admin at its own hub
    // only, a scope or a tier that differs from the seed's (which the two ways to a database would then hand to different people), or the approval handed to Ops Staff with it.
    it('holds exactly the grants a new seed writes: the creation for Ops Staff, Senior Ops and Platform Admin, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_ALLOWANCE.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1] === 'vendor.organization.create')).toEqual(
        [
          `${BUNDLE_IDS.opsStaff}|vendor.organization.create|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|vendor.organization.create|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|vendor.organization.create|all|any|P`,
        ].toSorted(),
      );
      expect(held.filter((label) => label.split('|')[1] === 'vendor.organization.approve')).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|vendor.organization.approve|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|vendor.organization.approve|all|any|P`,
        ].toSorted(),
      );
      // Nothing but the three rows is new, and nothing that was held was changed or taken.
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(3);
    });

    // Break caught: a bundle that gained a grant without a new revision, a bundle raised that did not change, or a floor that rose (every session of the bundle would be ended).
    it('raises the three bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyVendorCreateFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0148 is applied (the two keys of the account allowance, S8.18)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      await applyVendorAllowanceFile(w.migration);
    });

    // Break caught: the keys given to a bundle the catalogue does not give them to (Senior Ops, Ops Staff, Finance), a scope that differs from the seed's, or a Platform Admin left with one of the two.
    it('holds exactly the grants a new seed writes: the two keys for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_SUSPENSION.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1]?.startsWith('vendor.allowance.'))).toEqual(
        [
          `${BUNDLE_IDS.platformAdmin}|vendor.allowance.disable|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|vendor.allowance.enable|all|any|P`,
        ].toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(2);
    });

    // Break caught: a bundle raised that did not change, or a floor that rose (every session of the bundle would be ended).
    it('raises the Platform Admin bundle by one revision, leaves the others as they were, and moves no floor', async () => {
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: row.id === BUNDLE_IDS.platformAdmin ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyVendorAllowanceFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0151 is applied (the six keys of suspension, S8.20 to S8.26)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      await applyVendorSuspensionFile(w.migration);
    });

    // Break caught: a key given to a bundle the catalogue does not give it to (Ops Staff, Finance), a hub officer given a key that is the Platform Admin's alone, or a scope that differs from the seed's.
    it('holds exactly the grants a new seed writes: three keys for Senior Ops at its hub, six for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_RIDER_STANDING.map(labelOf).toSorted());
      const suspension = held.filter(
        (label) =>
          /^[^|]+\|vendor\.(suspension|held_parcel|security_hold)\./.test(label) ||
          label.includes('|vendor.organization.terminate|'),
      );
      // The seed gives the Platform Admin its reach at every hub (`GRANTS`), where the list the migration carries says it in the catalogue's words.
      const wanted = new Set(
        VENDOR_SUSPENSION_GRANTS.map((grant) => `${grant.bundleId}|${grant.permissionKey}`),
      );
      expect(suspension).toEqual(
        GRANTS.filter((grant) => wanted.has(`${grant.bundleId}|${grant.permissionKey}`))
          .map(labelOf)
          .toSorted(),
      );
      expect(suspension.filter((label) => label.startsWith(BUNDLE_IDS.seniorOps))).toHaveLength(3);
      expect(suspension.filter((label) => label.startsWith(BUNDLE_IDS.platformAdmin))).toHaveLength(
        6,
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(9);
    });

    // Break caught: a bundle raised that did not change, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained keys by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyVendorSuspensionFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0160 is applied (the four keys of a rider’s standing, S9.13)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      // The one known exception (MIGRATION_AND_SEEDING.md section 4): 0160 grants two keys it does not insert, so a database seeded before it is reset; this writes the two rows the reset gives it,
      // and without them 0160 fails here at the catalogue's foreign key, as it failed on the owner's database on 6 December 2026.
      await insertKeysOf0160(admin);
      await applyRiderStandingFile(w.migration);
    });

    // Break caught: a key given to a bundle the catalogue does not give it to (Finance, the Rider, the Vendor), the suspension, its lift or the offboarding given to Ops Staff, the availability withheld from Ops Staff, a Platform
    // Admin left at its own hub (it has none), or a scope or a tier that differs from the seed's (which the two ways to a database would then hand to different people).
    it('holds exactly the grants a new seed writes: availability for Ops Staff, Senior Ops and the Platform Admin, the other three for Senior Ops at its hub and the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_BUNDLE_CHANGE.map(labelOf).toSorted());
      const standing = held.filter((label) =>
        [
          'staff.suspension.create',
          'staff.suspension.lift',
          'staff.identity.offboard',
          'staff.rider_availability.set',
        ].includes(label.split('|')[1] ?? ''),
      );
      expect(standing).toEqual(
        [
          `${BUNDLE_IDS.opsStaff}|staff.rider_availability.set|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|staff.identity.offboard|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|staff.rider_availability.set|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|staff.suspension.create|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|staff.suspension.lift|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|staff.identity.offboard|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|staff.rider_availability.set|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|staff.suspension.create|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|staff.suspension.lift|all|any|P`,
        ].toSorted(),
      );
      // Nothing but the nine rows is new, and nothing that was held was changed or taken.
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(9);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the three bundles that gained keys by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyRiderStandingFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0169 is applied (the two keys of a staff member’s bundle change, S9.27)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyBundleChangeFile(w.migration);
    });

    // Break caught: a key given to a bundle the catalogue does not give it to (Ops Staff above all: the proposal's key is narrowed to the two bundles that hold staff.read, D-09-09 (c)), the Platform Admin left at its own hub, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: both keys for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_RUN_CLOSE.map(labelOf).toSorted());
      const changes = held.filter((label) =>
        ['permission.bundle.assign', 'permission.bundle.approve'].includes(
          label.split('|')[1] ?? '',
        ),
      );
      expect(changes).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|permission.bundle.approve|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|permission.bundle.assign|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|permission.bundle.approve|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|permission.bundle.assign|all|any|P`,
        ].toSorted(),
      );
      // Nothing but the four rows is new, and nothing that was held was changed or taken.
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(4);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained keys by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyBundleChangeFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0183 is applied (the key of the close in the hub’s name, SLICE-001 Stage 5, 1c)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      // The key is not in the catalogue of a database seeded before it: the migration inserts it, and only then grants it (the rule 0160 broke, MIGRATION_AND_SEEDING.md section 4).
      expect(await w.observer.count('permission', { key: 'hub.handover.record' })).toBe(0);
      await applyRunCloseFile(w.migration);
    });

    // Break caught: a key granted and not inserted (the migration fails at the catalogue's foreign key, as 0160 did), or inserted twice.
    it('inserts the one key, and no other', async () => {
      expect(await w.observer.count('permission', { key: 'hub.handover.record' })).toBe(1);
      expect(await permissionCount(w.observer)).toBe(keysBefore + 1);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Ops Staff above all: the act is Senior Ops' and the Platform Admin's, D-CL2), the Platform Admin left at its own hub, or a
    // scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: the key for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      // The key of a first authenticator comes with migration 0186, below.
      expect(held).toEqual(GRANTS_BEFORE_FIRST_AUTHENTICATOR.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1] === 'hub.handover.record')).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|hub.handover.record|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|hub.handover.record|all|any|P`,
        ].toSorted(),
      );
      // Nothing but the two rows is new, and nothing that was held was changed or taken.
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(2);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that inserts the key or raises the revision again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const keys = await permissionCount(w.observer);
      await applyRunCloseFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(keys);
    });
  });

  describe('once migration 0186 is applied (the key of a first authenticator, D-09-22)', () => {
    const KEY = 'staff.mfa.enrol';
    const REASON = 'MFA_ROLE_NEEDS_AUTHENTICATOR';
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    let reasonsBefore: number;
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      reasonsBefore = await w.observer.count('reason_code', { code: REASON });
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyFirstAuthenticatorFile(w.migration);
    });

    // Break caught (0160's failure on the owner's database): the key granted before it is in the catalogue, or put there under another domain.
    it('puts the key in the catalogue first', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore + 1);
      expect(
        await w.observer.rows(`select key, domain from permission where key = $1`, [KEY]),
      ).toEqual([{ key: KEY, domain: 'staff' }]);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Ops Staff, Finance, the Rider, the Vendor), the Platform Admin left at its own hub, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: the key for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      // The key of the correction of a vendor's business contact comes with migration 0188, below.
      expect(held).toEqual(GRANTS_BEFORE_CONTACT_CORRECTION.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1] === KEY)).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|${KEY}|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|${KEY}|all|any|P`,
        ].toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(2);
    });

    // Break caught: the reason of the act missing from a database seeded before it (the act there would refuse every reason), or written unlike the seed's row.
    it('writes the reason of the act as the seed writes it', async () => {
      expect(reasonsBefore).toBe(0);
      expect(
        await w.observer.rows(
          `select domain, label, permitted_operations, attribution, valid_checkpoints, active from reason_code where code = $1`,
          [REASON],
        ),
      ).toEqual([
        {
          domain: 'STAFF_MFA_ENROLMENT',
          label: 'A role that needs an authenticator is planned',
          permitted_operations: ['enrolStaffMfa'],
          attribution: 'MELARC',
          valid_checkpoints: null,
          active: true,
        },
      ]);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that writes the key, a grant or the reason again.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const keys = await permissionCount(w.observer);
      await applyFirstAuthenticatorFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(keys);
      expect(await w.observer.count('reason_code', { code: REASON })).toBe(1);
    });
  });

  describe('once migration 0188 is applied (the key of the correction of a vendor’s business contact, D-08-15 (4))', () => {
    const KEY = 'vendor.contact.correct';
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyContactCorrectionFile(w.migration);
    });

    // Break caught (0160's failure on the owner's database): the key granted before it is in the catalogue, or put there under another domain.
    it('puts the key in the catalogue first', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore + 1);
      expect(
        await w.observer.rows(`select key, domain from permission where key = $1`, [KEY]),
      ).toEqual([{ key: KEY, domain: 'vendor' }]);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Ops Staff above all: the approver reviewed the contact, and an unreviewed change would undo that), the Platform Admin left at its own hub, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: the key for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      // The keys of a sender's block come with migration 0190, below.
      expect(held).toEqual(GRANTS_BEFORE_SENDER_BLOCK.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1] === KEY)).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|${KEY}|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|${KEY}|all|any|P`,
        ].toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(2);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that writes the key or a grant again.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const keys = await permissionCount(w.observer);
      await applyContactCorrectionFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(keys);
    });
  });

  describe('once migration 0190 is applied (the keys of blocking an ad-hoc sender and of lifting the block, D-08-09)', () => {
    const CREATE = 'vendor.sender_block.create';
    const LIFT = 'vendor.sender_block.lift';
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applySenderBlockFile(w.migration);
    });

    // Break caught (0160's failure on the owner's database): a key granted before it is in the catalogue, the old key written twice, or the new one put there under another domain.
    it('puts the new key in the catalogue first, and leaves the old one as it was', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore + 1);
      expect(
        await w.observer.rows(
          `select key, domain from permission where key = any($1) order by key`,
          [[CREATE, LIFT]],
        ),
      ).toEqual([
        { key: CREATE, domain: 'vendor' },
        { key: LIFT, domain: 'vendor' },
      ]);
    });

    // Break caught: a key given to a bundle the catalogue does not give it to (Ops Staff above all), the Platform Admin left at its own hub, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: both keys for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      // The key of the reopen of a closed intake comes with migration 0192, below.
      expect(held).toEqual(GRANTS_BEFORE_INTAKE_REOPEN.map(labelOf).toSorted());
      for (const key of [CREATE, LIFT]) {
        expect(held.filter((label) => label.split('|')[1] === key)).toEqual(
          [
            `${BUNDLE_IDS.seniorOps}|${key}|own|any|S`,
            `${BUNDLE_IDS.platformAdmin}|${key}|all|any|P`,
          ].toSorted(),
        );
      }
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(4);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained the keys by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that writes a key or a grant again.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const keys = await permissionCount(w.observer);
      await applySenderBlockFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(keys);
    });
  });

  describe('once migration 0192 is applied (the key of the reopen of a closed intake, D-CL9)', () => {
    const KEY = 'hub.intake.reopen';
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyIntakeReopenFile(w.migration);
    });

    // Break caught: the key written twice, or put in the catalogue under another domain (it has been there since the first seed).
    it('finds the key in the catalogue and leaves it as it was', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore);
      expect(
        await w.observer.rows(`select key, domain from permission where key = $1`, [KEY]),
      ).toEqual([{ key: KEY, domain: 'hub' }]);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Ops Staff above all), the Platform Admin left at its own hub, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: the key for Senior Ops at its hub and for the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_RECIPIENT_CALL.map(labelOf).toSorted());
      expect(held.filter((label) => label.split('|')[1] === KEY)).toEqual(
        [
          `${BUNDLE_IDS.seniorOps}|${KEY}|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|${KEY}|all|any|P`,
        ].toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(2);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained a grant without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the two bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that writes the key or a grant again.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const keys = await permissionCount(w.observer);
      await applyIntakeReopenFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await permissionCount(w.observer)).toBe(keys);
    });
  });

  describe('once migration 0195 is applied (the key of the recipient’s call, SLICE-002 task B1)', () => {
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let liveBefore: string[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      heldBefore = await grantsHeld(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyRecipientCallFile(w.migration);
    });

    // Break caught: the key given to a bundle the catalogue does not give it to (Finance, the Vendor), the Platform Admin left at its own hub, the rider given a hub reach
    // instead of its assignment, or a scope or a tier that differs from the seed's.
    it('holds exactly the grants a new seed writes: the call for Ops Staff and Senior Ops at their hub, the Platform Admin at every hub and the rider on its assigned parcels, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_DELIVERY_PLAN.map(labelOf).toSorted());
      expect(
        held.filter((label) => label.split('|')[1] === 'dispatch.recipient_confirmation.work'),
      ).toEqual(
        [
          `${BUNDLE_IDS.opsStaff}|dispatch.recipient_confirmation.work|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|dispatch.recipient_confirmation.work|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|dispatch.recipient_confirmation.work|all|any|P`,
          `${BUNDLE_IDS.rider}|dispatch.recipient_confirmation.work|none|assigned|-`,
        ].toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(4);
    });

    // Break caught: a bundle raised that did not change, a bundle that gained the key without a new revision, or a floor that rose (every session of the bundle would be ended).
    it('raises the four bundles that gained the key by one revision, leaves the others as they were, and moves no floor', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
        BUNDLE_IDS.rider,
      ]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
    });

    // Break caught: the Rider's fixed policy not told of the release (a build at revision 3 would meet a database that still says 2), told as a reduction
    // (the floor rises and every rider is signed out), or the Vendor's touched.
    it('records the release of the Rider’s fixed policy as an addition, at the revision of this build, and leaves the Vendor’s', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER + 1, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      expect(
        await w.observer.count('audit_event', { event_code: 'auth.session.authority_revoked' }),
      ).toBe(0);
    });

    // Break caught: a migration that cannot run twice, or that releases the fixed policy again for a change it already made.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const policiesBefore = await policies(w.observer);
      await applyRecipientCallFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await policies(w.observer)).toEqual(policiesBefore);
    });
  });

  describe('once migration 0204 is applied (the keys of a draft run, SLICE-002 task C1)', () => {
    const KEYS = ['dispatch.run.assign', 'dispatch.run.create', 'dispatch.run.sequence'];
    let revisionsBefore: { id: string; revision: number; reduction_floor: number }[];
    let policiesBefore: unknown;
    let liveBefore: string[];
    let heldBefore: string[];
    beforeAll(async () => {
      revisionsBefore = await bundles(w.observer);
      policiesBefore = await policies(w.observer);
      heldBefore = await grantsHeld(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyDeliveryPlanFile(w.migration);
    });

    // Break caught: a key given to a bundle the catalogue does not give it to (the Rider, Finance, the Vendor), or the Platform Admin left at its own hub.
    it('holds exactly the grants a new seed writes: the three keys for Ops Staff and Senior Ops at their hub and the Platform Admin at every hub, and no one else', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_DELIVERY_READINESS.map(labelOf).toSorted());
      expect(held.filter((label) => KEYS.includes(label.split('|')[1] ?? ''))).toEqual(
        KEYS.flatMap((key) => [
          `${BUNDLE_IDS.opsStaff}|${key}|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|${key}|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|${key}|all|any|P`,
        ]).toSorted(),
      );
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(9);
    });

    // Break caught: a bundle raised that did not change, or one that gained a key without a new revision, a floor that rose, or a fixed policy released.
    it('raises the three staff bundles by one revision, moves no floor and releases no fixed policy', async () => {
      const gained = new Set<string>([
        BUNDLE_IDS.opsStaff,
        BUNDLE_IDS.seniorOps,
        BUNDLE_IDS.platformAdmin,
      ]);
      expect(await bundles(w.observer)).toEqual(
        revisionsBefore.map((row) => ({
          ...row,
          revision: gained.has(row.id) ? row.revision + 1 : row.revision,
        })),
      );
      expect(await policies(w.observer)).toEqual(policiesBefore);
    });

    // Break caught: an addition ending a session of someone who lost nothing.
    it('ends no session', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
    });

    // Break caught: a migration that cannot run twice.
    it('may run again: the second run changes nothing', async () => {
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      await applyDeliveryPlanFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
    });
  });

  describe('once migration 0206 is applied (the keys of a day’s readiness, SLICE-002 task C4)', () => {
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyDeliveryReadinessFile(w.migration);
    });

    // Break caught: a key missing from the catalogue of a database seeded earlier, or granted to a bundle the catalogue does not give it to.
    it('puts the three keys in the catalogue and holds exactly the grants a new seed writes', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore + 3);
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_DELIVERY_COMMITMENT.map(labelOf).toSorted());
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toHaveLength(
        DELIVERY_READINESS_GRANTS.length,
      );
    });

    // Break caught: the Rider's fixed policy not told of the release, told as a reduction (every rider signed out), or the Vendor's touched.
    it('releases the Rider’s fixed policy once more as an addition, at the revision of this build', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER + 2, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR, minimum_revision: 1 },
      ]);
    });

    // Break caught: an addition ending a session, or a migration that cannot run twice.
    it('ends no session and may run again', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const policiesBefore = await policies(w.observer);
      await applyDeliveryReadinessFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await policies(w.observer)).toEqual(policiesBefore);
    });
  });

  describe('once migration 0223 is applied (the keys of a delivery promise, SLICE-002)', () => {
    let liveBefore: string[];
    let heldBefore: string[];
    let keysBefore: number;
    beforeAll(async () => {
      heldBefore = await grantsHeld(w.observer);
      keysBefore = await permissionCount(w.observer);
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyDeliveryCommitmentFile(w.migration);
    });

    // Break caught: a key given to a holder the catalogue does not name (a rider or a Vendor that could revise a promise, Finance that could read one), or a scope that differs from the seed's.
    it('holds exactly the grants a new seed writes: officers revise and read, the Rider and the Vendor only read', async () => {
      expect(await permissionCount(w.observer)).toBe(keysBefore);
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS_BEFORE_CONTACT_ASSISTANCE.map(labelOf).toSorted());
      expect(heldBefore.filter((label) => !held.includes(label))).toEqual([]);
      expect(held.filter((label) => !heldBefore.includes(label))).toEqual(
        [
          `${BUNDLE_IDS.opsStaff}|delivery.commitment.revise|own|any|A`,
          `${BUNDLE_IDS.opsStaff}|delivery.read|own|any|A`,
          `${BUNDLE_IDS.seniorOps}|delivery.commitment.revise|own|any|S`,
          `${BUNDLE_IDS.seniorOps}|delivery.read|own|any|S`,
          `${BUNDLE_IDS.platformAdmin}|delivery.commitment.revise|all|any|P`,
          `${BUNDLE_IDS.platformAdmin}|delivery.read|all|any|P`,
          `${BUNDLE_IDS.rider}|delivery.read|none|assigned|-`,
          `${BUNDLE_IDS.vendor}|delivery.read|none|own|-`,
        ].toSorted(),
      );
      expect(DELIVERY_COMMITMENT_GRANTS).toHaveLength(8);
    });

    // Break caught: a release of either fixed policy left out (a build at revision 3 would meet a database that still says 2), told as a reduction (every rider or Vendor signed out).
    it('releases the Vendor’s and the Rider’s fixed policies once as additions, at the revisions of this build', async () => {
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: RELEASE_0043.RIDER + 3, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: RELEASE_0043.VENDOR + 1, minimum_revision: 1 },
      ]);
    });

    // Break caught: an addition ending a session, or a migration that cannot run twice.
    it('ends no session and may run again', async () => {
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      const bundlesBefore = await bundles(w.observer);
      const grantsBefore = await grantsHeld(w.observer);
      const policiesBefore = await policies(w.observer);
      await applyDeliveryCommitmentFile(w.migration);
      expect(await bundles(w.observer)).toEqual(bundlesBefore);
      expect(await grantsHeld(w.observer)).toEqual(grantsBefore);
      expect(await policies(w.observer)).toEqual(policiesBefore);
    });
  });

  describe('once migration 0228 is applied (the Vendor’s submissions, SLICE-002 task B3)', () => {
    let liveBefore: string[];
    beforeAll(async () => {
      liveBefore = (
        await w.observer.rows<{ id: string }>(
          `select id from session where terminated_at is null order by id`,
        )
      ).map((row) => row.id);
      await applyContactAssistanceFile(w.migration);
    });

    // Break caught: the key given to anyone but the Vendor, a release left out, or a session ended.
    it('holds exactly what a new seed writes, releases the Vendor’s policy once and ends no session', async () => {
      const held = await grantsHeld(w.observer);
      expect(held).toEqual(GRANTS.map(labelOf).toSorted());
      expect(
        held.filter((label) => label.split('|')[1] === 'vendor.contact_assistance.submit'),
      ).toEqual([`${BUNDLE_IDS.vendor}|vendor.contact_assistance.submit|none|own|-`]);
      expect(await policies(w.observer)).toEqual([
        { principal_type: 'RIDER', revision: BUILD_FIXED_POLICY.RIDER, minimum_revision: 1 },
        { principal_type: 'VENDOR', revision: BUILD_FIXED_POLICY.VENDOR, minimum_revision: 1 },
      ]);
      expect(
        (
          await w.observer.rows<{ id: string }>(
            `select id from session where terminated_at is null order by id`,
          )
        ).map((row) => row.id),
      ).toEqual(liveBefore);
      const before = await bundles(w.observer);
      await applyContactAssistanceFile(w.migration);
      expect(await bundles(w.observer)).toEqual(before);
    });
  });
});
