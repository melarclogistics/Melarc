/**
 * What a delivery journey may say when it is deferred and when it fails (Batch 12; the review of Batch 11, finding H): **pure functions, with no Playwright, no database and no stack**, so that the harness's own unit
 * tests hold them. Two things live here.
 *
 * **The deferral.** A journey needs minutes of the hub's day (its walk is released, approved, received and started on the day it is made, and the hub's day ends), and **when the day has not the minutes the journey is
 * skipped before it makes anything, with the plain reason** (`hubDayDeferral`). It never waits for the next day and never lengthens its own timeout to do so: waiting for midnight is not a way to pass, and a longer
 * timeout for a wait is a limit raised. A skip is not a pass, and the reason says so.
 *
 * **The words of a failure.** A failure of a walk says the step it was at, how long it had been there, the page it was on (a path with its identifiers put out of the way), the status, the code and the rule an answer
 * declared, and the synthetic codes of the journey's own orders and runs. **It never repeats what a page said, the body of an answer, a text of the sink, a recipient's name, address or number** (`safeLine`,
 * `failureHeadline`, `answerWords`, `poolWords`): the recorders of the secret specs are off, and a report is read by people who must not meet a parcel's details in it. The step, the control and the seconds are
 * enough to isolate a timeout.
 */
import {
  describeDay,
  firstServedDayOnOrAfter,
  shiftDay,
  withNumbersMasked,
} from './delivery-facts.ts';
import { hubToday, msUntilHubMidnight } from './hub-calendar.ts';

/* -------------------------------------------------------------------------------------------------------- the deferral */

/** What a journey needs of the hub's day: the minutes from its first request to its last, and whether the day it begins on has to be one the hub works (every journey but the planning halves). */
export interface DayNeeds {
  readonly minutes: number;
  readonly needsAServedDay: boolean;
}

const minutesWords = (minutes: number): string =>
  `${String(minutes)} minute${minutes === 1 ? '' : 's'}`;

/**
 * **The reason a journey is deferred, or nothing when the day has the minutes it needs.** `now` is the clock (a test gives its own). The hub's day is judged by its own clock, `Africa/Accra`, and a day is one of
 * 24 hours (`msUntilHubMidnight`). The reason names the minutes needed, the minutes left, the day and **the next day the journey is eligible**: the next day for a planning half, which runs on any day, and the next day
 * the hub works for every other. It says the journey has not run and that a skip is not a pass.
 */
export function hubDayDeferral(now: Date, needs: DayNeeds): string | undefined {
  const left = msUntilHubMidnight(now);
  if (left >= needs.minutes * 60_000) return undefined;
  const today = hubToday(now);
  const tomorrow = shiftDay(today, 1);
  const next = needs.needsAServedDay ? firstServedDayOnOrAfter(tomorrow) : tomorrow;
  return `Deferred and NOT run: this journey needs ${minutesWords(needs.minutes)} of the hub's day and ${minutesWords(Math.floor(left / 60_000))} are left of ${describeDay(today)} (the hub's day ends at midnight, Africa/Accra, UTC+0, and a walk begun in its last minutes would be refused for the clock and not for what it shows). Nothing was made and nothing waited for: a skip is not a pass. It is next eligible from ${describeDay(next)} 00:00 hub time.`;
}

/**
 * **The identifier of a journey, from its title**: `SLICE-002 E6.2b the normal path, ...` is `SLICE-002 E6.2b`, the case an owner finds in the acceptance record. A title that does not begin as a journey's does is
 * told whole, so that a deferral is never nameless.
 */
export function journeyIdOf(title: string): string {
  const found = /^SLICE-\d+ E\d+\.\d+[a-z]?/.exec(title);
  return found === null ? title : found[0];
}

/**
 * **The line a deferral leaves in the log**: the journey by its identifier and the reason, so that what was deferred is found by name in the output of the run (the `list` reporter prints a skip without its reason). A deferral is
 * informational and is counted apart from a pass (a skipped test, never a passed one); the journey takes part again by itself on the next eligible day.
 */
export function deferredLine(title: string, reason: string): string {
  return `DEFERRED (calendar) ${journeyIdOf(title)}: ${reason}`;
}

/* ------------------------------------------------------------------------------------------------ the words of a failure */

const A_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const AN_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/**
 * **One line that is safe to print**: the words on one line, an identifier of a record as `<id>`, an address of e-mail as `<address>`, a telephone number in any format as `<number>`, and cut at `limit`
 * characters. A synthetic code of the journey's own data (`ACC-OR-7KQ2MZ`) is kept: it names the parcel and holds nothing of a person. A name or an address of a place in a sentence cannot be told from the
 * other words of it, which is why no sentence of a page or of an answer is passed through this: it is for the first line of an error whose author is the journey.
 */
export function safeLine(text: string, limit = 200): string {
  const flat = text
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replaceAll(A_UUID, '<id>')
    .replaceAll(AN_ADDRESS, '<address>');
  const masked = withNumbersMasked(flat);
  return masked.length <= limit ? masked : `${masked.slice(0, limit - 1)}…`;
}

/** **The headline of a failure: the first line of the error, made safe.** The rest of an error (a matcher's received value, a call log with the element it found) stays with the error itself, as its cause, and is not repeated in what is told. */
export function failureHeadline(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const first = message
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '');
  return safeLine((first ?? 'the failure had no words').replace(/^Error:\s*/, ''), 240);
}

