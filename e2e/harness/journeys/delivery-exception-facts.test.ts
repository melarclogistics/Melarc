import { describe, expect, it } from 'vitest';

import {
  addDays,
  approvedParcelProblems,
  blockerLines,
  carriesNumberOf,
  CAUSES_OF_A_MOVED_DAY,
  conditionalExpectationProblems,
  digitsOf,
  firstServedDayOnOrAfter,
  movedDayProblems,
  nextServedDay,
  noticeProblems,
  numbersIn,
  ruleOf,
  shownDay,
  typedDay,
  violationLines,
  violationsOf,
  type ApprovedParcelRead,
  type PromiseRead,
} from './delivery-exception-facts.ts';

describe('the hub’s days, and the date field', () => {
  // Break caught: a day added with the local clock or across a month's end badly, so that a revised date lands on a day that is not the one the journey means.
  it('adds days across a month and a year', () => {
    expect(addDays('2026-12-19', 2)).toBe('2026-12-21');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-19', 0)).toBe('2026-12-19');
  });

  // Break caught: a text taken for a day (a typo in the journey's own data would be a request for another day).
  it('refuses what is not a real day', () => {
    expect(() => addDays('19/12/2026', 1)).toThrow(/not a calendar day/);
    expect(() => addDays('2026-02-30', 0)).toThrow(/not a real calendar day/);
    expect(() => typedDay('2026-12')).toThrow(/not a calendar day/);
  });

  // Break caught: a revised date asked for on a Sunday, which the hub does not work (the first day after Saturday 19 December 2026 is Monday the 21st), or the same day asked for again.
  it('finds the next day the hub works, never a Sunday and never the day itself', () => {
    expect(nextServedDay('2026-12-18')).toBe('2026-12-19');
    expect(nextServedDay('2026-12-19')).toBe('2026-12-21');
    expect(nextServedDay('2026-12-20')).toBe('2026-12-21');
    expect(nextServedDay('2026-12-21')).toBe('2026-12-22');
  });

  // Break caught: a day beyond the window asked for that falls on a Sunday and is refused for that, not for the window.
  it('finds the first day on or after a day that the hub works', () => {
    expect(firstServedDayOnOrAfter('2026-12-19')).toBe('2026-12-19');
    expect(firstServedDayOnOrAfter('2026-12-20')).toBe('2026-12-21');
  });

  // Break caught: the day typed in the other order (the field reads day first and puts its own slashes in), which it would refuse or read as another day.
  it('writes a day as the field takes it and as it shows it', () => {
    expect(typedDay('2026-12-21')).toBe('21122026');
    expect(shownDay('2026-12-21')).toBe('21/12/2026');
    expect(shownDay('2027-01-02')).toBe('02/01/2027');
  });
});

