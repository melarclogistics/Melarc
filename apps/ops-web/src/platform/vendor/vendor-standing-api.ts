import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient, type ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';
import { parseVendorOrganization } from './vendor-organization-shape';
import type { VendorOrganizationView } from './vendor-organization-shape';

/**
 * The standing of a vendor beyond its approval (SLICE-008, Milestone D; contract 5.131.0): the acts that suspend it, lift the suspension and end the relationship, the worklist of the items a hub holds for it and the
 * security holds a Platform Admin opens and clears. **Each answer is judged before it is believed**, and the page decides nothing: the version an act is sent on is the one just read, and a stale one is refused.
 *
 * - A suspension changes no order, price or amount owed, and a held item **never carries the suspension's reason or its maker** (the worklist's columns, D-08-11): `parseHeldItem` has no place for either.
 * - A security hold is told to a Platform Admin alone and never to the vendor or to a hub's officer.
 */
export const SUSPENSION_GROUNDS = [
  'NON_PAYMENT_OVERDUE',
  'SUSPECTED_FRAUD_OR_ABUSE',
  'SAFETY_OR_LEGAL_VIOLATION',
  'REPEATED_SERVICE_QUALITY_FAILURE',
] as const;
export type SuspensionGrounds = (typeof SUSPENSION_GROUNDS)[number];

/** The four grounds, in the words of the screen (master specification section 29.6). */
export const GROUNDS_WORDS: Readonly<Record<SuspensionGrounds, string>> = {
  NON_PAYMENT_OVERDUE: 'Non-payment, overdue beyond policy',
  SUSPECTED_FRAUD_OR_ABUSE: 'Suspected fraud or abuse',
  SAFETY_OR_LEGAL_VIOLATION: 'A safety or legal violation',
  REPEATED_SERVICE_QUALITY_FAILURE: 'Repeated service-quality failure',
};

async function organisationFrom(answer: {
  readonly data: unknown;
  readonly status: number;
}): Promise<VendorOrganizationView> {
  const organization = parseVendorOrganization(answer.data);
  if (organization === undefined) throw unexpectedResponse(answer.status);
  return await Promise.resolve(organization);
}

/** `suspendVendor`: one of the four grounds and a reason, on the version of the organisation the page read. */
export async function suspendVendor(
  client: ApiClient,
  id: string,
  version: string,
  body: { readonly grounds: SuspensionGrounds; readonly reason: string },
): Promise<VendorOrganizationView> {
  return organisationFrom(
    answerOf(
      await client.POST('/vendor-organizations/{id}/suspension', {
        params: { path: { id }, header: { 'If-Match': version } },
        body,
      }),
    ),
  );
}

/** `reactivateVendor`: lifts the suspension and resumes every held item in one act, with a reason. */
export async function reactivateVendor(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<VendorOrganizationView> {
  return organisationFrom(
    answerOf(
      await client.POST('/vendor-organizations/{id}/suspension/lift', {
        params: { path: { id }, header: { 'If-Match': version } },
        body: { reason },
      }),
    ),
  );
}

/** `terminateVendor`: ends the relationship, not the debt. */
export async function terminateVendor(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<VendorOrganizationView> {
  return organisationFrom(
    answerOf(
      await client.POST('/vendor-organizations/{id}/termination', {
        params: { path: { id }, header: { 'If-Match': version } },
        body: { reason },
      }),
    ),
  );
}

const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export const HOLD_STATES = ['HELD', 'RESUMED', 'AUTHORIZED_EXCEPTION_DISPOSITION'] as const;

/** What the hub that answers for an item reads of it (`HeldItem`): **no reason and no maker**. */
export interface HeldItemView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly vendor_name: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly responsible_hub_id: string;
  readonly custody_location: string | null;
  readonly state: (typeof HOLD_STATES)[number];
  readonly grounds: SuspensionGrounds;
  readonly held_since: string;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly version: string;
}

export function parseHeldItem(body: unknown): HeldItemView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const organisation = uuidOf(body.vendor_organization_id);
  const order = uuidOf(body.order_id);
  const hub = uuidOf(body.responsible_hub_id);
  const name = lineOf(body.vendor_name);
  const code = lineOf(body.order_code);
  const heldSince = instantOf(body.held_since);
  const custody = optional(body.custody_location, lineOf);
  const decidedAt = optional(body.decided_at, instantOf);
  const decisionReason = optional(body.decision_reason, lineOf);
  if (
    id === undefined ||
    organisation === undefined ||
    order === undefined ||
    hub === undefined ||
    name === undefined ||
    code === undefined ||
    heldSince === undefined ||
    custody === undefined ||
    decidedAt === undefined ||
    decisionReason === undefined ||
    !isOneOf(HOLD_STATES, body.state) ||
    !isOneOf(SUSPENSION_GROUNDS, body.grounds) ||
    typeof body.version !== 'string' ||
    body.version.length === 0 ||
    body.version.length > 200
  ) {
    return undefined;
  }
  return {
    id,
    vendor_organization_id: organisation,
    vendor_name: name,
    order_id: order,
    order_code: code,
    responsible_hub_id: hub,
    custody_location: custody,
    state: body.state,
    grounds: body.grounds,
    held_since: heldSince,
    decided_at: decidedAt,
    decision_reason: decisionReason,
    version: body.version,
  };
}

const MAX_HELD_ITEMS = 100;

