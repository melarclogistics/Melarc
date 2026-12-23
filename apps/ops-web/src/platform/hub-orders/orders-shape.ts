import type { components } from '@melarc/api-client';

import { MAX_COUNT } from '../api/count-range';
import { optionalNameOf } from '../hub-intake/display-name';
import type { VendorMode } from '../hub-receiving/receiving-shape';
import {
  OPERATIONAL_CODE,
  parseLocation,
  parseMoney,
  type LocationView,
  type MoneyView,
} from '../pickup/pickup-shape';
import type { WorkListPageView } from '../pickup-work/pickup-work-shape';
import {
  instantOf,
  isOneOf,
  isRecord,
  lineOf,
  optional,
  uuidListOf,
  uuidOf,
} from '../staff/staff-shape';

/**
 * What the order screens (S1.40: the orders of a vendor, the order form and its review, an order's record, the amendment, the close, the summary, the payer corrections and the closes that left work)
 * believe of an answer, judged field by field before anything is drawn, as the receiving screens' are. The types are the contract's, narrowed to the fields a screen reads; a field the contract adds and
 * this does not read goes nowhere, and an answer that is not the API's is refused whole rather than shown in part. `test/hub-orders-contract.test.ts` holds every guard below to the contract.
 *
 * **Money stays an integer of pesewas from the wire to `MoneyAmount`**, and nothing here adds, subtracts or compares two amounts: a price, a portion, a total and a difference are the server's. A figure the
 * answer did not give is `null`, never zero. An officer is an identifier and never a name (the portal has no read of the staff directory), except where the answer itself carries the name.
 */
export const WORK_STATES = [
  'NEEDS_ORDER',
  'AWAITING_ARRIVAL',
  'PREPARED',
  'ITEMIZED',
  'MISSING',
] as const;
export const WORKLIST_VIEWS = [
  'all',
  'needs_order',
  'awaiting_arrival',
  'prepared',
  'itemized',
  'payment_required',
  'missing',
  'waiting_for_vendor',
] as const;
export const SIZE_CLASSES = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export const RECEIVING_MODES = ['PHOTO_CHECK_IN', 'BLIND_COUNT'] as const;
export const PARCEL_STATES = ['EXPECTED', 'ARRIVED', 'MISSING', 'VOID'] as const;
export const PARCEL_ORIGINS = ['DOOR_PHOTO', 'HUB_EXTRA'] as const;
export const LANES = ['DOORSTEP', 'THIRD_PARTY_HANDOFF'] as const;
export const COMMERCIAL_MODES = ['STATION_DROP', 'MELARC_COVERED_THIRD_PARTY_DELIVERY'] as const;
export const PAYER_INTENTS = ['RECIPIENT_PAYS', 'SENDER_PAYS_FULL', 'SPLIT'] as const;
export const SPLIT_BASES = ['FIXED_AMOUNT', 'PERCENTAGE'] as const;
export const WILL_CONFIRM = ['ON_CONFIRMATION', 'WHEN_ARRIVAL_IS_COMMITTED'] as const;
export const GATE_STATES = ['NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED'] as const;
export const COMMERCIAL_STATES = [
  'PRICED',
  'PAYMENT_REQUIRED',
  'CREDIT_RESERVED',
  'NO_VENDOR_CHARGE',
  'PREPAID',
  'CLOSED',
  'REVERSED',
] as const;
export const CORRECTION_STATES = ['REQUESTED', 'APPROVED', 'REJECTED'] as const;

/**
 * The place an order is delivered to as the order holds it: the text, and the place it may carry (a map link, a latitude and a longitude). The pin is the order's own and is kept by a change that does not move the address
 * (Run H, item 2); it is never shown as text.
 */
export interface OrderLocationView extends LocationView {
  readonly map_link?: string;
  readonly latitude?: number;
  readonly longitude?: number;
}

/** A location with its pin: a member that is there and is not what it should be is no location of the API's, and a pin that is not there is no pin. */
export function parseOrderLocation(body: unknown): OrderLocationView | undefined {
  const location = parseLocation(body);
  if (location === undefined || !isRecord(body)) return location;
  const { map_link: link, latitude, longitude } = body;
  if (link !== undefined && (typeof link !== 'string' || link === '' || link.length > 2048))
    return undefined;
  const coordinate = (value: unknown, bound: number): number | null | undefined =>
    value === undefined
      ? null
      : typeof value === 'number' && Math.abs(value) <= bound
        ? value
        : undefined;
  const lat = coordinate(latitude, 90);
  const lng = coordinate(longitude, 180);
  if (lat === undefined || lng === undefined) return undefined;
  return {
    ...location,
    ...(link === undefined ? {} : { map_link: link }),
    ...(lat === null ? {} : { latitude: lat }),
    ...(lng === null ? {} : { longitude: lng }),
  };
}

/** What a record of the order's history is of (`Order.amendments[].kind`): an amendment before the price froze, or the correction of the recipient of a confirmed order (Run F, D-S7-1). */
export const AMENDMENT_KINDS = ['AMENDMENT', 'RECIPIENT_CORRECTION'] as const;
export type AmendmentKind = (typeof AMENDMENT_KINDS)[number];
export const CORRECTION_VIEWS = ['REQUESTED', 'APPROVED', 'REJECTED', 'all'] as const;
export const BLOCKERS = ['intake_not_ready', 'orders_exceed_received', 'order_unpriced'] as const;
export const RESOLUTIONS = ['SERVER_RESOLVED', 'EXPLICITLY_AUTHORIZED'] as const;
export const PRICE_STATUSES = ['EARLY_QUOTE', 'FROZEN'] as const;

export type WorkState = (typeof WORK_STATES)[number];
export type WorklistViewId = (typeof WORKLIST_VIEWS)[number];
export type SizeClass = (typeof SIZE_CLASSES)[number];
export type ParcelState = (typeof PARCEL_STATES)[number];
export type ParcelOrigin = (typeof PARCEL_ORIGINS)[number];
export type Lane = (typeof LANES)[number];
export type CommercialMode = (typeof COMMERCIAL_MODES)[number];
export type PayerIntent = (typeof PAYER_INTENTS)[number];
export type SplitBasis = (typeof SPLIT_BASES)[number];
export type WillConfirm = (typeof WILL_CONFIRM)[number];
export type GateState = (typeof GATE_STATES)[number];
export type CorrectionState = (typeof CORRECTION_STATES)[number];
export type CorrectionFilter = (typeof CORRECTION_VIEWS)[number];
export type Blocker = (typeof BLOCKERS)[number];
export type PriceStatus = (typeof PRICE_STATUSES)[number];

/** The most a page of any of these lists holds: the contract's page size is far smaller, and a longer list is not the API's. */
const MAX_PAGE_ITEMS = 500;
const MAX_TOKEN = 2048;
const MAX_NOTE = 1000;
const MAX_COMPONENTS = 32;
const MAX_CANDIDATES = 64;
const MAX_OUTSTANDING = 100;
/** The most records of a history the API gives in one answer (its page size): a page with more is not the API's. The history of an order is paged, so its length never reaches this (Run H, item 6). */
const MAX_HISTORY_PAGE = 100;
const SHA256 = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const whole = (value: unknown, most = MAX_COUNT): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= most
    ? value
    : undefined;

const flag = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

/** A calendar day as the API writes it (`2026-11-24`), whole and real. */
export function dayOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || !DAY.test(value)) return undefined;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value
    ? undefined
    : value;
}

/** A text an officer wrote, as one block: not blank, bounded, no control character but a line break or a tab. Drawn as text and never as markup. */
function noteOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_NOTE) return undefined;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if ((unit < 0x20 && unit !== 0x0a && unit !== 0x09 && unit !== 0x0d) || unit === 0x7f) {
      return undefined;
    }
  }
  return value;
}

const tokenOf = (value: unknown): string | undefined =>
  typeof value === 'string' && SHA256.test(value) ? value : undefined;

const codeOf = (value: unknown): string | undefined =>
  typeof value === 'string' && OPERATIONAL_CODE.test(value) ? value : undefined;

/** A page token the API gave: a bounded opaque text, or none. */
function nextTokenOf(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' && value !== '' && value.length <= MAX_TOKEN ? value : undefined;
}

// ---- The worklist ---------------------------------------------------------------------------------------------------------------------------------

/** The counts of the whole intake, never of a page. `received` and `needs_order` are null for a vendor counted blind whose count is not committed: nothing is known to have arrived, which is not zero. */
export interface ProgressView {
  readonly received: number | null;
  readonly awaiting_arrival: number;
  readonly needs_order: number | null;
  readonly prepared: number;
  readonly itemized: number;
  readonly payment_required: number;
  readonly missing: number;
  readonly orders: number;
  /** The parcels the officer is waiting on the vendor's details for (D-S7-12): the rows the view of this name opens. Null where the answer did not say (a missing figure is never zero). */
  readonly waiting_for_vendor: number | null;
}

export function parseProgress(body: unknown): ProgressView | undefined {
  if (!isRecord(body)) return undefined;
  const received = optional(body.received, (value) => whole(value));
  const needsOrder = optional(body.needs_order, (value) => whole(value));
  const awaiting = whole(body.awaiting_arrival);
  const prepared = whole(body.prepared);
  const itemized = whole(body.itemized);
  const paymentRequired = whole(body.payment_required);
  const missing = whole(body.missing);
  const orders = whole(body.orders);
  const waiting = optional(body.waiting_for_vendor, (value) => whole(value));
  if (
    waiting === undefined ||
    received === undefined ||
    needsOrder === undefined ||
    awaiting === undefined ||
    prepared === undefined ||
    itemized === undefined ||
    paymentRequired === undefined ||
    missing === undefined ||
    orders === undefined
  ) {
    return undefined;
  }
  return {
    received,
    awaiting_arrival: awaiting,
    needs_order: needsOrder,
    prepared,
    itemized,
    payment_required: paymentRequired,
    missing,
    orders,
    waiting_for_vendor: waiting,
  };
}

/** The mark of a parcel the officer is waiting on the vendor's details for (D-S7-12): since when, and the officer's note (one short line), if one was written. */
export interface WaitingMarkView {
  readonly since: string;
  readonly note: string | null;
}

function parseWaitingMark(value: unknown): WaitingMarkView | undefined {
  if (!isRecord(value)) return undefined;
  const since = instantOf(value.since);
  const note = optional(value.note, lineOf);
  return since === undefined || note === undefined ? undefined : { since, note };
}

export interface WorkParcelView {
  readonly id: string;
  readonly ordinal: number;
  readonly origin: ParcelOrigin;
  readonly state: ParcelState;
  /** The rider's photo of the parcel, by its record: a photo is fetched only when it is wanted. */
  readonly door_photo_evidence_id: string | null;
  readonly hub_photo_evidence_id: string | null;
  /** The officer is waiting on the vendor's details for this parcel (D-S7-12), held by the server so that every officer and tablet sees it; null when it is not waiting. */
  readonly waiting_for_vendor: WaitingMarkView | null;
}

