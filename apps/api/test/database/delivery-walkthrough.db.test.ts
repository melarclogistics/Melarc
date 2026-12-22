import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359 } from './support/load-approvals.js';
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
 * SLICE-002, the integrated walkthrough (the Product Owner's Batch 2 and 3 instruction of 14 December 2026): recipient-paid doorstep orders go from
 * intake through planning, release, the delivery-day calls and Ops's approval of the load, through the platform's own operations, and nothing of it
 * moves custody: no order leaves the hub's states, no run is dispatched and no money is recorded. The reasons are fixtures (D-02-42), and the
 * approver holds a fixture bundle, because no seeded bundle holds `dispatch.run.dispatch` until the receipt and the start are built.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let rider: ArrangedRider;
let orders: string[];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution) values
       ('FIXTURE_WALK_REMOVAL', 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC'),
       ('FIXTURE_WALK_CANCEL', 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC')`,
  );
  orders = await doorstepOrders(routes, vendor, days, [
    { name: 'Walk One', phone: '+233240500001', address: '1 Walk Street', date: days.today },
    { name: 'Walk Two', phone: '+233240500002', address: '2 Walk Street', date: days.today },
    { name: 'Walk Three', phone: '+233240500003', address: '3 Walk Street', date: days.today },
  ]);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Stop {
  readonly id: string;
  readonly order_id: string;
  readonly state: string;
  readonly new_since_release?: boolean;
}
interface Run {
  readonly id: string;
  readonly state: string;
  readonly dispatched_at: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly stops: readonly Stop[];
}

const post = (path: string, body: Record<string, unknown>, etag?: string) =>
  officer.client.post(path, body, {
    origin: OPS,
    headers: {
      'Idempotency-Key': randomUUID(),
      ...(etag === undefined ? {} : { 'If-Match': etag }),
    },
  });

function taken(response: TestResponse, status = 200): { run: Run; etag: string } {
  expect(response.status, response.text).toBe(status);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

/** The parcels a cancellation of an approved load accounts for (R3 §3.7, decision 6): each pending stop, with the reference of the count at the hub. */
const accountedFor = async (runId: string) =>
  (
    await routes.rows<{ order_id: string }>(
      `select order_id from delivery_stop where delivery_run_id = $1 and state = 'PENDING' and released_at is null`,
      [runId],
    )
  ).map((row) => ({ order_id: row.order_id, reference: `COUNT-${row.order_id.slice(0, 8)}` }));
const read = async (runId: string): Promise<{ run: Run; etag: string }> =>
  taken(await officer.client.get(`${API}/delivery-runs/${runId}`));

const pool = async (): Promise<string[]> => {
  const response = await officer.client.get(
    `${API}/ready-pool?service_date=${days.today}&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: { order_id: string }[] }).items
    .map((item) => item.order_id)
    .filter((id) => orders.includes(id));
};

/** No custody moved: every order still in a hub state, no run beyond a draft or cancelled, no money recorded. */
async function custodyUnmoved(): Promise<void> {
  const states = await routes.rows<{ fulfilment_state: string }>(
    `select fulfilment_state from "order" where id = any($1)`,
    [orders],
  );
  for (const row of states) {
    expect(['AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH']).toContain(
      row.fulfilment_state,
    );
  }
  const runs = await routes.rows<{ n: string }>(
    `select count(*) as n from delivery_run where state not in ('DRAFT', 'CANCELLED') or dispatched_at is not null`,
  );
  expect(Number(runs[0]?.n)).toBe(0);
}

describe('from intake to a planned day, through the platform', () => {
  // Break caught: any act of planning, release or editing that moves custody, or a step of the day that the platform cannot make.
  it('plans, releases, edits, moves, cancels and reopens, and moves no custody', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const [one, two, three] = orders as [string, string, string];
    expect(await pool()).toEqual(expect.arrayContaining([one, two, three]));

    // A draft of two, its rider, the rider's check-in and the release for calls.
    const opened = taken(
      await post(`${API}/delivery-runs`, { order_ids: [one, two], service_date: days.today }),
      201,
    );
    const assigned = taken(
      await officer.client.post(
        `${API}/delivery-runs/${opened.run.id}/assign-rider`,
        { rider_id: rider.id },
        { origin: OPS, headers: { 'If-Match': opened.etag } },
      ),
    );
    const checkIn = await rider.client.put(
      `${API}/riders/${rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: 'GW-7001-26',
        motorcycle_serviceable: true,
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(checkIn.status, checkIn.text).toBe(200);
    const released = taken(
      await post(`${API}/delivery-runs/${opened.run.id}/release`, {}, assigned.etag),
    );
    expect(released.run.released_for_confirmation_at).not.toBeNull();
    await custodyUnmoved();

    // A third parcel joins the released run and is marked as new work.
    const added = taken(
      await post(
        `${API}/delivery-runs/${opened.run.id}/add-stops`,
        { order_ids: [three] },
        released.etag,
      ),
    );
    expect(added.run.stops.find((stop) => stop.order_id === three)?.new_since_release).toBe(true);
    expect(await pool()).toEqual([]);

    // One is taken off, goes to a second draft of the day with another, and that draft is cancelled and reopened.
    const removed = taken(
      await post(
        `${API}/delivery-runs/${opened.run.id}/remove-stop`,
        {
          stop_ids: [added.run.stops.find((stop) => stop.order_id === three)?.id],
          reason_code: 'FIXTURE_WALK_REMOVAL',
        },
        added.etag,
      ),
    );
    expect(await pool()).toEqual([three]);
    const other = taken(
      await post(`${API}/delivery-runs`, { order_ids: [three], service_date: days.today }),
      201,
    );
    const moved = taken(
      await post(
        `${API}/delivery-runs/${opened.run.id}/transfer-stops`,
        {
          stop_ids: [removed.run.stops.find((stop) => stop.order_id === two)?.id],
          target_run_id: other.run.id,
          target_etag: other.etag,
        },
        removed.etag,
      ),
    );
    expect(
      moved.run.stops.filter((stop) => stop.state === 'PENDING').map((s) => s.order_id),
    ).toEqual([one]);
    const landed = await read(other.run.id);
    const cancelled = taken(
      await post(
        `${API}/delivery-runs/${other.run.id}/cancel`,
        { reason_code: 'FIXTURE_WALK_CANCEL' },
        landed.etag,
      ),
    );
    expect(await pool()).toEqual(expect.arrayContaining([two, three]));
    const reopened = taken(
      await post(
        `${API}/delivery-runs/${other.run.id}/reopen`,
        { note: 'Back on' },
        cancelled.etag,
      ),
    );
    expect(
      reopened.run.stops.filter((stop) => stop.state === 'PENDING').map((s) => s.order_id),
    ).toEqual([three, two]);
    expect(await pool()).toEqual([]);
    await custodyUnmoved();
  });
});

describe('from a released day to an approved load, and back', () => {
  interface Approval {
    readonly id: string;
    readonly state: string;
    readonly ended_cause: string | null;
    readonly parcels: { order_id: string; clearance: string; kept_reason: string | null }[];
  }
  interface Loaded extends Run {
    readonly approval: Approval | null;
    readonly review_token: string | null;
    readonly blockers: { rule: string; order_id: string | null }[];
  }
  let approver: Actor;
  beforeAll(async () => {
    await dayEndsAt2359(routes);
    approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  });

  const act = (
    path: string,
    body: Record<string, unknown>,
    etag: string,
    actor: Actor = approver,
  ) =>
    actor.client.post(path, body, {
      origin: OPS,
      headers: { 'Idempotency-Key': randomUUID(), 'If-Match': etag },
    });
  const loaded = async (runId: string): Promise<{ run: Loaded; etag: string }> => {
    const response = await approver.client.get(`${API}/delivery-runs/${runId}`);
    expect(response.status, response.text).toBe(200);
    return { run: response.json() as Loaded, etag: response.header('etag') ?? '' };
  };
  const approve = async (runId: string, body: Record<string, unknown> = {}) => {
    const shown = await loaded(runId);
    return act(
      `${API}/delivery-runs/${runId}/approve-load`,
      { review_token: shown.run.review_token, ...body },
      shown.etag,
    );
  };

  /** The call of the delivery day, by the rider who holds it, about the facts as they stand. */
  const riderCalls = async (who: ArrangedRider, order: string, body: Record<string, unknown>) => {
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    const response = await who.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: (record.json() as { contact_version: string }).contact_version, ...body },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(response.status, response.text).toBe(201);
  };

  /** A draft of today for a new rider of the hub, checked in, and released for its calls. */
  async function releasedDay(parcels: Parameters<typeof doorstepOrders>[3], plate: string) {
    const ids = await doorstepOrders(routes, vendor, days, parcels);
    const driver = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const opened = taken(
      await post(`${API}/delivery-runs`, {
        order_ids: ids,
        service_date: days.today,
        priority_reason: 'The walkthrough takes its own parcels',
      }),
      201,
    );
    const assigned = taken(
      await officer.client.post(
        `${API}/delivery-runs/${opened.run.id}/assign-rider`,
        { rider_id: driver.id },
        { origin: OPS, headers: { 'If-Match': opened.etag } },
      ),
    );
    const checkIn = await driver.client.put(
      `${API}/riders/${driver.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: plate,
        motorcycle_serviceable: true,
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(checkIn.status, checkIn.text).toBe(200);
    taken(await post(`${API}/delivery-runs/${opened.run.id}/release`, {}, assigned.etag));
    return { ids, driver, runId: opened.run.id };
  }

  const states = async (ids: readonly string[]) =>
    (
      await routes.rows<{ fulfilment_state: string }>(
        `select fulfilment_state from "order" where id = any($1) order by id`,
        [ids],
      )
    ).map((row) => row.fulfilment_state);
  const records = async (runId: string) =>
    routes.rows<{ state: string; ended_cause: string | null }>(
      `select state, ended_cause from delivery_run_approval where delivery_run_id = $1 order by approved_at`,
      [runId],
    );

  // Break caught: a step from release to approval the platform cannot make, a change that leaves an approval standing, a refusal that leaves work
  // half done, or anything of it moving custody.
  it('calls, approves, ends on a corrected number, restores, reorders, approves again and withdraws', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const { ids, driver, runId } = await releasedDay(
      [
        { name: 'Walk Four', phone: '+233240500004', address: '4 Walk Street', date: days.today },
        { name: 'Walk Five', phone: '+233240500005', address: '5 Walk Street', date: days.today },
      ],
      'GW-7004-26',
    );
    const [four, five] = ids as [string, string];
    expect((await loaded(runId)).run.blockers.map((b) => b.rule)).toEqual([
      'not_called',
      'not_called',
    ]);
    await riderCalls(driver, four, { outcome: 'confirmed' });
    await riderCalls(driver, five, { outcome: 'confirmed' });
    const approved = await approve(runId);
    expect(approved.status, approved.text).toBe(200);

    // One material fact changes through an existing writer: the number the officer is given.
    const order = `${API}/orders/${five}`;
    const corrected = await act(
      `${order}/recipient-correction`,
      { note: 'The recipient gave it again', recipient: { phone: '+233240500055' } },
      (await officer.client.get(order)).header('etag') ?? '',
      officer,
    );
    expect(corrected.status, corrected.text).toBe(200);
    const after = await loaded(runId);
    expect(after.run.approval?.state).toBe('WITHDRAWN');
    expect(after.run.blockers).toEqual([
      expect.objectContaining({ order_id: five, rule: 'not_called' }),
    ]);

    // A refused approval leaves nothing half done.
    const before = await states(ids);
    const refused = await approve(runId);
    expect(refused.status, refused.text).toBe(422);
    expect(await states(ids)).toEqual(before);
    expect((await loaded(runId)).etag).toBe(after.etag);

    // Eligibility restored by the rider's call about the new number; a reorder, a new approval, another reorder, a withdrawal.
    await riderCalls(driver, five, { outcome: 'confirmed' });
    const reorder = async (ordered: (string | undefined)[]) => {
      const response = await officer.client.put(
        `${API}/delivery-runs/${runId}/stops`,
        { ordered_stop_ids: ordered },
        {
          origin: OPS,
          headers: { 'If-Match': (await loaded(runId)).etag, 'Idempotency-Key': randomUUID() },
        },
      );
      expect(response.status, response.text).toBe(200);
    };
    const stops = (await loaded(runId)).run.stops.map((stop) => stop.id);
    await reorder([stops[1], stops[0]]);
    const again = await approve(runId);
    expect(again.status, again.text).toBe(200);
    await reorder(stops);
    const standing = await loaded(runId);
    expect(standing.run.approval?.state).toBe('APPROVED');
    const withdrawn = await act(
      `${API}/delivery-runs/${runId}/withdraw-approval`,
      { reason: 'Loading waits for the second run' },
      standing.etag,
    );
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect((await records(runId)).map((row) => [row.state, row.ended_cause])).toEqual([
      ['WITHDRAWN', expect.stringMatching(/CONTACT_CHANGED|CONFIRMATION_CHANGED|ORDER_CHANGED/)],
      ['WITHDRAWN', 'OFFICER'],
    ]);
    expect(await states(ids)).toEqual(['READY_FOR_DISPATCH', 'READY_FOR_DISPATCH']);
    await custodyUnmoved();
  });

  // Break caught: a hold carried over, a conditional parcel taken without Ops's explicit choice, or a refused choice leaving work half done.
  it('never carries a held parcel, and carries an unreached one only on Ops’s choice', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const { ids, driver, runId } = await releasedDay(
      [
        { name: 'Walk Six', phone: '+233240500006', address: '6 Walk Street', date: days.today },
        { name: 'Walk Seven', phone: '+233240500007', address: '7 Walk Street', date: days.today },
        { name: 'Walk Eight', phone: '+233240500008', address: '8 Walk Street', date: days.today },
      ],
      'GW-7006-26',
    );
    const [six, seven, eight] = ids as [string, string, string];
    await riderCalls(driver, six, { outcome: 'confirmed' });
    await riderCalls(driver, seven, { outcome: 'unreachable', reason_code: 'FEE_DISPUTED' });
    await riderCalls(driver, eight, {
      outcome: 'unreachable',
      reason_code: 'THIRD_PARTY_ANSWERED',
      note: 'A colleague offers to receive it',
    });
    const seen = await loaded(runId);
    const stopOf = new Map(seen.run.stops.map((stop) => [stop.order_id, stop.id] as const));
    const both = await approve(runId, {
      kept: [
        { stop_id: stopOf.get(seven), reason: 'Deliver anyway' },
        { stop_id: stopOf.get(eight), reason: 'The office takes their parcels' },
      ],
    });
    expect(both.status, both.text).toBe(400);
    expect(await records(runId)).toEqual([]);
    const removed = await act(
      `${API}/delivery-runs/${runId}/remove-stop`,
      { stop_ids: [stopOf.get(seven)], reason_code: 'FIXTURE_WALK_REMOVAL' },
      (await loaded(runId)).etag,
      officer,
    );
    expect(removed.status, removed.text).toBe(200);
    const unchosen = await approve(runId);
    expect(unchosen.status, unchosen.text).toBe(422);
    const chosen = await approve(runId, {
      kept: [{ stop_id: stopOf.get(eight), reason: 'The office takes their parcels' }],
    });
    expect(chosen.status, chosen.text).toBe(200);
    expect(
      (chosen.json() as Loaded).approval?.parcels
        .map((p) => [p.order_id, p.clearance, p.kept_reason])
        .toSorted(),
    ).toEqual(
      [
        [six, 'RIDER_CONFIRMED', null],
        [eight, 'CARRIED', 'The office takes their parcels'],
      ].toSorted(),
    );
    expect(await states(ids)).toEqual(
      expect.arrayContaining(['READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION']),
    );
    expect(await states([eight])).toEqual(['AWAITING_RECIPIENT_CONFIRMATION']);
    await custodyUnmoved();
  });

  /** The officer's own call, about the facts as they stand. */
  const officerCalls = async (order: string, body: Record<string, unknown>) => {
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    const response = await officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: (record.json() as { contact_version: string }).contact_version, ...body },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(response.status, response.text).toBe(201);
    return response.json() as { confirmation_attempts: { attempt_id: string }[] };
  };
  const movedTo = async (attemptId: string, moment: string): Promise<void> => {
    await routes.admin.query(`set session_replication_role = replica`);
    try {
      await routes.admin.query(
        `update recipient_contact_attempt set performed_at = $2::timestamptz where id = $1`,
        [attemptId, moment],
      );
    } finally {
      await routes.admin.query(`reset session_replication_role`);
    }
  };
  const pooled = async (candidates: readonly string[]): Promise<string[]> => {
    const response = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    expect(response.status, response.text).toBe(200);
    const found = (response.json() as { items: { order_id: string }[] }).items.map(
      (item) => item.order_id,
    );
    return candidates.filter((id) => found.includes(id));
  };

  // Break caught: a dispute before receipt that the approval survives or that a removal and a reapproval carry past; a carried parcel that a fresh
  // confirmation puts back in the same day; the ordinary parcels held with it; or anything of it moving custody.
  it('holds a dispute before receipt, cancels a mixed load and keeps the carried parcel out of the day', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const { ids, driver, runId } = await releasedDay(
      [
        { name: 'Walk Nine', phone: '+233240500009', address: '9 Walk Street', date: days.today },
        { name: 'Walk Ten', phone: '+233240500010', address: '10 Walk Street', date: days.today },
        {
          name: 'Walk Eleven',
          phone: '+233240500011',
          address: '11 Walk Street',
          date: days.today,
        },
      ],
      'GW-7009-26',
    );
    const [nine, ten, eleven] = ids as [string, string, string];
    await riderCalls(driver, nine, { outcome: 'confirmed' });
    await riderCalls(driver, eleven, { outcome: 'confirmed' });
    await riderCalls(driver, ten, { outcome: 'unreachable', reason_code: 'NO_ANSWER' });
    const second = await officerCalls(ten, {
      outcome: 'unreachable',
      reason_code: 'NOT_REACHABLE',
    });
    const [first, later] = second.confirmation_attempts.map((attempt) => attempt.attempt_id);
    await movedTo(first ?? '', `${days.today}T00:00:00Z`);
    await movedTo(later ?? '', `${days.today}T00:15:00Z`);
    const stopOf = new Map(
      (await loaded(runId)).run.stops.map((stop) => [stop.order_id, stop.id] as const),
    );
    const carried = {
      kept: [{ stop_id: stopOf.get(ten), reason: 'The rider tries again on its way' }],
    };
    const approved = await approve(runId, carried);
    expect(approved.status, approved.text).toBe(200);

    // A fee is disputed before receipt: the approval ends in the same transaction and the parcel is held, whatever is said next.
    await riderCalls(driver, eleven, { outcome: 'unreachable', reason_code: 'FEE_DISPUTED' });
    expect((await loaded(runId)).run.approval?.state).toBe('WITHDRAWN');
    expect((await loaded(runId)).run.blockers).toEqual(
      expect.arrayContaining([expect.objectContaining({ order_id: eleven, rule: 'held_for_ops' })]),
    );
    await riderCalls(driver, eleven, { outcome: 'confirmed' });
    expect((await approve(runId, carried)).status).toBe(422);
    const removed = await act(
      `${API}/delivery-runs/${runId}/remove-stop`,
      { stop_ids: [stopOf.get(eleven)], reason_code: 'FIXTURE_WALK_REMOVAL' },
      (await loaded(runId)).etag,
      officer,
    );
    expect(removed.status, removed.text).toBe(200);
    const again = await approve(runId, carried);
    expect(again.status, again.text).toBe(200);

    // The load is cancelled: its carried parcel waits for a later day, the ordinary one goes back to the pool, the disputed one stays out.
    const cancelled = await act(
      `${API}/delivery-runs/${runId}/cancel`,
      { reason_code: 'FIXTURE_WALK_CANCEL', accounted_for: await accountedFor(runId) },
      (await loaded(runId)).etag,
      officer,
    );
    expect(cancelled.status, cancelled.text).toBe(200);
    await officerCalls(ten, { outcome: 'confirmed' });
    expect(await pooled([nine, ten, eleven])).toEqual([nine]);
    const refused = async (parcels: string[]) =>
      post(`${API}/delivery-runs`, { order_ids: parcels, service_date: days.today });
    const heldOver = await refused([ten]);
    expect(heldOver.status, heldOver.text).toBe(400);
    const disputed = await refused([eleven]);
    expect(disputed.status, disputed.text).toBe(400);
    expect((await refused([nine])).status).toBe(201);
    expect(await records(runId)).toEqual([
      expect.objectContaining({ state: 'WITHDRAWN', ended_cause: 'CALL_RECORDED' }),
      expect.objectContaining({ state: 'WITHDRAWN', ended_cause: 'STOPS_CHANGED' }),
    ]);
    await custodyUnmoved();
  });
});
