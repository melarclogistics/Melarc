/**
 * What the exception journeys of E6 (`delivery-facts-journey.ts`: E6.4, `delivery-carry-journey.ts`: E6.5) know without a browser, a database or a stack: the days of the hub's calendar and how the date field is typed, **the
 * comparisons** of what the API answered with what the journey made (each returns the differences it found, and an empty list is a match: a journey asserts `toEqual([])`), and the judgement of the text a notice to the
 * sender left in the capture sink. The unit test shows that each wrong answer is found.
 *
 * Nothing here imports Playwright, so that it is tested in the harness's own unit tests, which need neither a browser nor a database. It is the exception journeys' own beside `delivery-facts.ts` (the smoke check's and the
 * normal path's), whose one detector of a telephone number it shares (Batch 12, the review's finding G).
 */
import { telephoneNumbersIn } from './delivery-facts.ts';
import { hubRunsOn } from './hub-calendar.ts';

/* ------------------------------------------------------------------------------------------------------ the hub's days */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day, `YYYY-MM-DD`, some days after another (or before it, for a negative number). A text that is not a real day is refused. */
export function addDays(day: string, days: number): string {
  const found = DAY.exec(day);
  if (found === null) throw new Error(`"${day}" is not a calendar day in the form YYYY-MM-DD.`);
  const moved = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3]) + days));
  const text = moved.toISOString().slice(0, 10);
  if (days === 0 && text !== day) throw new Error(`"${day}" is not a real calendar day.`);
  return text;
}

/** The first day on or after `day` that the hub works (Monday to Saturday: `hub-calendar.ts`). */
export function firstServedDayOnOrAfter(day: string): string {
  let candidate = day;
  while (!hubRunsOn(candidate)) candidate = addDays(candidate, 1);
  return candidate;
}

/** The first day after `day` that the hub works: a revised date a recipient asks for, inside the window of fourteen days and at the same price. */
export function nextServedDay(day: string): string {
  return firstServedDayOnOrAfter(addDays(day, 1));
}

/** A day as it is typed into the date field, which puts its own slashes in: `DDMMYYYY`. */
export function typedDay(day: string): string {
  const found = DAY.exec(day);
  if (found === null) throw new Error(`"${day}" is not a calendar day in the form YYYY-MM-DD.`);
  return `${found[3] ?? ''}${found[2] ?? ''}${found[1] ?? ''}`;
}

/** A day as the date field shows it once it has put its slashes in: `DD/MM/YYYY`. */
export function shownDay(day: string): string {
  const typed = typedDay(day);
  return `${typed.slice(0, 2)}/${typed.slice(2, 4)}/${typed.slice(4)}`;
}

/* ------------------------------------------------------------------------------------------------------ the promises of an order */

/** One promise of an order's history, as `listDeliveryCommitments` gives it. */
export interface PromiseRead {
  readonly sequence: number;
  readonly default_date: string;
  readonly requested_date: string | null;
  readonly committed_date: string;
  readonly change_reason_code: string | null;
  readonly requested_by_party: string | null;
  readonly superseded_at: string | null;
}

/**
 * **A day moved on the recipient's request leaves two promises and keeps the first** (`AC-SLICE-002-45`, X64): the first promise is as it was (its day, no party and no reason, now replaced), the second is the new day,
 * asked for by the recipient for the reason that belongs to the recipient (`CUSTOMER_DEFERRED`, a day it asked for: not a Melarc miss), in force, with the same standard service day.
 */
