import { describe, expect, it } from 'vitest';

import { addDays, windowProbes } from '../../test/database/support/commitment-fixtures.js';
import { beforeEach } from 'vitest';

import {
  clockWords,
  closedDayReason,
  dayEndSecondsOf,
  deferralLine,
  deferUnlessTheDayStaysOpen,
  deferWhileTheHubIsClosed,
  hubWorksOn,
  openDayShortfall,
  type HubInstant,
} from './hub-day.js';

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

/**
 * The end of the hub's operating day, for the cases that arrange a live day (review of PR #158, 23 December 2026): the post-merge run on `main` crossed 23:59 on a Tuesday and twelve cases of three files failed on what
 * the day then refused (`approval_expired`, `not_service_day`, `no_call`). The cases below are the eligibility that now stands before such a case: at an ordinary open time, just before the cutoff with too little
 * left, at the cutoff, after the date has rolled over, and on a simulated Sunday. The instants are given, never read, so the cases mean the same whatever time the tests run at.
 */
const TUESDAY = '2026-12-22';
const WEDNESDAY = '2026-12-23';
const at = (day: string, time: string): HubInstant => ({
  day,
  secondsOfDay: dayEndSecondsOf(time),
});
/** The end of the day that the seed and the fixtures arrange. */
const END = dayEndSecondsOf('23:59');
const NEED = { budgetSeconds: 30 };

