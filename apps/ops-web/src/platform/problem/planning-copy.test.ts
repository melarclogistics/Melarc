import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { PLANNING_COPY } from './planning-copy';
import { problemOf, PROBLEM_COPY } from './problem-copy';

/**
 * What the builder says when the save of a run is refused because a parcel changed after it was chosen (SLICE-002, Batch 12, finding F), drafts for the Product Owner: worded by the rule the API declares, as
 * nothing saved, with what to do next, and in no other words than the older refusals of the same operation. No wording names a role, a key, a revision or the server.
 */
const failure = (status: number, code: string, rule?: string): OperationFailure =>
  new OperationFailure(
    new ApiError({ kind: 'http', status, code }),
    [],
    rule === undefined ? {} : { rule },
  );

const REFUSED =
  'A parcel changed after you chose it, so the run was not saved. The parcels that changed are marked: look at them, then choose again.';

describe('the words of a save refused for a parcel that changed', () => {
  it('are in the table the screens read', () => {
    for (const rule of PLANNING_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a refusal that means "look at it and choose it again" told as parcels put on another run, which is what the same code meant before.
  it('tell nothing was saved, which parcels are marked and what to do, by the rule, and the other conflicts as they were', () => {
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'parcel_changed'), {
        operation: 'createDeliveryRun',
      }).message,
    ).toBe(REFUSED);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT', 'already_on_a_run'), {
        operation: 'createDeliveryRun',
      }).message,
    ).toMatch(/put on another run while you chose/);
    expect(
      problemOf(failure(409, 'STATE_CONFLICT'), { operation: 'createDeliveryRun' }).message,
    ).toMatch(/put on another run while you chose/);
  });

  // Break caught: a role, a key, a revision or an engineer's word in the words an officer reads.
  it('name no role, key, revision, server or time', () => {
    for (const rule of PLANNING_COPY.filter((each) => each.operation === 'createDeliveryRun')) {
      expect(rule.text, rule.text).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff)\b/);
      expect(rule.text, rule.text).not.toMatch(
        /\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/,
      );
      expect(rule.text, rule.text).not.toMatch(
        /\b(the server|token|idempotency|etag|If-Match|revision)\b/i,
      );
      expect(rule.text, rule.text).not.toMatch(/\d{1,2}:\d{2}/);
    }
  });
});
