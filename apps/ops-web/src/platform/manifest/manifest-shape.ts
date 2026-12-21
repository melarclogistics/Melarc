import type { components, operations } from '@melarc/api-client';

import { isCount } from '../api/count-range';
import {
  calendarDateOf,
  OPERATIONAL_CODE,
  parseLocation,
  type LocationView,
} from '../pickup/pickup-shape';
import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';

/**
 * What the manifest screens (S1.25) believe of an answer, judged field by field before anything is drawn, as the pickup, rider and identity
 * screens' are (`pickup-shape.ts`, `rider-shape.ts`, `staff-shape.ts`). The types are the contract's, narrowed to the fields a screen reads; a
 * field the contract adds and this does not read goes nowhere, and an answer that is not the API's (a proxy's page, another version's list) is
 * refused whole rather than shown in part. `test/manifest-contract.test.ts` holds every list below to the contract.
 *
 * **What a stop's summary does not carry here:** the rider's contact number (`contact_phone`) is read by the rider's run screen and by nobody
 * else; the Ops screens name a pickup by its reference, sender and place, and the request's own page holds the contact.
 * **A custody handover carries no note and no count the hub is given**: `parcel_count_taken` is a record of what a receiver took, judged here
 * as that and drawn as that, never as a count of the hub's.
 */
type ManifestBody = components['schemas']['PickupManifest'];
type StopBody = components['schemas']['PickupStop'];
type HandoverBody = components['schemas']['RunCustodyHandover'];

export type ManifestState = ManifestBody['state'];
export type StopState = StopBody['state'];
export type HandoverState = HandoverBody['state'];
export type FailureCategory = NonNullable<StopBody['failure_category']>;

