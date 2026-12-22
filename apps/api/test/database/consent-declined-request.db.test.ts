import { randomUUID } from 'node:crypto';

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
 * **The independent correction is no longer an exception** (the owner's decision 1 of 22 December 2026, migration `0264`): an officer's own change, with no call, no day and no request waiting, needs the agreement of
 * each payer whose share it raises exactly as a change a call asked for does. The last suite below holds that on the real routes: refused with nothing changed, the way to the agreement (an officer's record of what the
 * recipient agreed, as it was received), recipient-only, Vendor-only and both shares, the Vendor-funded parcel upgraded to GH₵80, and that a declined request, a replay and a refusal take nothing away or add nothing.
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

describe('an officer’s own correction needs each payer’s agreement to what it raises (the owner’s decision 1 of 22 December 2026)', () => {
  // The case that stood here recorded the correction as built, with no ruling: a dearer place no call, day or request was behind was approved with nothing agreed (S1.39g). It is refused now, for every writer, and
  // nothing the order holds, the notices or the change itself moves.
  // AC-SLICE-002-46: clause: nothing changes until Ops records the amount and the agreement, whatever the change is behind: the correction that no call asked for is refused for want of the recipient's agreement.
  it('refuses a dearer place that no call, day or request is behind for want of the recipient’s agreement, and changes nothing', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const before = await kit.standing(order);
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    // The checker is told what is missing, and what to do about it (nothing was asked of a call: there is none).
    expect(await kit.factsOf(requested)).toEqual({ state: 'MISSING' });
    kit.refusedForWantOfAgreement(await kit.decides(requested, 'APPROVE'));
    expect(await kit.standing(order), 'the order after the refusal').toEqual(before);
    expect((await kit.changeOf(requested.id))?.state).toBe('REQUESTED');
    expect(await kit.envelopesOf(requested.id), 'notices written by a refusal').toBe(0);
    expect(await kit.evidenceOf(order)).toEqual([]);
    expect(await kit.attemptsOf(order)).toBe(0);
  });

  // The way to the agreement: an officer who received it records it as it was received. It is financial consent and nothing else: no call is made, nothing is agreed in a call's name and the delivery is not confirmed.
  // AC-SLICE-002-46: clause: Ops records the amount and the agreement through the order-terms change, the channel as it was, and a financial agreement confirms nothing about the delivery.
  it.each(['PHONE_CALL', 'WHATSAPP'] as const)(
    'approves the correction once an officer has recorded the recipient’s agreement received by %s, told as it was, and confirms nothing of the delivery',
    async (channel) => {
      const ready = await oneRun();
      const [order] = ready.orders as [string];
      const due = await kit.priceOfKasoa(order);
      const requested = await kit.asks(order, { address: KASOA_PLACE });
      const recorded = await kit.agrees(requested, { channel });
      expect(recorded.status, recorded.text).toBe(201);
      // The checker is told who agreed, to what, how it was received, who recorded it and when.
      expect(await kit.factsOf(requested)).toMatchObject({
        state: 'GIVEN',
        agreed_by: 'RECIPIENT',
        amount_due: { amount_minor: due, currency: 'GHS' },
        recorded: { channel, recorded_by: kit.officer.identity.id },
      });
      const approved = await kit.decides(requested, 'APPROVE');
      expect(approved.status, approved.text).toBe(200);
      expect((await kit.standing(order))?.recipient).toBe(String(due));
      // What the record holds, as the database keeps it: the payer's role, the amount, the channel as it was and the authenticated officer.
      expect(await kit.evidenceOf(order)).toEqual([
        expect.objectContaining({
          agreed_by: 'RECIPIENT',
          channel,
          recipient_amount_minor: String(due),
          recorded_by: kit.officer.identity.id,
          change_id: requested.id,
        }),
      ]);
      // Never a call: no attempt, no agreement of a call, and the delivery's own call is still to be made (the order was not confirmed by a financial consent).
      expect(await kit.attemptsOf(order), 'calls made').toBe(0);
      expect(await kit.agreementsOf(order), 'agreements of a call').toEqual([]);
      expect((await kit.record(order)).state).toBe('AWAITING_ATTEMPT');
      // One notice, for the one payer whose own portion moved.
      expect(await kit.envelopesOf(requested.id)).toBe(1);
    },
  );

  // A replay answers as the first did and writes nothing twice: one record, one decision, one notice.
  it('answers the retry of the record and of the decision as the first, with one record, one change of the order and one notice', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    const key = randomUUID();
    const first = await kit.agrees(requested, { key });
    const second = await kit.agrees(requested, { key });
    expect(first.status, first.text).toBe(201);
    expect(second.status, second.text).toBe(201);
    expect(second.text).toBe(first.text);
    expect(await kit.evidenceOf(order)).toHaveLength(1);
    const decision = randomUUID();
    const approved = await kit.decides(requested, 'APPROVE', { key: decision });
    expect(approved.status, approved.text).toBe(200);
    const after = await kit.standing(order);
    const again = await kit.decides(requested, 'APPROVE', { key: decision });
    expect(again.status, again.text).toBe(200);
    expect(again.text).toBe(approved.text);
    expect(await kit.standing(order)).toEqual(after);
    expect(await kit.envelopesOf(requested.id), 'notices after the replay').toBe(1);
    expect(await kit.evidenceOf(order)).toHaveLength(1);
  });

  // Declining a request cannot erase the requirement, and nothing a decline did takes the officer's record away: the change that was asked beside the request stays refused until the agreement is recorded, then is approved.
  // AC-SLICE-002-05: clause: a declined request, a later answered call or a new official number never leaves an earlier agreement in force: the requirement stays and the agreement is recorded afresh.
  it('keeps the requirement after Ops declines the request, until an officer records the agreement', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const before = await kit.standing(order);
    const waiting = await kit.asks(order, { address: KASOA_PLACE });
    await kit.answerRequest(order, 'DECLINE');
    kit.refusedForWantOfAgreement(await kit.decides(waiting, 'APPROVE'));
    expect(await kit.standing(order)).toEqual(before);
    expect((await kit.agrees(waiting)).status).toBe(201);
    const approved = await kit.decides(waiting, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect(Number((await kit.standing(order))?.recipient)).toBeGreaterThan(
      Number(before?.recipient),
    );
    expect((await kit.requestsOf(order)).map((request) => request.decision)).toEqual(['DECLINED']);
  });

  // Each payer separately: a Vendor-funded parcel's own share rises, the recipient's does not, so only the Vendor consents and nothing is asked of the recipient (and an agreement is refused as not needed).
  // AC-SLICE-002-46: clause: the Vendor consents before its own obligation grows, whatever the change is behind; the recipient's agreement is asked only where the recipient's own share rises.
  it('asks the Vendor’s consent alone when only the Vendor’s share rises, and nothing of the recipient', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    const before = await kit.standing(order);
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    expect(await kit.factsOf(requested)).toEqual({ state: 'NOT_NEEDED' });
    kit.refusedFor(await kit.decides(requested, 'APPROVE'), 'vendor_consent_required');
    expect(await kit.standing(order)).toEqual(before);
    // The recipient's share does not rise, so there is nothing for the recipient to agree to.
    const needless = await kit.agrees(requested);
    expect(needless.status, needless.text).toBe(409);
    expect(kit.ruleOf(needless)).toBe('agreement_not_needed');
    const approved = await kit.decides(requested, 'APPROVE', { vendorConsent: PHONE });
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.standing(order))?.recipient).toBe('0');
    expect(Number((await kit.standing(order))?.sender)).toBeGreaterThan(Number(before?.sender));
    expect(await kit.envelopesOf(requested.id), 'one notice, for the Vendor').toBe(1);
  });

  // Both shares rise: each payer's agreement is its own and neither stands for the other.
  // AC-SLICE-002-46: clause: with both portions rising the Vendor's consent and the recipient's agreement are each asked, and neither stands for the other.
  it('asks both the Vendor’s consent and the recipient’s agreement when both shares rise, each its own', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    await kit.correctPayer(order, {
      payer_intent: 'SPLIT',
      split_basis: 'PERCENTAGE',
      split_sender_percentage: 50,
    });
    const before = await kit.standing(order);
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    const proposed = await kit.changeOf(requested.id);
    expect(Number(proposed?.sender_to)).toBeGreaterThan(Number(proposed?.sender_from));
    expect(Number(proposed?.recipient_to)).toBeGreaterThan(Number(proposed?.recipient_from));
    // Neither given: the Vendor's consent is asked first. Then only the Vendor's: the recipient's agreement is missing.
    kit.refusedFor(await kit.decides(requested, 'APPROVE'), 'vendor_consent_required');
    kit.refusedForWantOfAgreement(
      await kit.decides(requested, 'APPROVE', { vendorConsent: PHONE }),
    );
    // Only the recipient's: the Vendor's consent is still asked.
    expect((await kit.agrees(requested, { channel: 'WHATSAPP' })).status).toBe(201);
    kit.refusedFor(await kit.decides(requested, 'APPROVE'), 'vendor_consent_required');
    expect(await kit.standing(order), 'the order after three refusals').toEqual(before);
    expect(await kit.envelopesOf(requested.id)).toBe(0);
    const approved = await kit.decides(requested, 'APPROVE', { vendorConsent: PHONE });
    expect(approved.status, approved.text).toBe(200);
    expect(await kit.standing(order)).toMatchObject({
      sender: String(proposed?.sender_to),
      recipient: String(proposed?.recipient_to),
    });
    expect(
      await kit.envelopesOf(requested.id),
      'one notice for each payer whose portion moved',
    ).toBe(2);
  });

  // The owner's example, on an officer's own correction: the Vendor is responsible for GH₵35 and stays so, the parcel is upgraded to the GH₵80 corridor, and the recipient agrees to the additional GH₵45.
  // AC-SLICE-002-46: clause: the party that asks for an upgrade pays the difference and agrees to it, and the Vendor stays at GH₵35: nothing changes until the recipient's agreement to the GH₵45 is recorded.
  it('upgrades the Vendor-funded GH₵35 parcel to GH₵80 with the Vendor at GH₵35 and the recipient agreeing to the additional GH₵45', async () => {
    const ready = await vendorFunded();
    const [order] = ready.orders as [string];
    await kit.correctPayer(order, {
      payer_intent: 'SPLIT',
      split_basis: 'FIXED_AMOUNT',
      split_sender_amount: { amount_minor: 3500, currency: 'GHS' },
    });
    expect(await kit.standing(order)).toMatchObject({ sender: '3500', recipient: '0' });
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    expect(await kit.changeOf(requested.id)).toMatchObject({
      sender_from: 3500,
      sender_to: 3500,
      recipient_from: 0,
      recipient_to: 4500,
    });
    // Nothing of the Vendor's is asked (its own obligation does not grow); the recipient's agreement is.
    kit.refusedForWantOfAgreement(await kit.decides(requested, 'APPROVE'));
    // The amount agreed is the recipient's share the change proposes: the whole GH₵80 is not the recipient's agreement to the GH₵45.
    const whole = await kit.agrees(requested, { amount: 8000 });
    expect(whole.status, whole.text).toBe(400);
    expect(await kit.evidenceOf(order)).toEqual([]);
    expect((await kit.agrees(requested, { amount: 4500, channel: 'WHATSAPP' })).status).toBe(201);
    const approved = await kit.decides(requested, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
    expect(await kit.standing(order)).toMatchObject({ sender: '3500', recipient: '4500' });
    expect(await kit.envelopesOf(requested.id), 'one notice, for the recipient').toBe(1);
  });
});
