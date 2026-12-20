import { calendarDateOf, parseLocation, type LocationView } from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, lineOf, uuidOf } from '../staff/staff-shape';
import { maskPhoneNumbers } from './mask-numbers';

/**
 * What the planning screens (SLICE-002, E3: R9 the ready pool, R10 the run builder, R11 the day's runs) believe of an answer, judged field by field before anything is drawn, as the pickup, manifest and
 * confirmation screens' are. The types are the contract's, narrowed to the fields a screen reads; a field the contract adds and this does not read goes nowhere, and an answer that is not the API's is refused
 * whole. `test/dispatch-planning-contract.test.ts` holds every enumeration below to the contract.
 *
 * **Three rules the judges hold, not the pages.**
 * 1. **A staff list shows no full number, and no hint of one.** The pool item's card is **either form the contract allows** (5.193.0): the whole `DeliveryCard`, number included, or the `MaskedDeliveryCard`,
 *    which has the number as a hint and none in full. `parsePoolCard` reads the members both forms have and **neither the number nor the hint**, so a masked answer is read as the full one is, no page can
 *    draw either, and the visit is the server's `visit_key` (a number alone makes no visit).
 * 2. **The list of runs carries a summary, never a total it does not have.** A run of the list has its parcel count and nothing of its visits, approval or collection: `RunSummaryView` has no field for them,
 *    so approval is never inferred from `DRAFT`, and a count the list did not state is `null` and never 0.
 * 3. **A refusal of a creation names its parcels by position** (`/order_ids/3`), which `creationConflictsOf` reads from the error body (the generic failure keeps only the place and the rule), together with the
 *    run and stop that already hold a parcel where the caller's scope reaches them.
 *
 * **The free text of a parcel is judged too (B9-07).** A name, a sender, an address, a landmark and a note are words a person typed, and a number typed into them is no less a number: the judges apply the
 * API's own rule (`maskPhoneNumbers`, `mask-numbers.ts`) to every one of them, so that what a screen draws, a draft keeps, a label says and a dialog asks is already masked, and no screen can build text from
 * a raw field. Codes, zone names, dates and prices are not free text and are not touched; the identifiers a save sends are never masked.
 */

export const POOL_COMMERCIAL_STATES = ['CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE'] as const;
/** A parcel of the pool is waiting for its call or has been confirmed: every other outcome holds it out of the pool. */
export const POOL_CONFIRMATION_STATES = ['AWAITING_ATTEMPT', 'CONFIRMED'] as const;
export type PoolConfirmationState = (typeof POOL_CONFIRMATION_STATES)[number];
export const PRIORITY_FACTS = ['overdue_recovery', 'premium', 'batch_day', 'postponed'] as const;
export type PriorityFact = (typeof PRIORITY_FACTS)[number];
export const SIZE_CLASSES = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];
export const HANDLING_FLAGS = ['HIGH_VALUE', 'SERIALIZED_GOODS'] as const;
export type HandlingFlag = (typeof HANDLING_FLAGS)[number];

