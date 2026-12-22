import { describe, expect, it } from 'vitest';

import {
  beganMove,
  checksReadAgain,
  movedLinesOf,
  otherRunAnswered,
  otherRunAsked,
  thisRunAnswered,
  type MovedRuns,
} from './moved-runs';

/**
 * What the run's page knows after parcels were moved to another draft (SLICE-002, Batch 11, finding 07): the answer of the move says the parcels were moved, and **each read of the two runs says whether it
 * answered**. The words are the page's drafts (`MOVE_WORDS`); these tests hold what is said to what is known: "both runs were read again" only when both answered, and a failed read in its own words.
 */
const ID = '00000000-0000-4000-8000-000000000011';
const begun = (): MovedRuns => beganMove(ID, 'ACC-DR-9XM4TQ');
const lines = (moved: MovedRuns | undefined) => {
  if (moved === undefined) throw new Error('A move is on the page.');
  return movedLinesOf(moved);
};

describe('what is known when the move has just been accepted', () => {
  // Break caught (finding 07): "read again" said of a run before it was read: the move is all the answer shows.
  it('is that the runs are being read, and that nothing has been read', () => {
    expect(lines(begun())).toEqual({
      status: 'Reading the runs again…',
      thisRunNotRead: undefined,
      otherRunNotRead: undefined,
    });
  });
});

describe('what is known once the reads have answered', () => {
  // Break caught: "both runs were read again" said when only one was, or said of a read that is still on its way.
  it('says both runs were read only when both answered, and says they are being read until then', () => {
    const thisRead = thisRunAnswered(begun(), 'read');
    expect(lines(thisRead).status).toBe('Reading the runs again…');
    const otherRead = otherRunAnswered(begun(), null);
    expect(lines(otherRead).status).toBe('Reading the runs again…');
    expect(lines(otherRunAnswered(thisRead, null))).toEqual({
      status: 'Both runs were read again.',
      thisRunNotRead: undefined,
      otherRunNotRead: undefined,
    });
  });

  // Break caught: a read that failed told as read, or the run it was of not named.
  it('tells a read of the run they went to that failed, with its code and the words of why, and never says both were read', () => {
    const failed = otherRunAnswered(
      thisRunAnswered(begun(), 'read'),
      'This delivery run could not be loaded.',
    );
    expect(lines(failed)).toEqual({
      status: undefined,
      thisRunNotRead: undefined,
      otherRunNotRead: {
        words:
          'The run the parcels went to (ACC-DR-9XM4TQ) could not be read again just now, so this page cannot say what it holds. The move itself is done, and nothing was moved a second time.',
        problem: 'This delivery run could not be loaded.',
      },
    });
  });

  // Break caught: a read of this run that failed told as read, so that its checks are taken for known.
  it('tells a read of this run that failed in its own words, and that the checks are not known', () => {
    const failed = otherRunAnswered(thisRunAnswered(begun(), 'failed'), null);
    expect(lines(failed)).toEqual({
      status: undefined,
      thisRunNotRead:
        'This run could not be read again after the move, so what keeps its load from being approved is not known yet.',
      otherRunNotRead: undefined,
    });
  });

  // Break caught: a failure told while the retry that was asked for is on its way, or "both read" said of a retry that has not answered.
  it('tells no failure while the run is being read again, and says both runs were read once it answered', () => {
    const failed = otherRunAnswered(thisRunAnswered(begun(), 'read'), 'Not loaded.');
    const asked = otherRunAsked(failed);
    expect(lines(asked)).toMatchObject({
      status: 'Reading the runs again…',
      otherRunNotRead: undefined,
    });
    expect(lines(otherRunAnswered(asked, null)).status).toBe('Both runs were read again.');
    expect(lines(otherRunAnswered(asked, 'Not loaded.')).otherRunNotRead?.problem).toBe(
      'Not loaded.',
    );
  });

  // Break caught: a run's checks read later, at the officer's own asking, that leave "could not be read" on the page, or one that was on its way taken for read.
  it('is mended by a later read of this run’s checks, and only when this run’s read had failed', () => {
    const failed = thisRunAnswered(begun(), 'failed');
    expect(checksReadAgain(failed)?.thisRun).toBe('read');
    expect(checksReadAgain(begun())?.thisRun).toBe('reading');
    expect(checksReadAgain(undefined)).toBeUndefined();
  });

  // Break caught: an answer for a move that is no longer on the page set on the page.
  it('takes no answer for a move that is not there', () => {
    expect(thisRunAnswered(undefined, 'read')).toBeUndefined();
    expect(otherRunAnswered(undefined, null)).toBeUndefined();
    expect(otherRunAsked(undefined)).toBeUndefined();
  });
});
