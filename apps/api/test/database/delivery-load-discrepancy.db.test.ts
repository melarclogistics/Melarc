import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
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
 * SLICE-002, task D2 part 2: a rider's report against the load it was shown, and Ops's resolution of it (openapi.yaml `reportLoadDiscrepancy`, `resolveLoadDiscrepancy`;
 * R4 §4.1 Q5, §4.2.1 Q3; D-02-33, D-02-48; AC-SLICE-002-62; X57). Real orders promised today, a released draft whose rider confirmed every parcel, the approval and the real
 * routes. **`dispatch.run.dispatch` is granted to no bundle**, so the officers here hold fixture bundles. The photographs of a damaged parcel are fixtures of the evidence
 * table (declaring evidence for an order is the evidence service's, not this slice's). Nothing here is signed: the holds and the removal are proposals built before signature.
 */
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
  const bundle = await bundleThatApproves(routes);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(bundle, HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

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

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

async function approvedRun(count = 3): Promise<Approved> {
  const ready = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  return approvedLoad(ready, approver, senior);
}

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const approvalsOf = (runId: string) =>
  rows<{ id: string; state: string; ended_cause: string | null }>(
    `select id, state, ended_cause from delivery_run_approval where delivery_run_id = $1 order by approved_at`,
    [runId],
  );
const holdsOf = (orderId: string) =>
  rows<{
    kind: string;
    accountable_holder_type: string;
    accountable_holder_id: string;
    holder_basis: string;
    recorded_by: string;
    incident_reference: string;
    escalated_at: string | null;
    released_at: string | null;
  }>(
    `select kind, accountable_holder_type, accountable_holder_id, holder_basis, recorded_by, incident_reference, escalated_at, released_at from parcel_hold where order_id = $1`,
    [orderId],
  );
const stopOf = async (runId: string, orderId: string) =>
  (
    await rows<{ state: string; released_at: string | null; reason: string | null }>(
      `select state, released_at, skip_snapshot ->> 'reason_code' as reason from delivery_stop where delivery_run_id = $1 and order_id = $2`,
      [runId, orderId],
    )
  )[0];
const orderState = async (orderId: string): Promise<string | undefined> =>
  (
    await rows<{ fulfilment_state: string }>(`select fulfilment_state from "order" where id = $1`, [
      orderId,
    ])
  )[0]?.fulfilment_state;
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
const approveAgain = async (approved: Approved): Promise<TestResponse> => {
  const shown = await staffReads(senior, approved.ready.run.id);
  return approver.client.post(
    `${API}/delivery-runs/${approved.ready.run.id}/approve-load`,
    { review_token: shown.run.review_token ?? '' },
    {
      origin: OPS,
      headers: {
        'If-Match': (await staffReads(approver, approved.ready.run.id)).etag,
        'Idempotency-Key': randomUUID(),
      },
    },
  );
};

describe('a rider reports against the load it was shown, before the receipt', () => {
  // Break caught: a report that leaves the approval standing (the corrected list is a new approval), or one a rider can make about a parcel that is not its own.
  it('ends the approval in the rider’s name, keeps the report and does not let the load be approved again until Ops has resolved it', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const missing = ready.orders[1] ?? '';
    const made = await reports(ready.rider, ready.run.id, {
      kind: 'MISSING',
      order_id: missing,
      note: 'Not in the bag',
    });
    expect(made.status, made.text).toBe(201);
    const run = made.json() as {
      state: string;
      discrepancies: {
        id: string;
        kind: string;
        order_id: string;
        state: string;
        receipt_id: string | null;
      }[];
    };
    expect(run.state).toBe('DRAFT');
    expect(run.discrepancies).toEqual([
      expect.objectContaining({
        kind: 'MISSING',
        order_id: missing,
        state: 'OPEN',
        receipt_id: null,
      }),
    ]);
    expect(await approvalsOf(ready.run.id)).toEqual([
      { id: approved.approval, state: 'WITHDRAWN', ended_cause: 'LOAD_DISCREPANCY' },
    ]);
    const ended = await events('dispatch.run.approval_withdrawn', ready.run.id);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ actor_type: 'RIDER', actor_id: ready.rider.id });
    const written = await events('dispatch.run.load_discrepancy_reported', ready.run.id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      actor_type: 'RIDER',
      actor_id: ready.rider.id,
      enhanced: false,
      detail: { kind: 'MISSING', stage: 'BEFORE_RECEIPT' },
    });
    // The rider no longer holds an approved load to acknowledge, and Ops cannot approve the list again beside the open report.
    const late = await acknowledged(ready.rider, approved);
    expect(late.status, late.text).toBe(409);
    expect(ruleOf(late)).toBe('approval_not_live');
    const again = await approveAgain(approved);
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('discrepancy_open');
    expect((await approvalsOf(ready.run.id)).map((each) => each.state)).toEqual(['WITHDRAWN']);
    // Staff and the rider both read it; another rider reads nothing of it.
    const theirs = await staffReads(senior, ready.run.id);
    expect(theirs.run.discrepancies).toHaveLength(1);
    const mine = await riderReads(ready.rider, ready.run.id);
    expect(mine.run.discrepancies?.[0]?.resolution_note).toBeNull();
    // The approval has ended but the investigation of that very load is open: the same fault of the same parcel is the report that stands, and the other faults the rider found in the
    // load are reported against the approval it reviewed, which stays withdrawn (A1 of the repairs).
    const second = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: missing,
    });
    expect(second.status, second.text).toBe(409);
    expect(ruleOf(second)).toBe('already_reported');
    const another = ready.orders[0] ?? '';
    const followUp = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: another,
    });
    expect(followUp.status, followUp.text).toBe(201);
    expect((await approvalsOf(ready.run.id)).map((each) => each.state)).toEqual(['WITHDRAWN']);
    expect(await events('dispatch.run.approval_withdrawn', ready.run.id)).toHaveLength(1);
    expect((await staffReads(senior, ready.run.id)).run.discrepancies_open_count).toBe(2);
  });

  // Break caught (AC-SLICE-002-62): a missing parcel put back in the pool or on another run; a corrected list received without a new approval.
  it('has Ops remove a missing parcel and hold it, never back in the pool nor on a run, and receive the corrected list on a new approval', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [kept1, missing, kept2] = ready.orders as [string, string, string];
    const outboxBefore = (await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n;
    const made = await reports(ready.rider, ready.run.id, { kind: 'MISSING', order_id: missing });
    expect(made.status, made.text).toBe(201);
    const reported =
      (made.json() as { discrepancies: { id: string }[] }).discrepancies[0]?.id ?? '';
    // No incident, no resolution; the wrong resolution for the kind is refused too.
    const noIncident = await resolves(approver, ready.run.id, reported, {
      resolution: 'REMOVED_AND_HELD',
    });
    expect(noIncident.status, noIncident.text).toBe(400);
    expect(ruleOf(noIncident)).toBe('incident_required');
    const wrong = await resolves(approver, ready.run.id, reported, {
      resolution: 'NOTED',
      note: 'ok',
    });
    expect(wrong.status, wrong.text).toBe(400);
    const done = await resolves(approver, ready.run.id, reported, {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-2026-0001',
      note: 'Searched the bay',
    });
    expect(done.status, done.text).toBe(200);
    // The parcel's stop is taken off with its claim released and the order is held, as the hub's, with the incident.
    expect(await stopOf(ready.run.id, missing)).toMatchObject({
      state: 'SKIPPED',
      reason: 'LOAD_DISCREPANCY',
    });
    expect((await stopOf(ready.run.id, missing))?.released_at).not.toBeNull();
    expect(await holdsOf(missing)).toEqual([
      // Custody has not moved before the receipt: the hub is accountable and the officer who recorded it is the recorder, nothing more (A3 of the repairs).
      expect.objectContaining({
        kind: 'MISSING',
        accountable_holder_type: 'HUB',
        accountable_holder_id: HUB_A,
        holder_basis: 'HUB_CUSTODY',
        recorded_by: approver.identity.id,
        incident_reference: 'INC-2026-0001',
        released_at: null,
      }),
    ]);
    expect(await orderState(missing)).toBe('READY_FOR_DISPATCH');
    const resolved = (await staffReads(senior, ready.run.id)).run.discrepancies?.[0];
    expect(resolved).toMatchObject({
      state: 'RESOLVED',
      resolution: 'REMOVED_AND_HELD',
      resolution_note: 'Searched the bay',
    });
    // It is in no ready pool, and no run is planned with it.
    const pool = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    expect(pool.status, pool.text).toBe(200);
    expect(
      (pool.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id),
    ).not.toContain(missing);
    const planned = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: [missing], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(planned.status, planned.text).toBeLessThan(500);
    expect(planned.status, planned.text).toBeGreaterThanOrEqual(400);
    expect(ruleOf(planned)).toBe('held');
    // The rider's read shows the stop as taken off and nothing of its recipient.
    const mine = await riderReads(ready.rider, ready.run.id);
    expect(mine.run.stops?.find((stop) => stop.order_id === missing)?.card).toBeUndefined();
    // The corrected list is a new approval and is received: the missing parcel is no part of the receipt.
    const fresh = await approvedLoad(ready, approver, senior);
    expect(fresh.approval).not.toBe(approved.approval);
    const received = await acknowledged(ready.rider, fresh);
    expect(received.status, received.text).toBe(200);
    expect((received.json() as { receipt: { parcel_count: number } }).receipt.parcel_count).toBe(2);
    expect(await orderState(kept1)).toBe('ASSIGNED');
    expect(await orderState(kept2)).toBe('ASSIGNED');
    expect(await orderState(missing)).toBe('READY_FOR_DISPATCH');
    expect(
      await rows(`select 1 from rider_cash_custody where order_id = $1`, [missing]),
    ).toHaveLength(0);
    expect(await events('dispatch.run.load_discrepancy_resolved', ready.run.id)).toHaveLength(1);
    // The report, its resolution and the corrected list's receipt sent no text or push and wrote no envelope (AC-SLICE-002-15, -64).
    expect((await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n).toBe(
      outboxBefore,
    );
  });

  // Break caught: a damage report without the photographs the rule asks, or with photographs that are not the rider's, not stored or of another parcel.
  it('asks a damaged parcel for its photographs: stored, the reporting rider’s and of that very parcel', async () => {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const [damaged, other] = ready.orders as [string, string];
    const none = await reports(ready.rider, ready.run.id, { kind: 'DAMAGED', order_id: damaged });
    expect(none.status, none.text).toBe(400);
    expect(ruleOf(none)).toBe('damage_photographs');
    const strangers = await conditionPhotos(routes, randomUUID(), damaged);
    const pending = await conditionPhotos(routes, ready.rider.id, damaged, 1, {
      state: 'PENDING_UPLOAD',
    });
    const ofOther = await conditionPhotos(routes, ready.rider.id, other);
    const wrongPurpose = await conditionPhotos(routes, ready.rider.id, damaged, 1, {
      purpose: 'OSD',
    });
    for (const [label, evidence] of [
      ['not the rider’s', strangers],
      ['not stored', pending],
      ['of another parcel', ofOther],
      ['for another purpose', wrongPurpose],
    ] as const) {
      const refused = await reports(ready.rider, ready.run.id, {
        kind: 'DAMAGED',
        order_id: damaged,
        evidence_ids: evidence,
      });
      expect(refused.status, label).toBe(400);
      expect(ruleOf(refused), label).toBe('damage_photographs');
    }
    const six = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: damaged,
      evidence_ids: Array.from({ length: 6 }, () => randomUUID()),
    });
    expect(six.status, six.text).toBe(400);
    const notDamage = await reports(ready.rider, ready.run.id, {
      kind: 'MISSING',
      order_id: damaged,
      evidence_ids: ofOther,
    });
    expect(notDamage.status, notDamage.text).toBe(400);
    expect(ruleOf(notDamage)).toBe('photographs_are_for_damage');
    expect((await approvalsOf(ready.run.id)).map((each) => each.state)).toEqual(['APPROVED']);
    const good = await conditionPhotos(routes, ready.rider.id, damaged, 2);
    const made = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: damaged,
      evidence_ids: good,
      note: 'The corner is crushed',
    });
    expect(made.status, made.text).toBe(201);
    expect(
      (
        made.json() as { discrepancies: { evidence_ids: string[] }[] }
      ).discrepancies[0]?.evidence_ids.toSorted(),
    ).toEqual(good.toSorted());
    const reported =
      (made.json() as { discrepancies: { id: string }[] }).discrepancies[0]?.id ?? '';
    // Isolated for Senior Ops: taken off the load and held, escalated, with its incident.
    const isolated = await resolves(approver, ready.run.id, reported, {
      resolution: 'ISOLATED_FOR_SENIOR',
      incident_reference: 'INC-2026-0002',
    });
    expect(isolated.status, isolated.text).toBe(200);
    const hold = (await holdsOf(damaged))[0];
    expect(hold).toMatchObject({
      kind: 'DAMAGED',
      accountable_holder_type: 'HUB',
      holder_basis: 'HUB_CUSTODY',
      incident_reference: 'INC-2026-0002',
    });
    expect(hold?.escalated_at).not.toBeNull();
    expect(await stopOf(ready.run.id, damaged)).toMatchObject({
      state: 'SKIPPED',
      reason: 'LOAD_DISCREPANCY',
    });
  });

  // Break caught: a rider that adds a parcel to the load, or names one that is not of it; an unexpected parcel turned into an order by the rider's say.
  it('lets the rider add no parcel: a parcel it names is one of the load, and an unexpected one is told by what was read on it', async () => {
    const approved = await approvedRun(2);
    const other = await approvedRun(1);
    const { ready } = approved;
    const foreign = other.ready.orders[0] ?? '';
    const outside = await reports(ready.rider, ready.run.id, {
      kind: 'MISSING',
      order_id: foreign,
    });
    expect(outside.status, outside.text).toBe(400);
    expect(ruleOf(outside)).toBe('not_in_the_load');
    const adds = await reports(ready.rider, ready.run.id, {
      kind: 'UNEXPECTED',
      order_id: foreign,
      parcel_reference: 'ACC-XX',
    });
    expect(adds.status, adds.text).toBe(400);
    expect(ruleOf(adds)).toBe('names_what_was_read');
    const nothing = await reports(ready.rider, ready.run.id, { kind: 'UNEXPECTED' });
    expect(nothing.status, nothing.text).toBe(400);
    const made = await reports(ready.rider, ready.run.id, {
      kind: 'UNEXPECTED',
      parcel_reference: 'ACC-OR-7K2Q',
    });
    expect(made.status, made.text).toBe(201);
    const reported = (
      made.json() as {
        discrepancies: { id: string; parcel_reference: string; order_id: string | null }[];
      }
    ).discrepancies[0];
    expect(reported).toMatchObject({ parcel_reference: 'ACC-OR-7K2Q', order_id: null });
    // Ops identifies it as an order of the hub: nothing moves, the corrected list is a new approval.
    const noOrder = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'IDENTIFIED_RETURNED',
    });
    expect(noOrder.status, noOrder.text).toBe(400);
    const unknown = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'IDENTIFIED_RETURNED',
      identified_order_id: randomUUID(),
    });
    expect(unknown.status, unknown.text).toBe(400);
    expect(ruleOf(unknown)).toBe('unknown_order');
    // A parcel that was not expected is none of the load: an order that is a live stop of this very run is not what it is identified as.
    const ofTheLoad = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'IDENTIFIED_RETURNED',
      identified_order_id: ready.orders[0],
    });
    expect(ofTheLoad.status, ofTheLoad.text).toBe(400);
    expect(ruleOf(ofTheLoad)).toBe('identified_is_in_the_load');
    const identified = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'IDENTIFIED_RETURNED',
      identified_order_id: foreign,
      note: 'Belongs to another run',
    });
    expect(identified.status, identified.text).toBe(200);
    expect(await orderState(foreign)).toBe('READY_FOR_DISPATCH');
    // Identified is not closed: the parcel was promised back and the report waits for the evidence of it (A1 of the repairs), and a load with a report open is not approved.
    expect((await staffReads(senior, ready.run.id)).run.discrepancies?.[0]).toMatchObject({
      state: 'OPEN',
      resolution: null,
      pending_action: 'RETURN',
      identified_order_id: foreign,
    });
    const stillOpen = await approveAgain(approved);
    expect(stillOpen.status, stillOpen.text).toBe(409);
    expect(ruleOf(stillOpen)).toBe('discrepancy_open');
    const noReference = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'RETURN_VERIFIED',
    });
    expect(noReference.status, noReference.text).toBe(400);
    expect(ruleOf(noReference)).toBe('verification_reference_required');
    const returned = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'RETURN_VERIFIED',
      reference: 'BIN-14 check 09:10',
    });
    expect(returned.status, returned.text).toBe(200);
    expect((await staffReads(senior, ready.run.id)).run.discrepancies?.[0]).toMatchObject({
      state: 'RESOLVED',
      resolution: 'RETURN_VERIFIED',
      pending_action: 'RETURN',
      verification_reference: 'BIN-14 check 09:10',
      identified_order_id: foreign,
    });
    // A report closed is closed once.
    const closedTwice = await resolves(approver, ready.run.id, reported?.id ?? '', {
      resolution: 'RETURN_VERIFIED',
      reference: 'again',
    });
    expect(closedTwice.status, closedTwice.text).toBe(409);
    expect(ruleOf(closedTwice)).toBe('already_resolved');
    // Another fault is told in words: against a corrected list, which is a new approval.
    await approvedLoad(ready, approver, senior);
    const mute = await reports(ready.rider, ready.run.id, { kind: 'OTHER' });
    expect(mute.status, mute.text).toBe(400);
    const words = await reports(ready.rider, ready.run.id, {
      kind: 'OTHER',
      note: 'The seal on the bag was broken',
    });
    expect(words.status, words.text).toBe(201);
    const faultId =
      (words.json() as { discrepancies: { id: string }[] }).discrepancies[0]?.id ?? '';
    const noted = await resolves(approver, ready.run.id, faultId, {
      resolution: 'NOTED',
      note: 'Seen by the hub lead',
    });
    expect(noted.status, noted.text).toBe(200);
    const twice = await resolves(approver, ready.run.id, faultId, {
      resolution: 'NOTED',
      note: 'Again',
    });
    expect(twice.status, twice.text).toBe(409);
    expect(ruleOf(twice)).toBe('already_resolved');
  });
});

