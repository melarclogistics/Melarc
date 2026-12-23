import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { theDayStaysOpenFor } from './support/hub-clock.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import {
  acknowledged,
  acknowledges,
  approvedLoad,
  ASSISTED,
  recorded,
  records,
  riderReads,
  staffReads,
  type Approved,
} from './support/load-receipts.js';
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

/**
 * SLICE-002, task D2 part 1: the receipt of an approved load (openapi.yaml `acknowledgeDeliveryRunLoad` and `recordDeliveryRunLoadReceipt`; R3 §3.2, R4 §§4.1 to
 * 4.3.1; D-02-33, D-02-43). Real orders promised today, a released draft whose rider confirmed every parcel, the approval and the real routes. **`dispatch.run.dispatch`
 * is granted to no bundle**, so the officer here holds a fixture bundle. The receipt is one transaction: the approval consumed, the receipt and its parcels, the run
 * dispatched, the orders assigned, the amounts expected; and the run is never started by it.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let otherHubApprover: Actor;
let approverBundle: string;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approverBundle = await bundleThatApproves(routes);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(approverBundle, HUB_A);
  otherHubApprover = await routes.actor(approverBundle, HUB_B);
  await dayEndsAt2359(routes);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ('FIXTURE_RECEIPT_REMOVAL', 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false)`,
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

/**
 * Every case of this file arranges a live day: a load approved for today, then received, refused or recorded. The hub's operating day ends at the minute its setting says (23:59), and from then to midnight it refuses what these cases do (an approval is expired, a release is
 * `not_service_day`, a rider's call is `no_call`): the post-merge run on `main` of 22 December crossed 23:59 and two cases met `approval_expired` and `no_call` where they expected the race (review of PR #158, finding 0). A case that begins with less than its budget of the day left is
 * **deferred, visibly and with its reason, and takes part again by itself from midnight**; every other case runs, and a case that begins in time and fails, fails. The dates a case arranges are the database's day of the
 * moment it begins (the date cached in `beforeAll` can have crossed midnight). The budget is about ten times the slowest case of the file on the hosted runner (7.8 s, the three rounds of the race): 30 seconds.
 */
const DAY_BUDGET_SECONDS = 30;
beforeEach(async () => {
  await theDayStaysOpenFor(routes.admin, days, { budgetSeconds: DAY_BUDGET_SECONDS });
});

interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string; code: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
/** The rule a refusal names: its own, or that of the first violation it lists. */
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

/** Released, confirmed and approved: a load ready to be received, whose recipients owe the amounts of `parcels`. */
async function approvedRun(
  parcels: readonly Parameters<typeof parcel>[0][] = [recipientPays],
): Promise<Approved> {
  const ready = await confirmedRun(parcels.map((facts) => parcel(facts)));
  return approvedLoad(ready, approver, senior);
}

const one = async <T extends object>(text: string, values: unknown[] = []): Promise<T> => {
  const rows = await routes.rows<T>(text, values);
  const [row] = rows;
  if (row === undefined) throw new Error(`no row for ${text}`);
  return row;
};

const orderStates = async (orders: readonly string[]): Promise<string[]> =>
  (
    await routes.rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = any($1::uuid[]) order by id`,
      [orders],
    )
  ).map((row) => row.fulfilment_state);

const stored = async (runId: string) => ({
  receipts: await routes.rows<{
    id: string;
    method: string;
    recorded_by_type: string;
    recorded_by: string;
    state: string;
    parcel_count: number;
    review_token: string;
  }>(
    `select id, method, recorded_by_type, recorded_by, state, parcel_count, review_token from delivery_run_receipt where delivery_run_id = $1`,
    [runId],
  ),
  custody: await routes.rows<{
    order_id: string;
    expected_minor: number;
    state: string;
    conditional: boolean;
    receipt_id: string;
  }>(
    `select order_id, expected_minor, state, conditional, receipt_id from rider_cash_custody where delivery_run_id = $1 order by order_id`,
    [runId],
  ),
  run: await one<{ state: string; dispatched_at: string | null; started_at: string | null }>(
    `select state, dispatched_at, started_at from delivery_run where id = $1`,
    [runId],
  ),
  approvals: await routes.rows<{ id: string; state: string; ended_cause: string | null }>(
    `select id, state, ended_cause from delivery_run_approval where delivery_run_id = $1 order by approved_at`,
    [runId],
  ),
});

const events = (code: string, runId: string) =>
  routes.rows<{
    actor_type: string;
    actor_id: string | null;
    enhanced: boolean;
    outcome: string;
    before_after: unknown;
    related_ids: Record<string, string> | null;
    detail: Record<string, unknown> | null;
  }>(
    `select actor_type, actor_id, enhanced, outcome, before_after, related_ids, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );

