import { described } from '../platform/openapi/described-schema.js';
import { NOTE_MAX_LENGTH } from './staff-note.js';

/**
 * The shapes of the three operations of a staff member's bundle change (SLICE-009, Milestone D, contract 5.137.0) as the application describes them: what each takes and gives. The contract's schemas are what a request is validated against at run time; these are what the
 * application **says**, and the conformance check compares the two (`pnpm run contract:check`). Both bodies are closed: **there is no origin bundle in a proposal** (the bundle in force is read from the record) and **no bundle in a decision** (an approver who could alter what they
 * approve would not be a checker), and no field names a status, an actor or a moment.
 */
export const BUNDLE_CHANGE_PROPOSAL_BODY = described({
  type: 'object',
  required: ['to_role_bundle_id', 'reason_code'],
  additionalProperties: false,
  properties: {
    to_role_bundle_id: { type: 'string', format: 'uuid' },
    reason_code: { type: 'string' },
    note: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

export const BUNDLE_CHANGE_APPROVAL_BODY = described({
  type: 'object',
  required: ['bundle_change_id', 'approved'],
  additionalProperties: false,
  properties: {
    bundle_change_id: { type: 'string', format: 'uuid' },
    approved: { type: 'boolean' },
    note: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

/** `BundleChange`: one human decision on one person's bundle, with both bundles and both officers by name and the reason by its code and label. No free text and no credential. */
export const BUNDLE_CHANGE_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'staff_identity_id',
    'from_role_bundle_id',
    'from_role_bundle_name',
    'to_role_bundle_id',
    'to_role_bundle_name',
    'state',
    'proposed_by',
    'proposed_by_name',
    'approved_by',
    'approved_by_name',
    'reason_code',
    'reason_label',
    'proposed_at',
    'decided_at',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    staff_identity_id: { type: 'string', format: 'uuid' },
    from_role_bundle_id: { type: 'string', format: 'uuid' },
    from_role_bundle_name: { type: 'string' },
    to_role_bundle_id: { type: 'string', format: 'uuid' },
    to_role_bundle_name: { type: 'string' },
    state: { type: 'string', enum: ['PROPOSED', 'APPROVED', 'REJECTED'] },
    proposed_by: { type: 'string', format: 'uuid' },
    proposed_by_name: { type: 'string' },
    approved_by: { type: ['string', 'null'], format: 'uuid' },
    approved_by_name: { type: ['string', 'null'] },
    reason_code: { type: 'string' },
    reason_label: { type: 'string' },
    proposed_at: { type: 'string', format: 'date-time' },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
  },
});

/** `BundleChangeList`: every proposal of one person, newest first. Not paged. */
export const BUNDLE_CHANGE_LIST_SCHEMA = described({
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: { type: 'array', items: BUNDLE_CHANGE_SCHEMA },
  },
});
