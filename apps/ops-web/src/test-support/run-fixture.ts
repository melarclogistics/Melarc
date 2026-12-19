/**
 * The answers of the run operations as the API gives staff (SLICE-002, E3 R12 and E4 R13), for the tests of the run's page: **synthetic and written from the contract** (`getDeliveryRun`,
 * `listRiderReadiness`, the load's approval, receipt, reports and recall), never captured from a person's data. A staff read of a run carries each parcel's card **with the recipient's number**, so the
 * fixture does too, and a test looks for that number on the page: it is the authorised record's alone.
 */
import { json, type Handler } from './fake-api';
import { riderDetailFixture, riderFixture } from './rider-fixture';
import { etag, sessionWith, staffApi } from './staff-api';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const RUN_HUB_ID = id(1);
export const RUN_ID = id(10);
export const OTHER_RUN_ID = id(11);
export const RIDER_ID = id(20);
export const SOME_NUMBER = '+233240000123';
/** The officer who approved and recorded in these answers, the live approval, and a fixture identifier of any other record. */
export const OFFICER_ID = id(30);
export const APPROVAL_ID = id(300);
export const fixtureId = id;
export const DAY = '2026-12-19';

/** The stops and orders of the Round 6 example: TM-257 and TM-255 are the parcels a run is blocked on, TM-261 the one that goes through. */
export const STOP = {
  a: id(101),
  b: id(102),
  c: id(103),
  d: id(104),
  e: id(105),
  f: id(106),
  g: id(107),
} as const;
export const ORDER = {
  a: id(201),
  b: id(202),
  c: id(203),
  d: id(204),
  e: id(205),
  f: id(206),
  g: id(207),
} as const;
export const CODE = {
  a: 'TM-257',
  b: 'TM-255',
  c: 'TM-261',
  d: 'TM-262',
  e: 'TM-263',
  f: 'TM-270',
  g: 'TM-271',
} as const;

type Json = Record<string, unknown>;

export function cardFixture(order: keyof typeof ORDER, overrides: Json = {}): Json {
  return {
    order_id: ORDER[order],
    order_code: CODE[order],
    sender_name: 'Demo Fabrics Ltd',
    recipient_name: `Recipient ${CODE[order]}`,
    recipient_phone: SOME_NUMBER,
    destination: { address: `${String(10 + Number(ORDER[order].slice(-1)))} Palm Road, Osu` },
    refined_location_note: null,
    zone_name: 'Osu',
    committed_date: DAY,
    payer: 'RECIPIENT',
    amount_due_minor: 3500,
    payment_state: 'DUE_AT_DOOR',
    size_class: 'SMALL',
    handling_flags: [],
    parcel_photo_evidence_id: null,
    ...overrides,
  };
}

export function stopFixture(stop: keyof typeof STOP, overrides: Json = {}): Json {
  return {
    id: STOP[stop],
    order_id: ORDER[stop],
    sequence: Number(STOP[stop].slice(-1)),
    state: 'PENDING',
    refined_location_note: null,
    skip_reason_code: null,
    visit_key: ORDER[stop],
    new_since_release: false,
    confirmation_state: 'CONFIRMED',
    card: cardFixture(stop),
    original: {
      recipient_name: `Recipient ${CODE[stop]}`,
      recipient_phone: SOME_NUMBER,
      destination: { address: `${String(10 + Number(ORDER[stop].slice(-1)))} Palm Road, Osu` },
    },
    differences: [],
    recipient_parcel_count: 1,
    ...overrides,
  };
}

export const blockerFixture = (overrides: Json = {}): Json => ({
  code: 'DISPATCH_NOT_CLEARED',
  rule: 'not_called',
  stop_id: STOP.a,
  order_id: ORDER.a,
  carry_paths: [],
  next_action: 'CALL_RECIPIENT',
  ...overrides,
});

export const approvalFixture = (overrides: Json = {}): Json => ({
  id: id(300),
  state: 'APPROVED',
  expired: false,
  approved_at: '2026-12-19T08:10:00.000Z',
  approved_by: id(30),
  ended_at: null,
  ended_cause: null,
  rider_id: RIDER_ID,
  replaces: null,
  end_note: null,
  parcels: [
    {
      order_id: ORDER.c,
      stop_id: STOP.c,
      clearance: 'RIDER_CONFIRMED',
      committed_date: DAY,
      amount_due_minor: 3500,
      kept_reason: null,
      kept_paths: [],
      evidence_attempt_ids: [id(400)],
    },
  ],
  ...overrides,
});

