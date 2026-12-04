import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from '@tanstack/react-query';

import { useApiClient, type ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import type { WorkListPageView } from '../pickup-work/pickup-work-shape';
import {
  parseClosedExceptionPage,
  parseClosure,
  parseCorrection,
  parseAmendmentPage,
  parseTermsAdjustmentPage,
  parseCorrectionPage,
  parseTermsChange,
  parseTermsChangePage,
  type TermsChangeView,
  parseOrder,
  parseSummary,
  parseWorklist,
  type AmendmentPageView,
  type TermsAdjustmentPageView,
  type ClosedExceptionView,
  type ClosureView,
  type CorrectionView,
  type OrderView,
  type SummaryView,
  type WorkItemView,
  type WorkOrderView,
  type WorklistPageView,
  type WorklistViewId,
} from './orders-shape';
import { parseIntakeListPage, type ItemizableIntakeView } from './intake-list-shape';

/**
 * The reads of the order screens (S1.40), judged before they are believed (`orders-shape.ts`). As the other screens' reads, none is read again on focus or reconnect (every accepted request is
 * activity), and nothing is kept once the screen lets go (`gcTime: 0`), so the version an act takes is always the one just read. A failed read is retried by the person, not by the page. **No read is polled**:
 * the lists are read again after an act, on *Refresh* and when the person asks.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface WorklistParams {
  /** The server's filter. The page filters nothing in the browser. */
  readonly view?: WorklistViewId;
  readonly pageToken?: string;
  readonly pageSize?: number;
  readonly enabled?: boolean;
}

export const worklistKey = (intakeId: string) =>
  ['hub-orders', 'worklist', intakeId.toLowerCase()] as const;

/** `listIntakeOrders` (`hub.read`): the parcel worklist of one vendor with the counts of the whole intake, never of a page. A row carries no price, portion or phone number: `hub.read` does not open the money. */
export function useWorklist(
  intakeId: string,
  params: WorklistParams = {},
): UseQueryResult<WorklistPageView> {
  const client = useApiClient();
  return useQuery({
    queryKey: [
      ...worklistKey(intakeId),
      params.view ?? null,
      params.pageToken ?? null,
      params.pageSize ?? null,
    ] as const,
    enabled: params.enabled ?? true,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/hub-intakes/{id}/orders', {
          params: {
            path: { id: intakeId },
            query: {
              ...(params.view === undefined ? {} : { view: params.view }),
              ...(params.pageToken === undefined ? {} : { page_token: params.pageToken }),
              ...(params.pageSize === undefined ? {} : { page_size: params.pageSize }),
            },
          },
        }),
      );
      const page = parseWorklist(answer.data);
      if (page?.intake_id.toLowerCase() !== intakeId.toLowerCase()) {
        throw unexpectedResponse(answer.status);
      }
      return page;
    },
  });
}

/**
 * The last orders of a vendor counted without photos (`listIntakeOrders`, view `all`, `newest_first`, `hub.read`; D-S7-3): the officer who has just written a code on a parcel sees the orders made before it, to check
 * the codes of the parcels on the table against them. **One request for the latest `count` orders** (the server's newest-first order is stable: an order's place does not move when a later one is made), kept in
 * the order they were made. There is no walk of the list and so no vendor too large for it (Run H, item 3).
 */
export function useLastOrders(
  intakeId: string,
  count: number,
  enabled = true,
): UseQueryResult<readonly WorkOrderView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: [...worklistKey(intakeId), 'last', count] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<readonly WorkOrderView[]> => {
      const read = await readWorklistPage(client, intakeId, 'all', undefined, {
        pageSize: count,
        newestFirst: true,
      });
      return read.items.flatMap((item) => (item.order === null ? [] : [item.order])).reverse();
    },
  });
}

/** What narrows a page of the worklist **before** it is a page (`listIntakeOrders`, 5.122.0): the server applies it ahead of the order, the size and the position. */
interface WorklistNarrowing {
  readonly pageSize?: number;
  readonly parcelId?: string;
  readonly afterOrdinal?: number;
  readonly notWaiting?: boolean;
  readonly withoutOrder?: boolean;
  readonly newestFirst?: boolean;
}