/** The states of a delivery run, as the list can be narrowed to them (the contract's `state` parameter of `listDeliveryRuns`). */
export const RUN_LIST_STATES = [
  'DRAFT',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type RunListState = (typeof RUN_LIST_STATES)[number];

/** The rules a refused list of orders can name, each at the place of its order (`/order_ids/N`). */
export const CREATION_RULES = [
  'duplicate',
  'not_available',
  'hub_mismatch',
  'not_awaiting_dispatch',
  'held',
  'held_to_next_day',
  'not_commercially_cleared',
  'date_mismatch',
  'already_on_a_run',
] as const;
export type CreationRule = (typeof CREATION_RULES)[number];

/**
 * The rule by which the API refuses a whole save when a parcel is no longer as the planner reviewed it (`reviewed`, contract 5.192.0; `STATE_CONFLICT`): each parcel that changed is named at its place in `order_ids`.
 * It is no rule of an ineligible parcel (`CREATION_RULES`: those say the parcel cannot be planned), and it says nothing of what changed.
 */
export const PARCEL_CHANGED = 'parcel_changed';

/** A run holds at most 64 parcels: a technical limit of the contract (`DeliveryRunCreate.order_ids`), never a rider's capacity. */
export const MAX_RUN_PARCELS = 64;
/** The longest reason the contract takes for leaving a higher-priority parcel of a zone in the pool. */
export const MAX_PRIORITY_REASON = 500;
/** The most the pool and the list of runs give a page (the contract's `PageSize`). */
export const POOL_PAGE_SIZE = 100;

/**
 * The fields each judge reads of each schema, held to the contract by `test/dispatch-planning-contract.test.ts`: the answer's required fields are the ones it requires, and every field it reads is a field of
 * the schema. The delivery card, in either form, is read **without its number or its hint, its payer and its amount**, which a pool never draws, so only the first rule is held for it.
 */
export const PLANNING_FIELDS = {
  ReadyPoolOrder: {
    required: [
      'order_id',
      'responsible_hub_id',
      'commercial_state',
      'confirmation_state',
      'card',
      'zone',
      'visit_key',
      'visit_size',
      'priority',
      'revision',
    ],
    optional: ['suggested_position'],
    enums: {
      commercial_state: POOL_COMMERCIAL_STATES,
      confirmation_state: POOL_CONFIRMATION_STATES,
    },
  },
  DeliveryRun: {
    required: ['id', 'code', 'state', 'service_date', 'responsible_hub_id'],
    optional: [
      'assigned_rider_id',
      'released_for_confirmation_at',
      'dispatched_at',
      'started_at',
      'cancelled_at',
      'parcel_count',
      'stops',
    ],
    enums: { state: RUN_LIST_STATES },
  },
} as const;
/** The fields of the delivery card the pool reads, which both forms of it have (the full card and the masked card): neither the recipient's number nor its hint is among them. */
export const POOL_CARD_FIELDS = [
  'order_id',
  'order_code',
  'sender_name',
  'recipient_name',
  'destination',
  'refined_location_note',
  'zone_name',
  'committed_date',
  'size_class',
  'handling_flags',
] as const;

const MAX_ROWS = 200;

const nullableLine = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : lineOf(value);
/** A line of words a person typed, with any number in it masked to its last three digits. */
const wordsLine = (value: unknown): string | undefined => {
  const line = lineOf(value);
  return line === undefined ? undefined : maskPhoneNumbers(line);
};
const nullableWords = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : wordsLine(value);
/** A place as the words of the person who typed it, with any number in the address and the landmark masked. */
function maskedLocation(location: LocationView): LocationView {
  return {
    address: maskPhoneNumbers(location.address),
    ...(location.landmark === undefined ? {} : { landmark: maskPhoneNumbers(location.landmark) }),
  };
}
const nullableInstant = (value: unknown): string | null | undefined =>
  value === undefined || value === null ? null : instantOf(value);
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/**
 * A parcel of the pool as the planner draws it: what it is, whose it is, and where it goes. **It has no number and no hint**: the contract's card carries the recipient's number in full or as a hint,
 * whichever of its two forms (5.193.0) the staff read is given, and this view leaves both out, so that a pool of two hundred parcels never puts a number on a screen, in a test's snapshot or in a log.
 */
export interface PoolCardView {
  readonly order_id: string;
  readonly order_code: string;
  readonly sender_name: string | null;
  readonly recipient_name: string;
  readonly destination: LocationView;
  readonly refined_location_note: string | null;
  readonly zone_name: string;
  readonly committed_date: string;
  readonly size_class: SizeClass;
  readonly handling_flags: readonly HandlingFlag[];
}

export function parsePoolCard(body: unknown): PoolCardView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  const order_code = lineOf(body.order_code);
  const sender = nullableWords(body.sender_name);
  const recipient = wordsLine(body.recipient_name);
  const place = parseLocation(body.destination);
  const destination = place === undefined ? undefined : maskedLocation(place);
  const refined = nullableWords(body.refined_location_note);
  const zone = lineOf(body.zone_name);
  const committed = calendarDateOf(body.committed_date);
  const flags = body.handling_flags ?? [];
  if (
    order_id === undefined ||
    order_code === undefined ||
    sender === undefined ||
    recipient === undefined ||
    destination === undefined ||
    refined === undefined ||
    zone === undefined ||
    committed === undefined ||
    !isOneOf(SIZE_CLASSES, body.size_class) ||
    !Array.isArray(flags) ||
    !(flags as unknown[]).every((flag) => isOneOf(HANDLING_FLAGS, flag))
  ) {
    return undefined;
  }
  return {
    order_id,
    order_code,
    sender_name: sender,
    recipient_name: recipient,
    destination,
    refined_location_note: refined,
    zone_name: zone,
    committed_date: committed,
    size_class: body.size_class,
    handling_flags: flags as HandlingFlag[],
  };
}

export interface PoolZoneView {
  readonly id: string;
  readonly name: string;
  readonly service_area: string | null;
  readonly locality: string | null;
}