describe('the rider receives the load Ops approved', () => {
  // Break caught: a receipt that dispatches without assigning, assigns without recording the amounts, or starts the run with it.
  // AC-SLICE-002-61: clause: the receipt establishes the dispatch (the run DISPATCHED, the orders ASSIGNED) and starting is a separate act.
  it('dispatches the run, assigns every order and records the amounts expected in one act, and starts nothing', async () => {
    // The sender pays for the third parcel in full: its order is prepaid (a fixture of the commercial gate), so that nothing is due at its door.
    const ready = await confirmedRun([
      parcel(recipientPays),
      parcel(recipientPays),
      parcel({ intent: 'SENDER_PAYS_FULL' }),
    ]);
    await silently([
      {
        text: `update "order" set commercial_state = 'PREPAID' where id = $1`,
        values: [ready.orders[2]],
      },
    ]);
    const approved = await approvedLoad(ready, approver, senior);
    const shown = await riderReads(ready.rider, ready.run.id);
    expect(shown.run.state).toBe('DRAFT');
    expect(shown.run.approved_load).toMatchObject({
      approval_id: approved.approval,
      parcel_count: 3,
      review_token: approved.token,
    });
    const amounts = (shown.run.stops ?? []).map((stop) => stop.card?.amount_due_minor ?? -1);
    expect(amounts.filter((amount) => amount > 0)).toHaveLength(2);
    const previous = await routes.rows<{ id: string; fulfilment_state: string }>(
      `select id, fulfilment_state from "order" where id = any($1::uuid[])`,
      [ready.orders],
    );

    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    const run = done.json() as typeof shown.run;
    expect(run.state).toBe('DISPATCHED');
    expect(run.dispatched_at).not.toBeNull();
    expect(run.started_at).toBeNull();
    expect(run.receipt).toMatchObject({
      approval_id: approved.approval,
      state: 'ACTIVE',
      method: 'RIDER',
      recorded_by_type: 'RIDER',
      recorded_by: ready.rider.id,
      confirmation_method: null,
      assisted_reason: null,
      parcel_count: 3,
    });
    // The rider is told it was received and never the amounts as expectations.
    expect(run.receipt).not.toHaveProperty('expectations');
    expect(done.header('etag')).not.toBe(shown.etag);

    const facts = await stored(ready.run.id);
    expect(facts.run.state).toBe('DISPATCHED');
    expect(facts.run.started_at).toBeNull();
    expect(facts.approvals).toEqual([
      { id: approved.approval, state: 'RECEIVED', ended_cause: 'RECEIVED' },
    ]);
    expect(facts.receipts).toHaveLength(1);
    expect(facts.receipts[0]).toMatchObject({
      method: 'RIDER',
      recorded_by: ready.rider.id,
      state: 'ACTIVE',
      parcel_count: 3,
      review_token: approved.token,
    });
    // Each parcel keeps the state it held before the receipt, which a recall returns it to.
    const kept = await routes.rows<{
      order_id: string;
      previous_fulfilment_state: string;
      conditional: boolean;
    }>(
      `select order_id, previous_fulfilment_state, conditional from delivery_run_receipt_parcel where receipt_id = $1`,
      [facts.receipts[0]?.id],
    );
    expect(
      Object.fromEntries(kept.map((row) => [row.order_id, row.previous_fulfilment_state])),
    ).toEqual(Object.fromEntries(previous.map((row) => [row.id, row.fulfilment_state])));
    expect(kept.every((row) => !row.conditional)).toBe(true);
    expect(await orderStates(ready.orders)).toEqual(Array(3).fill('ASSIGNED'));
    // One expectation for each parcel whose recipient owes an amount, each the amount the card showed, none for the sender-paid parcel, no cash.
    expect(facts.custody).toHaveLength(2);
    expect(facts.custody.map((row) => row.expected_minor).toSorted()).toEqual(
      amounts.filter((amount) => amount > 0).toSorted(),
    );
    expect(facts.custody.every((row) => row.state === 'EXPECTED' && !row.conditional)).toBe(true);
    expect(new Set(facts.custody.map((row) => row.receipt_id))).toEqual(
      new Set([facts.receipts[0]?.id]),
    );
    // The stops are untouched, nothing is delivered and no message is queued.
    // AC-SLICE-002-18: clause: the receipt queues no message in its own transaction, so a notice, or its failure, has nothing of the approval, the receipt or the custody to reverse (a structural part only: the rider's own notification failing, its failure surface DELIVERY_CHANNEL_FAILED and the operator's retry are owed to SLICE-013 and SLICE-016, and are not shown here).
    const stops = await routes.rows<{ state: string; released_at: string | null }>(
      `select state, released_at from delivery_stop where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(stops.map((stop) => stop.state)).toEqual(['PENDING', 'PENDING', 'PENDING']);
    expect(
      await routes.rows(`select 1 from outbox where aggregate_id = $1`, [ready.run.id]),
    ).toHaveLength(0);
    // One enhanced event, in the rider's name, with its before and after.
    const written = await events('dispatch.run.dispatched', ready.run.id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      actor_type: 'RIDER',
      actor_id: ready.rider.id,
      enhanced: true,
      outcome: 'SUCCEEDED',
    });
    expect(written[0]?.related_ids).toMatchObject({
      delivery_run_receipt_id: facts.receipts[0]?.id,
      delivery_run_approval_id: approved.approval,
    });
  });

  // Break caught: a read that shows the rider the fee, or the amounts of the receipt as cash, or the officer's name.
  // AC-SLICE-002-67: clause: the amounts expected are told to staff and the delivery fee is never shown to the rider.
  it('tells staff the amounts expected and the rider only that its load was received, never a fee', async () => {
    const approved = await approvedRun([recipientPays, recipientPays]);
    const { ready } = approved;
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    const mine = await riderReads(ready.rider, ready.run.id);
    const theirs = await staffReads(senior, ready.run.id);
    const sum = (mine.run.stops ?? []).reduce(
      (total, stop) => total + (stop.card?.amount_due_minor ?? 0),
      0,
    );
    expect(
      theirs.run.receipt?.expectations?.map((row) => row.expected_minor).reduce((a, b) => a + b, 0),
    ).toBe(sum);
    expect(theirs.run.possible_collection_minor).toBe(sum);
    expect(theirs.run.receipt?.expectations?.every((row) => row.state === 'EXPECTED')).toBe(true);
    expect(mine.run.receipt).not.toHaveProperty('expectations');
    const text = JSON.stringify(mine.run);
    for (const member of [
      'payer_allocation',
      'delivery_fee',
      'sender_minor',
      'price',
      'expected_minor',
    ]) {
      expect(text, member).not.toContain(member);
    }
  });

  // Break caught: the parcel's original details lost, shown as the card, or a difference not marked, or two parcels of one recipient counted apart.
  // AC-SLICE-002-67: the original written details stand beside the current ones with the differences marked, and the parcels of one recipient are counted.
  it('shows each parcel beside what was written on it, marks a difference and counts the parcels for one recipient', async () => {
    const twin = parcel({
      ...recipientPays,
      name: 'Ama Twin',
      phone: '+233240799001',
      address: '12 Twin Lane',
    });
    const ready = await confirmedRun([
      twin,
      twin,
      parcel({ ...recipientPays, name: 'Kofi Label' }),
    ]);
    const corrected = ready.orders[2] ?? '';
    // The officer corrects the surname the label carried: the order keeps what the parcel said, and a corrected name alone resets no call.
    const order = await officer.client.get(`${API}/orders/${corrected}`);
    expect(order.status, order.text).toBe(200);
    const amended = await officer.client.post(
      `${API}/orders/${corrected}/recipient-correction`,
      { recipient: { name: 'Kofi Label-Boateng' }, note: 'The label misspelt the surname' },
      {
        origin: OPS,
        headers: { 'If-Match': order.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(amended.status, amended.text).toBe(200);
    const approved = await approvedLoad(ready, approver, senior);
    const shown = await riderReads(ready.rider, ready.run.id);
    const stops = shown.run.stops ?? [];
    const changed = stops.find((stop) => stop.order_id === corrected);
    expect(changed?.card?.recipient_name).toBe('Kofi Label-Boateng');
    expect(changed?.original).toMatchObject({ recipient_name: 'Kofi Label' });
    expect(changed?.differences).toEqual(['RECIPIENT_NAME']);
    const others = stops.filter((stop) => stop.order_id !== corrected);
    expect(others).toHaveLength(2);
    expect(others.every((stop) => stop.differences?.length === 0)).toBe(true);
    expect(others.every((stop) => stop.original?.recipient_name === 'Ama Twin')).toBe(true);
    // Two parcels of one recipient at one place are one visit: each says two. The other recipient's says one.
    expect(others.map((stop) => stop.recipient_parcel_count)).toEqual([2, 2]);
    expect(changed?.recipient_parcel_count).toBe(1);
    // The same after the receipt, and staff read the same beside the card.
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    const after = done.json() as typeof shown.run;
    expect(after.stops?.find((stop) => stop.order_id === corrected)?.differences).toEqual([
      'RECIPIENT_NAME',
    ]);
    const staff = await staffReads(senior, ready.run.id);
    expect(
      staff.run.stops?.find((stop) => stop.order_id === corrected)?.original?.recipient_name,
    ).toBe('Kofi Label');
  });

  // Break caught: a parcel taken off the draft that the rider still sees by name, number or place once the run is dispatched (the audit's H7, on a real receipt).
  it('shows a stop that was taken off as taken off, and nothing of its recipient, before and after the receipt', async () => {
    const gone = parcel({
      ...recipientPays,
      name: 'Removed Rosemond',
      phone: '+233240799777',
      address: '9 Removed Close',
    });
    const ready = await confirmedRun([parcel(recipientPays), gone, parcel(recipientPays)]);
    const [, goneStop] = ready.run.stops as [string, string, string];
    const removal = await officer.client.post(
      `${API}/delivery-runs/${ready.run.id}/remove-stop`,
      { stop_ids: [goneStop], reason_code: 'FIXTURE_RECEIPT_REMOVAL' },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(officer, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(removal.status, removal.text).toBe(200);
    const approved = await approvedLoad(ready, approver, senior);
    const shown = await riderReads(ready.rider, ready.run.id);
    expect(approved.approval).not.toBe('');
    expect(shown.run.approved_load?.parcel_count).toBe(2);
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    for (const text of [
      JSON.stringify(shown.run),
      done.text,
      JSON.stringify((await riderReads(ready.rider, ready.run.id)).run),
    ]) {
      for (const secret of ['Removed Rosemond', '233240799777', '9 Removed Close']) {
        expect(text, secret).not.toContain(secret);
      }
    }
    const after = (await riderReads(ready.rider, ready.run.id)).run;
    const taken = after.stops?.find((stop) => stop.id === goneStop);
    expect(taken?.state).toBe('SKIPPED');
    expect(taken?.card).toBeUndefined();
    expect(taken?.original).toBeUndefined();
    expect(after.receipt?.parcel_count).toBe(2);
    expect(after.stops?.filter((stop) => stop.card !== undefined)).toHaveLength(2);
    // The two parcels that went out are the rider's and the third is nobody's: it is neither assigned nor on the receipt.
    expect(
      await routes.rows(`select 1 from delivery_run_receipt_parcel where stop_id = $1`, [goneStop]),
    ).toHaveLength(0);
    expect(
      (await orderStates([ready.orders[1] ?? ''])).every((state) => state !== 'ASSIGNED'),
    ).toBe(true);
  });

  // Break caught: a lost response answered by a refusal as stale, or by a second receipt.
  // AC-SLICE-002-61: clause: a repeated acknowledgement returns the same receipt.
  it('answers a retry with the receipt that stands, however stale its token', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const staleEtag = (await riderReads(ready.rider, ready.run.id)).etag;
    const first = await acknowledges(
      ready.rider,
      ready.run.id,
      { approval_id: approved.approval, review_token: approved.token },
      staleEtag,
    );
    expect(first.status, first.text).toBe(200);
    const again = await acknowledges(
      ready.rider,
      ready.run.id,
      { approval_id: approved.approval, review_token: approved.token },
      staleEtag,
    );
    expect(again.status, again.text).toBe(200);
    expect((again.json() as { receipt: { id: string } }).receipt.id).toBe(
      (first.json() as { receipt: { id: string } }).receipt.id,
    );
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(1);
    expect(facts.custody).toHaveLength(1);
    expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(1);
  });
});

describe('an officer records the receipt on the rider’s own word', () => {
  // Break caught: an assisted receipt that starts the run, forgets who recorded it, or leaves the rider's own acknowledgement open beside it.
  // AC-SLICE-002-63: the officer’s receipt names the officer, the method and the reason, and the rider still starts.
  it('records it in the officer’s name with the method and the reason, and starts nothing', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const done = await recorded(approver, approved);
    expect(done.status, done.text).toBe(200);
    const run = done.json() as {
      state: string;
      started_at: string | null;
      receipt: Record<string, unknown>;
    };
    expect(run.state).toBe('DISPATCHED');
    expect(run.started_at).toBeNull();
    expect(run.receipt).toMatchObject({
      method: 'OPS_ASSISTED',
      recorded_by_type: 'STAFF',
      recorded_by: approver.identity.id,
      confirmation_method: ASSISTED.confirmation_method,
      assisted_reason: ASSISTED.reason,
    });
    expect(await orderStates(ready.orders)).toEqual(['ASSIGNED']);
    const written = await events('dispatch.run.dispatched', ready.run.id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      actor_type: 'STAFF',
      actor_id: approver.identity.id,
      enhanced: true,
    });
    expect(written[0]?.detail).toMatchObject({
      method: 'OPS_ASSISTED',
      confirmation_method: 'PHONE_CALL',
      assisted_reason: 'CONNECTIVITY_LOSS',
    });
    // The rider's own acknowledgement afterwards is answered with the receipt that stands: the officer's, never a second one.
    const rider = await acknowledged(ready.rider, approved);
    expect(rider.status, rider.text).toBe(200);
    const seen = (rider.json() as { receipt: Record<string, unknown> }).receipt;
    expect(seen).toMatchObject({
      method: 'OPS_ASSISTED',
      recorded_by_type: 'STAFF',
      recorded_by: null,
    });
    expect((await stored(ready.run.id)).receipts).toHaveLength(1);
  });

  // Break caught: a retry under a new key refused as stale, or recorded twice (X54).
  it('answers an officer whose response was lost, under a new key, with the receipt and its recorder', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const staleEtag = (await staffReads(approver, ready.run.id)).etag;
    const first = await recorded(approver, approved, {}, { etag: staleEtag });
    expect(first.status, first.text).toBe(200);
    const second = await recorded(approver, approved, {}, { etag: staleEtag, key: randomUUID() });
    expect(second.status, second.text).toBe(200);
    expect((second.json() as { receipt: { id: string } }).receipt.id).toBe(
      (first.json() as { receipt: { id: string } }).receipt.id,
    );
    // The same key again is answered with the run as it is now, not recorded again.
    const key = randomUUID();
    const third = await recorded(approver, approved, {}, { etag: staleEtag, key });
    expect(third.status, third.text).toBe(200);
    const fourth = await recorded(approver, approved, {}, { etag: staleEtag, key });
    expect(fourth.status, fourth.text).toBe(200);
    // The same key with another body is a conflict.
    const conflicting = await recorded(
      approver,
      approved,
      { confirmation_method: 'IN_PERSON' },
      { etag: staleEtag, key },
    );
    expect(conflicting.status).toBe(409);
    expect(problem(conflicting).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(1);
    expect(facts.custody).toHaveLength(1);
    expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(1);
  });

  // Break caught: an assisted receipt without the rider's own word, a supervisor's relay, or a reason outside the two.
  // AC-SLICE-002-63: clause: an officer records a receipt only on the rider’s own word, for one of two reasons.
  it('asks for the rider’s own word, its method and one of the two reasons', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const path = ready.run.id;
    const base = { approval_id: approved.approval, review_token: approved.token };
    for (const body of [
      { ...base },
      { ...base, confirmation_method: 'PHONE_CALL' },
      { ...base, reason: 'CONNECTIVITY_LOSS' },
      { ...base, ...ASSISTED, confirmation_method: 'SUPERVISOR_RELAY' },
      { ...base, ...ASSISTED, reason: 'RIDER_BUSY' },
      { ...base, ...ASSISTED, reason: 'DEVICE_UNUSABLE' },
      { ...base, ...ASSISTED, officer_id: randomUUID() },
    ]) {
      const response = await records(approver, path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(problem(response).code).toBe('VALIDATION_FAILED');
    }
    expect((await stored(ready.run.id)).receipts).toHaveLength(0);
  });
});

describe('who may receive a load', () => {
  // Break caught: the commit open to a caller who is not the rider, or to an officer without the dispatch key, or to another hub.
  it('refuses an officer without the key, a rider on the officer’s route, an officer on the rider’s, another rider and another hub', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const body = { approval_id: approved.approval, review_token: approved.token };
    const noKey = await recorded(officer, approved);
    expect(noKey.status, noKey.text).toBe(403);
    expect(problem(noKey).code).toBe('PERMISSION_DENIED');
    const riderOnOfficers = await ready.rider.client.post(
      `${API}/delivery-runs/${ready.run.id}/record-receipt`,
      { ...body, ...ASSISTED },
      { headers: { 'If-Match': 'x', 'Idempotency-Key': randomUUID() } },
    );
    expect(riderOnOfficers.status, riderOnOfficers.text).toBe(403);
    const officerOnRiders = await approver.client.post(
      `${API}/delivery-runs/${ready.run.id}/acknowledge-load`,
      body,
      { origin: OPS, headers: { 'If-Match': (await staffReads(approver, ready.run.id)).etag } },
    );
    expect(officerOnRiders.status, officerOnRiders.text).toBe(403);
    const elsewhere = await recorded(
      otherHubApprover,
      approved,
      {},
      { etag: (await staffReads(approver, ready.run.id)).etag },
    );
    expect([403, 404], elsewhere.text).toContain(elsewhere.status);
    // Another rider of the hub, and a run that does not exist, are told the same.
    const another = await routes.actor(approverBundle, HUB_A);
    expect(another.identity.id).not.toBe(approver.identity.id);
    const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const notMine = await acknowledges(rider, ready.run.id, body, 'x');
    const absent = await acknowledges(rider, randomUUID(), body, 'x');
    expect(notMine.status, notMine.text).toBe(absent.status);
    expect(problem(notMine).code).toBe('NOT_ASSIGNED_RIDER');
    expect(problem(absent).code).toBe('NOT_ASSIGNED_RIDER');
    expect((await stored(ready.run.id)).receipts).toHaveLength(0);
    expect((await stored(ready.run.id)).run.state).toBe('DRAFT');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// A receipt that is no longer true
// ---------------------------------------------------------------------------------------------------------------------------------------------------

let dayEndVersion = 1;
/**
 * A new version of the hub's end of its operating day, in force from now (the first, `dayEndsAt2359`, is version 1). **A day that has ended is `00:00`**, the minute every day begins on (the end is reached at its minute): the
 * `00:01` these cases used was still ahead of the clock in the first minute after midnight, where the cases that say a day has ended found it open.
 */
async function setDayEnd(time: string): Promise<void> {
  dayEndVersion += 1;
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), $4::jsonb, 'time of day, Africa/Accra', now(), $5)`,
    [randomUUID(), HUB_A, dayEndVersion, JSON.stringify(time), randomUUID()],
  );
}

/** Runs the statements as the owner with the triggers of the tables off, so that a fact moves beneath an approval without ending it. */
async function silently(
  statements: readonly { text: string; values?: unknown[] }[],
): Promise<void> {
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    for (const statement of statements) await routes.admin.query(statement.text, statement.values);
  } finally {
    await routes.admin.query(`reset session_replication_role`);
  }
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

const withdrawn = async (approved: Approved): Promise<void> => {
  const read = await staffReads(approver, approved.ready.run.id);
  const response = await approver.client.post(
    `${API}/delivery-runs/${approved.ready.run.id}/withdraw-approval`,
    { reason: 'The list is to be redone' },
    { origin: OPS, headers: { 'If-Match': read.etag, 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
};

const proposesPayerChange = async (order: string): Promise<TestResponse> => {
  const read = await officer.client.get(`${API}/orders/${order}`);
  return officer.client.post(
    `${API}/orders/${order}/payer-correction`,
    { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed with the sender' },
    {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
};

describe('a load that is no longer the one Ops approved', () => {
  // Break caught: a stale request that withdraws a newer approval, or that receives a list Ops replaced.
  it('refuses the approval it names when another is live, and ends nothing of the live one', async () => {
    const first = await approvedRun();
    await withdrawn(first);
    const second = await approvedLoad(first.ready, approver, senior);
    const stale = await acknowledged(first.ready.rider, first);
    expect(stale.status, stale.text).toBe(409);
    expect(problem(stale).details?.rule).toBe('approval_not_live');
    const facts = await stored(first.ready.run.id);
    expect(facts.approvals.map((each) => each.state)).toEqual(['WITHDRAWN', 'APPROVED']);
    expect(facts.receipts).toHaveLength(0);
    // The one that is live is still receivable.
    const done = await acknowledged(first.ready.rider, second);
    expect(done.status, done.text).toBe(200);
    expect((await stored(first.ready.run.id)).approvals.map((each) => each.state)).toEqual([
      'WITHDRAWN',
      'RECEIVED',
    ]);
  });

  // Break caught: a stale digest that receives, or one that ends an approval that is still true.
  // AC-SLICE-002-61: clause: a list that is not the approved one is refused.
  it('asks the rider to read again where the digest it was shown is not the load’s, and keeps the approval', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const refused = await acknowledges(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      review_token: '0'.repeat(32),
    });
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('review_stale');
    const facts = await stored(ready.run.id);
    expect(facts.approvals.map((each) => each.state)).toEqual(['APPROVED']);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.run.state).toBe('DRAFT');
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
  });

  // Break caught (X106): an amount that changes while the membership stays the same, and is received on the old approval.
  it('refuses a load whose amount moved beneath the approval with the same parcels, and ends the approval for good', async () => {
    const approved = await approvedRun([recipientPays, recipientPays]);
    const { ready } = approved;
    const [order] = ready.orders as [string, string];
    await silently([
      {
        text: `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', to_jsonb((payer_allocation ->> 'recipient_minor')::int + 100)) where id = $1`,
        values: [order],
      },
    ]);
    // An officer's attempt is refused and audited in the officer's name; the rider's is refused the same.
    const byOfficer = await recorded(approver, approved);
    expect(byOfficer.status, byOfficer.text).toBe(409);
    expect(
      problem(byOfficer).details?.rule ?? problem(byOfficer).details?.violations?.[0]?.rule,
    ).toBe('facts_changed');
    const facts = await stored(ready.run.id);
    expect(facts.approvals).toEqual([
      { id: approved.approval, state: 'WITHDRAWN', ended_cause: 'FACTS_CHANGED' },
    ]);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.custody).toHaveLength(0);
    expect(facts.run.state).toBe('DRAFT');
    expect(await orderStates(ready.orders)).toEqual(['READY_FOR_DISPATCH', 'READY_FOR_DISPATCH']);
    const marks = await events('dispatch.run.rollback', ready.run.id);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ actor_type: 'STAFF', outcome: 'REJECTED', enhanced: true });
    const ended = await events('dispatch.run.approval_withdrawn', ready.run.id);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ actor_type: 'STAFF', actor_id: approver.identity.id });
    expect(ended[0]?.detail).toMatchObject({ cause: 'FACTS_CHANGED' });
    // The rider naming that approval now is told it is not the live one, and writes nothing.
    const later = await acknowledged(ready.rider, approved);
    expect(later.status, later.text).toBe(409);
    expect(problem(later).details?.rule).toBe('approval_not_live');
  });

  // Break caught: a rider whose refusal leaves the withdrawal it caused rolled back, so that the next try meets the same stale approval.
  it('commits the withdrawal a rider’s refused acknowledgement caused, in the rider’s name', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    await silently([
      {
        text: `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', to_jsonb((payer_allocation ->> 'recipient_minor')::int + 50)) where id = $1`,
        values: [ready.orders[0]],
      },
    ]);
    const refused = await acknowledged(ready.rider, approved);
    expect(refused.status, refused.text).toBe(409);
    const facts = await stored(ready.run.id);
    expect(facts.approvals).toEqual([
      { id: approved.approval, state: 'WITHDRAWN', ended_cause: 'FACTS_CHANGED' },
    ]);
    const ended = await events('dispatch.run.approval_withdrawn', ready.run.id);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ actor_type: 'RIDER', actor_id: ready.rider.id });
    expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(0);
  });

  // Break caught: a rider or an officer that bypasses a rider who may not work (the checks are the approval's, again).
  // AC-SLICE-002-63: clause: a suspended rider cannot be bypassed.
  it('never bypasses a suspended rider, whoever asks', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    await silently([
      {
        text: `update rider_identity set status = 'SUSPENDED', suspension_grounds = 'SAFETY_VIOLATION' where id = $1`,
        values: [ready.rider.id],
      },
    ]);
    const byOfficer = await recorded(approver, approved);
    expect(byOfficer.status, byOfficer.text).toBe(422);
    expect(problem(byOfficer).code).toBe('RIDER_UNAVAILABLE');
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.run.state).toBe('DRAFT');
    expect(facts.approvals[0]).toMatchObject({ state: 'WITHDRAWN', ended_cause: 'FACTS_CHANGED' });
    expect(await orderStates(ready.orders)).toEqual(['READY_FOR_DISPATCH']);
  });

  // Break caught: a parcel held after the approval that is received anyway.
  it('refuses a parcel the hub has since placed under a hold, and takes the approval back', async () => {
    const approved = await approvedRun([recipientPays, recipientPays]);
    const { ready } = approved;
    await silently([
      {
        text: `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
               select gen_random_uuid(), o.id, o.responsible_hub_id, 'MISSING', 'STAFF', $2::uuid, 'INC-FIXTURE-1', $2::uuid from "order" as o where o.id = $1`,
        values: [ready.orders[0], approver.identity.id],
      },
    ]);
    // The officer reads the run again (the hold is a fact the digest holds), so what is refused is the check and not the digest.
    const shown = await staffReads(senior, ready.run.id);
    const refused = await recorded(approver, { ...approved, token: shown.run.review_token ?? '' });
    expect(refused.status, refused.text).toBe(409);
    expect(problem(refused).code).toBe('STATE_CONFLICT');
    expect(problem(refused).details?.violations?.map((each) => each.rule)).toContain('parcel_held');
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.approvals[0]).toMatchObject({ state: 'WITHDRAWN', ended_cause: 'FACTS_CHANGED' });
    expect(await orderStates(ready.orders)).toEqual(['READY_FOR_DISPATCH', 'READY_FOR_DISPATCH']);
  });
});

