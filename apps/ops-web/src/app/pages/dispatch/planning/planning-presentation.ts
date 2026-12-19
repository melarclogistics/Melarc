import type {
  HandlingFlag,
  PoolConfirmationState,
  PoolOrderView,
  PriorityFact,
  RunSummaryView,
  SizeClass,
} from '../../../../platform/dispatch/planning-shape';
import type { VisitChange } from './visit-changes';

/**
 * The words of the planning screens (SLICE-002, E3: the ready pool, the run builder and the day's runs), in one place: drafts for the Product Owner (`OQ-048`). They name no role, key or person the API did
 * not name, promise no delivery time (Melarc offers no preferred or strict window), invent no capacity of a rider, and say **proposed** of every figure the page works out from the choice (the server's
 * are the saved run's).
 */

export const PRIORITY_FACT_WORDS: Readonly<Record<PriorityFact, string>> = {
  overdue_recovery: 'a delay of ours to make up',
  premium: 'a premium delivery day',
  batch_day: 'its corridor’s batch day',
  postponed: 'postponed, due now',
};

/** A parcel's place in the order of the pool, and why: "Priority 4: a premium delivery day". A recommendation, never a rule. */
export function priorityText(priority: PoolOrderView['priority']): string {
  const level = `Priority ${String(priority.level)}`;
  return priority.facts.length === 0
    ? level
    : `${level}: ${priority.facts.map((fact) => PRIORITY_FACT_WORDS[fact]).join(', ')}`;
}

export const CONFIRMATION_WORDS: Readonly<Record<PoolConfirmationState, string>> = {
  AWAITING_ATTEMPT: 'Not called yet',
  CONFIRMED: 'Confirmed',
};

export const SIZE_WORDS: Readonly<Record<SizeClass, string>> = {
  SMALL: 'Small',
  MEDIUM: 'Medium',
  LARGE: 'Large',
};

export const HANDLING_WORDS: Readonly<Record<HandlingFlag, string>> = {
  HIGH_VALUE: 'High value',
  SERIALIZED_GOODS: 'Serialised goods',
};

/** Why the server did not take a parcel of the list, said at the parcel and never as a bare rule. */
export function creationRuleWords(rule: string): string {
  switch (rule) {
    case 'duplicate':
      return 'This parcel is chosen twice.';
    case 'not_available':
      return 'This parcel can no longer be planned: it may belong to another hub or have been reversed.';
    case 'hub_mismatch':
      return 'This parcel belongs to another hub than the run’s.';
    case 'not_awaiting_dispatch':
      return 'This parcel is no longer waiting to be delivered.';
    case 'held':
      return 'This parcel is held. Resolve what holds it first.';
    case 'held_to_next_day':
      return 'A cancelled run carried this parcel, so it waits for the next day.';
    case 'not_commercially_cleared':
      return 'This parcel’s delivery is not paid for or reserved yet.';
    case 'date_mismatch':
      return 'This parcel is promised for another day than the run’s.';
    case 'already_on_a_run':
      return 'This parcel was put on another run.';
    default:
      return 'This parcel was not accepted.';
  }
}

/** The line a visit is drawn under its name: how many parcels it has and where it goes. */
export const parcelsText = (count: number): string =>
  `${String(count)} ${count === 1 ? 'parcel' : 'parcels'}`;
export const visitsText = (count: number): string =>
  `${String(count)} ${count === 1 ? 'visit' : 'visits'}`;

const many = (count: number, one: string, others: string): string =>
  count === 1 ? one : `${String(count)} ${others}`;

/** The runs a visit's parcels are on, as a sentence names them: "run X", "runs X and Y". */
const runsText = (codes: readonly string[]): string => {
  const last = codes.at(-1);
  return codes.length <= 1 || last === undefined
    ? `run ${codes[0] ?? ''}`
    : `runs ${codes.slice(0, -1).join(', ')} and ${last}`;
};

/**
 * What a visit that changed after it was chosen says, in plain words, one sentence for each way it changed (B9-05). It is drawn on the visit in the load and on its row in the pool, and it never names a
 * key, a role or the server: the officer is told what is different and what they can do (choose the visit again as it is now, or take it out).
 */
