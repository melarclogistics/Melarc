import { calendarDateOf, parseLocation, type LocationView } from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, lineOf, uuidOf } from '../staff/staff-shape';
import { maskPhoneNumbers } from './mask-numbers';

/**
 * What the recipient-confirmation screens (SLICE-002, E2: R1 the queue, R2 the record, R3 the held parcels, R4 the senior queue) believe of an answer, judged field by field before anything is drawn,
 * as the pickup, manifest and rider screens' are. The types are the contract's, narrowed to the fields a screen reads; a field the contract adds and this does not read goes nowhere, and an answer that
 * is not the API's is refused whole. `test/dispatch-contract.test.ts` holds every enumeration below to the contract.
 *
 * **Two rules the judges hold, not the pages.** A staff list shows **no full number**: a list item whose card carries `recipient_phone` is refused whole (the contract's `MaskedDeliveryCard` has a
 * hint and nothing else), so no page can draw one by mistake. The number to dial is the authorised record's alone (`parseRecord`), and the lists, the search and the held list never carry it.
 * **No person is named here that the API did not name:** the current caller is an actor type, an identifier, whether it is the caller's own and times (`RecipientCurrentCaller`), and a view has no
 * field for a name it was not given. **A number typed into the words of a parcel is a number too** (B9-07): the free text of every staff list (the queue's cards, the held and escalated parcels, the
 * search) is masked by the platform's rule (`mask-numbers.ts`) as it is judged, so that a name or an address with a number in it is never read off a list or the label of a control. The authorised record
 * of one parcel's call is the one place a number is dialled from, and its words are as the server gave them.
 */
export const CONFIRMATION_STATES = [
  'AWAITING_ATTEMPT',
  'ATTEMPTED_NO_ANSWER',
  'CONFIRMED',
  'DETAILS_CORRECTION_REQUIRED',
  'REFUSED',
  'ESCALATED',
  'MAX_ATTEMPTS_REACHED',
] as const;
export type ConfirmationState = (typeof CONFIRMATION_STATES)[number];

export const CONFIRMATION_VIEWS = [
  'NEEDS_OPS',
  'ON_HOLD',
  'RIDER_CALLS',
  'CONFIRMED',
  'ALL',
] as const;
export type ConfirmationViewName = (typeof CONFIRMATION_VIEWS)[number];
export const ATTEMPT_OUTCOMES = [
  'confirmed',
  'reschedule',
  'address_correction',
  'unreachable',
] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];
export const ACTOR_TYPES = ['RIDER', 'OPS'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];
export const PAYERS = ['SENDER', 'RECIPIENT', 'SPLIT'] as const;
export const PAYMENT_STATES = ['NOTHING_DUE', 'DUE_AT_DOOR'] as const;
export const CARRY_PATHS = ['NOBODY_REACHED', 'REACHED_BY_OPS', 'THIRD_PARTY_ANSWERED'] as const;
export const MORNING_NOTICE_STATES = [
  'QUEUED',
  'ACCEPTED',
  'DELIVERED',
  'SUPPRESSED',
  'FAILED',
  'UNCERTAIN',
  'BLOCKED',
  'NOT_CONFIGURED',
  'NOT_DUE',
  'DUE',
  'MISSED',
] as const;
export type MorningNoticeState = (typeof MORNING_NOTICE_STATES)[number];
export const HELD_CATEGORIES = [
  'PHYSICAL',
  'REFUSAL',
  'DISPUTE',
  'ESCALATED',
  'ARRANGEMENT',
  'CONTACT',
  'SCHEDULED',
] as const;
export type HeldCategory = (typeof HELD_CATEGORIES)[number];
export const HELD_ISSUES = ['REFUSAL', 'FEE_DISPUTED', 'ORDER_DENIED'] as const;
export const HELD_CUSTODY = ['HUB', 'RIDER', 'STAFF', 'UNDER_REPORT'] as const;
export const REVIEW_REASONS = [
  'NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE',
  'RECIPIENT_NO_DATE',
  'ADDRESS_UNRESOLVED',
  'HOLD_REVIEW_14_DAYS',
  'HOLD_EXTENSION_EXPIRED',
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
export const ESCALATION_REASONS = [
  'NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE',
  'RECIPIENT_NO_DATE',
  'ADDRESS_UNRESOLVED',
] as const;
export const FOLLOW_UP_PURPOSES = ['FOLLOW_UP', 'DISPATCH_REVIEW'] as const;
export const INSTRUCTION_SOURCES = ['PORTAL', 'WHATSAPP', 'TELEPHONE', 'SMS_REPLY'] as const;
export const INSTRUCTION_KINDS = [
  'CORRECTED_NUMBER',
  'ALTERNATIVE_CONTACT',
  'DIRECTIONS_HELPER',
  'CLARIFICATION',
  'NOTE',
  'NO_FURTHER_INFORMATION',
] as const;
export const HOLD_INSTRUCTION_TYPES = [
  'RETURN_REQUESTED',
  'RESOLUTION_CONFIRMED',
  'FEE_COVERED',
  'MORE_TIME_REQUESTED',
] as const;
export const DELIVERY_OUTCOMES = [
  'NOT_YET_QUEUED',
  'QUEUED',
  'ACCEPTED_BY_PROVIDER',
  'DELIVERED',
  'IN_PORTAL',
  'UNCERTAIN',
  'WORDING_HELD',
  'NO_USABLE_NUMBER',
  'OVERTAKEN',
  'HELD_BACK',
  'FAILED',
  'EXPIRED',
] as const;
export const PORTAL_ACCESS = ['AVAILABLE', 'SUSPENDED', 'NO_ACCOUNT', 'UNKNOWN'] as const;
export const NOTICE_NEXT_ACTIONS = ['NONE', 'WAIT', 'CONTACT_SENDER'] as const;
export const CONTACT_PURPOSES = [
  'ALTERNATIVE_LINE',
  'DIRECTIONS_HELPER',
  'DESIGNATED_RECEIVER',
] as const;
export const CONTACT_SOURCES = ['RECIPIENT', 'VENDOR', 'INDIVIDUAL_SENDER', 'OPS'] as const;

/** The most items of one page of a list (the API's own page is at most 100); a page past it is not the API's. **A call's history has no such ceiling**: the API gives every call, and so does `parseRecord`. */
const MAX_ROWS = 200;
const MAX_NOTE = 2000;

const noteOf = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && value.length <= MAX_NOTE ? value : undefined;
};
const nullableInstant = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : instantOf(value);
const nullableDay = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : calendarDateOf(value);
const nullableLine = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : lineOf(value);
const wholeMinor = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/**
 * **The words of a staff list**: the same lines and notes, with a telephone number typed into them masked (`maskPhoneNumbers`, B9-07), so that a name, an address, a landmark or a note read off a list,
 * a card or the label of a control never holds one. An answer the server has masked already is the same masked again. A reason's label, a status or an order's code is left as it is: it is never a
 * person's words, and the rule keeps a record's code and a day whatever digits they hold.
 */
