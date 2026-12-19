import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient, type ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { calendarDateOf } from '../pickup/pickup-shape';
import { parseReasons, type ReasonChoice } from '../reasons/reason-definitions';
import {
  parseRun,
  parseRiderReadinessPage,
  type RiderReadinessPageView,
  type RunRecord,
} from './run-shape';

/**
 * The reads of the run's page (SLICE-002, E3 R12 and E4 R13), judged before they are believed (`run-shape.ts`). As every read of the portal, none is read again on focus or reconnect (every accepted
 * request is activity), nothing is kept once the screen lets go (`gcTime: 0`: **a version an act names is always the one just read**) and a failed read is retried by the person, not by the page.
 * The server filters and the page filters nothing: a filter is a parameter of the request or it is not there.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface RiderReadinessParams {
  /** The day the verdict is for: `YYYY-MM-DD`, a day that exists. **Required**: a verdict is of one day. */
  readonly serviceDate: string;
  /** Only the riders of this hub (the one the switcher chose). Left out for every hub of the grant. */
  readonly hubId?: string;
  readonly pageToken?: string;
  /** The page size, 1 to 100; the server's own when left out. A run's page asks for the most, to find its rider among those of the hub. */
  readonly pageSize?: number;
  readonly enabled?: boolean;
}

export const readinessKey = ['dispatch', 'readiness'] as const;

/**
 * `listRiderReadiness`: each rider of the hubs with its check-in for the day, the bike it holds and **every failure the release would refuse for**, and the open motorcycle reports of those hubs, each
 * with the `ETag` its clearance takes. Read under the key that reads dispatch; the acts on it (a check-in, a report, a clearance) are each behind a key of their own.
 */
export function useRiderReadiness(
  params: RiderReadinessParams,
): UseQueryResult<RiderReadinessPageView> {
  const client = useApiClient();
  const { hubId, pageToken, pageSize, enabled = true } = params;
  const serviceDate = calendarDateOf(params.serviceDate);
  return useQuery({
    queryKey: [
      ...readinessKey,
      serviceDate ?? null,
      hubId ?? null,
      pageToken ?? null,
      pageSize ?? null,
    ],
    enabled: enabled && serviceDate !== undefined,
    ...NOT_KEPT,
    queryFn: async () => {
      if (serviceDate === undefined) throw unexpectedResponse(0);
      const answer = answerOf(
        await client.GET('/rider-readiness', {
          params: {
            query: {
              service_date: serviceDate,
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(pageSize === undefined ? {} : { page_size: pageSize }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseRiderReadinessPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** The key of one run's read, so that an act can write into it what it answered (the whole run and its new version) instead of reading the run again. */
export const runKey = (id: string) => ['dispatch', 'run', id] as const;

/** The key of the read a run's page draws (its first page of reports): the one an act's answer is written into. */
export const runReadKey = (id: string) => [...runKey(id), null] as const;

export interface RunParams {
  /** The page of reports the first read named (`discrepancies_next_page_token`): later pages of a run's reports. */
  readonly discrepanciesPageToken?: string;
  readonly enabled?: boolean;
}

/** `getDeliveryRun`: the run with its stops, the load's approval, receipt, reports and recall as staff read them, and **the `ETag` the next act on it takes**. */
export function useDeliveryRun(id: string, params: RunParams = {}): UseQueryResult<RunRecord> {
  const client = useApiClient();
  const { discrepanciesPageToken, enabled = true } = params;
  return useQuery({ ...runQueryOptions(client, id, discrepanciesPageToken), enabled });
}

/** The query of one run's read, for a page that reads several runs together (`useQueries`) with the same key and the same judge as `useDeliveryRun`. */
export function runQueryOptions(client: ApiClient, id: string, discrepanciesPageToken?: string) {
  return {
    queryKey: [...runKey(id), discrepanciesPageToken ?? null],
    ...NOT_KEPT,
    queryFn: async (): Promise<RunRecord> => {
      const answer = answerOf(
        await client.GET('/delivery-runs/{id}', {
          params: {
            path: { id },
            ...(discrepanciesPageToken === undefined
              ? {}
              : { query: { discrepancies_page_token: discrepanciesPageToken } }),
          },
        }),
      );
      const run = parseRun(answer.data);
      if (run?.id !== id || answer.etag === undefined) throw unexpectedResponse(answer.status);
      return { run, etag: answer.etag };
    },
  };
}

/** The two catalogues a run's page asks for: a stop's removal and a run's cancellation. Each has its own domain, and the screen holds no list of either. */
export type RunReasonDomain = 'DELIVERY_STOP_REMOVAL' | 'DELIVERY_RUN_CANCELLATION';

/**
 * The active reasons of one of the run's catalogues, **from the catalogue and never a list written here** (`listReasonDefinitions` narrowed by domain). **A catalogue with no active reason is
 * empty, and the act cannot be done until the Product Owner gives its words** (D-02-42): the screen says so and does not offer a free text in its place.
 */
export function useRunReasons(
  domain: RunReasonDomain,
  enabled = true,
): UseQueryResult<ReasonChoice[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['dispatch', 'run-reasons', domain],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/reason-definitions', { params: { query: { domain } } }),
      );
      const reasons = parseReasons(answer.data);
      if (reasons === undefined) throw unexpectedResponse(answer.status);
      return reasons;
    },
  });
}
