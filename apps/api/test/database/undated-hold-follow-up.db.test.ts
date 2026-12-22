import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { holdingArea, ruleOf } from './support/holding-area.js';
import { dayEndsAt2359, loadArrangements, type Ready } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, finding A of the independent review of Batch 11: **the follow-up call after a hold in which no arrangement was agreed.** The rider reaches Ama at her office, she leaves at 2 pm and
 * the rider cannot get there in time, so the call form records what happened: a `reschedule` with a note and no day, no place and no receiver (the fifth choice of the form). Ama then rings back: Kofi can
 * receive the parcel at that same office. Nothing was asked of Ops, so there is nothing for Ops to decide, and yet the record (`DETAILS_CORRECTION_REQUIRED`) took no call: `awaits_ops`.
 *
 * What these tests hold, through the real routes over a real PostgreSQL and, for the database's own rule, as the owner of the functions:
 * - **The route that exists is the officer's own call** (`recordConfirmationAttempt`), once the hold names nothing: the callback is recorded on the record, version-checked as every call is, and takes the state
 *   its own result gives exactly as from `AWAITING_ATTEMPT` (a place or a day agreed by the rules that already judge them, a confirmation, a miss, another disagreement). The rider stays refused.
 * - **Nothing else is opened**: a day or a place that waits for Ops, a standing refusal, the senior queue, an unreached recipient who disputes the fee and a parcel held in custody keep what they had; a date
 *   revision, a call about another parcel, an edit that changes nothing of the call's facts and the passing of days never confirm a parcel.
 * - **The database holds it for every writer** (the guard of the confirmation), not only the route.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
/** The officer the holding area's reads and the arrangements use; the acts are made by the officers who answer in turn (`ops`). */
let officer: Actor;
/**
 * Ops Staff members who answer in turn: a session is allowed 120 requests a minute (`rate_limit_authenticated_api`), and this file makes more than that in one, as the call and the reads that
 * follow it each count.
 */
const officers: Actor[] = [];
let turn = 0;
const ops = (): Actor => {
  const next = officers[turn % officers.length];
  turn += 1;
  if (next === undefined) throw new Error('no officer has been arranged');
  return next;
};
let senior: Actor;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;
let loads: ReturnType<typeof loadArrangements>;
/** Parcels on one released draft of a checked-in rider: the rider holds their calls. */
let drafted: Ready;
const draftQueue: string[] = [];
/** Parcels on no run: only an officer calls them. */
const freeQueue: string[] = [];

const [HOME_ZONE, OTHER_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (HOME_ZONE === undefined || OTHER_ZONE === undefined) {
  throw new Error('The seed has two Accra zones');
}

const DRAFTED = 20;
const FREE = 20;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  // The office words place an address in a zone (no alias is seeded: the data is the owner's).
  for (const [alias, zone] of [
    ['office tower', HOME_ZONE],
    ['load street', HOME_ZONE],
    ['harbour depot', OTHER_ZONE],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  for (let each = 0; each < 4; each += 1)
    officers.push(await routes.actor(BUNDLE_IDS.opsStaff, HUB_A));
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  loads = loadArrangements(routes, vendor, days, officer);
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  area = holdingArea({
    routes,
    officer,
    lane: new DeliveryDayEnd({ database: work.service, clock: new SystemClock() }),
  });
  drafted = await loads.releasedRun(Array.from({ length: DRAFTED }, () => loads.parcel()));
  draftQueue.push(...drafted.orders);
  freeQueue.push(
    ...(await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: FREE }, () => loads.parcel()),
    )),
  );
}, 400_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

type Caller = Pick<Actor, 'client'>;
const isStaff = (caller: Caller): boolean => 'identity' in caller;

/** The next parcel on the draft the rider holds, and the next on no run. */
const onDraft = (): string => {
  const order = draftQueue.shift();
  if (order === undefined) throw new Error('the draft has no parcel left for this test');
  return order;
};
const onNoRun = (): string => {
  const order = freeQueue.shift();
  if (order === undefined) throw new Error('no parcel without a run is left for this test');
  return order;
};

interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly held_for_arrangement?: boolean;
  readonly delivery_day: {
    readonly date: string | null;
    readonly call_required: boolean;
    readonly confirmed_by_rider: boolean;
    readonly confirmed_by_ops: boolean;
  };
}
const record = async (order: string, caller: Caller = ops()): Promise<Record_> => {
  const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
};
const call = async (
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  options: { key?: string; version?: string } = {},
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: options.version ?? (await record(order)).contact_version, ...body },
    {
      ...(isStaff(caller) ? { origin: OPS } : {}),
      headers: { 'Idempotency-Key': options.key ?? randomUUID() },
    },
  );

const stateOf = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ state: string }>(`select state from recipient_confirmation where order_id = $1`, [
      order,
    ])
  )[0]?.state;
const fulfilmentOf = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ fulfilment_state: string }>(`select fulfilment_state from "order" where id = $1`, [
      order,
    ])
  )[0]?.fulfilment_state;
const attemptsOf = (order: string) =>
  rows<{
    by: string;
    outcome: string;
    superseded: boolean;
    day: string | null;
    request: string | null;
    reason: string | null;
  }>(
    `select performed_by_actor_type as by, pre_dispatch_outcome as outcome, superseded, requested_date::text as day,
            location_change_request_id as request, reason_snapshot ->> 'reason_code' as reason
       from recipient_contact_attempt where order_id = $1 and checkpoint = 'PRE_DISPATCH' order by performed_at, id`,
    [order],
  );
const agreementsOf = (order: string) =>
  rows<{ agreed_by: string; applied: boolean; same_facts: boolean | null; has_receiver: boolean }>(
    `select agreed_by, applied_at is not null as applied, applied_version_id = base_version_id as same_facts,
            receiver_contact_id is not null as has_receiver
       from recipient_agreement where order_id = $1 order by recorded_at`,
    [order],
  );
const requestsOf = (order: string) =>
  rows<{ decision: string | null }>(
    `select decision from location_change_request where order_id = $1 order by recorded_at`,
    [order],
  );