const listLine = (value: unknown): string | undefined => {
  const line = lineOf(value);
  return line === undefined ? undefined : maskPhoneNumbers(line);
};
const nullableListLine = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : listLine(value);
const listNoteOf = (value: unknown): string | null | undefined => {
  const note = noteOf(value);
  return note === null || note === undefined ? note : maskPhoneNumbers(note);
};
const listLocation = (value: unknown): LocationView | undefined => {
  const place = parseLocation(value);
  if (place === undefined) return undefined;
  return {
    address: maskPhoneNumbers(place.address),
    ...(place.landmark === undefined ? {} : { landmark: maskPhoneNumbers(place.landmark) }),
  };
};

/** How the words of a card are judged: as a list draws them (a number in them masked) or as the authorised record has them. */
interface CardWords {
  readonly line: (value: unknown) => string | undefined;
  readonly nullableLine: (value: unknown) => string | null | undefined;
  readonly note: (value: unknown) => string | null | undefined;
  readonly location: (value: unknown) => LocationView | undefined;
}
const LIST_WORDS: CardWords = {
  line: listLine,
  nullableLine: nullableListLine,
  note: listNoteOf,
  location: listLocation,
};
const RECORD_WORDS: CardWords = {
  line: lineOf,
  nullableLine,
  note: noteOf,
  location: parseLocation,
};

/** A parcel's card as a staff list draws it: the masked number (a hint that holds no whole number) and the place, and nothing of the full number. */
export interface MaskedCardView {
  readonly order_id: string;
  readonly order_code: string;
  readonly sender_name: string | null;
  readonly recipient_name: string;
  readonly recipient_phone_hint: string;
  readonly destination: LocationView;
  readonly refined_location_note: string | null;
  readonly zone_name: string;
  readonly committed_date: string;
  readonly payer: (typeof PAYERS)[number];
  readonly amount_due_minor: number;
  readonly payment_state: (typeof PAYMENT_STATES)[number];
}

/** The card of the authorised record: the number to dial is here and only here. */
export interface FullCardView extends Omit<MaskedCardView, 'recipient_phone_hint'> {
  readonly recipient_phone: string;
}

/** A hint is a masked number: it holds no run of seven digits or more, so that a list can never draw a whole number. */
const isHint = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 24 &&
  !/\d{7,}/u.test(value.replaceAll(/[\s-]/gu, ''));

function parseCardCommon(
  body: Record<string, unknown>,
  words: CardWords,
): Omit<MaskedCardView, 'recipient_phone_hint'> | undefined {
  const order_id = uuidOf(body.order_id);
  const order_code = lineOf(body.order_code);
  const recipient_name = words.line(body.recipient_name);
  const sender_name = words.nullableLine(body.sender_name);
  const destination = words.location(body.destination);
  const refined = words.note(body.refined_location_note);
  const zone_name = words.line(body.zone_name);
  const committed_date = calendarDateOf(body.committed_date);
  if (
    order_id === undefined ||
    order_code === undefined ||
    recipient_name === undefined ||
    sender_name === undefined ||
    destination === undefined ||
    refined === undefined ||
    zone_name === undefined ||
    committed_date === undefined ||
    !isOneOf(PAYERS, body.payer) ||
    !wholeMinor(body.amount_due_minor) ||
    !isOneOf(PAYMENT_STATES, body.payment_state)
  ) {
    return undefined;
  }
  return {
    order_id,
    order_code,
    sender_name,
    recipient_name,
    destination,
    refined_location_note: refined,
    zone_name,
    committed_date,
    payer: body.payer,
    amount_due_minor: body.amount_due_minor,
    payment_state: body.payment_state,
  };
}

/**
 * A card of a staff list: refused whole when it carries a number in full (the contract's masked card has none), and **its name, its address, its landmark and its notes are masked of any number typed
 * into them**.
 */
export function parseMaskedCard(body: unknown): MaskedCardView | undefined {
  if (!isRecord(body) || 'recipient_phone' in body) return undefined;
  const common = parseCardCommon(body, LIST_WORDS);
  if (common === undefined || !isHint(body.recipient_phone_hint)) return undefined;
  return { ...common, recipient_phone_hint: body.recipient_phone_hint };
}

/** The card of the authorised record, with the number to dial: its words are the server's, as the officer who calls has to read them. */
export function parseFullCard(body: unknown): FullCardView | undefined {
  if (!isRecord(body)) return undefined;
  const common = parseCardCommon(body, RECORD_WORDS);
  const phone = lineOf(body.recipient_phone);
  if (common === undefined || phone === undefined) return undefined;
  return { ...common, recipient_phone: phone };
}

/** Who is calling now, **as the read gives it**: an actor type, an identifier where there is one, whether it is the signed-in person's own, the times and whether it took the call over. No name. */
export interface CallerView {
  readonly actor_type: ActorType;
  readonly actor_id?: string;
  readonly mine: boolean;
  readonly claimed_at: string;
  readonly expires_at: string;
  readonly takeover: boolean;
}

export function parseCaller(body: unknown): CallerView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body)) return undefined;
  const claimed = instantOf(body.claimed_at);
  const expires = instantOf(body.expires_at);
  const actor = body.actor_id === undefined ? null : uuidOf(body.actor_id);
  if (
    !isOneOf(ACTOR_TYPES, body.actor_type) ||
    typeof body.mine !== 'boolean' ||
    typeof body.takeover !== 'boolean' ||
    claimed === undefined ||
    expires === undefined ||
    actor === undefined
  ) {
    return undefined;
  }
  return {
    actor_type: body.actor_type,
    ...(actor === null ? {} : { actor_id: actor }),
    mine: body.mine,
    claimed_at: claimed,
    expires_at: expires,
    takeover: body.takeover,
  };
}

