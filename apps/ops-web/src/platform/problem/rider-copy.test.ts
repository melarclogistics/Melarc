import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { copyFor, problemOf, PROBLEM_COPY } from './problem-copy';
import { RIDER_COPY } from './rider-copy';

/**
 * The words of the rider screens (S0.60), in the one table the Ops Portal keeps, keyed by operation, context and code (COMPONENT_PATTERNS
 * section 33). Proposed here for the Product Owner to review with the composed screens. The tests pin what each refusal says, that each refused
 * act names its own permission, and that none of the wording can name a role, show a credential or promise what the API does not.
 */
const refused = (code: string | undefined, status: number): ApiError =>
  new ApiError({ kind: 'http', status, ...(code === undefined ? {} : { code }) });

const OPERATIONS = [
  'listRiders',
  'getRider',
  'registerRiderDevice',
  'reregisterRiderDevice',
  'revokeRiderDevice',
];

/** The two acts of rider onboarding (SLICE-009, S9.9), whose words were approved by the Product Owner on 6 December 2026 (D-09-17). */
const ONBOARDING = ['createRiderIdentity', 'approveRiderIdentity'];

/** The four acts of a rider's standing (SLICE-009, Milestone B, S9.18), whose words were approved by the Product Owner on 6 December 2026 (D-09-17). */
const STANDING = ['setRiderAvailability', 'suspendRider', 'reactivateRider', 'offboardRider'];