export function movedDayProblems(
  history: readonly PromiseRead[],
  wanted: { readonly first: string; readonly second: string },
): string[] {
  const problems: string[] = [];
  if (history.length !== 2) {
    problems.push(`the order has ${String(history.length)} promises, and a moved day leaves two`);
  }
  const [first, second] = history;
  if (first !== undefined) {
    if (first.sequence !== 1)
      problems.push(`the first promise is numbered ${String(first.sequence)}`);
    if (first.committed_date !== wanted.first) {
      problems.push(`the first promise says ${first.committed_date}, and it was ${wanted.first}`);
    }
    if (first.superseded_at === null) problems.push('the first promise was not replaced');
    if (first.requested_by_party !== null || first.change_reason_code !== null) {
      problems.push('the first promise carries a party or a reason: nobody asked for it');
    }
    // The first promise is the standard day and asked for nothing: the day asked for belongs to the revision alone (Batch 12, the review's finding G).
    if (first.requested_date !== null) {
      problems.push('the first promise says a day was asked for, and nobody asked for it');
    }
    if (first.default_date !== wanted.first) {
      problems.push(
        `the standard day of the first promise is ${first.default_date}, and the day the order was made for is ${wanted.first}`,
      );
    }
  }
  if (second !== undefined) {
    if (second.sequence !== 2)
      problems.push(`the second promise is numbered ${String(second.sequence)}`);
    if (second.committed_date !== wanted.second) {
      problems.push(
        `the second promise says ${second.committed_date}, and the day moved to was ${wanted.second}`,
      );
    }
    if (second.requested_by_party !== 'RECIPIENT') {
      problems.push(
        `the second promise was asked for by ${String(second.requested_by_party)}, not the recipient`,
      );
    }
    if (second.change_reason_code !== 'CUSTOMER_DEFERRED') {
      problems.push(
        `the second promise has the reason ${String(second.change_reason_code)}, not the recipient's own`,
      );
    }
    if (second.superseded_at !== null) problems.push('the second promise is already replaced');
    // The revised day is the day the recipient asked for, kept as such beside the standard day it did not move.
    if (second.requested_date !== wanted.second) {
      problems.push(
        `the second promise keeps ${second.requested_date ?? 'no day'} as the day asked for, and the recipient asked for ${wanted.second}`,
      );
    }
    if (first !== undefined && second.default_date !== first.default_date) {
      problems.push(
        'the standard service day changed with the move: it is the first promise’s, kept',
      );
    }
  }
  return problems;
}

/**
 * The causes a live approval may be ended for by the move of one parcel's day, **all of them written by the one transaction of the revision** (`melarc.append_delivery_commitment`, migration 0220): the stop of the old day
 * is taken off the draft (`STOPS_CHANGED`, the first trigger to fire), the confirmation is reset (`CONFIRMATION_CHANGED`) and a new contact version is made for the new day (`CONTACT_CHANGED`); `ORDER_CHANGED` is the
 * order's own trigger. The first of them to fire is the cause, and which that is is the database's: the journey accepts these four and **says which it saw**.
 */
export const CAUSES_OF_A_MOVED_DAY: readonly string[] = [
  'STOPS_CHANGED',
  'CONTACT_CHANGED',
  'CONFIRMATION_CHANGED',
  'ORDER_CHANGED',
];

/* ------------------------------------------------------------------------------------------------------ blockers, approvals and expectations */

/** What the run's read says keeps an approval from being made, one parcel at a time. */
export interface BlockerLike {
  readonly order_id: string | null;
  readonly rule: string;
  readonly next_action: string;
  readonly carry_paths: readonly string[];
}

/** The blockers as lines that can be compared whatever their order: the parcel, the rule, the next act and the paths of a carry on offer. */
export function blockerLines(blockers: readonly BlockerLike[]): string[] {
  return blockers
    .map(
      (blocker) =>
        `${String(blocker.order_id)}|${blocker.rule}|${blocker.next_action}|${blocker.carry_paths.join(',')}`,
    )
    .toSorted();
}

/** One parcel of an approval, as `DeliveryRunApproval.parcels` gives it. */
export interface ApprovedParcelRead {
  readonly order_id: string;
  readonly stop_id: string;
  readonly clearance: string;
  readonly amount_due_minor: number;
  readonly kept_reason: string | null;
  readonly kept_paths: readonly string[] | null;
  readonly evidence_attempt_ids: readonly string[];
}