/** The delivery day's facts of a parcel: whether the rider's call is still required and what the carry paths and holds say (the server's, never worked out here). */
export interface DayView {
  readonly date: string | null;
  readonly call_required: boolean;
  readonly confirmed_by_rider: boolean;
  readonly confirmed_by_ops: boolean;
  readonly carry_paths: readonly (typeof CARRY_PATHS)[number][];
  readonly carry_holds: readonly string[];
}

export function parseDay(body: unknown): DayView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body)) return undefined;
  const date = nullableDay(body.date);
  const paths = body.carry_paths;
  const holds = body.carry_holds;
  if (
    date === undefined ||
    typeof body.call_required !== 'boolean' ||
    typeof body.confirmed_by_rider !== 'boolean' ||
    typeof body.confirmed_by_ops !== 'boolean' ||
    !Array.isArray(paths) ||
    !(paths as unknown[]).every((path) => isOneOf(CARRY_PATHS, path)) ||
    !Array.isArray(holds) ||
    !(holds as unknown[]).every((hold): hold is string => lineOf(hold) !== undefined)
  ) {
    return undefined;
  }
  return {
    date,
    call_required: body.call_required,
    confirmed_by_rider: body.confirmed_by_rider,
    confirmed_by_ops: body.confirmed_by_ops,
    carry_paths: paths as (typeof CARRY_PATHS)[number][],
    carry_holds: holds as string[],
  };
}

/** What the queue says of a parcel's text beside the call: where it stands and why, never whether it may be sent now (the record tells that). */
export interface QueueMorningNotice {
  readonly state: MorningNoticeState;
  readonly reason?: string;
  readonly at?: string;
  readonly service_date?: string;
}

/**
 * What became of a parcel's delivery-morning text, as the record tells it. **`may_send_now` is the server's own decision that an officer's early send would be accepted now** (Batch 14, item 05): `NOT_DUE` is
 * told both for a parcel of today's draft before the hub's time and for a parcel of a draft of a later day, so the state alone never says whether to offer the send. It is required: a record that does not say
 * is refused, and a missing answer is never "yes".
 */
export interface MorningNoticeView extends QueueMorningNotice {
  readonly may_send_now: boolean;
}

export function parseQueueMorningNotice(body: unknown): QueueMorningNotice | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body) || !isOneOf(MORNING_NOTICE_STATES, body.state)) return undefined;
  const reason = body.reason === undefined ? null : lineOf(body.reason);
  const at = body.at === undefined ? null : instantOf(body.at);
  const day = body.service_date === undefined ? null : calendarDateOf(body.service_date);
  if (reason === undefined || at === undefined || day === undefined) return undefined;
  return {
    state: body.state,
    ...(reason === null ? {} : { reason }),
    ...(at === null ? {} : { at }),
    ...(day === null ? {} : { service_date: day }),
  };
}

export function parseMorningNotice(body: unknown): MorningNoticeView | null | undefined {
  const notice = parseQueueMorningNotice(body);
  if (notice === null || notice === undefined) return notice;
  if (!isRecord(body) || typeof body.may_send_now !== 'boolean') return undefined;
  return { ...notice, may_send_now: body.may_send_now };
}

/** What the queue says of a parcel beside the call: its version, its views and the facts that sort it. */
export interface QueueEntryView {
  readonly views: readonly ConfirmationViewName[];
  /** Changes with the order and its confirmation: **not with who is calling, a takeover, the status or the notices**, which the page reads again. */
  readonly record_version: string;
  readonly sender_follow_up: boolean;
  readonly category?: string;
  readonly contact_owner?: ActorType;
  readonly next_step?: string;
  readonly custody?: string;
  readonly last_reason?: string;
  readonly disputed: boolean;
  readonly run_state?: string;
  readonly released: boolean;
  readonly rider?: { readonly id: string; readonly name: string };
  readonly morning_notice?: QueueMorningNotice;
}

function parseQueueEntry(body: unknown): QueueEntryView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body)) return undefined;
  const views = body.views;
  const version = lineOf(body.record_version);
  if (
    !Array.isArray(views) ||
    !(views as unknown[]).every((view) => isOneOf(CONFIRMATION_VIEWS, view)) ||
    version === undefined ||
    typeof body.sender_follow_up !== 'boolean'
  ) {
    return undefined;
  }
  const text = (value: unknown): string | null | undefined => nullableListLine(value);
  const category = text(body.category);
  const next = text(body.next_step);
  const custody = text(body.custody);
  const reason = text(body.last_reason);
  const runState = text(body.run_state);
  const owner = body.contact_owner === undefined ? null : body.contact_owner;
  if (
    category === undefined ||
    next === undefined ||
    custody === undefined ||
    reason === undefined ||
    runState === undefined ||
    !(owner === null || isOneOf(ACTOR_TYPES, owner))
  ) {
    return undefined;
  }
  let rider: { id: string; name: string } | undefined;
  if (body.rider !== undefined && body.rider !== null) {
    if (!isRecord(body.rider)) return undefined;
    const id = uuidOf(body.rider.id);
    const name = listLine(body.rider.name);
    if (id === undefined || name === undefined) return undefined;
    rider = { id, name };
  }
  const morning = parseQueueMorningNotice(body.morning_notice);
  if (morning === undefined) return undefined;
  return {
    views: views as ConfirmationViewName[],
    record_version: version,
    sender_follow_up: body.sender_follow_up,
    ...(category === null ? {} : { category }),
    ...(owner === null ? {} : { contact_owner: owner }),
    ...(next === null ? {} : { next_step: next }),
    ...(custody === null ? {} : { custody }),
    ...(reason === null ? {} : { last_reason: reason }),
    disputed: body.disputed === true,
    ...(runState === null ? {} : { run_state: runState }),
    released: body.released === true,
    ...(rider === undefined ? {} : { rider }),
    ...(morning === null ? {} : { morning_notice: morning }),
  };
}

/** One parcel of the queue: the facts a row draws, from the contract's `RecipientConfirmationItem`. */
export interface ConfirmationItemView {
  readonly order_id: string;
  readonly state: ConfirmationState;
  readonly contact_version: string;
  readonly escalated_at: string | null;
  readonly last_outcome: AttemptOutcome | null;
  readonly last_attempted_at: string | null;
  readonly last_attempted_by: ActorType | null;
  readonly last_reason_label: string | null;
  readonly delivery_run_id: string | null;
  readonly card: MaskedCardView;
  readonly delivery_day: DayView | null;
  readonly current_caller: CallerView | null;
  readonly queue: QueueEntryView | null;
}