/** A page's address as a failure says it: the path, an identifier as `<id>`, a long number as `<n>`, and no query (a query may hold a name or a number). */
export function pathWords(url: string): string {
  if (url === '' || url.startsWith('about:')) return '(no page open)';
  let pathname: string;
  try {
    pathname = new URL(url, 'http://page.invalid').pathname;
  } catch {
    return '(an address that could not be read)';
  }
  return pathname.replaceAll(A_UUID, '<id>').replaceAll(/\/\d{6,}(?=\/|$)/g, '/<n>');
}

/** A closed upper-case word (`STATE_CONFLICT`, `DISPATCH_NOT_CLEARED`): what an answer's `code` and the words of a verdict are. */
const A_CODE_WORD = /^[A-Z][A-Z0-9_]{2,63}$/;
/** A closed lower-case word (`facts_changed`, `not_service_day`): what an answer's `rule` is. */
const A_RULE_WORD = /^[a-z][a-z0-9_]{1,63}$/;

/**
 * **An answer of the API as a failure says it: its status, its code, the rule it names, the rules of its violations and the words of a verdict's failures, and nothing else.** Every word is held to the shape of
 * a closed word; anything else (a sentence, an object, a value) is `<unreadable>` and never repeated. The body of an answer holds a person's details more often than not, and is not told.
 */
export function answerWords(status: number, body: unknown): string {
  const answer = (typeof body === 'object' && body !== null ? body : {}) as {
    code?: unknown;
    ready?: unknown;
    failures?: unknown;
    details?: { rule?: unknown; failures?: unknown; violations?: unknown } | null;
  };
  const parts = [String(status)];
  if (typeof answer.code === 'string') {
    parts.push(A_CODE_WORD.test(answer.code) ? answer.code : '<unreadable code>');
  }
  const rule = answer.details?.rule;
  if (typeof rule === 'string') {
    parts.push(`rule ${A_RULE_WORD.test(rule) ? rule : '<unreadable>'}`);
  }
  const violations = answer.details?.violations;
  if (Array.isArray(violations) && violations.length > 0) {
    const rules = new Set(
      violations.map((each) => {
        const named = (each as { rule?: unknown } | null)?.rule;
        return typeof named === 'string' && A_RULE_WORD.test(named) ? named : '<unreadable>';
      }),
    );
    parts.push(`${String(violations.length)} violation(s) of ${[...rules].join(' ')}`);
  }
  const failures = answer.details?.failures ?? answer.failures;
  if (Array.isArray(failures) && failures.length > 0) {
    parts.push(
      `failures ${failures.map((each) => (typeof each === 'string' && A_CODE_WORD.test(each) ? each : '<unreadable>')).join(' ')}`,
    );
  }
  if (typeof answer.ready === 'boolean') parts.push(`ready ${String(answer.ready)}`);
  return parts.join(', ');
}

/** Seconds as a failure says them: one decimal. */
export const secondsWords = (milliseconds: number): string =>
  `${(milliseconds / 1000).toFixed(1)} s`;

/**
 * **The words added to the failure of a walk**: its headline, then the step it was at and how long it had been in it and in the whole walk (the one thing that tells a timeout from a wrong answer), then the page it was on.
 * Nothing the page said, nothing an answer held.
 */
export function walkFailureWords(where: {
  readonly headline: string;
  readonly step: string;
  readonly stepMilliseconds: number;
  readonly walkMilliseconds: number;
  readonly page: string;
}): string {
  return [
    where.headline,
    '',
    `The walk was at: ${safeLine(where.step, 200)} (${secondsWords(where.stepMilliseconds)} into the step, ${secondsWords(where.walkMilliseconds)} into the walk)`,
    `The page was at: ${where.page}`,
  ].join('\n');
}

/**
 * **What the ready pool gave when the screen did not draw a parcel's visit**: the day, the parcel by its code, the status of the answer and whether the parcel is among the pool's parcels, with the two states and the
 * promised day it carries when it is. The states are held to closed words and the day to a date; **no name, address, number or recipient of the pool is told**, and nor is the pool.
 */
export function poolWords(
  day: string,
  parcel: { readonly code: string; readonly orderId: string },
  answer: { readonly status: number; readonly body: unknown },
): string {
  const where = `The pool of ${describeDay(day)}`;
  const items = (answer.body as { items?: unknown } | null)?.items;
  if (answer.status !== 200 || !Array.isArray(items)) {
    return `${where} did not list ${parcel.code}: the API answered ${answerWords(answer.status, answer.body)}.`;
  }
  const mine = items.find(
    (each) => (each as { order_id?: unknown } | null)?.order_id === parcel.orderId,
  ) as
    | {
        confirmation_state?: unknown;
        commercial_state?: unknown;
        card?: { committed_date?: unknown } | null;
      }
    | undefined;
  if (mine === undefined) {
    return `${where} holds ${String(items.length)} parcel(s), and ${parcel.code} is not among them.`;
  }
  const word = (value: unknown): string =>
    typeof value === 'string' && A_CODE_WORD.test(value) ? value : '<unreadable>';
  const promised = mine.card?.committed_date;
  const promisedDay =
    typeof promised === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(promised)
      ? promised
      : '<unreadable>';
  return `${where} lists ${parcel.code} (call ${word(mine.confirmation_state)}, commercial ${word(mine.commercial_state)}, promised ${promisedDay}), and the screen did not draw its visit.`;
}