export const MANIFEST_STATES = [
  'DRAFT',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;

/**
 * The states the list can be narrowed to: the generated type of the operation's own `state` parameter (OB-S1-25), not a type written here. A
 * type has no values to offer in a menu, so `MANIFEST_FILTER_STATES` is the list of them, and the two lines after it make it the generated
 * type's values and no others at compile time (a state the contract adds, or one this list holds that it lacks, is a type error), as
 * `test/manifest-contract.test.ts` holds it to the contract's enumeration at run time.
 */
export type ManifestFilterState = NonNullable<
  NonNullable<operations['listPickupManifests']['parameters']['query']>['state']
>;
export const MANIFEST_FILTER_STATES: readonly ManifestFilterState[] = MANIFEST_STATES;
type MissingFilterState = Exclude<ManifestFilterState, (typeof MANIFEST_STATES)[number]>;
/** Compile-time only: it is `true` while every state the contract can filter by is in the list, and a type error the day one is not. */
export const EVERY_FILTER_STATE_IS_LISTED: [MissingFilterState] extends [never] ? true : never =
  true;
export const STOP_STATES = [
  'PENDING',
  'ARRIVED',
  'COLLECTED',
  'PARTIALLY_COLLECTED',
  'FAILED',
  'SKIPPED',
] as const;
export const FAILURE_CATEGORIES = [
  'VENDOR_UNAVAILABLE',
  'ACCESS_DENIED',
  'PARCEL_NOT_READY',
  'REFUSED_COLLECTION',
] as const;
export const HANDOVER_STATES = ['PENDING', 'COMPLETED', 'FAILED'] as const;

/**
 * The reasons a stop is skipped by the system: its request was cancelled, its manifest was, or Ops took it off the draft before it went out. They are
 * the contract's (`PickupStop.skipped`) and not codes of the `PICKUP_STOP_SKIP` catalogue; a removal carries the officer's note, the other two none.
 */
export const SYSTEM_SKIP_REASONS = [
  'REQUEST_CANCELLED',
  'MANIFEST_CANCELLED',
  'STOP_REMOVED',
] as const;
export type SystemSkipReason = (typeof SYSTEM_SKIP_REASONS)[number];

/** What a rider is shown of a pickup, as far as Ops draws it: which pickup, whose, how many as declared, and the place. No contact. */
export interface StopSummaryView {
  readonly reference: string;
  readonly sender_display_name: string;
  readonly declared_package_count: number;
  readonly resolved_pickup_location: LocationView;
}

/** A skip as the stop records it. The `note` is an officer's own text and staff's alone (the contract: shown to staff only). */
export interface SkipView {
  readonly reason_code: string;
  readonly note?: string;
  readonly skipped_at: string;
}

export interface StopView {
  readonly id: string;
  readonly pickup_manifest_id: string;
  readonly pickup_request_id: string;
  readonly sequence: number;
  readonly state: StopState;
  readonly arrived_at?: string;
  readonly failure_category?: FailureCategory;
  readonly skipped?: SkipView;
  /** Whether the stop's claim on its request is released (D-CL5, contract 5.155.0): staff alone are told; a stop read without it has none. */
  readonly claim_released?: boolean;
  readonly pickup_summary?: StopSummaryView;
}

export interface ManifestView {
  readonly id: string;
  readonly code: string;
  readonly state: ManifestState;
  readonly service_date: string;
  readonly responsible_hub_id: string;
  readonly assigned_rider_id?: string;
  readonly assigned_at?: string;
  readonly dispatched_at?: string;
  readonly started_at?: string;
  readonly completed_at?: string;
  /** The moment the run was made (contract 5.100.0): always there, read and held here, and drawn by no screen yet. */
  readonly created_at: string;
  /** The moment the run was cancelled (contract 5.146.0): on a cancelled run, where the record holds it. */
  readonly cancelled_at?: string;
  /** Who closed a completed run (contract 5.146.0), stated to staff alone: its custody holder by the hub handover, or the system because nothing was collected. */
  readonly closed_by?: ClosedByView;
  /** Who holds a run in progress's parcels (contract 5.146.0), stated to staff alone: a rider, or the hub. */
  readonly custody?: CustodyView;
  /** In their sequence. A list of manifests carries none (`getPickupManifest` does), and then this is absent. */
  readonly stops?: readonly StopView[];
}

/** What became of the parcels of a run an officer closed in the hub's name, where nothing was collected while a custody handover took parcels (contract 5.149.0; D-CL2). */
export type RunCloseOutcome = NonNullable<NonNullable<ManifestBody['closed_by']>['outcome']>;
export const RUN_CLOSE_OUTCOMES = [
  'NO_PARCELS',
  'PARCELS_AT_HUB',
  'PARCELS_MISSING',
] as const satisfies readonly RunCloseOutcome[];

export type ClosedByView =
  | { readonly kind: 'RIDER'; readonly rider_id: string }
  | { readonly kind: 'SYSTEM' }
  | {
      readonly kind: 'OFFICER';
      readonly staff_id: string;
      readonly reason_code: string;
      readonly outcome?: RunCloseOutcome;
    };
export type CustodyView =
  { readonly held_by: 'RIDER'; readonly rider_id: string } | { readonly held_by: 'HUB' };

export const CLOSED_BY_KINDS = [
  'RIDER',
  'SYSTEM',
  'OFFICER',
] as const satisfies readonly NonNullable<ManifestBody['closed_by']>['kind'][];
export const CUSTODY_HOLDERS = ['RIDER', 'HUB'] as const satisfies readonly NonNullable<
  ManifestBody['custody']
>['held_by'][];

/**
 * Who closed a run, as the contract states it: its kind; the rider where the kind is a rider's; the officer, the reason code it gave and, where one was recorded, the outcome where the
 * kind is an officer's (contract 5.149.0, D-CL2); and nothing else of any kind.
 */
function closedByOf(value: unknown): ClosedByView | undefined {
  if (!isRecord(value) || !isOneOf(CLOSED_BY_KINDS, value.kind)) return undefined;
  const officerFields =
    value.staff_id !== undefined || value.reason_code !== undefined || value.outcome !== undefined;
  if (value.kind === 'SYSTEM') {
    return value.rider_id === undefined && !officerFields ? { kind: 'SYSTEM' } : undefined;
  }
  if (value.kind === 'OFFICER') {
    const staff = uuidOf(value.staff_id);
    const reason = value.reason_code;
    const outcome = value.outcome;
    if (
      staff === undefined ||
      value.rider_id !== undefined ||
      typeof reason !== 'string' ||
      reason.length > MAX_CODE_LENGTH ||
      !REASON_CODE.test(reason) ||
      !(outcome === undefined || isOneOf(RUN_CLOSE_OUTCOMES, outcome))
    ) {
      return undefined;
    }
    return {
      kind: 'OFFICER',
      staff_id: staff,
      reason_code: reason,
      ...(outcome === undefined ? {} : { outcome }),
    };
  }
  const rider = uuidOf(value.rider_id);
  return rider === undefined || officerFields ? undefined : { kind: 'RIDER', rider_id: rider };
}

/** One row of what the officer's close in the hub's name is pre-filled with: a collected request and the count its collection recorded (`getHubHandoverForm`). */
export interface HubHandoverFormRow {
  readonly pickup_request_id: string;
  readonly collected_count: number;
}

/**
 * The form of the close in the hub's name (`getHubHandoverForm`, contract 5.149.0; D-CL2): one row for each collected request of the run, none for a run that collected nothing, or
 * nothing when the answer is not that. A request named twice, or a count the database cannot hold, is not the API's answer. **The count is the pre-fill of the office's declaration**
 * and is told as what was counted at the stop, never as the hub's count.
 */
export function parseHubHandoverForm(body: unknown): readonly HubHandoverFormRow[] | undefined {
  if (!isRecord(body) || !Array.isArray(body.rows) || body.rows.length > MAX_STOPS) {
    return undefined;
  }
  const rows: HubHandoverFormRow[] = [];
  const seen = new Set<string>();
  for (const entry of body.rows as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const request = uuidOf(entry.pickup_request_id);
    if (request === undefined || seen.has(request) || !isCount(entry.collected_count)) {
      return undefined;
    }
    seen.add(request);
    rows.push({ pickup_request_id: request, collected_count: entry.collected_count });
  }
  return rows;
}

/** Who holds a run's parcels, as the contract states it: the hub, or a rider and which. */
function custodyOf(value: unknown): CustodyView | undefined {
  if (!isRecord(value) || !isOneOf(CUSTODY_HOLDERS, value.held_by)) return undefined;
  if (value.held_by === 'HUB') return value.rider_id === undefined ? { held_by: 'HUB' } : undefined;
  const rider = uuidOf(value.rider_id);
  return rider === undefined ? undefined : { held_by: 'RIDER', rider_id: rider };
}

export interface ManifestPageView {
  readonly items: readonly ManifestView[];
  readonly nextPageToken: string | null;
}

/**
 * A custody handover as the Ops side reads it: where custody is going, where it stands and, once the receiver took it, what they say they
 * took. It carries no note (the contract: a rider party to a handover is not shown Ops's text, and Ops's own note lives in the audit trail).
 */
export interface HandoverView {
  readonly id: string;
  readonly manifest_id: string;
  readonly from_rider_id: string;
  /** Exactly one of the two destinations is set. */
  readonly to_rider_id?: string;
  readonly to_hub_id?: string;
  readonly state: HandoverState;
  /** A custody record of what the receiver took, set exactly when the handover is `COMPLETED`; never the hub's count. */
  readonly parcel_count_taken?: number;
  readonly initiated_at: string;
  readonly resolved_at?: string;
}

export interface HandoverPageView {
  readonly items: readonly HandoverView[];
  readonly nextPageToken: string | null;
}

/** The fields each guard reads, held to the contract by `test/manifest-contract.test.ts`. */
export const MANIFEST_FIELDS = {
  PickupManifest: {
    required: ['id', 'code', 'state', 'service_date', 'responsible_hub_id', 'created_at'],
    optional: [
      'assigned_rider_id',
      'assigned_at',
      'dispatched_at',
      'started_at',
      'stops',
      'completed_at',
      'cancelled_at',
      'closed_by',
      'custody',
    ],
    enums: { state: MANIFEST_STATES },
  },
  PickupStop: {
    required: ['id', 'pickup_manifest_id', 'pickup_request_id', 'sequence', 'state'],
    optional: ['arrived_at', 'failure_category', 'skipped', 'claim_released', 'pickup_summary'],
    enums: { state: STOP_STATES, failure_category: FAILURE_CATEGORIES },
  },
  PickupStopSummary: {
    required: [
      'reference',
      'sender_display_name',
      'declared_package_count',
      'resolved_pickup_location',
      'location_note',
      'contact_phone',
    ],
    optional: [],
    enums: {},
  },
  RunCustodyHandover: {
    required: [
      'id',
      'manifest_id',
      'from_rider_id',
      'to_rider_id',
      'to_hub_id',
      'state',
      'parcel_count_taken',
      'initiated_at',
      'resolved_at',
    ],
    optional: [],
    enums: { state: HANDOVER_STATES },
  },
  HubHandoverForm: {
    required: ['rows'],
    optional: [],
    enums: {},
  },
} as const;

/**
 * A manifest holds at most 64 **claims** (`PickupManifestCreate.pickup_request_ids`): stops that still hold their request. **A stop taken off is kept as history and is not a claim** (nothing is deleted), so the API
 * answers a draft that holds its 64 and had one taken off with 65 stops, and one that had 33 taken off with more than 64 while it holds 32 (Batch 13, C1). The history has no bound of its own in the contract and none is
 * invented here: what is not this API's is a draft that holds more than 64 claims.
 */
export const MAX_STOPS = 64;
/** The most a page of either list can hold (the contract's largest `page_size`). */
const MAX_PAGE_ITEMS = 100;
const MAX_TOKEN = 2048;
const MAX_CODE_LENGTH = 64;
const REASON_CODE = /^[A-Za-z0-9_.-]+$/;
/** The longest note the audit ledger keeps: one line. */
const MAX_NOTE = 1000;

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x20 || unit === 0x7f) return true;
  }
  return false;
}

