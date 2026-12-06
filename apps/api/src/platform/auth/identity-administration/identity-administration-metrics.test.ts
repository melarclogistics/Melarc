import { describe, expect, it } from 'vitest';

import { ApiException } from '../../http/api-exception.js';
import { ErrorCode } from '../../http/error-codes.js';
import { parseExposition } from '../../metrics/alert-rules.js';
import { BoundedMetrics } from '../../metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../metrics/exposition.js';
import {
  CommitOutcomeUnknownError,
  DatabaseDeadlineError,
  TransactionRolledBackError,
} from '../../database/database-failures.js';
import {
  accessRemovalOutcomeOf,
  countingFailedRemoval,
  countSignInRefusedForStanding,
  countSuccessorRefusal,
  staleDecision,
  staleDecisionOf,
  successorRuleOf,
} from './identity-administration-metrics.js';
import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_DECISION_ACTS,
  SIGN_IN_PRINCIPALS,
  SIGN_IN_STANDINGS,
  SUCCESSOR_REFUSAL_RULES,
} from './identity-administration-vocabulary.js';

/**
 * What the acts of identity administration count of their failure modes (SLICE-009, S9.33), on the real registry and the real catalogue under the throwing policy: a label value the catalogue does not state fails here, as it
 * would in a test of the application, and the exposition is what the private endpoint would serve.
 */
function registry() {
  const metrics = new BoundedMetrics({
    policy: 'throw',
    clock: { monotonicMilliseconds: () => 0 },
  });
  /** Every sample of the exposition that is not zero, by its name and labels as the exposition writes them. */
  const counted = (): Record<string, number> =>
    Object.fromEntries(
      [...parseExposition(renderExposition(metrics.snapshot(), [])).entries()].filter(
        ([, value]) => value !== 0,
      ),
    );
  return { metrics, counted };
}

describe('a decision refused as stale (identity_decision_conflicts_total)', () => {
  // Break caught: a stale decision that is refused and not counted, counted under another act, or counted twice; and a refusal that is anything but STATE_CONFLICT with no rule, which is how a stale decision is told from a refusal by a rule.
  it.each(IDENTITY_DECISION_ACTS)(
    'is STATE_CONFLICT with no rule and the message given, and counts the act %s once and no other',
    (act) => {
      const { metrics, counted } = registry();

      const refusal = staleDecision(metrics, act, 'The record has changed since it was read.');

      expect(refusal).toBeInstanceOf(ApiException);
      expect(refusal.code).toBe(ErrorCode.StateConflict);
      expect(refusal.getStatus()).toBe(409);
      expect(refusal.message).toBe('The record has changed since it was read.');
      expect(refusal.details).toBeUndefined();
      expect(counted()).toEqual({ [`identity_decision_conflicts_total{act="${act}"}`]: 1 });
    },
  );

  // Break caught: the factory for the guards that raise the refusal themselves counting under another act, or not counting.
  it('is made for one act by staleDecisionOf, and counts each refusal it makes once', () => {
    const { metrics, counted } = registry();
    const stale = staleDecisionOf(metrics, 'STAFF_OFFBOARDING');

    const first = stale('The profile has changed since it was read');
    stale('The profile is no longer in the status the act read');

    expect(first.code).toBe(ErrorCode.StateConflict);
    expect(first.message).toBe('The profile has changed since it was read');
    expect(counted()).toEqual({ 'identity_decision_conflicts_total{act="STAFF_OFFBOARDING"}': 2 });
  });

  // Break caught: an application composed with no registry (a test of the act alone) failing an act it is only counting, or a refusal that is not made.
  it('is refused all the same, and counts nothing, where no registry was composed', () => {
    const refusal = staleDecision(undefined, 'RIDER_DECISION', 'The record has changed.');

    expect(refusal.code).toBe(ErrorCode.StateConflict);
    expect(() => {
      staleDecisionOf(undefined, 'BUNDLE_DECISION')('The record has changed.');
      countSuccessorRefusal(undefined, 'bootstrap_successor_no_sign_in');
      countSignInRefusedForStanding(undefined, 'STAFF', 'SUSPENDED');
    }).not.toThrow();
  });
});

