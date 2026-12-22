import { describe, expect, it } from 'vitest';

import { ATTEMPT_OUTCOMES } from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { OUTCOME_WORDS } from '../dispatch-presentation';
import { lastCallText } from './last-call-words';

/**
 * How the queue tells the last call of a parcel (SLICE-002, Batch 12, the queue's wording of finding A of the independent review of Batch 11). **A queue item carries the outcome and no day**, so a reschedule
 * may be a call that asked for another day or a call that reached the recipient and agreed nothing (the contract's `reschedule` that names no day): the queue tells it in words that are true of both, and the
 * record, which carries each call's day, tells which.
 */
describe('the last call as the queue tells it', () => {
  // Break caught: a reschedule told as "Asked for another day" when the item has no day and the last call may have agreed nothing.
  it('tells a reschedule in words that claim neither a day nor an agreement', () => {
    const text = lastCallText('reschedule', 'OPS');
    expect(text).toBe(`${CALL_WORDS.lastCall.reschedule} (office)`);
    expect(text).not.toMatch(/another day|asked for|agreed|rescheduled?|missed|refus|fee|charge/i);
  });

  // Break caught: another outcome's words changed by the neutral ones, or a rider's call told as the office's.
  it('tells every other outcome as the record does, with who made the call', () => {
    for (const outcome of ATTEMPT_OUTCOMES.filter((each) => each !== 'reschedule')) {
      expect(lastCallText(outcome, 'OPS'), outcome).toBe(`${OUTCOME_WORDS[outcome]} (office)`);
      expect(lastCallText(outcome, 'RIDER'), outcome).toBe(`${OUTCOME_WORDS[outcome]} (rider)`);
    }
    expect(lastCallText('reschedule', 'RIDER')).toBe(`${CALL_WORDS.lastCall.reschedule} (rider)`);
  });

  it('says nothing of who made the call when the read does not say', () => {
    expect(lastCallText('unreachable', null)).toBe(OUTCOME_WORDS.unreachable);
    expect(lastCallText('reschedule', null)).toBe(CALL_WORDS.lastCall.reschedule);
  });

  // Break caught: the form's own choice ("Asked for another day", which asks for a day) given the neutral words, so that the officer who is asked for a day is told something else.
  it('leaves the words of the call form alone: its choice asks for a day', () => {
    expect(OUTCOME_WORDS.reschedule).toBe('Asked for another day');
  });
});
