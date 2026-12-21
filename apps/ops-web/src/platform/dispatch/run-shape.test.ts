import { describe, expect, it } from 'vitest';

import {
  approvalFixture,
  approvedParcel,
  blockerFixture,
  cardFixture,
  discrepancyFixture,
  editAnswerOf,
  maskedCardFixture,
  maskedOriginalFixture,
  maskedStopFixture,
  nth,
  openReportFixture,
  originalFixture,
  readinessFixture,
  readinessPage,
  receiptFixture,
  runFixture,
  SOME_HINT,
  SOME_NUMBER,
  stopFixture,
} from '../../test-support/run-fixture';
import {
  parseMotorcycleReport,
  parseRefusedChecks,
  parseRiderReadinessPage,
  parseRun,
} from './run-shape';

/**
 * What the run's page believes of an answer (`run-shape.ts`). A judge reads the fields a screen draws and **has no place for the rest**: the number of a recipient is in a staff read of a run and is on no
 * page of the run, and a field outside the contract's enumerations is an answer that is not the API's.
 */
describe('the readiness of the riders', () => {
  it('reads each rider’s verdict and the open reports with the version their clearance takes', () => {
    const page = parseRiderReadinessPage(
      readinessPage(
        [
          readinessFixture({
            ready: false,
            failures: ['not_checked_in', 'no_motorcycle'],
            status: null,
            motorcycle: null,
          }),
        ],
        [openReportFixture()],
      ),
    );
    expect(page?.items[0]).toMatchObject({
      ready: false,
      failures: ['not_checked_in', 'no_motorcycle'],
      motorcycle: null,
    });
    expect(page?.open_reports[0]).toMatchObject({ registration: 'GR-1234-20', etag: '"report-1"' });
  });

  it('refuses a page whose report has no version, whose failure is unknown or whose item is not a rider', () => {
    expect(
      parseRiderReadinessPage(
        readinessPage([readinessFixture()], [{ ...openReportFixture(), etag: undefined }]),
      ),
    ).toBeUndefined();
    expect(
      parseRiderReadinessPage(readinessPage([readinessFixture({ failures: ['too_tall'] })])),
    ).toBeUndefined();
    expect(
      parseRiderReadinessPage({ items: [{ rider_id: 'nobody' }], next_page_token: null }),
    ).toBeUndefined();
    expect(parseRiderReadinessPage('not a page')).toBeUndefined();
  });

  it('reads a motorcycle answer’s version from its header and never from its body', () => {
    const { etag: ignored, ...fields } = openReportFixture();
    expect(ignored).toBe('"report-1"');
    expect(parseMotorcycleReport(fields, '"report-2"')?.etag).toBe('"report-2"');
    expect(parseMotorcycleReport(fields, undefined)).toBeUndefined();
  });
});

describe('a run as staff read it', () => {
  it('keeps the parcels, the server’s counts and the load, and no number of a recipient anywhere', () => {
    const body = runFixture({
      state: 'DISPATCHED',
      released_for_confirmation_at: '2026-12-19T07:00:00.000Z',
      dispatched_at: '2026-12-19T08:30:00.000Z',
      approval: approvalFixture({ state: 'RECEIVED' }),
      receipt: receiptFixture(),
      blockers: [blockerFixture()],
      discrepancies: [discrepancyFixture()],
      discrepancies_open_count: 1,
      stops: [
        stopFixture('a', { differences: ['RECIPIENT_PHONE', 'DESTINATION'] }),
        stopFixture('c'),
      ],
    });
    const run = parseRun(body);
    expect(run).toMatchObject({
      parcel_count: 2,
      visit_count: 2,
      possible_collection_minor: 7000,
      rider_pickups: { stop_count: 1, declared_package_count: 3 },
      receipt: { method: 'RIDER', parcel_count: 1 },
      blockers: [{ rule: 'not_called', next_action: 'CALL_RECIPIENT' }],
      discrepancies: [{ kind: 'MISSING', state: 'OPEN' }],
    });
    expect(run?.stops[0]?.differences).toEqual(['RECIPIENT_PHONE', 'DESTINATION']);
    expect(JSON.stringify(run)).not.toContain(SOME_NUMBER);
    expect(JSON.stringify(run)).not.toContain('recipient_phone');
  });

  it('tells a figure the server did not give as none, never as zero', () => {
    const { parcel_count, visit_count, possible_collection_minor, rider_pickups, ...rest } =
      runFixture();
    expect([parcel_count, visit_count, possible_collection_minor, rider_pickups]).toBeDefined();
    const run = parseRun(rest);
    expect(run?.parcel_count).toBeNull();
    expect(run?.visit_count).toBeNull();
    expect(run?.possible_collection_minor).toBeNull();
    expect(run?.rider_pickups).toBeNull();
  });

  it('refuses an answer that is not a run of this API, whole', () => {
    expect(parseRun({ ...runFixture(), stops: 'none' })).toBeUndefined();
    expect(parseRun({ ...runFixture(), state: 'ON_THE_MOON' })).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), stops: [stopFixture('a', { state: 'FLOATING' })] }),
    ).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), blockers: [blockerFixture({ next_action: 'PANIC' })] }),
    ).toBeUndefined();
    expect(
      parseRun({ ...runFixture(), approval: approvalFixture({ parcels: [{ order_id: 'x' }] }) }),
    ).toBeUndefined();
    expect(parseRun({ ...runFixture(), recall: { id: 'x' } })).toBeUndefined();
    expect(parseRun(null)).toBeUndefined();
  });
});

