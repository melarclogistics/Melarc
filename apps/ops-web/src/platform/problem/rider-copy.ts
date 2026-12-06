import type { CopyRule } from './problem-copy';

/**
 * The words of the rider screens (S0.60), keyed by operation and code like the rest of the table, and proposed for the Product Owner to review
 * with the composed screens. Each refused act names its own permission (ops-portal.md section 7): a first binding is a Senior Ops act, a
 * replacement is one too (at the officer's own hub, for Senior Ops; a Platform Admin acts at every hub), and the report of a loss is any officer's. Nothing says anything about the
 * rider's PIN or key, which no answer carries; the words about the code say what it is for and that it is shown once.
 */
const OTHER_HUB = 'This rider belongs to a hub your account does not work in.';
const NOT_FOUND = 'This rider could not be found.';

/**
 * The words of a rider's standing (SLICE-009, Milestone B, S9.18): availability, suspension, reactivation and offboarding. **Approved by the Product Owner on 6 December 2026 (D-09-17), in this one block.**
 * **Three refusals, three sentences, none naming a role or a key**: the account cannot do this, the rider is of another hub, and the rider changed (a stale version, or a status the act does not start
 * from: the officer meets both the same way, the record is not as they read it, and nothing was written). A reason left blank is told at the reason, and a free text the audit would refuse at the field
 * it is in.
 */
const STANDING_NOT_ALLOWED = 'Your account can’t do this.';
const STANDING_OTHER_HUB = 'You can’t act on a rider of another hub.';
const STANDING_CHANGED = 'This rider changed. Nothing was changed: reload it, then choose again.';
const STANDING_NOT_ACCEPTED = 'The change was not accepted. Check what is marked and try again.';
const FREE_TEXT =
  'Keep it to one line of at most 1000 characters, with no email address or phone number in it.';

/** What every act of a rider's standing says of a refusal: the operation's own failure, the three refusals, and a request that was not accepted. */
const standingRefusals = (operation: string, failed: string): CopyRule[] => [
  { operation, text: failed },
  { operation, code: 'PERMISSION_DENIED', text: STANDING_NOT_ALLOWED },
  { operation, code: 'HUB_SCOPE_VIOLATION', text: STANDING_OTHER_HUB },
  { operation, code: 'NOT_FOUND', text: NOT_FOUND },
  { operation, code: 'STATE_CONFLICT', text: STANDING_CHANGED },
  { operation, code: 'VALIDATION_FAILED', text: STANDING_NOT_ACCEPTED },
];

/** The reason of an act that asks for one: left blank (told at the reason, in the act's own words) or refused as free text. */
const standingReason = (operation: string, blank: string): CopyRule[] => [
  { operation, code: 'REASON_REQUIRED', text: blank },
  {
    operation,
    code: 'VALIDATION_FAILED',
    context: 'reason',
    text: `The reason was not accepted. ${FREE_TEXT}`,
  },
];