export const receiptFixture = (overrides: Json = {}): Json => ({
  id: id(500),
  approval_id: id(300),
  state: 'ACTIVE',
  method: 'RIDER',
  recorded_by_type: 'RIDER',
  recorded_by: null,
  recorded_by_display: null,
  confirmation_method: null,
  assisted_reason: null,
  received_at: '2026-12-19T08:30:00.000Z',
  parcel_count: 1,
  recalled_at: null,
  expectations: [
    { order_id: ORDER.c, expected_minor: 3500, conditional: false, state: 'EXPECTED' },
  ],
  ...overrides,
});

export const discrepancyFixture = (overrides: Json = {}): Json => ({
  id: id(600),
  kind: 'MISSING',
  order_id: ORDER.c,
  parcel_reference: null,
  note: 'Not in the bag',
  evidence_ids: [],
  state: 'OPEN',
  approval_id: id(300),
  receipt_id: null,
  reported_at: '2026-12-19T08:20:00.000Z',
  resolution: null,
  resolved_at: null,
  resolution_note: null,
  identified_order_id: null,
  pending_action: null,
  verification_reference: null,
  ...overrides,
});

/** A run as staff read it: two parcels, a draft, a rider, not released. A test says what differs. */
export function runFixture(overrides: Json = {}): Json {
  return {
    id: RUN_ID,
    code: 'ACC-DR-7KQ2MZ',
    state: 'DRAFT',
    service_date: DAY,
    responsible_hub_id: RUN_HUB_ID,
    assigned_rider_id: RIDER_ID,
    courier_provider_id: null,
    assigned_at: '2026-12-19T06:00:00.000Z',
    dispatched_at: null,
    started_at: null,
    released_for_confirmation_at: null,
    cancelled_at: null,
    cancellation_reason_code: null,
    parcel_count: 2,
    visit_count: 2,
    possible_collection_minor: 7000,
    rider_pickups: { stop_count: 1, declared_package_count: 3 },
    stops: [stopFixture('a'), stopFixture('b')],
    approval: null,
    approval_history: [],
    blockers: [],
    review_token: 'token-1',
    receipt: null,
    receipt_history: [],
    discrepancies: [],
    discrepancies_open_count: 0,
    discrepancies_next_page_token: null,
    recall: null,
    ...overrides,
  };
}

export const readinessFixture = (overrides: Json = {}): Json => ({
  rider_id: RIDER_ID,
  responsible_hub_id: RUN_HUB_ID,
  service_date: DAY,
  status: 'CHECKED_IN',
  motorcycle: { registration: 'GR-1234-20', serviceable: true, blocked: false },
  ready: true,
  failures: [],
  recorded_at: '2026-12-19T06:30:00.000Z',
  recorded_by_actor_type: 'STAFF',
  ...overrides,
});

export const readinessPage = (
  items: Json[] = [readinessFixture()],
  reports: Json[] = [],
): Json => ({
  items,
  next_page_token: null,
  open_reports: reports,
});

export const openReportFixture = (overrides: Json = {}): Json => ({
  id: id(700),
  registration: 'GR-1234-20',
  responsible_hub_id: RUN_HUB_ID,
  reference: 'WO-77',
  description: 'The brake lever is loose',
  reported_by_actor_type: 'STAFF',
  reported_at: '2026-12-19T07:00:00.000Z',
  cleared_at: null,
  clear_reason: null,
  etag: '"report-1"',
  ...overrides,
});

/** The reasons of a catalogue, as `listReasonDefinitions` gives them (the screen reads `code`, `label`, `active` and `requiresNote`). */
export const reasonsAnswer = (
  reasons: readonly { code: string; label: string; requiresNote?: boolean }[],
): Json[] => reasons.map((reason) => ({ active: true, requiresNote: false, ...reason }));

/** The moment the sample runs were released for calls. */
export const RELEASED = '2026-12-19T07:00:00.000Z';

/** TM-261 and TM-262 are two parcels of one recipient: one visit. */
export const VISIT_OF_TWO = id(950);

