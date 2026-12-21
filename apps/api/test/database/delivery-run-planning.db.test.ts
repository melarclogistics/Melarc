import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertRider, riderRow } from './support/riders.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task C1: the draft run through its six operations (openapi.yaml `listReadyPool`, `createDeliveryRun`, `getDeliveryRun`,
 * `listDeliveryRuns`, `setDeliveryStopOrder`, `assignDeliveryRider`; features/dispatch/delivery-run-build.md; state-machines.md section 12). The
 * pure rules are `delivery-run-eligibility.test.ts` and `ready-pool.test.ts`; here is what the platform does with real orders, real keys and the real
 * database: the pool and its visits, a creation and every way it is refused, the order and the rider, and who may see any of it.
 */
const ZONES = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const [ZONE, OTHER_ZONE] = ZONES;
if (ZONE === undefined || OTHER_ZONE === undefined)
  throw new Error('The seed has two Accra & Tema zones');

const POOL = `${API}/ready-pool`;
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let outsider: Actor;
let finance: Actor;
let rider: ArrangedRider;
let otherRider: ArrangedRider;
let foreignRider: string;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  outsider = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, null);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  otherRider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  foreignRider = (await insertRider(routes.admin, riderRow({ hubId: HUB_B }))).id;
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Card {
  readonly order_id: string;
  readonly recipient_name: string;
  readonly amount_due_minor: number;
  readonly zone_name: string;
}
interface Stop {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly visit_key?: string;
  readonly card?: Card;
}
interface Run {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly service_date: string;
  readonly responsible_hub_id: string;
  readonly assigned_rider_id: string | null;
  readonly assigned_at: string | null;
  readonly parcel_count?: number;
  readonly visit_count?: number;
  readonly possible_collection_minor?: number;
  readonly rider_pickups?: {
    readonly stop_count: number;
    readonly declared_package_count: number;
  } | null;
  readonly stops?: readonly Stop[];
}
interface PoolItem {
  readonly order_id: string;
  readonly confirmation_state: string;
  readonly visit_key: string;
  readonly visit_size: number;
  readonly zone: { readonly id: string; readonly name: string };
  readonly priority: { readonly level: number; readonly facts: readonly string[] };
  readonly card: Card;
}
interface Problem {
  readonly code: string;
  readonly details?: {
    readonly rule?: string;
    readonly violations?: readonly {
      readonly pointer: string;
      readonly rule: string;
      readonly code?: string;
      readonly delivery_run_id?: string;
    }[];
  };
}

const orders = async (parcels: readonly DoorstepFacts[]): Promise<string[]> =>
  doorstepOrders(routes, vendor, days, parcels);

/** A recipient that shares nothing with another test's, so that its visit is its own. */
const someone = (n: number, more: DoorstepFacts = {}): DoorstepFacts => ({
  name: `Recipient ${String(n)}`,
  phone: `+2332400${String(10000 + n)}`,
  address: `${String(n)} Ring Road`,
  ...more,
});

const problem = (response: TestResponse): Problem => response.json() as Problem;
const violations = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((v) => `${v.pointer} ${v.rule}`);

const pool = async (caller: Actor, query: string): Promise<PoolItem[]> => {
  const response = await caller.client.get(`${POOL}?${query}`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: PoolItem[] }).items;
};

const create = (caller: Actor, body: Record<string, unknown>, key: string = randomUUID()) =>
  caller.client.post(RUNS, body, { origin: OPS, headers: { 'Idempotency-Key': key } });

