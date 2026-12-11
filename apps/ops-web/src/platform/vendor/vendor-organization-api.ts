import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import type { ApiClient } from '../api/api-client';
import { useApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import {
  parseVendorOrganization,
  parseVendorOrganizationPage,
  type NewVendorOrganization,
  type VendorOrganizationPageView,
  type VendorOrganizationStatus,
  type VendorOrganizationView,
} from './vendor-organization-shape';

/**
 * The reads and the two acts of a vendor's application (SLICE-008, Milestone A), judged before they are believed (`vendor-organization-shape.ts`). As the account reads, none is read again
 * on focus or reconnect, and nothing is kept once the screen lets go (`gcTime: 0`), so the version a decision takes is always the one just read; a reload, another browser and another
 * officer's session find the same application, because nothing of it is kept in the browser.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface VendorOrganizationListParams {
  readonly status?: VendorOrganizationStatus;
  readonly hubId?: string;
  /** Matches the legal name, the trading name or the account identifier. Blank is no search. */
  readonly q?: string;
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

/** `listVendorOrganizations`: a page of the applications of the hubs the session's grant reaches, oldest first, scoped by the server. */
export function useVendorOrganizations(
  params: VendorOrganizationListParams,
): UseQueryResult<VendorOrganizationPageView> {
  const client = useApiClient();
  const { status, hubId, q, pageToken, enabled = true } = params;
  const search = q?.trim() ?? '';
  return useQuery({
    queryKey: [
      'vendor-organizations',
      'list',
      status ?? null,
      hubId ?? null,
      search,
      pageToken ?? null,
    ],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendor-organizations', {
          params: {
            query: {
              ...(status === undefined ? {} : { operational_status: status }),
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(search === '' ? {} : { q: search }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseVendorOrganizationPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/** An application and the version the decision on it takes: the `ETag` of this read, exactly as the server sent it. */
export interface VendorOrganizationRecord {
  readonly organization: VendorOrganizationView;
  readonly etag: string;
}

/** `getVendorOrganization`. An application with no version cannot be decided, and another application than the one asked for is not the answer. */
export function useVendorOrganization(
  id: string,
  enabled = true,
): UseQueryResult<VendorOrganizationRecord> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['vendor-organizations', 'record', id],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendor-organizations/{id}', { params: { path: { id } } }),
      );
      const organization = parseVendorOrganization(answer.data);
      const isTheOneAskedFor = organization?.id.toLowerCase() === id.toLowerCase();
      if (organization === undefined || !isTheOneAskedFor || answer.etag === undefined) {
        throw unexpectedResponse(answer.status);
      }
      return { organization, etag: answer.etag };
    },
  });
}

/** `createVendorOrganization`: the application, made awaiting approval. The answer holds no address and no secret. */
export async function createVendorOrganization(
  client: ApiClient,
  body: NewVendorOrganization,
  idempotencyKey: string,
): Promise<VendorOrganizationView> {
  const answer = answerOf(
    await client.POST('/vendor-organizations', {
      params: { header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const organization = parseVendorOrganization(answer.data);
  if (organization === undefined) throw unexpectedResponse(answer.status);
  return organization;
}

/**
 * `correctVendorContact`: the business contact the body names (a value to set, `null` to remove one; at least one named) with the reason, on the version of the organisation the page read, answered with the record as it now is.
 * It never reaches the recovery channel of the vendor's sign-in: that is another act's.
 */
export async function correctVendorContact(
  client: ApiClient,
  id: string,
  version: string,
  body: {
    readonly contact_phone?: string | null;
    readonly contact_email?: string | null;
    readonly reason: string;
  },
): Promise<VendorOrganizationView> {
  const answer = answerOf(
    await client.PATCH('/vendor-organizations/{id}/contact', {
      params: { path: { id }, header: { 'If-Match': version } },
      body,
    }),
  );
  const organization = parseVendorOrganization(answer.data);
  if (organization === undefined) throw unexpectedResponse(answer.status);
  return organization;
}

export type VendorDecision =
  | { readonly approved: true; readonly deliveryChannel: 'PHONE' | 'EMAIL' }
  | { readonly approved: false; readonly reason: string };

/** `decideVendorOrganization`: approve the application with the kind of channel chosen, or reject it with a reason, on the version the page read. */
export async function decideVendorOrganization(
  client: ApiClient,
  id: string,
  version: string,
  decision: VendorDecision,
): Promise<VendorOrganizationView> {
  const answer = answerOf(
    await client.POST('/vendor-organizations/{id}/decision', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: decision.approved
        ? { approved: true, delivery_channel: decision.deliveryChannel }
        : { approved: false, reason: decision.reason },
    }),
  );
  const organization = parseVendorOrganization(answer.data);
  if (organization === undefined) throw unexpectedResponse(answer.status);
  return organization;
}
