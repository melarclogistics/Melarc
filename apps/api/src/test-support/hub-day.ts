import { TestRunner } from 'vitest';

import { isOperatingDay } from '../pricing/delivery-date.js';

/**
 * **The hub's open day, for the database tests that need one** (SLICE-002, the owner's decision 5 of 22 December 2026: CI proceeds every day, Sundays included).
 *
 * The hub works Monday to Saturday (`isOperatingDay`, MSC-DEC-149), and the API refuses what needs an open day on a Sunday: a run made for today, an order promised for today, a rider's call on it, the
 * approval of its load. A case that **truly needs a live open day** is deferred by `deferWhileTheHubIsClosed`, **before it arranges anything that depends on the day**, with its reason, so that:
 *
 * - a closed day drops no file, no shard and no suite: only the case that cannot be walked today is skipped, and every other case of its file still runs;
 * - the deferral is **visible**: a line in the log with the file, the case and the reason (written to the standard output, which is what the default reporter of CI prints; its own skip reason shows in the verbose and the JSON
 *   reports), and a skipped test (a skip is counted apart from a pass and is never a pass);
 * - it **takes part again by itself**: the next day the hub works, the same case runs, and nothing is edited, flagged or waited for.
 *
 * It looks at the calendar and at nothing else. It is never reached through an error (a timeout, a refusal that was not expected, a wrong price, an assertion: those stay failures), and a case that has begun
 * cannot use it in a hook: a hook has no case to defer (it throws, so that a file's world is never half made and then forgotten).
 *
 * A case about a Sunday's own behaviour does not use this: it names a fixed date (`'2026-12-27'`), which is a Sunday on every day the tests run.
 *
 * **The same day has an end** (review of PR #158, 23 December 2026: the post-merge run on `main` crossed the hub's 23:59 and twelve cases of three files failed, on a Tuesday). The hub's operating day ends at the
 * minute its `delivery_operating_day_end` says (the seed's and the fixtures' own is 23:59), and from then to midnight a run cannot be released, a rider's call is refused and an approval is expired: a case that
 * arranges a live day and finishes it in a few seconds cannot be walked in the last of them. `deferUnlessTheDayStaysOpen` reads the database's own hub clock and that cutoff, and defers (visibly, with its reason) only the
 * case whose own budget does not fit in what is left of the day; every other case runs, a case that begins in time is never skipped on what it answers, and from midnight the case takes part again by itself. It is the
 * case's business to say what it needs (a budget, in seconds, from its slowest measured run with room to spare), and a case that is about the end of the day itself (an approval that expires, a cutoff that moves
 * during a lock wait) states the end it arranges and is held to the same budget for the time it spends before it moves it.
 */

/** What a deferral does with its words. The default skips the case that is running and says so in the log; a test of this module gives its own. */
export type DeferralAct = (words: string) => void;

/** The weekday words of a calendar day, as the deferral tells them. */
function weekdayOf(day: string): string {
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return names[new Date(`${day}T12:00:00Z`).getUTCDay()] ?? day;
}

/** Why a case that needs an open day does not run on `today`, in the words of its skip: the day, the rule and when it takes part again. */
export function closedDayReason(today: string): string {
  return `the hub does not work on ${today}, a ${weekdayOf(today)} (it works Monday to Saturday, MSC-DEC-149): this case needs an open day (a run, an order or a call of its own day) and takes part again by itself on the next day the hub works`;
}

/** Whether the hub works on a calendar day: Monday to Saturday. A date that is not a real day is refused (it is a mistake of the test, not a closed day). */
export function hubWorksOn(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) {
    throw new Error(`"${day}" is not a calendar day in the form YYYY-MM-DD.`);
  }
  return isOperatingDay(day);
}

/** What kind of day a deferral is for: the weekday the hub does not work, or the end of an operating day that has too little left. */
export type DeferralKind = 'calendar' | 'end of day';

/** The words of the log line of a deferral: the case by its full name (the file, the suites and the case), and the reason, so that a skipped case is found by its name and told why. */
export function deferralLine(
  fullName: string,
  reason: string,
  kind: DeferralKind = 'calendar',
): string {
  return `DEFERRED (${kind}) ${fullName}: ${reason}`;
}

/**
 * The default act of a kind: the line in the log, then the skip of the case that is running. **A hook that runs before a case has that case to skip** (`beforeEach`), and a hook that has none (`beforeAll`) throws, so that
 * a file's world is never half made and then forgotten.
 */
