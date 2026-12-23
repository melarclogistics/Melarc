import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { asApplication, doorstepOrders, staffContext } from './support/doorstep-orders.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from './support/load-approvals.js';
import { pastToday } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { unsetHubSetting } from './support/unset-setting.js';
import { APPROVE_CORRECTION } from './support/terms-agreement.js';

/**
 * SLICE-002, task D1: Ops approves a run's load (openapi.yaml `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval` and `getDeliveryRun`;
 * features/dispatch/delivery-run-build.md; R4 §§4.1 to 4.2.1; R6 6.3; D-02-33, -35, -54). Real orders promised today, a released draft, the rider
 * checked in with a motorcycle and the real routes. **`dispatch.run.dispatch` is granted to no bundle**, so the approver here holds a fixture
 * bundle. The end of the operating day is set by the fixture after the first test, which proves the approval closed without it.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let secondApprover: Actor;
let otherHubApprover: Actor;
let approverBundle: string;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let called: ReturnType<typeof loadArrangements>['called'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

const confirmed = { outcome: 'confirmed' };
const unreachable = (reason: string) => ({ outcome: 'unreachable', reason_code: reason });

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approverBundle = await bundleThatApproves(routes);
  ({ parcel, checkedIn, releasedRun, called, confirmedRun } = loadArrangements(
    routes,
    vendor,
    days,
    officer,
  ));
  approver = await routes.actor(approverBundle, HUB_A);
  secondApprover = await routes.actor(approverBundle, HUB_A);
  otherHubApprover = await routes.actor(approverBundle, HUB_B);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ('FIXTURE_APPROVAL_REMOVAL', 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ('FIXTURE_APPROVAL_UNREACHED', 'DELIVERY_STOP_REMOVAL', 'Fixture not reached', 'CUSTOMER', true),
       ('FIXTURE_APPROVAL_CANCEL', 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

/**
 * A session has 120 requests a minute (settings.md section 7.7), and this file asks as fast as the database answers. A describe that asks a great deal
 * starts with sessions of its own, so that what an earlier one asked in the same minute does not count against it.
 */
async function freshSessions(): Promise<void> {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(approverBundle, HUB_A);
  secondApprover = await routes.actor(approverBundle, HUB_A);
  ({ parcel, checkedIn, releasedRun, called, confirmedRun } = loadArrangements(
    routes,
    vendor,
    days,
    officer,
  ));
}

