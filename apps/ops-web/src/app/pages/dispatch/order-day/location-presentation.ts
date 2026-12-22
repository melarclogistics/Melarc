import type { DescriptionItem } from '../../../../components/ui/description-list/DescriptionList';
import type {
  LocationAgreementView,
  LocationChangeView,
} from '../../../../platform/dispatch/location-shape';
import {
  LOCATION_NEXT_ACTS,
  LOCATION_READ_AGAIN_RULES,
  LOCATION_RULES,
  LOCATION_WORDS,
  type LocationNextAct,
} from '../../../../platform/problem/location-copy';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { formatInstant } from '../../../../platform/time/format-time';
import { serviceDateText } from '../../pickup/pickup-presentation';

/**
 * What the screen of an order's changed place says of a request (SLICE-002, E5, R7), made of the facts the read gave and the words of `location-copy.ts`: **no figure, no verdict and no state is worked out
 * here**. A fact the read did not give is told as not recorded or not said, never as an acceptable value, and a decision nobody made is not told as one.
 */

/** A moment as the screens tell it, or the text as it came when it is not one a clock can read. */
export const whenOf = (instant: string): string => formatInstant(instant) ?? instant;

/** The line at the head of a request: what became of it, or that nobody has decided it. */
export const standingOf = (request: LocationChangeView): string =>
  request.decision === null
    ? LOCATION_WORDS.standing.waiting
    : LOCATION_WORDS.standing[request.decision];

/** The sentence under the title of the page: whether nothing was asked, something waits, or what became of the latest request. */
export function headerSentence(
  items: readonly LocationChangeView[],
  waiting: LocationChangeView | undefined,
): string {
  const latest = items[0];
  if (latest === undefined) return LOCATION_WORDS.header.none;
  if (waiting !== undefined || latest.decision === null) return LOCATION_WORDS.header.waiting;
  return LOCATION_WORDS.header.latest(LOCATION_WORDS.outcome[latest.decision]);
}

/** The title of a request's panel: the one that waits says so, and the others are told by the day they were asked. */
export const titleOf = (request: LocationChangeView, waiting: boolean): string =>
  waiting ? LOCATION_WORDS.waitingTitle : LOCATION_WORDS.requestTitle(whenOf(request.recorded_at));

/** The facts of one place: its address, and its landmark where there is one (a landmark that was not given is "not recorded"). */
export const placeItems = (place: {
  readonly address: string;
  readonly landmark?: string;
}): DescriptionItem[] => [
  { label: LOCATION_WORDS.places.address, value: place.address },
  { label: LOCATION_WORDS.places.landmark, value: place.landmark },
];

/**
 * The party the request is for, who spoke on the call, who recorded it and when, and the note that came with it. **The party is the order's side, never the person who spoke**: a receiver the recipient
 * named may have spoken for the recipient, and the call is the only evidence of who did (`agreement.agreed_by`), so a request with no agreement says that it is not recorded.
 */
export const askedItems = (request: LocationChangeView): DescriptionItem[] => [
  { label: LOCATION_WORDS.facts.party, value: LOCATION_WORDS.party[request.requested_by] },
  {
    label: LOCATION_WORDS.facts.spoke,
    value:
      request.agreement === null
        ? LOCATION_WORDS.spoke.notRecorded
        : LOCATION_WORDS.spoke[request.agreement.agreed_by],
  },
  {
    label: LOCATION_WORDS.facts.recorded,
    value: LOCATION_WORDS.recordedAt(
      LOCATION_WORDS.recordedBy[request.recorded_by_type],
      whenOf(request.recorded_at),
    ),
  },
  { label: LOCATION_WORDS.facts.note, value: request.note ?? LOCATION_WORDS.facts.noNote },
];

/** What the route to the new place was said to be: **`null` is "not said", and never "yes"**. */
export const routeWords = (route: boolean | null): string =>
  route === null
    ? LOCATION_WORDS.agreement.routeSaid.notSaid
    : route
      ? LOCATION_WORDS.agreement.routeSaid.yes
      : LOCATION_WORDS.agreement.routeSaid.no;

/** What the call agreed: who, for which day, what was said of the route, and whether the call that was made confirmed it. */
export const agreementItems = (agreement: LocationAgreementView): DescriptionItem[] => [
  {
    label: LOCATION_WORDS.agreement.agreedBy,
    value: LOCATION_WORDS.agreement.by[agreement.agreed_by],
  },
  { label: LOCATION_WORDS.agreement.agreedFor, value: serviceDateText(agreement.service_date) },
  { label: LOCATION_WORDS.agreement.route, value: routeWords(agreement.route_workable) },
  {
    label: LOCATION_WORDS.agreement.applied,
    value: agreement.applied
      ? LOCATION_WORDS.agreement.appliedSaid.yes
      : LOCATION_WORDS.agreement.appliedSaid.no,
  },
];

/** Who decided and when, and why: for a request that was decided, and nothing for one that was not. A decline without a note says so. */
export function decisionItems(request: LocationChangeView): DescriptionItem[] {
  if (
    request.decision === null ||
    request.decided_at === null ||
    request.decided_by_type === null
  ) {
    return [];
  }
  return [
    {
      label: LOCATION_WORDS.facts.decided,
      value: LOCATION_WORDS.decidedAt(
        LOCATION_WORDS.decidedBy[request.decided_by_type],
        whenOf(request.decided_at),
      ),
    },
    ...(request.decision_note !== null
      ? [{ label: LOCATION_WORDS.facts.decisionNote, value: request.decision_note }]
      : request.decision === 'DECLINED'
        ? [{ label: LOCATION_WORDS.facts.decisionNote, value: LOCATION_WORDS.facts.noDecisionNote }]
        : []),
  ];
}

/** Whether this screen has words for a rule a refusal declared. */
export const isKnownRule = (rule: string): boolean => LOCATION_RULES.includes(rule);

/** The pages that carry the next act of a rule, where it has any. */
export const nextActsOf = (rule: string | undefined): readonly LocationNextAct[] =>
  rule === undefined ? [] : (LOCATION_NEXT_ACTS[rule] ?? []);

/**
 * Whether the requests are read again after a refusal: a decision that went stale or was made already, a conflict that declares no rule, and **a rule this screen has no words for** (its words say that
 * the requests are read again, and what is said is done). A rule of the order itself (a hold, a payment, a change of terms) changes nothing and reads nothing.
 */
export function readsAgainAfter(problem: Problem): boolean {
  if (problem.code !== 'STATE_CONFLICT') return false;
  return (
    problem.rule === undefined ||
    LOCATION_READ_AGAIN_RULES.includes(problem.rule) ||
    !isKnownRule(problem.rule)
  );
}