export interface WorkOrderView {
  readonly id: string;
  readonly code: string;
  readonly recipient_name: string | null;
  readonly service_area: string | null;
  readonly size_class: SizeClass;
  readonly commercial_state: string | null;
  /** Whether the order is final (its price frozen): an order made before its parcel's arrival is committed is not. */
  readonly confirmed: boolean;
  readonly payment_required: boolean;
}

export interface WorkItemView {
  readonly work_state: WorkState;
  /** The parcel the row is about; null for a vendor counted blind, which has none. */
  readonly parcel: WorkParcelView | null;
  readonly order: WorkOrderView | null;
  /** The order of this parcel whose arrival was reversed, kept as history. */
  readonly reversed_order: { readonly id: string; readonly code: string } | null;
}

export interface WorklistPageView extends WorkListPageView<WorkItemView> {
  readonly intake_id: string;
  readonly intake_state: string;
  readonly receiving_mode: VendorMode;
  readonly progress: ProgressView;
}

function parseWorkParcel(body: unknown): WorkParcelView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const ordinal = whole(body.ordinal);
  const door = optional(body.door_photo_evidence_id, uuidOf);
  const hub = optional(body.hub_photo_evidence_id, uuidOf);
  const waiting = optional(body.waiting_for_vendor, parseWaitingMark);
  if (
    waiting === undefined ||
    id === undefined ||
    ordinal === undefined ||
    ordinal < 1 ||
    !isOneOf(PARCEL_ORIGINS, body.origin) ||
    !isOneOf(PARCEL_STATES, body.state) ||
    door === undefined ||
    hub === undefined
  ) {
    return undefined;
  }
  return {
    id,
    ordinal,
    origin: body.origin,
    state: body.state,
    door_photo_evidence_id: door,
    hub_photo_evidence_id: hub,
    waiting_for_vendor: waiting,
  };
}

function parseWorkOrder(body: unknown): WorkOrderView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const code = codeOf(body.code);
  const name = optional(body.recipient_name, lineOf);
  const area = optional(body.service_area, lineOf);
  const state = optional(body.commercial_state, (value) =>
    isOneOf(COMMERCIAL_STATES, value) ? value : undefined,
  );
  const confirmed = flag(body.confirmed);
  const paymentRequired = flag(body.payment_required);
  if (
    id === undefined ||
    code === undefined ||
    name === undefined ||
    area === undefined ||
    state === undefined ||
    !isOneOf(SIZE_CLASSES, body.size_class) ||
    confirmed === undefined ||
    paymentRequired === undefined
  ) {
    return undefined;
  }
  return {
    id,
    code,
    recipient_name: name,
    service_area: area,
    size_class: body.size_class,
    commercial_state: state,
    confirmed,
    payment_required: paymentRequired,
  };
}

function parseWorkItem(body: unknown, mode: VendorMode): WorkItemView | undefined {
  if (!isRecord(body) || !isOneOf(WORK_STATES, body.work_state)) return undefined;
  const parcel = optional(body.parcel, parseWorkParcel);
  const order = optional(body.order, parseWorkOrder);
  const reversed = optional(body.reversed_order, (value) => {
    if (!isRecord(value)) return undefined;
    const id = uuidOf(value.id);
    const code = codeOf(value.code);
    return id === undefined || code === undefined ? undefined : { id, code };
  });
  if (parcel === undefined || order === undefined || reversed === undefined) return undefined;
  // A vendor with door photos is a list of parcels, and a vendor counted blind is a list of orders: a row that is the other kind is not this list's.
  if (mode === 'PHOTO_CHECK_IN' && parcel === null) return undefined;
  if (mode === 'BLIND_COUNT' && (parcel !== null || order === null)) return undefined;
  // What the row says it is must be what it holds: a parcel with an order is prepared or done, one without is not.
  if (
    (body.work_state === 'NEEDS_ORDER' || body.work_state === 'AWAITING_ARRIVAL') &&
    order !== null
  ) {
    return undefined;
  }
  if ((body.work_state === 'PREPARED' || body.work_state === 'ITEMIZED') && order === null) {
    return undefined;
  }
  // A parcel is waited on while it still needs its order: the mark ends when the order is made (D-S7-12), so a parcel with an order that is drawn as waited on is not the API's.
  if (parcel?.waiting_for_vendor != null && order !== null) return undefined;
  return { work_state: body.work_state, parcel, order, reversed_order: reversed };
}

/** The rows of a list are told apart by the parcel they are about, and by the order for a vendor counted blind. */
export const workItemKey = (item: WorkItemView): string =>
  (item.parcel?.id ?? item.order?.id ?? '').toLowerCase();

export function parseWorklist(body: unknown): WorklistPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const intakeId = uuidOf(body.intake_id);
  const progress = parseProgress(body.progress);
  const next = nextTokenOf(body.next_page_token);
  if (
    intakeId === undefined ||
    typeof body.intake_state !== 'string' ||
    !isOneOf(RECEIVING_MODES, body.receiving_mode) ||
    progress === undefined ||
    next === undefined
  ) {
    return undefined;
  }
  const items: WorkItemView[] = [];
  const seen = new Set<string>();
  for (const entry of body.items as unknown[]) {
    const item = parseWorkItem(entry, body.receiving_mode);
    if (item === undefined) return undefined;
    const key = workItemKey(item);
    if (key === '' || seen.has(key)) return undefined;
    seen.add(key);
    items.push(item);
  }
  return {
    intake_id: intakeId,
    intake_state: body.intake_state,
    receiving_mode: body.receiving_mode,
    progress,
    items,
    nextPageToken: next,
  };
}

// ---- What an order would be: the terms the officer reviews --------------------------------------------------------------------------------------------

export interface PriceComponentView {
  readonly kind: string;
  readonly amount: MoneyView;
}

export interface CitedEvidenceView {
  /** The records of a high-value parcel's evidence, by identity, sorted. */
  readonly high_value: readonly string[];
  readonly carrier_waybill: string | null;
}

export interface DestinationView {
  readonly resolution: (typeof RESOLUTIONS)[number];
  /** The zone the address resolved to, or the one the officer chose; null where the parcel goes outside the service area. */
  readonly zone_name: string | null;
  readonly service_area: string | null;
  readonly outside_service_area: boolean;
}

export interface DeliveryView {
  readonly default_date: string;
  readonly requested_date: string | null;
  readonly committed_date: string;
  readonly window_start: string | null;
  readonly window_end: string | null;
}

export interface PayerTermsView {
  readonly source: 'ORDER' | 'REQUEST';
  readonly payer_intent: string;
  readonly sender: MoneyView;
  readonly recipient: MoneyView;
  readonly commercial_state_after_confirmation: GateState;
}

/** What the order held before an amendment, read beside what it would become. */
export interface EarlyQuoteView {
  readonly total: MoneyView;
  readonly is_high_value: boolean;
  readonly derived_delivery_date: string | null;
  readonly destination_zone_resolution: string;
  readonly cited_evidence: CitedEvidenceView;
}

/**
 * What confirming an order (or an amendment) would give, **calculated by the server and written nowhere** (`previewOrder`, `previewOrderAmendment`), and the digest of it (`terms_token`) the save is given back
 * as `reviewed_terms`. The screen draws these and calculates none of them.
 */
export interface TermsView {
  readonly intake_id: string;
  readonly parcel_id: string | null;
  readonly order_id: string | null;
  readonly order_version: number | null;
  readonly evidence: 'NONE_CITED' | 'VERIFIED';
  readonly cited_evidence: CitedEvidenceView;
  readonly will_confirm: WillConfirm;
  readonly total: MoneyView;
  readonly components: readonly PriceComponentView[];
  readonly is_high_value: boolean;
  readonly high_value_surcharge: MoneyView | null;
  /** D-CL8: the premium of a delivery outside a corridor's batch day, as the terms carry it, or null. The form says so with the amount. */
  readonly off_day_premium: MoneyView | null;
  /** D-CL8: whether the save must carry the officer's confirmation that the premium was agreed (a premium that is new to the order). */
  readonly off_day_premium_confirmation_required: boolean;
  readonly destination: DestinationView;
  readonly delivery: DeliveryView;
  readonly payer: PayerTermsView;
  readonly current: EarlyQuoteView | null;
  readonly terms_token: string;
}

function parseCitedEvidence(body: unknown): CitedEvidenceView | undefined {
  if (!isRecord(body)) return undefined;
  const highValue = uuidListOf(body.high_value);
  const waybill = optional(body.carrier_waybill, uuidOf);
  return highValue === undefined || waybill === undefined
    ? undefined
    : { high_value: highValue, carrier_waybill: waybill };
}

function parseDestination(snapshot: unknown, resolution: unknown): DestinationView | undefined {
  if (!isRecord(snapshot) || !isOneOf(RESOLUTIONS, resolution)) return undefined;
  const outside = snapshot.scope === 'OUTSIDE_SERVICE_AREA';
  if (!outside && snapshot.scope !== 'SERVICE_AREA') return undefined;
  const name = optional(snapshot.zone_name, lineOf);
  const area = optional(snapshot.service_area, lineOf);
  if (name === undefined || area === undefined) return undefined;
  // A zone is named exactly when the parcel goes to one: a service-area destination with no zone is not a thing the API says.
  if (!outside && name === null) return undefined;
  return {
    resolution,
    zone_name: outside ? null : name,
    service_area: outside ? null : area,
    outside_service_area: outside,
  };
}

function parseDelivery(body: unknown): DeliveryView | undefined {
  if (!isRecord(body)) return undefined;
  const defaultDate = dayOf(body.default_date);
  const requested = optional(body.requested_date, dayOf);
  const committed = dayOf(body.committed_date);
  const start = optional(body.window_start, lineOf);
  const end = optional(body.window_end, lineOf);
  if (
    defaultDate === undefined ||
    requested === undefined ||
    committed === undefined ||
    start === undefined ||
    end === undefined
  ) {
    return undefined;
  }
  return {
    default_date: defaultDate,
    requested_date: requested,
    committed_date: committed,
    window_start: start,
    window_end: end,
  };
}

function parsePayerTerms(body: unknown): PayerTermsView | undefined {
  if (!isRecord(body)) return undefined;
  const sender = parseMoney(body.sender);
  const recipient = parseMoney(body.recipient);
  const intent = lineOf(body.payer_intent);
  if (
    (body.source !== 'ORDER' && body.source !== 'REQUEST') ||
    sender === undefined ||
    recipient === undefined ||
    intent === undefined ||
    !isOneOf(GATE_STATES, body.commercial_state_after_confirmation)
  ) {
    return undefined;
  }
  return {
    source: body.source,
    payer_intent: intent,
    sender,
    recipient,
    commercial_state_after_confirmation: body.commercial_state_after_confirmation,
  };
}