interface Approval {
  readonly id: string;
  readonly state: string;
  readonly expired?: boolean;
  readonly approved_by: string;
  readonly ended_cause: string | null;
  readonly end_note: string | null;
  readonly replaces: string | null;
  readonly parcels: {
    order_id: string;
    stop_id: string;
    clearance: string;
    amount_due_minor: number;
    kept_reason: string | null;
    kept_paths: string[] | null;
    evidence_attempt_ids: string[];
  }[];
}
interface Run {
  readonly state: string;
  readonly review_token?: string | null;
  readonly approval: Approval | null;
  readonly approval_history: { id: string; state: string; ended_cause: string | null }[];
  readonly blockers?: {
    code: string;
    rule: string;
    order_id: string | null;
    carry_paths: string[];
    next_action: string;
  }[];
}
interface Violation {
  readonly pointer: string;
  readonly rule: string;
  readonly code: string;
  readonly order_id?: string;
  readonly carry_paths?: string[];
}
interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: Violation[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const rules = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((violation) => violation.rule).toSorted();

/** The parcels a cancellation of an approved load accounts for (R3 §3.7, decision 6): each pending stop, with the reference of the count at the hub. */
const accountedFor = async (runId: string) =>
  (
    await routes.rows<{ order_id: string }>(
      `select order_id from delivery_stop where delivery_run_id = $1 and state = 'PENDING' and released_at is null`,
      [runId],
    )
  ).map((row) => ({ order_id: row.order_id, reference: `COUNT-${row.order_id.slice(0, 8)}` }));

async function read(actor: Actor, runId: string): Promise<{ run: Run; etag: string }> {
  const response = await actor.client.get(`${API}/delivery-runs/${runId}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

/**
 * The token of the facts the officer is shown (the audit's H5): an approval is asked with the `review_token` of the run's read as it stands when the
 * request is made. A test that needs a stale one names its own.
 */
async function reviewedAs(_actor: Actor, path: string): Promise<string> {
  const run = path.replace(/\/approve-load$/, '');
  // Read by another officer of the hub: the token is of the facts and the same for every reader, and the approver's own session is spared the request.
  const response = await senior.client.get(run);
  return response.status === 200 ? ((response.json() as Run).review_token ?? 'none') : 'none';
}

const post = async (
  actor: Actor,
  path: string,
  body: Record<string, unknown>,
  etag: string,
  key = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(
    path,
    path.endsWith('/approve-load') && body.review_token === undefined
      ? { ...body, review_token: await reviewedAs(actor, path) }
      : body,
    {
      origin: OPS,
      headers: { 'If-Match': etag, 'Idempotency-Key': key },
    },
  );

const approve = async (
  runId: string,
  body: Record<string, unknown> = {},
  actor: Actor = approver,
): Promise<TestResponse> =>
  post(actor, `${API}/delivery-runs/${runId}/approve-load`, body, (await read(actor, runId)).etag);

async function approved(runId: string, body: Record<string, unknown> = {}): Promise<Run> {
  const response = await approve(runId, body);
  expect(response.status, response.text).toBe(200);
  return response.json() as Run;
}

const approvalOf = async (runId: string): Promise<Approval | null> =>
  (await read(approver, runId)).run.approval;

/** The approval of a run after a change: ended, and by what. */
async function ended(runId: string): Promise<string | null> {
  const approval = await approvalOf(runId);
  expect(approval?.state, JSON.stringify(approval)).toBe('WITHDRAWN');
  return approval?.ended_cause ?? null;
}

const events = async (code: string, objectId: string) =>
  routes.rows<{
    actor_type: string;
    actor_id: string | null;
    detail: Record<string, unknown> | null;
  }>(
    `select actor_type, actor_id, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

/** Makes an unanswered parcel carry-eligible: the rider's and an officer's attempts, fifteen minutes apart. */
async function unreachedTwice(ready: Ready, order: string): Promise<string[]> {
  await called(ready.rider, order, unreachable('NO_ANSWER'));
  const both = await called(officer, order, unreachable('NOT_REACHABLE'));
  const [first, second] = both.confirmation_attempts.map((attempt) => attempt.attempt_id);
  // Both of today whatever the time of day, the gap between them: a later call stays the latest.
  await pastToday(routes.admin, first ?? '', second ?? '');
  return [first ?? '', second ?? ''];
}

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

const liveApprovals = async (runId: string): Promise<number> =>
  Number(
    (
      await routes.rows<{ n: string }>(
        `select count(*) as n from delivery_run_approval where delivery_run_id = $1 and state = 'APPROVED'`,
        [runId],
      )
    )[0]?.n,
  );

describe('before the hub has set the end of its operating day', () => {
  // Break caught: an approval judged against an assumed midnight, or a refusal that leaves no trace.
  // AC-SLICE-002-14: a refused approval keeps its attempt with its blockers and writes dispatch.run.rollback once.
  it('keeps the approval closed, shows why and keeps the refused attempt', async () => {
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_operating_day_end');
    const ready = await confirmedRun([parcel()]);
    const before = await read(approver, ready.run.id);
    expect(before.run.blockers).toEqual([
      expect.objectContaining({
        code: 'SETTING_MISSING',
        rule: 'operating_day_end',
        next_action: 'SET_OPERATING_DAY_END',
      }),
    ]);
    const refused = await approve(ready.run.id);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('SETTING_MISSING');
    expect(rules(refused)).toEqual(['operating_day_end']);
    expect(await approvalOf(ready.run.id)).toBeNull();
    const attempts = await routes.rows<{ violations: unknown[]; facts: unknown[] }>(
      `select violations, facts from delivery_run_approval_attempt where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.facts).toHaveLength(1);
    expect(await events('dispatch.run.rollback', ready.run.id)).toHaveLength(1);
  });
});

describe('once the hub has set the end of its day', () => {
  beforeAll(() => dayEndsAt2359(routes));

  // Break caught: an approval that moves a state, sends something, records the wrong facts, or a replay that approves twice.
  it('approves a load the rider confirmed, records what it judged and moves nothing', async () => {
    const ready = await confirmedRun([parcel(), parcel()]);
    const before = await read(approver, ready.run.id);
    expect(before.run.blockers).toEqual([]);
    const outbox = await routes.rows<{ n: string }>(`select count(*) as n from outbox`);
    const key = randomUUID();
    const first = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {},
      before.etag,
      key,
    );
    expect(first.status, first.text).toBe(200);
    const run = first.json() as Run;
    expect(run.state).toBe('DRAFT');
    expect(run.approval).toMatchObject({
      state: 'APPROVED',
      approved_by: approver.identity.id,
      replaces: null,
    });
    expect(
      run.approval?.parcels
        .map((p) => [p.order_id, p.clearance, p.amount_due_minor, p.kept_reason])
        .toSorted(),
    ).toEqual(ready.orders.map((order) => [order, 'RIDER_CONFIRMED', 3500, null]).toSorted());
    expect(run.approval?.parcels.every((p) => p.evidence_attempt_ids.length === 1)).toBe(true);
    expect(first.header('etag')).not.toBe(before.etag);
    const replay = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {},
      before.etag,
      key,
    );
    expect(replay.text).toBe(first.text);
    expect(await liveApprovals(ready.run.id)).toBe(1);
    const states = await routes.rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = any($1)`,
      [ready.orders],
    );
    expect(new Set(states.map((row) => row.fulfilment_state))).toEqual(
      new Set(['READY_FOR_DISPATCH']),
    );
    expect(await routes.rows<{ n: string }>(`select count(*) as n from outbox`)).toEqual(outbox);
    // No custody, no dispatch time, no departure: the approval is a record and nothing else.
    const [custody] = await routes.rows<{
      dispatched_at: string | null;
      started_at: string | null;
      handovers: string;
    }>(
      `select r.dispatched_at, r.started_at, (select count(*) from run_custody_handover) as handovers from delivery_run as r where r.id = $1`,
      [ready.run.id],
    );
    expect(custody).toMatchObject({ dispatched_at: null, started_at: null, handovers: '0' });
    expect(await events('dispatch.run.approved', ready.run.id)).toHaveLength(1);
  });

  // Break caught: a stale request replacing a newer approval, or two live approvals.
  it('replaces the live approval only when the request names it, at the run as it now stands', async () => {
    const ready = await confirmedRun([parcel()]);
    const stale = await read(approver, ready.run.id);
    const first = await approved(ready.run.id);
    const old = await post(
      secondApprover,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {},
      stale.etag,
    );
    expect(problem(old).details?.rule).toBe('etag_mismatch');
    const unnamed = await approve(ready.run.id, {}, secondApprover);
    expect(problem(unnamed).details?.rule).toBe('approval_replaced');
    const replaced = await approved(ready.run.id, { replaces: first.approval?.id });
    expect(replaced.approval?.replaces).toBe(first.approval?.id);
    expect(replaced.approval_history).toEqual([
      expect.objectContaining({
        id: first.approval?.id,
        state: 'SUPERSEDED',
        ended_cause: 'REPLACED',
      }),
    ]);
    expect(await liveApprovals(ready.run.id)).toBe(1);
  });

  // Break caught: only the first failure told, a hold passed over, or an attempt not kept.
  // AC-SLICE-002-14: a refused approval is kept with every violation and the facts it judged.
  // AC-SLICE-002-60: every blocker is shown together with its next action and can be read before an approval is attempted (the several runs judged apart, the counts and the collection are not this test’s).
  it('refuses with every violation at once and keeps the facts judged', async () => {
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [confirmedOne, unanswered, held] = ready.orders as [string, string, string];
    await called(ready.rider, confirmedOne, confirmed);
    await called(ready.rider, held, confirmed);
    await called(ready.rider, unanswered, unreachable('NO_ANSWER'));
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values (gen_random_uuid(), $1, $2, 'DAMAGED', 'STAFF', $3, 'FIXTURE-1', $3)`,
      [held, HUB_A, randomUUID()],
    );
    const view = await read(approver, ready.run.id);
    expect(view.run.blockers?.map((b) => [b.order_id, b.rule, b.next_action]).toSorted()).toEqual(
      [
        [held, 'parcel_held', 'REMOVE_STOP'],
        [unanswered, 'unreached', 'CALL_RECIPIENT'],
      ].toSorted(),
    );
    const refused = await approve(ready.run.id);
    expect(refused.status, refused.text).toBe(409);
    expect(problem(refused).code).toBe('STATE_CONFLICT');
    expect(rules(refused)).toEqual(['parcel_held', 'unreached']);
    const attempts = await routes.rows<{ violations: Violation[]; facts: { order_id: string }[] }>(
      `select violations, facts from delivery_run_approval_attempt where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.facts.map((f) => f.order_id).toSorted()).toEqual(
      [...ready.orders].toSorted(),
    );
    expect(await approvalOf(ready.run.id)).toBeNull();
    // Another run is judged on its own, and the blocked one stays pending.
    const other = await confirmedRun([parcel()]);
    expect((await approved(other.run.id)).approval?.state).toBe('APPROVED');
    expect(await approvalOf(ready.run.id)).toBeNull();
  });

  // Break caught: a carry offered or taken without the facts that allow it, without its reason, or not recorded with its attempts.
  it('carries an unreached parcel only on a path the facts meet, with a reason Ops writes', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [confirmedOne, missed] = ready.orders as [string, string];
    await called(ready.rider, confirmedOne, confirmed);
    const stop = ready.run.stops[1] ?? '';
    const early = await approve(ready.run.id, {
      kept: [{ stop_id: stop, reason: 'Known address' }],
    });
    expect(early.status, early.text).toBe(400);
    expect(problem(early).details?.violations).toEqual([
      expect.objectContaining({ pointer: '/kept/0', rule: 'kept_not_eligible', order_id: missed }),
    ]);
    const qualifying = await unreachedTwice(ready, missed);
    const unchosen = await approve(ready.run.id);
    expect(unchosen.status, unchosen.text).toBe(422);
    expect(problem(unchosen).details?.violations).toEqual([
      expect.objectContaining({
        code: 'DISPATCH_NOT_CLEARED',
        order_id: missed,
        carry_paths: ['NOBODY_REACHED'],
      }),
    ]);
    const blank = await approve(ready.run.id, { kept: [{ stop_id: stop, reason: '   ' }] });
    expect(problem(blank).details?.violations).toEqual([
      expect.objectContaining({ pointer: '/kept/0/reason' }),
    ]);
    const run = await approved(ready.run.id, {
      kept: [{ stop_id: stop, reason: 'Known address' }],
    });
    const carried = run.approval?.parcels.find((p) => p.order_id === missed);
    expect(carried).toMatchObject({
      clearance: 'CARRIED',
      kept_reason: 'Known address',
      kept_paths: ['NOBODY_REACHED'],
    });
    expect(carried?.evidence_attempt_ids.toSorted()).toEqual(qualifying.toSorted());
  });

  // Break caught: a disputed fee carried over, or a rider's confirmation asked of nobody.
  // AC-SLICE-002-29: a parcel awaiting an Ops decision (held_for_ops) refuses the approval and has no override.
  it('offers no override of a hold', async () => {
    const ready = await releasedRun([parcel()]);
    const [disputed] = ready.orders as [string];
    await unreachedTwice(ready, disputed);
    await called(ready.rider, disputed, unreachable('FEE_DISPUTED'));
    const view = await read(approver, ready.run.id);
    expect(view.run.blockers).toEqual([
      expect.objectContaining({
        rule: 'held_for_ops',
        carry_paths: [],
        next_action: 'RESOLVE_CALL_OUTCOME',
      }),
    ]);
    const kept = await approve(ready.run.id, {
      kept: [{ stop_id: ready.run.stops[0], reason: 'Anyway' }],
    });
    expect(rules(kept)).toEqual(['kept_not_eligible']);
  });

  // Break caught: an outbound parcel let out unpaid, or an empty or unreleased load approved.
  it('refuses a draft not released, one with nothing left and a rider not checked in', async () => {
    const orders = await doorstepOrders(routes, vendor, days, [parcel()]);
    const { rider } = await checkedIn();
    const unreleased = await arrangedDeliveryRun(routes.admin, {
      orders,
      date: days.today,
      rider: rider.id,
    });
    const refused = await approve(unreleased.id);
    expect(rules(refused)).toContain('not_released');
    const bare = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const other = await doorstepOrders(routes, vendor, days, [parcel()]);
    const unready = await arrangedDeliveryRun(routes.admin, {
      orders: other,
      date: days.today,
      rider: bare.id,
      released: true,
    });
    const idle = await approve(unready.id);
    expect(problem(idle).details?.violations?.map((v) => v.code)).toEqual(
      expect.arrayContaining(['RIDER_UNAVAILABLE', 'NO_SERVICEABLE_MOTORCYCLE']),
    );
  });
});

describe('what an approval refuses', () => {
  beforeAll(() => dayEndsAt2359(routes));

  // Break caught: an officer's confirmation standing in for the rider's delivery-day call, or a parcel never called let out.
  // AC-SLICE-002-29: a parcel never called refuses the approval (DISPATCH_NOT_CLEARED), and taking it off lets the rest be approved.
  it('asks the rider’s own call, and lets the rest go once the uncalled parcel is taken off', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [officerOnly, uncalled] = ready.orders as [string, string];
    await called(officer, officerOnly, confirmed);
    expect(
      (await read(approver, ready.run.id)).run.blockers
        ?.map((b) => [b.order_id, b.rule])
        .toSorted(),
    ).toEqual(
      [
        [officerOnly, 'rider_call_owed'],
        [uncalled, 'not_called'],
      ].toSorted(),
    );
    const refused = await approve(ready.run.id);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('DISPATCH_NOT_CLEARED');
    await called(ready.rider, officerOnly, confirmed);
    const removed = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [ready.run.stops[1]], reason_code: 'FIXTURE_APPROVAL_REMOVAL' },
      (await read(officer, ready.run.id)).etag,
    );
    expect(removed.status, removed.text).toBe(200);
    expect((await approved(ready.run.id)).approval?.parcels.map((p) => p.order_id)).toEqual([
      officerOnly,
    ]);
    // A held parcel never goes, chosen or not (a disputed fee).
    const held = await releasedRun([parcel()]);
    await called(held.rider, held.orders[0] ?? '', unreachable('FEE_DISPUTED'));
    const without = await approve(held.run.id);
    expect(problem(without).code).toBe('DISPATCH_NOT_CLEARED');
    expect(rules(without)).toEqual(['held_for_ops']);
  });

  // Break caught: a commercial gate closed since planning, passed over (the gate closed by a real act).
  // AC-SLICE-002-13: one parcel whose commercial gate closed refuses the whole approval.
  it('refuses the whole run once a payer correction closes one parcel’s commercial gate', async () => {
    const ready = await confirmedRun([parcel(), parcel()]);
    const [order] = ready.orders as [string];
    const asked = await post(
      officer,
      `${API}/orders/${order}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed by both' },
      (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '',
    );
    expect(asked.status, asked.text).toBe(201);
    const correction = `${API}/payer-corrections/${(asked.json() as { id: string }).id}`;
    const decided = await post(
      senior,
      `${correction}/decision`,
      APPROVE_CORRECTION,
      (await senior.client.get(correction)).header('etag') ?? '',
    );
    expect(decided.status, decided.text).toBe(200);
    const refused = await approve(ready.run.id);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('ORDER_NOT_COMMERCIALLY_CLEARED');
    expect(problem(refused).details?.violations?.map((v) => [v.order_id, v.rule])).toEqual([
      [order, 'not_commercially_cleared'],
    ]);
    expect(await approvalOf(ready.run.id)).toBeNull();
  });

  // Break caught: an outbound parcel let out while no paid state exists (no act makes one yet, so the order is turned outbound in the fixture).
  // AC-SLICE-002-17: an outbound parcel is refused OUTBOUND_CHARGE_UNPAID at the approval whatever the credit; the paid half is owed to SLICE-005 and SLICE-007.
  it('fails closed on an outbound parcel', async () => {
    const ready = await confirmedRun([parcel()]);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set lane = 'THIRD_PARTY_HANDOFF', commercial_mode = 'STATION_DROP' where id = $1`,
        [ready.orders[0]],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const refused = await approve(ready.run.id);
    expect(problem(refused).code).toBe('OUTBOUND_CHARGE_UNPAID');
    expect(rules(refused)).toEqual(['outbound_unpaid']);
  });

  // Break caught: a bike reported before the approval passed over, or a checked spare that does not clear the blocker.
  // AC-SLICE-002-20: a reported motorcycle refuses the approval (NO_SERVICEABLE_MOTORCYCLE) until a checked substitute is given; the automatic detection is SLICE-011’s.
  // AC-SLICE-002-53: the readiness of the bike is checked at the approval: a reported bike refuses it until an authorised officer gives a checked substitute.
  it('refuses a reported motorcycle until an authorised officer gives a checked spare', async () => {
    const ready = await confirmedRun([parcel()]);
    const report = await ready.rider.client.post(
      `${API}/motorcycle-reports`,
      {
        motorcycle_registration: ready.registration,
        reference: 'FIXTURE-6',
        description: 'No brakes',
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(report.status, report.text).toBe(201);
    const refused = await approve(ready.run.id);
    expect(problem(refused).code).toBe('NO_SERVICEABLE_MOTORCYCLE');
    expect(rules(refused)).toEqual(['motorcycle_reported']);
    const swapped = await senior.client.put(
      `${API}/riders/${ready.rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: 'GW-9902-26',
        motorcycle_serviceable: true,
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(swapped.status, swapped.text).toBe(200);
    expect((await approved(ready.run.id)).approval?.state).toBe('APPROVED');
    // A motorcycle held but not checked for the day blocks too.
    const unchecked = await confirmedRun([parcel()]);
    await routes.admin.query(
      'update rider_day_readiness set motorcycle_serviceable = null where rider_id = $1 and service_date = $2',
      [unchecked.rider.id, days.today],
    );
    expect(rules(await approve(unchecked.run.id))).toEqual(['motorcycle_not_checked']);
    // A parcel promised another day since it was planned is refused (no act moves a date yet: the fixture does).
    const moved = await confirmedRun([parcel()]);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        'update delivery_commitment set committed_date = $2 where order_id = $1 and superseded_at is null',
        [moved.orders[0], days.day],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    expect(rules(await approve(moved.run.id))).toContain('date_mismatch');
  });

  // Break caught: an approval after the day has ended.
  it('refuses once the hub’s day has ended', async () => {
    const ready = await confirmedRun([parcel()]);
    const setting = async (version: number, time: string): Promise<void> => {
      await routes.admin.query(
        `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
         values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now() - interval '1 second', $5)`,
        [randomUUID(), HUB_A, version, JSON.stringify(time), randomUUID()],
      );
    };
    await setting(2, '00:01');
    try {
      const refused = await approve(ready.run.id);
      expect(refused.status, refused.text).toBe(422);
      expect(rules(refused)).toEqual(['day_closed']);
      expect(problem(refused).code).toBe('SERVICE_DATE_NOT_PERMITTED');
    } finally {
      await setting(3, '23:59');
    }
    expect((await approved(ready.run.id)).approval?.state).toBe('APPROVED');
  });
});

describe('a change of what was judged ends the approval', () => {
  beforeAll(() => dayEndsAt2359(routes));

  // Break caught: a writer that moves a judged fact and leaves the approval standing, or one that withdraws on a mere reorder.
  // AC-SLICE-002-55: clause: a reorder leaves the approval standing.
  // AC-SLICE-002-10: clause: a reorder leaves the approved load and its approval unchanged (the rider’s reorder itself is in delivery-run-release.db.test.ts).
  it('stands through a reorder and ends when a stop is taken off, naming the officer who did it', async () => {
    const ready = await confirmedRun([parcel(), parcel()]);
    await approved(ready.run.id);
    const current = await read(officer, ready.run.id);
    const reordered = await officer.client.put(
      `${API}/delivery-runs/${ready.run.id}/stops`,
      { ordered_stop_ids: [...ready.run.stops].reverse() },
      { origin: OPS, headers: { 'If-Match': current.etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(reordered.status, reordered.text).toBe(200);
    expect((await approvalOf(ready.run.id))?.state).toBe('APPROVED');
    const own = await ready.rider.client.get(`${API}/delivery-runs/${ready.run.id}`);
    const riders = await ready.rider.client.put(
      `${API}/delivery-runs/${ready.run.id}/my-stops`,
      { ordered_stop_ids: ready.run.stops },
      { headers: { 'If-Match': own.header('etag') ?? '', 'Idempotency-Key': randomUUID() } },
    );
    expect(riders.status, riders.text).toBe(200);
    expect((await approvalOf(ready.run.id))?.state).toBe('APPROVED');
    const removed = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [ready.run.stops[0]], reason_code: 'FIXTURE_APPROVAL_REMOVAL' },
      (await read(officer, ready.run.id)).etag,
    );
    expect(removed.status, removed.text).toBe(200);
    expect(await ended(ready.run.id)).toBe('STOPS_CHANGED');
    const [withdrawn] = await events('dispatch.run.approval_withdrawn', ready.run.id);
    expect(withdrawn).toMatchObject({
      actor_type: 'STAFF',
      actor_id: officer.identity.id,
      detail: { cause: 'STOPS_CHANGED' },
    });
  });

  // Break caught: a number changed and the old approval kept; a payer change waiting, approved over.
  it('ends on a corrected number and on a payer change asked for, and stays closed while one waits', async () => {
    const numbered = await confirmedRun([parcel()]);
    await approved(numbered.run.id);
    const [order] = numbered.orders as [string];
    const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const corrected = await post(
      officer,
      `${API}/orders/${order}/recipient-correction`,
      { note: 'The recipient gave another', recipient: { phone: '+233240788888' } },
      etag,
    );
    expect(corrected.status, corrected.text).toBe(200);
    expect(['CONTACT_CHANGED', 'CONFIRMATION_CHANGED', 'ORDER_CHANGED']).toContain(
      await ended(numbered.run.id),
    );

    const paid = await confirmedRun([parcel()]);
    await approved(paid.run.id);
    const [other] = paid.orders as [string];
    const asked = await post(
      officer,
      `${API}/orders/${other}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed by both' },
      (await officer.client.get(`${API}/orders/${other}`)).header('etag') ?? '',
    );
    expect(asked.status, asked.text).toBe(201);
    expect(await ended(paid.run.id)).toBe('CHANGE_REQUESTED');
    const again = await approve(paid.run.id);
    expect(rules(again)).toEqual(['payer_change_pending']);
  });

  // Break caught: a rider replaced, its bike reported or a parcel found damaged, and the approval left.
  // AC-SLICE-002-12: clause: swapping the rider withdraws a live approval of the load.
  it('ends on a rider change, a bike report and a parcel hold', async () => {
    const swapped = await confirmedRun([parcel()]);
    await approved(swapped.run.id);
    const { rider: replacement } = await checkedIn();
    const current = await read(officer, swapped.run.id);
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${swapped.run.id}/assign-rider`,
      { rider_id: replacement.id },
      { origin: OPS, headers: { 'If-Match': current.etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    expect(await ended(swapped.run.id)).toBe('RIDER_CHANGED');

    const broken = await confirmedRun([parcel()]);
    await approved(broken.run.id);
    const report = await broken.rider.client.post(
      `${API}/motorcycle-reports`,
      {
        motorcycle_registration: broken.registration,
        reference: 'FIXTURE-2',
        description: 'A flat tyre',
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(report.status, report.text).toBe(201);
    expect(await ended(broken.run.id)).toBe('RIDER_NOT_READY');

    const damaged = await confirmedRun([parcel()]);
    await approved(damaged.run.id);
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values (gen_random_uuid(), $1, $2, 'MISSING', 'STAFF', $3, 'FIXTURE-3', $3)`,
      [damaged.orders[0], HUB_A, randomUUID()],
    );
    expect(await ended(damaged.run.id)).toBe('PARCEL_HELD');
  });

  // Break caught: a suspension of the sender or a reopened intake that leaves the parcel approved.
  it('ends on a suspension of the sender and on the intake reopened', async () => {
    const theirs = await routes.vendor();
    const sender = loadArrangements(routes, theirs, days, officer);
    const suspended = await sender.confirmedRun([parcel()]);
    await approved(suspended.run.id);
    const organisation = `${API}/vendor-organizations/${theirs.row.organizationId}`;
    const version = (await senior.client.get(organisation)).header('etag') ?? '';
    const suspension = await senior.client.post(
      `${organisation}/suspension`,
      { grounds: 'NON_PAYMENT_OVERDUE', reason: 'Six weeks unpaid' },
      { origin: OPS, headers: { 'If-Match': version } },
    );
    expect(suspension.status, suspension.text).toBe(200);
    expect(await ended(suspended.run.id)).toBe('VENDOR_HELD');

    const reopened = await confirmedRun([parcel()]);
    await approved(reopened.run.id);
    const [row] = await routes.rows<{ pickup_intake_id: string }>(
      `select pickup_intake_id from "order" where id = $1`,
      [reopened.orders[0]],
    );
    const intake = `${API}/hub-intakes/${row?.pickup_intake_id ?? ''}`;
    const held = (await senior.client.get(intake)).header('etag') ?? '';
    const reopen = await post(senior, `${intake}/reopen`, { reason: 'A parcel was missed' }, held);
    expect(reopen.status, reopen.text).toBe(200);
    expect(await ended(reopened.run.id)).toBe('INTAKE_REOPENED');
  });

  // Break caught: readiness judged between the two halves of one substitution, ending an approval the rider never lost.
  it('stands through a substitution that leaves the rider ready', async () => {
    const ready = await confirmedRun([parcel()]);
    await approved(ready.run.id);
    const swapped = await senior.client.put(
      `${API}/riders/${ready.rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: 'GW-9901-26',
        motorcycle_serviceable: true,
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(swapped.status, swapped.text).toBe(200);
    expect((await approvalOf(ready.run.id))?.state).toBe('APPROVED');
  });

  // Break caught: a later call leaving an approval standing on the facts it judged.
  it('ends on a new call about a carried parcel, and can be approved again once the rider confirms', async () => {
    const carried = await releasedRun([parcel()]);
    const [missed] = carried.orders as [string];
    await unreachedTwice(carried, missed);
    await approved(carried.run.id, {
      kept: [{ stop_id: carried.run.stops[0], reason: 'Known address' }],
    });
    await called(carried.rider, missed, confirmed);
    expect(await ended(carried.run.id)).toBe('CALL_RECORDED');
    const again = await approved(carried.run.id);
    expect(again.approval?.parcels[0]).toMatchObject({ clearance: 'RIDER_CONFIRMED' });
  });

  // Break caught: a callback that returns a parcel to an approved draft, or the run cancelled, leaving the approval standing.
  // AC-SLICE-002-57: clause: cancelling the run ends its approval.
  it('ends on a callback that brings a parcel back, and on the run cancelled', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [unreached, sure] = ready.orders as [string, string];
    await called(ready.rider, sure, confirmed);
    await called(ready.rider, unreached, unreachable('NO_ANSWER'));
    const removed = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [ready.run.stops[0]], reason_code: 'FIXTURE_APPROVAL_UNREACHED' },
      (await read(officer, ready.run.id)).etag,
    );
    expect(removed.status, removed.text).toBe(200);
    await approved(ready.run.id);
    await called(ready.rider, unreached, confirmed);
    expect(await ended(ready.run.id)).toBe('STOPS_CHANGED');
    const again = await approved(ready.run.id);
    expect(again.approval?.parcels).toHaveLength(2);
    const cancelled = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/cancel`,
      { reason_code: 'FIXTURE_APPROVAL_CANCEL', accounted_for: await accountedFor(ready.run.id) },
      (await read(officer, ready.run.id)).etag,
    );
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(['STOPS_CHANGED', 'RUN_CHANGED']).toContain(await ended(ready.run.id));
  });

  // Break caught: a transfer leaving either run's approval standing.
  it('ends the approval of both runs of a transfer', async () => {
    const from = await confirmedRun([parcel(), parcel()]);
    const to = await confirmedRun([parcel()]);
    await approved(from.run.id);
    await approved(to.run.id);
    const source = await read(officer, from.run.id);
    const target = await read(officer, to.run.id);
    const moved = await post(
      officer,
      `${API}/delivery-runs/${from.run.id}/transfer-stops`,
      { stop_ids: [from.run.stops[1]], target_run_id: to.run.id, target_etag: target.etag },
      source.etag,
    );
    expect(moved.status, moved.text).toBe(200);
    expect(await ended(from.run.id)).toBe('STOPS_CHANGED');
    expect(await ended(to.run.id)).toBe('STOPS_CHANGED');
  });
});