/** What an approval of a parcel should say of it: how it was cleared, what it may collect, and for a carried one the officer's own reason, the path it met and the calls that make the path. */
export interface ApprovedParcelWanted {
  readonly orderId: string;
  readonly clearance: 'RIDER_CONFIRMED' | 'CARRIED';
  readonly amountMinor: number;
  readonly keptReason?: string;
  readonly keptPaths?: readonly string[];
  readonly evidence?: readonly string[];
}

/**
 * **Each parcel of an approval is cleared the way it was** (`AC-SLICE-002-32`, `-36`, `-59`): a parcel the rider confirmed carries no reason and no path, a parcel carried is marked so with the reason the officer wrote
 * (never one the page wrote), the path the facts met and the calls that make the path; every parcel keeps the amount it owes; no parcel is there that was not asked, and none is missing.
 */
export function approvedParcelProblems(
  parcels: readonly ApprovedParcelRead[],
  wanted: readonly ApprovedParcelWanted[],
): string[] {
  const problems: string[] = [];
  for (const each of wanted) {
    const found = parcels.filter((parcel) => parcel.order_id === each.orderId);
    if (found.length !== 1) {
      problems.push(`${each.orderId} is on the approval ${String(found.length)} times, not once`);
      continue;
    }
    const [parcel] = found;
    if (parcel === undefined) continue;
    if (parcel.clearance !== each.clearance) {
      problems.push(`${each.orderId} is ${parcel.clearance}, and should be ${each.clearance}`);
    }
    if (parcel.amount_due_minor !== each.amountMinor) {
      problems.push(
        `${each.orderId} owes ${String(parcel.amount_due_minor)}, and its price said ${String(each.amountMinor)}`,
      );
    }
    if (each.clearance === 'RIDER_CONFIRMED') {
      if (parcel.kept_reason !== null || (parcel.kept_paths ?? []).length > 0) {
        problems.push(`${each.orderId} was confirmed by the rider and carries a reason or a path`);
      }
      continue;
    }
    if (parcel.kept_reason !== (each.keptReason ?? null)) {
      problems.push(
        `${each.orderId} says the reason "${String(parcel.kept_reason)}", and the officer wrote "${String(each.keptReason)}"`,
      );
    }
    if (
      (parcel.kept_paths ?? []).toSorted().join(',') !==
      [...(each.keptPaths ?? [])].toSorted().join(',')
    ) {
      problems.push(
        `${each.orderId} was carried on ${(parcel.kept_paths ?? []).join(',')}, and the path offered was ${(each.keptPaths ?? []).join(',')}`,
      );
    }
    if (each.evidence !== undefined) {
      const kept = [...parcel.evidence_attempt_ids].toSorted().join(',');
      if (kept !== [...each.evidence].toSorted().join(',')) {
        problems.push(
          `${each.orderId} keeps other calls than the ones that make its path as its evidence`,
        );
      }
    }
  }
  for (const parcel of parcels) {
    if (!wanted.some((each) => each.orderId === parcel.order_id)) {
      problems.push(`${parcel.order_id} is on the approval, and was not asked for`);
    }
  }
  return problems;
}

/** One expectation of cash, as a staff read of a received load gives it. */
export interface ExpectationLike {
  readonly order_id: string;
  readonly expected_minor: number;
  readonly conditional: boolean;
  readonly state: string;
}

/**
 * **One expectation for each parcel that owes an amount, and each says whether its parcel left conditionally** (`AC-SLICE-002-65`, `-36`): the amount is the recipient's own, a parcel the rider confirmed is not
 * conditional and one the officer carried is, and every expectation stands in the state the walk is at (expected before the start, resolved when the load is recalled).
 */
