import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedDeliveryRun, type ArrangedRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair pass over B6 and C4 (the audit of 15 December 2026, findings H6, H7, M2 and M5): the callback of a removal belongs to the
 * latest removal that rested on a real failed contact of that day and ends with the parcel's next stop; a rider's calls on a draft end with its day (a day
 * that has passed, or today once the hub has ended it, takes none; a day to come takes them as before); one visit has one text whichever reader says it, and a replaced rider's marker of a call ends with the replacement; a
 * retried reorder is told the run as its rider reads it now. Real orders promised today, the real routes, the real database. The removal reasons
 * are fixtures (D-02-42).
 */
const FAILED_CONTACT = 'FIXTURE_CALLBACK_UNREACHED';
const OTHER_REMOVAL = 'FIXTURE_CALLBACK_PLAN';
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let rider: ArrangedRider;
let otherRider: ArrangedRider;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  otherRider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture not reached', 'CUSTOMER', true),
       ($2, 'DELIVERY_STOP_REMOVAL', 'Fixture planning', 'MELARC', false),
       ('FIXTURE_CALLBACK_CANCEL', 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [FAILED_CONTACT, OTHER_REMOVAL],
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Callback ${String(next)}`,
    phone: `+2332408${String(10000 + next)}`,
    address: `${String(next)} Callback Street`,
    date: days.today,
    ...more,
  };
};
const orders = async (parcels: readonly DoorstepFacts[]): Promise<string[]> =>
  doorstepOrders(routes, vendor, days, parcels);

const released = async (
  ids: readonly string[],
  who: ArrangedRider = rider,
  date: string = days.today,
): Promise<ArrangedRun> =>
  arrangedDeliveryRun(routes.admin, { orders: ids, date, rider: who.id, released: true });

interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly { attempt_id: string; restoration: string | null }[];
  readonly current_caller: { actor_type: string; mine: boolean } | null;
}
interface Problem {
  readonly code: string;
  readonly details?: { rule?: string };
}
interface RiderRun {
  readonly stops: readonly {
    id: string;
    order_id: string;
    state: string;
    skip_reason_code?: string | null;
    refined_location_note?: string | null;
    card?: { recipient_phone: string };
    planning?: Record<string, unknown>;
  }[];
}
const problem = (response: TestResponse): Problem => response.json() as Problem;

type Caller = Actor | ArrangedRider;
const isStaff = (caller: Caller): boolean => 'sessionId' in caller;
const confirmed = { outcome: 'confirmed' };
const unreachable = (reason: string, note?: string) => ({
  outcome: 'unreachable',
  reason_code: reason,
  ...(note === undefined ? {} : { note }),
});

async function record_(caller: Caller, order: string): Promise<Record_> {
  const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
}
const call = async (
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: (await record_(officer, order)).contact_version, ...body },
    { ...(isStaff(caller) ? { origin: OPS } : {}), headers: { 'Idempotency-Key': randomUUID() } },
  );
async function called(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<Record_> {
  const response = await call(caller, order, body);
  expect(response.status, response.text).toBe(201);
  return response.json() as Record_;
}
const visibleTo = async (caller: Caller, order: string): Promise<number> =>
  (await caller.client.get(`${API}/orders/${order}/confirmation`)).status;

async function movedTo(attemptId: string, moment: string): Promise<void> {
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `update recipient_contact_attempt set performed_at = $2::timestamptz where id = $1`,
      [attemptId, moment],
    );
  } finally {
    await routes.admin.query(`reset session_replication_role`);
  }
}

const act = async (
  run: string,
  path: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  officer.client.post(`${RUNS}/${run}/${path}`, body, {
    origin: OPS,
    headers: {
      'If-Match': (await officer.client.get(`${RUNS}/${run}`)).header('etag') ?? '',
      'Idempotency-Key': randomUUID(),
    },
  });
const removal = (run: string, stopIds: readonly string[], reason: string) =>
  act(run, 'remove-stop', { stop_ids: stopIds, reason_code: reason });

/** Waits until that many of the database's sessions wait on a lock. */
async function waitingOnLocks(count: number): Promise<void> {
  const probe = clientFor(routes.database.urlFor('postgres'));
  await probe.connect();
  try {
    const deadline = performance.now() + 15_000;
    for (;;) {
      const waiting = await probe.query<{ n: string }>(
        `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (Number(waiting.rows[0]?.n) >= count || performance.now() > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await probe.end();
  }
}

