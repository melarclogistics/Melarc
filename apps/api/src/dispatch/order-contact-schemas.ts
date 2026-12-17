import { described } from '../platform/openapi/described-schema.js';
import {
  ORDER_CONTACT_PURPOSES,
  ORDER_CONTACT_SOURCES,
  ORDER_CONTACT_STATES,
} from './order-contact.schema.js';

/**
 * What the contacts of a parcel say (openapi.yaml `OrderContact`, `OrderContactCreate`, `OrderContactList`; SLICE-002, task B7). The conformance check compares these with the contract's own.
 */
const UUID = { type: 'string', format: 'uuid' } as const;

export const ORDER_CONTACT_CREATE_BODY = described({
  type: 'object',
  required: ['purpose', 'phone', 'source'],
  additionalProperties: false,
  properties: {
    purpose: { type: 'string', enum: [...ORDER_CONTACT_PURPOSES] },
    phone: { type: 'string', minLength: 1, maxLength: 32 },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    source: { type: 'string', enum: [...ORDER_CONTACT_SOURCES] },
    delivery_date: { type: 'string', format: 'date' },
    // The sender's recorded instruction this contact applies (SLICE-002, B3).
    instruction_id: { type: 'string', format: 'uuid' },
  },
});

export const ORDER_CONTACT_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'purpose',
    'name',
    'phone',
    'source',
    'recorded_by_type',
    'recorded_at',
    'state',
    'ended_at',
    'reconfirmed_for_date',
  ],
  additionalProperties: false,
  properties: {
    id: UUID,
    purpose: { type: 'string', enum: [...ORDER_CONTACT_PURPOSES] },
    name: { type: ['string', 'null'] },
    phone: { type: 'string' },
    source: { type: 'string', enum: [...ORDER_CONTACT_SOURCES] },
    recorded_by_type: { type: 'string', enum: ['STAFF', 'RIDER'] },
    recorded_at: { type: 'string', format: 'date-time' },
    state: { type: 'string', enum: [...ORDER_CONTACT_STATES] },
    ended_at: { type: ['string', 'null'], format: 'date-time' },
    reconfirmed_for_date: { type: 'boolean' },
  },
});

export const ORDER_CONTACT_CREATED_SCHEMA = described({
  type: 'object',
  required: ['contact', 'created', 'reconfirmed_only'],
  additionalProperties: false,
  properties: {
    contact: ORDER_CONTACT_SCHEMA,
    created: { type: 'boolean' },
    reconfirmed_only: { type: 'boolean' },
  },
});

export const ORDER_CONTACT_LIST_SCHEMA = described({
  type: 'object',
  required: ['items', 'delivery_date'],
  additionalProperties: false,
  properties: {
    items: { type: 'array', items: ORDER_CONTACT_SCHEMA },
    delivery_date: { type: 'string', format: 'date' },
  },
});