/** One page of a vendor's worklist, judged: the one read the lists below are made of. */
async function readWorklistPage(
  client: ApiClient,
  intakeId: string,
  view: WorklistViewId,
  token: string | undefined,
  narrowing: WorklistNarrowing = {},
): Promise<WorklistPageView> {
  const answer = answerOf(
    await client.GET('/hub-intakes/{id}/orders', {
      params: {
        path: { id: intakeId },
        query: {
          view,
          page_size: narrowing.pageSize ?? 100,
          ...(token === undefined ? {} : { page_token: token }),
          ...(narrowing.parcelId === undefined ? {} : { parcel_id: narrowing.parcelId }),
          ...(narrowing.afterOrdinal === undefined
            ? {}
            : { after_ordinal: narrowing.afterOrdinal }),
          ...(narrowing.notWaiting === true ? { not_waiting: true } : {}),
          ...(narrowing.withoutOrder === true ? { without_order: true } : {}),
          ...(narrowing.newestFirst === true ? { newest_first: true } : {}),
        },
      },
    }),
  );
  const parsed = parseWorklist(answer.data);
  if (parsed?.intake_id.toLowerCase() !== intakeId.toLowerCase()) {
    throw unexpectedResponse(answer.status);
  }
  return parsed;
}

/**
 * The row of one parcel of a vendor (`listIntakeOrders`, view `all`, `parcel_id`, `hub.read`): where it stands, the order made for it if there is one (so that the form of a parcel that already has its order says so,
 * with its code, and is never an empty form) and whether the officer is waiting on the vendor's details for it (D-S7-12). **One request for that parcel** (Run H, item 3): `null` is the server's answer that the
 * intake holds no such parcel, a verified absence; a read that failed is the query's error and never a `null`.
 */
export function useParcelRow(
  intakeId: string,
  parcel: { readonly id: string; readonly ordinal: number },
  enabled = true,
): UseQueryResult<WorkItemView | null> {
  const client = useApiClient();
  return useQuery({
    queryKey: [...worklistKey(intakeId), 'parcel', parcel.id.toLowerCase()] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<WorkItemView | null> => {
      const read = await readWorklistPage(client, intakeId, 'all', undefined, {
        parcelId: parcel.id,
        pageSize: 1,
      });
      const item = read.items.find(
        (each) => each.parcel?.id.toLowerCase() === parcel.id.toLowerCase(),
      );
      return item ?? null;
    },
  });
}

/** What the next order is for: the parcel to make it for, or that every parcel that is left is waited on, or that none is left. */
export type NextToOrder =
  | { readonly kind: 'parcel'; readonly parcelId: string }
  | { readonly kind: 'all-waiting' }
  | { readonly kind: 'none' };

/**
 * The next parcel that needs an order (`listIntakeOrders`, view `needs_order`, `hub.read`), **moving forward from the parcel just saved or marked** and passing over a parcel the officer is waiting on the vendor's
 * details for (D-S7-12). With no `after` it is the lowest parcel that needs an order and is not waited on; with one it is the first after that place, and when none is left after it, the lowest again. Nothing
 * of this is worked out from a count: the rows are the server's.
 *
 * **While the vendor's check-in is open** (`view` is `awaiting_arrival`, D-D6) the parcels to order are the ones that are not here yet, from their photos: the same walk over the view of the parcels that are
 * not here yet, **passing over the ones that already have an order** (that view lists every parcel that is not here, with an order or without one, and its rows say which).
 *
 * **At most three requests of one row each, whatever the size of the vendor** (Run H, item 3: the filters of 5.122.0 are the server's, applied before the page): the first eligible parcel after the place, the
 * first eligible parcel from the start (the wraparound), and, only when neither is there, whether any parcel is left that the officer is waiting on. The answer of each is a row or the server's word that there is none.
 */
