import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { copyFor, problemOf, PROBLEM_COPY } from './problem-copy';
import { STAFF_COPY } from './staff-copy';

/**
 * The words of the six identity screens (S0.44), in the one table the Ops Portal keeps, keyed by operation, context and code
 * (COMPONENT_PATTERNS section 33). Proposed here for the Product Owner to review with the composed screens. The tests pin what each
 * refusal says, that the three refusals of authority stay three different sentences, and that none of the wording can name a role, show a
 * credential or repeat a value.
 */
const refused = (code: string | undefined, status: number): ApiError =>
  new ApiError({ kind: 'http', status, ...(code === undefined ? {} : { code }) });

/** A refusal of a conflict that declares the rule it broke (`details.rule`), as the platform's own refusals of a person's standing do. */
const ruled = (rule: string | undefined): OperationFailure =>
  new OperationFailure(refused('STATE_CONFLICT', 409), [], rule === undefined ? {} : { rule });

describe('the words of the reads', () => {
  it.each([
    ['listStaffIdentities', undefined, 500, 'The staff list could not be loaded.'],
    [
      'listStaffIdentities',
      'VALIDATION_FAILED',
      400,
      'That search was not accepted. Use at most 128 characters.',
    ],
    ['getStaffIdentity', undefined, 500, 'This profile could not be loaded.'],
    [
      'getStaffIdentity',
      'NOT_FOUND',
      404,
      'This profile could not be found. It may have been removed, or the link may be wrong.',
    ],
    [
      'listAssignableStaffRoleBundles',
      undefined,
      500,
      'The roles could not be loaded, so a profile cannot be created now.',
    ],
    ['listSessions', undefined, 500, 'The sessions could not be loaded.'],
    ['listSessions', 'NOT_FOUND', 404, 'That person could not be found.'],
  ])('%s %s %s says %j', (operation, code, status, message) => {
    expect(problemOf(refused(code, status), { operation }).message).toBe(message);
  });
});

describe('the words of creating a profile', () => {
  it('says a duplicate address is already a profile, as the refusal of the whole request', () => {
    expect(
      problemOf(refused('WORK_EMAIL_IN_USE', 409), { operation: 'createStaffIdentity' }),
    ).toMatchObject({
      kind: 'refused',
      message: 'A profile with this email address already exists.',
    });
  });

  // Break caught: a field refused in words that belong to another field, or in the server's.
  it.each([
    ['work_email', 'VALIDATION_FAILED', 'Enter an email address, for example name@example.com.'],
    ['full_name', 'VALIDATION_FAILED', 'Enter the person’s full name.'],
    [
      'phone',
      'VALIDATION_FAILED',
      'Enter the number with its country code, for example +233 24 000 0000.',
    ],
    ['role_bundle_id', 'VALIDATION_FAILED', 'Choose a role from the list.'],
    ['primary_hub_id', 'VALIDATION_FAILED', 'Choose one of your hubs.'],
    [
      'primary_hub_id',
      'HUB_SCOPE_VIOLATION',
      'You cannot place a profile in that hub. Choose one of your hubs.',
    ],
  ])('words %s for %s', (context, code, message) => {
    expect(copyFor({ operation: 'createStaffIdentity', context, code })).toBe(message);
  });

  it('says what a lost answer may mean', () => {
    expect(copyFor({ operation: 'createStaffIdentity', context: 'unknown-outcome' })).toBe(
      'We could not confirm whether the profile was created. You can try again: if it was already created, it is not created twice.',
    );
  });
});

