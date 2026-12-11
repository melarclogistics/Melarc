import type { CopyRule } from './problem-copy';

/**
 * The words of the six identity screens (S0.44), keyed by operation, context and code like the rest of the table. They are proposed for the
 * Product Owner to review with the composed screens. Each says what happened and what the person can do, in the interface's voice: no
 * apology, no blame, no value the person typed, and nothing about a credential beyond that a link was or was not sent.
 *
 * Where one code means two things, the sentence says both: `STATE_CONFLICT` is a record that moved and, for a re-issue or a reset, a record
 * that cannot be acted on as it stands, and the contract gives the screen no way to tell which.
 */
const DELIVERY_FAILED =
  'Nothing was changed. The message channel is not available yet, so the link could not be sent. You can try again once it is.';
const OTHER_HUB = 'This profile belongs to a hub your account does not work in.';

const DELIVERY_OPERATIONS = [
  'approveStaffIdentity',
  'reissueStaffCredentialSetup',
  'resetStaffMfa',
  'enrolStaffMfa',
  'recoverStaffCredential',
] as const;

/**
 * The words of a person's standing (SLICE-009, Milestone C, S9.24): suspension, reactivation and offboarding. **Approved by the Product Owner on 6 December 2026 (D-09-17), in this one block.** The words of
 * the panel itself are `STAFF_STANDING_WORDS` (`app/pages/staff/staff-presentation.ts`); these are what a refusal says. **None names a role or a key**: the account cannot do this, the person holds a
 * role that needs a higher authority (generic: which one is never said), the person is of another hub, the profile changed (a stale version, or a status the act does not start from: the officer meets
 * both the same way, the record is not as they read it, and nothing was written), or the platform refuses an act that would leave it without an administrator. A refusal that declares a `details.rule`
 * is worded by the rule (`problemOf` reads it as the context when the page gave none), and says that nothing was changed where the act would have ended access.
 */
const STANDING_NOT_ALLOWED = 'Your account can’t do this.';
const STANDING_CHANGED = 'This profile changed. Nothing was changed: reload it, then choose again.';
/** What an offboarding says when it did not complete because the profile changed (the Product Owner's words of 5 December 2026): it is the one act whose result cannot be taken back, so it says that it did not happen and what to do. */
const OFFBOARDING_NOT_COMPLETED =
  'Offboarding was not completed. Reload the profile and confirm again.';
const STANDING_NOT_ACCEPTED = 'The change was not accepted. Check what is marked and try again.';
const FREE_TEXT =
  'Keep it to one line of at most 1000 characters, with no email address or phone number in it.';
const NOT_FOUND = 'This profile could not be found. It may have been removed.';
const ACT_ON_ONESELF = 'You can’t do this to your own account.';
/** The refusal `last_platform_admin`: another administrator counts only if they can sign in (the Product Owner's ruling and words of 7 December 2026, the SLICE-009 findings, item 1). */
const LAST_ADMINISTRATOR =
  'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is suspended or offboarded.';

/**
 * What a bootstrap administrator's offboarding needs, by the first condition that fewer than two other administrators meet (state-machines.md section 13.3, the succession): the contract's five
 * rules, each with the condition in plain words, in the order the platform judges them.
 */
const SUCCESSION: readonly (readonly [rule: string, condition: string])[] = [
  ['bootstrap_successor_not_approved', 'made through the normal approval and approved'],
  ['bootstrap_successor_no_credential', 'who have set their password'],
  ['bootstrap_successor_no_active_factor', 'who have set up their authenticator'],
  ['bootstrap_successor_not_ready', 'who are active and able to sign in now'],
  [
    'bootstrap_successor_no_sign_in',
    'who have signed in with their current password and authenticator',
  ],
];

