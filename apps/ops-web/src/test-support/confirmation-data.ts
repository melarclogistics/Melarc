/**
 * The answers the recipient-confirmation screens (SLICE-002, E2) are tested against, **as data** (no response, no test runner: the browser tests build their stand-in on them as well): **synthetic, in the shape the contract gives** (`RecipientConfirmationItem`, `RecipientConfirmation`, `HeldParcel`, the
 * contacts and the sender's exception), with a masked hint in every list and the number to dial only in a record. A number here is a made-up one that no person holds.
 */
export const CONFIRMATION_HUB_ID = '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d';
export const ORDER_A = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
export const ORDER_B = '2b3c4d5e-6f70-4b8c-9d0e-1f2a3b4c5d6e';
export const ORDER_C = '3c4d5e6f-7081-4c9d-8e1f-2a3b4c5d6e7f';
export const VERSION_A = '4d5e6f70-8192-4d0e-9f2a-3b4c5d6e7f80';
export const VERSION_B = '5e6f7081-92a3-4e1f-8a3b-4c5d6e7f8091';
export const RUN_ID = '6f708192-a3b4-4f20-8b4c-5d6e7f8091a2';
export const STOP_ID = '708192a3-b4c5-4031-8c5d-6e7f8091a2b3';
export const TODAY_RUN_CODE = 'ACC-DR-4HM7QP';

/** The keys of an officer who works the calls and reads the sender's exception, and of one who may also apply a corrected number. */
export const WORK_KEYS = [
  'dispatch.read',
  'dispatch.recipient_confirmation.work',
  'settings.reason.read',
] as const;
export const SENDER_KEYS = [...WORK_KEYS, 'delivery.read'] as const;
export const APPLY_KEYS = [...SENDER_KEYS, 'pricing.read', 'hub.intake.itemize'] as const;

export const location = (address = '12 Palm Road, Accra') => ({
  address,
  landmark: 'Opposite the pharmacy',
});

export function maskedCard(overrides: Record<string, unknown> = {}) {
  return {
    order_id: ORDER_A,
    order_code: 'ACC-OR-7KQ2MZ',
    sender_name: 'Demo Fabrics Ltd',
    recipient_name: 'Ama Mensah',
    recipient_phone_hint: '+233 ***** 567',
    destination: location(),
    refined_location_note: null,
    zone_name: 'Osu',
    committed_date: '2026-12-19',
    payer: 'RECIPIENT',
    amount_due_minor: 3500,
    payment_state: 'DUE_AT_DOOR',
    size_class: 'SMALL',
    handling_flags: [],
    parcel_photo_evidence_id: null,
    ...overrides,
  };
}

export function fullCard(overrides: Record<string, unknown> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the hint is left out: a record carries the whole number.
  const { recipient_phone_hint, ...rest } = maskedCard();
  return { ...rest, recipient_phone: '+233240123567', ...overrides };
}

export const queueEntry = (overrides: Record<string, unknown> = {}) => ({
  views: ['NEEDS_OPS', 'ALL'],
  record_version: 'v1',
  sender_follow_up: false,
  disputed: false,
  released: false,
  ...overrides,
});

export function queueItem(overrides: Record<string, unknown> = {}) {
  const orderId = (overrides.order_id as string | undefined) ?? ORDER_A;
  return {
    order_id: orderId,
    state: 'AWAITING_ATTEMPT',
    contact_version: VERSION_A,
    escalated_at: null,
    last_outcome: null,
    last_attempted_at: null,
    last_attempted_by: null,
    last_reason_code: null,
    last_reason_label: null,
    delivery_run_id: null,
    delivery_stop_id: null,
    card: maskedCard({ order_id: orderId }),
    queue: queueEntry(),
    ...overrides,
  };
}

export const countsByView = (overrides: Record<string, number> = {}) => ({
  needs_ops: 2,
  on_hold: 1,
  rider_calls: 3,
  confirmed: 4,
  all: 9,
  ...overrides,
});

/** The body of a page of the queue, as the server gives it. */
export const queuePageBody = (
  items: readonly unknown[],
  extras: Record<string, unknown> = {},
  next: string | null = null,
) => ({
  items,
  next_page_token: next,
  counts_by_view: countsByView(),
  read_at: '2026-12-19T08:30:00.000Z',
  ...extras,
});

export const deliveryDay = (overrides: Record<string, unknown> = {}) => ({
  date: '2026-12-19',
  call_required: true,
  confirmed_by_rider: false,
  confirmed_by_ops: false,
  carry_paths: [],
  carry_holds: [],
  qualifying_attempt_ids: [],
  ...overrides,
});

