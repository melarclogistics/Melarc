import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { asApplication, rowsOf, type DoorstepFacts } from './support/doorstep-orders.js';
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
  conditionPhotos,
  recalls,
  recorded,
  reports,
  riderReads,
  staffReads,
  type Approved,
  type ReceiptFacts,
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
 * SLICE-002, the repair of Batch 4 (the owner's instruction of 15 December 2026), A3 to A6: the accountable holder of a hold is not the officer who recorded it, a parcel held under an
 * incident is none of the rider's to read or to call, a parcel taken off and added again does not hand its card to the old stop, a recall freezes the whole load and records only what is
 * new, and the rider sees who recorded its receipt and which receipt an answer is about. Real orders, the real routes, the real database.
 */
const REMOVAL = 'FIXTURE_REPAIR_LOAD_REMOVAL';
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  ({ parcel, confirmedRun, checkedIn } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false)`,
    [REMOVAL],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

/** A received load of `count` recipient-paid parcels, with the facts each was arranged with. */
async function receivedLoad(
  count: number,
  by: 'RIDER' | 'OFFICER' = 'RIDER',
): Promise<{ approved: Approved; facts: DoorstepFacts[]; receipt: ReceiptFacts }> {
  const facts = Array.from({ length: count }, () => parcel(recipientPays));
  const ready = await confirmedRun(facts);
  const approved = await approvedLoad(ready, approver, senior);
  const done =
    by === 'RIDER' ? await acknowledged(ready.rider, approved) : await recorded(approver, approved);
  expect(done.status, done.text).toBe(200);
  const receipt = (done.json() as RunFacts).receipt;
  if (receipt === undefined || receipt === null) throw new Error('the receipt was not answered');
  return { approved, facts, receipt };
}

const holdsOf = (orderId: string) =>
  rows<{
    kind: string;
    accountable_holder_type: string;
    accountable_holder_id: string;
    holder_basis: string;
    recorded_by: string;
    escalated_at: string | null;
    released_at: string | null;
  }>(
    `select kind, accountable_holder_type, accountable_holder_id, holder_basis, recorded_by, escalated_at, released_at from parcel_hold where order_id = $1 order by recorded_at`,
    [orderId],
  );
const events = (code: string, runId: string) =>
  rows<{ actor_type: string; detail: Record<string, unknown> | null }>(
    `select actor_type, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );
const orderStates = async (orders: readonly string[]): Promise<Record<string, string>> =>
  Object.fromEntries(
    (
      await rows<{ id: string; fulfilment_state: string }>(
        `select id, fulfilment_state from "order" where id = any($1::uuid[])`,
        [orders],
      )
    ).map((row) => [row.id, row.fulfilment_state]),
  );
