import { describe, expect, it } from 'vitest';

import {
  ASKED_AT_INTAKE,
  FULL_HISTORY,
  ONE_PROMISE,
  promise,
} from '../../../../test-support/commitment-data';
import {
  COMMITMENT_PARTIES,
  COMMITMENT_REASONS,
  parseCommitmentList,
  REVISION_PARTIES,
  REVISION_REASONS,
} from '../../../../platform/dispatch/commitment-shape';
import {
  firstPromiseOf,
  ordinalText,
  PARTY_OPTION_WORDS,
  REASON_OPTION_WORDS,
  standingSentence,
  storyOf,
} from './commitment-presentation';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), which are drafts for the Product Owner. **Who asked and why are told as a pair, in plain words**; a first promise says nobody asked;
 * a day moved at the recipient's request says it is not a Melarc miss; the system's own move says nobody was reached and the next day was queued, by the system; a pair or a part the table has no
 * words for is told as it is and never hidden, and a later promise with no reason says there is none rather than reading as the first.
 */
const history = (items: readonly unknown[]) => {
  const read = parseCommitmentList({ items, next_page_token: null });
  if (read === undefined) throw new Error('The history is not one.');
  return read.items;
};

describe('the place of a promise in the order of promises', () => {
  // Break caught: a teen told with the wrong ending ("11st", "12nd") or a number past twenty told wrongly.
  it('is told with its ordinal, as the API numbers it', () => {
    expect([1, 2, 3, 4, 10, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(ordinalText)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '10th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
      '112th',
    ]);
  });
});

describe('who asked and why, as a pair', () => {
  const stories = history(FULL_HISTORY).map(storyOf);

  // Break caught: a promise told by its party alone or its reason alone, so that the history does not say what the same move means to Melarc's record ("the same change means opposite things depending on cause").
  it('tells the first promise as the day it was promised at the start, and each reason with its party', () => {
    expect(stories).toEqual([
      'The day it was promised at the start.',
      'The recipient asked for another day. A day moved at the recipient’s request is not a Melarc miss.',
      'The sender scheduled another day.',
      'The corridor’s schedule moved the day.',
      'Melarc could not keep the day.',
      'Nobody was reached, and the next day was queued by the system.',
    ]);
  });

  // Break caught: "not a Melarc miss" said of a day Melarc moved, or left out of the recipient's own request.
  it('says a move is not a Melarc miss only where the recipient asked for it', () => {
    stories.forEach((story, index) => {
      expect(story.includes('not a Melarc miss'), story).toBe(index === 1);
    });
  });

  // Break caught: a later promise with nobody who asked and no reason read as "the day it was promised at the start", which hides that a day moved for no recorded reason.
  it('says that no reason is recorded for a later promise that has none', () => {
    const [, later] = history([
      promise({ superseded_at: '2026-12-16T09:30:00.000Z' }),
      promise({ sequence: 2 }),
    ]);
    expect(later === undefined ? '' : storyOf(later)).toBe(
      'No reason is recorded for this change.',
    );
  });

  // Break caught: a pair or a part the words do not know hidden, which would tell an officer less than the record says.
  it('tells a party alone, a reason alone and a pair that does not fit, each as it is', () => {
    const [partyOnly] = history([promise({ sequence: 2, requested_by_party: 'SENDER' })]);
    expect(partyOnly === undefined ? '' : storyOf(partyOnly)).toBe('The sender asked.');
    const [reasonOnly] = history([promise({ sequence: 2, change_reason_code: 'MELARC_DELAY' })]);
    expect(reasonOnly === undefined ? '' : storyOf(reasonOnly)).toBe(
      'Reason: Melarc could not keep the day.',
    );
    const [crossed] = history([
      promise({
        sequence: 2,
        requested_by_party: 'SENDER',
        change_reason_code: 'CUSTOMER_DEFERRED',
      }),
    ]);
    const told = crossed === undefined ? '' : storyOf(crossed);
    expect(told).toContain('The sender asked.');
    expect(told).toContain('the recipient asked for another day');
  });

  it('has words for every reason and every party the contract has', () => {
    for (const reason of COMMITMENT_REASONS) {
      for (const party of COMMITMENT_PARTIES) {
        const [each] = history([
          promise({ sequence: 2, change_reason_code: reason, requested_by_party: party }),
        ]);
        const told = each === undefined ? '' : storyOf(each);
        expect(told, `${party} ${reason}`).not.toBe('');
        expect(told, `${party} ${reason}`).not.toMatch(/[A-Z]+_[A-Z_]+/);
      }
    }
  });

  it('name no role, key, token or person', () => {
    for (const reason of COMMITMENT_REASONS) {
      for (const party of COMMITMENT_PARTIES) {
        const [each] = history([
          promise({ sequence: 2, change_reason_code: reason, requested_by_party: party }),
        ]);
        const told = each === undefined ? '' : storyOf(each);
        expect(told).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff)\b/);
        expect(told).not.toMatch(/\b[a-z]+\.[a-z_]+\b/);
      }
    }
  });
});