async function setDayEnd(version: number, time: string): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now() - interval '1 second', $5)`,
    [randomUUID(), HUB_A, version, JSON.stringify(time), randomUUID()],
  );
}

describe('a removal rests on a failed contact of that day (H6)', () => {
  // Break caught: an old attempt, a dispute, a refusal or a call Melarc could not make taken as the failed contact a callback rests on.
  it('is made only for a parcel really not reached that day', async () => {
    const [old, disputed, melarc, off, real] = await orders([
      parcel(),
      parcel(),
      parcel(),
      parcel(),
      parcel(),
    ]);
    const run = await released([old ?? '', disputed ?? '', melarc ?? '', off ?? '', real ?? '']);
    const stop = (order: string | undefined) =>
      run.stops[[old, disputed, melarc, off, real].indexOf(order)] ?? '';
    const missed = await called(rider, old ?? '', unreachable('NO_ANSWER'));
    await movedTo(missed.confirmation_attempts[0]?.attempt_id ?? '', `${days.past}T09:00:00Z`);
    await called(rider, disputed ?? '', unreachable('FEE_DISPUTED'));
    await called(
      rider,
      melarc ?? '',
      unreachable('CONTACT_NOT_POSSIBLE_MELARC', 'The handset failed'),
    );
    await called(rider, off ?? '', unreachable('PHONE_SWITCHED_OFF'));
    await called(rider, real ?? '', unreachable('NOT_REACHABLE'));
    for (const refused of [old, disputed, melarc]) {
      const answer = await removal(run.id, [stop(refused)], FAILED_CONTACT);
      expect(answer.status, answer.text).toBe(409);
      expect(problem(answer).details?.rule).toBe('no_failed_contact');
    }
    for (const taken of [off, real]) {
      const answer = await removal(run.id, [stop(taken)], FAILED_CONTACT);
      expect(answer.status, answer.text).toBe(200);
    }
  });

  // Break caught: a miss followed by a dispute taken as a failed contact, when the dispute is what the parcel now waits for.
  it('is refused for a parcel whose miss was followed by a dispute', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    await called(rider, a, unreachable('FEE_DISPUTED'));
    const answer = await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT);
    expect(answer.status, answer.text).toBe(409);
    expect(problem(answer).details?.rule).toBe('no_failed_contact');
  });
});

describe('the callback of a removal (H6)', () => {
  // Break caught: a historical failed-contact removal that gives the callback back after the parcel came back and was taken off for another reason.
  it('is consumed by the restoration and not given back by a later removal for another reason', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect(await visibleTo(rider, a)).toBe(200);
    const back = await called(rider, a, confirmed);
    expect(back.confirmation_attempts.at(-1)?.restoration).toBe('RESTORED');
    const restored = (
      await routes.rows<{ id: string }>(
        `select id from delivery_stop where order_id = $1 and released_at is null`,
        [a],
      )
    )[0]?.id;
    expect((await removal(run.id, [restored ?? ''], OTHER_REMOVAL)).status).toBe(200);
    expect(await visibleTo(rider, a)).toBe(404);
  });

  // Break caught: the old callback surviving another draft's holding and releasing the parcel.
  it('is not given back after a second draft held the parcel and released it for another reason', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    const other = await released([b], otherRider);
    const claimed = randomUUID();
    await routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 2)`,
      [claimed, other.id, a, HUB_A],
    );
    expect(await visibleTo(rider, a)).toBe(404);
    expect((await removal(other.id, [claimed], OTHER_REMOVAL)).status).toBe(200);
    expect(await visibleTo(rider, a)).toBe(404);
    expect(await visibleTo(otherRider, a)).toBe(404);
  });

  // Break caught: a replaced rider recording the callback it had waited for (the locked read of the confirmation, as the rider, asks whether it still holds the call).
  it('records nothing for a rider replaced while its callback waited for the run', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    const version = (await record_(officer, a)).contact_version;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [run.id]);
      const pending = rider.client.post(
        `${API}/orders/${a}/confirmation/attempts`,
        { contact_version: version, ...confirmed },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
      await waitingOnLocks(1);
      // The run changes hands while the callback waits for it: the replacement commits before the callback gets the run.
      await holder.query(
        `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
        [run.id, otherRider.id],
      );
      await holder.query('commit');
      const answer = await pending;
      expect(answer.status, answer.text).toBe(404);
    } finally {
      await holder.end();
    }
    const stops = await routes.rows<{ state: string }>(
      `select state from delivery_stop where order_id = $1 and released_at is null`,
      [a],
    );
    expect(stops).toEqual([]);
  });

  // Break caught: a callback that restores into the run it locked although the parcel was taken off another draft of its rider's since.
  it('tells a callback whose removal moved to another draft while it waited to read again, and takes it at once after', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const first = await released([a]);
    const second = await released([b]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(first.id, [first.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    const version = (await record_(officer, a)).contact_version;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [first.id]);
      const pending = rider.client.post(
        `${API}/orders/${a}/confirmation/attempts`,
        { contact_version: version, ...confirmed },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
      await waitingOnLocks(1);
      // While it waits for the first draft, the parcel goes onto the rider's second draft and is taken off it for the same failed contact.
      const claimed = randomUUID();
      await routes.admin.query(
        `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 2)`,
        [claimed, second.id, a, HUB_A],
      );
      expect((await removal(second.id, [claimed], FAILED_CONTACT)).status).toBe(200);
      await holder.query('commit');
      const told = await pending;
      expect(told.status, told.text).toBe(409);
      expect(problem(told).details?.rule).toBe('callback_changed');
    } finally {
      await holder.end();
    }
    const attempts = await routes.rows<{ n: string }>(
      `select count(*) as n from recipient_contact_attempt where order_id = $1 and performed_by_actor_type = 'RIDER'`,
      [a],
    );
    expect(Number(attempts[0]?.n)).toBe(1);
    const again = await called(rider, a, confirmed);
    expect(again.confirmation_attempts.at(-1)?.restoration).toBe('RESTORED');
    const live = await routes.rows<{ delivery_run_id: string }>(
      `select delivery_run_id from delivery_stop where order_id = $1 and released_at is null`,
      [a],
    );
    expect(live.map((row) => row.delivery_run_id)).toEqual([second.id]);
  });

  // Break caught: a callback whose removal a later cancellation did not withdraw: the run reopened and released again gives the parcel back.
  it('is not given back by a cancellation after the removal, though the run is reopened and released again', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const run = await released([a, b]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect(await visibleTo(rider, a)).toBe(200);
    expect((await act(run.id, 'cancel', { reason_code: 'FIXTURE_CALLBACK_CANCEL' })).status).toBe(
      200,
    );
    expect((await act(run.id, 'reopen', { note: 'The day is not over' })).status).toBe(200);
    await routes.admin.query(
      `update delivery_run set released_for_confirmation_at = now(), released_for_confirmation_by = $2 where id = $1`,
      [run.id, randomUUID()],
    );
    expect(await visibleTo(rider, a)).toBe(404);
  });

  // Break caught: a callback that restores a parcel over a hold laid after its removal, or over a dispute raised since (X27: no reinstatement
  // over an active hold).
  it('restores nothing over a hold or an open dispute, and says so', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const runA = await released([a]);
    const runB = await released([b]);
    for (const [order, run] of [
      [a, runA],
      [b, runB],
    ] as const) {
      await called(rider, order, unreachable('NO_ANSWER'));
      expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    }
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'DAMAGED', 'STAFF', $4, 'FIXTURE-HOLD', $4)`,
      [randomUUID(), a, HUB_A, randomUUID()],
    );
    expect((await called(rider, a, confirmed)).confirmation_attempts.at(-1)?.restoration).toBe(
      'HELD',
    );
    await called(rider, b, unreachable('ORDER_DENIED'));
    expect((await called(rider, b, confirmed)).confirmation_attempts.at(-1)?.restoration).toBe(
      'HELD',
    );
    const live = await routes.rows<{ n: string }>(
      `select count(*) as n from delivery_stop where order_id = any($1) and released_at is null`,
      [[a, b]],
    );
    expect(Number(live[0]?.n)).toBe(0);
  });
});

