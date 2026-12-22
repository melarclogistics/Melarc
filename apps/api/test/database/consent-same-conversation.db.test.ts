import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  HARBOUR_PLACE,
  KASOA_PLACE,
  startConsentWorld,
  type ConsentWorld,
  type consentKit,
} from './support/consent-routes.js';
import { API } from './support/staff-routes.js';

/**
 * SLICE-002, Batch 14's repairs, part B: **the same conversation counts throughout.** A recipient who agreed on one call to a place, a day and an amount is not called again because an officer typed the place with other
 * capitals or other spaces, or added a landmark to it. The approval of the change (`melarc.change_consent_blocker`) and the settlement it makes of the request, the agreement and the confirmation
 * (`melarc.settle_agreed_change`, through `melarc.reconcile_recipient_confirmation`) must tell two addresses apart the same way (`melarc.place_key`), and never by approximation: other words or other punctuation are
 * another place, and so is another landmark. What each person typed is kept as typed.
 *
 * Each case is the real call, the real decision of the terms and the real read of the record over a real PostgreSQL, with sessions of its own for each case.
 */
let world: ConsentWorld;
let kit: ReturnType<typeof consentKit>;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

beforeEach(async () => {
  kit = await world.freshKit();
});

afterAll(async () => {
  await world.stop();
});

const oneRun = () => world.releasedRun([world.parcel()]);

interface Placed {
  readonly address: string;
  readonly landmark?: string;
}

/** The recipient agreed on a call (the rider's) to this dearer place at this amount; an officer then asks for the place as given, and the senior officer approves it. */
async function agreedThenApproved(asked: Placed, calledAs: Placed = { address: KASOA_PLACE }) {
  const ready = await oneRun();
  const [order] = ready.orders as [string];
  const due = await kit.priceOfKasoa(order);
  const called = await kit.call(ready.rider, order, {
    outcome: 'address_correction',
    corrected_address: calledAs,
    agreement: { agreed_by: 'RECIPIENT', route_workable: true, amount_due_minor: due },
  });
  expect(called.status, called.text).toBe(201);
  const change = await kit.asks(order, asked);
  const approved = await kit.decides(change, 'APPROVE');
  return { order, due, change, approved };
}

/** One conversation settled it: the request is applied, the agreement is consumed by the new facts once, the record is confirmed on that call, and nobody is owed another. */
async function expectSettledOnce(order: string, due: number): Promise<void> {
  expect((await kit.standing(order))?.recipient, 'what the recipient pays').toBe(String(due));
  expect(
    (await kit.requestsOf(order)).map((request) => request.decision),
    'the request',
  ).toEqual(['APPLIED_BY_CHANGE']);
  const agreements = await kit.agreementsOf(order);
  expect(agreements, 'the agreement is consumed by the newest facts, once').toHaveLength(1);
  expect(agreements[0]?.applied).toBe(agreements[0]?.newest);
  const read = await kit.record(order);
  expect(read.state, 'the confirmation').toBe('CONFIRMED');
  expect(read.delivery_day, 'the rider’s call stands').toMatchObject({
    call_required: false,
    confirmed_by_rider: true,
  });
  expect(await kit.attemptsOf(order), 'the calls made').toBe(1);
  expect(await kit.fulfilmentOf(order), 'the order').toBe('READY_FOR_DISPATCH');
}

