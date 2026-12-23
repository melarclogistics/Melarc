import { described } from '../platform/openapi/described-schema.js';
import { QUEUE_VIEWS } from './recipient-queue.js';
import { PRE_DISPATCH_OUTCOMES } from './recipient-contact-attempt.schema.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';

/**
 * What the three operations of the recipient's call say, as their descriptions hold it (openapi.yaml `ConfirmationAttempt`, `RecipientConfirmation`,
 * `RecipientConfirmationItem`, `DeliveryCard`, `Location`; SLICE-002, task B1). The conformance check compares these with the contract's own, so a
 * shape that drifts from it is a finding.
 */

const UUID = { type: 'string', format: 'uuid' } as const;

/** A place (openapi.yaml `Location`): coordinates are never required. */
export const LOCATION = {
  type: 'object',
  required: ['address'],
  properties: {
    address: { type: 'string' },
    landmark: { type: 'string' },
    map_link: { type: 'string', format: 'uri' },
    latitude: { type: 'number' },
    longitude: { type: 'number' },
  },
} as const;

/** The members of a place that the contract names, in the order it names them. */
export const LOCATION_MEMBERS = [
  'address',
  'landmark',
  'map_link',
  'latitude',
  'longitude',
] as const;

const STATE = { type: 'string', enum: [...RECIPIENT_CONFIRMATION_STATES] } as const;
const INSTANT = { type: 'string', format: 'date-time' } as const;

/** The paths on which a parcel nobody confirmed may be carried, each on Ops's explicit choice (R1 §1.2). */
export const CARRY_PATHS = ['NOBODY_REACHED', 'REACHED_BY_OPS', 'THIRD_PARTY_ANSWERED'] as const;

/** A time window an older call recorded (openapi.yaml `RequestedWindow`): history only. **No call takes one now** (the Product Owner, 16 December 2026: no time slots). */
const WINDOW = {
  type: 'object',
  required: ['start', 'end', 'strict'],
  additionalProperties: false,
  properties: {
    start: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
    end: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' },
    strict: { type: 'boolean' },
  },
} as const;

/** What the delivery day asks of the call (openapi.yaml `RecipientDeliveryDay`). */
const DELIVERY_DAY = {
  type: 'object',
  required: [
    'date',
    'call_required',
    'confirmed_by_rider',
    'confirmed_by_ops',
    'carry_paths',
    'carry_holds',
    'qualifying_attempt_ids',
  ],
  additionalProperties: false,
  properties: {
    date: { type: ['string', 'null'], format: 'date' },
    call_required: { type: 'boolean' },
    confirmed_by_rider: { type: 'boolean' },
    confirmed_by_ops: { type: 'boolean' },
    carry_paths: { type: 'array', items: { type: 'string', enum: [...CARRY_PATHS] } },
    carry_holds: { type: 'array', items: { type: 'string' } },
    qualifying_attempt_ids: { type: 'array', items: UUID },
  },
} as const;

/** Who is calling (openapi.yaml `RecipientCurrentCaller`); the officer's identity is told to staff alone. */
const CURRENT_CALLER = {
  type: ['object', 'null'],
  required: ['actor_type', 'mine', 'claimed_at', 'expires_at', 'takeover'],
  additionalProperties: false,
  properties: {
    actor_type: { type: 'string', enum: ['RIDER', 'OPS'] },
    actor_id: UUID,
    mine: { type: 'boolean' },
    claimed_at: INSTANT,
    expires_at: INSTANT,
    takeover: { type: 'boolean' },
  },
} as const;

/** The members of the call card, which a staff list shows without the number (task B10). */
const CARD_PROPERTIES = {
  order_id: UUID,
  order_code: { type: 'string' },
  sender_name: { type: ['string', 'null'] },
  recipient_name: { type: 'string' },
  recipient_phone: { type: 'string' },
  destination: LOCATION,
  refined_location_note: { type: ['string', 'null'] },
  zone_name: { type: 'string' },
  committed_date: { type: 'string', format: 'date' },
  payer: { type: 'string', enum: ['SENDER', 'RECIPIENT', 'SPLIT'] },
  amount_due_minor: { type: 'integer', minimum: 0 },
  payment_state: { type: 'string', enum: ['NOTHING_DUE', 'DUE_AT_DOOR'] },
  size_class: { type: 'string', enum: ['SMALL', 'MEDIUM', 'LARGE'] },
  handling_flags: {
    type: 'array',
    items: { type: 'string', enum: ['HIGH_VALUE', 'SERIALIZED_GOODS'] },
  },
  parcel_photo_evidence_id: { type: ['string', 'null'], format: 'uuid' },
} as const;
const CARD_REQUIRED = [
  'order_id',
  'order_code',
  'recipient_name',
  'recipient_phone',
  'destination',
  'zone_name',
  'committed_date',
  'payer',
  'amount_due_minor',
  'payment_state',
  'size_class',
  'handling_flags',
] as const;

