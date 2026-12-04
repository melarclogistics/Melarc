import type { components } from '@melarc/api-client';

/**
 * Real-shaped answers of the vendor reads, for tests (S0.52b). Every field the contract requires is present and each value is synthetic. The
 * types are the contract's: nothing here describes the wire a second time.
 */
type VendorAccountBody = components['schemas']['VendorAccountSummary'];
type RegisteredDeviceBody = components['schemas']['RegisteredDevice'];
type VendorOrganizationBody = components['schemas']['VendorOrganization'];

export const VENDOR_ACCOUNT_ID = '7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
export const VENDOR_ORGANIZATION_ID = '8d9e0f1a-2b3c-4d4e-8f5a-6b7c8d9e0f1a';
export const VENDOR_HUB_ID = '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d';
export const MAKER_ID = '1a2b3c4d-5e6f-4a7b-8c8d-9e0f1a2b3c4d';
export const DECIDER_ID = '2b3c4d5e-6f70-4b8c-9d9e-0f1a2b3c4d5e';

export function vendorAccountFixture(
  overrides: Partial<VendorAccountBody> = {},
): VendorAccountBody {
  return {
    id: VENDOR_ACCOUNT_ID,
    account_identifier: 'K7M2Q9X4',
    vendor_organization_id: VENDOR_ORGANIZATION_ID,
    legal_name: 'Asante Fabrics Ltd',
    responsible_hub_id: VENDOR_HUB_ID,
    status: 'ACTIVE',
    operational_status: 'ACTIVE',
    credential_established: true,
    active_device_count: 1,
    has_recovery_email: true,
    has_recovery_phone: false,
    delivery_channel: 'EMAIL',
    ...overrides,
  };
}

/**
 * An approved application, as `getVendorOrganization` gives it: the business, the two officers by name, whether a phone and an email were registered and the kind the approver chose. It holds
 * no address of a recovery channel, no secret and no link, because the contract has no place for one.
 */
export function vendorOrganizationFixture(
  overrides: Partial<VendorOrganizationBody> = {},
): VendorOrganizationBody {
  return {
    id: VENDOR_ORGANIZATION_ID,
    responsible_hub_id: VENDOR_HUB_ID,
    vendor_account_id: VENDOR_ACCOUNT_ID,
    legal_name: 'Asante Fabrics Ltd',
    trading_name: 'Asante Fabrics',
    contact_phone: '+233240000000',
    contact_email: 'orders@asante.example',
    operational_status: 'ACTIVE',
    created_by: MAKER_ID,
    created_by_name: 'Efua Mensah',
    created_at: '2026-10-20T08:00:00Z',
    decided_by: DECIDER_ID,
    decided_by_name: 'Kojo Appiah',
    decided_at: '2026-10-20T08:30:00Z',
    decision_reason: null,
    has_recovery_phone: false,
    has_recovery_email: true,
    delivery_channel: 'EMAIL',
    ...overrides,
  };
}

/** An application that waits for an approver: nothing decided, no channel chosen. */
export function pendingOrganizationFixture(
  overrides: Partial<VendorOrganizationBody> = {},
): VendorOrganizationBody {
  return vendorOrganizationFixture({
    operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    decision_reason: null,
    has_recovery_phone: true,
    has_recovery_email: true,
    delivery_channel: null,
    ...overrides,
  });
}

export function vendorDeviceFixture(
  overrides: Partial<RegisteredDeviceBody> = {},
): RegisteredDeviceBody {
  return {
    id: '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
    principal_type: 'VENDOR',
    principal_id: VENDOR_ACCOUNT_ID,
    device_kind: 'VENDOR_BROWSER_CREDENTIAL',
    status: 'ACTIVE',
    registered_at: '2026-10-20T09:00:00Z',
    registered_by: null,
    ...overrides,
  };
}

type VendorEligibilityBody = components['schemas']['VendorOperationalEligibility'];

/** The derived answer of `getVendorOperationalEligibility` (SLICE-008, S8.17): the vendor may book, and what it owes is paid before dispatch, as it is for every vendor today. */
export function vendorEligibilityFixture(
  overrides: Partial<VendorEligibilityBody> = {},
): VendorEligibilityBody {
  return {
    vendorOrganizationId: VENDOR_ORGANIZATION_ID,
    mayCreatePickup: true,
    requiresPrepayment: true,
    effectiveAt: '2026-11-30T09:00:00Z',
    ...overrides,
  };
}