function parseEarlyQuote(body: unknown): EarlyQuoteView | undefined {
  if (!isRecord(body)) return undefined;
  const total = parseMoney(body.total);
  const date = optional(body.derived_delivery_date, dayOf);
  const cited = parseCitedEvidence(body.cited_evidence);
  const highValue = flag(body.is_high_value);
  const resolution = lineOf(body.destination_zone_resolution);
  if (
    total === undefined ||
    date === undefined ||
    cited === undefined ||
    highValue === undefined ||
    resolution === undefined
  ) {
    return undefined;
  }
  return {
    total,
    is_high_value: highValue,
    derived_delivery_date: date,
    destination_zone_resolution: resolution,
    cited_evidence: cited,
  };
}

export function parseTerms(body: unknown): TermsView | undefined {
  if (
    !isRecord(body) ||
    body.status !== 'CURRENT_PREVIEW' ||
    body.quote_policy !== 'PROTECTED_UNTIL_AMENDED'
  ) {
    return undefined;
  }
  const intakeId = uuidOf(body.intake_id);
  const parcelId = optional(body.parcel_id, uuidOf);
  const orderId = optional(body.order_id, uuidOf);
  const orderVersion = optional(body.order_version, (value) => whole(value));
  const validation = isRecord(body.validation) ? body.validation.evidence : undefined;
  const cited = parseCitedEvidence(body.cited_evidence);
  const price = isRecord(body.price) ? body.price : undefined;
  const total = price === undefined ? undefined : parseMoney(price.total);
  const surcharge = optional(body.high_value_surcharge, parseMoney);
  const premium = optional(body.off_day_premium, parseMoney);
  const premiumConfirmation = flag(body.off_day_premium_confirmation_required);
  const destination = parseDestination(
    body.destination_zone_snapshot,
    body.destination_zone_resolution,
  );
  const delivery = parseDelivery(body.delivery);
  const payer = parsePayerTerms(body.payer);
  const current = optional(body.current, parseEarlyQuote);
  const token = tokenOf(body.terms_token);
  const highValue = flag(body.is_high_value);
  if (
    intakeId === undefined ||
    parcelId === undefined ||
    orderId === undefined ||
    orderVersion === undefined ||
    (validation !== 'NONE_CITED' && validation !== 'VERIFIED') ||
    cited === undefined ||
    !isOneOf(WILL_CONFIRM, body.will_confirm) ||
    price === undefined ||
    total === undefined ||
    !Array.isArray(price.components) ||
    price.components.length > MAX_COMPONENTS ||
    surcharge === undefined ||
    premium === undefined ||
    premiumConfirmation === undefined ||
    // A confirmation is asked for a premium that is shown: the officer is never asked to confirm an amount the screen does not name.
    (premiumConfirmation && premium === null) ||
    destination === undefined ||
    delivery === undefined ||
    payer === undefined ||
    current === undefined ||
    token === undefined ||
    highValue === undefined
  ) {
    return undefined;
  }
  const components: PriceComponentView[] = [];
  for (const entry of price.components as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const kind = lineOf(entry.kind);
    const amount = parseMoney(entry.amount);
    if (kind === undefined || amount === undefined) return undefined;
    components.push({ kind, amount });
  }
  // An order is for an order or for none, and a preview of one names the version it was made on.
  if ((orderId === null) !== (orderVersion === null)) return undefined;
  return {
    intake_id: intakeId,
    parcel_id: parcelId,
    order_id: orderId,
    order_version: orderVersion,
    evidence: validation,
    cited_evidence: cited,
    will_confirm: body.will_confirm,
    total,
    components,
    is_high_value: highValue,
    high_value_surcharge: surcharge,
    off_day_premium: premium,
    off_day_premium_confirmation_required: premiumConfirmation,
    destination,
    delivery,
    payer,
    current,
    terms_token: token,
  };
}

// ---- An order -----------------------------------------------------------------------------------------------------------------------------------

export interface PayerChoiceView {
  readonly payer_intent: PayerIntent;
  readonly split_basis: SplitBasis | null;
  readonly split_sender_amount: MoneyView | null;
  readonly split_sender_percentage: number | null;
}

export interface AllocationView {
  readonly sender_minor: number;
  readonly recipient_minor: number;
}

export interface AmendmentView {
  readonly id: string;
  readonly amended_by: string;
  readonly amended_at: string;
  readonly note: string;
  /** What the record is of: an amendment before the price froze, or the correction of a confirmed order's recipient. */
  readonly kind: AmendmentKind;
  /** What changed, by name and never by value: the members of the order for an amendment (`recipient`, `size_class`), the parts of the recipient for a correction (`recipient.name`, `recipient.phone`, `recipient.address`). */
  readonly changed: readonly string[];
}

export interface ReversalNoteView {
  readonly id: string;
  readonly reversed_by: string;
  readonly reversed_at: string;
  readonly note: string;
}

/** An order as the staff of its hub read it (`getOrder`, `pricing.read`): what it holds, the price as the server calculated or froze it, who pays, and how it was corrected. */
export interface OrderView {
  readonly id: string;
  readonly code: string;
  readonly pickup_intake_id: string | null;
  readonly intake_parcel_id: string | null;
  readonly intake_parcel_state: ParcelState | null;
  /** The picture of the parcel the order is made for (D-S7-14): the rider's door photo, or the officer's photo of an extra. Null for a vendor counted without photos. The identifier is never drawn. */
  readonly intake_parcel_photo_evidence_id: string | null;
  readonly commercial_state: string | null;
  readonly size_class: SizeClass;
  readonly size_class_selected_by: string | null;
  readonly carrier_cost: MoneyView | null;
  readonly derived_delivery_date: string | null;
  readonly requested_delivery_date: string | null;
  readonly is_high_value: boolean;
  /** The flag the officer gave, kept apart from what the declared value says. Null for an order made before it was kept apart. */
  readonly is_high_value_manual: boolean | null;
  readonly price_status: PriceStatus;
  readonly lane: Lane;
  readonly commercial_mode: CommercialMode | null;
  /** The frozen price. Null until the freeze: an early order is calculated and not locked. */
  readonly locked_price: MoneyView | null;
  /** The total the order was calculated at, with its components: the early quote while the price is not frozen. */
  readonly calculated_total_minor: number | null;
  readonly components: readonly PriceComponentView[];
  readonly recipient: {
    readonly name: string;
    readonly phone: string;
    readonly location: OrderLocationView;
  } | null;
  readonly declared_value_minor: number | null;
  readonly is_serialized_goods: boolean;
  readonly serial_imei: string | null;
  readonly destination: DestinationView;
  readonly authorization_note: string | null;
  readonly payer_override: PayerChoiceView | null;
  readonly high_value_evidence_ids: readonly string[];
  readonly carrier_waybill_evidence_id: string | null;
  /** The first page of the order's history, oldest first (Run H, item 6): the rest is `listOrderAmendments`. */
  readonly amendments: readonly AmendmentView[];
  /** How many records the history has in all, and the position of the rest (`null` when `amendments` holds every record). */
  readonly amendments_total: number;
  readonly amendments_next_page_token: string | null;
  readonly reversal: ReversalNoteView | null;
  readonly payer_allocation: AllocationView | null;
  /** Where the order goes now and what it costs now (5.123.0): the frozen price and the address it was made with are the history beside it. Null before the freeze. */
  readonly terms_in_force: TermsInForceView | null;
}

/** The terms in force of a frozen order, as the one calculation of the server gives them; the address is the staff's alone. */
export interface TermsInForceView {
  /** Null for a destination outside every service area (a station drop, a third-party delivery). */
  readonly zone_name: string | null;
  readonly service_area: string | null;
  readonly address: string | null;
  readonly landmark: string | null;
  readonly price: MoneyView;
  readonly changes: number;
  /** The latest approved changes, oldest first (at most twenty-five: the rest is `listOrderTermsAdjustments`). */
  readonly adjustments: readonly TermsAdjustmentView[];
  /** Where the changes older than `adjustments` continue; null when `adjustments` holds them all. */
  readonly adjustments_next_page_token: string | null;
}

/** One approved change of where an order goes, with the debit or credit it added beside the fixed price (`OrderTermsAdjustment`, 5.124.0). */
export interface TermsAdjustmentView {
  readonly id: string;
  readonly kind: 'ROUTE_ONLY' | 'REPRICE';
  readonly sequence: number;
  readonly price_delta_minor: number;
  readonly decided_at: string;
}

function parseTermsAdjustment(entry: unknown): TermsAdjustmentView | undefined {
  if (!isRecord(entry)) return undefined;
  const id = uuidOf(entry.id);
  const sequence = whole(entry.sequence, Number.MAX_SAFE_INTEGER);
  const delta = parseSignedMoney(entry.price_delta);
  const decidedAt = instantOf(entry.decided_at);
  if (
    id === undefined ||
    sequence === undefined ||
    delta === undefined ||
    decidedAt === undefined ||
    !isOneOf(TERMS_KINDS, entry.kind)
  ) {
    return undefined;
  }
  return { id, kind: entry.kind, sequence, price_delta_minor: delta, decided_at: decidedAt };
}

/** A page of the approved changes of an order, newest first (`listOrderTermsAdjustments`), and the position of the next page. */
export interface TermsAdjustmentPageView {
  readonly items: readonly TermsAdjustmentView[];
  readonly next_page_token: string | null;
}

export function parseTermsAdjustmentPage(body: unknown): TermsAdjustmentPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_HISTORY_PAGE) {
    return undefined;
  }
  const token = body.next_page_token;
  if (token !== null && !(typeof token === 'string' && token !== '' && token.length <= 2048)) {
    return undefined;
  }
  const items: TermsAdjustmentView[] = [];
  for (const entry of body.items as unknown[]) {
    const item = parseTermsAdjustment(entry);
    if (item === undefined) return undefined;
    items.push(item);
  }
  return { items, next_page_token: token };
}

