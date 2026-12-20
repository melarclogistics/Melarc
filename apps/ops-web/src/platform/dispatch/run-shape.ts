import { calendarDateOf } from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, lineOf, uuidOf } from '../staff/staff-shape';
import { maskPhoneNumbers } from './mask-numbers';

/**
 * What the run's page (SLICE-002, E3 R12 and E4 R13) believes of an answer, judged field by field before anything is drawn, as the pickup, manifest and confirmation screens' are. The types are the
 * contract's, narrowed to the fields a screen reads; a field the contract adds and this does not read goes nowhere, and an answer that is not the API's is refused whole.
 * `test/dispatch-run-contract.test.ts` holds every enumeration below to the contract.
 *
 * **What a stop does not carry here.** A staff read of a run carries each parcel's card and the original details in **either form the contract allows** (5.193.0): the full ones, with the recipient's
 * number, or the masked ones (the card with the number as a hint and none in full, the original with no number at all). This page is not the authorised record of a call (that is R2's), so **the judge
 * has no place for a number or for its hint**, and a masked stop is read as a full one is: a stop keeps the name, the place and the amounts, and `differences` says that the number differs without
 * drawing either. No answer is told here of what the server did not say: the counts, the possible collection and the rider's pickups are the server's and are never worked out by the page.
 *
 * **A number typed into the free text of a parcel is masked here, once** (B9-07): the name, the address, the landmark and the notes of a card, a stop and the original, and the words of the load (a reason
 * a parcel was carried for, the note that ended an approval, who recorded a receipt, a report and its closing) pass `maskPhoneNumbers`, the API's own rule, so that no display built on the judge (a list, the
 * page, a dialog, the label of a control) can draw one. A code, a price, a date and the `differences` the server computed are not free text and are kept as given.
 *
 * **What blocks an approval is known only when the answer says it** (B9-03): `blockers` is `null` for an answer that did not carry the review (the answers of the acts that edit the run), and `[]` only when
 * the answer carried it and nothing blocks.
 */

const MAX_STOPS = 200;
const MAX_ROWS = 200;
const MAX_NOTE = 2000;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const nullableInstant = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : instantOf(value);
const nullableLine = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : lineOf(value);
const nullableUuid = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : uuidOf(value);
const noteOf = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && value.length <= MAX_NOTE ? value : undefined;
};
/** A line of free text, **with a number typed into it masked** (`maskPhoneNumbers`): what a name, an address or a landmark of a parcel is read as. */
const maskedLine = (value: unknown): string | undefined => {
  const line = lineOf(value);
  return line === undefined ? undefined : maskPhoneNumbers(line);
};
const maskedNullableLine = (value: unknown): string | null | undefined => {
  const line = nullableLine(value);
  return typeof line === 'string' ? maskPhoneNumbers(line) : line;
};
/** A note of free text, **with a number typed into it masked**. */
const maskedNote = (value: unknown): string | null | undefined => {
  const note = noteOf(value);
  return typeof note === 'string' ? maskPhoneNumbers(note) : note;
};
const uuidList = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const ids = (value as unknown[]).map(uuidOf);
  return ids.every((id): id is string => id !== undefined) ? ids : undefined;
};

/* ----------------------------------------------------------------------------------------------- readiness */

export const READINESS_STATUSES = ['CHECKED_IN', 'NOT_AVAILABLE'] as const;
export const READINESS_FAILURES = [
  'rider_not_active',
  'not_checked_in',
  'no_device',
  'no_motorcycle',
  'motorcycle_reported',
  'motorcycle_not_checked',
] as const;
export type ReadinessFailure = (typeof READINESS_FAILURES)[number];
export const READINESS_ACTORS = ['RIDER', 'STAFF'] as const;

/** One rider's readiness for a day: the check-in, the bike held and **every failure the release would refuse for**. */
export interface RiderReadinessView {
  readonly rider_id: string;
  readonly responsible_hub_id: string;
  readonly service_date: string;
  readonly status: (typeof READINESS_STATUSES)[number] | null;
  readonly motorcycle: {
    readonly registration: string;
    readonly serviceable: boolean | null;
    readonly blocked: boolean;
  } | null;
  readonly ready: boolean;
  readonly failures: readonly ReadinessFailure[];
  readonly recorded_at: string | null;
  readonly recorded_by_actor_type: (typeof READINESS_ACTORS)[number] | null;
}

/** A motorcycle report that is still open, with **the `ETag` its clearance takes** (`clearMotorcycleForService`). */
export interface OpenMotorcycleReportView {
  readonly id: string;
  readonly registration: string;
  readonly responsible_hub_id: string;
  readonly reference: string;
  readonly description: string;
  readonly reported_by_actor_type: (typeof READINESS_ACTORS)[number];
  readonly reported_at: string;
  readonly cleared_at: string | null;
  readonly clear_reason: string | null;
  readonly etag: string;
}

export interface RiderReadinessPageView {
  readonly items: readonly RiderReadinessView[];
  readonly next_page_token: string | null;
  readonly open_reports: readonly OpenMotorcycleReportView[];
}

