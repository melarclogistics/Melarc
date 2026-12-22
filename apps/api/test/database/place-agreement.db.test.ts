import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { moveTheCorridorsFlatFeeToSunday } from './support/corridor-days.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from './support/load-approvals.js';
import { approvedLoad } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the Batch 5 correction (the Product Owner, 16 December 2026): **one conversation can settle a change of place**, and Melarc offers no time slot. The office scenarios of a recipient who says
 * "I leave the office at 2 PM", through the real routes over a real PostgreSQL: how many calls were made, the version of the facts in force and who confirmed it, the approval, the work queue, the
 * sender's notices, and that no time was promised.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const [HOME_ZONE, OTHER_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (HOME_ZONE === undefined || OTHER_ZONE === undefined || CORRIDOR === undefined) {
  throw new Error('The seed has two Accra zones and a Kasoa corridor zone');
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  // The office words place an address in a zone (no alias is seeded: the data is the owner's).
  for (const [alias, zone] of [
    ['office tower', HOME_ZONE],
    ['load street', HOME_ZONE],
    ['harbour depot', OTHER_ZONE],
    ['kasoa junction', CORRIDOR],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  // The corridor is the dearer place on every day the hub serves, Friday's batch day included (decision 5 of 22 December 2026): a case that asks for an agreement to a dearer price means the same on any day of the week.
  await moveTheCorridorsFlatFeeToSunday(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

type Caller = Pick<Actor, 'client'>;
interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly delivery_day?: {
    readonly call_required: boolean;
    readonly confirmed_by_rider: boolean;
    readonly confirmed_by_ops: boolean;
  };
  readonly confirmation_attempts?: readonly { requested_window: unknown }[];
}
const record = async (order: string, caller: Caller = officer): Promise<Record_> => {
  const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
};
const call = async (
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  options: { key?: string; staff?: boolean; version?: string } = {},
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: options.version ?? (await record(order)).contact_version, ...body },
    {
      ...(options.staff === true ? { origin: OPS } : {}),
      headers: { 'Idempotency-Key': options.key ?? randomUUID() },
    },
  );
const attemptsOf = async (order: string): Promise<number> =>
  (await rows(`select 1 from recipient_contact_attempt where order_id = $1`, [order])).length;
const noticesOf = (order: string) =>
  rows<{ kind: string; channels: string[]; facts: Record<string, unknown> }>(
    `select kind, channels, facts from vendor_contact_notice where order_id = $1 order by decided_at`,
    [order],
  );
const orderOf = async (order: string) =>
  (
    await rows<{ address: string; phone: string; fulfilment: string; day: string }>(
      `select o.recipient -> 'location' ->> 'address' as address, o.recipient ->> 'phone' as phone, o.fulfilment_state as fulfilment,
              to_char(c.committed_date, 'YYYY-MM-DD') as day
         from "order" o join delivery_commitment c on c.order_id = o.id and c.superseded_at is null where o.id = $1`,
      [order],
    )
  )[0];
const stopOf = (order: string) =>
  rows<{ released: boolean; reason: string | null }>(
    `select released_at is not null as released, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1`,
    [order],
  );
const requestsOf = (order: string) =>
  rows<{ decision: string | null }>(
    `select decision from location_change_request where order_id = $1 order by recorded_at`,
    [order],
  );

const OFFICE = { address: 'Office Tower, fourth floor' };
/** The recipient agreed to the office, workable on the route of the day. */
const agreedToOffice = {
  outcome: 'address_correction',
  corrected_address: OFFICE,
  agreement: { agreed_by: 'RECIPIENT', route_workable: true },
};

async function oneRun(count = 1): Promise<Ready> {
  return releasedRun(Array.from({ length: count }, () => parcel()));
}

const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

describe('the recipient says “I leave the office at 2 PM”', () => {
  // Break caught: a second call, or a time promised, where the office works on the route.
  it('office on the route: confirmed in this call, no time promised', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const answer = await call(ready.rider, order, { outcome: 'confirmed', note: 'Leaves at 2' });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('CONFIRMED');
    expect(after.delivery_day).toMatchObject({ call_required: false, confirmed_by_rider: true });
    expect(await attemptsOf(order)).toBe(1);
    expect((await orderOf(order))?.fulfilment).toBe('READY_FOR_DISPATCH');
  });

  // Break caught (X67): a second phone call, a return to the queue, or a rider with nothing to show for the agreement, because the address changed.
  // AC-SLICE-002-05: clause: a place agreed on the call is applied by rule (APPLIED_BY_RULE), the order stays ready and its number is unchanged.
  // AC-SLICE-002-47: clause: a place agreed on the call is applied by rule before dispatch and confirmed by that one call; the original kept is read in the record test below.
  it('office will not work, the new place agreed: applied by rule and confirmed by this one call, the load approved', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const before = await orderOf(order);
    const answer = await call(ready.rider, order, agreedToOffice);
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order);
    expect(after.state).toBe('CONFIRMED');
    expect(after.delivery_day).toMatchObject({ call_required: false, confirmed_by_rider: true });
    expect(await attemptsOf(order)).toBe(1);
    expect(await orderOf(order)).toMatchObject({
      address: OFFICE.address,
      phone: before?.phone,
      fulfilment: 'READY_FOR_DISPATCH',
      day: days.today,
    });
    expect(await requestsOf(order)).toEqual([{ decision: 'APPLIED_BY_RULE' }]);
    // The work queue owes no call for it: the rider's list shows the parcel as confirmed, with nothing to ring.
    const queue = await ready.rider.client.get(`${API}/recipient-confirmations`);
    expect(queue.status, queue.text).toBe(200);
    expect(
      (queue.json() as { items: { order_id: string; state: string }[] }).items.filter(
        (item) => item.order_id === order,
      ),
    ).toEqual([expect.objectContaining({ state: 'CONFIRMED' })]);
    // One notice for the one change, informational, in the portal; no number in it.
    const notices = await noticesOf(order);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'ORDER_CHANGED', channels: ['PORTAL'] });
    expect(JSON.stringify(notices[0]?.facts)).not.toContain('+233');
    expect(after.confirmation_attempts?.every((attempt) => attempt.requested_window === null)).toBe(
      true,
    );
    // The rider's own confirmation of the day covers the new place: the load is approved without another call.
    await approvedLoad(ready, approver, senior);
    expect(
      await rows(
        `select 1 from delivery_run_approval where delivery_run_id = $1 and state = 'APPROVED'`,
        [ready.run.id],
      ),
    ).toHaveLength(1);
  });

  // Break caught: a receiver not recorded, the official number changed, the delivery code's destination moved.
  // AC-SLICE-002-47: clause: a recipient-designated receiver is kept and the official number is unchanged.
  it('names Kofi to receive at the office: the receiver and the agreement kept, the official number unchanged', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const phone = (await orderOf(order))?.phone;
    const answer = await call(ready.rider, order, {
      outcome: 'confirmed',
      agreement: {
        agreed_by: 'RECIPIENT',
        receiver: { name: 'Kofi Owusu', phone: '024 555 0177' },
      },
    });
    expect(answer.status, answer.text).toBe(201);
    expect((await orderOf(order))?.phone).toBe(phone);
    expect(
      await rows(
        `select 1 from order_contact c join recipient_agreement g on g.receiver_contact_id = c.id
          where c.order_id = $1 and c.purpose = 'DESIGNATED_RECEIVER' and c.source = 'RECIPIENT' and c.phone_e164 = '+233245550177'`,
        [order],
      ),
    ).toHaveLength(1);
    expect(await attemptsOf(order)).toBe(1);
    expect((await record(order)).state).toBe('CONFIRMED');
  });

  // Break caught (Batch 13, B1; X68): a receiver the recipient named earlier who cannot redirect the parcel by its own call, or whose word changes the official number; an ended receiver, another parcel's or an unknown contact taken for one.
  // AC-SLICE-002-38: clause: a receiver the recipient named speaks for the place by its own contact, and the official number is not changed by it.
  // AC-SLICE-002-47: clause: a place agreed by a designated receiver is applied by rule and confirmed by that one call; an ended receiver, another parcel's receiver and an unknown contact are refused.
  it('applies the place a designated receiver agreed to, by its own contact, and refuses an ended receiver, another parcel’s receiver and an unknown one', async () => {
    const ready = await oneRun(2);
    const [order, other] = ready.orders as [string, string];
    const phone = (await orderOf(order))?.phone;
    // The recipient names Kofi for this parcel, and Esi for the other (a receiver is designated by the recipient alone: the contact is the recipient's word, kept with the parcel).
    for (const [which, name, number] of [
      [order, 'Kofi Owusu', '0245550177'],
      [other, 'Esi Mensah', '0245550178'],
    ] as const) {
      const named = await officer.client.post(
        `${API}/orders/${which}/contacts`,
        { purpose: 'DESIGNATED_RECEIVER', phone: number, name, source: 'RECIPIENT' },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
      expect(named.status, named.text).toBe(201);
    }
    const contactOf = async (parcel: string): Promise<string> =>
      (
        await rows<{ id: string }>(
          `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER'`,
          [parcel],
        )
      )[0]?.id ?? '';
    const kofi = await contactOf(order);
    const esi = await contactOf(other);
    const byReceiver = (id: string, more: Record<string, unknown> = {}) => ({
      outcome: 'address_correction',
      corrected_address: OFFICE,
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: id,
        route_workable: true,
        ...more,
      },
    });
    // Another parcel's receiver, an unknown contact and a recipient's own agreement carrying a contact are not Kofi.
    for (const refused of [esi, randomUUID()]) {
      const tried = await call(ready.rider, order, byReceiver(refused));
      expect(tried.status, tried.text).toBeGreaterThanOrEqual(400);
      expect(tried.status, tried.text).toBeLessThan(500);
    }
    expect((await orderOf(order))?.address).not.toBe(OFFICE.address);
    // Kofi, by his own contact: the place is applied by rule and the call confirms it, and the official number is the recipient's still.
    const agreed = await call(ready.rider, order, byReceiver(kofi));
    expect(agreed.status, agreed.text).toBe(201);
    expect((await orderOf(order))?.address).toBe(OFFICE.address);
    expect((await orderOf(order))?.phone).toBe(phone);
    expect(
      await rows(
        `select 1 from recipient_agreement where order_id = $1 and agreed_by = 'DESIGNATED_RECEIVER' and receiver_contact_id = $2 and route_workable`,
        [order, kofi],
      ),
    ).toHaveLength(1);
    // A receiver the recipient has since ended agrees to nothing more.
    const ended = await officer.client.post(
      `${API}/orders/${order}/contacts/${kofi}/end`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(ended.status, ended.text).toBe(200);
    const late = await call(ready.rider, order, byReceiver(kofi, { route_workable: true }));
    expect(late.status, late.text).toBeGreaterThanOrEqual(400);
    expect(late.status, late.text).toBeLessThan(500);
  });

  // Break caught (X64): tomorrow confirmed by today's call, the parcel left on today's draft, the place not moved with the day.
  it('agrees to tomorrow at the office: day and place moved, today’s draft left, tomorrow’s own confirmation still needed', async () => {
    const ready = await oneRun(2);
    const [order] = ready.orders as [string];
    const tomorrow = operatingAfter(days.today, 1);
    const answer = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_date: tomorrow,
      corrected_address: OFFICE,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    expect(await orderOf(order)).toMatchObject({ day: tomorrow, address: OFFICE.address });
    expect(await stopOf(order)).toEqual([{ released: true, reason: 'RESCHEDULED' }]);
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
    expect(await attemptsOf(order)).toBe(1);
    expect((await noticesOf(order)).length).toBeGreaterThan(0);
  });

  // Break caught: a time taken as a slot, an automatic tomorrow, a failed contact counted, a refusal, a penalty.
  it('insists on a time and agrees no alternative: held, nothing moved, no miss and no refusal', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const slot = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_window: { start: '14:00', end: '15:00', strict: true },
    });
    expect(slot.status, slot.text).toBe(400);
    const held = await call(ready.rider, order, {
      outcome: 'reschedule',
      note: 'Will only take it at a set time; no other place or day agreed',
    });
    expect(held.status, held.text).toBe(201);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await orderOf(order)).toMatchObject({
      day: days.today,
      fulfilment: 'AWAITING_RECIPIENT_CONFIRMATION',
    });
    expect(await noticesOf(order)).toHaveLength(0);
    expect(
      await rows(
        `select 1 from recipient_contact_attempt where order_id = $1 and reason_snapshot is not null`,
        [order],
      ),
    ).toHaveLength(0);
  });
});

