import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import {
  LOCATION_COPY,
  LOCATION_NEXT_ACTS,
  LOCATION_READ_AGAIN_RULES,
  LOCATION_RULES,
  LOCATION_WORDS,
} from './location-copy';
import { copyFor, problemOf, PROBLEM_COPY } from './problem-copy';

/**
 * The words of the screen of an order's changed place (SLICE-002, E5, R7), in the one table the Ops Portal keeps, keyed by operation, context and code. Proposed for the Product Owner to review with the
 * composed screen. The tests pin that no wording names a role, a key, a number or the voice of the system's builders; that a refusal which declares a rule is worded by the rule (a conflict by its code, a `422`
 * by the rule alone), and says what to do next; that a rule the table has no words for falls back to the conflict and is not hidden; and that no two rules speak for one place.
 */
const DECIDE = 'decideDeliveryLocationChange';
const READ = 'listDeliveryLocationChanges';

const failure = (status: number, code: string, rule?: string): OperationFailure =>
  new OperationFailure(
    new ApiError({ kind: 'http', status, code }),
    [],
    rule === undefined ? {} : { rule },
  );
const worded = (status: number, code: string, rule?: string, operation = DECIDE): string =>
  problemOf(failure(status, code, rule), { operation }).message;
const textOf = (operation: string, context: string | undefined, code: string | undefined) =>
  LOCATION_COPY.find(
    (rule) => rule.operation === operation && rule.context === context && rule.code === code,
  )?.text;

/** Every string the screen can draw: the table, the words (each function called with every value it can be given) and the labels of the next acts. */
function everyWord(): string[] {
  const words = LOCATION_WORDS;
  const strings: string[] = LOCATION_COPY.map((rule) => rule.text);
  const collect = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value);
    else if (typeof value === 'function') {
      for (const argument of ['19 Dec', 'The rider', 'Sat 19 Dec 2026', 'applied by rule']) {
        const said: unknown = (value as (text: string, other: string) => unknown)(
          argument,
          argument,
        );
        if (typeof said === 'string') strings.push(said);
      }
    } else if (typeof value === 'object' && value !== null) {
      Object.values(value).forEach(collect);
    }
  };
  collect(words);
  for (const acts of Object.values(LOCATION_NEXT_ACTS)) {
    for (const act of acts) strings.push(act.label);
  }
  return strings;
}