export function parseRiderReadiness(body: unknown): RiderReadinessView | undefined {
  if (!isRecord(body)) return undefined;
  const rider_id = uuidOf(body.rider_id);
  const hub = uuidOf(body.responsible_hub_id);
  const day = calendarDateOf(body.service_date);
  const recorded = nullableInstant(body.recorded_at);
  const by = body.recorded_by_actor_type ?? null;
  const status = body.status ?? null;
  const failures = body.failures;
  if (
    rider_id === undefined ||
    hub === undefined ||
    day === undefined ||
    recorded === undefined ||
    typeof body.ready !== 'boolean' ||
    !(status === null || isOneOf(READINESS_STATUSES, status)) ||
    !(by === null || isOneOf(READINESS_ACTORS, by)) ||
    !Array.isArray(failures) ||
    !(failures as unknown[]).every((failure) => isOneOf(READINESS_FAILURES, failure))
  ) {
    return undefined;
  }
  let motorcycle: RiderReadinessView['motorcycle'] = null;
  if (body.motorcycle !== null && body.motorcycle !== undefined) {
    const bike = body.motorcycle;
    if (!isRecord(bike)) return undefined;
    const registration = lineOf(bike.registration);
    const serviceable = bike.serviceable ?? null;
    if (
      registration === undefined ||
      typeof bike.blocked !== 'boolean' ||
      !(serviceable === null || typeof serviceable === 'boolean')
    ) {
      return undefined;
    }
    motorcycle = { registration, serviceable, blocked: bike.blocked };
  }
  return {
    rider_id,
    responsible_hub_id: hub,
    service_date: day,
    status: status,
    motorcycle,
    ready: body.ready,
    failures: failures as ReadinessFailure[],
    recorded_at: recorded,
    recorded_by_actor_type: by,
  };
}

type ReportFields = Omit<OpenMotorcycleReportView, 'etag'>;

/** A motorcycle report's own fields: what `reportMotorcycleIssue` and `clearMotorcycleForService` answer (the version is their header), and what the list carries beside its `etag`. */
export function parseReportFields(body: unknown): ReportFields | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const registration = lineOf(body.registration);
  const hub = uuidOf(body.responsible_hub_id);
  const reference = lineOf(body.reference);
  const description = noteOf(body.description);
  const reported = instantOf(body.reported_at);
  const cleared = nullableInstant(body.cleared_at);
  const reason = noteOf(body.clear_reason);
  if (
    id === undefined ||
    registration === undefined ||
    hub === undefined ||
    reference === undefined ||
    description === undefined ||
    description === null ||
    reported === undefined ||
    cleared === undefined ||
    reason === undefined ||
    !isOneOf(READINESS_ACTORS, body.reported_by_actor_type)
  ) {
    return undefined;
  }
  return {
    id,
    registration,
    responsible_hub_id: hub,
    reference,
    description,
    reported_by_actor_type: body.reported_by_actor_type,
    reported_at: reported,
    cleared_at: cleared,
    clear_reason: reason,
  };
}

/** An open report of the list, with the `etag` its clearance takes. */
export function parseOpenReport(body: unknown): OpenMotorcycleReportView | undefined {
  const fields = parseReportFields(body);
  const etag =
    isRecord(body) && typeof body.etag === 'string' && body.etag !== '' && body.etag.length <= 300
      ? body.etag
      : undefined;
  return fields === undefined || etag === undefined ? undefined : { ...fields, etag };
}

/** `listRiderReadiness`: each rider of the hubs with its verdict for the day, and the open motorcycle reports of those hubs. */
export function parseRiderReadinessPage(body: unknown): RiderReadinessPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const items: RiderReadinessView[] = [];
  for (const entry of body.items as unknown[]) {
    const item = parseRiderReadiness(entry);
    if (item === undefined) return undefined;
    items.push(item);
  }
  const reports: OpenMotorcycleReportView[] = [];
  const raw = body.open_reports ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_ROWS) return undefined;
  for (const entry of raw as unknown[]) {
    const report = parseOpenReport(entry);
    if (report === undefined) return undefined;
    reports.push(report);
  }
  const token =
    body.next_page_token === null || body.next_page_token === undefined
      ? null
      : lineOf(body.next_page_token);
  if (token === undefined) return undefined;
  return { items, next_page_token: token, open_reports: reports };
}

/* ---------------------------------------------------------------------------------------------- the run */

