// Runs alone: a request waits for one run's lock while the day-end lane looks at the same run, and the application's lock timeout (two seconds) must not be spent by the load of other files.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { bundleThatApproves, loadArrangements } from '../support/load-approvals.js';
import { approvedLoad, riderReads } from '../support/load-receipts.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { buildService, type BuiltService } from '../support/service.js';
import { API, HUB_A, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, task C5 (X110): the day-end lane and the rider's receipt of the same draft meet at the run's lock, and **one wins, in either order**. The lane never waits for a run in another
 * transaction's hands (it takes the lock with skip locked and looks again at the next check), so a receipt that holds the run is not overtaken, and a run the lane expired is refused its
 * receipt. Real orders, real routes, the lane as the worker's own login.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let work: BuiltService;
let lane: DeliveryDayEnd;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

async function setDayEnd(time: string): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select $1, $2, 'delivery_operating_day_end', '', coalesce(max(version), 0) + 1, to_jsonb($3::text), 'time of day, Africa/Accra', clock_timestamp(), $4
       from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''`,
    [randomUUID(), HUB_A, time, randomUUID()],
  );
}

async function waitingOnLocks(count: number): Promise<void> {
  const probe = clientFor(routes.database.urlFor('postgres'));
  await probe.connect();
  try {
    const deadline = performance.now() + 30_000;
    for (;;) {
      const waiting = await probe.query<{ n: string }>(
        `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (Number(waiting.rows[0]?.n) >= count) return;
      if (performance.now() > deadline)
        throw new Error('the receipt was not seen waiting for the run');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } finally {
    await probe.end();
  }
}

const runState = async (runId: string) =>
  (await routes.rows<{ state: string }>(`select state from delivery_run where id = $1`, [runId]))[0]
    ?.state;

describe('the day-end lane and the receipt of one draft (X110)', () => {
  // Break caught: a lane that waits for, or overtakes, a run in another transaction's hands (a receipt in flight cancelled beneath it), or a receipt that lands on a day that has ended because the lane
  // had not looked: the approval and the receipt refuse past the boundary by themselves, and the lane's later check does the same work once.
  it('leaves a run alone while a request holds it, the receipt is refused by the day, and the next check expires the draft once', async () => {
    await setDayEnd('23:59');
    const ready = await confirmedRun([
      parcel({ intent: 'RECIPIENT_PAYS' }),
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    const approved = await approvedLoad(ready, approver, senior);
    const etag = (await riderReads(ready.rider, ready.run.id)).etag;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    let receipt: Promise<{ status: number; text: string }>;
    let skipped: Awaited<ReturnType<DeliveryDayEnd['runOnce']>>;
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [ready.run.id]);
      receipt = ready.rider.client.post(
        `${API}/delivery-runs/${ready.run.id}/acknowledge-load`,
        { approval_id: approved.approval, review_token: approved.token },
        { headers: { 'If-Match': etag } },
      );
      await waitingOnLocks(1);
      // The hub's day ends while the receipt waits for the run: the lane looks, finds the run taken, and leaves it.
      await setDayEnd('00:00');
      skipped = await lane.runOnce();
      await holder.query('commit');
    } finally {
      await holder.end();
    }
    expect(skipped.failed).toBe(0);
    expect(
      await routes.rows(
        `select 1 from audit_event where event_code = 'dispatch.run.expired' and object_id = $1`,
        [ready.run.id],
      ),
    ).toHaveLength(0);
    const answered = await receipt;
    expect(answered.status, answered.text).toBeGreaterThanOrEqual(400);
    expect(answered.status, answered.text).toBeLessThan(500);
    expect(
      await routes.rows(`select 1 from delivery_run_receipt where delivery_run_id = $1`, [
        ready.run.id,
      ]),
    ).toHaveLength(0);
    // The refusal ended the approval by the day and committed that; the run is still a draft until the lane's next check, which does the work once.
    expect(
      (
        await routes.rows<{ state: string; ended_cause: string | null }>(
          `select state, ended_cause from delivery_run_approval where id = $1`,
          [approved.approval],
        )
      )[0],
    ).toEqual({ state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' });
    expect(await runState(ready.run.id)).toBe('DRAFT');
    const next = await lane.runOnce();
    expect(next.failed).toBe(0);
    expect(next.expired).toBeGreaterThanOrEqual(1);
    expect(await runState(ready.run.id)).toBe('CANCELLED');
    expect((await lane.runOnce()).expired).toBe(0);
    expect(
      await routes.rows(
        `select 1 from audit_event where event_code = 'dispatch.run.expired' and object_id = $1`,
        [ready.run.id],
      ),
    ).toHaveLength(1);
  });
});