describe('the words of deciding a profile', () => {
  // Break caught (ops-portal.md section 7): three refusals of authority told as one, so that nobody can tell which fix to ask for.
  it('tells the three refusals of authority in three different sentences', () => {
    const said = (code: string): string =>
      problemOf(refused(code, 403), { operation: 'approveStaffIdentity' }).message;

    expect(said('SELF_APPROVAL_FORBIDDEN')).toBe(
      'Only a Platform Admin can approve or reject a profile they made. Ask a different approver to decide this one.',
    );
    expect(said('INSUFFICIENT_AUTHORITY')).toBe(
      'This role needs a higher authority to decide. Ask a Platform Admin.',
    );
    expect(said('PERMISSION_DENIED')).toBe(
      'Your account can’t approve or reject profiles. Ask an administrator for access.',
    );
    expect(
      new Set([
        said('SELF_APPROVAL_FORBIDDEN'),
        said('INSUFFICIENT_AUTHORITY'),
        said('PERMISSION_DENIED'),
      ]).size,
    ).toBe(3);
  });

  it('keeps the kinds of the refusals, so the screen can tell them apart', () => {
    expect(
      problemOf(refused('SELF_APPROVAL_FORBIDDEN', 422), { operation: 'approveStaffIdentity' }),
    ).toMatchObject({ kind: 'forbidden', forbidden: 'approval-required' });
    expect(
      problemOf(refused('INSUFFICIENT_AUTHORITY', 403), { operation: 'approveStaffIdentity' }),
    ).toMatchObject({ kind: 'forbidden', forbidden: 'insufficient-authority' });
    expect(
      problemOf(refused('HUB_SCOPE_VIOLATION', 403), { operation: 'approveStaffIdentity' }),
    ).toMatchObject({ kind: 'forbidden', forbidden: 'outside-hubs' });
  });

  it('says the record changed, and perhaps who changed it', () => {
    expect(
      problemOf(refused('STATE_CONFLICT', 409), { operation: 'approveStaffIdentity' }),
    ).toMatchObject({
      kind: 'conflict',
      message:
        'This profile changed after you opened it, perhaps because someone else has already decided it. Reload it to see where it stands.',
    });
  });
});

describe('the words that are told whatever the act', () => {
  // Break caught (ops-portal.md section 7): a failed delivery told as a failure of the act, when nothing was changed and the act can be tried again.
  it.each([
    'approveStaffIdentity',
    'reissueStaffCredentialSetup',
    'resetStaffMfa',
    'enrolStaffMfa',
  ])('tells a failed delivery for %s as nothing changed', (operation) => {
    const problem = problemOf(refused('CREDENTIAL_DELIVERY_FAILED', 422), { operation });

    expect(problem.message).toBe(
      'Nothing was changed. The message channel is not available yet, so the link could not be sent. You can try again once it is.',
    );
  });

  it.each([
    ['approveStaffIdentity', 'This profile belongs to a hub your account does not work in.'],
    ['reissueStaffCredentialSetup', 'This profile belongs to a hub your account does not work in.'],
    ['enrolStaffMfa', 'This profile belongs to a hub your account does not work in.'],
  ])('says a profile in another hub is in another hub for %s', (operation, message) => {
    expect(problemOf(refused('HUB_SCOPE_VIOLATION', 403), { operation }).message).toBe(message);
  });
});

describe('the words of sending a setup link again', () => {
  // The contract gives this act two reasons for STATE_CONFLICT and no version check: the profile already has a password (a first setup
  // link is for a profile that has none), or it is a bootstrap administrator (their address was never verified by an approval).
  it('says why a new setup link cannot be sent, in the two causes the contract gives', () => {
    expect(
      problemOf(refused('STATE_CONFLICT', 409), { operation: 'reissueStaffCredentialSetup' }),
    ).toMatchObject({
      kind: 'conflict',
      message:
        'A new setup link cannot be sent. This person has already set a password, or is a bootstrap administrator.',
    });
  });

  it('names the permission when it is missing', () => {
    expect(
      problemOf(refused('PERMISSION_DENIED', 403), { operation: 'reissueStaffCredentialSetup' })
        .message,
    ).toBe('Your account can’t send setup links. Ask an administrator for access.');
  });
});

