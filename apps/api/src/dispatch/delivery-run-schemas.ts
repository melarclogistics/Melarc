import { described } from '../platform/openapi/described-schema.js';
import {
  APPROVAL_CLEARANCES,
  APPROVAL_END_CAUSES,
  APPROVAL_STATES,
  CARRY_PATH_VALUES,
} from './delivery-run-approval.schema.js';
import {
  ASSISTED_CONFIRMATION_METHODS,
  ASSISTED_REASONS,
  CUSTODY_STATES,
  RECEIPT_METHODS,
  RECEIPT_STATES,
} from './delivery-run-receipt.schema.js';
import { CARD_DIFFERENCES } from './delivery-run-receipt-view.js';
import {
  DISCREPANCY_KINDS,
  DISCREPANCY_PENDING_ACTIONS,
  DISCREPANCY_RESOLUTIONS,
  DISCREPANCY_STATES,
  MAX_DISCREPANCY_EVIDENCE,
  RECALL_PARCEL_OUTCOMES,
  RECALL_STATES,
} from './delivery-run-recovery.schema.js';
import { DELIVERY_STOP_STATES } from './delivery-stop.schema.js';
import { DELIVERY_RUN_STATES } from './delivery-run.schema.js';
import { LOAD_PRECEDENCE, NEXT_ACTIONS } from './load-approval.js';
import {
  DELIVERY_CARD_SCHEMA,
  LOCATION,
  MASKED_DELIVERY_CARD_SCHEMA,
} from './recipient-confirmation-schemas.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';

/**
 * What the six operations of the draft run say, as their descriptions hold it (openapi.yaml `DeliveryRunCreate`, `DeliveryStopOrder`,
 * `RiderAssignment`, `DeliveryRun`, `DeliveryStop`, `ReadyPoolOrder`; SLICE-002, task C1). The conformance check compares these with the contract's own.
 */

const UUID = { type: 'string', format: 'uuid' } as const;
const INSTANT = { type: ['string', 'null'], format: 'date-time' } as const;
const COUNT = { type: 'integer', minimum: 0 } as const;
/** The orders one run takes at once: a technical maximum, never a rider's capacity (D-02-24). */
export const MAX_RUN_ORDERS = 64;

/** An order's revision as the pool gives it: opaque, one order's own (openapi.yaml `ReadyPoolOrder.revision`, `ReviewedParcel`). */
const REVISION = { type: 'string', minLength: 1, maxLength: 128 } as const;

/** The revisions a planner reviewed, one entry for each order of the request (openapi.yaml `ReviewedParcel`; F1 of the review of Batch 11). */
const REVIEWED_PARCELS = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_RUN_ORDERS,
  items: {
    type: 'object',
    required: ['order_id', 'revision'],
    additionalProperties: false,
    properties: { order_id: UUID, revision: REVISION },
  },
} as const;

export const DELIVERY_RUN_CREATE_BODY = described({
  type: 'object',
  required: ['order_ids', 'service_date'],
  additionalProperties: false,
  properties: {
    order_ids: { type: 'array', minItems: 1, maxItems: MAX_RUN_ORDERS, items: UUID },
    service_date: { type: 'string', format: 'date' },
    courier_provider_id: UUID,
    priority_reason: { type: 'string', minLength: 1, maxLength: 500 },
    reviewed: REVIEWED_PARCELS,
  },
});

export const DELIVERY_STOP_ORDER_BODY = described({
  type: 'object',
  required: ['ordered_stop_ids'],
  additionalProperties: false,
  properties: {
    ordered_stop_ids: { type: 'array', minItems: 1, maxItems: MAX_RUN_ORDERS, items: UUID },
  },
});

export const DELIVERY_RIDER_ASSIGNMENT_BODY = described({
  type: 'object',
  required: ['rider_id'],
  additionalProperties: false,
  properties: { rider_id: UUID },
});

const STOP_IDS = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_RUN_ORDERS,
  uniqueItems: true,
  items: UUID,
} as const;
const REASON_CODE = { type: 'string', maxLength: 64 } as const;
const NOTE = { type: 'string', maxLength: 500 } as const;