describe('the withdrawal', () => {
  beforeAll(() => dayEndsAt2359(routes));

  // Break caught: a withdrawal without a reason, of nothing, or unrecorded.
  it('withdraws the live approval once, with the officer’s reason', async () => {
    const ready = await confirmedRun([parcel()]);
    await approved(ready.run.id);
    const path = `${API}/delivery-runs/${ready.run.id}/withdraw-approval`;
    const unsaid = await post(
      approver,
      path,
      { reason: ' ' },
      (await read(approver, ready.run.id)).etag,
    );
    expect(unsaid.status, unsaid.text).toBe(422);
    expect(problem(unsaid).code).toBe('REASON_REQUIRED');
    const withdrawn = await post(
      approver,
      path,
      { reason: 'Loading is delayed' },
      (await read(approver, ready.run.id)).etag,
    );
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect((withdrawn.json() as Run).approval).toMatchObject({
      state: 'WITHDRAWN',
      ended_cause: 'OFFICER',
      end_note: 'Loading is delayed',
    });
    const again = await post(approver, path, { reason: 'Again' }, withdrawn.header('etag') ?? '');
    expect(problem(again).details?.rule).toBe('no_approval');
    const [event] = await events('dispatch.run.approval_withdrawn', ready.run.id);
    expect(event).toMatchObject({ actor_type: 'STAFF', actor_id: approver.identity.id });
    expect((await approved(ready.run.id)).approval?.state).toBe('APPROVED');
  });
});

