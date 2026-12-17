import { described } from '../platform/openapi/described-schema.js';
import { READINESS_ACTORS, READINESS_STATUSES } from './rider-readiness.schema.js';

/**
 * What the four operations of a rider's day say, as their descriptions hold it (openapi.yaml `RiderReadinessRecord`, `RiderReadiness`,
 * `MotorcycleIssueReport`, `MotorcycleClearance`, `MotorcycleReport`; SLICE-002, task C4). The conformance check compares these with the contract's.
 */
const UUID = { type: 'string', format: 'uuid' } as const;
const DATE = { type: 'string', format: 'date' } as const;
const INSTANT = { type: ['string', 'null'], format: 'date-time' } as const;

export const READINESS_FAILURES = [
  'rider_not_active',
  'not_checked_in',
  'no_device',
  'no_motorcycle',
  'motorcycle_reported',
  'motorcycle_not_checked',
] as const;

export const RIDER_READINESS_BODY = described({
  type: 'object',
  required: ['service_date', 'status'],
  additionalProperties: false,
  properties: {
    service_date: DATE,
    status: { type: 'string', enum: [...READINESS_STATUSES] },
    motorcycle_registration: { type: ['string', 'null'], maxLength: 32 },
    motorcycle_serviceable: { type: 'boolean' },
    note: { type: 'string', maxLength: 500 },
  },
});

export const MOTORCYCLE_REPORT_BODY = described({
  type: 'object',
  required: ['motorcycle_registration', 'reference', 'description'],
  additionalProperties: false,
  properties: {
    motorcycle_registration: { type: 'string', minLength: 2, maxLength: 32 },
    reference: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', minLength: 1, maxLength: 500 },
    hub_id: UUID,
  },
});

export const MOTORCYCLE_CLEARANCE_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } },
});

const READINESS = {
  type: 'object',
  required: [
    'rider_id',
    'responsible_hub_id',
    'service_date',
    'status',
    'motorcycle',
    'ready',
    'failures',
  ],
  additionalProperties: false,
  properties: {
    rider_id: UUID,
    responsible_hub_id: UUID,
    service_date: DATE,
    status: { type: ['string', 'null'], enum: [...READINESS_STATUSES, null] },
    motorcycle: {
      type: ['object', 'null'],
      required: ['registration', 'serviceable', 'blocked'],
      additionalProperties: false,
      properties: {
        registration: { type: 'string' },
        serviceable: { type: ['boolean', 'null'] },
        blocked: { type: 'boolean' },
      },
    },
    ready: { type: 'boolean' },
    failures: { type: 'array', items: { type: 'string', enum: [...READINESS_FAILURES] } },
    recorded_at: INSTANT,
    recorded_by_actor_type: { type: ['string', 'null'], enum: [...READINESS_ACTORS, null] },
  },
} as const;

export const RIDER_READINESS_SCHEMA = described(READINESS);

const REPORT_PROPERTIES = {
  id: UUID,
  registration: { type: 'string' },
  responsible_hub_id: UUID,
  reference: { type: 'string' },
  description: { type: 'string' },
  reported_by_actor_type: { type: 'string', enum: [...READINESS_ACTORS] },
  reported_at: { type: 'string', format: 'date-time' },
  cleared_at: INSTANT,
  clear_reason: { type: ['string', 'null'] },
} as const;

const REPORT_REQUIRED = [
  'id',
  'registration',
  'responsible_hub_id',
  'reference',
  'description',
  'reported_by_actor_type',
  'reported_at',
  'cleared_at',
  'clear_reason',
] as const;

export const MOTORCYCLE_REPORT_SCHEMA = described({
  type: 'object',
  required: [...REPORT_REQUIRED],
  additionalProperties: false,
  properties: REPORT_PROPERTIES,
});

export const RIDER_READINESS_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token', 'open_reports'],
  properties: {
    items: { type: 'array', items: READINESS },
    next_page_token: { type: ['string', 'null'] },
    open_reports: {
      type: 'array',
      items: {
        type: 'object',
        required: [...REPORT_REQUIRED, 'etag'],
        additionalProperties: false,
        properties: { ...REPORT_PROPERTIES, etag: { type: 'string' } },
      },
    },
  },
});
