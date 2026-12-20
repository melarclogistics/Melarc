import { describe, expect, it } from 'vitest';

import {
  CONFIRMATION_STATES,
  MORNING_NOTICE_STATES,
  type MorningNoticeState,
} from '../../../../platform/dispatch/confirmation-shape';
import { callOfferOf, earlySendOffered } from './record-offers';

/**
 * What the record of a parcel's call offers a session (SLICE-002, Batch 12), **decided in one place each** so that what a read says of a hold or of a text changes a function and not the markup of a section:
 * the call (the claim, the takeover and the form) and the delivery text asked for early. The page offers what the held keys and the record's state allow and decides nothing else: the server judges every request.
 */
describe('what the call section offers', () => {
  // Break caught: a session without the key of the calls offered a claim or a form that the server would refuse, or a reading of the call lost.
  it('offers a reading only to a session without the key of the calls, whatever state the parcel is in', () => {
    for (const state of CONFIRMATION_STATES) {
      expect(callOfferOf({ state }, false), state).toBe('read-only');
    }
  });

  // Break caught: a refused parcel offered a call (neither an extension nor a fresh call lifts a standing refusal), or any other state, a hold for the office among them, offered none.
  it('offers the call to a session with the key in every state but a refusal, and says a refusal instead', () => {
    for (const state of CONFIRMATION_STATES) {
      expect(callOfferOf({ state }, true), state).toBe(state === 'REFUSED' ? 'refused' : 'open');
    }
  });

  // Break caught: a parcel held for the office (a call that agreed nothing) taken as one that cannot be called: the page offers the call and the server says what it accepts.
  it('offers the call for a parcel held for the office, which the server then judges', () => {
    expect(callOfferOf({ state: 'DETAILS_CORRECTION_REQUIRED' }, true)).toBe('open');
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
