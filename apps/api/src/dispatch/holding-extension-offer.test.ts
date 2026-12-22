import { describe, expect, it } from 'vitest';

import {
  EXTENSION_BLOCKERS,
  extensionOffer,
  type CallerStanding,
  type ExtensionFacts,
} from './holding-extension-offer.js';

/**
 * The one extension's offer (SLICE-002, Batch 13, A2): the parcel's facts are the database's (`melarc.hold_extension_terms`, held to the writer by `holding-repairs.db.test.ts`), the caller's standing is the service's,
 * and the offer is a grant only where both allow it. These are the rules of putting them together; the cases that need a database are there.
 */
const open: ExtensionFacts = {
  blocked_by: null,
  review_on_if_granted: '2027-01-10',
  window_limit: '2027-01-03',
  limit_if_granted: '2027-01-10',
};
const senior: CallerStanding = { works: true, senior: true };

describe('the offer of the one extension', () => {
  it('is a grant only for Senior Ops, with what it would change', () => {
    expect(extensionOffer(open, senior)).toEqual({
      can_grant: true,
      blocked_by: null,
      review_on_if_granted: '2027-01-10',
      delivery_window_ends_on: '2027-01-03',
      delivery_date_limit_if_granted: '2027-01-10',
    });
  });

  it('tells an officer who works the area but is not senior that it is Senior Ops’s, with the same dates', () => {
    expect(extensionOffer(open, { works: true, senior: false })).toMatchObject({
      can_grant: false,
      blocked_by: 'senior',
      review_on_if_granted: '2027-01-10',
      delivery_date_limit_if_granted: '2027-01-10',
    });
  });

  it('tells a caller who does not work the area at the parcel’s hub that it has no authority, whatever its tier', () => {
    expect(extensionOffer(open, { works: false, senior: true })).toMatchObject({
      can_grant: false,
      blocked_by: 'authority',
    });
  });

  it('tells the parcel’s own blocker before the caller’s, because it is true for everyone, and offers no date', () => {
    for (const blocker of EXTENSION_BLOCKERS.filter(
      (each) => each !== 'authority' && each !== 'senior',
    )) {
      expect(
        extensionOffer(
          {
            blocked_by: blocker,
            review_on_if_granted: null,
            window_limit: null,
            limit_if_granted: null,
          },
          { works: false, senior: false },
        ),
      ).toEqual({
        can_grant: false,
        blocked_by: blocker,
        review_on_if_granted: null,
        delivery_window_ends_on: null,
        delivery_date_limit_if_granted: null,
      });
    }
  });

  // Break caught: a physical hold or an order denied folded into 'not held' (the words of another hold), or offered to a senior reader (the owner's decision 3 of 22 December 2026).
  it.each(['extension_physical_hold', 'extension_order_denied'] as const)(
    'keeps the rule of a hold it is not given to (%s), whoever asks and whatever else the parcel waits for',
    (rule) => {
      for (const standing of [
        senior,
        { works: true, senior: false },
        { works: false, senior: false },
      ]) {
        expect(extensionOffer({ ...open, blocked_by: rule }, standing)).toEqual({
          can_grant: false,
          blocked_by: rule,
          review_on_if_granted: null,
          delivery_window_ends_on: null,
          delivery_date_limit_if_granted: null,
        });
      }
    },
  );

  it('keeps no date that the facts did not offer, even if one is carried', () => {
    expect(extensionOffer({ ...open, blocked_by: 'extension_used' }, senior)).toMatchObject({
      can_grant: false,
      blocked_by: 'extension_used',
      review_on_if_granted: null,
      delivery_window_ends_on: null,
      delivery_date_limit_if_granted: null,
    });
  });

  it('keeps the date part that is over as nothing, while the review still moves', () => {
    expect(extensionOffer({ ...open, limit_if_granted: null }, senior)).toMatchObject({
      can_grant: true,
      review_on_if_granted: '2027-01-10',
      delivery_date_limit_if_granted: null,
    });
  });

  it('never offers what the database did not judge or judged by a rule this build does not know', () => {
    expect(extensionOffer(undefined, senior)).toMatchObject({
      can_grant: false,
      blocked_by: 'not_held',
    });
    expect(extensionOffer({ ...open, blocked_by: 'a_rule_from_later' }, senior)).toMatchObject({
      can_grant: false,
      blocked_by: 'not_held',
    });
  });
});