export const RUN_STATES = ['DRAFT', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export type RunState = (typeof RUN_STATES)[number];
export const STOP_STATES = [
  'PENDING',
  'ARRIVED',
  'AWAITING_RECIPIENT',
  'DELIVERED',
  'FAILED',
  'SKIPPED',
  'HANDED_OVER',
] as const;
export type RunStopState = (typeof STOP_STATES)[number];
export const CALL_STATES = [
  'AWAITING_ATTEMPT',
  'ATTEMPTED_NO_ANSWER',
  'CONFIRMED',
  'DETAILS_CORRECTION_REQUIRED',
  'REFUSED',
  'ESCALATED',
  'MAX_ATTEMPTS_REACHED',
] as const;
export const PAYERS = ['SENDER', 'RECIPIENT', 'SPLIT'] as const;
export const PAYMENT_STATES = ['NOTHING_DUE', 'DUE_AT_DOOR'] as const;
export const SIZE_CLASSES = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export const HANDLING_FLAGS = ['HIGH_VALUE', 'SERIALIZED_GOODS'] as const;
export const CARD_DIFFERENCES = ['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION'] as const;
export type CardDifference = (typeof CARD_DIFFERENCES)[number];
export const APPROVAL_STATES = ['APPROVED', 'SUPERSEDED', 'WITHDRAWN', 'RECEIVED'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export const APPROVAL_END_CAUSES = [
  'OFFICER',
  'REPLACED',
  'STOPS_CHANGED',
  'RIDER_CHANGED',
  'RUN_CHANGED',
  'RIDER_NOT_READY',
  'CONTACT_CHANGED',
  'CALL_RECORDED',
  'CONFIRMATION_CHANGED',
  'CHANGE_REQUESTED',
  'ORDER_CHANGED',
  'PARCEL_HELD',
  'VENDOR_HELD',
  'INTAKE_REOPENED',
  'RECEIVED',
  'DAY_ENDED',
  'FACTS_CHANGED',
  'LOAD_DISCREPANCY',
] as const;
export type ApprovalEndCause = (typeof APPROVAL_END_CAUSES)[number];
export const CLEARANCES = ['RIDER_CONFIRMED', 'CARRIED'] as const;
export const CARRY_PATHS = ['NOBODY_REACHED', 'REACHED_BY_OPS', 'THIRD_PARTY_ANSWERED'] as const;
export type CarryPath = (typeof CARRY_PATHS)[number];
export const BLOCKER_CODES = [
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
export const RECEIPT_STATES = ['ACTIVE', 'RECALLED'] as const;
export const RECEIPT_METHODS = ['RIDER', 'OPS_ASSISTED'] as const;
export const RECEIPT_RECORDERS = ['RIDER', 'STAFF'] as const;
export const CONFIRMATION_METHODS = ['IN_PERSON', 'PHONE_CALL'] as const;
export const ASSISTED_REASONS = ['CONNECTIVITY_LOSS', 'TEMPORARY_TECHNICAL_PROBLEM'] as const;
export const EXPECTATION_STATES = [
  'EXPECTED',
  'COLLECTED_BY_RIDER',
  'HANDED_TO_HUB',
  'RECONCILED',
  'EXCEPTION_OPEN',
  'RESOLVED',
] as const;
export const DISCREPANCY_KINDS = ['MISSING', 'UNEXPECTED', 'DAMAGED', 'OTHER'] as const;
export type DiscrepancyKind = (typeof DISCREPANCY_KINDS)[number];
export const DISCREPANCY_STATES = ['OPEN', 'RESOLVED'] as const;
export const DISCREPANCY_RESOLUTIONS = [
  'REMOVED_AND_HELD',
  'ISOLATED_FOR_SENIOR',
  'IDENTIFIED_RETURNED',
  'IDENTIFIED_TO_ADD',
  'RETURN_VERIFIED',
  'ADDED',
  'NOTED',
  'VERIFIED',
  'RECALLED',
] as const;
export const DISCREPANCY_PENDING = ['RETURN', 'ADD'] as const;
export const RECALL_STATES = ['OPEN', 'COMPLETED'] as const;
export const RECALL_OUTCOMES = ['PENDING', 'VERIFIED', 'HELD'] as const;
export type RecallOutcome = (typeof RECALL_OUTCOMES)[number];

/** A parcel's place as a run's page draws it, from either form of the card (the full one or the masked one): the name, the place and the amounts, **never a number or its hint**. */
export interface RunCardView {
  readonly order_code: string;
  readonly sender_name: string | null;
  readonly recipient_name: string;
  readonly address: string;
  readonly landmark: string | null;
  readonly refined_location_note: string | null;
  readonly zone_name: string;
  readonly committed_date: string;
  readonly payer: (typeof PAYERS)[number];
  readonly amount_due_minor: number;
  readonly payment_state: (typeof PAYMENT_STATES)[number];
  readonly size_class: (typeof SIZE_CLASSES)[number];
  readonly handling_flags: readonly (typeof HANDLING_FLAGS)[number][];
}

/** What was written on the parcel, beside the card, from either form of the original (the full one, or the masked one that has no number): the name and the place only. The number is the authorised record's. */
export interface RunOriginalView {
  readonly recipient_name: string;
  readonly address: string;
  readonly landmark: string | null;
}

export interface RunStopView {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: RunStopState;
  readonly refined_location_note: string | null;
  readonly visit_key: string | null;
  readonly new_since_release: boolean;
  readonly confirmation_state: (typeof CALL_STATES)[number] | null;
  readonly skip_reason_code: string | null;
  readonly card: RunCardView | null;
  readonly original: RunOriginalView | null;
  readonly differences: readonly CardDifference[];
  readonly recipient_parcel_count: number | null;
}

function parseCardBody(
  body: unknown,
  order_id: string | undefined,
): RunCardView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body)) return undefined;
  const code = lineOf(body.order_code);
  const sender = maskedNullableLine(body.sender_name);
  const recipient = maskedLine(body.recipient_name);
  const refined = maskedNote(body.refined_location_note);
  const zone = lineOf(body.zone_name);
  const committed = calendarDateOf(body.committed_date);
  const place = isRecord(body.destination) ? maskedLine(body.destination.address) : undefined;
  const landmark = isRecord(body.destination)
    ? maskedNullableLine(body.destination.landmark)
    : undefined;
  const flags = body.handling_flags ?? [];
  if (
    code === undefined ||
    sender === undefined ||
    recipient === undefined ||
    refined === undefined ||
    zone === undefined ||
    committed === undefined ||
    place === undefined ||
    landmark === undefined ||
    !isOneOf(PAYERS, body.payer) ||
    !isCount(body.amount_due_minor) ||
    !isOneOf(PAYMENT_STATES, body.payment_state) ||
    !isOneOf(SIZE_CLASSES, body.size_class) ||
    !Array.isArray(flags) ||
    !(flags as unknown[]).every((flag) => isOneOf(HANDLING_FLAGS, flag)) ||
    (order_id !== undefined && uuidOf(body.order_id) !== order_id)
  ) {
    return undefined;
  }
  return {
    order_code: code,
    sender_name: sender,
    recipient_name: recipient,
    address: place,
    landmark,
    refined_location_note: refined,
    zone_name: zone,
    committed_date: committed,
    payer: body.payer,
    amount_due_minor: body.amount_due_minor,
    payment_state: body.payment_state,
    size_class: body.size_class,
    handling_flags: flags as (typeof HANDLING_FLAGS)[number][],
  };
}

