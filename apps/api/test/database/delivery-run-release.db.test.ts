import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { theDayStaysOpenFor } from './support/hub-clock.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task C4: the release for calls, the rider's plan and its reorder (openapi.yaml `releaseDeliveryRunForConfirmation`, `getDeliveryRun`,
 * `listDeliveryRuns`, `reorderMyDeliveryStops`; R3 §3.1, §3.4·8; R6 §6.1). Runs are arranged dated today, so that no test depends on whether today is
 * a working day; the release is the platform's own act.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/**
 * Every case of this file arranges a live day: a draft of today released to its rider, and its rider's calls. The hub's operating day ends at the minute its setting says (23:59), and from then to midnight it refuses what these cases do (an approval is expired, a release is
 * `not_service_day`, a rider's call is `no_call`): the post-merge run on `main` of 22 December crossed 23:59 and seven cases were refused `not_service_day` or read a released run that was never released (review of PR #158, finding 0). A case that begins with less than its budget of the day left is
 * **deferred, visibly and with its reason, and takes part again by itself from midnight**; every other case runs, and a case that begins in time and fails, fails. The dates a case arranges are the database's day of the
 * moment it begins (the date cached in `beforeAll` can have crossed midnight). The budget is about ten times the slowest case of the file on the hosted runner (2.9 s): 30 seconds.
 */
const DAY_BUDGET_SECONDS = 30;
beforeEach(async () => {
  await theDayStaysOpenFor(routes.admin, days, { budgetSeconds: DAY_BUDGET_SECONDS });
});

interface Stop {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly new_since_release?: boolean;
  readonly confirmation_state?: string | null;
  readonly card?: { readonly recipient_phone: string; readonly amount_due_minor: number };
  readonly planning?: Record<string, unknown>;
}
interface Run {
  readonly id: string;
  readonly released_for_confirmation_at?: string | null;
  readonly parcel_count?: number;
  readonly possible_collection_minor?: number;
  readonly assigned_rider_id: string | null;
  readonly stops: readonly Stop[];
}

const code = (response: TestResponse): [number, string | undefined] => [
  response.status,
  (response.json() as { code?: string }).code,
];
const details = (response: TestResponse): { rule?: string; failures?: string[] } =>
  (response.json() as { details?: { rule?: string; failures?: string[] } }).details ?? {};

let next = 0;
const orders = async (count: number, date: string = days.today): Promise<string[]> => {
  const made = [];
  for (let n = 0; n < count; n += 1) {
    next += 1;
    made.push({
      name: `Plan ${String(next)}`,
      phone: `+2332402${String(10000 + next)}`,
      address: `${String(next)} Airport Road`,
      date,
    });
  }
  return doorstepOrders(routes, vendor, days, made);
};

let plate = 5000;
/** A rider of the hub, checked in today with a bike that passed its check. */
async function readyRider(): Promise<ArrangedRider> {
  const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  plate += 1;
  const response = await rider.client.put(
    `${API}/riders/${rider.id}/readiness`,
    {
      service_date: days.today,
      status: 'CHECKED_IN',
      motorcycle_registration: `GW-${String(plate)}-26`,
      motorcycle_serviceable: true,
    },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
  return rider;
}

async function read(
  actor: Actor | ArrangedRider,
  runId: string,
): Promise<{ run: Run; etag: string }> {
  const response = await actor.client.get(`${API}/delivery-runs/${runId}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const release = (runId: string, etag: string, key: string = randomUUID(), actor: Actor = officer) =>
  actor.client.post(
    `${API}/delivery-runs/${runId}/release`,
    {},
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
  );

const assign = async (runId: string, riderId: string) =>
  officer.client.post(
    `${API}/delivery-runs/${runId}/assign-rider`,
    { rider_id: riderId },
    { origin: OPS, headers: { 'If-Match': (await read(officer, runId)).etag } },
  );

const callsOf = async (rider: ArrangedRider): Promise<string[]> =>
  (
    (await rider.client.get(`${API}/recipient-confirmations?page_size=100`)).json() as {
      items: { order_id: string }[];
    }
  ).items.map((item) => item.order_id);

const runsOf = async (rider: ArrangedRider): Promise<string[]> =>
  (
    (await rider.client.get(`${API}/delivery-runs?page_size=100`)).json() as { items: Run[] }
  ).items.map((item) => item.id);

const released = async (runId: string): Promise<number> =>
  (
    await routes.rows(
      `select 1 from audit_event where event_code = 'dispatch.run.released' and object_id = $1`,
      [runId],
    )
  ).length;

describe('the release for confirmation', () => {
  // Break caught: a release that begins no calls, one that shows the rider more than the calls, or a retry that writes it twice.
  // AC-SLICE-002-52: releasing begins the rider’s calls once; the notice in the app and the silence towards customers are not walked here.
  // AC-SLICE-002-09: clause: releasing is its own act, the calls begin only at the release and a retry changes nothing.
  it('begins the rider’s calls once, and a retry changes nothing', async () => {
    const rider = await readyRider();
    const made = await orders(2);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: rider.id,
    });
    expect(await callsOf(rider)).toEqual([]);
    const { etag } = await read(officer, run.id);
    const key = randomUUID();
    const done = await release(run.id, etag, key);
    expect(done.status, done.text).toBe(200);
    expect((done.json() as Run).released_for_confirmation_at).not.toBeNull();
    expect((await callsOf(rider)).toSorted()).toEqual(made.toSorted());
    const retried = await release(run.id, etag, key);
    expect(retried.status).toBe(200);
    expect(retried.json()).toEqual(done.json());
    const again = await release(run.id, done.header('etag') ?? '');
    expect(again.status, again.text).toBe(200);
    expect(await released(run.id)).toBe(1);
    expect(code(await release(run.id, etag))).toEqual([409, 'STATE_CONFLICT']);
  });

  // Break caught: calls begun for a rider who is not ready, with no rider, on another day, or with nothing to call about.
  // AC-SLICE-002-52: clause: a draft with no eligible rider cannot be released.
  it('refuses a run without a ready rider, work to call about, or today as its date', async () => {
    const made = await orders(1);
    const bare = await arrangedDeliveryRun(routes.admin, { orders: made, date: days.today });
    const noRider = await release(bare.id, (await read(officer, bare.id)).etag);
    expect([...code(noRider), details(noRider).rule]).toEqual([409, 'STATE_CONFLICT', 'no_rider']);

    const unready = await arrangedRider(routes.kit, routes.admin, HUB_A);
    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [bare.id, unready.id],
    );
    const refused = await release(bare.id, (await read(officer, bare.id)).etag);
    expect(code(refused)).toEqual([422, 'RIDER_UNAVAILABLE']);
    expect(details(refused).failures).toEqual(['not_checked_in', 'no_motorcycle']);

    const rider = await readyRider();
    const later = await arrangedDeliveryRun(routes.admin, {
      orders: await orders(1, days.nextDay),
      date: days.nextDay,
      rider: rider.id,
    });
    const tomorrow = await release(later.id, (await read(officer, later.id)).etag);
    expect([...code(tomorrow), details(tomorrow).rule]).toEqual([
      409,
      'STATE_CONFLICT',
      'not_service_day',
    ]);

    const empty = await arrangedDeliveryRun(routes.admin, {
      orders: [],
      date: days.today,
      rider: rider.id,
    });
    const nothing = await release(empty.id, (await read(officer, empty.id)).etag);
    expect([...code(nothing), details(nothing).rule]).toEqual([
      409,
      'STATE_CONFLICT',
      'no_eligible_work',
    ]);
  });

  // Break caught: a reported bike releasing calls, or a clearance not asked of the current bike.
  // AC-SLICE-002-53: clause: the readiness of the bike is checked at the release.
  it('refuses a release over a reported motorcycle', async () => {
    const rider = await readyRider();
    const [bike] = await routes.rows<{ registration: string }>(
      `select registration from motorcycle_allocation where rider_id = $1 and released_at is null`,
      [rider.id],
    );
    await officer.client.post(
      `${API}/motorcycle-reports`,
      {
        motorcycle_registration: bike?.registration,
        reference: 'ACC-INC-2',
        description: 'Flat rear tyre',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: await orders(1),
      date: days.today,
      rider: rider.id,
    });
    const refused = await release(run.id, (await read(officer, run.id)).etag);
    expect(code(refused)).toEqual([422, 'NO_SERVICEABLE_MOTORCYCLE']);
    expect(details(refused).failures).toEqual(['motorcycle_reported']);
  });

  // Break caught: a swap that leaves the old rider its access, hands a released run to an unready rider, or forgets the release.
  // AC-SLICE-002-12: clause: the calls move to the new rider at once and an unready rider is refused; the withdrawal of the approval is in delivery-run-approval.db.test.ts.
  it('moves a released run’s calls to a ready rider at once, and refuses an unready one', async () => {
    const [first, second] = [await readyRider(), await readyRider()];
    const made = await orders(1);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: first.id,
    });
    // The setup is established before the next act is judged: a release that the day refused is a setup that failed, and its answer is told.
    const releasedFirst = await release(run.id, (await read(officer, run.id)).etag);
    expect(releasedFirst.status, releasedFirst.text).toBe(200);
    const unready = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const refused = await assign(run.id, unready.id);
    expect(code(refused)).toEqual([422, 'RIDER_UNAVAILABLE']);
    expect(details(refused).failures).toContain('not_checked_in');
    const swapped = await assign(run.id, second.id);
    expect(swapped.status, swapped.text).toBe(200);
    expect(await callsOf(first)).not.toContain(made[0]);
    expect(await runsOf(first)).not.toContain(run.id);
    expect((await first.client.get(`${API}/delivery-runs/${run.id}`)).status).toBe(404);
    expect(await callsOf(second)).toContain(made[0]);
  });
});

describe('the rider’s plan', () => {
  // Break caught: the rider shown a number before the release, the fee, another rider's run, or nothing of its own draft.
  // AC-SLICE-002-09: clause: the assigned rider reads its draft as planning work and holds no number and no call before the release.
  it('reads its draft as planning work, with numbers and calls only once released', async () => {
    const rider = await readyRider();
    const made = await orders(2);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: rider.id,
    });
    expect(await runsOf(rider)).toContain(run.id);
    const before = (await read(rider, run.id)).run;
    expect(
      before.stops.map((stop) => [
        stop.order_id,
        stop.sequence,
        stop.card,
        stop.planning !== undefined,
      ]),
    ).toEqual([
      [made[0], 1, undefined, true],
      [made[1], 2, undefined, true],
    ]);
    expect(JSON.stringify(before)).not.toContain('+2332402');
    expect(before.stops[0]?.planning).toMatchObject({ amount_due_minor: 3500 });
    expect(before.parcel_count).toBeUndefined();
    expect(before.possible_collection_minor).toBeUndefined();

    const releasedNow = await release(run.id, (await read(officer, run.id)).etag);
    expect(releasedNow.status, releasedNow.text).toBe(200);
    const after = (await read(rider, run.id)).run;
    expect(after.stops[0]?.card?.recipient_phone).toMatch(/^\+2332402/);
    expect(after.stops[0]).toMatchObject({
      confirmation_state: 'AWAITING_ATTEMPT',
      new_since_release: false,
    });
    expect(JSON.stringify(after)).not.toContain('price_components');

    // A parcel added after the release is marked as new.
    const [late] = await orders(1);
    await routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 3)`,
      [randomUUID(), run.id, late, HUB_A],
    );
    expect((await read(rider, run.id)).run.stops[2]).toMatchObject({
      order_id: late,
      new_since_release: true,
    });
    const other = await readyRider();
    expect((await other.client.get(`${API}/delivery-runs/${run.id}`)).status).toBe(404);
  });

  // Break caught: a reorder that moves a skipped stop, takes a partial list, accepts a stale token or another rider.
  // AC-SLICE-002-55: the rider reorders its pending stops, the skipped stop keeps its place and a stale or foreign request is refused.
  // AC-SLICE-002-10: clause: the rider’s reorder of its pending stops is accepted and recorded and a skipped stop keeps its place; the arrival half is SLICE-003’s.
  it('reorders its pending stops, keeping a skipped one at its place', async () => {
    const rider = await readyRider();
    const made = await orders(3);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: rider.id,
    });
    const [first, second, third] = run.stops;
    await routes.admin.query(`set session_replication_role = replica`);
    await routes.admin.query(
      `update delivery_stop set state = 'SKIPPED', skip_snapshot = '{"reason_code":"STOP_REMOVED"}', released_at = now() where id = $1`,
      [second],
    );
    await routes.admin.query(`reset session_replication_role`);
    const { etag } = await read(rider, run.id);
    const reorder = (ids: readonly string[], tag: string, who: ArrangedRider = rider) =>
      who.client.put(
        `${API}/delivery-runs/${run.id}/my-stops`,
        { ordered_stop_ids: ids },
        { headers: { 'If-Match': tag, 'Idempotency-Key': randomUUID() } },
      );
    const partial = await reorder([third ?? ''], etag);
    expect(code(partial)).toEqual([400, 'VALIDATION_FAILED']);
    const done = await reorder([third ?? '', first ?? ''], etag);
    expect(done.status, done.text).toBe(200);
    expect((done.json() as Run).stops.map((stop) => [stop.id, stop.sequence])).toEqual([
      [third, 1],
      [second, 2],
      [first, 3],
    ]);
    expect(code(await reorder([first ?? '', third ?? ''], etag))).toEqual([409, 'STATE_CONFLICT']);
    const other = await readyRider();
    expect(
      (await reorder([first ?? '', third ?? ''], done.header('etag') ?? '', other)).status,
    ).toBe(404);
    const events = await routes.rows<{ actor_type: string }>(
      `select actor_type from audit_event where event_code = 'dispatch.run.stops_reordered' and object_id = $1`,
      [run.id],
    );
    expect(events).toEqual([{ actor_type: 'RIDER' }]);
    // The officer keeps its own sequence right: the portal reads the new order.
    expect((await read(senior, run.id)).run.stops.map((stop) => stop.id)).toEqual([
      third,
      second,
      first,
    ]);
  });
});

