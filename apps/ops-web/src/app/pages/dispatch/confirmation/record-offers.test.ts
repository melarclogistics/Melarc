import { describe, expect, it } from 'vitest';

import {
  CONFIRMATION_STATES,
  MORNING_NOTICE_STATES,
  type ConfirmationState,
} from '../../../../platform/dispatch/confirmation-shape';
import { callOfferOf, earlySendOffered } from './record-offers';

/**
 * What the record of a parcel's call offers a session (SLICE-002, Batch 12), **decided in one place each** so that what a read says of a hold or of a text changes a function and not the markup of a section:
 * the call (the claim, the takeover and the form) and the delivery text asked for early. The page offers what the held keys and the record's state allow and decides nothing else: the server judges every request.
 */
describe('what the call section offers', () => {
  const WAITING = {
    terms_change_id: '01a124d3-7400-7d83-9f69-10dc5eb439ca',
    place: { address: 'Kasoa Junction, filling station' },
    amount_due_minor: 8000,
    service_date: '2026-12-22',
    moves_day: false,
  };
  const held = (
    state: ConfirmationState,
    arranging = false,
    following: typeof WAITING | null = null,
  ) => ({
    state,
    held_for_arrangement: arranging,
    agreement_follow_up: following,
  });

  // Break caught: a session without the key of the calls offered a claim or a form that the server would refuse, or a reading of the call lost, in any state and whatever the record says of a hold.
  it('offers a reading only to a session without the key of the calls, whatever state the parcel is in', () => {
    for (const state of CONFIRMATION_STATES) {
      expect(callOfferOf(held(state), false), state).toBe('read-only');
      expect(callOfferOf(held(state, true), false), state).toBe('read-only');
    }
  });

  // Break caught: a refused parcel offered a call (neither an extension nor a fresh call lifts a standing refusal), even where the record carries the field of a hold that names nothing.
  it('offers a refusal no call, and says a refusal instead', () => {
    expect(callOfferOf(held('REFUSED'), true)).toBe('refused');
    expect(callOfferOf(held('REFUSED', true), true)).toBe('refused');
  });

  // Break caught (finding A): a hold that names nothing offered no call, so that a recipient who rings back cannot be recorded; or a hold that waits for Ops (a day or a place asked for) offered the form
  // that the server then refuses with awaits_ops.
  // Break caught (Batch 14's repairs, C2): the checker told an officer to record the recipient's agreement on a call and the held parcel offered no way to: the one follow-up is offered where the record says a change waits for it,
  // to a session that holds the key of the calls, and a hold that names nothing keeps its own offer.
  it('offers the follow-up of a change that waits for the recipient\u2019s agreement, to a session that can call, and nothing else on a held parcel', () => {
    expect(callOfferOf(held('DETAILS_CORRECTION_REQUIRED', false, WAITING), true)).toBe(
      'agreement-follow-up',
    );
    expect(callOfferOf(held('DETAILS_CORRECTION_REQUIRED', false, WAITING), false)).toBe(
      'read-only',
    );
    expect(callOfferOf(held('DETAILS_CORRECTION_REQUIRED', true, WAITING), true)).toBe('follow-up');
    // Told for no other state: a parcel that is not held for Ops opens the call as it always did.
    expect(callOfferOf(held('AWAITING_ATTEMPT', false, WAITING), true)).toBe('open');
    expect(callOfferOf(held('REFUSED', false, WAITING), true)).toBe('refused');
  });

  it('opens the call for a held parcel only when the record says the hold names nothing, and otherwise says it waits for the office', () => {
    expect(callOfferOf(held('DETAILS_CORRECTION_REQUIRED', true), true)).toBe('follow-up');
    expect(callOfferOf(held('DETAILS_CORRECTION_REQUIRED', false), true)).toBe('awaits-office');
  });

  // Break caught (finding A): the field taken for a state of its own, so that it opens a call that the server keeps shut (a refusal, a senior decision, a confirmed parcel) or shuts one it keeps open.
  it('leaves every other state as it was, whatever the field says: the server judges the call', () => {
    const others = CONFIRMATION_STATES.filter(
      (state) => state !== 'REFUSED' && state !== 'DETAILS_CORRECTION_REQUIRED',
    );
    expect(others).toEqual([
      'AWAITING_ATTEMPT',
      'ATTEMPTED_NO_ANSWER',
      'CONFIRMED',
      'ESCALATED',
      'MAX_ATTEMPTS_REACHED',
    ]);
    for (const state of others) {
      expect(callOfferOf(held(state), true), state).toBe('open');
      expect(callOfferOf(held(state, true), true), state).toBe('open');
    }
  });
});

describe('when the delivery text can be asked for early', () => {
  // Break caught (Batch 14, 05): the early send offered from the word alone, so that a parcel of a draft of a later day (told `NOT_DUE` as well) was offered a send the server refuses. The server's own decision
  // is the offer, for every state the record can tell.
  it('offers the text where the server says it may go now, whatever the word, and nowhere else', () => {
    for (const state of MORNING_NOTICE_STATES) {
      expect(earlySendOffered({ may_send_now: true }, true), state).toBe(true);
      expect(earlySendOffered({ may_send_now: false }, true), state).toBe(false);
    }
  });

  // Break caught: the early send offered to a session that does not hold the key of the calls.
  it('offers it to nobody without the key of the calls', () => {
    expect(earlySendOffered({ may_send_now: true }, false)).toBe(false);
    expect(earlySendOffered({ may_send_now: false }, false)).toBe(false);
  });
});