/** One parcel of the ready pool: commercially cleared, available and on no run, with where its call stands, its zone, its visit and its priority. */
export interface PoolOrderView {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly commercial_state: (typeof POOL_COMMERCIAL_STATES)[number];
  readonly confirmation_state: PoolConfirmationState;
  readonly card: PoolCardView;
  readonly zone: PoolZoneView;
  /** The server's key of the visit: the lowest order of the parcels of one recipient (name and number) at one place. A number alone makes none. Opaque here. */
  readonly visit_key: string;
  /** How many parcels the visit has in the whole day's pool, before any zone or locality filter. */
  readonly visit_size: number;
  /** The recommendation (a level from 1 to 8 and the facts it comes from), never a rule: a departure from it asks for its reason. */
  readonly priority: { readonly level: number; readonly facts: readonly PriorityFact[] };
  /** A routing port's suggested place, only where one suggests. */
  readonly suggested_position?: number;
  /**
   * The server's opaque revision of the facts this parcel's card and visit were judged on (Batch 12, F1): the portal never reads it or compares it, it only sends it back at the save, so that the server refuses the
   * whole save when a parcel changed after it was read.
   */
  readonly revision: string;
}

const REVISION_MAX = 128;

export function parsePoolOrder(body: unknown): PoolOrderView | undefined {
  if (!isRecord(body)) return undefined;
  const order_id = uuidOf(body.order_id);
  const hub = uuidOf(body.responsible_hub_id);
  const card = parsePoolCard(body.card);
  const visit = uuidOf(body.visit_key);
  const size = count(body.visit_size);
  const revision = body.revision;
  if (
    order_id === undefined ||
    hub === undefined ||
    card?.order_id !== order_id ||
    visit === undefined ||
    size === undefined ||
    size < 1 ||
    typeof revision !== 'string' ||
    revision.length < 1 ||
    revision.length > REVISION_MAX ||
    !isOneOf(POOL_COMMERCIAL_STATES, body.commercial_state) ||
    !isOneOf(POOL_CONFIRMATION_STATES, body.confirmation_state) ||
    !isRecord(body.zone) ||
    !isRecord(body.priority)
  ) {
    return undefined;
  }
  const zoneId = uuidOf(body.zone.id);
  const zoneName = lineOf(body.zone.name);
  const area = nullableLine(body.zone.service_area);
  const locality = nullableLine(body.zone.locality);
  const level = body.priority.level;
  const facts = body.priority.facts;
  if (
    zoneId === undefined ||
    zoneName === undefined ||
    area === undefined ||
    locality === undefined ||
    typeof level !== 'number' ||
    !Number.isInteger(level) ||
    level < 1 ||
    level > 8 ||
    !Array.isArray(facts) ||
    !(facts as unknown[]).every((fact) => isOneOf(PRIORITY_FACTS, fact))
  ) {
    return undefined;
  }
  let suggested: number | undefined;
  if (body.suggested_position !== undefined) {
    suggested = count(body.suggested_position);
    if (suggested === undefined || suggested < 1) return undefined;
  }
  return {
    order_id,
    responsible_hub_id: hub,
    commercial_state: body.commercial_state,
    confirmation_state: body.confirmation_state,
    card,
    zone: { id: zoneId, name: zoneName, service_area: area, locality },
    visit_key: visit,
    visit_size: size,
    priority: { level, facts: facts as PriorityFact[] },
    revision,
    ...(suggested === undefined ? {} : { suggested_position: suggested }),
  };
}

export interface PoolPageView {
  readonly items: readonly PoolOrderView[];
  readonly next_page_token: string | null;
}

export function parsePoolPage(body: unknown): PoolPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const items: PoolOrderView[] = [];
  for (const entry of body.items as unknown[]) {
    const item = parsePoolOrder(entry);
    if (item === undefined) return undefined;
    items.push(item);
  }
  const token =
    body.next_page_token === null || body.next_page_token === undefined
      ? null
      : lineOf(body.next_page_token);
  return token === undefined ? undefined : { items, next_page_token: token };
}

/**
 * A run as the list and the creation say it: its code, day, state, whether it has a rider and was released for calls, and **how many parcels it holds where the list states it**. Nothing of its visits, its
 * approval, its load or its collection: those are the run's own page (`getDeliveryRun`), and a figure the list did not state is `null`, never 0.
 */
export interface RunSummaryView {
  readonly id: string;
  readonly code: string;
  readonly state: RunListState;
  readonly service_date: string;
  readonly responsible_hub_id: string;
  readonly assigned_rider_id: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly dispatched_at: string | null;
  readonly started_at: string | null;
  readonly cancelled_at: string | null;
  readonly parcel_count: number | null;
}

export function parseRunSummary(body: unknown): RunSummaryView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const code = lineOf(body.code);
  const day = calendarDateOf(body.service_date);
  const hub = uuidOf(body.responsible_hub_id);
  const rider =
    body.assigned_rider_id === undefined || body.assigned_rider_id === null
      ? null
      : uuidOf(body.assigned_rider_id);
  const released = nullableInstant(body.released_for_confirmation_at);
  const dispatched = nullableInstant(body.dispatched_at);
  const started = nullableInstant(body.started_at);
  const cancelled = nullableInstant(body.cancelled_at);
  const parcels =
    body.parcel_count === undefined || body.parcel_count === null ? null : count(body.parcel_count);
  if (
    id === undefined ||
    code === undefined ||
    day === undefined ||
    hub === undefined ||
    rider === undefined ||
    released === undefined ||
    dispatched === undefined ||
    started === undefined ||
    cancelled === undefined ||
    parcels === undefined ||
    !isOneOf(RUN_LIST_STATES, body.state)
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
    released_for_confirmation_at: released,
    dispatched_at: dispatched,
    started_at: started,
    cancelled_at: cancelled,
    parcel_count: parcels,
  };
}