describe('a day that has ended', () => {
  // Break caught (X110): a delayed day-end worker leaves an approval that can be received after the day's end.
  it('refuses a load after the day ended, though no worker has ended its approval, and commits the withdrawal', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    await setDayEnd('00:00');
    try {
      const refused = await acknowledged(ready.rider, approved);
      expect(refused.status, refused.text).toBe(409);
      expect(
        problem(refused).details?.rule ?? problem(refused).details?.violations?.[0]?.rule,
      ).toBe('approval_expired');
    } finally {
      await setDayEnd('23:59');
    }
    const facts = await stored(ready.run.id);
    expect(facts.approvals).toEqual([
      { id: approved.approval, state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' },
    ]);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.run.state).toBe('DRAFT');
    // A later cutoff does not bring it back: the approval is the withdrawn one, and a request naming it is not of the live approval.
    const again = await acknowledged(ready.rider, approved);
    expect(again.status, again.text).toBe(409);
    expect(problem(again).details?.rule).toBe('approval_not_live');
  });

  // Break caught (X110): a cutoff extended after the day ended, before anyone acted, that brings the expired approval back.
  it('does not let an extension of the cutoff revive an approval whose day had ended', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    await setDayEnd('00:00');
    // The day has ended and no worker has looked. The hub extends its cutoff before anyone acts.
    await setDayEnd('23:59');
    const byRider = await acknowledged(ready.rider, approved);
    expect(byRider.status, byRider.text).toBe(409);
    expect(problem(byRider).details?.rule ?? problem(byRider).details?.violations?.[0]?.rule).toBe(
      'approval_expired',
    );
    const byOfficer = await recorded(approver, approved);
    expect(byOfficer.status, byOfficer.text).toBe(409);
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.approvals[0]).toMatchObject({ state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' });
    // A new approval under the extended day is a new decision and is received.
    const fresh = await approvedLoad(ready, approver, senior);
    const done = await acknowledged(ready.rider, fresh);
    expect(done.status, done.text).toBe(200);
  });

  // Break caught (X106, X110): the cutoff judged before a wait on a lock instead of after it.
  it('judges the day when the locks are held, not when the request arrived', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from "order" where id = $1 for update', [ready.orders[0]]);
      const receiving = acknowledged(ready.rider, approved);
      await waitingOnLocks(1);
      // While the receipt waits, the day ends, and the hub's transaction commits.
      await holder.query(
        `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
         values ($1, $2, 'delivery_operating_day_end', '', greatest($3::integer, (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = '')), '"00:00"'::jsonb, 'time of day, Africa/Accra', now(), $4)`,
        [randomUUID(), HUB_A, dayEndVersion + 1, randomUUID()],
      );
      dayEndVersion += 1;
      await holder.query('commit');
      const refused = await receiving;
      expect(refused.status, refused.text).toBe(409);
      expect(
        problem(refused).details?.rule ?? problem(refused).details?.violations?.[0]?.rule,
      ).toBe('approval_expired');
    } finally {
      await holder.end();
      await setDayEnd('23:59');
    }
    const facts = await stored(ready.run.id);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.approvals[0]).toMatchObject({ state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' });
  });
});

