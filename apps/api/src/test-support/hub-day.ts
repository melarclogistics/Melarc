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

/** The words of the log line of a deferral: the case by its full name (the file, the suites and the case), and the reason, so that a skipped case is found by its name and told why. */
export function deferralLine(fullName: string, reason: string): string {
  return `DEFERRED (calendar) ${fullName}: ${reason}`;
}

/** The default act: the line in the log, then the skip of the case that is running. A hook has no case to skip. */
const skipTheRunningCase: DeferralAct = (words) => {
  const running = TestRunner.getCurrentTest();
  if (running === undefined) {
    throw new Error(
      `A closed day defers a case, and no case is running (a hook was asked to defer): ${words}`,
    );
  }
  // The default reporter, which CI uses, prints what a worker writes to its standard output and nothing of a skipped case's own console or reason: the line is how a deferral is seen in the log.
  process.stdout.write(`${deferralLine(running.fullName, words)}\n`);
  running.context.skip(words);
};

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