export function parseRunStop(body: unknown): RunStopView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const order_id = uuidOf(body.order_id);
  const visit = nullableUuid(body.visit_key);
  const refined = maskedNote(body.refined_location_note);
  const skip = nullableLine(body.skip_reason_code);
  const confirmation = body.confirmation_state ?? null;
  // A staff read carries the card, in either form; a stop with none (a rider's unreleased draft) carries `planning`, the card without a number: each is a place and amounts.
  const card = parseCardBody(body.card ?? body.planning, order_id);
  const differences = body.differences ?? [];
  if (
    id === undefined ||
    order_id === undefined ||
    visit === undefined ||
    refined === undefined ||
    skip === undefined ||
    card === undefined ||
    !isCount(body.sequence) ||
    !isOneOf(STOP_STATES, body.state) ||
    !(confirmation === null || isOneOf(CALL_STATES, confirmation)) ||
    !Array.isArray(differences) ||
    !(differences as unknown[]).every((difference) => isOneOf(CARD_DIFFERENCES, difference))
  ) {
    return undefined;
  }
  let original: RunOriginalView | null = null;
  if (body.original !== undefined && body.original !== null) {
    const raw = body.original;
    if (!isRecord(raw)) return undefined;
    const name = maskedLine(raw.recipient_name);
    const place = isRecord(raw.destination) ? maskedLine(raw.destination.address) : undefined;
    const landmark = isRecord(raw.destination)
      ? maskedNullableLine(raw.destination.landmark)
      : undefined;
    if (name === undefined || place === undefined || landmark === undefined) return undefined;
    original = { recipient_name: name, address: place, landmark };
  }
  const parcels = body.recipient_parcel_count;
  if (!(parcels === undefined || parcels === null || isCount(parcels))) return undefined;
  return {
    id,
    order_id,
    sequence: body.sequence,
    state: body.state,
    refined_location_note: refined,
    visit_key: visit,
    new_since_release: body.new_since_release === true,
    confirmation_state: confirmation,
    skip_reason_code: skip,
    card,
    original,
    differences: differences as CardDifference[],
    recipient_parcel_count: parcels ?? null,
  };
}

/** One approved parcel: what was judged and how it was cleared (confirmed by the rider, or carried by Ops with a reason). */
export interface ApprovedParcelView {
  readonly order_id: string;
  readonly stop_id: string;
  readonly clearance: (typeof CLEARANCES)[number];
  readonly committed_date: string;
  readonly amount_due_minor: number;
  readonly kept_reason: string | null;
  readonly kept_paths: readonly CarryPath[];
  readonly evidence_attempt_ids: readonly string[];
}

export interface ApprovalSummaryView {
  readonly id: string;
  readonly state: ApprovalState;
  readonly approved_at: string;
  readonly approved_by: string;
  readonly ended_at: string | null;
  readonly ended_cause: ApprovalEndCause | null;
}

export interface ApprovalView extends ApprovalSummaryView {
  readonly expired: boolean;
  readonly rider_id: string;
  readonly replaces: string | null;
  readonly end_note: string | null;
  readonly parcels: readonly ApprovedParcelView[];
}

function parseApprovalSummary(body: unknown): ApprovalSummaryView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const by = uuidOf(body.approved_by);
  const at = instantOf(body.approved_at);
  const ended = nullableInstant(body.ended_at);
  const cause = body.ended_cause ?? null;
  if (
    id === undefined ||
    by === undefined ||
    at === undefined ||
    ended === undefined ||
    !isOneOf(APPROVAL_STATES, body.state) ||
    !(cause === null || isOneOf(APPROVAL_END_CAUSES, cause))
  ) {
    return undefined;
  }
  return {
    id,
    state: body.state,
    approved_at: at,
    approved_by: by,
    ended_at: ended,
    ended_cause: cause,
  };
}