export const DELIVERY_STOPS_ADD_BODY = described({
  type: 'object',
  required: ['order_ids'],
  additionalProperties: false,
  properties: {
    order_ids: { type: 'array', minItems: 1, maxItems: MAX_RUN_ORDERS, items: UUID },
    priority_reason: { type: 'string', minLength: 1, maxLength: 500 },
    reviewed: REVIEWED_PARCELS,
  },
});

export const DELIVERY_STOP_REMOVAL_BODY = described({
  type: 'object',
  required: ['stop_ids', 'reason_code'],
  additionalProperties: false,
  properties: { stop_ids: STOP_IDS, reason_code: REASON_CODE, note: NOTE },
});

export const DELIVERY_STOPS_TRANSFER_BODY = described({
  type: 'object',
  required: ['stop_ids', 'target_run_id', 'target_etag'],
  additionalProperties: false,
  properties: {
    stop_ids: STOP_IDS,
    target_run_id: UUID,
    target_etag: { type: 'string', maxLength: 128 },
  },
});

export const DELIVERY_RUN_CANCEL_BODY = described({
  type: 'object',
  required: ['reason_code'],
  additionalProperties: false,
  properties: {
    reason_code: REASON_CODE,
    note: NOTE,
    accounted_for: {
      type: 'array',
      maxItems: MAX_RUN_ORDERS,
      items: {
        type: 'object',
        required: ['order_id', 'reference'],
        additionalProperties: false,
        properties: { order_id: UUID, reference: { type: 'string', minLength: 1, maxLength: 200 } },
      },
    },
  },
});

export const DELIVERY_RUN_REOPEN_BODY = described({
  type: 'object',
  required: ['note'],
  additionalProperties: false,
  properties: { note: NOTE },
});

/** The card without the number and the photo: a rider's unreleased draft (openapi.yaml `DeliveryPlanningCard`). */
const PLANNING_CARD = {
  type: 'object',
  required: [
    'order_id',
    'order_code',
    'recipient_name',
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
  },
} as const;

/** What was written on the parcel (openapi.yaml `DeliveryStopOriginal`, task D2): the recipient's name, number and place as the order first held them. */
const STOP_ORIGINAL = {
  type: 'object',
  required: ['recipient_name', 'recipient_phone', 'destination'],
  additionalProperties: false,
  properties: {
    recipient_name: { type: 'string' },
    recipient_phone: { type: 'string' },
    destination: LOCATION,
  },
} as const;

/** The same for staff, with no number of the recipient's (openapi.yaml `MaskedDeliveryStopOriginal`, 5.193.0). */
const MASKED_STOP_ORIGINAL = {
  type: 'object',
  required: ['recipient_name', 'destination'],
  additionalProperties: false,
  properties: {
    recipient_name: { type: 'string' },
    destination: LOCATION,
  },
} as const;

/**
 * The card of a stop and of a parcel of the pool, in either form (openapi.yaml 5.193.0, the staged plan P1 and P2 of the staff payload review): the rider's full `DeliveryCard`, or the
 * `MaskedDeliveryCard` a staff queue already carries. Stage E1 widened the contract before any answer changed; since stage E2 (5.194.0) the API gives staff the masked form (the pool and the stops of a run) and the
 * rider the full one, and the contract still accepts both of each until the Product Owner decides the breaking removal.
 */
const EITHER_DELIVERY_CARD = {
  oneOf: [DELIVERY_CARD_SCHEMA, MASKED_DELIVERY_CARD_SCHEMA],
} as const;

