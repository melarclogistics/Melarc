import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient, type ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';

/**
 * A vendor's account allowance (SLICE-008, Milestone C; contract 5.128.0; the Product Owner's decision of 30 November 2026, D-08-10 option (b)): where it stands and the two acts that move it, each judged before it is
 * believed. **It records a decision and changes no order**: nothing here reads or sends an amount, a limit or an order, and the answer says nothing of credit. The acts are sent on the version read (`If-Match`).
 */
export const ALLOWANCE_STATES = ['DISABLED_PREPAYMENT_ONLY', 'ENABLED'] as const;

export interface VendorAllowanceView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: (typeof ALLOWANCE_STATES)[number];
  readonly decided_at: string | null;
  readonly reason: string | null;
  readonly version: string;
}

/** The allowance of the organisation asked about, or `undefined` for any answer that is not one (another organisation's, a state that is not one of the two, no version). */
export function parseVendorAllowance(
  body: unknown,
  organisationId: string,
): VendorAllowanceView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const owner = uuidOf(body.vendor_organization_id);
  const state = body.state;
  const decidedAt = optional(body.decided_at, instantOf);
  const reason = optional(body.reason, lineOf);
  if (
    id === undefined ||
    owner?.toLowerCase() !== organisationId.toLowerCase() ||
    !isOneOf(ALLOWANCE_STATES, state) ||
    decidedAt === undefined ||
    reason === undefined ||
    typeof body.version !== 'string' ||
    body.version.length === 0 ||
    body.version.length > 200
  ) {
    return undefined;
  }
  return {
    id,
    vendor_organization_id: owner,
    state,
    decided_at: decidedAt,
    reason,
    version: body.version,
  };
}

/** `getVendorAllowance`: read only by a holder of an allowance key, so the version an act takes is the one just read (nothing is kept). */
export function useVendorAllowance(
  organisationId: string,
  enabled: boolean,
): UseQueryResult<VendorAllowanceView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['vendors', 'allowance', organisationId],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendor-organizations/{id}/allowance', {
          params: { path: { id: organisationId } },
        }),
      );
      const allowance = parseVendorAllowance(answer.data, organisationId);
      if (allowance === undefined) throw unexpectedResponse(answer.status);
      return allowance;
    },
  });
}

/** What the eligibility says, as far as this screen shows it: whether the vendor may book, and whether what it owes is paid before dispatch. Nothing about why. */
export interface VendorEligibilityView {
  readonly mayCreatePickup: boolean;
  readonly requiresPrepayment: boolean;
}

export function parseEligibility(
  body: unknown,
  organisationId: string,
): VendorEligibilityView | undefined {
  if (!isRecord(body)) return undefined;
  const owner = uuidOf(body.vendorOrganizationId);
  if (
    owner?.toLowerCase() !== organisationId.toLowerCase() ||
    typeof body.mayCreatePickup !== 'boolean' ||
    typeof body.requiresPrepayment !== 'boolean'
  ) {
    return undefined;
  }
  return { mayCreatePickup: body.mayCreatePickup, requiresPrepayment: body.requiresPrepayment };
}

/** `getVendorOperationalEligibility`: the derived yes/no, read for a holder of `vendor.read`. */
export function useVendorEligibility(
  organisationId: string,
  enabled: boolean,
): UseQueryResult<VendorEligibilityView> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['vendors', 'eligibility', organisationId],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendors/{id}/operational-eligibility', {
          params: { path: { id: organisationId } },
        }),
      );
      const eligibility = parseEligibility(answer.data, organisationId);
      if (eligibility === undefined) throw unexpectedResponse(answer.status);
      return eligibility;
    },
  });
}

/** `enableVendorAllowance` and `disableVendorAllowance`: the decision with its reason, on the version read. */
export async function decideAllowance(
  client: ApiClient,
  organisationId: string,
  direction: 'enable' | 'disable',
  version: string,
  reason: string,
): Promise<VendorAllowanceView> {
  const options = {
    params: { path: { id: organisationId }, header: { 'If-Match': version } },
    body: { reason },
  };
  const answer = answerOf(
    direction === 'enable'
      ? await client.POST('/vendor-organizations/{id}/allowance/enable', options)
      : await client.POST('/vendor-organizations/{id}/allowance/disable', options),
  );
  const allowance = parseVendorAllowance(answer.data, organisationId);
  if (allowance === undefined) throw unexpectedResponse(answer.status);
  return allowance;
}