describe('the words of the screen of a changed place', () => {
  it('are in the table the screens read', () => {
    for (const rule of LOCATION_COPY) expect(PROBLEM_COPY).toContain(rule);
  });

  // Break caught: a rule written for a place nothing asks for, which is words nobody will ever read.
  it('have no rule for an operation this screen does not call', () => {
    for (const rule of LOCATION_COPY) expect([READ, DECIDE], rule.text).toContain(rule.operation);
  });

  it('have no two rules for the same place, here or in the rest of the table', () => {
    const place = (rule: { operation?: string; context?: string; code?: string }) =>
      `${rule.operation ?? ''}|${rule.context ?? ''}|${rule.code ?? ''}`;
    const seen = new Set<string>();
    for (const rule of PROBLEM_COPY) {
      const key = place(rule);
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
  });

  // Break caught: a role, a permission key, an engineer's word, a price or a time in the words an officer reads.
  it('name no role, key, token, price or time, and tell no officer to ask an administrator', () => {
    const everything = everyWord();
    expect(everything.length).toBeGreaterThan(60);
    for (const text of everything) {
      expect(text, text).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff|administrator)\b/);
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings|staff)\.[a-z_]+/);
      expect(text, text).not.toMatch(
        /\b(the server|token|idempotency|etag|If-Match|payload|endpoint|STATE_CONFLICT|NOT_FOUND)\b/i,
      );
      expect(text, text).not.toMatch(/\bGHS\s?\d|₵\s?\d|\b\d{1,2}:\d{2}\b(?!\))/);
      expect(text, text).not.toMatch(/\b[A-Z]+_[A-Z_]+\b/);
    }
  });

  // Break caught: a refusal of the place worded as a failed request, which says "try again" to an officer who has to do something else first.
  it('word each rule that stops an acceptance by the rule, with what to do next', () => {
    expect(worded(409, 'STATE_CONFLICT', 'needs_terms_change')).toMatch(
      /terms would have to change.*another approves it.*both prices are kept.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'order_progressed')).toMatch(
      /Settle the payment first.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'order_dispatched')).toMatch(
      /Handle it at the next stop.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'held')).toMatch(
      /Resolve the hold first.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'correction_open')).toMatch(
      /Decide that change first.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'order_not_confirmed')).toMatch(
      /amending the order.*Nothing was changed/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'lane_not_supported')).toMatch(
      /nothing to do from this page.*Nothing was changed/,
    );
    for (const rule of LOCATION_RULES) {
      expect(textOf(DECIDE, rule, 'STATE_CONFLICT'), rule).toBeDefined();
      expect(worded(409, 'STATE_CONFLICT', rule), rule).toBe(
        textOf(DECIDE, rule, 'STATE_CONFLICT'),
      );
    }
  });

  it('word a request that is stale or already decided as a moment that has passed, and read the requests again', () => {
    expect(worded(409, 'STATE_CONFLICT', 'etag_mismatch')).toMatch(
      /changed while you were deciding.*read again/,
    );
    expect(worded(409, 'STATE_CONFLICT', 'already_decided')).toMatch(/decided already.*read again/);
    expect(LOCATION_READ_AGAIN_RULES).toEqual(['etag_mismatch', 'already_decided']);
    for (const rule of LOCATION_READ_AGAIN_RULES) expect(LOCATION_RULES).toContain(rule);
  });

  // Break caught: the rule of a `422` (the contract has one for this operation) left unworded, because only the code of a conflict was in the table.
  it('word a rule the same when the refusal is a `422`, whatever its code', () => {
    for (const rule of LOCATION_RULES) {
      expect(worded(422, 'SERVICE_DATE_NOT_PERMITTED', rule), rule).toBe(
        worded(409, 'STATE_CONFLICT', rule),
      );
    }
  });

  // Break caught: a rule nobody wrote words for taken for no rule at all, so that a refusal with a reason is told as a failure to save.
  it('tell a rule it has no words for as a conflict, and a conflict with no rule as one', () => {
    const conflict = textOf(DECIDE, undefined, 'STATE_CONFLICT');
    expect(conflict).toMatch(/requests changed/);
    expect(worded(409, 'STATE_CONFLICT', 'a_rule_nobody_has_met')).toBe(conflict);
    expect(worded(409, 'STATE_CONFLICT')).toBe(conflict);
  });

  it('word the note of a decline where it goes: a note refused, and a note that was needed', () => {
    expect(copyFor({ operation: DECIDE, context: 'note', code: 'VALIDATION_FAILED' })).toMatch(
      /Keep it to one line, and leave out email addresses and telephone numbers/,
    );
    expect(copyFor({ operation: DECIDE, context: 'note', code: 'REASON_REQUIRED' })).toMatch(
      /A decline needs a note/,
    );
    expect(worded(400, 'REASON_REQUIRED', 'note_required')).toMatch(/A decline needs a note/);
    expect(worded(400, 'VALIDATION_FAILED')).toMatch(/decision was not accepted/);
  });

  it('word the failures of the read and of the decision, and a missing request or order', () => {
    expect(worded(500, 'INTERNAL_ERROR', undefined, READ)).toBe(
      'The requests to change the place could not be loaded.',
    );
    expect(worded(404, 'NOT_FOUND', undefined, READ)).toBe('This order could not be found.');
    expect(worded(403, 'HUB_SCOPE_VIOLATION', undefined, READ)).toMatch(
      /hub your account does not work in/,
    );
    expect(worded(404, 'NOT_FOUND')).toBe('This request could not be found.');
    expect(worded(500, 'INTERNAL_ERROR')).toMatch(/Nothing was changed: try again/);
  });

  // Break caught: a next act that sends an officer to a page that does not exist, or one a rule has no sentence for.
  it('say where the next act is, for the rules that have a page, and only for the pages there are', () => {
    expect(Object.keys(LOCATION_NEXT_ACTS).toSorted()).toEqual([
      'correction_open',
      'held',
      'needs_terms_change',
      'order_not_confirmed',
    ]);
    for (const [rule, acts] of Object.entries(LOCATION_NEXT_ACTS)) {
      expect(LOCATION_RULES, rule).toContain(rule);
      expect(acts.length, rule).toBeGreaterThan(0);
      for (const act of acts)
        expect(['order', 'terms-changes', 'held-parcels']).toContain(act.page);
    }
    // The change of terms is asked for from the order and decided on the page of the changes.
    expect(LOCATION_NEXT_ACTS.needs_terms_change?.map((act) => act.page)).toEqual([
      'order',
      'terms-changes',
    ]);
    expect(LOCATION_NEXT_ACTS.held?.map((act) => act.page)).toEqual(['held-parcels']);
    expect(LOCATION_NEXT_ACTS.correction_open?.map((act) => act.page)).toEqual(['terms-changes']);
    expect(LOCATION_NEXT_ACTS.order_not_confirmed?.map((act) => act.page)).toEqual(['order']);
  });

  // Break caught: a decision told in the words of another, or a missing route told as yes.
  it('tell each decision, each recorder and each agreement in words of its own', () => {
    const decisions = Object.values(LOCATION_WORDS.standing);
    expect(new Set(decisions).size).toBe(decisions.length);
    expect(new Set(Object.values(LOCATION_WORDS.outcome)).size).toBe(4);
    expect(LOCATION_WORDS.agreement.routeSaid.notSaid).toBe('Not said');
    expect(LOCATION_WORDS.agreement.routeSaid.notSaid).not.toBe(
      LOCATION_WORDS.agreement.routeSaid.yes,
    );
    expect(LOCATION_WORDS.agreement.appliedSaid.yes).toBe(
      'The agreed place was applied. No repeat call is needed to confirm this change.',
    );
    expect(LOCATION_WORDS.agreement.appliedSaid.no).not.toMatch(/repeat call/);
  });

  // Break caught (B10-07, the rider's call): "nobody is rung again" told of a place the call applied, which is false of a place applied by Ops alone while the rider still owes the call of the delivery day
  // (`place-agreement.db.test.ts`). The words say that no repeat call is needed to confirm THIS change, and that the rider's own call is a separate requirement, which they never tell as done or as not needed.
  it('never say that nobody is rung again, nor that the rider’s call is done or not needed', () => {
    const everyText = [
      ...Object.values(LOCATION_WORDS.agreement.appliedSaid),
      LOCATION_WORDS.accept.consequence,
      LOCATION_WORDS.agreement.riderCall.label,
      LOCATION_WORDS.agreement.riderCall.text,
      LOCATION_WORDS.agreement.riderCall.link,
    ];
    for (const text of everyText) {
      expect(text, text).not.toMatch(/nobody is rung|no one is rung|rung again/i);
      expect(text, text).not.toMatch(
        /rider’s (own )?call (is|was) (done|made|not needed|no longer needed)/i,
      );
      expect(text, text).not.toMatch(/rider (has|will) not (call|ring)/i);
    }
    expect(LOCATION_WORDS.accept.consequence).toMatch(
      /no repeat call is needed to confirm this change/,
    );
    expect(LOCATION_WORDS.agreement.riderCall.text).toMatch(/separate requirement/);
    expect(LOCATION_WORDS.agreement.riderCall.text).toMatch(/does not show/);
  });
});
