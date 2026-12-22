import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from '@tanstack/react-query';

import { useApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { calendarDateOf } from '../pickup/pickup-shape';
import {
  parsePoolPage,
  parseRunListPage,
  POOL_PAGE_SIZE,
  RUN_LIST_STATES,
  type PoolPageView,
  type RunListPageView,
  type RunListState,
} from './planning-shape';

/**
 * The reads of the planning screens (SLICE-002, E3), judged before they are believed (`planning-shape.ts`). As every read of the portal, none is read again on focus or reconnect (every accepted request is
 * activity), nothing is kept once the screen lets go (`gcTime: 0`) and a failed read is retried by the person, not by the page. **The server filters and the page filters nothing**: a filter is a parameter of
 * the request or it is not there, and a value the contract would refuse is left out here whoever asked.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface PoolParams {
  /** The hub the run is for: the pool is that hub's. Without one the pool is not asked for (a run is for one hub). */
  readonly hubId: string | undefined;
  /** The day of the pool (`YYYY-MM-DD`): an order is in the pool of the day its committed date names. Required by the contract. */
  readonly serviceDate: string | undefined;
  readonly zoneId?: string | undefined;
  readonly locality?: string | undefined;
  readonly enabled?: boolean;
}

export const poolKey = ['dispatch', 'planning', 'pool'] as const;

/**
 * `listReadyPool`, **a page at a time and all the pages the planner has read** (`fetchNextPage`): the pool of one hub for one day, by priority then age, narrowed by the zone and the locality it names.
 * It is **never narrowed by a vendor** (a run spans vendors, and the contract has no such filter), and what it holds is what the server judged eligible now: a view, not a promise.
 */
export function usePoolPages(
  params: PoolParams,
): UseInfiniteQueryResult<InfiniteData<PoolPageView, string | undefined>> {
  const client = useApiClient();
  const { hubId, zoneId, locality, enabled = true } = params;
  const serviceDate = calendarDateOf(params.serviceDate);
  return useInfiniteQuery({
    queryKey: [...poolKey, hubId ?? null, serviceDate ?? null, zoneId ?? null, locality ?? null],
    enabled: enabled && hubId !== undefined && serviceDate !== undefined,
    ...NOT_KEPT,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: PoolPageView) => last.next_page_token ?? undefined,
    queryFn: async ({ pageParam }) => {
      if (serviceDate === undefined) throw unexpectedResponse(0);
      const answer = answerOf(
        await client.GET('/ready-pool', {
          params: {
            query: {
              service_date: serviceDate,
              page_size: POOL_PAGE_SIZE,
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(zoneId === undefined ? {} : { zone: zoneId }),
              ...(locality === undefined || locality === '' ? {} : { locality }),
              ...(pageParam === undefined ? {} : { page_token: pageParam }),
            },
          },
        }),
      );
      const page = parsePoolPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

export interface RunListParams {
  readonly hubId?: string | undefined;
  /** The day the runs are worked (`YYYY-MM-DD`). Left out for every day, and never sent empty. */
  readonly serviceDate?: string | undefined;
  /** Only the runs in this state: one of the contract's five, exactly. */
  readonly state?: RunListState | undefined;
  /** `true`: only the runs with no rider; `false`: only those with one. Left out for both. */
  readonly unassigned?: boolean | undefined;
  readonly pageToken?: string | undefined;
  /** The page size, 1 to 100; the server's own (25) when left out. */
  readonly pageSize?: number | undefined;
  readonly enabled?: boolean;
}

export const runListKey = ['dispatch', 'planning', 'runs'] as const;

/**
 * `listDeliveryRuns`: a page of the runs of the hubs of the grant, oldest first, as the server orders them. **Each run is a summary** (its code, state, rider or none, release and parcel count): its visits,
 * its approval and its collection are the run's page's, and this asks for no run's detail.
 */
export function useRuns(params: RunListParams): UseQueryResult<RunListPageView> {
  const client = useApiClient();
  const { hubId, unassigned, pageToken, pageSize, enabled = true } = params;
  const state = RUN_LIST_STATES.find((each) => each === params.state);
  const serviceDate = calendarDateOf(params.serviceDate);
  return useQuery({
    queryKey: [
      ...runListKey,
      hubId ?? null,
      serviceDate ?? null,
      state ?? null,
      unassigned ?? null,
      pageToken ?? null,
      pageSize ?? null,
    ],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/delivery-runs', {
          params: {
            query: {
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(serviceDate === undefined ? {} : { service_date: serviceDate }),
              ...(state === undefined ? {} : { state }),
              ...(unassigned === undefined ? {} : { unassigned }),
              ...(pageSize === undefined ? {} : { page_size: pageSize }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseRunListPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}