export function parseTermsInForce(body: unknown): TermsInForceView | undefined {
  if (!isRecord(body) || !isRecord(body.destination_zone_snapshot)) return undefined;
  const zone = body.destination_zone_snapshot;
  // A station drop and a third-party delivery go outside every service area and name no zone (the contract's `OUTSIDE_SERVICE_AREA`): the order is still read, with no zone to say.
  const outside = zone.scope === 'OUTSIDE_SERVICE_AREA';
  const name = outside ? null : lineOf(zone.zone_name);
  const area = outside ? null : lineOf(zone.service_area);
  const location = body.location === undefined ? undefined : body.location;
  const address = isRecord(location) ? noteOf(location.address) : undefined;
  const landmark = isRecord(location) ? optional(location.landmark, lineOf) : null;
  const price = parseMoney(body.price);
  // The contract sets no maximum of changes: the history of an order is read in whatever length the server holds it.
  const changes = whole(body.changes, Number.MAX_SAFE_INTEGER);
  if (
    (!outside && zone.scope !== 'SERVICE_AREA') ||
    name === undefined ||
    area === undefined ||
    (location !== undefined && (address === undefined || landmark === undefined)) ||
    price === undefined ||
    changes === undefined ||
    !Array.isArray(body.adjustments)
  ) {
    return undefined;
  }
  // The window is the latest changes, at most twenty-five, and `changes` counts them all: the window never holds more than the order has.
  const adjustments: TermsAdjustmentView[] = [];
  for (const entry of body.adjustments as unknown[]) {
    const item = parseTermsAdjustment(entry);
    if (item === undefined) return undefined;
    adjustments.push(item);
  }
  if (adjustments.length > changes || adjustments.length > 25) return undefined;
  const nextToken = body.adjustments_next_page_token;
  if (
    nextToken !== null &&
    !(typeof nextToken === 'string' && nextToken !== '' && nextToken.length <= 2048)
  ) {
    return undefined;
  }
  // A token is given exactly when changes are left out of the window.
  if ((nextToken === null) !== (adjustments.length === changes)) return undefined;

  return {
    zone_name: name,
    service_area: area,
    address: address ?? null,
    landmark: landmark ?? null,
    price,
    changes,
    adjustments,
    adjustments_next_page_token: nextToken,
  };
}

export function parseAllocation(body: unknown): AllocationView | undefined {
  if (!isRecord(body)) return undefined;
  const sender = whole(body.sender_minor, Number.MAX_SAFE_INTEGER);
  const recipient = whole(body.recipient_minor, Number.MAX_SAFE_INTEGER);
  return sender === undefined || recipient === undefined
    ? undefined
    : { sender_minor: sender, recipient_minor: recipient };
}

export function parsePayerChoice(body: unknown): PayerChoiceView | undefined {
  if (!isRecord(body) || !isOneOf(PAYER_INTENTS, body.payer_intent)) return undefined;
  const basis = optional(body.split_basis, (value) =>
    isOneOf(SPLIT_BASES, value) ? value : undefined,
  );
  const amount = optional(body.split_sender_amount, parseMoney);
  const percentage = optional(body.split_sender_percentage, (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
      ? value
      : undefined,
  );
  if (basis === undefined || amount === undefined || percentage === undefined) return undefined;
  return {
    payer_intent: body.payer_intent,
    split_basis: basis,
    split_sender_amount: amount,
    split_sender_percentage: percentage,
  };
}

const isAmendmentKind = (value: unknown): value is AmendmentKind =>
  typeof value === 'string' && (AMENDMENT_KINDS as readonly string[]).includes(value);

function parseAmendment(body: unknown): AmendmentView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const by = uuidOf(body.amended_by);
  const at = instantOf(body.amended_at);
  const note = noteOf(body.note);
  if (
    id === undefined ||
    by === undefined ||
    at === undefined ||
    note === undefined ||
    !Array.isArray(body.changed) ||
    body.changed.length > 64 ||
    // A name of the API's own: a member of the order, or a part of one (`recipient.name`): lower-case words and one dot at most, never a value.
    !(body.changed as unknown[]).every(
      (member) => typeof member === 'string' && /^[a-z_]{1,64}(\.[a-z_]{1,64})?$/.test(member),
    ) ||
    !isAmendmentKind(body.kind)
  ) {
    return undefined;
  }
  return {
    id,
    amended_by: by,
    amended_at: at,
    note,
    kind: body.kind,
    changed: body.changed as string[],
  };
}

function parseReversalNote(body: unknown): ReversalNoteView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const by = uuidOf(body.reversed_by);
  const at = instantOf(body.reversed_at);
  const note = noteOf(body.note);
  return id === undefined || by === undefined || at === undefined || note === undefined
    ? undefined
    : { id, reversed_by: by, reversed_at: at, note };
}

/** The price an order was calculated at: its total and the components (a kind and an amount), in the order the API gave them. */
function parseSnapshot(
  body: unknown,
): { total: number | null; components: PriceComponentView[] } | undefined {
  if (!isRecord(body)) return undefined;
  const total = optional(body.total_minor, (value) => whole(value, Number.MAX_SAFE_INTEGER));
  if (total === undefined) return undefined;
  const list = body.components;
  if (list !== undefined && (!Array.isArray(list) || list.length > MAX_COMPONENTS))
    return undefined;
  const components: PriceComponentView[] = [];
  for (const entry of (list ?? []) as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const kind = lineOf(entry.kind);
    const amount = whole(entry.amount_minor, Number.MAX_SAFE_INTEGER);
    if (kind === undefined || amount === undefined) return undefined;
    components.push({ kind, amount: { amount_minor: amount, currency: 'GHS' } });
  }
  return { total, components };
}

export function parseOrder(body: unknown): OrderView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const code = codeOf(body.code);
  const intake = optional(body.pickup_intake_id, uuidOf);
  const parcel = optional(body.intake_parcel_id, uuidOf);
  const photo = optional(body.intake_parcel_photo_evidence_id, uuidOf);
  const parcelState = optional(body.intake_parcel_state, (value) =>
    isOneOf(PARCEL_STATES, value) ? value : undefined,
  );
  const state = optional(body.commercial_state, (value) =>
    isOneOf(COMMERCIAL_STATES, value) ? value : undefined,
  );
  const selectedBy = optional(body.size_class_selected_by, uuidOf);
  const carrier = optional(body.carrier_cost, parseMoney);
  const derived = optional(body.derived_delivery_date, dayOf);
  const requested = optional(body.requested_delivery_date, dayOf);
  const highValue = flag(body.is_high_value);
  const manual = optional(body.is_high_value_manual, flag);
  const locked = optional(body.locked_price, parseMoney);
  const snapshot = parseSnapshot(body.price_components_snapshot ?? {});
  const declared = optional(body.declared_value_minor, (value) =>
    whole(value, Number.MAX_SAFE_INTEGER),
  );
  const serialised = flag(body.is_serialized_goods ?? false);
  const serial = optional(body.serial_imei, lineOf);
  const override = optional(body.payer_override, parsePayerChoice);
  const evidence =
    body.high_value_evidence_ids === undefined ? [] : uuidListOf(body.high_value_evidence_ids);
  const waybill = optional(body.carrier_waybill_evidence_id, uuidOf);
  const allocation = optional(body.payer_allocation, parseAllocation);
  const terms = optional(body.terms_in_force, parseTermsInForce);
  const mode = optional(body.commercial_mode, (value) =>
    isOneOf(COMMERCIAL_MODES, value) ? value : undefined,
  );
  if (
    terms === undefined ||
    id === undefined ||
    code === undefined ||
    intake === undefined ||
    parcel === undefined ||
    photo === undefined ||
    parcelState === undefined ||
    state === undefined ||
    selectedBy === undefined ||
    carrier === undefined ||
    derived === undefined ||
    requested === undefined ||
    highValue === undefined ||
    manual === undefined ||
    locked === undefined ||
    snapshot === undefined ||
    declared === undefined ||
    serialised === undefined ||
    serial === undefined ||
    override === undefined ||
    evidence === undefined ||
    waybill === undefined ||
    allocation === undefined ||
    mode === undefined ||
    !isOneOf(SIZE_CLASSES, body.size_class) ||
    !isOneOf(LANES, body.lane) ||
    !isOneOf(PRICE_STATUSES, body.price_status)
  ) {
    return undefined;
  }
  // A price is frozen exactly when it is locked: an order that says one thing and holds the other is not the API's.
  if ((body.price_status === 'FROZEN') !== (locked !== null)) return undefined;

  let recipient: OrderView['recipient'] = null;
  if (body.recipient !== undefined) {
    if (!isRecord(body.recipient)) return undefined;
    const name = lineOf(body.recipient.name);
    const phone = lineOf(body.recipient.phone);
    const location = parseOrderLocation(body.recipient.location);
    if (name === undefined || phone === undefined || location === undefined) return undefined;
    recipient = { name, phone, location };
  }

  const resolution = body.destination_zone_resolution;
  const destination = parseDestination(
    body.destination_zone_snapshot ?? {},
    resolution ?? 'SERVER_RESOLVED',
  );
  const authorizationNote = isRecord(body.destination_zone_snapshot)
    ? optional(body.destination_zone_snapshot.authorization_note, lineOf)
    : null;
  if (authorizationNote === undefined) return undefined;

  const amendments: AmendmentView[] = [];
  if (body.amendments !== undefined) {
    if (!Array.isArray(body.amendments) || body.amendments.length > MAX_HISTORY_PAGE) {
      return undefined;
    }
    for (const entry of body.amendments as unknown[]) {
      const amendment = parseAmendment(entry);
      if (amendment === undefined) return undefined;
      amendments.push(amendment);
    }
  }
  const reversal = optional(body.reversal, parseReversalNote);
  if (reversal === undefined) return undefined;
  // An answer of an earlier version has neither member: its history is whole (the total is what it holds, and there is no more).
  const total = body.amendments_total === undefined ? amendments.length : body.amendments_total;
  const nextToken =
    body.amendments_next_page_token === undefined ? null : body.amendments_next_page_token;
  if (
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < amendments.length ||
    (nextToken !== null &&
      (typeof nextToken !== 'string' || nextToken === '' || nextToken.length > 2048)) ||
    // A token says there is more, and the count says the same.
    (nextToken === null) !== (total === amendments.length)
  ) {
    return undefined;
  }

  return {
    id,
    code,
    pickup_intake_id: intake,
    intake_parcel_id: parcel,
    intake_parcel_photo_evidence_id: photo,
    intake_parcel_state: parcelState,
    commercial_state: state,
    size_class: body.size_class,
    size_class_selected_by: selectedBy,
    carrier_cost: carrier,
    derived_delivery_date: derived,
    requested_delivery_date: requested,
    is_high_value: highValue,
    is_high_value_manual: manual,
    price_status: body.price_status,
    lane: body.lane,
    commercial_mode: mode,
    locked_price: locked,
    calculated_total_minor: snapshot.total,
    components: snapshot.components,
    recipient,
    declared_value_minor: declared,
    is_serialized_goods: serialised,
    serial_imei: serial,
    destination: destination ?? {
      resolution: 'SERVER_RESOLVED',
      zone_name: null,
      service_area: null,
      outside_service_area: false,
    },
    authorization_note: authorizationNote,
    payer_override: override,
    high_value_evidence_ids: evidence,
    carrier_waybill_evidence_id: waybill,
    amendments,
    amendments_total: total,
    amendments_next_page_token: nextToken,
    reversal,
    payer_allocation: allocation,
    terms_in_force: terms,
  };
}

/** A page of an order's history (`listOrderAmendments`): the records, oldest first, and the position of the next page. */
export interface AmendmentPageView {
  readonly items: readonly AmendmentView[];
  readonly next_page_token: string | null;
}

