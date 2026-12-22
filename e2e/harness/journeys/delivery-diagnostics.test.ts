import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  answerWords,
  deferredLine,
  failureHeadline,
  hubDayDeferral,
  journeyIdOf,
  pathWords,
  poolWords,
  safeLine,
  secondsWords,
  walkFailureWords,
} from './delivery-diagnostics.ts';

/** The repository's root, from this file (`e2e/harness/journeys/`). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('a journey that has not the minutes of the hub’s day is deferred, never waited for (finding H)', () => {
  const needs = { minutes: 14, needsAServedDay: true };
  const at = (utc: string): Date => new Date(utc);

  // Break caught: a deferral decided for a day that has the minutes (a journey that never runs), or one that has exactly the minutes needed.
  it('lets a journey begin when the day has the minutes it needs, exactly as many included', () => {
    expect(hubDayDeferral(at('2026-12-21T12:00:00Z'), needs)).toBeUndefined();
    expect(hubDayDeferral(at('2026-12-21T00:00:00Z'), needs)).toBeUndefined();
    expect(hubDayDeferral(at('2026-12-21T23:46:00Z'), needs)).toBeUndefined();
  });

  // Break caught: the old behaviour kept under a new name, a journey begun in the last minutes of the day (it would wait for midnight and lengthen its own timeout), and a reason that does not name what the owner must read:
  // the minutes needed, the minutes left, the day and the next eligible day, and that it did not run.
  it('defers a journey that begins with fewer minutes left, saying the minutes needed, the minutes left and the next eligible day', () => {
    const reason = hubDayDeferral(at('2026-12-21T23:46:01Z'), needs) ?? '';
    expect(reason).toContain('NOT run');
    expect(reason).toContain(
      "needs 14 minutes of the hub's day and 13 minutes are left of Mon 21 Dec 2026",
    );
    expect(reason).toContain('a skip is not a pass');
    expect(reason).toContain('next eligible from Tue 22 Dec 2026 00:00 hub time');
    expect(hubDayDeferral(at('2026-12-21T23:59:30Z'), needs)).toContain('0 minutes are left');
    expect(
      hubDayDeferral(at('2026-12-21T23:59:30Z'), { minutes: 1, needsAServedDay: true }),
    ).toContain('needs 1 minute of');
  });

  // Break caught: the next day named for a journey that needs a working day as the next day of the calendar (a Sunday), or the planning half sent to the Monday when it runs on a Sunday.
  it('names the next day the hub works for a journey that needs one, and the next day for a planning half', () => {
    // Saturday 26 December 2026, five minutes before midnight: the Sunday is next, and the hub works on the Monday.
    expect(hubDayDeferral(at('2026-12-26T23:55:00Z'), needs)).toContain(
      'from Mon 28 Dec 2026 00:00',
    );
    expect(
      hubDayDeferral(at('2026-12-26T23:55:00Z'), { minutes: 14, needsAServedDay: false }),
    ).toContain('from Sun 27 Dec 2026 00:00');
    // The hub's own clock decides the day, whatever the machine's: it is UTC all year.
    expect(hubDayDeferral(at('2026-12-31T23:55:00Z'), needs)).toContain('of Thu 31 Dec 2026');
    expect(hubDayDeferral(at('2026-12-31T23:55:00Z'), needs)).toContain(
      'from Fri 1 Jan 2027 00:00',
    );
  });

  // Break caught: a reason that says it waited or raised a limit: the deferral is the opposite of both.
  it('says nothing was made, and does not describe a wait', () => {
    const reason = hubDayDeferral(at('2026-12-21T23:50:00Z'), needs) ?? '';
    expect(reason).toContain('Nothing was made');
    expect(reason).not.toMatch(/\bwaiting\b|timeout|raised/i);
  });
});

describe('what a failure may say (finding H)', () => {
  // Break caught: a line of a failure that carried a name, an address, an identifier of a record, an e-mail or a number in any form.
  it('puts a telephone number, an e-mail address and an identifier out of a line, keeps an order’s code and cuts what is long', () => {
    expect(
      safeLine(
        'Call 024/410/2501 or +233 24 410 2501, mail ama@example.test, order ACC-OR-7KQ2MZ, id 0a1b2c3d-1234-5678-9abc-def012345678',
      ),
    ).toBe('Call <number> or <number>, mail <address>, order ACC-OR-7KQ2MZ, id <id>');
    expect(safeLine('one\n\n  two\t three')).toBe('one two three');
    expect(safeLine('x'.repeat(300), 50)).toHaveLength(50);
    expect(safeLine('x'.repeat(300), 50).endsWith('…')).toBe(true);
  });

  // Break caught: the whole of an error repeated in the words of a failure (a matcher's received string, a call log with the element it found).
  it('tells the first line of an error and no more, without its "Error:", and says so of something that is not one', () => {
    const error = new Error(
      'Error: the rider’s check-in answered 409\n\nReceived string: "Abena Tetteh 024 410 2301"\nCall log:\n  - waiting for getByText("Abena")',
    );
    expect(failureHeadline(error)).toBe('the rider’s check-in answered 409');
    expect(failureHeadline(error)).not.toContain('Abena');
    expect(failureHeadline('plain words')).toBe('plain words');
    expect(failureHeadline(new Error(''))).toBe('the failure had no words');
    expect(failureHeadline(new Error('call 024/410/2301 now'))).toBe('call <number> now');
  });

  // Break caught: a page's address that carried an identifier or the query (a name or a number may be in it) into a report.
  it('says a page by its path, with identifiers put out of the way, and says so when none is open', () => {
    expect(
      pathWords(
        'http://127.0.0.1:5172/delivery-runs/0a1b2c3d-1234-5678-9abc-def012345678?name=Ama&q=0244102301',
      ),
    ).toBe('/delivery-runs/<id>');
    expect(pathWords('/receiving/0a1b2c3d-1234-5678-9abc-def012345678')).toBe('/receiving/<id>');
    expect(pathWords('/orders/12345678')).toBe('/orders/<n>');
    expect(pathWords('about:blank')).toBe('(no page open)');
    expect(pathWords('')).toBe('(no page open)');
  });

  // Break caught: the body of an answer repeated in a failure (the rider's call answers with the recipient's number; the hand-over's with codes). Only the closed words an answer declared are told.
  it('tells an answer by its status, its code, its rule, the rules of its violations and the words of its failures, and nothing else', () => {
    expect(answerWords(200, { ready: true, failures: [] })).toBe('200, ready true');
    expect(
      answerWords(409, {
        code: 'STATE_CONFLICT',
        message: 'The recipient Abena Tetteh at 24 Dome Road cannot be called',
        details: { rule: 'facts_changed' },
      }),
    ).toBe('409, STATE_CONFLICT, rule facts_changed');
    expect(
      answerWords(422, {
        code: 'DISPATCH_NOT_CLEARED',
        details: {
          violations: [
            { order_id: 'a', rule: 'not_called' },
            { order_id: 'b', rule: 'not_called' },
            { order_id: 'c', rule: 'held_for_ops' },
          ],
        },
      }),
    ).toBe('422, DISPATCH_NOT_CLEARED, 3 violation(s) of not_called held_for_ops');
    expect(
      answerWords(200, { ready: false, failures: ['NOT_CHECKED_IN', 'a sentence of words'] }),
    ).toBe('200, failures NOT_CHECKED_IN <unreadable>, ready false');
  });

  // Break caught: a sentence that came where a closed word was expected passing through, or a status told with a body that is not an object.
  it('never repeats a value that is not a closed word, and tells a status alone for an answer with no readable body', () => {
    expect(
      answerWords(500, { code: 'a sentence with 024 410 2301', details: { rule: 'A Sentence' } }),
    ).toBe('500, <unreadable code>, rule <unreadable>');
    expect(answerWords(502, 'Bad gateway for Ama')).toBe('502');
    expect(answerWords(204, null)).toBe('204');
    expect(answerWords(200, [])).toBe('200');
  });

  it('says seconds with one decimal', () => {
    expect(secondsWords(12_340)).toBe('12.3 s');
    expect(secondsWords(0)).toBe('0.0 s');
  });

  // Break caught: a failure that does not say where the walk was, for how long, and on which page (a timeout could not be isolated), or one that says more than that.
  it('words the failure of a walk: the headline, the step with its seconds and the page, and nothing a page said', () => {
    expect(
      walkFailureWords({
        headline: 'expect(locator).toBeVisible() failed',
        step: 'N3c: Ops sends the first parcel’s delivery text early',
        stepMilliseconds: 31_250,
        walkMilliseconds: 118_900,
        page: '/pre-dispatch-confirmation/<id>',
      }),
    ).toBe(
      [
        'expect(locator).toBeVisible() failed',
        '',
        'The walk was at: N3c: Ops sends the first parcel’s delivery text early (31.3 s into the step, 118.9 s into the walk)',
        'The page was at: /pre-dispatch-confirmation/<id>',
      ].join('\n'),
    );
    // A step label that carries a number is not told with it.
    expect(
      walkFailureWords({
        headline: 'x',
        step: 'rang 024/410/2301',
        stepMilliseconds: 0,
        walkMilliseconds: 0,
        page: '/',
      }),
    ).toContain('The walk was at: rang <number>');
  });

  // Break caught: the pool's whole answer (1800 characters of parcels with their recipients) told when a visit is not drawn; only the states and the day of the one parcel, and its code, are told.
  it('words what the pool gave for a parcel the screen did not draw, with its code and states and nothing of the pool', () => {
    const parcel = { code: 'ACC-OR-7KQ2MZ', orderId: 'order-a' };
    const pool = {
      status: 200,
      body: {
        items: [
          {
            order_id: 'order-z',
            confirmation_state: 'AWAITING_ATTEMPT',
            card: { recipient_name: 'Ama Boateng', committed_date: '2026-12-21' },
          },
          {
            order_id: 'order-a',
            confirmation_state: 'AWAITING_ATTEMPT',
            commercial_state: 'NO_VENDOR_CHARGE',
            card: {
              recipient_name: 'Abena Tetteh',
              recipient_phone: '+233244102301',
              committed_date: '2026-12-21',
            },
          },
        ],
      },
    };
    const told = poolWords('2026-12-21', parcel, pool);
    expect(told).toBe(
      'The pool of Mon 21 Dec 2026 lists ACC-OR-7KQ2MZ (call AWAITING_ATTEMPT, commercial NO_VENDOR_CHARGE, promised 2026-12-21), and the screen did not draw its visit.',
    );
    expect(told).not.toMatch(/Abena|Ama|233|024/);
    expect(poolWords('2026-12-21', { ...parcel, orderId: 'order-q' }, pool)).toBe(
      'The pool of Mon 21 Dec 2026 holds 2 parcel(s), and ACC-OR-7KQ2MZ is not among them.',
    );
    expect(
      poolWords('2026-12-21', parcel, {
        status: 409,
        body: { code: 'STATE_CONFLICT', details: { rule: 'not_service_day' } },
      }),
    ).toBe(
      'The pool of Mon 21 Dec 2026 did not list ACC-OR-7KQ2MZ: the API answered 409, STATE_CONFLICT, rule not_service_day.',
    );
    // A state that is not a closed word, and a day that is not a date, are not repeated.
    expect(
      poolWords('2026-12-21', parcel, {
        status: 200,
        body: {
          items: [
            { order_id: 'order-a', confirmation_state: 'Ama', card: { committed_date: 'Tuesday' } },
          ],
        },
      }),
    ).toBe(
      'The pool of Mon 21 Dec 2026 lists ACC-OR-7KQ2MZ (call <unreadable>, commercial <unreadable>, promised <unreadable>), and the screen did not draw its visit.',
    );
  });
});

describe('the delivery walk says nothing a page said or an answer held (finding H, made safe in every journey by round 2)', () => {
  // The files of the delivery walk whose failures have been made safe: the shared helpers and each journey. A name added here is held to the same patterns, and a journey file is added in the change that makes it.
  const GUARDED = [
    'e2e/harness/journeys/delivery-world.ts',
    'e2e/harness/journeys/delivery-smoke-journey.ts',
    'e2e/harness/journeys/delivery-normal-journey.ts',
    'e2e/harness/journeys/delivery-facts-journey.ts',
    'e2e/harness/journeys/delivery-carry-journey.ts',
    'e2e/harness/journeys/delivery-batch-journey.ts',
    'e2e/harness/journeys/delivery-held-journey.ts',
    'e2e/harness/journeys/delivery-price-day-journey.ts',
  ];
  const source = (file: string): string =>
    readFileSync(`${ROOT}${file}`, 'utf8').replaceAll('\r\n', '\n');

  // Break caught: a failure message put together from a response's body or a page's text again (the lines the review named: a raw body cut at 300, 400 or 1800 characters; "The page said").
  it.each(GUARDED)('%s tells no raw body, no page text and no name in a failure', (file) => {
    const text = source(file);
    expect(text, 'a body cut to its first characters is a raw excerpt').not.toMatch(
      /JSON\.stringify\([^)]*\)\.slice\(/,
    );
    expect(text, 'the page text of a failure').not.toContain('The page said');
    expect(text, 'the wait for a day that begins in its last minutes').not.toMatch(
      /test\.setTimeout\(|msToWaitForADay/,
    );
    expect(text, 'a recipient named in a message').not.toMatch(
      /`[^`\n]*\$\{(?:spec|parcel)\.name\}[^`\n]*`/,
    );
  });

  // Break caught (round 2: the journeys' own failures): a body told in a message by being stringified into it, a matcher over a whole body (which prints it), the text of a question a dialog kept open, and the text of a message (the sink's) held up
  // to a matcher. Each of these printed a number, a name or a sentence of a page when it failed.
  it.each(GUARDED)('%s repeats no body, no question text and no text of the sink', (file) => {
    const text = source(file);
    expect(text, 'a stringified value interpolated into a message').not.toMatch(
      /\$\{[^}`\n]*JSON\.stringify\(/,
    );
    expect(text, 'a matcher over a whole body: it prints the body').not.toMatch(
      /expect\(\s*JSON\.stringify\((?:[^()]|\([^()]*\))*\)\s*[,)]/,
    );
    expect(text, 'the text of a question a dialog kept open').not.toMatch(
      /It said:|\(the question could not be read\)|\$\{said\b/,
    );
    expect(text, 'a matcher over the text of a message').not.toMatch(/expect\(\s*said\b/);
    expect(
      text,
      'a matcher over the texts of the sink or their destinations: it prints numbers',
    ).not.toMatch(
      /expect\(\s*(?:destinationsOf|textsSince|textsOf|readTexts)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*[,)]/,
    );
    expect(text, 'a number compared by a matcher that prints both').not.toMatch(
      /\.to(?:Be|Equal|StrictEqual)\([^;]*?(?:e164|Phone|PHONE|phone)/,
    );
  });
});

describe('a deferral is said in the log by the journey’s identifier and its reason (the owner’s decision 5 of 22 December 2026)', () => {
  const TITLE =
    'SLICE-002 E6.2b the normal path, from the release on (N3b to N9): the run is released, the delivery text is sent early by Ops and read in the capture sink';

  // Break caught: a deferral told by the whole title (a line no one can search for) or by nothing (a skip the `list` reporter prints without its reason).
  it.each([
    [TITLE, 'SLICE-002 E6.2b'],
    ['SLICE-002 E6.0 the prelude of the delivery journeys: a Senior Ops', 'SLICE-002 E6.0'],
    ['SLICE-002 E6.1a the D3 smoke check, the planning half', 'SLICE-002 E6.1a'],
    ['SLICE-002 E6.6 the walk IDs that E6 does not walk', 'SLICE-002 E6.6'],
    ['a journey of another family', 'a journey of another family'],
  ])('names %s as %s', (title, id) => {
    expect(journeyIdOf(title)).toBe(id);
  });

  // Break caught: a line that drops the reason (the next officer cannot tell a Sunday from a short day) or the word that says what it is (a skip is not a pass).
  it('words the line as a deferral of the calendar, with the journey and the reason', () => {
    const reason =
      "This half of the walk stands on the orders' own day and has NOT run on the real stack: the hub does not run on Sunday 27 December 2026, a Sunday (it works Monday to Saturday, MSC-DEC-149)";
    expect(deferredLine(TITLE, reason)).toBe(`DEFERRED (calendar) SLICE-002 E6.2b: ${reason}`);
    expect(deferredLine(TITLE, reason)).toContain('a Sunday');
    expect(deferredLine(TITLE, reason)).toContain('NOT run');
  });
});