/** What every act of a person's standing says of a refusal: the operation's own failure, the refusals of authority, the profile that changed and a request that was not accepted. */
const standingRefusals = (
  operation: string,
  failed: string,
  doing: string,
  changed: string = STANDING_CHANGED,
): CopyRule[] => [
  { operation, text: failed },
  { operation, code: 'PERMISSION_DENIED', text: STANDING_NOT_ALLOWED },
  {
    operation,
    code: 'INSUFFICIENT_AUTHORITY',
    text: `This person holds a role that needs a higher authority than yours to ${doing} them.`,
  },
  { operation, code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation, code: 'NOT_FOUND', text: NOT_FOUND },
  { operation, code: 'STATE_CONFLICT', text: changed },
  { operation, code: 'VALIDATION_FAILED', text: STANDING_NOT_ACCEPTED },
];

/** The reason of an act that asks for one: left blank (told at the reason, in the act's own words) or refused as free text. */
const standingReason = (operation: string, blank: string): CopyRule[] => [
  { operation, code: 'REASON_REQUIRED', text: blank },
  {
    operation,
    context: 'reason',
    code: 'VALIDATION_FAILED',
    text: `The reason was not accepted. ${FREE_TEXT}`,
  },
];

/** The two refusals of the platform that a suspension and an offboarding both meet (D-09-08): an officer's own account, and the last active administrator. */
const standingPlatformRules = (operation: string): CopyRule[] => [
  { operation, context: 'act_on_oneself', code: 'STATE_CONFLICT', text: ACT_ON_ONESELF },
  { operation, context: 'last_platform_admin', code: 'STATE_CONFLICT', text: LAST_ADMINISTRATOR },
];

/**
 * The words of a change of a person's role (SLICE-009, Milestone D, S9.29): its proposal, its decision and the history they are read from. **Approved by the Product Owner on 6 December 2026 (D-09-17), in
 * this one block**; the words of the *Authority* panel itself are `STAFF_AUTHORITY_WORDS` (`app/pages/staff/staff-presentation.ts`). **None names a key, and none names a role but the one authority the
 * contract makes decide a privileged change** (a Platform Admin, as the profile's own approval says it): the account cannot do this, the change involves a role a Platform Admin decides, the officer
 * proposed it, the person is of another hub, the profile or its open change moved (a stale version, a person no longer active, a proposal already open, decided or replaced: the officer meets them
 * the same way, nothing was written and the profile is read again), the person is the officer, or the platform would be left without an administrator.
 */
const AUTHORITY_HIGHER = 'This change involves a role that needs a Platform Admin to decide it.';
const AUTHORITY_SELF_DECISION =
  'You proposed this change, so another officer decides it. Nothing was changed.';
const AUTHORITY_LAST_ADMINISTRATOR =
  'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is changed to a role without it.';
/** The refusal `authenticator_required` (the review of 6 December 2026, finding 1; D-09-22, decided 6 December 2026): the role proposed needs an authenticator and the person has none set up. It says that nothing was changed and that the person's own session is as it was. */
// D-09-22 (8 December 2026): the refusal now says where the way out is. The added sentence was approved by the Product Owner on 8 December 2026.
const AUTHORITY_NEEDS_AUTHENTICATOR =
  'This person has no authenticator set up, so they can’t be given a role that needs one. Send them an authenticator link from their profile first. Nothing was changed.';