export function parseAmendmentPage(body: unknown): AmendmentPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_HISTORY_PAGE) {
    return undefined;
  }
  const token = body.next_page_token;
  if (token !== null && !(typeof token === 'string' && token !== '' && token.length <= 2048)) {
    return undefined;
  }
  const items: AmendmentView[] = [];
  for (const entry of body.items as unknown[]) {
    const amendment = parseAmendment(entry);
    if (amendment === undefined) return undefined;
    items.push(amendment);
  }
  return { items, next_page_token: token };
}

/** What a reversal of an arrival did (`reverseOrderArrival`): the order is `REVERSED`, the parcel is missing or taken back, and the count is what the parcels now say. */
export interface ReversalView {
  readonly id: string;
  readonly order_id: string;
  readonly intake_id: string;
  readonly parcel_id: string;
  readonly parcel_state: 'MISSING' | 'VOID';
  readonly intake_state: string;
  readonly received_before: number;
  readonly received_after: number;
  readonly note: string;
  readonly reversed_at: string;
}

export function parseReversal(body: unknown): ReversalView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const orderId = uuidOf(body.order_id);
  const intakeId = uuidOf(body.intake_id);
  const parcelId = uuidOf(body.parcel_id);
  const before = whole(body.received_before);
  const after = whole(body.received_after);
  const note = noteOf(body.note);
  const at = instantOf(body.reversed_at);
  if (
    id === undefined ||
    orderId === undefined ||
    intakeId === undefined ||
    parcelId === undefined ||
    before === undefined ||
    after === undefined ||
    note === undefined ||
    at === undefined ||
    body.commercial_state !== 'REVERSED' ||
    (body.parcel_state !== 'MISSING' && body.parcel_state !== 'VOID') ||
    typeof body.intake_state !== 'string'
  ) {
    return undefined;
  }
  return {
    id,
    order_id: orderId,
    intake_id: intakeId,
    parcel_id: parcelId,
    parcel_state: body.parcel_state,
    intake_state: body.intake_state,
    received_before: before,
    received_after: after,
    note,
    reversed_at: at,
  };
}

// ---- The close ----------------------------------------------------------------------------------------------------------------------------------

export interface OutstandingParcelView {
  readonly parcel_id: string;
  readonly ordinal: number;
  readonly origin: ParcelOrigin;
  readonly door_photo_evidence_id: string | null;
  readonly hub_photo_evidence_id: string | null;
}

/** What closing a vendor would find (`getIntakeClosure`): the facts the close judges, each apart, and the received parcels that still have no order, named (the first hundred: a display limit). */
export interface ClosureView {
  readonly intake_id: string;
  readonly intake_state: string;
  readonly receiving_mode: VendorMode;
  readonly received: number | null;
  readonly ordered: number;
  readonly unpriced: number;
  readonly payment_required: number;
  readonly missing: number;
  readonly outstanding_count: number | null;
  readonly excess_count: number;
  readonly outstanding_parcels: readonly OutstandingParcelView[];
  /** The digest of what this assessment found: the approved exception is closed against it (`reviewed_assessment`). */
  readonly assessment_token: string;
  readonly closed_at: string | null;
  readonly parity_exception_note: string | null;
  readonly can_close: boolean;
  readonly needs_exception: boolean;
  readonly blockers: readonly Blocker[];
  readonly payment_still_required: boolean;
}

export function parseClosure(body: unknown): ClosureView | undefined {
  if (!isRecord(body)) return undefined;
  const intakeId = uuidOf(body.intake_id);
  const received = optional(body.received, (value) => whole(value));
  const outstandingCount = optional(body.outstanding_count, (value) => whole(value));
  const ordered = whole(body.ordered);
  const unpriced = whole(body.unpriced);
  const paymentRequired = whole(body.payment_required);
  const missing = whole(body.missing);
  const excess = whole(body.excess_count);
  const token = tokenOf(body.assessment_token);
  const closedAt = optional(body.closed_at, instantOf);
  const exceptionNote = optional(body.parity_exception_note, noteOf);
  const canClose = flag(body.can_close);
  const needsException = flag(body.needs_exception);
  const paymentStill = flag(body.payment_still_required);
  if (
    intakeId === undefined ||
    typeof body.intake_state !== 'string' ||
    !isOneOf(RECEIVING_MODES, body.receiving_mode) ||
    received === undefined ||
    outstandingCount === undefined ||
    ordered === undefined ||
    unpriced === undefined ||
    paymentRequired === undefined ||
    missing === undefined ||
    excess === undefined ||
    token === undefined ||
    closedAt === undefined ||
    exceptionNote === undefined ||
    canClose === undefined ||
    needsException === undefined ||
    paymentStill === undefined ||
    !Array.isArray(body.outstanding_parcels) ||
    body.outstanding_parcels.length > MAX_OUTSTANDING ||
    !Array.isArray(body.blockers) ||
    body.blockers.length > BLOCKERS.length
  ) {
    return undefined;
  }
  const parcels: OutstandingParcelView[] = [];
  const seen = new Set<string>();
  for (const entry of body.outstanding_parcels as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.parcel_id);
    const ordinal = whole(entry.ordinal);
    const door = optional(entry.door_photo_evidence_id, uuidOf);
    const hub = optional(entry.hub_photo_evidence_id, uuidOf);
    if (
      id === undefined ||
      ordinal === undefined ||
      ordinal < 1 ||
      !isOneOf(PARCEL_ORIGINS, entry.origin) ||
      door === undefined ||
      hub === undefined ||
      seen.has(id.toLowerCase())
    ) {
      return undefined;
    }
    seen.add(id.toLowerCase());
    parcels.push({
      parcel_id: id,
      ordinal,
      origin: entry.origin,
      door_photo_evidence_id: door,
      hub_photo_evidence_id: hub,
    });
  }
  const blockers: Blocker[] = [];
  for (const entry of body.blockers as unknown[]) {
    if (!isOneOf(BLOCKERS, entry) || blockers.includes(entry)) return undefined;
    blockers.push(entry);
  }
  return {
    intake_id: intakeId,
    intake_state: body.intake_state,
    receiving_mode: body.receiving_mode,
    received,
    ordered,
    unpriced,
    payment_required: paymentRequired,
    missing,
    outstanding_count: outstandingCount,
    excess_count: excess,
    outstanding_parcels: parcels,
    assessment_token: token,
    closed_at: closedAt,
    parity_exception_note: exceptionNote,
    can_close: canClose,
    needs_exception: needsException,
    blockers,
    payment_still_required: paymentStill,
  };
}

/** What a close answers: the vendor, closed. The rest of its record is read again, so only the fact is believed here. */
export interface ClosedView {
  readonly id: string;
}

export function parseClosed(body: unknown): ClosedView | undefined {
  if (!isRecord(body) || body.state !== 'CLOSED') return undefined;
  const id = uuidOf(body.id);
  return id === undefined ? undefined : { id };
}

/** What a reopen answers (`reopenHubIntake`): the intake as it now stands, being itemized again. */
export function parseReopened(body: unknown): ClosedView | undefined {
  if (!isRecord(body) || body.state !== 'ITEMIZING') return undefined;
  const id = uuidOf(body.id);
  return id === undefined ? undefined : { id };
}

/** One close that left work (`listClosedIntakeExceptions`). */
export interface ClosedExceptionView {
  readonly intake_id: string;
  readonly intake_code: string;
  readonly pickup_request_id: string;
  readonly responsible_hub_id: string;
  readonly receiving_mode: VendorMode;
  /** The vendor by name, as the API names it (Run G1, Part 1 item 4), so that a closed vendor is not told by its code alone; null where it names none. */
  readonly vendor_name: string | null;
  readonly closed_at: string;
  readonly closed_by: string;
  readonly exception_note: string | null;
  readonly received: number;
  readonly ordered: number;
  readonly outstanding_count: number;
}

export function parseClosedException(body: unknown): ClosedExceptionView | undefined {
  if (!isRecord(body)) return undefined;
  const intakeId = uuidOf(body.intake_id);
  const code = codeOf(body.intake_code);
  const request = uuidOf(body.pickup_request_id);
  const hub = uuidOf(body.responsible_hub_id);
  const closedAt = instantOf(body.closed_at);
  const closedBy = uuidOf(body.closed_by);
  const note = optional(body.exception_note, noteOf);
  const vendor = optionalNameOf(body.vendor_name);
  const received = whole(body.received);
  const ordered = whole(body.ordered);
  const outstanding = whole(body.outstanding_count);
  if (
    vendor === undefined ||
    intakeId === undefined ||
    code === undefined ||
    request === undefined ||
    hub === undefined ||
    !isOneOf(RECEIVING_MODES, body.receiving_mode) ||
    closedAt === undefined ||
    closedBy === undefined ||
    note === undefined ||
    received === undefined ||
    ordered === undefined ||
    outstanding === undefined ||
    outstanding < 1
  ) {
    return undefined;
  }
  return {
    intake_id: intakeId,
    intake_code: code,
    pickup_request_id: request,
    responsible_hub_id: hub,
    receiving_mode: body.receiving_mode,
    vendor_name: vendor,
    closed_at: closedAt,
    closed_by: closedBy,
    exception_note: note,
    received,
    ordered,
    outstanding_count: outstanding,
  };
}

export function parseClosedExceptionPage(
  body: unknown,
): WorkListPageView<ClosedExceptionView> | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const next = nextTokenOf(body.next_page_token);
  if (next === undefined) return undefined;
  const items: ClosedExceptionView[] = [];
  const seen = new Set<string>();
  for (const entry of body.items as unknown[]) {
    const item = parseClosedException(entry);
    if (item === undefined || seen.has(item.intake_id.toLowerCase())) return undefined;
    seen.add(item.intake_id.toLowerCase());
    items.push(item);
  }
  return { items, nextPageToken: next };
}

// ---- The summary of a closed vendor -------------------------------------------------------------------------------------------------------------

export interface SummaryOrderView {
  readonly id: string;
  readonly code: string;
  readonly recipient_name: string;
  readonly service_area: string;
  readonly size_class: SizeClass | null;
  /** Present only where the reader's own pricing grant reaches the hub (OB-S1-155): absent is not zero. */
  readonly locked_price: MoneyView | null;
  /** What the order costs now: the locked price and the approved debits and credits of changes of address (5.123.0). Present exactly where `locked_price` is. The amount owed is this one; the locked price is the first. */
  readonly price_in_force: MoneyView | null;
  /** Who pays what of the price (D-S7-10): present where the price is, absent where it is not. */
  readonly payer_allocation: AllocationView | null;
  readonly commercial_state: string;
}

export interface SummaryView {
  readonly intake_id: string;
  readonly pickup_request_id: string;
  readonly closed_at: string;
  /** 1 for a vendor closed once; each reopen and new close makes the next (D-CL9). */
  readonly version: number;
  readonly orders: readonly SummaryOrderView[];
}