/** A note an officer wrote: not blank, one line, within the ledger's bound. */
function noteOf(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_NOTE &&
    !hasControlCharacter(value)
    ? value
    : undefined;
}

const wholeAtLeast = (value: unknown, least: number): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least ? value : undefined;

function parseSummary(body: unknown): StopSummaryView | undefined {
  if (!isRecord(body)) return undefined;
  const reference = typeof body.reference === 'string' ? body.reference : undefined;
  const sender = lineOf(body.sender_display_name);
  const packages = wholeAtLeast(body.declared_package_count, 0);
  const place = parseLocation(body.resolved_pickup_location);
  if (
    reference === undefined ||
    !OPERATIONAL_CODE.test(reference) ||
    sender === undefined ||
    packages === undefined ||
    place === undefined
  ) {
    return undefined;
  }
  return {
    reference,
    sender_display_name: sender,
    declared_package_count: packages,
    resolved_pickup_location: place,
  };
}

function parseSkip(body: unknown): SkipView | undefined {
  if (!isRecord(body)) return undefined;
  const code = body.reason_code;
  const at = instantOf(body.skipped_at);
  const note = optional(body.note, noteOf);
  if (
    typeof code !== 'string' ||
    code.length === 0 ||
    code.length > MAX_CODE_LENGTH ||
    !REASON_CODE.test(code) ||
    at === undefined ||
    note === undefined
  ) {
    return undefined;
  }
  return { reason_code: code, skipped_at: at, ...(note === null ? {} : { note }) };
}