describe('what a receipt may never leave half done', () => {
  // Break caught: a failed write of the amounts that leaves the run dispatched, the approval spent or the receipt standing.
  it('takes back the approval, the receipt, the states and the audit together when an amount cannot be written', async () => {
    const approved = await approvedRun([recipientPays, recipientPays]);
    const { ready } = approved;
    await routes.admin.query(`
      create function public.fixture_refuse_expectation() returns trigger language plpgsql as $$
      begin raise exception 'fixture: the amount record cannot be written'; end $$`);
    await routes.admin.query(
      `create trigger fixture_refuse_expectation before insert on rider_cash_custody for each row execute function public.fixture_refuse_expectation()`,
    );
    try {
      const failed = await acknowledged(ready.rider, approved);
      expect(failed.status, failed.text).toBe(500);
    } finally {
      await routes.admin.query(`drop trigger fixture_refuse_expectation on rider_cash_custody`);
      await routes.admin.query(`drop function public.fixture_refuse_expectation()`);
    }
    const facts = await stored(ready.run.id);
    expect(facts.run).toMatchObject({ state: 'DRAFT', dispatched_at: null });
    expect(facts.approvals).toEqual([
      { id: approved.approval, state: 'APPROVED', ended_cause: null },
    ]);
    expect(facts.receipts).toHaveLength(0);
    expect(facts.custody).toHaveLength(0);
    expect(await orderStates(ready.orders)).toEqual(['READY_FOR_DISPATCH', 'READY_FOR_DISPATCH']);
    expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(0);
    expect(
      await routes.rows(
        `select 1 from delivery_run_receipt_parcel where receipt_id in (select id from delivery_run_receipt where delivery_run_id = $1)`,
        [ready.run.id],
      ),
    ).toHaveLength(0);
    // The load is still the one Ops approved and is received once the fault is gone.
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    expect((await stored(ready.run.id)).custody).toHaveLength(2);
  });

  // Break caught: an amount, a split or a receipt that a later writer, the database owner included, can change in silence.
  it('keeps what the receipt recorded: no amount, receipt or order can be changed beside it, and no second expectation lives', async () => {
    const approved = await approvedRun([recipientPays]);
    const { ready } = approved;
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    // Each statement is refused by the guard or the key it is meant for (the message is theirs), so that a mistake of the statement itself cannot pass for a refusal.
    const attempts: readonly (readonly [string, RegExp])[] = [
      [
        `update rider_cash_custody set expected_minor = expected_minor + 1 where delivery_run_id = '${ready.run.id}'`,
        /an expectation of cash keeps its amount and is resolved by a recall alone/,
      ],
      [
        `update rider_cash_custody set payer_allocation = '{}'::jsonb where delivery_run_id = '${ready.run.id}'`,
        /an expectation of cash keeps its amount and is resolved by a recall alone/,
      ],
      [
        `delete from rider_cash_custody where delivery_run_id = '${ready.run.id}'`,
        /an expectation of cash is never removed/,
      ],
      [
        `update delivery_run_receipt set parcel_count = parcel_count + 1 where delivery_run_id = '${ready.run.id}'`,
        /a receipt is kept as written: a recall marks it and nothing else changes/,
      ],
      [
        `delete from delivery_run_receipt where delivery_run_id = '${ready.run.id}'`,
        /a receipt is never removed/,
      ],
      [
        `update delivery_run_receipt_parcel set recipient_minor = recipient_minor + 1 where receipt_id in (select id from delivery_run_receipt where delivery_run_id = '${ready.run.id}')`,
        /what a receipt recorded of a parcel is kept as written/,
      ],
      [
        `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', '1'::jsonb) where id = '${ready.orders[0] ?? ''}'`,
        /the portions of a locked price change only by a payer correction that was approved/,
      ],
      [
        `insert into rider_cash_custody (id, order_id, responsible_hub_id, rider_id, delivery_run_id, receipt_id, expected_minor, payer_allocation, conditional)
         select gen_random_uuid(), order_id, responsible_hub_id, rider_id, delivery_run_id, receipt_id, 5, payer_allocation, conditional
           from rider_cash_custody where delivery_run_id = '${ready.run.id}'`,
        /duplicate key value violates unique constraint "rider_cash_custody_(issue|live)_key"/,
      ],
    ];
    for (const [attempt, message] of attempts) {
      await expect(routes.admin.query(attempt), attempt).rejects.toThrow(message);
    }
    const facts = await stored(ready.run.id);
    expect(facts.custody).toHaveLength(1);
    expect(facts.receipts).toHaveLength(1);
  });

  // Break caught: a dispatch or an assignment written beside no receipt, by any other writer.
  it('lets no one move a run to dispatched or an order to assigned without a receipt of the same transaction', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    await expect(
      routes.admin.query(
        `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
        [ready.run.id],
      ),
    ).rejects.toThrow(
      /a delivery run is dispatched by the receipt of its approved load and by nothing else/,
    );
    await expect(
      routes.admin.query(`update "order" set fulfilment_state = 'ASSIGNED' where id = $1`, [
        ready.orders[0],
      ]),
    ).rejects.toThrow(
      /an order is assigned by the receipt of the load it is in and by nothing else/,
    );
    const facts = await stored(ready.run.id);
    expect(facts.run.state).toBe('DRAFT');
    expect(await orderStates(ready.orders)).toEqual(['READY_FOR_DISPATCH']);
  });
});

describe('at the same moment', () => {
  // Break caught (X54): two requests for one approval that both receive, or that leave two recorders or two expectations.
  it('leaves one receipt, one recorder and one expectation when the rider and an officer ask at once, whoever wins', async () => {
    // Three rounds, each an approved run: twice the budget of a case.
    await theDayStaysOpenFor(routes.admin, days, { budgetSeconds: 2 * DAY_BUDGET_SECONDS });
    for (let round = 0; round < 3; round += 1) {
      const approved = await approvedRun([recipientPays, recipientPays]);
      const { ready } = approved;
      const [byRider, byOfficer] = await Promise.all([
        acknowledged(ready.rider, approved),
        recorded(approver, approved),
      ]);
      expect(byRider.status, byRider.text).toBe(200);
      expect(byOfficer.status, byOfficer.text).toBe(200);
      const facts = await stored(ready.run.id);
      expect(facts.receipts, `round ${String(round)}`).toHaveLength(1);
      expect(facts.custody).toHaveLength(2);
      const actual = facts.receipts[0];
      const told = [byRider, byOfficer].map(
        (response) => (response.json() as { receipt: { id: string; method: string } }).receipt,
      );
      expect(told.map((receipt) => receipt.id)).toEqual([actual?.id, actual?.id]);
      expect(told.map((receipt) => receipt.method)).toEqual([actual?.method, actual?.method]);
      expect(await events('dispatch.run.dispatched', ready.run.id)).toHaveLength(1);
    }
  });

  // Break caught (X106): a payer proposal and a receipt committed beside each other, in either order.
  it('never leaves a receipt beside a payer proposal asked for the same parcel, in either commit order', async () => {
    for (const first of ['proposal', 'receipt'] as const) {
      const approved = await approvedRun();
      const { ready } = approved;
      const [order] = ready.orders as [string];
      let proposed: TestResponse;
      let received: TestResponse;
      if (first === 'proposal') {
        proposed = await proposesPayerChange(order);
        received = await acknowledged(ready.rider, approved);
        expect(proposed.status, proposed.text).toBe(201);
        expect(received.status, received.text).toBe(409);
        expect(problem(received).details?.rule).toBe('approval_not_live');
      } else {
        received = await acknowledged(ready.rider, approved);
        proposed = await proposesPayerChange(order);
        expect(received.status, received.text).toBe(200);
        expect(proposed.status, proposed.text).toBe(409);
        expect(problem(proposed).details?.rule).toBe('order_dispatched');
      }
      const facts = await stored(ready.run.id);
      expect(facts.receipts.length === 1, first).toBe(first === 'receipt');
    }
  });

  // Break caught (X106): the two requests committed together, whichever the database lets through first.
  it('lets exactly one of a receipt and a payer proposal through when both wait for the same parcel', async () => {
    const approved = await approvedRun();
    const { ready } = approved;
    const [order] = ready.orders as [string];
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    let proposing: Promise<TestResponse>;
    let receiving: Promise<TestResponse>;
    try {
      await holder.query('begin');
      await holder.query('select 1 from "order" where id = $1 for update', [order]);
      receiving = acknowledged(ready.rider, approved);
      proposing = proposesPayerChange(order);
      await waitingOnLocks(2);
      await holder.query('commit');
    } finally {
      await holder.end();
    }
    const [received, proposed] = await Promise.all([receiving, proposing]);
    const facts = await stored(ready.run.id);
    const receivedFirst = facts.receipts.length === 1;
    if (receivedFirst) {
      expect(received.status, received.text).toBe(200);
      expect(proposed.status, proposed.text).toBe(409);
    } else {
      expect(proposed.status, proposed.text).toBe(201);
      expect(received.status, received.text).toBe(409);
      expect(facts.approvals[0]?.state).toBe('WITHDRAWN');
    }
    expect(facts.custody).toHaveLength(receivedFirst ? 1 : 0);
  });
});