describe('what needs Ops, and what Ops honours', () => {
  const change = async (order: string, address: string): Promise<void> => {
    const read = await officer.client.get(`${API}/orders/${order}`);
    const asked = await officer.client.post(
      `${API}/orders/${order}/terms-change`,
      { location: { address }, note: 'The recipient asked on the call' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const requested = asked.json() as { id: string; reviewed_terms: string };
    const shown = await senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    const decided = await senior.client.post(
      `${API}/order-terms-changes/${requested.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: requested.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
  };
  const toHarbour = {
    outcome: 'address_correction',
    corrected_address: { address: 'Harbour Depot, gate two' },
    agreement: { agreed_by: 'RECIPIENT', route_workable: true },
  };

  /** Ops's answer to the recipient's request for a place (accept, or decline with its reason). */
  const answerRequest = async (order: string, decision: 'ACCEPT' | 'DECLINE'): Promise<void> => {
    const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    const [asked] = (list.json() as { items: { id: string }[] }).items;
    const decided = await officer.client.put(
      `${API}/orders/${order}/delivery-location-change`,
      { request_id: asked?.id, decision, ...(decision === 'DECLINE' ? { note: 'Not today' } : {}) },
      {
        origin: OPS,
        headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
  };
  const toKasoa = (more: Record<string, unknown> = {}) => ({
    outcome: 'address_correction',
    corrected_address: { address: 'Kasoa Junction, filling station' },
    agreement: { agreed_by: 'RECIPIENT', route_workable: true, ...more },
  });
  /** A change of the order's place asked and decided, answering the decision. */
  const terms = async (order: string, address: string, decision: 'APPROVE' | 'REJECT') => {
    const read = await officer.client.get(`${API}/orders/${order}`);
    const asked = await officer.client.post(
      `${API}/orders/${order}/terms-change`,
      { location: { address }, note: 'The recipient asked on the call' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const requested = asked.json() as { id: string; reviewed_terms: string };
    const shown = await senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    const decided = await senior.client.post(
      `${API}/order-terms-changes/${requested.id}/decision`,
      {
        decision,
        reviewed_terms: requested.reviewed_terms,
        ...(decision === 'REJECT' ? { note: 'Later' } : {}),
      },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    return { requested, decided };
  };
  const recipientAmount = async (change: string): Promise<number> =>
    Number(
      (
        await rows<{ amount: string }>(
          `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
          [change],
        )
      )[0]?.amount,
    );

  // Break caught (the Batch 6 review): a place Ops declined, applied later another way, confirmed on the old call: silence agreeing to anything.
  it('does not take a declined place as agreed, however it is applied later', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toHarbour)).status).toBe(201);
    await answerRequest(order, 'DECLINE');
    await change(order, 'Harbour Depot, gate two');
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderOf(order))?.fulfilment).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });

  // Break caught (the Batch 6 review): a dearer place confirmed by a call that named no amount.
  it('never takes a missing amount as agreeing to a higher charge', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toKasoa())).status).toBe(201);
    const waiting = await terms(order, 'Kasoa Junction, filling station', 'APPROVE');
    expect(waiting.decided.status, waiting.decided.text).toBe(409);
    expect((waiting.decided.json() as { details: { rule: string } }).details.rule).toBe(
      'recipient_agreement_required',
    );
    // Declined, the change that was asked while the request waited is still behind that call (Batch 14's repairs, A): closing the request frees nothing, so the second approval is refused as the first was and the
    // call still agreed to nothing higher. This case used to expect 200 here, which raised the recipient's share with nothing agreed; `consent-declined-request.db.test.ts` holds the whole of it.
    await answerRequest(order, 'DECLINE');
    const shown = await senior.client.get(`${API}/order-terms-changes/${waiting.requested.id}`);
    const applied = await senior.client.post(
      `${API}/order-terms-changes/${waiting.requested.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: waiting.requested.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(applied.status, applied.text).toBe(409);
    expect((applied.json() as { details: { rule: string } }).details.rule).toBe(
      'recipient_agreement_required',
    );
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
  });

  // Break caught: a recipient who accepted the new price asked again.
  it('takes the price the recipient was told and accepted', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const priced = await terms(order, 'Kasoa Junction, filling station', 'REJECT');
    expect(priced.decided.status, priced.decided.text).toBe(200);
    const due = await recipientAmount(priced.requested.id);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const applied = await terms(order, 'Kasoa Junction, filling station', 'APPROVE');
    expect(applied.decided.status, applied.decided.text).toBe(200);
    expect((await record(order)).state).toBe('CONFIRMED');
    expect(await attemptsOf(order)).toBe(1);
  });

  /**
   * Batch 13, B2 of the second audit: **the recipient's agreement to a dearer place is the agreement to that place.** The checker's approval of a price that rises for the recipient asks the database whether the
   * recipient agreed to pay it (`melarc.change_consent_blocker`); it used to take any agreement of the order for the same amount, for another place, another version of the facts, an ended receiver or an
   * agreement already used. Each case below is the real call and the real decision route; the arrangement of a price that rises is the corridor's (a Kasoa place, dearer than the home zone).
   */
  const KASOA_PLACE = 'Kasoa Junction, filling station';
  const KASOA_OTHER_PLACE = 'Kasoa Junction, market gate';
  const refusedForWantOfAgreement = (decided: TestResponse): void => {
    expect(decided.status, decided.text).toBe(409);
    expect((decided.json() as { details: { rule: string } }).details.rule).toBe(
      'recipient_agreement_required',
    );
  };
  /** What the recipient would pay at the corridor, learned from a change that is asked and rejected (a rejection writes nothing to the order). */
  async function priceOfKasoa(order: string): Promise<number> {
    const priced = await terms(order, KASOA_PLACE, 'REJECT');
    expect(priced.decided.status, priced.decided.text).toBe(200);
    return recipientAmount(priced.requested.id);
  }

  // Break caught (Batch 13, B2): an agreement of the right amount for another place standing for this one, so that a price that rises is approved on the word the recipient gave about a different destination.
  it('does not take an agreement of the same amount for another place as the agreement to this one', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    // The recipient agreed to pay this much for a place, and Ops declined the place.
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    await answerRequest(order, 'DECLINE');
    // Another call asks for another place of the same zone and price, and says no amount: nothing agreed to pay for it.
    const asked = await call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: KASOA_OTHER_PLACE },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(asked.status, asked.text).toBe(201);
    refusedForWantOfAgreement((await terms(order, KASOA_OTHER_PLACE, 'APPROVE')).decided);
    // The rejection and the refusal wrote nothing to the order: it is still where it was, at the price it had.
    expect(
      await rows(`select 1 from order_terms_change where order_id = $1 and state = 'APPROVED'`, [
        order,
      ]),
    ).toHaveLength(0);
    expect((await orderOf(order))?.address).not.toContain('Kasoa');
  });

  // Break caught (Batch 13, B2): the agreement to a price kept after the official number changed, which the recipient agreed to about the facts as they were.
  it('does not take an agreement made about the facts before the official number changed', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const read = await officer.client.get(`${API}/orders/${order}`);
    const corrected = await officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'A new number', recipient: { phone: '+233240000614' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    refusedForWantOfAgreement((await terms(order, KASOA_PLACE, 'APPROVE')).decided);
  });

  // Break caught (Batch 14, 01; it stood the other way in Batch 13, B2): the recipient's own agreement to pay is hers. The receiver she names on the same call is her word about who may receive and redirect, never a condition of
  // what she agreed to pay: ending Kofi later changes who may redirect the parcel, and does not take her agreement back.
  it('keeps the recipient’s own agreement to pay when the receiver she named on that call has since been ended', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    const agreed = await call(
      ready.rider,
      order,
      toKasoa({ amount_due_minor: due, receiver: { name: 'Kofi', phone: '024 555 0615' } }),
    );
    expect(agreed.status, agreed.text).toBe(201);
    const [kofi] = await rows<{ id: string }>(
      `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER'`,
      [order],
    );
    const ended = await officer.client.post(
      `${API}/orders/${order}/contacts/${kofi?.id ?? ''}/end`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(ended.status, ended.text).toBe(200);
    const approved = await terms(order, KASOA_PLACE, 'APPROVE');
    expect(approved.decided.status, approved.decided.text).toBe(200);
    expect(
      (
        await rows<{ share: string }>(
          `select payer_allocation ->> 'recipient_minor' as share from "order" where id = $1`,
          [order],
        )
      )[0]?.share,
    ).toBe(String(due));
  });

  // Break caught (Batch 13, B2): the same agreement used again for a second change after an applied version had already taken it. FUNCTION-LEVEL: the used agreement is a fixture row, because no route
  // leaves an order with an applied agreement of this price and a second request for the same place at once.
  it('does not take an agreement that an applied version has already used', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    await routes.admin.query(
      `update recipient_agreement set applied_version_id = base_version_id, applied_at = now() where order_id = $1`,
      [order],
    );
    refusedForWantOfAgreement((await terms(order, KASOA_PLACE, 'APPROVE')).decided);
  });

  // Break caught: an agreement honoured after the official number or the named receiver changed.
  it('is not the agreement once the official number or the named receiver has changed', async () => {
    const renumbered = await oneRun();
    const [first] = renumbered.orders as [string];
    expect((await call(renumbered.rider, first, toHarbour)).status).toBe(201);
    const read = await officer.client.get(`${API}/orders/${first}`);
    const corrected = await officer.client.post(
      `${API}/orders/${first}/recipient-correction`,
      { note: 'A new number', recipient: { phone: '+233240000612' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    await change(first, 'Harbour Depot, gate two');
    expect((await record(first)).state).toBe('AWAITING_ATTEMPT');

    const received = await oneRun();
    const [second] = received.orders as [string];
    const agreed = await call(received.rider, second, {
      ...toHarbour,
      agreement: {
        agreed_by: 'RECIPIENT',
        route_workable: true,
        receiver: { name: 'Kofi', phone: '024 555 0613' },
      },
    });
    expect(agreed.status, agreed.text).toBe(201);
    const [kofi] = await rows<{ id: string }>(
      `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER'`,
      [second],
    );
    const ended = await officer.client.post(
      `${API}/orders/${second}/contacts/${kofi?.id ?? ''}/end`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(ended.status, ended.text).toBe(200);
    await change(second, 'Harbour Depot, gate two');
    expect((await record(second)).state).toBe('AWAITING_ATTEMPT');
  });

  // Break caught: a route found workable by Ops's decision asked of the recipient again, the terms being the same.
  it('honours the call when Ops finds the route workable for exactly the agreed place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const answer = await call(ready.rider, order, {
      ...agreedToOffice,
      agreement: { agreed_by: 'RECIPIENT', route_workable: false },
    });
    expect(answer.status, answer.text).toBe(201);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    await answerRequest(order, 'ACCEPT');
    expect((await record(order)).state).toBe('CONFIRMED');
    expect(await attemptsOf(order)).toBe(1);
  });

  // Break caught: one parcel's move disturbing the other nineteen of the load.
  it('moves one of twenty parcels to tomorrow and leaves the other nineteen as they were', async () => {
    const ready = await oneRun(20);
    const [moved, ...others] = ready.orders as [string, ...string[]];
    const stops = async () =>
      rows(
        `select id, order_id, released_at, state from delivery_stop where order_id = any($1::uuid[]) order by order_id`,
        [others],
      );
    const before = await stops();
    const tomorrow = operatingAfter(days.today, 1);
    const answer = await call(ready.rider, moved, {
      outcome: 'reschedule',
      requested_date: tomorrow,
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    expect((await orderOf(moved))?.day).toBe(tomorrow);
    expect(await stopOf(moved)).toEqual([expect.objectContaining({ released: true })]);
    expect(await stops()).toEqual(before);
  });

  // Break caught: a second call demanded after Ops accepted exactly what was agreed the same day, or the request left open.
  // AC-SLICE-002-05: clause: another zone is reviewed by Ops.
  it('another zone: held for Ops, and Ops’s approval of exactly the agreed place honours this one call', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const answer = await call(ready.rider, order, toHarbour);
    expect(answer.status, answer.text).toBe(201);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await requestsOf(order)).toEqual([{ decision: null }]);
    await change(order, 'Harbour Depot, gate two');
    const after = await record(order);
    expect(after.state).toBe('CONFIRMED');
    expect(after.delivery_day).toMatchObject({ call_required: false, confirmed_by_rider: true });
    expect(await attemptsOf(order)).toBe(1);
    expect(await requestsOf(order)).toEqual([{ decision: 'APPLIED_BY_CHANGE' }]);
    expect((await orderOf(order))?.fulfilment).toBe('READY_FOR_DISPATCH');
  });

  // Break caught: an agreement of an earlier day honoured as today's confirmation when Ops applies the place later.
  it('an agreement of an earlier day is not today’s confirmation: the place is applied and the parcel is called again', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toHarbour)).status).toBe(201);
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `update recipient_agreement set recorded_at = recorded_at - interval '1 day' where order_id = $1`,
      [order],
    );
    await routes.admin.query('commit');
    await change(order, 'Harbour Depot, gate two');
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderOf(order))?.fulfilment).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await requestsOf(order)).toEqual([{ decision: 'APPLIED_BY_CHANGE' }]);
  });

  // Break caught: a different place applied as if it had been agreed.
  it('a counterproposal Ops applies is not the agreement: the parcel is called again', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toHarbour)).status).toBe(201);
    await change(order, 'Harbour Depot, loading bay');
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderOf(order))?.fulfilment).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    // The place asked for was not the one applied: the request is closed, not left pending.
    expect(await requestsOf(order)).toEqual([{ decision: 'DECLINED' }]);
  });

  // Break caught: a zone change applied by rule, or a price that moved without the checker.
  // AC-SLICE-002-05: clause: a dearer destination is not accepted by rule (the controlled repricing from a call has no test of its own).
  it('a dearer destination is never applied by rule: it waits, at its price', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const answer = await call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: 'Kasoa Junction, filling station' },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(answer.status, answer.text).toBe(201);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect((await orderOf(order))?.address).not.toContain('Kasoa');
    const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    expect(list.status, list.text).toBe(200);
    const [asked] = (list.json() as { items: { id: string }[] }).items;
    const accepted = await officer.client.put(
      `${API}/orders/${order}/delivery-location-change`,
      { request_id: asked?.id, decision: 'ACCEPT' },
      {
        origin: OPS,
        headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(accepted.status, accepted.text).toBe(409);
    expect((accepted.json() as { details: Record<string, string> }).details).toMatchObject({
      rule: 'needs_terms_change',
      next_action: 'REQUEST_TERMS_CHANGE',
    });
  });

  // Break caught: a rider deciding, a refusal without a reason, a declined place that stays pending, an old version accepted.
  it('is decided by Ops alone: a decline keeps the place and calls again', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toHarbour)).status).toBe(201);
    const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    const [asked] = (list.json() as { items: { id: string }[] }).items;
    const etag = list.header('etag') ?? '';
    const decide = (caller: Caller, body: Record<string, unknown>, staff: boolean, tag = etag) =>
      caller.client.put(`${API}/orders/${order}/delivery-location-change`, body, {
        ...(staff ? { origin: OPS } : {}),
        headers: { 'If-Match': tag, 'Idempotency-Key': randomUUID() },
      });
    const byRider = await decide(ready.rider, { request_id: asked?.id, decision: 'ACCEPT' }, false);
    expect(byRider.status, byRider.text).toBe(403);
    expect((byRider.json() as { code: string }).code).toBe('INSUFFICIENT_AUTHORITY');
    const unsaid = await decide(officer, { request_id: asked?.id, decision: 'DECLINE' }, true);
    expect(unsaid.status, unsaid.text).toBe(422);
    const stale = await decide(
      officer,
      { request_id: asked?.id, decision: 'DECLINE', note: 'Too far' },
      true,
      '"old"',
    );
    expect(stale.status, stale.text).toBe(409);
    const declined = await decide(
      officer,
      { request_id: asked?.id, decision: 'DECLINE', note: 'Not on the route today' },
      true,
    );
    expect(declined.status, declined.text).toBe(200);
    expect((declined.json() as { confirmation_state: string }).confirmation_state).toBe(
      'AWAITING_ATTEMPT',
    );
    expect(await requestsOf(order)).toEqual([{ decision: 'DECLINED' }]);
  });

  // Break caught (X68): a helper redirecting, or a speaker who is not the recipient taken as it.
  // AC-SLICE-002-47: clause: a directions helper can never redirect.
  it('refuses a helper that tries to redirect', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const helper = await officer.client.post(
      `${API}/orders/${order}/contacts`,
      { purpose: 'DIRECTIONS_HELPER', phone: '024 555 0188', source: 'RECIPIENT' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    const contact = (helper.json() as { contact: { id: string } }).contact.id;
    const tried = await call(ready.rider, order, {
      ...agreedToOffice,
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: contact,
        route_workable: true,
      },
    });
    expect(tried.status, tried.text).toBe(400);
    expect(await attemptsOf(order)).toBe(0);
    expect((await orderOf(order))?.address).not.toBe(OFFICE.address);
  });

  // Break caught: a second change applied over an edit the rider had not seen.
  it('an intervening edit: the stale call changes nothing', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const seen = (await record(order, ready.rider)).contact_version;
    const read = await officer.client.get(`${API}/orders/${order}`);
    const corrected = await officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { recipient: { location: { address: '9 Load Street annex' } }, note: 'Vendor correction' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const late = await call(ready.rider, order, agreedToOffice, { version: seen });
    expect(late.status, late.text).toBe(409);
    expect((await orderOf(order))?.address).toBe('9 Load Street annex');
  });

  // Break caught: a lost response making a second call, a second change or a second notice.
  it('a retry after a lost response is the same one call, change and notice', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const key = randomUUID();
    const version = (await record(order, ready.rider)).contact_version;
    const first = await call(ready.rider, order, agreedToOffice, { key, version });
    expect(first.status, first.text).toBe(201);
    const again = await call(ready.rider, order, agreedToOffice, { key, version });
    expect(again.status, again.text).toBe(201);
    expect(await attemptsOf(order)).toBe(1);
    expect(await requestsOf(order)).toHaveLength(1);
    expect(await noticesOf(order)).toHaveLength(1);
  });

  // Break caught: an officer's conversation taken as the rider's: the rider's own delivery-day call stays owed.
  it('an Ops-only conversation applies the place and leaves the rider’s own call of the day owed', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const answer = await call(officer, order, agreedToOffice, { staff: true });
    expect(answer.status, answer.text).toBe(201);
    const after = await record(order, ready.rider);
    expect(after.state).toBe('CONFIRMED');
    expect(after.delivery_day).toMatchObject({
      call_required: true,
      confirmed_by_rider: false,
      confirmed_by_ops: true,
    });
    expect((await orderOf(order))?.address).toBe(OFFICE.address);
  });
});