export function conditionalExpectationProblems(
  expectations: readonly ExpectationLike[],
  wanted: readonly {
    readonly orderId: string;
    readonly amountMinor: number;
    readonly conditional: boolean;
  }[],
  state: string,
): string[] {
  const problems: string[] = [];
  for (const each of wanted) {
    const found = expectations.filter((expectation) => expectation.order_id === each.orderId);
    if (found.length !== 1) {
      problems.push(`${each.orderId} has ${String(found.length)} expectations, not one`);
      continue;
    }
    const [expectation] = found;
    if (expectation === undefined) continue;
    if (expectation.expected_minor !== each.amountMinor) {
      problems.push(
        `${each.orderId} expects ${String(expectation.expected_minor)}, and its price said ${String(each.amountMinor)}`,
      );
    }
    if (expectation.conditional !== each.conditional) {
      problems.push(
        `${each.orderId} is told ${expectation.conditional ? 'conditional' : 'not conditional'}, and it should be ${each.conditional ? 'conditional' : 'not conditional'}`,
      );
    }
    if (expectation.state !== state) {
      problems.push(`${each.orderId} is ${expectation.state}, and should be ${state}`);
    }
  }
  for (const expectation of expectations) {
    if (!wanted.some((each) => each.orderId === expectation.order_id)) {
      problems.push(`an expectation for ${expectation.order_id}, which owes nothing on this load`);
    }
  }
  return problems;
}

/* ------------------------------------------------------------------------------------------------------ what the exception journeys read */

/**
 * A delivery run as the exception journeys read it, **as staff** (`getDeliveryRun`; `DeliveryRun` of the contract), as far as they read it: the load's review (the blockers, the token), the stops with the system's reason
 * for one taken off, the approval that stands or ended, the receipt with the cash it expects and the recall with what became of each parcel. A field the contract may leave out is optional here.
 */
export interface RunSeen {
  readonly id: string;
  readonly state: string;
  readonly service_date: string;
  readonly dispatched_at?: string | null;
  readonly started_at?: string | null;
  readonly parcel_count?: number;
  readonly possible_collection_minor?: number;
  readonly review_token?: string | null;
  readonly blockers?: readonly BlockerLike[] | null;
  readonly stops: readonly {
    readonly id: string;
    readonly order_id: string;
    readonly sequence: number;
    readonly state: string;
    readonly skip_reason_code?: string | null;
    readonly refined_location_note?: string | null;
  }[];
  readonly approval?: {
    readonly id: string;
    readonly state: string;
    readonly ended_cause: string | null;
    readonly parcels: readonly ApprovedParcelRead[];
  } | null;
  readonly approval_history?: readonly {
    readonly id: string;
    readonly state: string;
    readonly ended_cause: string | null;
  }[];
  readonly approved_load?: {
    readonly approval_id: string;
    readonly parcel_count: number;
    readonly review_token: string;
  } | null;
  readonly receipt?: {
    readonly id: string;
    readonly approval_id: string;
    readonly state: string;
    readonly parcel_count: number;
    readonly expectations?: readonly ExpectationLike[];
  } | null;
  readonly recall?: {
    readonly state: string;
    readonly completed_at: string | null;
    readonly parcels: readonly {
      readonly order_id: string;
      readonly outcome: string;
      readonly reference: string | null;
    }[];
  } | null;
}

/** What the delivery day asks of a parcel's call (`RecipientDeliveryDay`): the call still due, the paths on which the parcel may be carried, what holds it, and the calls that make a path. */
export interface DeliveryDaySeen {
  readonly call_required: boolean;
  readonly confirmed_by_rider: boolean;
  readonly carry_paths: readonly string[];
  readonly carry_holds: readonly string[];
  readonly qualifying_attempt_ids: readonly string[];
}

/** A parcel's call as the rider's answer and the staff read give it, as far as the exception journeys read it. */
export interface CallSeen {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly {
    readonly attempt_id: string;
    readonly outcome: string;
    readonly reason_code: string | null;
    readonly performed_by_actor_type: string;
    readonly superseded: boolean;
  }[];
  readonly delivery_day: DeliveryDaySeen;
}

/** The rule a refusal names, from its `details` (the rule of one act, or the rule of the first violation of a request). */
export function ruleOf(body: unknown): string | undefined {
  const problem = body as { details?: { rule?: string; violations?: { rule?: string }[] } } | null;
  return problem?.details?.rule ?? problem?.details?.violations?.[0]?.rule;
}