const poolOf = async (): Promise<string[]> => {
  const found: string[] = [];
  let token = '';
  do {
    const response = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100${token}`,
    );
    expect(response.status, response.text).toBe(200);
    const page = response.json() as {
      items: { order_id: string }[];
      next_page_token: string | null;
    };
    found.push(...page.items.map((item) => item.order_id));
    token = page.next_page_token === null ? '' : `&page_token=${page.next_page_token}`;
  } while (token !== '');
  return found;
};
const verifiedBack = (orders: readonly string[], prefix = 'BIN') =>
  orders.map((order) => ({ order_id: order, reference: `${prefix}-${order.slice(0, 6)}` }));

describe('the holder of a hold is not the officer who recorded it (A3)', () => {
  // Break caught: a hold that names the officer who typed it as the accountable holder, or one that moves to the next rider with the run.
  it('keeps the rider of the receipt accountable, the recording officer apart, through a new rider and a fresh receipt', async () => {
    const { approved, receipt } = await receivedLoad(3, 'OFFICER');
    const { ready } = approved;
    const [p1, p2, p3] = ready.orders as [string, string, string];
    expect(receipt.method).toBe('OPS_ASSISTED');
    // Officer B (a Senior Ops, not the officer of the receipt) holds the parcel the rider cannot account for and verifies the others back.
    const done = await recalls(seniorApprover, ready.run.id, {
      verified: verifiedBack([p1, p2]),
      held: [{ order_id: p3, incident_reference: 'INC-A3-1' }],
    });
    expect(done.status, done.text).toBe(200);
    expect((await holdsOf(p3))[0]).toMatchObject({
      kind: 'MISSING',
      accountable_holder_type: 'RIDER',
      accountable_holder_id: ready.rider.id,
      holder_basis: 'RECEIPT',
      recorded_by: seniorApprover.identity.id,
    });
    expect(seniorApprover.identity.id).not.toBe(approver.identity.id);
    // Another rider takes the run and a fresh load is received: the hold is still the first rider's.
    const { rider: next } = await checkedIn();
    const assigned = await officer.client.post(
      `${RUNS}/${ready.run.id}/assign-rider`,
      { rider_id: next.id },
      { origin: OPS, headers: { 'If-Match': (await staffReads(officer, ready.run.id)).etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    const fresh = await approvedLoad({ ...ready, rider: next }, approver, senior);
    const again = await acknowledged(next, fresh);
    expect(again.status, again.text).toBe(200);
    expect((await holdsOf(p3))[0]).toMatchObject({
      accountable_holder_type: 'RIDER',
      accountable_holder_id: ready.rider.id,
      holder_basis: 'RECEIPT',
    });
  });
});

describe('a parcel off the rider’s load is none of its to read (A4)', () => {
  // Break caught (X105, X109): the rider of a reused run told the card, the number, the landmark or the call state of a parcel held as not recovered, or able to call it.
  it('hides both missing parcels from the replacement rider, before and after its receipt, and leaves it no call to make', async () => {
    const { approved, facts } = await receivedLoad(4);
    const { ready } = approved;
    const [p1, p2, p3, p4] = ready.orders as [string, string, string, string];
    const done = await recalls(seniorApprover, ready.run.id, {
      verified: verifiedBack([p1, p2]),
      held: [
        { order_id: p3, incident_reference: 'INC-A4-1' },
        { order_id: p4, incident_reference: 'INC-A4-2' },
      ],
    });
    expect(done.status, done.text).toBe(200);
    const gone = (parcelFacts: DoorstepFacts | undefined) => [
      parcelFacts?.phone ?? 'x',
      parcelFacts?.address ?? 'x',
      parcelFacts?.name ?? 'x',
    ];
    const hidden = [...gone(facts[2]), ...gone(facts[3])];
    const check = (read: RunFacts, label: string): void => {
      const text = JSON.stringify(read);
      for (const fact of hidden) expect(text.includes(fact), `${label}: ${fact}`).toBe(false);
      for (const order of [p3, p4]) {
        const stop = read.stops?.find((each) => each.order_id === order);
        expect(stop, label).toBeDefined();
        expect(stop?.state, label).toBe('SKIPPED');
        expect(stop?.card, label).toBeUndefined();
        expect(stop?.original, label).toBeUndefined();
        expect(stop?.recipient_parcel_count, label).toBeUndefined();
        expect((stop as { planning?: unknown } | undefined)?.planning, label).toBeUndefined();
        expect((stop as { visit_key?: unknown } | undefined)?.visit_key, label).toBeUndefined();
        expect(stop?.refined_location_note ?? null, label).toBeNull();
        expect(
          (stop as { confirmation_state?: unknown } | undefined)?.confirmation_state ?? null,
          label,
        ).toBeNull();
      }
      // What is owed at the door counts the parcels still on the load: the two verified back.
      expect(read.amount_due_total_minor, label).toBe(
        (read.stops ?? [])
          .filter((stop) => stop.state !== 'SKIPPED')
          .reduce(
            (sum, stop) =>
              sum +
              ((stop.card ?? (stop as { planning?: { amount_due_minor: number } }).planning)
                ?.amount_due_minor ?? 0),
            0,
          ),
      );
    };
    // The same rider's read of the recalled draft, the next rider's before and after its own receipt.
    check((await riderReads(ready.rider, ready.run.id)).run, 'the first rider, the recalled draft');
    const { rider: next } = await checkedIn();
    const assigned = await officer.client.post(
      `${RUNS}/${ready.run.id}/assign-rider`,
      { rider_id: next.id },
      { origin: OPS, headers: { 'If-Match': (await staffReads(officer, ready.run.id)).etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    check((await riderReads(next, ready.run.id)).run, 'the next rider, the draft');
    const fresh = await approvedLoad({ ...ready, rider: next }, approver, senior);
    check((await riderReads(next, ready.run.id)).run, 'the next rider, the approved draft');
    const got = await acknowledged(next, fresh);
    expect(got.status, got.text).toBe(200);
    check(got.json() as RunFacts, 'the next rider, the answer of its receipt');
    check((await riderReads(next, ready.run.id)).run, 'the next rider, the received run');
    // The database says the same as the route: the card reader gives the rider the cards of the parcels on its load and none of the two held as not recovered.
    const asNext = rowsOf(
      await asApplication(
        routes,
        {
          principalType: 'RIDER',
          principalId: next.id,
          riderId: next.id,
          sessionId: randomUUID(),
          surface: 'RIDER_ANDROID',
          authorizationKey: 'dispatch.read',
          hubScopeMode: 'SET',
          authorizedHubIds: [HUB_A],
          correlationId: 'a4-cards',
        },
        `select order_id from melarc.delivery_cards(array['${p1}', '${p2}', '${p3}', '${p4}']::uuid[])`,
      ),
    );
    expect(asNext.map((row) => row.order_id as string).toSorted()).toEqual([p1, p2].toSorted());
    // It holds no call of either parcel: a call is the rider's only for a parcel on its load.
    for (const order of [p3, p4]) {
      const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
      expect(record.status, record.text).toBe(200);
      const call = await next.client.post(
        `${API}/orders/${order}/confirmation/attempts`,
        {
          contact_version: (record.json() as { contact_version: string }).contact_version,
          outcome: 'confirmed',
        },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
      expect(call.status, call.text).toBeGreaterThanOrEqual(400);
      expect(call.status, call.text).toBeLessThan(500);
    }
    // The staff's read still shows them, as held, with the claim.
    const staff = await staffReads(officer, ready.run.id);
    expect(
      staff.run.stops?.filter((stop) => [p3, p4].includes(stop.order_id)).map((stop) => stop.state),
    ).toEqual(['SKIPPED', 'SKIPPED']);
  });

  // Break caught: an order taken off a draft and added again, whose old stop is read with the new stop's card because the card is read by the order.
  it('gives the card of a parcel added again to its live stop and not to the stop that was taken off', async () => {
    const facts = [parcel(recipientPays), parcel(recipientPays)];
    const ready = await confirmedRun(facts);
    const [p1, p2] = ready.orders as [string, string];
    const [, secondStop] = ready.run.stops as [string, string];
    const removed = await officer.client.post(
      `${RUNS}/${ready.run.id}/remove-stop`,
      { stop_ids: [secondStop], reason_code: REMOVAL },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(officer, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(removed.status, removed.text).toBe(200);
    const added = await officer.client.post(
      `${RUNS}/${ready.run.id}/add-stops`,
      { order_ids: [p2] },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(officer, ready.run.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(added.status, added.text).toBe(200);
    const phone = facts[1]?.phone ?? 'x';
    const ofOrder = (read: RunFacts) => read.stops?.filter((stop) => stop.order_id === p2) ?? [];
    const check = (read: RunFacts, label: string): void => {
      const [old, live] = ofOrder(read);
      const asRecord = (stop: unknown): Record<string, unknown> => stop as Record<string, unknown>;
      expect(old?.state, label).toBe('SKIPPED');
      expect(live?.state, label).toBe('PENDING');
      for (const key of ['card', 'planning', 'original', 'recipient_parcel_count', 'visit_key']) {
        expect(asRecord(old)[key], `${label}: old ${key}`).toBeUndefined();
      }
      expect(asRecord(live).card ?? asRecord(live).planning, label).toBeDefined();
      expect(JSON.stringify(old).includes(phone), label).toBe(false);
      // The total at the door counts the parcel once.
      expect(read.stops?.filter((stop) => stop.order_id === p1)).toHaveLength(1);
    };
    check((await riderReads(ready.rider, ready.run.id)).run, 'the rider, the released draft');
    // The corrected run is called, approved and received; the card of the order is still the live stop's alone.
    const readyAgain = { ...ready, run: { ...ready.run, stops: ready.run.stops } };
    const approved = await approvedLoad(readyAgain, approver, senior);
    const got = await acknowledged(ready.rider, approved);
    expect(got.status, got.text).toBe(200);
    check((await riderReads(ready.rider, ready.run.id)).run, 'the rider, the received run');
    const [, liveCard] = ofOrder((await riderReads(ready.rider, ready.run.id)).run);
    const alone = (await riderReads(ready.rider, ready.run.id)).run.amount_due_total_minor;
    expect(alone).toBe(
      (await riderReads(ready.rider, ready.run.id)).run.stops
        ?.filter((stop) => stop.state !== 'SKIPPED')
        .reduce((sum, stop) => sum + (stop.card?.amount_due_minor ?? 0), 0),
    );
    expect(liveCard?.card?.recipient_phone).toBe(phone);
  });
});

describe('a recall freezes the load and records only what is new (A5)', () => {
  // Break caught: a rider who reorders a load being recalled (even with a fresh token), a recall that records its repeats again, a verification under another reference accepted,
  // a request half recorded, and a damaged parcel that comes back to the eligible list.
  it('freezes the rider’s reorder, refuses a request that contradicts itself or the record, and writes nothing and audits nothing for a repeat', async () => {
    const { approved } = await receivedLoad(4);
    const { ready } = approved;
    const [p1, p2, p3, p4] = ready.orders as [string, string, string, string];
    const reorder = async (order: readonly string[]): Promise<TestResponse> => {
      const own = await riderReads(ready.rider, ready.run.id);
      return ready.rider.client.put(
        `${RUNS}/${ready.run.id}/my-stops`,
        { ordered_stop_ids: order },
        { headers: { 'If-Match': own.etag, 'Idempotency-Key': randomUUID() } },
      );
    };
    const stopIds = (await riderReads(ready.rider, ready.run.id)).run.stops?.map((s) => s.id) ?? [];
    expect((await reorder([...stopIds].reverse())).status).toBe(200);
    // A request that contradicts itself is refused whole, with nothing recorded and no recall opened.
    const twice = await recalls(approver, ready.run.id, {
      verified: [...verifiedBack([p1]), ...verifiedBack([p1], 'AGAIN')],
    });
    expect(twice.status, twice.text).toBe(400);
    expect(ruleOf(twice)).toBe('duplicate_entry');
    const both = await recalls(seniorApprover, ready.run.id, {
      verified: verifiedBack([p1]),
      held: [{ order_id: p1, incident_reference: 'INC-A5-0' }],
    });
    expect(both.status, both.text).toBe(400);
    expect(ruleOf(both)).toBe('contradictory_entry');
    const outside = await recalls(approver, ready.run.id, {
      verified: [...verifiedBack([p1]), ...verifiedBack([randomUUID()])],
    });
    expect(outside.status, outside.text).toBe(400);
    expect(ruleOf(outside)).toBe('not_in_the_load');
    expect(
      await rows(`select 1 from delivery_run_recall where delivery_run_id = $1`, [ready.run.id]),
    ).toHaveLength(0);
    // The first verification opens the recall and freezes the load, whoever holds a token that was fresh a moment ago.
    const first = await recalls(approver, ready.run.id, { verified: verifiedBack([p1]) });
    expect(first.status, first.text).toBe(200);
    const frozen = await reorder(stopIds);
    expect(frozen.status, frozen.text).toBe(409);
    expect(ruleOf(frozen)).toBe('recall_open');
    const recorded1 = await rows<{ recorded_by: string; recorded_at: string; reference: string }>(
      `select x.recorded_by, x.recorded_at::text, x.reference from delivery_run_recall_parcel x join delivery_run_recall c on c.id = x.recall_id where c.delivery_run_id = $1 and x.order_id = $2`,
      [ready.run.id, p1],
    );
    const written = (await events('dispatch.run.recalled', ready.run.id)).length;
    // The repeat of what stands, by another officer, is no new fact: the first officer, reference and moment stay and no event is written.
    const repeat = await recalls(seniorApprover, ready.run.id, { verified: verifiedBack([p1]) });
    expect(repeat.status, repeat.text).toBe(200);
    expect(
      await rows(
        `select x.recorded_by, x.recorded_at::text, x.reference from delivery_run_recall_parcel x join delivery_run_recall c on c.id = x.recall_id where c.delivery_run_id = $1 and x.order_id = $2`,
        [ready.run.id, p1],
      ),
    ).toEqual(recorded1);
    expect(await events('dispatch.run.recalled', ready.run.id)).toHaveLength(written);
    // The same parcel under another reference is a conflict, and so is a parcel held that was verified.
    const other = await recalls(seniorApprover, ready.run.id, {
      verified: verifiedBack([p1], 'OTHER'),
    });
    expect(other.status, other.text).toBe(409);
    expect(ruleOf(other)).toBe('reference_conflict');
    const swapped = await recalls(seniorApprover, ready.run.id, {
      held: [{ order_id: p1, incident_reference: 'INC-A5-1' }],
    });
    expect(swapped.status, swapped.text).toBe(409);
    expect(ruleOf(swapped)).toBe('already_verified');
    // Two officers, two parcels: each parcel keeps the officer who verified it, and only the new ones are counted by the event.
    const second = await recalls(seniorApprover, ready.run.id, {
      verified: [...verifiedBack([p1]), ...verifiedBack([p2], 'SENIOR')],
    });
    expect(second.status, second.text).toBe(200);
    const byOfficer = await rows<{ order_id: string; recorded_by: string }>(
      `select x.order_id, x.recorded_by from delivery_run_recall_parcel x join delivery_run_recall c on c.id = x.recall_id where c.delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(Object.fromEntries(byOfficer.map((row) => [row.order_id, row.recorded_by]))).toEqual({
      [p1]: approver.identity.id,
      [p2]: seniorApprover.identity.id,
    });
    const last = (await events('dispatch.run.recalled', ready.run.id)).at(-1);
    expect(last?.detail).toMatchObject({ verified_count: 1, held_count: 0, completed: false });
    // The load is frozen to the end: the rest verified back completes it.
    const completed = await recalls(approver, ready.run.id, {
      verified: verifiedBack([p3, p4]),
    });
    expect(completed.status, completed.text).toBe(200);
    expect((completed.json() as RunFacts).state).toBe('DRAFT');
    expect((await reorder(stopIds)).status).toBe(200);
    expect(await orderStates([p1, p2, p3, p4])).toEqual({
      [p1]: 'READY_FOR_DISPATCH',
      [p2]: 'READY_FOR_DISPATCH',
      [p3]: 'READY_FOR_DISPATCH',
      [p4]: 'READY_FOR_DISPATCH',
    });
  });

  // Break caught: a damaged parcel that returns to the eligible list because it was verified back, and a missing one cleared by anything less than its verification or an incident.
  it('isolates a damaged parcel that came back, and holds one that did not under its incident, never returning either to the pool', async () => {
    const { approved } = await receivedLoad(3);
    const { ready } = approved;
    const [p1, p2, p3] = ready.orders as [string, string, string];
    const photos = await conditionPhotos(routes, ready.rider.id, p2);
    const damaged = await reports(ready.rider, ready.run.id, {
      kind: 'DAMAGED',
      order_id: p2,
      evidence_ids: photos,
    });
    expect(damaged.status, damaged.text).toBe(201);
    const lost = await reports(ready.rider, ready.run.id, { kind: 'MISSING', order_id: p3 });
    expect(lost.status, lost.text).toBe(201);
    // The rider cannot start while its receipt is disputed, and the recall cannot complete a missing parcel on anyone's word that it is back without its reference.
    const noReference = await recalls(approver, ready.run.id, {
      verified: [{ order_id: p3, reference: '' }],
    });
    expect(noReference.status, noReference.text).toBe(400);
    const done = await recalls(seniorApprover, ready.run.id, {
      verified: verifiedBack([p1, p2]),
      held: [{ order_id: p3, incident_reference: 'INC-A5-2' }],
    });
    expect(done.status, done.text).toBe(200);
    const run = done.json() as RunFacts;
    const kinds: Record<string, string | null> = Object.fromEntries(
      (run.discrepancies ?? []).map((each) => [each.order_id ?? '', each.resolution]),
    );
    expect(kinds[p2]).toBe('ISOLATED_FOR_SENIOR');
    expect(kinds[p3]).toBe('RECALLED');
    // The damaged parcel is back at the hub and isolated for Senior Ops: held, the rider of the receipt accountable, escalated; the missing one is held too.
    expect((await holdsOf(p2))[0]).toMatchObject({
      kind: 'DAMAGED',
      accountable_holder_type: 'RIDER',
      accountable_holder_id: ready.rider.id,
      holder_basis: 'RECEIPT',
      recorded_by: seniorApprover.identity.id,
    });
    expect((await holdsOf(p2))[0]?.escalated_at).not.toBeNull();
    expect((await holdsOf(p3))[0]).toMatchObject({ kind: 'MISSING', released_at: null });
    const states = await orderStates([p1, p2, p3]);
    expect(states[p1]).toBe('READY_FOR_DISPATCH');
    expect(states[p2]).toBe('READY_FOR_DISPATCH');
    expect(states[p3]).toBe('ASSIGNED');
    // It is back at the hub and its order is ready again, but it is held: the next load refuses it and, taken off the run, it is in no pool.
    const shown = await staffReads(senior, ready.run.id);
    const blockers = (
      shown.run as unknown as { blockers: { order_id: string | null; rule: string }[] }
    ).blockers;
    expect(blockers.find((each) => each.order_id === p2)?.rule).toBe('parcel_held');
    const stop = shown.run.stops?.find((each) => each.order_id === p2);
    const off = await officer.client.post(
      `${RUNS}/${ready.run.id}/remove-stop`,
      { stop_ids: [stop?.id], reason_code: REMOVAL },
      { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(off.status, off.text).toBe(200);
    const pool = await poolOf();
    expect(pool).not.toContain(p2);
    expect(pool).not.toContain(p3);
  });
});