/** `listVendorSuspensionHolds`: the held items the caller's hubs answer for, one page of the oldest. A page the server does not give whole is a failed read. */
export function useHeldItems(
  state: (typeof HOLD_STATES)[number],
  enabled: boolean,
): UseQueryResult<readonly HeldItemView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['vendor-suspension-holds', 'list', state],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendor-suspension-holds', {
          params: { query: { state, page_size: MAX_HELD_ITEMS } },
        }),
      );
      const body: unknown = answer.data;
      if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_HELD_ITEMS) {
        throw unexpectedResponse(answer.status);
      }
      const items: HeldItemView[] = [];
      for (const entry of body.items as unknown[]) {
        const item = parseHeldItem(entry);
        if (item === undefined) throw unexpectedResponse(answer.status);
        items.push(item);
      }
      return items;
    },
  });
}

/** `decideHeldParcelDisposition` with `CONTINUE_HOLD` and a reason, on the version of the item as it was read. The return to the vendor is not offered: its record is a later slice's. */
export async function continueHold(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<HeldItemView> {
  const answer = answerOf(
    await client.POST('/vendor-suspension-holds/{id}/disposition', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { outcome: 'CONTINUE_HOLD', reason },
    }),
  );
  const item = parseHeldItem(answer.data);
  if (item === undefined) throw unexpectedResponse(answer.status);
  return item;
}

/**
 * `escalateHeldParcel` (SLICE-008, S8.23): Platform Admin approves an exception for a held item, on the version of the item as it was read, with a reason. **The server writes the notices the rule requires in the same
 * transaction** (to the vendor’s business contact and, where a delivery attempt had started, to the recipient) and refuses the whole act, `NOTIFICATION_FAILED`, when one of them cannot be recorded. The answer is the
 * item, which says nothing of the notices: the page does not claim they were sent.
 */
export async function escalateHeldItem(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<HeldItemView> {
  const answer = answerOf(
    await client.POST('/vendor-suspension-holds/{id}/escalate', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  const item = parseHeldItem(answer.data);
  if (item === undefined) throw unexpectedResponse(answer.status);
  return item;
}

export const SECURITY_HOLD_STATES = ['OPEN', 'CLEARED'] as const;

/** A security hold as a Platform Admin reads it. */
export interface SecurityHoldView {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: (typeof SECURITY_HOLD_STATES)[number];
  readonly opened_at: string;
  readonly open_reason: string;
  readonly cleared_at: string | null;
  readonly clear_reason: string | null;
}

export function parseSecurityHold(
  body: unknown,
  organisationId: string,
): SecurityHoldView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const owner = uuidOf(body.vendor_organization_id);
  const openedAt = instantOf(body.opened_at);
  const openReason = lineOf(body.open_reason);
  const clearedAt = optional(body.cleared_at, instantOf);
  const clearReason = optional(body.clear_reason, lineOf);
  if (
    id === undefined ||
    owner?.toLowerCase() !== organisationId.toLowerCase() ||
    openedAt === undefined ||
    openReason === undefined ||
    clearedAt === undefined ||
    clearReason === undefined ||
    !isOneOf(SECURITY_HOLD_STATES, body.state)
  ) {
    return undefined;
  }
  return {
    id,
    vendor_organization_id: owner,
    state: body.state,
    opened_at: openedAt,
    open_reason: openReason,
    cleared_at: clearedAt,
    clear_reason: clearReason,
  };
}

/** `listSecurityRiskHolds`: every hold on one vendor, open and cleared, for an all-hub reader of vendors. */
export function useSecurityHolds(
  organisationId: string,
  enabled: boolean,
): UseQueryResult<readonly SecurityHoldView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['vendor-organizations', 'security-holds', organisationId],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/vendor-organizations/{id}/security-holds', {
          params: { path: { id: organisationId }, query: { page_size: 100 } },
        }),
      );
      const body: unknown = answer.data;
      if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > 100) {
        throw unexpectedResponse(answer.status);
      }
      const holds: SecurityHoldView[] = [];
      for (const entry of body.items as unknown[]) {
        const hold = parseSecurityHold(entry, organisationId);
        if (hold === undefined) throw unexpectedResponse(answer.status);
        holds.push(hold);
      }
      return holds;
    },
  });
}

/** `openSecurityRiskHold`: under a key of its own, so that a lost answer sent again opens one hold. */
export async function openSecurityHold(
  client: ApiClient,
  organisationId: string,
  reason: string,
  idempotencyKey: string,
): Promise<SecurityHoldView> {
  const answer = answerOf(
    await client.POST('/vendor-organizations/{id}/security-holds', {
      params: { path: { id: organisationId }, header: { 'Idempotency-Key': idempotencyKey } },
      body: { reason },
    }),
  );
  const hold = parseSecurityHold(answer.data, organisationId);
  if (hold === undefined) throw unexpectedResponse(answer.status);
  return hold;
}

/** `clearSecurityRiskHold`, with a reason and under a key of its own. */
export async function clearSecurityHold(
  client: ApiClient,
  organisationId: string,
  id: string,
  reason: string,
  idempotencyKey: string,
): Promise<SecurityHoldView> {
  const answer = answerOf(
    await client.POST('/security-holds/{id}/clear', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey } },
      body: { reason },
    }),
  );
  const hold = parseSecurityHold(answer.data, organisationId);
  if (hold === undefined) throw unexpectedResponse(answer.status);
  return hold;
}
