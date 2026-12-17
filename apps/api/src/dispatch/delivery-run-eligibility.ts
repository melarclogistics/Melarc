/**
 * Which orders a delivery run takes, and the sequence of its stops (SLICE-002, task C1; features/dispatch/delivery-run-build.md sections 4 and 5;
 * openapi.yaml `createDeliveryRun` and `setDeliveryStopOrder`; the plan's §C1 item 3 and D-02-24). Pure judgements over what the database's reader
 * gave (`melarc.lock_delivery_orders`), so that the rules and their order are tested without a database. The database holds the same rules for the
 * write (`melarc.create_delivery_run`): this is where each is **told**, by its place and a rule, and never by a value.
 *
 * - **Each order is judged now**, never from an earlier reading; a refused list creates nothing, and every refusal is reported together.
 * - **The claim is judged last and only for an order that passed every other rule** (`already_on_a_run`, naming the run and the stop that hold it,
 *   which the caller's scope reaches because a stop's hub is its order's).
 * - **One status and code for the whole refusal, by precedence** (D-02-24): `VALIDATION_FAILED`, then `ORDER_NOT_COMMERCIALLY_CLEARED`, then
 *   `STATE_CONFLICT`.
 */

/** A row of `melarc.lock_delivery_orders` (the facts of one order the caller's hubs reach). */
export interface DeliveryOrderFacts {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly lane: string;
  readonly commercial_state: string;
  readonly fulfilment_state: string;
  readonly committed_date: string | null;
  readonly confirmation_state: string | null;
  /** A vendor suspension that has not released the parcel. */
  readonly vendor_held: boolean;
  /** A live record of a missing or damaged parcel. */
  readonly parcel_held: boolean;
  /** A fee disputed or an order denied that no recorded resolution has closed (the audit's H1). */
  readonly dispute_held: boolean;
  /** The day through which a cancelled run holds the parcel it carried (the audit's H4), or none. */
  readonly held_through: string | null;
  readonly claim_run_id: string | null;
  readonly claim_stop_id: string | null;
}

export type RefusalCode = 'VALIDATION_FAILED' | 'ORDER_NOT_COMMERCIALLY_CLEARED' | 'STATE_CONFLICT';

export type OrderRule =
  | 'duplicate'
  | 'not_available'
  | 'hub_mismatch'
  | 'not_awaiting_dispatch'
  | 'held'
  | 'held_to_next_day'
  | 'not_commercially_cleared'
  | 'date_mismatch'
  | 'already_on_a_run';

export interface OrderViolation {
  readonly in: 'body';
  readonly pointer: string;
  readonly rule: OrderRule;
  readonly code: RefusalCode;
  readonly delivery_run_id?: string;
  readonly delivery_stop_id?: string | null;
}

export interface AssessedOrders {
  readonly violations: readonly OrderViolation[];
  /** The run's hub: the given one, else the hub of the first order the caller can read. */
  readonly hubId: string | undefined;
}

/** The commercial states that pass the gate (state-machines.md section 9; master section 24.3). */
const CLEARED: ReadonlySet<string> = new Set(['CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE']);

/** The confirmation states a parcel may be planned in: not yet called, or confirmed. Every other outcome holds it until it is resolved. */
const PLANNABLE_CONFIRMATION: ReadonlySet<string> = new Set(['AWAITING_ATTEMPT', 'CONFIRMED']);

/** Whether the order still awaits dispatch in its lane: an outbound one only once it is ready (D-02-15), a doorstep one with its call made at close. */
function awaitsDispatch(facts: DeliveryOrderFacts): boolean {
  if (facts.lane === 'DOORSTEP') {
    return (
      (facts.fulfilment_state === 'AWAITING_RECIPIENT_CONFIRMATION' ||
        facts.fulfilment_state === 'READY_FOR_DISPATCH') &&
      facts.confirmation_state !== null
    );
  }
  return facts.fulfilment_state === 'READY_FOR_DISPATCH';
}

const isHeld = (facts: DeliveryOrderFacts): boolean =>
  facts.vendor_held ||
  facts.parcel_held ||
  facts.dispute_held ||
  (facts.confirmation_state !== null && !PLANNABLE_CONFIRMATION.has(facts.confirmation_state));

/**
 * Each order of the list, in the client's order, against the run's date and hub. `found` holds what the caller's hubs reach, keyed by lower-case
 * id; an order of another hub or one that does not exist is one answer, `not_available`.
 */
export function assessOrders(input: {
  readonly ids: readonly string[];
  readonly serviceDate: string;
  readonly found: ReadonlyMap<string, DeliveryOrderFacts>;
  /** The run's hub where it already has one (an addition to a run). */
  readonly hubId?: string;
}): AssessedOrders {
  const ids = input.ids.map((id) => id.toLowerCase());
  const hubId =
    input.hubId ??
    ids.map((id) => input.found.get(id)?.responsible_hub_id).find((hub) => hub !== undefined);
  const violations: OrderViolation[] = [];
  const seen = new Set<string>();
  ids.forEach((id, position) => {
    const refuse = (rule: OrderRule, code: RefusalCode = 'VALIDATION_FAILED'): void => {
      violations.push({ in: 'body', pointer: `/order_ids/${String(position)}`, rule, code });
    };
    if (seen.has(id)) {
      refuse('duplicate');
      return;
    }
    seen.add(id);
    const facts = input.found.get(id);
    if (facts === undefined || facts.commercial_state === 'REVERSED') {
      refuse('not_available');
      return;
    }
    if (facts.responsible_hub_id !== hubId) {
      refuse('hub_mismatch');
      return;
    }
    const before = violations.length;
    if (!awaitsDispatch(facts)) refuse('not_awaiting_dispatch');
    else if (isHeld(facts)) refuse('held');
    // A parcel a cancelled run carried takes no run of that day or an earlier one, however fresh its confirmation (the audit's H4).
    if (facts.held_through !== null && input.serviceDate <= facts.held_through) {
      refuse('held_to_next_day');
    }
    if (!CLEARED.has(facts.commercial_state)) {
      refuse('not_commercially_cleared', 'ORDER_NOT_COMMERCIALLY_CLEARED');
    }
    if (facts.committed_date !== input.serviceDate) refuse('date_mismatch');
    if (violations.length === before && facts.claim_run_id !== null) {
      violations.push({
        in: 'body',
        pointer: `/order_ids/${String(position)}`,
        rule: 'already_on_a_run',
        code: 'STATE_CONFLICT',
        delivery_run_id: facts.claim_run_id,
        delivery_stop_id: facts.claim_stop_id,
      });
    }
  });
  return { violations, hubId };
}