/**
 * **The card and the original of a stop in either form** (contract 5.193.0). A staff read of a run may carry the full card and original (with the recipient's number) or the masked ones (the card with the number
 * as a hint, the original with no number at all), and the API will send staff the masked forms: the judge reads the members both forms have and neither of those in which they differ, so the portal takes both
 * and holds nothing of a number or of its hint. `test/dispatch-run-contract.test.ts` holds what the judge reads to both forms of the contract.
 */
describe('the card and the original of a stop, in either form', () => {
  /** What was written on the parcel, as the label differs from the card: the same words in either form of the original. */
  const LABEL = {
    recipient_name: 'Kofi Label',
    destination: { address: 'Old Road, Osu', landmark: 'By the mosque' },
  };
  /** The same two stops as the full forms give them or as the masked forms do; the first says its label differs in all three. */
  const stopsIn = (masked: boolean): Record<string, unknown>[] => [
    masked
      ? maskedStopFixture('a', {
          differences: ['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION'],
          original: maskedOriginalFixture('a', LABEL),
        })
      : stopFixture('a', {
          differences: ['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION'],
          original: originalFixture('a', LABEL),
        }),
    masked ? maskedStopFixture('c') : stopFixture('c'),
  ];

  // Break caught: a judge that asked for the number of the card, or of the original, so that the masked forms the contract allows would be refused whole and the run's page would not open the day the API sends them.
  it('reads the masked card and the masked original as it reads the full ones: the same view of every stop', () => {
    // The two answers are of the two forms: the masked card has the hint and no number, and the masked original has neither; the full ones have the number.
    const [maskedStop, fullStop] = [stopsIn(true)[0], stopsIn(false)[0]];
    expect(maskedStop).toHaveProperty('card.recipient_phone_hint', SOME_HINT);
    expect(maskedStop).not.toHaveProperty('card.recipient_phone');
    expect(maskedStop).not.toHaveProperty('original.recipient_phone');
    expect(maskedStop).not.toHaveProperty('original.recipient_phone_hint');
    expect(fullStop).toHaveProperty('card.recipient_phone', SOME_NUMBER);
    expect(fullStop).toHaveProperty('original.recipient_phone', SOME_NUMBER);

    const full = parseRun(runFixture({ stops: stopsIn(false) }));
    const masked = parseRun(runFixture({ stops: stopsIn(true) }));
    expect(full?.stops).toHaveLength(2);
    expect(masked).toEqual(full);
    const first = nth(masked?.stops ?? [], 0);
    expect(first.card).toMatchObject({
      order_code: 'TM-257',
      recipient_name: 'Recipient TM-257',
      address: '11 Palm Road, Osu',
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: 'SMALL',
    });
    expect(first.original).toEqual({
      recipient_name: 'Kofi Label',
      address: 'Old Road, Osu',
      landmark: 'By the mosque',
    });
    expect(first.differences).toEqual(['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION']);
  });

  // Break caught: the hint (or the number) kept in a view, which a page could then draw: a run's page would put a masked number on a screen, in a test's snapshot or in a log.
  it('keeps nothing of the number or of its hint in what it reads, from either form', () => {
    for (const masked of [false, true]) {
      const run = parseRun(runFixture({ stops: stopsIn(masked) }));
      expect(run, `masked: ${String(masked)}`).toBeDefined();
      const text = JSON.stringify(run);
      expect(text).toContain('TM-257');
      expect(text).not.toMatch(/recipient_phone|phone_hint/);
      expect(text).not.toContain(SOME_HINT);
      expect(text).not.toContain(SOME_NUMBER.slice(-7));
    }
  });

  // Break caught: a judge that took the form of the first stop for the form of the run, or that refused one form among the other (a draft's stop carries a card the rider's own way, a staff read may mix them while the API changes over).
  it('reads a run whose stops are of both forms, and a stop whose card is masked and whose original is not', () => {
    const run = parseRun(
      runFixture({
        stops: [
          stopFixture('a'),
          maskedStopFixture('c'),
          stopFixture('e', { card: maskedCardFixture('e') }),
          stopFixture('f', { original: maskedOriginalFixture('f') }),
        ],
      }),
    );
    expect(run?.stops.map((stop) => stop.card?.order_code)).toEqual([
      'TM-257',
      'TM-261',
      'TM-263',
      'TM-270',
    ]);
    expect(run?.stops.every((stop) => stop.original !== null)).toBe(true);
  });

  // Break caught: a judge made so lenient for the masked forms that it takes what is not the API's (a payer the contract does not have, another parcel's card, a label with no place).
  it('still refuses a stop that is not the API’s, in the masked forms', () => {
    const refused = (stop: Record<string, unknown>) => parseRun({ ...runFixture(), stops: [stop] });
    expect(
      refused(stopFixture('a', { card: maskedCardFixture('a', { payer: 'NOBODY' }) })),
    ).toBeUndefined();
    expect(refused(stopFixture('a', { card: maskedCardFixture('b') }))).toBeUndefined();
    expect(
      refused(
        maskedStopFixture('a', {
          original: maskedOriginalFixture('a', { destination: 'nowhere' }),
        }),
      ),
    ).toBeUndefined();
    expect(
      refused(
        maskedStopFixture('a', { original: maskedOriginalFixture('a', { recipient_name: 7 }) }),
      ),
    ).toBeUndefined();
  });
});

