import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import {
  COMMITMENT_COPY,
  COMMITMENT_RULES,
  fieldOfRule,
  isKnownRule,
  isStaleRule,
  linkOfRule,
} from './commitment-copy';
import { problemOf, PROBLEM_COPY } from './problem-copy';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), in the one table the Ops Portal keeps, keyed by operation, context and code. Proposed for the Product Owner to review with the
 * composed screen. The tests pin that no wording names a role, a key, a price, a time or an engineer's word; that a refusal which declares a rule is worded by the rule **under the code it really comes
 * with**; that every rule says what to do next (or that nothing can be done here), and the page it may link to; and that no two rules speak for one place.
 */
const OPERATIONS = ['listDeliveryCommitments', 'reviseDeliveryCommitment'];
const REVISE = { operation: 'reviseDeliveryCommitment' };

const failure = (status: number, code: string, rule?: string): OperationFailure =>
  new OperationFailure(
    new ApiError({ kind: 'http', status, code }),
    [],
    rule === undefined ? {} : { rule },
  );

/** The status and code each rule of the contract comes with (`delivery-commitments.service.ts`, migration 0220): the two days it will not promise are `SERVICE_DATE_NOT_PERMITTED`, the party and reason pair is `VALIDATION_FAILED`, and the rest are conflicts. */
const COMES_WITH: Readonly<Record<string, readonly [number, string]>> = {
  not_an_operating_day: [422, 'SERVICE_DATE_NOT_PERMITTED'],
  past: [422, 'SERVICE_DATE_NOT_PERMITTED'],
  reason_party: [400, 'VALIDATION_FAILED'],
};
const comesWith = (rule: string): readonly [number, string] =>
  COMES_WITH[rule] ?? [409, 'STATE_CONFLICT'];