export function useNextToOrder(
  intakeId: string,
  after: number | undefined,
  enabled = true,
  view: 'needs_order' | 'awaiting_arrival' = 'needs_order',
): UseQueryResult<NextToOrder> {
  const client = useApiClient();
  return useQuery({
    queryKey: [...worklistKey(intakeId), 'next', view, after ?? null] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<NextToOrder> => {
      const first = async (narrowing: WorklistNarrowing): Promise<string | undefined> => {
        const read = await readWorklistPage(client, intakeId, view, undefined, {
          pageSize: 1,
          withoutOrder: true,
          ...narrowing,
        });
        return read.items.find((item) => item.parcel !== null)?.parcel?.id;
      };
      if (after !== undefined) {
        const forward = await first({ notWaiting: true, afterOrdinal: after });
        if (forward !== undefined) return { kind: 'parcel', parcelId: forward };
      }
      const lowest = await first({ notWaiting: true });
      if (lowest !== undefined) return { kind: 'parcel', parcelId: lowest };
      // Nothing is eligible: either every parcel that is left is waited on, or none is left.
      const waiting = await first({});
      return waiting === undefined ? { kind: 'none' } : { kind: 'all-waiting' };
    },
  });
}

/** An order with the version every act on it takes (the `ETag` of `getOrder`, exactly as sent). */
export interface OrderRecordView {
  readonly order: OrderView;
  readonly etag: string;
}

export const orderKey = (orderId: string) =>
  ['hub-orders', 'order', orderId.toLowerCase()] as const;

/**
 * The rest of an order's history (`listOrderAmendments`, `pricing.read`; Run H, item 6): the pages after the first, which `getOrder` carries, read when the officer asks for them. `firstToken` is the position
 * `getOrder` gave; each page is a hundred records at most, oldest first, and a page that fails leaves the records already read where they are.
 */
export function useOrderHistory(
  orderId: string,
  firstToken: string | null,
): UseInfiniteQueryResult<InfiniteData<AmendmentPageView, string | null>> {
  const client = useApiClient();
  return useInfiniteQuery({
    queryKey: [...orderKey(orderId), 'history', firstToken] as const,
    enabled: false,
    ...NOT_KEPT,
    initialPageParam: firstToken,
    getNextPageParam: (last: AmendmentPageView) => last.next_page_token ?? undefined,
    queryFn: async ({ pageParam }): Promise<AmendmentPageView> => {
      const answer = answerOf(
        await client.GET('/orders/{id}/amendments', {
          params: {
            path: { id: orderId },
            query: {
              page_size: 100,
              ...(pageParam === null ? {} : { page_token: pageParam }),
            },
          },
        }),
      );
      const page = parseAmendmentPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/**
 * The changes of where an order goes that `getOrder` did not carry (`listOrderTermsAdjustments`, `pricing.read`; Run K): the pages after the window, newest first, read when the officer asks for them. `firstToken` is the
 * position `getOrder` gave; a page that fails leaves the changes already read where they are.
 */
export function useOlderTermsAdjustments(
  orderId: string,
  firstToken: string | null,
): UseInfiniteQueryResult<InfiniteData<TermsAdjustmentPageView, string | null>> {
  const client = useApiClient();
  return useInfiniteQuery({
    // The window the order opened with is part of what these pages are: the older ones continue from where that window ends, so a window that moved (a change approved while the page was open) is another list, and the tail read for the old window is dropped, not joined to the new one with a gap between them.
    queryKey: [...orderKey(orderId), 'adjustments', firstToken] as const,
    enabled: false,
    ...NOT_KEPT,
    initialPageParam: firstToken,
    getNextPageParam: (last: TermsAdjustmentPageView) => last.next_page_token ?? undefined,
    queryFn: async ({ pageParam }): Promise<TermsAdjustmentPageView> => {
      const answer = answerOf(
        await client.GET('/orders/{id}/terms-adjustments', {
          params: {
            path: { id: orderId },
            query: {
              page_size: 100,
              ...(pageParam === null ? {} : { page_token: pageParam }),
            },
          },
        }),
      );
      const page = parseTermsAdjustmentPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** `getOrder` (`pricing.read`): the order as the staff of its hub read it, in one snapshot with its history and its version. */
export function useOrder(orderId: string, enabled = true): UseQueryResult<OrderRecordView> {
  const client = useApiClient();
  return useQuery({
    queryKey: orderKey(orderId),
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<OrderRecordView> => {
      const answer = answerOf(
        await client.GET('/orders/{id}', { params: { path: { id: orderId } } }),
      );
      const order = parseOrder(answer.data);
      if (order?.id.toLowerCase() !== orderId.toLowerCase() || answer.etag === undefined) {
        throw unexpectedResponse(answer.status);
      }
      return { order, etag: answer.etag };
    },
  });
}

export const closureKey = (intakeId: string) =>
  ['hub-orders', 'closure', intakeId.toLowerCase()] as const;

/** `getIntakeClosure` (`hub.intake.close`): what closing the vendor would find, with the digest the exception is closed against. */
export function useClosure(intakeId: string, enabled = true): UseQueryResult<ClosureView> {
  const client = useApiClient();
  return useQuery({
    queryKey: closureKey(intakeId),
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/hub-intakes/{id}/closure', { params: { path: { id: intakeId } } }),
      );
      const closure = parseClosure(answer.data);
      if (closure?.intake_id.toLowerCase() !== intakeId.toLowerCase()) {
        throw unexpectedResponse(answer.status);
      }
      return closure;
    },
  });
}

/** `getIntakeSummary` (`pickup.read`): the orders of a closed vendor. A price is in it only where the reader's own pricing grant reaches the hub. */
export function useSummary(intakeId: string, enabled = true): UseQueryResult<SummaryView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['hub-orders', 'summary', intakeId.toLowerCase()] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/hub-intakes/{id}/summary', { params: { path: { id: intakeId } } }),
      );
      const summary = parseSummary(answer.data);
      if (summary?.intake_id.toLowerCase() !== intakeId.toLowerCase()) {
        throw unexpectedResponse(answer.status);
      }
      return summary;
    },
  });
}

export interface PagedParams {
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

/** `listClosedIntakeExceptions` (`hub.intake.close_exception`): the closes that left received parcels without an order, newest close first, so that the work is found again on the next shift. */
export function useClosedExceptions(
  params: PagedParams,
): UseQueryResult<WorkListPageView<ClosedExceptionView>> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['hub-orders', 'closed-exceptions', params.pageToken ?? null] as const,
    enabled: params.enabled ?? true,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/hub-intake-exceptions', {
          params: {
            query: params.pageToken === undefined ? {} : { page_token: params.pageToken },
          },
        }),
      );
      const page = parseClosedExceptionPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