describe('who approves, and what a direct write may not do', () => {
  beforeAll(async () => {
    await freshSessions();
    await dayEndsAt2359(routes);
  });

  // Break caught: an officer without the dispatch key, or of another hub, approving.
  it('answers an officer without the key and an approver of another hub with a refusal', async () => {
    const ready = await confirmedRun([parcel()]);
    const etag = (await read(officer, ready.run.id)).etag;
    const without = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {},
      etag,
    );
    expect(without.status, without.text).toBe(403);
    expect(problem(without).code).toBe('PERMISSION_DENIED');
    const foreign = await post(
      otherHubApprover,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {},
      etag,
    );
    expect(foreign.status, foreign.text).toBe(403);
    expect(problem(foreign).code).toBe('HUB_SCOPE_VIOLATION');
    expect(await approvalOf(ready.run.id)).toBeNull();
  });

  // Break caught: an approval written past the function, or an ended one rewritten.
  it('lets no login write an approval, and keeps an ended one as it was', async () => {
    const ready = await confirmedRun([parcel()]);
    await approved(ready.run.id);
    const context: SecurityContext = {
      ...staffContext('dispatch.run.dispatch'),
      principalId: approver.identity.id,
    };
    for (const statement of [
      `update delivery_run_approval set state = 'WITHDRAWN' where delivery_run_id = '${ready.run.id}'`,
      `insert into delivery_run_approval_attempt (id, delivery_run_id, responsible_hub_id, attempted_by, violations, facts) values (gen_random_uuid(), '${ready.run.id}', '${HUB_A}', gen_random_uuid(), '[{}]', '[]')`,
      `select * from delivery_run_approval_attempt`,
      `select melarc.end_load_approvals(array['${ready.run.id}']::uuid[], 'OFFICER')`,
    ]) {
      expect(await asApplication(routes, context, statement), statement).toMatchObject({
        code: '42501',
      });
    }
    await expect(
      routes.admin.query(
        `update delivery_run_approval set approved_by = gen_random_uuid() where delivery_run_id = $1`,
        [ready.run.id],
      ),
    ).rejects.toThrow(/keeps what it judged/);
    expect(await liveApprovals(ready.run.id)).toBe(1);
  });

  // Break caught: a failed statement that leaves the approval, or its refused attempt, half written.
  it('leaves no approval and no attempt when the statement that asked for it fails', async () => {
    const ready = await confirmedRun([parcel()]);
    const shown = await read(approver, ready.run.id);
    const context: SecurityContext = {
      ...staffContext('dispatch.run.dispatch'),
      principalId: approver.identity.id,
    };
    const outcome = await asApplication(
      routes,
      context,
      `select (melarc.approve_delivery_run_load('${ready.run.id}'::uuid, '[]'::jsonb, null, '${randomUUID()}'::uuid, '${randomUUID()}'::uuid, '${String(shown.run.review_token)}')).approved, 1 / (select 0)`,
    );
    expect(outcome).toMatchObject({ code: '22012' });
    expect(await liveApprovals(ready.run.id)).toBe(0);
    const attempts = await routes.rows<{ n: string }>(
      `select count(*) as n from delivery_run_approval_attempt where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(Number(attempts[0]?.n)).toBe(0);
    expect((await approved(ready.run.id)).approval?.state).toBe('APPROVED');
  });
});

describe('at the same moment', () => {
  beforeAll(async () => {
    await freshSessions();
    await dayEndsAt2359(routes);
  });

  // Break caught: two officers both winning.
  it('lets one of two approvals win', async () => {
    const ready = await confirmedRun([parcel()]);
    const etag = (await read(approver, ready.run.id)).etag;
    const path = `${API}/delivery-runs/${ready.run.id}/approve-load`;
    const both = await Promise.all([
      post(approver, path, {}, etag),
      post(secondApprover, path, {}, etag),
    ]);
    expect(both.map((r) => r.status).toSorted()).toEqual([200, 409]);
    expect(await liveApprovals(ready.run.id)).toBe(1);
  });

  // Break caught: a change committed beside the approval that judged its old facts, in either order.
  it('never leaves an approval live beside a payer change or a bike report made at the same moment', async () => {
    for (const change of ['payer', 'bike'] as const) {
      const ready = await confirmedRun([parcel()]);
      const [order] = ready.orders as [string];
      const orderEtag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
      const etag = (await read(approver, ready.run.id)).etag;
      const holder = clientFor(routes.database.urlFor('postgres'));
      await holder.connect();
      try {
        await holder.query('begin');
        await holder.query('select 1 from "order" where id = $1 for update', [order]);
        const approving = post(
          approver,
          `${API}/delivery-runs/${ready.run.id}/approve-load`,
          {},
          etag,
        );
        const changing =
          change === 'payer'
            ? post(
                officer,
                `${API}/orders/${order}/payer-correction`,
                { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed' },
                orderEtag,
              )
            : ready.rider.client.post(
                `${API}/motorcycle-reports`,
                {
                  motorcycle_registration: ready.registration,
                  reference: 'FIXTURE-4',
                  description: 'A broken light',
                },
                { headers: { 'Idempotency-Key': randomUUID() } },
              );
        await waitingOnLocks(change === 'payer' ? 2 : 1);
        await holder.query('commit');
        const [first, second] = await Promise.all([approving, changing]);
        expect([200, 409, 422]).toContain(first.status);
        expect(second.status, second.text).toBe(201);
      } finally {
        await holder.end();
      }
      expect(await liveApprovals(ready.run.id), change).toBe(0);
    }
  });

  // Break caught: a readiness change that writes while the approval is judging, and finds no approval to end because none is committed yet.
  it('ends an approval the bike report raced, when the approval commits first', async () => {
    const ready = await confirmedRun([parcel()]);
    const etag = (await read(approver, ready.run.id)).etag;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(
        `select pg_advisory_xact_lock(hashtextextended('melarc.delivery_approval.rider:' || $1, 0))`,
        [ready.rider.id],
      );
      // The approval has judged nothing yet: it waits for the rider, holding the run and its orders.
      const approving = post(
        approver,
        `${API}/delivery-runs/${ready.run.id}/approve-load`,
        {},
        etag,
      );
      await waitingOnLocks(1);
      const reporting = ready.rider.client.post(
        `${API}/motorcycle-reports`,
        {
          motorcycle_registration: ready.registration,
          reference: 'FIXTURE-5',
          description: 'A loose chain',
        },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
      await waitingOnLocks(2);
      await holder.query('commit');
      const [approval, report] = await Promise.all([approving, reporting]);
      expect(approval.status, approval.text).toBe(200);
      expect(report.status, report.text).toBe(201);
    } finally {
      await holder.end();
    }
    expect(await ended(ready.run.id)).toBe('RIDER_NOT_READY');
  });

  // Break caught: a change committed after the approval judged and before it wrote, finding no approval to end.
  it('ends an approval a payer change raced, when the change comes after the judgement', async () => {
    const ready = await confirmedRun([parcel()]);
    const [order] = ready.orders as [string];
    const orderEtag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const etag = (await read(approver, ready.run.id)).etag;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      // An approval of the run not yet committed (its keys unchecked, so that it holds nothing of the run): the real one judges, then waits to write.
      await holder.query('begin');
      await holder.query('set local session_replication_role = replica');
      await holder.query(
        `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by)
         values (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid())`,
        [ready.run.id, HUB_A, ready.rider.id, days.today],
      );
      const approving = post(
        approver,
        `${API}/delivery-runs/${ready.run.id}/approve-load`,
        {},
        etag,
      );
      await waitingOnLocks(1);
      const changing = post(
        officer,
        `${API}/orders/${order}/payer-correction`,
        { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed' },
        orderEtag,
      );
      await Promise.race([changing, waitingOnLocks(2)]);
      await holder.query('rollback');
      const [approval, change] = await Promise.all([approving, changing]);
      expect(approval.status, approval.text).toBe(200);
      expect(change.status, change.text).toBe(201);
    } finally {
      await holder.end();
    }
    expect(await ended(ready.run.id)).toBe('CHANGE_REQUESTED');
  });

  // Break caught: a parcel of a full run dropped from what was judged, or a statement per parcel.
  it('approves a run of sixty-four parcels in the statements a run of one takes', async () => {
    const statementsOf = async (ready: Ready): Promise<number> => {
      const shown = await read(approver, ready.run.id);
      // The request writes its session's activity only where the last write is older than the coalescing window (30 s), which the time the arrangement took decides and the approval does not: the
      // officer's activity is made current here, so that both measurements are of the approval's own statements.
      await routes.admin.query(
        `update session set last_activity_at = clock_timestamp() where principal_id = $1 and terminated_at is null`,
        [approver.identity.id],
      );
      const { result, statements } = await routes.kit.trace(() =>
        post(
          approver,
          `${API}/delivery-runs/${ready.run.id}/approve-load`,
          { review_token: shown.run.review_token },
          shown.etag,
        ),
      );
      expect(result.status, result.text).toBe(200);
      expect((result.json() as Run).approval?.parcels).toHaveLength(ready.orders.length);
      return statements.length;
    };
    const one = await statementsOf(await confirmedRun([parcel()]));
    const full = await statementsOf(await confirmedRun(Array.from({ length: 64 }, () => parcel())));
    expect(full).toBe(one);
  }, 240_000);
});

describe('an approval is of the facts the officer was shown (H5)', () => {
  beforeAll(async () => {
    await freshSessions();
    await dayEndsAt2359(routes);
  });

  const attemptRows = async (runId: string): Promise<number> =>
    Number(
      (
        await routes.rows<{ n: string }>(
          `select count(*) as n from delivery_run_approval_attempt where delivery_run_id = $1`,
          [runId],
        )
      )[0]?.n,
    );

  // Break caught: an approval that records evidence the officer never saw (a third party's offer made after the review, with the stops unchanged), or
  // one that counts the stale request as a refusal of the business.
  it('answers a request made on evidence that has since changed as obsolete, recording and replacing nothing', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [sure, unanswered] = ready.orders as [string, string];
    const [, unansweredStop] = ready.run.stops as [string, string];
    await called(ready.rider, sure, confirmed);
    await unreachedTwice(ready, unanswered);
    const shown = await read(approver, ready.run.id);
    expect(shown.run.blockers?.find((b) => b.order_id === unanswered)?.next_action).toBe(
      'CHOOSE_CARRY_OR_REMOVE',
    );
    // After the review a neighbour offers to receive it: no stop changes, so the run's own tag does not.
    await called(ready.rider, unanswered, {
      outcome: 'unreachable',
      reason_code: 'THIRD_PARTY_ANSWERED',
      note: 'The neighbour offered to receive it',
    });
    const refusals = await attemptRows(ready.run.id);
    const events_ = (await events('dispatch.run.rollback', ready.run.id)).length;
    const stale = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {
        review_token: shown.run.review_token,
        kept: [{ stop_id: unansweredStop, reason: 'Reviewed with the rider' }],
      },
      shown.etag,
    );
    expect(stale.status, stale.text).toBe(409);
    expect(problem(stale).details?.rule).toBe('facts_changed');
    expect(await approvalOf(ready.run.id)).toBeNull();
    expect(await attemptRows(ready.run.id)).toBe(refusals);
    expect(await events('dispatch.run.rollback', ready.run.id)).toHaveLength(events_);
    // Shown the run again, the officer carries it, and the approval records the evidence that was there.
    const again = await read(approver, ready.run.id);
    expect(again.run.review_token).not.toBe(shown.run.review_token);
    const done = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { kept: [{ stop_id: unansweredStop, reason: 'Reviewed with the rider' }] },
      again.etag,
    );
    expect(done.status, done.text).toBe(200);
    const carried = (done.json() as Run).approval?.parcels.find((p) => p.order_id === unanswered);
    expect(carried?.kept_paths?.toSorted()).toEqual(['NOBODY_REACHED', 'THIRD_PARTY_ANSWERED']);
    expect(carried?.evidence_attempt_ids).toHaveLength(3);
  });

  // Break caught: an amount or a payer that moved between the review and the request, with the same stops, taken into an approval unseen.
  it('is obsolete when the amount a recipient owes moved with the same stops (fixture: the database moves it, as an approved change would)', async () => {
    const ready = await confirmedRun([parcel()]);
    const [order] = ready.orders as [string];
    const shown = await read(approver, ready.run.id);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set payer_allocation = jsonb_set(jsonb_set(payer_allocation, '{recipient_minor}', '0'), '{sender_minor}', (payer_allocation ->> 'recipient_minor')::jsonb) where id = $1`,
        [order],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const stale = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { review_token: shown.run.review_token },
      shown.etag,
    );
    expect(stale.status, stale.text).toBe(409);
    expect(problem(stale).details?.rule).toBe('facts_changed');
    expect(await approvalOf(ready.run.id)).toBeNull();
  });

  // Break caught: a token that a reorder changes, or a request that the same facts do not accept, or a duplicate that is judged twice.
  it('survives a reorder, is taken once by a repeated request and is refused when it is not the run’s own', async () => {
    const ready = await confirmedRun([parcel(), parcel()]);
    const shown = await read(approver, ready.run.id);
    const reordered = await officer.client.put(
      `${API}/delivery-runs/${ready.run.id}/stops`,
      { ordered_stop_ids: [...ready.run.stops].reverse() },
      { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(reordered.status, reordered.text).toBe(200);
    const after = await read(approver, ready.run.id);
    expect(after.run.review_token).toBe(shown.run.review_token);
    const key = randomUUID();
    const first = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { review_token: shown.run.review_token },
      after.etag,
      key,
    );
    expect(first.status, first.text).toBe(200);
    const replay = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      { review_token: shown.run.review_token },
      after.etag,
      key,
    );
    expect(replay.text).toBe(first.text);
    expect(await liveApprovals(ready.run.id)).toBe(1);
    // Another run's token is no token of this one.
    const other = await confirmedRun([parcel()]);
    const foreign = await post(
      approver,
      `${API}/delivery-runs/${other.run.id}/approve-load`,
      { review_token: shown.run.review_token },
      (await read(approver, other.run.id)).etag,
    );
    expect(foreign.status, foreign.text).toBe(409);
    expect(problem(foreign).details?.rule).toBe('facts_changed');
    // A request with none is no request.
    const none = await approver.client.post(
      `${API}/delivery-runs/${other.run.id}/approve-load`,
      {},
      {
        origin: OPS,
        headers: {
          'If-Match': (await read(approver, other.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(none.status, none.text).toBe(400);
  });

  // Break caught: a path an officer's confirmation opens that the rider's miss BEFORE it also opens, or one the approval takes without the two
  // attempts (X116, the audit's H3 at the approval).
  it('carries a parcel the officer reached and the rider then missed, with those two attempts, and not the other way round', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [right, wrong] = ready.orders as [string, string];
    const [rightStop, wrongStop] = ready.run.stops as [string, string];
    const ops = await called(officer, right, confirmed);
    const miss = await called(ready.rider, right, unreachable('NO_ANSWER'));
    await called(ready.rider, wrong, unreachable('NO_ANSWER'));
    await called(officer, wrong, confirmed);
    const refused = await approve(ready.run.id, {
      kept: [{ stop_id: wrongStop, reason: 'The rider failed first' }],
    });
    expect(refused.status, refused.text).toBe(400);
    expect(rules(refused)).toContain('kept_not_eligible');
    const taken = await post(
      officer,
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [wrongStop], reason_code: 'FIXTURE_APPROVAL_REMOVAL' },
      (await read(officer, ready.run.id)).etag,
    );
    expect(taken.status, taken.text).toBe(200);
    const done = await approve(ready.run.id, {
      kept: [{ stop_id: rightStop, reason: 'Reached by the office, then missed by the rider' }],
    });
    expect(done.status, done.text).toBe(200);
    const carried = (done.json() as Run).approval?.parcels.find((p) => p.order_id === right);
    expect(carried).toMatchObject({ clearance: 'CARRIED', kept_paths: ['REACHED_BY_OPS'] });
    expect(carried?.evidence_attempt_ids.toSorted()).toEqual(
      [
        ops.confirmation_attempts[0]?.attempt_id,
        miss.confirmation_attempts[1]?.attempt_id,
      ].toSorted(),
    );
  });
});

describe('the answer of an approval and the next read say the same (M4)', () => {
  beforeAll(async () => {
    await freshSessions();
    await dayEndsAt2359(routes);
  });

  // Break caught: a conditional approval whose own answer says nothing blocks and whose next read asks again to choose, or a refusal that offers a
  // carry for a parcel something else keeps off the load.
  it('tells an approved carry as approved, offers no carry to a parcel held on other grounds and keeps every blocker', async () => {
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [sure, carried, held] = ready.orders as [string, string, string];
    const [, carriedStop, heldStop] = ready.run.stops as [string, string, string];
    await called(ready.rider, sure, confirmed);
    await unreachedTwice(ready, carried);
    await unreachedTwice(ready, held);
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'MISSING', 'STAFF', $4, 'FIXTURE-M4', $4)`,
      [randomUUID(), held, HUB_A, randomUUID()],
    );
    const before = await read(approver, ready.run.id);
    const byOrder = (blockers: Run['blockers'], order: string) =>
      (blockers ?? [])
        .filter((b) => b.order_id === order)
        .map((b) => [b.rule, b.next_action, b.carry_paths]);
    expect(byOrder(before.run.blockers, carried)).toEqual([
      ['unreached', 'CHOOSE_CARRY_OR_REMOVE', ['NOBODY_REACHED']],
    ]);
    expect(
      byOrder(before.run.blockers, held)
        .map(([rule]) => rule)
        .toSorted(),
    ).toEqual(['parcel_held', 'unreached']);
    expect(
      (before.run.blockers ?? [])
        .filter((b) => b.order_id === held)
        .every((b) => b.carry_paths.length === 0),
    ).toBe(true);
    expect(
      (before.run.blockers ?? []).filter((b) => b.order_id === held).map((b) => b.next_action),
    ).not.toContain('CHOOSE_CARRY_OR_REMOVE');
    // The held parcel taken off, the carry chosen: the answer and the next read are one.
    expect(
      (
        await post(
          officer,
          `${API}/delivery-runs/${ready.run.id}/remove-stop`,
          { stop_ids: [heldStop], reason_code: 'FIXTURE_APPROVAL_REMOVAL' },
          (await read(officer, ready.run.id)).etag,
        )
      ).status,
    ).toBe(200);
    const done = await approve(ready.run.id, {
      kept: [{ stop_id: carriedStop, reason: 'The rider tries again on its way' }],
    });
    expect(done.status, done.text).toBe(200);
    const answered = done.json() as Run;
    const next = await read(approver, ready.run.id);
    expect(answered.blockers).toEqual([]);
    expect(next.run.blockers).toEqual([]);
    expect(next.run.review_token).toBe(answered.review_token);
    expect(next.run.approval?.parcels.map((p) => p.clearance).toSorted()).toEqual([
      'CARRIED',
      'RIDER_CONFIRMED',
    ]);
    // A replacement that chooses nothing is asked as a new request: the carried parcel is not preselected from the approval standing.
    const replacement = await approve(ready.run.id, { replaces: next.run.approval?.id });
    expect(replacement.status, replacement.text).toBe(422);
    expect(problem(replacement).code).toBe('DISPATCH_NOT_CLEARED');
    expect(await approvalOf(ready.run.id)).toMatchObject({ state: 'APPROVED' });
    // Withdrawn, the same answer and read: what the approval chose is asked again.
    const withdrawn = await post(
      approver,
      `${API}/delivery-runs/${ready.run.id}/withdraw-approval`,
      { reason: 'The load is rearranged' },
      (await read(approver, ready.run.id)).etag,
    );
    expect(withdrawn.status, withdrawn.text).toBe(200);
    const afterwards = await read(approver, ready.run.id);
    expect((withdrawn.json() as Run).blockers).toEqual(afterwards.run.blockers);
    expect((withdrawn.json() as Run).review_token).toBe(afterwards.run.review_token);
    expect(byOrder(afterwards.run.blockers, carried)).toEqual([
      ['unreached', 'CHOOSE_CARRY_OR_REMOVE', ['NOBODY_REACHED']],
    ]);
  });
});

describe('an approval whose day has ended stays ended (M2, closed out on 15 December 2026)', () => {
  beforeAll(async () => {
    await freshSessions();
    await dayEndsAt2359(routes);
  });

  // The change takes effect at the moment it is made, never before the approval it follows: the history of the setting is what an approval's end is read from.
  let version = 20;
  const setting = async (time: string): Promise<void> => {
    version += 1;
    await routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now(), $5)`,
      [randomUUID(), HUB_A, version, JSON.stringify(time), randomUUID()],
    );
  };

  // Break caught: a stored approval that reads as usable again because a later setting extended the hub's day after the approval had reached its end, the
  // day-end worker (C5) not having ended it yet; the new decision, judged by the setting now in force, not read as current.
  it('is read as expired once its day has ended and never as current again, and a fresh approval is a new decision', async () => {
    const ready = await confirmedRun([parcel()]);
    const first = await approved(ready.run.id);
    expect(first.approval).toMatchObject({ state: 'APPROVED', expired: false });
    await setting('00:01');
    const ended = (await read(approver, ready.run.id)).run.approval;
    expect(ended).toMatchObject({ id: first.approval?.id, state: 'APPROVED', expired: true });
    // The hub's day is long enough again: the approval that reached its end is not made usable by it.
    await setting('23:59');
    expect((await read(approver, ready.run.id)).run.approval).toMatchObject({
      id: first.approval?.id,
      state: 'APPROVED',
      expired: true,
    });
    // A new approval of the same load, asked while the day is open, is current.
    const next = await approved(ready.run.id, { replaces: first.approval?.id });
    expect(next.approval).toMatchObject({ state: 'APPROVED', expired: false });
    expect(next.approval?.id).not.toBe(first.approval?.id);
    expect((await read(approver, ready.run.id)).run.approval).toMatchObject({
      id: next.approval?.id,
      expired: false,
    });
  });
});

