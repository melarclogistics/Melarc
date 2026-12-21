import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  KASOA_PLACE,
  startConsentWorld,
  type ConsentWorld,
  type consentKit,
} from './support/consent-routes.js';

/**
 * SLICE-002, Batch 14's repairs, part A: **a change that a call governs stays governed when the request that made it so is closed.** The checker's approval of a price that rises asks the database whether the payer that
 * pays more has agreed (`melarc.change_consent_blocker`, held by the change's guard for every writer). It used to count a change as "behind a call" only while a request for the same place was still waiting for Ops, so a
 * request Ops declined (or a place typed another way) turned the pending change into a free-standing correction that raised the price with nothing agreed (`place-agreement.db.test.ts` once expected exactly that).
 * Every case is the real call, the real decision of the place and the real decision of the terms over a real PostgreSQL, with the sessions of this file alone.
 *
 * What stays as built, and is **the owner's to rule**: an independent correction by an officer, with no call, no day and no request waiting, which can raise the recipient's share with no agreement of the recipient
 * (S1.39g). One case below records it as it stands, so that a ruling has to change that case.
 */
let world: ConsentWorld;
let kit: ReturnType<typeof consentKit>;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

// Sessions of their own for each case: the limiter counts a session's requests (120 a minute), and these cases make many.
beforeEach(async () => {
  kit = await world.freshKit();
});

afterAll(async () => {
  await world.stop();
});

const oneRun = () => world.releasedRun([world.parcel()]);
const vendorFunded = () => world.releasedRun([world.parcel({ intent: 'SENDER_PAYS_FULL' })]);
const PHONE = { channel: 'PHONE', given_by: 'The shop owner' } as const;

describe('a change that a call governs is not freed when its request is closed', () => {
  // Break caught (Batch 14's repairs, A): `place-agreement.db.test.ts` accepted the second approval of the same dearer change after Ops declined the request that made the recipient's agreement necessary: the 409
  // became a 200 with nothing agreed. Reproduced first through the routes (the recipient's share went from the price in force to the corridor's, the request stayed DECLINED and the confirmation went on waiting for a call).
  it('refuses the second approval of a dearer place after Ops declined the request, and leaves the order as it was', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    // A call asked for the place and agreed to no amount: the change is behind a call, and the agreement is missing.
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const before = await kit.standing(order);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    kit.refusedForWantOfAgreement(await kit.decides(waiting, 'APPROVE'));
    // Ops declines the place the recipient asked for. The change was asked while that request waited.
    await kit.answerRequest(order, 'DECLINE');
    const again = await kit.decides(waiting, 'APPROVE');
    // What the order holds after the second approval, whatever it answered: the shares, the place, the promise, the draft, the approval and the call that is owed.
    expect(await kit.standing(order), 'the order after the second approval').toEqual(before);
    expect(
      (await kit.requestsOf(order)).map((request) => request.decision),
      'the request Ops declined',
    ).toEqual(['DECLINED']);
    expect((await kit.changeOf(waiting.id))?.state, 'the change').toBe('REQUESTED');
    expect((await kit.record(order)).state, 'the confirmation').toBe('AWAITING_ATTEMPT');
    kit.refusedForWantOfAgreement(again);
  });

  // The checker may still close the change: a rejection writes nothing to the order, whatever became of the request.
  it('lets the checker reject the change after the request was declined, writing nothing to the order', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const before = await kit.standing(order);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    await kit.answerRequest(order, 'DECLINE');
    const rejected = await kit.decides(waiting, 'REJECT');
    expect(rejected.status, rejected.text).toBe(200);
    expect(await kit.standing(order)).toEqual(before);
    expect((await kit.changeOf(waiting.id))?.state).toBe('REJECTED');
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual(['DECLINED']);
  });

  // A safe way to consider a new, valid request at the same place: the pending change is approved on a later call that carries the recipient's agreement to this amount, this day and this place.
  it('approves the pending change once a new call, at the same place, carries the recipient’s agreement', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    await kit.answerRequest(order, 'DECLINE');
    kit.refusedForWantOfAgreement(await kit.decides(waiting, 'APPROVE'));
    // The recipient is called again and agrees to this amount for this place.
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const approved = await kit.decides(waiting, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.standing(order))?.recipient).toBe(String(due));
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual([
      'DECLINED',
      'APPLIED_BY_CHANGE',
    ]);
    expect((await kit.record(order)).state).toBe('CONFIRMED');
    expect(await kit.attemptsOf(order)).toBe(2);
  });

  // Break caught (Batch 14's repairs, A): the recipient had agreed to this amount on the call that asked for the place, and Ops declined the place. Neither a declined request nor anything it carried leaves an agreement in
  // force (AC-SLICE-002-05), and the change that was asked while the request waited is not freed by its answer.
  // AC-SLICE-002-05: clause: neither a declined request, a later answered call nor a new official number leaves an earlier agreement in force: the change asked beside the request is not freed by its answer.
  it('does not take the agreement of a request Ops declined as the agreement to the change asked beside it', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const before = await kit.standing(order);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    await kit.answerRequest(order, 'DECLINE');
    kit.refusedForWantOfAgreement(await kit.decides(waiting, 'APPROVE'));
    expect(await kit.standing(order)).toEqual(before);
    expect((await kit.changeOf(waiting.id))?.state).toBe('REQUESTED');
  });

  // Break caught (Batch 14's repairs, A): an address typo, or the place punctuated another way, made the change "no place a call asked for", so no payer check ran and the price rose with nothing agreed. A change is
  // behind a call because a request waits for the order, never because its text equals the request's.
  it('does not let the place typed another way take the payer’s check away', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const before = await kit.standing(order);
    // The comma is gone: another text, not another way of typing the same one, and the recipient agreed to the first.
    const typed = await kit.asks(order, { address: 'Kasoa Junction filling station' });
    kit.refusedForWantOfAgreement(await kit.decides(typed, 'APPROVE'));
    expect(await kit.standing(order)).toEqual(before);
  });
});

