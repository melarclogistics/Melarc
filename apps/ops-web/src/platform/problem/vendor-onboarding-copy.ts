import type { CopyRule } from './problem-copy';

/**
 * The words of the vendor onboarding screens (SLICE-008, Milestone A: `/admin/vendors/new`, `/admin/vendors/approvals` and an application), keyed by operation, context and code like the rest
 * of the table, and **drafts for the Product Owner to approve** (surfaces/ops-portal.md section 7). Each says what happened and what the person can do, in the interface's voice: no apology,
 * no blame, no value the person typed, **no address, no number and no link**, and nothing about a credential beyond that a link was or was not queued. A refusal names the capability in
 * plain words and never a role or a permission key.
 */
const OTHER_HUB = 'This application belongs to a hub your account does not work in.';
const NOT_FOUND =
  'This application could not be found. It may have been removed, or the link may be wrong.';

export const VENDOR_ONBOARDING_COPY: readonly CopyRule[] = [
  // The reads.
  { operation: 'listVendorOrganizations', text: 'The vendor applications could not be loaded.' },
  {
    operation: 'listVendorOrganizations',
    code: 'VALIDATION_FAILED',
    text: 'That search was not accepted. Use at most 128 characters.',
  },
  { operation: 'getVendorOrganization', text: 'This application could not be loaded.' },
  { operation: 'getVendorOrganization', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'getVendorOrganization', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },

  // Adding a vendor: the maker's act.
  {
    operation: 'createVendorOrganization',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t add a vendor. Ask an administrator for access.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'HUB_SCOPE_VIOLATION',
    context: 'responsible_hub_id',
    text: 'You cannot place a vendor in that hub.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'HUB_SCOPE_VIOLATION',
    text: 'You cannot place a vendor in that hub.',
  },
  {
    operation: 'createVendorOrganization',
    context: 'unknown-outcome',
    text: 'The answer did not arrive, so it is not known whether the vendor was added. Try again: sending it again cannot add it twice.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'responsible_hub_id',
    text: 'Choose the hub the vendor is placed in.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'legal_name',
    text: 'Enter the legal name of the business, on one line.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'trading_name',
    text: 'Enter the name the business trades under, on one line, or leave it empty.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'contact_phone',
    text: 'Enter the business phone with its country code, for example +233 24 000 0000.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'contact_email',
    text: 'Enter an email address for the business, for example name@business.example.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'setup_phone',
    text: 'Enter the phone for the setup link with its country code, for example +233 24 000 0000.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'setup_email',
    text: 'Enter an email address for the setup link, for example name@business.example.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'business_contact',
    text: 'Give a business phone or an email, so that Ops can reach the business.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'setup_link',
    text: 'Give a phone or an email for the setup link. It is the one place the link is sent.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'VALIDATION_FAILED',
    text: 'The vendor was not added. Check the fields marked and try again.',
  },
  {
    operation: 'createVendorOrganization',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Check the vendors list, then start again if the vendor is not there.',
  },

  // Deciding an application: the checker's act.
  {
    operation: 'decideVendorOrganization',
    code: 'PERMISSION_DENIED',
    text: 'An approver of this vendor’s hub decides this. Your account can read the application and cannot decide it.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'SELF_APPROVAL_FORBIDDEN',
    text: 'You made this application, so a different approver decides it.',
  },
  { operation: 'decideVendorOrganization', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'decideVendorOrganization',
    code: 'STATE_CONFLICT',
    text: 'This application changed after you opened it, so nothing was decided. Read it again, then choose again.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'REASON_REQUIRED',
    text: 'Say why this application is rejected.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'choice',
    text: 'Choose whether to approve or reject this application.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'channel',
    text: 'Choose where the setup link goes: its registered phone or its registered email.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'VALIDATION_FAILED',
    context: 'reason',
    text: 'The reason was not accepted. Use one line of at most 1000 characters, with no email address or phone number in it.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'VALIDATION_FAILED',
    text: 'The decision was not accepted. Check what you chose and try again.',
  },
  {
    operation: 'decideVendorOrganization',
    code: 'CREDENTIAL_DELIVERY_FAILED',
    text: 'Nothing was changed: the setup link could not be queued for that channel.',
  },
];
