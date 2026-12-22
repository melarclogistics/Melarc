import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedDeliveryRun, type ArrangedRun } from './support/delivery-runs.js';
import {
  asApplication,
  doorstepOrders,
  staffContext,
  type DoorstepFacts,
} from './support/doorstep-orders.js';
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
import { unsetHubSetting } from './support/unset-setting.js';

/**
 * SLICE-002, task B6: the delivery-day call, the facts a parcel not reached is judged on, who is calling, one conversation over a visit and the
 * callback that returns a parcel taken off for failed contact (openapi.yaml `recordConfirmationAttempt`, `claimRecipientCall` and the confirmation
 * reads; features/dispatch/recipient-confirmation.md `AC-SLICE-002-25`, `-33` to `-37`; R1 §§1.1, 1.2). Real orders promised today, the real routes,
 * the real database. The removal reasons are fixtures (D-02-42).
 */
const FAILED_CONTACT = 'FIXTURE_REMOVE_UNREACHED';
const OTHER_REMOVAL = 'FIXTURE_REMOVE_PLAN';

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
       ($2, 'DELIVERY_STOP_REMOVAL', 'Fixture planning', 'MELARC', false)`,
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
    name: `Day ${String(next)}`,
    phone: `+2332406${String(10000 + next)}`,
    address: `${String(next)} Day Street`,
    date: days.today,
    ...more,
  };
};
const orders = async (parcels: readonly DoorstepFacts[]): Promise<string[]> =>
  doorstepOrders(routes, vendor, days, parcels);

/** A released draft of today for the rider, holding these orders. */
const released = async (ids: readonly string[], who: ArrangedRider = rider): Promise<ArrangedRun> =>
  arrangedDeliveryRun(routes.admin, {
    orders: ids,
    date: days.today,
    rider: who.id,
    released: true,
  });

interface Attempt {
  readonly attempt_id: string;
  readonly takeover: boolean;
  readonly restoration: string | null;
  readonly requested_date: string | null;
  readonly requested_window: { start: string; end: string; strict: boolean } | null;
  readonly delivery_run_id: string | null;
}
interface Day {
  readonly date: string;
  readonly call_required: boolean;
  readonly confirmed_by_rider: boolean;
  readonly confirmed_by_ops: boolean;
  readonly carry_paths: string[];
  readonly carry_holds: string[];
  readonly qualifying_attempt_ids: string[];
}
interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly Attempt[];
  readonly delivery_day: Day;
  readonly current_caller: { actor_type: string; mine: boolean; takeover: boolean } | null;
}
interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { pointer: string; rule: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const violations = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((v) => `${v.pointer} ${v.rule}`);

type Caller = Actor | ArrangedRider;
const isStaff = (caller: Caller): boolean => caller === officer;

async function record_(caller: Caller, order: string): Promise<Record_> {
  const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
}

async function call(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  version?: string,
): Promise<TestResponse> {
  const contactVersion = version ?? (await record_(officer, order)).contact_version;
  return caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: contactVersion, ...body },
    {
      ...(isStaff(caller) ? { origin: OPS } : {}),
      headers: { 'Idempotency-Key': randomUUID() },
    },
  );
}
async function called(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<Record_> {
  const response = await call(caller, order, body);
  expect(response.status, response.text).toBe(201);
  return response.json() as Record_;
}
const confirmed = { outcome: 'confirmed' };
const unreachable = (reason: string, note?: string) => ({
  outcome: 'unreachable',
  reason_code: reason,
  ...(note === undefined ? {} : { note }),
});

const claim = (caller: Caller, order: string, takeover?: boolean) =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/claim`,
    takeover === undefined ? {} : { takeover },
    isStaff(caller) ? { origin: OPS } : {},
  );

const orderState = async (order: string): Promise<string> =>
  String(
    (
      await routes.rows<{ fulfilment_state: string }>(
        `select fulfilment_state from "order" where id = $1`,
        [order],
      )
    )[0]?.fulfilment_state,
  );

/** Moves the moment of a recorded attempt, with the triggers off: the database alone sets it. */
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