export const RIDER_COPY: readonly CopyRule[] = [
  // The reads.
  { operation: 'listRiders', text: 'The riders could not be loaded.' },
  {
    operation: 'listRiders',
    code: 'VALIDATION_FAILED',
    text: 'That search was not accepted. Use at most 128 characters.',
  },
  { operation: 'getRider', text: 'This rider could not be loaded.' },
  { operation: 'getRider', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'getRider', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },

  // The first binding of a rider's device, in person.
  {
    operation: 'registerRiderDevice',
    text: 'The code could not be made. Nothing was changed.',
  },
  {
    operation: 'registerRiderDevice',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t register a rider’s first device. Ask an administrator for access.',
  },
  { operation: 'registerRiderDevice', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'registerRiderDevice', code: 'NOT_FOUND', text: NOT_FOUND },
  // The act takes nothing the officer writes, so "what was entered" would send them looking for a mistake that is not theirs.
  {
    operation: 'registerRiderDevice',
    code: 'VALIDATION_FAILED',
    text: 'The code could not be made. Nothing was changed.',
  },
  {
    operation: 'registerRiderDevice',
    code: 'STATE_CONFLICT',
    text: 'A first device cannot be registered for this rider. The rider already has an active device, or has had one revoked (a replacement binds the rider again), or no longer has access. Reload the rider to see where it stands.',
  },
  {
    operation: 'registerRiderDevice',
    context: 'unknown-outcome',
    text: 'We could not confirm whether the code was made. Try again: the same attempt is repeated safely, and no second code is made.',
  },

  // A replacement handset, bound in person after the rider's identity was verified.
  {
    operation: 'reregisterRiderDevice',
    text: 'The code could not be made. Nothing was changed.',
  },
  {
    operation: 'reregisterRiderDevice',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t register a replacement handset. Ask an administrator for access.',
  },
  {
    operation: 'reregisterRiderDevice',
    code: 'HUB_SCOPE_VIOLATION',
    text: 'A replacement handset is registered only for a rider of your own hub.',
  },
  { operation: 'reregisterRiderDevice', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'reregisterRiderDevice',
    code: 'STATE_CONFLICT',
    text: 'A replacement cannot be registered for this rider as it stands: the rider changed after you opened this page, has held no device yet (register a first one instead), or no longer has access. Reload the rider to see where it stands.',
  },
  {
    operation: 'reregisterRiderDevice',
    context: 'verification-note',
    code: 'VALIDATION_FAILED',
    text: 'Say how you verified the rider’s identity in person, in one line. Leave out email addresses and telephone numbers.',
  },
  {
    operation: 'reregisterRiderDevice',
    context: 'verification-note',
    code: 'REASON_REQUIRED',
    text: 'Say how you verified the rider’s identity in person.',
  },
  {
    operation: 'reregisterRiderDevice',
    context: 'unknown-outcome',
    text: 'We could not confirm whether the code was made. Check the rider, then show a new code if you need one: a new code ends any earlier one, so only the latest can be scanned.',
  },

  // The report of a lost or stolen device. It takes no version and no verification, and it is not made slower.
  {
    operation: 'revokeRiderDevice',
    text: 'The device could not be revoked. Try again; a lost handset should be revoked at once.',
  },
  {
    operation: 'revokeRiderDevice',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t revoke a rider’s device. Ask an administrator for access.',
  },
  { operation: 'revokeRiderDevice', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'revokeRiderDevice', code: 'NOT_FOUND', text: NOT_FOUND },

  // Rider onboarding (SLICE-009, S9.9): adding a rider, the maker's act. Approved by the Product Owner on 6 December 2026 (D-09-17). A phone that is already held is told at the phone,
  // and never by whom.
  { operation: 'createRiderIdentity', text: 'The rider could not be added. Nothing was changed.' },
  {
    operation: 'createRiderIdentity',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t add a rider. Ask an administrator for access.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'HUB_SCOPE_VIOLATION',
    context: 'primary_hub_id',
    text: 'You cannot place a rider in that hub.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'HUB_SCOPE_VIOLATION',
    text: 'You cannot place a rider in that hub.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'full_name',
    text: 'Enter the rider’s full name, on one line.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'phone',
    text: 'Enter the phone with its country code, for example +233 24 000 0000.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'phone-duplicate',
    text: 'That number is already in use.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'phone-reserved',
    text: 'That number cannot be given to a rider. Enter the rider’s own phone.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'primary_hub_id',
    text: 'Choose the hub the rider works from.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'VALIDATION_FAILED',
    text: 'The rider was not added. Check the fields marked and try again.',
  },
  {
    operation: 'createRiderIdentity',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Look at the riders awaiting approval, then start again if the rider is not there.',
  },
  {
    operation: 'createRiderIdentity',
    context: 'unknown-outcome',
    text: 'The answer did not arrive, so it is not known whether the rider was added. Try again: sending it again cannot add the rider twice.',
  },

  // Deciding a rider, the checker's act (SLICE-009). Approved 6 December 2026 (D-09-17). Approval issues nothing, and no word here says it does.
  {
    operation: 'approveRiderIdentity',
    text: 'The decision could not be recorded. Nothing was changed.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'PERMISSION_DENIED',
    text: 'An approver decides this. Your account can read this rider and cannot decide it.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'SELF_APPROVAL_FORBIDDEN',
    text: 'You made this rider, so a different approver decides it.',
  },
  { operation: 'approveRiderIdentity', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation: 'approveRiderIdentity', code: 'NOT_FOUND', text: NOT_FOUND },
  {
    operation: 'approveRiderIdentity',
    code: 'STATE_CONFLICT',
    text: 'This rider changed after you opened it, so nothing was decided. Read it again, then choose again.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'REASON_REQUIRED',
    text: 'Say why this rider is rejected.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason can no longer be used to reject a rider. Choose another.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'choice',
    text: 'Choose whether to approve or reject this rider.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'VALIDATION_FAILED',
    context: 'note',
    text: 'The note was not accepted. Keep it to one line of at most 1000 characters, with no email address or phone number in it.',
  },
  {
    operation: 'approveRiderIdentity',
    code: 'VALIDATION_FAILED',
    text: 'The decision was not accepted. Check what is marked and try again.',
  },

  // A rider's standing (SLICE-009, Milestone B): the words are the block above's. The availability asks for a status and an optional note and has no reason; the three others ask for a reason
  // (a suspension for its grounds too).
  ...standingRefusals(
    'setRiderAvailability',
    'The availability could not be changed. Nothing was changed.',
  ),
  {
    operation: 'setRiderAvailability',
    code: 'VALIDATION_FAILED',
    context: 'status',
    text: 'Choose the availability to move this rider to.',
  },
  {
    operation: 'setRiderAvailability',
    code: 'VALIDATION_FAILED',
    context: 'note',
    text: `The note was not accepted. ${FREE_TEXT}`,
  },
  ...standingRefusals('suspendRider', 'The suspension could not be recorded. Nothing was changed.'),
  {
    operation: 'suspendRider',
    code: 'VALIDATION_FAILED',
    context: 'grounds',
    text: 'Choose the grounds of the suspension.',
  },
  ...standingReason('suspendRider', 'Say why this rider is suspended.'),
  ...standingRefusals(
    'reactivateRider',
    'The suspension could not be lifted. Nothing was changed.',
  ),
  ...standingReason('reactivateRider', 'Say why this suspension is lifted.'),
  ...standingRefusals('offboardRider', 'The rider could not be offboarded. Nothing was changed.'),
  ...standingReason('offboardRider', 'Say why this rider is offboarded.'),
];
