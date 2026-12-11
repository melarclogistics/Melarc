import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { HUB_SETTINGS } from '../../src/tools/seed/hub-configuration.js';
import { builtBefore, type Built } from './support/history-before.js';
import { HUB_A } from './support/rls-fixture.js';

/**
 * The upgrade of migration 0196 (D-CL53, the owner's decision of 6 December 2026; OB-S1-137): the three hub settings of S1.36, `MELARC_HIGH_VALUE_TIERS`, `delivery_service_window_start` and
 * `delivery_service_window_end`, for a hub that was configured before they existed.
 *
 * The hub's configuration is seeded **once** (`melarc.seed_hub_configuration` refuses a second run), so a database seeded before S1.36 never received them: an order with a declared value is refused
 * (`SETTING_MISSING`) and the first commitment promises no window. A fresh test database is seeded from the current plan and behaves correctly, so this builds the database the way a persistent one
 * was **before** the migration (the history through 0195, applied by the real runner) and takes it through the upgrade. Each claim:
 *
 * - **Before the upgrade the hub has none of the three** (the premise is observed, not assumed).
 * - **The upgrade gives a configured hub the approved values**, the seed's own (a test holds the two together), as version 1, by the system, in the hub's company-wide scope.
 * - **It preserves every explicit configuration, key by key**: a key a hub has a row of its own for stands exactly as it is, and the hub still gets the others; a hub with no configuration at all is
 *   left without any, so that the seed can still run on it.
 * - **It may run again**: the second run writes nothing.
 */
const HUB_UNSET = '22222222-2222-4222-8222-222222222222';
const HUB_OWN_WINDOW = '33333333-3333-4333-8333-333333333333';
const KEYS = [
  'MELARC_HIGH_VALUE_TIERS',
  'delivery_service_window_end',
  'delivery_service_window_start',
] as const;

let built: Built;

async function settingsOf(hub: string, keys: readonly string[] = KEYS) {
  return (
    await built.admin.query<{
      setting_key: string;
      scope_ref: string;
      version: number;
      value: unknown;
      unit: string;
      created_by: string;
    }>(
      `select setting_key, scope_ref, version, value, unit, created_by from hub_setting where hub_id = $1 and setting_key = any($2) order by setting_key, version`,
      [hub, [...keys]],
    )
  ).rows;
}

const insertSetting = (hub: string, key: string, value: unknown, unit: string) =>
  built.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values (gen_random_uuid(), $1, $2, '', 1, $3::jsonb, $4, now() - interval '1 day', $5)`,
    [hub, key, JSON.stringify(value), unit, randomUUID()],
  );

const UPGRADE_FROM = 196;

beforeAll(async () => {
  built = await builtBefore(UPGRADE_FROM);
  for (const [hub, name] of [
    [HUB_UNSET, 'Hub with no configuration'],
    [HUB_OWN_WINDOW, 'Hub with its own window'],
  ] as const) {
    await built.admin.query(`insert into hub (id, name) values ($1, $2)`, [hub, name]);
  }
  // The configuration as it was seeded before S1.36: other settings, and none of the three.
  for (const hub of [HUB_A, HUB_OWN_WINDOW]) {
    await insertSetting(hub, 'auto_reschedule', false, 'switch');
    await insertSetting(hub, 'stale_failure_backstop_hours', 24, 'hours');
  }
  // A hub that set its own start of the delivery window: not the approved 10:00.
  await insertSetting(
    HUB_OWN_WINDOW,
    'delivery_service_window_start',
    '09:00',
    'time of day, Africa/Accra',
  );
}, 180_000);

afterAll(async () => {
  await built.done();
});

describe('the S1.36 hub settings for a hub configured before they existed (D-CL53, OB-S1-137)', () => {
  // Break caught: a premise assumed and not seen: that a database seeded before S1.36 holds none of the three keys.
  it('before the upgrade: the hub has none of the three', async () => {
    expect(await settingsOf(HUB_A)).toEqual([]);
    expect(await settingsOf(HUB_OWN_WINDOW)).toHaveLength(1);
  });

  // Break caught: an upgrade that gives nobody the values, that overwrites what a hub has set, that gives a hub the owner never configured a row the seed would then refuse over, that gives a value other than
  // the approved one (the seed's), or a key judged together with the others (a hub with one of the three would get none of them, or lose its own).
  it('the upgrade gives a configured hub the approved values, keeps every explicit value key by key, and leaves an unconfigured hub unconfigured', async () => {
    const ownBefore = await settingsOf(HUB_OWN_WINDOW, ['delivery_service_window_start']);

    await runMigrations({ url: built.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });

    const system = (
      await built.admin.query<{ id: string }>(`select melarc.reserved_system_actor_id() as id`)
    ).rows[0]?.id;
    const given = await settingsOf(HUB_A);
    expect(given.map((row) => row.setting_key).toSorted()).toEqual([...KEYS].toSorted());
    for (const row of given) {
      const approved = HUB_SETTINGS.find((setting) => setting.key === row.setting_key);
      expect(approved, row.setting_key).toBeDefined();
      expect(row).toMatchObject({
        scope_ref: '',
        version: 1,
        value: approved?.value,
        unit: approved?.unit,
        created_by: system,
      });
    }
    // The other settings of the hub are as they were.
    expect(
      (await settingsOf(HUB_A, ['auto_reschedule', 'stale_failure_backstop_hours'])).length,
    ).toBe(2);

    // The hub that set its own start keeps it, exactly, and still gets the other two.
    expect(await settingsOf(HUB_OWN_WINDOW, ['delivery_service_window_start'])).toEqual(ownBefore);
    expect((await settingsOf(HUB_OWN_WINDOW)).map((row) => row.setting_key).toSorted()).toEqual(
      [...KEYS].toSorted(),
    );
    expect((await settingsOf(HUB_OWN_WINDOW, ['delivery_service_window_end']))[0]?.value).toEqual(
      HUB_SETTINGS.find((s) => s.key === 'delivery_service_window_end')?.value,
    );

    // A hub with no configuration at all still has none, so that the seed can run on it.
    expect(
      (await built.admin.query(`select 1 from hub_setting where hub_id = $1`, [HUB_UNSET])).rows,
    ).toEqual([]);
  });

  // Break caught: a migration that cannot run twice, or that writes a key again.
  it('may run again: the second run changes nothing', async () => {
    const before = await built.admin.query(
      `select count(*)::int as n from hub_setting where setting_key = any($1)`,
      [[...KEYS]],
    );
    const text = readFileSync(
      resolve(MIGRATIONS_FOLDER, '0196_hub_settings_s136_upgrade.sql'),
      'utf8',
    );
    await built.admin.query(text);
    const after = await built.admin.query(
      `select count(*)::int as n from hub_setting where setting_key = any($1)`,
      [[...KEYS]],
    );
    expect(after.rows).toEqual(before.rows);
  });
});
