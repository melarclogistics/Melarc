import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import {
  ESCALATION_NOTICE_RULES,
  type EscalationNoticeRule,
  type VendorDecisionAct,
} from '../platform/auth/vendor/vendor-vocabulary.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';

/**
 * What the acts of vendor administration count of their failure modes (SLICE-008, S8.30; OBSERVABILITY_AND_RECOVERY.md section 3, the *Vendor administration* row, and section 4.3e). **A counter is an outcome class from
 * a closed set and never an identifier**: which vendor, which item and which officer are in the audit event of the act, and a count of any of them is the registry's to drop, not this code's to widen. Every function takes the
 * registry as the application may not have composed one (a test of the act alone, an application with no private metrics endpoint), and then counts nothing and changes nothing.
 */

/**
 * The refusal of a decision whose record is not as the officer read it: the version it was read at has moved, or it is no longer in the state the decision needs. It is **`STATE_CONFLICT`**, which is how the contract answers
 * both, and it is counted under the act so that a rate of them can be told from the ordinary clash of two officers (`vendor_decision_conflicts_total{act}`). The caller throws what this returns, so a refusal and its count
 * cannot be separated. **A refusal by a rule of the act is not this one**: a return that is not available and a termination with an item still held are answered `STATE_CONFLICT` as well, and are not counted.
 */
export function staleDecision(
  metrics: Metrics | undefined,
  act: VendorDecisionAct,
  message: string,
): ApiException {
  metrics?.increment('vendor_decision_conflicts_total', { act });
  return ApiException.of(ErrorCode.StateConflict, message);
}

/** A suspension that has committed: it held an item for at least one order, or it held none (`vendor_suspensions_total{result}`). A refused or rolled-back suspension is never counted: the caller counts after the commit. */
export function countSuspension(metrics: Metrics | undefined, itemsHeld: number | undefined): void {
  if (itemsHeld === undefined) return;
  metrics?.increment('vendor_suspensions_total', {
    result: itemsHeld > 0 ? 'HELD_ITEMS' : 'HELD_NOTHING',
  });
}

/** The rule the database named for a refused notice if it is one of the three the catalogue states, and `OTHER` for every other. */
export function escalationNoticeRuleOf(rule: string | undefined): EscalationNoticeRule {
  return ESCALATION_NOTICE_RULES.find((each) => each === rule && each !== 'OTHER') ?? 'OTHER';
}

/** An escalation refused for want of a notice that is part of the rule (`vendor_escalations_refused_total{rule}`); the item is as it was. */
export function countEscalationRefusal(
  metrics: Metrics | undefined,
  rule: string | undefined,
): void {
  metrics?.increment('vendor_escalations_refused_total', { rule: escalationNoticeRuleOf(rule) });
}
