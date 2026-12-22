import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  addDays,
  bundleThatRevises,
  nextWeekday,
  setRescheduleWindow,
  weekdayOf,
} from './support/commitment-fixtures.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B5 and the Batch 5 correction (R2 section 2.3; X66): several promises revised at once, each on its own; and a day that changes the price, moved only through the controlled terms change:
 * both price versions kept, the recipient's agreement to a new charge of its own and the sender's consent to a portion that grows recorded first.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let reviser: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];

const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (CORRIDOR === undefined) throw new Error('The seed has a Kasoa corridor zone');

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'load street', 'AREA')`,
    [randomUUID(), HUB_A, CORRIDOR.id],
  );
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  ({ parcel } = loadArrangements(routes, vendor, days, officer));
  await setRescheduleWindow(routes, 30);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const orders = (facts: readonly DoorstepFacts[]): Promise<readonly string[]> =>
  doorstepOrders(routes, vendor, days, facts);
const etagOfPromise = async (order: string): Promise<string> =>
  (await reviser.client.get(`${API}/orders/${order}/delivery-commitments`)).header('etag') ?? '';
const promised = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ d: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as d from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.d;
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};
interface Result {
  readonly order_id: string;
  readonly status: string;
  readonly code?: string;
  readonly rule?: string;
  readonly next_action?: string;
}

describe('revising several promises at once', () => {
  // Break caught: one refused parcel holding back the others, a refusal that names no parcel, a retry revising twice, a parcel listed twice.
  it('judges and commits each parcel on its own and says what to do with each refusal', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const [good, stale, priced] = await orders([
      parcel({ date: days.day }),
      parcel({ date: days.day }),
      parcel({ zone: CORRIDOR, date: friday }),
    ]);
    if (good === undefined || stale === undefined || priced === undefined) {
      throw new Error('orders');
    }
    const target = operatingAfter(friday, 1);
    const body = {
      committed_date: target,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      items: [
        { order_id: good, if_match: await etagOfPromise(good) },
        { order_id: stale, if_match: '"old"' },
        { order_id: priced, if_match: await etagOfPromise(priced) },
      ],
    };
    const key = randomUUID();
    const send = (): Promise<TestResponse> =>
      reviser.client.post(`${API}/delivery-commitment-revisions`, body, {
        origin: OPS,
        headers: { 'Idempotency-Key': key },
      });
    const done = await send();
    expect(done.status, done.text).toBe(200);
    const results = (done.json() as { results: Result[] }).results;
    expect(
      results.map((each) => [each.order_id, each.status, each.rule, each.next_action]),
    ).toEqual([
      [good, 'REVISED', undefined, undefined],
      [stale, 'REFUSED', 'etag_mismatch', 'READ_IT_AGAIN'],
      [priced, 'REFUSED', 'price_would_change', 'REQUEST_REPRICING'],
    ]);
    expect(await promised(good)).toBe(target);
    expect(await promised(stale)).toBe(days.day);
    expect(await promised(priced)).toBe(friday);
    const again = await send();
    expect(again.status, again.text).toBe(200);
    expect((again.json() as { results: Result[] }).results[0]?.status).toBe('REVISED');
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [good]),
    ).toHaveLength(2);
    // Break caught: a key used again for another request revising the new parcels as if it were the first.
    const other = await reviser.client.post(
      `${API}/delivery-commitment-revisions`,
      { ...body, committed_date: operatingAfter(friday, 2) },
      { origin: OPS, headers: { 'Idempotency-Key': key } },
    );
    expect(other.status, other.text).toBe(409);
    expect(other.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' });
    const twice = await reviser.client.post(
      `${API}/delivery-commitment-revisions`,
      { ...body, items: [body.items[0], body.items[0]] },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(twice.status, twice.text).toBe(400);
  });
});

describe('a day that changes the price', () => {
  const request = (order: string, day: string): Promise<TestResponse> =>
    officer.client.get(`${API}/orders/${order}`).then((read) =>
      officer.client.post(
        `${API}/orders/${order}/terms-change`,
        {
          committed_date: day,
          change_reason_code: 'CUSTOMER_DEFERRED',
          requested_by_party: 'RECIPIENT',
          note: 'The recipient asked for another day of the week',
        },
        {
          origin: OPS,
          headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
        },
      ),
    );
  const approve = async (
    change: { id: string; reviewed_terms: string },
    more: Record<string, unknown> = {},
  ): Promise<TestResponse> => {
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    return senior.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: change.reviewed_terms, ...more },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
  };
  interface Change {
    readonly id: string;
    readonly reviewed_terms: string;
    readonly new_committed_date: string | null;
    readonly proposed: { readonly price_delta: { readonly amount_minor: number } };
  }
  const details = (response: TestResponse): { rule?: string } =>
    (response.json() as { details?: { rule?: string } }).details ?? {};

  // Break caught (X66): a premium applied without the recipient who pays it having agreed, a price version lost, the day not moving with the price.
  it('adds the premium only once the recipient who pays it has agreed, keeps both prices and moves the day', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [order] = await orders([parcel({ zone: CORRIDOR, date: friday })]);
    if (order === undefined) throw new Error('an order');
    const asked = await request(order, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change;
    expect(change.new_committed_date).toBe(monday);
    expect(change.proposed.price_delta.amount_minor).toBeGreaterThan(0);
    const refused = await approve(change);
    expect(refused.status, refused.text).toBe(409);
    expect(details(refused).rule).toBe('recipient_agreement_required');
    expect(await promised(order)).toBe(friday);
    // The recipient agrees to the new charge on a call (the day is not routine: its price would change).
    const due =
      (
        await rows<{ amount: string }>(
          `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
          [change.id],
        )
      )[0]?.amount ?? '0';
    const version = (
      await rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id;
    const called = await officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: version,
        outcome: 'reschedule',
        requested_date: monday,
        agreement: { agreed_by: 'RECIPIENT', amount_due_minor: Number(due) },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    const approved = await approve(change);
    expect(approved.status, approved.text).toBe(200);
    expect(await promised(order)).toBe(monday);
    expect(
      await rows(
        `select 1 from order_terms_change where id = $1 and state = 'APPROVED' and (proposed_terms ->> 'price_delta_minor')::integer > 0 and previous_terms is not null`,
        [change.id],
      ),
    ).toHaveLength(1);
    expect(
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state,
    ).toBe('AWAITING_ATTEMPT');
  });

  /** An order promised for a batch day of the corridor, a change of its day to the next premium day asked, and the recipient's own amount of that change. */
  async function dearerDay(): Promise<{
    order: string;
    change: Change;
    due: number;
    friday: string;
    monday: string;
  }> {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [order] = await orders([parcel({ zone: CORRIDOR, date: friday })]);
    if (order === undefined) throw new Error('an order');
    const asked = await request(order, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change;
    const due = Number(
      (
        await rows<{ amount: string }>(
          `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
          [change.id],
        )
      )[0]?.amount ?? '0',
    );
    return { order, change, due, friday, monday };
  }
  /** The recipient's call that agrees to pay an amount for a day (the version of the facts it is about is the one in force). */
  async function agreesFor(order: string, day: string, due: number): Promise<TestResponse> {
    const version = (
      await rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id;
    return officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: version,
        outcome: 'reschedule',
        requested_date: day,
        agreement: { agreed_by: 'RECIPIENT', amount_due_minor: due },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
  }

  /** The current version of the facts of an order, which a call is about. */
  const versionOf = async (order: string): Promise<string> =>
    (
      await rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id ?? '';
  let receiverNumber = 7300;
  /** Kofi, a receiver the recipient named for this parcel (the recipient's own word, kept with the parcel). */
  async function namesKofi(order: string): Promise<string> {
    receiverNumber += 1;
    const named = await officer.client.post(
      `${API}/orders/${order}/contacts`,
      {
        purpose: 'DESIGNATED_RECEIVER',
        phone: `024555${String(receiverNumber)}`,
        name: 'Kofi Owusu',
        source: 'RECIPIENT',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(named.status, named.text).toBe(201);
    const [kofi] = await rows<{ id: string }>(
      `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER' and state = 'ACTIVE'`,
      [order],
    );
    return kofi?.id ?? '';
  }
  const stateOf = async (order: string): Promise<string | undefined> =>
    (
      await rows<{ state: string }>(
        `select state from recipient_confirmation where order_id = $1`,
        [order],
      )
    )[0]?.state;
  const agreementFacts = async (change: Change): Promise<{ state: string; agreed_by?: string }> =>
    (
      (await senior.client.get(`${API}/order-terms-changes/${change.id}`)).json() as {
        decision_facts: { recipient_agreement: { state: string; agreed_by?: string } };
      }
    ).decision_facts.recipient_agreement;

  // Break caught (the owner's decision 2 of 22 December 2026: a receiver may give a ROUTINE day as the recipient may, and `a financial consequence still needs the appropriate payer's agreement`): a receiver's day at a
  // higher price applied as the recipient's, or its word taken for the recipient's agreement to pay the rise, so that a dearer day is imposed on the recipient by someone else. Kofi cannot impose a charge on Ama.
  // AC-SLICE-002-46: clause: a price change is never applied by rule; AC-SLICE-002-47: a receiver agrees to a place and a day the rule accepts and to no amount.
  it('does not take a receiver’s day at a higher price: it is held for Ops, nothing moves, and the change still waits for the recipient’s own agreement', async () => {
    const { order, change, friday, monday } = await dearerDay();
    const kofi = await namesKofi(order);
    const asked = await officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: await versionOf(order),
        outcome: 'reschedule',
        requested_date: monday,
        agreement: { agreed_by: 'DESIGNATED_RECEIVER', receiver_contact_id: kofi },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(asked.status, asked.text).toBe(201);
    // The day would change the price, so it is not routine whoever gives it: nothing is moved and the parcel is held for Ops.
    expect(await promised(order)).toBe(friday);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    // What the receiver said agrees to no amount: the checker is refused, and is told it was a receiver's word and not the recipient's.
    const refused = await approve(change);
    expect(refused.status, refused.text).toBe(409);
    expect(details(refused).rule).toBe('recipient_agreement_required');
    expect(await agreementFacts(change)).toMatchObject({ state: 'SPOKEN_BY_RECEIVER' });
    expect(await promised(order)).toBe(friday);
  });

  // Break caught (Batch 14's repairs, C2, the day side; the owner's decision 2 asks for a route case of it): the follow-up for the day a change moves to taken for another day or another amount, or not taken at all (the dead end of
  // a parcel held for Ops), or applying the day it was recorded for (a follow-up moves nothing: the checker's approval does). The hold and the payer's amount stand exactly.
  it('takes an officer’s follow-up call for the day a change moves to, and only for exactly that day and that amount, on a parcel held for Ops', async () => {
    const { order, change, due, friday, monday } = await dearerDay();
    // The recipient asked for the Monday on a call and agreed to pay no amount: the day is not routine, and the parcel is held for Ops.
    const held = await officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: await versionOf(order),
        outcome: 'reschedule',
        requested_date: monday,
        agreement: { agreed_by: 'RECIPIENT' },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(held.status, held.text).toBe(201);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    const refused = await approve(change);
    expect(refused.status, refused.text).toBe(409);
    expect(details(refused).rule).toBe('recipient_agreement_required');
    // The record tells staff the one follow-up that is open: the day the change moves to, at the amount the change asks.
    const read = (await officer.client.get(`${API}/orders/${order}/confirmation`)).json() as {
      agreement_follow_up?: {
        terms_change_id: string;
        moves_day: boolean;
        service_date: string;
        amount_due: { amount_minor: number };
      };
    };
    expect(read.agreement_follow_up).toMatchObject({
      terms_change_id: change.id,
      moves_day: true,
      service_date: monday,
      amount_due: { amount_minor: due },
    });
    // Another amount or another day is still a call on a held parcel, refused as awaiting Ops, and writes nothing.
    for (const [day, amount] of [
      [monday, due + 100],
      [operatingAfter(monday, 1), due],
    ] as const) {
      const wrong = await agreesFor(order, day, amount);
      expect(wrong.status, wrong.text).toBe(409);
      expect(details(wrong).rule).toBe('awaits_ops');
    }
    // Exactly that day and that amount, said by the recipient: taken, and nothing moves by it (the hold, the promise and the request stand).
    const taken = await agreesFor(order, monday, due);
    expect(taken.status, taken.text).toBe(201);
    expect(await stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await promised(order)).toBe(friday);
    expect(await agreementFacts(change)).toMatchObject({ state: 'GIVEN', agreed_by: 'RECIPIENT' });
    // The checker's approval is what moves the day, once.
    const approved = await approve(change);
    expect(approved.status, approved.text).toBe(200);
    expect(await promised(order)).toBe(monday);
  });

  // Break caught (Batch 13, B2): the recipient's agreement to pay the same for ANOTHER day taken as the agreement to this day because the amount is alike.
  it('does not take an agreement to pay the same for another day as the agreement to this day', async () => {
    const { order, change, due, friday, monday } = await dearerDay();
    const wednesday = nextWeekday(monday, 3);
    expect((await agreesFor(order, wednesday, due)).status).toBe(201);
    const refused = await approve(change);
    expect(refused.status, refused.text).toBe(409);
    expect(details(refused).rule).toBe('recipient_agreement_required');
    expect(await promised(order)).toBe(friday);
  });

  // Break caught (Batch 13, B3): a split taken as the sender paying the rise or the recipient the whole price, so that the sender's consent is asked where its share does not move, the recipient's agreement is not asked
  // where the recipient's share does, or one payer is shown to owe the whole.
  // AC-SLICE-002-46: clause: with a fixed sender share the sender's amount stays and only the recipient who pays the rise agrees to it; neither owes the whole price.
  it('keeps the sender’s fixed share and asks only the recipient who pays the rise to agree, and neither owes the whole price', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [order] = await orders([
      parcel({ zone: CORRIDOR, date: friday, intent: 'SPLIT', splitSenderMinor: 3500 }),
    ]);
    if (order === undefined) throw new Error('an order');
    const asked = await request(order, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change & {
      readonly previous: {
        readonly payer_allocation: { sender_minor: number; recipient_minor: number };
      };
      readonly proposed: {
        readonly price: { amount_minor: number };
        readonly payer_allocation: { sender_minor: number; recipient_minor: number };
      };
    };
    const { previous, proposed } = change;
    // The sender's share is the fixed amount before and after; the recipient's rises by the premium, and neither share is the whole price.
    expect(previous.payer_allocation.sender_minor).toBe(3500);
    expect(proposed.payer_allocation.sender_minor).toBe(3500);
    expect(proposed.payer_allocation.recipient_minor).toBeGreaterThan(
      previous.payer_allocation.recipient_minor,
    );
    expect(proposed.payer_allocation.sender_minor + proposed.payer_allocation.recipient_minor).toBe(
      proposed.price.amount_minor,
    );
    expect(proposed.payer_allocation.recipient_minor).toBeLessThan(proposed.price.amount_minor);
    expect(proposed.payer_allocation.sender_minor).toBeLessThan(proposed.price.amount_minor);
    // Only the recipient's agreement is asked: the sender's consent is not, because its share does not move.
    const unagreed = await approve(change);
    expect(unagreed.status, unagreed.text).toBe(409);
    expect(details(unagreed).rule).toBe('recipient_agreement_required');
    expect((await agreesFor(order, monday, proposed.payer_allocation.recipient_minor)).status).toBe(
      201,
    );
    const approved = await approve(change);
    expect(approved.status, approved.text).toBe(200);
    const [written] = await rows<{
      resulting_allocation: { sender_minor: number; recipient_minor: number };
      vendor_consent: unknown;
    }>(`select resulting_allocation, vendor_consent from order_terms_change where id = $1`, [
      change.id,
    ]);
    expect(written?.resulting_allocation.sender_minor).toBe(3500);
    expect(written?.resulting_allocation.recipient_minor).toBe(
      proposed.payer_allocation.recipient_minor,
    );
    expect(written?.vendor_consent).toBeNull();
  });

  // Break caught (Batch 13, B3): the recipient asked to agree to a price the sender pays whole, or the sender's consent waived.
  // AC-SLICE-002-46: clause: where the sender pays the whole price only the sender's consent is asked, never the recipient's agreement, and the recipient owes nothing before or after.
  it('asks only the sender, who pays the whole price, for its consent, and never the recipient for an agreement', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [order] = await orders([
      parcel({ zone: CORRIDOR, date: friday, intent: 'SENDER_PAYS_FULL' }),
    ]);
    if (order === undefined) throw new Error('an order');
    const asked = await request(order, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change & {
      readonly proposed: { readonly payer_allocation: { recipient_minor: number } };
    };
    expect(change.proposed.payer_allocation.recipient_minor).toBe(0);
    const unconsented = await approve(change);
    expect(unconsented.status, unconsented.text).toBe(409);
    expect(details(unconsented).rule).toBe('vendor_consent_required');
    // No call of the recipient was made and none is asked for: the sender's consent alone approves it.
    const approved = await approve(change, {
      vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
    });
    expect(approved.status, approved.text).toBe(200);
    expect(
      await rows(`select 1 from recipient_agreement where order_id = $1`, [order]),
    ).toHaveLength(0);
  });

  // Break caught (Batch 13, B2): the decision sent again under its key made twice, or answered otherwise the second time.
  it('answers the replay of an approved decision once, with the same answer', async () => {
    const { order, change, due, monday } = await dearerDay();
    expect((await agreesFor(order, monday, due)).status).toBe(201);
    const key = randomUUID();
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const decide = () =>
      senior.client.post(
        `${API}/order-terms-changes/${change.id}/decision`,
        { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
        {
          origin: OPS,
          headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': key },
        },
      );
    const first = await decide();
    expect(first.status, first.text).toBe(200);
    const again = await decide();
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await promised(order)).toBe(monday);
    expect(
      await rows(`select 1 from order_terms_change where order_id = $1 and state = 'APPROVED'`, [
        order,
      ]),
    ).toHaveLength(1);
  });

  // Break caught: a sender's portion raised without its consent, a consent asked where the portion falls.
  it('asks the sender’s consent before its portion grows, and none where the day goes back to the batch day', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [dear, cheaper] = await orders([
      parcel({ zone: CORRIDOR, date: friday, intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: monday, premium: true }),
    ]);
    if (dear === undefined || cheaper === undefined) throw new Error('orders');
    const asked = await request(dear, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change;
    const unconsented = await approve(change);
    expect(unconsented.status, unconsented.text).toBe(409);
    expect(details(unconsented).rule).toBe('vendor_consent_required');
    const consented = await approve(change, {
      vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
    });
    expect(consented.status, consented.text).toBe(200);
    expect(await promised(dear)).toBe(monday);
    const back = await request(cheaper, nextWeekday(monday, 5));
    expect(back.status, back.text).toBe(201);
    const lower = back.json() as Change;
    expect(lower.proposed.price_delta.amount_minor).toBeLessThan(0);
    const approved = await approve(lower);
    expect(approved.status, approved.text).toBe(200);
  });
});

/**
 * Batch 11, finding 02 of the review of Batch 10: **a day that changes the price goes through the order's change of terms, and that is held at the API.** A premium day of a corridor and the move back to its batch day, asked
 * by an officer (`requestOrderTermsChange` with `committed_date`, a reason and the party that asked) and decided by a senior officer (`decideOrderTermsChange`): a rejection leaves the day and the price as they were, an
 * approval moves both once, an order read before another change is refused, a day with a place beside it is not one change, and a session without the key of a repricing asks nothing and decides nothing. (What an
 * approved day does to a draft and to a load's approval is `delivery-reschedule-release.db.test.ts`.)
 */
describe('a day asked of the change of terms, and what holds it', () => {
  interface Asked {
    readonly id: string;
    readonly state: string;
    readonly reviewed_terms: string;
    readonly new_committed_date: string | null;
    readonly resulting_allocation: unknown;
    readonly previous: { readonly price: { readonly amount_minor: number } };
    readonly proposed: {
      readonly price: { readonly amount_minor: number };
      readonly price_delta: { readonly amount_minor: number };
      readonly payer_allocation: unknown;
    };
  }
  // The days are worked out once the file has made its days (`days` is read in `beforeAll`, never when the tests are collected).
  let monday = '';
  /** The corridor's batch day after the premium monday: the day a premium parcel goes back to. */
  let batchDay = '';
  beforeAll(() => {
    monday = nextWeekday(nextWeekday(days.today, 5, 2), 1);
    batchDay = nextWeekday(monday, 5);
  });
  const note = 'The recipient asked for the batch day';
  const dayBody = (day: string, more: Record<string, unknown> = {}) => ({
    committed_date: day,
    change_reason_code: 'CUSTOMER_DEFERRED',
    requested_by_party: 'RECIPIENT',
    note,
    ...more,
  });
  const etagOfOrder = async (order: string): Promise<string> =>
    (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
  const asking = (
    actor: Actor,
    order: string,
    body: Record<string, unknown>,
    etag: string,
  ): Promise<TestResponse> =>
    actor.client.post(`${API}/orders/${order}/terms-change`, body, {
      origin: OPS,
      headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() },
    });
  const decision = async (
    actor: Actor,
    change: Pick<Asked, 'id' | 'reviewed_terms'>,
    body: Record<string, unknown>,
    key: string = randomUUID(),
  ): Promise<TestResponse> => {
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    return actor.client.post(`${API}/order-terms-changes/${change.id}/decision`, body, {
      origin: OPS,
      headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': key },
    });
  };
  const approveBody = (change: Pick<Asked, 'reviewed_terms'>) => ({
    decision: 'APPROVE',
    reviewed_terms: change.reviewed_terms,
  });
  const rejectBody = { decision: 'REJECT', note: 'The recipient keeps the day' };
  const outcome = (response: TestResponse): [number, string | undefined, string | undefined] => {
    const body = response.json() as {
      code?: string;
      details?: { rule?: string; violations?: { rule: string }[] };
    };
    return [response.status, body.code, body.details?.rule ?? body.details?.violations?.[0]?.rule];
  };
  /** What an order stands on: the day it is promised for, the rows of its promise, the price and the portions it carries and what the read says is in force. */
  const standingOf = async (order: string) => ({
    day: await promised(order),
    promises: (await rows(`select 1 from delivery_commitment where order_id = $1`, [order])).length,
    held: (
      await rows(
        `select payer_allocation, commercial_state, locked_price_minor, terms_changes from "order" where id = $1`,
        [order],
      )
    )[0],
    inForce: (
      (await officer.client.get(`${API}/orders/${order}`)).json() as { terms_in_force: unknown }
    ).terms_in_force,
    changes: (
      await rows(`select state from order_terms_change where order_id = $1 order by created_at`, [
        order,
      ])
    ).map((row) => (row as { state: string }).state),
  });
  /** A premium day of the corridor: the order is promised for a Monday and carries the corridor's off-day fee. */
  const premiumOrder = async (more: Record<string, unknown> = {}): Promise<string> => {
    const [order] = await orders([
      parcel({ zone: CORRIDOR, date: monday, premium: true, ...more }),
    ]);
    if (order === undefined) throw new Error('an order');
    return order;
  };

  // Break caught (Batch 11, finding 02): a day moved, or a price repriced, by a change the checker rejected; a rejection that leaves the change standing to be approved later.
  it('keeps the day and the price as they were when the checker rejects the move back to the batch day', async () => {
    const order = await premiumOrder();
    const before = await standingOf(order);
    const asked = await asking(officer, order, dayBody(batchDay), await etagOfOrder(order));
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Asked;
    expect(change).toMatchObject({ state: 'REQUESTED', new_committed_date: batchDay });
    // A credit: the batch day carries no off-day fee.
    expect(change.proposed.price_delta.amount_minor).toBeLessThan(0);
    // Nothing moves while it waits.
    const waiting = await standingOf(order);
    expect(waiting.day).toBe(before.day);
    expect(waiting.held).toEqual(before.held);
    expect(waiting.inForce).toEqual(before.inForce);

    const rejected = await decision(senior, change, rejectBody);
    expect(rejected.status, rejected.text).toBe(200);
    expect(rejected.json()).toMatchObject({
      id: change.id,
      state: 'REJECTED',
      resulting_allocation: null,
    });
    const after = await standingOf(order);
    expect(after.day).toBe(monday);
    expect(after.promises).toBe(1);
    expect(after.held).toEqual(before.held);
    expect(after.inForce).toEqual(before.inForce);
    expect(after.changes).toEqual(['REJECTED']);
    // It is decided: nobody approves it afterwards.
    expect(outcome(await decision(senior, change, approveBody(change)))).toEqual([
      409,
      'STATE_CONFLICT',
      'already_decided',
    ]);
    expect((await standingOf(order)).day).toBe(monday);
  });

  // Break caught (Batch 11, finding 02): an approval that writes the day without the price (or the price without the day), twice, or a retry of the decision that decides again.
  it('moves the day and the price once when the checker approves, and a retry of that decision writes nothing more', async () => {
    const order = await premiumOrder();
    const before = await standingOf(order);
    const asked = await asking(officer, order, dayBody(batchDay), await etagOfOrder(order));
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Asked;
    const delta = change.proposed.price_delta.amount_minor;
    expect(delta).toBeLessThan(0);

    const key = randomUUID();
    const first = await decision(senior, change, approveBody(change), key);
    expect(first.status, first.text).toBe(200);
    expect(first.json()).toMatchObject({
      id: change.id,
      state: 'APPROVED',
      new_committed_date: batchDay,
    });
    const after = await standingOf(order);
    // The day: one more row of the promise, the batch day, and the original kept.
    expect(after.day).toBe(batchDay);
    expect(after.promises).toBe(2);
    // The price: the proposal's, once (one more approved change, one debit or credit beside the frozen price).
    const inForce = after.inForce as {
      price: { amount_minor: number };
      changes: number;
      adjustments: { kind: string; sequence: number; price_delta: { amount_minor: number } }[];
    };
    expect(inForce.price.amount_minor).toBe(change.proposed.price.amount_minor);
    expect(inForce.price.amount_minor - change.previous.price.amount_minor).toBe(delta);
    expect(inForce.changes).toBe(1);
    expect(inForce.adjustments).toMatchObject([
      { kind: 'REPRICE', sequence: 1, price_delta: { amount_minor: delta } },
    ]);
    expect(after.held).toMatchObject({
      terms_changes: 1,
      payer_allocation: change.proposed.payer_allocation,
    });
    expect(after.held).not.toEqual(before.held);
    const written = async () => ({
      promises: (await standingOf(order)).promises,
      notices: (
        await rows(`select 1 from outbox where payload ->> 'terms_change' = $1`, [change.id])
      ).length,
      approvals: (
        await rows(
          `select 1 from audit_event where event_code = 'pricing.reprice.approved' and object_id = $1`,
          [order],
        )
      ).length,
    });
    const once = await written();
    expect(once).toEqual({ promises: 2, notices: 1, approvals: 1 });

    // A lost answer: the same decision again under its key is the same answer, and writes nothing.
    const again = await decision(senior, change, approveBody(change), key);
    expect(again.status, again.text).toBe(200);
    expect((again.json() as Asked).id).toBe(change.id);
    expect(await written()).toEqual(once);
    expect((await standingOf(order)).inForce).toEqual(after.inForce);
    // Another decision of the decided change is refused.
    expect(outcome(await decision(senior, change, approveBody(change)))).toEqual([
      409,
      'STATE_CONFLICT',
      'already_decided',
    ]);
    expect(await written()).toEqual(once);
  });

  // Break caught (Batch 11, finding 02): a day asked on the version of the order an officer read before another change was made to it.
  it('refuses a day asked on a version of the order that is no longer the current one, and writes nothing', async () => {
    const order = await premiumOrder();
    const read = await etagOfOrder(order);
    // Another change of the order meanwhile (the surname corrected) makes the version read an old one.
    const corrected = await officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'The surname was wrong', recipient: { name: 'Ama Mensah-Boateng' } },
      { origin: OPS, headers: { 'If-Match': read, 'Idempotency-Key': randomUUID() } },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const before = await standingOf(order);
    const stale = await asking(officer, order, dayBody(batchDay), read);
    expect(outcome(stale)).toEqual([409, 'STATE_CONFLICT', 'stale']);
    expect(await standingOf(order)).toEqual(before);
    expect(before.changes).toEqual([]);
    // On the version it is now, the same day is asked.
    const fresh = await asking(officer, order, dayBody(batchDay), await etagOfOrder(order));
    expect(fresh.status, fresh.text).toBe(201);
  });

  // Break caught (Batch 11, finding 02): a day and a place asked as one change, the place riding in with the day (or the day with the place).
  it('refuses a day asked with a place beside it: one change at a time', async () => {
    const order = await premiumOrder();
    const before = await standingOf(order);
    const both = await asking(
      officer,
      order,
      dayBody(batchDay, { location: { address: '5 Adenta Road, behind the church' } }),
      await etagOfOrder(order),
    );
    expect(outcome(both)).toEqual([400, 'VALIDATION_FAILED', 'one_change_at_a_time']);
    expect(await standingOf(order)).toEqual(before);
    expect(before.changes).toEqual([]);
  });

  // Break caught (Batch 11, finding 02): the maker's key of a repricing not asked for a day (the day asked under the base key alone), or its refusal worded as another.
  it('refuses a maker that does not hold the key of a repricing, and changes nothing', async () => {
    const withoutKey = await routes.actor(await bundleWithout('pricing.reprice.request'), HUB_A);
    const order = await premiumOrder();
    const before = await standingOf(order);
    const refused = await asking(withoutKey, order, dayBody(batchDay), await etagOfOrder(order));
    expect(outcome(refused)).toEqual([403, 'PERMISSION_DENIED', undefined]);
    expect(await standingOf(order)).toEqual(before);
    expect(before.changes).toEqual([]);
  });

  // Break caught (Batch 11, finding 02): the checker's key of a repricing not asked on the decision of a day (an officer, who holds the maker's key alone, approving or rejecting), or its refusal worded as another.
  it('refuses a checker that does not hold the key of a repricing, whether it approves or rejects, and changes nothing', async () => {
    const order = await premiumOrder();
    const before = await standingOf(order);
    const asked = await asking(officer, order, dayBody(batchDay), await etagOfOrder(order));
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Asked;
    const denied = [403, 'PERMISSION_DENIED', undefined];
    // An officer holds neither key of the checker.
    expect(outcome(await decision(officer, change, approveBody(change)))).toEqual(denied);
    expect(outcome(await decision(officer, change, rejectBody))).toEqual(denied);
    // A senior officer who holds the checker's key of a change of the place and not of a repricing is refused by the key of the kind.
    const noReprice = await routes.actor(
      await bundleWithout('pricing.reprice.approve', BUNDLE_IDS.seniorOps),
      HUB_A,
    );
    expect(outcome(await decision(noReprice, change, approveBody(change)))).toEqual(denied);
    expect(outcome(await decision(noReprice, change, rejectBody))).toEqual(denied);
    const after = await standingOf(order);
    expect(after.day).toBe(monday);
    expect(after.changes).toEqual(['REQUESTED']);
    expect(after.held).toEqual(before.held);
  });
});

/** A fixture bundle: the grants of a seeded bundle (Operations Staff's unless another is named) but one. */
async function bundleWithout(key: string, base: string = BUNDLE_IDS.opsStaff): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into role_bundle (id, name, audience, privileged)
     select $1::uuid, 'Without ' || $3::text || ' ' || $1::text, audience, privileged from role_bundle where id = $2`,
    [id, base, key],
  );
  const copied = await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2 and permission_key <> $3`,
    [id, base, key],
  );
  expect(copied.rowCount).toBeGreaterThan(0);
  return id;
}