export function parseConfirmationItem(body: unknown): ConfirmationItemView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  const contact = uuidOf(body.contact_version);
  const escalated = nullableInstant(body.escalated_at);
  const attempted = nullableInstant(body.last_attempted_at);
  const label = nullableListLine(body.last_reason_label);
  const run =
    body.delivery_run_id === undefined || body.delivery_run_id === null
      ? null
      : uuidOf(body.delivery_run_id);
  const card = parseMaskedCard(body.card);
  const day = parseDay(body.delivery_day);
  const caller = parseCaller(body.current_caller);
  const queue = parseQueueEntry(body.queue);
  const outcome = body.last_outcome ?? null;
  const by = body.last_attempted_by ?? null;
  if (
    order_id === undefined ||
    contact === undefined ||
    !isOneOf(CONFIRMATION_STATES, body.state) ||
    escalated === undefined ||
    attempted === undefined ||
    label === undefined ||
    run === undefined ||
    card?.order_id !== order_id ||
    day === undefined ||
    caller === undefined ||
    queue === undefined ||
    !(outcome === null || isOneOf(ATTEMPT_OUTCOMES, outcome)) ||
    !(by === null || isOneOf(ACTOR_TYPES, by))
  ) {
    return undefined;
  }
  return {
    order_id,
    state: body.state,
    contact_version: contact,
    escalated_at: escalated,
    last_outcome: outcome,
    last_attempted_at: attempted,
    last_attempted_by: by,
    last_reason_label: label,
    delivery_run_id: run,
    card,
    delivery_day: day,
    current_caller: caller,
    queue,
  };
}

export interface ViewCounts {
  readonly needs_ops: number;
  readonly on_hold: number;
  readonly rider_calls: number;
  readonly confirmed: number;
  readonly all: number;
}

export interface ConfirmationPageView {
  readonly items: readonly ConfirmationItemView[];
  readonly next_page_token: string | null;
  /** The distinct parcels of each view under the same filters, **never summed**; absent for a reader the server gives none. */
  readonly counts_by_view: ViewCounts | null;
  readonly read_at: string | null;
}

export function parseConfirmationPage(body: unknown): ConfirmationPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const items: ConfirmationItemView[] = [];
  for (const entry of body.items as unknown[]) {
    const item = parseConfirmationItem(entry);
    if (item === undefined) return undefined;
    items.push(item);
  }
  const token =
    body.next_page_token === null || body.next_page_token === undefined
      ? null
      : lineOf(body.next_page_token);
  if (token === undefined) return undefined;
  let counts: ViewCounts | null = null;
  if (body.counts_by_view !== undefined) {
    const raw = body.counts_by_view;
    if (!isRecord(raw)) return undefined;
    const [needs, hold, rider, confirmed, all] = [
      raw.needs_ops,
      raw.on_hold,
      raw.rider_calls,
      raw.confirmed,
      raw.all,
    ].map(count);
    if (
      needs === undefined ||
      hold === undefined ||
      rider === undefined ||
      confirmed === undefined ||
      all === undefined
    ) {
      return undefined;
    }
    counts = { needs_ops: needs, on_hold: hold, rider_calls: rider, confirmed, all };
  }
  const readAt = nullableInstant(body.read_at);
  if (readAt === undefined) return undefined;
  return { items, next_page_token: token, counts_by_view: counts, read_at: readAt };
}

/** One call, as the record keeps it. */
export interface AttemptView {
  readonly attempt_id: string | null;
  readonly attempted_at: string;
  readonly performed_by_actor_type: ActorType;
  readonly outcome: AttemptOutcome;
  readonly reason_code: string | null;
  readonly reason_label: string | null;
  readonly note: string | null;
  readonly takeover: boolean;
  readonly requested_date: string | null;
  readonly superseded: boolean;
  /**
   * **Who agreed on the call, as the call recorded it** (contract 5.204.0): the recipient, or a receiver the recipient had named, by its contact. Told to staff, and only where the call recorded one: **missing is
   * null, and unknown is never the recipient**. A day a receiver asked for is the receiver's, and waits for Ops.
   */
  readonly agreed_by: AttemptSpeaker | null;
  readonly receiver_contact_id: string | null;
  /**
   * **The receiver who answered a call that agreed nothing** (contract 5.210.0; the independent review of PR #158, finding 3): by its contact. Told to staff, and only where the call recorded one: **history, never an
   * agreement**, and a call that recorded nobody says nothing of who answered and is never told as the recipient's.
   */
  readonly answered_by_contact_id: string | null;
}

/** The speakers a call can record as having agreed: the contract's own two (`recipient_agreement.agreed_by`). */
export const ATTEMPT_SPEAKERS = ['RECIPIENT', 'DESIGNATED_RECEIVER'] as const;
export type AttemptSpeaker = (typeof ATTEMPT_SPEAKERS)[number];

function parseAttempt(body: unknown): AttemptView | undefined {
  if (!isRecord(body)) return undefined;
  const at = instantOf(body.attempted_at);
  const id = body.attempt_id === undefined ? null : uuidOf(body.attempt_id);
  const reason = nullableLine(body.reason_code);
  const label = nullableLine(body.reason_label);
  const note = noteOf(body.note);
  const date = nullableDay(body.requested_date);
  const speaker = body.agreed_by ?? null;
  const receiver =
    body.receiver_contact_id === undefined || body.receiver_contact_id === null
      ? null
      : uuidOf(body.receiver_contact_id);
  const answeredBy = body.answered_by;
  const answered =
    answeredBy === undefined
      ? null
      : isRecord(answeredBy)
        ? uuidOf(answeredBy.receiver_contact_id)
        : undefined;
  if (
    at === undefined ||
    id === undefined ||
    reason === undefined ||
    label === undefined ||
    note === undefined ||
    date === undefined ||
    !isOneOf(ACTOR_TYPES, body.performed_by_actor_type) ||
    !isOneOf(ATTEMPT_OUTCOMES, body.outcome) ||
    typeof body.superseded !== 'boolean' ||
    !(speaker === null || isOneOf(ATTEMPT_SPEAKERS, speaker)) ||
    receiver === undefined ||
    answered === undefined ||
    // A receiver is named by its contact, and nobody else is: a body that says otherwise is refused whole.
    (speaker === 'DESIGNATED_RECEIVER') !== (receiver !== null) ||
    // Who answered a call that agreed nothing is no agreement: a call that records both is not the API's, and one that records it for another answer is not either.
    (answered !== null && (speaker !== null || body.outcome !== 'reschedule' || date !== null))
  ) {
    return undefined;
  }
  return {
    attempt_id: id,
    attempted_at: at,
    performed_by_actor_type: body.performed_by_actor_type,
    outcome: body.outcome,
    reason_code: reason,
    reason_label: label,
    note,
    takeover: body.takeover === true,
    requested_date: date,
    superseded: body.superseded,
    agreed_by: speaker,
    receiver_contact_id: receiver,
    answered_by_contact_id: answered,
  };
}

