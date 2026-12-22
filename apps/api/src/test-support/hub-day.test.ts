import { describe, expect, it } from 'vitest';

import { addDays, windowProbes } from '../../test/database/support/commitment-fixtures.js';
import { closedDayReason, deferralLine, deferWhileTheHubIsClosed, hubWorksOn } from './hub-day.js';

/**
 * The hub's open day for the tests that need one (the owner's decision 5 of 22 December 2026): CI proceeds every day, Sundays included, and only a case that truly needs a live open day is deferred, with its
 * reason, before it arranges anything. The days are fixed dates of the week of 21 December 2026, so the cases mean the same whatever day the tests run on.
 */
const MONDAY = '2026-12-21';
const FRIDAY = '2026-12-25';
const SATURDAY = '2026-12-26';
const SUNDAY = '2026-12-27';
const NEXT_MONDAY = '2026-12-28';

describe('the hub’s open day', () => {
  // Break caught: a weekday taken for a closed one (the Friday the corridor’s batch day falls on, the Saturday before the closed Sunday, the Monday after it), or the Sunday for an open one.
  it.each([
    [MONDAY, true],
    [FRIDAY, true],
    [SATURDAY, true],
    [SUNDAY, false],
    [NEXT_MONDAY, true],
  ])('is %s open to the hub: %s', (day, open) => {
    expect(hubWorksOn(day)).toBe(open);
  });

  // Break caught: a mistake of a test (a date that is no day) read as a closed day and deferred, so that the mistake is never seen.
  it.each(['2026-13-40', '27/12/2026', '', 'Sunday'])(
    'refuses %s as a mistake of the test and defers nothing',
    (day) => {
      const deferred: string[] = [];
      expect(() => {
        deferWhileTheHubIsClosed(day, (words) => deferred.push(words));
      }).toThrow(/is not a calendar day/);
      expect(deferred).toEqual([]);
    },
  );
});

describe('the deferral of a case that needs an open day', () => {
  // Break caught: a case run (and failed) on a Sunday that it cannot be walked on, or a deferral that says nothing of the day, the rule or when the case takes part again.
  it('tells the day, the rule and that the case takes part again by itself, once, on a Sunday', () => {
    const told: string[] = [];
    deferWhileTheHubIsClosed(SUNDAY, (words) => told.push(words));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(SUNDAY);
    expect(told[0]).toContain('Sunday');
    expect(told[0]).toContain('Monday to Saturday');
    expect(told[0]).toContain('takes part again by itself');
    expect(told[0]).toBe(closedDayReason(SUNDAY));
  });

  // Break caught: an open day deferred (a case that never runs on a weekday is a case that proves nothing).
  it.each([MONDAY, FRIDAY, SATURDAY, NEXT_MONDAY])(
    'defers nothing on %s, a day the hub works',
    (day) => {
      const told: string[] = [];
      deferWhileTheHubIsClosed(day, (words) => told.push(words));
      expect(told).toEqual([]);
    },
  );

  // Break caught: a log line that does not name the case, so that a deferral cannot be found by what was deferred.
  it('words the log line by the case’s full name and its reason', () => {
    const line = deferralLine(
      'test/database/delivery-walkthrough.db.test.ts > from intake to a planned day > plans',
      closedDayReason(SUNDAY),
    );
    expect(line).toMatch(
      /^DEFERRED \(calendar\) test\/database\/delivery-walkthrough\.db\.test\.ts > from intake/,
    );
    expect(line).toContain('does not work on 2026-12-27');
  });

  // Break caught: the skip of the running case lost (the default act only logs): on a Sunday this case would reach the throw and fail, and on any other day it is not run at all.
  it('skips the running case, the one real way of deferring it, and runs the case’s other cases', () => {
    deferWhileTheHubIsClosed(SUNDAY);
    throw new Error('a case deferred for a closed day does not run on after the deferral');
  });

  // Break caught: the running case skipped on a day the hub works.
  it('lets the running case go on when the hub works', () => {
    deferWhileTheHubIsClosed(NEXT_MONDAY);
    expect(true).toBe(true);
  });
});

describe('a window’s limit is probed with days the hub works, whichever weekday the limit falls on (Batch 14’s repairs; decision 5 of 22 December 2026)', () => {
  const WEEK = [MONDAY, '2026-12-22', '2026-12-23', '2026-12-24', FRIDAY, SATURDAY, SUNDAY];

  // Break caught: a probe that lands on the closed Sunday and is refused for the calendar (`not_an_operating_day`) and not for the window (`beyond_window`), so that a limit on a Saturday proves nothing about the limit.
  it.each(WEEK)(
    'probes a limit on %s with operating days only: the last at or inside it, the first after it',
    (limit) => {
      const { within, beyond } = windowProbes(limit);
      expect(hubWorksOn(within), `within ${within}`).toBe(true);
      expect(hubWorksOn(beyond), `beyond ${beyond}`).toBe(true);
      expect(within <= limit).toBe(true);
      expect(beyond > limit).toBe(true);
      // Nothing between the limit and the first day after it that the hub works is skipped.
      for (let day = addDays(limit, 1); day < beyond; day = addDays(day, 1)) {
        expect(hubWorksOn(day), `${day} is a day the hub works and was passed over`).toBe(false);
      }
    },
  );

  // Break caught: the Saturday limit's day after it (a Sunday) taken for the first day beyond it, or the Monday's rollover lost.
  it('rolls a Saturday’s limit over the Sunday to the Monday, and a Sunday’s limit back to the Saturday', () => {
    expect(windowProbes(SATURDAY)).toEqual({ within: SATURDAY, beyond: NEXT_MONDAY });
    expect(windowProbes(SUNDAY)).toEqual({ within: SATURDAY, beyond: NEXT_MONDAY });
    expect(windowProbes(FRIDAY)).toEqual({ within: FRIDAY, beyond: SATURDAY });
  });
});