describe('who may report and who may resolve', () => {
  // Break caught: a report by a rider that does not hold the run, or by an officer; a resolution by a rider, an officer without the key or another hub's.
  it('refuses another rider, an officer, a rider on the officer’s route and an officer without the key, and keeps the keys of each act', async () => {
    const approved = await approvedRun(1);
    const { ready } = approved;
    const stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const named = { approval_id: approved.approval };
    const notMine = await reports(stranger, ready.run.id, { ...named, kind: 'OTHER', note: 'x' });
    const absent = await reports(stranger, randomUUID(), { ...named, kind: 'OTHER', note: 'x' });
    expect(notMine.status, notMine.text).toBe(absent.status);
    expect(problem(notMine).code).toBe('NOT_ASSIGNED_RIDER');
    expect(problem(absent).code).toBe('NOT_ASSIGNED_RIDER');
    const byOfficer = await approver.client.post(
      `${API}/delivery-runs/${ready.run.id}/load-discrepancies`,
      { ...named, kind: 'OTHER', note: 'x' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(byOfficer.status, byOfficer.text).toBe(403);
    const key = randomUUID();
    const made = await reports(
      ready.rider,
      ready.run.id,
      { ...named, kind: 'OTHER', note: 'Seal broken' },
      key,
    );
    expect(made.status, made.text).toBe(201);
    const id = (made.json() as { discrepancies: { id: string }[] }).discrepancies[0]?.id ?? '';
    const byRider = await ready.rider.client.post(
      `${API}/delivery-runs/${ready.run.id}/load-discrepancies/${id}/resolve`,
      { resolution: 'NOTED', note: 'x' },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(byRider.status, byRider.text).toBe(403);
    const noKey = await resolves(officer, ready.run.id, id, { resolution: 'NOTED', note: 'x' });
    expect(noKey.status, noKey.text).toBe(403);
    expect(problem(noKey).code).toBe('PERMISSION_DENIED');
    const unknown = await resolves(approver, ready.run.id, randomUUID(), {
      resolution: 'NOTED',
      note: 'x',
    });
    expect(unknown.status, unknown.text).toBe(404);
    // A retry under its key is the same report; a different body under it is a conflict.
    const replay = await reports(
      ready.rider,
      ready.run.id,
      { ...named, kind: 'OTHER', note: 'Seal broken' },
      key,
    );
    expect(replay.status, replay.text).toBe(201);
    const count = await rows<{ n: string }>(
      `select count(*) as n from delivery_load_discrepancy where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(Number(count[0]?.n)).toBe(1);
    const conflict = await reports(
      ready.rider,
      ready.run.id,
      { ...named, kind: 'OTHER', note: 'A different one' },
      key,
    );
    expect(conflict.status, conflict.text).toBe(409);
    expect(problem(conflict).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });
});

describe('after the receipt: a dispute', () => {
  // Break caught (X57): a dispute that reverses the receipt, asks a second acceptance, loses the recorder or leaves the load unflagged.
  it('is linked to the receipt, keeps it and its recorder and its expectations, and is closed by a verified outcome in words', async () => {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const received = await recorded(approver, approved);
    expect(received.status, received.text).toBe(200);
    const receipt = (received.json() as { receipt: { id: string; recorded_by: string } }).receipt;
    const disputed = ready.orders[0] ?? '';
    const photos = await conditionPhotos(routes, ready.rider.id, disputed);
    const made = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: disputed,
      evidence_ids: photos,
    });
    expect(made.status, made.text).toBe(201);
    const run = made.json() as {
      state: string;
      receipt: { id: string; state: string; recorded_by: string | null; method: string };
      discrepancies: { id: string; receipt_id: string | null; state: string }[];
    };
    // The receipt stands, the officer's, unchanged; the dispute is linked to it.
    expect(run.state).toBe('DISPATCHED');
    expect(run.receipt).toMatchObject({ id: receipt.id, state: 'ACTIVE', method: 'OPS_ASSISTED' });
    expect(run.discrepancies[0]).toMatchObject({ receipt_id: receipt.id, state: 'OPEN' });
    const written = await events('dispatch.run.load_discrepancy_reported', ready.run.id);
    expect(written[0]?.detail).toMatchObject({ stage: 'AFTER_RECEIPT' });
    const again2 = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: disputed,
      evidence_ids: photos,
    });
    expect(again2.status, again2.text).toBe(409);
    expect(ruleOf(again2)).toBe('already_reported');
    expect(await orderState(disputed)).toBe('ASSIGNED');
    expect(
      await rows(
        `select 1 from rider_cash_custody where delivery_run_id = $1 and state = 'EXPECTED'`,
        [ready.run.id],
      ),
    ).toHaveLength(2);
    const stored = await rows<{ state: string; recorded_by: string }>(
      `select state, recorded_by from delivery_run_receipt where id = $1`,
      [receipt.id],
    );
    expect(stored[0]).toMatchObject({ state: 'ACTIVE', recorded_by: approver.identity.id });
    // Not a second acknowledgement: the rider's own act now only returns the receipt that stands.
    const again = await acknowledged(ready.rider, approved);
    expect(again.status, again.text).toBe(200);
    expect(
      await rows(`select 1 from delivery_run_receipt where delivery_run_id = $1`, [ready.run.id]),
    ).toHaveLength(1);
    // Closed by a verified outcome, in words, and not by anything else.
    const id = run.discrepancies[0]?.id ?? '';
    const bare = await resolves(approver, ready.run.id, id, { resolution: 'VERIFIED' });
    expect(bare.status, bare.text).toBe(400);
    const wrong = await resolves(approver, ready.run.id, id, {
      resolution: 'REMOVED_AND_HELD',
      incident_reference: 'INC-1',
      note: 'x',
    });
    expect(wrong.status, wrong.text).toBe(400);
    expect(ruleOf(wrong)).toBe('dispute_is_verified_or_recalled');
    // The damaged parcel's dispute is judged again in words; it is closed once, and the missing one below is closed by the verification that found it, with its reference.
    const cosmetic = await resolves(approver, ready.run.id, id, {
      resolution: 'VERIFIED',
      note: 'Counted again at the hub with the rider: the corner is cosmetic',
    });
    expect(cosmetic.status, cosmetic.text).toBe(200);
    // A parcel reported missing after the receipt is closed by the verification that found it, with its reference and in words.
    const lost = ready.orders[1] ?? '';
    const missing = await reports(ready.rider, ready.run.id, { kind: 'MISSING', order_id: lost });
    expect(missing.status, missing.text).toBe(201);
    const lostId =
      (missing.json() as { discrepancies: { id: string; order_id: string }[] }).discrepancies.find(
        (each) => each.order_id === lost,
      )?.id ?? '';
    const noWords = await resolves(approver, ready.run.id, lostId, {
      resolution: 'VERIFIED',
      note: 'Found',
    });
    expect(noWords.status, noWords.text).toBe(400);
    expect(ruleOf(noWords)).toBe('verification_reference_required');
    const closed = await resolves(approver, ready.run.id, lostId, {
      resolution: 'VERIFIED',
      note: 'Counted again at the hub with the rider: it was in the second bag',
      reference: 'COUNT-2',
    });
    expect(closed.status, closed.text).toBe(200);
    expect(
      (
        closed.json() as {
          discrepancies: { id: string; state: string; resolution: string | null }[];
        }
      ).discrepancies.find((each) => each.id === lostId),
    ).toMatchObject({ state: 'RESOLVED', resolution: 'VERIFIED' });
    expect((await staffReads(senior, ready.run.id)).run.state).toBe('DISPATCHED');
  });
});
