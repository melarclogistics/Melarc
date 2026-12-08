import { RUN_CLOSE_OUTCOMES } from '../platform/domain-ports/run-access.port.js';
import { described } from '../platform/openapi/described-schema.js';
import { HUB_INTAKE_PRE_COUNT_SCHEMA } from './hub-intake-schemas.js';

/** One row of the handover: the contract's `HubHandoverRow`. A zero is legal and never quiet: the intake opens and goes to reconciliation after the blind count. */
export const HUB_HANDOVER_ROW_SCHEMA = described({
  type: 'object',
  required: ['pickup_request_id', 'declared_count'],
  additionalProperties: false,
  properties: {
    pickup_request_id: { type: 'string', format: 'uuid' },
    declared_count: {
      type: 'integer',
      minimum: 0,
      maximum: 2_147_483_647,
      description:
        'The parcels the rider hands over for this request (at most 2,147,483,647, the number the intake holds). **Zero is legal**: the request’s intake still opens, and is routed to reconciliation after the blind count.',
    },
  },
});

/**
 * The body of `submitHubHandover` as the application describes it (S1.31; the contract's `HubHandoverSubmit`): one row for each collected request of the run, the device’s moment,
 * a note. The conformance check compares it with the contract. A body the schema refuses never reaches the service; what the schema cannot say (the rows being exactly the run’s
 * collected requests, each once; a moment that names an instant) is the service's.
 */
export const HUB_HANDOVER_SUBMIT_BODY = described({
  type: 'object',
  required: ['rows', 'captured_at'],
  additionalProperties: false,
  properties: {
    rows: {
      type: 'array',
      minItems: 1,
      items: HUB_HANDOVER_ROW_SCHEMA,
      description:
        'Exactly the run’s collected pickup requests, each once. Anything else is VALIDATION_FAILED, naming the row.',
    },
    captured_at: {
      type: 'string',
      format: 'date-time',
      description:
        'When the rider made the declaration on the device - the field time, distinct from the server’s receipt (§35.3.9). Recorded on each intake as declaration_captured_at.',
    },
    note: { type: 'string' },
  },
});

/**
 * The body of `recordHubHandover` as the application describes it (SLICE-001, Stage 5, 1c; D-CL2; the contract's `HubHandoverRecord`): the reason, a note where the reason asks for one,
 * and either the rows of the office's declaration or the outcome. Which of the two is the run's to say (something collected, or nothing collected while a custody handover took parcels), so
 * the schema takes both as optional and the service names the one the run does not take.
 */
export const HUB_HANDOVER_RECORD_BODY = described({
  type: 'object',
  required: ['reason_code'],
  additionalProperties: false,
  properties: {
    reason_code: {
      type: 'string',
      description:
        'An ACTIVE code of PICKUP_RUN_CLOSE: why the office, and not a rider, closes the run.',
    },
    note: {
      type: 'string',
      description: 'Mandatory where the reason’s requires_note is true.',
    },
    rows: {
      type: 'array',
      minItems: 1,
      items: HUB_HANDOVER_ROW_SCHEMA,
      description:
        'For a run that collected something and whose parcels the hub holds: exactly the run’s collected pickup requests, each once, with the count the office declares. Anything else is VALIDATION_FAILED, naming the row.',
    },
    outcome: {
      type: 'string',
      enum: [...RUN_CLOSE_OUTCOMES],
      description:
        'For a run that collected nothing while a custody handover took parcels: what became of them. A record, and nothing is made from it.',
    },
  },
});

/**
 * The answer of `getHubHandoverForm` (SLICE-001, Stage 5, 1c; D-CL2; the contract's `HubHandoverForm`): what the officer's close in the hub's name is pre-filled with, one row for each
 * collected request of the run, with the count its collection recorded. None for a run that collected nothing.
 */
export const HUB_HANDOVER_FORM_SCHEMA = described({
  type: 'object',
  required: ['rows'],
  additionalProperties: false,
  properties: {
    rows: {
      type: 'array',
      items: {
        type: 'object',
        required: ['pickup_request_id', 'collected_count'],
        additionalProperties: false,
        properties: {
          pickup_request_id: { type: 'string', format: 'uuid' },
          collected_count: {
            type: 'integer',
            minimum: 0,
            maximum: 2_147_483_647,
            description:
              'The count the collection recorded, the pre-fill of the office’s declaration; never the hub’s count.',
          },
        },
      },
    },
  },
});

/** The answer of `submitHubHandover`: the intakes it opened, in the order of the rows. */
export const HUB_HANDOVER_ANSWER_SCHEMA = described({
  type: 'array',
  items: HUB_INTAKE_PRE_COUNT_SCHEMA,
});