/** The rider's view of one delivery (openapi.yaml `DeliveryCard`): never the price or how it was made. */
export const DELIVERY_CARD_SCHEMA = described({
  type: 'object',
  required: [...CARD_REQUIRED],
  additionalProperties: false,
  properties: CARD_PROPERTIES,
});

/** The card as a staff list shows it (openapi.yaml `MaskedDeliveryCard`): the number as a hint, and no number in its words. */
export const MASKED_DELIVERY_CARD_SCHEMA = described({
  type: 'object',
  required: [
    ...CARD_REQUIRED.filter((member) => member !== 'recipient_phone'),
    'recipient_phone_hint',
  ],
  additionalProperties: false,
  properties: {
    ...Object.fromEntries(
      Object.entries(CARD_PROPERTIES).filter(([member]) => member !== 'recipient_phone'),
    ),
    recipient_phone_hint: { type: 'string' },
  },
});

/** What became of a parcel's delivery-morning SMS for one day (openapi.yaml `MorningNotice`; SLICE-002, B8): never a confirmation, custody or a condition of dispatch. */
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

export const MORNING_NOTICE_SCHEMA = described({
  type: 'object',
  required: ['service_date', 'state', 'may_send_now'],
  additionalProperties: false,
  properties: {
    service_date: { type: 'string', format: 'date' },
    state: { type: 'string', enum: [...MORNING_NOTICE_STATES] },
    may_send_now: { type: 'boolean' },
    reason: { type: 'string' },
    at: { type: 'string', format: 'date-time' },
  },
});

/** One record and every attempt (openapi.yaml `RecipientConfirmation`). */
export const RECIPIENT_CONFIRMATION_SCHEMA = described({
  type: 'object',
  required: ['order_id', 'state', 'contact_version'],
  properties: {
    order_id: UUID,
    state: STATE,
    contact_version: UUID,
    confirmation_attempts: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'attempted_at',
          'actor_id',
          'performed_by_actor_type',
          'outcome',
          'reason_code',
          'reason_label',
          'superseded',
        ],
        properties: {
          attempted_at: { type: 'string', format: 'date-time' },
          actor_id: UUID,
          performed_by_actor_type: { type: 'string', enum: ['RIDER', 'OPS'] },
          outcome: { type: 'string', enum: [...PRE_DISPATCH_OUTCOMES] },
          reason_code: { type: ['string', 'null'] },
          reason_label: { type: ['string', 'null'] },
          note: { type: 'string' },
          superseded: { type: 'boolean' },
          attempt_id: UUID,
          delivery_run_id: { type: ['string', 'null'], format: 'uuid' },
          takeover: { type: 'boolean' },
          requested_date: { type: ['string', 'null'], format: 'date' },
          requested_window: { ...WINDOW, type: ['object', 'null'] },
          restoration: { type: ['string', 'null'] },
          agreed_by: { type: 'string', enum: ['RECIPIENT', 'DESIGNATED_RECEIVER'] },
          receiver_contact_id: UUID,
          answered_by: {
            type: 'object',
            required: ['receiver_contact_id'],
            additionalProperties: false,
            properties: { receiver_contact_id: UUID },
          },
        },
      },
    },
    refined_location_note: { type: ['string', 'null'] },
    escalated_at: { type: ['string', 'null'], format: 'date-time' },
    delivery_day: DELIVERY_DAY,
    current_caller: CURRENT_CALLER,
    replacement_unreached: { type: 'boolean', enum: [true] },
    held_for_arrangement: { type: 'boolean', enum: [true] },
    agreement_follow_up: {
      type: 'object',
      required: ['terms_change_id', 'place', 'amount_due', 'service_date', 'moves_day'],
      additionalProperties: false,
      properties: {
        terms_change_id: { type: 'string', format: 'uuid' },
        place: {
          type: 'object',
          required: ['address'],
          additionalProperties: false,
          properties: { address: { type: 'string' }, landmark: { type: 'string' } },
        },
        amount_due: {
          type: 'object',
          required: ['amount_minor', 'currency'],
          properties: {
            amount_minor: { type: 'integer' },
            currency: { type: 'string', enum: ['GHS'] },
          },
        },
        service_date: { type: 'string', format: 'date' },
        moves_day: { type: 'boolean' },
      },
    },
    morning_notice: MORNING_NOTICE_SCHEMA,
    card: DELIVERY_CARD_SCHEMA,
  },
});

const COUNT = { type: 'integer', minimum: 0 } as const;

