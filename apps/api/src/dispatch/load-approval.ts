/**
 * What a refused approval of a run's load answers, and what each blocker asks next (SLICE-002, task D1; R4 §4.2 Q7, R6 6.3; openapi.yaml
 * `approveDeliveryRunLoad` and `DeliveryRunBlocker`). The database judges every check at once (`melarc.load_violations`); this module only orders
 * and words what it gave, so that the run's page and the refusal are one list.
 */

/** A row of `melarc.load_violations` (or of `melarc.delivery_run_blockers`, which gives no kept place). */
export interface LoadViolationRow {
  readonly stop_id: string | null;
  readonly order_id: string | null;
  readonly code: string;
  readonly rule: string;
  readonly carry_paths: readonly string[];
  readonly kept_index?: number | null;
}

/**
 * The one code of a refused approval, by precedence: D-02-24's three first (the request's own fault, the money, the state), then the run's day,
 * load and rider, then what cannot go unpaid or unreached.
 */
export const LOAD_PRECEDENCE = [
  'VALIDATION_FAILED',
  'ORDER_NOT_COMMERCIALLY_CLEARED',
  'STATE_CONFLICT',
  'SERVICE_DATE_NOT_PERMITTED',
  'SETTING_MISSING',
  'MANIFEST_EMPTY',
  'RIDER_UNAVAILABLE',
  'NO_SERVICEABLE_MOTORCYCLE',
  'OUTBOUND_CHARGE_UNPAID',
  'DISPATCH_NOT_CLEARED',
] as const;

export type LoadRefusalCode = (typeof LOAD_PRECEDENCE)[number];

export function refusalOfLoad(violations: readonly LoadViolationRow[]): LoadRefusalCode {
  const unknown = violations.find(
    (violation) => !(LOAD_PRECEDENCE as readonly string[]).includes(violation.code),
  );
  if (unknown !== undefined) throw new Error(`No precedence for the code ${unknown.code}`);
  const code = LOAD_PRECEDENCE.find((each) =>
    violations.some((violation) => violation.code === each),
  );
  if (code === undefined) throw new Error('A refusal was asked of an approval with no violation');
  return code;
}

export interface LoadViolation {
  readonly in: 'body' | 'path';
  readonly pointer: string;
  readonly rule: string;
  readonly code: string;
  readonly stop_id?: string;
  readonly order_id?: string;
  readonly carry_paths?: readonly string[];
}

/** The `details.violations` of the refusal: a kept entry's fault at its place, every other one at the run, with the parcel it is of. */
export function violationsOfLoad(rows: readonly LoadViolationRow[]): LoadViolation[] {
  return rows.map((row) => {
    const kept = row.kept_index ?? null;
    return {
      in: kept === null ? 'path' : 'body',
      pointer: kept === null ? '/id' : `/kept/${String(kept)}`,
      rule: row.rule,
      code: row.code,
      ...(row.stop_id === null ? {} : { stop_id: row.stop_id }),
      ...(row.order_id === null ? {} : { order_id: row.order_id }),
      ...(row.carry_paths.length === 0 ? {} : { carry_paths: row.carry_paths }),
    };
  });
}

export const NEXT_ACTIONS = [
  'RELEASE_FOR_CALLS',
  'ADD_STOPS',
  'SET_OPERATING_DAY_END',
  'PLAN_ANOTHER_DAY',
  'ASSIGN_RIDER',
  'CHECK_IN_RIDER',
  'CHANGE_MOTORCYCLE_OR_RIDER',
  'REMOVE_STOP',
  'CLOSE_INTAKE',
  'DECIDE_CHANGE',
  'RESOLVE_PAYMENT',
  'CALL_RECIPIENT',
  'RESOLVE_CALL_OUTCOME',
  'CHOOSE_CARRY_OR_REMOVE',
  'RESOLVE_REPORT',
] as const;

export type NextAction = (typeof NEXT_ACTIONS)[number];

/** The action each rule leaves open. A rule with a carry path on offer is answered apart (`blockerViewOf`). */
const ACTION_OF_RULE: Readonly<Record<string, NextAction>> = {
  not_released: 'RELEASE_FOR_CALLS',
  empty: 'ADD_STOPS',
  operating_day_end: 'SET_OPERATING_DAY_END',
  day_closed: 'PLAN_ANOTHER_DAY',
  no_rider: 'ASSIGN_RIDER',
  rider_not_active: 'ASSIGN_RIDER',
  no_device: 'ASSIGN_RIDER',
  not_checked_in: 'CHECK_IN_RIDER',
  motorcycle_not_checked: 'CHECK_IN_RIDER',
  no_motorcycle: 'CHANGE_MOTORCYCLE_OR_RIDER',
  motorcycle_reported: 'CHANGE_MOTORCYCLE_OR_RIDER',
  reversed: 'REMOVE_STOP',
  date_mismatch: 'REMOVE_STOP',
  not_awaiting_dispatch: 'REMOVE_STOP',
  vendor_held: 'REMOVE_STOP',
  parcel_held: 'REMOVE_STOP',
  held_to_next_day: 'REMOVE_STOP',
  outbound_unpaid: 'REMOVE_STOP',
  intake_open: 'CLOSE_INTAKE',
  payer_change_pending: 'DECIDE_CHANGE',
  terms_change_pending: 'DECIDE_CHANGE',
  not_commercially_cleared: 'RESOLVE_PAYMENT',
  not_called: 'CALL_RECIPIENT',
  unreached: 'CALL_RECIPIENT',
  rider_call_owed: 'CALL_RECIPIENT',
  held_for_ops: 'RESOLVE_CALL_OUTCOME',
  discrepancy_open: 'RESOLVE_REPORT',
};

export interface BlockerView {
  readonly code: string;
  readonly rule: string;
  readonly stop_id: string | null;
  readonly order_id: string | null;
  readonly carry_paths: readonly string[];
  readonly next_action: NextAction;
}

/** A blocker as the run's page shows it: nothing is preselected; a carry is offered only where the facts meet a path. */
export function blockerViewOf(row: LoadViolationRow): BlockerView {
  const action = ACTION_OF_RULE[row.rule];
  if (action === undefined) throw new Error(`No next action for the rule ${row.rule}`);
  const carry = row.code === 'DISPATCH_NOT_CLEARED' && row.carry_paths.length > 0;
  return {
    code: row.code,
    rule: row.rule,
    stop_id: row.stop_id,
    order_id: row.order_id,
    carry_paths: row.carry_paths,
    next_action: carry ? 'CHOOSE_CARRY_OR_REMOVE' : action,
  };
}
