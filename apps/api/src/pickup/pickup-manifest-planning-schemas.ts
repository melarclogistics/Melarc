import { described } from '../platform/openapi/described-schema.js';
import { MANIFEST_CARRYOVER, MANIFEST_REQUEST_IDS } from './pickup-manifest-schemas.js';

/**
 * The bodies of the planning operations of a manifest (S1.21 and SLICE-002, task C3; `ManifestStopOrder`, `RiderAssignment`, `ManifestCancel`,
 * `PickupStopsAdd` and `RunStopRemoval` of the contract), as the application describes them. The conformance check compares them with the contract; a member added to the contract and
 * not here is a finding, and a body the contract's schema refuses never reaches the service.
 */

/** The complete sequence of the stops of a draft manifest: every stop once, in the order Ops wants them. Not a delta, and no route optimised. */
export const MANIFEST_STOP_ORDER_BODY = described({
  type: 'object',
  required: ['ordered_stop_ids'],
  additionalProperties: false,
  properties: {
    ordered_stop_ids: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', format: 'uuid' },
    },
  },
});

/** The rider a manifest is given to: an identifier and nothing else (the hub, the state and the moment are the server's). */
export const RIDER_ASSIGNMENT_BODY = described({
  type: 'object',
  required: ['rider_id'],
  additionalProperties: false,
  properties: {
    rider_id: { type: 'string', format: 'uuid' },
  },
});

/** The requests added to a draft manifest, after its last stop and in the order listed, with the reason each overdue one is carried over. */
export const PICKUP_STOPS_ADD_BODY = described({
  type: 'object',
  required: ['pickup_request_ids'],
  additionalProperties: false,
  properties: {
    pickup_request_ids: MANIFEST_REQUEST_IDS,
    carryover: MANIFEST_CARRYOVER,
  },
});

/** One stop to take off a draft manifest, and why (a blank note is `REASON_REQUIRED`, which the service answers). */
export const PICKUP_STOP_REMOVAL_BODY = described({
  type: 'object',
  required: ['stop_id', 'note'],
  additionalProperties: false,
  properties: {
    stop_id: { type: 'string', format: 'uuid' },
    note: { type: 'string', minLength: 1 },
  },
});

/** Why a manifest is cancelled, in the operator's own words: mandatory (a blank note is `REASON_REQUIRED`, which the service answers). */
export const MANIFEST_CANCEL_BODY = described({
  type: 'object',
  required: ['note'],
  additionalProperties: false,
  properties: {
    note: { type: 'string', minLength: 1 },
  },
});