/** The violations of a refused request, each with the parcel it is of, the rule, the place in the request and the paths of a carry on offer. */
export interface ViolationSeen {
  readonly order_id?: string;
  readonly stop_id?: string;
  readonly rule: string;
  readonly code?: string;
  readonly pointer?: string;
  readonly carry_paths?: readonly string[];
}

export const violationsOf = (body: unknown): readonly ViolationSeen[] =>
  (body as { details?: { violations?: ViolationSeen[] } } | null)?.details?.violations ?? [];

/** The violations of a refusal as lines that can be compared whatever their order: the parcel, the rule, and the paths of a carry that was on offer. */
export function violationLines(violations: readonly ViolationSeen[]): string[] {
  return violations
    .map(
      (violation) =>
        `${String(violation.order_id ?? null)}|${violation.rule}|${(violation.carry_paths ?? []).join(',')}`,
    )
    .toSorted();
}

/* ------------------------------------------------------------------------------------------------------ the sender's notice in the sink */

/** The digits of a text, with everything else taken out: `+233 24 410 2501` is `233244102501`. */
export function digitsOf(text: string): string {
  return text.replaceAll(/\D/g, '');
}

/**
 * The runs of seven or more digits a text carries, however they are spaced or divided (`+233 24 410 2501`, `024-410-2501`, `(024) 4102501`, `024/410/2501`, `024.410.2501`): **a number**. An order's code
 * (`ACC-OR-7KQ2MZ`: digits among letters, six characters) and a masked hint (`+233******111`) are not. It is the one detector the delivery-morning text is judged by too (`telephoneNumbersIn`, Batch 12).
 */
export function numbersIn(text: string): string[] {
  return telephoneNumbersIn(text);
}

/** Whether a text carries a telephone number's own digits (its nine after the country code or the trunk 0), in whatever way it is written. */
export function carriesNumberOf(text: string, phone: string): boolean {
  const own = digitsOf(phone).slice(-9);
  return own.length === 9 && digitsOf(text).includes(own);
}

/** A text the sink holds, as the journey reads it. */
export interface SunkNotice {
  readonly destination: string;
  readonly text: string;
}

/**
 * **What a notice to the sender leaves in the sink** (`AC-SLICE-002-70`, `-39`, `-40`, X72): exactly one text since the dispute, to the sender's own number and to nobody else, naming the order by its code; **it carries
 * no number** (not the recipient's, in any form, and no number at all of seven digits), no link and no code to give. The sentence is a draft the owner has not approved and is never judged here, only the rule.
 */
export function noticeProblems(
  texts: readonly SunkNotice[],
  expected: {
    readonly vendorPhone: string;
    readonly orderCode: string;
    readonly recipients: readonly string[];
  },
): string[] {
  const problems: string[] = [];
  const others = texts.filter(
    (text) => digitsOf(text.destination) !== digitsOf(expected.vendorPhone),
  );
  if (others.length > 0)
    problems.push(`${String(others.length)} text(s) went to someone who was not the sender`);
  const mine = texts.filter(
    (text) => digitsOf(text.destination) === digitsOf(expected.vendorPhone),
  );
  if (mine.length !== 1)
    problems.push(`the sender got ${String(mine.length)} texts, and the dispute is told once`);
  for (const text of texts) {
    if (!text.text.includes(expected.orderCode))
      problems.push(`a text does not name the order ${expected.orderCode}`);
    for (const recipient of expected.recipients) {
      if (carriesNumberOf(text.text, recipient))
        problems.push('a text carries a recipient’s number');
    }
    if (numbersIn(text.text).length > 0) problems.push('a text carries a number');
    if (/https?:|www\./i.test(text.text)) problems.push('a text carries a link');
    if (/\b(otp|one[- ]time|passcode|verification code)\b/i.test(text.text))
      problems.push('a text names a code to give');
  }
  return [...new Set(problems)];
}