const commitmentsOf = (order: string) =>
  rows<{ sequence: number; day: string; superseded: boolean; reason: string | null }>(
    `select sequence, committed_date::text as day, superseded_at is not null as superseded, change_reason_code as reason
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );
const orderOf = async (order: string) =>
  (
    await rows<{ address: string; phone: string }>(
      `select o.recipient -> 'location' ->> 'address' as address, o.recipient ->> 'phone' as phone from "order" o where o.id = $1`,
      [order],
    )
  )[0];
const noticesOf = (order: string) =>
  rows<{ kind: string }>(
    `select kind from vendor_contact_notice where order_id = $1 and kind = 'ORDER_CHANGED'`,
    [order],
  );
const stopsOf = (order: string) =>
  rows<{ released: boolean; reason: string | null }>(
    `select released_at is not null as released, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1`,
    [order],
  );
const poolOrders = async (): Promise<string[]> => {
  const response = await ops().client.get(
    `${API}/ready-pool?service_date=${days.today}&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id);
};

/** The views of the confirmation queue a parcel is in (the queue an officer works from): where it stands is part of what the record says. */
const queueViews = async (order: string): Promise<string[]> => {
  const found: string[] = [];
  for (const view of ['NEEDS_OPS', 'ON_HOLD', 'RIDER_CALLS']) {
    const response = await ops().client.get(
      `${API}/recipient-confirmations?view=${view}&page_size=100`,
    );
    expect(response.status, response.text).toBe(200);
    const items = (response.json() as { items: { order_id: string }[] }).items;
    if (items.some((item) => item.order_id === order)) found.push(view);
  }
  return found;
};
/** What would refuse the approval of the draft for this parcel, as the run's own read tells it (read without writing). */
const blockersOf = async (order: string): Promise<string[]> => {
  const response = await ops().client.get(`${API}/delivery-runs/${drafted.run.id}`);
  expect(response.status, response.text).toBe(200);
  const blockers =
    (response.json() as { blockers?: { order_id: string | null; rule: string }[] }).blockers ?? [];
  return blockers.filter((each) => each.order_id === order).map((each) => each.rule);
};

/** A calendar day after another that is not a Sunday (the hub works Monday to Saturday). */
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

const OFFICE = { address: 'Office Tower, fourth floor' };
/** The fifth choice of the call form: the recipient was reached and nothing was agreed (no day, no place, no receiver). */
const NO_ARRANGEMENT = {
  outcome: 'reschedule',
  note: 'Leaves work at 2 pm and the rider cannot reach the office in time. Nothing agreed.',
} as const;
/** Ama rings back and says what she can do. */
const CALLED_BACK = 'Ama rang the office back';

/** A parcel on which the recipient was reached and no arrangement was agreed, by the rider that holds it or by an officer. */
async function heldWithNothingAgreed(order: string, caller: Caller = drafted.rider): Promise<void> {
  const made = await call(caller, order, NO_ARRANGEMENT);
  expect(made.status, made.text).toBe(201);
  expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
  expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
}

