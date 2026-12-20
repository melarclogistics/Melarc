import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  approversTold,
  arrangedCustodyDay,
  batchDistinctionProblems,
  canonicalRegistration,
  committedDayProblems,
  describeDay,
  destinationsOf,
  e164Of,
  expectationProblems,
  expectedPromise,
  feeSentenceOf,
  firstServedDayAfter,
  expectedRiderReading,
  firstServedDayOnOrAfter,
  heldParcelProblems,
  landmarkProblems,
  landmarksAreDistinct,
  MORNING_TEXT_DRAFT,
  minorOf,
  morningTextOf,
  morningTextProblems,
  orderOfStops,
  releaseHeldProblems,
  RIDER_CALL_NOTICE,
  riderReadingProblems,
  sameNumbers,
  shiftDay,
  shownIn,
  spokenOf,
  stopsCarryingANumber,
  telephoneNumbersIn,
  textsSince,
  textsTo,
  textsToOthers,
  timelineLines,
  withNumbersMasked,
  type CommitmentRead,
  type ExpectationRead,
  type PoolSeen,
  type RiderReading,
  type StopRead,
} from './delivery-facts.ts';

/** The repository's root, from this file (`e2e/harness/journeys/`). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string): string =>
  readFileSync(`${ROOT}${file}`, 'utf8').replaceAll('\r\n', '\n');

describe('money, as a screen writes it and a text says it', () => {
  // Break caught: a price read off the save button with its thousands separator or its cedi sign taken for part of the number (the amount an expectation is compared with would then be wrong by a factor or not a number).
  it('reads GH₵ figures in pesewas, with a separator, with one decimal and with none', () => {
    expect(minorOf('GH₵35.00')).toBe(3500);
    expect(minorOf('GH₵1,234.50')).toBe(123_450);
    expect(minorOf('GH₵55.5')).toBe(5550);
    expect(minorOf('GH₵0.00')).toBe(0);
  });

  // Break caught: a fee spoken as `GHS 35.0` or `GHS 5500` (a text that says the right amount in the wrong shape would never be found in the capture sink).
  it('says a figure as the morning text does: whole cedis, two pesewas', () => {
    expect(spokenOf(3500)).toBe('GHS 35.00');
    expect(spokenOf(5505)).toBe('GHS 55.05');
    expect(spokenOf(5)).toBe('GHS 0.05');
    expect(minorOf(`GH₵${spokenOf(123_450).slice(4)}`)).toBe(123_450);
  });
});

describe('a motorcycle registration, as the API keeps it', () => {
  // Break caught: the registration the rider gave compared with the answer in the form it was given (the first real run of E6.1 found the API answers `GW620226` for `GW-6202-26`).
  it('is upper case with nothing but letters and figures', () => {
    expect(canonicalRegistration('GW-6202-26')).toBe('GW620226');
    expect(canonicalRegistration('gw 6202 26')).toBe('GW620226');
    expect(canonicalRegistration('GW620226')).toBe('GW620226');
  });
});

describe('the days of a walk', () => {
  // Break caught: a Sunday taken for a working day (the planning of the walk would be told for a day the hub does not work), or a working day moved.
  it('is the day itself from Monday to Saturday and the Monday after a Sunday', () => {
    expect(firstServedDayOnOrAfter('2026-12-19')).toBe('2026-12-19');
    expect(firstServedDayOnOrAfter('2026-12-20')).toBe('2026-12-21');
    expect(firstServedDayOnOrAfter('2026-12-21')).toBe('2026-12-21');
    expect(firstServedDayOnOrAfter('2026-12-26')).toBe('2026-12-26');
    expect(firstServedDayOnOrAfter('2026-12-27')).toBe('2026-12-28');
    expect(firstServedDayOnOrAfter('2026-12-31')).toBe('2026-12-31');
    expect(firstServedDayOnOrAfter('2027-01-03')).toBe('2027-01-04');
  });

  it('refuses what is not a calendar day', () => {
    for (const bad of ['', '20-12-2026', '2026-13-01', '2026-02-30', 'tomorrow']) {
      expect(() => firstServedDayOnOrAfter(bad), bad).toThrow(/calendar day/);
    }
  });

  // Break caught: the weekday or the month named for another (a skip reason that sends the reader to the wrong day).
  it('says a day as a report does', () => {
    expect(describeDay('2026-12-21')).toBe('Mon 21 Dec 2026');
    expect(describeDay('2026-12-20')).toBe('Sun 20 Dec 2026');
    expect(describeDay('2027-01-01')).toBe('Fri 1 Jan 2027');
  });

  // Break caught: a day moved with the machine's zone or across a month's end badly.
  it('moves a day forwards and backwards across a month and a year', () => {
    expect(shiftDay('2026-12-20', 1)).toBe('2026-12-21');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDay('2026-12-20', 0)).toBe('2026-12-20');
  });
});

describe('the standard promise, determined without asking the stack (finding G)', () => {
  // Break caught: the first served day counted from the custody day itself instead of after it, or a Sunday taken for a day the hub serves: Sunday and Saturday custody both promise the Monday, a Monday's the Tuesday.
  it('is the first day after the custody day that the hub serves, Monday to Saturday', () => {
    expect(firstServedDayAfter('2026-12-20')).toBe('2026-12-21'); // custody on a Sunday
    expect(firstServedDayAfter('2026-12-19')).toBe('2026-12-21'); // custody on a Saturday: Sunday is skipped
    expect(firstServedDayAfter('2026-12-21')).toBe('2026-12-22'); // custody on a Monday
    expect(firstServedDayAfter('2026-12-25')).toBe('2026-12-26'); // a Friday's custody: the Saturday
    expect(firstServedDayAfter('2026-12-31')).toBe('2027-01-01');
  });

  // Break caught: a corridor that is served on its batch day alone promised the next day of the week, or one served on no day looped for ever.
  it('is the first batch day after custody for a destination served on some days only, and says when none is served', () => {
    expect(firstServedDayAfter('2026-12-21', ['FRI'])).toBe('2026-12-25');
    expect(firstServedDayAfter('2026-12-25', ['FRI'])).toBe('2027-01-01');
    expect(() => firstServedDayAfter('2026-12-21', [])).toThrow(/No day within 14 days/);
  });

  // Break caught: the arranged custody read as today's date, which would promise a Sunday's orders the Sunday itself.
  it('counts the arranged custody from the hub’s previous day, so that today is promised on a working day and the Monday on a Sunday', () => {
    expect(arrangedCustodyDay('2026-12-20')).toBe('2026-12-19');
    const promisedOn = (today: string): string =>
      expectedPromise({ custodyDay: arrangedCustodyDay(today) }).promisedDay;
    expect(promisedOn('2026-12-20')).toBe('2026-12-21'); // Sunday: the Monday
    expect(promisedOn('2026-12-21')).toBe('2026-12-21'); // Monday: custody was on the Sunday, promised the Monday itself
    expect(promisedOn('2026-12-26')).toBe('2026-12-26'); // Saturday: today
    expect(promisedOn('2026-12-27')).toBe('2026-12-28'); // Sunday again
  });

  // Break caught: an explicitly asked-for day taken for the standard day (or the other way round), or an impossible request accepted as an expectation (a Sunday, a day before the first working day after custody).
  it('holds the day asked for apart from the standard day, and refuses to expect what Version 1 would refuse', () => {
    expect(expectedPromise({ custodyDay: '2026-12-19', requestedDay: '2026-12-22' })).toEqual({
      standardDay: '2026-12-21',
      requestedDay: '2026-12-22',
      promisedDay: '2026-12-22',
    });
    expect(expectedPromise({ custodyDay: '2026-12-19' })).toEqual({
      standardDay: '2026-12-21',
      requestedDay: null,
      promisedDay: '2026-12-21',
    });
    expect(() => expectedPromise({ custodyDay: '2026-12-19', requestedDay: '2026-12-27' })).toThrow(
      /Sun 27 Dec 2026 is a Sunday/,
    );
    expect(() => expectedPromise({ custodyDay: '2026-12-21', requestedDay: '2026-12-21' })).toThrow(
      /before Tue 22 Dec 2026/,
    );
  });
});

describe('the promise in force of the orders of a walk (the review of Batch 11, finding G)', () => {
  const commitment = (over: Partial<CommitmentRead> = {}): CommitmentRead => ({
    sequence: 1,
    default_date: '2026-12-21',
    requested_date: null,
    committed_date: '2026-12-21',
    superseded_at: null,
    ...over,
  });
  const orders = (history: readonly CommitmentRead[]) => [
    { code: 'ACC-OR-A1B2C3', history },
    { code: 'ACC-OR-D4E5F6', history },
  ];
  // Sunday 20 December 2026: the arrangement dated the custody the Saturday, so the standard promise is the Monday.
  const onSunday = { custodyDay: arrangedCustodyDay('2026-12-20') };

  // Break caught: the valid case itself found wrong (a fixture of the real answer: one commitment, in force, promised the Monday, nobody asked for a day).
  it('finds nothing wrong with orders promised the Monday on a Sunday, and the day itself on a working day', () => {
    expect(committedDayProblems(orders([commitment()]), onSunday)).toEqual([]);
    expect(
      committedDayProblems(
        orders([commitment({ default_date: '2026-12-26', committed_date: '2026-12-26' })]),
        { custodyDay: arrangedCustodyDay('2026-12-26') },
      ),
    ).toEqual([]);
  });

  // Break caught: the review's own case: two orders promised the Tuesday 22 December on Sunday 20 December passed, when the arranged custody promises the Monday 21 December.
  it('1. finds two orders promised for the Tuesday on a Sunday that promises the Monday, one line for each order', () => {
    const tuesday = commitment({ default_date: '2026-12-22', committed_date: '2026-12-22' });
    expect(committedDayProblems(orders([tuesday]), onSunday)).toEqual([
      'ACC-OR-A1B2C3 is promised for Tue 22 Dec 2026, and the first served day after the custody of Sat 19 Dec 2026 is Mon 21 Dec 2026',
      'ACC-OR-D4E5F6 is promised for Tue 22 Dec 2026, and the first served day after the custody of Sat 19 Dec 2026 is Mon 21 Dec 2026',
    ]);
  });

  // Break caught: a promise the day before the standard day or a day that has passed accepted because it is "a day the hub works".
  it('finds a promise on a day that is not the one the custody makes, whichever way it is wrong', () => {
    const early = commitment({ default_date: '2026-12-19', committed_date: '2026-12-19' });
    expect(committedDayProblems([{ code: 'ACC-OR-A1B2C3', history: [early] }], onSunday)).toEqual([
      'ACC-OR-A1B2C3 is promised for Sat 19 Dec 2026, and the first served day after the custody of Sat 19 Dec 2026 is Mon 21 Dec 2026',
    ]);
    // The promise right and the standard day wrong are told apart from the promise wrong and the standard day right.
    expect(
      committedDayProblems(
        [{ code: 'ACC-OR-A1B2C3', history: [commitment({ default_date: '2026-12-22' })] }],
        onSunday,
      ),
    ).toEqual([
      'the standard day of ACC-OR-A1B2C3 is Tue 22 Dec 2026, and the first served day after the custody of Sat 19 Dec 2026 is Mon 21 Dec 2026',
    ]);
    expect(
      committedDayProblems(
        [{ code: 'ACC-OR-A1B2C3', history: [commitment({ committed_date: '2026-12-22' })] }],
        onSunday,
      ),
    ).toEqual([
      'the promise in force of ACC-OR-A1B2C3 is Tue 22 Dec 2026, and it should be Mon 21 Dec 2026 (the first served day after the custody of Sat 19 Dec 2026)',
    ]);
  });

  // Break caught: a day asked for taken for the standard day: the Tuesday the journey asked for passes as such, and a Tuesday nobody asked for does not.
  it('2. passes a deliberately different day that was asked for, and finds the same day when nobody asked for it', () => {
    const asked = commitment({ requested_date: '2026-12-22', committed_date: '2026-12-22' });
    expect(
      committedDayProblems(orders([asked]), { ...onSunday, requestedDay: '2026-12-22' }),
    ).toEqual([]);
    // The same history against an expectation that asked for no day: the promise is the Tuesday and the Monday was expected, and a day is said to have been asked for.
    expect(committedDayProblems([{ code: 'ACC-OR-A1B2C3', history: [asked] }], onSunday)).toEqual([
      'the promise in force of ACC-OR-A1B2C3 is Tue 22 Dec 2026, and it should be Mon 21 Dec 2026 (the first served day after the custody of Sat 19 Dec 2026)',
      'ACC-OR-A1B2C3 says it was asked for Tue 22 Dec 2026, and nobody asked for a day',
    ]);
  });

  // Break caught: a day the journey asked for that the stack did not record as asked for (the standard day promised, or another day), each told on its own.
  it('finds a day asked for that was not kept as the day asked for, apart from the standard day', () => {
    const wanted = { ...onSunday, requestedDay: '2026-12-22' };
    expect(
      committedDayProblems([{ code: 'ACC-OR-A1B2C3', history: [commitment()] }], wanted),
    ).toEqual([
      'the promise in force of ACC-OR-A1B2C3 is Mon 21 Dec 2026, and it should be Tue 22 Dec 2026 (the day asked for)',
      'ACC-OR-A1B2C3 was asked for Tue 22 Dec 2026, and says no day was asked for',
    ]);
    expect(
      committedDayProblems(
        [
          {
            code: 'ACC-OR-A1B2C3',
            history: [commitment({ requested_date: '2026-12-23', committed_date: '2026-12-22' })],
          },
        ],
        wanted,
      ),
    ).toEqual([
      'ACC-OR-A1B2C3 was asked for Tue 22 Dec 2026, and says it was asked for Wed 23 Dec 2026',
    ]);
  });

  // Break caught: the promise read from a row that a revision had replaced, or from the order's own standard day: after a revision the row in force carries the revised day and the standard day stays the first one's.
  it('3. reads the promise in force after a revision, with the revised day as the day asked for', () => {
    const first = commitment({ superseded_at: '2026-12-21T09:00:00Z' });
    const revised = commitment({
      sequence: 2,
      requested_date: '2026-12-23',
      committed_date: '2026-12-23',
    });
    const wanted = { ...onSunday, requestedDay: '2026-12-23' };
    expect(committedDayProblems(orders([first, revised]), wanted)).toEqual([]);
    // The row that was replaced is not the promise: read as if it stood, the order would be promised the Monday.
    expect(committedDayProblems(orders([first, revised]), onSunday)).toEqual([
      'the promise in force of ACC-OR-A1B2C3 is Wed 23 Dec 2026, and it should be Mon 21 Dec 2026 (the first served day after the custody of Sat 19 Dec 2026)',
      'ACC-OR-A1B2C3 says it was asked for Wed 23 Dec 2026, and nobody asked for a day',
      'the promise in force of ACC-OR-D4E5F6 is Wed 23 Dec 2026, and it should be Mon 21 Dec 2026 (the first served day after the custody of Sat 19 Dec 2026)',
      'ACC-OR-D4E5F6 says it was asked for Wed 23 Dec 2026, and nobody asked for a day',
    ]);
  });

  // Break caught: no row in force, two rows in force and a row in force that is not the last one taken for the promise.
  it('finds an order with no commitment in force, one with two, and a commitment in force that is not the latest', () => {
    const replaced = commitment({ superseded_at: '2026-12-21T09:00:00Z' });
    expect(
      committedDayProblems([{ code: 'ACC-OR-A1B2C3', history: [replaced] }], onSunday),
    ).toEqual(['ACC-OR-A1B2C3 has 0 commitments in force, not one']);
    expect(
      committedDayProblems(
        [{ code: 'ACC-OR-A1B2C3', history: [commitment(), commitment({ sequence: 2 })] }],
        onSunday,
      ),
    ).toEqual(['ACC-OR-A1B2C3 has 2 commitments in force, not one']);
    expect(
      committedDayProblems(
        [
          {
            code: 'ACC-OR-A1B2C3',
            history: [
              commitment(),
              commitment({ sequence: 2, superseded_at: '2026-12-21T10:00:00Z' }),
            ],
          },
        ],
        onSunday,
      ),
    ).toEqual(['the commitment in force of ACC-OR-A1B2C3 is not its latest']);
  });

  it('says so when no order was read, and keeps every line to one line that holds only codes and days', () => {
    expect(committedDayProblems([], onSunday)).toEqual(['no order was read']);
    const tuesday = commitment({ default_date: '2026-12-22', committed_date: '2026-12-22' });
    for (const line of committedDayProblems(orders([tuesday]), onSunday)) {
      expect(line).not.toContain('\n');
      expect(line.length).toBeLessThan(200);
    }
  });
});

describe('the time of the steps of a journey', () => {
  // Break caught: a step's seconds reported against the wrong step, or the whole left out (the step that makes a journey slow could not be told from the others when it is cut in two).
  it('gives each step its seconds, in the order walked, and the whole in the last line', () => {
    expect(
      timelineLines([
        { label: 'the intake', milliseconds: 1200 },
        { label: 'the approval', milliseconds: 34_500 },
      ]),
    ).toEqual(['   1.2 s  the intake', '  34.5 s  the approval', '  35.7 s  in all']);
  });

  it('says nothing of a journey that took no step but still reports its whole', () => {
    expect(timelineLines([])).toEqual(['   0.0 s  in all']);
  });
});

describe('a number, as the order form takes it and as a text is sent to it', () => {
  // Break caught: a recipient's number turned into the wrong E.164 (the text of the morning would be looked for at a destination it never went to, and a journey would wait its thirty seconds for nothing).
  it('turns the trunk 0 of ten digits into the country code', () => {
    expect(e164Of('024 410 2201')).toBe('+233244102201');
    expect(e164Of('0244102201')).toBe('+233244102201');
    expect(e164Of('054-410-2301')).toBe('+233544102301');
  });

  // Break caught: a number of the journey's own data that the platform would read as another or refuse.
  it('refuses what is not ten digits with a trunk 0', () => {
    for (const bad of [
      '',
      '24 410 2201',
      '+233 24 410 2201',
      '024 410 220',
      '024 410 22011',
      'abc',
    ]) {
      expect(() => e164Of(bad), bad).toThrow(/Ghanaian number/);
    }
  });
});

describe('the telephone numbers a text carries, in any way they are written', () => {
  // Break caught: a number written with slashes, dots, brackets, dashes or a middle dot that a pattern of blanks and hyphens alone does not see (the review's `024/000/0000` passed).
  it('finds a number in each common format, with the country code and without', () => {
    for (const written of [
      '024 000 0000',
      '024/000/0000',
      '0240000000',
      '+233 24 000 0000',
      '+233240000000',
      '(024)000-0000',
      '(024) 000 0000',
      '024.000.0000',
      '024 - 000 - 0000',
      '024‑000‑0000', // a non-breaking hyphen
      '024·000·0000',
      '+233 (0) 24 000 0000',
    ]) {
      expect(telephoneNumbersIn(`Call ${written} now`), written).toHaveLength(1);
    }
  });

  // Break caught: an order's code, a masked hint or a handful of parcels taken for a number (a text would fail for the digits it is meant to hold).
  it('does not take an order’s code, a masked hint, a short figure or words for a number', () => {
    expect(telephoneNumbersIn('order ACC-OR-7KQ2MZ for Nana, +233******111, 12 parcels')).toEqual(
      [],
    );
    expect(telephoneNumbersIn('Delivery fee due from you is GHS 35.00.')).toEqual([]);
    expect(telephoneNumbersIn('from 9 to 5, 3 or 4 times')).toEqual([]);
    // The digits of a fee of seven are digits of a number to a reader that does not know it is a fee: a caller that holds digits of its own takes them out first (`morningTextProblems` does).
    expect(telephoneNumbersIn('GHS 12345.00')).toHaveLength(1);
  });

  // Break caught: a number printed in a report (the diagnostics must never carry one).
  it('puts every number out of the way of a line that is told', () => {
    expect(withNumbersMasked('Call 024/000/0000 or +233 24 410 2501 about ACC-OR-7KQ2MZ')).toBe(
      'Call <number> or <number> about ACC-OR-7KQ2MZ',
    );
  });
});

describe('the delivery-morning text keeps its rule (AC-SLICE-002-48, -72)', () => {
  const parcel = { code: 'ACC-OR-7KQ2MZ', amountMinor: 3500 } as const;
  // The words of `pre-delivery-sms.db.test.ts`: a draft of the owner's, so the helper judges the structure the draft words give it and the test keeps one sentence of it as an example.
  const databaseTestWords = `Melarc Logistics plans to deliver parcel ${parcel.code} today. Delivery fee due from you is GHS 35.00. Please expect a call from your rider.`;
  const good = morningTextOf(parcel.code, parcel.amountMinor);

  // Break caught: the example drifting from what the draft words make (the one valid message every negative case below starts from).
  it('finds nothing wrong with the draft words of the database test, and they are what the mirrored words make', () => {
    expect(good).toBe(databaseTestWords);
    expect(morningTextProblems(databaseTestWords, parcel)).toEqual([]);
  });

  // Break caught: a fee spoken in the wrong shape, a zero fee told as an amount, and the digits of a fee or of a numeric code taken for a number.
  it('finds nothing wrong with the text of any fee, a fee of none and a code of digits', () => {
    for (const amountMinor of [3500, 5505, 5, 123_450, 1_234_500]) {
      expect(
        morningTextProblems(morningTextOf(parcel.code, amountMinor), { ...parcel, amountMinor }),
        String(amountMinor),
      ).toEqual([]);
    }
    expect(
      morningTextProblems(morningTextOf(parcel.code, 0), { ...parcel, amountMinor: 0 }),
    ).toEqual([]);
    const numeric = { code: 'ACC-OR-123456', amountMinor: 3500 } as const;
    expect(morningTextProblems(morningTextOf(numeric.code, 3500), numeric)).toEqual([]);
  });

  // Break caught: a text that names another parcel, or another amount (the recipient's share of a split, the whole fee, the sender's): each is found on its own.
  it('finds a text that does not name the parcel or does not say the recipient’s own fee', () => {
    expect(morningTextProblems(good.replace(parcel.code, 'ACC-OR-OTHER1'), parcel)).toEqual([
      'it does not name the parcel',
      'it names another parcel, ACC-OR-OTHER1',
    ]);
    expect(morningTextProblems(good.replace('GHS 35.00', 'GHS 55.00'), parcel)).toEqual([
      "it does not say the recipient's own fee, GHS 35.00",
      'it says another amount, GHS 55.00',
    ]);
  });

  // Break caught: the review's four texts, each passed by a helper that looked for `GHS 35.00` and the code as substrings. Each is named, and each fails now for its own reason (finding G).
  it('1. finds a text that tells the recipient nothing of a rider’s call (the review’s `ACC-OR-TEST GHS 35.00`)', () => {
    expect(
      morningTextProblems('ACC-OR-TEST GHS 35.00', { code: 'ACC-OR-TEST', amountMinor: 3500 }),
    ).toEqual([
      'it does not say the fee as the draft words do: "Delivery fee due from you is GHS 35.00."',
      'it does not tell the recipient to expect a call from the rider',
    ]);
    expect(morningTextProblems(good.replace(` ${RIDER_CALL_NOTICE}`, ''), parcel)).toEqual([
      'it does not tell the recipient to expect a call from the rider',
    ]);
  });

  it('2. finds a second amount beside the right one (the review’s `GHS 35.00 also GHS 99.00`), and an amount that is only partly the right one', () => {
    expect(
      morningTextProblems('ACC-OR-TEST GHS 35.00 also GHS 99.00. Please expect a call.', {
        code: 'ACC-OR-TEST',
        amountMinor: 3500,
      }),
    ).toEqual([
      'it says another amount, GHS 99.00',
      'it does not tell the recipient to expect a call from the rider',
    ]);
    // The same message with the one fault alone: the extra amount.
    expect(morningTextProblems(`${good} Also GHS 99.00.`, parcel)).toEqual([
      'it says another amount, GHS 99.00',
    ]);
    expect(morningTextProblems(`${good} Or 99 cedis.`, parcel)).toEqual([
      'it says another amount, 99 cedis',
    ]);
    // A partial match is no match: more digits after the right ones, more before them, fewer decimals, another case and a figure with no sign are each another amount.
    for (const wrong of [
      'GHS 35.005',
      'GHS 135.00',
      'GHS 335.00',
      'GHS 35.0',
      'GHS 35',
      'ghs 35.00',
      'GHS 3,500.00',
      'GHS 35.00.5',
    ]) {
      const problems = morningTextProblems(good.replace('GHS 35.00', wrong), parcel);
      expect(problems, wrong).toContain("it does not say the recipient's own fee, GHS 35.00");
      expect(problems, wrong).toContain(`it says another amount, ${wrong}`);
    }
    expect(morningTextProblems(good.replace('GHS 35.00', '35.005'), parcel)).toContain(
      'it says another amount, 35.005',
    );
    // The fee said twice is more than one amount.
    expect(morningTextProblems(`${good} ${MORNING_TEXT_DRAFT.feeDue} GHS 35.00.`, parcel)).toEqual([
      'it says the fee more than once',
    ]);
  });

  // Break caught: the sender's share, or the whole fee, told to a recipient who owes a share of it (the payer's share is part of the rule: the amount is the recipient's own).
  it('finds the wrong payer’s share: the whole fee or the sender’s part told where the recipient’s own is due', () => {
    const split = { code: parcel.code, amountMinor: 2000 } as const; // the fee is GHS 55.00, the sender pays GHS 15.00 of it, the recipient GHS 20.00
    const own = morningTextOf(split.code, 2000);
    expect(morningTextProblems(own, split)).toEqual([]);
    expect(morningTextProblems(morningTextOf(split.code, 5500), split)).toEqual([
      "it does not say the recipient's own fee, GHS 20.00",
      'it says another amount, GHS 55.00',
    ]);
    expect(morningTextProblems(morningTextOf(split.code, 1500), split)).toEqual([
      "it does not say the recipient's own fee, GHS 20.00",
      'it says another amount, GHS 15.00',
    ]);
    // An amount said where none is due, and none said where an amount is.
    expect(
      morningTextProblems(morningTextOf(parcel.code, 3500), { ...parcel, amountMinor: 0 }),
    ).toEqual(['it says an amount where none is due, GHS 35.00']);
    expect(morningTextProblems(morningTextOf(parcel.code, 0), parcel)).toEqual([
      "it does not say the recipient's own fee, GHS 35.00",
    ]);
  });

  it('finds the fee when the amount is right and the words that bind it to the recipient are not the draft’s', () => {
    expect(
      morningTextProblems(
        `Melarc Logistics plans to deliver parcel ${parcel.code} today. You owe GHS 35.00. ${RIDER_CALL_NOTICE}`,
        parcel,
      ),
    ).toEqual([`it does not say the fee as the draft words do: "${feeSentenceOf(3500)}"`]);
  });

  // Break caught: a code that is another's longer or shorter (`ACC-OR-7KQ2MZ9`), the parcel told twice, and a second parcel's code in a text of the first.
  it('finds a parcel named twice, a longer code that only begins with the parcel’s and another parcel as well', () => {
    expect(morningTextProblems(`${good} Parcel ${parcel.code}.`, parcel)).toEqual([
      'it names the parcel more than once',
    ]);
    expect(morningTextProblems(good.replace(parcel.code, `${parcel.code}9`), parcel)).toEqual([
      'it does not name the parcel',
      `it names another parcel, ${parcel.code}9`,
    ]);
    expect(morningTextProblems(`${good} Not ACC-OR-OTHER1.`, parcel)).toEqual([
      'it names another parcel, ACC-OR-OTHER1',
    ]);
  });

  // Break caught: the four things the rule keeps out, each found where it stands and none missed for the others being absent.
  it('finds a link, a code to give and a payment method, each by itself', () => {
    expect(morningTextProblems(`${good} Pay at https://pay.example/x`, parcel)).toEqual([
      'it carries a link',
    ]);
    expect(morningTextProblems(`${good} See www.melarc.example.`, parcel)).toContain(
      'it carries a link',
    );
    expect(morningTextProblems(`${good} Pay at melarc.com/x`, parcel)).toContain(
      'it carries a link',
    );
    expect(morningTextProblems(`${good} Your code is the OTP we sent.`, parcel)).toEqual([
      'it carries or names a code to give',
    ]);
    expect(morningTextProblems(`${good} Pay by MoMo.`, parcel)).toEqual([
      'it names a payment method',
    ]);
  });

  // Break caught: a telephone number written in any of the common ways beside the expected code and the exact fee (the review's `Call 024/000/0000` passed); and a figure that is no number and no fee.
  it('3. finds a telephone number in any common format while it allows the order code and the exact fee', () => {
    expect(
      morningTextProblems('ACC-OR-TEST GHS 35.00. Call 024/000/0000.', {
        code: 'ACC-OR-TEST',
        amountMinor: 3500,
      }),
    ).toContain('it carries a number');
    for (const written of [
      '024 000 0000',
      '024/000/0000',
      '0240000000',
      '+233 24 000 0000',
      '+233240000000',
      '(024)000-0000',
      '024.000.0000',
      '024 - 000 - 0000',
    ]) {
      expect(morningTextProblems(`${good} Call ${written} if late.`, parcel), written).toEqual([
        'it carries a number',
      ]);
    }
    // Whatever a problem says, it never says the number (nor the text).
    const told = morningTextProblems(`${good} Call 024/000/0000 if late.`, parcel).join(' ');
    expect(told).not.toContain('024');
    expect(told).not.toContain('Melarc Logistics');
    // A digit that is neither the parcel's, the fee's nor a number is a figure the draft words do not hold.
    expect(morningTextProblems(`${good} Within 30 minutes.`, parcel)).toEqual([
      'it carries a figure the draft words do not hold',
    ]);
  });
});

describe('the draft words the text is judged by are the template’s own (finding G)', () => {
  const template = read('apps/api/src/platform/notifications/templates.ts');
  const words = read('apps/api/src/platform/notifications/recipient-words.ts');
  const entry = template.slice(
    template.indexOf("kind: 'DELIVERY_MORNING_RECIPIENT'"),
    template.indexOf('approvedBy', template.indexOf("kind: 'DELIVERY_MORNING_RECIPIENT'")),
  );
  const quoted = (key: string): string | undefined => {
    const found = new RegExp(String.raw`${key}:\s*(?:'([^']*)'|"([^"]*)")`).exec(entry);
    return found?.[1] ?? found?.[2];
  };

  // Break caught: the owner's words changed in the template and not in the harness, so that a journey would judge a text by words that are no longer the product's (it fails here, before any journey runs).
  it('mirrors the wording and the two fee phrases of DELIVERY_MORNING_RECIPIENT', () => {
    expect(entry, 'the template of the delivery-morning text is where it was').not.toBe('');
    expect(quoted('wording')).toBe(MORNING_TEXT_DRAFT.wording);
    expect(quoted("'fee.DUE'")).toBe(MORNING_TEXT_DRAFT.feeDue);
    expect(quoted("'fee.NONE'")).toBe(MORNING_TEXT_DRAFT.feeNone);
  });

  // Break caught: a placeholder added to the wording that the harness does not fill, which would leave a hole in every text it expects.
  it('fills every placeholder the wording has, and no other', () => {
    const placeholders = [...MORNING_TEXT_DRAFT.wording.matchAll(/\{([a-z_]+)\}/g)].map(
      (found) => found[1],
    );
    expect(placeholders.toSorted()).toEqual(['fee', 'order']);
    expect(entry).toContain("placeholders: ['order', 'fee']");
    expect(morningTextOf('ACC-OR-7KQ2MZ', 3500)).not.toMatch(/[{}]/);
  });

  // Break caught: the amount said in another shape by the template (the cedi sign, no decimals), or the fee sentence put together another way, which the one figure the check expects would no longer be.
  it('says an amount and a fee sentence as the template does', () => {
    const spoken =
      /export function spokenAmount\(minor: number\): string \{[\s\S]*?\n\}/.exec(template)?.[0] ??
      '';
    expect(spoken).toContain(
      "return `GHS ${String(Math.trunc(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;",
    );
    expect(words).toContain(
      "if (amountMinor === 0) return needed(template.phrases?.['fee.NONE'], 'fee');",
    );
    expect(words).toContain(
      "return `${needed(template.phrases?.['fee.DUE'], 'fee')} ${spokenAmount(amountMinor)}.`;",
    );
    expect(feeSentenceOf(3500)).toBe('Delivery fee due from you is GHS 35.00.');
    expect(feeSentenceOf(0)).toBe('No delivery fee is due.');
  });
});

describe('what a run says of its cash and its stops, against what the journey made', () => {
  const owing = [
    { orderId: 'order-a', amountMinor: 3500 },
    { orderId: 'order-b', amountMinor: 5500 },
  ];
  const expected = (id: string, minor: number): ExpectationRead => ({
    order_id: id,
    expected_minor: minor,
    conditional: false,
    state: 'EXPECTED',
  });

  // Break caught: an expectation per parcel that is the wrong parcel's amount (two parcels of different prices exist for this), one that is missing, one that is doubled, one conditional, one collected, and one for a parcel that owes nothing.
  it('is satisfied by one expectation for each owing parcel at its own price, and finds each way it is not', () => {
    expect(
      expectationProblems([expected('order-a', 3500), expected('order-b', 5500)], owing),
    ).toEqual([]);
    expect(
      expectationProblems([expected('order-a', 5500), expected('order-b', 3500)], owing),
    ).toHaveLength(2);
    expect(expectationProblems([expected('order-a', 3500)], owing)).toEqual([
      'the parcel order-b has 0 expectations, not one',
    ]);
    expect(
      expectationProblems(
        [expected('order-a', 3500), expected('order-a', 3500), expected('order-b', 5500)],
        owing,
      ),
    ).toEqual(['the parcel order-a has 2 expectations, not one']);
    expect(
      expectationProblems(
        [
          { ...expected('order-a', 3500), conditional: true },
          { ...expected('order-b', 5500), state: 'COLLECTED_BY_RIDER' },
        ],
        owing,
      ),
    ).toHaveLength(2);
    expect(
      expectationProblems(
        [expected('order-a', 3500), expected('order-b', 5500), expected('order-c', 100)],
        owing,
      ),
    ).toEqual(['an expectation for order-c, which owes nothing on this load']);
  });

  const stop = (id: string, order: string, sequence: number, note: string | null): StopRead => ({
    id,
    order_id: order,
    sequence,
    state: 'PENDING',
    refined_location_note: note,
  });
  const wanted = [
    { orderId: 'order-a', landmark: 'Opposite the blue kiosk' },
    { orderId: 'order-b', landmark: 'Behind the clinic' },
  ];

  // Break caught (AC-SLICE-002-06): two landmarks swapped between the stops, one lost on the way to the rider, one left of a call that was superseded, or a stop that is not in the run.
  it('is satisfied when each stop has the landmark of its own call, and finds a swap, a loss and a stranger', () => {
    const right = [
      stop('s1', 'order-b', 1, 'Behind the clinic'),
      stop('s2', 'order-a', 2, 'Opposite the blue kiosk'),
    ];
    expect(landmarkProblems(right, wanted)).toEqual([]);
    expect(
      landmarkProblems(
        [
          stop('s1', 'order-b', 1, 'Opposite the blue kiosk'),
          stop('s2', 'order-a', 2, 'Behind the clinic'),
        ],
        wanted,
      ),
    ).toHaveLength(2);
    expect(
      landmarkProblems(
        [stop('s1', 'order-b', 1, 'Behind the clinic'), stop('s2', 'order-a', 2, null)],
        wanted,
      ),
    ).toEqual([
      'the stop of order-a says no landmark, and its call captured "Opposite the blue kiosk"',
    ]);
    expect(landmarkProblems([...right, stop('s3', 'order-c', 3, null)], wanted)).toEqual([
      'the run has 3 stops, and 2 were called',
    ]);
    expect(landmarkProblems(right.slice(0, 1), wanted)).toContain(
      'the order order-a is on 0 stops, not one',
    );
  });

  // Break caught: the order of the stops read from the order of the answer, which the API does not promise (the sequence is the plan).
  it('gives the orders of the stops in the order of their sequence, whatever order the answer lists them in', () => {
    expect(
      orderOfStops([
        stop('s2', 'order-a', 2, null),
        stop('s1', 'order-b', 1, null),
        stop('s3', 'order-c', 3, null),
      ]),
    ).toEqual(['order-b', 'order-a', 'order-c']);
  });

  // Break caught: two parcels told the same landmark, which would pass whichever stop it reached.
  it('knows whether the landmarks are each their own', () => {
    expect(landmarksAreDistinct(['Behind the clinic', 'Opposite the blue kiosk'])).toBe(true);
    expect(landmarksAreDistinct(['Behind the clinic', 'Behind the clinic'])).toBe(false);
  });
});

describe('the texts of the capture sink', () => {
  const texts = [
    { dedupeId: 'earlier-1', destination: '+233244000001' },
    { dedupeId: 'later-1', destination: '+233244102301' },
    { dedupeId: 'later-2', destination: '+233244102301' },
    { dedupeId: 'later-3', destination: '+233244102302' },
  ];

  // Break caught: what an earlier journey left in the sink counted as the walk's own (a journey that says "nothing went to anybody" would then fail for a text it never caused, or pass for one it hid).
  it('counts only the texts that were not there before, and says where they went once each', () => {
    const fresh = textsSince(new Set(['earlier-1']), texts);
    expect(fresh.map((text) => text.dedupeId)).toEqual(['later-1', 'later-2', 'later-3']);
    expect(destinationsOf(fresh)).toEqual(['+233244102301', '+233244102302']);
    expect(textsSince(new Set(texts.map((text) => text.dedupeId)), texts)).toEqual([]);
  });
});

describe('the texts of the capture sink by number, told as counts (round 2: a failure never prints a number)', () => {
  const texts = [
    { dedupeId: 'a', destination: '+233244102301' },
    { dedupeId: 'b', destination: '+233244102301' },
    { dedupeId: 'c', destination: '+233 24 410 2302' },
    { dedupeId: 'd', destination: '+233244000009' },
  ];

  // Break caught: a claim of "nothing reached them" that prints the received texts (their numbers) when it fails; the count says how many and nothing else.
  it('counts the texts that reached a number, whichever way the number is written, and those that reached none of them', () => {
    expect(textsTo(texts, ['+233244102301'])).toBe(2);
    expect(textsTo(texts, ['+233 24 410 2302'])).toBe(1);
    expect(textsTo(texts, ['+233244102301', '+233244102302'])).toBe(3);
    expect(textsTo(texts, [])).toBe(0);
    expect(textsTo([], ['+233244102301'])).toBe(0);
    expect(textsToOthers(texts, ['+233244102301'])).toBe(2);
    expect(textsToOthers(texts, ['+233244102301', '+233244102302', '+233244000009'])).toBe(0);
    expect(textsToOthers([], ['+233244102301'])).toBe(0);
  });

  // Break caught: a comparison of two numbers (or lists of them) made by a matcher that prints both when it fails.
  it('says whether two lists hold the same numbers, in any order, as a boolean', () => {
    expect(
      sameNumbers(['+233244102302', '+233244102301'], ['+233244102301', '+233244102302']),
    ).toBe(true);
    expect(sameNumbers(['+233244102301'], ['+233244102301', '+233244102302'])).toBe(false);
    expect(sameNumbers(['+233244102399'], ['+233244102301'])).toBe(false);
    expect(sameNumbers([undefined], ['+233244102301'])).toBe(false);
    expect(sameNumbers([], [])).toBe(true);
  });
});

describe('what a rider is told of a parcel, stage by stage (finding B of the review of Batch 11)', () => {
  const NOTHING: RiderReading = {
    list: 'absent',
    filtered: 'absent',
    elsewhere: 'absent',
    record: 404,
    commitments: 404,
  };

  // Break caught: a list item that names its run read as unnamed (or the other way), which is the whole difference between a released draft and a dispatched run.
  it('tells a parcel absent, listed with its run unnamed or listed with its run named', () => {
    const items = [
      { order_id: 'a', delivery_run_id: null, delivery_stop_id: null },
      { order_id: 'b', delivery_run_id: 'r', delivery_stop_id: 's' },
      { order_id: 'c', delivery_run_id: 'r', delivery_stop_id: null },
      { order_id: 'd' },
    ];
    expect(shownIn(items, 'a')).toBe('listed, run unnamed');
    expect(shownIn(items, 'b')).toBe('listed, run named');
    expect(shownIn(items, 'c')).toBe('listed, run named');
    expect(shownIn(items, 'd')).toBe('listed, run unnamed');
    expect(shownIn(items, 'z')).toBe('absent');
    expect(shownIn([], 'a')).toBe('absent');
  });

  // Break caught: the contract's table of what a rider holds changed in the harness (a draft that gives its rider a call before its release, a rider that is told another's parcel, a dispatched run that stays unnamed).
  it('expects nothing before the release and for another rider, the call with its run unnamed after the release, and the run named once it is dispatched', () => {
    expect(expectedRiderReading('DRAFT_NOT_RELEASED', true)).toEqual(NOTHING);
    expect(expectedRiderReading('DRAFT_RELEASED', true)).toEqual({
      list: 'listed, run unnamed',
      filtered: 'listed, run unnamed',
      elsewhere: 'absent',
      record: 200,
      commitments: 200,
    });
    expect(expectedRiderReading('DISPATCHED', true)).toEqual({
      list: 'listed, run named',
      filtered: 'listed, run named',
      elsewhere: 'absent',
      record: 200,
      commitments: 200,
    });
    for (const stage of ['DRAFT_NOT_RELEASED', 'DRAFT_RELEASED', 'DISPATCHED'] as const) {
      expect(expectedRiderReading(stage, false), stage).toEqual(NOTHING);
    }
  });

  // Break caught: a read that differs from what the stage holds and is not found, or found without saying which read it was.
  it('finds each read that differs, naming the read and the two words, and nothing when they agree', () => {
    const held = expectedRiderReading('DRAFT_RELEASED', true);
    expect(riderReadingProblems(held, 'DRAFT_RELEASED', true)).toEqual([]);
    expect(riderReadingProblems(NOTHING, 'DRAFT_NOT_RELEASED', true)).toEqual([]);
    expect(riderReadingProblems({ ...held, filtered: 'absent' }, 'DRAFT_RELEASED', true)).toEqual([
      'the list narrowed to the run: the rider is told "absent", and it should be told "listed, run unnamed"',
    ]);
    expect(
      riderReadingProblems({ ...held, commitments: 404, record: 404 }, 'DRAFT_RELEASED', true),
    ).toEqual([
      'the record of the call: answered 404, and it should be 200',
      'the promises of the parcel: answered 404, and it should be 200',
    ]);
    expect(riderReadingProblems(held, 'DRAFT_RELEASED', false)).toEqual([
      'the list of calls: the rider is told "listed, run unnamed", and it should be told "absent"',
      'the list narrowed to the run: the rider is told "listed, run unnamed", and it should be told "absent"',
      'the record of the call: answered 200, and it should be 404',
      'the promises of the parcel: answered 200, and it should be 404',
    ]);
    expect(
      riderReadingProblems({ ...held, elsewhere: 'listed, run unnamed' }, 'DISPATCHED', true),
    ).toContain(
      'the list narrowed to a run that is not there: the rider is told "listed, run unnamed", and it should be told "absent"',
    );
  });

  // Break caught: the rider told who approved a change of day (the contract says it reads the promises, and never the officer).
  it('counts the promises that tell the rider who approved them', () => {
    expect(approversTold([{ approved_by_staff_id: null }, {}])).toBe(0);
    expect(
      approversTold([{ approved_by_staff_id: null }, { approved_by_staff_id: 'staff-1' }]),
    ).toBe(1);
    expect(approversTold([])).toBe(0);
  });
});

describe('a release that is shut on a day that is not the run’s, said once (the review of Batch 11, finding F)', () => {
  const WORDS = 'This run is for Mon 21 Dec 2026. A run is released for calls on its own day.';

  // Break caught: the head of the page and the blocker's row saying two things (one shut and one open, or two reasons), and a release that is not drawn at all when the run has a rider and no release.
  it('finds a control that can be pressed, controls that say different things, a control that says nothing and no control at all', () => {
    expect(releaseHeldProblems([{ enabled: false }], [WORDS])).toEqual([]);
    expect(releaseHeldProblems([{ enabled: false }, { enabled: false }], [WORDS, WORDS])).toEqual(
      [],
    );
    expect(releaseHeldProblems([], [])).toEqual([
      'no "Release for calls" is drawn for a run that has a rider and has not been released',
    ]);
    expect(releaseHeldProblems([{ enabled: false }, { enabled: true }], [WORDS, WORDS])).toEqual([
      '1 of the 2 "Release for calls" control(s) can be pressed on a day that is not the run’s',
    ]);
    expect(
      releaseHeldProblems(
        [{ enabled: false }, { enabled: false }],
        [WORDS, 'The rider is not ready.'],
      ),
    ).toEqual(['the controls give different words for the hold']);
    expect(releaseHeldProblems([{ enabled: false }, { enabled: false }], [WORDS])).toEqual([
      '2 "Release for calls" control(s) are drawn and 1 line(s) of words say why they are shut',
    ]);
    expect(releaseHeldProblems([{ enabled: false }], [])).toEqual([
      '1 "Release for calls" control(s) are drawn and 0 line(s) of words say why they are shut',
    ]);
  });

  // Break caught: the same words in two lines that differ only in the blanks between the words, which a person reads as one.
  it('reads words as a person does: the blanks between words are one', () => {
    expect(
      releaseHeldProblems(
        [{ enabled: false }, { enabled: false }],
        [WORDS, `  ${WORDS.replace('. A', '.\n A')} `],
      ),
    ).toEqual([]);
  });
});

describe('an ordinary parcel and a corridor parcel promised for its batch day, told apart by the pool’s own facts (E6.3a, X80 and X82)', () => {
  const item = (
    id: string,
    area: string,
    day: string,
    level: number,
    facts: string[],
  ): PoolSeen => ({
    order_id: id,
    zone: { name: 'zone', service_area: area },
    priority: { level, facts },
    card: { committed_date: day },
  });
  const ordinary = (): PoolSeen => item('o', 'ACCRA_TEMA', '2026-12-21', 7, []);
  const corridor = (): PoolSeen => item('c', 'KASOA_CORRIDOR', '2026-12-25', 5, ['batch_day']);
  const apart = {
    ordinary: { code: 'ACC-OR-AAAAAA', day: '2026-12-21', own: ordinary(), inTheOthersPool: false },
    corridor: { code: 'ACC-OR-BBBBBB', day: '2026-12-25', own: corridor(), inTheOthersPool: false },
  };

  it('finds nothing wrong where each is in the pool of its own day only, with the facts of its own kind', () => {
    expect(batchDistinctionProblems(apart)).toEqual([]);
  });

  // Break caught: a corridor parcel that the pool does not rank as a batch day's, an ordinary one that carries the corridor's fact, a batch parcel listed on the ordinary day (or the other way), a parcel missing from its own pool and a promise on another day than the pool of it.
  it('finds a parcel missing from its own pool, one listed on the other’s day, a wrong fact, a wrong rank and a wrong zone', () => {
    expect(
      batchDistinctionProblems({
        ...apart,
        corridor: { ...apart.corridor, own: undefined },
      }),
    ).toEqual(['ACC-OR-BBBBBB is not in the pool of Fri 25 Dec 2026']);
    expect(
      batchDistinctionProblems({
        ...apart,
        corridor: {
          ...apart.corridor,
          own: item('c', 'KASOA_CORRIDOR', '2026-12-28', 5, ['batch_day']),
        },
      }),
    ).toEqual(['the pool of Fri 25 Dec 2026 says ACC-OR-BBBBBB is promised for Mon 28 Dec 2026']);
    expect(
      batchDistinctionProblems({
        ...apart,
        ordinary: { ...apart.ordinary, inTheOthersPool: true },
      }),
    ).toEqual([
      'ACC-OR-AAAAAA is in the pool of Fri 25 Dec 2026, and it is promised for Mon 21 Dec 2026',
    ]);
    expect(
      batchDistinctionProblems({
        ...apart,
        corridor: { ...apart.corridor, inTheOthersPool: true },
      }),
    ).toEqual([
      'ACC-OR-BBBBBB is in the pool of Mon 21 Dec 2026, and it is promised for Fri 25 Dec 2026',
    ]);
    expect(
      batchDistinctionProblems({
        ...apart,
        corridor: { ...apart.corridor, own: item('c', 'KASOA_CORRIDOR', '2026-12-25', 7, []) },
      }),
    ).toEqual([
      'the pool does not tell ACC-OR-BBBBBB a batch day',
      'ACC-OR-BBBBBB is not ranked above ACC-OR-AAAAAA (level 7 and level 7)',
    ]);
    expect(
      batchDistinctionProblems({
        ...apart,
        ordinary: {
          ...apart.ordinary,
          own: item('o', 'ACCRA_TEMA', '2026-12-21', 5, ['batch_day']),
        },
      }),
    ).toEqual([
      'the pool tells ACC-OR-AAAAAA a batch day, and it is no corridor parcel',
      'ACC-OR-BBBBBB is not ranked above ACC-OR-AAAAAA (level 5 and level 5)',
    ]);
    expect(
      batchDistinctionProblems({
        ...apart,
        corridor: {
          ...apart.corridor,
          own: item('c', 'ACCRA_TEMA', '2026-12-25', 5, ['batch_day']),
        },
      }),
    ).toEqual([
      'ACC-OR-BBBBBB is in the service area ACCRA_TEMA, and it was made for KASOA_CORRIDOR',
    ]);
  });

  // Break caught (finding E of the review of Batch 11): a pool that gives an officer the number to dial in full; the staff pool carries the masked hint, and the number is the authorised record's and the rider's own.
  it('finds a pool card that carries a number to dial, the staff form having none', () => {
    const withNumber = {
      ...ordinary(),
      card: { committed_date: '2026-12-21', recipient_phone: '+233244102301' },
    };
    expect(
      batchDistinctionProblems({ ...apart, ordinary: { ...apart.ordinary, own: withNumber } }),
    ).toEqual([
      'the pool’s card of ACC-OR-AAAAAA carries a number to dial: a staff read carries the masked hint and no number',
    ]);
  });

  // Break caught: both parcels on one day (a Friday: the custody of a Thursday), told as two pools, so that the walk fails on the one day on which the two are the same pool.
  it('holds on the one day on which both are promised the same day: the same pool lists both', () => {
    const same = {
      ordinary: {
        code: 'ACC-OR-AAAAAA',
        day: '2026-12-25',
        own: item('o', 'ACCRA_TEMA', '2026-12-25', 7, []),
        inTheOthersPool: true,
      },
      corridor: {
        code: 'ACC-OR-BBBBBB',
        day: '2026-12-25',
        own: corridor(),
        inTheOthersPool: true,
      },
    };
    expect(batchDistinctionProblems(same)).toEqual([]);
    expect(
      batchDistinctionProblems({ ...same, ordinary: { ...same.ordinary, inTheOthersPool: false } }),
    ).toEqual(['ACC-OR-AAAAAA is not in the pool of Fri 25 Dec 2026, which lists ACC-OR-BBBBBB']);
  });
});

describe('a parcel held at the hub, as the held list tells it (X29)', () => {
  const held = {
    order_id: 'o',
    order_code: 'ACC-OR-AAAAAA',
    category: 'REFUSAL',
    issue: 'REFUSAL',
    held_since: '2026-12-21T09:00:00Z',
    age_days: 0,
    next_step: 'DECIDE_ARRANGEMENT',
    contact_owner: 'OPS',
  };

  // Break caught: a parcel that is not on the list, one held for another reason than the call that held it, one with no moment it was held from, no age and no next step (the row says why, since when and what to do).
  it('finds a parcel that is not listed, held for another cause, and one that says no moment, no age or no next step', () => {
    const wanted = { code: 'ACC-OR-AAAAAA', category: 'REFUSAL', issue: 'REFUSAL' };
    expect(heldParcelProblems(held, wanted)).toEqual([]);
    expect(heldParcelProblems(undefined, wanted)).toEqual([
      'ACC-OR-AAAAAA is not among the held parcels',
    ]);
    expect(heldParcelProblems({ ...held, category: 'CONTACT' }, wanted)).toEqual([
      'ACC-OR-AAAAAA is held as CONTACT, and the call held it as REFUSAL',
    ]);
    expect(heldParcelProblems({ ...held, issue: 'FEE_DISPUTED' }, wanted)).toEqual([
      'ACC-OR-AAAAAA is held for FEE_DISPUTED, and the call named REFUSAL',
    ]);
    expect(
      heldParcelProblems({ ...held, held_since: null, age_days: null, next_step: '' }, wanted),
    ).toEqual([
      'ACC-OR-AAAAAA says since when it is held: nothing',
      'ACC-OR-AAAAAA says its age: nothing',
      'ACC-OR-AAAAAA says no next step',
    ]);
  });
});

describe('a staff read of a run carries no number to dial (finding E of the review of Batch 11)', () => {
  // Break caught: a stop of a staff read that carries the recipient's number in its card, its original or its planning card (the masked card carries a hint and the number is the authorised record's and the rider's own).
  it('counts the stops that carry a recipient_phone wherever it is, and none that carry the hint', () => {
    expect(stopsCarryingANumber([])).toBe(0);
    expect(
      stopsCarryingANumber([
        { card: { recipient_phone_hint: '+233******301' }, original: { recipient_name: 'A' } },
        { card: { order_code: 'ACC-OR-AAAAAA' }, planning: null },
      ]),
    ).toBe(0);
    expect(
      stopsCarryingANumber([
        { card: { recipient_phone: '+233244102301' } },
        { original: { recipient_phone: '+233244102302' } },
        { planning: { recipient_phone: '+233244102303' } },
        { card: { recipient_phone_hint: '+233******304' } },
      ]),
    ).toBe(3);
  });
});
