import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client';
import { orderKey } from '../hub-orders/use-orders-queries';
import { useRefreshQueueSummary } from '../queue-summary/use-queue-summary';
import { readCommitments, type CommitmentsRead } from './commitment-commands';
import {
  confirmationQueueKey,
  confirmationRecordKey,
  heldParcelsKey,
} from './use-confirmation-queries';
import { poolKey, runListKey } from './use-planning-queries';

/**
 * The read of the screen of an order's promised days (SLICE-002, E5, R8), judged before it is believed (`commitment-shape.ts`). As every read of the portal, it is not read again on focus or
 * reconnect (every accepted request is activity), nothing is kept once the screen lets go (`gcTime: 0`: **the version a revision names is always the one just read**) and a failed read is retried by
 * the person, not by the page.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

/** The key of one order's history of promises. */
export const commitmentKey = (orderId: string) => ['dispatch', 'commitment', orderId] as const;

/** `listDeliveryCommitments`: every promise of the order, oldest first, with the version the revision takes. */
export function useCommitments(orderId: string, enabled = true): UseQueryResult<CommitmentsRead> {
  const client = useApiClient();
  return useQuery({
    queryKey: commitmentKey(orderId),
    enabled,
    ...NOT_KEPT,
    queryFn: () => readCommitments(client, orderId),
  });
}

/** Every read of any delivery run, whichever run: the family of `runKey` (`use-run-queries.ts`), which a test holds to the key a run's page reads under. */
const RUN_READS = ['dispatch', 'run'] as const;

/**
 * The reads a moved day makes out of date, **each named by its own file's key** and none by a copy of it here: the order's own history of promises (this page's), the call of the parcel and the queue of
 * the calls, the held parcels, the ready pool, the day's runs, any run (a draft the parcel left, a live approval that ended) and the order's own page.
 */
export function readsMovedByARevision(orderId: string) {
  return [
    commitmentKey(orderId),
    confirmationRecordKey(orderId),
    confirmationQueueKey,
    heldParcelsKey,
    poolKey,
    runListKey,
    RUN_READS,
    orderKey(orderId),
  ] as const;
}

/**
 * What the page does when a day was moved: **it reads again** what the move made out of date, and the counts of the queues, and **it writes no answer into any of them**: the answer of a revision is not the
 * shape of any read (`answer-written-through-one-door.test.ts` names the files that write one). A read that nothing is showing is only marked out of date, and read when something asks.
 */
export function useReadAgainAfterRevision(orderId: string): () => void {
  const queries = useQueryClient();
  const refreshSummary = useRefreshQueueSummary();
  return useCallback(() => {
    for (const queryKey of readsMovedByARevision(orderId)) {
      void queries.invalidateQueries({ queryKey });
    }
    void refreshSummary();
  }, [queries, refreshSummary, orderId]);
}