describe('a rider’s calls on a draft end with its day (M2)', () => {
  // Break caught: yesterday's draft, left because the day-end worker is delayed, still taking the rider's first call.
  it('takes no call of a draft of a day that has passed, and still takes an officer’s', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a], rider, days.past);
    expect(await visibleTo(rider, a)).toBe(404);
    const refused = await call(rider, a, confirmed);
    expect(refused.status, refused.text).toBe(404);
    // An officer's advance call is its own and is not judged by the rider's day.
    expect((await call(officer, a, unreachable('NO_ANSWER'))).status).toBe(201);
  });

  // Break caught: a draft still callable after the hub's end of the day, or a day closed by an end that is not set.
  it('takes no call once the hub’s day has ended, and every call before it, whatever the end is not set', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    expect(await visibleTo(rider, a)).toBe(200);
    await setDayEnd(1, '00:01');
    try {
      expect(await visibleTo(rider, a)).toBe(404);
      const refused = await call(rider, a, unreachable('NO_ANSWER'));
      expect(refused.status, refused.text).toBe(404);
    } finally {
      await setDayEnd(2, '23:59');
    }
    expect(await visibleTo(rider, a)).toBe(200);
    expect((await call(rider, a, unreachable('NO_ANSWER'))).status).toBe(201);
  });

  // Break caught: a draft of a day to come closed to its rider (it is planning work until its day), or closed by the end of today's day.
  it('takes the calls of a draft of a day to come as before, whatever the end of today is', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a], rider, days.day);
    expect(await visibleTo(rider, a)).toBe(200);
    await setDayEnd(3, '00:01');
    try {
      expect(await visibleTo(rider, a)).toBe(200);
      expect((await call(rider, a, unreachable('NO_ANSWER'))).status).toBe(201);
    } finally {
      await setDayEnd(4, '23:59');
    }
  });
});

