import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import {
  addDays,
  bundleThatRevises,
  nextWeekday,
  setRescheduleWindow,
  weekdayOf,
} from './support/commitment-fixtures.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { theDayStaysOpenFor } from './support/hub-clock.js';
import { bundleThatApproves, loadArrangements } from './support/load-approvals.js';
import { approvedLoad } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 5 correction A1: **a promise that moves takes its parcel off the draft that was planned for the old day, in the same transaction, and the day-end lane never replaces a later day that was
 * agreed.** The stop keeps its history with the system's reason `RESCHEDULED`; the parcel is put on no other run by anyone but an officer; the other parcels of the run stand. The lane judges each parcel again
 * under its locks: it rolls only the parcel still promised for the run's day, records that Melarc owes the delay and that the system acted, and a late or duplicate lane changes nothing.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let reviser: Actor;
let senior: Actor;
let approver: Actor;
let work: BuiltService;
let lane: DeliveryDayEnd;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  ({ parcel, releasedRun, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  await setRescheduleWindow(routes, 30);
  await setDayEnd('23:59');
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note) values ('FIXTURE_RUN_CANCEL', 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
  );
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

/**
 * Every case of this file arranges a live day: a run of today with parcels the rider has confirmed, one of them moved to a later day. The hub's operating day ends at the minute its setting says (23:59), and from then to midnight it refuses what these cases do (an approval is expired, a release is
 * `not_service_day`, a rider's call is `no_call`): the post-merge run on `main` of 22 December crossed 23:59 and three cases met a closed day where they arranged a run of the day (the nineteen of twenty among them) (review of PR #158, finding 0). A case that begins with less than its budget of the day left is
 * **deferred, visibly and with its reason, and takes part again by itself from midnight**; every other case runs, and a case that begins in time and fails, fails. The dates a case arranges are the database's day of the
 * moment it begins (the date cached in `beforeAll` can have crossed midnight). The budget is about ten times the slowest case of the file on the hosted runner (2.4 s, the run of twenty not yet measured: it is given twice): 30 seconds.
 */
const DAY_BUDGET_SECONDS = 30;
beforeEach(async () => {
  await theDayStaysOpenFor(routes.admin, days, { budgetSeconds: DAY_BUDGET_SECONDS });
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

/** The hub's end of day, as a new version of the setting that takes effect now. */
async function setDayEnd(time: string): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select $1, $2, 'delivery_operating_day_end', '', coalesce(max(version), 0) + 1, to_jsonb($3::text), 'time of day, Africa/Accra', clock_timestamp(), $4
       from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''`,
    [randomUUID(), HUB_A, time, randomUUID()],
  );
}

/** An operating day some days after another. */
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

const commitmentsOf = (order: string) =>
  rows<{
    sequence: number;
    committed_date: string;
    change_reason_code: string | null;
    requested_by_party: string | null;
  }>(
    `select sequence, to_char(committed_date, 'YYYY-MM-DD') as committed_date, change_reason_code, requested_by_party
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );
const stopsOf = (order: string) =>
  rows<{ run: string; state: string; released: boolean; reason: string | null }>(
    `select delivery_run_id as run, state, released_at is not null as released, skip_snapshot ->> 'reason_code' as reason
       from delivery_stop where order_id = $1 order by created_at, id`,
    [order],
  );

/** An officer's revision of an order's promise to a day. */
async function revised(order: string, to: string): Promise<void> {
  const read = await reviser.client.get(`${API}/orders/${order}/delivery-commitments`);
  expect(read.status, read.text).toBe(200);
  const done = await reviser.client.post(
    `${API}/orders/${order}/delivery-commitment`,
    {
      committed_date: to,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
    },
    {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(done.status, done.text).toBe(201);
}

describe('a revision of a parcel that stands on a draft', () => {
  // Break caught (A1): the parcel left on the old draft, the day-end lane then moving it to a day of its own and calling it Melarc's delay, a parcel put on another run by the system.
  it('takes that parcel alone off the draft, keeping its history, and the lane later never replaces the day agreed', async () => {
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [first, moved, last] = ready.orders as [string, string, string];
    const target = operatingAfter(days.today, 3);
    await revised(moved, target);
    expect(await stopsOf(moved)).toEqual([
      { run: ready.run.id, state: 'SKIPPED', released: true, reason: 'RESCHEDULED' },
    ]);
    for (const order of [first, last]) {
      expect(await stopsOf(order)).toMatchObject([{ state: 'PENDING', released: false }]);
    }
    // The day ends and the lane acts: the others move to their next day, the revised one keeps the day agreed and why.
    await setDayEnd('00:00');
    await lane.runOnce();
    await lane.runOnce();
    expect(await commitmentsOf(moved)).toEqual([
      expect.objectContaining({ sequence: 1, committed_date: days.today }),
      expect.objectContaining({
        sequence: 2,
        committed_date: target,
        change_reason_code: 'CUSTOMER_DEFERRED',
        requested_by_party: 'RECIPIENT',
      }),
    ]);
    for (const order of [first, last]) {
      const history = await commitmentsOf(order);
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        change_reason_code: 'MELARC_DELAY',
        requested_by_party: 'MELARC',
      });
      expect((history[1]?.committed_date ?? '') > days.today).toBe(true);
    }
    expect(await stopsOf(moved)).toHaveLength(1);
    await setDayEnd('23:59');
  });

  // Break caught (A1's proof): a run of twenty held up, or approved with the parcel that moved, because one parcel's day changed.
  it('lets the other nineteen of a run of twenty be approved', async () => {
    // Twenty parcels confirmed and approved: three times the budget of a case.
    await theDayStaysOpenFor(routes.admin, days, { budgetSeconds: 3 * DAY_BUDGET_SECONDS });
    const ready = await confirmedRun(Array.from({ length: 20 }, () => parcel()));
    const [moved] = ready.orders as [string];
    await revised(moved, operatingAfter(days.today, 3));
    const approved = await approvedLoad(ready, approver, senior);
    expect(
      await rows(`select 1 from delivery_run_approval where id = $1 and state = 'APPROVED'`, [
        approved.approval,
      ]),
    ).toHaveLength(1);
    expect(await stopsOf(moved)).toMatchObject([{ state: 'SKIPPED', released: true }]);
    expect(
      await rows(
        `select 1 from delivery_stop where delivery_run_id = $1 and state = 'PENDING' and released_at is null`,
        [ready.run.id],
      ),
    ).toHaveLength(19);
  });

  // Break caught: a cancellation and a reopening that bring the moved parcel back to the old day, a parcel that cannot join a draft of its new day.
  it('stays off the old draft through its cancellation and reopening, and joins a draft of the new day', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [moved, kept] = ready.orders as [string, string];
    const target = operatingAfter(days.today, 4);
    await revised(moved, target);
    const act = async (verb: string, body: Record<string, unknown>) => {
      const read = await officer.client.get(`${API}/delivery-runs/${ready.run.id}`);
      const done = await officer.client.post(`${API}/delivery-runs/${ready.run.id}/${verb}`, body, {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      });
      expect(done.status, done.text).toBe(200);
    };
    await act('cancel', { reason_code: 'FIXTURE_RUN_CANCEL' });
    await act('reopen', { note: 'Back to the day' });
    expect(await stopsOf(moved)).toMatchObject([{ state: 'SKIPPED', reason: 'RESCHEDULED' }]);
    expect(await stopsOf(kept)).toMatchObject([
      { state: 'SKIPPED', reason: 'RUN_CANCELLED' },
      { state: 'PENDING', released: false },
    ]);
    const made = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: [moved], service_date: target },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(made.status, made.text).toBe(201);
    expect((await stopsOf(moved)).filter((stop) => !stop.released)).toHaveLength(1);
  });

  // Break caught: a lane that catches up days late promising a day that has passed, one run that cannot be expired taking the healthy ones with it, a parcel promised for a later day moved.
  it('lands on a day still to come when it catches up late, leaves a failing run whole without stopping the others, and never moves a later promise', async () => {
    const [late, healthy, stale] = await doorstepOrders(routes, vendor, days, [
      parcel({ date: days.past }),
      parcel({ date: days.past }),
      parcel({ date: days.day }),
    ]);
    if (late === undefined || healthy === undefined || stale === undefined) {
      throw new Error('orders');
    }
    const broken = await arrangedDeliveryRun(routes.admin, { orders: [late], date: days.past });
    const sound = await arrangedDeliveryRun(routes.admin, { orders: [healthy], date: days.past });
    // A stop of a day its parcel is no longer promised for, as a database made before this repair may hold: its draft is of a day past, its promise is later.
    const older = await arrangedDeliveryRun(routes.admin, { orders: [stale], date: days.day });
    await routes.admin.query('set session_replication_role = replica');
    await routes.admin.query(`update delivery_run set service_date = $2 where id = $1`, [
      older.id,
      days.past,
    ]);
    await routes.admin.query('set session_replication_role = origin');
    await routes.admin.query(
      `create function public.refuse_one_run() returns trigger language plpgsql as $f$ begin raise exception 'refused for the test'; end $f$`,
    );
    await routes.admin.query(
      `create trigger refuse_one_run before update on delivery_run for each row when (new.id = '${broken.id}') execute function public.refuse_one_run()`,
    );
    const report = await lane.runOnce();
    await routes.admin.query('drop trigger refuse_one_run on delivery_run');
    await routes.admin.query('drop function public.refuse_one_run()');
    expect(report.failed).toBe(1);
    const promised = async (order: string) => (await commitmentsOf(order)).at(-1);
    expect((await stopsOf(late))[0]).toMatchObject({ state: 'PENDING', released: false });
    expect((await promised(healthy))?.change_reason_code).toBe('MELARC_DELAY');
    expect(((await promised(healthy))?.committed_date ?? '') >= days.today).toBe(true);
    expect(await commitmentsOf(stale)).toHaveLength(1);
    expect((await stopsOf(stale))[0]).toMatchObject({ released: true });
    const again = await lane.runOnce();
    expect(again.failed).toBe(0);
    expect(((await promised(late))?.committed_date ?? '') >= days.today).toBe(true);
    expect(
      await rows(`select 1 from delivery_run where id in ($1, $2, $3) and state = 'CANCELLED'`, [
        broken.id,
        sound.id,
        older.id,
      ]),
    ).toHaveLength(3);
  });
});