export const attempt = (overrides: Record<string, unknown> = {}) => ({
  attempted_at: '2026-12-19T07:50:00.000Z',
  actor_id: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
  performed_by_actor_type: 'OPS',
  outcome: 'unreachable',
  reason_code: 'NO_ANSWER',
  reason_label: 'No answer',
  attempt_id: 'a1a2a3a4-b1b2-4c1c-8d1d-e1e2e3e4e5e6',
  delivery_run_id: null,
  takeover: false,
  requested_date: null,
  superseded: false,
  ...overrides,
});

export function record(overrides: Record<string, unknown> = {}) {
  const orderId = (overrides.order_id as string | undefined) ?? ORDER_A;
  return {
    order_id: orderId,
    card: fullCard({ order_id: orderId }),
    contact_version: VERSION_A,
    state: 'ATTEMPTED_NO_ANSWER',
    confirmation_attempts: [attempt()],
    refined_location_note: null,
    escalated_at: null,
    morning_notice: { service_date: '2026-12-19', state: 'DUE', may_send_now: true },
    delivery_day: deliveryDay(),
    ...overrides,
  };
}

/**
 * A record the server tells staff is **a hold that names nothing** (contract 5.191.0): `DETAILS_CORRECTION_REQUIRED` because its last call that counts reached the recipient and agreed nothing (a `reschedule`
 * that names no day), with `held_for_arrangement: true`, which is told to staff and only when so. `recordHeldForOps` is the other hold: the recipient asked for a day, nothing is decided, and the field is absent.
 */
export const recordHeldForArrangement = (overrides: Record<string, unknown> = {}) =>
  record({
    state: 'DETAILS_CORRECTION_REQUIRED',
    held_for_arrangement: true,
    confirmation_attempts: [
      attempt({
        outcome: 'reschedule',
        reason_code: null,
        reason_label: null,
        note: 'Leaves the office at 2 pm; the route cannot do that',
        requested_date: null,
      }),
    ],
    ...overrides,
  });

export const recordHeldForOps = (overrides: Record<string, unknown> = {}) =>
  record({
    state: 'DETAILS_CORRECTION_REQUIRED',
    confirmation_attempts: [
      attempt({
        outcome: 'reschedule',
        reason_code: null,
        reason_label: null,
        requested_date: '2026-12-21',
      }),
    ],
    ...overrides,
  });

/**
 * The server's decision on a held parcel's one extension (`extension_offer`), as it answers a reader who may grant it: a first grant, so there is no running extension and no date limit on the parcel. The shapes of the
 * other answers (an officer who is not senior, a used extension, a parcel that cannot have one) are the captured ones of `test/fixtures/held-parcels/` (`held-parcel-capture.ts`), which a test of those cases uses.
 */
export const extensionOffer = (overrides: Record<string, unknown> = {}) => ({
  can_grant: true,
  blocked_by: null,
  review_on_if_granted: '2027-01-05',
  delivery_window_ends_on: '2026-12-31',
  delivery_date_limit_if_granted: '2027-01-02',
  ...overrides,
});

export const heldParcel = (overrides: Record<string, unknown> = {}) => ({
  order_id: ORDER_A,
  order_code: 'ACC-OR-7KQ2MZ',
  hub_id: CONFIRMATION_HUB_ID,
  recipient_name: 'Ama Mensah',
  category: 'CONTACT',
  confirmation_state: 'ATTEMPTED_NO_ANSWER',
  fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
  held_since: '2026-12-15T09:00:00.000Z',
  age_days: 4,
  failed_days: 2,
  contact_owner: 'OPS',
  committed_date: '2026-12-19',
  last_reason: 'NO_ANSWER',
  follow_up: null,
  extension_expires_on: null,
  extension_date_limit: null,
  review_on: '2026-12-29',
  extension_offer: extensionOffer(),
  issue: null,
  senior_review: null,
  next_step: 'CALL_AGAIN',
  custody: 'HUB',
  instruction: null,
  ...overrides,
});

export const heldPageBody = (items: readonly unknown[], next: string | null = null) => ({
  items,
  next_page_token: next,
});

export const exception = (overrides: Record<string, unknown> = {}) => ({
  order_id: ORDER_A,
  hold: null,
  instructions: [],
  hold_instructions: [],
  notices: [],
  ...overrides,
});

export const contactsBody = (items: readonly unknown[] = [], date = '2026-12-19') => ({
  items,
  delivery_date: date,
});

export const reasonsBody = () => [
  { code: 'NO_ANSWER', label: 'No answer', active: true, requiresNote: false },
  { code: 'NUMBER_INCORRECT', label: 'Number incorrect', active: true, requiresNote: false },
  {
    code: 'THIRD_PARTY_ANSWERED',
    label: 'Someone else answered',
    active: true,
    requiresNote: true,
  },
];

/** The empty list of runs of the day the queue's run filter reads, and a list of one. */
export const noRunsBody = () => ({ items: [], next_page_token: null });
export const oneRunBody = () => ({
  items: [{ id: RUN_ID, code: TODAY_RUN_CODE, state: 'DRAFT', assigned_rider_id: null }],
  next_page_token: null,
});
