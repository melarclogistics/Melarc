import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client';
import { orderKey } from '../hub-orders/use-orders-queries';
import { useRefreshQueueSummary } from '../queue-summary/use-queue-summary';
import {
  confirmationQueueKey,
  confirmationRecordKey,
  heldParcelsKey,
} from './use-confirmation-queries';
import { readLocationChanges, type LocationChangesRead } from './location-commands';
import { runListKey, poolKey } from './use-planning-queries';

/**
 * The read of the screen of an order's changed place (SLICE-002, E5, R7), judged before it is believed (`location-shape.ts`). As every read of the portal, it is not read again on focus or reconnect
 * (every accepted request is activity), nothing is kept once the screen lets go (`gcTime: 0`: **the version a decision names is always the one just read**) and a failed read is retried by the person.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

/** The key family of the requests of one order: the list, and nothing else of it is kept. */
export const locationChangesKey = (orderId: string) => ['dispatch', 'location', orderId] as const;

/** Every read of one run (its page and its place in a review), whatever the run: the prefix of `runKey` in `use-run-queries.ts`, which a test holds to it. */
export const ANY_RUN_KEY = ['dispatch', 'run'] as const;

/** `listDeliveryLocationChanges`: the requests of an order newest first, and the `ETag` of the list that a decision takes as `If-Match`. */
export function useLocationChanges(
  orderId: string,
  enabled = true,
): UseQueryResult<LocationChangesRead> {
  const client = useApiClient();
  return useQuery({
    queryKey: locationChangesKey(orderId),
    enabled,
    ...NOT_KEPT,
    queryFn: () => readLocationChanges(client, orderId),
  });
}

/**
 * What a decision moves, told to every read that shows the parcel (SLICE-002, E5): the list of requests itself, the call's record and the queue of the calls, the held parcels, the ready pool, the day's runs and
 * any run (a draft and its approval can change with the place), the order's own read, and the counts beside the menu. **Each is told it moved and reads again if a screen shows it; none is written to** (the
 * answer of the decision is not the shape of any of them: the list is read again, as the contract says).
 */
export function useAfterLocationDecision(orderId: string): () => void {
  const client = useQueryClient();
  const refreshSummary = useRefreshQueueSummary();
  return useCallback(() => {
    for (const queryKey of [
      locationChangesKey(orderId),
      confirmationRecordKey(orderId),
      confirmationQueueKey,
      heldParcelsKey,
      poolKey,
      runListKey,
      ANY_RUN_KEY,
      orderKey(orderId),
    ]) {
      void client.invalidateQueries({ queryKey });
    }
    void refreshSummary();
  }, [client, orderId, refreshSummary]);
}