describe('one visit has one text (M5)', () => {
  // Break caught: two spellings of one address read as one visit by the pool and as two by the call, or a visit that spans two service days.
  it('is the same parcels to the pool, the rider’s draft and the marker of a call, on one service date', async () => {
    const shared = parcel();
    const spaced = { ...shared, address: (shared.address ?? '').toUpperCase().replace(' ', '   ') };
    const later = { ...shared, date: days.day };
    const [a, aToo, tomorrow] = (await orders([shared, spaced, later])) as [string, string, string];
    const run = await released([a, aToo]);
    const claim = await rider.client.post(`${API}/orders/${a}/confirmation/claim`, {});
    expect(claim.status, claim.text).toBe(200);
    expect((claim.json() as { order_ids: string[] }).order_ids.toSorted()).toEqual(
      [a, aToo].toSorted(),
    );
    // An officer sees every order of the hub, so only the visit's own scope keeps tomorrow's parcel of the same recipient out of the marker.
    const byOfficer = await officer.client.post(
      `${API}/orders/${aToo}/confirmation/claim`,
      { takeover: true },
      { origin: OPS },
    );
    expect(byOfficer.status, byOfficer.text).toBe(200);
    expect((byOfficer.json() as { order_ids: string[] }).order_ids.toSorted()).toEqual(
      [a, aToo].toSorted(),
    );
    expect((await record_(officer, tomorrow)).current_caller).toBeNull();
    const own = (await rider.client.get(`${RUNS}/${run.id}`)).json() as {
      stops: { order_id: string; visit_key?: string }[];
    };
    expect(own.stops[0]?.visit_key).toBeDefined();
    expect(own.stops[0]?.visit_key).toBe(own.stops[1]?.visit_key);
  });

  // Break caught: the marker of a rider that was replaced still shown, or still blocking an officer, until it expires.
  it('ends the former rider’s marker when the run takes another rider', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    expect((await rider.client.post(`${API}/orders/${a}/confirmation/claim`, {})).status).toBe(200);
    expect((await record_(officer, a)).current_caller).toMatchObject({ actor_type: 'RIDER' });
    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [run.id, otherRider.id],
    );
    expect((await record_(officer, a)).current_caller).toBeNull();
    const reason = await routes.rows<{ ended_reason: string }>(
      `select ended_reason from recipient_call_claim where order_id = $1`,
      [a],
    );
    expect(reason).toEqual([{ ended_reason: 'REASSIGNED' }]);
    // The new rider claims the parcel at once, and the officer is told of its marker alone.
    expect((await otherRider.client.post(`${API}/orders/${a}/confirmation/claim`, {})).status).toBe(
      200,
    );
  });
});

