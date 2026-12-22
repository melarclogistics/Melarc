import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  addDays,
  setRescheduleWindow,
  weekdayOf,
  windowProbes,
} from './support/commitment-fixtures.js';
import { moveTheCorridorsFlatFeeToSunday } from './support/corridor-days.js';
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

const [HOME_ZONE, OTHER_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (HOME_ZONE === undefined || OTHER_ZONE === undefined || CORRIDOR === undefined) {
  throw new Error('The seed has two Accra zones and a Kasoa corridor zone');
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  for (const [alias, zone] of [
    ['office tower', HOME_ZONE],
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
    // The same conversation settled it (Batch 14's repairs, B; `consent-same-conversation.db.test.ts` holds the matrix): the request is applied and not declined, the call confirms the parcel, and no second call is owed.
    expect((await requestsOf(order)).map((request) => request.decision)).toEqual([
      'APPLIED_BY_CHANGE',
    ]);
    expect((await record(order)).state).toBe('CONFIRMED');
    expect(await attemptsOf(order)).toBe(1);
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

/**
 * Batch 14, item 06: **the checker is given the facts of the decision together.** The detail read of a change that waits for a decision carries the original promise, the last day a new day can be agreed, the draft
 * that holds the parcel and what the approval would find of the recipient's agreement now, for the change's own order and under the keys that read the change. Each case is the real route over a real PostgreSQL.
 */
describe('the facts of the decision, beside the change', () => {
  interface Facts {
    readonly original_promise: string | null;
    readonly last_new_day: string | null;
    readonly draft: { code: string; service_date: string; state: string } | null;
    readonly recipient_agreement: {
      state: string;
      agreed_by?: string;
      amount_due?: { amount_minor: number };
      service_date?: string;
    };
  }
  /** A change asked by the officer and not yet decided, and the detail read of it as the checker has it. */
  async function waiting(order: string, address: string) {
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
    const { id } = asked.json() as { id: string };
    return {
      id,
      read: async () => {
        const shown = await senior.client.get(`${API}/order-terms-changes/${id}`);
        expect(shown.status, shown.text).toBe(200);
        return shown.json() as { state: string; decision_facts?: Facts };
      },
    };
  }

  // Break caught (Batch 14, 06): the checker told to look elsewhere for the first promise, the last day a new day can be agreed, the draft and the recipient's agreement.
  it('gives the first promise, the last day for a new day, the draft and a missing agreement beside a dearer place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const [first] = await rows<{ day: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as day from delivery_commitment where order_id = $1 and sequence = 1`,
      [order],
    );
    const [run] = await rows<{ code: string; day: string }>(
      `select code, to_char(service_date, 'YYYY-MM-DD') as day from delivery_run where id = $1`,
      [ready.run.id],
    );
    // A call asked for the place and agreed to no amount, so the change is behind a call and the agreement is missing.
    expect((await call(ready.rider, order, toKasoa())).status).toBe(201);
    const change = await waiting(order, KASOA_PLACE);
    const told = await change.read();
    expect(told.state).toBe('REQUESTED');
    expect(told.decision_facts).toEqual({
      original_promise: first?.day,
      last_new_day: addDays(first?.day ?? '', 14),
      draft: { code: run?.code, service_date: run?.day, state: 'DRAFT' },
      recipient_agreement: { state: 'MISSING' },
    });
    // The last day is the one the judgement of a new day holds to: an operating day at or inside it is eligible, the first operating day after it is "beyond the window", and a Sunday keeps its own refusal. The probes
    // are the operating days around the limit, whatever weekday it falls on (`windowProbes`: with the limit on a Saturday the day after it is a Sunday).
    const last = told.decision_facts?.last_new_day ?? '';
    expect(last).not.toBe('');
    const { within, beyond } = windowProbes(last);
    const judged = async (day: string): Promise<string | null> =>
      (
        await rows<{ verdict: string | null }>(
          `select melarc.reschedule_judgement($1, $2::date) as verdict`,
          [order, day],
        )
      )[0]?.verdict ?? null;
    expect(await judged(within), 'an operating day inside the window').toBeNull();
    expect(await judged(beyond), 'the first operating day after it').toBe('beyond_window');
    let sunday = addDays(last, 1);
    while (weekdayOf(sunday) !== 7) sunday = addDays(sunday, 1);
    expect(await judged(sunday), 'a Sunday keeps its own refusal').toBe('not_an_operating_day');
  });

  // The probes of the window do not depend on the weekday of the limit: written down for days of the calendar, so that the case above cannot pass on one weekday and fail on another.
  it.each([
    ['a Friday', '2026-12-25', '2026-12-25', '2026-12-26'],
    ['a Saturday', '2026-12-26', '2026-12-26', '2026-12-28'],
    ['a Sunday', '2026-12-27', '2026-12-26', '2026-12-28'],
    ['a Monday', '2026-12-28', '2026-12-28', '2026-12-29'],
  ])(
    'probes the window with operating days when the limit falls on %s',
    (_weekday, limit, within, beyond) => {
      expect(windowProbes(limit)).toEqual({ within, beyond });
      expect(weekdayOf(windowProbes(limit).within)).not.toBe(7);
      expect(weekdayOf(windowProbes(limit).beyond)).not.toBe(7);
    },
  );

  // Break caught (the owner's decision 1 of 22 December 2026): a dearer place no call asked for told as one for which the approval asks nothing (Batch 14, 06 told it NOT_ASKED, which is withdrawn), when the approval asks for the
  // recipient's agreement whatever the change is behind: the checker is told it is missing.
  it('tells a dearer place that no call is behind as one whose agreement is missing, for the approval asks for it', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const told = await (await waiting(order, KASOA_PLACE)).read();
    expect(told.decision_facts?.recipient_agreement).toEqual({ state: 'MISSING' });
  });

  // Break caught (Batch 14, 06): the recipient's agreement told as given when only a receiver spoke, or told without what was agreed; the place declined told as missing.
  it('tells the agreement as the approval would find it: given by the recipient, with what was agreed', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const day = (await standing(order))?.day;
    const change = await waiting(order, KASOA_PLACE);
    expect((await change.read()).decision_facts?.recipient_agreement).toEqual({
      state: 'GIVEN',
      agreed_by: 'RECIPIENT',
      amount_due: { amount_minor: due, currency: 'GHS' },
      service_date: day,
    });
  });

  // A row an earlier build stored as a receiver's, built by hand because no route makes one now: told as a receiver's, with its amount, and never as given (the approval refuses it).
  it('tells a receiver’s stored word as a receiver’s, never as given', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    const agreed = await call(
      ready.rider,
      order,
      toKasoa({ amount_due_minor: due, receiver: { name: 'Kofi', phone: '024 555 0617' } }),
    );
    expect(agreed.status, agreed.text).toBe(201);
    await routes.admin.query(
      `update recipient_agreement set agreed_by = 'DESIGNATED_RECEIVER' where order_id = $1`,
      [order],
    );
    const change = await waiting(order, KASOA_PLACE);
    expect((await change.read()).decision_facts?.recipient_agreement).toMatchObject({
      state: 'SPOKEN_BY_RECEIVER',
      agreed_by: 'DESIGNATED_RECEIVER',
      amount_due: { amount_minor: due },
    });
  });

  it('tells a place Ops declined as declined, and a change that raises nothing as needing no agreement', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    const [request] = (list.json() as { items: { id: string }[] }).items;
    const declined = await officer.client.put(
      `${API}/orders/${order}/delivery-location-change`,
      { request_id: request?.id, decision: 'DECLINE', note: 'Not today' },
      {
        origin: OPS,
        headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(declined.status, declined.text).toBe(200);
    expect(
      (await (await waiting(order, KASOA_PLACE)).read()).decision_facts?.recipient_agreement.state,
    ).toBe('DECLINED');
    // Another place of the same zone and price: the recipient's share does not rise, so no agreement is needed.
    const same = await oneRun();
    const [flat] = same.orders as [string];
    expect(
      (await (await waiting(flat, 'Harbour Depot, gate two')).read()).decision_facts
        ?.recipient_agreement,
    ).toEqual({ state: 'NOT_NEEDED' });
  });

  // Facts are told for a change that waits for its decision and for nothing else: the decided change and the lists carry none.
  it('tells no facts of a change once it is decided, and none in a list', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await priceOfKasoa(order);
    expect((await call(ready.rider, order, toKasoa({ amount_due_minor: due }))).status).toBe(201);
    const change = await waiting(order, KASOA_PLACE);
    expect((await change.read()).decision_facts).toBeDefined();
    const listed = await senior.client.get(`${API}/order-terms-changes?state=REQUESTED`);
    expect(listed.status, listed.text).toBe(200);
    for (const item of (listed.json() as { items: object[] }).items) {
      expect(item).not.toHaveProperty('decision_facts');
    }
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const decided = await senior.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      {
        decision: 'APPROVE',
        reviewed_terms: (shown.json() as { reviewed_terms: string }).reviewed_terms,
      },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
    expect(decided.json()).not.toHaveProperty('decision_facts');
    expect((await change.read()).state).toBe('APPROVED');
    expect((await change.read()).decision_facts).toBeUndefined();
  });
});
