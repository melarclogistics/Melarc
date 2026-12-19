import { ApiError } from '@melarc/api-client/browser';
import { describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import {
  actOfRule,
  COMMITMENT_COPY,
  COMMITMENT_RULES,
  COMMITMENT_WORDS,
  DAY_PRICE_REQUEST,
  DAY_PRICE_RULES,
  fieldOfRule,
  isKnownDayPriceRule,
  isKnownRule,
  isStaleDayPriceRule,
  isStaleRule,
  linkOfRule,
} from './commitment-copy';
import { capabilityOf, cannotText } from './capability-words';
import { problemOf, PROBLEM_COPY } from './problem-copy';

/**
 * The words of the screen of an order's promised days (SLICE-002, E5, R8), in the one table the Ops Portal keeps, keyed by operation, context and code. Proposed for the Product Owner to review with the
 * composed screen. The tests pin that no wording names a role, a key, a price, a time or an engineer's word; that a refusal which declares a rule is worded by the rule **under the code it really comes
 * with**; that every rule says what to do next (or that nothing can be done here), and the page it may link to; and that no two rules speak for one place.
 */
const OPERATIONS = ['listDeliveryCommitments', 'reviseDeliveryCommitment', DAY_PRICE_REQUEST];
const REVISE = { operation: 'reviseDeliveryCommitment' };
const ASK = { operation: DAY_PRICE_REQUEST };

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
        /(Choose|Read it again|open the|see the|ask for the change|Resolve the hold|there is nothing to do on this page|is handled at the next stop|no day to move)/i,
      );
    }
  });

  // Break caught: the price of a day changed from this page, or the extension hidden, or a price sent to the order's page, whose only form of a change of terms is for an address (B10-02): the held parcels are linked
  // for a hold and a window, and no other rule links anywhere.
  it('link a hold and a window to the held parcels, and nothing else anywhere: a price is an act of this page', () => {
    for (const rule of ['beyond_window', 'held', 'held_through']) {
      expect(linkOfRule(rule), rule).toBe('held-parcels');
    }
    for (const rule of Object.keys(COMMITMENT_RULES)) {
      if (!['beyond_window', 'held', 'held_through'].includes(rule)) {
        expect(linkOfRule(rule), rule).toBeUndefined();
      }
    }
    expect(linkOfRule('something_new')).toBeUndefined();
    expect(linkOfRule(undefined)).toBeUndefined();
  });

  // Break caught: a price that leads the officer to the order's page (which asks only for another address) or to nothing, instead of the one act that asks for a change of price, which a senior officer decides.
  it('make a price an act of this page, the act that asks for a change of price, and no other rule one', () => {
    expect(actOfRule('price_would_change')).toBe('ask-price-change');
    for (const rule of Object.keys(COMMITMENT_RULES)) {
      if (rule !== 'price_would_change') expect(actOfRule(rule), rule).toBeUndefined();
    }
    expect(actOfRule('something_new')).toBeUndefined();
    expect(actOfRule(undefined)).toBeUndefined();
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

  // Break caught: a price that is revised here, or one sent to the order (B10-02): it is asked for as a change of price, decided by a senior officer, and nothing is moved by this refusal.
  it('say, for a price, that it is not moved here, that nothing was changed, and that a senior officer decides the change of price that is asked for', () => {
    const { text } = COMMITMENT_RULES.price_would_change;
    expect(text).toMatch(/off-day fee/);
    expect(text).toMatch(/not moved here/);
    expect(text).toMatch(/nothing was changed/);
    expect(text).toMatch(/change of price/);
    expect(text).toMatch(/senior officer/);
    expect(text).not.toMatch(/open the order|order’s change of terms/i);
  });

  // Break caught (B10-07, window): a day beyond the window promised a Vendor’s agreement and an extension, which a sender that is an individual cannot give and an extension already spent cannot be
  // granted again: the words say only what is true of every parcel (the day is beyond the window, it is not moved, and where the held parcel is handled), and promise no grant.
  it('say, for a day beyond the window, that it is not moved and where the held parcel is handled, and promise no agreement, extension or grant', () => {
    const { text } = COMMITMENT_RULES.beyond_window;
    expect(text).toMatch(/beyond the window/);
    expect(text).toMatch(/not moved/);
    expect(text).toMatch(/nothing was changed/);
    expect(text).toMatch(/held parcels/);
    expect(text).not.toMatch(/Vendor|sender|extension|extend|grant|agree|senior decision|approve/i);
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

/**
 * **The request for a day that changes the price** (B10-02): the same operation as the request for another address (`requestOrderTermsChange`), asked for a day, so that its refusals are told **for the day**
 * and never as an address (`orders-copy.ts` tells the address). They are in this table under their own key, `DAY_PRICE_REQUEST`, which the page gives as the operation of its command: a rule that names
 * "another address" is the wrong words for a day.
 */
describe('the words of the request for a day that changes the price', () => {
  const asked = (status: number, code: string, rule?: string) =>
    problemOf(failure(status, code, rule), ASK).message;

  it('are keyed under the operation the request is, told for the day', () => {
    expect(DAY_PRICE_REQUEST.split(':')[0]).toBe('requestOrderTermsChange');
    expect(DAY_PRICE_REQUEST).not.toBe('requestOrderTermsChange');
  });

  // Break caught: a refusal of the request told in the words of the address (the table of the orders says "another address" of every rule it shares with a day), which would tell an officer who asked for a
  // day that an address was refused.
  it('tell no refusal of the day as an address', () => {
    for (const [rule, text] of Object.entries(DAY_PRICE_RULES)) {
      expect(text, rule).not.toMatch(/address/i);
      expect(asked(409, 'STATE_CONFLICT', rule), rule).toBe(text);
    }
    for (const rule of COMMITMENT_COPY.filter((each) => each.operation === DAY_PRICE_REQUEST)) {
      expect(rule.text, rule.text).not.toMatch(/address(?!es)\b/i);
    }
  });

  // Break caught: a refusal that leaves the officer in doubt whether the request was made: each says that nothing was asked for (or, for a read, that nothing changed), and what to do next.
  it('say, for every rule, that nothing was asked for and what to do next', () => {
    for (const [rule, text] of Object.entries(DAY_PRICE_RULES)) {
      expect(text, rule).toMatch(/nothing was asked for/i);
      expect(text, rule).toMatch(
        /(ask again|read again|move the day|choose another|change the order|wait for it|nothing was asked for\.$)/i,
      );
    }
  });

  // Break caught: a rule of the request that the API or the database can name which this table has no words for, told as "something new" (the Batch 5 review's finding of a rule the screen had no words for).
  it('word every rule the API and the database can name for a request of a day, and no other', () => {
    expect(Object.keys(DAY_PRICE_RULES).toSorted()).toEqual(
      [
        'configuration_moved',
        'correction_open',
        'day_not_repriced',
        'lane_not_supported',
        'no_pricing_change',
        'not_priced',
        'order_dispatched',
        'order_not_correctable',
        'order_not_frozen',
        'stale',
        'terms_inconsistent',
      ].toSorted(),
    );
    expect(isKnownDayPriceRule('day_not_repriced')).toBe(true);
    expect(isKnownDayPriceRule('something_new')).toBe(false);
    expect(isKnownDayPriceRule(undefined)).toBe(false);
  });

  // Break caught: a stale order that is not read again, so that the review sends the old version again, or one read again after a rule that says nothing changed.
  it('say that the order changed under the officer’s hand only for a version that moved or a price, a rate or a zone that moved while the request was made', () => {
    expect(isStaleDayPriceRule('stale')).toBe(true);
    expect(isStaleDayPriceRule('terms_inconsistent')).toBe(true);
    expect(isStaleDayPriceRule('configuration_moved')).toBe(true);
    for (const rule of Object.keys(DAY_PRICE_RULES)) {
      if (!['stale', 'terms_inconsistent', 'configuration_moved'].includes(rule)) {
        expect(isStaleDayPriceRule(rule), rule).toBe(false);
      }
    }
    expect(isStaleDayPriceRule('something_new')).toBe(false);
    expect(isStaleDayPriceRule(undefined)).toBe(false);
  });

  it('tell a rule it has no words for by its code, and the failures of the request in the words of the day', () => {
    expect(asked(409, 'STATE_CONFLICT', 'something_new')).toMatch(/Nothing was asked for/);
    expect(asked(409, 'STATE_CONFLICT')).toMatch(/Nothing was asked for/);
    expect(asked(500, 'INTERNAL_ERROR')).toMatch(/Nothing was changed: try again/);
    expect(asked(404, 'NOT_FOUND')).toBe('This order could not be found.');
    expect(asked(403, 'HUB_SCOPE_VIOLATION')).toMatch(/hub your account/);
    expect(asked(422, 'REASON_REQUIRED')).toBe(COMMITMENT_WORDS.priceReview.noteRequired);
    expect(asked(400, 'VALIDATION_FAILED')).toBe(COMMITMENT_WORDS.priceReview.noteRefused);
  });

  // Break caught: a session that may not ask told in the words of an address in another service area (the key's own words), or in the key.
  it('tell a missing key as what the account cannot do for a day, never as an address and never as the key', () => {
    const words = asked(403, 'PERMISSION_DENIED');
    expect(words).toBe(
      cannotText(
        'pricing.reprice.request',
        'ask for an order to be moved to a day that changes its price',
      ),
    );
    expect(words).not.toMatch(/address|service area/i);
    expect(words).not.toMatch(/\b[a-z]+\.[a-z_]+\b/);
    expect(capabilityOf('pricing.reprice.request')).toMatch(/another service area/);
  });
});

describe('the words of the page that are not a refusal', () => {
  const everyString = (value: unknown): string[] => {
    if (typeof value === 'string') return [value];
    if (typeof value === 'function') {
      const call = value as (...arguments_: string[]) => unknown;
      return everyString(call('ACC-OR-8483BN', 'Mon 21 Dec 2026', 'Tue 22 Dec 2026'));
    }
    if (typeof value === 'object' && value !== null) {
      return Object.values(value).flatMap(everyString);
    }
    return [];
  };

  // Break caught: a role, a key, an engineer's word, a price or a delivery time in the words an officer reads on the page.
  it('name no role, key, token, engineer’s word or delivery time', () => {
    const strings = everyString(COMMITMENT_WORDS);
    expect(strings.length).toBeGreaterThan(25);
    for (const text of strings) {
      expect(text, text).not.toMatch(
        /\b(Platform Admin|Senior Ops|Ops Staff|administrator role)\b/,
      );
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(
        /\b(the server|token|idempotency|etag|If-Match|reprice|repricing)\b/i,
      );
      expect(text, text).not.toMatch(/\bGHS\s?\d|\d{1,2}:\d{2}/);
    }
  });

  // Break caught (B10-04): a replay that was later replaced told as the day the order is promised for now, or the first move told as one that failed.
  it('tell a move that was recorded and later replaced as both, and never as the day the order is promised for', () => {
    const { replay } = COMMITMENT_WORDS;
    expect(replay.recorded('Mon 21 Dec 2026')).toMatch(/Mon 21 Dec 2026/);
    expect(replay.recorded('Mon 21 Dec 2026')).toMatch(/was recorded/);
    expect(replay.replaced).toMatch(/later move has replaced it/);
    expect(replay.replaced).toMatch(/not the day the order is promised for/);
    expect(replay.recorded('Mon 21 Dec 2026')).not.toMatch(/promised for|\bnow\b/);
    expect(replay.failed).toMatch(/Nothing was sent again/);
    expect(replay.failed).toMatch(/not shown/);
    expect(replay.readAgain).toBe('Read the days again');
  });

  // Break caught (B10-08): an order named by the address or a label, or an order that cannot be named told as if it were named.
  it('name the order by its code where it is known, and say plainly where it is not shown to the account', () => {
    const { identity } = COMMITMENT_WORDS;
    expect(identity.sentence('ACC-OR-8483BN')).toBe('Order ACC-OR-8483BN.');
    expect(identity.withheld).toBe('The order’s code is not shown to your account.');
    expect(identity.unread).toMatch(/could not be read/);
    expect(identity.withheld).not.toMatch(/\b[a-z]+\.[a-z_]+\b/);
  });

  // Break caught (B10-02): a review that promises what it does not do (a price, a notice, an approval), or that names the key or the role of the one who decides.
  it('say, in the review of a change of price, that a senior officer decides it and that nothing changes until then', () => {
    const { priceReview } = COMMITMENT_WORDS;
    const text = priceReview.consequence.join(' ');
    expect(text).toMatch(/senior officer decides/);
    expect(text).toMatch(/keeps the day and the price it has now/);
    expect(priceReview.confirm).toBe('Ask a senior officer');
    expect(priceReview.noteRequired).toBe('Write a note for the senior officer.');
  });
});
