import { CommitOutcomeUnknownError } from '../../database/database-failures.js';
import { ApiException } from '../../http/api-exception.js';
import { ErrorCode } from '../../http/error-codes.js';
import type { Metrics } from '../ports/metrics.port.js';
import {
  SIGN_IN_STANDINGS,
  SUCCESSOR_REFUSAL_RULES,
  type IdentityAccessRemovalAct,
  type IdentityAccessRemovalOutcome,
  type IdentityDecisionAct,
  type SignInPrincipal,
  type SuccessorRefusalRule,
} from './identity-administration-vocabulary.js';

/**
 * What the acts of identity administration count of their failure modes (SLICE-009, S9.33; OBSERVABILITY_AND_RECOVERY.md section 3, the *Identity administration* row, and section 4.3f). **A counter is an outcome class from a
 * closed set and never an identifier**: which rider, which staff member, which proposal and which officer are in the audit event of the act, and a count of any of them is the registry's to drop, not this code's to widen.
 * Every function takes the registry as the application may not have composed one (a test of the act alone, an application with no private metrics endpoint), and then counts nothing and changes nothing; **a count never
 * changes the outcome of the act it is made in**, and none is made for a record, a person or a note.
 */

/** What an act throws for a record that is not as the officer read it: the refusal, made and counted as one (see `staleDecision`). */
export type StaleRefusal = (message: string) => ApiException;

/**
 * The refusal of a decision whose record is not as the officer read it: the version it was read at has moved, or it is no longer in the state the act needs (a person who is no longer active, a proposal that was decided or
 * replaced). It is **`STATE_CONFLICT`** with no rule, which is how the contract answers both, and it is counted under the act so that a rate of them can be told from the ordinary clash of two officers
 * (`identity_decision_conflicts_total{act}`). The caller throws what this returns, so a refusal and its count cannot be separated. **A refusal by a rule of the act is not this one**: an act on oneself, the last active
 * Platform Admin and a bootstrap administrator's missing successors are also answered `STATE_CONFLICT`, each with the rule it names (`details.rule`), and are not counted here.
 */
export function staleDecision(
  metrics: Metrics | undefined,
  act: IdentityDecisionAct,
  message: string,
): ApiException {
  metrics?.increment('identity_decision_conflicts_total', { act });
  return ApiException.of(ErrorCode.StateConflict, message);
}

/** `staleDecision` for one act, for the guards that raise the refusal themselves (the version of a record) and for the acts that refuse in several places. */
export const staleDecisionOf =
  (metrics: Metrics | undefined, act: IdentityDecisionAct): StaleRefusal =>
  (message) =>
    staleDecision(metrics, act, message);

/** The rule the code named for a refused retirement if it is one of the five the catalogue states, and `OTHER` for every other. */
export function successorRuleOf(rule: string | undefined): SuccessorRefusalRule {
  return SUCCESSOR_REFUSAL_RULES.find((each) => each === rule && each !== 'OTHER') ?? 'OTHER';
}

/**
 * The retirement of a bootstrap administrator refused for want of two qualifying successors (`staff_offboarding_refused_total{rule}`): counted at the refusal, by the first condition that fewer than two candidates meet.
 * Nothing was changed, and the refusal itself is the caller's (a `STATE_CONFLICT` with this rule).
 */
export function countSuccessorRefusal(
  metrics: Metrics | undefined,
  rule: string | undefined,
): void {
  metrics?.increment('staff_offboarding_refused_total', { rule: successorRuleOf(rule) });
}

/** A refusal the platform makes by its rules: an `ApiException` that answers a request with a `4xx`. It is the rule working, and **the transaction it rolled back left the person exactly as they were**. */
function isRefusal(error: unknown): boolean {
  return error instanceof ApiException && error.getStatus() < 500;
}

/**
 * What is known of the outcome of an act that failed (the review of 6 December 2026, finding 7): **`UNKNOWN` when the commit was in flight and its outcome is not known** (`CommitOutcomeUnknownError`, however deep in the
 * chain of causes it is: the connection ended or the request's budget ran out while COMMIT was in flight, or the server's answer did not say which), in which case the act **may have committed** and the person may already
 * have lost the access; `ROLLED_BACK` for every other failure of the act, which is one the work raised, one the server made by refusing a statement or the commit itself (`TransactionRolledBackError`), or a time bound the
 * database ended it with, each of which left nothing kept. The work of the act is the only thing that runs in the transaction this wraps, so nothing here is raised after a commit that succeeded.
 */
export function accessRemovalOutcomeOf(error: unknown): IdentityAccessRemovalOutcome {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof CommitOutcomeUnknownError) return 'UNKNOWN';
    current = current.cause;
  }
  return 'ROLLED_BACK';
}

/**
 * Runs the transaction of an act that exists to **end someone's access** and counts it once when it **failed operationally** (`identity_access_removals_failed_total{act,outcome}`): an unexpected error, a lock or a
 * transaction that timed out, an audit write that could not commit, a request whose budget ended, a commit whose outcome is not known. **The count says what is known**: `ROLLED_BACK` when the transaction is known to have
 * rolled back, so that **the person keeps the access the act was to end** until it is made again and succeeds; `UNKNOWN` when the commit's outcome is not known (see `accessRemovalOutcomeOf`), so that **the act may have
 * succeeded** and the person's standing and sessions are read before it is repeated. It is how the officer who was answered with a failure, and the person on call, learn that something has to be checked. **A refusal by a
 * rule of the act (an `ApiException` of a `4xx`) is not a failure**: nothing was meant to change, and it is counted, if at all, by the stale decision or the rule it names. The error is rethrown unchanged. An act that
 * does not end access in this call (`endsAccess` false: a rider made `ACTIVE`, a bundle change rejected) is run as it is and counts nothing. **What this does not see is an act that succeeded and left a session usable**:
 * it throws nothing, so it never comes here; that postcondition is held by the tests that present every session's credential after each act (`access-removal-postcondition.db.test.ts`) and is described in
 * OBSERVABILITY_AND_RECOVERY.md section 4.3f.
 */
export async function countingFailedRemoval<T>(
  metrics: Metrics | undefined,
  act: IdentityAccessRemovalAct,
  endsAccess: boolean,
  run: () => Promise<T>,
): Promise<T> {
  if (!endsAccess) return run();
  try {
    return await run();
  } catch (error) {
    if (!isRefusal(error)) {
      metrics?.increment('identity_access_removals_failed_total', {
        act,
        outcome: accessRemovalOutcomeOf(error),
      });
    }
    throw error;
  }
}

/**
 * A sign-in refused because the person's standing forbids it (`identity_sign_in_refused_for_standing_total{principal,standing}`): the person exists and is not `ACTIVE`. It is called where the sign-in already judges the
 * standing and **changes nothing of the answer** (`INVALID_CREDENTIALS`, the dummy derivation, no further statement); a status that is `ACTIVE`, or that is not one of the closed set, counts nothing, so that this never
 * throws in the middle of a sign-in. No alert reads it: the refusal is the rule working, and the volume is a person's and not a fault.
 */
export function countSignInRefusedForStanding(
  metrics: Metrics | undefined,
  principal: SignInPrincipal,
  status: string,
): void {
  const standing = SIGN_IN_STANDINGS.find((each) => each === status);
  if (standing === undefined) return;
  metrics?.increment('identity_sign_in_refused_for_standing_total', { principal, standing });
}