describe('the release and the end of the hub’s operating day (M2, closed out on 15 December 2026)', () => {
  let version = 0;
  // A day that has ended is `00:00`, the minute every day begins on (the end is reached at its minute): `00:01` was still ahead of the clock in the first minute after midnight.
  const setDayEnd = async (time: string): Promise<void> => {
    version += 1;
    await routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now() - interval '1 second', $5)`,
      [randomUUID(), HUB_A, version, JSON.stringify(time), randomUUID()],
    );
  };

  // Break caught: a release judged on the calendar date alone, so that a run released after the end of the hub's day begins calls that its rider cannot
  // make (the rider's calls end with the day); a day to come refused its planning by today's end; the release not written once the day is open.
  it('refuses a release once the day has ended and writes nothing, plans a day to come all the same, and releases where the day is open', async () => {
    const rider = await readyRider();
    const made = await orders(2);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: rider.id,
    });
    await setDayEnd('00:00');
    const refused = await release(run.id, (await read(officer, run.id)).etag);
    expect([...code(refused), details(refused).rule]).toEqual([
      409,
      'STATE_CONFLICT',
      'not_service_day',
    ]);
    expect(await callsOf(rider)).toEqual([]);
    expect(await released(run.id)).toBe(0);
    expect(
      await routes.rows<{ released_for_confirmation_at: string | null }>(
        `select released_for_confirmation_at from delivery_run where id = $1`,
        [run.id],
      ),
    ).toEqual([{ released_for_confirmation_at: null }]);
    // An officer's advance call about a parcel of the day is its own and is taken: the rider's day is not the officer's.
    const [advance] = await orders(1);
    const record = await officer.client.get(`${API}/orders/${advance ?? ''}/confirmation`);
    const called = await officer.client.post(
      `${API}/orders/${advance ?? ''}/confirmation/attempts`,
      {
        contact_version: (record.json() as { contact_version: string }).contact_version,
        outcome: 'unreachable',
        reason_code: 'NO_ANSWER',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    // A day to come is planned as before: today's end is not its end.
    const later = await orders(1, days.day);
    const planned = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: later, service_date: days.day },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(planned.status, planned.text).toBe(201);
    await setDayEnd('23:59');
    const done = await release(run.id, (await read(officer, run.id)).etag);
    expect(done.status, done.text).toBe(200);
    expect((await callsOf(rider)).toSorted()).toEqual(made.toSorted());
    expect(await released(run.id)).toBe(1);
  });

  // Break caught: the rider's plan of a released draft still showing the recipient's number after the day has ended and its calls with it.
  it('shows the rider no number of a released draft whose day has ended, and the number again where the day is open', async () => {
    const rider = await readyRider();
    const made = await orders(1);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made,
      date: days.today,
      rider: rider.id,
    });
    expect((await release(run.id, (await read(officer, run.id)).etag)).status).toBe(200);
    expect((await read(rider, run.id)).run.stops[0]?.card?.recipient_phone).toMatch(/^\+2332402/);
    await setDayEnd('00:00');
    try {
      const closed = (await read(rider, run.id)).run;
      expect(closed.stops[0]?.card).toBeUndefined();
      expect(closed.stops[0]?.planning).toBeDefined();
      expect(JSON.stringify(closed)).not.toContain('+2332402');
    } finally {
      await setDayEnd('23:59');
    }
    expect((await read(rider, run.id)).run.stops[0]?.card?.recipient_phone).toMatch(/^\+2332402/);
  });
});
