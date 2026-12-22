import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  seniorBundleThatApproves,
} from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  conditionPhotos,
  recalls,
  recorded,
  reports,
  resolves,
  riderReads,
  staffReads,
  starts,
  type Approved,
  type RunFacts,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task D3: the rider's own start of a received run (openapi.yaml `startDeliveryRun`; R3 §3.2, R4 §4.2.1; D-02-14, D-02-16, D-02-33; AC-SLICE-002-16, -19; S1 to S8,
 * X57, X105, X109). Real orders promised today and the real routes. **The fixtures are named where they stand**: the vendor, the pickup run handed over, the check-in and the
 * itemization of the parcels are the database's own functions (`doorstepOrders`), the rider's handset is `arrangedRider`; the rider's check-in and bike, the run's creation,
 * rider, release, the calls, the approval, the receipt and the start are the real operations. **`dispatch.run.dispatch` is granted to no bundle**, so the approver holds a
 * fixture bundle. No message is sent by any of it, and none is claimed.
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
let called: ReturnType<typeof loadArrangements>['called'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, confirmedRun, called, checkedIn } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Problem {
  readonly code: string;
  readonly details?: {
    rule?: string;
    failures?: string[];
    violations?: { rule: string; code: string }[];
  };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

async function receivedLoad(count: number): Promise<Approved> {
  const ready = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  const approved = await approvedLoad(ready, approver, senior);
  const done = await acknowledged(ready.rider, approved);
  expect(done.status, done.text).toBe(200);
  return approved;
}

const orderStates = async (orders: readonly string[]): Promise<Record<string, string>> =>
  Object.fromEntries(
    (
      await rows<{ id: string; fulfilment_state: string }>(
        `select id, fulfilment_state from "order" where id = any($1::uuid[])`,
        [orders],
      )
    ).map((row) => [row.id, row.fulfilment_state]),
  );
const runRow = async (runId: string) =>
  (
    await rows<{ state: string; started_at: string | null; dispatched_at: string | null }>(
      `select state, started_at, dispatched_at from delivery_run where id = $1`,
      [runId],
    )
  )[0];
const departed = (runId: string) =>
  rows<{
    order_id: string;
    departed_at: string | null;
    restored_at: string | null;
    not_recovered_at: string | null;
  }>(
    `select p.order_id, p.departed_at, p.restored_at, p.not_recovered_at from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 order by r.received_at, p.order_id`,
    [runId],
  );
const events = (code: string, runId: string) =>
  rows<{
    actor_type: string;
    actor_id: string | null;
    enhanced: boolean;
    detail: Record<string, unknown> | null;
    related_ids: Record<string, string> | null;
  }>(
    `select actor_type, actor_id, enhanced, detail, related_ids from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );

describe('the whole path to a departure, by real calls (S1 to S8)', () => {
  // Break caught: a path that needs a fixture where the plan says an operation, a start that moves a stop or sends a message, or a second start.
  it('takes two recipient-paid parcels from intake to the rider’s start, and starts nothing the rider did not', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    // FIXTURES: the vendor and the pickup run handed over, the parcels' check-in and itemization (the database's functions) and the rider's handset.
    const orders = await doorstepOrders(routes, vendor, days, [
      parcel(recipientPays),
      parcel(recipientPays),
    ]);
    const { rider } = await checkedIn(); // the REAL readiness route: check-in and motorcycle
    // REAL OPERATIONS from here: the draft, its rider, its release for calls, the rider's calls, the approval, the receipt, the start.
    const created = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: orders, service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(created.status, created.text).toBe(201);
    const run = created.json() as RunFacts;
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${run.id}/assign-rider`,
      { rider_id: rider.id },
      { origin: OPS, headers: { 'If-Match': created.header('etag') ?? '' } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    const released = await officer.client.post(
      `${API}/delivery-runs/${run.id}/release`,
      {},
      {
        origin: OPS,
        headers: { 'If-Match': assigned.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(released.status, released.text).toBe(200);
    const landmarks = ['Opposite the blue kiosk', 'Behind the clinic'];
    for (const [index, order] of orders.entries())
      await called(rider, order, { outcome: 'confirmed', refined_location_note: landmarks[index] });
    const stops = (await staffReads(senior, run.id)).run.stops?.map((stop) => stop.id) ?? [];
    const ready = { rider, registration: '', run: { id: run.id, stops }, orders };
    const approved = await approvedLoad(ready, approver, senior);
    const outboxBefore = await rows<{ n: string }>(`select count(*) as n from outbox`);
    const seen = await riderReads(rider, run.id);
    expect(seen.run.approved_load).toMatchObject({
      approval_id: approved.approval,
      parcel_count: 2,
    });
    // The start before the receipt is a conflict, and writes nothing.
    const early = await starts(rider, run.id);
    expect(early.status, early.text).toBe(409);
    expect(ruleOf(early)).toBe('not_received');
    const received = await acknowledged(rider, approved);
    expect(received.status, received.text).toBe(200);
    const beforeStart = await riderReads(rider, run.id);
    expect(beforeStart.run.state).toBe('DISPATCHED');
    const started = await starts(rider, run.id, beforeStart.etag);
    expect(started.status, started.text).toBe(200);
    expect(started.header('etag')).not.toBe(beforeStart.etag);
    const answer = started.json() as RunFacts;
    expect(answer.state).toBe('IN_PROGRESS');
    expect(answer.started_at).not.toBeNull();
    expect(answer.receipt).toMatchObject({ state: 'ACTIVE', method: 'RIDER' });
    // The answer carries the stops, each with its card and its place, and nothing but the amount due of the money.
    expect(answer.stops).toHaveLength(2);
    expect(
      answer.stops?.every(
        (stop) => stop.card?.destination.address !== undefined && stop.state === 'PENDING',
      ),
    ).toBe(true);
    expect(JSON.stringify(answer)).not.toContain('payer_allocation');
    // S8 (AC-SLICE-002-06): the answer and the rider's own read show each stop's landmark, the note its call captured.
    for (const [index, order] of orders.entries()) {
      expect(answer.stops?.find((stop) => stop.order_id === order)?.refined_location_note).toBe(
        landmarks[index],
      );
    }
    const afterStart = await riderReads(rider, run.id);
    for (const [index, order] of orders.entries()) {
      expect(
        afterStart.run.stops?.find((stop) => stop.order_id === order)?.refined_location_note,
      ).toBe(landmarks[index]);
    }
    expect(await orderStates(orders)).toEqual(
      Object.fromEntries(orders.map((order) => [order, 'OUT_FOR_DELIVERY'])),
    );
    expect((await runRow(run.id))?.state).toBe('IN_PROGRESS');
    expect(
      (await departed(run.id)).every((row) => row.departed_at !== null && row.restored_at === null),
    ).toBe(true);
    // The stops stay pending (the door is the next slice's), no outcome and no money moved, no message queued.
    expect(
      (
        await rows<{ state: string }>(
          `select state from delivery_stop where delivery_run_id = $1`,
          [run.id],
        )
      ).map((row) => row.state),
    ).toEqual(['PENDING', 'PENDING']);
    expect(
      await rows(
        `select 1 from rider_cash_custody where delivery_run_id = $1 and state <> 'EXPECTED'`,
        [run.id],
      ),
    ).toHaveLength(0);
    const outboxAfter = await rows<{ n: string }>(`select count(*) as n from outbox`);
    expect(outboxAfter[0]?.n).toBe(outboxBefore[0]?.n);
    expect(await rows(`select 1 from outbox where aggregate_id = $1`, [run.id])).toHaveLength(0);
    // One event, in the rider's name, naming the receipt.
    const written = await events('dispatch.run.started', run.id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      actor_type: 'RIDER',
      actor_id: rider.id,
      enhanced: false,
      detail: { parcel_count: 2 },
    });
    // A second start, with the token it was sent with or a fresh one, is a conflict that writes nothing.
    const again = await starts(rider, run.id, beforeStart.etag);
    expect(again.status, again.text).toBe(409);
    const fresh = await starts(rider, run.id);
    expect(fresh.status, fresh.text).toBe(409);
    expect(ruleOf(fresh)).toBe('already_started');
    expect(await events('dispatch.run.started', run.id)).toHaveLength(1);
    // The rider's acknowledgement, retried after the start (a response lost on the way), still answers the receipt that stands and writes nothing more.
    const replay = await acknowledged(rider, approved);
    expect(replay.status, replay.text).toBe(200);
    expect((replay.json() as RunFacts).receipt?.id).toBe((received.json() as RunFacts).receipt?.id);
    expect(
      await rows(`select 1 from delivery_run_receipt where delivery_run_id = $1`, [run.id]),
    ).toHaveLength(1);
    expect(await events('dispatch.run.dispatched', run.id)).toHaveLength(1);
  });
});

describe('who may start', () => {
  // Break caught (AC-SLICE-002-16, D-02-14): an officer, a vendor or another rider that starts a run; a different answer for a run that is absent and one that is not the rider's.
  it('is the assigned rider’s alone: an officer, another rider and another hub’s rider start nothing, and are told what they should be', async () => {
    const approved = await receivedLoad(1);
    const { ready } = approved;
    const etag = (await riderReads(ready.rider, ready.run.id)).etag;
    for (const actor of [approver, seniorApprover, senior, officer]) {
      const refused = await actor.client.post(
        `${API}/delivery-runs/${ready.run.id}/start`,
        undefined,
        { origin: OPS, headers: { 'If-Match': etag } },
      );
      expect(refused.status, refused.text).toBe(403);
      expect(problem(refused).code).toBe('PERMISSION_DENIED');
    }
    const other = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const farAway = await arrangedRider(routes.kit, routes.admin, HUB_B);
    const answers = [
      await starts(other, ready.run.id, etag),
      await starts(farAway, ready.run.id, etag),
      await starts(other, randomUUID(), etag),
    ];
    for (const answer of answers) {
      expect(answer.status, answer.text).toBe(422);
      expect(problem(answer).code).toBe('NOT_ASSIGNED_RIDER');
    }
    // An id that is no identifier is a malformed request, which the platform refuses before any run is looked for.
    const malformed = await starts(other, 'not-a-uuid', etag);
    expect(malformed.status, malformed.text).toBe(400);
    expect(problem(malformed).code).toBe('VALIDATION_FAILED');
    expect((await runRow(ready.run.id))?.state).toBe('DISPATCHED');
    const written = await starts(ready.rider, ready.run.id, etag);
    expect(written.status, written.text).toBe(200);
    expect((await orderStates(ready.orders))[ready.orders[0] ?? '']).toBe('OUT_FOR_DELIVERY');
  });

  // Break caught: a run that was never received or whose approval was not received that starts; a start with no token or a stale one.
  it('starts only a received run, on the token of its read', async () => {
    const draft = await confirmedRun([parcel(recipientPays)]);
    const never = await starts(draft.rider, draft.run.id);
    expect(never.status, never.text).toBe(409);
    expect(ruleOf(never)).toBe('not_received');
    const approved = await approvedLoad(draft, approver, senior);
    const unreceived = await starts(draft.rider, draft.run.id);
    expect(unreceived.status, unreceived.text).toBe(409);
    expect(ruleOf(unreceived)).toBe('not_received');
    const received = await acknowledged(draft.rider, approved);
    expect(received.status, received.text).toBe(200);
    const stale = await starts(draft.rider, draft.run.id, '"stale"');
    expect(stale.status, stale.text).toBe(409);
    expect(ruleOf(stale)).toBe('etag_mismatch');
    // No token at all is a request the platform refuses before the run is looked for (the contract's `If-Match` is required), and nothing starts.
    const missing = await draft.rider.client.post(
      `${API}/delivery-runs/${draft.run.id}/start`,
      undefined,
    );
    expect(missing.status, missing.text).toBe(400);
    expect(problem(missing).code).toBe('VALIDATION_FAILED');
    expect(
      (
        missing.json() as {
          details?: { violations?: { in: string; pointer: string; rule: string }[] };
        }
      ).details?.violations,
    ).toEqual([{ in: 'header', pointer: 'if-match', rule: 'required' }]);
    expect((await runRow(draft.run.id))?.state).toBe('DISPATCHED');
    expect(await events('dispatch.run.started', draft.run.id)).toHaveLength(0);
  });
});

describe('what stands in the way of a start', () => {
  // Break caught (X57): a run whose receipt is disputed that starts; a dispute closed by anything but a verified outcome.
  it('refuses a run whose assisted receipt is disputed until the dispute is resolved, and starts then', async () => {
    const ready = await confirmedRun([parcel(recipientPays), parcel(recipientPays)]);
    const approved = await approvedLoad(ready, approver, senior);
    const recordedAsOps = await recorded(approver, approved);
    expect(recordedAsOps.status, recordedAsOps.text).toBe(200);
    const photos = await conditionPhotos(routes, ready.rider.id, ready.orders[0] ?? '');
    const dispute = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: ready.orders[0],
      evidence_ids: photos,
    });
    expect(dispute.status, dispute.text).toBe(201);
    const blocked = await starts(ready.rider, ready.run.id);
    expect(blocked.status, blocked.text).toBe(409);
    expect(ruleOf(blocked)).toBe('dispute_open');
    expect((await orderStates(ready.orders))[ready.orders[0] ?? '']).toBe('ASSIGNED');
    const id = (dispute.json() as RunFacts).discrepancies?.[0]?.id ?? '';
    const closed = await resolves(approver, ready.run.id, id, {
      resolution: 'VERIFIED',
      note: 'Looked at again with the rider: it is a mark, not damage',
    });
    expect(closed.status, closed.text).toBe(200);
    const started = await starts(ready.rider, ready.run.id);
    expect(started.status, started.text).toBe(200);
    expect(Object.values(await orderStates(ready.orders))).toEqual([
      'OUT_FOR_DELIVERY',
      'OUT_FOR_DELIVERY',
    ]);
  });

  // Break caught: a start while the load is being recalled, or a recall that leaves a run half started.
  it('refuses a run whose recall is open, and a recall completes without ever having started', async () => {
    const approved = await receivedLoad(2);
    const { ready } = approved;
    const opened = await recalls(approver, ready.run.id, {});
    expect(opened.status, opened.text).toBe(200);
    const blocked = await starts(ready.rider, ready.run.id);
    expect(blocked.status, blocked.text).toBe(409);
    expect(ruleOf(blocked)).toBe('recall_open');
    const done = await recalls(approver, ready.run.id, {
      verified: ready.orders.map((order) => ({
        order_id: order,
        reference: `BIN-${order.slice(0, 4)}`,
      })),
    });
    expect(done.status, done.text).toBe(200);
    const after = await starts(ready.rider, ready.run.id);
    expect(after.status, after.text).toBe(409);
    expect(ruleOf(after)).toBe('not_received');
    expect(Object.values(await orderStates(ready.orders))).toEqual([
      'READY_FOR_DISPATCH',
      'READY_FOR_DISPATCH',
    ]);
  });

  // Break caught: a start that does not ask again whether the rider, its device and its bike are fit.
  // AC-SLICE-002-53: clause: readiness is judged again at the start (a bike reported, a rider suspended).
  // AC-SLICE-002-20: clause: a motorcycle reported after the approval blocks the start.
  it('judges the rider again at the moment of the start: a bike reported, a rider suspended', async () => {
    const reported = await receivedLoad(1);
    const bike = await reported.ready.rider.client.post(
      `${API}/motorcycle-reports`,
      {
        motorcycle_registration: reported.ready.registration,
        reference: 'FIXTURE-START-1',
        description: 'The brake lever is loose',
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(bike.status, bike.text).toBe(201);
    const refusedByBike = await starts(reported.ready.rider, reported.ready.run.id);
    expect(refusedByBike.status, refusedByBike.text).toBe(422);
    expect(problem(refusedByBike).code).toBe('NO_SERVICEABLE_MOTORCYCLE');
    expect((await runRow(reported.ready.run.id))?.state).toBe('DISPATCHED');
    expect(await events('dispatch.run.started', reported.ready.run.id)).toHaveLength(0);

    const suspended = await receivedLoad(1);
    await routes.admin.query(`set session_replication_role = replica`);
    try {
      await routes.admin.query(
        `update rider_identity set status = 'SUSPENDED', suspension_grounds = 'SAFETY_VIOLATION' where id = $1`,
        [suspended.ready.rider.id],
      );
    } finally {
      await routes.admin.query(`reset session_replication_role`);
    }
    const refusedBySuspension = await starts(suspended.ready.rider, suspended.ready.run.id);
    expect(refusedBySuspension.status, refusedBySuspension.text).toBe(422);
    expect(problem(refusedBySuspension).code).toBe('RIDER_UNAVAILABLE');
    expect(Object.values(await orderStates(suspended.ready.orders))).toEqual(['ASSIGNED']);

    // And a device that is no longer the rider's to sign with: the rider is unavailable, with the failure named. The revoking act ends the rider's
    // session, so the fixture changes the row with the triggers off and leaves the session standing: what is under test is the start's own check.
    const unequipped = await receivedLoad(1);
    await routes.admin.query(`set session_replication_role = replica`);
    try {
      await routes.admin.query(
        "update registered_device set status = 'REVOKED', ended_at = clock_timestamp() where rider_identity_id = $1",
        [unequipped.ready.rider.id],
      );
    } finally {
      await routes.admin.query(`reset session_replication_role`);
    }
    const refusedByDevice = await starts(unequipped.ready.rider, unequipped.ready.run.id);
    expect(refusedByDevice.status, refusedByDevice.text).toBe(422);
    expect(problem(refusedByDevice).code).toBe('RIDER_UNAVAILABLE');
    expect(Object.values(await orderStates(unequipped.ready.orders))).toEqual(['ASSIGNED']);
    expect((await runRow(unequipped.ready.run.id))?.state).toBe('DISPATCHED');
  });

  // Break caught (R4 §4.4.1): a replacement bike that forces a new receipt, or a reported bike that is given out again.
  // AC-SLICE-002-20: clause: the same rider and load continue on a checked substitute without a new dispatch.
  // AC-SLICE-002-53: clause: a checked substitute lets the same rider and load go out on the same receipt.
  it('lets a checked replacement bike, with the same rider and load, go out on the same receipt, and keeps the reported bike reported', async () => {
    const approved = await receivedLoad(1);
    const { ready } = approved;
    const reportedBike = await ready.rider.client.post(
      `${API}/motorcycle-reports`,
      {
        motorcycle_registration: ready.registration,
        reference: 'FIXTURE-START-2',
        description: 'The chain is loose',
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(reportedBike.status, reportedBike.text).toBe(201);
    const refused = await starts(ready.rider, ready.run.id);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('NO_SERVICEABLE_MOTORCYCLE');
    // A Senior Ops checks the rider in on another bike (a substitution): no recall, no new approval, no new receipt.
    const replacement = `GW-${String(9000 + Math.floor(Math.random() * 900))}-26`;
    const substituted = await senior.client.put(
      `${API}/riders/${ready.rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: replacement,
        motorcycle_serviceable: true,
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(substituted.status, substituted.text).toBe(200);
    const before = await rows<{ id: string }>(
      `select id from delivery_run_receipt where delivery_run_id = $1`,
      [ready.run.id],
    );
    const started = await starts(ready.rider, ready.run.id);
    expect(started.status, started.text).toBe(200);
    expect((started.json() as RunFacts).receipt?.id).toBe(before[0]?.id);
    expect(
      await rows(`select 1 from delivery_run_receipt where delivery_run_id = $1`, [ready.run.id]),
    ).toHaveLength(1);
    expect((await orderStates(ready.orders))[ready.orders[0] ?? '']).toBe('OUT_FOR_DELIVERY');
    // The reported bike is still reported: another rider is not given it.
    const other = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const given = await other.client.put(
      `${API}/riders/${other.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: ready.registration,
        motorcycle_serviceable: true,
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(given.status, given.text).toBe(422);
    expect(problem(given).code).toBe('NO_SERVICEABLE_MOTORCYCLE');
  });

  // Break caught: a run that departs on a day that is not its own.
  it('starts only on the run’s service date', async () => {
    const approved = await receivedLoad(1);
    const { ready } = approved;
    for (const [offset, rule] of [
      [1, 'service_date_not_reached'],
      [-1, 'service_date_passed'],
    ] as const) {
      await routes.admin.query(`set session_replication_role = replica`);
      try {
        await routes.admin.query(
          `update delivery_run set service_date = (service_date + ($2 || ' days')::interval)::date where id = $1`,
          [ready.run.id, String(offset)],
        );
      } finally {
        await routes.admin.query(`reset session_replication_role`);
      }
      const refused = await starts(ready.rider, ready.run.id);
      expect(refused.status, refused.text).toBe(422);
      expect(problem(refused).code, rule).toBe('SERVICE_DATE_NOT_PERMITTED');
      expect(ruleOf(refused)).toBe(rule);
      await routes.admin.query(`set session_replication_role = replica`);
      try {
        await routes.admin.query(
          `update delivery_run set service_date = (service_date - ($2 || ' days')::interval)::date where id = $1`,
          [ready.run.id, String(offset)],
        );
      } finally {
        await routes.admin.query(`reset session_replication_role`);
      }
    }
    expect((await runRow(ready.run.id))?.state).toBe('DISPATCHED');
  });
});

describe('what a start may never leave half done', () => {
  // Break caught: a start that moves the run and not its orders, or the orders and not the run, when one of its writes fails.
  it('takes the whole start back when an order cannot be moved, and starts once the fault is gone', async () => {
    const approved = await receivedLoad(2);
    const { ready } = approved;
    await routes.admin.query(`
      create function public.fixture_refuse_departure() returns trigger language plpgsql as $$
      begin if new.fulfilment_state = 'OUT_FOR_DELIVERY' then raise exception 'fixture: the order cannot go out'; end if; return new; end $$`);
    await routes.admin.query(
      `create trigger fixture_refuse_departure before update on "order" for each row execute function public.fixture_refuse_departure()`,
    );
    try {
      const failed = await starts(ready.rider, ready.run.id);
      expect(failed.status, failed.text).toBe(500);
    } finally {
      await routes.admin.query(`drop trigger fixture_refuse_departure on "order"`);
      await routes.admin.query(`drop function public.fixture_refuse_departure()`);
    }
    expect(await runRow(ready.run.id)).toMatchObject({ state: 'DISPATCHED', started_at: null });
    expect(Object.values(await orderStates(ready.orders))).toEqual(['ASSIGNED', 'ASSIGNED']);
    expect((await departed(ready.run.id)).every((row) => row.departed_at === null)).toBe(true);
    expect(await events('dispatch.run.started', ready.run.id)).toHaveLength(0);
    const done = await starts(ready.rider, ready.run.id);
    expect(done.status, done.text).toBe(200);
  });

  // Break caught: a run started, or an order sent out, by any writer but the rider's start.
  it('lets no writer start a run or send an order out but the start, with the parcels it sent beside it', async () => {
    const approved = await receivedLoad(1);
    const { ready } = approved;
    // Each statement is refused by the guard it is meant for (the message is the guard's own), so that a mistake of the statement itself cannot pass for a refusal.
    const attempts: readonly (readonly [string, RegExp])[] = [
      [
        `update delivery_run set state = 'IN_PROGRESS', started_at = now() where id = '${ready.run.id}'`,
        /a dispatched run starts by the start of its assigned rider and by nothing else/,
      ],
      [
        `update "order" set fulfilment_state = 'OUT_FOR_DELIVERY' where id = '${ready.orders[0] ?? ''}'`,
        /an order goes out for delivery by the start of the run it is on and by nothing else/,
      ],
    ];
    for (const [attempt, message] of attempts) {
      await expect(routes.admin.query(attempt), attempt).rejects.toThrow(message);
    }
    expect((await runRow(ready.run.id))?.state).toBe('DISPATCHED');
    expect(Object.values(await orderStates(ready.orders))).toEqual(['ASSIGNED']);
  });
});

describe('a run reused after a recall (X105, X109): only the current receipt departs', () => {
  // Break caught: a start that sends a parcel the recall did not recover, or one an old receipt named, or that releases a missing parcel's claim, hold or expectation.
  it('sends out the parcels of the fresh receipt and neither missing parcel, and the former receipt starts nothing', async () => {
    const approved = await receivedLoad(4);
    const { ready } = approved;
    const [p1, p2, p3, p4] = ready.orders as [string, string, string, string];
    const closed = await recalls(seniorApprover, ready.run.id, {
      verified: [
        { order_id: p1, reference: 'BIN-1' },
        { order_id: p2, reference: 'BIN-2' },
      ],
      held: [
        { order_id: p3, incident_reference: 'INC-2026-0020' },
        { order_id: p4, incident_reference: 'INC-2026-0021' },
      ],
    });
    expect(closed.status, closed.text).toBe(200);
    const { rider: next } = await checkedIn();
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${ready.run.id}/assign-rider`,
      { rider_id: next.id },
      { origin: OPS, headers: { 'If-Match': (await staffReads(officer, ready.run.id)).etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    const fresh = await approvedLoad({ ...ready, rider: next }, approver, senior);
    const received = await acknowledged(next, fresh);
    expect(received.status, received.text).toBe(200);
    // The former rider and the former receipt start nothing.
    const former = await starts(ready.rider, ready.run.id, 'x');
    expect(former.status, former.text).toBe(422);
    expect(problem(former).code).toBe('NOT_ASSIGNED_RIDER');
    // The new rider starts: two parcels go out, and neither missing parcel does.
    const started = await starts(next, ready.run.id);
    expect(started.status, started.text).toBe(200);
    expect(await orderStates(ready.orders)).toEqual({
      [p1]: 'OUT_FOR_DELIVERY',
      [p2]: 'OUT_FOR_DELIVERY',
      [p3]: 'ASSIGNED',
      [p4]: 'ASSIGNED',
    });
    const sent = (await departed(ready.run.id))
      .filter((row) => row.departed_at !== null)
      .map((row) => row.order_id)
      .toSorted();
    expect(sent).toEqual([p1, p2].toSorted());
    expect((await events('dispatch.run.started', ready.run.id))[0]?.detail).toMatchObject({
      parcel_count: 2,
    });
    // Each missing parcel keeps its incident owner, its open expectation and its unreleased claim, and a retry of the start changes nothing.
    const holds = await rows<{
      order_id: string;
      accountable_holder_id: string;
      incident_reference: string;
      released_at: string | null;
    }>(
      `select order_id, accountable_holder_id, incident_reference, released_at from parcel_hold where order_id = any($1::uuid[]) order by incident_reference`,
      [[p3, p4]],
    );
    expect(holds).toEqual([
      expect.objectContaining({
        order_id: p3,
        accountable_holder_id: ready.rider.id,
        incident_reference: 'INC-2026-0020',
        released_at: null,
      }),
      expect.objectContaining({
        order_id: p4,
        accountable_holder_id: ready.rider.id,
        incident_reference: 'INC-2026-0021',
        released_at: null,
      }),
    ]);
    const custody = await rows<{ order_id: string; state: string }>(
      `select order_id, state from rider_cash_custody where delivery_run_id = $1 and order_id = any($2::uuid[])`,
      [ready.run.id, [p3, p4]],
    );
    expect(custody.every((row) => row.state === 'EXPECTED')).toBe(true);
    const claims = await rows<{ order_id: string; state: string; released_at: string | null }>(
      `select order_id, state, released_at from delivery_stop where delivery_run_id = $1 and order_id = any($2::uuid[])`,
      [ready.run.id, [p3, p4]],
    );
    expect(claims.every((row) => row.state === 'SKIPPED' && row.released_at === null)).toBe(true);
    const retry = await starts(next, ready.run.id);
    expect(retry.status, retry.text).toBe(409);
    expect(await orderStates(ready.orders)).toEqual({
      [p1]: 'OUT_FOR_DELIVERY',
      [p2]: 'OUT_FOR_DELIVERY',
      [p3]: 'ASSIGNED',
      [p4]: 'ASSIGNED',
    });
  });
});
