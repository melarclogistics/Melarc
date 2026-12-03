import type {
  VendorAllowanceState,
  VendorOrganizationStatus,
} from '../platform/auth/vendor/vendor-vocabulary.js';

/**
 * What the derived answer of `getVendorOperationalEligibility` is made of (SLICE-008, S8.17; contract 5.127.0): the conditions the vendor's three records give today, read **separately** and
 * never folded into one flag (`AC-VENDOR-12`, master specification section 35.12.8). The fourth, a security or risk hold, is read through one boolean (S8.26) and **never disclosed**.
 */
export interface EligibilityFacts {
  /** The organisation's own standing: only an `ACTIVE` one books (`PENDING_SENIOR_OPS_REVIEW`, `REJECTED`, `SUSPENDED` and `TERMINATED` do not). */
  readonly operationalStatus: VendorOrganizationStatus;
  /** The financial standing (`vendor_financial_standing`); a vendor with no row has never been overdue. `OVERDUE` is a financial state and is **not** suspension (master specification section 29.5). */
  readonly financialStatus: 'GOOD' | 'OVERDUE';
  /** The account allowance, a flag of a Platform Admin's decision. */
  readonly allowanceState: VendorAllowanceState;
  /** Whether any security or risk hold on the vendor is open (S8.26, `MSC-DEC-414`): the fourth condition. **Never told as one**: it says only that the vendor may not book. */
  readonly securityHoldOpen: boolean;
}

/**
 * Whether a credit reservation exists in the commercial machine: **it does not** (`SLICE-001`'s gate resolves an order to `NO_VENDOR_CHARGE` or `PAYMENT_REQUIRED` from the vendor's portion alone, for every
 * vendor, and `CREDIT_RESERVED` has no builder: state-machines.md section 8). While it is false, `requiresPrepayment` is true for every vendor, **whatever the allowance flag says**, because the answer reports what the gate
 * does and never what a flag intends (D-08-10; the plan, S8.17). The constant is the one place that changes when the reservation is built, and a test holds the answer to it.
 */
export const CREDIT_RESERVATION_BUILT = false;

export interface VendorOperationalEligibilityView {
  readonly vendorOrganizationId: string;
  readonly mayCreatePickup: boolean;
  /** False while the vendor may not book, and while **any** security hold on it is open (`AC-VSUSP-18`): a vendor-paid order is not confirmed for one that may not book. */
  readonly mayConfirmVendorPaidOrder: boolean;
  readonly requiresPrepayment: boolean;
  readonly effectiveAt: string;
}

/** The lossy projection: two booleans and the moment they were true. No member says which condition holds. */
export function eligibilityOf(
  vendorOrganizationId: string,
  facts: EligibilityFacts,
  effectiveAt: Date,
  reservationBuilt: boolean = CREDIT_RESERVATION_BUILT,
): VendorOperationalEligibilityView {
  // An overdue vendor may still book (master specification, section on credit: new pickup requests continue); what it loses is credit, which `requiresPrepayment` already is for it.
  // An open security hold stops **new business** and nothing in flight (`AC-VSUSP-18`), and recovers only when the last hold is cleared (`AC-VSUSP-19`): the fact is one boolean, never the hold.
  const mayCreatePickup = facts.operationalStatus === 'ACTIVE' && !facts.securityHoldOpen;
  const creditUsable =
    reservationBuilt && facts.allowanceState === 'ENABLED' && facts.financialStatus === 'GOOD';
  return {
    vendorOrganizationId,
    mayCreatePickup,
    mayConfirmVendorPaidOrder: mayCreatePickup,
    requiresPrepayment: !creditUsable,
    effectiveAt: effectiveAt.toISOString(),
  };
}
