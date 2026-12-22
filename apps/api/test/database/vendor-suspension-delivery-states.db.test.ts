import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed, hubWorksOn } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  staffReads,
  starts,
  type RunFacts,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import type { ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part G1 (the owner's order of 21 December 2026): `AC-VSUSP-04` and `AC-VSUSP-09` of SLICE-008, which were *fixture verified* because no delivery run made an order in the states they name, **re-proved
 * through the routes of the delivery day**. A vendor's orders reach their states by the platform and never by a write of the state: `READY_FOR_DISPATCH` by the officer's call that confirms the recipient, `ASSIGNED` by the rider's
 * receipt of an approved load, `OUT_FOR_DELIVERY` by the assigned rider's own start of the run. The suspension is the real `suspendVendor`, the holds are read from the real worklist (`listVendorSuspensionHolds`) and from a
 * second connection (`observe()`), and the disposition is the real `decideHeldParcelDisposition`.
 *
 * **What is real:** the run's creation, its rider, its release, the rider's calls, the rider's receipt (`acknowledgeDeliveryRunLoad`), the rider's start (`startDeliveryRun`), the suspension, the worklist and the disposition.
 * **What stays fixture, and where each stands labelled:**
 *  - **FIXTURE-ONLY AUTHORITY.** `dispatch.run.dispatch` is granted to no bundle (the owner's decision), so the one act that needs it, the officer's **approval** of the load, is made by an officer who holds a fixture bundle
 *    (`bundleThatApproves` of `support/load-approvals.ts`, a copy of Operations Staff with that key added). It is used in one place (`receivedRun`) and by no act of the suspension or of the disposition; the receipt and the
 *    start are the rider's own acts and need none.
 *  - **FIXTURE-ONLY: the DELIVERED order.** No doorstep completion exists (the door is `SLICE-003`'s) and none is built here, so the one order of the scene that no route can make is arranged past the flow's guards for one
 *    statement, as `vendor-suspension-routes.db.test.ts` arranges its orders. It is `PREPAID` and not `CLOSED` (that file's is both, and the hold function leaves out a closed order as well as a delivered one), so that the
 *    delivered state alone is what keeps it from being held.
 *  - The vendor, the pickup run handed over, the check-in and the itemization of the parcels (the database's own functions, `doorstepOrders`) and the rider's handset (`arrangedRider`) are the fixtures every test of the
 *    delivery day uses.
 *
 * **What the hold records, and what it does not.** `custody_location` is `With a rider` for an order `ASSIGNED` or `OUT_FOR_DELIVERY` and null where the responsible hub holds it (the contract's `HeldItem`; migration 0150): it
 * names neither the rider nor the run, and this file asserts what the contract and the function say. The truth of that text is read from the platform's own records (the stop's run, the receipt's parcel), never from the hold.
 *
 * **The disposition the rules accept for an item at rider custody is `CONTINUE_HOLD`**, the one the operation has: a return to the vendor is refused for every held item until the return record exists (it is `SLICE-006`'s), and
 * this file shows that refusal on the item with the rider; no return and no release of a hold is made or invented.
 *
 * **A closed day (decision 5 of 22 December 2026):** the run of each case is made through the planning route for today, which the hub refuses on a day it does not work (`SERVICE_DATE_NOT_PERMITTED`, `not_operating`), so **each of its four cases defers itself first, with its reason (`deferWhileTheHubIsClosed`), on such a day, and the two worlds they share are not built on it**; on every other day they run. A deferral is a skipped case, never a pass, and it takes part again by itself.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/vendor-suspension-delivery-states.db.test.ts`
 */
const ORGANISATIONS = `${API}/vendor-organizations`;
const HOLDS = `${API}/vendor-suspension-holds`;
const RUNS = `${API}/delivery-runs`;
const POOL = `${API}/ready-pool`;
const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
/** What the hold of an item with a rider says (the contract's `HeldItem`): the order is `ASSIGNED` or `OUT_FOR_DELIVERY`. */
const WITH_A_RIDER = 'With a rider';

let routes: VendorRoutes;
let days: ManifestDays;
let officer: Actor;
let seniorA: Actor;
let seniorB: Actor;
let admin: Actor;
let approver: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  // Authorised at the second hub alone: the Senior Ops of AC-VSUSP-09's denial.
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
  // FIXTURE-ONLY AUTHORITY: no seeded bundle holds `dispatch.run.dispatch`; this officer holds a fixture bundle that does, and approves a load with it and does nothing else.
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

// ---- the arrangement: the routes of the delivery day ----------------------------------------------------------------------

type Loads = ReturnType<typeof loadArrangements>;

/**
 * A run of the delivery day made by its own routes, to the rider's receipt: the readiness of a rider (the real route), the draft, its rider and its release for calls (the real routes), the rider's calls that confirm each
 * parcel, **the approval (FIXTURE-ONLY AUTHORITY: made by the fixture approver, the one act that needs `dispatch.run.dispatch`)** and the rider's own receipt of the approved load, which makes each order `ASSIGNED`.
 */
async function receivedRun(
  loads: Loads,
  orders: readonly string[],
): Promise<{ rider: ArrangedRider; run: string }> {
  const { rider, registration } = await loads.checkedIn();
  const created = await officer.client.post(
    RUNS,
    { order_ids: orders, service_date: days.today },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(created.status, created.text).toBe(201);
  const run = created.json() as RunFacts;
  const assigned = await officer.client.post(
    `${RUNS}/${run.id}/assign-rider`,
    { rider_id: rider.id },
    { origin: OPS, headers: { 'If-Match': created.header('etag') ?? '' } },
  );
  expect(assigned.status, assigned.text).toBe(200);
  const released = await officer.client.post(
    `${RUNS}/${run.id}/release`,
    {},
    {
      origin: OPS,
      headers: { 'If-Match': assigned.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(released.status, released.text).toBe(200);
  for (const order of orders) await loads.called(rider, order, { outcome: 'confirmed' });
  const stops = (await staffReads(seniorA, run.id)).run.stops?.map((stop) => stop.id) ?? [];
  // FIXTURE-ONLY AUTHORITY: the approval is the fixture approver's.
  const approved = await approvedLoad(
    { rider, registration, run: { id: run.id, stops }, orders },
    approver,
    seniorA,
  );
  const received = await acknowledged(rider, approved);
  expect(received.status, received.text).toBe(200);
  return { rider, run: run.id };
}

/** The rider's own start of a received run: the order of each parcel becomes `OUT_FOR_DELIVERY` by this act and by none other. */
async function startedByItsRider(received: { rider: ArrangedRider; run: string }): Promise<void> {
  const started = await starts(received.rider, received.run);
  expect(started.status, started.text).toBe(200);
}

/**
 * FIXTURE-ONLY: a `DELIVERED` order. No doorstep completion exists and none is built here, so the order is arranged past the flow's guards for one statement (the replica role switches the triggers and the keys of the
 * administrator's own session off, and is put back), as `vendor-suspension-routes.db.test.ts` arranges its orders. It is `PREPAID`, not `CLOSED`: its delivered state alone keeps it from being held.
 */
async function deliveredFixture(vendor: ArrangedVendor): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, commercial_state, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id, locked_price_minor, locked_at, payer_allocation)
       values ($1, $2, $3, $4, 'DELIVERED', 'PREPAID', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $5, false, 'DOORSTEP', '{}'::jsonb,
          $6, $5, $7, 3500, clock_timestamp(), '{"payer_intent":"SENDER_PAYS_FULL","sender_minor":3500,"recipient_minor":0}'::jsonb)`,
      [
        id,
        `ORD-${id.slice(0, 6).toUpperCase()}`,
        randomUUID(),
        HUB_A,
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return id;
}

// ---- what the platform's own records say ------------------------------------------------------------------------------------

const stateOf = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ fulfilment_state: string }>(`select fulfilment_state from "order" where id = $1`, [
      order,
    ])
  )[0]?.fulfilment_state;
const hubOf = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ responsible_hub_id: string }>(
      `select responsible_hub_id from "order" where id = $1`,
      [order],
    )
  )[0]?.responsible_hub_id;
const runState = async (run: string): Promise<string | undefined> =>
  (await rows<{ state: string }>(`select state from delivery_run where id = $1`, [run]))[0]?.state;

/** Where the records say an order is: on no run, on a run received and not left, or on a run in progress whose parcel has departed. */
async function placeOf(order: string): Promise<{ run: string | null; departed: boolean | null }> {
  const [stop] = await rows<{ run_state: string; departed_at: string | null }>(
    `select r.state as run_state, p.departed_at
       from delivery_stop s
       join delivery_run r on r.id = s.delivery_run_id
       left join delivery_run_receipt q on q.delivery_run_id = r.id
       left join delivery_run_receipt_parcel p on p.receipt_id = q.id and p.order_id = s.order_id
      where s.order_id = $1`,
    [order],
  );
  return stop === undefined
    ? { run: null, departed: null }
    : { run: stop.run_state, departed: stop.departed_at !== null };
}

/** Every row of the delivery that a hold must leave as it was: the order, its run, the run's stops and the parcels of its receipt. */
const deliveryOf = async (order: string, run: string) => ({
  order: await rows(`select * from "order" where id = $1`, [order]),
  run: await rows(`select * from delivery_run where id = $1`, [run]),
  stops: await rows(`select * from delivery_stop where delivery_run_id = $1 order by id`, [run]),
  parcels: await rows(
    `select p.* from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 order by p.order_id`,
    [run],
  ),
});

interface HoldRow {
  readonly order_id: string;
  readonly state: string;
  readonly custody_location: string | null;
  readonly responsible_hub_id: string;
}
const holdsOf = (vendor: ArrangedVendor) =>
  rows<HoldRow>(
    `select order_id, state, custody_location, responsible_hub_id from vendor_suspension_hold where vendor_organization_id = $1 order by order_id`,
    [vendor.row.organizationId],
  );
const eventsOf = (code: string, vendor: ArrangedVendor) =>
  rows<{
    enhanced: boolean;
    note: string | null;
    responsible_hub_id: string | null;
    detail: Record<string, unknown> | null;
  }>(
    `select enhanced, note, responsible_hub_id, detail from audit_event where event_code = $1 and vendor_organization_id = $2 order by recorded_at, id`,
    [code, vendor.row.organizationId],
  );
const eventCount = async (vendor: ArrangedVendor): Promise<number> =>
  Number(
    (
      await rows<{ n: string }>(
        `select count(*) as n from audit_event where vendor_organization_id = $1`,
        [vendor.row.organizationId],
      )
    )[0]?.n,
  );

// ---- the routes of the suspension -----------------------------------------------------------------------------------------

interface Item {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly custody_location: string | null;
  readonly state: string;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly version: string;
}

/** The real `suspendVendor`, on the version of the organisation as the Platform Admin reads it. */
async function suspend(actor: Actor, vendor: ArrangedVendor): Promise<TestResponse> {
  const read = await admin.client.get(`${ORGANISATIONS}/${vendor.row.organizationId}`);
  expect(read.status, read.text).toBe(200);
  return actor.client.post(
    `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
    { grounds: 'NON_PAYMENT_OVERDUE', reason: 'Six weeks unpaid' },
    { origin: OPS, headers: { 'If-Match': read.header('etag') ?? '' } },
  );
}
/** The worklist of a hub: the items it answers for, read as the officer reads them. */
const itemsOf = async (actor: Actor): Promise<Item[]> => {
  const response = await actor.client.get(`${HOLDS}?page_size=100`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: Item[] }).items;
};
const itemFor = async (actor: Actor, order: string): Promise<Item> => {
  const found = (await itemsOf(actor)).find((item) => item.order_id === order);
  if (found === undefined) throw new Error('The item is not in the worklist');
  return found;
};
const REASON = 'Keep it with the rider until they settle';
/** The real `decideHeldParcelDisposition`, on the version of the item as it was read. */
const decide = (
  actor: Actor,
  item: Item,
  body: unknown = { outcome: 'CONTINUE_HOLD', reason: REASON },
): Promise<TestResponse> =>
  actor.client.post(`${HOLDS}/${item.id}/disposition`, body, {
    origin: OPS,
    headers: { 'If-Match': item.version },
  });

// ---- AC-VSUSP-04 -----------------------------------------------------------------------------------------------------------

describe('AC-VSUSP-04: every non-terminal item of a suspended vendor is held and located, on orders the routes of the delivery day made', () => {
  let vendor: ArrangedVendor;
  let ready: string;
  let assigned: string;
  let out: string;
  let delivered: string;
  let suspended: TestResponse;

  beforeAll(async () => {
    // A day the hub does not work builds nothing: every case below defers itself first (decision 5 of 22 December 2026).
    if (!hubWorksOn(days.today)) return;
    vendor = await routes.vendor();
    const loads = loadArrangements(routes, vendor, days, officer);
    // One closed intake of three parcels. The first is promised for a later day, as the officer's calls before the day are (`recipient-calls`), and is put on no run, so that it stays in the pool.
    const orders = await doorstepOrders(routes, vendor, days, [
      loads.parcel({ ...recipientPays, date: days.day }),
      loads.parcel(recipientPays),
      loads.parcel(recipientPays),
    ]);
    ready = orders[0] ?? '';
    assigned = orders[1] ?? '';
    out = orders[2] ?? '';
    // REAL: the officer's call that confirms the recipient clears the order: `READY_FOR_DISPATCH`, in the pool, on no run.
    await loads.called(officer, ready, { outcome: 'confirmed' });
    // REAL: a run received by its rider (`ASSIGNED`), and a second that its rider has gone on to start (`OUT_FOR_DELIVERY`).
    const received = await receivedRun(loads, [assigned]);
    const departing = await receivedRun(loads, [out]);
    await startedByItsRider(departing);
    // FIXTURE-ONLY: no route makes this order.
    delivered = await deliveredFixture(vendor);

    // The Given, read from the platform's own records before the act: each order is in its state and in the place its state says. The states are the routes' own; the one state written is the delivered order's, above.
    expect(await stateOf(ready)).toBe('READY_FOR_DISPATCH');
    expect(await stateOf(assigned)).toBe('ASSIGNED');
    expect(await stateOf(out)).toBe('OUT_FOR_DELIVERY');
    expect(await stateOf(delivered)).toBe('DELIVERED');
    expect(await placeOf(ready)).toEqual({ run: null, departed: null });
    expect(await placeOf(assigned)).toEqual({ run: 'DISPATCHED', departed: false });
    expect(await placeOf(out)).toEqual({ run: 'IN_PROGRESS', departed: true });
    expect(await runState(received.run)).toBe('DISPATCHED');
    const pool = await officer.client.get(`${POOL}?service_date=${days.day}&page_size=100`);
    expect(pool.status, pool.text).toBe(200);
    expect(
      (pool.json() as { items: { order_id: string; confirmation_state: string }[] }).items.find(
        (entry) => entry.order_id === ready,
      ),
    ).toMatchObject({ confirmation_state: 'CONFIRMED' });

    // The act: a Senior Ops of the hub that answers for the vendor suspends it.
    suspended = await suspend(seniorA, vendor);
  }, 240_000);

  it('holds the order that is ready, the one assigned and the one out for delivery: each accountable to the hub that answers for it, and located where it actually is', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    expect(outcomeOf(suspended)).toEqual([200, undefined]);
    const holds = await holdsOf(vendor);
    const hold = (order: string) => holds.find((each) => each.order_id === order);

    // Each hold is `HELD` and records the hub accountable for the item: the order's own hub, which says nothing of where the parcel is.
    for (const order of [ready, assigned, out]) {
      expect(hold(order)).toMatchObject({ state: 'HELD', responsible_hub_id: await hubOf(order) });
      expect(hold(order)?.responsible_hub_id).toBe(HUB_A);
    }
    // And where it actually is: with no finer place for the item the hub holds, and with a rider for the other two, never a hub.
    expect(hold(ready)?.custody_location).toBeNull();
    expect(hold(assigned)?.custody_location).toBe(WITH_A_RIDER);
    expect(hold(out)?.custody_location).toBe(WITH_A_RIDER);
    expect(hold(out)?.custody_location).not.toBe(HUB_A);

    // The real worklist says what the database holds.
    const listed = (await itemsOf(seniorA)).filter(
      (item) => item.vendor_organization_id === vendor.row.organizationId,
    );
    const shown = (each: {
      order_id: string;
      state: string;
      custody_location: string | null;
      responsible_hub_id: string;
    }): string =>
      [each.order_id, each.state, each.custody_location ?? 'none', each.responsible_hub_id].join(
        ' ',
      );
    expect(listed.map(shown).sort()).toEqual(holds.map(shown).sort());
    // And it was not the suspension that moved any of them: the orders are as the routes left them.
    expect(await stateOf(ready)).toBe('READY_FOR_DISPATCH');
    expect(await stateOf(assigned)).toBe('ASSIGNED');
    expect(await stateOf(out)).toBe('OUT_FOR_DELIVERY');
  });

  it('holds none for a DELIVERED order, and no hold but those three (fixture-only: no doorstep completion exists to make the order)', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    expect(outcomeOf(suspended)).toEqual([200, undefined]);
    // FIXTURE-ONLY: `delivered` is arranged by the test kit. It is PREPAID, not CLOSED, so only its delivered state keeps it from being held.
    expect(await stateOf(delivered)).toBe('DELIVERED');
    expect((await holdsOf(vendor)).map((each) => each.order_id).sort()).toEqual(
      [ready, assigned, out].sort(),
    );
    expect(
      await rows(`select 1 from vendor_suspension_hold where order_id = $1`, [delivered]),
    ).toEqual([]);
    expect((await itemsOf(seniorA)).map((item) => item.order_id)).not.toContain(delivered);
    expect((await itemsOf(admin)).map((item) => item.order_id)).not.toContain(delivered);
    expect((await eventsOf('vendor.suspension.created', vendor))[0]?.detail).toMatchObject({
      items_held: 3,
    });
  });
});

// ---- AC-VSUSP-09 -----------------------------------------------------------------------------------------------------------

describe('AC-VSUSP-09: a disposition is refused outside the hub that answers for the item, though the parcel is with a rider on a run in progress', () => {
  let vendor: ArrangedVendor;
  let order: string;
  let run: string;
  let item: Item;
  /** The delivery as the routes left it, read before the suspension: neither the suspension nor a disposition may move any of it. */
  let delivery: Awaited<ReturnType<typeof deliveryOf>>;
  /** The vendor's audit events once it is suspended and before any disposition. */
  let eventsBefore: number;

  beforeAll(async () => {
    // A day the hub does not work builds nothing: every case below defers itself first (decision 5 of 22 December 2026).
    if (!hubWorksOn(days.today)) return;
    vendor = await routes.vendor();
    const loads = loadArrangements(routes, vendor, days, officer);
    const [made = ''] = await doorstepOrders(routes, vendor, days, [loads.parcel(recipientPays)]);
    order = made;
    // REAL: the run is received by its rider and started by it (the approval alone is the fixture authority, in `receivedRun`).
    const received = await receivedRun(loads, [order]);
    await startedByItsRider(received);
    run = received.run;
    delivery = await deliveryOf(order, run);
    // The act: the Platform Admin suspends the vendor; the item is read as the hub that answers for it reads it.
    expect(outcomeOf(await suspend(admin, vendor))).toEqual([200, undefined]);
    item = await itemFor(seniorA, order);
    eventsBefore = await eventCount(vendor);
  }, 240_000);

  // The two tests below take the same hold in this order: the refusal leaves it as it was, which is what lets the acceptance that follows use the version it was read at.
  it('refuses a Senior Ops authorised at the second hub alone with PERMISSION_DENIED, and the hold stays HELD with nothing written', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    // The Given: the order is accountable to the first hub; its hold records rider custody; its run is in progress and the parcel has left with the rider.
    expect(await hubOf(order)).toBe(HUB_A);
    expect(item).toMatchObject({
      order_id: order,
      state: 'HELD',
      responsible_hub_id: HUB_A,
      custody_location: WITH_A_RIDER,
      decided_at: null,
      decision_reason: null,
    });
    expect(await stateOf(order)).toBe('OUT_FOR_DELIVERY');
    expect(await runState(run)).toBe('IN_PROGRESS');
    expect(await placeOf(order)).toEqual({ run: 'IN_PROGRESS', departed: true });

    // The second hub's Senior Ops holds the key (its own worklist answers, `itemsOf` asserts it) and has none of this item: the hub, and not the key or the request, is what refuses it.
    expect((await itemsOf(seniorB)).map((each) => each.order_id)).not.toContain(order);

    const denied = await decide(seniorB, item);

    expect(outcomeOf(denied)).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await seniorB.client.get(`${HOLDS}/${item.id}`))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    // The hold stays HELD, as the first hub reads it and as the database holds it; nothing was decided, written or audited, and the delivery was not touched.
    expect(await itemFor(seniorA, order)).toEqual(item);
    expect(
      await rows(
        `select state, decided_by, decided_at, decision_reason from vendor_suspension_hold where id = $1`,
        [item.id],
      ),
    ).toEqual([{ state: 'HELD', decided_by: null, decided_at: null, decision_reason: null }]);
    expect(await eventsOf('vendor.held_parcel.decided', vendor)).toEqual([]);
    expect(await eventCount(vendor)).toBe(eventsBefore);
    expect(await deliveryOf(order, run)).toEqual(delivery);
  });

  it('accepts the Senior Ops of the hub that answers for it: it continues the hold, which stays HELD, though the parcel is with the rider (the return to the vendor is refused, and nothing is returned or released)', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    // The existing rules, on this item: a return is refused for every held item until the return record exists, whoever the officer is and wherever the parcel is, and writes nothing.
    const returned = await decide(seniorA, item, {
      outcome: 'RETURN_TO_VENDOR',
      reason: 'Send it back',
    });
    expect(outcomeOf(returned)).toEqual([409, 'STATE_CONFLICT']);
    expect(returned.json()).toMatchObject({ details: { rule: 'return_not_available' } });
    expect(await itemFor(seniorA, order)).toEqual(item);
    expect(await eventCount(vendor)).toBe(eventsBefore);
    expect(await deliveryOf(order, run)).toEqual(delivery);

    // The same request that the second hub's officer was refused, by the first hub's officer, is accepted.
    const decided = await decide(seniorA, item);

    expect(outcomeOf(decided)).toEqual([200, undefined]);
    const after = decided.json() as Item;
    expect(after).toMatchObject({
      id: item.id,
      order_id: order,
      state: 'HELD',
      responsible_hub_id: HUB_A,
      custody_location: WITH_A_RIDER,
      decision_reason: REASON,
    });
    expect(after.decided_at).not.toBeNull();
    expect(after.version).not.toBe(item.version);
    expect(await itemFor(seniorA, order)).toEqual(after);
    // One enhanced event, in the accountable hub's name, that says where the item physically is and that the hold has no expiry.
    const written = await eventsOf('vendor.held_parcel.decided', vendor);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      enhanced: true,
      note: REASON,
      responsible_hub_id: HUB_A,
      detail: { outcome: 'CONTINUE_HOLD', custody_location: WITH_A_RIDER, expires: false },
    });
    // The rider is not recalled and the parcel is not returned: the order, the run, the stop and the receipt are exactly as the routes left them, and no order is returning to its vendor.
    expect(await deliveryOf(order, run)).toEqual(delivery);
    expect(await stateOf(order)).toBe('OUT_FOR_DELIVERY');
    expect(await runState(run)).toBe('IN_PROGRESS');
    expect(
      await rows(
        `select 1 from "order" where vendor_organization_id = $1 and fulfilment_state in ('RETURN_TO_VENDOR_IN_PROGRESS', 'RETURNED_TO_VENDOR')`,
        [vendor.row.organizationId],
      ),
    ).toEqual([]);
  });
});
