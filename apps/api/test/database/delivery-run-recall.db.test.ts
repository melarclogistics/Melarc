import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  seniorBundleThatApproves,
} from './support/load-approvals.js';
import {
  acknowledged,
  acknowledges,
  approvedLoad,
  recalls,
  recorded,
  reports,
  staffReads,
  unreachedTwice,
  type Approved,
  type RecallFacts,
  type RunFacts,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task D2 part 2: the recall of a received load before its start (openapi.yaml `recallDeliveryRunLoad`; R3 §3.2; D-02-33, D-02-43, D-02-48; AC-SLICE-002-66; X104, X105,
 * X109). Real orders promised today, a released draft, the approval, the receipt and the real routes. **`dispatch.run.dispatch` is granted to no bundle**, so the officers here hold
 * fixture bundles (one at Senior Ops's tier, which holds a parcel as not recovered). The state-machine rows the recall uses are proposals: built before signature, proved in isolation.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let called: ReturnType<typeof loadArrangements>['called'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, confirmedRun, releasedRun, called, checkedIn } = loadArrangements(
    routes,
    vendor,
    days,
    officer,
  ));
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string; code: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

async function receivedLoad(count: number): Promise<Approved> {
  const ready = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  const approved = await approvedLoad(ready, approver, senior);
  const done = await acknowledged(ready.rider, approved);
  expect(done.status, done.text).toBe(200);
  return approved;
}

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const orderStates = async (orders: readonly string[]): Promise<Record<string, string>> =>
  Object.fromEntries(
    (
      await rows<{ id: string; fulfilment_state: string }>(
        `select id, fulfilment_state from "order" where id = any($1::uuid[])`,
        [orders],
      )
    ).map((row) => [row.id, row.fulfilment_state]),
  );
const custodyOf = (runId: string) =>
  rows<{
    order_id: string;
    state: string;
    resolution_reason_code: string | null;
    receipt_id: string;
  }>(
    `select order_id, state, resolution_reason_code, receipt_id from rider_cash_custody where delivery_run_id = $1 order by created_at, order_id`,
    [runId],
  );
const runRow = async (runId: string) =>
  (
    await rows<{ state: string; dispatched_at: string | null; assigned_rider_id: string | null }>(
      `select state, dispatched_at, assigned_rider_id from delivery_run where id = $1`,
      [runId],
    )
  )[0];
const receiptsOf = (runId: string) =>
  rows<{ id: string; state: string; parcel_count: number; recalled_at: string | null }>(
    `select id, state, parcel_count, recalled_at from delivery_run_receipt where delivery_run_id = $1 order by received_at`,
    [runId],
  );