const DELIVERY_STOP = {
  type: 'object',
  required: ['id', 'order_id', 'sequence', 'state'],
  properties: {
    id: UUID,
    order_id: UUID,
    sequence: { type: 'integer' },
    state: { type: 'string', enum: [...DELIVERY_STOP_STATES] },
    refined_location_note: { type: ['string', 'null'] },
    skip_reason_code: { type: ['string', 'null'] },
    visit_key: UUID,
    new_since_release: { type: 'boolean' },
    confirmation_state: {
      type: ['string', 'null'],
      enum: [...RECIPIENT_CONFIRMATION_STATES, null],
    },
    card: EITHER_DELIVERY_CARD,
    planning: PLANNING_CARD,
    original: { oneOf: [STOP_ORIGINAL, MASKED_STOP_ORIGINAL] },
    differences: { type: 'array', items: { type: 'string', enum: [...CARD_DIFFERENCES] } },
    recipient_parcel_count: { type: 'integer', minimum: 1 },
    // The door's facts of the contract, which the delivery slice (SLICE-003) writes: declared, and absent from every answer until then.
    arrived_at: INSTANT,
    closed_at: INSTANT,
    failure_reason_code: { type: ['string', 'null'] },
    consumed_delivery_attempt: { type: ['boolean', 'null'], readOnly: true },
    payment_taken: { type: 'boolean' },
    otp_overridden: { type: 'boolean' },
  },
} as const;

/** An approval of a run's load as staff read it (openapi.yaml `DeliveryRunApproval`, task D1). */
const APPROVAL_SUMMARY_PROPERTIES = {
  id: UUID,
  state: { type: 'string', enum: [...APPROVAL_STATES] },
  approved_at: { type: 'string', format: 'date-time' },
  approved_by: UUID,
  ended_at: INSTANT,
  ended_cause: { type: ['string', 'null'], enum: [...APPROVAL_END_CAUSES, null] },
} as const;

const APPROVAL = {
  type: ['object', 'null'],
  required: [
    'id',
    'state',
    'approved_at',
    'approved_by',
    'ended_at',
    'ended_cause',
    'expired',
    'rider_id',
    'replaces',
    'end_note',
    'parcels',
  ],
  additionalProperties: false,
  properties: {
    ...APPROVAL_SUMMARY_PROPERTIES,
    expired: { type: 'boolean' },
    rider_id: UUID,
    replaces: { type: ['string', 'null'], format: 'uuid' },
    end_note: { type: ['string', 'null'] },
    parcels: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'order_id',
          'stop_id',
          'clearance',
          'committed_date',
          'amount_due_minor',
          'kept_reason',
          'kept_paths',
          'evidence_attempt_ids',
        ],
        additionalProperties: false,
        properties: {
          order_id: UUID,
          stop_id: UUID,
          clearance: { type: 'string', enum: [...APPROVAL_CLEARANCES] },
          committed_date: { type: 'string', format: 'date' },
          amount_due_minor: COUNT,
          kept_reason: { type: ['string', 'null'] },
          kept_paths: {
            type: ['array', 'null'],
            items: { type: 'string', enum: [...CARRY_PATH_VALUES] },
          },
          evidence_attempt_ids: { type: 'array', items: UUID },
        },
      },
    },
  },
} as const;

const BLOCKER = {
  type: 'object',
  required: ['code', 'rule', 'stop_id', 'order_id', 'carry_paths', 'next_action'],
  additionalProperties: false,
  properties: {
    code: { type: 'string', enum: [...LOAD_PRECEDENCE] },
    rule: { type: 'string' },
    stop_id: { type: ['string', 'null'], format: 'uuid' },
    order_id: { type: ['string', 'null'], format: 'uuid' },
    carry_paths: { type: 'array', items: { type: 'string', enum: [...CARRY_PATH_VALUES] } },
    next_action: { type: 'string', enum: [...NEXT_ACTIONS] },
  },
} as const;

/** The receipt of a load, without the amounts (openapi.yaml `DeliveryRunReceiptSummary`, task D2). */
const RECEIPT_SUMMARY_PROPERTIES = {
  id: UUID,
  approval_id: UUID,
  state: { type: 'string', enum: [...RECEIPT_STATES] },
  method: { type: 'string', enum: [...RECEIPT_METHODS] },
  recorded_by_type: { type: 'string', enum: ['RIDER', 'STAFF'] },
  recorded_by: { type: ['string', 'null'], format: 'uuid' },
  recorded_by_display: { type: ['string', 'null'] },
  confirmation_method: {
    type: ['string', 'null'],
    enum: [...ASSISTED_CONFIRMATION_METHODS, null],
  },
  assisted_reason: { type: ['string', 'null'], enum: [...ASSISTED_REASONS, null] },
  received_at: { type: 'string', format: 'date-time' },
  parcel_count: { type: 'integer', minimum: 1 },
  recalled_at: INSTANT,
} as const;
const RECEIPT_REQUIRED = [
  'id',
  'approval_id',
  'state',
  'method',
  'recorded_by_type',
  'recorded_by',
  'recorded_by_display',
  'confirmation_method',
  'assisted_reason',
  'received_at',
  'parcel_count',
  'recalled_at',
] as const;

