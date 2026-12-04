/**
 * The closed sets of the vendor's identity records (domain-model.md section 6.8 `VendorAccount`, `VendorCredential`, `RegisteredDevice`;
 * section 6.16 `VendorOrganization`; SECURITY_DESIGN.md section 13.7a). The tables repeat each set as a CHECK, built from these constants,
 * so the code and the database cannot drift apart. They live in `platform/auth` because the credential services read them; the tables
 * themselves are the vendor domain's (`src/vendor/`), which imports these and never the reverse.
 */

/** `VendorOrganization.operational_status` (state-machines.md section 14, the states fixed from section 36.12). */
export const VENDOR_ORGANIZATION_STATUSES = [
  'CREATED_BY_OPS',
  'PENDING_SENIOR_OPS_REVIEW',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'TERMINATED',
] as const;
export type VendorOrganizationStatus = (typeof VENDOR_ORGANIZATION_STATUSES)[number];

/** The organisation states that have been decided by a reviewer: everything but the two before the decision. */
export const DECIDED_ORGANIZATION_STATUSES = [
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
  'TERMINATED',
] as const;

/**
 * The organisation states in which its account may recover a credential (credential-recovery.md section 5.7; Product decision of
 * 9 October 2026): `ACTIVE` and `SUSPENDED`. `REJECTED` and `TERMINATED` are terminal, and the two before the decision can hold no
 * credential.
 */
export const RECOVERABLE_ORGANIZATION_STATUSES: readonly VendorOrganizationStatus[] = [
  'ACTIVE',
  'SUSPENDED',
];

/** `VendorAccount.status`: credential and session standing, which is not the organisation's operational approval. */
export const VENDOR_ACCOUNT_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;
export type VendorAccountStatus = (typeof VENDOR_ACCOUNT_STATUSES)[number];

/**
 * `VendorAccountAllowance.state` (domain-model.md section 6.16): every organisation has exactly one row, from its creation, `DISABLED_PREPAYMENT_ONLY` until a Platform Admin
 * decides otherwise (SLICE-008 Milestone C). "No decision yet" and "deliberately disabled" are the same safe state.
 */
export const VENDOR_ALLOWANCE_STATES = ['DISABLED_PREPAYMENT_ONLY', 'ENABLED'] as const;
export type VendorAllowanceState = (typeof VENDOR_ALLOWANCE_STATES)[number];

/** `VendorCredential.delivery_channel`: the registered channel a setup grant, a recovery link and a device grant go by. */
export const VENDOR_DELIVERY_CHANNELS = ['PHONE', 'EMAIL'] as const;
export type VendorDeliveryChannel = (typeof VENDOR_DELIVERY_CHANNELS)[number];

/**
 * The account identifier (SECURITY_DESIGN.md section 13.7a): eight characters of `23456789ABCDEFGHJKMNPQRSTUVWXYZ` (31 symbols, no 0, O, 1,
 * I or L), stored upper case and compared without regard to case. **Not a secret and not a control.**
 */
export const ACCOUNT_IDENTIFIER_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const ACCOUNT_IDENTIFIER_LENGTH = 8;
export const ACCOUNT_IDENTIFIER_PATTERN = '^[2-9A-HJKMNP-Z]{8}$';
const ACCOUNT_IDENTIFIER = new RegExp(ACCOUNT_IDENTIFIER_PATTERN);

/**
 * The canonical form of an identifier as a person types it: trimmed and upper-cased, and the identifier only when what is left is one.
 * Nothing else is folded: an `O` typed for a `0` is not an identifier, because neither is in the alphabet.
 */
export function canonicalAccountIdentifier(typed: string): string | undefined {
  const canonical = typed.trim().toUpperCase();
  return ACCOUNT_IDENTIFIER.test(canonical) ? canonical : undefined;
}