describe('the words of the table', () => {
  it('are in the table the screens read', () => {
    for (const rule of RIDER_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a rule written for a place nothing asks for, which is words nobody will ever read.
  it('has no rule for an operation the rider screens do not have', () => {
    for (const rule of RIDER_COPY) {
      expect([...OPERATIONS, ...ONBOARDING, ...STANDING], rule.text).toContain(rule.operation);
    }
  });

  it('has no two rules for the same place', () => {
    const places = RIDER_COPY.map(
      (rule) => `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`,
    );
    expect(new Set(places).size).toBe(places.length);
  });
});

describe('the words of the reads', () => {
  it.each([
    ['listRiders', undefined, 500, 'The riders could not be loaded.'],
    [
      'listRiders',
      'VALIDATION_FAILED',
      400,
      'That search was not accepted. Use at most 128 characters.',
    ],
    ['getRider', undefined, 500, 'This rider could not be loaded.'],
    ['getRider', 'NOT_FOUND', 404, 'This rider could not be found.'],
    [
      'getRider',
      'HUB_SCOPE_VIOLATION',
      403,
      'This rider belongs to a hub your account does not work in.',
    ],
  ])('%s %s %s says %j', (operation, code, status, message) => {
    expect(problemOf(refused(code, status), { operation }).message).toBe(message);
  });
});

describe('the words of the acts on a rider’s device', () => {
  // Break caught (ops-portal.md section 7): a refusal of authority that names the wrong key, so that an administrator is asked to grant the
  // wrong permission.
  it.each([
    ['registerRiderDevice', 'staff.device.register'],
    ['reregisterRiderDevice', 'staff.device.reregister'],
    ['revokeRiderDevice', 'staff.device.revoke'],
  ])(
    'tells a refusal of %s as what the account cannot do, without the key %s',
    (operation, key) => {
      const problem = problemOf(refused('PERMISSION_DENIED', 403), { operation });

      expect(problem.message).toMatch(
        /^Your account can’t .+\. Ask an administrator for access\.$/,
      );
      expect(problem.message).not.toContain(key);
      expect(problem.message).not.toMatch(/Ops Staff|Senior Ops|Platform Admin/);
    },
  );

  it.each(OPERATIONS.slice(2))('tells a rider in another hub as that, for %s', (operation) => {
    const problem = problemOf(refused('HUB_SCOPE_VIOLATION', 403), { operation });

    expect(problem).toMatchObject({ kind: 'forbidden', forbidden: 'outside-hubs' });
    expect(problem.message).toMatch(/hub your account does not work in|own hub/);
  });

  it.each(OPERATIONS.slice(2))('tells a rider that is not there as that, for %s', (operation) => {
    expect(problemOf(refused('NOT_FOUND', 404), { operation }).message).toBe(
      'This rider could not be found.',
    );
  });

  // A refusal with no meaning of its own (a failed check of the request's origin, say) is worded as the operation's general failure.
  it.each(OPERATIONS.slice(2))(
    'words a refusal that has no words of its own as the operation’s own, for %s',
    (operation) => {
      const text = copyFor({ operation });

      expect(text).toBeDefined();
      expect(problemOf(refused('CSRF_VALIDATION_FAILED', 403), { operation }).message).toBe(text);
    },
  );

  // Break caught: a refusal of a request the officer wrote nothing in told as a mistake of theirs ("what was entered").
  it('does not tell a refusal of the registration as a mistake in what was entered', () => {
    expect(
      problemOf(refused('VALIDATION_FAILED', 400), { operation: 'registerRiderDevice' }).message,
    ).toBe('The code could not be made. Nothing was changed.');
  });

  it('says a first device cannot be registered, in the causes it has, and not as a replacement', () => {
    const problem = problemOf(refused('STATE_CONFLICT', 409), { operation: 'registerRiderDevice' });

    expect(problem.kind).toBe('conflict');
    expect(problem.message).toMatch(/already has an active device, or has had one revoked/);
    expect(problem.message).toMatch(/a replacement binds the rider again/);
  });

  it('says a replacement cannot be registered, in the causes it has, and not as a first device', () => {
    const problem = problemOf(refused('STATE_CONFLICT', 409), {
      operation: 'reregisterRiderDevice',
    });

    expect(problem.kind).toBe('conflict');
    expect(problem.message).toMatch(/changed after you opened this page/);
    expect(problem.message).toMatch(/register a first one instead/);
  });

  it('words the verification note by its own context, and not the reason’s', () => {
    expect(
      copyFor({
        operation: 'reregisterRiderDevice',
        context: 'verification-note',
        code: 'VALIDATION_FAILED',
      }),
    ).toBe(
      'Say how you verified the rider’s identity in person, in one line. Leave out email addresses and telephone numbers.',
    );
    expect(
      copyFor({
        operation: 'reregisterRiderDevice',
        context: 'verification-note',
        code: 'REASON_REQUIRED',
      }),
    ).toBe('Say how you verified the rider’s identity in person.');
  });

  // Break caught: a lost answer worded as a refusal, or one that promises a retry for an act that takes no key.
  it('says what a lost answer may mean, in the way out each act has', () => {
    expect(copyFor({ operation: 'registerRiderDevice', context: 'unknown-outcome' })).toBe(
      'We could not confirm whether the code was made. Try again: the same attempt is repeated safely, and no second code is made.',
    );
    const replaced = copyFor({ operation: 'reregisterRiderDevice', context: 'unknown-outcome' });
    expect(replaced).toMatch(/a new code ends any earlier one/);
    expect(replaced).not.toMatch(/Try again/);
  });
});

describe('the words of rider onboarding (SLICE-009, approved 6 December 2026, D-09-17)', () => {
  // Break caught (AC-RIDER-09): a phone held by another rider or by a sender told as who holds it, or not at the phone.
  it('tells a phone already held as in use, and no more', () => {
    expect(
      copyFor({
        operation: 'createRiderIdentity',
        context: 'phone-duplicate',
        code: 'VALIDATION_FAILED',
      }),
    ).toBe('That number is already in use.');
  });

  it('tells a hub the officer cannot place a rider in as that', () => {
    expect(
      problemOf(refused('HUB_SCOPE_VIOLATION', 403), { operation: 'createRiderIdentity' }).message,
    ).toBe('You cannot place a rider in that hub.');
  });

  // Break caught (surfaces/ops-portal.md, the rider record): the three refusals of a decision told as one, or by a role or a key.
  it.each([
    ['SELF_APPROVAL_FORBIDDEN', 422, 'You made this rider, so a different approver decides it.'],
    [
      'PERMISSION_DENIED',
      403,
      'An approver decides this. Your account can read this rider and cannot decide it.',
    ],
    [
      'STATE_CONFLICT',
      409,
      'This rider changed after you opened it, so nothing was decided. Read it again, then choose again.',
    ],
    ['REASON_REQUIRED', 422, 'Say why this rider is rejected.'],
  ])('tells %s of a decision in its own words', (code, status, message) => {
    expect(problemOf(refused(code, status), { operation: 'approveRiderIdentity' }).message).toBe(
      message,
    );
  });

  // Break caught: a lost answer to a creation told as a failure, or with a retry that could add the rider twice.
  it('says that a lost answer to a creation is safe to send again', () => {
    expect(copyFor({ operation: 'createRiderIdentity', context: 'unknown-outcome' })).toMatch(
      /cannot add the rider twice/,
    );
  });
});

describe('the words of a rider’s standing (SLICE-009, Milestone B, approved 6 December 2026, D-09-17)', () => {
  const CHANGED = 'This rider changed. Nothing was changed: reload it, then choose again.';

  // Break caught (surfaces/ops-portal.md, the rider record): the three refusals of a standing act told as one, in another operation's words, or by a role or a key. The same three sentences for each of the four.
  it.each(STANDING)('tells the three refusals of %s in three sentences', (operation) => {
    const denied = problemOf(refused('PERMISSION_DENIED', 403), { operation });
    const otherHub = problemOf(refused('HUB_SCOPE_VIOLATION', 403), { operation });
    const changed = problemOf(refused('STATE_CONFLICT', 409), { operation });

    expect(denied).toMatchObject({ kind: 'forbidden', forbidden: 'permission-missing' });
    expect(denied.message).toBe('Your account can’t do this.');
    expect(otherHub).toMatchObject({ kind: 'forbidden', forbidden: 'outside-hubs' });
    expect(otherHub.message).toBe('You can’t act on a rider of another hub.');
    expect(changed.kind).toBe('conflict');
    expect(changed.message).toBe(CHANGED);
    expect(new Set([denied.message, otherHub.message, changed.message]).size).toBe(3);
  });

  it.each(STANDING)('tells a rider that is not there as that, for %s', (operation) => {
    expect(problemOf(refused('NOT_FOUND', 404), { operation }).message).toBe(
      'This rider could not be found.',
    );
  });

  // Break caught: a conflict that does not say nothing was changed, so that the officer is left to wonder whether the act was done.
  it('says in the conflict that nothing was changed, and what to do', () => {
    expect(CHANGED).toMatch(/Nothing was changed/);
    expect(CHANGED).toMatch(/reload it, then choose again/);
  });

  // Break caught: a blank reason told in another act's words ("Say why this rider is rejected" for a suspension), or at the wrong place.
  it.each([
    ['suspendRider', 'Say why this rider is suspended.'],
    ['reactivateRider', 'Say why this suspension is lifted.'],
    ['offboardRider', 'Say why this rider is offboarded.'],
  ])('tells a blank reason of %s in its own words, at the reason', (operation, words) => {
    expect(problemOf(refused('REASON_REQUIRED', 422), { operation }).message).toBe(words);
    expect(copyFor({ operation, context: 'reason', code: 'REASON_REQUIRED' })).toBe(words);
  });

  // Break caught: a free text the audit refuses told as a mistake the officer cannot find, or in the words of the other field.
  it.each([
    ['suspendRider', 'reason', 'The reason was not accepted.'],
    ['reactivateRider', 'reason', 'The reason was not accepted.'],
    ['offboardRider', 'reason', 'The reason was not accepted.'],
    ['setRiderAvailability', 'note', 'The note was not accepted.'],
  ])(
    'tells %s refusing its %s at the field, and says what is accepted',
    (operation, context, start) => {
      const words = copyFor({ operation, context, code: 'VALIDATION_FAILED' });

      expect(words).toContain(start);
      expect(words).toContain('one line of at most 1000 characters');
      expect(words).toContain('no email address or phone number');
    },
  );

  it('words a missing choice at the choice', () => {
    expect(
      copyFor({ operation: 'suspendRider', context: 'grounds', code: 'VALIDATION_FAILED' }),
    ).toBe('Choose the grounds of the suspension.');
    expect(
      copyFor({ operation: 'setRiderAvailability', context: 'status', code: 'VALIDATION_FAILED' }),
    ).toBe('Choose the availability to move this rider to.');
  });

  it('words a request that was not accepted, and a failure that is the operation’s own', () => {
    for (const operation of STANDING) {
      expect(problemOf(refused('VALIDATION_FAILED', 400), { operation }).message).toBe(
        'The change was not accepted. Check what is marked and try again.',
      );
      // A refusal with no words of its own (a failed check of the request's origin) is the operation's own failure, which says that nothing was changed.
      expect(problemOf(refused('CSRF_VALIDATION_FAILED', 403), { operation }).message).toMatch(
        /Nothing was changed\.$/,
      );
    }
  });

  // Break caught: a standing act worded as sending something to the rider, moving a run or signing someone in, which none of them does.
  it('promises nothing the acts do not do: no message to the rider, no run moved, no one signed in', () => {
    for (const rule of RIDER_COPY.filter((each) => STANDING.includes(each.operation ?? ''))) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /\btold\b|notif|message|sent|signed in|moved|transfer/i,
      );
    }
  });

  it('has a rule of its own for every standing act, for each of the three refusals and a request not accepted', () => {
    for (const operation of STANDING) {
      for (const code of [
        'PERMISSION_DENIED',
        'HUB_SCOPE_VIOLATION',
        'STATE_CONFLICT',
        'NOT_FOUND',
        'VALIDATION_FAILED',
      ]) {
        expect(
          RIDER_COPY.some(
            (rule) =>
              rule.operation === operation && rule.code === code && rule.context === undefined,
          ),
          `${operation} ${code}`,
        ).toBe(true);
      }
    }
  });
});

describe('what no wording of these screens may be', () => {
  it('has rules for these screens', () => {
    expect(RIDER_COPY.length).toBeGreaterThan(20);
  });

  // Break caught: wording that talks about a PIN, a key or a code's content as if the screen could show one. It says what was done and what
  // the officer can do; the credential itself is never anywhere near.
  it('never mentions a token, a secret, a key made by the handset, a hash or an address', () => {
    for (const rule of RIDER_COPY) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /token|secret|private key|public key|https?:|melarc-rider|#|hash/i,
      );
    }
  });

  // Break caught: a sentence that blames the person, apologises, or hides the next step.
  it('does not apologise or blame', () => {
    for (const rule of RIDER_COPY) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /sorry|oops|unfortunately|you failed|your fault|invalid input/i,
      );
    }
  });

  // Break caught: a role named where the permission key belongs: roles are not the authority (never authorize on role names).
  it('names no role', () => {
    for (const rule of RIDER_COPY) {
      expect(rule.text, `${rule.operation ?? ''} ${rule.code ?? ''}`).not.toMatch(
        /Ops Staff|Senior Ops|Platform Admin|\bRider Admin\b/,
      );
    }
  });
});