/** What a staff queue says of one parcel beside its card (openapi.yaml `QueueEntry`; task B10). Never told to a rider. */
export const QUEUE_ENTRY_SCHEMA = described({
  type: 'object',
  required: ['views', 'record_version', 'sender_follow_up'],
  additionalProperties: false,
  properties: {
    views: { type: 'array', items: { type: 'string', enum: [...QUEUE_VIEWS] } },
    record_version: { type: 'string' },
    sender_follow_up: { type: 'boolean' },
    category: { type: 'string' },
    contact_owner: { type: 'string', enum: ['RIDER', 'OPS'] },
    next_step: { type: 'string' },
    custody: { type: 'string' },
    last_reason: { type: 'string' },
    disputed: { type: 'boolean' },
    run_state: { type: 'string' },
    released: { type: 'boolean' },
    rider: {
      type: 'object',
      required: ['id', 'name'],
      additionalProperties: false,
      properties: { id: UUID, name: { type: 'string' } },
    },
    morning_notice: {
      type: 'object',
      required: ['state'],
      additionalProperties: false,
      properties: {
        state: { type: 'string', enum: [...MORNING_NOTICE_STATES] },
        reason: { type: 'string' },
      },
    },
  },
});

/** One confirmation to work (openapi.yaml `RecipientConfirmationItem`). */
export const RECIPIENT_CONFIRMATION_ITEM_SCHEMA = described({
  type: 'object',
  required: ['order_id', 'state', 'contact_version', 'escalated_at', 'card'],
  additionalProperties: false,
  properties: {
    order_id: UUID,
    state: STATE,
    contact_version: UUID,
    escalated_at: { type: ['string', 'null'], format: 'date-time' },
    last_outcome: { type: ['string', 'null'], enum: [...PRE_DISPATCH_OUTCOMES, null] },
    last_attempted_at: { type: ['string', 'null'], format: 'date-time' },
    last_attempted_by: { type: ['string', 'null'], enum: ['RIDER', 'OPS', null] },
    last_reason_code: { type: ['string', 'null'] },
    last_reason_label: { type: ['string', 'null'] },
    delivery_run_id: { type: ['string', 'null'], format: 'uuid' },
    delivery_stop_id: { type: ['string', 'null'], format: 'uuid' },
    card: { oneOf: [DELIVERY_CARD_SCHEMA, MASKED_DELIVERY_CARD_SCHEMA] },
    delivery_day: DELIVERY_DAY,
    current_caller: CURRENT_CALLER,
    queue: QUEUE_ENTRY_SCHEMA,
  },
});

export const RECIPIENT_CONFIRMATION_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: RECIPIENT_CONFIRMATION_ITEM_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
    counts_by_view: {
      type: 'object',
      required: ['needs_ops', 'on_hold', 'rider_calls', 'confirmed', 'all'],
      additionalProperties: false,
      properties: {
        needs_ops: COUNT,
        on_hold: COUNT,
        rider_calls: COUNT,
        confirmed: COUNT,
        all: COUNT,
      },
    },
    read_at: { type: 'string', format: 'date-time' },
  },
});

/** One call (openapi.yaml `ConfirmationAttempt`). */
export const CONFIRMATION_ATTEMPT_BODY = described({
  type: 'object',
  required: ['outcome', 'contact_version'],
  additionalProperties: false,
  properties: {
    contact_version: UUID,
    outcome: { type: 'string', enum: [...PRE_DISPATCH_OUTCOMES] },
    reason_code: { type: 'string' },
    refined_location_note: { type: 'string' },
    corrected_address: LOCATION,
    answered_by: {
      type: 'object',
      required: ['receiver_contact_id'],
      additionalProperties: false,
      properties: { receiver_contact_id: { type: 'string', format: 'uuid' } },
    },
    agreement: {
      type: 'object',
      required: ['agreed_by'],
      additionalProperties: false,
      properties: {
        agreed_by: { type: 'string', enum: ['RECIPIENT', 'DESIGNATED_RECEIVER'] },
        receiver_contact_id: { type: 'string', format: 'uuid' },
        receiver: {
          type: 'object',
          required: ['name', 'phone'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            phone: { type: 'string', minLength: 1, maxLength: 32 },
          },
        },
        route_workable: { type: 'boolean' },
        amount_due_minor: { type: 'integer', minimum: 0 },
      },
    },
    note: { type: 'string' },
    requested_date: { type: 'string', format: 'date' },
    requested_window: WINDOW,
    conversation_id: UUID,
  },
});

/** Claiming a call (openapi.yaml `RecipientCallClaimRequest` and `RecipientCallClaim`; task B6). */
export const CALL_CLAIM_BODY = described({
  type: 'object',
  additionalProperties: false,
  properties: { takeover: { type: 'boolean' } },
});

export const CALL_CLAIM_SCHEMA = described({
  type: 'object',
  required: ['order_ids', 'actor_type', 'claimed_at', 'expires_at', 'takeover'],
  additionalProperties: false,
  properties: {
    order_ids: { type: 'array', items: UUID },
    actor_type: { type: 'string', enum: ['RIDER', 'OPS'] },
    claimed_at: INSTANT,
    expires_at: INSTANT,
    takeover: { type: 'boolean' },
  },
});