describe('the words of resetting an authenticator', () => {
  it('says a person cannot reset their own', () => {
    expect(
      problemOf(refused('SELF_APPROVAL_FORBIDDEN', 422), { operation: 'resetStaffMfa' }).message,
    ).toBe('You cannot reset your own authenticator. Another Platform Admin has to do it.');
  });

  it('says the record changed or cannot be reset as it stands', () => {
    expect(problemOf(refused('STATE_CONFLICT', 409), { operation: 'resetStaffMfa' }).message).toBe(
      'This profile changed after you opened it, or its authenticator cannot be reset as it stands. Reload it to see where it stands.',
    );
  });

  it('names the permission when it is missing', () => {
    expect(
      problemOf(refused('PERMISSION_DENIED', 403), { operation: 'resetStaffMfa' }).message,
    ).toBe('Your account can’t reset authenticators. Ask an administrator for access.');
  });
});

/** The words of sending the link to a first authenticator (D-09-22), approved by the Product Owner on 8 December 2026. */
describe('the words of sending an authenticator link', () => {
  const said = (code: string, status: number) =>
    problemOf(refused(code, status), { operation: 'enrolStaffMfa' });

  // Break caught: the act refused on the officer's own record told as a profile that moved, so that the officer reloads it and tries again, to the same refusal.
  it('says a person cannot send themselves the link, by the rule the refusal declares', () => {
    const own = problemOf(ruled('act_on_oneself'), { operation: 'enrolStaffMfa' });
    expect(own.rule).toBe('act_on_oneself');
    expect(own.message).toBe('You cannot send yourself an authenticator link.');
  });

  it('says the record changed or cannot be sent the link as it stands', () => {
    expect(said('STATE_CONFLICT', 409)).toMatchObject({
      kind: 'conflict',
      message:
        'This profile changed after you opened it, or this person cannot be sent an authenticator link as they stand. Reload it to see where it stands.',
    });
  });

  it('names the permission when it is missing, and says a person gone is gone', () => {
    expect(said('PERMISSION_DENIED', 403).message).toBe(
      'Your account can’t send authenticator links. Ask an administrator for access.',
    );
    expect(said('NOT_FOUND', 404).message).toBe(
      'This profile could not be found. It may have been removed.',
    );
  });
});

describe('the words of ending a session', () => {
  it('says plainly that the tier is not the session’s', () => {
    expect(
      problemOf(refused('INSUFFICIENT_AUTHORITY', 403), { operation: 'revokeSession' }).message,
    ).toBe(
      'Your session cannot end this person’s sessions. Staff and vendor sessions are ended by a Platform Admin.',
    );
    expect(
      problemOf(refused('INSUFFICIENT_AUTHORITY', 403), { operation: 'listSessions' }).message,
    ).toBe(
      'Your session cannot see this person’s sessions. Staff and vendor sessions are seen by a Platform Admin.',
    );
  });

  it('says a session that is gone is gone', () => {
    expect(problemOf(refused('NOT_FOUND', 404), { operation: 'revokeSession' }).message).toBe(
      'This session has already ended or no longer exists.',
    );
  });

  it('names the permission when it is missing', () => {
    expect(
      problemOf(refused('PERMISSION_DENIED', 403), { operation: 'revokeSession' }).message,
    ).toBe('Your account can’t end sessions. Ask an administrator for access.');
  });
});

describe('what no wording of these screens may be', () => {
  const identity = PROBLEM_COPY.filter((rule) =>
    [
      'listStaffIdentities',
      'getStaffIdentity',
      'listAssignableStaffRoleBundles',
      'createStaffIdentity',
      'approveStaffIdentity',
      'reissueStaffCredentialSetup',
      'resetStaffMfa',
      'enrolStaffMfa',
      'listSessions',
      'revokeSession',
      'suspendStaffIdentity',
      'reactivateStaffIdentity',
      'offboardStaffIdentity',
      'proposeBundleChange',
      'approveBundleChange',
      'listStaffBundleChanges',
    ].includes(rule.operation ?? ''),
  );

  it('has rules for these screens', () => {
    expect(identity.length).toBeGreaterThan(30);
  });

  // Break caught: wording that talks about a password, a token or a link's address as if the screen could show one. It says what was
  // done and what the person can do; the credential itself is never anywhere near.
  it('never mentions a token, a secret or a link address', () => {
    for (const rule of identity) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /token|secret|https?:|#|hash/i,
      );
    }
  });

  // Break caught: a sentence that blames the person, apologises, or hides the next step.
  it('does not apologise or blame', () => {
    for (const rule of identity) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /sorry|oops|unfortunately|you failed|your fault|invalid input/i,
      );
    }
  });
});