const events = (code: string, runId: string) =>
  rows<{ actor_type: string; actor_id: string | null; detail: Record<string, unknown> | null }>(
    `select actor_type, actor_id, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );
const recallOf = async (
  officerReading: Actor,
  runId: string,
): Promise<RecallFacts | null | undefined> => (await staffReads(officerReading, runId)).run.recall;

describe('a recall in parts', () => {
  // Break caught (X104): a recall that restores a parcel before the hub verified it, loses the dispatch's history, or leaves an expectation unresolved.
  it('restores a confirmed parcel to ready and a conditional one to awaiting its call, each only once verified back, and keeps the history', async () => {
    const ready = await releasedRun([parcel(recipientPays), parcel(recipientPays)]);
    const [confirmedOrder, carriedOrder] = ready.orders as [string, string];
    await called(ready.rider, confirmedOrder, { outcome: 'confirmed' });
    await unreachedTwice(routes, called, officer, ready, carriedOrder);
    const approved = await approvedLoad(ready, approver, senior, [
      { stop_id: ready.run.stops[1] ?? '', reason: 'Known address' },
    ]);
    const received = await acknowledged(ready.rider, approved);
    expect(received.status, received.text).toBe(200);
    expect(await orderStates(ready.orders)).toEqual({
      [confirmedOrder]: 'ASSIGNED',
      [carriedOrder]: 'ASSIGNED',
    });
    const previous = await rows<{
      order_id: string;
      previous_fulfilment_state: string;
      conditional: boolean;
    }>(
      `select order_id, previous_fulfilment_state, conditional from delivery_run_receipt_parcel where receipt_id in (select id from delivery_run_receipt where delivery_run_id = $1)`,
      [ready.run.id],
    );
    expect(previous.find((row) => row.order_id === carriedOrder)).toMatchObject({
      previous_fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
      conditional: true,
    });
    expect(previous.find((row) => row.order_id === confirmedOrder)).toMatchObject({
      previous_fulfilment_state: 'READY_FOR_DISPATCH',
      conditional: false,
    });

    const outboxBefore = (await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n;
    // The first request opens the recall and freezes the load; nothing moves.
    const before = await staffReads(approver, ready.run.id);
    const opened = await recalls(approver, ready.run.id, {}, before.etag);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.header('etag')).not.toBe(before.etag);
    const openRun = opened.json() as RunFacts;
    expect(openRun.state).toBe('DISPATCHED');
    expect(openRun.recall).toMatchObject({ state: 'OPEN', completed_at: null });
    expect(openRun.recall?.parcels.map((each) => each.outcome)).toEqual(['PENDING', 'PENDING']);
    // The first parcel is verified back: the recall goes on, and the order is not moved before the whole recall is settled.
    const partial = await recalls(approver, ready.run.id, {
      verified: [{ order_id: confirmedOrder, reference: 'BIN-12' }],
    });
    expect(partial.status, partial.text).toBe(200);
    expect(
      (partial.json() as RunFacts).recall?.parcels.find((each) => each.order_id === confirmedOrder),
    ).toMatchObject({ outcome: 'VERIFIED', reference: 'BIN-12' });
    expect((partial.json() as RunFacts).state).toBe('DISPATCHED');
    expect(await orderStates(ready.orders)).toEqual({
      [confirmedOrder]: 'ASSIGNED',
      [carriedOrder]: 'ASSIGNED',
    });
    expect((await custodyOf(ready.run.id)).map((row) => row.state)).toEqual([
      'EXPECTED',
      'EXPECTED',
    ]);
    // The stale token of the request before is refused: the recall moved the run's `ETag`.
    const stale = await recalls(
      approver,
      ready.run.id,
      { verified: [{ order_id: carriedOrder, reference: 'BIN-13' }] },
      opened.header('etag') ?? '',
    );
    expect(stale.status, stale.text).toBe(409);
    expect(ruleOf(stale)).toBe('etag_mismatch');
    // The last parcel settles the recall, which completes in that request.
    const done = await recalls(approver, ready.run.id, {
      verified: [{ order_id: carriedOrder, reference: 'BIN-13' }],
    });
    expect(done.status, done.text).toBe(200);
    const run = done.json() as RunFacts;
    expect(run.state).toBe('DRAFT');
    expect(run.dispatched_at).toBeNull();
    expect(run.recall).toMatchObject({ state: 'COMPLETED' });
    expect(run.receipt).toMatchObject({ state: 'RECALLED' });
    expect(await orderStates(ready.orders)).toEqual({
      [confirmedOrder]: 'READY_FOR_DISPATCH',
      [carriedOrder]: 'AWAITING_RECIPIENT_CONFIRMATION',
    });
    // Both expectations are superseded and kept, the dispatch's history is kept: the receipt, the approval, the event.
    const custody = await custodyOf(ready.run.id);
    expect(custody).toHaveLength(2);
    expect(
      custody.every((row) => row.state === 'RESOLVED' && row.resolution_reason_code === 'RECALLED'),
    ).toBe(true);
    expect(await receiptsOf(ready.run.id)).toEqual([
      expect.objectContaining({ state: 'RECALLED', parcel_count: 2 }),
    ]);
    expect(
      (
        await rows<{ state: string }>(`select state from delivery_run_approval where id = $1`, [
          approved.approval,
        ])
      )[0]?.state,
    ).toBe('RECEIVED');
    expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(1);
    const recalled = await events('dispatch.run.recalled', ready.run.id);
    expect(recalled).toHaveLength(3);
    expect(recalled.at(-1)?.detail).toMatchObject({ completed: true, verified_count: 1 });
    expect(recalled[0]).toMatchObject({ actor_type: 'STAFF', actor_id: approver.identity.id });
    // The run is a draft again: a new approval and receipt make a new one, with its own live expectations.
    const fresh = await approvedLoad(ready, approver, senior, [
      { stop_id: ready.run.stops[1] ?? '', reason: 'Known address' },
    ]);
    expect(fresh.approval).not.toBe(approved.approval);
    const again = await acknowledged(ready.rider, fresh);
    expect(again.status, again.text).toBe(200);
    const all = await custodyOf(ready.run.id);
    expect(all.filter((row) => row.state === 'EXPECTED')).toHaveLength(2);
    expect(all.filter((row) => row.state === 'RESOLVED')).toHaveLength(2);
    expect((await receiptsOf(ready.run.id)).map((row) => row.state)).toEqual([
      'RECALLED',
      'ACTIVE',
    ]);
    // Neither the recall nor the second receipt sent a text or a push, or wrote the envelope of the kind the plan withdraws (AC-SLICE-002-15, -64).
    expect((await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n).toBe(
      outboxBefore,
    );
  });

  // Break caught: a recall of a run that was never received or is already back, a parcel that is not of the load, a verification with no reference, a second verdict for a parcel.
  it('refuses what is not a recall: no receipt, no reference, a parcel outside the load, a parcel settled the other way', async () => {
    const draft = await confirmedRun([parcel(recipientPays)]);
    const none = await recalls(approver, draft.run.id, {});
    expect(none.status, none.text).toBe(409);
    expect(ruleOf(none)).toBe('not_dispatched');
    const approved = await receivedLoad(2);
    const { ready } = approved;
    const [first, second] = ready.orders as [string, string];
    const bare = await recalls(approver, ready.run.id, {
      verified: [{ order_id: first, reference: ' ' }],
    });
    expect(bare.status, bare.text).toBe(400);
    const outside = await recalls(approver, ready.run.id, {
      verified: [{ order_id: randomUUID(), reference: 'BIN-1' }],
    });
    expect(outside.status, outside.text).toBe(400);
    expect(ruleOf(outside)).toBe('not_in_the_load');
    expect(await recallOf(approver, ready.run.id)).toBeNull();
    // A verified parcel verified again is the same; held by a lower tier is refused and records nothing.
    const verified = await recalls(approver, ready.run.id, {
      verified: [{ order_id: first, reference: 'BIN-1' }],
    });
    expect(verified.status, verified.text).toBe(200);
    const same = await recalls(approver, ready.run.id, {
      verified: [{ order_id: first, reference: 'BIN-1' }],
    });
    expect(same.status, same.text).toBe(200);
    const low = await recalls(approver, ready.run.id, {
      held: [{ order_id: second, incident_reference: 'INC-1' }],
    });
    expect(low.status, low.text).toBe(403);
    expect(problem(low).code).toBe('INSUFFICIENT_AUTHORITY');
    expect(
      (await recallOf(approver, ready.run.id))?.parcels.map((each) => each.outcome).toSorted(),
    ).toEqual(['PENDING', 'VERIFIED']);
    expect(await rows(`select 1 from parcel_hold where order_id = $1`, [second])).toHaveLength(0);
    // The other way round for a parcel settled: held, then asked to be verified; verified, then asked to be held.
    const held = await recalls(seniorApprover, ready.run.id, {
      held: [{ order_id: second, incident_reference: 'INC-2' }],
    });
    expect(held.status, held.text).toBe(200);
    expect((held.json() as RunFacts).state).toBe('DRAFT');
    const back = await recalls(seniorApprover, ready.run.id, {
      verified: [{ order_id: second, reference: 'BIN-9' }],
    });
    expect(back.status, back.text).toBe(409);
    expect(ruleOf(back)).toBe('not_dispatched');
  });

  // Break caught: a recall that leaves the load open to an edit, a new approval or a start while it is open; a dispute left open when the recall completes.
  it('freezes the load while it is open, and closes the disputes still open when it completes', async () => {
    const approved = await receivedLoad(2);
    const { ready } = approved;
    const [first, second] = ready.orders as [string, string];
    const dispute = await reports(ready.rider, ready.run.id, {
      kind: 'OTHER',
      note: 'The seal on the bag was broken',
    });
    expect(dispute.status, dispute.text).toBe(201);
    const opened = await recalls(approver, ready.run.id, {});
    expect(opened.status, opened.text).toBe(200);
    // Nothing of the run can be edited, approved or started while the recall stands.
    const edit = await officer.client.post(
      `${API}/delivery-runs/${ready.run.id}/add-stops`,
      { order_ids: [randomUUID()] },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(officer, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(edit.status, edit.text).toBe(409);
    const reapproval = await approver.client.post(
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { review_token: 'x' },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(approver, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(reapproval.status, reapproval.text).toBe(409);
    const done = await recalls(approver, ready.run.id, {
      verified: [
        { order_id: first, reference: 'BIN-1' },
        { order_id: second, reference: 'BIN-2' },
      ],
    });
    expect(done.status, done.text).toBe(200);
    const run = done.json() as RunFacts;
    expect(run.state).toBe('DRAFT');
    expect(run.discrepancies?.[0]).toMatchObject({ state: 'RESOLVED', resolution: 'RECALLED' });
    // A second recall of the same run is refused: it is no longer received.
    const again = await recalls(approver, ready.run.id, {});
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('not_dispatched');
  });
});

describe('a recall where parcels are not handed back', () => {
  // Break caught (X105, X109): an escalation that clears a parcel, a recall that completes with a parcel neither verified nor held, a parcel not recovered that loses its claim,
  // its expectation or its hold; two live expectations for a parcel; the former receipt that starts or creates anything for the next rider.
  it('keeps two missing parcels with their claim, hold and open expectation through a changed rider and a fresh receipt', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const approved = await receivedLoad(4);
    const { ready } = approved;
    const [p1, p2, p3, p4] = ready.orders as [string, string, string, string];
    const stops = ready.run.stops;
    // An escalation clears nothing: the gap is recorded and every parcel but the verified one is still the rider's.
    const first = await recalls(approver, ready.run.id, {
      verified: [{ order_id: p1, reference: 'BIN-1' }],
      escalate: true,
    });
    expect(first.status, first.text).toBe(200);
    const progressing = (first.json() as RunFacts).recall;
    expect(progressing?.escalated_at).not.toBeNull();
    expect(progressing?.parcels.map((each) => each.outcome)).toEqual([
      'VERIFIED',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);
    expect((first.json() as RunFacts).state).toBe('DISPATCHED');
    expect((await receiptsOf(ready.run.id)).map((row) => row.state)).toEqual(['ACTIVE']);
    expect((await custodyOf(ready.run.id)).every((row) => row.state === 'EXPECTED')).toBe(true);
    expect(await orderStates(ready.orders)).toEqual({
      [p1]: 'ASSIGNED',
      [p2]: 'ASSIGNED',
      [p3]: 'ASSIGNED',
      [p4]: 'ASSIGNED',
    });
    const again = await recalls(approver, ready.run.id, { escalate: true });
    expect(again.status, again.text).toBe(200);
    expect(
      (
        await rows<{ n: string }>(
          `select count(*) as n from delivery_run_recall where delivery_run_id = $1`,
          [ready.run.id],
        )
      )[0]?.n,
    ).toBe('1');
    // A Senior Ops holds both missing parcels as not recovered, with their incidents, and verifies the other.
    const closed = await recalls(seniorApprover, ready.run.id, {
      verified: [{ order_id: p2, reference: 'BIN-2' }],
      held: [
        { order_id: p3, incident_reference: 'INC-2026-0010' },
        { order_id: p4, incident_reference: 'INC-2026-0011' },
      ],
    });
    expect(closed.status, closed.text).toBe(200);
    const run = closed.json() as RunFacts;
    expect(run.state).toBe('DRAFT');
    expect(run.recall?.parcels.map((each) => each.outcome)).toEqual([
      'VERIFIED',
      'VERIFIED',
      'HELD',
      'HELD',
    ]);
    expect(await orderStates(ready.orders)).toEqual({
      [p1]: 'READY_FOR_DISPATCH',
      [p2]: 'READY_FOR_DISPATCH',
      [p3]: 'ASSIGNED',
      [p4]: 'ASSIGNED',
    });
    const stopStates = await rows<{
      order_id: string;
      state: string;
      released_at: string | null;
      reason: string | null;
    }>(
      `select order_id, state, released_at, skip_snapshot ->> 'reason_code' as reason from delivery_stop where delivery_run_id = $1`,
      [ready.run.id],
    );
    for (const missing of [p3, p4]) {
      expect(stopStates.find((row) => row.order_id === missing)).toMatchObject({
        state: 'SKIPPED',
        reason: 'NOT_RECOVERED',
        released_at: null,
      });
    }
    for (const verified of [p1, p2])
      expect(stopStates.find((row) => row.order_id === verified)).toMatchObject({
        state: 'PENDING',
      });
    const holds = await rows<{
      order_id: string;
      kind: string;
      accountable_holder_type: string;
      accountable_holder_id: string;
      incident_reference: string;
      released_at: string | null;
    }>(
      `select order_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, released_at from parcel_hold where order_id = any($1::uuid[]) order by incident_reference`,
      [[p3, p4]],
    );
    expect(holds).toEqual([
      expect.objectContaining({
        order_id: p3,
        kind: 'MISSING',
        accountable_holder_type: 'RIDER',
        accountable_holder_id: ready.rider.id,
        incident_reference: 'INC-2026-0010',
        released_at: null,
      }),
      expect.objectContaining({
        order_id: p4,
        kind: 'MISSING',
        accountable_holder_type: 'RIDER',
        incident_reference: 'INC-2026-0011',
        released_at: null,
      }),
    ]);
    const custody = await custodyOf(ready.run.id);
    expect(
      custody
        .filter((row) => [p3, p4].includes(row.order_id))
        .every((row) => row.state === 'EXPECTED'),
    ).toBe(true);
    expect(
      custody
        .filter((row) => [p1, p2].includes(row.order_id))
        .every((row) => row.state === 'RESOLVED' && row.resolution_reason_code === 'RECALLED'),
    ).toBe(true);
    // They are excluded from planning and from the run's own additions.
    const pool = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    const poolOrders = (pool.json() as { items: { order_id: string }[] }).items.map(
      (item) => item.order_id,
    );
    expect(poolOrders).not.toContain(p3);
    expect(poolOrders).not.toContain(p4);
    const planned = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: [p3], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(planned.status, planned.text).toBeLessThan(500);
    expect(planned.status, planned.text).toBeGreaterThanOrEqual(400);
    expect(ruleOf(planned)).toBe('not_awaiting_dispatch');
    const added = await officer.client.post(
      `${API}/delivery-runs/${ready.run.id}/add-stops`,
      { order_ids: [p4] },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(officer, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(added.status, added.text).toBeLessThan(500);
    expect(added.status, added.text).toBeGreaterThanOrEqual(400);
    expect(ruleOf(added)).toBe('not_awaiting_dispatch');
    expect(stops).toHaveLength(4);

    // X109: the run is reused with another rider and a fresh approval and receipt, which carry the parcels verified back and neither missing one.
    const { rider: next } = await checkedIn();
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${ready.run.id}/assign-rider`,
      { rider_id: next.id },
      { origin: OPS, headers: { 'If-Match': (await staffReads(officer, ready.run.id)).etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    const fresh = await approvedLoad({ ...ready, rider: next }, approver, senior);
    expect(fresh.approval).not.toBe(approved.approval);
    // The former rider reads nothing of the run, so it names its own token; it is told the run is not its own.
    const former = await acknowledges(
      ready.rider,
      ready.run.id,
      { approval_id: fresh.approval, review_token: fresh.token },
      'x',
    );
    expect(former.status, former.text).toBe(422);
    expect(problem(former).code).toBe('NOT_ASSIGNED_RIDER');
    const reissued = await acknowledged(next, fresh);
    expect(reissued.status, reissued.text).toBe(200);
    const receipts = await receiptsOf(ready.run.id);
    expect(receipts.map((row) => [row.state, row.parcel_count])).toEqual([
      ['RECALLED', 4],
      ['ACTIVE', 2],
    ]);
    // One live claim and one live expectation for each parcel: the two verified have a new one, the two missing keep the old, open one, and the old receipt creates nothing.
    const live = (await custodyOf(ready.run.id)).filter((row) => row.state === 'EXPECTED');
    expect(live.map((row) => row.order_id).toSorted()).toEqual([p1, p2, p3, p4].toSorted());
    expect(new Set(live.map((row) => row.order_id)).size).toBe(4);
    const replay = await recorded(approver, approved);
    expect(replay.status, replay.text).toBe(200);
    // The answer is the run as it stands, with the receipt that now holds it and the recalled one in its history: nothing is created, and nothing starts.
    expect((replay.json() as RunFacts).receipt?.state).toBe('ACTIVE');
    expect((replay.json() as RunFacts).receipt_history?.map((each) => each.state)).toEqual([
      'RECALLED',
    ]);
    expect(await receiptsOf(ready.run.id)).toHaveLength(2);
    expect(await orderStates(ready.orders)).toEqual({
      [p1]: 'ASSIGNED',
      [p2]: 'ASSIGNED',
      [p3]: 'ASSIGNED',
      [p4]: 'ASSIGNED',
    });
    expect((await runRow(ready.run.id))?.assigned_rider_id).toBe(next.id);
    // The missing parcels' stops are still skipped, unreleased, and their holds live.
    const after = await rows<{ order_id: string; state: string; released_at: string | null }>(
      `select order_id, state, released_at from delivery_stop where delivery_run_id = $1 and order_id = any($2::uuid[])`,
      [ready.run.id, [p3, p4]],
    );
    expect(after.every((row) => row.state === 'SKIPPED' && row.released_at === null)).toBe(true);
    expect(
      await rows(
        `select 1 from parcel_hold where order_id = any($1::uuid[]) and released_at is null`,
        [[p3, p4]],
      ),
    ).toHaveLength(2);
  });
});

