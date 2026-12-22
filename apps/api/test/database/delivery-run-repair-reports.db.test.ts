import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  conditionPhotos,
  recorded,
  reports,
  resolves,
  riderReads,
  staffReads,
  type Approved,
  type DiscrepancyFacts,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair of Batch 4 (the owner's instruction of 15 December 2026), A1, A2 and A7: **a load can carry several faults**, a report names the load it is about, a parcel
 * under an open report is protected until Ops resolves it, a cancellation accounts for the parcels it takes off, and every open report can be reached. Real orders promised today,
 * the real routes, the real database; the officers hold fixture bundles because `dispatch.run.dispatch` is granted to no bundle.
 */
const REMOVAL = 'FIXTURE_REPAIR_REMOVAL';
const CANCELLATION = 'FIXTURE_REPAIR_CANCEL';
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [REMOVAL, CANCELLATION],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Problem {
  readonly code: string;
  readonly details?: {
    rule?: string;
    violations?: { rule: string; code: string; pointer: string }[];
  };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;
const violationRules = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((each) => each.rule).toSorted();

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

async function approvedRun(count = 3): Promise<Approved> {
  const ready = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  return approvedLoad(ready, approver, senior);
}

const approvalsOf = (runId: string) =>
  rows<{ id: string; state: string; ended_cause: string | null }>(
    `select id, state, ended_cause from delivery_run_approval where delivery_run_id = $1 order by approved_at`,
    [runId],
  );
const events = (code: string, runId: string) =>
  rows<{ actor_type: string; detail: Record<string, unknown> | null }>(
    `select actor_type, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );
const stopOf = async (runId: string, orderId: string) =>
  (
    await rows<{ id: string; state: string; released_at: string | null; reason: string | null }>(
      `select id, state, released_at, skip_snapshot ->> 'reason_code' as reason from delivery_stop where delivery_run_id = $1 and order_id = $2 order by created_at desc`,
      [runId, orderId],
    )
  )[0];
const holdsOf = (orderId: string) =>
  rows<{
    kind: string;
    accountable_holder_type: string;
    holder_basis: string;
    recorded_by: string;
    released_at: string | null;
  }>(
    `select kind, accountable_holder_type, holder_basis, recorded_by, released_at from parcel_hold where order_id = $1`,
    [orderId],
  );

async function officerPosts(
  actor: Actor,
  runId: string,
  path: string,
  body: Record<string, unknown>,
  etag?: string,
): Promise<TestResponse> {
  return actor.client.post(`${RUNS}/${runId}/${path}`, body, {
    origin: OPS,
    headers: {
      'If-Match': etag ?? (await staffReads(actor, runId)).etag,
      'Idempotency-Key': randomUUID(),
    },
  });
}

const approveAgain = async (approved: Approved): Promise<TestResponse> => {
  const shown = await staffReads(senior, approved.ready.run.id);
  return officerPosts(
    approver,
    approved.ready.run.id,
    'approve-load',
    { review_token: shown.run.review_token ?? '' },
    shown.etag,
  );
};

const openReports = async (runId: string): Promise<DiscrepancyFacts[]> =>
  ((await staffReads(senior, runId)).run.discrepancies ?? []).filter(
    (each) => each.state === 'OPEN',
  );

describe('one load, several faults (A1)', () => {
  /**
   * The rider found two faults in one approved load: a parcel is not in the bag (X35) and a parcel it was not told of is (X46/X47). Both are reported against the approval it reviewed,
   * in either order, the first ends the approval and the second does not end anything twice, Ops resolves each by its own evidence, and the corrected list is the 3 parcels that match.
   */
  async function bothFaults(first: 'MISSING' | 'UNEXPECTED'): Promise<void> {
    const approved = await approvedRun(4);
    const { ready } = approved;
    const [, , , lost] = ready.orders as [string, string, string, string];
    const other = await approvedRun(1);
    const elsewhere = other.ready.orders[0] ?? '';
    const missing = { approval_id: approved.approval, kind: 'MISSING', order_id: lost };
    const unexpected = {
      approval_id: approved.approval,
      kind: 'UNEXPECTED',
      parcel_reference: 'ACC-X-47',
    };
    for (const body of first === 'MISSING' ? [missing, unexpected] : [unexpected, missing]) {
      const made = await reports(ready.rider, ready.run.id, body);
      expect(made.status, made.text).toBe(201);
    }
    // One withdrawal, in the rider's name, for the first fault; the second ended nothing.
    expect(await approvalsOf(ready.run.id)).toEqual([
      { id: approved.approval, state: 'WITHDRAWN', ended_cause: 'LOAD_DISCREPANCY' },
    ]);
    expect(await events('dispatch.run.approval_withdrawn', ready.run.id)).toHaveLength(1);
    const shown = await staffReads(senior, ready.run.id);
    expect(shown.run.discrepancies_open_count).toBe(2);
    expect(shown.run.discrepancies?.map((each) => each.approval_id)).toEqual([
      approved.approval,
      approved.approval,
    ]);
    // The original receipt is refused, by the rider and by an officer: the approval is no longer the load.
    const byRider = await acknowledged(ready.rider, approved);
    expect(byRider.status, byRider.text).toBe(409);
    expect(ruleOf(byRider)).toBe('approval_not_live');
    const byOfficer = await recorded(approver, approved);
    expect(byOfficer.status, byOfficer.text).toBe(409);
    expect(ruleOf(byOfficer)).toBe('approval_not_live');
    const lostReport = (await openReports(ready.run.id)).find((each) => each.kind === 'MISSING');
    const extraReport = (await openReports(ready.run.id)).find(
      (each) => each.kind === 'UNEXPECTED',
    );
    expect(lostReport?.order_id).toBe(lost);
    // Resolved independently: the missing parcel comes off and is held; the load is still not approvable while the other fault stands.
    const removed = await resolves(approver, ready.run.id, lostReport?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-A1-1',
    });
    expect(removed.status, removed.text).toBe(200);
    expect((removed.json() as { discrepancies_open_count: number }).discrepancies_open_count).toBe(
      1,
    );
    const blocked = await approveAgain(approved);
    expect(blocked.status, blocked.text).toBe(409);
    expect(ruleOf(blocked)).toBe('discrepancy_open');
    // A report that names no parcel blocks the run itself: the shared list says so (a violation of the run, no stop), and the page's blockers are the same list.
    expect(violationRules(blocked)).toContain('discrepancy_open');
    expect(
      (
        (await staffReads(senior, ready.run.id)).run as unknown as {
          blockers: { rule: string; stop_id: string | null; next_action: string }[];
        }
      ).blockers.find((each) => each.rule === 'discrepancy_open' && each.stop_id === null),
    ).toMatchObject({ next_action: 'RESOLVE_REPORT' });
    // The unexpected parcel is identified (the rider is told nothing of where it belongs), and only its verified return closes the report.
    const identified = await resolves(approver, ready.run.id, extraReport?.id ?? '', {
      resolution: 'IDENTIFIED_RETURNED',
      identified_order_id: elsewhere,
    });
    expect(identified.status, identified.text).toBe(200);
    const theirs = (await riderReads(ready.rider, ready.run.id)).run.discrepancies?.find(
      (each) => each.id === extraReport?.id,
    );
    expect(theirs).toMatchObject({
      state: 'OPEN',
      identified_order_id: null,
      pending_action: null,
    });
    expect(JSON.stringify(await riderReads(ready.rider, ready.run.id))).not.toContain(elsewhere);
    expect((await approveAgain(approved)).status).toBe(409);
    const returned = await resolves(approver, ready.run.id, extraReport?.id ?? '', {
      resolution: 'RETURN_VERIFIED',
      reference: 'RACK-3 check',
    });
    expect(returned.status, returned.text).toBe(200);
    // The corrected list is a new approval of the 3 that match, and it is received.
    const fresh = await approvedLoad(ready, approver, senior);
    expect(fresh.approval).not.toBe(approved.approval);
    const received = await acknowledged(ready.rider, fresh);
    expect(received.status, received.text).toBe(200);
    expect((received.json() as { receipt: { parcel_count: number } }).receipt.parcel_count).toBe(3);
    // Only the parcels that match enter custody (one expectation of cash for each), and the missing one stays visible for the investigation, held under its incident.
    expect(
      await rows(
        `select 1 from rider_cash_custody where delivery_run_id = $1 and state = 'EXPECTED'`,
        [ready.run.id],
      ),
    ).toHaveLength(3);
    expect(await holdsOf(lost)).toHaveLength(1);
    expect(
      (await staffReads(senior, ready.run.id)).run.discrepancies?.find(
        (each) => each.order_id === lost,
      ),
    ).toMatchObject({ state: 'RESOLVED', resolution: 'REMOVED_AND_HELD' });
    // The first approval cannot be named for another report any more: its investigation is over.
    const late = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'OTHER',
      note: 'One more thing',
    });
    expect(late.status, late.text).toBe(409);
    expect(ruleOf(late)).toBe('approval_not_live');
  }

  // Break caught (X35, X46, X47): a second fault that ends the approval again, or is refused while the first investigation is open, or a report made against "the latest" approval.
  it('takes a missing parcel and an unexpected one against the same load, the missing one first, and closes each by its own evidence', async () => {
    await bothFaults('MISSING');
  });

  it('takes them the other way round too: the unexpected parcel first', async () => {
    await bothFaults('UNEXPECTED');
  });

  // Break caught: a retry that reports twice, a duplicate or contradictory fault accepted, a report of a load that is not the rider's, one that raced the receipt and lost told nothing.
  it('is safe to repeat, refuses a duplicate and a contradiction, and tells a report that raced the receipt to dispute it instead', async () => {
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [p1, p2] = ready.orders as [string, string, string];
    const key = randomUUID();
    const body = { approval_id: approved.approval, kind: 'MISSING', order_id: p2 };
    const first = await reports(ready.rider, ready.run.id, body, key);
    const again = await reports(ready.rider, ready.run.id, body, key);
    expect([first.status, again.status], again.text).toEqual([201, 201]);
    expect(await openReports(ready.run.id)).toHaveLength(1);
    expect(await events('dispatch.run.load_discrepancy_reported', ready.run.id)).toHaveLength(1);
    // A different key for the same fault of the same parcel is that report; a different fault of the same parcel contradicts it.
    const duplicate = await reports(ready.rider, ready.run.id, body);
    expect(duplicate.status, duplicate.text).toBe(409);
    expect(ruleOf(duplicate)).toBe('already_reported');
    const photos = await conditionPhotos(routes, ready.rider.id, p2);
    const contradiction = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'DAMAGED',
      order_id: p2,
      evidence_ids: photos,
    });
    expect(contradiction.status, contradiction.text).toBe(409);
    expect(ruleOf(contradiction)).toBe('contradicts_open_report');
    // The request must name exactly one load.
    const neither = await reports(ready.rider, ready.run.id, {
      approval_id: undefined,
      kind: 'OTHER',
      note: 'x',
    });
    expect(neither.status, neither.text).toBe(400);
    expect(ruleOf(neither)).toBe('names_the_load');
    const both = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      receipt_id: randomUUID(),
      kind: 'OTHER',
      note: 'x',
    });
    expect(both.status, both.text).toBe(400);
    expect(ruleOf(both)).toBe('names_the_load');
    // Another rider names the approval and is told the run is not its own, as for a run that does not exist.
    const stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const foreign = await reports(stranger, ready.run.id, {
      approval_id: approved.approval,
      kind: 'OTHER',
      note: 'x',
    });
    expect(problem(foreign).code).toBe('NOT_ASSIGNED_RIDER');
    // Ops resolves it and approves the corrected list; the first approval is then history and cannot be reported against.
    const reported = (await openReports(ready.run.id))[0];
    const done = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-A1-2',
    });
    expect(done.status, done.text).toBe(200);
    const fresh = await approvedLoad(ready, approver, senior);
    const stale = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: p1,
    });
    expect(stale.status, stale.text).toBe(409);
    expect(ruleOf(stale)).toBe('approval_not_live');
    // The officer receives the corrected list on the rider's word. A report that was in flight for the approval it received on is told the load was received, and the rider's
    // genuine dispute of the receipt is still possible, against the receipt.
    const received = await recorded(approver, fresh);
    expect(received.status, received.text).toBe(200);
    const raced = await reports(ready.rider, ready.run.id, {
      approval_id: fresh.approval,
      kind: 'MISSING',
      order_id: p1,
    });
    expect(raced.status, raced.text).toBe(409);
    expect(ruleOf(raced)).toBe('approval_received');
    const receiptId = (received.json() as { receipt: { id: string } }).receipt.id;
    const dispute = await reports(ready.rider, ready.run.id, {
      receipt_id: receiptId,
      kind: 'MISSING',
      order_id: p1,
    });
    expect(dispute.status, dispute.text).toBe(201);
    expect(
      (dispute.json() as { discrepancies: DiscrepancyFacts[] }).discrepancies[0],
    ).toMatchObject({ receipt_id: receiptId, state: 'OPEN' });
    // And a receipt the rider did not hold is nobody else's to report against.
    const wrongReceipt = await reports(ready.rider, ready.run.id, {
      receipt_id: randomUUID(),
      kind: 'OTHER',
      note: 'x',
    });
    expect(wrongReceipt.status, wrongReceipt.text).toBe(409);
    expect(ruleOf(wrongReceipt)).toBe('not_this_load');
  });
});

describe('a parcel under an open report (A2)', () => {
  // Break caught: a parcel under report that Ops can take off, send to another draft, approve around or cancel away, with the block told differently by the page and the refusal.
  it('stays on its run, out of every move, and is a blocker of the page and of the approval alike', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [p1, p2] = ready.orders as [string, string, string];
    const made = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: p2,
    });
    expect(made.status, made.text).toBe(201);
    const stop = await stopOf(ready.run.id, p2);
    // It cannot be removed, nor moved to another draft.
    const removed = await officerPosts(officer, ready.run.id, 'remove-stop', {
      stop_ids: [stop?.id],
      reason_code: REMOVAL,
    });
    expect(removed.status, removed.text).toBe(409);
    expect(ruleOf(removed)).toBe('discrepancy_open');
    const target = await officer.client.post(
      RUNS,
      { order_ids: [(await confirmedOrder()) ?? ''], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(target.status, target.text).toBe(201);
    const targetRun = target.json() as { id: string };
    const moved = await officerPosts(officer, ready.run.id, 'transfer-stops', {
      stop_ids: [stop?.id],
      target_run_id: targetRun.id,
      target_etag: (await staffReads(officer, targetRun.id)).etag,
    });
    // The target's own checks see the parcel as held (the planning refusal of every held parcel); the source's guard says why.
    expect(moved.status, moved.text).toBe(400);
    expect(ruleOf(moved)).toBe('held');
    expect((await stopOf(ready.run.id, p2))?.state).toBe('PENDING');
    expect(
      await rows(`select 1 from delivery_stop where delivery_run_id = $1`, [targetRun.id]),
    ).toHaveLength(1);
    // The page's blockers and the approval's refusal are one list, and the way out is the report.
    const shown = await staffReads(senior, ready.run.id);
    const blockers = (shown.run as unknown as { blockers: { rule: string; next_action: string }[] })
      .blockers;
    expect(blockers.find((each) => each.rule === 'discrepancy_open')).toMatchObject({
      next_action: 'RESOLVE_REPORT',
    });
    const refused = await approveAgain(approved);
    expect(refused.status, refused.text).toBe(409);
    expect(violationRules(refused)).toEqual(blockers.map((each) => each.rule).toSorted());
    // The database holds it for every writer: an approval inserted beside an open report is refused whatever wrote it.
    const [hub] = await rows<{ responsible_hub_id: string }>(
      `select responsible_hub_id from delivery_run where id = $1`,
      [ready.run.id],
    );
    await expect(
      routes.admin.query(
        `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by)
         values (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid())`,
        [ready.run.id, hub?.responsible_hub_id, ready.rider.id, days.today],
      ),
    ).rejects.toThrow(/report against it open/);
    // Another parcel of the run goes on being edited: only the reported one is protected.
    const other = await officerPosts(officer, ready.run.id, 'remove-stop', {
      stop_ids: [(await stopOf(ready.run.id, p1))?.id],
      reason_code: REMOVAL,
    });
    expect(other.status, other.text).toBe(200);
    // The resolution removes it and the protection ends with it.
    const open = (await openReports(ready.run.id))[0];
    const resolved = await resolves(approver, ready.run.id, open?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-A2-1',
    });
    expect(resolved.status, resolved.text).toBe(200);
    expect(await stopOf(ready.run.id, p2)).toMatchObject({
      state: 'SKIPPED',
      reason: 'LOAD_DISCREPANCY',
    });
    expect((await holdsOf(p2))[0]).toMatchObject({
      accountable_holder_type: 'HUB',
      holder_basis: 'HUB_CUSTODY',
      recorded_by: approver.identity.id,
    });
  });

  /** A fresh doorstep parcel of today the officer can put on another draft. */
  async function confirmedOrder(): Promise<string | undefined> {
    return (await doorstepOrders(routes, vendor, days, [parcel(recipientPays)]))[0];
  }

  // Break caught (Round 3 section 3.7, decision 6): a load awaiting its receipt cancelled without the hub accounting for its parcels, a parcel under report released by the cancellation,
  // a received load cancelled instead of recalled.
  it('is kept by the cancellation, which accounts for every other parcel of an approved load and leaves a received one to the recall', async () => {
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [p1, p2, p3] = ready.orders as [string, string, string];
    const accounted = (orders: readonly string[]) =>
      orders.map((order) => ({ order_id: order, reference: `COUNT-${order.slice(0, 6)}` }));
    // The approved load awaits its receipt: every parcel must be accounted for first.
    const bare = await officerPosts(officer, ready.run.id, 'cancel', { reason_code: CANCELLATION });
    expect(bare.status, bare.text).toBe(400);
    expect(ruleOf(bare)).toBe('parcels_not_accounted_for');
    const partial = await officerPosts(officer, ready.run.id, 'cancel', {
      reason_code: CANCELLATION,
      accounted_for: accounted([p1, p2]),
    });
    expect(partial.status, partial.text).toBe(400);
    expect(ruleOf(partial)).toBe('parcels_not_accounted_for');
    const foreignParcel = await officerPosts(officer, ready.run.id, 'cancel', {
      reason_code: CANCELLATION,
      accounted_for: [...accounted([p1, p2, p3]), ...accounted([randomUUID()])],
    });
    expect(ruleOf(foreignParcel)).toBe('accounted_not_on_run');
    const twice = await officerPosts(officer, ready.run.id, 'cancel', {
      reason_code: CANCELLATION,
      accounted_for: [...accounted([p1, p2, p3]), ...accounted([p1])],
    });
    expect(ruleOf(twice)).toBe('accounted_twice');
    expect(await approvalsOf(ready.run.id)).toEqual([
      { id: approved.approval, state: 'APPROVED', ended_cause: null },
    ]);
    // A report is open against p2 by the time Ops cancels: the cancellation accounts for the others, keeps the claim on p2 and hands the report to Senior Ops.
    const made = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: p2,
    });
    expect(made.status, made.text).toBe(201);
    const cancelled = await officerPosts(officer, ready.run.id, 'cancel', {
      reason_code: CANCELLATION,
      accounted_for: accounted([p1, p3]),
    });
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(await stopOf(ready.run.id, p1)).toMatchObject({
      state: 'SKIPPED',
      reason: 'RUN_CANCELLED',
    });
    expect((await stopOf(ready.run.id, p1))?.released_at).not.toBeNull();
    expect(await stopOf(ready.run.id, p2)).toMatchObject({
      state: 'SKIPPED',
      reason: 'UNDER_REPORT',
    });
    expect((await stopOf(ready.run.id, p2))?.released_at).toBeNull();
    const handed = await rows<{ escalated_at: string | null; state: string }>(
      `select escalated_at, state from delivery_load_discrepancy where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(handed[0]?.state).toBe('OPEN');
    expect(handed[0]?.escalated_at).not.toBeNull();
    const pool = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    const pooled = (pool.json() as { items: { order_id: string }[] }).items.map((i) => i.order_id);
    expect(pooled).toEqual(expect.arrayContaining([p1, p3]));
    expect(pooled).not.toContain(p2);
    // Its resolution is what releases it, with the hold the hub's.
    const open = (await openReports(ready.run.id))[0];
    const done = await resolves(approver, ready.run.id, open?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-A2-2',
    });
    expect(done.status, done.text).toBe(200);
    expect((await stopOf(ready.run.id, p2))?.released_at).not.toBeNull();
    // A received load is recalled, not cancelled.
    const second = await approvedRun(2);
    const got = await recorded(approver, second);
    expect(got.status, got.text).toBe(200);
    const refused = await officerPosts(officer, second.ready.run.id, 'cancel', {
      reason_code: CANCELLATION,
      accounted_for: accounted([...second.ready.orders]),
    });
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('received');
  });
});