/**
 * Batch 11, finding 02 of the review of Batch 10: **a day that changes the price, moved by the change of terms, leaves the draft and the load's approval as a moved promise does** (the same writer of a later promise, migration
 * 0220's, called by the approval of the change): a premium day of a corridor and the move back to its batch day, for one parcel of a run whose load is approved.
 */
describe('a day moved by the change of terms', () => {
  const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
  if (CORRIDOR === undefined) throw new Error('The seed has a Kasoa corridor zone');

  const approvalOf = (id: string) =>
    rows<{ state: string; ended_cause: string | null }>(
      `select state, ended_cause from delivery_run_approval where id = $1`,
      [id],
    );

  // Break caught: the parcel left on the draft of the old day by the approval of its change (or taken off with the rest), a load approval that stands over a day that has moved, a run that cannot be approved again for the others.
  it('ends the load’s approval and takes that parcel alone off the draft, and the others are approved again at once', async () => {
    await setDayEnd('23:59');
    const batchDay = nextWeekday(days.today, 5);
    // The first parcel is a premium day of the corridor (today, carrying the off-day fee); the two others are ordinary.
    const ready = await confirmedRun([
      parcel({ zone: CORRIDOR, premium: true }),
      parcel(),
      parcel(),
    ]);
    const [moved, first, last] = ready.orders as [string, string, string];
    const approved = await approvedLoad(ready, approver, senior);
    expect(await approvalOf(approved.approval)).toEqual([{ state: 'APPROVED', ended_cause: null }]);

    // The officer asks for the batch day for the premium parcel, and the request ends the approval: the facts it judged are being changed.
    const read = await officer.client.get(`${API}/orders/${moved}`);
    const asked = await officer.client.post(
      `${API}/orders/${moved}/terms-change`,
      {
        committed_date: batchDay,
        change_reason_code: 'CUSTOMER_DEFERRED',
        requested_by_party: 'RECIPIENT',
        note: 'The recipient asked for the batch day',
      },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as { id: string; reviewed_terms: string };
    expect(await approvalOf(approved.approval)).toEqual([
      { state: 'WITHDRAWN', ended_cause: 'CHANGE_REQUESTED' },
    ]);
    // Until it is decided the parcel is where it was.
    expect(await stopsOf(moved)).toMatchObject([{ state: 'PENDING', released: false }]);

    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const decided = await senior.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);

    // The parcel that moved is off the draft with its history; the two others stand on it, where they were.
    expect(await stopsOf(moved)).toEqual([
      { run: ready.run.id, state: 'SKIPPED', released: true, reason: 'RESCHEDULED' },
    ]);
    for (const order of [first, last]) {
      expect(await stopsOf(order)).toMatchObject([{ state: 'PENDING', released: false }]);
    }
    expect(
      (await commitmentsOf(moved)).map((each) => [each.sequence, each.committed_date]),
    ).toEqual([
      [1, days.today],
      [2, batchDay],
    ]);
    // The ended approval stays ended, and the run is approved again for the parcels that are left.
    expect(await approvalOf(approved.approval)).toEqual([
      { state: 'WITHDRAWN', ended_cause: 'CHANGE_REQUESTED' },
    ]);
    const again = await approvedLoad(ready, approver, senior);
    expect(again.approval).not.toBe(approved.approval);
    expect(await approvalOf(again.approval)).toEqual([{ state: 'APPROVED', ended_cause: null }]);
  });
});