/** One stop, or nothing when it is not one the screens may show. */
export function parseStop(body: unknown): StopView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const manifest = uuidOf(body.pickup_manifest_id);
  const request = uuidOf(body.pickup_request_id);
  const sequence = wholeAtLeast(body.sequence, 1);
  const arrived = optional(body.arrived_at, instantOf);
  const category = optional(body.failure_category, (value) =>
    isOneOf(FAILURE_CATEGORIES, value) ? value : undefined,
  );
  const skipped = optional(body.skipped, parseSkip);
  const summary = optional(body.pickup_summary, parseSummary);
  // Told to staff alone, so it is there as a boolean or not at all.
  const released =
    body.claim_released === undefined
      ? null
      : typeof body.claim_released === 'boolean'
        ? body.claim_released
        : undefined;
  if (
    released === undefined ||
    id === undefined ||
    manifest === undefined ||
    request === undefined ||
    sequence === undefined ||
    !isOneOf(STOP_STATES, body.state) ||
    arrived === undefined ||
    category === undefined ||
    skipped === undefined ||
    summary === undefined
  ) {
    return undefined;
  }
  // A skip is recorded exactly when the stop is skipped: a stop that says one thing and records the other is not one the API sent.
  if ((body.state === 'SKIPPED') !== (skipped !== null)) return undefined;
  return {
    id,
    pickup_manifest_id: manifest,
    pickup_request_id: request,
    sequence,
    state: body.state,
    ...(arrived === null ? {} : { arrived_at: arrived }),
    ...(category === null ? {} : { failure_category: category }),
    ...(skipped === null ? {} : { skipped }),
    ...(released === null ? {} : { claim_released: released }),
    ...(summary === null ? {} : { pickup_summary: summary }),
  };
}

/**
 * One manifest, or nothing when it is not one the screens may show. With `stops: 'required'` (the record `getPickupManifest` and the acts on it
 * answer with) the stops must be there, in a list that is sound: every stop is this manifest's, none is repeated, and no two share a place.
 * With `'optional'` (a list of manifests, which carries none) they may be absent, and are judged the same when they are there.
 */
