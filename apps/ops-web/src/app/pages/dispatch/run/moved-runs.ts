import { MOVE_WORDS } from '../../../../platform/problem/run-copy';

/**
 * What the run's page knows after parcels were moved to another draft (SLICE-002, Batch 11, finding 07), as a pure state: **the answer of the move says the parcels were moved, and each read of the two runs
 * says whether it answered**. Nothing is said to have been read that has not answered. This run was read again after its answer, which carried no checks, and the run the parcels went to is read again so that
 * the page can say what it knows of it; a read that failed is a refresh that failed, never a move that failed, and its retry is a read and nothing else.
 */
export type ReadOutcome = 'reading' | 'read' | 'failed';

export interface MovedRuns {
  /** The run the parcels went to. */
  readonly targetId: string;
  /** Its code, where the dialog knew it: a person names a run by it. */
  readonly targetCode: string | undefined;
  /** This run, read again after the answer of the move. */
  readonly thisRun: ReadOutcome;
  /** The run the parcels went to, read again after the move. */
  readonly otherRun: ReadOutcome;
  /** Why the run the parcels went to could not be read, in the table's words: never the server's. */
  readonly otherProblem: string | undefined;
}

/** The move was accepted, and nothing has been read yet. */
export const beganMove = (targetId: string, targetCode: string | undefined): MovedRuns => ({
  targetId,
  targetCode,
  thisRun: 'reading',
  otherRun: 'reading',
  otherProblem: undefined,
});

/** The read of this run answered, or failed. */
export const thisRunAnswered = (
  moved: MovedRuns | undefined,
  outcome: 'read' | 'failed',
): MovedRuns | undefined => (moved === undefined ? undefined : { ...moved, thisRun: outcome });

/** The read of this run's checks that the officer asked for answered: a read that failed before is mended by it, and a read that was on its way is not told here. */
export const checksReadAgain = (moved: MovedRuns | undefined): MovedRuns | undefined =>
  moved?.thisRun === 'failed' ? { ...moved, thisRun: 'read' } : moved;

/** The read of the run the parcels went to answered (`problem` is `null`) or failed, with the words of why. */
export const otherRunAnswered = (
  moved: MovedRuns | undefined,
  problem: string | null,
): MovedRuns | undefined =>
  moved === undefined
    ? undefined
    : problem === null
      ? { ...moved, otherRun: 'read', otherProblem: undefined }
      : { ...moved, otherRun: 'failed', otherProblem: problem };

/** The officer asked to read the run the parcels went to again: it is being read, and what failed is not told while it is. */
export const otherRunAsked = (moved: MovedRuns | undefined): MovedRuns | undefined =>
  moved === undefined ? undefined : { ...moved, otherRun: 'reading', otherProblem: undefined };

export interface MovedLines {
  /** What the reads say so far: that they are being made, or that both answered. Nothing while one failed and none is on its way. */
  readonly status: string | undefined;
  /** This run could not be read again. */
  readonly thisRunNotRead: string | undefined;
  /** The run the parcels went to could not be read again: what is said, and why. */
  readonly otherRunNotRead: { readonly words: string; readonly problem: string } | undefined;
}

/** The words of what the page knows: **"both runs were read again" only when both answered, and a failed read in its own words**. */
export function movedLinesOf(moved: MovedRuns): MovedLines {
  const reading = moved.thisRun === 'reading' || moved.otherRun === 'reading';
  const bothRead = moved.thisRun === 'read' && moved.otherRun === 'read';
  return {
    status: reading ? MOVE_WORDS.reading : bothRead ? MOVE_WORDS.bothRead : undefined,
    thisRunNotRead: moved.thisRun === 'failed' ? MOVE_WORDS.thisRunNotRead : undefined,
    otherRunNotRead:
      moved.otherRun === 'failed'
        ? {
            words: MOVE_WORDS.otherRunNotRead(moved.targetCode),
            problem: moved.otherProblem ?? '',
          }
        : undefined,
  };
}
