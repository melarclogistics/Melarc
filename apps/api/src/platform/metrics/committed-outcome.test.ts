import { describe, expect, it } from 'vitest';

import { committedOutcome } from './committed-outcome.js';

/**
 * What an act that is counted says only after it has committed (SLICE-002, Batch 12, Part E): the work notes what it did, the service reads the note after `mutate` has returned. The outcomes themselves
 * are proved on the real routes (`delivery-run-signals.db.test.ts`, `recipient-signals.db.test.ts`); this holds the three rules of the note.
 */
describe('a committed outcome', () => {
  // Break caught: a replay or an act that wrote nothing new counted as one that did.
  it('is nothing until the work says it made something', () => {
    const outcome = committedOutcome<string>();
    expect(outcome.committed()).toBeUndefined();
    outcome.begin();
    expect(outcome.committed()).toBeUndefined();
    outcome.made('APPROVED');
    expect(outcome.committed()).toBe('APPROVED');
  });

  // Break caught: a policy restart that counts what the attempt it replaced noted (an act counted for an attempt that was taken back), or twice.
  it('forgets what an earlier attempt of the work noted when the work begins again', () => {
    const outcome = committedOutcome<string>();
    // The first attempt wrote and was taken back (a restart): the second finds the retry already stored and writes nothing.
    outcome.begin();
    outcome.made('RECEIVED');
    outcome.begin();
    expect(outcome.committed()).toBeUndefined();
    // A second attempt that does write is counted once, as what it made.
    outcome.made('REFUSED');
    expect(outcome.committed()).toBe('REFUSED');
  });

  // Break caught: one act's note read by another (a registry shared by two requests).
  it('is the note of one act and no other', () => {
    const first = committedOutcome<number>();
    const second = committedOutcome<number>();
    first.made(1);
    expect(second.committed()).toBeUndefined();
    second.made(2);
    expect([first.committed(), second.committed()]).toEqual([1, 2]);
  });
});
