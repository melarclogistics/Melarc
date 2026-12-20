import { describe, expect, it } from 'vitest';

import {
  CONFIRMATION_STATES,
  MORNING_NOTICE_STATES,
  type ConfirmationState,
  type MorningNoticeState,
} from '../../../../platform/dispatch/confirmation-shape';
import { callOfferOf, earlySendOffered } from './record-offers';

/**
 * What the record of a parcel's call offers a session (SLICE-002, Batch 12), **decided in one place each** so that what a read says of a hold or of a text changes a function and not the markup of a section:
 * the call (the claim, the takeover and the form) and the delivery text asked for early. The page offers what the held keys and the record's state allow and decides nothing else: the server judges every request.
 */
describe('what the call section offers', () => {
  const held = (state: ConfirmationState, arranging = false) => ({
    state,
    held_for_arrangement: arranging,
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
  const OFFERED: readonly MorningNoticeState[] = ['NOT_DUE', 'DUE', 'NOT_CONFIGURED'];

  // Break caught: a text already decided offered again (a second text for the day), or one that nothing has decided left out. NOT_CONFIGURED is the hub that has set no time: nothing goes by itself, and an
  // officer may still ask for the text (settings: delivery_morning_sms_time), so it is offered like the others that wait.
  it('offers the text that no one has decided yet (not due, due, or no time set for the hub), and no other', () => {
    for (const state of MORNING_NOTICE_STATES) {
      expect(earlySendOffered(state, true), state).toBe(OFFERED.includes(state));
    }
  });

  // Break caught: the early send offered to a session that does not hold the key of the calls.
  it('offers it to nobody without the key of the calls', () => {
    for (const state of MORNING_NOTICE_STATES) {
      expect(earlySendOffered(state, false), state).toBe(false);
    }
  });
});
