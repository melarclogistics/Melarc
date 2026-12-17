import { described } from '../platform/openapi/described-schema.js';

/**
 * The requests of a different place for a parcel, their history and an officer's decision (openapi.yaml `DeliveryLocationChange`, `DeliveryLocationChangeList`, `DeliveryLocationDecision`,
 * `DeliveryLocationDecided`; SLICE-002, task B5 and the Batch 5 correction). The conformance check compares these with the contract's own.
 */
const UUID = { type: 'string', format: 'uuid' } as const;
const PLACE = {
  type: 'object',
  required: ['address'],
  additionalProperties: true,
  properties: { address: { type: 'string' }, landmark: { type: 'string' } },
} as const;

export const LOCATION_DECISIONS = ['ACCEPT', 'DECLINE'] as const;

export const DELIVERY_LOCATION_DECISION_BODY = described({
  type: 'object',
  required: ['request_id', 'decision'],
  additionalProperties: false,
  properties: {
    request_id: UUID,
    decision: { type: 'string', enum: [...LOCATION_DECISIONS] },
    note: { type: 'string', minLength: 1, maxLength: 500 },
  },
});

export const DELIVERY_LOCATION_CHANGE_SCHEMA = described({
  type: 'object',
  required: [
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
  ],
  additionalProperties: false,
  properties: {
    id: UUID,
    requested_by: { type: 'string', enum: ['RECIPIENT', 'VENDOR'] },
    recorded_by_type: { type: 'string', enum: ['RIDER', 'OPS'] },
    recorded_at: { type: 'string', format: 'date-time' },
    original: PLACE,
    requested: PLACE,
    note: { type: ['string', 'null'] },
    attempt_id: { type: ['string', 'null'], format: 'uuid' },
    agreement: {
      type: ['object', 'null'],
      required: ['agreed_by', 'service_date', 'applied'],
      additionalProperties: false,
      properties: {
        agreed_by: { type: 'string', enum: ['RECIPIENT', 'DESIGNATED_RECEIVER'] },
        route_workable: { type: ['boolean', 'null'] },
        service_date: { type: 'string', format: 'date' },
        applied: { type: 'boolean' },
      },
    },
    decision: {
      type: ['string', 'null'],
      enum: ['APPLIED_BY_RULE', 'ACCEPTED', 'DECLINED', 'APPLIED_BY_CHANGE', null],
    },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
    decided_by_type: { type: ['string', 'null'], enum: ['SYSTEM', 'STAFF', null] },
    decision_note: { type: ['string', 'null'] },
  },
});

export const DELIVERY_LOCATION_CHANGE_LIST_SCHEMA = described({
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: { items: { type: 'array', items: DELIVERY_LOCATION_CHANGE_SCHEMA } },
});

export const DELIVERY_LOCATION_DECIDED_SCHEMA = described({
  type: 'object',
  required: ['confirmation_state', 'request'],
  additionalProperties: false,
  properties: {
    confirmation_state: { type: ['string', 'null'] },
    request: DELIVERY_LOCATION_CHANGE_SCHEMA,
  },
});
