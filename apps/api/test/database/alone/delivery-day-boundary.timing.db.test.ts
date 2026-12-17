// Runs alone: its bounds are wall-clock time (a release and an approval wait for a lock while the database's own clock passes the end of the hub's operating day, so the application's lock and request bounds are a minute long).
// Functional half, which runs on a pull request: ../delivery-day-boundary.db.test.ts and ../delivery-run-release.db.test.ts and ../delivery-run-approval.db.test.ts (the end of the day asked at an instant that is given, before, at and after its minute, and the same refusals where the day has ended; no clock waited for).
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { arrangedDeliveryRun } from '../support/delivery-runs.js';
import { doorstepOrders } from '../support/doorstep-orders.js';
import { bundleThatApproves, loadArrangements } from '../support/load-approvals.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, the close-out of 15 December 2026 (the audit's M2): **a day that ends at a minute is judged at the instant the check is made, after the locks**,
 * so that a release or an approval that waited for the run across the end of the day is refused, and not let through on the instant its request began.
 * The test does what no test of an injected instant can: it holds the run, lets two requests wait for it, waits for the database's clock to pass the minute
 * the hub's day ends at, and lets go. The application's lock wait and request budget are lengthened for it (a race test's own synchronisation, and not a bound,
 * decides when the wait ends); the cutoff is the next minute of the database's clock and the test asks that clock, never its own.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '60000',
      DATABASE_STATEMENT_TIMEOUT_MS: '120000',
      DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: '120000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '300000',
      REQUEST_EXECUTION_BUDGET_MS: '300000',
    },
  });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, checkedIn, confirmedRun } = loadArrangements(routes, vendor, days, officer));
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Run {
  readonly review_token?: string | null;
  readonly approval: { id: string } | null;
}
interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;

async function read(actor: Actor, runId: string): Promise<{ run: Run; etag: string }> {
  const response = await actor.client.get(`${API}/delivery-runs/${runId}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

let version = 0;
const setDayEnd = async (time: string): Promise<void> => {
  version += 1;
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now() - interval '1 second', $5)`,
    [randomUUID(), HUB_A, version, JSON.stringify(time), randomUUID()],
  );
};

/** Waits until that many of the database's sessions wait on a lock. */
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
        throw new Error('the requests were not seen waiting for the run');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await probe.end();
  }
}

describe('a release and an approval that wait for the run across the end of the hub’s day', () => {
  // Break caught: a day judged on the instant the request began (or on the calendar date alone), so that what waited for the run's lock across the end of the
  // day is let through; either act written once the day had ended.
  it('are refused, and write nothing', async (context) => {
    const [boundary] = await routes.rows<{ hhmm: string; instant: string; next_day: boolean }>(
      `select to_char(m, 'HH24:MI') as hhmm, m::text as instant, m::date <> l::date as next_day
         from (select clock_timestamp() at time zone 'Africa/Accra' as l) as t
         cross join lateral (select date_trunc('minute', l) + case when extract(second from l) >= 48 then interval '2 minutes' else interval '1 minute' end as m) as x`,
    );
    if (boundary === undefined || boundary.next_day) {
      context.skip('the end of the day cannot be placed before midnight');
      return;
    }
    // Both acts are ready before the end is set: a released run whose parcel its rider confirmed, and an assigned run of a ready rider with work to call about.
    await setDayEnd('23:59');
    const prepared = await confirmedRun([parcel()]);
    const [ordered] = await doorstepOrders(routes, vendor, days, [parcel()]);
    const rider = (await checkedIn()).rider;
    const unreleased = await arrangedDeliveryRun(routes.admin, {
      orders: [ordered ?? ''],
      date: days.today,
      rider: rider.id,
    });
    const shownRun = await read(approver, prepared.run.id);
    const shownRelease = await read(officer, unreleased.id);
    await setDayEnd(boundary.hhmm);
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = any($1) order by id for update', [
        [prepared.run.id, unreleased.id],
      ]);
      const approving = approver.client.post(
        `${API}/delivery-runs/${prepared.run.id}/approve-load`,
        { review_token: shownRun.run.review_token },
        { origin: OPS, headers: { 'If-Match': shownRun.etag, 'Idempotency-Key': randomUUID() } },
      );
      const releasing = officer.client.post(
        `${API}/delivery-runs/${unreleased.id}/release`,
        {},
        {
          origin: OPS,
          headers: { 'If-Match': shownRelease.etag, 'Idempotency-Key': randomUUID() },
        },
      );
      await waitingOnLocks(2);
      // The day has not ended while both wait. Let the database's clock pass its end, then let go of the run.
      const deadline = performance.now() + 100_000;
      for (;;) {
        const [passed] = await routes.rows<{ ready: boolean }>(
          `select clock_timestamp() >= (($1::timestamp at time zone 'Africa/Accra') + interval '300 milliseconds') as ready`,
          [boundary.instant],
        );
        if (passed?.ready === true) break;
        if (performance.now() > deadline) {
          throw new Error('the database clock did not reach the end of the day');
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await holder.query('commit');
      const refusedApproval = await approving;
      expect(refusedApproval.status, refusedApproval.text).toBe(422);
      expect(problem(refusedApproval).code).toBe('SERVICE_DATE_NOT_PERMITTED');
      expect((problem(refusedApproval).details?.violations ?? []).map((each) => each.rule)).toEqual(
        ['day_closed'],
      );
      const refusedRelease = await releasing;
      expect(refusedRelease.status, refusedRelease.text).toBe(409);
      expect(problem(refusedRelease).details?.rule).toBe('not_service_day');
    } finally {
      await holder.end();
      await setDayEnd('23:59');
    }
    expect((await read(approver, prepared.run.id)).run.approval).toBeNull();
    expect(
      await routes.rows<{ released_for_confirmation_at: string | null }>(
        `select released_for_confirmation_at from delivery_run where id = $1`,
        [unreleased.id],
      ),
    ).toEqual([{ released_for_confirmation_at: null }]);
  }, 240_000);
});