function parseApproval(body: unknown): ApprovalView | null | undefined {
  if (body === undefined || body === null) return null;
  const summary = parseApprovalSummary(body);
  if (summary === undefined || !isRecord(body) || !Array.isArray(body.parcels)) return undefined;
  const rider = uuidOf(body.rider_id);
  const replaces = nullableUuid(body.replaces);
  const note = maskedNote(body.end_note);
  if (
    rider === undefined ||
    replaces === undefined ||
    note === undefined ||
    typeof body.expired !== 'boolean'
  ) {
    return undefined;
  }
  const parcels: ApprovedParcelView[] = [];
  for (const entry of body.parcels as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const order_id = uuidOf(entry.order_id);
    const stop_id = uuidOf(entry.stop_id);
    const day = calendarDateOf(entry.committed_date);
    const reason = maskedNote(entry.kept_reason);
    const evidence = uuidList(entry.evidence_attempt_ids ?? []);
    const paths = entry.kept_paths ?? [];
    if (
      order_id === undefined ||
      stop_id === undefined ||
      day === undefined ||
      reason === undefined ||
      evidence === undefined ||
      !isOneOf(CLEARANCES, entry.clearance) ||
      !isCount(entry.amount_due_minor) ||
      !Array.isArray(paths) ||
      !(paths as unknown[]).every((path) => isOneOf(CARRY_PATHS, path))
    ) {
      return undefined;
    }
    parcels.push({
      order_id,
      stop_id,
      clearance: entry.clearance,
      committed_date: day,
      amount_due_minor: entry.amount_due_minor,
      kept_reason: reason,
      kept_paths: paths as CarryPath[],
      evidence_attempt_ids: evidence,
    });
  }
  return {
    ...summary,
    expired: body.expired,
    rider_id: rider,
    replaces,
    end_note: note,
    parcels,
  };
}

/** What blocks the approval now, with **the carry on offer** where the facts meet a path and the action left open. */
export interface BlockerView {
  readonly code: (typeof BLOCKER_CODES)[number];
  readonly rule: string;
  readonly stop_id: string | null;
  readonly order_id: string | null;
  readonly carry_paths: readonly CarryPath[];
  readonly next_action: NextAction;
}

function parseBlocker(body: unknown): BlockerView | undefined {
  if (!isRecord(body)) return undefined;
  const rule = lineOf(body.rule);
  const stop = nullableUuid(body.stop_id);
  const order = nullableUuid(body.order_id);
  const paths = body.carry_paths ?? [];
  if (
    rule === undefined ||
    stop === undefined ||
    order === undefined ||
    !isOneOf(BLOCKER_CODES, body.code) ||
    !isOneOf(NEXT_ACTIONS, body.next_action) ||
    !Array.isArray(paths) ||
    !(paths as unknown[]).every((path) => isOneOf(CARRY_PATHS, path))
  ) {
    return undefined;
  }
  return {
    code: body.code,
    rule,
    stop_id: stop,
    order_id: order,
    carry_paths: paths as CarryPath[],
    next_action: body.next_action,
  };
}

/** What a receipt expects of a parcel's cash: **a record of what the server expects, never cash taken** and never created here. */
export interface ExpectationView {
  readonly order_id: string;
  readonly expected_minor: number;
  readonly conditional: boolean;
  readonly state: (typeof EXPECTATION_STATES)[number];
}

export interface ReceiptSummaryView {
  readonly id: string;
  readonly approval_id: string;
  readonly state: (typeof RECEIPT_STATES)[number];
  readonly method: (typeof RECEIPT_METHODS)[number];
  readonly recorded_by_type: (typeof RECEIPT_RECORDERS)[number];
  /** Who recorded it, **as the read names them** (an authorised display name): never made up, and the recorder is not the caller. */
  readonly recorded_by_display: string | null;
  readonly confirmation_method: (typeof CONFIRMATION_METHODS)[number] | null;
  readonly assisted_reason: (typeof ASSISTED_REASONS)[number] | null;
  readonly received_at: string;
  readonly parcel_count: number;
  readonly recalled_at: string | null;
}

export interface ReceiptView extends ReceiptSummaryView {
  readonly expectations: readonly ExpectationView[];
}

function parseReceiptSummary(body: unknown): ReceiptSummaryView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const approval = uuidOf(body.approval_id);
  const display = maskedNullableLine(body.recorded_by_display);
  const received = instantOf(body.received_at);
  const recalled = nullableInstant(body.recalled_at);
  const confirmation = body.confirmation_method ?? null;
  const reason = body.assisted_reason ?? null;
  if (
    id === undefined ||
    approval === undefined ||
    display === undefined ||
    received === undefined ||
    recalled === undefined ||
    !isOneOf(RECEIPT_STATES, body.state) ||
    !isOneOf(RECEIPT_METHODS, body.method) ||
    !isOneOf(RECEIPT_RECORDERS, body.recorded_by_type) ||
    !(confirmation === null || isOneOf(CONFIRMATION_METHODS, confirmation)) ||
    !(reason === null || isOneOf(ASSISTED_REASONS, reason)) ||
    !isCount(body.parcel_count)
  ) {
    return undefined;
  }
  return {
    id,
    approval_id: approval,
    state: body.state,
    method: body.method,
    recorded_by_type: body.recorded_by_type,
    recorded_by_display: display,
    confirmation_method: confirmation,
    assisted_reason: reason,
    received_at: received,
    parcel_count: body.parcel_count,
    recalled_at: recalled,
  };
}

function parseReceipt(body: unknown): ReceiptView | null | undefined {
  if (body === undefined || body === null) return null;
  const summary = parseReceiptSummary(body);
  if (summary === undefined || !isRecord(body)) return undefined;
  const raw = body.expectations ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_STOPS) return undefined;
  const expectations: ExpectationView[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const order_id = uuidOf(entry.order_id);
    if (
      order_id === undefined ||
      !isCount(entry.expected_minor) ||
      typeof entry.conditional !== 'boolean' ||
      !isOneOf(EXPECTATION_STATES, entry.state)
    ) {
      return undefined;
    }
    expectations.push({
      order_id,
      expected_minor: entry.expected_minor,
      conditional: entry.conditional,
      state: entry.state,
    });
  }
  return { ...summary, expectations };
}