describe('the promises of an order after a day was moved', () => {
  const first: PromiseRead = {
    sequence: 1,
    default_date: '2026-12-19',
    requested_date: null,
    committed_date: '2026-12-19',
    change_reason_code: null,
    requested_by_party: null,
    superseded_at: '2026-12-19T09:00:00Z',
  };
  const second: PromiseRead = {
    sequence: 2,
    default_date: '2026-12-19',
    requested_date: '2026-12-21',
    committed_date: '2026-12-21',
    change_reason_code: 'CUSTOMER_DEFERRED',
    requested_by_party: 'RECIPIENT',
    superseded_at: null,
  };
  const wanted = { first: '2026-12-19', second: '2026-12-21' };

  // Break caught: a history that keeps the first promise and appends the recipient's, shown as a defect (the baseline: the right history finds nothing).
  it('finds nothing wrong with the history a recipient’s request leaves', () => {
    expect(movedDayProblems([first, second], wanted)).toEqual([]);
  });

  // Break caught: a move that rewrote the first promise, replaced the party by another or left no second promise, each of which a journey that read only the order's own date would not see.
  it('finds a promise rewritten, a wrong party or reason, a missing or doubled promise and a first promise still in force', () => {
    expect(movedDayProblems([first], wanted)).toEqual([expect.stringMatching(/1 promises/)]);
    expect(movedDayProblems([first, { ...second, committed_date: '2026-12-22' }], wanted)).toEqual([
      expect.stringMatching(/second promise says 2026-12-22/),
    ]);
    expect(movedDayProblems([{ ...first, committed_date: '2026-12-20' }, second], wanted)).toEqual([
      expect.stringMatching(/first promise says 2026-12-20/),
    ]);
    expect(movedDayProblems([{ ...first, superseded_at: null }, second], wanted)).toEqual([
      'the first promise was not replaced',
    ]);
    expect(movedDayProblems([first, { ...second, requested_by_party: 'MELARC' }], wanted)).toEqual([
      expect.stringMatching(/not the recipient/),
    ]);
    expect(
      movedDayProblems([first, { ...second, change_reason_code: 'MELARC_DELAY' }], wanted),
    ).toEqual([expect.stringMatching(/not the recipient's own/)]);
    expect(
      movedDayProblems([{ ...first, change_reason_code: 'CUSTOMER_DEFERRED' }, second], wanted),
    ).toEqual([expect.stringMatching(/nobody asked for it/)]);
    expect(movedDayProblems([first, { ...second, default_date: '2026-12-20' }], wanted)).toEqual([
      expect.stringMatching(/standard service day changed/),
    ]);
    expect(movedDayProblems([first, second, second], wanted)).toEqual([
      expect.stringMatching(/3 promises/),
    ]);
  });

  // Break caught (the review of Batch 11, finding G): the revised day compared only as `committed_date`, so that a day moved by an officer that the stack did not keep as the day the recipient asked for, a first promise
  // that already carried a request, and a standard day that moved with the revision all passed. The revised day is asserted apart from the standard day.
  it('holds the day asked for apart from the standard day: the first promise asked for nothing and its standard day is its promise, the second keeps the standard day and the day asked for', () => {
    expect(movedDayProblems([{ ...first, requested_date: '2026-12-19' }, second], wanted)).toEqual([
      'the first promise says a day was asked for, and nobody asked for it',
    ]);
    expect(movedDayProblems([{ ...first, default_date: '2026-12-18' }, second], wanted)).toEqual([
      'the standard day of the first promise is 2026-12-18, and the day the order was made for is 2026-12-19',
      'the standard service day changed with the move: it is the first promise’s, kept',
    ]);
    expect(movedDayProblems([first, { ...second, requested_date: null }], wanted)).toEqual([
      'the second promise keeps no day as the day asked for, and the recipient asked for 2026-12-21',
    ]);
    expect(movedDayProblems([first, { ...second, requested_date: '2026-12-22' }], wanted)).toEqual([
      'the second promise keeps 2026-12-22 as the day asked for, and the recipient asked for 2026-12-21',
    ]);
  });

  // Break caught: a cause accepted that no trigger of the revision writes, which would let a withdrawal by an officer pass for the move's own end.
  it('accepts as the end of the approval the four causes the revision’s transaction can write, and not the officer’s own', () => {
    expect([...CAUSES_OF_A_MOVED_DAY].toSorted()).toEqual([
      'CONFIRMATION_CHANGED',
      'CONTACT_CHANGED',
      'ORDER_CHANGED',
      'STOPS_CHANGED',
    ]);
    expect(CAUSES_OF_A_MOVED_DAY).not.toContain('OFFICER');
    expect(CAUSES_OF_A_MOVED_DAY).not.toContain('CALL_RECORDED');
  });
});

describe('the blockers of a run, and the approval that stands', () => {
  // Break caught: blockers compared in the order the server happened to give them, or without the carry that is on offer (a parcel offered a carry told as one that is not).
  it('compares the blockers whatever their order, with their next act and their paths', () => {
    const lines = blockerLines([
      {
        order_id: 'b',
        rule: 'unreached',
        next_action: 'CHOOSE_CARRY_OR_REMOVE',
        carry_paths: ['THIRD_PARTY_ANSWERED'],
      },
      { order_id: 'a', rule: 'unreached', next_action: 'CALL_RECIPIENT', carry_paths: [] },
    ]);
    expect(lines).toEqual([
      'a|unreached|CALL_RECIPIENT|',
      'b|unreached|CHOOSE_CARRY_OR_REMOVE|THIRD_PARTY_ANSWERED',
    ]);
  });

  // Break caught: the violations of a refusal compared without their rule (a parcel refused for another reason read as the one that was expected), without the carry that was on offer, or in the order the server gave.
  it('compares the violations of a refusal whatever their order, with their rule and their paths', () => {
    const body = {
      code: 'DISPATCH_NOT_CLEARED',
      details: {
        violations: [
          { order_id: 'b', rule: 'unreached', carry_paths: ['THIRD_PARTY_ANSWERED'] },
          { order_id: 'a', rule: 'held_for_ops' },
        ],
      },
    };
    expect(violationLines(violationsOf(body))).toEqual([
      'a|held_for_ops|',
      'b|unreached|THIRD_PARTY_ANSWERED',
    ]);
    expect(violationLines([{ rule: 'unreached' }])).toEqual(['null|unreached|']);
    expect(violationsOf({ details: {} })).toEqual([]);
    expect(violationsOf(null)).toEqual([]);
  });

  // Break caught: the rule of a refusal read from the act's own `details.rule` alone, so that a request refused by its first violation is told as having none, or the violation's read before the act's.
  it('reads the rule of a refusal from the act, else from the first violation of the request', () => {
    expect(ruleOf({ details: { rule: 'facts_changed' } })).toBe('facts_changed');
    expect(
      ruleOf({ details: { violations: [{ rule: 'kept_not_eligible' }, { rule: 'unreached' }] } }),
    ).toBe('kept_not_eligible');
    expect(ruleOf({ details: { rule: 'recall_open', violations: [{ rule: 'unreached' }] } })).toBe(
      'recall_open',
    );
    expect(ruleOf({ details: {} })).toBeUndefined();
    expect(ruleOf(null)).toBeUndefined();
  });

  const confirmed: ApprovedParcelRead = {
    order_id: 'a',
    stop_id: 'sa',
    clearance: 'RIDER_CONFIRMED',
    amount_due_minor: 3500,
    kept_reason: null,
    kept_paths: null,
    evidence_attempt_ids: ['x1'],
  };
  const carried: ApprovedParcelRead = {
    order_id: 'c',
    stop_id: 'sc',
    clearance: 'CARRIED',
    amount_due_minor: 3500,
    kept_reason: 'The office takes their parcels',
    kept_paths: ['THIRD_PARTY_ANSWERED'],
    evidence_attempt_ids: ['y1'],
  };
  const wanted = [
    { orderId: 'a', clearance: 'RIDER_CONFIRMED', amountMinor: 3500 },
    {
      orderId: 'c',
      clearance: 'CARRIED',
      amountMinor: 3500,
      keptReason: 'The office takes their parcels',
      keptPaths: ['THIRD_PARTY_ANSWERED'],
      evidence: ['y1'],
    },
  ] as const;

  // Break caught: the baseline: the approval of a confirmed parcel and a carried one, as the officer chose, found right.
  it('finds nothing wrong with an approval that is what was chosen', () => {
    expect(approvedParcelProblems([confirmed, carried], wanted)).toEqual([]);
  });

  // Break caught: a carry that no one chose (a confirmed parcel told carried), a reason the page wrote in the officer's place, a path the facts did not meet, other evidence than the path's, a wrong amount, a missing or an extra parcel.
  it('finds a clearance, a reason, a path, an evidence, an amount, a missing parcel and an extra one that are wrong', () => {
    expect(
      approvedParcelProblems([{ ...confirmed, clearance: 'CARRIED' }, carried], wanted),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/a is CARRIED, and should be RIDER_CONFIRMED/),
      ]),
    );
    expect(
      approvedParcelProblems([confirmed, { ...carried, kept_reason: 'Anyway' }], wanted),
    ).toEqual([expect.stringMatching(/the officer wrote "The office takes their parcels"/)]);
    expect(
      approvedParcelProblems([confirmed, { ...carried, kept_paths: ['NOBODY_REACHED'] }], wanted),
    ).toEqual([expect.stringMatching(/was carried on NOBODY_REACHED/)]);
    expect(
      approvedParcelProblems([confirmed, { ...carried, evidence_attempt_ids: ['z9'] }], wanted),
    ).toEqual([expect.stringMatching(/other calls than the ones that make its path/)]);
    expect(
      approvedParcelProblems([{ ...confirmed, amount_due_minor: 5000 }, carried], wanted),
    ).toEqual([expect.stringMatching(/owes 5000/)]);
    expect(
      approvedParcelProblems([{ ...confirmed, kept_reason: 'Known address' }, carried], wanted),
    ).toEqual([expect.stringMatching(/confirmed by the rider and carries a reason/)]);
    expect(approvedParcelProblems([confirmed], wanted)).toEqual([
      expect.stringMatching(/c is on the approval 0 times/),
    ]);
    expect(
      approvedParcelProblems([confirmed, carried, { ...confirmed, order_id: 'z' }], wanted),
    ).toEqual([expect.stringMatching(/z is on the approval, and was not asked for/)]);
  });

  const expectation = (order: string, minor: number, conditional: boolean, state = 'EXPECTED') => ({
    order_id: order,
    expected_minor: minor,
    conditional,
    state,
  });

  // Break caught: an expectation of a carried parcel told as firm (the receipt would hide that the recipient had not confirmed), or an amount that is not the parcel's own.
  it('finds an expectation that is not conditional where the parcel was carried, an amount that is wrong, a missing one, an extra one and a state that is not the walk’s', () => {
    const owing = [
      { orderId: 'a', amountMinor: 3500, conditional: false },
      { orderId: 'c', amountMinor: 3500, conditional: true },
    ];
    expect(
      conditionalExpectationProblems(
        [expectation('a', 3500, false), expectation('c', 3500, true)],
        owing,
        'EXPECTED',
      ),
    ).toEqual([]);
    expect(
      conditionalExpectationProblems(
        [expectation('a', 3500, false), expectation('c', 3500, false)],
        owing,
        'EXPECTED',
      ),
    ).toEqual([expect.stringMatching(/c is told not conditional, and it should be conditional/)]);
    expect(
      conditionalExpectationProblems(
        [expectation('a', 3000, false), expectation('c', 3500, true)],
        owing,
        'EXPECTED',
      ),
    ).toEqual([expect.stringMatching(/a expects 3000/)]);
    expect(
      conditionalExpectationProblems([expectation('a', 3500, false)], owing, 'EXPECTED'),
    ).toEqual([expect.stringMatching(/c has 0 expectations/)]);
    expect(
      conditionalExpectationProblems(
        [expectation('a', 3500, false), expectation('c', 3500, true), expectation('q', 1, false)],
        owing,
        'EXPECTED',
      ),
    ).toEqual([expect.stringMatching(/an expectation for q/)]);
    expect(
      conditionalExpectationProblems(
        [expectation('a', 3500, false, 'RESOLVED'), expectation('c', 3500, true, 'RESOLVED')],
        owing,
        'EXPECTED',
      ),
    ).toEqual([
      expect.stringMatching(/a is RESOLVED, and should be EXPECTED/),
      expect.stringMatching(/c is RESOLVED, and should be EXPECTED/),
    ]);
  });
});