describe('the record of a call-agreed change', () => {
  // Break caught: the platform's own writer of an agreed place (the one arm of the amendment guard that is no officer's act) recording a recipient the order
  // never had, or moving more than the place.
  // AC-SLICE-002-47: clause: the record of an agreed change says what the recipient was (the original kept) and moves the place alone.
  // AC-SLICE-002-05: clause: the original destination is kept when the place moves.
  it('says what the recipient was and moves the place alone, for every writer', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, agreedToOffice)).status).toBe(201);
    const [now] = await rows<{ version: number; recipient: Record<string, unknown> }>(
      `select version, recipient from "order" where id = $1`,
      [order],
    );
    if (now === undefined) throw new Error('the order');
    const asTheCall = async (before: unknown, after: unknown): Promise<unknown> => {
      await routes.admin.query('begin');
      try {
        await routes.admin.query('set local session_replication_role = replica');
        await routes.admin.query(
          `update location_change_request set decided_at = transaction_timestamp() where order_id = $1`,
          [order],
        );
        await routes.admin.query('set local session_replication_role = origin');
        await routes.admin.query('set local role melarc_owner');
        await routes.admin.query(
          `select set_config('melarc.principal_type', 'SYSTEM', true), set_config('melarc.task_capability', 'recipient_call', true)`,
        );
        return await routes.admin.query(
          `insert into order_amendment (id, order_id, responsible_hub_id, amended_by, order_version, note, before, after, kind)
           values ($1, $2, $3, $4, $5, 'The place', $6::jsonb, $7::jsonb, 'RECIPIENT_CORRECTION')`,
          [
            randomUUID(),
            order,
            HUB_A,
            randomUUID(),
            now.version,
            JSON.stringify({ recipient: before }),
            JSON.stringify({ recipient: after }),
          ],
        );
      } finally {
        await routes.admin.query('rollback');
      }
    };
    const moved = { ...now.recipient, location: { address: 'Another street' } };
    const refused = /says what the recipient was and moves the place alone/;
    await expect(asTheCall({ ...now.recipient, name: 'Nobody it has' }, moved)).rejects.toThrow(
      refused,
    );
    await expect(asTheCall(now.recipient, { ...moved, phone: '+233240000123' })).rejects.toThrow(
      refused,
    );
    await expect(asTheCall(now.recipient, moved)).resolves.toBeDefined();
  });
});