describe('the words of the form', () => {
  // Break caught: a reason or a party an officer may state that the form has no words for (a select with a blank option), or the system offered.
  it('are for each reason and party an officer states, and for none the system alone gives', () => {
    expect(Object.keys(REASON_OPTION_WORDS).toSorted()).toEqual([...REVISION_REASONS].toSorted());
    expect(Object.keys(PARTY_OPTION_WORDS).toSorted()).toEqual([...REVISION_PARTIES].toSorted());
    expect(Object.keys(REASON_OPTION_WORDS)).not.toContain('CONTACT_UNSUCCESSFUL');
    expect(Object.keys(PARTY_OPTION_WORDS)).not.toContain('SYSTEM');
    expect(PARTY_OPTION_WORDS).toEqual({
      RECIPIENT: 'The recipient',
      SENDER: 'The sender',
      MELARC: 'Melarc',
    });
  });
});

describe('where the order stands', () => {
  // Break caught: the day Melarc promised taken from anywhere but the promise in force, or the first day left out once the day has been moved.
  it('says the day in force, and the first day once it was moved', () => {
    expect(standingSentence(history(ONE_PROMISE))).toBe('Promised for Fri 18 Dec 2026.');
    expect(standingSentence(history(FULL_HISTORY))).toBe(
      'Promised for Mon 28 Dec 2026. First promised for Fri 18 Dec 2026.',
    );
  });

  // Break caught (B10-07, "Original day"): the first promised day taken from the standard service day. A date asked for at intake gives a first promise that is another day (migration 0217), and "first
  // promised for" is the first promise's own committed date, whatever the standard day was.
  it('says the first promised day by the first promise’s own committed day, which a day asked for at intake makes another day than the standard one', () => {
    const items = history(ASKED_AT_INTAKE);
    expect(items[0]?.default_date).toBe('2026-12-18');
    expect(items[0]?.committed_date).toBe('2026-12-21');
    expect(standingSentence(items)).toBe(
      'Promised for Tue 22 Dec 2026. First promised for Mon 21 Dec 2026.',
    );
    expect(standingSentence(items)).not.toMatch(/18 Dec/);
  });

  it('takes the first promise by its number, and tells no first day for a history that does not hold it', () => {
    const items = history(ASKED_AT_INTAKE);
    expect(firstPromiseOf(items)?.sequence).toBe(1);
    const later = history([
      promise({
        sequence: 2,
        committed_date: '2026-12-21',
        superseded_at: '2026-12-17T09:30:00.000Z',
      }),
      promise({ sequence: 3, committed_date: '2026-12-22' }),
    ]);
    expect(firstPromiseOf(later)).toBeUndefined();
    // No first day is made up from the oldest promise that is there.
    expect(standingSentence(later)).toBe('Promised for Tue 22 Dec 2026.');
  });

  // Break caught: an order with no promise told as one promised for a day, or as nothing at all.
  it('says plainly that an order with no promise has none', () => {
    expect(standingSentence([])).toBe('No day is promised for this order yet.');
  });
});