let plate = 6000;
/** A rider of the hub checked in today with a motorcycle that passed its check: the release of a run asks as much. */
async function readyRider(): Promise<ArrangedRider> {
  const made = await arrangedRider(routes.kit, routes.admin, HUB_A);
  plate += 1;
  const response = await made.client.put(
    `${API}/riders/${made.id}/readiness`,
    {
      service_date: days.today,
      status: 'CHECKED_IN',
      motorcycle_registration: `GW-${String(plate)}-26`,
      motorcycle_serviceable: true,
    },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
  return made;
}

/**
 * A session has 120 requests a minute (settings.md section 7.7), and the describes below ask as fast as the database answers: each starts with sessions of its
 * own, so that what an earlier one asked in the same minute does not count against it.
 */
async function freshSessions(): Promise<void> {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  otherRider = await arrangedRider(routes.kit, routes.admin, HUB_A);
}

describe('the callback belongs to the release and the assignment it was made in (H6, close-out of 15 December 2026)', () => {
  beforeAll(freshSessions);

  // Break caught: a callback revived because the cancellation of an EMPTY draft wrote no stop to show it: the run reopened, given other work and released
  // again hands the first parcel's calls back to its rider (list, detail, marker, call and restoration).
  it('is not given back by a draft cancelled with nothing on it, reopened, given other work and released again', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const ready = await readyRider();
    const run = await released([a], ready);
    await called(ready, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    // The original release and assignment: the callback stands, and the draft now holds nothing.
    expect(await visibleTo(ready, a)).toBe(200);
    const cancelled = await act(run.id, 'cancel', { reason_code: 'FIXTURE_CALLBACK_CANCEL' });
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(
      await routes.rows<{ n: string }>(
        `select count(*) as n from delivery_stop where delivery_run_id = $1 and skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED'`,
        [run.id],
      ),
    ).toEqual([{ n: '0' }]);
    expect((await act(run.id, 'reopen', { note: 'The day is not over' })).status).toBe(200);
    expect((await act(run.id, 'add-stops', { order_ids: [b] })).status).toBe(200);
    const again = await act(run.id, 'release', {});
    expect(again.status, again.text).toBe(200);
    // The new release does not give the first parcel back: nothing is listed, read, marked, called or restored for its rider.
    const listed = await ready.client.get(`${API}/recipient-confirmations?page_size=100`);
    expect(
      (listed.json() as { items: { order_id: string }[] }).items.map((i) => i.order_id),
    ).toEqual([b]);
    expect(await visibleTo(ready, a)).toBe(404);
    expect((await ready.client.post(`${API}/orders/${a}/confirmation/claim`, {})).status).toBe(404);
    expect((await call(ready, a, confirmed)).status).toBe(404);
    expect(
      await routes.rows<{ n: string }>(
        `select count(*) as n from delivery_stop where order_id = $1 and released_at is null`,
        [a],
      ),
    ).toEqual([{ n: '0' }]);
    // The officer's access to it is whole.
    expect((await record_(officer, a)).state).toBe('ATTEMPTED_NO_ANSWER');
    expect((await call(officer, a, unreachable('NOT_REACHABLE'))).status).toBe(201);
  });

  // Break caught: a callback kept by a rider the run left and took again (a new assignment), or taken by the rider the run was given to.
  it('is not given back to a rider the run left and then took again, and is no one else’s', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const [first, second] = [await readyRider(), await readyRider()];
    const run = await released([a, b], first);
    await called(first, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect(await visibleTo(first, a)).toBe(200);
    const give = (to: ArrangedRider) => act(run.id, 'assign-rider', { rider_id: to.id });
    expect((await give(second)).status).toBe(200);
    expect(await visibleTo(first, a)).toBe(404);
    expect(await visibleTo(second, a)).toBe(404);
    expect((await give(first)).status).toBe(200);
    expect(await visibleTo(first, b)).toBe(200);
    expect(await visibleTo(first, a)).toBe(404);
    expect((await call(first, a, confirmed)).status).toBe(404);
  });

  // Break caught: a valid original callback refused because the binding looked at the wrong instants (the control of the two cases above).
  it('is kept for the rider and the release it was made under, and used once', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const ready = await readyRider();
    const run = await released([a, b], ready);
    await called(ready, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect(await visibleTo(ready, a)).toBe(200);
    const back = await called(ready, a, confirmed);
    expect(back.confirmation_attempts.at(-1)?.restoration).toBe('RESTORED');
    const restored = (
      await routes.rows<{ id: string }>(
        `select id from delivery_stop where order_id = $1 and released_at is null`,
        [a],
      )
    )[0]?.id;
    expect((await removal(run.id, [restored ?? ''], OTHER_REMOVAL)).status).toBe(200);
    expect(await visibleTo(ready, a)).toBe(404);
  });
});

describe('a removal for failed contact rests on the last outcome of that day (H6, close-out of 15 December 2026)', () => {
  beforeAll(freshSessions);

  // Break caught: an earlier qualifying miss taken as proof that the parcel is removed solely for failed contact, though the last outcome says the number
  // is incorrect, a third party answered or Melarc could not call; a later miss, which is a fresh failed contact, still qualifying.
  it.each([
    ['an incorrect number', unreachable('NUMBER_INCORRECT'), 409],
    ['a third party who answered', unreachable('THIRD_PARTY_ANSWERED', 'Her sister answered'), 409],
    [
      'a call Melarc could not make',
      unreachable('CONTACT_NOT_POSSIBLE_MELARC', 'The handset failed'),
      409,
    ],
    ['another miss', unreachable('NOT_REACHABLE'), 200],
  ] as const)('after a miss and then %s', async (_name, last, status) => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    await called(rider, a, last);
    const answer = await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT);
    expect(answer.status, answer.text).toBe(status);
    if (status === 409) expect(problem(answer).details?.rule).toBe('no_failed_contact');
  });
});

