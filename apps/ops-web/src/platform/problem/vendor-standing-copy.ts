import type { CopyRule } from './problem-copy';

/**
 * The words of the acts on a vendor's standing beyond its approval (SLICE-008, Milestone D): suspending it, lifting the suspension, ending the relationship, continuing or escalating a held item and opening and clearing a security hold.
 * Keyed by operation, context and code like the rest of the table, and **drafts for the Product Owner to approve**. Each says what happened and what the person can do, in the interface's voice: no apology, no
 * blame, no value the person typed, nothing about a role or a key, and **nothing that promises a return, a refund or a recall**: a suspension holds what Melarc holds and changes no order, price or amount owed.
 */
const VENDOR_GONE =
  'This vendor could not be found. It may have been removed: read the record again.';
const OTHER_HUB = 'This vendor is answered for by a hub your account does not work in.';
const NEEDS_REASON = 'Say why. A reason is needed for this.';
const REASON_REFUSED =
  'The reason was not accepted. Use one line of at most 1000 characters, with no email address or phone number in it.';

const reasonRules = (operation: string): CopyRule[] => [
  { operation, code: 'REASON_REQUIRED', text: NEEDS_REASON },
  { operation, code: 'VALIDATION_FAILED', context: 'reason', text: REASON_REFUSED },
];

export const VENDOR_STANDING_COPY: readonly CopyRule[] = [
  // Suspending.
  {
    operation: 'suspendVendor',
    code: 'PERMISSION_DENIED',
    text: 'This vendor is answered for by a hub your account does not work in, or your account can’t suspend a vendor. Ask an administrator for access.',
  },
  { operation: 'suspendVendor', code: 'NOT_FOUND', text: VENDOR_GONE },
  {
    operation: 'suspendVendor',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: the vendor changed after you opened it, or is not active. Read the record again.',
  },
  ...reasonRules('suspendVendor'),
  {
    operation: 'suspendVendor',
    code: 'VALIDATION_FAILED',
    context: 'grounds',
    text: 'Choose one of the four grounds.',
  },
  {
    operation: 'suspendVendor',
    code: 'VALIDATION_FAILED',
    text: 'The suspension was not accepted. Choose the grounds, give a reason and try again.',
  },

  // Lifting the suspension.
  { operation: 'reactivateVendor', code: 'PERMISSION_DENIED', text: OTHER_HUB },
  {
    operation: 'reactivateVendor',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'This suspension was made by a higher authority, so only that authority can lift it.',
  },
  { operation: 'reactivateVendor', code: 'NOT_FOUND', text: VENDOR_GONE },
  {
    operation: 'reactivateVendor',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: the vendor changed after you opened it, or is not suspended. Read the record again.',
  },
  ...reasonRules('reactivateVendor'),

  // Ending the relationship.
  {
    operation: 'terminateVendor',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t end a vendor’s relationship. Ask an administrator for access.',
  },
  { operation: 'terminateVendor', code: 'NOT_FOUND', text: VENDOR_GONE },
  {
    operation: 'terminateVendor',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed. A relationship ends only for a suspended vendor with no item still held, and the vendor may have changed after you opened it. Read the record again.',
  },
  ...reasonRules('terminateVendor'),

  // A held item.
  {
    operation: 'decideHeldParcelDisposition',
    code: 'PERMISSION_DENIED',
    text: 'This item is answered for by a hub your account does not work in.',
  },
  {
    operation: 'decideHeldParcelDisposition',
    code: 'NOT_FOUND',
    text: 'This item could not be found. The list may have changed: read it again.',
  },
  {
    operation: 'decideHeldParcelDisposition',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this item changed after you opened it, or is no longer held. Read the list again.',
  },
  ...reasonRules('decideHeldParcelDisposition'),

  // The escalation of a held item (S8.23). It writes the notices the rule requires, so a notice that cannot be recorded refuses the whole act: the item stays held, and each rule says which notice and what can be done.
  {
    operation: 'escalateHeldParcel',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t escalate a held item. Ask an administrator for access.',
  },
  {
    operation: 'escalateHeldParcel',
    code: 'NOT_FOUND',
    text: 'This item could not be found. The list may have changed: read it again.',
  },
  {
    operation: 'escalateHeldParcel',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this item changed after you opened it, or is no longer held. Read the list again.',
  },
  ...reasonRules('escalateHeldParcel'),
  {
    operation: 'escalateHeldParcel',
    code: 'NOTIFICATION_FAILED',
    context: 'vendor_no_contact',
    text: 'Nothing was changed, and the item is still held: the vendor has no business phone and no business email that a notice can go to.',
  },
  {
    operation: 'escalateHeldParcel',
    code: 'NOTIFICATION_FAILED',
    context: 'recipient_no_number',
    text: 'Nothing was changed, and the item is still held: a delivery attempt had already started, so the recipient must be told, and the order has no number a text can go to. Correct the recipient’s number on the order, then try again.',
  },
  {
    operation: 'escalateHeldParcel',
    code: 'NOTIFICATION_FAILED',
    text: 'Nothing was changed, and the item is still held: a notice this exception needs could not be recorded. You can try again.',
  },

  // The security holds.
  {
    operation: 'openSecurityRiskHold',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t open a security hold. Ask an administrator for access.',
  },
  { operation: 'openSecurityRiskHold', code: 'NOT_FOUND', text: VENDOR_GONE },
  {
    operation: 'openSecurityRiskHold',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Read the holds, then start again if the hold is not there.',
  },
  ...reasonRules('openSecurityRiskHold'),
  {
    operation: 'clearSecurityRiskHold',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t clear a security hold. Ask an administrator for access.',
  },
  {
    operation: 'clearSecurityRiskHold',
    code: 'NOT_FOUND',
    text: 'This hold could not be found. Read the holds again.',
  },
  {
    operation: 'clearSecurityRiskHold',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this hold is already cleared. Read the holds again.',
  },
  {
    operation: 'clearSecurityRiskHold',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Read the holds, then start again.',
  },
  ...reasonRules('clearSecurityRiskHold'),
  {
    operation: 'listVendorSuspensionHolds',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t see the items held for suspended vendors. Ask an administrator for access.',
  },
  {
    operation: 'listSecurityRiskHolds',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t see a vendor’s security holds. Ask an administrator for access.',
  },
];
