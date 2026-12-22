/**
 * The shapes of the holding area, the senior queue and a sender's side of a held parcel (openapi.yaml; SLICE-002, tasks B9, B2 and B3): what a controller states to the description and what the services read.
 * The words shown to people are the owner's; the codes here are closed and stable.
 */
import {
  CONTACT_INSTRUCTION_KINDS,
  CONTACT_INSTRUCTION_SOURCES,
  ESCALATION_REASONS,
  HOLD_FOLLOW_UP_PURPOSES,
  VENDOR_HOLD_INSTRUCTION_TYPES,
} from './recipient-hold.schema.js';
import {
  CONTACT_DELIVERY_OUTCOMES,
  CONTACT_NEXT_ACTIONS,
  PORTAL_ACCESS,
} from './contact-exception-view.js';
import { described } from '../platform/openapi/described-schema.js';
import { EXTENSION_BLOCKERS } from './holding-extension-offer.js';

/** The headings of the holding area: each held order is under one, the first that applies. */
export const HELD_CATEGORIES = [
  'PHYSICAL',
  'REFUSAL',
  'DISPUTE',
  'ESCALATED',
  'ARRANGEMENT',
  'CONTACT',
  'SCHEDULED',
] as const;
/** The issues a held parcel is shown with. */
export const HELD_ISSUES = ['REFUSAL', 'FEE_DISPUTED', 'ORDER_DENIED'] as const;
/** Who answers for a held parcel: the hub, the holder a physical hold names, or nobody yet where a report says it is not where the load says. */
export const HELD_CUSTODY = ['HUB', 'RIDER', 'STAFF', 'UNDER_REPORT'] as const;
/** The reasons an officer states (the clock states the two others). */
export const OFFICER_ESCALATION_REASONS = ESCALATION_REASONS.slice(0, 3);
/** What a Vendor's portal answers with (the contracted list). */
export const VENDOR_RESPONSE_TYPES = [
  'CORRECTED_NUMBER',
  'ALTERNATIVE_CONTACT',
  'CLARIFICATION',
  'NO_FURTHER_INFORMATION',
] as const;
export const OFFICER_SOURCES = CONTACT_INSTRUCTION_SOURCES.filter((source) => source !== 'PORTAL');
export const REINSTATEMENT_PARTIES = ['RECIPIENT', 'VENDOR'] as const;

const uuid = { type: 'string', format: 'uuid' } as const;
const day = { type: 'string', format: 'date' } as const;
const nullableDay = { type: ['string', 'null'], format: 'date' } as const;
const instant = { type: 'string', format: 'date-time' } as const;
const words = { type: 'string', minLength: 1, maxLength: 500 } as const;
const shortWords = { type: 'string', minLength: 1, maxLength: 120 } as const;

export const HELD_PARCEL_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: [
    'order_id',
    'order_code',
    'hub_id',
    'recipient_name',
    'category',
    'confirmation_state',
    'fulfilment_state',
    'held_since',
    'age_days',
    'failed_days',
    'contact_owner',
    'committed_date',
    'last_reason',
    'follow_up',
    'extension_expires_on',
    'extension_date_limit',
    'review_on',
    'extension_offer',
    'issue',
    'senior_review',
    'next_step',
    'custody',
    'instruction',
  ],
  properties: {
    order_id: uuid,
    order_code: { type: 'string' },
    hub_id: uuid,
    recipient_name: { type: 'string' },
    category: { type: 'string', enum: [...HELD_CATEGORIES] },
    confirmation_state: { type: 'string' },
    fulfilment_state: { type: 'string' },
    held_since: { type: ['string', 'null'], format: 'date-time' },
    age_days: { type: ['integer', 'null'] },
    failed_days: { type: 'integer' },
    contact_owner: { type: ['string', 'null'], enum: ['RIDER', 'OPS', null] },
    committed_date: nullableDay,
    last_reason: { type: ['string', 'null'] },
    follow_up: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['purpose', 'follow_up_date', 'note'],
      properties: {
        purpose: { type: 'string', enum: [...HOLD_FOLLOW_UP_PURPOSES] },
        follow_up_date: nullableDay,
        note: { type: 'string' },
      },
    },
    extension_expires_on: nullableDay,
    extension_date_limit: nullableDay,
    review_on: nullableDay,
    extension_offer: {
      type: 'object',
      additionalProperties: false,
      required: [
        'can_grant',
        'blocked_by',
        'review_on_if_granted',
        'delivery_window_ends_on',
        'delivery_date_limit_if_granted',
      ],
      properties: {
        can_grant: { type: 'boolean' },
        blocked_by: { type: ['string', 'null'], enum: [...EXTENSION_BLOCKERS, null] },
        review_on_if_granted: nullableDay,
        delivery_window_ends_on: nullableDay,
        delivery_date_limit_if_granted: nullableDay,
      },
    },
    issue: { type: ['string', 'null'], enum: [...HELD_ISSUES, null] },
    senior_review: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['reason_code', 'opened_at'],
      properties: {
        reason_code: { type: 'string', enum: [...ESCALATION_REASONS] },
        opened_at: instant,
      },
    },
    next_step: { type: 'string' },
    custody: { type: 'string', enum: [...HELD_CUSTODY] },
    instruction: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['source', 'type', 'recorded_at'],
      properties: {
        source: { type: 'string', enum: [...CONTACT_INSTRUCTION_SOURCES] },
        type: {
          type: 'string',
          enum: [...VENDOR_HOLD_INSTRUCTION_TYPES, ...CONTACT_INSTRUCTION_KINDS],
        },
        recorded_at: instant,
      },
    },
  },
});

export const HELD_PARCEL_LIST_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: HELD_PARCEL_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

