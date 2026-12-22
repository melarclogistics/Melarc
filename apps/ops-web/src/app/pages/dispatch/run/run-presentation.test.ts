import { describe, expect, it } from 'vitest';

import { parseRun, type RunRecord, type RunView } from '../../../../platform/dispatch/run-shape';
import {
  approvalOf,
  editAnswerOf,
  receiptFixture,
  runFixture,
} from '../../../../test-support/run-fixture';
import {
  checksUnread,
  groupsOf,
  groupTextOf,
  loadFactsOf,
  loadStandingOf,
  MOST_RUNS_IN_A_REVIEW,
  reviewAddressOf,
  RUNS_IN_A_GROUP,
  sameLoadFacts,
} from './run-presentation';

/**
 * The words and the rules the run's screens share (SLICE-002, Batch 10, B9-03, B9-04 and B9-06b). **Where a load stands is decided once**, here, and the receipt, the approval, the recall and the review of
 * several runs all ask it: an approval whose day has ended is never offered a receipt, and a card and the total of a review cannot count the same run two ways.
 */
const run = (overrides: Record<string, unknown> = {}): RunView => {
  const parsed = parseRun(runFixture(overrides));
  if (parsed === undefined) throw new Error('The fixture of a run was not read as one.');
  return parsed;
};
const record = (overrides: Record<string, unknown> = {}, etag = '"v1"'): RunRecord => ({
  run: run(overrides),
  etag,
});

describe('where a load stands', () => {
  // Break caught: the three places that decide it (the receipt, the approval and the review) each reading the approval their own way, so that an expired approval was offered a receipt and counted by one of them.
  it.each([
    ['no approval and no receipt', {}, 'none'],
    ['an approval that stands', { approval: approvalOf(['c']) }, 'live'],
    [
      'an approval whose day has ended',
      { approval: approvalOf(['c'], { expired: true }) },
      'expired',
    ],
    [
      'a receipt that stands',
      {
        state: 'DISPATCHED',
        approval: approvalOf(['c'], { state: 'RECEIVED' }),
        receipt: receiptFixture(),
      },
      'received',
    ],
    [
      'a receipt that was recalled and no approval since',
      {
        approval: approvalOf(['c'], { state: 'SUPERSEDED', ended_cause: 'REPLACED' }),
        receipt: receiptFixture({ state: 'RECALLED', recalled_at: '2026-12-19T09:30:00.000Z' }),
      },
      'recalled',
    ],
    [
      'an approval that was withdrawn',
      { approval: approvalOf(['c'], { state: 'WITHDRAWN', ended_cause: 'OFFICER' }) },
      'ended',
    ],
    [
      'an approval that was replaced',
      { approval: approvalOf(['c'], { state: 'SUPERSEDED', ended_cause: 'REPLACED' }) },
      'ended',
    ],
    [
      'a new approval after a receipt was recalled',
      {
        approval: approvalOf(['c']),
        receipt: receiptFixture({ state: 'RECALLED', recalled_at: '2026-12-19T09:30:00.000Z' }),
      },
      'live',
    ],
  ])('is told for %s', (_label, overrides, standing) => {
    expect(loadStandingOf(run(overrides))).toBe(standing);
  });
});

describe('what a question about the load was opened on', () => {
  const opened = loadFactsOf(record({ approval: approvalOf(['c']) }));

  // Break caught: a question answered about a load that is no longer the one it was opened on: the facts it keeps are the run, the approval, the token, the version and where the load stands.
  it('keeps the run, the approval, the token, the version and where the load stands', () => {
    expect(opened).toEqual({
      runId: '00000000-0000-4000-8000-000000000010',
      approvalId: '00000000-0000-4000-8000-000000000300',
      token: 'token-1',
      version: '"v1"',
      standing: 'live',
    });
  });

  // Break caught: a load that changed and was read as the same, because only one of the five facts was compared.
  it.each([
    ['the same load read again', {}, '"v1"', true],
    [
      'another approval',
      { approval: approvalOf(['c'], { id: '00000000-0000-4000-8000-000000000301' }) },
      '"v1"',
      false,
    ],
    ['another token', { approval: approvalOf(['c']), review_token: 'token-2' }, '"v1"', false],
    ['another version', { approval: approvalOf(['c']) }, '"v2"', false],
    [
      'an approval whose day has ended',
      { approval: approvalOf(['c'], { expired: true }) },
      '"v1"',
      false,
    ],
    [
      'a receipt that now stands',
      {
        state: 'DISPATCHED',
        approval: approvalOf(['c'], { state: 'RECEIVED' }),
        receipt: receiptFixture(),
      },
      '"v1"',
      false,
    ],
  ])('is compared on all five: %s', (_label, overrides, etag, same) => {
    const now = loadFactsOf(record({ approval: approvalOf(['c']), ...overrides }, etag));
    expect(sameLoadFacts(opened, now)).toBe(same);
  });
});