/**
 * **A call that reached the recipient and agreed nothing** is the contract's `reschedule` that names no day: the recipient answered, and no day, place or receiver was agreed (the API holds the parcel for
 * the office, moves no day and counts no missed call). The record gives each call's day or none, and a reschedule with none is not "asked for another day". The call form says it with its own choice;
 * this is how the record's history reads it back. A call that named a place and no day is told the same: the record's calls carry no place, so the history cannot tell them apart.
 */
export const reachedWithNoArrangement = (
  call: Pick<AttemptView, 'outcome' | 'requested_date'>,
): boolean => call.outcome === 'reschedule' && call.requested_date === null;

/** The authorised record of one parcel's call (R2): the number to dial, the attempts and the version the next call names. */
export interface ConfirmationRecordView {
  readonly order_id: string;
  readonly card: FullCardView;
  readonly morning_notice: MorningNoticeView | null;
  readonly contact_version: string;
  readonly state: ConfirmationState;
  readonly confirmation_attempts: readonly AttemptView[];
  readonly refined_location_note: string | null;
  readonly escalated_at: string | null;
  readonly delivery_day: DayView | null;
  readonly current_caller: CallerView | null;
  /**
   * **A hold that names nothing** (contract 5.191.0): the record is held (`DETAILS_CORRECTION_REQUIRED`) because a call reached the recipient and agreed nothing, with nothing for Ops to decide, so an officer's
   * call is taken again. The server tells staff and only when so; **missing is false**, and the judge only reads it: it is no state and opens nothing but what `callOfferOf` says.
   */
  readonly held_for_arrangement: boolean;
  /**
   * **A change that waits for the recipient's agreement on this held parcel** (contract 5.203.0): told to staff, and only when so; **missing is null**. It names the change, the place it goes to, the amount the recipient
   * is to agree to and the day it is for, and opens the one follow-up call (`callOfferOf`): the page works out none of it and the server judges the call.
   */
  readonly agreement_follow_up: AgreementFollowUpView | null;
}

/** The change that waits for the recipient's agreement, as the API told it: what the officer asks the recipient to agree to. */
export interface AgreementFollowUpView {
  readonly terms_change_id: string;
  readonly place: LocationView;
  /** What the recipient is to agree to pay, in pesewas. */
  readonly amount_due_minor: number;
  readonly service_date: string;
  /** The change moves the day: the follow-up call is the day's (a reschedule to `service_date`), and otherwise the place's. */
  readonly moves_day: boolean;
}

function parseAgreementFollowUp(body: unknown): AgreementFollowUpView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body)) return undefined;
  const change = uuidOf(body.terms_change_id);
  const place = parseLocation(body.place);
  const money = body.amount_due;
  const day = calendarDateOf(body.service_date);
  if (
    change === undefined ||
    place === undefined ||
    !isRecord(money) ||
    !wholeMinor(money.amount_minor) ||
    money.currency !== 'GHS' ||
    day === undefined ||
    typeof body.moves_day !== 'boolean'
  ) {
    return undefined;
  }
  return {
    terms_change_id: change,
    place,
    amount_due_minor: money.amount_minor,
    service_date: day,
    moves_day: body.moves_day,
  };
}

export function parseRecord(body: unknown): ConfirmationRecordView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  const card = parseFullCard(body.card);
  const morning = parseMorningNotice(body.morning_notice);
  const version = uuidOf(body.contact_version);
  const refined = noteOf(body.refined_location_note);
  const escalated = nullableInstant(body.escalated_at);
  const day = parseDay(body.delivery_day);
  const caller = parseCaller(body.current_caller);
  const list = body.confirmation_attempts ?? [];
  const arranging = body.held_for_arrangement;
  const following = parseAgreementFollowUp(body.agreement_follow_up);
  if (
    order_id === undefined ||
    card?.order_id !== order_id ||
    (arranging !== undefined && typeof arranging !== 'boolean') ||
    following === undefined ||
    morning === undefined ||
    version === undefined ||
    !isOneOf(CONFIRMATION_STATES, body.state) ||
    refined === undefined ||
    escalated === undefined ||
    day === undefined ||
    caller === undefined ||
    !Array.isArray(list)
  ) {
    return undefined;
  }
  // The whole history, however long: a parcel called many times is the one an officer most needs to open, and every call is judged, so that one that is not the API's refuses the record.
  const attempts: AttemptView[] = [];
  for (const entry of list as unknown[]) {
    const attempt = parseAttempt(entry);
    if (attempt === undefined) return undefined;
    attempts.push(attempt);
  }
  return {
    order_id,
    card,
    morning_notice: morning,
    contact_version: version,
    state: body.state,
    confirmation_attempts: attempts,
    refined_location_note: refined,
    escalated_at: escalated,
    delivery_day: day,
    current_caller: caller,
    held_for_arrangement: arranging === true,
    agreement_follow_up: following,
  };
}

/** The claim of a call: who holds it and until when, for the parcels named. */
export interface ClaimView {
  readonly order_ids: readonly string[];
  readonly actor_type: ActorType;
  readonly claimed_at: string;
  readonly expires_at: string;
  readonly takeover: boolean;
}

export function parseClaim(body: unknown): ClaimView | undefined {
  if (!isRecord(body) || !Array.isArray(body.order_ids)) return undefined;
  const ids = (body.order_ids as unknown[]).map(uuidOf);
  const claimed = instantOf(body.claimed_at);
  const expires = instantOf(body.expires_at);
  if (
    ids.some((id) => id === undefined) ||
    claimed === undefined ||
    expires === undefined ||
    !isOneOf(ACTOR_TYPES, body.actor_type) ||
    typeof body.takeover !== 'boolean'
  ) {
    return undefined;
  }
  return {
    order_ids: ids as string[],
    actor_type: body.actor_type,
    claimed_at: claimed,
    expires_at: expires,
    takeover: body.takeover,
  };
}

/** One search result that is a parcel's call (the other kinds are the palette's, not this queue's). */
export interface RecipientResultView {
  readonly id: string;
  readonly code: string | null;
  readonly title: string;
  readonly state: string | null;
  readonly phone_hint: string | null;
  readonly hub: { readonly id: string; readonly display_name: string } | null;
  readonly service_date: string | null;
}

