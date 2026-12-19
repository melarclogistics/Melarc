import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { parseReasons, type ReasonChoice } from '../reasons/reason-definitions';
import { calendarDateOf } from '../pickup/pickup-shape';
import { readOrderToCorrect, type OrderToCorrect } from './confirmation-commands';
import {
  CONFIRMATION_VIEWS,
  HELD_CATEGORIES,
  parseConfirmationPage,
  parseContactException,
  parseContactList,
  parseHeldPage,
  parseRecipientSearch,
  parseRunOptions,
  parseRecord,
  type ConfirmationPageView,
  type ConfirmationRecordView,
  type ConfirmationViewName,
  type ContactExceptionView,
  type ContactListView,
  type HeldCategory,
  type HeldPageView,
  type RecipientSearchView,
  type RunOptionView,
} from './confirmation-shape';

/**
 * The reads of the recipient-confirmation screens (SLICE-002, E2), judged before they are believed (`confirmation-shape.ts`). As every read of the portal, none is read again on focus or reconnect (every
 * accepted request is activity), nothing is kept once the screen lets go (`gcTime: 0`: a version an act names is always the one just read) and a failed read is retried by the person, not by the page.
 * **The server filters and the page filters nothing**: a filter is a parameter of the request or it is not there, and a value the contract would refuse is left out here whoever asked.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface ConfirmationQueueParams {
  /** The view; the server's default is Needs Ops, and it is `ALL` where `sameNumberAs` is. */
  readonly view?: ConfirmationViewName;
  readonly hubId?: string;
  /** Only the parcels of this run. Left out for every parcel of the hub, the unassigned ones included. */
  readonly runId?: string;
  /** The order whose number the parcels share: every parcel of that number in the hubs asked, under the same hub and run. */
  readonly sameNumberAs?: string;
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

export const confirmationQueueKey = ['dispatch', 'confirmation', 'queue'] as const;
export const confirmationRecordKey = (orderId: string) =>
  ['dispatch', 'confirmation', 'record', orderId] as const;

/** `listRecipientConfirmations` as a staff officer reads the queue: the views with their counts of distinct parcels, the masked cards and what the queue says of each. */
export function useConfirmationQueue(
  params: ConfirmationQueueParams,
): UseQueryResult<ConfirmationPageView> {
  const client = useApiClient();
  const { hubId, runId, sameNumberAs, pageToken, enabled = true } = params;
  const view = CONFIRMATION_VIEWS.find((each) => each === params.view);
  return useQuery({
    queryKey: [
      ...confirmationQueueKey,
      view ?? null,
      hubId ?? null,
      runId ?? null,
      sameNumberAs ?? null,
      pageToken ?? null,
    ],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/recipient-confirmations', {
          params: {
            query: {
              ...(view === undefined ? {} : { view }),
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(runId === undefined ? {} : { delivery_run_id: runId }),
              ...(sameNumberAs === undefined ? {} : { same_number_as: sameNumberAs }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseConfirmationPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** `getRecipientConfirmation`: the authorised record of a parcel's call, with the number to dial and the version a call names. */
export function useConfirmationRecord(
  orderId: string,
  enabled = true,
): UseQueryResult<ConfirmationRecordView> {
  const client = useApiClient();
  return useQuery({
    queryKey: confirmationRecordKey(orderId),
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/orders/{id}/confirmation', { params: { path: { id: orderId } } }),
      );
      const record = parseRecord(answer.data);
      if (record?.order_id !== orderId) throw unexpectedResponse(answer.status);
      return record;
    },
  });
}

/** `listOrderContacts`: the additional contacts of the parcel for its delivery day. */
export function useOrderContacts(
  orderId: string,
  deliveryDate?: string,
  enabled = true,
): UseQueryResult<ContactListView> {
  const client = useApiClient();
  const day = calendarDateOf(deliveryDate);
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'contacts', orderId, day ?? null],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/orders/{id}/contacts', {
          params: {
            path: { id: orderId },
            query: { ...(day === undefined ? {} : { delivery_date: day }) },
          },
        }),
      );
      const list = parseContactList(answer.data);
      if (list === undefined) throw unexpectedResponse(answer.status);
      return list;
    },
  });
}

/** `getOrderContactException`, **read under `delivery.read`**: the hold, the sender's instructions and what became of each notice on each channel. A session without that key asks for nothing. */
export function useContactException(
  orderId: string,
  enabled = true,
): UseQueryResult<ContactExceptionView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'exception', orderId],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/orders/{id}/contact-exceptions', { params: { path: { id: orderId } } }),
      );
      const view = parseContactException(answer.data);
      if (view?.order_id !== orderId) throw unexpectedResponse(answer.status);
      return view;
    },
  });
}