/** What the approval keeps of a parcel it judged: confirmed by the rider on the day, unless a test says it was carried. */
export const approvedParcel = (stop: keyof typeof STOP, overrides: Json = {}): Json => ({
  order_id: ORDER[stop],
  stop_id: STOP[stop],
  clearance: 'RIDER_CONFIRMED',
  committed_date: DAY,
  amount_due_minor: 3500,
  kept_reason: null,
  kept_paths: [],
  evidence_attempt_ids: [id(400)],
  ...overrides,
});

/** A live approval of exactly these parcels. */
export const approvalOf = (stops: readonly (keyof typeof STOP)[], overrides: Json = {}): Json =>
  approvalFixture({ parcels: stops.map((stop) => approvedParcel(stop)), ...overrides });

/**
 * A recall as staff read it: opened for the receipt that stands, one row for each parcel of the load. **The outcome of each parcel is what the hub recorded and nothing else**: a test says which
 * parcels it has verified.
 */
export const recallFixture = (overrides: Json = {}): Json => ({
  id: id(800),
  receipt_id: id(500),
  state: 'OPEN',
  opened_at: '2026-12-19T09:00:00.000Z',
  escalated_at: null,
  completed_at: null,
  parcels: [
    { order_id: ORDER.c, outcome: 'PENDING', reference: null, recorded_at: null },
    { order_id: ORDER.d, outcome: 'PENDING', reference: null, recorded_at: null },
  ],
  ...overrides,
});

/**
 * **Round 6's first run** (acceptance X95 to X99): five parcels across four visits (TM-261 and TM-262 are one), released for calls, with TM-257 (two rider calls unanswered: the server offers a carry) and
 * TM-255 (the rider still owes the call: no carry) in the way. **The possible collection is the server's GH₵85.00 and no sum of the cards**: each card here owes GH₵35.00, and a page that added
 * them up would say GH₵175.00.
 */
export function roundSixRun01(overrides: Json = {}): Json {
  return runFixture({
    released_for_confirmation_at: RELEASED,
    parcel_count: 5,
    visit_count: 4,
    possible_collection_minor: 8500,
    stops: [
      stopFixture('a', { confirmation_state: 'ATTEMPTED_NO_ANSWER' }),
      stopFixture('b', { confirmation_state: 'AWAITING_ATTEMPT' }),
      stopFixture('c', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
      stopFixture('d', { visit_key: VISIT_OF_TWO, recipient_parcel_count: 2 }),
      stopFixture('e'),
    ],
    blockers: [
      blockerFixture({
        rule: 'unreached',
        stop_id: STOP.a,
        order_id: ORDER.a,
        carry_paths: ['NOBODY_REACHED'],
        next_action: 'CHOOSE_CARRY_OR_REMOVE',
      }),
      blockerFixture({
        rule: 'rider_call_owed',
        stop_id: STOP.b,
        order_id: ORDER.b,
        carry_paths: [],
        next_action: 'CALL_RECIPIENT',
      }),
    ],
    ...overrides,
  });
}

/** Round 6's second run: two confirmed parcels, nothing in the way, its own code, version token and total. */
export function roundSixRun02(overrides: Json = {}): Json {
  return runFixture({
    id: OTHER_RUN_ID,
    code: 'ACC-DR-9XM4TQ',
    released_for_confirmation_at: RELEASED,
    parcel_count: 2,
    visit_count: 2,
    possible_collection_minor: 4200,
    stops: [stopFixture('f'), stopFixture('g')],
    review_token: 'token-o',
    ...overrides,
  });
}

/**
 * The API of a signed-in officer who holds `keys`, reading the run that `read` answers (and the rider's name and a ready check-in, which the run's page asks for beside it); a test adds its own
 * handlers, which win.
 */
export function runApi(
  keys: readonly string[],
  read: Handler,
  handlers: Record<string, Handler> = {},
  runId: string = RUN_ID,
): Record<string, Handler> {
  return staffApi(
    sessionWith(keys, { authorized_hubs: [{ id: RUN_HUB_ID, display_name: 'Accra Central' }] }),
    {
      [`GET /delivery-runs/${runId}`]: read,
      [`GET /ops/riders/${RIDER_ID}`]: () =>
        json(
          200,
          riderDetailFixture(riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' }), []),
          etag('rd1'),
        ),
      'GET /rider-readiness': () => json(200, readinessPage()),
      ...handlers,
    },
  );
}

/** The item at a place of a list the test has counted: a missing one fails the test by name, where a cast of the type would hide it. */
export function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) {
    throw new Error(`There is no item ${String(index)} in a list of ${String(list.length)}.`);
  }
  return item;
}