/**
 * The words of a person's standing (SLICE-009, Milestone C, S9.24): suspension, reactivation and offboarding, in the one table, keyed by operation, context and code and, for a conflict, by the
 * **rule** the refusal declares. Approved by the Product Owner on 6 December 2026 (D-09-17). None names a role or a key; a refusal of the platform says what is missing and, where the act would have ended
 * access, that nothing was changed.
 */
const STANDING = [
  {
    operation: 'suspendStaffIdentity',
    doing: 'suspend',
    failed: 'The suspension could not be recorded. Nothing was changed.',
    blank: 'Say why this person is suspended.',
  },
  {
    operation: 'reactivateStaffIdentity',
    doing: 'reactivate',
    failed: 'The suspension could not be lifted. Nothing was changed.',
    blank: 'Say why this suspension is lifted.',
  },
  {
    operation: 'offboardStaffIdentity',
    doing: 'offboard',
    failed: 'The person could not be offboarded. Nothing was changed.',
    blank: 'Say why this person is offboarded.',
  },
] as const;

describe('the words of a person’s standing: the table', () => {
  it('are in the table the screens read', () => {
    for (const rule of STAFF_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  it('has no two rules for the same place, here or in the rest of the table', () => {
    const place = (rule: { operation?: string; context?: string; code?: string }) =>
      `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`;
    const places = STAFF_COPY.map(place);
    expect(new Set(places).size).toBe(places.length);
    const others = new Set(PROBLEM_COPY.filter((rule) => !STAFF_COPY.includes(rule)).map(place));
    expect(places.filter((each) => others.has(each))).toEqual([]);
  });
});

describe.each(STANDING)('the words of $operation', ({ operation, doing, failed, blank }) => {
  // Break caught (surfaces/ops-portal.md, Staff standing): the refusals told as one, in another act's words, or naming a role or a key.
  it('tells the refusals of authority and of the hub in plain words, each its own sentence', () => {
    const said = (code: string, status: number) => problemOf(refused(code, status), { operation });

    expect(said('PERMISSION_DENIED', 403)).toMatchObject({
      kind: 'forbidden',
      forbidden: 'permission-missing',
      message: 'Your account can’t do this.',
    });
    expect(said('INSUFFICIENT_AUTHORITY', 403)).toMatchObject({
      kind: 'forbidden',
      forbidden: 'insufficient-authority',
      message: `This person holds a role that needs a higher authority than yours to ${doing} them.`,
    });
    expect(said('HUB_SCOPE_VIOLATION', 403)).toMatchObject({
      kind: 'forbidden',
      forbidden: 'outside-hubs',
      message: 'This profile belongs to a hub your account does not work in.',
    });
    expect(said('NOT_FOUND', 404)).toMatchObject({
      kind: 'not-found',
      message: 'This profile could not be found. It may have been removed.',
    });
    expect(
      new Set([
        said('PERMISSION_DENIED', 403).message,
        said('INSUFFICIENT_AUTHORITY', 403).message,
        said('HUB_SCOPE_VIOLATION', 403).message,
      ]).size,
    ).toBe(3);
  });

  // The offboarding says that it was not completed and what to do (the Product Owner's words of 5 December 2026); the two others say the profile changed and that nothing was changed.
  it('says the profile changed, and that nothing was changed, for a stale version or a status the act does not start from', () => {
    expect(problemOf(refused('STATE_CONFLICT', 409), { operation })).toMatchObject({
      kind: 'conflict',
      message:
        operation === 'offboardStaffIdentity'
          ? 'Offboarding was not completed. Reload the profile and confirm again.'
          : 'This profile changed. Nothing was changed: reload it, then choose again.',
    });
    expect(problemOf(ruled(undefined), { operation }).rule).toBeUndefined();
  });

  it('words the act’s own failure, a request that was not accepted and a blank reason', () => {
    expect(problemOf(refused('INTERNAL', 500), { operation }).message).toBe(failed);
    expect(problemOf(refused('VALIDATION_FAILED', 400), { operation }).message).toBe(
      'The change was not accepted. Check what is marked and try again.',
    );
    expect(problemOf(refused('REASON_REQUIRED', 422), { operation }).message).toBe(blank);
    expect(copyFor({ operation, context: 'reason', code: 'VALIDATION_FAILED' })).toBe(
      'The reason was not accepted. Keep it to one line of at most 1000 characters, with no email address or phone number in it.',
    );
  });

  // Break caught: wording that names a role, a key or an approver an offboarding does not have.
  it('names no role and no key', () => {
    const own = STAFF_COPY.filter((rule) => rule.operation === operation);
    expect(own.length).toBeGreaterThan(7);
    for (const rule of own) {
      expect(rule.text, `${rule.context ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /Ops Staff|Senior Ops|Platform Admin|\bstaff\.[a-z_.]+|permission/i,
      );
    }
  });
});

describe('the words of a suspension asking for its grounds', () => {
  it('tell the grounds at their field, in the words of the act', () => {
    expect(
      copyFor({
        operation: 'suspendStaffIdentity',
        context: 'grounds',
        code: 'VALIDATION_FAILED',
      }),
    ).toBe('Choose the grounds of the suspension.');
  });
});

describe('the words of the platform’s own refusals, by the rule each declares', () => {
  const said = (rule: string, operation: string) => problemOf(ruled(rule), { operation });
  const BOTH = ['suspendStaffIdentity', 'offboardStaffIdentity'] as const;
  const SUCCESSION = [
    ['bootstrap_successor_not_approved', 'made through the normal approval and approved'],
    ['bootstrap_successor_no_credential', 'who have set their password'],
    ['bootstrap_successor_no_active_factor', 'who have set up their authenticator'],
    ['bootstrap_successor_not_ready', 'who are active and able to sign in now'],
    [
      'bootstrap_successor_no_sign_in',
      'who have signed in with their current password and authenticator',
    ],
  ] as const;

  // Break caught (D-09-08): a platform refusal told as a stale version, which sends the officer to reload a profile that did not change.
  it.each(BOTH)(
    'tells %s refused for the person’s own account, and for the last administrator',
    (operation) => {
      const own = said('act_on_oneself', operation);
      expect(own.kind).toBe('conflict');
      expect(own.rule).toBe('act_on_oneself');
      expect(own.message).toBe('You can’t do this to your own account.');

      const last = said('last_platform_admin', operation);
      expect(last.rule).toBe('last_platform_admin');
      expect(last.message).toBe(
        'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is suspended or offboarded.',
      );
    },
  );

  // Break caught (state-machines.md section 13.3): one sentence for five conditions, or a condition told as another, or a sentence that does not say nothing was changed.
  it.each(SUCCESSION)(
    'tells an offboarding refused for %s by the condition fewer than two administrators meet',
    (rule, condition) => {
      const problem = said(rule, 'offboardStaffIdentity');

      expect(problem.rule).toBe(rule);
      expect(problem.message).toBe(
        `Retiring a bootstrap administrator needs two other administrators ${condition}. Nothing was changed.`,
      );
      expect(problem.message).not.toContain(rule);
      expect(problem.message).not.toMatch(/Platform Admin|Senior Ops|Ops Staff/);
    },
  );

  it('tells the five conditions in five different sentences', () => {
    const sentences = SUCCESSION.map(([rule]) => said(rule, 'offboardStaffIdentity').message);
    expect(new Set(sentences).size).toBe(5);
  });

  // Break caught: a rule worded for an act that does not meet it, or a rule the table has no words for hiding the conflict or showing the rule itself.
  it('tells a rule an act does not meet, or one the table has no words for, as the conflict it is, and never shows the rule', () => {
    const general = problemOf(refused('STATE_CONFLICT', 409), {
      operation: 'reactivateStaffIdentity',
    }).message;
    for (const rule of [
      'act_on_oneself',
      'last_platform_admin',
      'bootstrap_successor_no_sign_in',
    ]) {
      expect(said(rule, 'reactivateStaffIdentity').message, rule).toBe(general);
    }
    expect(said('bootstrap_successor_no_sign_in', 'suspendStaffIdentity').message).toBe(
      problemOf(refused('STATE_CONFLICT', 409), { operation: 'suspendStaffIdentity' }).message,
    );
    const unknown = said('some_new_rule', 'offboardStaffIdentity');
    expect(unknown.message).toBe(
      problemOf(refused('STATE_CONFLICT', 409), { operation: 'offboardStaffIdentity' }).message,
    );
    expect(unknown.message).not.toContain('some_new_rule');
  });
});

/**
 * The words of a change of a person's role (SLICE-009, Milestone D, S9.29): its proposal, its decision and the history they are read from, in the one table, keyed by operation, context and code and,
 * for a conflict, by the **rule** the refusal declares. Approved by the Product Owner on 6 December 2026 (D-09-17). None names a key; the one authority named is the one the contract makes decide a
 * privileged change.
 */
describe('the words of a change of role', () => {
  const said = (operation: string, code: string | undefined, status: number) =>
    problemOf(refused(code, status), { operation });
  const ruledAs = (rule: string, operation: string) => problemOf(ruled(rule), { operation });
  const ACTS = ['proposeBundleChange', 'approveBundleChange'] as const;

  it.each(ACTS)(
    'tells %s refused for want of the key, for the hub and for a person gone',
    (operation) => {
      expect(said(operation, 'PERMISSION_DENIED', 403)).toMatchObject({
        kind: 'forbidden',
        message: 'Your account can’t do this.',
      });
      expect(said(operation, 'HUB_SCOPE_VIOLATION', 403)).toMatchObject({
        kind: 'forbidden',
        forbidden: 'outside-hubs',
        message: 'This profile belongs to a hub your account does not work in.',
      });
      expect(said(operation, 'NOT_FOUND', 404).message).toBe(
        'This profile could not be found. It may have been removed.',
      );
    },
  );

  // Break caught (the owner's requirement): a conflict told as anything but a profile that moved, which the officer reads again and chooses again on.
  it.each(ACTS)(
    'tells %s refused as a conflict with no rule as the profile changed',
    (operation) => {
      const problem = said(operation, 'STATE_CONFLICT', 409);
      expect(problem.kind).toBe('conflict');
      expect(problem.message).toBe(
        'This profile changed. Nothing was changed: reload it, then choose again.',
      );
      expect(problemOf(ruled(undefined), { operation }).rule).toBeUndefined();
    },
  );

  it.each(ACTS)('tells %s refused on the person’s own account by its rule', (operation) => {
    const own = ruledAs('act_on_oneself', operation);
    expect(own.rule).toBe('act_on_oneself');
    expect(own.message).toBe('You can’t do this to your own account.');
  });

  // Break caught: the last administrator worded as an offboarding's, or a proposal told it (only an approval can take the authority away).
  it('tells an approval refused for the last administrator in the words of a change of role, and a proposal as the general conflict', () => {
    expect(ruledAs('last_platform_admin', 'approveBundleChange').message).toBe(
      'This is the last administrator who can sign in. Another administrator must be able to sign in before this account is changed to a role without it.',
    );
    expect(ruledAs('last_platform_admin', 'proposeBundleChange').message).toBe(
      said('proposeBundleChange', 'STATE_CONFLICT', 409).message,
    );
    const unknown = ruledAs('some_new_rule', 'approveBundleChange');
    expect(unknown.message).toBe(said('approveBundleChange', 'STATE_CONFLICT', 409).message);
    expect(unknown.message).not.toContain('some_new_rule');
  });

  // Break caught (the review of 6 December 2026, finding 1): the refusal of a role the person has no authenticator for told as a profile that moved (the officer would reload and choose again, to the same refusal) or with its rule's name; and a proposal and a decision told in different words.
  it.each(ACTS)(
    'tells %s refused for a person with no authenticator by its rule, as nothing changed and never as a profile that moved',
    (operation) => {
      const problem = ruledAs('authenticator_required', operation);
      expect(problem.rule).toBe('authenticator_required');
      // D-09-22: the words name the way out, the link to a first authenticator (approved by the Product Owner on 8 December 2026).
      expect(problem.message).toBe(
        'This person has no authenticator set up, so they can’t be given a role that needs one. Send them an authenticator link from their profile first. Nothing was changed.',
      );
      expect(problem.message).not.toContain('authenticator_required');
      expect(problem.message).not.toBe(said(operation, 'STATE_CONFLICT', 409).message);
    },
  );

  // Break caught (surfaces/ops-portal.md, the staff record): the three refusals of a decision told as one, or with a key.
  it('tells the refusals of a decision apart: a higher authority, the proposer, and the key', () => {
    expect(said('approveBundleChange', 'INSUFFICIENT_AUTHORITY', 403)).toMatchObject({
      kind: 'forbidden',
      forbidden: 'insufficient-authority',
      message: 'This change involves a role that needs a Platform Admin to decide it.',
    });
    expect(said('approveBundleChange', 'SELF_APPROVAL_FORBIDDEN', 403).message).toBe(
      'You proposed this change, so another officer decides it. Nothing was changed.',
    );
    expect(
      new Set([
        said('approveBundleChange', 'INSUFFICIENT_AUTHORITY', 403).message,
        said('approveBundleChange', 'SELF_APPROVAL_FORBIDDEN', 403).message,
        said('approveBundleChange', 'PERMISSION_DENIED', 403).message,
      ]).size,
    ).toBe(3);
  });

  it('words the acts’ own failures, a request not accepted, and the fields of a proposal', () => {
    expect(said('proposeBundleChange', 'INTERNAL', 500).message).toBe(
      'The change of role could not be proposed. Nothing was changed.',
    );
    expect(said('approveBundleChange', 'INTERNAL', 500).message).toBe(
      'The decision could not be recorded. Nothing was changed.',
    );
    for (const operation of ACTS) {
      expect(said(operation, 'VALIDATION_FAILED', 400).message).toBe(
        'The change was not accepted. Check what is marked and try again.',
      );
      expect(copyFor({ operation, context: 'note', code: 'VALIDATION_FAILED' })).toBe(
        'The note was not accepted. Keep it to one line of at most 1000 characters, with no email address or phone number in it.',
      );
    }
    expect(
      copyFor({
        operation: 'proposeBundleChange',
        context: 'to_role_bundle_id',
        code: 'VALIDATION_FAILED',
      }),
    ).toBe(
      'This role can’t be given: it is not one that can be assigned, or it is the role the person holds now. Choose another.',
    );
    expect(said('proposeBundleChange', 'REASON_REQUIRED', 422).message).toBe(
      'Choose a reason for the change.',
    );
    expect(said('proposeBundleChange', 'REASON_NOT_ACTIVE', 422).message).toBe(
      'That reason can’t be used any more. Choose another.',
    );
  });

  // Break caught (surfaces/ops-portal.md section 8): a history that failed read as an empty one, or the roles that failed told in the words of the form that creates a profile.
  it('says the history and the roles could not be loaded, in the words of this panel', () => {
    expect(said('listStaffBundleChanges', undefined, 500).message).toBe(
      'The changes of role could not be loaded.',
    );
    expect(copyFor({ operation: 'listAssignableStaffRoleBundles', context: 'bundle-change' })).toBe(
      'The roles could not be loaded, so a change of role cannot be proposed now.',
    );
  });

  // Break caught: wording that names a key, a role other than the deciding authority, or a token.
  it('names no key and no role but the one that decides a privileged change', () => {
    const own = STAFF_COPY.filter((rule) =>
      ['proposeBundleChange', 'approveBundleChange', 'listStaffBundleChanges'].includes(
        rule.operation ?? '',
      ),
    );
    expect(own.length).toBeGreaterThan(15);
    for (const rule of own) {
      expect(rule.text, `${rule.context ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /Ops Staff|Senior Ops|\bpermission\.|bundle\.|staff\.[a-z_]+|token|sorry|server/i,
      );
    }
  });
});