describe('whose consent a rise of each share needs', () => {
  // A rise of the sender's own share needs the sender's consent, and the closing of the request does not free it either.
  // AC-SLICE-002-46: clause: the Vendor consents before its own obligation grows, whatever became of the request the change was asked beside.
  it('asks the Vendor’s consent for a place that raises what the Vendor pays, before and after the request is closed', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const before = await kit.standing(order);
    expect(before?.recipient).toBe('0');
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    // The recipient's share does not rise, so nothing is asked of the recipient: only the Vendor's own obligation grows.
    const priced = await kit.changeOf(waiting.id);
    expect([priced?.recipient_from, priced?.recipient_to]).toEqual([0, 0]);
    expect(Number(priced?.sender_to)).toBeGreaterThan(Number(priced?.sender_from));
    kit.refusedFor(await kit.decides(waiting, 'APPROVE'), 'vendor_consent_required');
    await kit.answerRequest(order, 'DECLINE');
    kit.refusedFor(await kit.decides(waiting, 'APPROVE'), 'vendor_consent_required');
    expect(await kit.standing(order)).toEqual(before);
    expect((await kit.changeOf(waiting.id))?.state).toBe('REQUESTED');
  });

  // The Vendor-paid upgrade, with the Vendor's consent: it is approved, and the Vendor pays the whole of the dearer price.
  it('approves a Vendor-paid upgrade with the Vendor’s consent, the Vendor paying the whole price', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    const approved = await kit.decides(waiting, 'APPROVE', { vendorConsent: PHONE });
    expect(approved.status, approved.text).toBe(200);
    const change = await kit.changeOf(waiting.id);
    expect(change?.state).toBe('APPROVED');
    expect((await kit.standing(order))?.sender).toBe(String(change?.sender_to));
    expect((await kit.standing(order))?.recipient).toBe('0');
  });

  // Both shares rise (a percentage split: each pays half of the dearer price). Each consent is asked on its own and neither stands for the other.
  describe('when both shares rise (half and half)', () => {
    const HALF = {
      payer_intent: 'SPLIT',
      split_basis: 'PERCENTAGE',
      split_sender_percentage: 50,
    } as const;
    async function halfAndHalf() {
      const ready = await oneRun();
      const [order] = ready.orders as [string];
      await kit.correctPayer(order, HALF);
      const due = await kit.priceOfKasoa(order);
      const before = await kit.standing(order);
      expect(Number(before?.sender)).toBeGreaterThan(0);
      expect(Number(before?.recipient)).toBeGreaterThan(0);
      return { ready, order, due, before };
    }

    it('asks the Vendor’s consent when only the recipient agreed', async () => {
      const { ready, order, due, before } = await halfAndHalf();
      expect(
        (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
      ).toBe(201);
      const waiting = await kit.asks(order, { address: KASOA_PLACE });
      const change = await kit.changeOf(waiting.id);
      expect(Number(change?.sender_to)).toBeGreaterThan(Number(change?.sender_from));
      expect(Number(change?.recipient_to)).toBeGreaterThan(Number(change?.recipient_from));
      kit.refusedFor(await kit.decides(waiting, 'APPROVE'), 'vendor_consent_required');
      expect(await kit.standing(order)).toEqual(before);
    });

    it('asks the recipient’s agreement when only the Vendor consented', async () => {
      const { ready, order, due, before } = await halfAndHalf();
      // The recipient agreed to another amount: nothing agreed to this one.
      expect(
        (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due + 100 }))).status,
      ).toBe(201);
      const waiting = await kit.asks(order, { address: KASOA_PLACE });
      kit.refusedForWantOfAgreement(
        await kit.decides(waiting, 'APPROVE', { vendorConsent: PHONE }),
      );
      expect(await kit.standing(order)).toEqual(before);
    });

    it('approves it when each agreed to its own part, and writes both shares', async () => {
      const { ready, order, due } = await halfAndHalf();
      expect(
        (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
      ).toBe(201);
      const waiting = await kit.asks(order, { address: KASOA_PLACE });
      const approved = await kit.decides(waiting, 'APPROVE', { vendorConsent: PHONE });
      expect(approved.status, approved.text).toBe(200);
      const change = await kit.changeOf(waiting.id);
      expect(await kit.standing(order)).toMatchObject({
        sender: String(change?.sender_to),
        recipient: String(change?.recipient_to),
      });
    });
  });
});