export interface ApprovedLoadView {
  readonly approval_id: string;
  readonly approved_at: string;
  readonly parcel_count: number;
  readonly review_token: string;
}

export interface DiscrepancyView {
  readonly id: string;
  readonly kind: DiscrepancyKind;
  readonly order_id: string | null;
  readonly parcel_reference: string | null;
  readonly note: string | null;
  readonly evidence_ids: readonly string[];
  readonly state: (typeof DISCREPANCY_STATES)[number];
  readonly approval_id: string | null;
  readonly receipt_id: string | null;
  readonly reported_at: string;
  readonly resolution: (typeof DISCREPANCY_RESOLUTIONS)[number] | null;
  readonly resolved_at: string | null;
  readonly resolution_note: string | null;
  readonly identified_order_id: string | null;
  readonly pending_action: (typeof DISCREPANCY_PENDING)[number] | null;
  readonly verification_reference: string | null;
}

function parseDiscrepancy(body: unknown): DiscrepancyView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const order = nullableUuid(body.order_id);
  const reference = maskedNullableLine(body.parcel_reference);
  const note = maskedNote(body.note);
  const evidence = uuidList(body.evidence_ids ?? []);
  const approval = nullableUuid(body.approval_id);
  const receipt = nullableUuid(body.receipt_id);
  const reported = instantOf(body.reported_at);
  const resolved = nullableInstant(body.resolved_at);
  const resolutionNote = maskedNote(body.resolution_note);
  const identified = nullableUuid(body.identified_order_id);
  const verification = nullableLine(body.verification_reference);
  const resolution = body.resolution ?? null;
  const pending = body.pending_action ?? null;
  if (
    id === undefined ||
    order === undefined ||
    reference === undefined ||
    note === undefined ||
    evidence === undefined ||
    approval === undefined ||
    receipt === undefined ||
    reported === undefined ||
    resolved === undefined ||
    resolutionNote === undefined ||
    identified === undefined ||
    verification === undefined ||
    !isOneOf(DISCREPANCY_KINDS, body.kind) ||
    !isOneOf(DISCREPANCY_STATES, body.state) ||
    !(resolution === null || isOneOf(DISCREPANCY_RESOLUTIONS, resolution)) ||
    !(pending === null || isOneOf(DISCREPANCY_PENDING, pending))
  ) {
    return undefined;
  }
  return {
    id,
    kind: body.kind,
    order_id: order,
    parcel_reference: reference,
    note,
    evidence_ids: evidence,
    state: body.state,
    approval_id: approval,
    receipt_id: receipt,
    reported_at: reported,
    resolution: resolution,
    resolved_at: resolved,
    resolution_note: resolutionNote,
    identified_order_id: identified,
    pending_action: pending,
    verification_reference: verification,
  };
}

export interface RecallParcelView {
  readonly order_id: string;
  readonly outcome: RecallOutcome;
  readonly reference: string | null;
  readonly recorded_at: string | null;
}

export interface RecallView {
  readonly id: string;
  readonly receipt_id: string;
  readonly state: (typeof RECALL_STATES)[number];
  readonly opened_at: string;
  readonly escalated_at: string | null;
  readonly completed_at: string | null;
  readonly parcels: readonly RecallParcelView[];
}

function parseRecall(body: unknown): RecallView | null | undefined {
  if (body === undefined || body === null) return null;
  if (!isRecord(body) || !Array.isArray(body.parcels) || body.parcels.length > MAX_STOPS)
    return undefined;
  const id = uuidOf(body.id);
  const receipt = uuidOf(body.receipt_id);
  const opened = instantOf(body.opened_at);
  const escalated = nullableInstant(body.escalated_at);
  const completed = nullableInstant(body.completed_at);
  if (
    id === undefined ||
    receipt === undefined ||
    opened === undefined ||
    escalated === undefined ||
    completed === undefined ||
    !isOneOf(RECALL_STATES, body.state)
  ) {
    return undefined;
  }
  const parcels: RecallParcelView[] = [];
  for (const entry of body.parcels as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const order_id = uuidOf(entry.order_id);
    const reference = nullableLine(entry.reference);
    const at = nullableInstant(entry.recorded_at);
    if (
      order_id === undefined ||
      reference === undefined ||
      at === undefined ||
      !isOneOf(RECALL_OUTCOMES, entry.outcome)
    ) {
      return undefined;
    }
    parcels.push({ order_id, outcome: entry.outcome, reference, recorded_at: at });
  }
  return {
    id,
    receipt_id: receipt,
    state: body.state,
    opened_at: opened,
    escalated_at: escalated,
    completed_at: completed,
    parcels,
  };
}