const RECEIPT_SUMMARY = {
  type: 'object',
  required: RECEIPT_REQUIRED,
  additionalProperties: false,
  properties: RECEIPT_SUMMARY_PROPERTIES,
} as const;

/** The latest receipt of the run's load as its reader may see it; the amounts expected are staff's. */
const RECEIPT = {
  type: ['object', 'null'],
  required: RECEIPT_REQUIRED,
  additionalProperties: false,
  properties: {
    ...RECEIPT_SUMMARY_PROPERTIES,
    expectations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['order_id', 'expected_minor', 'conditional', 'state'],
        additionalProperties: false,
        properties: {
          order_id: UUID,
          expected_minor: { type: 'integer', minimum: 1 },
          conditional: { type: 'boolean' },
          state: { type: 'string', enum: [...CUSTODY_STATES] },
        },
      },
    },
  },
} as const;

/** The approved load a rider's draft shows (openapi.yaml `DeliveryRunApprovedLoad`, task D2): what the acknowledgement names and is asked with. */
const APPROVED_LOAD = {
  type: ['object', 'null'],
  required: ['approval_id', 'approved_at', 'parcel_count', 'review_token'],
  additionalProperties: false,
  properties: {
    approval_id: UUID,
    approved_at: { type: 'string', format: 'date-time' },
    parcel_count: { type: 'integer', minimum: 1 },
    review_token: { type: 'string' },
  },
} as const;

/** A report against a load (openapi.yaml `DeliveryLoadDiscrepancy`, task D2 part 2): the rider's own, or any of the run's for staff. */
const DISCREPANCY = {
  type: 'object',
  required: [
    'id',
    'kind',
    'order_id',
    'parcel_reference',
    'note',
    'evidence_ids',
    'state',
    'approval_id',
    'receipt_id',
    'reported_at',
    'resolution',
    'resolved_at',
    'resolution_note',
    'identified_order_id',
    'pending_action',
    'verification_reference',
  ],
  additionalProperties: false,
  properties: {
    id: UUID,
    kind: { type: 'string', enum: [...DISCREPANCY_KINDS] },
    order_id: { type: ['string', 'null'], format: 'uuid' },
    parcel_reference: { type: ['string', 'null'] },
    note: { type: ['string', 'null'] },
    evidence_ids: { type: 'array', items: UUID },
    state: { type: 'string', enum: [...DISCREPANCY_STATES] },
    approval_id: { type: ['string', 'null'], format: 'uuid' },
    receipt_id: { type: ['string', 'null'], format: 'uuid' },
    reported_at: { type: 'string', format: 'date-time' },
    resolution: { type: ['string', 'null'], enum: [...DISCREPANCY_RESOLUTIONS, null] },
    resolved_at: INSTANT,
    resolution_note: { type: ['string', 'null'] },
    identified_order_id: { type: ['string', 'null'], format: 'uuid' },
    pending_action: { type: ['string', 'null'], enum: [...DISCREPANCY_PENDING_ACTIONS, null] },
    verification_reference: { type: ['string', 'null'] },
  },
} as const;

/** The recall of a received load, parcel by parcel (openapi.yaml `DeliveryRunRecall`, task D2 part 2): staff only. */
const RECALL = {
  type: ['object', 'null'],
  required: [
    'id',
    'receipt_id',
    'state',
    'opened_by',
    'opened_at',
    'escalated_at',
    'completed_at',
    'parcels',
  ],
  additionalProperties: false,
  properties: {
    id: UUID,
    receipt_id: UUID,
    state: { type: 'string', enum: [...RECALL_STATES] },
    opened_by: UUID,
    opened_at: { type: 'string', format: 'date-time' },
    escalated_at: INSTANT,
    completed_at: INSTANT,
    parcels: {
      type: 'array',
      items: {
        type: 'object',
        required: ['order_id', 'outcome', 'reference', 'recorded_by', 'recorded_at'],
        additionalProperties: false,
        properties: {
          order_id: UUID,
          outcome: { type: 'string', enum: ['PENDING', ...RECALL_PARCEL_OUTCOMES] },
          reference: { type: ['string', 'null'] },
          recorded_by: { type: ['string', 'null'], format: 'uuid' },
          recorded_at: INSTANT,
        },
      },
    },
  },
} as const;