export function visitChangeText(change: VisitChange): string {
  switch (change.kind) {
    case 'taken': {
      const runs = [...new Set(change.parcels.map((parcel) => parcel.run))];
      return change.parcels.length === 1
        ? `A parcel of this visit is on ${runsText(runs)} now.`
        : `${String(change.parcels.length)} parcels of this visit are on ${runsText(runs)} now.`;
    }
    case 'gone':
      return change.orderIds.length === 1
        ? 'A parcel of this visit is no longer in the pool.'
        : `${String(change.orderIds.length)} parcels of this visit are no longer in the pool.`;
    case 'moved':
      return many(
        change.orderIds.length,
        'A parcel of this visit moved to another visit.',
        'parcels of this visit moved to another visit.',
      );
    case 'resized':
      return `This visit now has ${parcelsText(change.now)}, you chose it with ${String(change.chosenWith)}.`;
    case 'joined':
      return many(
        change.orderIds.length,
        'A parcel joined this visit after you chose it.',
        'parcels joined this visit after you chose it.',
      );
  }
}

/** What is said on a parcel of a visit that changed, under the parcel (which one it is), where the visit's own sentence says what to do. */
export const PARCEL_CHANGE_WORDS = {
  taken: (run: string): string => `Taken: it is on run ${run} now.`,
  gone: 'No longer in the pool: it may be on another run, or held.',
  moved: 'It is in another visit now.',
} as const;

/** The place a pool item goes, for the two lines of a row: its address, and its zone. */
export const whereText = (
  order: PoolOrderView,
): { readonly first: string; readonly second: string } => ({
  first: order.card.destination.address,
  second:
    order.zone.locality === null ? order.zone.name : `${order.zone.name}, ${order.zone.locality}`,
});

/** What the list says of a run's rider: the list holds the rider's identifier and no name, so it says whether there is one. */
export const riderText = (run: RunSummaryView): string =>
  run.assigned_rider_id === null ? 'No rider yet' : 'Rider assigned';

/** What the list says of a run's release for the calls. */
export const releaseText = (run: RunSummaryView, instant: string | undefined): string => {
  if (run.state === 'CANCELLED') return 'Cancelled';
  if (run.released_for_confirmation_at === null) return 'Not released for calls';
  return instant === undefined ? 'Released for calls' : `Released for calls at ${instant}`;
};

/** The words of the screens that are not a state or a refusal. */
export const PLANNING_WORDS = {
  pool: {
    title: 'Ready pool',
    description:
      'The parcels of a day that are cleared, available and on no run, by zone. A view of the pool, not a promise: each parcel is judged again when it is put on a run.',
    held: 'Held parcels',
    heldNote:
      'Parcels that are held are not in the pool and cannot be chosen. Each shows why and what comes next; they are worked from the held parcels.',
    noHub:
      'Planning is for one hub at a time. Choose a hub in the hub switcher, or here, to read its pool.',
    nothing: 'No parcel of this day is waiting to be put on a run.',
    nothingHere: 'Nothing in the pool fits these filters.',
  },
  build: {
    title: 'Build a delivery run',
    description:
      'Choose the visits of a day for one hub, then save them as a draft run. Saving reserves the parcels and nothing else: the rider and the release for calls come after, on the run’s page.',
    saveNote:
      'Saving makes a draft with no rider. Assign a rider and release it for calls from the run’s page; saving sends no one a message.',
    /** Why the save is not open, said beside it and, when the save is tried anyway, as the refusal. The officer is told what to do, and the server's own check at the save is not one of them. */
    blocked: {
      changed: (count: number): string =>
        count === 1
          ? 'A visit you chose has changed since you chose it. Choose it again as it is now, or take it out of the run, then save.'
          : `${String(count)} visits you chose have changed since you chose them. Choose each again as it is now, or take it out of the run, then save.`,
      incomplete:
        'A visit you chose is not whole yet: all of its parcels go on the same run. Read what is said under it, or take it out of the run.',
      reading: 'The pool is being read. Save once it has been read.',
      failed:
        'The pool could not be read, so what you chose cannot be checked against it. Press Refresh, then save.',
    },
  },
  /** A visit chosen that the pool now says something else of (B9-05). */
  changed: {
    visit: 'This visit changed since you chose it.',
    row: 'Changed since you chose it:',
    again: 'Choose it again',
    nothingLeft: 'Nothing of this visit is in the pool now. Take it out of the run.',
  },
  runs: {
    title: 'Delivery runs',
    description:
      'The day’s runs of your hubs. The list holds each run’s code, state, rider and parcel count; the visits, the approval of the load and the collection are read on the run’s own page.',
    summaryMissing: 'Not stated by this list',
    approvalNote:
      'Whether a run’s load is approved is read on the run’s page, and is never taken from its being a draft.',
  },
} as const;

/** What the list says of a rider's readiness for the day: whether the release would be refused, never why (the run's page says every failure). */
export const readinessText = (
  readiness: { readonly ready: boolean } | undefined,
): string | undefined =>
  readiness === undefined
    ? undefined
    : readiness.ready
      ? 'Ready for the release'
      : 'Not ready for the release';
