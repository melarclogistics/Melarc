import { described } from '../platform/openapi/described-schema.js';

/**
 * The body of `returnPickupStopToPool` as the application describes it (SLICE-001, Stage 5, item 5; D-CL5; the contract's inline body of the operation): the note, in words, which a blank one is
 * `REASON_REQUIRED` and which the ledger screens as it screens any note a person wrote. The conformance check compares it with the contract.
 */
export const STOP_RELEASE_BODY = described({
  type: 'object',
  required: ['note'],
  additionalProperties: false,
  properties: {
    note: {
      type: 'string',
      minLength: 1,
      maxLength: 1000,
      description:
        'Mandatory, in words (blank is REASON_REQUIRED): why the request is returned to the pool.',
    },
  },
});
