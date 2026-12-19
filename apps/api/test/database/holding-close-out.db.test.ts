import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkRefusalReview } from '../../src/tools/database/refusal-review-check.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { holdingArea, noAnswer, post } from './support/holding-area.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  seniorBundleThatApproves,
  type Ready,
} from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  recalls,
  riderReads,
  staffReads,
  starts,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the third review of Batch 6, 3.2: **a row written before `0230`** (the recipient refused, an extension was granted, and an ordinary call confirmed the parcel) **never lets the parcel
 * leave**. The row is written into the test database with the guards aside, as `0229` would have left it; every check is the real route. A past departure is for review and nothing reverses it.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let loads: ReturnType<typeof loadArrangements>;
let area: ReturnType<typeof holdingArea>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  loads = loadArrangements(routes, vendor, days, officer);
  area = holdingArea({ routes, officer, lane: {} as never });
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Gap ${String(next)}`,
    phone: `+2332416${String(10000 + next)}`,
    address: `${String(next)} Gap Street`,
    date: days.today,
    ...more,
  };
};

/** The refusal, the extension and (where asked) the answer, written before the confirmation the order already holds. */
async function refusedBeforeItWasConfirmed(
  order: string,
  kind: 'standing' | 'superseded' | 'answered' = 'standing',
): Promise<void> {
  const refusal = randomUUID();
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(
      `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome,
                                              reason_snapshot, contact_number_used, contact_version_id, superseded, performed_at)
       select $2, a.order_id, a.responsible_hub_id, 'PRE_DISPATCH', 'OPS', $3, 'UNSUCCESSFUL', 'unreachable',
              '{"reason_code": "RECIPIENT_DECLINED", "attribution": "CUSTOMER"}'::jsonb, a.contact_number_used, a.contact_version_id, $4, a.performed_at - interval '2 days'
         from recipient_contact_attempt as a where a.order_id = $1 order by a.performed_at limit 1`,
      [order, refusal, officer.identity.id, kind === 'superseded'],
    );
    await routes.admin.query(
      `insert into recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval)
       values ($1, $2, 'Travelling', 'The shop agreed', $3, now() - interval '1 day', current_date + 12, current_date + 19, false)`,
      [order, HUB_A, senior.identity.id],
    );
    if (kind === 'answered') {
      await routes.admin.query(
        `insert into recipient_refusal_reinstatement (attempt_id, order_id, responsible_hub_id, recipient_agreed_at, recipient_recorded_by, recipient_note,
                                                     vendor_confirmed_at, vendor_recorded_by, vendor_note, reinstated_at)
         values ($1, $2, $3, now(), $4, 'Wants it', now(), $4, 'Agreed', now())`,
        [refusal, order, HUB_A, officer.identity.id],
      );
    }
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

/** A confirmed parcel off every run. */
async function confirmedOffRun(): Promise<string> {
  const [order] = await doorstepOrders(routes, vendor, days, [parcel()]);
  if (order === undefined) throw new Error('an order');
  const confirmed = await area.call(officer, order, { outcome: 'confirmed' });
  expect(confirmed.status, confirmed.text).toBe(201);
  return order;
}
/** One confirmed parcel on a released draft of a checked-in rider. */
async function confirmedOnDraft(): Promise<{ ready: Ready; order: string }> {
  const ready = await loads.confirmedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
  const [order] = ready.orders;
  if (order === undefined) throw new Error('an order');
  return { ready, order };
}
const review = async (order: string) =>
  (await checkRefusalReview(routes.admin)).parcels.find((each) => each.orderId === order);
const inPool = async (order: string): Promise<boolean> => {
  const response = await officer.client.get(
    `${API}/ready-pool?service_date=${days.today}&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: { order_id: string }[] }).items.some(
    (item) => item.order_id === order,
  );
};
/** The approval asked as the approver asks it, and the rules it is refused for. */
async function approvalRules(ready: Ready): Promise<string[]> {
  const shown = await staffReads(officer, ready.run.id);
  const response = await approver.client.post(
    `${API}/delivery-runs/${ready.run.id}/approve-load`,
    { review_token: shown.run.review_token ?? '' },
    { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
  );
  if (response.status === 200) return [];
  return (
    (response.json() as { details?: { violations?: { rule: string }[] } }).details?.violations ?? []
  ).map((violation) => violation.rule);
}
const orderState = async (order: string) =>
  (
    await routes.rows<{ fulfilment: string; confirmation: string }>(
      `select o.fulfilment_state as fulfilment, c.state as confirmation from "order" o join recipient_confirmation c on c.order_id = o.id where o.id = $1`,
      [order],
    )
  )[0];

describe('a confirmation recorded past a refusal that stands', () => {
  // Break caught: the pool, a new run or the approval trusting the recorded CONFIRMED over the standing refusal, and Ops unable to see it.
  it('is held off the pool and a new run, shown to Ops, and listed by the diagnostic', async () => {
    const order = await confirmedOffRun();
    expect(await inPool(order)).toBe(true);
    await refusedBeforeItWasConfirmed(order);
    expect(await inPool(order)).toBe(false);
    const run = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: [order], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(run.status, run.text).not.toBe(201);
    expect(await area.listed(order)).toMatchObject({ category: 'REFUSAL', contact_owner: 'OPS' });
    expect(await review(order)).toMatchObject({ stage: 'CONFIRMED_AT_THE_HUB', approved: false });
  });

  it('is refused at the approval of its run', async () => {
    const { ready, order } = await confirmedOnDraft();
    await refusedBeforeItWasConfirmed(order);
    expect(await approvalRules(ready)).toContain('held_for_ops');
  });

  // Break caught: an approval given before the fix surviving into a receipt.
  it('ends an approval given before it was found, at the receipt', async () => {
    const { ready, order } = await confirmedOnDraft();
    const approved = await approvedLoad(ready, approver, senior);
    await refusedBeforeItWasConfirmed(order);
    expect(await review(order)).toMatchObject({ approved: true });
    const receipt = await acknowledged(ready.rider, approved);
    expect(receipt.status, receipt.text).not.toBe(200);
    expect((await staffReads(officer, ready.run.id)).run.approved_load ?? null).toBeNull();
    expect((await orderState(order))?.fulfilment).toBe('READY_FOR_DISPATCH');
  });

  // Break caught: a received parcel leaving, or the recall that answers it losing the cash expectation's history.
  it('keeps a received load from starting until it is recalled', async () => {
    const { ready, order } = await confirmedOnDraft();
    const approved = await approvedLoad(ready, approver, senior);
    expect((await acknowledged(ready.rider, approved)).status).toBe(200);
    await refusedBeforeItWasConfirmed(order);
    expect(await review(order)).toMatchObject({ stage: 'RECEIVED_NOT_STARTED' });
    expect(await area.listed(order)).toMatchObject({ category: 'REFUSAL' });
    const start = await starts(ready.rider, ready.run.id);
    expect(start.status, start.text).toBe(409);
    expect((start.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'recipient_refused',
    );
    expect((await recalls(seniorApprover, ready.run.id)).status).toBe(200);
    const done = await recalls(seniorApprover, ready.run.id, {
      verified: [{ order_id: order, reference: 'BIN-1' }],
    });
    expect(done.status, done.text).toBe(200);
    expect((await orderState(order))?.fulfilment).toBe('READY_FOR_DISPATCH');
    expect(await approvalRules(ready)).toContain('held_for_ops');
    expect(
      await routes.rows<{ state: string }>(
        `select state from rider_cash_custody where order_id = $1`,
        [order],
      ),
    ).not.toContainEqual({ state: 'EXPECTED' });
  });

  // Break caught: a past departure reversed by the fix, or lost from the review.
  it('leaves a departed parcel as it is, for review', async () => {
    const { ready, order } = await confirmedOnDraft();
    const approved = await approvedLoad(ready, approver, senior);
    expect((await acknowledged(ready.rider, approved)).status).toBe(200);
    expect((await starts(ready.rider, ready.run.id)).status).toBe(200);
    await refusedBeforeItWasConfirmed(order);
    expect((await orderState(order))?.fulfilment).toBe('OUT_FOR_DELIVERY');
    expect(await review(order)).toMatchObject({ stage: 'DEPARTED' });
  });

  // Break caught: a refusal a superseded call said, or one both words answered, holding or listing a parcel.
  it('neither holds nor lists a refusal that was superseded or answered', async () => {
    const superseded = await confirmedOffRun();
    const answered = await confirmedOffRun();
    await refusedBeforeItWasConfirmed(superseded, 'superseded');
    await refusedBeforeItWasConfirmed(answered, 'answered');
    const report = await checkRefusalReview(routes.admin);
    expect(report.superseded).toBeGreaterThanOrEqual(1);
    expect(report.answered).toBeGreaterThanOrEqual(1);
    for (const order of [superseded, answered]) {
      expect(await inPool(order), order).toBe(true);
      expect(report.parcels.map((each) => each.orderId)).not.toContain(order);
    }
  });

  // Break caught: the confirmation given again on the parcel's delivery day, which changes no state and so passed the guard of the state's changes.
  it('records no further confirmation while the refusal stands', async () => {
    const order = await confirmedOffRun();
    await refusedBeforeItWasConfirmed(order);
    const again = await area.call(officer, order, { outcome: 'confirmed' });
    expect(again.status, again.text).toBe(409);
    expect((again.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'refusal_needs_reinstatement',
    );
    expect(
      await routes.rows<{ calls: number }>(
        `select count(*)::int as calls from recipient_contact_attempt where order_id = $1 and pre_dispatch_outcome = 'confirmed'`,
        [order],
      ),
    ).toEqual([{ calls: 1 }]);
  });

  // Break caught: the queue, the record, the search, the run or the rider told CONFIRMED while the refusal that holds the parcel stands, or one word lifting it.
  it('is told as refused wherever it is told, until both words send it back to be called', async () => {
    const { ready, order } = await confirmedOnDraft();
    await refusedBeforeItWasConfirmed(order);
    const [named] = await routes.rows<{ name: string }>(
      `select recipient ->> 'name' as name from "order" where id = $1`,
      [order],
    );
    interface Item {
      order_id?: string;
      id?: string;
      state: string;
      delivery_day?: { call_required: boolean };
    }
    const get = async <T>(caller: typeof officer | Ready['rider'], path: string): Promise<T> => {
      const response = await caller.client.get(`${API}${path}`);
      expect(response.status, response.text).toBe(200);
      return response.json() as T;
    };
    // A rider reads a draft's stops only once dispatched, so a rider's list is not narrowed by the run.
    const listed = async (caller: typeof officer | Ready['rider'], query: string) =>
      (
        await get<{ items: Item[] }>(
          caller,
          `/recipient-confirmations?page_size=100&${query}${caller === officer ? `&delivery_run_id=${ready.run.id}` : ''}`,
        )
      ).items.find((item) => item.order_id === order);
    const told = async () => {
      const queued = await listed(officer, 'view=ALL');
      const record = await get<Item>(officer, `/orders/${order}/confirmation`);
      const searched = await officer.client.post(
        `${API}/ops/lookup`,
        { q: named?.name },
        { origin: OPS },
      );
      expect(searched.status, searched.text).toBe(200);
      const stateOfStop = async (read: ReturnType<typeof staffReads>) =>
        (
          (await read).run.stops?.find((stop) => stop.order_id === order) as
            | {
                confirmation_state?: string;
              }
            | undefined
        )?.confirmation_state;
      return {
        queue: queued?.state,
        call: queued?.delivery_day?.call_required,
        record: record.state,
        search: (searched.json() as { items: Item[] }).items.find((item) => item.id === order)
          ?.state,
        confirmedView: (await listed(officer, 'view=CONFIRMED')) !== undefined,
        confirmedFilter: (await listed(officer, 'view=ALL&state=CONFIRMED')) !== undefined,
        run: await stateOfStop(staffReads(officer, ready.run.id)),
        held: (await area.listed(order))?.confirmation_state,
        rider: (await listed(ready.rider, 'state=CONFIRMED&state=REFUSED&state=AWAITING_ATTEMPT'))
          ?.state,
        riderRecord: (await get<Item>(ready.rider, `/orders/${order}/confirmation`)).state,
        riderRun: await stateOfStop(riderReads(ready.rider, ready.run.id)),
      };
    };
    const refused = {
      queue: 'REFUSED',
      call: false,
      record: 'REFUSED',
      search: 'REFUSED',
      confirmedView: false,
      confirmedFilter: false,
      run: 'REFUSED',
      held: 'REFUSED',
      rider: 'REFUSED',
      riderRecord: 'REFUSED',
      riderRun: 'REFUSED',
    };
    expect(await told()).toEqual(refused);
    const word = (party: string) =>
      post(officer, `/orders/${order}/confirmation/reinstate`, {
        party,
        note: 'Wants it after all',
      });
    expect((await word('RECIPIENT')).status).toBe(200);
    expect(await told()).toEqual(refused);
    expect((await word('VENDOR')).status).toBe(200);
    expect(await told()).toEqual({
      ...refused,
      queue: 'AWAITING_ATTEMPT',
      call: true,
      record: 'AWAITING_ATTEMPT',
      search: 'AWAITING_ATTEMPT',
      run: 'AWAITING_ATTEMPT',
      held: undefined,
      rider: 'AWAITING_ATTEMPT',
      riderRecord: 'AWAITING_ATTEMPT',
      riderRun: 'AWAITING_ATTEMPT',
    });
  });

  // Break caught: the two words lifting the refusal and leaving the confirmation recorded over it, so that nobody is rung again.
  it('is sent back to be called by both words, and confirmed again only by that call', async () => {
    const order = await confirmedOffRun();
    await refusedBeforeItWasConfirmed(order);
    for (const party of ['RECIPIENT', 'VENDOR']) {
      const word = await post(officer, `/orders/${order}/confirmation/reinstate`, {
        party,
        note: 'Wants it after all',
      });
      expect(word.status, word.text).toBe(200);
    }
    expect(await orderState(order)).toEqual({
      fulfilment: 'AWAITING_RECIPIENT_CONFIRMATION',
      confirmation: 'AWAITING_ATTEMPT',
    });
    expect(await review(order)).toBeUndefined();
    const again = await area.call(officer, order, { outcome: 'confirmed' });
    expect(again.status, again.text).toBe(201);
    expect((await orderState(order))?.fulfilment).toBe('READY_FOR_DISPATCH');
  });
});

/**
 * SLICE-002, Batch 9, F3 of the Batch 8 review: **what was recorded before a refusal was lifted is history and carries nothing.** The parcel is called again once both words lift the refusal
 * (0231), and 0238 already left a confirmation before it out of the flags that say the parcel is confirmed; the carry's own evidence (the misses, the office's first confirmation, a third party's
 * answer, the time of the last confirmation, the ids a carry is recorded on) and the load's list of the rider's confirmations read the whole of the day's calls. The row is the legacy one of the
 * tests above: a refusal, and a confirmation that the order already held, written before 0230.
 */
describe('a refusal that was lifted: the calls before it are history', () => {
  interface Day {
    carry_paths: string[];
    qualifying_attempt_ids: string[];
    carry_holds: string[];
    call_required: boolean;
  }
  const dayOf = async (order: string): Promise<Day> => {
    const response = await officer.client.get(`${API}/orders/${order}/confirmation`);
    expect(response.status, response.text).toBe(200);
    return (response.json() as { delivery_day: Day }).delivery_day;
  };
  const attemptsOf = (order: string) =>
    routes.rows<{ id: string; actor: string; outcome: string; reason: string | null }>(
      `select id, performed_by_actor_type as actor, pre_dispatch_outcome as outcome, reason_snapshot ->> 'reason_code' as reason
         from recipient_contact_attempt where order_id = $1 and checkpoint = 'PRE_DISPATCH' and not superseded order by performed_at, id`,
      [order],
    );
  const lifted = async (order: string): Promise<void> => {
    for (const party of ['RECIPIENT', 'VENDOR']) {
      const word = await post(officer, `/orders/${order}/confirmation/reinstate`, {
        party,
        note: 'Wants it after all',
      });
      expect(word.status, word.text).toBe(200);
    }
  };
  /** The approval asked as the approver asks it, the carry the officer chooses named, and the answer whole. */
  const approveKeeping = async (ready: Ready, stop?: string) => {
    const shown = await staffReads(officer, ready.run.id);
    return approver.client.post(
      `${API}/delivery-runs/${ready.run.id}/approve-load`,
      {
        review_token: shown.run.review_token ?? '',
        ...(stop === undefined
          ? {}
          : { kept: [{ stop_id: stop, reason: 'Reached by the office, then missed' }] }),
      },
      { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
    );
  };
  interface Approval {
    approval?: {
      parcels: {
        order_id: string;
        clearance: string;
        kept_paths?: string[];
        evidence_attempt_ids: string[];
      }[];
    };
    details?: { violations?: { rule: string }[] };
  }

  // Break caught: the office's confirmation made before the refusal was lifted offering a carry on the one miss of the rider after it, and recorded as the evidence of the carry.
  it('offers no carry on the office’s confirmation before it, and carries on what was recorded after it', async () => {
    const stale = await loads.releasedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
    const [old] = stale.orders as [string];
    const [oldStop] = stale.run.stops as [string];
    await loads.called(officer, old, { outcome: 'confirmed' });
    await refusedBeforeItWasConfirmed(old);
    // The refusal stands, then one word of two: the parcel is told as refused and nothing is offered.
    expect((await dayOf(old)).carry_paths).toEqual([]);
    expect(
      (
        await post(officer, `/orders/${old}/confirmation/reinstate`, {
          party: 'RECIPIENT',
          note: 'Wants it',
        })
      ).status,
    ).toBe(200);
    expect((await dayOf(old)).carry_paths).toEqual([]);
    expect(
      (
        await post(officer, `/orders/${old}/confirmation/reinstate`, {
          party: 'VENDOR',
          note: 'Agreed',
        })
      ).status,
    ).toBe(200);
    expect(await dayOf(old)).toMatchObject({ call_required: true, carry_paths: [] });
    // One fresh miss of the rider: the office's confirmation before the lifting does not count, so nothing is offered, and a carry asked for is refused.
    await loads.called(stale.rider, old, noAnswer);
    expect(await dayOf(old)).toMatchObject({
      call_required: true,
      carry_paths: [],
      qualifying_attempt_ids: [],
    });
    const refused = await approveKeeping(stale, oldStop);
    expect(refused.status, refused.text).toBe(400);
    expect((refused.json() as Approval).details?.violations?.map((each) => each.rule)).toContain(
      'kept_not_eligible',
    );

    // The office reaches the recipient again after the lifting and the rider then misses: the path is open, on those two attempts and no other.
    const genuine = await loads.releasedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
    const [fresh] = genuine.orders as [string];
    const [freshStop] = genuine.run.stops as [string];
    await loads.called(officer, fresh, { outcome: 'confirmed' });
    await refusedBeforeItWasConfirmed(fresh);
    await lifted(fresh);
    await loads.called(officer, fresh, { outcome: 'confirmed' });
    await loads.called(genuine.rider, fresh, noAnswer);
    const calls = await attemptsOf(fresh);
    const wanted = [calls.at(-2)?.id, calls.at(-1)?.id].toSorted();
    expect(await dayOf(fresh)).toMatchObject({ carry_paths: ['REACHED_BY_OPS'] });
    expect((await dayOf(fresh)).qualifying_attempt_ids.toSorted()).toEqual(wanted);
    const carried = await approveKeeping(genuine, freshStop);
    expect(carried.status, carried.text).toBe(200);
    const parcelOf = (carried.json() as Approval).approval?.parcels.find(
      (each) => each.order_id === fresh,
    );
    expect(parcelOf).toMatchObject({ clearance: 'CARRIED', kept_paths: ['REACHED_BY_OPS'] });
    expect(parcelOf?.evidence_attempt_ids.toSorted()).toEqual(wanted);
  });

  // Break caught: the rider's confirmation before the lifting stored beside the one after it as the evidence that the parcel was confirmed.
  it('records only the rider’s confirmation after it as the evidence of a confirmed parcel', async () => {
    const ready = await loads.releasedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
    const [order] = ready.orders as [string];
    await loads.called(ready.rider, order, { outcome: 'confirmed' });
    await refusedBeforeItWasConfirmed(order);
    await lifted(order);
    expect(await dayOf(order)).toMatchObject({ call_required: true, carry_paths: [] });
    const blocked = await approveKeeping(ready);
    expect(blocked.status, blocked.text).toBe(422);
    expect((blocked.json() as Approval).details?.violations?.map((each) => each.rule)).toEqual([
      'not_called',
    ]);
    await loads.called(ready.rider, order, { outcome: 'confirmed' });
    const calls = await attemptsOf(order);
    const done = await approveKeeping(ready);
    expect(done.status, done.text).toBe(200);
    const parcelOf = (done.json() as Approval).approval?.parcels.find(
      (each) => each.order_id === order,
    );
    expect(parcelOf?.evidence_attempt_ids).toEqual([calls.at(-1)?.id]);
  });
});
