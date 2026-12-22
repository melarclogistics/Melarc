import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { historyBefore } from './support/history-before.js';
import { bundleThatApproves, dayEndsAt2359 } from './support/load-approvals.js';
import { resolves, staffReads } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { createTestDatabase } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair of Batch 4 (migration `0216`), on a database as it was before it: the history to `0215` applied by the real runner, then a draft run with a report open
 * against one of its parcels (its approval ended by the report) and a hold of the first shape, written by the platform as it was; then the runner. What the database held must survive
 * and be read by the new rules: the report open and blocking, resolvable by the new act and holding its parcel under the hub, the old hold untouched, and a second run of the runner
 * changing nothing. (A clean install is every other database test.)
 */
/** The first migration this database is upgraded with: every one from it on is applied by the one run of the runner. */
const FIRST_APPLIED_HERE = 216;
const COMMITTED = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith('.sql')).length;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let rider: ArrangedRider;
let runId: string;
let reported: string;
let kept: string;
let held: string;
let approvalId: string;
let discrepancyId: string;
let holdId: string;

beforeAll(async () => {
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
  const orders = await doorstepOrders(routes, vendor, days, [
    { name: 'Upgrade A', phone: '+233240700101', address: '1 Repair Road', date: days.today },
    { name: 'Upgrade B', phone: '+233240700102', address: '2 Repair Road', date: days.today },
    { name: 'Upgrade C', phone: '+233240700103', address: '3 Repair Road', date: days.today },
  ]);
  [kept, reported, held] = orders as [string, string, string];
  const run = await arrangedDeliveryRun(routes.admin, {
    orders: [kept, reported],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  runId = run.id;
  // What the platform as it was holds: the approval a rider's report ended, the report (still open), and a hold of the first shape (the officer named as its holder).
  approvalId = randomUUID();
  discrepancyId = randomUUID();
  holdId = randomUUID();
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by, state, ended_at, ended_cause)
       values ($1, $2, $3, $4, $5, $6, 'WITHDRAWN', clock_timestamp(), 'LOAD_DISCREPANCY')`,
      [approvalId, runId, HUB_A, rider.id, days.today, randomUUID()],
    );
    await routes.admin.query(
      `insert into delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, reported_by, kind, order_id, note)
       values ($1, $2, $3, $4, $5, 'MISSING', $6, 'Not in the bag')`,
      [discrepancyId, runId, HUB_A, approvalId, rider.id, reported],
    );
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'MISSING', 'STAFF', $4, 'INC-OLD-1', $4)`,
      [holdId, held, HUB_A, randomUUID()],
    );
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

describe('the repair of Batch 4 on a database that held the platform as it was', () => {
  // Break caught: a migration that fails on what a persistent database holds, loses a report or a hold of it, leaves the open report unseen or the parcel unprotected, or cannot be run twice.
  it('keeps the report and the hold, reads the report under the new rules, resolves it with the hub accountable and changes nothing when run again', async () => {
    const rowsBefore = {
      reports: await routes.rows(`select 1 from delivery_load_discrepancy`),
      holds: await routes.rows(`select 1 from parcel_hold`),
    };
    expect(rowsBefore.reports).toHaveLength(1);
    expect(rowsBefore.holds).toHaveLength(1);
    const first = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    expect(first.applied).toBe(COMMITTED - FIRST_APPLIED_HERE);
    expect(await routes.rows(`select 1 from delivery_load_discrepancy`)).toHaveLength(1);
    expect(await routes.rows(`select 1 from parcel_hold`)).toHaveLength(1);
    // The old hold is what it was: no basis is guessed for it.
    expect(
      (
        await routes.rows<{ accountable_holder_type: string; holder_basis: string | null }>(
          `select accountable_holder_type, holder_basis from parcel_hold where id = $1`,
          [holdId],
        )
      )[0],
    ).toEqual({ accountable_holder_type: 'STAFF', holder_basis: null });
    // The report is read by the officer under the new rules: open, of its approval, nothing identified, and it blocks the load.
    await dayEndsAt2359(routes);
    const approver: Actor = await routes.actor(await bundleThatApproves(routes), HUB_A);
    const officer: Actor = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const shown = await staffReads(officer, runId);
    expect(shown.run.discrepancies_open_count).toBe(1);
    expect(shown.run.discrepancies?.[0]).toMatchObject({
      id: discrepancyId,
      state: 'OPEN',
      approval_id: approvalId,
      pending_action: null,
      identified_order_id: null,
      verification_reference: null,
    });
    const blockers = (shown.run as unknown as { blockers: { rule: string }[] }).blockers;
    expect(blockers.map((each) => each.rule)).toContain('discrepancy_open');
    const refused = await approver.client.post(
      `${API}/delivery-runs/${runId}/approve-load`,
      { review_token: shown.run.review_token ?? '' },
      { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(refused.status, refused.text).toBe(409);
    // It is resolved by the act as it is now: the parcel comes off and the hub is accountable for it; the old hold is untouched.
    const done = await resolves(approver, runId, discrepancyId, {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-NEW-1',
    });
    expect(done.status, done.text).toBe(200);
    expect(
      (
        await routes.rows<{ accountable_holder_type: string; holder_basis: string }>(
          `select accountable_holder_type, holder_basis from parcel_hold where order_id = $1`,
          [reported],
        )
      )[0],
    ).toEqual({ accountable_holder_type: 'HUB', holder_basis: 'HUB_CUSTODY' });
    expect(
      (
        await routes.rows<{ accountable_holder_type: string; holder_basis: string | null }>(
          `select accountable_holder_type, holder_basis from parcel_hold where id = $1`,
          [holdId],
        )
      )[0],
    ).toEqual({ accountable_holder_type: 'STAFF', holder_basis: null });
    // The Accra day is the database's own and can be asked.
    const [today] = await routes.rows<{ day: string }>(`select melarc.accra_today()::text as day`);
    expect(today?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Run again, the runner finds nothing to do.
    const second = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    expect(second.applied).toBe(0);
  });
});