describe('a callback, a cancellation and an approval at the same moment (X27: the callback and the approval through their routes, the cancellation through the database function that its route calls)', () => {
  // Sessions of their own: the acts of a race are many for one minute's allowance of a session.
  let raceOfficer: Actor;
  let raceApprover: Actor;
  beforeAll(async () => {
    await dayEndsAt2359(routes);
    raceOfficer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    raceApprover = await routes.actor(approverBundle, HUB_A);
  });

  type Act = 'callback' | 'cancel' | 'approve';

  /** A released run whose second parcel was taken off for a failed contact (its rider may call back) and whose first the rider confirmed. */
  async function arranged() {
    const ready = await releasedRun([parcel(), parcel()]);
    const [sure, away] = ready.orders as [string, string];
    const [, awayStop] = ready.run.stops as [string, string];
    await called(ready.rider, sure, confirmed);
    await called(ready.rider, away, unreachable('NO_ANSWER'));
    const taken = await post(
      raceOfficer,
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [awayStop], reason_code: 'FIXTURE_APPROVAL_UNREACHED' },
      (await read(raceOfficer, ready.run.id)).etag,
    );
    expect(taken.status, taken.text).toBe(200);
    return { ready, sure, away };
  }

  /**
   * The three acts started in the given order while the run is held, so that each takes its lock in that order once the run is let go. The callback is
   * the rider's own confirmation and the approval is the route, asked as the officer saw the run before the race began; the cancellation is NOT the
   * route but the database function the route calls (which asks no `ETag`: the route compares it before the function runs), so that its place in the
   * order of the locks is the one under test. The route's own refusal of a stale read is shown by the test after these four.
   */
  async function race(order: readonly Act[]) {
    const { ready, away } = await arranged();
    const record = await raceOfficer.client.get(`${API}/orders/${away}/confirmation`);
    const version = (record.json() as { contact_version: string }).contact_version;
    const shown = await read(raceApprover, ready.run.id);
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    const answers = new Map<Act, Promise<{ status: number; text: string }>>();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [ready.run.id]);
      const start = (act: Act): Promise<{ status: number; text: string }> => {
        if (act === 'callback') {
          return ready.rider.client.post(
            `${API}/orders/${away}/confirmation/attempts`,
            { contact_version: version, ...confirmed },
            { headers: { 'Idempotency-Key': randomUUID() } },
          );
        }
        if (act === 'approve') {
          return post(
            raceApprover,
            `${API}/delivery-runs/${ready.run.id}/approve-load`,
            { review_token: shown.run.review_token },
            shown.etag,
          );
        }
        return asApplication(
          routes,
          staffContext('dispatch.run.create'),
          `select melarc.cancel_delivery_run('${ready.run.id}', '{"reason_code":"FIXTURE_APPROVAL_CANCEL"}'::jsonb, null, '[]'::jsonb)`,
        ).then((rows) => ({ status: Array.isArray(rows) ? 200 : 409, text: JSON.stringify(rows) }));
      };
      for (const [place, act] of order.entries()) {
        answers.set(act, start(act));
        await waitingOnLocks(place + 1);
      }
      await holder.query('commit');
    } finally {
      await holder.end();
    }
    const settled = Object.fromEntries(
      await Promise.all([...answers].map(async ([act, answer]) => [act, await answer] as const)),
    ) as Record<Act, { status: number; text: string }>;
    const stops = await routes.rows<{ order_id: string; state: string; live: boolean }>(
      `select order_id, state, released_at is null as live from delivery_stop where delivery_run_id = $1`,
      [ready.run.id],
    );
    const run = await routes.rows<{ state: string }>(
      `select state from delivery_run where id = $1`,
      [ready.run.id],
    );
    return {
      ready,
      away,
      settled,
      stops,
      run: run[0]?.state,
      live: await liveApprovals(ready.run.id),
    };
  }

  // Break caught: a restoration beside a cancellation that leaves a claim on a cancelled run, a second stop for the parcel, or an approval of a run
  // that no longer exists; in any order of the three.
  it.each([
    ['callback', 'cancel', 'approve'],
    ['cancel', 'callback', 'approve'],
    ['approve', 'cancel', 'callback'],
    ['approve', 'callback', 'cancel'],
  ] as const)('keeps the run coherent when they arrive as %s, %s, %s', async (...order) => {
    const done = await race(order);
    const live = done.stops.filter((stop) => stop.live);
    const ofAway = done.stops.filter((stop) => stop.order_id === done.away && stop.live);
    // Never two stops claiming the parcel, never a claim on a cancelled run, never an approval standing beside a cancellation.
    expect(ofAway.length).toBeLessThanOrEqual(1);
    if (done.run === 'CANCELLED') {
      expect(live).toEqual([]);
      expect(done.live).toBe(0);
    }
    // A restored parcel was restored once; a parcel not restored has no stop of this run beyond its removal.
    const restored = done.stops.filter((stop) => stop.order_id === done.away);
    const callback = done.settled.callback;
    if (callback.status === 201) {
      expect(restored.length).toBeLessThanOrEqual(2);
    } else {
      expect([404, 409], callback.text).toContain(callback.status);
      expect(restored).toHaveLength(1);
    }
    // An approval that stands is of a run that is still a draft and holds what it judged.
    if (done.live === 1) {
      expect(done.run).toBe('DRAFT');
      expect(live.map((stop) => stop.order_id)).not.toContain(done.away);
    }
    // The answers are each told once, whatever the order.
    for (const answer of Object.values(done.settled))
      expect([200, 201, 404, 409, 422]).toContain(answer.status);
  });

  // The route's own guard (the cancellation of the race above is the function behind it): a cancellation made on a read that an approval or a callback has
  // since changed is told so, and cancels nothing.
  it('refuses, through the route, a cancellation made on a read that an approval or a callback has since changed', async () => {
    const { ready, away } = await arranged();
    const shown = await read(raceOfficer, ready.run.id);
    // A callback: the rider confirms the parcel it may call back (the run is read again by whoever acts next).
    await called(ready.rider, away, confirmed);
    const afterCallback = await post(
      raceOfficer,
      `${API}/delivery-runs/${ready.run.id}/cancel`,
      { reason_code: 'FIXTURE_APPROVAL_CANCEL' },
      shown.etag,
    );
    expect(afterCallback.status, afterCallback.text).toBe(409);
    expect(problem(afterCallback).details?.rule).toBe('etag_mismatch');
    // An approval: the officer saw the run before it was approved.
    const beforeApproval = await read(raceOfficer, ready.run.id);
    expect((await approve(ready.run.id, {}, raceApprover)).status).toBe(200);
    const afterApproval = await post(
      raceOfficer,
      `${API}/delivery-runs/${ready.run.id}/cancel`,
      { reason_code: 'FIXTURE_APPROVAL_CANCEL' },
      beforeApproval.etag,
    );
    expect(afterApproval.status, afterApproval.text).toBe(409);
    expect(problem(afterApproval).details?.rule).toBe('etag_mismatch');
    expect(
      await routes.rows<{ state: string }>(`select state from delivery_run where id = $1`, [
        ready.run.id,
      ]),
    ).toEqual([{ state: 'DRAFT' }]);
    expect(await liveApprovals(ready.run.id)).toBe(1);
    // Asked again on the run as it now stands, the same cancellation is made.
    const fresh = await post(
      raceOfficer,
      `${API}/delivery-runs/${ready.run.id}/cancel`,
      { reason_code: 'FIXTURE_APPROVAL_CANCEL', accounted_for: await accountedFor(ready.run.id) },
      (await read(raceOfficer, ready.run.id)).etag,
    );
    expect(fresh.status, fresh.text).toBe(200);
    expect(await liveApprovals(ready.run.id)).toBe(0);
  });
});
