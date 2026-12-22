import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  KASOA_PLACE,
  startConsentWorld,
  type ConsentWorld,
  type consentKit,
} from './support/consent-routes.js';
import { API, OPS } from './support/staff-routes.js';

/**
 * SLICE-002, Batch 14's repairs, part C2: **the operator's reachable next action.** The checker's refusal `recipient_agreement_required` told an officer to record the recipient's agreement on a call, and a call on a parcel
 * held for Ops is refused (`awaits_ops`): the only way out was to decline a valid request to be allowed to call again. A narrowly scoped follow-up is offered instead, bound to the same parcel, the pending change (its place or
 * its day), the version in force and the payer whose share rises (the recipient): **an officer's call that says the recipient agreed to exactly the amount of that change, for exactly that place or day**, and nothing else a held
 * parcel is called for. The request that waits and the evidence already recorded stay as they are.
 *
 * Each case is the real call, the real read of the record and the real decision over a real PostgreSQL, with sessions of its own for each case.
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

/**
 * With `MELARC_CAPTURE_CONFIRMATION_FIXTURES=<an existing directory>` the real record that offers the follow-up is written there (the portal's tests are built from it); without it nothing is written. The numbers in it are the
 * fixtures' own.
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_CONFIRMATION_FIXTURES;

interface FollowUp {
  readonly terms_change_id: string;
  readonly place: { address: string; landmark?: string };
  readonly amount_due: { amount_minor: number; currency: string };
  readonly service_date: string;
  readonly moves_day: boolean;
}
/** The follow-up the record tells staff, or null where it tells none (the member is absent then). */
const followUpOf = async (order: string): Promise<FollowUp | null> =>
  (
    (await kit.officer.client.get(`${API}/orders/${order}/confirmation`)).json() as {
      agreement_follow_up?: FollowUp;
    }
  ).agreement_follow_up ?? null;

/** A parcel held for Ops because the recipient asked for a dearer place on a call and agreed to no amount, and a change asked for that place that waits for the recipient's agreement. */
async function heldAndWaiting() {
  const ready = await oneRun();
  const [order] = ready.orders as [string];
  const due = await kit.priceOfKasoa(order);
  expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
  expect((await kit.record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
  const change = await kit.asks(order, { address: KASOA_PLACE });
  kit.refusedForWantOfAgreement(await kit.decides(change, 'APPROVE'));
  return { ready, order, due, change };
}

describe('the agreement the checker waits for can be recorded on the parcel held for Ops', () => {
  // Break caught (Batch 14's repairs, C2): the dead end. The refusal said "record it on a call", and the call on a held parcel was refused: awaits_ops.
  it('takes an officer’s follow-up call that says the recipient agreed to this amount for this place, and the held request stays', async () => {
    const { order, due, change } = await heldAndWaiting();
    const before = await kit.standing(order);
    const requestsBefore = await kit.requestsOf(order);
    expect(requestsBefore).toEqual([{ decision: null }]);
    const told = await followUpOf(order);
    if (CAPTURE_TO !== undefined) {
      const real = await kit.officer.client.get(`${API}/orders/${order}/confirmation`);
      writeFileSync(
        join(CAPTURE_TO, 'record-agreement-follow-up.json'),
        `${JSON.stringify(real.json(), null, 2)}\n`,
      );
    }
    expect(told).toEqual({
      terms_change_id: change.id,
      place: { address: KASOA_PLACE },
      amount_due: { amount_minor: due, currency: 'GHS' },
      service_date: before?.day,
      moves_day: false,
    });
    const recorded = await kit.officerCall(order, kit.toKasoa({ amount_due_minor: due }));
    expect(recorded.status, recorded.text).toBe(201);
    // The parcel is held for Ops as it was, and the request that waits is still waiting (the follow-up has its own, at the same place).
    expect((await kit.record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual([null, null]);
    expect(await kit.standing(order)).toEqual(before);
    // The change now has the agreement it waited for, and the checker is told so.
    const facts = (
      await kit.senior.client.get(`${API}/order-terms-changes/${change.id}`)
    ).json() as {
      decision_facts: { recipient_agreement: { state: string; agreed_by: string } };
    };
    expect(facts.decision_facts.recipient_agreement).toMatchObject({
      state: 'GIVEN',
      agreed_by: 'RECIPIENT',
    });
    const approved = await kit.decides(change, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    // One conversation after the follow-up settles it: both requests are applied, the parcel is confirmed, and nobody is owed another call.
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual([
      'APPLIED_BY_CHANGE',
      'APPLIED_BY_CHANGE',
    ]);
    expect((await kit.record(order)).state).toBe('CONFIRMED');
    expect(await followUpOf(order)).toBeNull();
  });

  // Not a generic call on a held parcel: each of these is still refused as it always was, and records nothing.
  it.each([
    [
      'another place',
      (due: number) => kit.toKasoa({ amount_due_minor: due }, 'Kasoa Junction, market gate'),
    ],
    ['another amount', (due: number) => kit.toKasoa({ amount_due_minor: due + 100 })],
    ['no amount', () => kit.toKasoa()],
    [
      'a call that did not reach the recipient',
      () => ({ outcome: 'unreachable', reason_code: 'NO_ANSWER' }),
    ],
    ['a confirmation', () => ({ outcome: 'confirmed' })],
  ])('still refuses %s on a held parcel as a call that awaits Ops', async (_name, body) => {
    const { order, due } = await heldAndWaiting();
    const attempts = await kit.attemptsOf(order);
    const refused = await kit.officerCall(order, body(due));
    expect(refused.status, refused.text).toBe(409);
    expect(kit.ruleOf(refused)).toBe('awaits_ops');
    expect(await kit.attemptsOf(order)).toBe(attempts);
  });

  it('still refuses a receiver’s word, and the rider’s call, as it always did', async () => {
    const { ready, order, due } = await heldAndWaiting();
    const attempts = await kit.attemptsOf(order);
    const byRider = await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }));
    expect(byRider.status, byRider.text).toBe(409);
    expect(kit.ruleOf(byRider)).toBe('awaits_ops');
    expect(await kit.attemptsOf(order)).toBe(attempts);
  });

  it('offers nothing where no change waits, and takes no call for it', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    expect(await followUpOf(order)).toBeNull();
    const refused = await kit.officerCall(order, kit.toKasoa({ amount_due_minor: due }));
    expect(kit.ruleOf(refused)).toBe('awaits_ops');
  });

  it('offers nothing once the agreement stands', async () => {
    const { order, due } = await heldAndWaiting();
    expect((await kit.officerCall(order, kit.toKasoa({ amount_due_minor: due }))).status).toBe(201);
    expect(await followUpOf(order)).toBeNull();
  });
});

describe('the follow-up is judged by the server, not by the page', () => {
  it('takes the call only from the version in force: a call about earlier facts is kept as history and counts for nothing', async () => {
    const { order, due } = await heldAndWaiting();
    const [version] = await kit.rows<{ id: string }>(
      `select id from recipient_contact_version where order_id = $1 order by generation limit 1`,
      [order],
    );
    // A new number makes new facts; the call that names the first version is about the earlier ones.
    const read = await kit.officer.client.get(`${API}/orders/${order}`);
    const corrected = await kit.officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'A new number', recipient: { phone: '+233240000713' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const stale = await kit.officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: version?.id, ...kit.toKasoa({ amount_due_minor: due }) },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(stale.status, stale.text).toBe(409);
    expect(kit.ruleOf(stale)).toBe('contact_superseded');
  });
});