export interface CorrectionsParams extends PagedParams {
  /** The server's filter: what waits (the default), what was approved or rejected, or every correction. */
  readonly state?: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'all';
}

/** `listPayerCorrections` (`pricing.correction.create`): the payer corrections of the hubs of the grant, in the state asked for. */
export function usePayerCorrections(
  params: CorrectionsParams,
): UseQueryResult<WorkListPageView<CorrectionView>> {
  const client = useApiClient();
  return useQuery({
    queryKey: [
      'hub-orders',
      'corrections',
      params.state ?? null,
      params.pageToken ?? null,
    ] as const,
    enabled: params.enabled ?? true,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/payer-corrections', {
          params: {
            query: {
              ...(params.state === undefined ? {} : { state: params.state }),
              ...(params.pageToken === undefined ? {} : { page_token: params.pageToken }),
            },
          },
        }),
      );
      const page = parseCorrectionPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** A correction with the version the decision takes. */
export interface CorrectionRecordView {
  readonly correction: CorrectionView;
  readonly etag: string;
}

/** `getPayerCorrection` (`pricing.correction.create`): one correction with its version, so that a checker can open it after a reload or on another device. */
export function usePayerCorrection(
  correctionId: string,
  enabled = true,
): UseQueryResult<CorrectionRecordView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['hub-orders', 'correction', correctionId.toLowerCase()] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<CorrectionRecordView> => {
      const answer = answerOf(
        await client.GET('/payer-corrections/{id}', { params: { path: { id: correctionId } } }),
      );
      const correction = parseCorrection(answer.data);
      if (
        correction?.id.toLowerCase() !== correctionId.toLowerCase() ||
        answer.etag === undefined
      ) {
        throw unexpectedResponse(answer.status);
      }
      return { correction, etag: answer.etag };
    },
  });
}

