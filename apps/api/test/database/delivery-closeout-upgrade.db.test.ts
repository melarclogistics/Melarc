import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { asApplication, doorstepOrders, rowsOf, staffContext } from './support/doorstep-orders.js';
import { historyBefore } from './support/history-before.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { HUB_A } from './support/staff-routes.js';
import { createTestDatabase } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the close-out of the repair pass (migration `0212`), on a database as `0211` left it: the history to `0211` applied by the real runner, a run
 * released for its rider, a parcel taken off it for failed contact as `0211` writes that, a live marker of a call and a standing approval, then the runner.
 * What a persistent database holds must survive the upgrade and be read by the new rules: the callback of a removal made in the run's release stands,
 * a new release ends it, the marker of a call ends when its parcel leaves the rider's run, the approval reads as it did and a second run of the runner
 * changes nothing. (A clean install is every other database test.)
 */
/** The first migration this database is upgraded with, and how many the history holds: every one from it on is applied by the one run of the runner. */
const FIRST_APPLIED_HERE = 212;
const COMMITTED = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith('.sql')).length;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let rider: ArrangedRider;
let taken: string;
let marked: string;
let runId: string;
let takenStop: string;
let markedStop: string;
let approvalId: string;

const riderContext = (who: ArrangedRider): SecurityContext => ({
  principalType: 'RIDER',
  principalId: who.id,
  riderId: who.id,
  sessionId: randomUUID(),
  surface: 'RIDER_ANDROID',
  authorizationKey: 'dispatch.recipient_confirmation.work',
  hubScopeMode: 'SET',
  authorizedHubIds: [HUB_A],
  correlationId: 'closeout-upgrade',
});

beforeAll(async () => {
  // The application as it is now, on a database migrated to before 0212.
  const database = await createTestDatabase({ migrate: false });
  const older = historyBefore(FIRST_APPLIED_HERE);
  try {
    await runMigrations({ url: database.urlFor(MIGRATION_ROLE), folder: older });
  } finally {
    rmSync(older, { recursive: true, force: true });
  }
  routes = await startVendorRoutes({ database });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  [taken, marked] = (await doorstepOrders(routes, vendor, days, [
    { name: 'Upgrade One', phone: '+233240700011', address: '1 Closeout Road', date: days.today },
    { name: 'Upgrade Two', phone: '+233240700012', address: '2 Closeout Road', date: days.today },
  ])) as [string, string];
  const run = await arrangedDeliveryRun(routes.admin, {
    orders: [taken, marked],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  runId = run.id;
  [takenStop, markedStop] = run.stops as [string, string];
  // The rider's miss on the first parcel, and its removal for failed contact as 0211 left it (the rider and the failed contact in the stop's snapshot,
  // taken off after the release and the assignment).
  const [version] = await routes.rows<{ id: string }>(
    `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
    [taken],
  );
  rowsOf(
    await asApplication(
      routes,
      riderContext(rider),
      `select * from melarc.record_recipient_call('${taken}', 'unreachable', 'NO_ANSWER', null, null, null::jsonb, '${version?.id ?? ''}', null, null, null, null, null)`,
    ),
  );
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `update delivery_stop
          set state = 'SKIPPED', released_at = clock_timestamp(),
              skip_snapshot = jsonb_build_object('reason_code', 'STOP_REMOVED', 'failed_contact', true, 'rider_id', $2::uuid, 'removal', '{}'::jsonb)
        where id = $1`,
      [takenStop, rider.id],
    );
  } finally {
    await routes.admin.query(`reset session_replication_role`);
  }
  // A live marker of a call on the second parcel, and a standing approval of the run, as the platform as it was holds them.
  await routes.admin.query(
    `insert into recipient_call_claim (id, order_id, responsible_hub_id, claimed_by_actor_type, claimed_by, claimed_at, expires_at)
     values ($1, $2, $3, 'RIDER', $4, now(), now() + interval '10 minutes')`,
    [randomUUID(), marked, HUB_A, rider.id],
  );
  approvalId = randomUUID();
  await routes.admin.query(
    `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [approvalId, runId, HUB_A, rider.id, days.today, randomUUID()],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

describe('the close-out on a database that held the platform as 0211 left it', () => {
  // Break caught: a migration that fails on what a persistent database holds, a callback of before it lost or kept past a new release, a marker that does not
  // end when its parcel leaves, an approval that no longer reads or is altered by it, or a runner that has more to do the second time.
  it('keeps what the database held, reads it by the new rules and changes nothing when run again', async () => {
    const first = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    expect(first.applied).toBe(COMMITTED - FIRST_APPLIED_HERE);
    // The standing approval is as it was, and reads through the new reader of its day (a day that has passed is over, today's is not, no end being set).
    expect(
      await routes.rows<{ state: string; ended_cause: string | null }>(
        `select state, ended_cause from delivery_run_approval where id = $1`,
        [approvalId],
      ),
    ).toEqual([{ state: 'APPROVED', ended_cause: null }]);
    const expired = async (date: string): Promise<unknown> =>
      rowsOf(
        await asApplication(
          routes,
          staffContext('dispatch.run.dispatch'),
          `select melarc.approval_is_expired('${HUB_A}', '${date}', now()) as expired`,
        ),
      )[0]?.expired;
    expect(await expired(days.today)).toBe(false);
    expect(await expired(days.past)).toBe(true);
    // The callback of a removal made in the run's release and under its assignment stands.
    const callback = async (): Promise<string | null> =>
      (
        await routes.rows<{ run: string | null }>(`select melarc.callback_run($1, $2) as run`, [
          taken,
          rider.id,
        ])
      )[0]?.run ?? null;
    expect(await callback()).toBe(runId);
    // The marker of the second parcel ends when the parcel is taken off the rider's run, by the function that takes it off (for a reason of the catalogue).
    await routes.admin.query(
      `insert into reason_code (code, domain, label, attribution, requires_contact_attempt)
       values ('FIXTURE_UPGRADE', 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false)`,
    );
    rowsOf(
      await asApplication(
        routes,
        staffContext('dispatch.run.create'),
        `select melarc.remove_delivery_stops('${runId}', array['${markedStop}']::uuid[], '{"reason_code":"FIXTURE_UPGRADE","label":"Fixture removal","attribution":"MELARC","requires_contact_attempt":false}'::jsonb, null)`,
      ),
    );
    expect(
      await routes.rows<{ ended_reason: string | null }>(
        `select ended_reason from recipient_call_claim where order_id = $1`,
        [marked],
      ),
    ).toEqual([{ ended_reason: 'REASSIGNED' }]);
    // A new release of the run is a new episode: the callback of the earlier removal is not given back.
    await routes.admin.query(`set session_replication_role = replica`);
    try {
      await routes.admin.query(
        `update delivery_run set released_for_confirmation_at = clock_timestamp() where id = $1`,
        [runId],
      );
    } finally {
      await routes.admin.query(`reset session_replication_role`);
    }
    expect(await callback()).toBeNull();
    // Run again, the runner finds nothing to do.
    const second = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    expect(second.applied).toBe(0);
  });
});