describe('the rider sees who recorded its receipt, and which receipt an answer is about (A6)', () => {
  // Break caught: a rider told nothing of the officer who received its load (R4 4.2.1 decision 3), or told the officer's identity and not the name, or staff told a display.
  it('shows the rider the recording officer’s name with the count, the time and the method, and the staff the identity', async () => {
    const { approved, receipt } = await receivedLoad(2, 'OFFICER');
    const { ready } = approved;
    const mine = (await riderReads(ready.rider, ready.run.id)).run.receipt;
    expect(mine).toMatchObject({
      id: receipt.id,
      method: 'OPS_ASSISTED',
      recorded_by_type: 'STAFF',
      recorded_by: null,
      recorded_by_display: approver.identity.fullName,
      parcel_count: 2,
      state: 'ACTIVE',
    });
    expect(JSON.stringify(await riderReads(ready.rider, ready.run.id))).not.toContain(
      approver.identity.id,
    );
    const theirs = (await staffReads(officer, ready.run.id)).run.receipt;
    expect(theirs).toMatchObject({
      recorded_by: approver.identity.id,
      recorded_by_display: null,
    });
    // A receipt the rider recorded itself names no officer.
    const own = await receivedLoad(1, 'RIDER');
    expect(
      (await riderReads(own.approved.ready.rider, own.approved.ready.run.id)).run.receipt,
    ).toMatchObject({ method: 'RIDER', recorded_by_display: null });
  });

  // Break caught: an answer that names the latest receipt for the one asked (a recalled load's retry), or one that cannot name a receipt older than the history a read carries,
  // a replacement rider told or given the previous rider's receipt, a second acceptance, expectation or start.
  it('names the receipt asked for after a recall and a reissue, beyond the history, and gives a replacement rider nothing of the previous rider’s', async () => {
    const { approved, receipt } = await receivedLoad(2, 'OFFICER');
    const { ready } = approved;
    const [p1, p2] = ready.orders as [string, string];
    const recalled = await recalls(approver, ready.run.id, { verified: verifiedBack([p1, p2]) });
    expect(recalled.status, recalled.text).toBe(200);
    const fresh = await approvedLoad(ready, approver, senior);
    const second = await acknowledged(ready.rider, fresh);
    expect(second.status, second.text).toBe(200);
    const secondReceipt = (second.json() as RunFacts).receipt;
    if (secondReceipt === undefined || secondReceipt === null) throw new Error('no receipt');
    expect(secondReceipt.id).not.toBe(receipt.id);
    // The lost response of the first receipt: the rider asks for it again. The run is the current one and the answer names the receipt asked for.
    const retried = await acknowledged(ready.rider, approved);
    expect(retried.status, retried.text).toBe(200);
    const answer = retried.json() as RunFacts;
    expect(answer.receipt?.id).toBe(secondReceipt.id);
    expect(answer.requested_receipt).toMatchObject({
      id: receipt.id,
      state: 'RECALLED',
      recorded_by_display: approver.identity.fullName,
    });
    // The officer's retry of the same receipt, under a key of its own, is told the same.
    const officers = await recorded(approver, approved);
    expect(officers.status, officers.text).toBe(200);
    expect((officers.json() as RunFacts).requested_receipt?.id).toBe(receipt.id);
    // Beyond the history of a run's read (the latest and twenty before it): 22 receipts of the run come after the first, and it is still the one named.
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `insert into delivery_run_receipt (id, delivery_run_id, responsible_hub_id, approval_id, rider_id, method, recorded_by_type, recorded_by, review_token, parcel_count, received_at, state, recalled_at)
         select gen_random_uuid(), x.delivery_run_id, x.responsible_hub_id, gen_random_uuid(), x.rider_id, 'RIDER', 'RIDER', x.rider_id, 'filler', 1,
                x.received_at + (n || ' milliseconds')::interval, 'RECALLED', x.received_at + (n || ' milliseconds')::interval
           from delivery_run_receipt as x cross join generate_series(1, 22) as n where x.id = $1`,
        [receipt.id],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    const beyond = await acknowledged(ready.rider, approved);
    expect(beyond.status, beyond.text).toBe(200);
    const far = beyond.json() as RunFacts;
    expect(far.receipt?.id).toBe(secondReceipt.id);
    expect(far.receipt_history).toHaveLength(20);
    expect(far.receipt_history?.some((each) => each.id === receipt.id)).toBe(false);
    expect(far.requested_receipt?.id).toBe(receipt.id);
    // No second acceptance, expectation or start came of the retries.
    expect(
      await rows(`select 1 from delivery_run_receipt where approval_id = $1`, [approved.approval]),
    ).toHaveLength(1);
    expect(
      await rows(
        `select 1 from rider_cash_custody where delivery_run_id = $1 and state = 'EXPECTED'`,
        [ready.run.id],
      ),
    ).toHaveLength(2);
    expect((await staffReads(officer, ready.run.id)).run.started_at).toBeNull();
    // A replacement rider is not the previous rider's receipt's: it is refused as the stale approval it is, and told nothing of the receipt.
    const recalledAgain = await recalls(approver, ready.run.id, {
      verified: verifiedBack([p1, p2], 'SECOND'),
    });
    expect(recalledAgain.status, recalledAgain.text).toBe(200);
    const { rider: next } = await checkedIn();
    const assigned = await officer.client.post(
      `${RUNS}/${ready.run.id}/assign-rider`,
      { rider_id: next.id },
      { origin: OPS, headers: { 'If-Match': (await staffReads(officer, ready.run.id)).etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);
    const claim = await acknowledges(next, ready.run.id, {
      approval_id: approved.approval,
      review_token: approved.token,
    });
    expect(claim.status, claim.text).toBe(409);
    expect(JSON.stringify(claim.json())).not.toContain(receipt.id);
    expect(JSON.stringify(claim.json())).not.toContain(secondReceipt.id);
    expect(
      await rows(`select 1 from delivery_run_receipt where rider_id = $1`, [next.id]),
    ).toHaveLength(0);
  });
});