export interface RunListPageView {
  readonly items: readonly RunSummaryView[];
  readonly next_page_token: string | null;
}

export function parseRunListPage(body: unknown): RunListPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_ROWS)
    return undefined;
  const items: RunSummaryView[] = [];
  for (const entry of body.items as unknown[]) {
    const run = parseRunSummary(entry);
    if (run === undefined) return undefined;
    items.push(run);
  }
  const token =
    body.next_page_token === null || body.next_page_token === undefined
      ? null
      : lineOf(body.next_page_token);
  return token === undefined ? undefined : { items, next_page_token: token };
}

/** The run a creation made: its summary, the version the next act on it takes and how many stops it holds. */
export interface CreatedRunView {
  readonly run: RunSummaryView;
  readonly etag: string | undefined;
  readonly stop_count: number | null;
}

export function parseCreatedRun(
  body: unknown,
  etag: string | undefined,
): CreatedRunView | undefined {
  const run = parseRunSummary(body);
  if (run === undefined || !isRecord(body)) return undefined;
  const stops = body.stops;
  return { run, etag, stop_count: Array.isArray(stops) ? stops.length : null };
}

/** A parcel of the list a creation refused: where it was in the list that was sent, the rule it broke and, for a parcel a run already holds, which run and stop. */
export interface CreationConflict {
  readonly position: number;
  readonly rule: string;
  readonly code: string | null;
  readonly delivery_run_id: string | null;
  readonly delivery_stop_id: string | null;
}

/** A field of the request a creation refused (`/service_date`, `/priority_reason`, `/courier_provider_id`) and the rule. */
export interface CreationFieldRefusal {
  readonly pointer: string;
  readonly rule: string;
}

export interface CreationRefusal {
  readonly parcels: readonly CreationConflict[];
  readonly fields: readonly CreationFieldRefusal[];
}

const POSITION = /^\/order_ids\/(\d{1,3})$/;
const RULE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
/** A field of the request itself (`/service_date`, `/priority_reason`, `/order_ids`): one word, never a place inside the list. */
const FIELD = /^\/[a-z_]{1,32}$/;

/**
 * What a refused creation says, read from the error body as the API sent it: **every** violation (the refusals of a list are reported together, each at the place of its order), told by the position of
 * the order in the list that was sent. Nothing is read that is not a position, a rule, a code or the identifier of the run and stop that hold a parcel; a text of the server's goes nowhere.
 */
export function creationRefusalOf(error: unknown): CreationRefusal {
  const details = isRecord(error) && isRecord(error.details) ? error.details : undefined;
  const list =
    details !== undefined && Array.isArray(details.violations)
      ? (details.violations as unknown[])
      : [];
  const parcels: CreationConflict[] = [];
  const fields: CreationFieldRefusal[] = [];
  for (const entry of list) {
    if (
      !isRecord(entry) ||
      typeof entry.pointer !== 'string' ||
      typeof entry.rule !== 'string' ||
      !RULE.test(entry.rule)
    )
      continue;
    const place = POSITION.exec(entry.pointer);
    if (place?.[1] !== undefined) {
      const run =
        entry.delivery_run_id === undefined || entry.delivery_run_id === null
          ? null
          : (uuidOf(entry.delivery_run_id) ?? null);
      const stop =
        entry.delivery_stop_id === undefined || entry.delivery_stop_id === null
          ? null
          : (uuidOf(entry.delivery_stop_id) ?? null);
      parcels.push({
        position: Number(place[1]),
        rule: entry.rule,
        code: typeof entry.code === 'string' && RULE.test(entry.code) ? entry.code : null,
        delivery_run_id: run,
        delivery_stop_id: stop,
      });
    } else if (FIELD.test(entry.pointer)) {
      fields.push({ pointer: entry.pointer, rule: entry.rule });
    }
  }
  return { parcels, fields };
}

/** The places in the list that was sent (`/order_ids/N`) of the parcels the API refused as changed since the planner reviewed them: none for any other refusal. */
export const changedPositionsOf = (refusal: CreationRefusal): readonly number[] =>
  refusal.parcels
    .filter((parcel) => parcel.rule === PARCEL_CHANGED)
    .map((parcel) => parcel.position);