export const HOLD_FOLLOW_UP_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['purpose', 'note'],
  properties: {
    purpose: { type: 'string', enum: [...HOLD_FOLLOW_UP_PURPOSES] },
    follow_up_date: day,
    note: words,
  },
});
export const HOLD_FOLLOW_UP_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['id', 'order_id', 'purpose', 'follow_up_date'],
  properties: {
    id: uuid,
    order_id: uuid,
    purpose: { type: 'string', enum: [...HOLD_FOLLOW_UP_PURPOSES] },
    follow_up_date: nullableDay,
  },
});

export const ESCALATION_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['reason_code', 'note'],
  properties: {
    reason_code: { type: 'string', enum: [...OFFICER_ESCALATION_REASONS] },
    note: words,
  },
});
export const ESCALATED_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['order_id', 'state', 'reason_code'],
  properties: {
    order_id: uuid,
    state: { type: 'string', enum: ['ESCALATED'] },
    reason_code: { type: 'string' },
  },
});

export const HOLD_EXTENSION_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'vendor_agreement'],
  properties: { reason: words, vendor_agreement: words },
});
export const HOLD_EXTENSION_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['order_id', 'expires_on', 'original_deadline', 'late_approval', 'delivery_date_limit'],
  properties: {
    order_id: uuid,
    expires_on: day,
    original_deadline: day,
    late_approval: { type: 'boolean' },
    delivery_date_limit: nullableDay,
  },
});

export const REINSTATEMENT_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['party', 'note'],
  properties: { party: { type: 'string', enum: [...REINSTATEMENT_PARTIES] }, note: words },
});
export const REINSTATEMENT_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['order_id', 'reinstated', 'recipient_recorded', 'vendor_recorded'],
  properties: {
    order_id: uuid,
    reinstated: { type: 'boolean' },
    recipient_recorded: { type: 'boolean' },
    vendor_recorded: { type: 'boolean' },
  },
});

export const CONTACT_ASSISTANCE_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['response_type'],
  properties: {
    response_type: { type: 'string', enum: [...VENDOR_RESPONSE_TYPES] },
    contact_number: { type: 'string', minLength: 1, maxLength: 40 },
    contact_name: shortWords,
    note: words,
  },
});
export const INSTRUCTION_ID_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['instruction_id'],
  properties: { instruction_id: uuid },
});

export const VENDOR_HOLD_INSTRUCTION_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['instruction_type'],
  properties: {
    instruction_type: { type: 'string', enum: [...VENDOR_HOLD_INSTRUCTION_TYPES] },
    note: words,
  },
});

export const CONTACT_INSTRUCTION_BODY = described({
  type: 'object',
  additionalProperties: false,
  required: ['source', 'kind', 'from_name'],
  properties: {
    source: { type: 'string', enum: [...OFFICER_SOURCES] },
    kind: { type: 'string', enum: [...CONTACT_INSTRUCTION_KINDS] },
    contact_number: { type: 'string', minLength: 1, maxLength: 40 },
    contact_name: shortWords,
    note: words,
    from_name: shortWords,
    from_role: shortWords,
  },
});

export const CONTACT_EXCEPTION_SCHEMA = described({
  type: 'object',
  additionalProperties: false,
  required: ['order_id', 'hold', 'instructions', 'hold_instructions', 'notices'],
  properties: {
    order_id: uuid,
    hold: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['category'],
      properties: {
        category: { type: 'string', enum: [...HELD_CATEGORIES] },
        held_since: instant,
        committed_date: day,
        issue: { type: 'string', enum: [...HELD_ISSUES] },
        review_on: day,
        extension_expires_on: day,
        extension_date_limit: day,
        senior_review_opened_at: instant,
        next_step: { type: 'string' },
      },
    },
    instructions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'source', 'kind', 'recorded_at'],
        properties: {
          id: uuid,
          source: { type: 'string', enum: [...CONTACT_INSTRUCTION_SOURCES] },
          kind: { type: 'string', enum: [...CONTACT_INSTRUCTION_KINDS] },
          contact_number: { type: 'string' },
          contact_name: { type: 'string' },
          note: { type: 'string' },
          recorded_at: instant,
          from_name: { type: 'string' },
          from_role: { type: 'string' },
          applied_at: instant,
          recorded_by: uuid,
        },
      },
    },
    hold_instructions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'type', 'recorded_at'],
        properties: {
          id: uuid,
          type: { type: 'string', enum: [...VENDOR_HOLD_INSTRUCTION_TYPES] },
          note: { type: 'string' },
          recorded_at: instant,
          recorded_by: uuid,
        },
      },
    },
    notices: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'channels', 'service_date', 'decided_at', 'current'],
        properties: {
          id: uuid,
          kind: { type: 'string' },
          channels: { type: 'array', items: { type: 'string', enum: ['PORTAL', 'SMS'] } },
          service_date: nullableDay,
          decided_at: instant,
          current: { type: 'boolean' },
          deliveries: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['channel', 'outcome', 'suppression_reason'],
              properties: {
                channel: { type: 'string', enum: ['PORTAL', 'SMS'] },
                outcome: { type: 'string', enum: [...CONTACT_DELIVERY_OUTCOMES] },
                suppression_reason: { type: ['string', 'null'] },
              },
            },
          },
          portal_access: { type: 'string', enum: [...PORTAL_ACCESS] },
          next_action: { type: 'string', enum: [...CONTACT_NEXT_ACTIONS] },
          entry: {
            type: ['object', 'null'],
            additionalProperties: false,
            required: ['title', 'text'],
            properties: { title: { type: 'string' }, text: { type: 'string' } },
          },
        },
      },
    },
  },
});
