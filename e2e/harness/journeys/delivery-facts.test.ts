import { describe, expect, it } from 'vitest';

import {
  canonicalRegistration,
  committedDayProblems,
  describeDay,
  destinationsOf,
  e164Of,
  expectationProblems,
  firstServedDayOnOrAfter,
  landmarkProblems,
  landmarksAreDistinct,
  minorOf,
  morningTextProblems,
  orderOfStops,
  spokenOf,
  textsSince,
  timelineLines,
  type ExpectationRead,
  type StopRead,
} from './delivery-facts.ts';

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

  // Break caught: orders of one walk promised for different days, a Sunday or a day that has passed accepted as a day to plan (the draft would be refused for a reason the journey did not name).
  it('finds orders that are not promised for one working day that has not passed', () => {
    expect(committedDayProblems(['2026-12-21', '2026-12-21'], '2026-12-20')).toEqual([]);
    expect(committedDayProblems(['2026-12-19', '2026-12-19'], '2026-12-19')).toEqual([]);
    expect(committedDayProblems([], '2026-12-19')).toEqual(['no order was read']);
    expect(committedDayProblems(['2026-12-21', null], '2026-12-20')).toEqual([
      'an order has no committed day',
    ]);
    expect(committedDayProblems(['2026-12-21', '2026-12-22'], '2026-12-20')).toEqual([
      'the orders are promised for different days: 2026-12-21, 2026-12-22',
    ]);
    expect(committedDayProblems(['2026-12-20', '2026-12-20'], '2026-12-19')).toEqual([
      '2026-12-20 is a Sunday, and the hub does not work it',
    ]);
    expect(committedDayProblems(['2026-12-18', '2026-12-18'], '2026-12-19')).toEqual([
      '2026-12-18 has passed, and today is 2026-12-19',
    ]);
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

describe('the delivery-morning text keeps its rule (AC-SLICE-002-48, -72)', () => {
  const parcel = { code: 'ACC-OR-7KQ2MZ', amountMinor: 3500 } as const;
  // The words of `pre-delivery-sms.db.test.ts`: a draft of the owner's, so the helper judges the rule and the test keeps one sentence of it as an example.
  const good = `Melarc Logistics plans to deliver parcel ${parcel.code} today. Delivery fee due from you is GHS 35.00. Please expect a call from your rider.`;

  it('finds nothing wrong with the draft words of the database test', () => {
    expect(morningTextProblems(good, parcel)).toEqual([]);
  });

  // Break caught: a text that names another parcel, or another amount (the recipient's share of a split, the whole fee, the sender's): each is found on its own.
  it('finds a text that does not name the parcel or does not say the recipient’s own fee', () => {
    expect(morningTextProblems(good.replace(parcel.code, 'ACC-OR-OTHER1'), parcel)).toEqual([
      'it does not name the parcel',
    ]);
    expect(morningTextProblems(good.replace('GHS 35.00', 'GHS 55.00'), parcel)).toEqual([
      "it does not say the recipient's own fee, GHS 35.00",
    ]);
  });

  // Break caught: the four things the rule keeps out, each found where it stands and none missed for the others being absent.
  it('finds a link, a code to give, a payment method and a number, each by itself', () => {
    expect(morningTextProblems(`${good} Pay at https://pay.example/x`, parcel)).toContain(
      'it carries a link',
    );
    expect(morningTextProblems(`${good} Your code is the OTP we sent.`, parcel)).toContain(
      'it carries or names a code to give',
    );
    expect(morningTextProblems(`${good} Pay by MoMo.`, parcel)).toContain(
      'it names a payment method',
    );
    expect(morningTextProblems(`${good} Call 024 410 2201 if late.`, parcel)).toContain(
      'it carries a number',
    );
    expect(morningTextProblems(`${good} Call +233244102201.`, parcel)).toContain(
      'it carries a number',
    );
    // The digits of the parcel's code and of the amount are not a number.
    expect(morningTextProblems(good, { code: 'ACC-OR-123456', amountMinor: 3500 })).toEqual([
      'it does not name the parcel',
    ]);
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