describe('the checks a refused approval lists', () => {
  it('reads every check with its parcel, its rule and the carry its facts meet, and skips what is not one', () => {
    const checks = parseRefusedChecks({
      code: 'DISPATCH_NOT_CLEARED',
      details: {
        violations: [
          {
            in: 'path',
            pointer: '/id',
            rule: 'unreached',
            code: 'DISPATCH_NOT_CLEARED',
            stop_id: '00000000-0000-4000-8000-000000000101',
            order_id: '00000000-0000-4000-8000-000000000201',
            carry_paths: ['NOBODY_REACHED'],
          },
          { in: 'body', pointer: '/kept/0', rule: 'kept_not_eligible', code: 'VALIDATION_FAILED' },
          { in: 'path', pointer: '/id', rule: 'has spaces', code: 'DISPATCH_NOT_CLEARED' },
          'not an entry',
        ],
      },
    });
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({ rule: 'unreached', carry_paths: ['NOBODY_REACHED'] });
    expect(checks[1]).toMatchObject({
      rule: 'kept_not_eligible',
      pointer: '/kept/0',
      stop_id: null,
    });
  });

  it('reads none from an answer that lists none', () => {
    expect(
      parseRefusedChecks({ code: 'STATE_CONFLICT', details: { rule: 'facts_changed' } }),
    ).toEqual([]);
    expect(parseRefusedChecks(undefined)).toEqual([]);
  });
});