export const DELIVERY_RUN_DISCREPANCY_BODY = described({
  type: 'object',
  required: ['kind'],
  additionalProperties: false,
  properties: {
    approval_id: UUID,
    receipt_id: UUID,
    kind: { type: 'string', enum: [...DISCREPANCY_KINDS] },
    order_id: UUID,
    parcel_reference: { type: 'string', minLength: 1, maxLength: 64 },
    note: { type: 'string', minLength: 1, maxLength: 500 },
    evidence_ids: {
      type: 'array',
      maxItems: MAX_DISCREPANCY_EVIDENCE,
      uniqueItems: true,
      items: UUID,
    },
  },
});

export const DELIVERY_RUN_DISCREPANCY_RESOLUTION_BODY = described({
  type: 'object',
  required: ['resolution'],
  additionalProperties: false,
  properties: {
    resolution: {
      type: 'string',
      enum: DISCREPANCY_RESOLUTIONS.filter((each) => each !== 'RECALLED'),
    },
    reference: { type: 'string', minLength: 1, maxLength: 200 },
    incident_reference: { type: 'string', minLength: 1, maxLength: 120 },
    identified_order_id: UUID,
    note: { type: 'string', minLength: 1, maxLength: 500 },
  },
});

export const DELIVERY_RUN_RECALL_BODY = described({
  type: 'object',
  additionalProperties: false,
  properties: {
    verified: {
      type: 'array',
      maxItems: MAX_RUN_ORDERS,
      items: {
        type: 'object',
        required: ['order_id', 'reference'],
        additionalProperties: false,
        properties: { order_id: UUID, reference: { type: 'string', minLength: 1, maxLength: 120 } },
      },
    },
    held: {
      type: 'array',
      maxItems: MAX_RUN_ORDERS,
      items: {
        type: 'object',
        required: ['order_id', 'incident_reference'],
        additionalProperties: false,
        properties: {
          order_id: UUID,
          incident_reference: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
    },
    escalate: { type: 'boolean' },
  },
});

export const DELIVERY_RUN_ACKNOWLEDGE_BODY = described({
  type: 'object',
  required: ['approval_id', 'review_token'],
  additionalProperties: false,
  properties: {
    approval_id: UUID,
    review_token: { type: 'string', minLength: 1, maxLength: 64 },
  },
});

export const DELIVERY_RUN_RECEIPT_BODY = described({
  type: 'object',
  required: ['approval_id', 'review_token', 'confirmation_method', 'reason'],
  additionalProperties: false,
  properties: {
    approval_id: UUID,
    review_token: { type: 'string', minLength: 1, maxLength: 64 },
    confirmation_method: { type: 'string', enum: [...ASSISTED_CONFIRMATION_METHODS] },
    reason: { type: 'string', enum: [...ASSISTED_REASONS] },
  },
});

export const DELIVERY_RUN_APPROVE_BODY = described({
  type: 'object',
  required: ['review_token'],
  additionalProperties: false,
  properties: {
    review_token: { type: 'string', minLength: 1, maxLength: 64 },
    replaces: { type: ['string', 'null'], format: 'uuid' },
    kept: {
      type: 'array',
      maxItems: MAX_RUN_ORDERS,
      items: {
        type: 'object',
        required: ['stop_id', 'reason'],
        additionalProperties: false,
        properties: { stop_id: UUID, reason: { type: 'string', minLength: 1, maxLength: 500 } },
      },
    },
  },
});

export const DELIVERY_RUN_WITHDRAW_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string', maxLength: 500 } },
});