export function parseSummary(body: unknown): SummaryView | undefined {
  if (!isRecord(body) || !Array.isArray(body.orders) || body.orders.length > MAX_COUNT)
    return undefined;
  const intakeId = uuidOf(body.intake_id);
  const request = uuidOf(body.pickup_request_id);
  const closedAt = instantOf(body.closed_at);
  const version = body.version;
  if (intakeId === undefined || request === undefined || closedAt === undefined) return undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
    return undefined;
  const orders: SummaryOrderView[] = [];
  const seen = new Set<string>();
  for (const entry of body.orders as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.id);
    const code = codeOf(entry.code);
    const name = lineOf(entry.recipient_name);
    const area = lineOf(entry.service_area);
    const size = optional(entry.size_class, (value) =>
      isOneOf(SIZE_CLASSES, value) ? value : undefined,
    );
    const price = optional(entry.locked_price, parseMoney);
    const inForce = optional(entry.price_in_force, parseMoney);
    const allocation = optional(entry.payer_allocation, parseAllocation);
    const state = lineOf(entry.commercial_state);
    if (
      id === undefined ||
      code === undefined ||
      name === undefined ||
      area === undefined ||
      size === undefined ||
      price === undefined ||
      inForce === undefined ||
      allocation === undefined ||
      state === undefined ||
      seen.has(id.toLowerCase())
    ) {
      return undefined;
    }
    seen.add(id.toLowerCase());
    orders.push({
      id,
      code,
      recipient_name: name,
      service_area: area,
      size_class: size,
      locked_price: price,
      // An answer that predates the field (or a price not shown) has no price in force: the locked price is then what is owed.
      price_in_force: inForce ?? price,
      payer_allocation: allocation,
      commercial_state: state,
    });
  }
  return {
    intake_id: intakeId,
    pickup_request_id: request,
    closed_at: closedAt,
    version,
    orders,
  };
}

// ---- The payer corrections ----------------------------------------------------------------------------------------------------------------------

export interface CorrectionView {
  readonly id: string;
  readonly order_id: string;
  readonly order_code: string | null;
  readonly state: CorrectionState;
  readonly requested_by: string;
  readonly requested_by_name: string | null;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  /** How the price was shared before: actual amounts, as the order kept them. */
  readonly previous_allocation: AllocationView;
  /** What was asked for, as an intent and the numbers that go with it. */
  readonly proposed: PayerChoiceView;
  /** What the proposal comes to, in actual amounts, calculated by the server. */
  readonly proposed_allocation: AllocationView | null;
  readonly proposed_commercial_state: GateState | null;
  readonly order_commercial_state: string | null;
  /** The locked price, unchanged by any correction. */
  readonly total: MoneyView | null;
  readonly resulting_allocation: AllocationView | null;
  readonly resulting_commercial_state: string | null;
  /** What became of the notice an approval wrote to the recipient whose portion it moved, read beside the correction (5.124.0). */
  readonly notices: readonly TermsNoticeView[];
  readonly note: string | null;
  readonly created_at: string | null;
  readonly decided_at: string | null;
  /** What a checker decides on beside the correction (contract 5.209.0): told by the detail read of a correction that waits and by the answer of a record of an agreement; absent otherwise. Staff only. */
  readonly decision_facts?: CorrectionFactsView;
  /** What the approval rested on, kept as it stood at the decision (contract 5.209.0; staff only): absent for a decision made before it was kept, for a rejection and for a correction that waits. */
  readonly decision_evidence?: EvidenceView;
}

export function parseCorrection(body: unknown): CorrectionView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const orderId = uuidOf(body.order_id);
  const orderCode = optional(body.order_code, codeOf);
  const requestedBy = uuidOf(body.requested_by);
  const requestedByName = optional(body.requested_by_name, lineOf);
  const approvedBy = optional(body.approved_by, uuidOf);
  const approvedByName = optional(body.approved_by_name, lineOf);
  const previous = parseAllocation(body.previous_allocation);
  const proposed = parsePayerChoice(body.proposed);
  const proposedAllocation = optional(body.proposed_allocation, parseAllocation);
  const proposedState = optional(body.proposed_commercial_state, (value) =>
    isOneOf(GATE_STATES, value) ? value : undefined,
  );
  const orderState = optional(body.order_commercial_state, lineOf);
  const total = optional(body.total, parseMoney);
  const resulting = optional(body.resulting_allocation, parseAllocation);
  const resultingState = optional(body.resulting_commercial_state, lineOf);
  const notices = parseNotices(body.notices);
  const note = optional(body.note, noteOf);
  const createdAt = optional(body.created_at, instantOf);
  const decidedAt = optional(body.decided_at, instantOf);
  const facts =
    body.decision_facts === undefined ? null : parseCorrectionFacts(body.decision_facts);
  const evidence =
    body.decision_evidence === undefined ? null : parseEvidence(body.decision_evidence);
  if (
    id === undefined ||
    facts === undefined ||
    evidence === undefined ||
    notices === undefined ||
    orderId === undefined ||
    orderCode === undefined ||
    requestedBy === undefined ||
    requestedByName === undefined ||
    approvedBy === undefined ||
    approvedByName === undefined ||
    previous === undefined ||
    proposed === undefined ||
    proposedAllocation === undefined ||
    proposedState === undefined ||
    orderState === undefined ||
    total === undefined ||
    resulting === undefined ||
    resultingState === undefined ||
    note === undefined ||
    createdAt === undefined ||
    decidedAt === undefined ||
    !isOneOf(CORRECTION_STATES, body.state)
  ) {
    return undefined;
  }
  // A correction that was decided says by whom and when, and one that was not says neither.
  if (body.state === 'REQUESTED' && (decidedAt !== null || resulting !== null)) return undefined;
  if (body.state === 'APPROVED' && resulting === null) return undefined;
  // The facts are of a correction that waits, and what an approval rested on is of one that was approved: the answer says one thing.
  if (facts !== null && body.state !== 'REQUESTED') return undefined;
  if (evidence !== null && body.state !== 'APPROVED') return undefined;
  return {
    id,
    order_id: orderId,
    order_code: orderCode,
    state: body.state,
    requested_by: requestedBy,
    requested_by_name: requestedByName,
    approved_by: approvedBy,
    approved_by_name: approvedByName,
    previous_allocation: previous,
    proposed,
    proposed_allocation: proposedAllocation,
    proposed_commercial_state: proposedState,
    order_commercial_state: orderState,
    total,
    resulting_allocation: resulting,
    resulting_commercial_state: resultingState,
    notices,
    note,
    created_at: createdAt,
    decided_at: decidedAt,
    ...(facts === null ? {} : { decision_facts: facts }),
    ...(evidence === null ? {} : { decision_evidence: evidence }),
  };
}

export function parseCorrectionPage(body: unknown): WorkListPageView<CorrectionView> | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const next = nextTokenOf(body.next_page_token);
  if (next === undefined) return undefined;
  const items: CorrectionView[] = [];
  const seen = new Set<string>();
  for (const entry of body.items as unknown[]) {
    const item = parseCorrection(entry);
    if (item === undefined || seen.has(item.id.toLowerCase())) return undefined;
    seen.add(item.id.toLowerCase());
    items.push(item);
  }
  return { items, nextPageToken: next };
}

// ---- A zone the officer is asked to choose ------------------------------------------------------------------------------------------------------

/** A zone an address matched with another: the officer chooses one and says why. The API names them in the refusal (`details.candidates`); the portal reads no list of zones. */
export interface ZoneCandidateView {
  readonly zone_id: string;
  readonly name: string;
}

export function parseCandidates(value: unknown): readonly ZoneCandidateView[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CANDIDATES)
    return undefined;
  const seen = new Set<string>();
  const found: ZoneCandidateView[] = [];
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.zone_id);
    const name = lineOf(entry.name);
    if (id === undefined || name === undefined || seen.has(id.toLowerCase())) return undefined;
    seen.add(id.toLowerCase());
    found.push({ zone_id: id, name });
  }
  return found;
}

/** The most zones a hub's list may name before it is not a list a person can choose from: more is an answer that is not the API's. */
const MAX_ZONES = 200;

/**
 * The zones of the hub an intake belongs to (`listDestinationZones`, D-S7-5): `{ zone_id, name }` for each active zone and nothing else, in the order the server gave. A hub with no zone is an empty list (the form
 * then has nothing to offer and says what it said before); a list that is not the list, a zone with no usable identifier or name, or the same zone twice is not the API's answer.
 */
export function parseZoneList(value: unknown): readonly ZoneCandidateView[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.items) || value.items.length > MAX_ZONES) {
    return undefined;
  }
  const seen = new Set<string>();
  const found: ZoneCandidateView[] = [];
  for (const entry of value.items as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const id = uuidOf(entry.zone_id);
    const name = lineOf(entry.name);
    if (id === undefined || name === undefined || seen.has(id.toLowerCase())) return undefined;
    seen.add(id.toLowerCase());
    found.push({ zone_id: id, name });
  }
  return found;
}

/** Contract types the guards above are held to by `test/hub-orders-contract.test.ts`. */
export type ContractSchemas = components['schemas'];

// ---- A change of where a confirmed order goes (S1.39g, contract 5.123.0) ---------------------------------------------------------------------------

export const TERMS_KINDS = ['ROUTE_ONLY', 'REPRICE'] as const;
export const TERMS_VIEWS = ['REQUESTED', 'APPROVED', 'REJECTED', 'all'] as const;
export type TermsKind = (typeof TERMS_KINDS)[number];
export type TermsFilter = (typeof TERMS_VIEWS)[number];

/** A route, its address, its price and how the price is shared, in actual amounts as the server gave them: the portal works out none of it. */
export interface TermsSideView {
  readonly zone_name: string;
  readonly service_area: string;
  readonly address: string;
  readonly landmark: string | null;
  readonly price: MoneyView;
  readonly payer_allocation: AllocationView;
  readonly commercial_state: GateState;
}

/** Who an approval's notice was for, and what became of it (the contract's `OrderTermsNotice`, 5.124.0): never a number, a text or a code. */
export const NOTICE_AUDIENCES = ['SENDER', 'RECIPIENT'] as const;
export const NOTICE_OUTCOMES = ['WAITING', 'SENT', 'DELIVERED', 'HELD', 'FAILED'] as const;
export const NOTICE_HELD_REASONS = [
  'KILL_SWITCH',
  'NUMBER_LIMIT',
  'DAY_LIMIT',
  'WINDOW_LIMIT',
  'DESTINATION_NOT_ALLOWED',
  'DESTINATION_REFUSED',
  'NO_DESTINATION',
  'OVERTAKEN',
  'WORDING_NOT_APPROVED',
] as const;
export interface TermsNoticeView {
  readonly audience: (typeof NOTICE_AUDIENCES)[number];
  readonly channel: 'SMS' | 'FEED' | null;
  readonly outcome: (typeof NOTICE_OUTCOMES)[number];
  readonly held_reason: (typeof NOTICE_HELD_REASONS)[number] | null;
}