async function opened(
  orderIds: readonly string[],
  caller: Actor = officer,
): Promise<{ run: Run; etag: string }> {
  const response = await create(caller, { order_ids: orderIds, service_date: days.day });
  expect(response.status, response.text).toBe(201);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

async function read(id: string, caller: Actor = officer): Promise<{ run: Run; etag: string }> {
  const response = await caller.client.get(`${RUNS}/${id}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const reorder = (
  id: string,
  ids: readonly string[],
  etag: string,
  key: string = randomUUID(),
  caller: Actor = officer,
) =>
  caller.client.put(
    `${RUNS}/${id}/stops`,
    { ordered_stop_ids: ids },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
  );

const assign = (id: string, riderId: string, etag: string, caller: Actor = officer) =>
  caller.client.post(
    `${RUNS}/${id}/assign-rider`,
    { rider_id: riderId },
    { origin: OPS, headers: { 'If-Match': etag } },
  );

const runCount = async (): Promise<number> =>
  Number((await routes.rows<{ n: string }>(`select count(*) as n from delivery_run`))[0]?.n);

const events = async (code: string, objectId: string) =>
  routes.rows<{
    related_ids: Record<string, unknown>;
    detail: Record<string, unknown> | null;
    note: string | null;
  }>(
    `select related_ids, detail, note from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

describe('the ready pool', () => {
  // Break caught: a parcel offered that cannot be taken (uncleared, held, promised another day, claimed), or one left out that can be.
  // AC-SLICE-002-50: clause: the pool offers each parcel promised that day with the visit it belongs to and its priority, and only the parcels that are cleared, unheld and unclaimed.
  it('offers the cleared, unheld, unclaimed doorstep orders promised that day, with their visits and priority', async () => {
    const [ama, amaAgain, kofiSameNumber, premium, vendorPays, otherDay, held, claimed] =
      await orders([
        someone(1),
        someone(1),
        someone(1, { name: 'Another Name' }),
        someone(2, { premium: true }),
        someone(3, { intent: 'SENDER_PAYS_FULL' }),
        someone(4, { date: days.nextDay }),
        someone(5),
        // Claimed below, premium as well, so that taking it needs no reason while the other premium parcel is still in the pool.
        someone(6, { premium: true }),
      ]);
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'DAMAGED', 'STAFF', $4, 'INC-1', $4)`,
      [randomUUID(), held, HUB_A, officer.identity.id],
    );
    await opened([claimed ?? '']);

    const items = await pool(officer, `service_date=${days.day}`);
    const byOrder = new Map(items.map((item) => [item.order_id, item] as const));
    for (const present of [ama, amaAgain, kofiSameNumber, premium]) {
      expect(byOrder.has(present ?? ''), present).toBe(true);
    }
    for (const absent of [vendorPays, otherDay, held, claimed]) {
      expect(byOrder.has(absent ?? ''), absent).toBe(false);
    }
    const first = byOrder.get(ama ?? '');
    expect(first).toMatchObject({ visit_size: 2, confirmation_state: 'AWAITING_ATTEMPT' });
    expect(byOrder.get(amaAgain ?? '')?.visit_key).toBe(first?.visit_key);
    expect(byOrder.get(kofiSameNumber ?? '')).toMatchObject({ visit_size: 1 });
    // The premium parcel outranks the others, and comes first.
    expect(byOrder.get(premium ?? '')?.priority).toEqual({ level: 4, facts: ['premium'] });
    expect(items[0]?.order_id).toBe(premium);
    expect(first?.priority).toEqual({ level: 7, facts: [] });
    expect(first?.card.amount_due_minor).toBe(3500);
    // The premium parcel leaves the pool, so that the later tests of this file, which share the database, have no higher priority left behind.
    await opened([premium ?? '']);
  });

  // Break caught: a filter that widens instead of narrowing, or a page that skips or repeats an order.
  // AC-SLICE-002-50: clause: the pool narrows by zone and pages without skipping or repeating a parcel.
  it('narrows by zone and pages without skipping or repeating', async () => {
    const made = await orders([
      someone(11, { zone: OTHER_ZONE }),
      someone(12, { zone: OTHER_ZONE }),
      someone(13),
    ]);
    const inZone = await pool(officer, `service_date=${days.day}&zone=${OTHER_ZONE.id}`);
    expect(inZone.map((item) => item.order_id).toSorted()).toEqual(made.slice(0, 2).toSorted());
    const all = await pool(officer, `service_date=${days.day}&page_size=100`);
    const walked: string[] = [];
    let token: string | null = null;
    do {
      const page: TestResponse = await officer.client.get(
        `${POOL}?service_date=${days.day}&page_size=2${token === null ? '' : `&page_token=${token}`}`,
      );
      expect(page.status, page.text).toBe(200);
      const body = page.json() as { items: PoolItem[]; next_page_token: string | null };
      walked.push(...body.items.map((item) => item.order_id));
      token = body.next_page_token;
    } while (token !== null);
    expect(walked).toEqual(all.map((item) => item.order_id));
  });

  // Break caught: an unanswered parcel offered again before it is called again (the recommended membership rule).
  it('leaves an unanswered parcel out until it is called again', async () => {
    const [order] = await orders([someone(14)]);
    const confirmation = await officer.client.get(`${API}/orders/${order ?? ''}/confirmation`);
    const version = (confirmation.json() as { contact_version: string }).contact_version;
    const called = await officer.client.post(
      `${API}/orders/${order ?? ''}/confirmation/attempts`,
      { contact_version: version, outcome: 'unreachable', reason_code: 'NO_ANSWER' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    const items = await pool(officer, `service_date=${days.day}&page_size=100`);
    expect(items.some((item) => item.order_id === order)).toBe(false);
  });

  // Break caught: another hub's orders reaching a caller, or a rider or a key without the pool reading it.
  it('answers each caller its own hubs and refuses the others', async () => {
    expect(await pool(outsider, `service_date=${days.day}`)).toEqual([]);
    expect(await pool(outsider, `service_date=${days.day}&hub_id=${HUB_A}`)).toEqual([]);
    expect((await finance.client.get(`${POOL}?service_date=${days.day}`)).status).toBe(403);
    // The pool is the portal's alone: a rider's bearer is no session on it.
    expect((await rider.client.get(`${POOL}?service_date=${days.day}`)).status).toBe(401);
    expect((await officer.client.get(POOL)).status).toBe(400);
  });
});

describe('opening a draft', () => {
  // Break caught: a run made with stops out of the listed order, a state changed by planning, a fee shown, or no record of the act.
  it('makes a draft with one stop for each order, changes no order and keeps the trail', async () => {
    const [a, b] = await orders([someone(23), someone(23)]);
    const { run, etag } = await opened([b ?? '', a ?? '']);
    expect(run).toMatchObject({
      state: 'DRAFT',
      service_date: days.day,
      responsible_hub_id: HUB_A,
      assigned_rider_id: null,
      assigned_at: null,
      parcel_count: 2,
      visit_count: 1,
      possible_collection_minor: 7000,
      rider_pickups: null,
    });
    expect(run.code).toMatch(/^[A-Z]{3}-DR-[2-9A-HJ-NP-Z]{6}$/);
    expect(run.stops?.map((stop) => [stop.order_id, stop.sequence, stop.state])).toEqual([
      [b, 1, 'PENDING'],
      [a, 2, 'PENDING'],
    ]);
    expect(run.stops?.[0]?.visit_key).toBe(run.stops?.[1]?.visit_key);
    expect(run.stops?.[0]?.card).toMatchObject({
      order_id: b,
      amount_due_minor: 3500,
      zone_name: ZONE.name,
    });
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect((await read(run.id)).etag).toBe(etag);
    const states = await routes.rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = any($1::uuid[])`,
      [[a, b]],
    );
    expect(states.map((row) => row.fulfilment_state)).toEqual([
      'AWAITING_RECIPIENT_CONFIRMATION',
      'AWAITING_RECIPIENT_CONFIRMATION',
    ]);
    const [event] = await events('dispatch.run.created', run.id);
    expect(event?.related_ids).toMatchObject({ order_ids: [b, a] });
    expect(event?.detail).toMatchObject({ stop_count: 2 });
  });

  // Break caught: a retry that opens a second run, or one key replayed for another request.
  it('answers a retry with the first answer and refuses the key for another request', async () => {
    const [a, b] = await orders([someone(24), someone(25)]);
    const key = randomUUID();
    const body = { order_ids: [a], service_date: days.day };
    const first = await create(officer, body, key);
    expect(first.status, first.text).toBe(201);
    const before = await runCount();
    const again = await create(officer, body, key);
    expect(again.status, again.text).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(await runCount()).toBe(before);
    const other = await create(officer, { order_ids: [b], service_date: days.day }, key);
    expect(other.status).toBe(409);
    expect(problem(other).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  // Break caught: one refused order accepted with the rest, or a refusal that names too little to correct the list.
  // AC-SLICE-002-08: clause: the creation judges every order again and names each failed rule.
  // AC-SLICE-002-49: clause: a draft's date is its orders' committed date: an order promised another day is refused as date_mismatch and nothing is created.
  it('refuses the whole list, naming every order and rule, and creates nothing', async () => {
    const [good, uncleared, otherDay, claimed] = await orders([
      someone(26),
      someone(27, { intent: 'SENDER_PAYS_FULL' }),
      someone(28, { date: days.nextDay }),
      someone(29),
    ]);
    const { run } = await opened([claimed ?? '']);
    const before = await runCount();
    const response = await create(officer, {
      order_ids: [good, uncleared, otherDay, claimed, randomUUID(), good],
      service_date: days.day,
    });
    expect(response.status, response.text).toBe(400);
    expect(problem(response).code).toBe('VALIDATION_FAILED');
    expect(violations(response)).toEqual([
      '/order_ids/1 not_commercially_cleared',
      '/order_ids/2 date_mismatch',
      '/order_ids/3 already_on_a_run',
      '/order_ids/4 not_available',
      '/order_ids/5 duplicate',
    ]);
    expect(problem(response).details?.violations?.[2]?.delivery_run_id).toBe(run.id);
    expect(await runCount()).toBe(before);

    const unclearedAlone = await create(officer, {
      order_ids: [uncleared],
      service_date: days.day,
    });
    expect(unclearedAlone.status).toBe(422);
    expect(problem(unclearedAlone).code).toBe('ORDER_NOT_COMMERCIALLY_CLEARED');
    const claimedAlone = await create(officer, { order_ids: [claimed], service_date: days.day });
    expect(claimedAlone.status).toBe(409);
    expect(problem(claimedAlone).code).toBe('STATE_CONFLICT');
  });

  // Break caught: a run for a day nothing is delivered on, or a courier or an oversize list accepted.
  // AC-SLICE-002-49: clause: a draft may be made for an operating day that is not past: a past day and a Sunday are refused.
  it('refuses a past day, a Sunday, a courier and a list over the limit', async () => {
    const [order] = await orders([someone(30)]);
    for (const service_date of [days.past, days.sunday]) {
      const response = await create(officer, { order_ids: [order], service_date });
      expect(response.status, service_date).toBe(422);
      expect(problem(response).code).toBe('SERVICE_DATE_NOT_PERMITTED');
    }
    const courier = await create(officer, {
      order_ids: [order],
      service_date: days.day,
      courier_provider_id: randomUUID(),
    });
    expect(courier.status).toBe(400);
    expect(violations(courier)).toEqual(['/courier_provider_id courier_register_unavailable']);
    const many = await create(officer, {
      order_ids: Array.from({ length: 65 }, () => randomUUID()),
      service_date: days.day,
    });
    expect(many.status).toBe(400);
  });

  // Break caught: a lower-priority parcel taken over a higher one of its zone with no reason recorded (R2 §2.6).
  it('asks for a reason when a parcel of a higher priority is left behind', async () => {
    const [plain, premium] = await orders([
      someone(31, { zone: OTHER_ZONE, date: days.nextDay }),
      someone(32, { zone: OTHER_ZONE, date: days.nextDay, premium: true }),
    ]);
    const bare = await create(officer, { order_ids: [plain], service_date: days.nextDay });
    expect(bare.status, bare.text).toBe(422);
    expect(problem(bare)).toMatchObject({
      code: 'REASON_REQUIRED',
      details: { rule: 'priority_departure' },
    });
    const reasoned = await create(officer, {
      order_ids: [plain],
      service_date: days.nextDay,
      priority_reason: 'The recipient of the other is away this morning',
    });
    expect(reasoned.status, reasoned.text).toBe(201);
    const [event] = await events('dispatch.run.created', (reasoned.json() as Run).id);
    expect(event?.note).toBe('The recipient of the other is away this morning');
    // Taking the higher one needs none.
    const higher = await create(officer, { order_ids: [premium], service_date: days.nextDay });
    expect(higher.status, higher.text).toBe(201);
  });

  // Break caught: another hub's order taken, or its existence told; or a caller without the key opening a run.
  it('takes only the orders of the caller’s hubs and only with the key', async () => {
    const [order] = await orders([someone(33)]);
    const foreign = await create(outsider, { order_ids: [order], service_date: days.day });
    expect(foreign.status).toBe(400);
    expect(violations(foreign)).toEqual(['/order_ids/0 not_available']);
    expect((await create(finance, { order_ids: [order], service_date: days.day })).status).toBe(
      403,
    );
    expect((await create(senior, { order_ids: [order], service_date: days.day })).status).toBe(201);
  });
});

describe('the order of the stops and the rider', () => {
  // Break caught: a partial or stale sequence applied, a retry applied twice, or an order of stops not kept.
  it('sets the whole sequence of a draft once, under its token', async () => {
    const made = await orders([someone(41), someone(42), someone(43)]);
    const { run, etag } = await opened(made);
    const [first, second, third] = (run.stops ?? []).map((stop) => stop.id);
    const short = await reorder(run.id, [first ?? '', second ?? ''], etag);
    expect(short.status, short.text).toBe(400);
    expect(violations(short)).toEqual(['/ordered_stop_ids incomplete']);
    const key = randomUUID();
    const set = await reorder(run.id, [third ?? '', first ?? '', second ?? ''], etag, key);
    expect(set.status, set.text).toBe(200);
    expect((set.json() as Run).stops?.map((stop) => stop.id)).toEqual([third, first, second]);
    const newTag = set.header('etag') ?? '';
    expect(newTag).not.toBe(etag);
    const again = await reorder(run.id, [third ?? '', first ?? '', second ?? ''], etag, key);
    expect(again.status).toBe(200);
    expect(again.json()).toEqual(set.json());
    const stale = await reorder(run.id, [first ?? '', second ?? '', third ?? ''], etag);
    expect(stale.status).toBe(409);
    expect(problem(stale).code).toBe('STATE_CONFLICT');
    expect((await events('dispatch.run.stops_ordered', run.id)).map((e) => e.related_ids)).toEqual([
      { ordered_stop_ids: [third, first, second] },
    ]);
  });

  // Break caught: a rider of another hub or a stale token accepted, a repeated assignment written twice, or a former rider still reading the draft.
  it('assigns an active rider of the hub, once, and shows the draft to the assigned rider alone', async () => {
    const made = await orders([someone(44)]);
    const { run, etag } = await opened(made);
    const foreign = await assign(run.id, foreignRider, etag);
    expect(foreign.status, foreign.text).toBe(422);
    expect(problem(foreign).code).toBe('RIDER_UNAVAILABLE');
    const assigned = await assign(run.id, rider.id, etag);
    expect(assigned.status, assigned.text).toBe(200);
    expect(assigned.json() as Run).toMatchObject({
      assigned_rider_id: rider.id,
      rider_pickups: { stop_count: 0, declared_package_count: 0 },
    });
    const newTag = assigned.header('etag') ?? '';
    const stale = await assign(run.id, otherRider.id, etag);
    expect(stale.status).toBe(409);
    const same = await assign(run.id, rider.id, newTag);
    expect(same.status).toBe(200);
    expect(same.header('etag')).toBe(newTag);
    const swapped = await assign(run.id, otherRider.id, newTag);
    expect(swapped.status, swapped.text).toBe(200);
    expect((await events('dispatch.run.rider_assigned', run.id)).map((e) => e.related_ids)).toEqual(
      [{ rider_id: rider.id }, { rider_id: otherRider.id }],
    );
    // The former rider reads nothing of the run; the assigned one reads it as planning work, with no number; and until Ops releases it
    // there is no call of it for either (R3 §3.1; D-02-36, C4).
    const former = await rider.client.get(RUNS);
    expect(former.status, former.text).toBe(200);
    expect((former.json() as { items: Run[] }).items).toEqual([]);
    expect((await rider.client.get(`${RUNS}/${run.id}`)).status).toBe(404);
    const current = await otherRider.client.get(`${RUNS}/${run.id}`);
    expect(current.status, current.text).toBe(200);
    expect(current.text).not.toContain(String(someone(44).phone));
    expect((current.json() as { stops: object[] }).stops).toEqual([
      expect.objectContaining({ planning: expect.anything() as unknown }),
    ]);
    const calls = await otherRider.client.get(`${API}/recipient-confirmations`);
    expect(calls.status, calls.text).toBe(200);
    expect((calls.json() as { items: unknown[] }).items).toEqual([]);
  });

  // Break caught: a run of another hub read, listed or changed by an officer of this one.
  it('keeps a run to the staff of its hub', async () => {
    const made = await orders([someone(45)]);
    const { run, etag } = await opened(made);
    const read403 = await outsider.client.get(`${RUNS}/${run.id}`);
    expect(read403.status).toBe(403);
    expect(problem(read403).code).toBe('HUB_SCOPE_VIOLATION');
    expect(
      (
        await reorder(
          run.id,
          (run.stops ?? []).map((s) => s.id),
          etag,
          randomUUID(),
          outsider,
        )
      ).status,
    ).toBe(403);
    expect((await assign(run.id, rider.id, etag, outsider)).status).toBe(403);
    expect((await officer.client.get(`${RUNS}/${randomUUID()}`)).status).toBe(404);
    const listed = await outsider.client.get(RUNS);
    expect((listed.json() as { items: Run[] }).items).toEqual([]);
  });

  // Break caught: a list filter ignored, or the unassigned drafts lost from view.
  // AC-SLICE-002-51: clause: unassigned work stays visible.
  it('lists the runs by day, state and whether they have a rider', async () => {
    const made = await orders([someone(46, { date: days.nextDay })]);
    const response = await create(officer, {
      order_ids: made,
      service_date: days.nextDay,
      priority_reason: 'Only this one is ready to go',
    });
    expect(response.status, response.text).toBe(201);
    const id = (response.json() as Run).id;
    const list = async (query: string): Promise<Run[]> => {
      const answered = await officer.client.get(`${RUNS}?${query}`);
      expect(answered.status, answered.text).toBe(200);
      return (answered.json() as { items: Run[] }).items;
    };
    expect(
      (await list(`service_date=${days.nextDay}&unassigned=true`)).some((run) => run.id === id),
    ).toBe(true);
    expect((await list(`service_date=${days.day}`)).some((run) => run.id === id)).toBe(false);
    expect((await list(`state=CANCELLED`)).some((run) => run.id === id)).toBe(false);
    expect(
      (await list(`service_date=${days.nextDay}&unassigned=false`)).some((run) => run.id === id),
    ).toBe(false);
    expect((await list(`service_date=${days.nextDay}`)).find((run) => run.id === id)).toMatchObject(
      { parcel_count: 1 },
    );
  });
});