describe('the words of the screen of an order’s promised days', () => {
  it('are in the table the screens read', () => {
    for (const rule of COMMITMENT_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a rule written for a place nothing asks for, which is words nobody will ever read.
  it('has no rule for an operation this screen does not call', () => {
    for (const rule of COMMITMENT_COPY) expect(OPERATIONS, rule.text).toContain(rule.operation);
  });

  it('has no two rules for the same place, here or in the rest of the table', () => {
    const place = (rule: { operation?: string; context?: string; code?: string }) =>
      `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`;
    const seen = new Set<string>();
    for (const rule of PROBLEM_COPY) {
      const key = place(rule);
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });

  // Break caught: a role, a permission key, an engineer's word, a price or a delivery time in the words an officer reads.
  it('name no role, key, token, price or delivery time', () => {
    for (const rule of COMMITMENT_COPY) {
      expect(rule.text, rule.text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(rule.text, rule.text).not.toMatch(
        /\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/,
      );
      expect(rule.text, rule.text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match)\b/i);
      expect(rule.text, rule.text).not.toMatch(/\bGHS\s?\d|\d{1,2}:\d{2}/);
    }
  });

  // Break caught: a refusal that declares its rule worded as the operation's general failure ("try again"), or a rule worded under a code it never comes with, so that its own words are never read.
  it('word each rule the contract names, under the code it comes with', () => {
    for (const [rule, { text }] of Object.entries(COMMITMENT_RULES)) {
      const [status, code] = comesWith(rule);
      expect(problemOf(failure(status, code, rule), REVISE).message, rule).toBe(text);
    }
  });

  it('knows every rule the API names for a refusal of a revision, and no other', () => {
    expect(Object.keys(COMMITMENT_RULES).toSorted()).toEqual(
      [
        'beyond_window',
        'etag_mismatch',
        'held',
        'held_through',
        'no_change',
        'no_commitment',
        'not_an_operating_day',
        'not_before_dispatch',
        'past',
        'price_would_change',
        'reason_party',
        'run_not_draft',
        'service_days_unknown',
        'stop_moved',
        'window_invalid',
        'window_unset',
      ].toSorted(),
    );
    expect(isKnownRule('past')).toBe(true);
    expect(isKnownRule('something_new')).toBe(false);
    expect(isKnownRule(undefined)).toBe(false);
  });

  // Break caught: a dead end. A refusal that stops at "not allowed" misrepresents the policy: each rule says what to choose, what to read again, where to go, or that nothing can be done here.
  it('say what comes next for every rule, or that nothing can be done on this page', () => {
    for (const [rule, { text }] of Object.entries(COMMITMENT_RULES)) {
      expect(text, rule).toMatch(
        /(Choose|Read it again|open the|see the|Resolve the hold|there is nothing to do on this page|is handled at the next stop|no day to move)/i,
      );
    }
  });

  // Break caught: the price of a day changed from this page, or the extension hidden: these two rules point to the screens that own them, and no other rule links anywhere.
  it('link a price to the order’s page, a hold and a window to the held parcels, and nothing else anywhere', () => {
    expect(linkOfRule('price_would_change')).toBe('order');
    for (const rule of ['beyond_window', 'held', 'held_through']) {
      expect(linkOfRule(rule), rule).toBe('held-parcels');
    }
    for (const rule of Object.keys(COMMITMENT_RULES)) {
      if (!['price_would_change', 'beyond_window', 'held', 'held_through'].includes(rule)) {
        expect(linkOfRule(rule), rule).toBeUndefined();
      }
    }
    expect(linkOfRule('something_new')).toBeUndefined();
    expect(linkOfRule(undefined)).toBeUndefined();
  });

  // Break caught: a refused day left unmarked on the form once the question is closed (so that the officer must remember what was wrong), or a field marked for a refusal that is not about it.
  it('mark the day on the form for the rules whose next act is to choose another day, and no field for any other', () => {
    for (const rule of ['not_an_operating_day', 'past', 'no_change', 'held_through']) {
      expect(fieldOfRule(rule), rule).toBe('day');
    }
    for (const rule of Object.keys(COMMITMENT_RULES)) {
      if (!['not_an_operating_day', 'past', 'no_change', 'held_through'].includes(rule)) {
        expect(fieldOfRule(rule), rule).toBeUndefined();
      }
    }
    expect(fieldOfRule('something_new')).toBeUndefined();
    expect(fieldOfRule(undefined)).toBeUndefined();
  });

  // Break caught: a page that sits on a version the server has moved (it asks for a read only when the officer presses a button), or one that reads again after a refusal that says nothing changed.
  it('say that the order changed under the officer’s hand only for a version that moved and a parcel that was moved', () => {
    expect(isStaleRule('etag_mismatch')).toBe(true);
    expect(isStaleRule('stop_moved')).toBe(true);
    for (const rule of Object.keys(COMMITMENT_RULES)) {
      if (!['etag_mismatch', 'stop_moved'].includes(rule))
        expect(isStaleRule(rule), rule).toBe(false);
    }
    expect(isStaleRule('something_new')).toBe(false);
    expect(isStaleRule(undefined)).toBe(false);
  });

  it('say, for a price, that it goes through the order’s change of terms and is never revised here', () => {
    const { text } = COMMITMENT_RULES.price_would_change;
    expect(text).toMatch(/off-day fee/);
    expect(text).toMatch(/change of terms/);
    expect(text).toMatch(/not moved here/);
  });

  it('say, for a day beyond the window, that it waits for the Vendor and a senior decision', () => {
    const { text } = COMMITMENT_RULES.beyond_window;
    expect(text).toMatch(/Vendor’s agreement/);
    expect(text).toMatch(/senior decision/);
  });

  it('tell a reason with no words of its own by its code, never as the operation’s general failure', () => {
    // A conflict with a rule it has no words for is a conflict, told as the order changing, and a refusal of a day as a day that cannot be promised.
    expect(problemOf(failure(409, 'STATE_CONFLICT', 'something_new'), REVISE).message).toMatch(
      /Read it again/,
    );
    expect(
      problemOf(failure(422, 'SERVICE_DATE_NOT_PERMITTED', 'something_new'), REVISE).message,
    ).toMatch(/cannot promise that day/);
    expect(problemOf(failure(422, 'COMMITMENT_REASON_REQUIRED'), REVISE).message).toBe(
      'Choose why the day is moved.',
    );
    expect(problemOf(failure(400, 'VALIDATION_FAILED'), REVISE).message).toMatch(
      /Check the day, who asked and why/,
    );
    expect(problemOf(failure(500, 'INTERNAL_ERROR'), REVISE).message).toMatch(
      /Nothing was changed: try again/,
    );
  });

  it('word the two reads, a missing order and an order of another hub', () => {
    const read = { operation: 'listDeliveryCommitments' };
    expect(problemOf(failure(500, 'INTERNAL_ERROR'), read).message).toBe(
      'The days promised for this order could not be loaded.',
    );
    expect(problemOf(failure(404, 'NOT_FOUND'), read).message).toBe(
      'This order could not be found.',
    );
    expect(problemOf(failure(403, 'HUB_SCOPE_VIOLATION'), read).message).toMatch(
      /hub your account/,
    );
  });
});