/** A request for a place nobody has answered, as a Vendor's or a door's would be: written by no call. A fixture, with the triggers off. */
async function aRequestNoCallMade(order: string): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by)
       values ($1, $2, $3, '{"address":"Original road"}'::jsonb, '{"address":"Elsewhere road"}'::jsonb, 'VENDOR', 'OPS', $4)`,
      [randomUUID(), order, HUB_A, officer.identity.id],
    );
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

describe('Ama rings back after a call in which nothing was agreed (finding A)', () => {
  // Break caught: no ordinary way to record that Kofi can receive it at the same office: the officer's call refused `awaits_ops` though nothing waits for Ops, and the parcel left to the senior queue or the 14-day clock.
  it('records at the officer’s call that the parcel will be received at the same office the same day: confirmed by this one call, once', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const held = await record(order);
    expect(held.state).toBe('DETAILS_CORRECTION_REQUIRED');

    const answer = await call(ops(), order, {
      outcome: 'confirmed',
      note: CALLED_BACK,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);

    const after = await record(order);
    expect(after.state).toBe('CONFIRMED');
    expect(after.contact_version).toBe(held.contact_version);
    expect(after.held_for_arrangement).toBeUndefined();
    expect(await fulfilmentOf(order)).toBe('READY_FOR_DISPATCH');
    // One call more, the officer's; one agreement, applied to the facts it was about; no request, no second call asked for.
    expect((await attemptsOf(order)).map((attempt) => [attempt.by, attempt.outcome])).toEqual([
      ['RIDER', 'reschedule'],
      ['OPS', 'confirmed'],
    ]);
    expect(await agreementsOf(order)).toEqual([
      { agreed_by: 'RECIPIENT', applied: true, same_facts: true, has_receiver: false },
    ]);
    expect(await requestsOf(order)).toEqual([]);
    expect(await area.listed(order)).toBeUndefined();
    // An officer's call never stands for the rider's own call of the delivery day.
    expect(after.delivery_day).toMatchObject({
      call_required: true,
      confirmed_by_rider: false,
      confirmed_by_ops: true,
    });
    const riders = await drafted.rider.client.get(`${API}/recipient-confirmations`);
    expect(
      (riders.json() as { items: { order_id: string; state: string }[] }).items.filter(
        (item) => item.order_id === order,
      ),
    ).toEqual([expect.objectContaining({ state: 'CONFIRMED' })]);
  });

  // Break caught: the substitute's name lost, the official number replaced by the receiver's, or a second call asked for.
  it('records Kofi as the one who receives it: the receiver kept as the recipient’s own word, the official number unchanged', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const phone = (await orderOf(order))?.phone;
    const answer = await call(ops(), order, {
      outcome: 'confirmed',
      note: CALLED_BACK,
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Kofi Owusu', phone: '024 555 0177' },
      },
    });
    expect(answer.status, answer.text).toBe(201);
    expect((await orderOf(order))?.phone).toBe(phone);
    expect(
      await rows(
        `select 1 from order_contact c join recipient_agreement g on g.receiver_contact_id = c.id
          where c.order_id = $1 and c.purpose = 'DESIGNATED_RECEIVER' and c.source = 'RECIPIENT' and c.phone_e164 = '+233245550177'`,
        [order],
      ),
    ).toHaveLength(1);
    expect(await agreementsOf(order)).toEqual([
      { agreed_by: 'RECIPIENT', applied: true, same_facts: true, has_receiver: true },
    ]);
    expect(await stateOf(order)).toBe('CONFIRMED');
    expect(await fulfilmentOf(order)).toBe('READY_FOR_DISPATCH');
    expect(await attemptsOf(order)).toHaveLength(2);
  });

  // Break caught: a place Ama agrees to on the callback treated as one for Ops to decide, or applied without its rules.
  it('records a new place in the same zone at the same price as agreed: applied by rule and confirmed by this call', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const before = await record(order);
    const answer = await call(ops(), order, {
      outcome: 'address_correction',
      corrected_address: OFFICE,
      note: CALLED_BACK,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('CONFIRMED');
    expect(after.contact_version).not.toBe(before.contact_version);
    expect(after.held_for_arrangement).toBeUndefined();
    expect((await orderOf(order))?.address).toBe(OFFICE.address);
    expect(await fulfilmentOf(order)).toBe('READY_FOR_DISPATCH');
    expect(await requestsOf(order)).toEqual([{ decision: 'APPLIED_BY_RULE' }]);
    expect(await attemptsOf(order)).toHaveLength(2);
    expect(await noticesOf(order)).toHaveLength(1);
  });

  // Break caught: a place that moves the zone or the price applied without the checker, or a hold left open beside the request.
  it('records a place Ops must decide as asked, not agreed: held with its request, and the hold no longer names nothing', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const answer = await call(ops(), order, {
      outcome: 'address_correction',
      corrected_address: { address: 'Harbour Depot, gate two' },
      note: CALLED_BACK,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(after.held_for_arrangement).toBeUndefined();
    expect((await orderOf(order))?.address).not.toContain('Harbour');
    expect(await requestsOf(order)).toEqual([{ decision: null }]);
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');

    const again = await call(ops(), order, { outcome: 'confirmed' });
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('awaits_ops');
    expect(await attemptsOf(order)).toHaveLength(2);
  });

  // Break caught: a later day agreed on the callback confirmed by today's call, left on today's draft, or its own call of that day not asked.
  it('records a later service day the rule accepts: a new promise, the parcel taken off today’s draft, and that day’s own call still to be made', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const tomorrow = operatingAfter(days.today, 1);
    const answer = await call(ops(), order, {
      outcome: 'reschedule',
      requested_date: tomorrow,
      note: CALLED_BACK,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('AWAITING_ATTEMPT');
    expect(after.held_for_arrangement).toBeUndefined();
    expect(after.delivery_day).toMatchObject({
      date: tomorrow,
      confirmed_by_rider: false,
      confirmed_by_ops: false,
    });
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await commitmentsOf(order)).toEqual([
      { sequence: 1, day: days.today, superseded: true, reason: null },
      { sequence: 2, day: tomorrow, superseded: false, reason: 'CUSTOMER_DEFERRED' },
    ]);
    expect(await stopsOf(order)).toEqual([{ released: true, reason: 'RESCHEDULED' }]);
    // The agreement of a day that moves is never applied: that day needs its own confirmation.
    expect(await agreementsOf(order)).toEqual([
      { agreed_by: 'RECIPIENT', applied: false, same_facts: null, has_receiver: false },
    ]);
  });

  // Break caught: a day beyond the window agreed by an officer's call, applied without the Vendor's agreement and the senior extension.
  it('records a later day the rule does not accept as asked: held for Ops with a day, and no further call is taken', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const far = operatingAfter(days.today, 20);
    const answer = await call(ops(), order, {
      outcome: 'reschedule',
      requested_date: far,
      note: CALLED_BACK,
    });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(after.held_for_arrangement).toBeUndefined();
    expect(await commitmentsOf(order)).toHaveLength(1);
    expect((await attemptsOf(order)).at(-1)).toMatchObject({ outcome: 'reschedule', day: far });
    const again = await call(ops(), order, { outcome: 'confirmed' });
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('awaits_ops');
  });
});

describe('the recipient still agrees nothing', () => {
  // Break caught: a second disagreement confirming the parcel, moving its day, or counted as a miss.
  it('leaves it held when the callback again names no day, no place and no receiver, with one more call recorded and nothing else moved', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const before = await record(order);
    const answer = await call(ops(), order, {
      outcome: 'reschedule',
      note: 'Rang back: still cannot say when she can be at the office',
    });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(after.held_for_arrangement).toBe(true);
    expect(after.contact_version).toBe(before.contact_version);
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await attemptsOf(order)).map((attempt) => [attempt.by, attempt.superseded])).toEqual([
      ['RIDER', false],
      ['OPS', false],
    ]);
    expect(await commitmentsOf(order)).toHaveLength(1);
    expect(await requestsOf(order)).toEqual([]);
    expect(await agreementsOf(order)).toEqual([]);
    // Still the one hold, and still the parcel the holding area lists for an officer to arrange.
    expect(await area.listed(order)).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
    });
  });

  // Break caught: a callback that reaches nobody confirming the parcel, counted as the recipient's refusal, or ending the hold it follows (Batch 13, A1: it was taken "as from any call" until then, and the
  // arrangement became a routine missed call that the rider owned).
  it('records a callback that reaches nobody as the missed call it was, leaves the hold as it was, and moves nothing else', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const answer = await call(ops(), order, { outcome: 'unreachable', reason_code: 'NO_ANSWER' });
    expect(answer.status, answer.text).toBe(201);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await record(order)).held_for_arrangement).toBe(true);
    expect(await commitmentsOf(order)).toHaveLength(1);
    expect(await requestsOf(order)).toEqual([]);
    expect(await agreementsOf(order)).toEqual([]);
    expect((await attemptsOf(order)).at(-1)).toMatchObject({
      outcome: 'unreachable',
      reason: 'NO_ANSWER',
    });
  });
});

describe('Ops follows up and nobody answers (Batch 13, A1)', () => {
  // Break caught: a follow-up that rings and is not answered turning the hold that names nothing into a routine missed call that the rider owns and the clock resets, so that the recipient's own word
  // (she cannot say when) is gone from the queue, the held list and the record, and only the first call's note remembers it.
  it('keeps the hold, its age, its reason, its owner and its next step through two follow-ups that reach nobody, and tells the latest call apart from the reason', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const stood = {
      list: await area.listed(order),
      views: await queueViews(order),
      blockers: await blockersOf(order),
    };
    expect(stood.list).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
    });

    // Two genuine calls, one of them retried after a lost answer: each is recorded once.
    const key = randomUUID();
    const version = (await record(order)).contact_version;
    const caller = ops();
    const missed = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;
    const first = await call(caller, order, missed, { key, version });
    expect(first.status, first.text).toBe(201);
    const retried = await call(caller, order, missed, { key, version });
    expect(retried.status, retried.text).toBe(201);
    expect(retried.text).toBe(first.text);
    const second = await call(ops(), order, {
      outcome: 'unreachable',
      reason_code: 'NOT_REACHABLE',
    });
    expect(second.status, second.text).toBe(201);
    expect((await attemptsOf(order)).map((a) => [a.by, a.outcome, a.reason, a.superseded])).toEqual(
      [
        ['RIDER', 'reschedule', null, false],
        ['OPS', 'unreachable', 'NO_ANSWER', false],
        ['OPS', 'unreachable', 'NOT_REACHABLE', false],
      ],
    );

    // The hold is what it was: the record says so, the held list says so with the same age, owner and next step, and the latest call is a line of its own.
    const after = await record(order);
    expect(after.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(after.held_for_arrangement).toBe(true);
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    const listed = await area.listed(order);
    expect(listed).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
      held_since: stood.list?.held_since,
      age_days: 0,
    });
    expect(
      (listed as unknown as { last_reason: string | null }).last_reason,
      'the latest call is told apart from the reason the parcel is held',
    ).toBe('NOT_REACHABLE');
    // The queue, the approval and the pool say what they said before the calls, and nothing was agreed, decided, asked for or applied.
    expect(await queueViews(order)).toEqual(stood.views);
    expect(await blockersOf(order)).toEqual(stood.blockers);
    expect(await poolOrders()).not.toContain(order);
    expect(await commitmentsOf(order)).toHaveLength(1);
    expect(await requestsOf(order)).toEqual([]);
    expect(await agreementsOf(order)).toEqual([]);
    // The rider stays refused: this is still Ops's to arrange, and its calls add nothing.
    const riderTry = await call(drafted.rider, order, missed);
    expect(riderTry.status, riderTry.text).toBe(409);
    expect(ruleOf(riderTry)).toBe('awaits_ops');
    expect(await attemptsOf(order)).toHaveLength(3);

    // Days pass and the day-end clock looks: the hold is the same hold, older, with no return, no fee and no change of what the parcel waits for.
    await area.age(order, 3);
    await area.tick();
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await area.listed(order)).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      age_days: 3,
    });
    expect((await record(order)).held_for_arrangement).toBe(true);
    expect(await queueViews(order)).toEqual(stood.views);
    // The fourteenth day counts from the first hold, not from the last call, and goes to Senior Ops as it always did.
    await area.age(order, 11);
    await area.tick();
    expect(await stateOf(order)).toBe('ESCALATED');
    expect(await area.listed(order)).toMatchObject({ category: 'ESCALATED', age_days: 14 });
    expect(
      await rows<{ reason_code: string }>(
        `select reason_code from recipient_escalation where order_id = $1`,
        [order],
      ),
    ).toEqual([{ reason_code: 'HOLD_REVIEW_14_DAYS' }]);
  });

  // Break caught: the later valid follow-up lost after calls that reached nobody, or a refusal or a dispute said after them taking the state of a miss.
  it('still takes the follow-up that agrees something, a refusal or a fee disputed, after a call that reached nobody', async () => {
    const agreed = onNoRun();
    const refused = onNoRun();
    const disputed = onNoRun();
    for (const order of [agreed, refused, disputed]) {
      await heldWithNothingAgreed(order, ops());
      expect(
        (await call(ops(), order, { outcome: 'unreachable', reason_code: 'NO_ANSWER' })).status,
      ).toBe(201);
      expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    }
    // Ama rings back: Kofi can receive it at the same office. One call, confirmed, as if no call had missed her.
    const done = await call(ops(), agreed, { outcome: 'confirmed', note: CALLED_BACK });
    expect(done.status, done.text).toBe(201);
    expect(await stateOf(agreed)).toBe('CONFIRMED');
    expect(await area.listed(agreed)).toBeUndefined();
    // A refusal said on a call after a miss is the refusal it always was, and still needs both its words.
    const declined = await call(ops(), refused, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'Says she no longer wants it',
    });
    expect(declined.status, declined.text).toBe(201);
    expect(await stateOf(refused)).toBe('REFUSED');
    // A fee disputed is a dispute, held by the hub and answered by a payer correction alone.
    const fee = await call(ops(), disputed, {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
      note: 'Says the shop pays for delivery',
    });
    expect(fee.status, fee.text).toBe(201);
    expect(await area.listed(disputed)).toMatchObject({
      category: 'DISPUTE',
      issue: 'FEE_DISPUTED',
    });
  });
});

describe('what the follow-up does not open', () => {
  // Break caught: the rider's call taken on a record that is Ops's, or the field that says a call may be recorded told to a rider.
  it('refuses the rider the call that the officer may record, and tells it nothing of the arrangement', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const refused = await call(drafted.rider, order, { outcome: 'confirmed' });
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('awaits_ops');
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await attemptsOf(order)).toHaveLength(1);
    // Told to the staff that may read the record, never to the rider whose call is refused.
    expect((await record(order)).held_for_arrangement).toBe(true);
    expect((await record(order, senior)).held_for_arrangement).toBe(true);
    expect((await record(order, drafted.rider)).held_for_arrangement).toBeUndefined();
  });

  // Break caught: a request for a place that nobody answered, written by no call, overtaken by a call that confirms the parcel.
  it('keeps a request for a place that nobody has answered with Ops, even where the last call named nothing', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    await aRequestNoCallMade(order);
    expect((await record(order)).held_for_arrangement).toBeUndefined();
    const refused = await call(ops(), order, { outcome: 'confirmed' });
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('awaits_ops');
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await attemptsOf(order)).toHaveLength(1);
  });

  // Break caught: a refusal that stands taken for a hold that names nothing, so that a call confirms the parcel over it.
  it('never counts a refusal that stands as a hold that names nothing, even where the record was left past it', async () => {
    const order = onNoRun();
    await heldWithNothingAgreed(order, ops());
    const refused = await call(ops(), order, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'No longer wants it',
    });
    expect(refused.status, refused.text).toBe(201);
    expect(await stateOf(order)).toBe('REFUSED');
    const said = await record(order);
    expect(said.state).toBe('REFUSED');
    expect(said.held_for_arrangement).toBeUndefined();
    expect(await area.listed(order)).toMatchObject({ category: 'REFUSAL', contact_owner: 'OPS' });
    const again = await call(ops(), order, { outcome: 'confirmed' });
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('awaits_ops');

    // A record written before the refusal was held (state recorded over it, its last call a reschedule that named nothing) reads REFUSED too, and takes no call.
    const legacy = onNoRun();
    await heldWithNothingAgreed(legacy, ops());
    expect(
      (
        await call(ops(), legacy, {
          outcome: 'unreachable',
          reason_code: 'RECIPIENT_DECLINED',
          note: 'Declined',
        })
      ).status,
    ).toBe(201);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update recipient_contact_attempt set performed_at = clock_timestamp() + interval '1 second'
          where order_id = $1 and pre_dispatch_outcome = 'reschedule'`,
        [legacy],
      );
      await routes.admin.query(
        `update recipient_confirmation set state = 'DETAILS_CORRECTION_REQUIRED' where order_id = $1`,
        [legacy],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const read = await record(legacy);
    expect(read.state).toBe('REFUSED');
    expect(read.held_for_arrangement).toBeUndefined();
    const stands = await call(ops(), legacy, { outcome: 'confirmed' });
    expect(stands.status, stands.text).toBe(409);
    expect(ruleOf(stands)).toBe('awaits_ops');
    expect(await fulfilmentOf(legacy)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });

  // Break caught: an open dispute or a parcel in custody lifted by the call that confirms the parcel, or planned onto a run.
  it('leaves a fee that is still disputed and a parcel held in custody as they were, and out of the pool', async () => {
    const disputed = onNoRun();
    const custody = onNoRun();
    const plain = onNoRun();
    expect(
      (
        await call(ops(), disputed, {
          outcome: 'unreachable',
          reason_code: 'FEE_DISPUTED',
          note: 'Says the shop pays for delivery',
        })
      ).status,
    ).toBe(201);
    await heldWithNothingAgreed(disputed, ops());
    await heldWithNothingAgreed(custody, ops());
    await heldWithNothingAgreed(plain, ops());
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'DAMAGED', 'STAFF', $4, 'INC-1', $4)`,
      [randomUUID(), custody, HUB_A, officer.identity.id],
    );

    for (const order of [disputed, custody, plain]) {
      const answer = await call(ops(), order, { outcome: 'confirmed', note: CALLED_BACK });
      expect(answer.status, answer.text).toBe(201);
      expect(await stateOf(order)).toBe('CONFIRMED');
    }
    const pool = await poolOrders();
    expect(pool).toContain(plain);
    expect(pool).not.toContain(disputed);
    expect(pool).not.toContain(custody);
    expect(await area.listed(disputed)).toMatchObject({
      category: 'DISPUTE',
      issue: 'FEE_DISPUTED',
    });
    expect(await area.listed(custody)).toMatchObject({ category: 'PHYSICAL' });
    expect(await area.listed(plain)).toBeUndefined();
  });

  // Break caught: a date revision, a call about another parcel or an edit that changes none of the facts of the call taken as the recipient's agreement.
  it('is not confirmed by a date revision, a call about another parcel, or an edit that changes nothing of what the call was about', async () => {
    const order = onNoRun();
    const other = onNoRun();
    await heldWithNothingAgreed(order, ops());
    const before = await record(order);

    // Another parcel is called and confirmed: nothing of this one moves.
    expect((await call(ops(), other, { outcome: 'confirmed' })).status).toBe(201);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await attemptsOf(order)).toHaveLength(1);

    // A name corrected: not the number, the place or the day, so no new version and no consent.
    const read = await ops().client.get(`${API}/orders/${order}`);
    const corrected = await ops().client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'The name was misspelt', recipient: { name: 'Ama Mensah-Boateng' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const edited = await record(order);
    expect(edited.contact_version).toBe(before.contact_version);
    expect(edited.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');

    // The day revised by an officer: a new promise, a new version, and still no word of the recipient's.
    const promises = await ops().client.get(`${API}/orders/${order}/delivery-commitments`);
    const tomorrow = operatingAfter(days.today, 1);
    const revised = await ops().client.post(
      `${API}/orders/${order}/delivery-commitment`,
      {
        committed_date: tomorrow,
        change_reason_code: 'CUSTOMER_DEFERRED',
        requested_by_party: 'RECIPIENT',
      },
      {
        origin: OPS,
        headers: { 'If-Match': promises.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(revised.status, revised.text).toBe(201);
    const moved = await record(order);
    expect(moved.contact_version).not.toBe(before.contact_version);
    // Neither confirmed nor answered: only a day asked for and then given answers a hold, so this one still waits for its callback.
    expect(moved.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(moved.held_for_arrangement).toBe(true);
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await attemptsOf(order)).toHaveLength(1);
    expect(await agreementsOf(order)).toEqual([]);
  });

  // Break caught: a call about facts that have changed since taken as the recipient's word on the new ones.
  it('records a call about former facts as the call it was, superseded, and moves nothing', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const former = (await record(order)).contact_version;
    const read = await ops().client.get(`${API}/orders/${order}`);
    const corrected = await ops().client.post(
      `${API}/orders/${order}/recipient-correction`,
      { recipient: { location: { address: '9 Load Street annex' } }, note: 'Vendor correction' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const current = (await record(order)).contact_version;
    expect(current).not.toBe(former);

    const late = await call(ops(), order, { outcome: 'confirmed' }, { version: former });
    expect(late.status, late.text).toBe(409);
    expect(ruleOf(late)).toBe('contact_superseded');
    expect(
      (await attemptsOf(order)).map((attempt) => [attempt.outcome, attempt.superseded]),
    ).toEqual([
      ['reschedule', false],
      ['confirmed', true],
    ]);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await agreementsOf(order)).toEqual([]);
    // The hold stands on the new facts: the callback about them, naming their version, is the officer's to record.
    expect((await record(order)).held_for_arrangement).toBe(true);
  });
});

describe('the routes that already exist keep their own ways', () => {
  // Break caught: a decision of a place answered where nothing was asked, or a request made up to settle a hold that asked for none.
  it('has no request of a place to decide where the hold asked for none', async () => {
    const order = onNoRun();
    await heldWithNothingAgreed(order, ops());
    const list = await ops().client.get(`${API}/orders/${order}/delivery-location-change`);
    expect(list.status, list.text).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toEqual([]);
    const decided = await ops().client.put(
      `${API}/orders/${order}/delivery-location-change`,
      { request_id: randomUUID(), decision: 'ACCEPT' },
      {
        origin: OPS,
        headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(404);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
  });

  // Break caught: an officer's escalation opened to a hold that is not awaiting or missing its call, so that the senior queue becomes the way to settle an agreed callback.
  it('cannot be taken to the senior queue by an officer: only the fourteenth day puts such a hold there', async () => {
    const order = onNoRun();
    await heldWithNothingAgreed(order, ops());
    const escalated = await ops().client.post(
      `${API}/orders/${order}/confirmation/escalate`,
      { reason_code: 'RECIPIENT_NO_DATE', note: 'Cannot say when she can receive it' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(escalated.status, escalated.text).toBe(409);
    expect(ruleOf(escalated)).toBe('not_escalatable');
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
  });

  // Break caught: days passing taken as consent, the 14-day review dropped, or the senior queue opened to an officer's ordinary call.
  it('is not confirmed by days that pass, and goes to Senior Ops on the fourteenth as it always did', async () => {
    const order = onNoRun();
    await heldWithNothingAgreed(order, ops());
    await area.age(order, 3);
    await area.tick();
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await record(order)).held_for_arrangement).toBe(true);
    expect(await attemptsOf(order)).toHaveLength(1);
    expect(await agreementsOf(order)).toEqual([]);

    await area.age(order, 11);
    await area.tick();
    expect(await stateOf(order)).toBe('ESCALATED');
    expect((await record(order)).held_for_arrangement).toBeUndefined();
    const byOfficer = await call(ops(), order, { outcome: 'confirmed', note: CALLED_BACK });
    expect(byOfficer.status, byOfficer.text).toBe(403);
    expect(ruleOf(byOfficer)).toBe('senior');
    expect(await stateOf(order)).toBe('ESCALATED');
    const bySenior = await call(senior, order, { outcome: 'confirmed', note: CALLED_BACK });
    expect(bySenior.status, bySenior.text).toBe(201);
    expect(await stateOf(order)).toBe('CONFIRMED');
  });
});

describe('one conversation counts once, for every writer', () => {
  // Break caught: a retry after a lost answer recording a second call, a second agreement or a second change.
  it('answers a retried follow-up with the same answer, and records it once', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order);
    const key = randomUUID();
    const version = (await record(order)).contact_version;
    const body = {
      outcome: 'address_correction',
      corrected_address: OFFICE,
      note: CALLED_BACK,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    };
    // The retry is the same officer's (a key belongs to its principal): another officer with the same key would make another call.
    const caller = ops();
    const first = await call(caller, order, body, { key, version });
    expect(first.status, first.text).toBe(201);
    const again = await call(caller, order, body, { key, version });
    expect(again.status, again.text).toBe(201);
    expect(again.text).toBe(first.text);
    expect(await attemptsOf(order)).toHaveLength(2);
    expect(await agreementsOf(order)).toHaveLength(1);
    expect(await requestsOf(order)).toHaveLength(1);
    expect(await noticesOf(order)).toHaveLength(1);
    const events = await rows(
      `select 1 from audit_event where event_code = 'dispatch.confirmation.attempted' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(2);
  });

  // Break caught: the guard of the confirmation letting any call move a held record, or the call of a caller that is not an officer.
  it('lets the database move a held record beside a call only when the hold names nothing', async () => {
    const undated = onDraft();
    const dated = onDraft();
    await heldWithNothingAgreed(undated);
    // A day asked for that the rule does not accept: the rider's own call, so that this arrangement needs nothing of the follow-up under test.
    const far = operatingAfter(days.today, 20);
    const asked = await call(drafted.rider, dated, {
      outcome: 'reschedule',
      requested_date: far,
      note: 'Cannot take it before then',
    });
    expect(asked.status, asked.text).toBe(201);
    expect(await stateOf(dated)).toBe('DETAILS_CORRECTION_REQUIRED');

    /** The call and the move together, as the owner of the functions with the context of an officer or of the rider that holds the call, and nothing kept. */
    const asTheCall = async (
      order: string,
      version: string,
      by: 'OFFICER' | 'RIDER' = 'OFFICER',
    ): Promise<string> => {
      const caller = by === 'OFFICER' ? officer.identity.id : drafted.rider.id;
      await routes.admin.query('begin');
      try {
        await routes.admin.query('set local role melarc_owner');
        for (const [name, value] of (by === 'OFFICER'
          ? [
              ['melarc.principal_type', 'STAFF'],
              ['melarc.principal_id', caller],
              ['melarc.authorization_key', 'dispatch.recipient_confirmation.work'],
              ['melarc.hub_scope_mode', 'SET'],
              ['melarc.authorized_hub_ids', HUB_A],
            ]
          : [
              ['melarc.principal_type', 'RIDER'],
              ['melarc.principal_id', caller],
              ['melarc.rider_id', caller],
              ['melarc.authorization_key', 'dispatch.recipient_confirmation.work'],
            ]) as readonly (readonly [string, string])[]) {
          await routes.admin.query('select set_config($1, $2, true)', [name, value]);
        }
        await routes.admin.query(
          `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome, contact_version_id)
           values ($1, $2, $3, 'PRE_DISPATCH', $4, $5, 'SUCCESSFUL', 'confirmed', $6)`,
          [randomUUID(), order, HUB_A, by === 'OFFICER' ? 'OPS' : 'RIDER', caller, version],
        );
        await routes.admin.query(
          `update recipient_confirmation set state = 'CONFIRMED' where order_id = $1`,
          [order],
        );
        return 'ran';
      } catch (error) {
        const server = serverErrorIn(error);
        return `${server?.code ?? 'other'}:${server?.message ?? String(error)}`;
      } finally {
        await routes.admin.query('rollback');
      }
    };
    const refusal = /^23514:a call is recorded on a confirmation that awaits one/;
    expect(await asTheCall(undated, (await record(undated)).contact_version)).toBe('ran');
    expect(await asTheCall(dated, (await record(dated)).contact_version)).toMatch(refusal);
    // The rider's own call is no officer's: the database refuses it the move whatever route reached it.
    expect(await asTheCall(undated, (await record(undated)).contact_version, 'RIDER')).toMatch(
      refusal,
    );
    // Nothing of either was kept.
    expect(await stateOf(undated)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await stateOf(dated)).toBe('DETAILS_CORRECTION_REQUIRED');
  });
});