/** The run as staff read it: the stops with their cards, the counts and collection the server computed, the load's approval, receipt, reports and recall. */
export interface RunView {
  readonly id: string;
  readonly code: string;
  readonly state: RunState;
  readonly service_date: string;
  readonly responsible_hub_id: string;
  readonly assigned_rider_id: string | null;
  readonly assigned_at: string | null;
  readonly dispatched_at: string | null;
  readonly started_at: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly cancelled_at: string | null;
  readonly cancellation_reason_code: string | null;
  /** The server's counts of the parcels (not taken off) and of the distinct visits: never worked out here. */
  readonly parcel_count: number | null;
  readonly visit_count: number | null;
  /** What the recipients may owe at the door: **possible collection, never cash received**. */
  readonly possible_collection_minor: number | null;
  readonly rider_pickups: {
    readonly stop_count: number;
    readonly declared_package_count: number;
  } | null;
  readonly stops: readonly RunStopView[];
  readonly approval: ApprovalView | null;
  readonly approval_history: readonly ApprovalSummaryView[];
  /**
   * What an approval of the draft would refuse now, **or `null` when this answer did not carry the review**: the run's own read and the answers of an approval and a withdrawal do, the answers of the acts
   * that edit the run do not. `null` is **unknown**, never "nothing blocks": `[]` is only an answer that carried the review and found nothing in the way. A screen that has to say what blocks the load says,
   * for `null`, that the checks have not been read since the change, and offers every act that depends on them only once a read has told.
   */
  readonly blockers: readonly BlockerView[] | null;
  /** The digest of the facts the officer was shown, which an approval and a receipt are asked with. `null` for an answer that did not carry the review (and for a run that is not a draft). */
  readonly review_token: string | null;
  readonly receipt: ReceiptView | null;
  readonly receipt_history: readonly ReceiptSummaryView[];
  readonly requested_receipt: ReceiptView | null;
  readonly approved_load: ApprovedLoadView | null;
  readonly discrepancies: readonly DiscrepancyView[];
  readonly discrepancies_open_count: number;
  readonly discrepancies_next_page_token: string | null;
  readonly recall: RecallView | null;
}

/** The run, or nothing when the answer is not a run of this API. */
export function parseRun(body: unknown): RunView | undefined {
  if (!isRecord(body) || !Array.isArray(body.stops) || body.stops.length > MAX_STOPS)
    return undefined;
  const id = uuidOf(body.id);
  const code = lineOf(body.code);
  const day = calendarDateOf(body.service_date);
  const hub = uuidOf(body.responsible_hub_id);
  const rider = nullableUuid(body.assigned_rider_id);
  const assigned = nullableInstant(body.assigned_at);
  const dispatched = nullableInstant(body.dispatched_at);
  const started = nullableInstant(body.started_at);
  const released = nullableInstant(body.released_for_confirmation_at);
  const cancelled = nullableInstant(body.cancelled_at);
  const cancellation = nullableLine(body.cancellation_reason_code);
  if (
    id === undefined ||
    code === undefined ||
    day === undefined ||
    hub === undefined ||
    rider === undefined ||
    assigned === undefined ||
    dispatched === undefined ||
    started === undefined ||
    released === undefined ||
    cancelled === undefined ||
    cancellation === undefined ||
    !isOneOf(RUN_STATES, body.state)
  ) {
    return undefined;
  }
  const counts = [body.parcel_count, body.visit_count, body.possible_collection_minor];
  if (!counts.every((count) => count === undefined || isCount(count))) return undefined;
  let pickups: RunView['rider_pickups'] = null;
  if (body.rider_pickups !== undefined && body.rider_pickups !== null) {
    const raw = body.rider_pickups;
    if (!isRecord(raw) || !isCount(raw.stop_count) || !isCount(raw.declared_package_count))
      return undefined;
    pickups = { stop_count: raw.stop_count, declared_package_count: raw.declared_package_count };
  }
  const stops: RunStopView[] = [];
  for (const entry of body.stops as unknown[]) {
    const stop = parseRunStop(entry);
    if (stop === undefined) return undefined;
    stops.push(stop);
  }
  const approval = parseApproval(body.approval);
  if (approval === undefined) return undefined;
  const history: ApprovalSummaryView[] = [];
  for (const entry of (body.approval_history ?? []) as unknown[]) {
    const summary = parseApprovalSummary(entry);
    if (summary === undefined) return undefined;
    history.push(summary);
  }
  // A missing key is not an empty list: an answer that did not carry the review does not say that nothing blocks.
  let blockers: BlockerView[] | null = null;
  if (body.blockers !== undefined && body.blockers !== null) {
    if (!Array.isArray(body.blockers)) return undefined;
    blockers = [];
    for (const entry of body.blockers as unknown[]) {
      const blocker = parseBlocker(entry);
      if (blocker === undefined) return undefined;
      blockers.push(blocker);
    }
  }
  const token =
    body.review_token === undefined || body.review_token === null
      ? null
      : lineOf(body.review_token);
  const receipt = parseReceipt(body.receipt);
  const requested = parseReceipt(body.requested_receipt);
  const receipts: ReceiptSummaryView[] = [];
  for (const entry of (body.receipt_history ?? []) as unknown[]) {
    const summary = parseReceiptSummary(entry);
    if (summary === undefined) return undefined;
    receipts.push(summary);
  }
  let load: ApprovedLoadView | null = null;
  if (body.approved_load !== undefined && body.approved_load !== null) {
    const raw = body.approved_load;
    const approvalId = isRecord(raw) ? uuidOf(raw.approval_id) : undefined;
    const approvedAt = isRecord(raw) ? instantOf(raw.approved_at) : undefined;
    const loadToken = isRecord(raw) ? lineOf(raw.review_token) : undefined;
    if (
      !isRecord(raw) ||
      approvalId === undefined ||
      approvedAt === undefined ||
      loadToken === undefined ||
      !isCount(raw.parcel_count)
    ) {
      return undefined;
    }
    load = {
      approval_id: approvalId,
      approved_at: approvedAt,
      parcel_count: raw.parcel_count,
      review_token: loadToken,
    };
  }
  const reports: DiscrepancyView[] = [];
  for (const entry of (body.discrepancies ?? []) as unknown[]) {
    const report = parseDiscrepancy(entry);
    if (report === undefined) return undefined;
    reports.push(report);
  }
  const next =
    body.discrepancies_next_page_token === undefined || body.discrepancies_next_page_token === null
      ? null
      : lineOf(body.discrepancies_next_page_token);
  const recall = parseRecall(body.recall);
  if (
    token === undefined ||
    receipt === undefined ||
    requested === undefined ||
    next === undefined ||
    recall === undefined ||
    !(body.discrepancies_open_count === undefined || isCount(body.discrepancies_open_count))
  ) {
    return undefined;
  }
  return {
    id,
    code,
    state: body.state,
    service_date: day,
    responsible_hub_id: hub,
    assigned_rider_id: rider,
    assigned_at: assigned,
    dispatched_at: dispatched,
    started_at: started,
    released_for_confirmation_at: released,
    cancelled_at: cancelled,
    cancellation_reason_code: cancellation,
    parcel_count: (body.parcel_count as number | undefined) ?? null,
    visit_count: (body.visit_count as number | undefined) ?? null,
    possible_collection_minor: (body.possible_collection_minor as number | undefined) ?? null,
    rider_pickups: pickups,
    stops,
    approval,
    approval_history: history,
    blockers,
    review_token: token,
    receipt,
    receipt_history: receipts,
    requested_receipt: requested,
    approved_load: load,
    discrepancies: reports,
    discrepancies_open_count: body.discrepancies_open_count ?? 0,
    discrepancies_next_page_token: next,
    recall,
  };
}