/** At most one notice for each party over each channel, and a few of them: a longer list is not what the API sends. */
const MAX_NOTICES = 8;

function parseNotices(body: unknown): readonly TermsNoticeView[] | undefined {
  if (!Array.isArray(body) || body.length > MAX_NOTICES) return undefined;
  const notices: TermsNoticeView[] = [];
  for (const entry of body as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const { audience, channel, outcome, held_reason: reason } = entry;
    if (
      !isOneOf(NOTICE_AUDIENCES, audience) ||
      !isOneOf(NOTICE_OUTCOMES, outcome) ||
      (channel !== null && channel !== 'SMS' && channel !== 'FEED') ||
      (reason !== null && !isOneOf(NOTICE_HELD_REASONS, reason))
    ) {
      return undefined;
    }
    // A reason is told for a held notice and for nothing else: the answer says one thing.
    if ((outcome === 'HELD') !== (reason !== null)) return undefined;
    notices.push({ audience, channel, outcome, held_reason: reason });
  }
  return notices;
}

export interface TermsChangeView {
  readonly id: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly kind: TermsKind;
  readonly state: CorrectionState;
  /** The day the change moves the order's delivery to, as the API said it (`2026-12-28`); null when the day does not move. **A checker who approves a change that moves the day sees it** (B9-08). */
  readonly new_committed_date: string | null;
  readonly requested_by: string;
  readonly requested_by_name: string | null;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  readonly previous: TermsSideView;
  readonly proposed: TermsSideView;
  /** The debit (positive) or the credit (negative) of the proposal against the price in force, in pesewas, signed as the server said it. */
  readonly price_delta_minor: number;
  /** What a checker names to approve: the digest of the terms that were read. */
  readonly reviewed_terms: string;
  readonly notice_required: boolean;
  /** What became of the notices an approval wrote, read beside the change (5.124.0). */
  readonly notices: readonly TermsNoticeView[];
  readonly resulting_allocation: AllocationView | null;
  readonly resulting_commercial_state: string | null;
  readonly note: string;
  readonly decision_note: string | null;
  readonly created_at: string;
  readonly decided_at: string | null;
  /**
   * What the checker decides the change on, beside it (contract 5.201.0; Batch 14, item 06): told by the detail read of a change that waits and by nothing else, so **null is "the API did not give them"**
   * (a list, a decided change, or a read that could not make them), never a fact. The page says it is unavailable and offers to read again; it works out none of them.
   */
  readonly decision_facts: DecisionFactsView | null;
  /** What an approval of a repricing rested on, kept as it stood at the decision (contract 5.209.0; staff only): absent for a decision made before it was kept. */
  readonly decision_evidence?: EvidenceView;
}

/** What the recipient's agreement to a payer correction is, as the API tells it now (contract 5.209.0): the states a correction's approval can find. */
export const CORRECTION_AGREEMENT_STATES = [
  'NOT_NEEDED',
  'GIVEN',
  'PRICE_REFUSED',
  'MISSING',
] as const;
export type CorrectionAgreementState = (typeof CORRECTION_AGREEMENT_STATES)[number];

/** The facts a checker decides a payer correction on (contract 5.209.0), as the API told them: what each payer has agreed, never a number, a name or an address of the recipient. */
export interface CorrectionFactsView {
  readonly recipient_agreement: {
    readonly state: CorrectionAgreementState;
    /** What the recipient agreed to pay, in pesewas: told where an agreement stands. */
    readonly amount_due_minor?: number;
    /** Present only where `GIVEN`: how the officer received it, who recorded it and when. */
    readonly recorded?: {
      readonly channel: AgreementChannel;
      readonly recorded_by: string;
      readonly recorded_by_name: string | null;
      readonly recorded_at: string;
    };
  };
  /** `REQUIRED` where the approval raises the Vendor's own share: the decision then names who consented and over which channel. */
  readonly vendor_consent: 'NOT_NEEDED' | 'REQUIRED';
}

function parseCorrectionFacts(body: unknown): CorrectionFactsView | undefined {
  if (!isRecord(body) || !isRecord(body.recipient_agreement)) return undefined;
  const agreement = body.recipient_agreement;
  const amount = agreement.amount_due === undefined ? null : parseSignedMoney(agreement.amount_due);
  if (
    !isOneOf(CORRECTION_AGREEMENT_STATES, agreement.state) ||
    amount === undefined ||
    (body.vendor_consent !== 'NOT_NEEDED' && body.vendor_consent !== 'REQUIRED')
  ) {
    return undefined;
  }
  // What was agreed is told for an agreement that stands, and for no other.
  if (agreement.state !== 'GIVEN' && (amount !== null || agreement.recorded !== undefined)) {
    return undefined;
  }
  let recording: NonNullable<CorrectionFactsView['recipient_agreement']['recorded']> | null = null;
  if (agreement.recorded !== undefined) {
    const made = agreement.recorded;
    if (!isRecord(made)) return undefined;
    const recorder = uuidOf(made.recorded_by);
    const name =
      made.recorded_by_name === undefined ? null : optional(made.recorded_by_name, lineOf);
    const at = instantOf(made.recorded_at);
    if (
      !isOneOf(AGREEMENT_CHANNELS, made.channel) ||
      recorder === undefined ||
      name === undefined ||
      at === undefined
    ) {
      return undefined;
    }
    recording = {
      channel: made.channel,
      recorded_by: recorder,
      recorded_by_name: name,
      recorded_at: at,
    };
  }
  return {
    recipient_agreement: {
      state: agreement.state,
      ...(amount === null ? {} : { amount_due_minor: amount }),
      ...(recording === null ? {} : { recorded: recording }),
    },
    vendor_consent: body.vendor_consent,
  };
}

/**
 * What a decision rested on, kept as it stood at the decision (contract 5.209.0; staff only): the recipient's agreement that stood for the amount the approval gave them (a call's or an officer's record) and the
 * Vendor's consent, each only where that payer's own share rose, so that a payer that needed nothing is null. Never worked out again from today's facts.
 */
export interface EvidenceView {
  readonly recipient_agreement: {
    readonly source: 'CALL' | 'RECORDED';
    /** What the recipient agreed to pay, in pesewas. */
    readonly amount_due_minor: number;
    readonly service_date?: string;
    /** How the officer received a recorded agreement; a call has none. */
    readonly channel?: AgreementChannel;
    readonly recorded_by: string | null;
    readonly recorded_by_name: string | null;
    readonly recorded_at: string | null;
  } | null;
  readonly vendor_consent: {
    readonly channel: ConsentChannel;
    readonly given_by: string;
    readonly recorded_by: string | null;
    readonly recorded_by_name: string | null;
    readonly recorded_at: string | null;
  } | null;
}

function parseEvidence(body: unknown): EvidenceView | undefined {
  if (!isRecord(body) || !('recipient_agreement' in body) || !('vendor_consent' in body)) {
    return undefined;
  }
  let recipient: EvidenceView['recipient_agreement'] = null;
  if (body.recipient_agreement !== null) {
    const given = body.recipient_agreement;
    if (!isRecord(given)) return undefined;
    const amount = parseSignedMoney(given.amount_due);
    const day = given.service_date === undefined ? null : dayOf(given.service_date);
    const by = optional(given.recorded_by, uuidOf);
    const name =
      given.recorded_by_name === undefined ? null : optional(given.recorded_by_name, lineOf);
    const at = optional(given.recorded_at, instantOf);
    if (
      (given.source !== 'CALL' && given.source !== 'RECORDED') ||
      given.agreed_by !== 'RECIPIENT' ||
      amount === undefined ||
      day === undefined ||
      by === undefined ||
      name === undefined ||
      at === undefined ||
      (given.channel !== undefined && !isOneOf(AGREEMENT_CHANNELS, given.channel))
    ) {
      return undefined;
    }
    recipient = {
      source: given.source,
      amount_due_minor: amount,
      ...(day === null ? {} : { service_date: day }),
      ...(given.channel === undefined ? {} : { channel: given.channel }),
      recorded_by: by,
      recorded_by_name: name,
      recorded_at: at,
    };
  }
  let vendor: EvidenceView['vendor_consent'] = null;
  if (body.vendor_consent !== null) {
    const given = body.vendor_consent;
    if (!isRecord(given)) return undefined;
    const who = lineOf(given.given_by);
    const by = optional(given.recorded_by, uuidOf);
    const name =
      given.recorded_by_name === undefined ? null : optional(given.recorded_by_name, lineOf);
    const at = optional(given.recorded_at, instantOf);
    if (
      !isOneOf(CONSENT_CHANNELS, given.channel) ||
      who === undefined ||
      by === undefined ||
      name === undefined ||
      at === undefined
    ) {
      return undefined;
    }
    vendor = {
      channel: given.channel,
      given_by: who,
      recorded_by: by,
      recorded_by_name: name,
      recorded_at: at,
    };
  }
  return { recipient_agreement: recipient, vendor_consent: vendor };
}

export const AGREEMENT_STATES = [
  'NOT_NEEDED',
  'GIVEN',
  'PRICE_REFUSED',
  'DECLINED',
  'SPOKEN_BY_RECEIVER',
  'MISSING',
] as const;
export const LAST_DAY_UNKNOWN = ['WINDOW_UNSET', 'WINDOW_INVALID', 'NO_PROMISE'] as const;
export type LastDayUnknown = (typeof LAST_DAY_UNKNOWN)[number];
export type AgreementState = (typeof AGREEMENT_STATES)[number];
/** How an officer received the recipient's agreement they recorded (contract 5.208.0): each as it was, and never the one told as the other. */
export const AGREEMENT_CHANNELS = ['PHONE_CALL', 'WHATSAPP'] as const;
export type AgreementChannel = (typeof AGREEMENT_CHANNELS)[number];

/** The facts a checker decides on, as the API told them: days, a draft and what the recipient agreed, never a number, a name or an address. */
export interface DecisionFactsView {
  readonly original_promise: string | null;
  readonly last_new_day: string | null;
  /** Why the last day could not be worked out (contract 5.202.0): told only where `last_new_day` is null. */
  readonly last_new_day_unknown?: LastDayUnknown;
  readonly draft: {
    readonly code: string;
    readonly service_date: string;
    readonly state: string;
  } | null;
  readonly recipient_agreement: {
    readonly state: AgreementState;
    readonly agreed_by?: 'RECIPIENT' | 'DESIGNATED_RECEIVER';
    /** What the recipient agreed to pay, in pesewas. */
    readonly amount_due_minor?: number;
    readonly service_date?: string;
    /**
     * Present only where the agreement is the one an officer recorded (contract 5.208.0): how it was received, who recorded it and when. **Absent, it is the agreement a call carries, or unknown, and is never told as a
     * recording.** Staff only.
     */
    readonly recorded?: {
      readonly channel: AgreementChannel;
      readonly recorded_by: string;
      readonly recorded_by_name: string | null;
      readonly recorded_at: string;
    };
  };
}