describe('the checks of a draft', () => {
  // Break caught: an answer that carried no review read as one that found nothing in the way.
  it('are unread for a draft whose answer did not carry them, and for nothing else', () => {
    const smaller = (overrides: Record<string, unknown> = {}) => {
      const parsed = parseRun(editAnswerOf(runFixture(overrides)));
      if (parsed === undefined) throw new Error('A smaller answer was not read as a run.');
      return parsed;
    };
    expect(checksUnread(smaller())).toBe(true);
    expect(checksUnread(run())).toBe(false);
    // A run that is not a draft has nothing to approve, so there is nothing that was not read.
    expect(checksUnread(smaller({ state: 'CANCELLED' }))).toBe(false);
    expect(checksUnread(smaller({ state: 'DISPATCHED' }))).toBe(false);
  });
});

describe('the groups of a review', () => {
  const ids = (count: number): string[] =>
    Array.from(
      { length: count },
      (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    );

  // Break caught: a thirteenth run dropped because the review kept the first twelve and said nothing.
  it('puts every run in a group of at most twelve, in the order they were chosen, and drops none', () => {
    expect(RUNS_IN_A_GROUP).toBe(12);
    const all = ids(13);
    const groups = groupsOf(all);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.ids).toEqual(all.slice(0, 12));
    expect(groups[1]?.ids).toEqual(all.slice(12));
    expect(groups.flatMap((group) => group.ids)).toEqual(all);
  });

  // Break caught: a count of the runs that is not the place they hold in the whole selection.
  it('says which runs of how many are on screen', () => {
    const groups = groupsOf(ids(13));
    expect(groupTextOf(groups[0] ?? fail('no group'), 13)).toBe('Runs 1 to 12 of 13');
    expect(groupTextOf(groups[1] ?? fail('no group'), 13)).toBe('Run 13 of 13');
    expect(groupTextOf(groupsOf(ids(5))[0] ?? fail('no group'), 5)).toBe('Runs 1 to 5 of 5');
  });

  // Break caught: a selection with nothing in it drawn as a group.
  it('has no group for no run, and one group for a handful', () => {
    expect(groupsOf([])).toEqual([]);
    expect(groupsOf(ids(12))).toHaveLength(1);
    expect(groupsOf(ids(25))).toHaveLength(3);
  });

  // Break caught: the bound of a review changed without the list page that refuses past it knowing.
  it('is bounded at a hundred runs, which is documented here and nowhere else', () => {
    expect(MOST_RUNS_IN_A_REVIEW).toBe(100);
  });

  // Break caught: an address built for a hundred and one runs, which the review would have to cut, or one that drops the first runs it was given; or a hundred refused for being at the bound.
  it('opens the review of a hundred runs with every one in the address, and refuses a hundred and one in words, cutting none', () => {
    const all = ids(101);
    const exactly = reviewAddressOf(all.slice(0, 100));
    expect('href' in exactly).toBe(true);
    if ('href' in exactly) {
      const query = new URLSearchParams(exactly.href.split('?')[1]);
      expect(exactly.href.startsWith('/delivery-runs/review?')).toBe(true);
      expect(query.getAll('run')).toEqual(all.slice(0, 100));
    }
    const over = reviewAddressOf(all);
    expect('refused' in over).toBe(true);
    if ('refused' in over) {
      expect(over.refused).toBe(
        'You chose 101 runs. A review holds at most 100, so that none is left out unseen. Clear some of the runs you chose and review them in turns.',
      );
    }
  });
});

function fail(message: string): never {
  throw new Error(message);
}
