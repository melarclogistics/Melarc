import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useApiClient } from '../../../../platform/api/api-client';
import { runKey, runQueryOptions } from '../../../../platform/dispatch/use-run-queries';
import { problemOf } from '../../../../platform/problem/problem-copy';
import {
  beganMove,
  checksReadAgain,
  otherRunAnswered,
  otherRunAsked,
  thisRunAnswered,
  type MovedRuns,
} from './moved-runs';

export interface MovedRunsHandle {
  /** What the page knows of the runs after the last move, or nothing. */
  readonly moved: MovedRuns | undefined;
  /**
   * The move was accepted: the run the parcels went to is read now, and that read says whether it answered. Gives the turn this run's own read, answered later, is told with, so that the answer of an earlier move
   * is never taken for a later one's.
   */
  readonly begin: (target: { readonly id: string; readonly code: string | undefined }) => number;
  /** The read of this run, made after the answer of the move, answered or failed. */
  readonly thisRunRead: (turn: number, outcome: 'read' | 'failed') => void;
  /** A read of this run came back (the officer's own, later): what said it could not be read after the move is mended. */
  readonly checksRead: () => void;
  /** Reads the run the parcels went to again, and does nothing else: the move is never sent again. */
  readonly readOtherAgain: () => void;
}

/**
 * **The reads that follow a move to another draft** (Batch 11, finding 07). A cache told to read again is no evidence that anything was read, so the run the parcels went to is **read here and now**
 * (`query`, after letting go of any read of it already on its way, which was begun before the move and says what the run was before it) and what the read answered is what the page says. A failed read is a
 * refresh that failed: it is told in the table's words and offers a retry that reads. This run's own read is the page's (`answered`), told here when it answers; and a later read of it that came back (the
 * officer's own "Read the checks", `checksRead`) mends what said it could not be read. Only the reads of the move that is on the page are told: a late answer of an earlier one is nobody's.
 */
export function useMovedRuns(): MovedRunsHandle {
  const queryClient = useQueryClient();
  const client = useApiClient();
  const [moved, setMoved] = useState<MovedRuns | undefined>(undefined);
  const turn = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const readOther = useCallback(
    async (targetId: string, mine: number): Promise<void> => {
      let problem: string | null = null;
      try {
        await queryClient.cancelQueries({ queryKey: runKey(targetId) });
        await queryClient.query(runQueryOptions(client, targetId));
      } catch (error) {
        const failure = problemOf(error, { operation: 'getDeliveryRun' });
        // The answer is for a session that has gone: nothing is shown and nothing is kept.
        if (failure.kind === 'stale' || failure.kind === 'session-ended') return;
        problem = failure.message;
      }
      if (alive.current && turn.current === mine) {
        setMoved((current) => otherRunAnswered(current, problem));
      }
    },
    [queryClient, client],
  );

  const begin = useCallback(
    (target: { readonly id: string; readonly code: string | undefined }): number => {
      turn.current += 1;
      const mine = turn.current;
      setMoved(beganMove(target.id, target.code));
      void readOther(target.id, mine);
      return mine;
    },
    [readOther],
  );

  const thisRunRead = useCallback((mine: number, outcome: 'read' | 'failed'): void => {
    if (alive.current && turn.current === mine) {
      setMoved((current) => thisRunAnswered(current, outcome));
    }
  }, []);

  const readOtherAgain = useCallback((): void => {
    if (moved === undefined || moved.otherRun === 'reading') return;
    setMoved(otherRunAsked);
    void readOther(moved.targetId, turn.current);
  }, [moved, readOther]);

  const checksRead = useCallback((): void => {
    setMoved(checksReadAgain);
  }, []);

  return { moved, begin, thisRunRead, checksRead, readOtherAgain };
}