describe('Ops follows up and the number is wrong, or someone else answers (Batch 14, 03)', () => {
  /** Everything a person or a process reads of a parcel and could act on, taken together so that a follow-up that must leave the hold alone can be told to have. */
  async function standing(order: string) {
    return {
      list: await area.listed(order),
      views: await queueViews(order),
      state: await stateOf(order),
      fulfilment: await fulfilmentOf(order),
      blockers: await blockersOf(order),
      pool: (await poolOrders()).includes(order),
      commitments: await commitmentsOf(order),
      requests: await requestsOf(order),
      agreements: await agreementsOf(order),
      stops: await stopsOf(order),
      messages: (await rows(`select 1 from notification where subject_id = $1`, [order])).length,
      notices: (await rows(`select 1 from vendor_contact_notice where order_id = $1`, [order]))
        .length,
      escalations: (await rows(`select 1 from recipient_escalation where order_id = $1`, [order]))
        .length,
    };
  }
  const WRONG_NUMBER = {
    outcome: 'unreachable',
    reason_code: 'NUMBER_INCORRECT',
    note: 'The number rings a laundry',
  } as const;
  const SOMEONE_ELSE = {
    outcome: 'unreachable',
    reason_code: 'THIRD_PARTY_ANSWERED',
    note: 'A neighbour answered and does not know where she is',
  } as const;

  // Break caught (Batch 14, 03): a follow-up to a number that is wrong, or that someone else answers, taken as a routine missed call (ATTEMPTED_NO_ANSWER) on a hold that names nothing, so that the arrangement the recipient
  // spoke of (restriction, reason, owner, next action) was gone from the held list and the queue, the rider was to call the wrong number again, and the clock then reset the record. Reproduced on the real routes first.
  // AC-SLICE-002-41: clause: a held parcel keeps its reason, its age and its next step, with the worklist telling each one, through follow-up calls that reach nobody; no missed day, return, fee or message follows from them.
  it('keeps the hold, its age, its owner and its next step through a wrong number and a third party, repeated and retried, and tells each call as the latest call', async () => {
    const order = onDraft();
    await heldWithNothingAgreed(order, ops());
    const stood = await standing(order);
    expect(stood.list).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
      failed_days: 0,
    });

    // The first follow-up, once with a lost answer retried under its key, then someone else answers, then the wrong number once more.
    const key = randomUUID();
    const version = (await record(order)).contact_version;
    const caller = ops();
    const first = await call(caller, order, WRONG_NUMBER, { key, version });
    expect(first.status, first.text).toBe(201);
    const retried = await call(caller, order, WRONG_NUMBER, { key, version });
    expect(retried.status, retried.text).toBe(201);
    expect(retried.text).toBe(first.text);
    expect((await call(ops(), order, SOMEONE_ELSE)).status).toBe(201);
    expect((await call(ops(), order, WRONG_NUMBER)).status).toBe(201);
    expect((await attemptsOf(order)).map((a) => [a.by, a.outcome, a.reason, a.superseded])).toEqual(
      [
        ['OPS', 'reschedule', null, false],
        ['OPS', 'unreachable', 'NUMBER_INCORRECT', false],
        ['OPS', 'unreachable', 'THIRD_PARTY_ANSWERED', false],
        ['OPS', 'unreachable', 'NUMBER_INCORRECT', false],
      ],
    );

    // The hold is what it was, the latest call is told apart from it, and nothing was agreed, asked for, decided, applied, queued or sent.
    const after = await standing(order);
    expect(after.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect((await record(order)).held_for_arrangement).toBe(true);
    expect(after.list).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
      held_since: stood.list?.held_since,
      failed_days: 0,
    });
    expect((after.list as unknown as { last_reason: string | null }).last_reason).toBe(
      'NUMBER_INCORRECT',
    );
    expect({ ...after, list: undefined }).toEqual({ ...stood, list: undefined });
    // The rider is still refused: it is Ops's to arrange, and the rider is not made to call a number said to be wrong.
    const riderTry = await call(drafted.rider, order, WRONG_NUMBER);
    expect(ruleOf(riderTry)).toBe('awaits_ops');

    // Days pass and the clock looks: the same hold, older, with no missed day counted and no return or fee, and the fourteenth day counts from the first hold.
    await area.age(order, 3);
    await area.tick();
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await area.listed(order)).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
      age_days: 3,
      failed_days: 0,
    });
    expect((await standing(order)).messages).toBe(stood.messages);
    await area.age(order, 11);
    await area.tick();
    expect(await stateOf(order)).toBe('ESCALATED');
    expect(
      await rows<{ reason_code: string }>(
        `select reason_code from recipient_escalation where order_id = $1`,
        [order],
      ),
    ).toEqual([{ reason_code: 'HOLD_REVIEW_14_DAYS' }]);
  });

  // Break caught (Batch 14, 03): the later valid resolution lost, or an independent restriction taken for a miss, after calls to a wrong number and to a third party.
  it('still takes what Ama then agrees, a refusal or a fee disputed, after those calls', async () => {
    const agreed = onNoRun();
    const refused = onNoRun();
    const disputed = onNoRun();
    for (const order of [agreed, refused, disputed]) {
      await heldWithNothingAgreed(order, ops());
      expect((await call(ops(), order, WRONG_NUMBER)).status).toBe(201);
      expect((await call(ops(), order, SOMEONE_ELSE)).status).toBe(201);
      expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    }
    expect((await call(ops(), agreed, { outcome: 'confirmed', note: CALLED_BACK })).status).toBe(
      201,
    );
    expect(await stateOf(agreed)).toBe('CONFIRMED');
    expect(await area.listed(agreed)).toBeUndefined();
    const declined = await call(ops(), refused, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_DECLINED',
      note: 'Says she no longer wants it',
    });
    expect(declined.status, declined.text).toBe(201);
    expect(await stateOf(refused)).toBe('REFUSED');
    const fee = await call(ops(), disputed, {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
      note: 'Says the shop pays for delivery',
    });
    expect(fee.status, fee.text).toBe(201);
    expect(await area.listed(disputed)).toMatchObject({
      category: 'DISPUTE',
      issue: 'FEE_DISPUTED',
    });
  });

  // Batch 14's repairs, E (arrangement): the wrong number is corrected where the order's number is corrected, which is the officer's own act on the order (a new version of the facts). The calls to the wrong number kept
  // the hold, its age and its next step and sent nobody a text about a wrong number (the case above); the correction does not undo that: the hold is the arrangement Ops still has to decide, so it stands with its original age
  // and its owner, a call made about the number it replaced is kept as history and counts for nothing, and the next valid call, made about the corrected number, resolves it as it would have from the beginning. The ordinary
  // rule of a third party on the day of delivery is untouched (the case below).
  it('keeps the hold and its original age through the correction of the wrong number, tells a call about the number it replaced as history, and is resolved by the next valid call', async () => {
    const order = onNoRun();
    await heldWithNothingAgreed(order, ops());
    const first = await record(order);
    expect((await call(ops(), order, WRONG_NUMBER)).status).toBe(201);
    expect((await call(ops(), order, SOMEONE_ELSE)).status).toBe(201);
    const stood = await standing(order);
    expect(stood.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect((await record(order)).held_for_arrangement).toBe(true);
    // The calls to a wrong number and to someone else sent nobody a text and told no sender.
    expect(stood.messages).toBe(0);
    expect(stood.notices).toBe(0);
    await area.age(order, 2);
    const aged = await area.listed(order);
    expect(aged).toMatchObject({ age_days: 2, category: 'ARRANGEMENT' });

    // The officer corrects the number the recipient gave.
    const etag = (await ops().client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const fixed = await ops().client.post(
      `${API}/orders/${order}/recipient-correction`,
      {
        note: 'The number rings a laundry; the recipient gave another',
        recipient: { phone: '+233240000731' },
      },
      { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(fixed.status, fixed.text).toBe(200);
    expect((await orderOf(order))?.phone).toBe('+233240000731');
    const corrected = await record(order);
    expect(corrected.contact_version).not.toBe(first.contact_version);
    // The hold is still the arrangement Ops has to decide, with its original age, its owner and its next step, and no missed day was counted for it.
    expect(corrected.state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(corrected.held_for_arrangement).toBe(true);
    expect(await area.listed(order)).toMatchObject({
      category: 'ARRANGEMENT',
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
      held_since: aged?.held_since,
      age_days: 2,
      failed_days: 0,
    });
    expect((await standing(order)).messages).toBe(0);
    // A call about the number the correction replaced is kept as history, and counts for nothing against the corrected one.
    const old = await call(ops(), order, WRONG_NUMBER, { version: first.contact_version });
    expect(old.status, old.text).toBe(409);
    expect(ruleOf(old)).toBe('contact_superseded');
    expect((await attemptsOf(order)).at(-1)).toMatchObject({
      outcome: 'unreachable',
      reason: 'NUMBER_INCORRECT',
      superseded: true,
    });
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    // The next valid call, about the corrected number, resolves it.
    expect((await call(ops(), order, { outcome: 'confirmed', note: CALLED_BACK })).status).toBe(
      201,
    );
    expect(await stateOf(order)).toBe('CONFIRMED');
    expect(await area.listed(order)).toBeUndefined();
  });

  // The routine count of a parcel that names no arrangement is untouched: a wrong number or a third party on a parcel not held is the missed call it always was, owned by the rider, to be called again.
  it('leaves the ordinary count of a parcel that is not held as it was', async () => {
    for (const body of [WRONG_NUMBER, SOMEONE_ELSE]) {
      const order = onNoRun();
      expect((await call(ops(), order, body)).status).toBe(201);
      expect(await stateOf(order)).toBe('ATTEMPTED_NO_ANSWER');
      expect(await area.listed(order)).toMatchObject({
        category: 'CONTACT',
        contact_owner: 'RIDER',
        next_step: 'CALL_AGAIN',
      });
    }
  });
});