/** `RegisteredDevice.status` (domain-model.md section 6.8): both non-active states are terminal, and `REVOKED` never becomes `REPLACED`. */
export const DEVICE_STATUSES = ['ACTIVE', 'REPLACED', 'REVOKED'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

/**
 * The device kinds and the principal types that hold one: the vendor's browser credential (S0.47) and the rider's hardware-backed key pair
 * (S0.53, migration 0040). `registered_device` is one table for both, as the domain model has it, and each kind has its own shape.
 */
export const BUILT_DEVICE_KINDS = ['VENDOR_BROWSER_CREDENTIAL', 'RIDER_ANDROID_KEYPAIR'] as const;
export const BUILT_DEVICE_PRINCIPAL_TYPES = ['VENDOR', 'RIDER'] as const;

/** The SHA-256 of a device credential's 32 decoded bytes (`TokenService.hash`): what the table keeps. */
export const DEVICE_CREDENTIAL_HASH_BYTES = 32;

/**
 * The four grounds of a suspension (PROJECT_MASTER_SPECIFICATION.md section 29.6, `MSC-DEC-168` to `-169`): *four starting grounds categories*, a closed set, and no fifth is created without a
 * decision (SLICE-008, Milestone D).
 */
export const VENDOR_SUSPENSION_GROUNDS = [
  'NON_PAYMENT_OVERDUE',
  'SUSPECTED_FRAUD_OR_ABUSE',
  'SAFETY_OR_LEGAL_VIOLATION',
  'REPEATED_SERVICE_QUALITY_FAILURE',
] as const;
export type VendorSuspensionGrounds = (typeof VENDOR_SUSPENSION_GROUNDS)[number];

/** `VendorSuspensionHold.state` (domain-model.md section 6.17; state-machines.md section 14, section 36.12). */
export const VENDOR_HOLD_STATES = ['HELD', 'RESUMED', 'AUTHORIZED_EXCEPTION_DISPOSITION'] as const;
export type VendorHoldState = (typeof VENDOR_HOLD_STATES)[number];

/** `SecurityRiskHold.state` (state-machines.md section 21, `MSC-DEC-414`). */
export const SECURITY_HOLD_STATES = ['OPEN', 'CLEARED'] as const;
export type SecurityHoldState = (typeof SECURITY_HOLD_STATES)[number];

/**
 * The tier of the authority that made or lifted a suspension: a hub's Senior Ops (`S`) or a Platform Admin (`P`). **A suspension is lifted by its own tier or higher** (`MSC-DEC-397`: a Platform Admin
 * suspension only a Platform Admin lifts), which the domain model has no field for: the record of a suspension keeps it.
 */
export const SUSPENDER_TIERS = ['S', 'P'] as const;
export type SuspenderTier = (typeof SUSPENDER_TIERS)[number];

/**
 * The acts of vendor administration that decide on a record the officer read first (SLICE-008, S8.30): each can be refused because the record is no longer as it was read, and the refusal is counted under the
 * act (`vendor_decision_conflicts_total{act}`). A closed set: the label of a metric is never an identifier.
 */
export const VENDOR_DECISION_ACTS = [
  'APPLICATION',
  'ALLOWANCE',
  'SUSPENSION',
  'REACTIVATION',
  'TERMINATION',
  'HELD_ITEM',
  'ESCALATION',
] as const;
export type VendorDecisionAct = (typeof VENDOR_DECISION_ACTS)[number];

/** What a suspension did with the vendor's orders (`vendor_suspensions_total{result}`): it held at least one item, or it held none. */
export const VENDOR_SUSPENSION_RESULTS = ['HELD_ITEMS', 'HELD_NOTHING'] as const;
export type VendorSuspensionResult = (typeof VENDOR_SUSPENSION_RESULTS)[number];

/**
 * The rules the database gives when it refuses an escalation for want of a notice that is part of the rule (`melarc.record_escalation_notices`, migration 0155), and `OTHER` for any refusal it gives
 * without one of them (`vendor_escalations_refused_total{rule}`).
 */
export const ESCALATION_NOTICE_RULES = [
  'vendor_no_contact',
  'recipient_no_number',
  'notice_not_recorded',
  'OTHER',
] as const;
export type EscalationNoticeRule = (typeof ESCALATION_NOTICE_RULES)[number];