export interface RecipientSearchView {
  readonly results: readonly RecipientResultView[];
  /** More parcels share the number than the search lists: the queue's `same_number_as` lists every one. */
  readonly truncated: boolean;
}

export function parseRecipientSearch(body: unknown): RecipientSearchView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const results: RecipientResultView[] = [];
  for (const entry of body.items as unknown[]) {
    if (!isRecord(entry)) return undefined;
    // The other kinds (a pickup request, a vendor, a rider, a staff member) belong to the palette; a recipient's call is the kind this queue answers.
    if (entry.kind !== 'RECIPIENT_CONFIRMATION') continue;
    const id = uuidOf(entry.id);
    const title = listLine(entry.title);
    const code = nullableLine(entry.code);
    const state = nullableLine(entry.state);
    const hint =
      entry.phone_hint === undefined
        ? null
        : isHint(entry.phone_hint)
          ? entry.phone_hint
          : undefined;
    const day = nullableDay(entry.service_date);
    let hub: RecipientResultView['hub'] = null;
    if (entry.hub !== undefined && entry.hub !== null) {
      if (!isRecord(entry.hub)) return undefined;
      const hubId = uuidOf(entry.hub.id);
      const name = listLine(entry.hub.display_name);
      if (hubId === undefined || name === undefined) return undefined;
      hub = { id: hubId, display_name: name };
    }
    if (
      id === undefined ||
      title === undefined ||
      code === undefined ||
      state === undefined ||
      hint === undefined ||
      day === undefined
    ) {
      return undefined;
    }
    results.push({ id, code, title, state, phone_hint: hint, hub, service_date: day });
  }
  return { results, truncated: body.recipient_calls_truncated === true };
}

/** What stands between a reader and the one extension, as the rule its refusal names (the contract's `extension_offer.blocked_by`): the caller's standing first, then the parcel's facts. */
export const EXTENSION_BLOCKERS = [
  'authority',
  'senior',
  'hold_settings',
  'not_held',
  'extension_physical_hold',
  'extension_order_denied',
  'extension_needs_vendor',
  'extension_used',
  'extension_deadline_passed',
] as const;
export type ExtensionBlocker = (typeof EXTENSION_BLOCKERS)[number];

/**
 * The server's decision on a held parcel's one extension (Batch 13, A2): `can_grant` is true only where the grant would be accepted now for **this reader**, and `blocked_by` names the first thing in the way. The dates say what a grant would
 * change and are present where the parcel's facts allow one. **A date limit on the parcel is no authority**: it exists only once an extension was granted, so the screen never reads it as one.
 */
export interface ExtensionOfferView {
  readonly can_grant: boolean;
  readonly blocked_by: ExtensionBlocker | null;
  /** The day the hold would go before Senior Ops if the extension were granted now. */
  readonly review_on_if_granted: string | null;
  /** The last day a new delivery day may be agreed now, without the extension. */
  readonly delivery_window_ends_on: string | null;
  /** The last day it could be agreed with the extension, where that part is still open. */
  readonly delivery_date_limit_if_granted: string | null;
}

function parseExtensionOffer(body: unknown): ExtensionOfferView | undefined {
  if (!isRecord(body) || typeof body.can_grant !== 'boolean') return undefined;
  const blocked = body.blocked_by ?? null;
  if (!(blocked === null || isOneOf(EXTENSION_BLOCKERS, blocked))) return undefined;
  // An offer that contradicts itself is no offer: a grant is possible exactly where nothing is in the way.
  if (body.can_grant !== (blocked === null)) return undefined;
  const review = nullableDay(body.review_on_if_granted);
  const window = nullableDay(body.delivery_window_ends_on);
  const limit = nullableDay(body.delivery_date_limit_if_granted);
  if (review === undefined || window === undefined || limit === undefined) return undefined;
  return {
    can_grant: body.can_grant,
    blocked_by: blocked,
    review_on_if_granted: review,
    delivery_window_ends_on: window,
    delivery_date_limit_if_granted: limit,
  };
}

/** What a granted extension did, as the grant answered it: the day the hold now goes before Senior Ops, and the last day a new delivery day may be agreed where that part was still open. */
export interface ExtensionGrantedView {
  readonly order_id: string;
  readonly expires_on: string;
  readonly delivery_date_limit: string | null;
}

export function parseExtensionGranted(body: unknown): ExtensionGrantedView | undefined {
  if (!isRecord(body)) return undefined;
  const order = uuidOf(body.order_id);
  const expires = nullableDay(body.expires_on);
  const limit = nullableDay(body.delivery_date_limit);
  if (order === undefined || expires === undefined || expires === null || limit === undefined) {
    return undefined;
  }
  return { order_id: order, expires_on: expires, delivery_date_limit: limit };
}

/** A held parcel (R3, R4) as the list says it: never a number in full, **a number typed into its name, its reason, its next step or the note of its follow-up masked** (B9-07). */
export interface HeldParcelView {
  readonly order_id: string;
  readonly order_code: string;
  readonly hub_id: string;
  readonly recipient_name: string;
  readonly category: HeldCategory;
  readonly confirmation_state: string;
  readonly fulfilment_state: string;
  readonly held_since: string | null;
  readonly age_days: number | null;
  readonly failed_days: number;
  readonly contact_owner: ActorType | null;
  readonly committed_date: string | null;
  readonly last_reason: string | null;
  readonly follow_up: {
    readonly purpose: (typeof FOLLOW_UP_PURPOSES)[number];
    readonly follow_up_date: string | null;
    readonly note: string;
  } | null;
  readonly extension_expires_on: string | null;
  readonly extension_date_limit: string | null;
  readonly review_on: string | null;
  /** The server's decision on the one extension for this reader (never worked out from the dates above). */
  readonly extension_offer: ExtensionOfferView;
  readonly issue: (typeof HELD_ISSUES)[number] | null;
  readonly senior_review: { readonly reason_code: ReviewReason; readonly opened_at: string } | null;
  readonly next_step: string;
  readonly custody: (typeof HELD_CUSTODY)[number];
  readonly instruction: {
    readonly source: (typeof INSTRUCTION_SOURCES)[number];
    readonly type: string;
    readonly recorded_at: string;
  } | null;
}

