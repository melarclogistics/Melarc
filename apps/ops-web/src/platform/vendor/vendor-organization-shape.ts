import type { components } from '@melarc/api-client';

import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';
import { VENDOR_ORGANIZATION_STATUSES } from './vendor-shape';

/**
 * What the onboarding screens (SLICE-008, Milestone A) believe of a vendor's application, judged field by field before anything is drawn, as the account's are (`vendor-shape.ts`).
 * The contract gives the application's own facts, the two officers by name, **whether** a recovery phone and a recovery email were registered and which kind the approver chose, and
 * **never an address, a secret, a token or a link**: the guard reads those fields and no other, so a field a server should never send has nowhere to go.
 */
export type VendorOrganizationView = components['schemas']['VendorOrganization'];
export type VendorOrganizationStatus = VendorOrganizationView['operational_status'];
export type NewVendorOrganization = components['schemas']['VendorOrganizationCreate'];

export interface VendorOrganizationPageView {
  readonly items: readonly VendorOrganizationView[];
  readonly nextPageToken: string | null;
}

const MAX_PAGE_ITEMS = 100;
const MAX_TOKEN = 2048;

/** One application of the queue or the record, or nothing when it is not one the screens may show. */
export function parseVendorOrganization(body: unknown): VendorOrganizationView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const hubId = uuidOf(body.responsible_hub_id);
  const accountId = uuidOf(body.vendor_account_id);
  const legalName = lineOf(body.legal_name);
  const tradingName = optional(body.trading_name, lineOf);
  const contactPhone = optional(body.contact_phone, lineOf);
  const contactEmail = optional(body.contact_email, lineOf);
  const createdBy = uuidOf(body.created_by);
  const createdByName = optional(body.created_by_name, lineOf);
  const createdAt = instantOf(body.created_at);
  const decidedBy = optional(body.decided_by, uuidOf);
  const decidedByName = optional(body.decided_by_name, lineOf);
  const decidedAt = optional(body.decided_at, instantOf);
  const reason = optional(body.decision_reason, lineOf);
  const channel = body.delivery_channel ?? null;
  if (
    id === undefined ||
    hubId === undefined ||
    accountId === undefined ||
    legalName === undefined ||
    tradingName === undefined ||
    contactPhone === undefined ||
    contactEmail === undefined ||
    !isOneOf(VENDOR_ORGANIZATION_STATUSES, body.operational_status) ||
    createdBy === undefined ||
    createdByName === undefined ||
    createdAt === undefined ||
    decidedBy === undefined ||
    decidedByName === undefined ||
    decidedAt === undefined ||
    reason === undefined ||
    typeof body.has_recovery_phone !== 'boolean' ||
    typeof body.has_recovery_email !== 'boolean' ||
    (channel !== null && !isOneOf(['PHONE', 'EMAIL'] as const, channel))
  ) {
    return undefined;
  }
  return {
    id,
    responsible_hub_id: hubId,
    vendor_account_id: accountId,
    legal_name: legalName,
    trading_name: tradingName,
    contact_phone: contactPhone,
    contact_email: contactEmail,
    operational_status: body.operational_status,
    created_by: createdBy,
    created_by_name: createdByName,
    created_at: createdAt,
    decided_by: decidedBy,
    decided_by_name: decidedByName,
    decided_at: decidedAt,
    decision_reason: reason,
    has_recovery_phone: body.has_recovery_phone,
    has_recovery_email: body.has_recovery_email,
    delivery_channel: channel,
  };
}

/** A page of `listVendorOrganizations`. */
export function parseVendorOrganizationPage(body: unknown): VendorOrganizationPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS)
    return undefined;
  const items = body.items.map(parseVendorOrganization);
  const token = body.next_page_token;
  if (items.some((item) => item === undefined)) return undefined;
  if (
    token !== null &&
    (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN)
  )
    return undefined;
  return { items: items as VendorOrganizationView[], nextPageToken: token };
}
