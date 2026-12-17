import { described } from '../platform/openapi/described-schema.js';

/**
 * What the promise of an order says (openapi.yaml `DeliveryCommitment`, `DeliveryCommitmentList`, `DeliveryCommitmentRevision`, `DeliveryCommitmentRevised`; SLICE-002, task B5). The conformance check
 * compares these with the contract's own.
 */
const UUID = { type: 'string', format: 'uuid' } as const;

/** The reasons an officer revises a promise for, each belonging to one party (`delivery_commitment.change_reason_code`). */
export const COMMITMENT_REVISION_REASONS = [
  'CUSTOMER_DEFERRED',
  'SENDER_SCHEDULED',
  'CORRIDOR_SCHEDULE',
  'MELARC_DELAY',
] as const;
/** Every reason a promise holds: the officer's four, and contact that failed, which the system alone records when it sets the next day (SLICE-002, the Batch 6 review). */
export const COMMITMENT_REASONS = [...COMMITMENT_REVISION_REASONS, 'CONTACT_UNSUCCESSFUL'] as const;
/** The parties that ask an officer to revise a promise (the system revises only its own, in the lane and on the call). */
export const COMMITMENT_REVISION_PARTIES = ['SENDER', 'RECIPIENT', 'MELARC'] as const;

export const DELIVERY_COMMITMENT_REVISION_BODY = described({
  type: 'object',
  required: ['committed_date', 'requested_by_party'],
  additionalProperties: false,
  properties: {
    committed_date: { type: 'string', format: 'date' },
    change_reason_code: { type: 'string', enum: [...COMMITMENT_REVISION_REASONS] },
    requested_by_party: { type: 'string', enum: [...COMMITMENT_REVISION_PARTIES] },
  },
});

export const DELIVERY_COMMITMENT_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'sequence',
    'default_date',
    'requested_date',
    'committed_date',
    'change_reason_code',
    'requested_by_party',
    'approved_by_staff_id',
    'created_at',
    'superseded_at',
  ],
  additionalProperties: false,
  properties: {
    id: UUID,
    sequence: { type: 'integer', minimum: 1 },
    default_date: { type: 'string', format: 'date' },
    requested_date: { type: ['string', 'null'], format: 'date' },
    committed_date: { type: 'string', format: 'date' },
    change_reason_code: { type: ['string', 'null'], enum: [...COMMITMENT_REASONS, null] },
    requested_by_party: {
      type: ['string', 'null'],
      enum: ['SENDER', 'RECIPIENT', 'MELARC', 'SYSTEM', null],
    },
    approved_by_staff_id: { type: ['string', 'null'], format: 'uuid' },
    created_at: { type: 'string', format: 'date-time' },
    superseded_at: { type: ['string', 'null'], format: 'date-time' },
  },
});

export const DELIVERY_COMMITMENT_LIST_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  additionalProperties: false,
  properties: {
    items: { type: 'array', items: DELIVERY_COMMITMENT_SCHEMA },
    next_page_token: { type: 'null' },
  },
});

export const DELIVERY_COMMITMENT_REVISED_SCHEMA = described({
  type: 'object',
  required: [
    'commitment',
    'previous_committed_date',
    'original_committed_date',
    'confirmation_reset',
  ],
  additionalProperties: false,
  properties: {
    commitment: DELIVERY_COMMITMENT_SCHEMA,
    previous_committed_date: { type: 'string', format: 'date' },
    original_committed_date: { type: 'string', format: 'date' },
    confirmation_reset: { type: 'boolean' },
  },
});

export const DELIVERY_COMMITMENT_BULK_BODY = described({
  type: 'object',
  required: ['committed_date', 'requested_by_party', 'items'],
  additionalProperties: false,
  properties: {
    committed_date: { type: 'string', format: 'date' },
    change_reason_code: { type: 'string', enum: [...COMMITMENT_REVISION_REASONS] },
    requested_by_party: { type: 'string', enum: [...COMMITMENT_REVISION_PARTIES] },
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 64,
      items: {
        type: 'object',
        required: ['order_id', 'if_match'],
        additionalProperties: false,
        properties: { order_id: UUID, if_match: { type: 'string', minLength: 1 } },
      },
    },
  },
});

export const DELIVERY_COMMITMENT_BULK_SCHEMA = described({
  type: 'object',
  required: ['results'],
  additionalProperties: false,
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        required: ['order_id', 'status'],
        additionalProperties: false,
        properties: {
          order_id: UUID,
          status: { type: 'string', enum: ['REVISED', 'REFUSED'] },
          confirmation_reset: { type: 'boolean' },
          etag: { type: 'string' },
          code: { type: 'string' },
          rule: { type: 'string' },
          next_action: { type: 'string' },
        },
      },
    },
  },
});