describe('a dearer place the recipient agreed to is settled by that call, however it was typed', () => {
  // Break caught (Batch 14's repairs, B): the approval took the place typed in lower case as the place the call agreed to, and the price was applied, but the settlement compared the two texts exactly: it closed the
  // request as DECLINED ("another place was applied instead"), found no agreement and sent the parcel back to be called. Reproduced through the routes.
  // AC-SLICE-002-05: clause: where the exact place, day and receiver agreed on the call are eligible and accepted, that call confirms the parcel and no second call is asked, recorded or queued.
  it.each([
    ['lower case', 'kasoa junction, filling station'],
    ['capitals', 'KASOA JUNCTION, FILLING STATION'],
    ['doubled spaces', 'Kasoa  Junction,   filling   station'],
    ['spaces around it', '  Kasoa Junction, filling station  '],
  ])('confirms the parcel on the one call when the place is typed in %s', async (_how, typed) => {
    const { order, due, approved } = await agreedThenApproved({ address: typed });
    expect(approved.status, approved.text).toBe(200);
    await expectSettledOnce(order, due);
  });

  // The text each person typed is kept as typed: the request keeps the recipient's words, the change the officer's.
  it('keeps what each person typed', async () => {
    const { order, change, approved } = await agreedThenApproved({
      address: 'kasoa junction, filling station',
    });
    expect(approved.status, approved.text).toBe(200);
    const [request] = await kit.rows<{ place: string }>(
      `select requested_location ->> 'address' as place from location_change_request where order_id = $1`,
      [order],
    );
    expect(request?.place).toBe(KASOA_PLACE);
    const [stored] = await kit.rows<{ place: string }>(
      `select proposed_location ->> 'address' as place from order_terms_change where id = $1`,
      [change.id],
    );
    expect(stored?.place).toBe('kasoa junction, filling station');
  });

  // Replay and a fresh command on the decided change, with the facts of one conversation: one adjustment, one set of messages, and the same state.
  it('answers the decision sent again as the first was, and a fresh command on the decided change as decided, writing nothing more', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const change = await kit.asks(order, { address: 'kasoa junction, filling station' });
    const key = randomUUID();
    const shown = await kit.senior.client.get(`${API}/order-terms-changes/${change.id}`);
    const etag = shown.header('etag') ?? '';
    const first = await kit.decides(change, 'APPROVE', { key, etag });
    expect(first.status, first.text).toBe(200);
    const envelopes = async (): Promise<number> =>
      Number(
        (
          await kit.rows<{ n: string }>(
            `select count(*)::text as n from outbox where payload ->> 'terms_change' = $1`,
            [change.id],
          )
        )[0]?.n ?? 0,
      );
    const written = await envelopes();
    expect(written).toBeGreaterThan(0);
    const same = await kit.decides(change, 'APPROVE', { key, etag });
    expect(same.status, same.text).toBe(200);
    expect(same.json()).toEqual(first.json());
    const fresh = await kit.decides(change, 'APPROVE');
    kit.refusedFor(fresh, 'already_decided');
    expect(await envelopes(), 'the messages written').toBe(written);
    expect(
      await kit.rows(
        `select 1 from order_terms_change where order_id = $1 and state = 'APPROVED'`,
        [order],
      ),
      'the adjustments',
    ).toHaveLength(1);
    await expectSettledOnce(order, due);
  });

  // A landmark that only clarifies the address (the recipient agreed to the address and named none) is the same place.
  it('takes a landmark added to the agreed address as the same place', async () => {
    const { order, due, approved } = await agreedThenApproved({
      address: KASOA_PLACE,
      landmark: 'Opposite the pharmacy',
    });
    expect(approved.status, approved.text).toBe(200);
    await expectSettledOnce(order, due);
  });

  // Another landmark than the one the recipient gave is another pin: nothing agreed stands for it, so the parcel is called about the place now in force.
  it('does not take another landmark than the agreed one as the same place: the request is closed and the parcel is called again', async () => {
    const { order, due, approved } = await agreedThenApproved(
      { address: KASOA_PLACE, landmark: 'Behind the market' },
      { address: KASOA_PLACE, landmark: 'Opposite the pharmacy' },
    );
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.standing(order))?.recipient).toBe(String(due));
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual(['DECLINED']);
    expect((await kit.record(order)).state).toBe('AWAITING_ATTEMPT');
    expect(await kit.fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await kit.attemptsOf(order)).toBe(1);
  });
});

describe('another text is another place', () => {
  // Never an approximation: a comma is a different text, and the recipient agreed to the first. The change is refused, nothing moves, and the call is owed as it was.
  it('does not take other punctuation as the agreed place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const before = await kit.standing(order);
    const change = await kit.asks(order, { address: 'Kasoa Junction filling station' });
    kit.refusedForWantOfAgreement(await kit.decides(change, 'APPROVE'));
    expect(await kit.standing(order)).toEqual(before);
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual([null]);
    expect(
      await kit.agreementsOf(order),
      'the agreement is not used by the change that did not match it',
    ).toEqual([expect.objectContaining({ applied: null })]);
  });

  // A material change of destination: another place of the same zone and price. The recipient agreed to the filling station, not to the market gate.
  it('does not take another place of the same zone as the agreed place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const before = await kit.standing(order);
    const change = await kit.asks(order, { address: 'Kasoa Junction, market gate' });
    kit.refusedForWantOfAgreement(await kit.decides(change, 'APPROVE'));
    expect(await kit.standing(order)).toEqual(before);
  });
});

describe('a new place at the same price', () => {
  // A route that costs the same (another Accra zone): the officer's approval of exactly the agreed place, typed with other capitals and spaces, honours the one call.
  // AC-SLICE-002-05: clause: when it is in another zone at the same price, Ops reviews the route and reassigns or reschedules; the call that agreed it confirms the parcel and no second call is asked.
  it.each([
    ['capitals', 'HARBOUR DEPOT, GATE TWO'],
    ['doubled spaces', 'Harbour  Depot,  gate two'],
  ])('confirms the parcel on the one call when the place is typed in %s', async (_how, typed) => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa({}, HARBOUR_PLACE))).status).toBe(201);
    expect((await kit.record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    const change = await kit.asks(order, { address: typed });
    const approved = await kit.decides(change, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual([
      'APPLIED_BY_CHANGE',
    ]);
    const read = await kit.record(order);
    expect(read.state).toBe('CONFIRMED');
    expect(read.delivery_day).toMatchObject({ call_required: false, confirmed_by_rider: true });
    expect(await kit.attemptsOf(order)).toBe(1);
    expect(await kit.fulfilmentOf(order)).toBe('READY_FOR_DISPATCH');
  });

  // The same place with other punctuation is another text: the request is closed as another place having been applied, and the parcel is called again, as the rule for a counterproposal says.
  it('calls again when the officer applies the place with other punctuation', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa({}, HARBOUR_PLACE))).status).toBe(201);
    const change = await kit.asks(order, { address: 'Harbour Depot gate two' });
    const approved = await kit.decides(change, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual(['DECLINED']);
    expect((await kit.record(order)).state).toBe('AWAITING_ATTEMPT');
    expect(await kit.fulfilmentOf(order)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });
});
