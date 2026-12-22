import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import {
  APPROVAL_CHECK_OF_RULE,
  CALL_OUTCOMES,
  type ApprovalCheck,
  type AssistedReceiptConfirmation,
  type AssistedReceiptReason,
  type CallActor,
  type CallOutcome,
  type DiscrepancyOfficerResolution,
  type DiscrepancyReportKind,
  type DiscrepancyReportStage,
  type HoldAct,
  type LoadApprovalResult,
  type ReceiptMethod,
  type ReceiptResult,
  type RecallEvent,
} from '../platform/metrics/delivery-signals-vocabulary.js';

/**
 * What the acts of the delivery day count of what they did (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 2.2, section 3 and section 4.3g). **A counter is an outcome class from a closed set and never
 * an identifier, a number, a name, a note or free text**: which run, parcel, rider and officer is in the audit event of the act. Every function takes the registry as the application may not have composed one (a test of
 * the act alone, an application with no private metrics endpoint), and then counts nothing.
 *
 * **Every function is called after the transaction that made the outcome has committed, and only for an outcome the act made** (`CommittedOutcome`): a replay of a stored answer, a retry under a changed body, a session that
 * no longer reaches what the answer names, an act that rolled back and a policy restart reach none of them. A refusal is counted in its own counter, once, after its own commit (an approval's refusal is committed with its
 * attempt before it is told).
 */

/** The check a rule of the database's judgement belongs to; a rule the table does not name is `other` (and `dispatch-signals.test.ts` fails when the migrations name one the table lacks). */
export function approvalCheckOf(rule: string | undefined): ApprovalCheck {
  const check =
    rule !== undefined && Object.hasOwn(APPROVAL_CHECK_OF_RULE, rule)
      ? APPROVAL_CHECK_OF_RULE[rule]
      : undefined;
  return check ?? 'other';
}

/** The distinct checks a refusal names, in the order they first appear: a check that ten parcels fail is one check. */
export function approvalChecksOf(
  violations: readonly { readonly rule: string }[],
): ApprovalCheck[] {
  return [...new Set(violations.map((violation) => approvalCheckOf(violation.rule)))];
}

/** An approval that was made or withdrawn (`delivery_run_approvals_total{result}`). */
export function countApproval(
  metrics: Metrics | undefined,
  result: Exclude<LoadApprovalResult, 'REFUSED'>,
): void {
  metrics?.increment('delivery_run_approvals_total', { result });
}

/** An approval the database refused, committed with its attempt (`delivery_run_approvals_total{result="REFUSED"}` once, and `delivery_run_approval_refusals_total{check}` once for each check it names). */
export function countApprovalRefusal(
  metrics: Metrics | undefined,
  violations: readonly { readonly rule: string }[],
): void {
  metrics?.increment('delivery_run_approvals_total', { result: 'REFUSED' });
  for (const check of approvalChecksOf(violations)) {
    metrics?.increment('delivery_run_approval_refusals_total', { check });
  }
}

/** A receipt that was made, or refused after it found the approval no longer true (`delivery_run_receipts_total{method,result}`). */
export function countReceipt(
  metrics: Metrics | undefined,
  method: ReceiptMethod,
  result: ReceiptResult,
): void {
  metrics?.increment('delivery_run_receipts_total', { method, result });
}

/** An assisted receipt that was made (`delivery_run_assisted_receipts_total{reason,confirmation}`): the officer's, on the rider's direct word. */
export function countAssistedReceipt(
  metrics: Metrics | undefined,
  reason: AssistedReceiptReason,
  confirmation: AssistedReceiptConfirmation,
): void {
  metrics?.increment('delivery_run_assisted_receipts_total', { reason, confirmation });
}

/** What the database's recall answered (`melarc.recall_delivery_run_load`): the facts of one call, never a parcel. */
export interface RecallVerdict {
  readonly opened: boolean;
  readonly completed: boolean;
  readonly escalated: boolean;
  readonly held_new: number;
}

/** The events of a call to the recall (`delivery_run_recalls_total{event}`): each that the call made, once. */
export function recallEventsOf(verdict: RecallVerdict): RecallEvent[] {
  const events: RecallEvent[] = [];
  if (verdict.opened) events.push('OPENED');
  if (verdict.held_new > 0) events.push('HELD_AS_NOT_RECOVERED');
  if (verdict.escalated) events.push('ESCALATED');
  if (verdict.completed) events.push('COMPLETED');
  return events;
}

export function countRecall(metrics: Metrics | undefined, verdict: RecallVerdict): void {
  for (const event of recallEventsOf(verdict)) {
    metrics?.increment('delivery_run_recalls_total', { event });
  }
}

/** A report against the load that was made (`delivery_load_discrepancies_reported_total{kind,stage}`). */
export function countDiscrepancyReported(
  metrics: Metrics | undefined,
  kind: DiscrepancyReportKind,
  stage: DiscrepancyReportStage,
): void {
  metrics?.increment('delivery_load_discrepancies_reported_total', { kind, stage });
}

/** A report against the load that an officer closed (`delivery_load_discrepancies_resolved_total{resolution}`). */
export function countDiscrepancyResolved(
  metrics: Metrics | undefined,
  resolution: DiscrepancyOfficerResolution,
): void {
  metrics?.increment('delivery_load_discrepancies_resolved_total', { resolution });
}

/**
 * What a call that was written recorded: `superseded` when the facts it was made about had moved (it is kept and told `409`), else the outcome the caller gave, which the database has accepted as one of the four of a call
 * before dispatch. An outcome that is none of them is not counted (it cannot be: the database refuses it first), so that this never throws in the middle of an act.
 */
export function callOutcomeOf(outcome: string, superseded: boolean): CallOutcome | undefined {
  if (superseded) return 'superseded';
  return outcome !== 'superseded' && (CALL_OUTCOMES as readonly string[]).includes(outcome)
    ? (outcome as CallOutcome)
    : undefined;
}

/** A call that was written (`recipient_calls_total{actor,outcome}`): by the rider that holds it or by Ops, and what it recorded (`superseded` when the facts it was made about had moved). */
export function countCall(
  metrics: Metrics | undefined,
  actor: CallActor,
  outcome: CallOutcome,
): void {
  metrics?.increment('recipient_calls_total', { actor, outcome });
}

/** The operations of the holding area, and the act each is counted as: a new operation of its door fails to compile until it is added here. */
export const HOLD_ACT_OF_OPERATION = {
  recordHoldFollowUp: 'FOLLOW_UP',
  escalateRecipientConfirmation: 'ESCALATION',
  decideHoldExtension: 'EXTENSION',
  reinstateRefusedConfirmation: 'REINSTATEMENT',
  submitVendorContactAssistance: 'VENDOR_ASSISTANCE',
  recordVendorHoldInstruction: 'VENDOR_INSTRUCTION',
  recordContactInstruction: 'CONTACT_INSTRUCTION',
} as const satisfies Readonly<Record<string, HoldAct>>;
export type HoldOperation = keyof typeof HOLD_ACT_OF_OPERATION;

/** A write of the holding area that was made (`delivery_hold_acts_total{act}`). */
export function countHoldAct(metrics: Metrics | undefined, operation: HoldOperation): void {
  metrics?.increment('delivery_hold_acts_total', { act: HOLD_ACT_OF_OPERATION[operation] });
}