function parseDecisionFacts(body: unknown): DecisionFactsView | undefined {
  if (!isRecord(body)) return undefined;
  const original = optional(body.original_promise, dayOf);
  const last = optional(body.last_new_day, dayOf);
  const agreement = body.recipient_agreement;
  if (
    original === undefined ||
    last === undefined ||
    !('original_promise' in body) ||
    !('last_new_day' in body) ||
    !('draft' in body) ||
    !isRecord(agreement) ||
    !isOneOf(AGREEMENT_STATES, agreement.state)
  ) {
    return undefined;
  }
  let draft: DecisionFactsView['draft'] = null;
  if (body.draft !== null) {
    if (!isRecord(body.draft)) return undefined;
    const code = codeOf(body.draft.code);
    const day = dayOf(body.draft.service_date);
    const state = lineOf(body.draft.state);
    if (code === undefined || day === undefined || state === undefined) return undefined;
    draft = { code, service_date: day, state };
  }
  const by =
    agreement.agreed_by === undefined
      ? null
      : agreement.agreed_by === 'RECIPIENT' || agreement.agreed_by === 'DESIGNATED_RECEIVER'
        ? agreement.agreed_by
        : undefined;
  const amount = agreement.amount_due === undefined ? null : parseSignedMoney(agreement.amount_due);
  const agreedDay = agreement.service_date === undefined ? null : dayOf(agreement.service_date);
  if (by === undefined || amount === undefined || agreedDay === undefined) return undefined;
  // Why no last day can be told is told for a last day that is not told, and for no other.
  const unknown = body.last_new_day_unknown;
  if (unknown !== undefined && (!isOneOf(LAST_DAY_UNKNOWN, unknown) || last !== null))
    return undefined;
  // What was agreed is told for an agreement that exists, and for no other: the answer says one thing.
  const recorded = agreement.state === 'GIVEN' || agreement.state === 'SPOKEN_BY_RECEIVER';
  if (!recorded && (by !== null || amount !== null || agreedDay !== null)) return undefined;
  // How an officer recorded the agreement (contract 5.208.0): told for an agreement that stands, whole and as it was, and for no other. A member that is half there is not a recording.
  let recording: NonNullable<DecisionFactsView['recipient_agreement']['recorded']> | null = null;
  if (agreement.recorded !== undefined) {
    const made = agreement.recorded;
    if (agreement.state !== 'GIVEN' || !isRecord(made)) return undefined;
    const recorder = uuidOf(made.recorded_by);
    const name =
      made.recorded_by_name === undefined ? null : optional(made.recorded_by_name, lineOf);
    const at = instantOf(made.recorded_at);
    if (
      !isOneOf(AGREEMENT_CHANNELS, made.channel) ||
      recorder === undefined ||
      name === undefined ||
      at === undefined
    ) {
      return undefined;
    }
    recording = {
      channel: made.channel,
      recorded_by: recorder,
      recorded_by_name: name,
      recorded_at: at,
    };
  }
  return {
    original_promise: original,
    last_new_day: last,
    ...(unknown === undefined ? {} : { last_new_day_unknown: unknown }),
    draft,
    recipient_agreement: {
      state: agreement.state,
      ...(by === null ? {} : { agreed_by: by }),
      ...(amount === null ? {} : { amount_due_minor: amount }),
      ...(agreedDay === null ? {} : { service_date: agreedDay }),
      ...(recording === null ? {} : { recorded: recording }),
    },
  };
}

/** The pesewas of a debit or a credit: a whole number, either sign, and bounded. */
function signedPesewas(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= 2_000_000_000
    ? value
    : undefined;
}

function parseTermsSide(body: unknown): TermsSideView | undefined {
  if (!isRecord(body) || !isRecord(body.destination_zone_snapshot)) return undefined;
  const zone = body.destination_zone_snapshot;
  const name = lineOf(zone.zone_name);
  const area = lineOf(zone.service_area);
  if (zone.scope !== 'SERVICE_AREA' || name === undefined || area === undefined) return undefined;
  if (!isRecord(body.location)) return undefined;
  const address = noteOf(body.location.address);
  const landmark = optional(body.location.landmark, lineOf);
  const price = parseMoney(body.price);
  const allocation = parseAllocation(body.payer_allocation);
  if (
    address === undefined ||
    landmark === undefined ||
    price === undefined ||
    allocation === undefined ||
    !isOneOf(GATE_STATES, body.commercial_state)
  ) {
    return undefined;
  }
  return {
    zone_name: name,
    service_area: area,
    address,
    landmark,
    price,
    payer_allocation: allocation,
    commercial_state: body.commercial_state,
  };
}

export function parseTermsChange(body: unknown): TermsChangeView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const orderId = uuidOf(body.order_id);
  const orderCode = codeOf(body.order_code);
  const requestedBy = uuidOf(body.requested_by);
  const requestedByName = optional(body.requested_by_name, lineOf);
  const approvedBy = optional(body.approved_by, uuidOf);
  const approvedByName = optional(body.approved_by_name, lineOf);
  const previous = parseTermsSide(body.previous);
  const proposed = parseTermsSide(body.proposed);
  const delta = isRecord(body.proposed) ? parseSignedMoney(body.proposed.price_delta) : undefined;
  // The member is required of every change (a null says the day does not move): a body that leaves it out is not read as one that keeps the day.
  const newDay =
    'new_committed_date' in body ? optional(body.new_committed_date, dayOf) : undefined;
  const reviewed = tokenOf(body.reviewed_terms);
  const notices = parseNotices(body.notices);
  const resulting = optional(body.resulting_allocation, parseAllocation);
  const resultingState = optional(body.resulting_commercial_state, lineOf);
  const note = noteOf(body.note);
  const decisionNote = optional(body.decision_note, noteOf);
  const createdAt = instantOf(body.created_at);
  const decidedAt = optional(body.decided_at, instantOf);
  const facts = body.decision_facts === undefined ? null : parseDecisionFacts(body.decision_facts);
  const evidence =
    body.decision_evidence === undefined ? null : parseEvidence(body.decision_evidence);
  if (
    id === undefined ||
    facts === undefined ||
    evidence === undefined ||
    notices === undefined ||
    orderId === undefined ||
    orderCode === undefined ||
    requestedBy === undefined ||
    requestedByName === undefined ||
    approvedBy === undefined ||
    approvedByName === undefined ||
    previous === undefined ||
    proposed === undefined ||
    delta === undefined ||
    newDay === undefined ||
    reviewed === undefined ||
    typeof body.notice_required !== 'boolean' ||
    resulting === undefined ||
    resultingState === undefined ||
    note === undefined ||
    decisionNote === undefined ||
    createdAt === undefined ||
    decidedAt === undefined ||
    !isOneOf(TERMS_KINDS, body.kind) ||
    !isOneOf(CORRECTION_STATES, body.state)
  ) {
    return undefined;
  }
  // A route that keeps the price moves no money, and the notice is for a price that moves: the answer says one thing.
  if (body.kind === 'ROUTE_ONLY' && delta !== 0) return undefined;
  // A change that moves the day is a repricing for the day (the database classifies it so), never a route that keeps the price.
  if (body.kind === 'ROUTE_ONLY' && newDay !== null) return undefined;
  if (body.notice_required !== (delta !== 0)) return undefined;
  if (body.state === 'REQUESTED' && (decidedAt !== null || resulting !== null)) return undefined;
  if (body.state === 'APPROVED' && resulting === null) return undefined;
  return {
    id,
    order_id: orderId,
    order_code: orderCode,
    kind: body.kind,
    state: body.state,
    new_committed_date: newDay,
    requested_by: requestedBy,
    requested_by_name: requestedByName,
    approved_by: approvedBy,
    approved_by_name: approvedByName,
    previous,
    proposed,
    price_delta_minor: delta,
    reviewed_terms: reviewed,
    notice_required: body.notice_required,
    notices,
    resulting_allocation: resulting,
    resulting_commercial_state: resultingState,
    note,
    decision_note: decisionNote,
    created_at: createdAt,
    decided_at: decidedAt,
    decision_facts: facts,
    ...(evidence === null ? {} : { decision_evidence: evidence }),
  };
}

function parseSignedMoney(body: unknown): number | undefined {
  if (!isRecord(body) || body.currency !== 'GHS') return undefined;
  return signedPesewas(body.amount_minor);
}

export function parseTermsChangePage(body: unknown): WorkListPageView<TermsChangeView> | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const next = nextTokenOf(body.next_page_token);
  if (next === undefined) return undefined;
  const items: TermsChangeView[] = [];
  const seen = new Set<string>();
  for (const entry of body.items as unknown[]) {
    const item = parseTermsChange(entry);
    if (item === undefined || seen.has(item.id.toLowerCase())) return undefined;
    seen.add(item.id.toLowerCase());
    items.push(item);
  }
  return { items, nextPageToken: next };
}

// ---- What a payer's own share does in a change, and the consent a rise needs (the review of Batch 11, finding D) -------------------------------------

/**
 * Which way a payer's own share goes between the terms in force and the terms proposed. It is said **by comparing the two whole numbers of pesewas the API gave for that payer** and never by working an
 * amount out: the difference of the price is the API's (`price_delta_minor`), the share of each payer is the API's, and what the page may do is word the one against the other (and offer, on a rise, what the
 * rise needs).
 */
export type ShareMove = 'rises' | 'falls' | 'stays';

export function shareMove(before: number, after: number): ShareMove {
  return after > before ? 'rises' : after < before ? 'falls' : 'stays';
}

/** How the share of each payer moves in a change, from the two sides the API gave. */
export function shareMovesOf(change: Pick<TermsChangeView, 'previous' | 'proposed'>): {
  readonly sender: ShareMove;
  readonly recipient: ShareMove;
} {
  return {
    sender: shareMove(
      change.previous.payer_allocation.sender_minor,
      change.proposed.payer_allocation.sender_minor,
    ),
    recipient: shareMove(
      change.previous.payer_allocation.recipient_minor,
      change.proposed.payer_allocation.recipient_minor,
    ),
  };
}

/** The consent of the sender to a share that grows, as a decision carries it (`OrderTermsChangeDecision.vendor_consent`): how it was given and who gave it, both the officer's own entry and never a default. */
export type VendorConsentBody = NonNullable<
  ContractSchemas['OrderTermsChangeDecision']['vendor_consent']
>;

/**
 * The channels a consent can be given over, in the contract's own words (`PORTAL`, `PHONE`, `WHATSAPP`, `SMS`): the type is the generated client's, so that a channel the contract adds is a compile error where
 * the words for it are written (`CONSENT_CHANNEL_WORDS`, a `Record` of the type), and a channel it takes away is one too.
 */
export type ConsentChannel = VendorConsentBody['channel'];
export const CONSENT_CHANNELS = [
  'PORTAL',
  'PHONE',
  'WHATSAPP',
  'SMS',
] as const satisfies readonly ConsentChannel[];