export function parseHeldParcel(body: unknown): HeldParcelView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  const code = lineOf(body.order_code);
  const hub = uuidOf(body.hub_id);
  const name = listLine(body.recipient_name);
  const since = nullableInstant(body.held_since);
  const committed = nullableDay(body.committed_date);
  const reason = nullableListLine(body.last_reason);
  const expires = nullableDay(body.extension_expires_on);
  const limit = nullableDay(body.extension_date_limit);
  const review = nullableDay(body.review_on);
  const offer = parseExtensionOffer(body.extension_offer);
  const next = listLine(body.next_step);
  const age = body.age_days === null || body.age_days === undefined ? null : count(body.age_days);
  const failed = count(body.failed_days);
  const owner = body.contact_owner ?? null;
  const issue = body.issue ?? null;
  if (
    order_id === undefined ||
    code === undefined ||
    hub === undefined ||
    name === undefined ||
    !isOneOf(HELD_CATEGORIES, body.category) ||
    lineOf(body.confirmation_state) === undefined ||
    lineOf(body.fulfilment_state) === undefined ||
    since === undefined ||
    committed === undefined ||
    reason === undefined ||
    expires === undefined ||
    limit === undefined ||
    review === undefined ||
    offer === undefined ||
    next === undefined ||
    age === undefined ||
    failed === undefined ||
    !(owner === null || isOneOf(ACTOR_TYPES, owner)) ||
    !(issue === null || isOneOf(HELD_ISSUES, issue)) ||
    !isOneOf(HELD_CUSTODY, body.custody)
  ) {
    return undefined;
  }
  let follow_up: HeldParcelView['follow_up'] = null;
  if (body.follow_up !== null && body.follow_up !== undefined) {
    const raw = body.follow_up;
    if (!isRecord(raw)) return undefined;
    const day = nullableDay(raw.follow_up_date);
    const note =
      typeof raw.note === 'string' && raw.note.length <= MAX_NOTE
        ? maskPhoneNumbers(raw.note)
        : undefined;
    if (!isOneOf(FOLLOW_UP_PURPOSES, raw.purpose) || day === undefined || note === undefined)
      return undefined;
    follow_up = { purpose: raw.purpose, follow_up_date: day, note };
  }
  let senior_review: HeldParcelView['senior_review'] = null;
  if (body.senior_review !== null && body.senior_review !== undefined) {
    const raw = body.senior_review;
    if (!isRecord(raw)) return undefined;
    const opened = instantOf(raw.opened_at);
    if (!isOneOf(REVIEW_REASONS, raw.reason_code) || opened === undefined) return undefined;
    senior_review = { reason_code: raw.reason_code, opened_at: opened };
  }
  let instruction: HeldParcelView['instruction'] = null;
  if (body.instruction !== null && body.instruction !== undefined) {
    const raw = body.instruction;
    if (!isRecord(raw)) return undefined;
    const recorded = instantOf(raw.recorded_at);
    const type = listLine(raw.type);
    if (!isOneOf(INSTRUCTION_SOURCES, raw.source) || type === undefined || recorded === undefined)
      return undefined;
    instruction = { source: raw.source, type, recorded_at: recorded };
  }
  return {
    order_id,
    order_code: code,
    hub_id: hub,
    recipient_name: name,
    category: body.category,
    confirmation_state: body.confirmation_state as string,
    fulfilment_state: body.fulfilment_state as string,
    held_since: since,
    age_days: age,
    failed_days: failed,
    contact_owner: owner,
    committed_date: committed,
    last_reason: reason,
    follow_up,
    extension_expires_on: expires,
    extension_date_limit: limit,
    review_on: review,
    extension_offer: offer,
    issue: issue,
    senior_review,
    next_step: next,
    custody: body.custody,
    instruction,
  };
}

export interface HeldPageView {
  readonly items: readonly HeldParcelView[];
  readonly next_page_token: string | null;
}

export function parseHeldPage(body: unknown): HeldPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const items: HeldParcelView[] = [];
  for (const entry of body.items as unknown[]) {
    const item = parseHeldParcel(entry);
    if (item === undefined) return undefined;
    items.push(item);
  }
  const token =
    body.next_page_token === null || body.next_page_token === undefined
      ? null
      : lineOf(body.next_page_token);
  return token === undefined ? undefined : { items, next_page_token: token };
}

/** An additional contact of a parcel (a designated receiver, a helper, an alternative line). Its number belongs to the authorised record. */
export interface OrderContactView {
  readonly id: string;
  readonly purpose: (typeof CONTACT_PURPOSES)[number];
  readonly name: string | null;
  readonly phone: string;
  readonly source: (typeof CONTACT_SOURCES)[number];
  readonly recorded_at: string;
  readonly state: 'ACTIVE' | 'ENDED';
  readonly reconfirmed_for_date: boolean;
}

export function parseContact(body: unknown): OrderContactView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const name = nullableLine(body.name);
  const phone = lineOf(body.phone);
  const recorded = instantOf(body.recorded_at);
  if (
    id === undefined ||
    name === undefined ||
    phone === undefined ||
    recorded === undefined ||
    !isOneOf(CONTACT_PURPOSES, body.purpose) ||
    !isOneOf(CONTACT_SOURCES, body.source) ||
    !(body.state === 'ACTIVE' || body.state === 'ENDED') ||
    typeof body.reconfirmed_for_date !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id,
    purpose: body.purpose,
    name,
    phone,
    source: body.source,
    recorded_at: recorded,
    state: body.state,
    reconfirmed_for_date: body.reconfirmed_for_date,
  };
}

export interface ContactListView {
  readonly items: readonly OrderContactView[];
  readonly delivery_date: string;
}

export function parseContactList(body: unknown): ContactListView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const date = calendarDateOf(body.delivery_date);
  if (date === undefined) return undefined;
  const items: OrderContactView[] = [];
  for (const entry of body.items as unknown[]) {
    const contact = parseContact(entry);
    if (contact === undefined) return undefined;
    items.push(contact);
  }
  return { items, delivery_date: date };
}

/** What happened to one notice on one channel, and what the officer does next: the sender's side of a held parcel (R2, and R6 inside it). */
export interface NoticeView {
  readonly id: string;
  readonly kind: string;
  readonly channels: readonly ('PORTAL' | 'SMS')[];
  readonly service_date: string | null;
  readonly decided_at: string;
  readonly current: boolean;
  readonly deliveries: readonly {
    readonly channel: 'PORTAL' | 'SMS';
    readonly outcome: (typeof DELIVERY_OUTCOMES)[number];
    readonly suppression_reason: string | null;
  }[];
  readonly portal_access: (typeof PORTAL_ACCESS)[number];
  readonly next_action: (typeof NOTICE_NEXT_ACTIONS)[number];
  readonly title: string;
}