describe('a bootstrap administrator’s retirement refused for want of successors (staff_offboarding_refused_total)', () => {
  // Break caught: a rule of the five the catalogue states counted under another, or not counted.
  it.each(SUCCESSOR_REFUSAL_RULES.filter((rule) => rule !== 'OTHER'))(
    'is counted under the rule %s the code named, and under no other',
    (rule) => {
      const { metrics, counted } = registry();

      countSuccessorRefusal(metrics, rule);

      expect(successorRuleOf(rule)).toBe(rule);
      expect(counted()).toEqual({ [`staff_offboarding_refused_total{rule="${rule}"}`]: 1 });
    },
  );

  // Break caught: a rule the catalogue does not state counted under its own name, which the registry refuses in test and drops in production, and a refusal that names none lost.
  it.each([undefined, '', 'OTHER', 'a rule nobody named', 'bootstrap_successor_no_sign_in '])(
    'is counted under OTHER when the code named %j',
    (rule) => {
      const { metrics, counted } = registry();

      countSuccessorRefusal(metrics, rule);

      expect(successorRuleOf(rule)).toBe('OTHER');
      expect(counted()).toEqual({ 'staff_offboarding_refused_total{rule="OTHER"}': 1 });
    },
  );
});

describe('an act that ends access and failed (identity_access_removals_failed_total)', () => {
  // Break caught: an act that ends access counted under another act, counted twice, or not counted when it fails.
  it.each(IDENTITY_ACCESS_REMOVAL_ACTS)(
    'counts %s once when it fails operationally, and rethrows the same error unchanged',
    async (act) => {
      const { metrics, counted } = registry();
      const failure = new Error('The transaction was rolled back');

      await expect(
        countingFailedRemoval(metrics, act, true, () => Promise.reject(failure)),
      ).rejects.toBe(failure);

      expect(counted()).toEqual({
        [`identity_access_removals_failed_total{act="${act}",outcome="ROLLED_BACK"}`]: 1,
      });
    },
  );

  // Break caught: an act that succeeded counted as a failure, or its answer changed by being counted.
  it('counts nothing for an act that succeeds, and answers what the act answered', async () => {
    const { metrics, counted } = registry();
    const answer = { etag: '"1"' };

    await expect(
      countingFailedRemoval(metrics, 'STAFF_SUSPENSION', true, () => Promise.resolve(answer)),
    ).resolves.toBe(answer);

    expect(counted()).toEqual({});
  });

  // Break caught: a refusal by a rule of the act (a stale version, a refused authority, a validation) counted as an act that failed, which would page the people on call for the ordinary clash of two officers; and the reverse, a failure of
  // the platform that is answered with a status of its own (a 5xx) taken for a refusal.
  it.each([
    [400, ErrorCode.ValidationFailed],
    [401, ErrorCode.SessionInvalid],
    [403, ErrorCode.InsufficientAuthority],
    [404, ErrorCode.NotFound],
    [409, ErrorCode.StateConflict],
    [422, ErrorCode.SelfApprovalForbidden],
  ])(
    'does not count a refusal of status %i (%s): the person was left exactly as they were',
    async (status, code) => {
      const { metrics, counted } = registry();
      const refusal = new ApiException(code, status, 'Refused');

      await expect(
        countingFailedRemoval(metrics, 'RIDER_OFFBOARDING', true, () => Promise.reject(refusal)),
      ).rejects.toBe(refusal);

      expect(counted()).toEqual({});
    },
  );

  it.each([500, 503])(
    'counts an ApiException of status %i as an act that failed',
    async (status) => {
      const { metrics, counted } = registry();
      const failure = new ApiException(ErrorCode.TrustDataUnavailable, status, 'Unavailable');

      await expect(
        countingFailedRemoval(metrics, 'STAFF_OFFBOARDING', true, () => Promise.reject(failure)),
      ).rejects.toBe(failure);

      expect(counted()).toEqual({
        'identity_access_removals_failed_total{act="STAFF_OFFBOARDING",outcome="ROLLED_BACK"}': 1,
      });
    },
  );

  // Break caught (the review of 6 December 2026, finding 7): a commit whose outcome is not known counted as a rollback, which would tell the person on call that the person kept an access they may already have lost; an unknown outcome
  // that is lost when the error is wrapped on its way up; a rollback the server made counted as unknown.
  it.each([
    ['budget-expired', 'UNKNOWN'],
    ['connection-lost', 'UNKNOWN'],
    ['unrecognized-completion', 'UNKNOWN'],
  ] as const)(
    'counts a commit that was in flight when %s as an outcome that is not known, never as a rollback',
    async (reason, outcome) => {
      const { metrics, counted } = registry();
      const failure = new CommitOutcomeUnknownError(reason, {
        cause: new Error('the connection ended'),
      });

      await expect(
        countingFailedRemoval(metrics, 'STAFF_SUSPENSION', true, () => Promise.reject(failure)),
      ).rejects.toBe(failure);

      expect(counted()).toEqual({
        [`identity_access_removals_failed_total{act="STAFF_SUSPENSION",outcome="${outcome}"}`]: 1,
      });
    },
  );

  it('reads an outcome that is not known through the causes of the error that carries it', async () => {
    const { metrics, counted } = registry();
    const wrapped = new Error('the act failed', {
      cause: new Error('the unit of work failed', {
        cause: new CommitOutcomeUnknownError('connection-lost', { cause: new Error('reset') }),
      }),
    });

    await expect(
      countingFailedRemoval(metrics, 'RIDER_OFFBOARDING', true, () => Promise.reject(wrapped)),
    ).rejects.toBe(wrapped);

    expect(counted()).toEqual({
      'identity_access_removals_failed_total{act="RIDER_OFFBOARDING",outcome="UNKNOWN"}': 1,
    });
  });

  it('counts a rollback the server made, a time bound and an error of the work as rolled back', () => {
    const failures = [
      new TransactionRolledBackError({ cause: new Error('a statement was refused') }),
      new DatabaseDeadlineError('statement', '57014', { cause: new Error('canceled') }),
      new Error('the work raised'),
    ];
    for (const failure of failures) {
      expect(accessRemovalOutcomeOf(failure), failure.name).toBe('ROLLED_BACK');
    }
    expect(accessRemovalOutcomeOf('a timeout')).toBe('ROLLED_BACK');
  });

  // Break caught: a failure that is not an Error at all (a rejection with text, as a driver or a budget may give) lost.
  it('counts a rejection that is not an Error, and rethrows it', async () => {
    const { metrics, counted } = registry();

    await expect(
      countingFailedRemoval(metrics, 'BUNDLE_DECISION', true, () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejection that is not an Error is the case under test
        Promise.reject('a timeout'),
      ),
    ).rejects.toBe('a timeout');

    expect(counted()).toEqual({
      'identity_access_removals_failed_total{act="BUNDLE_DECISION",outcome="ROLLED_BACK"}': 1,
    });
  });

  // Break caught: an act that does not end access in this call (a rider made ACTIVE again, a bundle change rejected) counted as one that was to end it.
  it('counts nothing for an act that does not end access in this call, and rethrows the same error', async () => {
    const { metrics, counted } = registry();
    const failure = new Error('The transaction was rolled back');

    await expect(
      countingFailedRemoval(metrics, 'RIDER_AVAILABILITY', false, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    await expect(
      countingFailedRemoval(metrics, 'BUNDLE_DECISION', false, () => Promise.resolve('rejected')),
    ).resolves.toBe('rejected');

    expect(counted()).toEqual({});
  });

  // Break caught: an application composed with no registry changing the failure of an act it is only counting, or failing it.
  it('rethrows the same error and counts nothing where no registry was composed', async () => {
    const failure = new Error('The transaction was rolled back');

    await expect(
      countingFailedRemoval(undefined, 'STAFF_SUSPENSION', true, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    await expect(
      countingFailedRemoval(undefined, 'STAFF_SUSPENSION', true, () => Promise.resolve(1)),
    ).resolves.toBe(1);
  });
});

describe('a sign-in refused for the person’s standing (identity_sign_in_refused_for_standing_total)', () => {
  const PAIRS = SIGN_IN_PRINCIPALS.flatMap((principal) =>
    SIGN_IN_STANDINGS.map((standing) => [principal, standing] as const),
  );

  // Break caught: a standing counted under another, a principal under the other, or a pair that is not counted.
  it.each(PAIRS)(
    'counts %s refused for the standing %s once and no other pair',
    (principal, standing) => {
      const { metrics, counted } = registry();

      countSignInRefusedForStanding(metrics, principal, standing);

      expect(counted()).toEqual({
        [`identity_sign_in_refused_for_standing_total{principal="${principal}",standing="${standing}"}`]: 1,
      });
    },
  );

  // Break caught: an ACTIVE person counted as refused for their standing (the counter would then be every sign-in), a status the catalogue does not state counted under its own name (which the registry refuses in test, in the
  // middle of a sign-in), or one that throws.
  it.each(['ACTIVE', '', 'active', 'SUSPENDED ', 'DISABLED', 'LOCKED'])(
    'counts nothing, and never throws, for the status %j',
    (status) => {
      const { metrics, counted } = registry();

      expect(() => {
        countSignInRefusedForStanding(metrics, 'STAFF', status);
        countSignInRefusedForStanding(metrics, 'RIDER', status);
      }).not.toThrow();

      expect(counted()).toEqual({});
    },
  );
});
