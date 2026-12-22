import { calendarDateOf, parseLocation, type LocationView } from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, lineOf, uuidOf } from '../staff/staff-shape';
import { maskPhoneNumbers } from './mask-numbers';

/**
 * What the screen of an order's changed place (SLICE-002, E5, R7: `/orders/{id}/delivery-location-change`) believes of an answer, judged member by member before anything is drawn, as the other
 * dispatch screens' are (`confirmation-shape.ts`). The types are the contract's, narrowed to what the screen reads; `test/dispatch-location-contract.test.ts` holds every enumeration and every member
 * below to the contract. A member the contract requires that is missing refuses the answer whole (**`null` is told from absent**: `decided_at: null` is a request that waits, no `decided_at` is not the
 * API's), a value outside an enumeration is not the API's, and a request that contradicts itself is not either.
 *
 * **Three rules the judge holds, not the page.** Only the address and the landmark of a place are read (the contract lets a place carry more, a pin or a link, and none of it goes anywhere). **Every
 * free text is masked of a telephone number** as it is judged (`mask-numbers.ts`, the API's rule: a number typed into an address, a landmark or a note is never read off a list); nothing here is
 * compared on a masked value. And **the requests keep the order the API gave them**, newest first: nothing sorts them, and the count has no ceiling the API does not have.
 */
export const LOCATION_REQUESTERS = ['RECIPIENT', 'VENDOR'] as const;
export const LOCATION_RECORDERS = ['RIDER', 'OPS'] as const;
export const LOCATION_AGREERS = ['RECIPIENT', 'DESIGNATED_RECEIVER'] as const;
export const LOCATION_DECISIONS = [
  'APPLIED_BY_RULE',
  'ACCEPTED',
  'DECLINED',
  'APPLIED_BY_CHANGE',
] as const;
export const LOCATION_DECIDERS = ['SYSTEM', 'STAFF'] as const;
/** The two answers an officer gives (the body of `decideDeliveryLocationChange`). */
export const LOCATION_ANSWERS = ['ACCEPT', 'DECLINE'] as const;
/** What a decline's note may be, in characters once trimmed (the contract's `note` is 1 to 500). */
export const LOCATION_NOTE_MIN = 1;
export const LOCATION_NOTE_MAX = 500;

/** The members of a request the contract requires (so that a missing one refuses the answer), and every member it has (so that none goes unread unseen). */
export const LOCATION_CHANGE_REQUIRED = [
  'id',
  'requested_by',
  'recorded_by_type',
  'recorded_at',
  'original',
  'requested',
  'agreement',
  'decision',
  'decided_at',
  'decided_by_type',
  'decision_note',
] as const;
export const LOCATION_CHANGE_OPTIONAL = ['note', 'attempt_id'] as const;
export const LOCATION_AGREEMENT_REQUIRED = ['agreed_by', 'service_date', 'applied'] as const;
export const LOCATION_AGREEMENT_OPTIONAL = ['route_workable'] as const;

const MAX_NOTE = 2000;

export type LocationRequester = (typeof LOCATION_REQUESTERS)[number];
export type LocationRecorder = (typeof LOCATION_RECORDERS)[number];
export type LocationAgreer = (typeof LOCATION_AGREERS)[number];
export type LocationDecision = (typeof LOCATION_DECISIONS)[number];
export type LocationDecider = (typeof LOCATION_DECIDERS)[number];
export type LocationAnswer = (typeof LOCATION_ANSWERS)[number];

/** What a call recorded as agreed about the place: by whom, what its recorder said of the route, the day and whether the call confirmed it. */
export interface LocationAgreementView {
  readonly agreed_by: LocationAgreer;
  /** What the one who recorded the call said of the route to the place: **`null` is "not said", and is never "yes"**. */
  readonly route_workable: boolean | null;
  readonly service_date: string;
  /** The agreement was honoured: the call that was made confirmed exactly this place, and nobody is rung again. */
  readonly applied: boolean;
}

/** One request to change the place of an order, as an officer reads it. */
export interface LocationChangeView {
  readonly id: string;
  readonly requested_by: LocationRequester;
  readonly recorded_by_type: LocationRecorder;
  readonly recorded_at: string;
  /** The place in force when the request was made; it stays on record whatever is decided. */
  readonly original: LocationView;
  readonly requested: LocationView;
  readonly note: string | null;
  readonly attempt_id: string | null;
  readonly agreement: LocationAgreementView | null;
  /** `null` is a request that waits for an officer. */
  readonly decision: LocationDecision | null;
  readonly decided_at: string | null;
  readonly decided_by_type: LocationDecider | null;
  readonly decision_note: string | null;
}

export interface LocationChangeListView {
  readonly items: readonly LocationChangeView[];
}

/** What a decision answers: the request as it was decided, and the state the parcel's call is in after it. */
export interface LocationDecidedView {
  readonly confirmation_state: string | null;
  readonly request: LocationChangeView;
}