describe('what the database holds of a recall for every writer', () => {
  // Break caught: a recall's records changed or removed by another writer; a run returned to draft, an order restored or a stop skipped beside no recall.
  it('lets no one return a run, restore an order or skip a stop as not recovered but the completion of a recall', async () => {
    const approved = await receivedLoad(1);
    const { ready } = approved;
    const [order] = ready.orders as [string];
    // A dispute of the receipt, so that a report stands to be changed.
    const dispute = await reports(ready.rider, ready.run.id, {
      kind: 'OTHER',
      note: 'The seal on the bag was broken',
    });
    expect(dispute.status, dispute.text).toBe(201);
    // Each attempt is refused by the guard it is meant for: the message is the guard's own, so that a mistake of the statement itself cannot pass for a refusal.
    const beforeTheRecall: readonly (readonly [string, RegExp])[] = [
      [
        `update delivery_run set state = 'DRAFT', dispatched_at = null where id = '${ready.run.id}'`,
        /a dispatched run returns to draft by the recall of its load and by nothing else/,
      ],
      [
        `update "order" set fulfilment_state = 'READY_FOR_DISPATCH' where id = '${order}'`,
        /an order returns from assigned by the recall of its load, once the hub has verified it back, and by nothing else/,
      ],
      [
        `update delivery_stop set state = 'SKIPPED', skip_snapshot = '{"reason_code":"NOT_RECOVERED"}'::jsonb where delivery_run_id = '${ready.run.id}'`,
        /a parcel not recovered keeps its claim and its hold: it is skipped by the completion of a recall and by nothing else/,
      ],
      [
        `update delivery_stop set state = 'SKIPPED', released_at = now(), skip_snapshot = '{"reason_code":"LOAD_DISCREPANCY"}'::jsonb where delivery_run_id = '${ready.run.id}'`,
        /a parcel is taken off the load by the resolution of its report and by nothing else/,
      ],
      [
        `update delivery_run_receipt set state = 'RECALLED', recalled_at = now() where delivery_run_id = '${ready.run.id}'`,
        /a receipt is marked recalled by the completion of the recall of its load and by nothing else/,
      ],
      [
        `update delivery_run_receipt set parcel_count = parcel_count + 1 where delivery_run_id = '${ready.run.id}'`,
        /a receipt is kept as written/,
      ],
      [
        `update rider_cash_custody set state = 'RESOLVED', resolution_reason_code = 'RECALLED', resolved_at = now() where delivery_run_id = '${ready.run.id}'`,
        /an expectation of cash is resolved by the completed recall that verified its parcel back and by nothing else/,
      ],
      [
        `update delivery_load_discrepancy set note = 'x' where delivery_run_id = '${ready.run.id}'`,
        /a report against a load is kept as made/,
      ],
      [
        `delete from delivery_load_discrepancy where delivery_run_id = '${ready.run.id}'`,
        /a report against a load is never removed/,
      ],
    ];
    for (const [attempt, message] of beforeTheRecall) {
      await expect(routes.admin.query(attempt), attempt).rejects.toThrow(message);
    }
    expect((await runRow(ready.run.id))?.state).toBe('DISPATCHED');
    const opened = await recalls(approver, ready.run.id, {
      verified: [{ order_id: order, reference: 'BIN-1' }],
    });
    expect(opened.status, opened.text).toBe(200);
    const stored = await rows<{ recall_id: string }>(
      `select r.id as recall_id from delivery_run_recall r where r.delivery_run_id = $1`,
      [ready.run.id],
    );
    const recallId = stored[0]?.recall_id ?? '';
    expect(recallId).not.toBe('');
    const afterTheRecall: readonly (readonly [string, RegExp])[] = [
      [
        `update delivery_run_recall set state = 'OPEN' where id = '${recallId}'`,
        /a recall is escalated once and completed once, and is otherwise kept as opened/,
      ],
      [
        `update delivery_run_recall_parcel set reference = 'x' where recall_id = '${recallId}'`,
        /what became of a parcel of a recall is written once and never changed or removed/,
      ],
      [
        `delete from delivery_run_recall_parcel where recall_id = '${recallId}'`,
        /what became of a parcel of a recall is written once and never changed or removed/,
      ],
      [`delete from delivery_run_recall where id = '${recallId}'`, /a recall is never removed/],
      [
        `update delivery_load_discrepancy set resolution_note = 'x' where delivery_run_id = '${ready.run.id}'`,
        /a report against a load is kept as made/,
      ],
    ];
    for (const [attempt, message] of afterTheRecall) {
      await expect(routes.admin.query(attempt), attempt).rejects.toThrow(message);
    }
  });
});