describe('damage before the handover (X49)', () => {
  // Break caught: a damaged parcel received with the rest, its photographs lost with the report, or the isolated parcel left out of nobody's view.
  it('keeps the photographs, isolates the parcel for Senior Ops, and the corrected list and its receipt exclude it', async () => {
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [p1, p2, p3] = ready.orders as [string, string, string];
    const photos = await conditionPhotos(routes, ready.rider.id, p2, 2);
    const made = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: p2,
      evidence_ids: photos,
      note: 'The corner is crushed',
    });
    expect(made.status, made.text).toBe(201);
    const report = (await openReports(ready.run.id))[0];
    const isolated = await resolves(approver, ready.run.id, report?.id ?? '', {
      resolution: 'ISOLATED_FOR_SENIOR',
      incident_reference: 'INC-X49',
    });
    expect(isolated.status, isolated.text).toBe(200);
    // The evidence is kept with the report, the parcel is held and escalated, and the stop is off the load.
    const kept = (await staffReads(senior, ready.run.id)).run.discrepancies?.[0];
    expect([...(kept as unknown as { evidence_ids: string[] }).evidence_ids].toSorted()).toEqual(
      [...photos].toSorted(),
    );
    expect((await holdsOf(p2))[0]).toMatchObject({
      kind: 'DAMAGED',
      accountable_holder_type: 'HUB',
    });
    const escalated = await rows<{ escalated_at: string | null }>(
      `select escalated_at from parcel_hold where order_id = $1`,
      [p2],
    );
    expect(escalated[0]?.escalated_at).not.toBeNull();
    expect(await stopOf(ready.run.id, p2)).toMatchObject({
      state: 'SKIPPED',
      reason: 'LOAD_DISCREPANCY',
    });
    // The rest is approved again and received: the isolated parcel is none of the receipt.
    const fresh = await approvedLoad(ready, approver, senior);
    const received = await acknowledged(ready.rider, fresh);
    expect(received.status, received.text).toBe(200);
    const parcels = await rows<{ order_id: string }>(
      `select p.order_id from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(parcels.map((row) => row.order_id).toSorted()).toEqual([p1, p3].toSorted());
  });
});

describe('every open report can be reached (A7)', () => {
  // Break caught: an old open report behind fifty newer closed ones, or more than fifty open ones of which only the newest are shown.
  it('lists the open reports first and continues them, so the oldest is resolved from an authorised read', async () => {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const [p1] = ready.orders as [string, string];
    const made = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: p1,
    });
    expect(made.status, made.text).toBe(201);
    const oldest = (await openReports(ready.run.id))[0];
    // 55 newer open reports and 55 newer closed ones, written beside the guards: the reads are what is under test.
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `insert into delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, reported_by, reported_at, kind, note, state, resolution, resolved_by, resolved_at)
         select gen_random_uuid(), $1::uuid, r.responsible_hub_id, $2::uuid, $3::uuid, clock_timestamp() + (n || ' milliseconds')::interval, 'OTHER', 'Filler ' || n,
                case when n <= 55 then 'OPEN' else 'RESOLVED' end,
                case when n <= 55 then null else 'NOTED' end,
                case when n <= 55 then null else $3::uuid end,
                case when n <= 55 then null else clock_timestamp() end
           from delivery_run as r cross join generate_series(1, 110) as n
          where r.id = $1::uuid`,
        [ready.run.id, approved.approval, ready.rider.id],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    const first = await staffReads(senior, ready.run.id);
    expect(first.run.discrepancies).toHaveLength(50);
    expect(first.run.discrepancies_open_count).toBe(56);
    expect(first.run.discrepancies?.every((each) => each.state === 'OPEN')).toBe(true);
    expect(first.run.discrepancies?.[0]?.id).toBe(oldest?.id);
    expect(first.run.discrepancies_next_page_token).not.toBeNull();
    // The rest continue from the token: six open ones and then the closed, newest first, with no report twice or missed.
    const seen = new Set((first.run.discrepancies ?? []).map((each) => each.id));
    let token = first.run.discrepancies_next_page_token ?? null;
    let pages = 1;
    while (token !== null) {
      const next = await senior.client.get(
        `${RUNS}/${ready.run.id}?discrepancies_page_token=${encodeURIComponent(token)}`,
      );
      expect(next.status, next.text).toBe(200);
      const run = next.json() as {
        discrepancies: DiscrepancyFacts[];
        discrepancies_next_page_token: string | null;
      };
      for (const each of run.discrepancies) {
        expect(seen.has(each.id)).toBe(false);
        seen.add(each.id);
      }
      token = run.discrepancies_next_page_token;
      pages += 1;
      expect(pages).toBeLessThan(10);
    }
    expect(seen.size).toBe(111);
    // A token that was not given is refused where it was made.
    const forged = await senior.client.get(
      `${RUNS}/${ready.run.id}?discrepancies_page_token=nonsense`,
    );
    expect(forged.status, forged.text).toBe(400);
    // The oldest, found on the first page, is resolved by an officer who read it there.
    const resolved = await resolves(approver, ready.run.id, oldest?.id ?? '', {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-A7-1',
    });
    expect(resolved.status, resolved.text).toBe(200);
    expect((resolved.json() as { discrepancies_open_count: number }).discrepancies_open_count).toBe(
      55,
    );
    // The rider's own read is bounded the same way, with its count.
    const mine = await riderReads(ready.rider, ready.run.id);
    expect(mine.run.discrepancies).toHaveLength(50);
    expect(mine.run.discrepancies_open_count).toBe(55);
  });
});
