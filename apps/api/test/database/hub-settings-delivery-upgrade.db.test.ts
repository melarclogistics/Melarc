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
 * The upgrade of migration 0225 (the owner's decisions of 16 December 2026, D-02-19 and D-02-38): the reschedule window and the end of the delivery day for a hub configured before they were approved. A hub's
 * configuration is seeded once, so this builds the database the way a persistent one was before the migration (the history through 0224, by the real runner) and takes it through the upgrade.
 */
const HUB_UNSET = '22222222-2222-4222-8222-222222222222';
const HUB_OWN_END = '33333333-3333-4333-8333-333333333333';
// Migration 0232 (SLICE-002, B8) adds the heads-up switch the same way.
const KEYS = [
  'delivery_operating_day_end',
  'delivery_reschedule_window_days',
  'heads_up_sms_enabled',
] as const;

let built: Built;

const settingsOf = async (hub: string) =>
  (
    await built.admin.query<{
      setting_key: string;
      version: number;
      value: unknown;
      unit: string;
      created_by: string;
    }>(
      `select setting_key, version, value, unit, created_by from hub_setting where hub_id = $1 and setting_key = any($2) order by setting_key, version`,
      [hub, [...KEYS]],
    )
  ).rows;

const insertSetting = (hub: string, key: string, value: unknown, unit: string) =>
  built.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values (gen_random_uuid(), $1, $2, '', 1, $3::jsonb, $4, now() - interval '1 day', $5)`,
    [hub, key, JSON.stringify(value), unit, randomUUID()],
  );

beforeAll(async () => {
  built = await builtBefore(225);
  for (const [hub, name] of [
    [HUB_UNSET, 'Hub with no configuration'],
    [HUB_OWN_END, 'Hub with its own end of day'],
  ] as const) {
    await built.admin.query(`insert into hub (id, name) values ($1, $2)`, [hub, name]);
  }
  for (const hub of [HUB_A, HUB_OWN_END]) {
    await insertSetting(hub, 'auto_reschedule', false, 'switch');
  }
  // A hub that set its own end of day: not the approved 23:59.
  await insertSetting(
    HUB_OWN_END,
    'delivery_operating_day_end',
    '18:00',
    'time of day, Africa/Accra',
  );
}, 180_000);

afterAll(async () => {
  await built.done();
});

describe('the delivery settings for a hub configured before they were approved', () => {
  // Break caught: an upgrade that gives nobody the values, overwrites a hub's own, gives an unconfigured hub a row the seed would then refuse over, or gives a value other than the seed's.
  it('gives a configured hub the approved values, keeps every explicit value key by key and leaves an unconfigured hub unconfigured', async () => {
    expect(await settingsOf(HUB_A)).toEqual([]);
    const ownBefore = await settingsOf(HUB_OWN_END);

    await runMigrations({ url: built.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });

    const system = (
      await built.admin.query<{ id: string }>(`select melarc.reserved_system_actor_id() as id`)
    ).rows[0]?.id;
    const given = await settingsOf(HUB_A);
    expect(given.map((row) => row.setting_key)).toEqual([...KEYS]);
    for (const row of given) {
      const approved = HUB_SETTINGS.find((setting) => setting.key === row.setting_key);
      expect(row).toMatchObject({
        version: 1,
        value: approved?.value,
        unit: approved?.unit,
        created_by: system,
      });
    }
    const own = await settingsOf(HUB_OWN_END);
    expect(own.filter((row) => row.setting_key === 'delivery_operating_day_end')).toEqual(
      ownBefore,
    );
    expect(own.map((row) => row.setting_key)).toEqual([...KEYS]);
    expect(
      (await built.admin.query(`select 1 from hub_setting where hub_id = $1`, [HUB_UNSET])).rows,
    ).toEqual([]);
  });

  // Break caught: a migration that cannot run twice, or that writes a key again.
  it('may run again: the second run changes nothing', async () => {
    const count = () =>
      built.admin.query(`select count(*)::int as n from hub_setting where setting_key = any($1)`, [
        [...KEYS],
      ]);
    const before = await count();
    await built.admin.query(
      readFileSync(resolve(MIGRATIONS_FOLDER, '0225_delivery_settings_upgrade.sql'), 'utf8'),
    );
    expect((await count()).rows).toEqual(before.rows);
  });
});