/** A place as a screen draws it: its address and landmark, with a number typed into either masked. */
function maskedPlace(value: unknown): LocationView | undefined {
  const place = parseLocation(value);
  if (place === undefined) return undefined;
  return {
    address: maskPhoneNumbers(place.address),
    ...(place.landmark === undefined ? {} : { landmark: maskPhoneNumbers(place.landmark) }),
  };
}

/** A free text that may be absent or null (none), blank (none) or too long (not the API's), masked of a number. */
function maskedNote(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > MAX_NOTE) return undefined;
  return value.trim() === '' ? null : maskPhoneNumbers(value);
}

/** A member the contract requires, whose value may be null: absent is not the API's. */
function required<T>(
  body: Record<string, unknown>,
  member: string,
  judge: (value: unknown) => T | undefined,
): T | null | undefined {
  if (!Object.hasOwn(body, member)) return undefined;
  return body[member] === null ? null : judge(body[member]);
}

function parseAgreement(value: unknown): LocationAgreementView | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const day = calendarDateOf(value.service_date);
  const route =
    value.route_workable === undefined || value.route_workable === null
      ? null
      : typeof value.route_workable === 'boolean'
        ? value.route_workable
        : undefined;
  if (
    !isOneOf(LOCATION_AGREERS, value.agreed_by) ||
    day === undefined ||
    route === undefined ||
    typeof value.applied !== 'boolean'
  ) {
    return undefined;
  }
  return {
    agreed_by: value.agreed_by,
    route_workable: route,
    service_date: day,
    applied: value.applied,
  };
}

const oneOf =
  <const List extends readonly string[]>(list: List) =>
  (value: unknown): List[number] | undefined =>
    isOneOf(list, value) ? value : undefined;

export function parseLocationChange(body: unknown): LocationChangeView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const recordedAt = instantOf(body.recorded_at);
  const original = maskedPlace(body.original);
  const requested = maskedPlace(body.requested);
  const note = maskedNote(body.note);
  const attempt =
    body.attempt_id === undefined || body.attempt_id === null ? null : uuidOf(body.attempt_id);
  const agreement = required(body, 'agreement', parseAgreement);
  const decision = required(body, 'decision', oneOf(LOCATION_DECISIONS));
  const decidedAt = required(body, 'decided_at', instantOf);
  const decidedBy = required(body, 'decided_by_type', oneOf(LOCATION_DECIDERS));
  const decisionNote = required(body, 'decision_note', maskedNote);
  if (
    id === undefined ||
    !isOneOf(LOCATION_REQUESTERS, body.requested_by) ||
    !isOneOf(LOCATION_RECORDERS, body.recorded_by_type) ||
    recordedAt === undefined ||
    original === undefined ||
    requested === undefined ||
    note === undefined ||
    attempt === undefined ||
    agreement === undefined ||
    decision === undefined ||
    decidedAt === undefined ||
    decidedBy === undefined ||
    decisionNote === undefined
  ) {
    return undefined;
  }
  // A request is decided or it is not: the moment and the decider come with the decision and with nothing else, and so does a note of it. An agreement told as applied belongs to a request that was decided.
  if ((decision === null) !== (decidedAt === null)) return undefined;
  if ((decision === null) !== (decidedBy === null)) return undefined;
  if (decision === null && decisionNote !== null) return undefined;
  if (decision === null && agreement?.applied === true) return undefined;
  return {
    id,
    requested_by: body.requested_by,
    recorded_by_type: body.recorded_by_type,
    recorded_at: recordedAt,
    original,
    requested,
    note,
    attempt_id: attempt,
    agreement,
    decision,
    decided_at: decidedAt,
    decided_by_type: decidedBy,
    decision_note: decisionNote,
  };
}

/** The requests of an order, **in the order the API gave them** (newest first): none is dropped, sorted or capped. */
export function parseLocationChangeList(body: unknown): LocationChangeListView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items)) return undefined;
  const items: LocationChangeView[] = [];
  for (const entry of body.items as unknown[]) {
    const request = parseLocationChange(entry);
    if (request === undefined) return undefined;
    items.push(request);
  }
  return { items };
}

/** The answer of a decision: the state of the call is required (and may be null), and the request is one that was decided. */
export function parseLocationDecided(body: unknown): LocationDecidedView | undefined {
  if (!isRecord(body)) return undefined;
  const state = required(body, 'confirmation_state', lineOf);
  const request = parseLocationChange(body.request);
  if (state === undefined || request === undefined || request.decision === null) return undefined;
  return { confirmation_state: state, request };
}

/** The newest request that waits for a decision: the one the acts of the page apply to. The list is newest first, so it is the first without a decision. */
export function waitingRequestOf(
  items: readonly LocationChangeView[],
): LocationChangeView | undefined {
  return items.find((request) => request.decision === null);
}