/**
 * **What blocks an approval is known only when the answer says it** (B9-03). The run's own read, and the answers of an approval and a withdrawal, carry `blockers` and `review_token`; the answer of
 * every other act (a release, an assignment, an addition, a removal, a move, a cancellation, a reopening, an order, a resolved report, a recall) is the run without them. A missing key is **unknown**
 * and never "nothing blocks": the judge keeps the three apart, so that no screen can read an absence as an empty list.
 */
describe('what blocks an approval: unknown, none or told', () => {
  // Break caught: a reply that did not carry the review read as an empty list, so that a page drew "nothing is in the way" about a run it had not been told anything of.
  it('reads a reply with no blockers as unknown, with no token, and not as none', () => {
    const run = parseRun(editAnswerOf(runFixture({ blockers: [blockerFixture()] })));
    expect(run).toBeDefined();
    expect(run?.blockers).toBeNull();
    expect(run?.review_token).toBeNull();
  });

  // Break caught: the other way, an empty list the server did tell read as unknown, which would keep a clear run from ever being approved.
  it('reads a list that is there and empty as none: the server said nothing blocks', () => {
    const run = parseRun(runFixture({ blockers: [], review_token: 'token-9' }));
    expect(run?.blockers).toEqual([]);
    expect(run?.review_token).toBe('token-9');
  });

  // Break caught: a list that is told dropped, or reordered, on its way into the page.
  it('reads the blockers that are there, in the order the server gave them', () => {
    const run = parseRun(
      runFixture({
        blockers: [blockerFixture({ rule: 'unreached' }), blockerFixture({ rule: 'held_for_ops' })],
      }),
    );
    expect(run?.blockers?.map((blocker) => blocker.rule)).toEqual(['unreached', 'held_for_ops']);
  });

  // Break caught: a null (which the contract has no place for) read as a list of nothing.
  it('reads a blockers value that is null as unknown, and refuses one that is not a list', () => {
    expect(parseRun({ ...runFixture(), blockers: null })?.blockers).toBeNull();
    expect(parseRun({ ...runFixture(), blockers: 'none' })).toBeUndefined();
    expect(parseRun({ ...runFixture(), blockers: { length: 0 } })).toBeUndefined();
  });
});

/**
 * **A number typed into the free text of a parcel is masked in the judge** (B9-07): the staff read of a run carries the words a person wrote on a parcel (a name, an address, a landmark, a note), and the
 * rule that masks a number in them is the API's own (`mask-numbers.ts`). Applied here, every display of the run (the list, the page, each dialog, the label of a control) is covered at once.
 */
