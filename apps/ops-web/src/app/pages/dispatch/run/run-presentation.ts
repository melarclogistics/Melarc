import type { StatusMap } from '../../../../components/ui/status-badge/StatusBadge';
import type {
  ApprovalEndCause,
  ApprovalState,
  DiscrepancyKind,
  DiscrepancyView,
  NextAction,
  ReadinessFailure,
  RecallOutcome,
  RunState,
  RunStopView,
  RunView,
} from '../../../../platform/dispatch/run-shape';

/**
 * The words of the run's page (SLICE-002, E3 R12 and E4 R13), in one place: drafts for the Product Owner (`OQ-048`). They name no role, key or person the API did not name, say what a state means for
 * the officer in plain words, and **tell a code they have no words for in sentence case and never hide it**: a rule or a cause the API adds is read, not lost.
 */

/** A code as a sentence: `parcel_held` as "Parcel held". The words of a value this table has no words for. */
export function sentenceOf(code: string): string {
  const spaced = code.toLowerCase().replaceAll('_', ' ').trim();
  return spaced === '' ? code : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Where a run stands. **`DISPATCHED` is the receipt**: the rider has the load in hand and has not started. Nothing here says a run is approved: a draft's approval is its own fact
 * (`APPROVAL_STATE_MAP`), never read from the run's state.
 */
export const RUN_STATE_MAP: StatusMap<RunState> = {
  DRAFT: { tone: 'neutral', label: 'Draft' },
  DISPATCHED: { tone: 'info', label: 'Received, not started' },
  IN_PROGRESS: { tone: 'success', label: 'On the road' },
  COMPLETED: { tone: 'success', label: 'Completed' },
  CANCELLED: { tone: 'neutral', label: 'Cancelled' },
};

/** Where the approval of a load stands: it is the officer's, and it ends with any change of what it judged. */
export const APPROVAL_STATE_MAP: StatusMap<ApprovalState> = {
  APPROVED: { tone: 'success', label: 'Approved' },
  SUPERSEDED: { tone: 'neutral', label: 'Replaced by a later approval' },
  WITHDRAWN: { tone: 'neutral', label: 'Withdrawn' },
  RECEIVED: { tone: 'success', label: 'Received by the rider' },
};

/** Where a report against the load stands. */
export const DISCREPANCY_STATE_MAP: StatusMap<DiscrepancyView['state']> = {
  OPEN: { tone: 'warning', label: 'Open' },
  RESOLVED: { tone: 'success', label: 'Resolved' },
};

/** Where one parcel of a recalled load stands: until the hub verifies it back the rider stays accountable for it. */
export const RECALL_OUTCOME_MAP: StatusMap<RecallOutcome> = {
  PENDING: { tone: 'warning', label: 'Not verified back yet' },
  VERIFIED: { tone: 'success', label: 'Verified back at the hub' },
  HELD: { tone: 'danger', label: 'Held as not recovered' },
};

export const DISCREPANCY_KIND_WORDS: Readonly<Record<DiscrepancyKind, string>> = {
  MISSING: 'Missing',
  UNEXPECTED: 'Not expected',
  DAMAGED: 'Damaged',
  OTHER: 'Another fault',
};

/** The causes a live approval ended for, in the words of the officer who has to approve again. */
export const END_CAUSE_WORDS: Readonly<Record<ApprovalEndCause, string>> = {
  OFFICER: 'The approval was withdrawn',
  REPLACED: 'A later approval replaced it',
  STOPS_CHANGED: 'A parcel was added, taken off or moved',
  RIDER_CHANGED: 'The rider was changed',
  RUN_CHANGED: 'The run was changed',
  RIDER_NOT_READY: 'The rider is no longer ready',
  CONTACT_CHANGED: 'A recipient’s number or place was corrected',
  CALL_RECORDED: 'A call was recorded',
  CONFIRMATION_CHANGED: 'A call’s outcome changed',
  CHANGE_REQUESTED: 'A change of who pays or of the address was asked for',
  ORDER_CHANGED: 'An order changed',
  PARCEL_HELD: 'A parcel was held',
  VENDOR_HELD: 'A vendor was held',
  INTAKE_REOPENED: 'A vendor’s intake was reopened',
  RECEIVED: 'The rider received the load',
  DAY_ENDED: 'The day ended',
  FACTS_CHANGED: 'What was judged changed',
  LOAD_DISCREPANCY: 'A report was made against the load',
};

/** What each rule that keeps a parcel (or the run) off the approval means, in plain words. */
export const RULE_WORDS: Readonly<Record<string, string>> = {
  not_released: 'The run has not been released for calls.',
  empty: 'The run has no parcel.',
  operating_day_end: 'The hub’s day end is not set.',
  day_closed: 'The day of this run has ended.',
  no_rider: 'The run has no rider.',
  rider_not_active: 'The rider is not active.',
  no_device: 'The rider has no registered device.',
  not_checked_in: 'The rider has not checked in today.',
  motorcycle_not_checked: 'The rider’s motorcycle has not passed today’s check.',
  no_motorcycle: 'The rider holds no motorcycle.',
  motorcycle_reported: 'The rider’s motorcycle has a report open.',
  reversed: 'The order was reversed.',
  date_mismatch: 'The parcel is promised for another day.',
  not_awaiting_dispatch: 'The order is not waiting for dispatch.',
  vendor_held: 'The vendor is held.',
  parcel_held: 'The parcel is held.',
  held_to_next_day: 'The parcel is held to a later day.',
  outbound_unpaid: 'The outbound charge is unpaid.',
  intake_open: 'The vendor’s intake is still open.',
  payer_change_pending: 'A change of who pays is waiting for a decision.',
  terms_change_pending: 'A change of the order’s terms is waiting for a decision.',
  not_commercially_cleared: 'The delivery is not paid for or reserved.',
  not_called: 'The recipient has not been called today.',
  unreached: 'The recipient could not be reached.',
  rider_call_owed: 'The rider still owes this call.',
  held_for_ops: 'The call left something for the office to resolve.',
  discrepancy_open: 'A report against the load is still open.',
  kept_not_eligible: 'The facts do not allow this parcel to be carried.',
  facts_changed: 'What was shown changed before the approval was asked for.',
  approval_replaced: 'Another approval is live for this run.',
};

export const ruleText = (rule: string): string => RULE_WORDS[rule] ?? sentenceOf(rule);

/** The action each blocker leaves open, as the officer reads it. */
export const NEXT_ACTION_WORDS: Readonly<Record<NextAction, string>> = {
  RELEASE_FOR_CALLS: 'Release the run for calls',
  ADD_STOPS: 'Add parcels to the run',
  SET_OPERATING_DAY_END: 'Ask for the hub’s day end to be set',
  PLAN_ANOTHER_DAY: 'Plan these parcels for another day',
  ASSIGN_RIDER: 'Assign a rider',
  CHECK_IN_RIDER: 'Check the rider in',
  CHANGE_MOTORCYCLE_OR_RIDER: 'Change the motorcycle or the rider',
  REMOVE_STOP: 'Take the parcel off the run',
  CLOSE_INTAKE: 'Close the vendor’s intake',
  DECIDE_CHANGE: 'Decide the change that is waiting',
  RESOLVE_PAYMENT: 'Settle the payment',
  CALL_RECIPIENT: 'Call the recipient',
  RESOLVE_CALL_OUTCOME: 'Resolve what the call left open',
  CHOOSE_CARRY_OR_REMOVE: 'Carry it with a reason, or take it off',
  RESOLVE_REPORT: 'Resolve the report against the load',
};

export const CARRY_PATH_WORDS: Readonly<Record<string, string>> = {
  NOBODY_REACHED: 'Nobody could be reached after two attempts',
  REACHED_BY_OPS: 'The office reached the recipient, then the rider could not',
  THIRD_PARTY_ANSWERED: 'Someone else offered to receive it',
};

export const READINESS_FAILURE_WORDS: Readonly<Record<ReadinessFailure, string>> = {
  rider_not_active: 'The rider is not active.',
  not_checked_in: 'The rider has not checked in today.',
  no_device: 'The rider has no registered device.',
  no_motorcycle: 'No motorcycle is held for the rider.',
  motorcycle_reported: 'The motorcycle has a report open and cannot be used.',
  motorcycle_not_checked: 'The motorcycle has not passed today’s check.',
};

/** What each skip of a stop means for the officer reading the history. */
export const SKIP_WORDS: Readonly<Record<string, string>> = {
  STOP_REMOVED: 'Taken off by the office',
  RUN_CANCELLED: 'Taken off when the run was cancelled',
  LOAD_DISCREPANCY: 'Taken off after a report against the load',
  RESCHEDULED: 'Moved to another day',
  NOT_RECOVERED: 'Not recovered: the hub holds it',
  UNDER_REPORT: 'Held under a report',
};

export const EXPECTATION_WORDS: Readonly<Record<string, string>> = {
  EXPECTED: 'Expected at the door',
  COLLECTED_BY_RIDER: 'Collected by the rider',
  HANDED_TO_HUB: 'Handed to the hub',
  RECONCILED: 'Reconciled',
  EXCEPTION_OPEN: 'An exception is open',
  RESOLVED: 'Resolved',
};

export const RESOLUTION_WORDS: Readonly<Record<string, string>> = {
  REMOVED_AND_HELD: 'Taken off the load and held at the hub',
  ISOLATED_FOR_SENIOR: 'Taken off the load and set apart for a senior officer',
  IDENTIFIED_RETURNED: 'Identified: to be returned to its own place',
  IDENTIFIED_TO_ADD: 'Identified: to be added to the run',
  RETURN_VERIFIED: 'Its return was verified',
  ADDED: 'It was added to the run',
  NOTED: 'Noted',
  VERIFIED: 'Verified while the load stands received',
  RECALLED: 'Closed by the recall',
};

export const PENDING_WORDS: Readonly<Record<string, string>> = {
  RETURN: 'Waiting for its return to be verified',
  ADD: 'Waiting for it to be added to the run',
};

export const CONFIRMATION_METHOD_WORDS: Readonly<Record<string, string>> = {
  IN_PERSON: 'in person',
  PHONE_CALL: 'on a call with the rider',
};

export const ASSISTED_REASON_WORDS: Readonly<Record<string, string>> = {
  CONNECTIVITY_LOSS: 'the rider’s connection was lost',
  TEMPORARY_TECHNICAL_PROBLEM: 'the rider had a temporary technical problem',
};

/** A parcel by its reference, from the stops the run reads: the code is what an officer says aloud. */
export function referenceOf(
  run: RunView,
  ids: { readonly stop_id?: string | null; readonly order_id?: string | null },
): string {
  const stop = run.stops.find(
    (each) =>
      (ids.stop_id !== undefined && ids.stop_id !== null && each.id === ids.stop_id) ||
      (ids.order_id !== undefined && ids.order_id !== null && each.order_id === ids.order_id),
  );
  return stop?.card?.order_code ?? 'A parcel';
}

/** The stops that are still on the load: not taken off and not skipped. */
export const pendingStops = (run: RunView): readonly RunStopView[] =>
  run.stops.filter((stop) => stop.state !== 'SKIPPED');

/** A whole visit: the stops of the run that share its `visit_key` (a stop with none is a visit of its own). */
export function visitOf(run: RunView, stop: RunStopView): readonly RunStopView[] {
  if (stop.visit_key === null) return [stop];
  return pendingStops(run).filter((other) => other.visit_key === stop.visit_key);
}

/** Where the run's load stands for the stage tracker and the sentence: read from the approval's, the receipt's and the run's own facts, **never inferred from `DRAFT`**. */
export type LoadStage = 'draft' | 'released' | 'approved' | 'received' | 'started' | 'cancelled';

export function loadStageOf(run: RunView): LoadStage {
  if (run.state === 'CANCELLED') return 'cancelled';
  if (run.state === 'IN_PROGRESS' || run.state === 'COMPLETED') return 'started';
  if (run.state === 'DISPATCHED') return 'received';
  if (run.approval?.state === 'APPROVED') return 'approved';
  return run.released_for_confirmation_at === null ? 'draft' : 'released';
}