export interface HeldParcelsParams {
  readonly hubId?: string;
  readonly category?: HeldCategory;
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

export const heldParcelsKey = ['dispatch', 'held'] as const;

function useHeldQuery<T>(
  params: HeldParcelsParams,
  select: (page: HeldPageView) => T,
): UseQueryResult<T> {
  const client = useApiClient();
  const { hubId, pageToken, enabled = true } = params;
  const category = HELD_CATEGORIES.find((each) => each === params.category);
  return useQuery({
    queryKey: [...heldParcelsKey, category ?? null, hubId ?? null, pageToken ?? null],
    enabled,
    ...NOT_KEPT,
    select,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/held-parcels', {
          params: {
            query: {
              ...(category === undefined ? {} : { category }),
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseHeldPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** `listHeldParcels`: every parcel held for a reason, each under one heading (`category`), the senior review's reason beside it. */
export const useHeldParcels = (params: HeldParcelsParams): UseQueryResult<HeldPageView> =>
  useHeldQuery(params, (page) => page);

/** The same read as the page type the work list draws (`nextPageToken`). */
export const useHeldWorkPage = (
  params: HeldParcelsParams,
): UseQueryResult<{
  readonly items: HeldPageView['items'];
  readonly nextPageToken: string | null;
}> => useHeldQuery(params, (page) => ({ items: page.items, nextPageToken: page.next_page_token }));

export interface RecipientSearchParams {
  /** What the officer typed: a name, an order's reference or an exact number. **It is sent in the body and kept nowhere else**: not in an address, a storage or a log. */
  readonly q: string;
  readonly hubId?: string;
  readonly runId?: string;
}

/**
 * `lookupRecords`, asked for the calls before departure alone: the parcels of a recipient found by name, order or exact number, in the hub and run the queue is narrowed to. The text is the body's `q`
 * (never a URL: a number typed in full must not travel in one), the answer says whether more parcels share a number than it lists (`recipient_calls_truncated`), and **only the recipient results are kept**:
 * the other kinds are the palette's. A text shorter than the server takes asks for nothing.
 */
export function useRecipientSearch(
  params: RecipientSearchParams,
): UseQueryResult<RecipientSearchView> {
  const client = useApiClient();
  const { hubId, runId } = params;
  const q = params.q.trim();
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'search', hubId ?? null, runId ?? null, q],
    enabled: q.length >= 2 && q.length <= 64,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.POST('/ops/lookup', {
          body: {
            q,
            ...(hubId === undefined ? {} : { hub_id: hubId }),
            ...(runId === undefined ? {} : { delivery_run_id: runId }),
          },
        }),
      );
      const found = parseRecipientSearch(answer.data);
      if (found === undefined) throw unexpectedResponse(answer.status);
      return found;
    },
  });
}

/**
 * The active reasons of a call that did not get through, **from the catalogue and never a list written here** (`listReasonDefinitions` narrowed to the recipient-contact domain and the pre-dispatch
 * checkpoint, which leaves `RECIPIENT_NOT_AT_LOCATION` out: it is the door's). Each carries whether its note is mandatory.
 */
export function useCallReasons(enabled = true): UseQueryResult<ReasonChoice[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'reasons'],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/reason-definitions', {
          params: { query: { domain: 'RECIPIENT_CONTACT', checkpoint: 'PRE_DISPATCH' } },
        }),
      );
      const reasons = parseReasons(answer.data);
      if (reasons === undefined) throw unexpectedResponse(answer.status);
      return reasons;
    },
  });
}

/** `getOrder`, **read under `pricing.read`** for the order's `ETag`, which `correctOrderRecipient` takes as `If-Match`. Asked for only when the officer applies a corrected number. */
export function useOrderToCorrect(
  orderId: string,
  enabled: boolean,
): UseQueryResult<OrderToCorrect> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'order-version', orderId],
    enabled,
    ...NOT_KEPT,
    queryFn: () => readOrderToCorrect(client, orderId),
  });
}

/**
 * The day's runs of a hub as the queue's run filter lists them (`listDeliveryRuns`, `dispatch.read`, one page of the day): a filter that narrows the queue to the parcels of one run. A session that
 * cannot read runs, or a day with none, leaves the filter with no run to offer and the queue as it is.
 */
export function useRunOptions(
  hubId: string | undefined,
  serviceDate: string,
  enabled = true,
): UseQueryResult<readonly RunOptionView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['dispatch', 'confirmation', 'run-options', hubId ?? null, serviceDate],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/delivery-runs', {
          params: {
            query: { service_date: serviceDate, ...(hubId === undefined ? {} : { hub_id: hubId }) },
          },
        }),
      );
      const options = parseRunOptions(answer.data);
      if (options === undefined) throw unexpectedResponse(answer.status);
      return options;
    },
  });
}