export function parseManifest(
  body: unknown,
  stops: 'required' | 'optional' = 'optional',
): ManifestView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const hub = uuidOf(body.responsible_hub_id);
  const date = calendarDateOf(body.service_date);
  const rider = optional(body.assigned_rider_id, uuidOf);
  const assignedAt = optional(body.assigned_at, instantOf);
  const dispatchedAt = optional(body.dispatched_at, instantOf);
  const startedAt = optional(body.started_at, instantOf);
  const completedAt = optional(body.completed_at, instantOf);
  const createdAt = instantOf(body.created_at);
  const cancelledAt = optional(body.cancelled_at, instantOf);
  const closedBy = optional(body.closed_by, closedByOf);
  const custody = optional(body.custody, custodyOf);
  if (
    id === undefined ||
    hub === undefined ||
    date === undefined ||
    typeof body.code !== 'string' ||
    !OPERATIONAL_CODE.test(body.code) ||
    !isOneOf(MANIFEST_STATES, body.state) ||
    rider === undefined ||
    assignedAt === undefined ||
    dispatchedAt === undefined ||
    startedAt === undefined ||
    completedAt === undefined ||
    createdAt === undefined ||
    cancelledAt === undefined ||
    closedBy === undefined ||
    custody === undefined
  ) {
    return undefined;
  }

  let parsedStops: StopView[] | undefined;
  if (body.stops === undefined || body.stops === null) {
    if (stops === 'required') return undefined;
  } else {
    if (!Array.isArray(body.stops)) return undefined;
    const list = body.stops.map(parseStop);
    if (list.some((stop) => stop === undefined)) return undefined;
    parsedStops = (list as StopView[]).toSorted((a, b) => a.sequence - b.sequence);
    // A draft counts its claims and never its rows: the history of a draft is kept whole.
    if (heldStopCount(parsedStops) > MAX_STOPS) return undefined;
    const seenIds = new Set<string>();
    const seenPlaces = new Set<number>();
    for (const stop of parsedStops) {
      if (
        stop.pickup_manifest_id.toLowerCase() !== id.toLowerCase() ||
        seenIds.has(stop.id.toLowerCase()) ||
        seenPlaces.has(stop.sequence)
      ) {
        return undefined;
      }
      seenIds.add(stop.id.toLowerCase());
      seenPlaces.add(stop.sequence);
    }
  }

  return {
    id,
    code: body.code,
    state: body.state,
    service_date: date,
    responsible_hub_id: hub,
    ...(rider === null ? {} : { assigned_rider_id: rider }),
    ...(assignedAt === null ? {} : { assigned_at: assignedAt }),
    ...(dispatchedAt === null ? {} : { dispatched_at: dispatchedAt }),
    ...(startedAt === null ? {} : { started_at: startedAt }),
    ...(completedAt === null ? {} : { completed_at: completedAt }),
    created_at: createdAt,
    ...(cancelledAt === null ? {} : { cancelled_at: cancelledAt }),
    ...(closedBy === null ? {} : { closed_by: closedBy }),
    ...(custody === null ? {} : { custody }),
    ...(parsedStops === undefined ? {} : { stops: parsedStops }),
  };
}

function pageOf<Item>(
  body: unknown,
  parse: (entry: unknown) => Item | undefined,
  keyOf: (item: Item) => string,
): { items: Item[]; nextPageToken: string | null } | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const token = body.next_page_token;
  if (token !== null && !(typeof token === 'string' && token !== '' && token.length <= MAX_TOKEN)) {
    return undefined;
  }
  const items: Item[] = [];
  const seen = new Set<string>();
  for (const entry of body.items as unknown[]) {
    const item = parse(entry);
    if (item === undefined || seen.has(keyOf(item).toLowerCase())) return undefined;
    seen.add(keyOf(item).toLowerCase());
    items.push(item);
  }
  return { items, nextPageToken: token };
}

/** A page of `listPickupManifests`. One entry that is not a manifest makes the whole page unusable, and a manifest listed twice is not the API's. */
export function parseManifestPage(body: unknown): ManifestPageView | undefined {
  return pageOf(
    body,
    (entry) => parseManifest(entry, 'optional'),
    (item) => item.id,
  );
}

/**
 * Whether a stop still holds its request. Staff are told when a stop's claim is released (a stop taken off a draft, or one of a cancelled run), and a stop that says nothing of it holds it: the
 * API's own reading, which counts the claims a draft holds as the stops whose claim is not released (`claim_released !== true`).
 */
export const holdsItsRequest = (stop: StopView): boolean => stop.claim_released !== true;

/** How many requests a draft holds, which is how many its 64 allow for (`PickupStopsAdd`): the stops that hold their request, and not those that were taken off. */
export const heldStopCount = (stops: readonly StopView[]): number =>
  stops.filter(holdsItsRequest).length;