const skipTheRunningCaseFor =
  (kind: DeferralKind): DeferralAct =>
  (words) => {
    const running = TestRunner.getCurrentTest();
    if (running === undefined) {
      throw new Error(
        `A deferral skips a case, and no case is running (a hook was asked to defer): ${words}`,
      );
    }
    // The default reporter, which CI uses, prints what a worker writes to its standard output and nothing of a skipped case's own console or reason: the line is how a deferral is seen in the log.
    process.stdout.write(`${deferralLine(running.fullName, words, kind)}\n`);
    running.context.skip(words);
  };
const skipTheRunningCase = skipTheRunningCaseFor('calendar');

/**
 * Defers the running case when the hub does not work on `today` (the day the case is about, as the database gave it), and does nothing when it does. Call it **first**, before the case makes anything that
 * depends on the day. `act` is for the test of this module.
 */
export function deferWhileTheHubIsClosed(
  today: string,
  act: DeferralAct = skipTheRunningCase,
): void {
  if (hubWorksOn(today)) return;
  act(closedDayReason(today));
}

/** The hub's clock as the database gave it (Africa/Accra keeps no summer time): the calendar day and the seconds since the hub's midnight. */
export interface HubInstant {
  readonly day: string;
  readonly secondsOfDay: number;
}

/** What a case takes of an open day. */
export interface OpenDayNeed {
  /**
   * The time the case takes, from its first arrangement to its last read, in seconds: its slowest measured run on the hosted runner, with room to spare (the files of this repository use ten times it). It is a budget and
   * not a timeout: it never ends a case, it only decides whether the case begins.
   */
  readonly budgetSeconds: number;
  /** A case that makes a run, an order or a call through a route that refuses a day the hub does not work also needs a working day, and is deferred on a Sunday. */
  readonly needsWorkingDay?: boolean;
}

const SECONDS_IN_A_DAY = 86_400;

/** A time of day in the words of a log: hours, minutes and seconds. */
export function clockWords(secondsOfDay: number): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two(Math.floor(secondsOfDay / 3600))}:${two(Math.floor((secondsOfDay % 3600) / 60))}:${two(secondsOfDay % 60)}`;
}

/** The end of an operating day as a number of seconds since midnight, from the setting's own words (`HH:MM`, the form the database holds): anything else is a mistake of the test, never an open day. */
export function dayEndSecondsOf(time: string): number {
  const found = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(time);
  if (found === null) throw new Error(`"${time}" is not a time of day in the form HH:MM.`);
  return Number(found[1]) * 3600 + Number(found[2]) * 60;
}

/**
 * Why a case cannot begin now, in the words of its deferral, or `undefined` when it can: the hub does not work today (only for a case that `needsWorkingDay`), or what is left of the operating day, from `now` to
 * `dayEndSeconds`, is less than the case's budget. The end is **the one the hub has in force** (the test's own cutoff, read from the database by the caller), and an instant at or after it has nothing left: the case waits for midnight.
 */
export function openDayShortfall(
  now: HubInstant,
  dayEndSeconds: number,
  need: OpenDayNeed,
): string | undefined {
  if (
    !Number.isInteger(now.secondsOfDay) ||
    now.secondsOfDay < 0 ||
    now.secondsOfDay >= SECONDS_IN_A_DAY
  ) {
    throw new Error(`${String(now.secondsOfDay)} is not a second of a day.`);
  }
  if (!Number.isInteger(dayEndSeconds) || dayEndSeconds < 0 || dayEndSeconds >= SECONDS_IN_A_DAY) {
    throw new Error(`${String(dayEndSeconds)} is not a second of a day.`);
  }
  if (!(need.budgetSeconds > 0))
    throw new Error('A case that needs an open day says for how long.');
  if (need.needsWorkingDay === true && !hubWorksOn(now.day)) return closedDayReason(now.day);
  const left = dayEndSeconds - now.secondsOfDay;
  if (left >= need.budgetSeconds) return undefined;
  return `the hub's operating day ends at ${clockWords(dayEndSeconds)} (Africa/Accra, the cutoff these tests arrange) and it is ${clockWords(now.secondsOfDay)} there on ${now.day}: this case needs about ${String(need.budgetSeconds)} seconds of an open day (its arrangement, its acts and its reads) and ${left > 0 ? `only ${String(left)} are left` : 'the day has ended'}; it takes part again by itself from midnight`;
}

/**
 * Defers the running case when the hub's operating day cannot stay open for it (see `openDayShortfall`), and does nothing when it can. Call it **first**, before the case makes anything that depends on the day, or in a
 * `beforeEach` for a file whose every case does. `act` is for the test of this module.
 */
export function deferUnlessTheDayStaysOpen(
  now: HubInstant,
  dayEndSeconds: number,
  need: OpenDayNeed,
  act: DeferralAct = skipTheRunningCaseFor('end of day'),
): void {
  const why = openDayShortfall(now, dayEndSeconds, need);
  if (why !== undefined) act(why);
}