describe('what a notice to the sender may carry', () => {
  it('takes the digits of a text and finds the runs that are numbers, however they are spaced', () => {
    expect(digitsOf('+233 24 410 2501')).toBe('233244102501');
    expect(numbersIn('Call +233 24 410 2501 or 024-410-2501 or (024) 4102501 now')).toEqual([
      '+233 24 410 2501',
      '024-410-2501',
      '024) 4102501',
    ]);
    // An order's code, a masked hint and a short figure are not numbers.
    expect(numbersIn('order ACC-OR-7KQ2MZ for Nana, +233******111, 12 parcels')).toEqual([]);
  });

  // Break caught (the review of Batch 11, finding G): a number written with slashes, with dots or with spaced dashes passed the sender's notice as it passed the morning text.
  it('finds a number written with slashes, dots, brackets or spaced dashes as well', () => {
    for (const written of ['024/000/0000', '024.000.0000', '(024)000-0000', '024 - 000 - 0000']) {
      expect(numbersIn(`Ring ${written} now`), written).toHaveLength(1);
    }
  });

  // Break caught: a recipient's number left in a text in the other form (the trunk 0 where the E.164 was looked for), which a plain substring of the E.164 would never find.
  it('finds a recipient’s own digits in any of their forms', () => {
    expect(carriesNumberOf('ring 0244102501 please', '+233244102501')).toBe(true);
    expect(carriesNumberOf('ring +233 24 410 2501', '024 410 2501')).toBe(true);
    expect(carriesNumberOf('ring 024 410 2999', '+233244102501')).toBe(false);
    expect(carriesNumberOf('order ACC-OR-7KQ2MZ', '+233244102501')).toBe(false);
  });

  const expected = {
    vendorPhone: '+99900000031',
    orderCode: 'ACC-OR-7KQ2MZ',
    recipients: ['+233244102501', '+233244102502'],
  };
  const notice = {
    destination: '+99900000031',
    text: 'Melarc has put order ACC-OR-7KQ2MZ for Nana on hold. Please open the order in your Melarc account.',
  };

  // Break caught: the baseline: the one text to the sender, naming the order and holding no number, found right.
  it('finds nothing wrong with the one text a dispute should leave', () => {
    expect(noticeProblems([notice], expected)).toEqual([]);
  });

  // Break caught: a dispute told to the recipient, told twice or not at all, a text that does not name the order, one that gives the recipient's number or a link or a code, each of which leaves the owner's rule of what a notice may say broken.
  it('finds a text to someone else, a second text, no text, an unnamed order, a number, a link and a code', () => {
    expect(noticeProblems([notice, { ...notice, destination: '+233244102501' }], expected)).toEqual(
      [expect.stringMatching(/went to someone who was not the sender/)],
    );
    expect(noticeProblems([notice, notice], expected)).toEqual([
      expect.stringMatching(/the sender got 2 texts/),
    ]);
    expect(noticeProblems([], expected)).toEqual([expect.stringMatching(/the sender got 0 texts/)]);
    expect(
      noticeProblems([{ ...notice, text: 'Melarc has put an order on hold.' }], expected),
    ).toEqual([expect.stringMatching(/does not name the order/)]);
    expect(
      noticeProblems([{ ...notice, text: `${notice.text} Ring 0244102501.` }], expected),
    ).toEqual(
      expect.arrayContaining(['a text carries a recipient’s number', 'a text carries a number']),
    );
    // A number divided by slashes is a number too (the review of Batch 11, finding G).
    expect(
      noticeProblems([{ ...notice, text: `${notice.text} Ring 024/000/0000.` }], expected),
    ).toEqual(['a text carries a number']);
    expect(
      noticeProblems(
        [{ ...notice, text: `${notice.text} See https://example.invalid/x` }],
        expected,
      ),
    ).toEqual(['a text carries a link']);
    expect(
      noticeProblems(
        [{ ...notice, text: `${notice.text} Your one-time code is ready.` }],
        expected,
      ),
    ).toEqual(['a text names a code to give']);
  });
});