/**
 * What `addPickupStops` answers (the whole draft), judged by what the act makes of it: each request listed is on **one** stop that holds it, pending, the stops follow every stop the draft already
 * had (a request that was taken off and is listed again is on a new stop, and the one it left stays as history), and they take their places in the order the list had. Nothing is said of the
 * stops that were there, which the act does not change. The stops the requests are on, in the order listed; nothing when the answer is not that, which is an answer that is not the API's.
 */
export function stopsAddedBy(
  manifest: ManifestView,
  requestIds: readonly string[],
): readonly StopView[] | undefined {
  const stops = manifest.stops ?? [];
  const listed = requestIds.map((id) => id.toLowerCase());
  if (listed.length === 0 || new Set(listed).size !== listed.length) return undefined;
  const added: StopView[] = [];
  for (const id of listed) {
    const holding = stops.filter(
      (stop) => stop.pickup_request_id.toLowerCase() === id && holdsItsRequest(stop),
    );
    const [only] = holding;
    if (holding.length !== 1 || only?.state !== 'PENDING') return undefined;
    added.push(only);
  }
  const inOrder = added.every(
    (stop, at) => at === 0 || stop.sequence > (added[at - 1]?.sequence ?? 0),
  );
  const first = added[0]?.sequence ?? 0;
  const afterTheRest = stops.every((stop) => added.includes(stop) || stop.sequence < first);
  return inOrder && afterTheRest ? added : undefined;
}

/**
 * What `removePickupStop` answers (the whole draft), judged by what the act makes of the stop: it is still there, as history, **skipped with the system's reason `STOP_REMOVED` and the officer's
 * note**, and its claim on its request is released. Nothing is said of the request itself, which the answer does not carry. The stop, or nothing when the answer is not that.
 */
export function stopRemovedBy(manifest: ManifestView, stopId: string): StopView | undefined {
  const stop = (manifest.stops ?? []).find(
    (each) => each.id.toLowerCase() === stopId.toLowerCase(),
  );
  if (
    stop?.state !== 'SKIPPED' ||
    stop.skipped?.reason_code !== 'STOP_REMOVED' ||
    stop.skipped.note === undefined ||
    stop.claim_released !== true
  ) {
    return undefined;
  }
  return stop;
}

/** One custody handover, or nothing when it is not one the screens may show. */
export function parseHandover(body: unknown): HandoverView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const manifest = uuidOf(body.manifest_id);
  const from = uuidOf(body.from_rider_id);
  const toRider = optional(body.to_rider_id, uuidOf);
  const toHub = optional(body.to_hub_id, uuidOf);
  const initiated = instantOf(body.initiated_at);
  const resolved = optional(body.resolved_at, instantOf);
  // What a receiver says they took is a count like any other: as many as the platform can hold (2,147,483,647, the API's own `maximum`), never fewer. A ceiling of a million here once made a completed handover
  // of more than a million parcels unreadable, a page that failed whole for one valid record.
  const taken = optional(body.parcel_count_taken, (value) => (isCount(value) ? value : undefined));
  if (
    id === undefined ||
    manifest === undefined ||
    from === undefined ||
    toRider === undefined ||
    toHub === undefined ||
    initiated === undefined ||
    resolved === undefined ||
    taken === undefined ||
    !isOneOf(HANDOVER_STATES, body.state)
  ) {
    return undefined;
  }
  // Custody goes to a rider or to the hub, one of the two (`RunCustodyHandoverCreate`); a record that names both or neither is not the API's.
  if ((toRider === null) === (toHub === null)) return undefined;
  // What the contract states of the two moments and the count: the count and the resolution are set exactly when they should be.
  if ((body.state === 'COMPLETED') !== (taken !== null)) return undefined;
  if ((body.state === 'PENDING') !== (resolved === null)) return undefined;
  return {
    id,
    manifest_id: manifest,
    from_rider_id: from,
    ...(toRider === null ? {} : { to_rider_id: toRider }),
    ...(toHub === null ? {} : { to_hub_id: toHub }),
    state: body.state,
    ...(taken === null ? {} : { parcel_count_taken: taken }),
    initiated_at: initiated,
    ...(resolved === null ? {} : { resolved_at: resolved }),
  };
}

/** A page of `listRunCustodyHandovers`. */
export function parseHandoverPage(body: unknown): HandoverPageView | undefined {
  return pageOf(body, parseHandover, (item) => item.id);
}