/** What both acts of a change of role say of a refusal: the act's own failure, the refusals of authority and of the hub, the profile that changed, the two rules and a request not accepted. */
const authorityRefusals = (operation: string, failed: string): CopyRule[] => [
  { operation, text: failed },
  { operation, code: 'PERMISSION_DENIED', text: STANDING_NOT_ALLOWED },
  { operation, code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  { operation, code: 'NOT_FOUND', text: NOT_FOUND },
  { operation, code: 'STATE_CONFLICT', text: STANDING_CHANGED },
  { operation, context: 'act_on_oneself', code: 'STATE_CONFLICT', text: ACT_ON_ONESELF },
  { operation, code: 'VALIDATION_FAILED', text: STANDING_NOT_ACCEPTED },
  {
    operation,
    context: 'note',
    code: 'VALIDATION_FAILED',
    text: `The note was not accepted. ${FREE_TEXT}`,
  },
];

const AUTHORITY_COPY: readonly CopyRule[] = [
  // The history the panel draws, and the roles a proposal is chosen from.
  { operation: 'listStaffBundleChanges', text: 'The changes of role could not be loaded.' },
  { operation: 'listStaffBundleChanges', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'listStaffBundleChanges', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'listAssignableStaffRoleBundles',
    context: 'bundle-change',
    text: 'The roles could not be loaded, so a change of role cannot be proposed now.',
  },
  // A proposal: the role is chosen from the roles that can be assigned, the reason from the change's own domain.
  ...authorityRefusals(
    'proposeBundleChange',
    'The change of role could not be proposed. Nothing was changed.',
  ),
  {
    operation: 'proposeBundleChange',
    context: 'to_role_bundle_id',
    code: 'VALIDATION_FAILED',
    text: 'This role can’t be given: it is not one that can be assigned, or it is the role the person holds now. Choose another.',
  },
  {
    operation: 'proposeBundleChange',
    context: 'reason_code',
    code: 'VALIDATION_FAILED',
    text: 'Choose a reason from the list.',
  },
  {
    operation: 'proposeBundleChange',
    code: 'REASON_REQUIRED',
    text: 'Choose a reason for the change.',
  },
  {
    operation: 'proposeBundleChange',
    code: 'REASON_NOT_ACTIVE',
    text: 'That reason can’t be used any more. Choose another.',
  },
  {
    operation: 'proposeBundleChange',
    context: 'authenticator_required',
    code: 'STATE_CONFLICT',
    text: AUTHORITY_NEEDS_AUTHENTICATOR,
  },
  // A decision: an approval or a refusal of the open change the officer read.
  ...authorityRefusals(
    'approveBundleChange',
    'The decision could not be recorded. Nothing was changed.',
  ),
  { operation: 'approveBundleChange', code: 'INSUFFICIENT_AUTHORITY', text: AUTHORITY_HIGHER },
  {
    operation: 'approveBundleChange',
    code: 'SELF_APPROVAL_FORBIDDEN',
    text: AUTHORITY_SELF_DECISION,
  },
  {
    operation: 'approveBundleChange',
    context: 'last_platform_admin',
    code: 'STATE_CONFLICT',
    text: AUTHORITY_LAST_ADMINISTRATOR,
  },
  {
    operation: 'approveBundleChange',
    context: 'authenticator_required',
    code: 'STATE_CONFLICT',
    text: AUTHORITY_NEEDS_AUTHENTICATOR,
  },
];

export const STAFF_COPY: readonly CopyRule[] = [
  // A change of a person's role (SLICE-009, Milestone D): the words are the block above's.
  ...AUTHORITY_COPY,

  // The reads.
  { operation: 'listStaffIdentities', text: 'The staff list could not be loaded.' },
  {
    operation: 'listStaffIdentities',
    code: 'VALIDATION_FAILED',
    text: 'That search was not accepted. Use at most 128 characters.',
  },
  { operation: 'getStaffIdentity', text: 'This profile could not be loaded.' },
  {
    operation: 'getStaffIdentity',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed, or the link may be wrong.',
  },
  {
    operation: 'listAssignableStaffRoleBundles',
    text: 'The roles could not be loaded, so a profile cannot be created now.',
  },
  { operation: 'listTrustedBrowsers', text: 'Your trusted browsers could not be loaded.' },
  {
    operation: 'revokeTrustedBrowser',
    code: 'NOT_FOUND',
    text: 'That browser has already been removed, or its seven days are over.',
  },
  {
    operation: 'revokeTrustedBrowser',
    text: 'That browser could not be removed, so it can still skip the code. Try again.',
  },
  { operation: 'listStaffTrustedBrowsers', text: 'The trusted browsers could not be loaded.' },
  {
    operation: 'listStaffTrustedBrowsers',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Your session cannot see this person’s trusted browsers. They are seen by a Platform Admin.',
  },
  {
    operation: 'listStaffTrustedBrowsers',
    code: 'NOT_FOUND',
    text: 'That person could not be found.',
  },
  {
    operation: 'revokeStaffTrustedBrowsers',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Your session cannot remove this person’s trusted browsers. They are removed by a Platform Admin.',
  },
  {
    operation: 'revokeStaffTrustedBrowsers',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t remove trusted browsers. Ask an administrator for access.',
  },
  {
    operation: 'revokeStaffTrustedBrowsers',
    code: 'NOT_FOUND',
    text: 'That person could not be found.',
  },
  { operation: 'listSessions', text: 'The sessions could not be loaded.' },
  { operation: 'listSessions', code: 'NOT_FOUND', text: 'That person could not be found.' },
  {
    operation: 'listSessions',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Your session cannot see this person’s sessions. Staff and vendor sessions are seen by a Platform Admin.',
  },

  // Creating a profile.
  {
    operation: 'createStaffIdentity',
    code: 'WORK_EMAIL_IN_USE',
    text: 'A profile with this email address already exists.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'work_email',
    code: 'VALIDATION_FAILED',
    text: 'Enter an email address, for example name@example.com.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'full_name',
    code: 'VALIDATION_FAILED',
    text: 'Enter the person’s full name.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'phone',
    code: 'VALIDATION_FAILED',
    text: 'Enter the number with its country code, for example +233 24 000 0000.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'role_bundle_id',
    code: 'VALIDATION_FAILED',
    text: 'Choose a role from the list.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'primary_hub_id',
    code: 'VALIDATION_FAILED',
    text: 'Choose one of your hubs.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'primary_hub_id',
    code: 'HUB_SCOPE_VIOLATION',
    text: 'You cannot place a profile in that hub. Choose one of your hubs.',
  },
  {
    operation: 'createStaffIdentity',
    context: 'unknown-outcome',
    text: 'We could not confirm whether the profile was created. You can try again: if it was already created, it is not created twice.',
  },
  {
    operation: 'createStaffIdentity',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t create profiles. Ask an administrator for access.',
  },

  // Approving or rejecting.
  {
    operation: 'approveStaffIdentity',
    code: 'SELF_APPROVAL_FORBIDDEN',
    text: 'Only a Platform Admin can approve or reject a profile they made. Ask a different approver to decide this one.',
  },
  {
    operation: 'approveStaffIdentity',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'This role needs a higher authority to decide. Ask a Platform Admin.',
  },
  {
    operation: 'approveStaffIdentity',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t approve or reject profiles. Ask an administrator for access.',
  },
  { operation: 'approveStaffIdentity', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'approveStaffIdentity',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed.',
  },
  {
    operation: 'approveStaffIdentity',
    code: 'STATE_CONFLICT',
    text: 'This profile changed after you opened it, perhaps because someone else has already decided it. Reload it to see where it stands.',
  },

  // Sending a setup link again.
  {
    operation: 'reissueStaffCredentialSetup',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t send setup links. Ask an administrator for access.',
  },
  { operation: 'reissueStaffCredentialSetup', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'reissueStaffCredentialSetup',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed.',
  },
  {
    operation: 'reissueStaffCredentialSetup',
    code: 'STATE_CONFLICT',
    text: 'A new setup link cannot be sent. This person has already set a password, or is a bootstrap administrator.',
  },

  // Resetting an authenticator.
  {
    operation: 'resetStaffMfa',
    code: 'SELF_APPROVAL_FORBIDDEN',
    text: 'You cannot reset your own authenticator. Another Platform Admin has to do it.',
  },
  {
    operation: 'resetStaffMfa',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t reset authenticators. Ask an administrator for access.',
  },
  {
    operation: 'resetStaffMfa',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed.',
  },
  {
    operation: 'resetStaffMfa',
    code: 'STATE_CONFLICT',
    text: 'This profile changed after you opened it, or its authenticator cannot be reset as it stands. Reload it to see where it stands.',
  },

  // Sending the link to a first authenticator (D-09-22). The words were approved by the Product Owner on 8 December 2026.
  {
    operation: 'enrolStaffMfa',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t send authenticator links. Ask an administrator for access.',
  },
  { operation: 'enrolStaffMfa', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'enrolStaffMfa',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed.',
  },
  {
    operation: 'enrolStaffMfa',
    context: 'act_on_oneself',
    code: 'STATE_CONFLICT',
    text: 'You cannot send yourself an authenticator link.',
  },
  {
    operation: 'enrolStaffMfa',
    code: 'STATE_CONFLICT',
    text: 'This profile changed after you opened it, or this person cannot be sent an authenticator link as they stand. Reload it to see where it stands.',
  },

  // Starting a staff member's password recovery (S0.52b).
  {
    operation: 'recoverStaffCredential',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t start a password recovery. Ask an administrator for access.',
  },
  {
    operation: 'recoverStaffCredential',
    code: 'NOT_FOUND',
    text: 'This profile could not be found. It may have been removed.',
  },
  {
    operation: 'recoverStaffCredential',
    code: 'STATE_CONFLICT',
    text: 'Recovery cannot start for this profile as it stands: the person has not set a password yet (send a setup link instead), the profile is closed, or it changed after you opened it. Reload it to see where it stands.',
  },

  // A person's standing (SLICE-009, Milestone C): the words are the block above's. A suspension asks for its grounds and a reason, the two others for a reason alone; a suspension and an offboarding meet
  // the two refusals of the platform, and an offboarding the five of a bootstrap administrator's succession as well.
  ...standingRefusals(
    'suspendStaffIdentity',
    'The suspension could not be recorded. Nothing was changed.',
    'suspend',
  ),
  {
    operation: 'suspendStaffIdentity',
    context: 'grounds',
    code: 'VALIDATION_FAILED',
    text: 'Choose the grounds of the suspension.',
  },
  ...standingReason('suspendStaffIdentity', 'Say why this person is suspended.'),
  ...standingPlatformRules('suspendStaffIdentity'),
  ...standingRefusals(
    'reactivateStaffIdentity',
    'The suspension could not be lifted. Nothing was changed.',
    'reactivate',
  ),
  ...standingReason('reactivateStaffIdentity', 'Say why this suspension is lifted.'),
  ...standingRefusals(
    'offboardStaffIdentity',
    'The person could not be offboarded. Nothing was changed.',
    'offboard',
    OFFBOARDING_NOT_COMPLETED,
  ),
  ...standingReason('offboardStaffIdentity', 'Say why this person is offboarded.'),
  ...standingPlatformRules('offboardStaffIdentity'),
  ...SUCCESSION.map(([rule, condition]): CopyRule => ({
    operation: 'offboardStaffIdentity',
    context: rule,
    code: 'STATE_CONFLICT',
    text: `Retiring a bootstrap administrator needs two other administrators ${condition}. Nothing was changed.`,
  })),

  // Ending a session.
  {
    operation: 'revokeSession',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'Your session cannot end this person’s sessions. Staff and vendor sessions are ended by a Platform Admin.',
  },
  {
    operation: 'revokeSession',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t end sessions. Ask an administrator for access.',
  },
  {
    operation: 'revokeSession',
    code: 'NOT_FOUND',
    text: 'This session has already ended or no longer exists.',
  },

  // A delivery that could not be queued says that nothing was changed, for every act that sends a link.
  ...DELIVERY_OPERATIONS.map((operation): CopyRule => ({
    operation,
    code: 'CREDENTIAL_DELIVERY_FAILED',
    text: DELIVERY_FAILED,
  })),
];
