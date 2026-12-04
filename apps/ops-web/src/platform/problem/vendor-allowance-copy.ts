import type { CopyRule } from './problem-copy';

/**
 * The words of the two acts on a vendor's account allowance (SLICE-008, Milestone C), keyed by operation, context and code like the rest of the table, and **drafts for the Product Owner to approve**. Each says what
 * happened and what the person can do, in the interface's voice: no apology, no blame, no value the person typed, and nothing about a role or a key. None of them says anything of credit: the allowance
 * records a decision and changes no order.
 */
const NO_ALLOWANCE =
  'This vendor could not be found. It may have been removed: read the record again.';
const CHANGED =
  'The allowance changed after you opened it, so nothing was changed. Read the record again, then try again.';
const NEEDS_REASON = 'Say why. A reason is needed to turn the allowance on or off.';
const REASON_REFUSED =
  'The reason was not accepted. Use one line of at most 1000 characters, with no email address or phone number in it.';

const wordsFor = (operation: string, permission: string): CopyRule[] => [
  { operation, code: 'PERMISSION_DENIED', text: permission },
  { operation, code: 'NOT_FOUND', text: NO_ALLOWANCE },
  { operation, code: 'STATE_CONFLICT', text: CHANGED },
  { operation, code: 'REASON_REQUIRED', text: NEEDS_REASON },
  { operation, code: 'VALIDATION_FAILED', context: 'reason', text: REASON_REFUSED },
  {
    operation,
    code: 'VALIDATION_FAILED',
    text: 'The decision was not accepted. Check the reason and try again.',
  },
];

export const VENDOR_ALLOWANCE_COPY: readonly CopyRule[] = [
  ...wordsFor(
    'enableVendorAllowance',
    'Your account can’t turn a vendor’s allowance on. Ask an administrator for access.',
  ),
  ...wordsFor(
    'disableVendorAllowance',
    'Your account can’t turn a vendor’s allowance off. Ask an administrator for access.',
  ),
  { operation: 'getVendorAllowance', code: 'NOT_FOUND', text: NO_ALLOWANCE },
  {
    operation: 'getVendorAllowance',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t see a vendor’s allowance. Ask an administrator for access.',
  },
];