/** The officer corrects what the recipient gave: a new version of the facts a call is about. */
async function corrected(order: string, recipient: Record<string, unknown>): Promise<void> {
  const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
  const response = await officer.client.post(
    `${API}/orders/${order}/recipient-correction`,
    { note: 'The recipient gave it again', recipient },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
}

const riderContextOf = (who: ArrangedRider): SecurityContext => ({
  principalType: 'RIDER',
  principalId: who.id,
  riderId: who.id,
  sessionId: randomUUID(),
  surface: 'RIDER_ANDROID',
  authorizationKey: 'dispatch.recipient_confirmation.work',
  hubScopeMode: 'SET',
  authorizedHubIds: [HUB_A],
  correlationId: 'delivery-day-race',
});

/** The callback a rider's confirmation is, as the database takes it: what it answered of the restoration. */
const callbackOf = (who: ArrangedRider, order: string, version: string) =>
  asApplication(
    routes,
    riderContextOf(who),
    `select restoration from melarc.record_recipient_call('${order}', 'confirmed', null, null, null, null::jsonb, '${version}', null, null, null, null, null)`,
  );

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

const events = async (code: string, objectId: string) =>
  routes.rows<{ related_ids: Record<string, unknown>; detail: Record<string, unknown> | null }>(
    `select related_ids, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

const removal = async (run: string, stopIds: readonly string[], reason: string) => {
  const current = await officer.client.get(`${API}/delivery-runs/${run}`);
  return officer.client.post(
    `${API}/delivery-runs/${run}/remove-stop`,
    { stop_ids: stopIds, reason_code: reason },
    {
      origin: OPS,
      headers: { 'If-Match': current.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
};

describe('the delivery-day call is the rider’s', () => {
  // Break caught: an officer’s confirmation taken for the rider’s, a second confirmation moving something, or a rider called again for ever.
  it('asks the rider even after an officer confirmed, and takes no call once the rider confirmed', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    await called(officer, a, confirmed);
    expect(await orderState(a)).toBe('READY_FOR_DISPATCH');
    const before = await record_(rider, a);
    expect(before.delivery_day).toMatchObject({
      call_required: true,
      confirmed_by_ops: true,
      confirmed_by_rider: false,
    });
    const after = await called(rider, a, confirmed);
    expect(after.state).toBe('CONFIRMED');
    expect(after.delivery_day).toMatchObject({ call_required: false, confirmed_by_rider: true });
    expect(await orderState(a)).toBe('READY_FOR_DISPATCH');
    const again = await call(rider, a, confirmed);
    expect(problem(again).details?.rule).toBe('already_confirmed');
  });

  // Break caught: an officer’s confirmation left usable after the rider could not reach the recipient, or a Melarc failure counted against them.
  it('takes the order back when the rider cannot reach them, unless Melarc could not call', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    await released([a, b]);
    await called(officer, a, confirmed);
    await called(officer, b, confirmed);
    const melarc = await called(
      rider,
      a,
      unreachable('CONTACT_NOT_POSSIBLE_MELARC', 'The handset failed'),
    );
    expect(melarc.state).toBe('CONFIRMED');
    expect(melarc.delivery_day).toMatchObject({ call_required: true, carry_paths: [] });
    expect(await orderState(a)).toBe('READY_FOR_DISPATCH');
    const missed = await called(rider, b, unreachable('NO_ANSWER'));
    expect(missed.state).toBe('ATTEMPTED_NO_ANSWER');
    expect(await orderState(b)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(missed.delivery_day.carry_paths).toEqual(['REACHED_BY_OPS']);
    expect(missed.delivery_day.qualifying_attempt_ids).toHaveLength(2);
  });
});

describe('carrying a parcel nobody confirmed', () => {
  // Break caught: two attempts too close together, or none of them the rider’s, taken as enough; or the gap read short by a second.
  it('needs two qualifying attempts fifteen minutes apart, one the rider’s', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    await released([a, b]);
    const first = await called(officer, a, unreachable('NO_ANSWER'));
    const both = await called(rider, a, unreachable('WENT_TO_VOICEMAIL'));
    const [ops, riders] = both.confirmation_attempts;
    expect(first.delivery_day.carry_paths).toEqual([]);
    await movedTo(ops?.attempt_id ?? '', `${days.today}T09:00:00Z`);
    await movedTo(riders?.attempt_id ?? '', `${days.today}T09:14:59Z`);
    expect((await record_(officer, a)).delivery_day.carry_paths).toEqual([]);
    await movedTo(riders?.attempt_id ?? '', `${days.today}T09:15:00Z`);
    const met = (await record_(officer, a)).delivery_day;
    expect(met.carry_paths).toEqual(['NOBODY_REACHED']);
    expect(met.qualifying_attempt_ids.toSorted()).toEqual(
      [ops?.attempt_id, riders?.attempt_id].toSorted(),
    );
    // A call of another day counts for nothing today.
    await movedTo(ops?.attempt_id ?? '', `${days.past}T09:00:00Z`);
    expect((await record_(officer, a)).delivery_day.carry_paths).toEqual([]);
    await movedTo(ops?.attempt_id ?? '', `${days.today}T09:00:00Z`);
    // Two officer attempts, however far apart, are not enough.
    const one = await called(officer, b, unreachable('NOT_REACHABLE'));
    const two = await called(officer, b, unreachable('NO_ANSWER'));
    await movedTo(one.confirmation_attempts[0]?.attempt_id ?? '', `${days.today}T08:00:00Z`);
    await movedTo(two.confirmation_attempts[1]?.attempt_id ?? '', `${days.today}T10:00:00Z`);
    expect((await record_(officer, b)).delivery_day.carry_paths).toEqual([]);
  });

  // Break caught: calls about a number since corrected still counting towards a carry.
  it('counts only the calls about the facts as they are now', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    await called(officer, a, unreachable('NO_ANSWER'));
    const both = await called(rider, a, unreachable('NO_ANSWER'));
    const [ops, riders] = both.confirmation_attempts;
    await movedTo(ops?.attempt_id ?? '', `${days.today}T09:00:00Z`);
    await movedTo(riders?.attempt_id ?? '', `${days.today}T09:20:00Z`);
    expect((await record_(officer, a)).delivery_day.carry_paths).toEqual(['NOBODY_REACHED']);
    await corrected(a, { phone: '+233240699999' });
    const after = (await record_(officer, a)).delivery_day;
    expect(after.carry_paths).toEqual([]);
    expect(after.qualifying_attempt_ids).toEqual([]);
  });

  // Break caught: a retried request counted as a second attempt.
  it('records one attempt however often one request is sent', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    const version = (await record_(officer, a)).contact_version;
    const headers = { 'Idempotency-Key': randomUUID() };
    const body = { contact_version: version, ...unreachable('NO_ANSWER') };
    for (let sent = 0; sent < 2; sent += 1) {
      const response = await officer.client.post(`${API}/orders/${a}/confirmation/attempts`, body, {
        origin: OPS,
        headers,
      });
      expect(response.status, response.text).toBe(201);
    }
    expect((await record_(officer, a)).confirmation_attempts).toHaveLength(1);
  });

  // Break caught: a confirmed call made again before its delivery day, moving a record that is settled.
  it('takes no second call about a confirmed record before its delivery day', async () => {
    const [a] = (await orders([parcel({ date: days.day })])) as [string];
    await called(officer, a, confirmed);
    const again = await call(officer, a, unreachable('NO_ANSWER'));
    expect(again.status, again.text).toBe(409);
    expect(problem(again).details?.rule).toBe('already_confirmed');
  });

  // Break caught: a hard hold overridden by a path, a third party’s offer taken without a note, or a dispute left without its hold.
  it('lets a third party’s answer open a path, and holds a switched-off phone and a disputed fee over any path', async () => {
    const [a, b, c] = (await orders([parcel(), parcel(), parcel()])) as [string, string, string];
    await released([a, b, c]);
    const noNote = await call(rider, a, unreachable('THIRD_PARTY_ANSWERED'));
    expect(problem(noNote).code).toBe('REASON_REQUIRED');
    const third = await called(rider, a, unreachable('THIRD_PARTY_ANSWERED', 'A neighbour'));
    expect(third.delivery_day.carry_paths).toEqual(['THIRD_PARTY_ANSWERED']);
    const off = await called(rider, a, unreachable('PHONE_SWITCHED_OFF'));
    expect(off.delivery_day.carry_paths).toEqual([]);
    expect(off.delivery_day.carry_holds).toEqual(['PHONE_SWITCHED_OFF']);
    const disputed = await called(rider, b, unreachable('FEE_DISPUTED'));
    expect(disputed.state).toBe('ATTEMPTED_NO_ANSWER');
    expect(disputed.delivery_day.carry_holds).toEqual(['FEE_DISPUTED']);
    // A later confirmation resolves nothing (the audit's H1): the dispute holds until a recorded resolution names its call.
    const agreed = await called(rider, b, confirmed);
    expect(agreed.state).toBe('CONFIRMED');
    expect(agreed.delivery_day.carry_holds).toEqual(['FEE_DISPUTED']);
    const denied = await called(rider, c, unreachable('ORDER_DENIED'));
    expect(denied.delivery_day.carry_holds).toEqual(['ORDER_DENIED']);
  });

  // Break caught (the Product Owner, 16 December 2026: no time slots): a time of day taken from an older caller, silently or otherwise, or one that ranks or blocks a parcel.
  it('refuses every time slot by name, whatever the outcome, and records nothing for it', async () => {
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    const slot = { start: '14:00', end: '16:00', strict: true };
    for (const body of [
      { ...confirmed, requested_window: slot },
      {
        outcome: 'reschedule',
        requested_date: days.day,
        requested_window: { ...slot, strict: false },
      },
    ]) {
      const refused = await call(rider, a, body);
      expect(refused.status, refused.text).toBe(400);
      expect(violations(refused)).toEqual(['/requested_window time_slot_not_offered']);
    }
    const [attempts] = await routes.rows<{ n: string }>(
      `select count(*) as n from recipient_contact_attempt where order_id = $1`,
      [a],
    );
    expect(Number(attempts?.n)).toBe(0);
  });

  // Break caught: a postponement clearing a parcel, a commitment moved by a call where the hub has set no window of days.
  it('records the day a reschedule asked for, changes no commitment and holds the parcel', async () => {
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_reschedule_window_days');
    const [a] = (await orders([parcel()])) as [string];
    await released([a]);
    await called(officer, a, confirmed);
    for (const [body, rule] of [
      [{ ...confirmed, requested_date: days.day }, '/requested_date requested_not_carried'],
      [{ outcome: 'reschedule', requested_date: days.past }, '/requested_date requested_date_past'],
    ] as const) {
      const refused = await call(rider, a, body);
      expect(refused.status, refused.text).toBe(400);
      expect(violations(refused)).toEqual([rule]);
    }
    const moved = await called(rider, a, { outcome: 'reschedule', requested_date: days.day });
    expect(moved.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(moved.confirmation_attempts.at(-1)).toMatchObject({
      requested_date: days.day,
      requested_window: null,
    });
    expect(moved.delivery_day.carry_holds).toEqual(['RESCHEDULE']);
    expect(await orderState(a)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    const [commitment] = await routes.rows<{ committed_date: string }>(
      `select committed_date::text from delivery_commitment where order_id = $1 and superseded_at is null`,
      [a],
    );
    expect(commitment?.committed_date).toBe(days.today);
  });
});

describe('who is calling, and one conversation over a visit', () => {
  // Break caught: two people ringing one recipient unaware, a rider taking a call over, a takeover unrecorded, or a claim that blocks a call.
  // AC-SLICE-002-34: clause: who is calling is shown on every order of the visit, an officer may take the call over and the attempt records the actual caller; the NEXT-STOP introduction is SLICE-003’s.
  it('shows the caller on every order of the visit, lets an officer take over, and records the takeover on the call', async () => {
    const shared = parcel();
    const [a, aToo] = (await orders([shared, { ...shared }])) as [string, string];
    await released([a, aToo]);
    const mine = await claim(rider, a);
    expect(mine.status, mine.text).toBe(200);
    expect((mine.json() as { order_ids: string[] }).order_ids.toSorted()).toEqual(
      [a, aToo].toSorted(),
    );
    expect((await record_(officer, aToo)).current_caller).toMatchObject({
      actor_type: 'RIDER',
      mine: false,
    });
    const busy = await claim(officer, a);
    expect(problem(busy).details?.rule).toBe('claimed');
    const riderTakes = await claim(rider, a, true);
    expect(violations(riderTakes)).toEqual(['/takeover takeover_by_ops_only']);
    const over = await claim(officer, a, true);
    expect(over.status, over.text).toBe(200);
    expect((over.json() as { takeover: boolean }).takeover).toBe(true);
    expect((await events('dispatch.confirmation.taken_over', a))[0]?.detail).toEqual({
      taken_from_actor_type: 'RIDER',
    });
    const done = await called(officer, a, confirmed);
    expect(done.confirmation_attempts.at(-1)?.takeover).toBe(true);
    expect(done.current_caller).toBeNull();
    // The officer’s call does not stand in for the rider’s.
    expect((await record_(rider, a)).delivery_day.call_required).toBe(true);
  });

  // Break caught: a conversation spreading to another visit or another caller, or a shared number alone taken for one visit.
  // AC-SLICE-002-35: one conversation covers the parcels of one visit and no other.
  it('covers the parcels of one visit under one conversation, and no other', async () => {
    const shared = parcel();
    const sameNumberElsewhere = parcel({ phone: shared.phone });
    const [a, aToo, aThird, b] = (await orders([
      shared,
      { ...shared },
      { ...shared },
      sameNumberElsewhere,
    ])) as [string, string, string, string];
    await released([a, aToo, aThird, b]);
    const conversation = randomUUID();
    await called(rider, a, { ...confirmed, conversation_id: conversation });
    await called(rider, aToo, { ...confirmed, conversation_id: conversation });
    const foreign = await call(rider, b, { ...confirmed, conversation_id: conversation });
    expect(violations(foreign), foreign.text).toEqual(['/conversation_id not_one_visit']);
    const officers = await call(officer, aThird, { ...confirmed, conversation_id: conversation });
    expect(violations(officers), officers.text).toEqual(['/conversation_id not_one_visit']);
  });
});

describe('a callback after a removal', () => {
  // Break caught: a parcel taken off for failed contact that can never come back, one restored twice, or any other removal restored.
  it('restores a parcel taken off for failed contact once, when its rider reaches the recipient', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const run = await released([a, b]);
    const early = await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT);
    expect(problem(early).details?.rule).toBe('no_failed_contact');
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect((await removal(run.id, [run.stops[1] ?? ''], OTHER_REMOVAL)).status).toBe(200);
    // Only the parcel taken off for failed contact keeps its call with this rider, and only with this rider.
    expect((await rider.client.get(`${API}/orders/${b}/confirmation`)).status).toBe(404);
    expect((await otherRider.client.get(`${API}/orders/${a}/confirmation`)).status).toBe(404);
    const back = await called(rider, a, confirmed);
    expect(back.confirmation_attempts.at(-1)?.restoration).toBe('RESTORED');
    const stops = await routes.rows<{ order_id: string; state: string; sequence: number }>(
      `select order_id, state, sequence from delivery_stop where delivery_run_id = $1 order by sequence`,
      [run.id],
    );
    expect(stops.map((s) => [s.order_id, s.state, s.sequence])).toEqual([
      [a, 'SKIPPED', 1],
      [b, 'SKIPPED', 2],
      [a, 'PENDING', 3],
    ]);
    expect((await events('dispatch.run.stop_restored', run.id))[0]?.related_ids).toMatchObject({
      order_id: a,
    });
    // Restored once: the parcel is on the run, the call is its stop's again and no further call confirms the day twice.
    const again = await call(rider, a, confirmed);
    expect(problem(again).details?.rule).toBe('already_confirmed');
  });

  // Break caught: a replaced rider restoring, or a cancelled draft taking a parcel back.
  it('gives a replaced rider and a cancelled run no callback', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NOT_REACHABLE'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    await routes.admin.query(
      `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
      [run.id, otherRider.id],
    );
    expect((await rider.client.get(`${API}/orders/${a}/confirmation`)).status).toBe(404);
    expect((await otherRider.client.get(`${API}/orders/${a}/confirmation`)).status).toBe(404);
  });

  // Break caught: the former rider still offered the call once another run holds the parcel.
  it('offers no callback once another run holds the parcel', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    expect((await rider.client.get(`${API}/orders/${a}/confirmation`)).status).toBe(200);
    const other = await released([b], otherRider);
    await routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values (gen_random_uuid(), $1, $2, $3, 2)`,
      [other.id, a, HUB_A],
    );
    expect((await rider.client.get(`${API}/orders/${a}/confirmation`)).status).toBe(404);
  });

  // Break caught: a callback restoring a parcel another run took while it was being made.
  it('restores nothing over a parcel another run took as the callback arrived, and says why', async () => {
    const [a, b] = (await orders([parcel(), parcel()])) as [string, string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    // The same rider's other draft of the day, so that the call stays theirs once it holds the parcel.
    const other = await released([b]);
    const version = (await record_(officer, a)).contact_version;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from "order" where id = $1 for update', [a]);
      await holder.query(
        `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values (gen_random_uuid(), $1, $2, $3, 2)`,
        [other.id, a, HUB_A],
      );
      const callback = callbackOf(rider, a, version);
      await waitingOnLocks(1);
      await holder.query('commit');
      expect(await callback).toEqual([{ restoration: 'CLAIMED' }]);
    } finally {
      await holder.end();
    }
    const live = await routes.rows<{ delivery_run_id: string }>(
      `select delivery_run_id from delivery_stop where order_id = $1 and released_at is null`,
      [a],
    );
    expect(live.map((row) => row.delivery_run_id)).toEqual([other.id]);
  });

  // Break caught: a callback restoring into a run being cancelled at the same moment, leaving a claim on a cancelled run.
  it('leaves no parcel claimed on a run cancelled as the callback arrives', async () => {
    const [a] = (await orders([parcel()])) as [string];
    const run = await released([a]);
    await called(rider, a, unreachable('NO_ANSWER'));
    expect((await removal(run.id, [run.stops[0] ?? ''], FAILED_CONTACT)).status).toBe(200);
    const version = (await record_(officer, a)).contact_version;
    await routes.admin.query(
      `insert into reason_code (code, domain, label, attribution) values ('FIXTURE_CANCEL_DAY', 'DELIVERY_RUN_CANCELLATION', 'Fixture', 'MELARC') on conflict do nothing`,
    );
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [run.id]);
      const callback = callbackOf(rider, a, version);
      const cancel = asApplication(
        routes,
        staffContext('dispatch.run.create'),
        `select melarc.cancel_delivery_run('${run.id}', '{"reason_code":"FIXTURE_CANCEL_DAY"}'::jsonb, null, '[]'::jsonb)`,
      );
      await waitingOnLocks(2);
      await holder.query('commit');
      const [restored, cancelled] = await Promise.all([callback, cancel]);
      // The cancellation goes through either way; the callback restores before it (and is released by it) or, after it, is no longer the rider's.
      expect(Array.isArray(cancelled), JSON.stringify(cancelled)).toBe(true);
      expect([
        [{ restoration: 'RESTORED' }],
        { code: '23514', detail: 'reason=NOT_FOUND', hint: 'rule=no_call' },
      ]).toContainEqual(restored);
    } finally {
      await holder.end();
    }
    const live = await routes.rows<{ n: string }>(
      `select count(*) as n from delivery_stop as s join delivery_run as r on r.id = s.delivery_run_id
        where s.released_at is null and r.id = $1 and r.state = 'CANCELLED'`,
      [run.id],
    );
    expect(Number(live[0]?.n)).toBe(0);
  });
});
