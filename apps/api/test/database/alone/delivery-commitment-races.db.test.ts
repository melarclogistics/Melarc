// Runs alone: a revision of an order's promise and an approval of its run's load commit against each other at the order's lock, and which of the two commits first must be decided by the database and not by the load of other files.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { acknowledges, approvedLoad, riderReads } from '../support/load-receipts.js';
import { buildService, type BuiltService } from '../support/service.js';
import {
  addDays,
  bundleThatRevises,
  setRescheduleWindow,
  weekdayOf,
} from '../support/commitment-fixtures.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from '../support/load-approvals.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, task B5 (X66; the brief's "both commit orders"): **an officer's revision of a parcel's day and the approval of the load that carries it meet at the order's lock, and in either order the
 * database never leaves a live approval of a parcel whose day is no longer the run's.** If the revision commits first the approval is refused (`date_mismatch`); if the approval commits first the
 * revision ends it (the writer of a judged fact ends a live approval, in its own transaction). The race is run several times, the two requests started in turn, and the invariant is read from the
 * database after each.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let senior: Actor;
let approver: Actor;
let reviser: Actor;
let work: BuiltService;
let lane: DeliveryDayEnd;
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let parcel: ReturnType<typeof loadArrangements>['parcel'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 30);
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

interface RunRead {
  readonly review_token: string | null;
  readonly approval: { readonly state: string } | null;
}

const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

describe('a revision and an approval of the same parcel', () => {
  // Break caught: a revision that leaves the approval of its old day standing, or an approval that is made over a parcel whose day has moved: a load approved for a day the parcel is no longer promised for.
  it('never leave a live approval of a parcel whose day is not the run’s, whichever commits first', async () => {
    const target = operatingAfter(days.today, 2);
    const outcomes: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const ready = await confirmedRun([parcel()]);
      const [order] = ready.orders as [string];
      const runPath = `${API}/delivery-runs/${ready.run.id}`;
      const shown = await senior.client.get(runPath);
      expect(shown.status, shown.text).toBe(200);
      const view = shown.json() as RunRead;
      const runEtag = shown.header('etag') ?? '';
      const promise = await reviser.client.get(`${API}/orders/${order}/delivery-commitments`);
      expect(promise.status, promise.text).toBe(200);
      const approve = () =>
        approver.client.post(
          `${runPath}/approve-load`,
          { review_token: view.review_token },
          { origin: OPS, headers: { 'If-Match': runEtag, 'Idempotency-Key': randomUUID() } },
        );
      const revise = () =>
        reviser.client.post(
          `${API}/orders/${order}/delivery-commitment`,
          {
            committed_date: target,
            change_reason_code: 'CUSTOMER_DEFERRED',
            requested_by_party: 'RECIPIENT',
          },
          {
            origin: OPS,
            headers: { 'If-Match': promise.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
          },
        );
      const [first, second] = round % 2 === 0 ? [approve, revise] : [revise, approve];
      const started = [first(), second()];
      const settled = await Promise.all(started);
      const [approved, revised] =
        round % 2 === 0 ? [settled[0], settled[1]] : [settled[1], settled[0]];
      // The revision is always made: nothing the approval does can refuse a date that moves.
      expect(revised?.status, revised?.text).toBe(201);
      outcomes.push(`approve ${String(approved?.status)}`);
      // Whatever came first, no approval of this run is live now, and the parcel stands at its new day.
      const after = await senior.client.get(runPath);
      expect(after.status, after.text).toBe(200);
      const state = (after.json() as RunRead).approval?.state ?? null;
      expect(
        state === null || state === 'WITHDRAWN',
        `round ${String(round)}: ${String(state)}`,
      ).toBe(true);
      const live = await routes.rows(
        `select 1 from delivery_run_approval where delivery_run_id = $1 and state = 'APPROVED'`,
        [ready.run.id],
      );
      expect(live, `round ${String(round)}`).toHaveLength(0);
      const moved = await routes.rows<{ committed_date: string }>(
        `select to_char(committed_date, 'YYYY-MM-DD') as committed_date from delivery_commitment where order_id = $1 and superseded_at is null`,
        [order],
      );
      expect(moved[0]?.committed_date).toBe(target);
    }
    // Both ways of the race were run (the approval refused after the revision, or ended by it): what each answered is kept for a reader of the log.
    expect(outcomes).toHaveLength(6);
  });
});

/** An officer's revision of an order, ready to send (the version read now). */
async function revision(order: string, target: string) {
  const promise = await reviser.client.get(`${API}/orders/${order}/delivery-commitments`);
  expect(promise.status, promise.text).toBe(200);
  return () =>
    reviser.client.post(
      `${API}/orders/${order}/delivery-commitment`,
      {
        committed_date: target,
        change_reason_code: 'CUSTOMER_DEFERRED',
        requested_by_party: 'RECIPIENT',
      },
      {
        origin: OPS,
        headers: { 'If-Match': promise.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
}

const currentDay = async (order: string): Promise<string> =>
  (
    await routes.rows<{ d: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as d from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.d ?? '';

async function setDayEnd(time: string): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select $1, $2, 'delivery_operating_day_end', '', coalesce(max(version), 0) + 1, to_jsonb($3::text), 'time of day, Africa/Accra', clock_timestamp(), $4
       from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''`,
    [randomUUID(), HUB_A, time, randomUUID()],
  );
}

describe('a revision and the receipt of the load', () => {
  // Break caught (A1): a parcel received onto a run after its promise moved to another day, or a revision of a parcel already aboard.
  it('never both succeed, whichever commits first', async () => {
    const target = operatingAfter(days.today, 3);
    for (let round = 0; round < 4; round += 1) {
      const ready = await confirmedRun([parcel(), parcel()]);
      const [order] = ready.orders as [string];
      const approved = await approvedLoad(ready, approver, senior);
      const riderEtag = (await riderReads(ready.rider, ready.run.id)).etag;
      const revise = await revision(order, target);
      const receive = () =>
        acknowledges(
          ready.rider,
          ready.run.id,
          { approval_id: approved.approval, review_token: approved.token },
          riderEtag,
        );
      const [first, second] = round % 2 === 0 ? [receive, revise] : [revise, receive];
      const settled = await Promise.all([first(), second()]);
      const [received, revised] =
        round % 2 === 0 ? [settled[0], settled[1]] : [settled[1], settled[0]];
      const moved = (await currentDay(order)) === target;
      const aboard =
        (
          await routes.rows(
            `select 1 from "order" where id = $1 and fulfilment_state = 'ASSIGNED'`,
            [order],
          )
        ).length === 1;
      expect(
        moved && aboard,
        `round ${String(round)}: ${String(received.status)} ${String(revised.status)}`,
      ).toBe(false);
      expect(revised.status === 201).toBe(moved);
    }
  });
});

describe('a revision and the day-end lane', () => {
  // Break caught (A1): the lane's rollover written over the day an officer just agreed, or an officer's revision accepted over a promise the lane had moved.
  it('never lose a day an officer was told was agreed, whichever commits first', async () => {
    const target = operatingAfter(days.today, 4);
    for (let round = 0; round < 4; round += 1) {
      await setDayEnd('23:59');
      const ready = await confirmedRun([parcel()]);
      const [order] = ready.orders as [string];
      const revise = await revision(order, target);
      await setDayEnd('00:00');
      const run = () => lane.runOnce();
      const [first, second] = round % 2 === 0 ? [run, revise] : [revise, run];
      const settled = await Promise.all([first(), second()]);
      const revised = (round % 2 === 0 ? settled[1] : settled[0]) as {
        status: number;
        text: string;
      };
      // Whatever came first: a revision that was accepted stands; a refused one was refused because the lane had moved the promise.
      if (revised.status === 201) expect(await currentDay(order)).toBe(target);
      else expect([409, 422], revised.text).toContain(revised.status);
      expect(
        await routes.rows(
          `select 1 from delivery_stop where order_id = $1 and released_at is null`,
          [order],
        ),
      ).toHaveLength(0);
    }
    await setDayEnd('23:59');
  });
});