describe('the day stays open for a case', () => {
  // Break caught: an ordinary open time deferred (a case that never runs in the day proves nothing).
  it.each(['00:00', '00:01', '09:30', '12:00', '23:00', '23:58'])(
    'defers nothing at %s when the case needs 30 seconds',
    (time) => {
      expect(openDayShortfall(at(TUESDAY, time), END, NEED)).toBeUndefined();
    },
  );

  // Break caught: the budget compared with the wrong sign or off by one: exactly enough is enough, one second less is not.
  it('defers nothing with exactly the budget left and defers with one second less', () => {
    const exactly: HubInstant = { day: TUESDAY, secondsOfDay: END - 30 };
    const short: HubInstant = { day: TUESDAY, secondsOfDay: END - 29 };
    expect(openDayShortfall(exactly, END, NEED)).toBeUndefined();
    expect(openDayShortfall(short, END, NEED)).toContain('only 29 are left');
  });

  // Break caught: the case that ran at 23:58:58 (the run of 22 December: 2 seconds left, a case of 5 seconds) and failed on the day's end, with no word of why.
  it('defers just before the cutoff with too little left, and says the time, the cutoff, the budget and what is left', () => {
    const why = openDayShortfall({ day: TUESDAY, secondsOfDay: END - 2 }, END, NEED);
    expect(why).toContain('23:59:00');
    expect(why).toContain('23:58:58');
    expect(why).toContain(TUESDAY);
    expect(why).toContain('about 30 seconds');
    expect(why).toContain('only 2 are left');
    expect(why).toContain('takes part again by itself from midnight');
  });

  // Break caught: the cutoff and the minute after it taken for open (a day that has ended offers nothing: the hub's rule is `>=`), or the rest of the evening up to midnight.
  it.each(['23:59', '23:59:30'])('has nothing left at %s: the day has ended', (time) => {
    const secondsOfDay = time.length === 5 ? dayEndSecondsOf(time) : dayEndSecondsOf('23:59') + 30;
    const why = openDayShortfall({ day: TUESDAY, secondsOfDay }, END, NEED);
    expect(why).toContain('the day has ended');
    expect(why).not.toContain('are left');
  });

  // Break caught: the new day judged by the old one's end (a case after midnight deferred for the evening before), or the first second of the day taken for the last.
  it('has the whole day ahead from the first second after midnight, and the date is the one it was given', () => {
    expect(openDayShortfall({ day: WEDNESDAY, secondsOfDay: 5 }, END, NEED)).toBeUndefined();
    expect(openDayShortfall({ day: TUESDAY, secondsOfDay: END + 45 }, END, NEED)).toContain(
      TUESDAY,
    );
    expect(
      openDayShortfall({ day: WEDNESDAY, secondsOfDay: 0 }, END, { budgetSeconds: 3600 }),
    ).toBeUndefined();
  });

  // Break caught: a cutoff the hub moved (the case's own, 00:10 on a night at five past) judged by the 23:59 of the seed.
  it('judges the end the hub has in force, not a constant', () => {
    const now = at(TUESDAY, '00:05');
    expect(openDayShortfall(now, dayEndSecondsOf('00:10'), { budgetSeconds: 600 })).toContain(
      'ends at 00:10:00',
    );
    expect(openDayShortfall(now, dayEndSecondsOf('00:10'), { budgetSeconds: 60 })).toBeUndefined();
    expect(openDayShortfall(now, dayEndSecondsOf('00:00'), { budgetSeconds: 1 })).toContain(
      'the day has ended',
    );
  });

  // Break caught: a Sunday deferred for a case that does not need a working day (the cases of the three files run on a Sunday), or run for one that does.
  it('defers on a Sunday only the case that needs a working day, and the evening of a Sunday still ends', () => {
    const sunday = at('2026-12-27', '10:00');
    expect(openDayShortfall(sunday, END, NEED)).toBeUndefined();
    expect(openDayShortfall(sunday, END, { ...NEED, needsWorkingDay: true })).toBe(
      closedDayReason('2026-12-27'),
    );
    expect(openDayShortfall(at('2026-12-27', '23:59'), END, NEED)).toContain('the day has ended');
    expect(
      openDayShortfall(at('2026-12-28', '10:00'), END, { ...NEED, needsWorkingDay: true }),
    ).toBeUndefined();
  });

  // Break caught: a mistake of the test (a budget of nothing, an instant that is no second of a day, an end that is no time) taken for an open day or a closed one.
  it('refuses a mistake as a mistake', () => {
    expect(() => openDayShortfall(at(TUESDAY, '10:00'), END, { budgetSeconds: 0 })).toThrow(
      /for how long/,
    );
    expect(() => openDayShortfall({ day: TUESDAY, secondsOfDay: 86_400 }, END, NEED)).toThrow(
      /second of a day/,
    );
    expect(() => openDayShortfall({ day: TUESDAY, secondsOfDay: -1 }, END, NEED)).toThrow(
      /second of a day/,
    );
    expect(() => openDayShortfall(at(TUESDAY, '10:00'), 86_400, NEED)).toThrow(/second of a day/);
    expect(() =>
      openDayShortfall({ day: '27/12/2026', secondsOfDay: 5 }, END, {
        ...NEED,
        needsWorkingDay: true,
      }),
    ).toThrow(/is not a calendar day/);
    for (const words of ['24:00', '23:5', '', '23:59:00', 'noon']) {
      expect(() => dayEndSecondsOf(words)).toThrow(/not a time of day/);
    }
    expect(dayEndSecondsOf('00:00')).toBe(0);
    expect(dayEndSecondsOf('23:59')).toBe(86_340);
  });

  // Break caught: a log line that is read as the closed-day one, or a clock that is read wrongly.
  it('words the deferral line as an end-of-day one and the clock in hours, minutes and seconds', () => {
    const line = deferralLine('test/database/x.db.test.ts > a case', 'why', 'end of day');
    expect(line).toBe('DEFERRED (end of day) test/database/x.db.test.ts > a case: why');
    expect(deferralLine('a', 'b')).toBe('DEFERRED (calendar) a: b');
    expect(clockWords(0)).toBe('00:00:00');
    expect(clockWords(86_399)).toBe('23:59:59');
    expect(clockWords(3_725)).toBe('01:02:05');
  });

  // Break caught: the act that is not called for a case that must be deferred, or called with an open day.
  it('gives its reason to the act once when the day cannot stay open, and never when it can', () => {
    const told: string[] = [];
    deferUnlessTheDayStaysOpen(at(TUESDAY, '23:59'), END, NEED, (words) => told.push(words));
    expect(told).toHaveLength(1);
    deferUnlessTheDayStaysOpen(at(TUESDAY, '10:00'), END, NEED, (words) => told.push(words));
    expect(told).toHaveLength(1);
  });
});

describe('a case deferred before it begins leaves the others running', () => {
  describe('in a file whose every case needs the day, a hook that runs before each case defers it', () => {
    beforeEach(() => {
      deferUnlessTheDayStaysOpen(at(TUESDAY, '23:59'), END, NEED);
    });

    // Break caught: the skip of a hook that runs before the case lost, so that a case would run at 23:59 and fail on what the day refuses.
    it('is skipped, and its body never runs', () => {
      throw new Error('a case deferred for the end of the day does not run on after the deferral');
    });
  });

  describe('beside it, in the same file, a case with the day open runs, and a failure there is still a failure of the case', () => {
    beforeEach(() => {
      deferUnlessTheDayStaysOpen(at(TUESDAY, '10:00'), END, NEED);
    });

    // Break caught: a hook that skips every case after the first deferral, or that swallows what a case answers.
    it('runs', () => {
      expect(1 + 1).toBe(2);
    });
    it('still fails when its own assertion fails', () => {
      expect(() => {
        expect(1 + 1).toBe(3);
      }).toThrow();
    });
  });
});