export interface ItemizableParams extends PagedParams {
  /**
   * The vendors that are ready for their orders, or the ones being worked: the server's `state` filter. **`AWAITING_COUNT` is the vendors whose check-in is open** (D-D6): the ones an officer begins early orders for
   * from their photos; a vendor counted without photos that waits for its count is in that answer too, and the list leaves it out.
   */
  readonly state?: 'READY_FOR_ITEMIZATION' | 'ITEMIZING' | 'AWAITING_COUNT';
  /** The vendors that wait for a senior officer: the server's `view` (D-S7-7). Asked instead of a state, never beside one. */
  readonly view?: 'needs_senior';
}

/** `listHubIntakes` (`hub.read`): the vendors a hub has cleared for orders (or is making them for), oldest handover first, so that an officer finds the work without remembering which vendors finished. */
export function useItemizableIntakes(
  params: ItemizableParams,
): UseQueryResult<WorkListPageView<ItemizableIntakeView>> {
  const client = useApiClient();
  return useQuery({
    queryKey: [
      'hub-orders',
      'itemizable',
      params.view ?? params.state ?? null,
      params.pageToken ?? null,
    ] as const,
    enabled: params.enabled ?? true,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/hub-intakes', {
          params: {
            query: {
              ...(params.state === undefined ? {} : { state: params.state }),
              ...(params.view === undefined ? {} : { view: params.view }),
              // The vendors whose check-in is open are the ones checked in against photos: the server narrows before it pages, so a page is never one the screen has to thin out (Run H, item 4).
              ...(params.state === 'AWAITING_COUNT'
                ? { receiving_mode: 'PHOTO_CHECK_IN' as const }
                : {}),
              ...(params.pageToken === undefined ? {} : { page_token: params.pageToken }),
            },
          },
        }),
      );
      const page = parseIntakeListPage(answer.data, {
        checkingIn: params.state === 'AWAITING_COUNT',
      });
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

export interface TermsChangesParams extends PagedParams {
  /** The server's filter: what waits (the default), what was approved or rejected, or every change. */
  readonly state?: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'all';
  /** The changes of one order: its history. */
  readonly orderId?: string;
}

/** `listOrderTermsChanges` (`pricing.correction.create`): the changes of where a confirmed order goes, of both kinds, of the hubs of the grant. */
export function useTermsChanges(
  params: TermsChangesParams,
): UseQueryResult<WorkListPageView<TermsChangeView>> {
  const client = useApiClient();
  return useQuery({
    queryKey: [
      'hub-orders',
      'terms-changes',
      params.state ?? null,
      params.orderId?.toLowerCase() ?? null,
      params.pageToken ?? null,
    ] as const,
    enabled: params.enabled ?? true,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/order-terms-changes', {
          params: {
            query: {
              ...(params.state === undefined ? {} : { state: params.state }),
              ...(params.orderId === undefined ? {} : { order_id: params.orderId }),
              ...(params.pageToken === undefined ? {} : { page_token: params.pageToken }),
            },
          },
        }),
      );
      const page = parseTermsChangePage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** A change with the version its decision takes. */
export interface TermsChangeRecordView {
  readonly change: TermsChangeView;
  readonly etag: string;
}

/** `getOrderTermsChange`: one change with its version and the digest of the terms to review, so that a checker opens it after a reload or on another device. */
export function useTermsChange(
  changeId: string,
  enabled = true,
): UseQueryResult<TermsChangeRecordView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['hub-orders', 'terms-change', changeId.toLowerCase()] as const,
    enabled,
    ...NOT_KEPT,
    queryFn: async (): Promise<TermsChangeRecordView> => {
      const answer = answerOf(
        await client.GET('/order-terms-changes/{id}', { params: { path: { id: changeId } } }),
      );
      const change = parseTermsChange(answer.data);
      if (change?.id.toLowerCase() !== changeId.toLowerCase() || answer.etag === undefined) {
        throw unexpectedResponse(answer.status);
      }
      return { change, etag: answer.etag };
    },
  });
}