/** A run and the version the next act on it takes: the `ETag` of the answer, exactly as the server sent it. */
export interface RunRecord {
  readonly run: RunView;
  readonly etag: string;
}

/** The parcels a reopened run could not restore, each with the rules that kept it out (`DeliveryRunReopened.not_restored`). */
export interface NotRestoredView {
  readonly order_id: string;
  readonly rules: readonly string[];
}

export function parseNotRestored(body: unknown): readonly NotRestoredView[] | undefined {
  if (!isRecord(body)) return undefined;
  const raw = body.not_restored ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_STOPS) return undefined;
  const list: NotRestoredView[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry) || !Array.isArray(entry.rules)) return undefined;
    const order_id = uuidOf(entry.order_id);
    const rules = (entry.rules as unknown[]).map(lineOf);
    if (order_id === undefined || !rules.every((rule): rule is string => rule !== undefined))
      return undefined;
    list.push({ order_id, rules });
  }
  return list;
}

/** One motorcycle report as an act answered it: the version is the answer's `ETag` header, never a field of the body. */
export function parseMotorcycleReport(
  body: unknown,
  etag: string | undefined,
): OpenMotorcycleReportView | undefined {
  const fields = parseReportFields(body);
  return fields === undefined || etag === undefined ? undefined : { ...fields, etag };
}

/**
 * One check a refused approval (or a refused receipt) failed, as the refusal's `details.violations` lists it: where it was refused (the run, or a parcel the officer kept), the rule, the parcel it is of
 * and the carry its facts meet. **Every check is told at once**, so a page can show the whole refusal and not the first. `OperationFailure` keeps only the place, the pointer and the rule of each, so the
 * answer's own body is read here, for these fields and no others: no value of a parcel, and no word of the server's.
 */
export interface RefusedCheckView {
  readonly in: string;
  readonly pointer: string;
  readonly rule: string;
  readonly code: (typeof BLOCKER_CODES)[number] | null;
  readonly stop_id: string | null;
  readonly order_id: string | null;
  readonly carry_paths: readonly CarryPath[];
}

const PLACE = /^[a-z]{1,16}$/;
const RULE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export function parseRefusedChecks(error: unknown): readonly RefusedCheckView[] {
  if (!isRecord(error) || !isRecord(error.details) || !Array.isArray(error.details.violations))
    return [];
  const checks: RefusedCheckView[] = [];
  for (const entry of (error.details.violations as unknown[]).slice(0, MAX_ROWS)) {
    if (!isRecord(entry)) continue;
    const place = typeof entry.in === 'string' && PLACE.test(entry.in) ? entry.in : undefined;
    const pointer =
      typeof entry.pointer === 'string' && entry.pointer.length <= 256 ? entry.pointer : undefined;
    const rule = typeof entry.rule === 'string' && RULE.test(entry.rule) ? entry.rule : undefined;
    const stop = nullableUuid(entry.stop_id);
    const order = nullableUuid(entry.order_id);
    const paths = entry.carry_paths ?? [];
    const code = entry.code ?? null;
    if (
      place === undefined ||
      pointer === undefined ||
      rule === undefined ||
      stop === undefined ||
      order === undefined ||
      !Array.isArray(paths) ||
      !(paths as unknown[]).every((path) => isOneOf(CARRY_PATHS, path)) ||
      !(code === null || isOneOf(BLOCKER_CODES, code))
    ) {
      continue;
    }
    checks.push({
      in: place,
      pointer,
      rule,
      code: code,
      stop_id: stop,
      order_id: order,
      carry_paths: paths as CarryPath[],
    });
  }
  return checks;
}
