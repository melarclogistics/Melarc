import { describe, expect, it } from 'vitest';

import { parseLocationChange } from '../../../../platform/dispatch/location-shape';
import { LOCATION_WORDS } from '../../../../platform/problem/location-copy';
import type { Problem } from '../../../../platform/problem/problem-copy';
import {
  accepted,
  appliedByRule,
  declined,
  exactSameDayAgreement,
  locationChange,
} from '../../../../test-support/location-data';
import {
  agreementItems,
  decisionItems,
  headerSentence,
  isKnownRule,
  nextActsOf,
  readsAgainAfter,
  routeWords,
  standingOf,
  titleOf,
} from './location-presentation';

/**
 * What the screen of an order's changed place says of a request (`location-presentation.ts`), made of the facts the read gave: a decision nobody made is not told as one, a route nobody said anything about is not
 * told as workable, and the requests are read again after a refusal only where the words of the refusal say they are.
 */
const view = (body: unknown) => {
  const parsed = parseLocationChange(body);
  if (parsed === undefined) throw new Error('The request was not read.');
  return parsed;
};
const problem = (code: string | undefined, rule?: string): Problem => ({
  kind: 'conflict',
  message: '',
  ...(code === undefined ? {} : { code }),
  ...(rule === undefined ? {} : { rule }),
});

describe('what became of a request', () => {
  // Break caught: a request nobody decided told in the words of a decision, or two decisions told alike.
  it('is told in words of its own for each decision, and as undecided when there is none', () => {
    const told = [
      standingOf(view(locationChange())),
      standingOf(view(appliedByRule())),
      standingOf(view(accepted())),
      standingOf(view(declined())),
      standingOf(
        view(
          locationChange({
            decision: 'APPLIED_BY_CHANGE',
            decided_at: '2026-12-19T09:00:00.000Z',
            decided_by_type: 'STAFF',
          }),
        ),
      ),
    ];
    expect(new Set(told).size).toBe(5);
    expect(told[0]).toBe(LOCATION_WORDS.standing.waiting);
  });

  it('is titled by the day it was asked, or as the one that waits', () => {
    expect(titleOf(view(locationChange()), true)).toBe('Waiting for a decision');
    expect(titleOf(view(accepted()), false)).toBe('Request of 19 Dec, 08:30');
    // A moment no clock can read is told as it came.
    expect(titleOf({ ...view(accepted()), recorded_at: 'not-a-moment' }, false)).toBe(
      'Request of not-a-moment',
    );
  });

  // Break caught: the sentence under the title telling what became of the newest request while an older one still waits, or telling a decision for a request that waits.
  it('is summed up in one sentence: none asked, one waits, or what became of the latest', () => {
    const waiting = view(locationChange());
    const done = view(accepted());
    expect(headerSentence([], undefined)).toBe(LOCATION_WORDS.header.none);
    expect(headerSentence([waiting], waiting)).toBe(LOCATION_WORDS.header.waiting);
    expect(headerSentence([done, waiting], waiting)).toBe(LOCATION_WORDS.header.waiting);
    expect(headerSentence([done], undefined)).toBe('The latest request was accepted.');
    expect(headerSentence([view(appliedByRule())], undefined)).toBe(
      'The latest request was applied by rule.',
    );
  });
});

describe('what the call agreed', () => {
  // Break caught: a route nobody said anything about told as workable.
  it('tells a route as said, as said not, and as not said, and never as yes for none', () => {
    expect(routeWords(true)).toBe('Said to be reachable on the day’s route');
    expect(routeWords(false)).toBe('Said not to be reachable on the day’s route');
    expect(routeWords(null)).toBe('Not said');
    expect(routeWords(null)).not.toMatch(/reachable/);
  });

  it('tells whether the call confirmed the place, and says that no repeat call is needed to confirm it only when it did', () => {
    const agreed = (applied: boolean) => {
      const agreement = view(
        appliedByRule({ agreement: exactSameDayAgreement({ applied }) }),
      ).agreement;
      if (agreement === null) throw new Error('No agreement.');
      return agreementItems(agreement).find((item) => item.label === 'Agreement applied')?.value;
    };
    expect(agreed(true)).toBe(
      'The agreed place was applied. No repeat call is needed to confirm this change.',
    );
    expect(agreed(true)).not.toMatch(/nobody is rung/);
    expect(agreed(false)).not.toMatch(/repeat call/);
    expect(agreed(false)).toBe('No: the call that was made has not confirmed this place');
  });
});

describe('what was decided', () => {
  it('says nothing of a decision for a request that waits', () => {
    expect(decisionItems(view(locationChange()))).toEqual([]);
  });

  it('says who decided and when, and why where there is a note', () => {
    expect(decisionItems(view(declined()))).toEqual([
      { label: 'Decided', value: 'By an officer, 18 Dec, 14:05' },
      { label: 'Why', value: 'The recipient asked for the old place again.' },
    ]);
    expect(decisionItems(view(appliedByRule()))).toEqual([
      { label: 'Decided', value: 'By the system, 19 Dec, 08:31' },
    ]);
  });

  // Break caught: a decline with no note drawn without a word of it, as if a reason had been given.
  it('says that a decline has no note recorded when none is', () => {
    expect(decisionItems(view(declined({ decision_note: null })))[1]).toEqual({
      label: 'Why',
      value: 'No note was recorded',
    });
    expect(decisionItems(view(accepted()))).toHaveLength(1);
  });
});

describe('what a refusal leads to', () => {
  // Break caught: the requests read again after a rule of the order (a hold, a payment), which changes nothing; or not read again after a moment that has passed, which says that they were.
  it('reads the requests again after a conflict that is a moment gone or has no words, and after no rule', () => {
    expect(readsAgainAfter(problem('STATE_CONFLICT', 'etag_mismatch'))).toBe(true);
    expect(readsAgainAfter(problem('STATE_CONFLICT', 'already_decided'))).toBe(true);
    expect(readsAgainAfter(problem('STATE_CONFLICT', 'a_rule_nobody_has_met'))).toBe(true);
    expect(readsAgainAfter(problem('STATE_CONFLICT'))).toBe(true);
  });

  it('reads nothing again after a rule of the order, or a refusal that is no conflict', () => {
    for (const rule of [
      'needs_terms_change',
      'order_progressed',
      'order_dispatched',
      'held',
      'correction_open',
      'order_not_confirmed',
      'lane_not_supported',
    ]) {
      expect(readsAgainAfter(problem('STATE_CONFLICT', rule)), rule).toBe(false);
    }
    expect(readsAgainAfter(problem('VALIDATION_FAILED'))).toBe(false);
    expect(readsAgainAfter(problem('REASON_REQUIRED', 'note_required'))).toBe(false);
    expect(readsAgainAfter(problem(undefined))).toBe(false);
  });

  it('knows the rules it has words for, and leads to a page only for those that have one', () => {
    expect(isKnownRule('held')).toBe(true);
    expect(isKnownRule('something_new')).toBe(false);
    expect(nextActsOf(undefined)).toEqual([]);
    expect(nextActsOf('order_progressed')).toEqual([]);
    expect(nextActsOf('held').map((act) => act.page)).toEqual(['held-parcels']);
  });
});