const claim = (who: Caller, order: string, takeover = false) =>
  who.client.post(
    `${API}/orders/${order}/confirmation/claim`,
    takeover ? { takeover: true } : {},
    isStaff(who) ? { origin: OPS } : {},
  );
const markers = (order: string) =>
  routes.rows<{ claimed_by_actor_type: string; ended_reason: string | null }>(
    `select claimed_by_actor_type, ended_reason from recipient_call_claim where order_id = $1 order by claimed_at, id`,
    [order],
  );
const transfer = async (from: ArrangedRun, stops: readonly string[], to: ArrangedRun) =>
  act(from.id, 'transfer-stops', {
    stop_ids: stops,
    target_run_id: to.id,
    target_etag: (await officer.client.get(`${RUNS}/${to.id}`)).header('etag') ?? '',
  });

describe('a rider’s marker of a call ends with its authority over the parcel (M5, close-out of 15 December 2026)', () => {
  beforeAll(freshSessions);

  // Break caught: the marker of a rider whose parcel moved to another draft (both runs keeping their riders) kept until it expires, shown to the new holder
  // and refusing its claim, or the claims of the parcels the rider still holds ended with it.
  it('ends when the parcel moves to another released draft, and the new holder claims at once', async () => {
    const [p, q] = (await orders([parcel(), parcel()])) as [string, string];
    const from = await released([p, q], rider);
    const to = await released([], otherRider);
    await called(officer, p, confirmed);
    expect((await claim(rider, p)).status).toBe(200);
    expect((await claim(rider, q)).status).toBe(200);
    const history = (await record_(officer, p)).confirmation_attempts.length;
    expect((await record_(officer, p)).current_caller).toMatchObject({ actor_type: 'RIDER' });
    const moved = await transfer(from, [from.stops[0] ?? ''], to);
    expect(moved.status, moved.text).toBe(200);
    expect((await record_(officer, p)).current_caller).toBeNull();
    expect((await record_(otherRider, p)).current_caller).toBeNull();
    expect(await markers(p)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'REASSIGNED' },
    ]);
    expect((await claim(otherRider, p)).status).toBe(200);
    // What the former rider still holds keeps its marker, and no call history was touched.
    expect(await markers(q)).toEqual([{ claimed_by_actor_type: 'RIDER', ended_reason: null }]);
    expect((await record_(officer, p)).confirmation_attempts).toHaveLength(history);
  });

  // Break caught: the marker of a cancelled run's rider kept, blocking an officer's claim until it expires.
  it('ends when the draft is cancelled', async () => {
    const [p] = (await orders([parcel()])) as [string];
    const run = await released([p], rider);
    expect((await claim(rider, p)).status).toBe(200);
    expect((await act(run.id, 'cancel', { reason_code: 'FIXTURE_CALLBACK_CANCEL' })).status).toBe(
      200,
    );
    expect((await record_(officer, p)).current_caller).toBeNull();
    expect(await markers(p)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'REASSIGNED' },
    ]);
    expect((await claim(officer, p)).status).toBe(200);
  });

  // Break caught: a removal for another reason leaving the rider's marker, or an authorised callback losing it at once; the callback's marker kept
  // after the parcel went to another rider's run.
  it('survives a removal for failed contact while the callback stands, ends with a removal for another reason and with the callback', async () => {
    const [p, q] = (await orders([parcel(), parcel()])) as [string, string];
    const from = await released([p, q], rider);
    const other = await released([], otherRider);
    await called(rider, p, unreachable('NO_ANSWER'));
    expect((await claim(rider, p)).status).toBe(200);
    expect((await claim(rider, q)).status).toBe(200);
    // The failed-contact removal keeps the callback and its marker; a removal for any other reason does not.
    expect((await removal(from.id, [from.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect((await removal(from.id, [from.stops[1] ?? ''], OTHER_REMOVAL)).status).toBe(200);
    expect(await markers(p)).toEqual([{ claimed_by_actor_type: 'RIDER', ended_reason: null }]);
    expect(await markers(q)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'REASSIGNED' },
    ]);
    expect((await claim(officer, q)).status).toBe(200);
    // The parcel goes onto another rider's draft (the stop is written as the plan's own act would): the callback is void, so is its marker.
    await routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 1)`,
      [randomUUID(), other.id, p, HUB_A],
    );
    expect((await record_(otherRider, p)).current_caller).toBeNull();
    expect(await markers(p)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'REASSIGNED' },
    ]);
    expect((await claim(otherRider, p)).status).toBe(200);
  });

  // Break caught: a marker taken off every order of a visit when one parcel of it leaves, or kept on the parcel that left.
  it('ends for the parcel of a shared visit that leaves and stays for the one that remains', async () => {
    const shared = parcel();
    const spaced = { ...shared, address: (shared.address ?? '').toUpperCase().replace(' ', '   ') };
    const [a, aToo] = (await orders([shared, spaced])) as [string, string];
    const from = await released([a, aToo], rider);
    const to = await released([], otherRider);
    const marked = await claim(rider, a);
    expect((marked.json() as { order_ids: string[] }).order_ids.toSorted()).toEqual(
      [a, aToo].toSorted(),
    );
    expect((await transfer(from, [from.stops[0] ?? ''], to)).status).toBe(200);
    expect(await markers(a)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'REASSIGNED' },
    ]);
    expect(await markers(aToo)).toEqual([{ claimed_by_actor_type: 'RIDER', ended_reason: null }]);
    expect((await claim(otherRider, a)).status).toBe(200);
  });

  // Break caught: an officer's takeover ended with the rider's authority, or a second rider claiming over it.
  it('leaves an officer’s independent takeover alone', async () => {
    const [p] = (await orders([parcel()])) as [string];
    const from = await released([p], rider);
    const to = await released([], otherRider);
    expect((await claim(rider, p)).status).toBe(200);
    expect((await claim(officer, p, true)).status).toBe(200);
    expect((await transfer(from, [from.stops[0] ?? ''], to)).status).toBe(200);
    expect(await markers(p)).toEqual([
      { claimed_by_actor_type: 'RIDER', ended_reason: 'TAKEN_OVER' },
      { claimed_by_actor_type: 'OPS', ended_reason: null },
    ]);
    const refused = await claim(otherRider, p);
    expect(refused.status, refused.text).toBe(409);
    expect(problem(refused).details?.rule).toBe('claimed');
  });
});

describe('a retried reorder is told the run as its rider reads it now (H7)', () => {
  beforeAll(freshSessions);

  const reorder = (run: string, ids: readonly string[], etag: string, key: string) =>
    rider.client.put(
      `${RUNS}/${run}/my-stops`,
      { ordered_stop_ids: ids },
      { headers: { 'If-Match': etag, 'Idempotency-Key': key } },
    );
  const riderRun = async (run: string): Promise<{ body: RiderRun; etag: string }> => {
    const response = await rider.client.get(`${RUNS}/${run}`);
    expect(response.status, response.text).toBe(200);
    return { body: response.json() as RiderRun, etag: response.header('etag') ?? '' };
  };

  // Break caught: a retry answered with a parcel that has since left the run as it was shown (its card with the recipient's number, its planning card or the
  // private direction written for the rider), or with a run the rider no longer reads; a retry that runs the command again.
  it('does not hand back a parcel that has since moved to another draft, and runs the command once', async () => {
    const facts = [parcel(), parcel(), parcel()];
    const made = await orders(facts);
    const run = await released(made);
    const target = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.today });
    const [first, second, third] = run.stops as [string, string, string];
    const secondPhone = facts[1]?.phone ?? '';
    // A private direction on the second stop, as the officer's note gives it to the rider.
    const direction = 'Blue gate behind the pharmacy, ask for Esi';
    await routes.admin.query(`set session_replication_role = replica`);
    try {
      await routes.admin.query(
        `update delivery_stop set refined_location_note = $2 where id = $1`,
        [second, direction],
      );
    } finally {
      await routes.admin.query(`reset session_replication_role`);
    }
    const key = randomUUID();
    const { etag } = await riderRun(run.id);
    const done = await reorder(run.id, [third, second, first], etag, key);
    expect(done.status, done.text).toBe(200);
    const before = done.json() as RiderRun;
    // The live stop really has its card, the number and the direction: the absence below says something.
    const shown = before.stops.find((stop) => stop.id === second);
    expect(shown?.state).toBe('PENDING');
    expect(shown?.card?.recipient_phone).toBe(secondPhone);
    expect(shown?.refined_location_note).toBe(direction);
    // An unchanged retry is told what the first was told.
    const same = await reorder(run.id, [third, second, first], etag, key);
    expect(same.status, same.text).toBe(200);
    expect((same.json() as RiderRun).stops.map((stop) => [stop.id, stop.state])).toEqual(
      before.stops.map((stop) => [stop.id, stop.state]),
    );
    // The officer moves the second parcel to another draft of the hub: its rider loses the stop.
    const moved = await act(run.id, 'transfer-stops', {
      stop_ids: [second],
      target_run_id: target.id,
      target_etag: (await officer.client.get(`${RUNS}/${target.id}`)).header('etag') ?? '',
    });
    expect(moved.status, moved.text).toBe(200);
    const retry = await reorder(run.id, [third, second, first], etag, key);
    expect(retry.status, retry.text).toBe(200);
    const told = retry.json() as RiderRun;
    const now = await riderRun(run.id);
    // The replayed answer and the run as the rider reads it now show the stop that left as history alone: its place, its state and why it left, with
    // neither the card, nor the planning card, nor the direction.
    for (const view of [told, now.body]) {
      const left = view.stops.find((stop) => stop.id === second);
      expect(left).toMatchObject({ state: 'SKIPPED', skip_reason_code: 'STOP_REMOVED' });
      expect(left).not.toHaveProperty('card');
      expect(left).not.toHaveProperty('planning');
      expect(left?.refined_location_note ?? null).toBeNull();
      expect(JSON.stringify(view)).not.toContain(secondPhone);
      expect(JSON.stringify(view)).not.toContain(direction);
    }
    expect(told.stops.map((stop) => [stop.id, stop.state])).toEqual(
      now.body.stops.map((stop) => [stop.id, stop.state]),
    );
    expect(retry.header('etag')).toBe(now.etag);
    const events = await routes.rows<{ n: string }>(
      `select count(*) as n from audit_event where event_code = 'dispatch.run.stops_reordered' and object_id = $1`,
      [run.id],
    );
    expect(Number(events[0]?.n)).toBe(1);
  });
});
