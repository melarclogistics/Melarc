import type { CopyRule } from './problem-copy';

/**
 * The words of the correction of a vendor's business contact (SLICE-008, D-08-15 (4); `correctVendorContact`), keyed by operation, context and code like the rest of the table, and **drafts for the Product Owner to
 * approve**. Each says what happened and what the person can do, in the interface's voice: no apology, no blame, **no phone and no address** (the person typed them and the page never repeats them in a refusal), nothing
 * about a role or a key. The contexts are the fields of the form (`contact_phone`, `contact_email`, `reason`) and the two rules the form holds that belong to no one field: a correction that changes nothing
 * (`unchanged`) and one that would leave the vendor with no contact (`needs_one`).
 */
const OPERATION = 'correctVendorContact';

export const VENDOR_CONTACT_COPY: readonly CopyRule[] = [
  {
    operation: OPERATION,
    code: 'PERMISSION_DENIED',
    text: 'This vendor is answered for by a hub your account does not work in, or your account can’t correct a vendor’s contact. Ask an administrator for access.',
  },
  {
    operation: OPERATION,
    code: 'NOT_FOUND',
    text: 'This vendor could not be found. It may have been removed: read the record again.',
  },
  {
    operation: OPERATION,
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: the vendor changed after you opened it, or it is not active or suspended. Read the record again.',
  },
  {
    operation: OPERATION,
    code: 'REASON_REQUIRED',
    text: 'Say why. A reason is needed to correct the contact.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    context: 'reason',
    text: 'The reason was not accepted. Use one line of at most 1000 characters, with no email address or phone number in it.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    context: 'contact_phone',
    text: 'Enter the business phone with its country code, for example +233 24 000 0000.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    context: 'contact_email',
    text: 'Enter an email address for the business, for example name@business.example.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    context: 'unchanged',
    text: 'This is what the vendor has now. Change the phone or the email, or cancel.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    context: 'needs_one',
    text: 'A vendor needs a business phone or an email. Keep at least one.',
  },
  {
    operation: OPERATION,
    code: 'VALIDATION_FAILED',
    text: 'The contact was not accepted. Check the phone, the email and the reason, then try again.',
  },
];