export interface SenderInstructionView {
  readonly id: string;
  readonly source: (typeof INSTRUCTION_SOURCES)[number];
  readonly kind: (typeof INSTRUCTION_KINDS)[number];
  readonly recorded_at: string;
  readonly applied_at: string | null;
  readonly from_name: string | null;
  /** The number the sender gave, **for the one step that applies it** (the authorised read of the sender's exception); a list never draws it. */
  readonly contact_number: string | null;
  readonly contact_name: string | null;
}

export interface ContactExceptionView {
  readonly order_id: string;
  readonly hold: {
    readonly category: HeldCategory;
    readonly held_since: string | null;
    readonly issue: (typeof HELD_ISSUES)[number] | null;
    readonly review_on: string | null;
    readonly extension_expires_on: string | null;
    readonly extension_date_limit: string | null;
    readonly next_step: string | null;
  } | null;
  readonly instructions: readonly SenderInstructionView[];
  readonly notices: readonly NoticeView[];
}

export function parseContactException(body: unknown): ContactExceptionView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  if (order_id === undefined || !Array.isArray(body.instructions) || !Array.isArray(body.notices))
    return undefined;
  let hold: ContactExceptionView['hold'] = null;
  if (body.hold !== null && body.hold !== undefined) {
    const raw = body.hold;
    if (!isRecord(raw)) return undefined;
    const since = nullableInstant(raw.held_since);
    const review = nullableDay(raw.review_on);
    const expires = nullableDay(raw.extension_expires_on);
    const limit = nullableDay(raw.extension_date_limit);
    const next = nullableLine(raw.next_step);
    const issue = raw.issue ?? null;
    if (
      !isOneOf(HELD_CATEGORIES, raw.category) ||
      since === undefined ||
      review === undefined ||
      expires === undefined ||
      limit === undefined ||
      next === undefined ||
      !(issue === null || isOneOf(HELD_ISSUES, issue))
    ) {
      return undefined;
    }
    hold = {
      category: raw.category,
      held_since: since,
      issue: issue,
      review_on: review,
      extension_expires_on: expires,
      extension_date_limit: limit,
      next_step: next,
    };
  }
  const instructions: SenderInstructionView[] = [];
  for (const entry of body.instructions as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.id);
    const recorded = instantOf(entry.recorded_at);
    const applied = nullableInstant(entry.applied_at);
    const from = nullableLine(entry.from_name);
    const number = nullableLine(entry.contact_number);
    const person = nullableLine(entry.contact_name);
    if (
      id === undefined ||
      recorded === undefined ||
      applied === undefined ||
      from === undefined ||
      number === undefined ||
      person === undefined ||
      !isOneOf(INSTRUCTION_SOURCES, entry.source) ||
      !isOneOf(INSTRUCTION_KINDS, entry.kind)
    ) {
      return undefined;
    }
    instructions.push({
      id,
      source: entry.source,
      kind: entry.kind,
      recorded_at: recorded,
      applied_at: applied,
      from_name: from,
      contact_number: number,
      contact_name: person,
    });
  }
  const notices: NoticeView[] = [];
  for (const entry of body.notices as unknown[]) {
    if (
      !isRecord(entry) ||
      !Array.isArray(entry.channels) ||
      !Array.isArray(entry.deliveries ?? [])
    )
      return undefined;
    const id = uuidOf(entry.id);
    const kind = lineOf(entry.kind);
    const day = nullableDay(entry.service_date);
    const decided = instantOf(entry.decided_at);
    const title = isRecord(entry.entry) ? lineOf(entry.entry.title) : undefined;
    const channels = entry.channels as unknown[];
    if (
      id === undefined ||
      kind === undefined ||
      day === undefined ||
      decided === undefined ||
      title === undefined ||
      typeof entry.current !== 'boolean' ||
      !channels.every(
        (channel): channel is 'PORTAL' | 'SMS' => channel === 'PORTAL' || channel === 'SMS',
      ) ||
      !isOneOf(PORTAL_ACCESS, entry.portal_access) ||
      !isOneOf(NOTICE_NEXT_ACTIONS, entry.next_action)
    ) {
      return undefined;
    }
    const deliveries: NoticeView['deliveries'][number][] = [];
    for (const raw of (entry.deliveries ?? []) as unknown[]) {
      if (!isRecord(raw)) return undefined;
      const reason = nullableLine(raw.suppression_reason);
      if (
        reason === undefined ||
        !(raw.channel === 'PORTAL' || raw.channel === 'SMS') ||
        !isOneOf(DELIVERY_OUTCOMES, raw.outcome)
      )
        return undefined;
      deliveries.push({ channel: raw.channel, outcome: raw.outcome, suppression_reason: reason });
    }
    notices.push({
      id,
      kind,
      channels,
      service_date: day,
      decided_at: decided,
      current: entry.current,
      deliveries,
      portal_access: entry.portal_access,
      next_action: entry.next_action,
      title,
    });
  }
  return { order_id, hold, instructions, notices };
}

/** What is judged of the order beside its version, for the one act that needs it (applying a corrected number): its identity and the version the correction takes. */
export interface OrderVersionView {
  readonly id: string;
  readonly code: string;
  readonly recipient_name: string | null;
}

export function parseOrderVersion(body: unknown): OrderVersionView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const code = lineOf(body.code);
  const recipient = isRecord(body.recipient) ? nullableLine(body.recipient.name) : null;
  return id === undefined || code === undefined || recipient === undefined
    ? undefined
    : { id, code, recipient_name: recipient };
}

/** A run of the day as the queue's run filter names it: its code and where it stands. The list of runs is the planning screens' read; this keeps the four facts a filter needs and nothing else. */
export interface RunOptionView {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly assigned: boolean;
}

export function parseRunOptions(body: unknown): readonly RunOptionView[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const options: RunOptionView[] = [];
  for (const entry of body.items as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.id);
    const code = lineOf(entry.code);
    const state = lineOf(entry.state);
    const rider =
      entry.assigned_rider_id === undefined || entry.assigned_rider_id === null
        ? null
        : uuidOf(entry.assigned_rider_id);
    if (id === undefined || code === undefined || state === undefined || rider === undefined)
      return undefined;
    options.push({ id, code, state, assigned: rider !== null });
  }
  return options;
}