const PRECEDENCE: readonly RefusalCode[] = [
  'VALIDATION_FAILED',
  'ORDER_NOT_COMMERCIALLY_CLEARED',
  'STATE_CONFLICT',
];

/** The one code a refused list is answered with. */
export function refusalOfAssessment(violations: readonly OrderViolation[]): RefusalCode {
  const code = PRECEDENCE.find((each) => violations.some((violation) => violation.code === each));
  if (code === undefined) throw new Error('A refusal was asked of a list with no violation');
  return code;
}

/** A stop of the run as its order is judged: its id lower case, its place and its state. */
export interface RunStop {
  readonly id: string;
  readonly sequence: number;
  readonly state: string;
}

export interface StopOrderViolation {
  readonly in: 'body';
  readonly pointer: string;
  readonly rule: 'duplicate' | 'not_on_run' | 'resolved_stop_moved' | 'incomplete';
}

/**
 * The complete sequence of a run's stops, each once, skipped ones included and at their places (they are history): a partial, repeated or foreign
 * list is refused and nothing is guessed. The shape of the pickup's `judgeStopOrder`, written here because `dispatch/` imports nothing of `pickup/`.
 */
export function judgeRunStopOrder(input: {
  readonly ordered: readonly string[];
  readonly stops: readonly RunStop[];
}): StopOrderViolation[] {
  const held = new Map(input.stops.map((stop) => [stop.id, stop] as const));
  const seen = new Set<string>();
  const violations: StopOrderViolation[] = [];
  input.ordered.forEach((raw, position) => {
    const id = raw.toLowerCase();
    const pointer = `/ordered_stop_ids/${String(position)}`;
    if (seen.has(id)) {
      violations.push({ in: 'body', pointer, rule: 'duplicate' });
      return;
    }
    seen.add(id);
    const stop = held.get(id);
    if (stop === undefined) {
      violations.push({ in: 'body', pointer, rule: 'not_on_run' });
    } else if (stop.state !== 'PENDING' && stop.sequence !== position + 1) {
      violations.push({ in: 'body', pointer, rule: 'resolved_stop_moved' });
    }
  });
  if (input.stops.some((stop) => !seen.has(stop.id))) {
    violations.push({ in: 'body', pointer: '/ordered_stop_ids', rule: 'incomplete' });
  }
  return violations;
}

/**
 * The staff's order of a run's stops: **every stop once, history at its place, or, where the run holds history, every pending stop once** (the audit's
 * M1: a run of sixty-four parcels that has moved or lost one holds more stops than a list may name). The pending stops then take the places they
 * held in the new order and the history keeps its own, as the rider's own reorder does. A run with no history takes the first form alone.
 */
export function judgeStaffStopOrder(input: {
  readonly ordered: readonly string[];
  readonly stops: readonly RunStop[];
}): StopOrderViolation[] {
  const pending = input.stops.filter((stop) => stop.state === 'PENDING');
  const pendingIds = new Set(pending.map((stop) => stop.id));
  const pendingOnly =
    pending.length < input.stops.length &&
    input.ordered.length === pending.length &&
    input.ordered.every((id) => pendingIds.has(id.toLowerCase()));
  return pendingOnly
    ? judgePendingOrder({ ordered: input.ordered, pending: pending.map((stop) => stop.id) })
    : judgeRunStopOrder(input);
}

/** The rider's new order of its pending stops: each once, and nothing else (task C4). */
export function judgePendingOrder(input: {
  readonly ordered: readonly string[];
  readonly pending: readonly string[];
}): StopOrderViolation[] {
  return judgeRunStopOrder({
    ordered: input.ordered,
    stops: input.pending.map((id) => ({ id, sequence: 0, state: 'PENDING' })),
  });
}

/** A named stop a change may not take: named twice, not on this run, or no longer pending. */
export interface NamedStopViolation {
  readonly in: 'body';
  readonly pointer: string;
  readonly rule: 'duplicate' | 'not_on_run' | 'not_pending';
}

/** The stops a removal or a transfer names: each a pending stop of this run, named once. */
export function judgeNamedStops(
  named: readonly string[],
  stops: readonly { readonly id: string; readonly state: string }[],
): NamedStopViolation[] {
  const held = new Map(stops.map((stop) => [stop.id, stop.state] as const));
  const seen = new Set<string>();
  const violations: NamedStopViolation[] = [];
  named.forEach((raw, position) => {
    const id = raw.toLowerCase();
    const pointer = `/stop_ids/${String(position)}`;
    if (seen.has(id)) {
      violations.push({ in: 'body', pointer, rule: 'duplicate' });
      return;
    }
    seen.add(id);
    const state = held.get(id);
    if (state === undefined) violations.push({ in: 'body', pointer, rule: 'not_on_run' });
    else if (state !== 'PENDING') violations.push({ in: 'body', pointer, rule: 'not_pending' });
  });
  return violations;
}
