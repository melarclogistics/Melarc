import type { StatusMap } from '../../../components/ui/status-badge/StatusBadge';
import type {
  VendorOrganizationStatus,
  VendorOrganizationView,
} from '../../../platform/vendor/vendor-organization-shape';
import type {
  RegisteredDeviceView,
  VendorAccountStatus,
  VendorAccountView,
} from '../../../platform/vendor/vendor-shape';

/** How the vendor screens (S0.52b) name what an account is, in words and never by a code or an id. */
export const VENDOR_STATUS_MAP: StatusMap<VendorAccountStatus> = {
  ACTIVE: { tone: 'success', label: 'Active' },
  SUSPENDED: { tone: 'warning', label: 'Suspended' },
};

/**
 * Where a vendor's **application** stands (SLICE-008): the organisation's own status, said apart from its account's. An account can be `ACTIVE` while its application waits, so no screen draws
 * one badge for both. `CREATED_BY_OPS` is the instant of creation and is never left at rest (state-machines.md section 24): it has words so that a status the portal has no words for is
 * never drawn as it came, and no record is read in it.
 */
export const VENDOR_APPLICATION_MAP: StatusMap<VendorOrganizationStatus> = {
  CREATED_BY_OPS: { tone: 'neutral', label: 'Just created' },
  PENDING_SENIOR_OPS_REVIEW: { tone: 'warning', label: 'Awaiting approval' },
  ACTIVE: { tone: 'success', label: 'Active' },
  REJECTED: { tone: 'danger', label: 'Rejected' },
  SUSPENDED: { tone: 'warning', label: 'Suspended' },
  TERMINATED: { tone: 'neutral', label: 'Terminated' },
};

/** The application in one sentence under the title of its record: where it stands and what stands in the way, in plain words. */
export function applicationSentence(status: VendorOrganizationStatus): string {
  switch (status) {
    case 'CREATED_BY_OPS':
      return 'This application was just made.';
    case 'PENDING_SENIOR_OPS_REVIEW':
      return 'This application is waiting for an approver. The vendor cannot sign in until it is approved.';
    case 'ACTIVE':
      return 'This application is approved.';
    case 'REJECTED':
      return 'This application was rejected. A rejection is final: a new application is a new vendor.';
    case 'SUSPENDED':
      return 'This vendor is suspended.';
    case 'TERMINATED':
      return 'This vendor was terminated.';
  }
}

/**
 * Why a vendor cannot be booked for, by where its application stands (the booking form's vendor picker, SLICE-008): only an `ACTIVE` application is chosen. The server refuses a booking for
 * any other independently; this is the words beside the choice that is not offered.
 */
export function bookingUnavailableSentence(status: VendorOrganizationStatus): string | undefined {
  switch (status) {
    case 'ACTIVE':
      return undefined;
    case 'PENDING_SENIOR_OPS_REVIEW':
      return 'Awaiting approval. It can be booked once an approver approves it.';
    case 'REJECTED':
      return 'Rejected. A rejected vendor cannot be booked.';
    case 'SUSPENDED':
      return 'Suspended. It cannot be booked while it is suspended.';
    case 'TERMINATED':
      return 'Terminated. A terminated vendor cannot be booked.';
    case 'CREATED_BY_OPS':
      return 'Just created. It cannot be booked yet.';
  }
}

/** Which kinds of setup channel the vendor registered: said, never shown (no number and no address is ever drawn). */
export function registeredKindsSentence(
  organization: Pick<VendorOrganizationView, 'has_recovery_phone' | 'has_recovery_email'>,
): string {
  if (organization.has_recovery_phone && organization.has_recovery_email)
    return 'A phone and an email';
  if (organization.has_recovery_phone) return 'A phone';
  if (organization.has_recovery_email) return 'An email';
  return 'None';
}

export const DEVICE_STATUS_MAP: StatusMap<RegisteredDeviceView['status']> = {
  ACTIVE: { tone: 'success', label: 'Active' },
  REVOKED: { tone: 'neutral', label: 'Revoked' },
  REPLACED: { tone: 'neutral', label: 'Replaced' },
};

/** Whether the vendor has set its shared secret: said, never shown (the secret is never represented). */
export const secretSentence = (account: VendorAccountView): string =>
  account.credential_established ? 'Set' : 'Not set yet';

/** Where its links go, by kind: never the address (the screen has nowhere to show one). */
export function channelSentence(account: Pick<VendorAccountView, 'delivery_channel'>): string {
  if (account.delivery_channel === 'EMAIL') return 'Its registered email';
  if (account.delivery_channel === 'PHONE') return 'Its registered phone';
  return 'None chosen yet';
}

/**
 * Who registered a browser (AC-SLICE-000-15): a browser the vendor registered itself is the organisation's act, never a person's, because the
 * account is shared; one an officer registered is Melarc's. No screen names an individual of the vendor.
 */
export const registeredBySentence = (
  device: RegisteredDeviceView,
  account: VendorAccountView,
): string =>
  device.registered_by === null || device.registered_by === undefined
    ? account.legal_name
    : 'Melarc';
