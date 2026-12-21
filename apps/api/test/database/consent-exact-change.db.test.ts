import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { dayEndsAt2359, loadArrangements, type Ready } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 14, item 01 of the close-out repairs: **the recipient's money is the recipient's own word, to the exact change.** The checker's approval of a change that raises the recipient's own share asks the
 * database whether the recipient agreed to pay it (`melarc.change_consent_blocker`). Each case is the real call and the real decision route over a real PostgreSQL, with the sessions of this file alone (the limiter
 * counts a session's requests, and `place-agreement.db.test.ts` has used up the budget of its own).
 *
 * What is reproduced through a route and what is a deliberately constructed record is said at each case: the writer now refuses a receiver's amount, so the row an earlier build stored is built by hand.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const [HOME_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (HOME_ZONE === undefined || CORRIDOR === undefined) {
  throw new Error('The seed has an Accra zone and a Kasoa corridor zone');
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  for (const [alias, zone] of [
    ['office tower', HOME_ZONE],
    ['kasoa junction', CORRIDOR],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

interface Record_ {
  readonly state: string;
  readonly contact_version: string;
}
const record = async (order: string): Promise<Record_> => {
  const response = await officer.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
};
const call = async (
  caller: Pick<Actor, 'client'>,
  order: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: (await record(order)).contact_version, ...body },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );
const attemptsOf = async (order: string): Promise<number> =>
  (await rows(`select 1 from recipient_contact_attempt where order_id = $1`, [order])).length;
const requestsOf = (order: string) =>
  rows<{ decision: string | null }>(
    `select decision from location_change_request where order_id = $1 order by recorded_at`,
    [order],
  );
const oneRun = (): Promise<Ready> => releasedRun([parcel()]);
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

const KASOA_PLACE = 'Kasoa Junction, filling station';
/** The recipient agreed to the corridor place (workable on the route), with whatever more the case says. */
const toKasoa = (more: Record<string, unknown> = {}) => ({
  outcome: 'address_correction',
  corrected_address: { address: KASOA_PLACE },
  agreement: { agreed_by: 'RECIPIENT', route_workable: true, ...more },
});

/** A change of the order's place asked by an officer and decided by a senior officer, answering the decision. */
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
  return { requested, decided, shown };
};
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
  return Number(
    (
      await rows<{ amount: string }>(
        `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
        [priced.requested.id],
      )
    )[0]?.amount,
  );
}
/** What the order holds of money, promise and place, and the stops of it still on a draft: a refusal must leave all of it as it was. */
async function standing(order: string) {
  const [row] = await rows<{
    recipient: string;
    sender: string;
    day: string;
    address: string;
    on_draft: string;
  }>(
    `select o.payer_allocation ->> 'recipient_minor' as recipient, o.payer_allocation ->> 'sender_minor' as sender,
            to_char(c.committed_date, 'YYYY-MM-DD') as day, o.recipient -> 'location' ->> 'address' as address,
            (select count(*) from delivery_stop s where s.order_id = o.id and s.released_at is null)::text as on_draft
       from "order" o join delivery_commitment c on c.order_id = o.id and c.superseded_at is null where o.id = $1`,
    [order],
  );
  return row;
}
let receiverNumber = 6100;
/** Kofi, a receiver the recipient named for this parcel: a designated receiver is the recipient's own word, kept with the parcel. */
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

describe('the recipient agrees to pay more: whose word, which day, which place', () => {
  // Break caught (Batch 14, 01): a receiver's word about money. The call writer kept `amount_due_minor` from a designated receiver as the agreement to pay it. Reproduced through the call API: 201, the row stored.
  // AC-SLICE-002-47: clause: the financial approval rules are unchanged: a designated receiver directs a place and agrees to no amount, and nothing it said is stored as the recipient's agreement to pay.
  it('refuses an amount from a designated receiver, and stores nothing of that call', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    const kofi = await namesKofi(order);
    const before = await standing(order);
    const attempts = await attemptsOf(order);
    const tried = await call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: KASOA_PLACE },
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
        route_workable: true,
        amount_due_minor: due,
      },
    });
    expect(tried.status, tried.text).toBe(400);
    expect(
      (tried.json() as { details?: { violations?: { rule: string }[] } }).details?.violations?.[0]
        ?.rule,
    ).toBe('receiver_agrees_to_place_only');
    expect(await attemptsOf(order)).toBe(attempts);
    expect(
      await rows(`select 1 from recipient_agreement where order_id = $1`, [order]),
    ).toHaveLength(0);
    expect(await requestsOf(order)).toHaveLength(0);
    expect(await standing(order)).toEqual(before);
    // The same receiver still directs the place, and the call that says so is recorded as the receiver's, with no amount.
    const directs = await call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: KASOA_PLACE },
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
        route_workable: true,
      },
    });
    expect(directs.status, directs.text).toBe(201);
    expect(
      await rows(
        `select 1 from recipient_agreement where order_id = $1 and agreed_by = 'DESIGNATED_RECEIVER' and recipient_amount_minor is null`,
        [order],
      ),
    ).toHaveLength(1);
    // A receiver's place that costs the recipient more is never approved on the receiver's word: the recipient is to agree to the amount herself.
    refusedForWantOfAgreement((await terms(order, KASOA_PLACE, 'APPROVE')).decided);
    expect(await standing(order)).toEqual(before);
  });

  // Break caught (Batch 14, 01; a DELIBERATELY CONSTRUCTED historical record, because the writer now refuses a receiver's amount and no route makes one): a row an earlier build stored as the receiver's word with the amount that was
  // told, which the decision must still refuse, whatever its amount, and which must leave the price, the promise and the draft as they were.
  it('does not take a receiver’s stored word as the recipient’s agreement to pay, whatever the amount stored with it', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    const agreed = await call(
      ready.rider,
      order,
      toKasoa({ amount_due_minor: due, receiver: { name: 'Kofi', phone: '024 555 0616' } }),
    );
    expect(agreed.status, agreed.text).toBe(201);
    // The earlier build kept the speaker as the form said it: the same row, spoken by the receiver.
    await routes.admin.query(
      `update recipient_agreement set agreed_by = 'DESIGNATED_RECEIVER' where order_id = $1`,
      [order],
    );
    const before = await standing(order);
    refusedForWantOfAgreement((await terms(order, KASOA_PLACE, 'APPROVE')).decided);
    expect(await standing(order)).toEqual(before);
    expect(before?.on_draft).toBe('1');
    expect(
      await rows(`select 1 from order_terms_change where order_id = $1 and state = 'APPROVED'`, [
        order,
      ]),
    ).toHaveLength(0);
  });

  // Break caught (Batch 14, 01): an agreement for another day taken as the agreement to a change of place that names no day. The call asked for the place on a day beyond the window (so nothing moved and the day waits for
  // Ops); the decision of the place alone, on the day in force, took it. Reproduced through the routes.
  it('does not take an agreement for another day as the agreement to a change of place that moves no day', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    const original = (await standing(order))?.day ?? '';
    const beyond = operatingAfter(original, 20);
    const asked = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_date: beyond,
      corrected_address: { address: KASOA_PLACE },
      agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: due },
    });
    expect(asked.status, asked.text).toBe(201);
    const before = await standing(order);
    expect(before?.day).toBe(original);
    refusedForWantOfAgreement((await terms(order, KASOA_PLACE, 'APPROVE')).decided);
    expect(await standing(order)).toEqual(before);
  });

  // Break caught (Batch 14, 01): a place typed another way (capitals, a doubled space) was "no place a call asked for", so the consent that call gives was not asked at all and a dearer place was approved with nothing agreed.
  it('treats the place typed another way as the place the call asked for', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await call(ready.rider, order, toKasoa())).status).toBe(201);
    const before = await standing(order);
    refusedForWantOfAgreement(
      (await terms(order, 'KASOA JUNCTION,  FILLING STATION', 'APPROVE')).decided,
    );
    expect(await standing(order)).toEqual(before);
  });

  // The agreement the recipient gave, to the exact change, is taken once: the same words said another way are the same place, the change is applied once, a later command on the decided request is told it is decided, and
  // the decision sent again under its own key, with its own words and the ETag it was sent on, is the same answer and no second change.
  it('takes the recipient’s own agreement for this place once, and answers the decided request as decided', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    // The change is asked for the place as the officer typed it, which is the place the recipient agreed to.
    const read = await officer.client.get(`${API}/orders/${order}`);
    const asked = await officer.client.post(
      `${API}/orders/${order}/terms-change`,
      { location: { address: 'kasoa junction, filling station' }, note: 'As the recipient said' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as { id: string; reviewed_terms: string };
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const key = randomUUID();
    const decide = (etag: string, withKey: string): Promise<TestResponse> =>
      senior.client.post(
        `${API}/order-terms-changes/${change.id}/decision`,
        { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
        { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': withKey } },
      );
    const first = await decide(shown.header('etag') ?? '', key);
    expect(first.status, first.text).toBe(200);
    expect((await standing(order))?.recipient).toBe(String(due));
    // The replay: the key, the words and the ETag it was first sent on. The same answer, and nothing more written.
    const again = await decide(shown.header('etag') ?? '', key);
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual(first.json());
    // A new command on a request already decided, read as it now stands: the request is decided, and nothing is written.
    const current = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const later = await decide(current.header('etag') ?? '', randomUUID());
    expect(later.status, later.text).toBe(409);
    expect((later.json() as { details?: { rule?: string } }).details?.rule).toBe('already_decided');
    expect(
      await rows(`select 1 from order_terms_change where order_id = $1 and state = 'APPROVED'`, [
        order,
      ]),
    ).toHaveLength(1);
    expect((await standing(order))?.recipient).toBe(String(due));
  });

  // Break caught (Batch 14, 01): the two consents of a change that raises both shares are asked on their own, and neither stands for the other. FUNCTION-LEVEL, with the arguments a decision would pass: no intent of the
  // order's makes both shares rise by one rule today, so no route reaches it.
  it('asks the sender’s consent and the recipient’s agreement on their own when both shares rise', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const blocker = async (
      recipientAfter: number,
      consent: Record<string, unknown> | null,
    ): Promise<string | null> =>
      (
        await rows<{ b: string | null }>(
          `select melarc.change_consent_blocker($1, null, $2::jsonb, 3500, 6000, 3500, $3, $4::jsonb) as b`,
          [
            order,
            JSON.stringify({ address: KASOA_PLACE }),
            recipientAfter,
            consent === null ? null : JSON.stringify(consent),
          ],
        )
      )[0]?.b ?? null;
    const consent = { channel: 'PHONE', given_by: 'The shop owner' };
    // The recipient agreed and the sender did not: the sender's consent is still owed.
    expect(await blocker(due, null)).toBe('vendor_consent_required');
    // The sender consented and the recipient agreed to another amount: the recipient's agreement is still owed.
    expect(await blocker(due + 100, consent)).toBe('recipient_agreement_required');
    // Both, each for what it is about.
    expect(await blocker(due, consent)).toBeNull();
  });
});
