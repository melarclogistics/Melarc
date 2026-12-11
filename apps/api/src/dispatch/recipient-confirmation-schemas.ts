import { described } from '../platform/openapi/described-schema.js';
import { PRE_DISPATCH_OUTCOMES } from './recipient-contact-attempt.schema.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';

/**
 * What the three operations of the recipient's call say, as their descriptions hold it (openapi.yaml `ConfirmationAttempt`, `RecipientConfirmation`,
 * `RecipientConfirmationItem`, `DeliveryCard`, `Location`; SLICE-002, task B1). The conformance check compares these with the contract's own, so a
 * shape that drifts from it is a finding.
 */

const UUID = { type: 'string', format: 'uuid' } as const;

/** A place (openapi.yaml `Location`): coordinates are never required. */
const LOCATION = {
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

/** The rider's view of one delivery (openapi.yaml `DeliveryCard`): never the price or how it was made. */
export const DELIVERY_CARD_SCHEMA = described({
  type: 'object',
  required: [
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
  ],
  additionalProperties: false,
  properties: {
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
  },
});

/** One record and every attempt (openapi.yaml `RecipientConfirmation`). */
export const RECIPIENT_CONFIRMATION_SCHEMA = described({
  type: 'object',
  required: ['order_id', 'state'],
  properties: {
    order_id: UUID,
    state: STATE,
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
        ],
        properties: {
          attempted_at: { type: 'string', format: 'date-time' },
          actor_id: UUID,
          performed_by_actor_type: { type: 'string', enum: ['RIDER', 'OPS'] },
          outcome: { type: 'string', enum: [...PRE_DISPATCH_OUTCOMES] },
          reason_code: { type: ['string', 'null'] },
          reason_label: { type: ['string', 'null'] },
          note: { type: 'string' },
        },
      },
    },
    refined_location_note: { type: ['string', 'null'] },
    escalated_at: { type: ['string', 'null'], format: 'date-time' },
  },
});

/** One confirmation to work (openapi.yaml `RecipientConfirmationItem`). */
export const RECIPIENT_CONFIRMATION_ITEM_SCHEMA = described({
  type: 'object',
  required: ['order_id', 'state', 'escalated_at', 'card'],
  additionalProperties: false,
  properties: {
    order_id: UUID,
    state: STATE,
    escalated_at: { type: ['string', 'null'], format: 'date-time' },
    last_outcome: { type: ['string', 'null'], enum: [...PRE_DISPATCH_OUTCOMES, null] },
    last_attempted_at: { type: ['string', 'null'], format: 'date-time' },
    last_attempted_by: { type: ['string', 'null'], enum: ['RIDER', 'OPS', null] },
    last_reason_code: { type: ['string', 'null'] },
    last_reason_label: { type: ['string', 'null'] },
    delivery_run_id: { type: ['string', 'null'], format: 'uuid' },
    delivery_stop_id: { type: ['string', 'null'], format: 'uuid' },
    card: DELIVERY_CARD_SCHEMA,
  },
});

export const RECIPIENT_CONFIRMATION_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: RECIPIENT_CONFIRMATION_ITEM_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

/** One call (openapi.yaml `ConfirmationAttempt`). */
export const CONFIRMATION_ATTEMPT_BODY = described({
  type: 'object',
  required: ['outcome'],
  additionalProperties: false,
  properties: {
    outcome: { type: 'string', enum: [...PRE_DISPATCH_OUTCOMES] },
    reason_code: { type: 'string' },
    refined_location_note: { type: 'string' },
    corrected_address: LOCATION,
    note: { type: 'string' },
  },
});