export const DELIVERY_RUN_SCHEMA = described({
  type: 'object',
  required: ['id', 'code', 'state', 'service_date', 'responsible_hub_id'],
  properties: {
    id: UUID,
    code: { type: 'string' },
    state: { type: 'string', enum: [...DELIVERY_RUN_STATES] },
    service_date: { type: 'string', format: 'date' },
    responsible_hub_id: UUID,
    assigned_rider_id: { type: ['string', 'null'], format: 'uuid' },
    courier_provider_id: { type: ['string', 'null'], format: 'uuid' },
    assigned_at: INSTANT,
    dispatched_at: INSTANT,
    started_at: INSTANT,
    released_for_confirmation_at: INSTANT,
    cancelled_at: INSTANT,
    cancellation_reason_code: { type: ['string', 'null'] },
    parcel_count: COUNT,
    visit_count: COUNT,
    possible_collection_minor: COUNT,
    rider_pickups: {
      type: ['object', 'null'],
      required: ['stop_count', 'declared_package_count'],
      additionalProperties: false,
      properties: { stop_count: COUNT, declared_package_count: COUNT },
    },
    stops: { type: 'array', items: DELIVERY_STOP },
    approval: APPROVAL,
    approval_history: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'state', 'approved_at', 'approved_by', 'ended_at', 'ended_cause'],
        additionalProperties: false,
        properties: APPROVAL_SUMMARY_PROPERTIES,
      },
    },
    blockers: { type: 'array', items: BLOCKER },
    review_token: { type: ['string', 'null'] },
    receipt: RECEIPT,
    receipt_history: { type: 'array', items: RECEIPT_SUMMARY },
    requested_receipt: RECEIPT,
    approved_load: APPROVED_LOAD,
    amount_due_total_minor: COUNT,
    discrepancies: { type: 'array', items: DISCREPANCY },
    discrepancies_open_count: COUNT,
    discrepancies_next_page_token: { type: ['string', 'null'] },
    recall: RECALL,
  },
});

/** A reopened run, and the parcels of its cancellation it did not take back, each with why. */
export const DELIVERY_RUN_REOPENED_SCHEMA = described({
  allOf: [
    DELIVERY_RUN_SCHEMA,
    {
      type: 'object',
      required: ['not_restored'],
      properties: {
        not_restored: {
          type: 'array',
          items: {
            type: 'object',
            required: ['order_id', 'rules'],
            additionalProperties: false,
            properties: { order_id: UUID, rules: { type: 'array', items: { type: 'string' } } },
          },
        },
      },
    },
  ],
});

export const DELIVERY_RUN_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: DELIVERY_RUN_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

export const PRIORITY_FACTS = ['overdue_recovery', 'premium', 'batch_day', 'postponed'] as const;

const READY_POOL_ORDER = {
  type: 'object',
  required: [
    'order_id',
    'responsible_hub_id',
    'commercial_state',
    'confirmation_state',
    'card',
    'zone',
    'visit_key',
    'visit_size',
    'priority',
    'revision',
  ],
  additionalProperties: false,
  properties: {
    order_id: UUID,
    responsible_hub_id: UUID,
    commercial_state: { type: 'string', enum: ['CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE'] },
    confirmation_state: { type: 'string', enum: ['AWAITING_ATTEMPT', 'CONFIRMED'] },
    card: EITHER_DELIVERY_CARD,
    zone: {
      type: 'object',
      required: ['id', 'name'],
      additionalProperties: false,
      properties: {
        id: UUID,
        name: { type: 'string' },
        service_area: { type: ['string', 'null'] },
        locality: { type: ['string', 'null'] },
      },
    },
    visit_key: UUID,
    visit_size: { type: 'integer', minimum: 1 },
    priority: {
      type: 'object',
      required: ['level', 'facts'],
      additionalProperties: false,
      properties: {
        level: { type: 'integer', minimum: 1, maximum: 8 },
        facts: { type: 'array', items: { type: 'string', enum: [...PRIORITY_FACTS] } },
      },
    },
    suggested_position: { type: 'integer', minimum: 1 },
    revision: REVISION,
  },
} as const;

export const READY_POOL_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: READY_POOL_ORDER },
    next_page_token: { type: ['string', 'null'] },
  },
});