describe('a number typed into the words of a parcel', () => {
  const SLASHES = 'Ama 024/412/3456';
  const SPACED = 'Opposite 024    412   3456';
  const MASKED_SLASHES = 'Ama *******456';
  const MASKED_SPACED = 'Opposite *******456';

  // Break caught: a number typed into a name, an address, a landmark or a note of a parcel's card drawn whole because only the dedicated number field was taken out of the answer.
  it('is masked in the card, the stop and the original of a parcel', () => {
    const run = parseRun(
      runFixture({
        stops: [
          stopFixture('a', {
            refined_location_note: `Gate 4, ${SPACED}`,
            card: cardFixture('a', {
              sender_name: SLASHES,
              recipient_name: SLASHES,
              destination: { address: `12 Palm Road ${SPACED}`, landmark: SPACED },
              refined_location_note: SPACED,
            }),
            original: {
              recipient_name: SLASHES,
              recipient_phone: SOME_NUMBER,
              destination: { address: SPACED, landmark: SPACED },
            },
          }),
        ],
      }),
    );
    const stop = nth(run?.stops ?? [], 0);
    expect(stop.card).toMatchObject({
      sender_name: MASKED_SLASHES,
      recipient_name: MASKED_SLASHES,
      address: '12 Palm Road Opposite *******456',
      landmark: MASKED_SPACED,
      refined_location_note: MASKED_SPACED,
    });
    expect(stop.refined_location_note).toBe('Gate 4, Opposite *******456');
    expect(stop.original).toEqual({
      recipient_name: MASKED_SLASHES,
      address: MASKED_SPACED,
      landmark: MASKED_SPACED,
    });
    expect(JSON.stringify(run)).not.toMatch(/024[\s/]+412[\s/]+3456/);
  });

  // Break caught: a mask so wide that it takes the code of an order, an ordinary address, a price or a date, or that spoils what the server computed (a comparison on the stored values).
  it('leaves a code, an ordinary address, an amount, a date and the differences as the server gave them', () => {
    const run = parseRun(
      runFixture({
        stops: [
          stopFixture('a', {
            differences: ['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION'],
            card: cardFixture('a', {
              destination: { address: '12 Oxford Street, Osu', landmark: 'Plot 4 Block 7' },
            }),
          }),
        ],
      }),
    );
    const stop = nth(run?.stops ?? [], 0);
    expect(stop.card?.order_code).toBe('TM-257');
    expect(stop.card?.address).toBe('12 Oxford Street, Osu');
    expect(stop.card?.landmark).toBe('Plot 4 Block 7');
    expect(stop.card?.amount_due_minor).toBe(3500);
    expect(stop.card?.committed_date).toBe('2026-12-19');
    expect(stop.differences).toEqual(['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION']);
  });

  // Break caught: the text of the load (the reason an officer carried a parcel for, the note that ended an approval, who recorded a receipt, a report and its closing) drawn with a number in it.
  it('is masked in the words of the approval, the receipt and the reports against the load', () => {
    const run = parseRun(
      runFixture({
        approval: approvalFixture({
          end_note: `Called ${SLASHES}`,
          parcels: [
            approvedParcel('a', { clearance: 'CARRIED', kept_reason: `Reached ${SPACED}` }),
          ],
        }),
        receipt: receiptFixture({ recorded_by_display: SLASHES }),
        discrepancies: [
          discrepancyFixture({
            note: `Told ${SPACED}`,
            resolution_note: `Closed ${SLASHES}`,
            parcel_reference: SLASHES,
          }),
        ],
      }),
    );
    expect(run?.approval?.end_note).toBe('Called Ama *******456');
    expect(run?.approval?.parcels[0]?.kept_reason).toBe('Reached Opposite *******456');
    expect(run?.receipt?.recorded_by_display).toBe(MASKED_SLASHES);
    expect(run?.discrepancies[0]).toMatchObject({
      note: 'Told Opposite *******456',
      resolution_note: 'Closed Ama *******456',
      parcel_reference: MASKED_SLASHES,
    });
    expect(JSON.stringify(run)).not.toMatch(/024[\s/]+412[\s/]+3456/);
  });

  // Break caught: a text the API already masked masked again into something else (the list masks it, then the judge does).
  it('is the same when the text was masked already', () => {
    const run = parseRun(
      runFixture({
        stops: [
          stopFixture('a', {
            card: cardFixture('a', { recipient_name: MASKED_SLASHES }),
          }),
        ],
      }),
    );
    expect(nth(run?.stops ?? [], 0).card?.recipient_name).toBe(MASKED_SLASHES);
  });
});

/**
 * The boundary of the rows of a run (Batch 13, C1 of the second audit). **A run keeps its history** (a stop taken off is skipped and released, never deleted), and the judge bounds the rows of one answer at 200
 * (`MAX_STOPS`, the same bound as every page of this API's lists). The ordering of a run names at most 64 stops (`ordered_stop_ids`), so a run holds at most 64 stops to work, and it takes 137 more taken off to pass
 * the 200 rows. This is a small fixture of the boundary and not a change of it: it is changed only on a demonstrated answer of this API above 200 (none has been made by a route), never to a larger invented number.
 */
describe('the rows of a run', () => {
  const uuid = (index: number, tail: string): string =>
    `${String(index).padStart(8, '0')}-0000-4000-8000-${tail.padStart(12, '0')}`;
  const rowsOf = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...stopFixture('a'),
      id: uuid(index, 'a'),
      order_id: uuid(index, 'b'),
      visit_key: uuid(index, 'b'),
      card: { ...(stopFixture('a').card as object), order_id: uuid(index, 'b') },
      sequence: index + 1,
    }));

  it('reads 200 stops, which a run of 64 with 136 taken off has, and refuses 201', () => {
    expect(parseRun({ ...runFixture(), stops: rowsOf(200) })?.stops).toHaveLength(200);
    expect(parseRun({ ...runFixture(), stops: rowsOf(201) })).toBeUndefined();
  });
});