describe('Round 2 §2.3: the party that asks for an upgrade pays the difference, the Vendor stays at its own price', () => {
  // The owner's example, through the operations that exist: a parcel the Vendor pays whole at the home price (GH₵35) is not a split at intake. The existing payer-correction step makes the Vendor's part a fixed
  // GH₵35; the upgrade to the corridor (GH₵80) then costs the recipient the GH₵45 difference, which the recipient agrees to on a call, and the Vendor's obligation does not grow.
  // AC-SLICE-002-46: clause: nothing changes until Ops records the amount, the agreement and the payer through the order-terms change, and both price versions are kept (the Vendor stays at GH₵35, the recipient pays the GH₵45 difference).
  it('reaches the Vendor at GH₵35 and the recipient at GH₵45 through the payer correction and the recipient’s agreement', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    const first = await kit.standing(order);
    expect([first?.sender, first?.recipient]).toEqual(['3500', '0']);
    // Without the correction, the whole of the dearer price would be the Vendor's: the Vendor's own obligation would grow by GH₵45.
    const priced = await kit.terms(order, KASOA_PLACE, 'REJECT');
    expect(priced.decided.status, priced.decided.text).toBe(200);
    const unsplit = await kit.changeOf(priced.requested.id);
    expect([unsplit?.sender_to, unsplit?.recipient_to]).toEqual([8000, 0]);
    // The correction: the Vendor's own part is GH₵35 and the recipient pays the rest of whatever the price is.
    await kit.correctPayer(order, {
      payer_intent: 'SPLIT',
      split_basis: 'FIXED_AMOUNT',
      split_sender_amount: { amount_minor: 3500, currency: 'GHS' },
    });
    expect(await kit.standing(order)).toMatchObject({ sender: '3500', recipient: '0' });
    // The recipient asked for the upgrade and agrees to the difference on a call.
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: 4500 }))).status,
    ).toBe(201);
    const upgrade = await kit.asks(order, { address: KASOA_PLACE });
    const proposed = await kit.changeOf(upgrade.id);
    expect(proposed).toMatchObject({
      sender_from: 3500,
      sender_to: 3500,
      recipient_from: 0,
      recipient_to: 4500,
    });
    // No consent of the Vendor is owed (its own obligation does not grow), and the recipient's agreement is given: approved.
    const approved = await kit.decides(upgrade, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect(await kit.standing(order)).toMatchObject({ sender: '3500', recipient: '4500' });
    expect((await kit.record(order)).state).toBe('CONFIRMED');
    expect(await kit.attemptsOf(order)).toBe(1);
  });

  // Never an agreement of the wrong amount: the recipient told GH₵80 as the whole price is not the recipient agreeing to GH₵45.
  it('does not take the whole price as the recipient’s agreement to the difference', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    await kit.correctPayer(order, {
      payer_intent: 'SPLIT',
      split_basis: 'FIXED_AMOUNT',
      split_sender_amount: { amount_minor: 3500, currency: 'GHS' },
    });
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: 8000 }))).status,
    ).toBe(201);
    const upgrade = await kit.asks(order, { address: KASOA_PLACE });
    kit.refusedForWantOfAgreement(await kit.decides(upgrade, 'APPROVE'));
    expect(await kit.standing(order)).toMatchObject({ sender: '3500', recipient: '0' });
  });
});

describe('the independent correction, as it stands (the owner’s ruling is pending)', () => {
  // RECORDED AS BUILT, NOT RATIFIED. S1.39g gave an officer a correction no call and no day is behind (a vendor's mistake of an address, say); the approval of such a change asks for no agreement of the recipient even when
  // the recipient's share rises. The owner's recommendation is consent whenever a payer's share rises, and no ruling was given: a ruling changes this case and the writer, the checker and the screens together.
  it('approves a dearer place that no call, day or request is behind with no agreement of the recipient', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const before = await kit.standing(order);
    const approved = await kit.terms(order, KASOA_PLACE, 'APPROVE');
    expect(approved.decided.status, approved.decided.text).toBe(200);
    expect(Number((await kit.standing(order))?.recipient)).toBeGreaterThan(
      Number(before?.recipient),
    );
  });
});
