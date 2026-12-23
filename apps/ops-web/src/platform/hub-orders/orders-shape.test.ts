import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { preCountFixture } from '../../test-support/hub-intake-fixture';
import { captured, termsChangeWithShares } from '../../test-support/orders-fixture';
import { checkInFixture, parcelFixture } from '../../test-support/receiving-fixture';
import { parseIntakeListPage } from './intake-list-shape';
import {
  parseCandidates,
  parseZoneList,
  parseClosed,
  parseReopened,
  parseClosedExceptionPage,
  parseClosure,
  parseCorrection,
  parseCorrectionPage,
  parseOrder,
  parseReversal,
  parseSummary,
  parseTerms,
  parseTermsChange,
  AGREEMENT_STATES,
  parseTermsChangePage,
  parseWorklist,
  shareMove,
  shareMovesOf,
  workItemKey,
} from './orders-shape';

/**
 * What the order screens believe of an answer (`orders-shape.ts`), proved **against answers the real API sent**: the fixtures are captured from the API running on a disposable PostgreSQL database
 * (S1.40, 22 November 2026), one for each answer the screens read, so that a guard that is stricter than the API (and would refuse a real answer) or looser than the contract (and would draw a
 * wrong one) is found here and not on the floor. Each break named below is one these tests catch.
 */
const FIXTURES = resolve(import.meta.dirname, '../../../test/fixtures/orders');
const load = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(FIXTURES, `${name}.json`), 'utf8'));
const bodyOf = (name: string): unknown => (load(name) as { body: unknown }).body;
const detailsOf = (name: string): Record<string, unknown> =>
  (bodyOf(name) as { details: Record<string, unknown> }).details;

/** A deep copy that a test may change: the fixture itself is never edited. */
const copy = <T>(value: T): T => structuredClone(value);

describe('the worklist', () => {
  // Break caught: a guard that refuses the answer of a vendor with door photos, or draws the counts of a page.
  it('accepts the answer for a vendor with door photos and keeps the counts of the whole vendor', () => {
    const list = parseWorklist(load('worklist-photo'));
    expect(list).toBeDefined();
    expect(list?.receiving_mode).toBe('PHOTO_CHECK_IN');
    expect(list?.progress).toEqual({
      received: 3,
      awaiting_arrival: 0,
      needs_order: 1,
      prepared: 0,
      itemized: 2,
      payment_required: 0,
      missing: 0,
      orders: 2,
      // The captured answer is an earlier version's and does not say how many parcels wait: none is told, which is not zero.
      waiting_for_vendor: null,
    });
    expect(list?.items.map((item) => item.work_state).toSorted()).toEqual([
      'ITEMIZED',
      'ITEMIZED',
      'NEEDS_ORDER',
    ]);
  });

  it('accepts a vendor whose check-in is open: parcels not here yet, and an order made for one of them', () => {
    const list = parseWorklist(load('worklist-early'));
    expect(list?.items.map((item) => item.work_state).toSorted()).toEqual([
      'AWAITING_ARRIVAL',
      'PREPARED',
    ]);
    const prepared = list?.items.find((item) => item.work_state === 'PREPARED');
    expect(prepared?.order?.confirmed).toBe(false);
  });

  it('accepts a vendor counted without photos: rows are orders, and there is no parcel', () => {
    const list = parseWorklist(load('worklist-blind'));
    expect(list?.receiving_mode).toBe('BLIND_COUNT');
    expect(list?.items.every((item) => item.parcel === null && item.order !== null)).toBe(true);
    expect(list?.progress.needs_order).toBe(1);
  });

  it('keeps the order of an arrival that was taken back apart from the parcel, as history', () => {
    const list = parseWorklist(load('worklist-reversed'));
    expect(list?.items.some((item) => item.reversed_order !== null)).toBe(true);
  });

  // Break caught: a count the server did not give read as zero (a vendor counted blind whose count is not committed is "awaiting", never none).
  it('keeps null as null in the counts of a vendor whose count is awaited', () => {
    const awaiting = copy(load('worklist-blind')) as { progress: Record<string, unknown> };
    awaiting.progress.received = null;
    awaiting.progress.needs_order = null;
    expect(parseWorklist(awaiting)?.progress).toMatchObject({ received: null, needs_order: null });
  });

  // Break caught: a row of the other mode (a parcel in a list of orders, an order missing from a list of orders), or two rows for one parcel.
  it.each([
    [
      'a parcel row in a list of orders',
      'worklist-blind',
      (list: { items: Record<string, unknown>[] }) => {
        list.items[0] = {
          ...list.items[0],
          parcel: {
            id: '01a124d3-7400-7e71-bd8d-a560d31a60e3',
            ordinal: 1,
            origin: 'DOOR_PHOTO',
            state: 'ARRIVED',
            door_photo_evidence_id: null,
            hub_photo_evidence_id: null,
          },
        };
      },
    ],
    [
      'a row of parcels with no parcel',
      'worklist-photo',
      (list: { items: Record<string, unknown>[] }) => {
        list.items[0] = { ...list.items[0], parcel: null };
      },
    ],
    [
      'a state that says there is an order where there is none',
      'worklist-photo',
      (list: { items: Record<string, unknown>[] }) => {
        list.items[0] = { ...list.items[0], order: null };
      },
    ],
    [
      'two rows for one parcel',
      'worklist-photo',
      (list: { items: Record<string, unknown>[] }) => {
        list.items.push(structuredClone(list.items[0] ?? {}));
      },
    ],
    [
      'an unknown state',
      'worklist-photo',
      (list: { items: Record<string, unknown>[] }) => {
        list.items[0] = { ...list.items[0], work_state: 'DONE' };
      },
    ],
  ])('refuses %s', (_name, fixture, change) => {
    const broken = copy(load(fixture)) as { items: Record<string, unknown>[] };
    change(broken);
    expect(parseWorklist(broken)).toBeUndefined();
  });

  it('refuses an answer that has no counts or has a count that is not a whole number', () => {
    const noCounts = copy(load('worklist-photo')) as Record<string, unknown>;
    delete noCounts.progress;
    expect(parseWorklist(noCounts)).toBeUndefined();
    const fraction = copy(load('worklist-photo')) as { progress: Record<string, unknown> };
    fraction.progress.orders = 1.5;
    expect(parseWorklist(fraction)).toBeUndefined();
  });

  it('tells a row by its parcel, and by its order for a vendor counted without photos', () => {
    const photo = parseWorklist(load('worklist-photo'));
    const blind = parseWorklist(load('worklist-blind'));
    expect(photo?.items.map(workItemKey).every((key) => key.length === 36)).toBe(true);
    expect(blind?.items.map(workItemKey).every((key) => key.length === 36)).toBe(true);
  });
});

describe('what an order would be (the terms the officer reviews)', () => {
  // Break caught: a guard that refuses the real preview, or that drops the digest the save is given back as `reviewed_terms`.
  it('accepts the preview and keeps its digest and its figures as integers of pesewas', () => {
    const terms = parseTerms(load('preview'));
    expect(terms).toBeDefined();
    expect(terms?.terms_token).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(terms?.total.amount_minor)).toBe(true);
    expect(terms?.will_confirm).toBe('ON_CONFIRMATION');
    expect(terms?.destination.outside_service_area).toBe(false);
    expect(terms?.destination.zone_name).not.toBeNull();
    expect(terms?.current).toBeNull();
  });

  it('accepts the preview of an amendment beside the quote the order holds now', () => {
    const terms = parseTerms(load('amend-preview'));
    expect(terms?.order_id).not.toBeNull();
    expect(terms?.order_version).not.toBeNull();
    expect(terms?.current?.total.amount_minor).toBeGreaterThan(0);
    // An amendment confirms nothing, whatever the parcel's state.
    expect(terms?.will_confirm).toBe('WHEN_ARRIVAL_IS_COMMITTED');
  });

  it('accepts the terms that come back when what was reviewed is not what confirming gives', () => {
    const current = detailsOf('save-terms-changed').current_terms;
    expect(parseTerms(current)).toBeDefined();
  });

  // Break caught: a preview with no digest (a save could not be made on it), a digest that is not a SHA-256, a price that is not money, an order named without its version.
  it.each([
    ['no digest', (terms: Record<string, unknown>) => delete terms.terms_token],
    ['a digest of another length', (terms: Record<string, unknown>) => (terms.terms_token = 'abc')],
    [
      'a price that is not money',
      (terms: Record<string, unknown>) =>
        (terms.price = { total: { amount_minor: 3500.5, currency: 'GHS' }, components: [] }),
    ],
    [
      'a price in another currency',
      (terms: Record<string, unknown>) =>
        (terms.price = { total: { amount_minor: 3500, currency: 'USD' }, components: [] }),
    ],
    [
      'an order with no version',
      (terms: Record<string, unknown>) => (terms.order_id = '01a124d3-7400-7e71-bd8d-a560d31a60e3'),
    ],
    [
      'a status other than the current preview',
      (terms: Record<string, unknown>) => (terms.status = 'FROZEN'),
    ],
    [
      'a window of the day with one end',
      (terms: Record<string, unknown>) =>
        (terms.delivery = { ...(terms.delivery as object), window_start: '09:00', window_end: 5 }),
    ],
  ])('refuses %s', (_name, change) => {
    const broken = copy(load('preview')) as Record<string, unknown>;
    change(broken);
    expect(parseTerms(broken)).toBeUndefined();
  });

  // Break caught: a zone that could not be told (the officer is shown nothing to choose from).
  it('reads the zones an address matched with each other, from the refusal, and nothing else of it', () => {
    const candidates = parseCandidates(detailsOf('preview-zone-choice').candidates);
    expect(candidates?.map((zone) => zone.name).toSorted()).toEqual(['Accra Central', 'Tema']);
    expect(parseCandidates([])).toBeUndefined();
    expect(parseCandidates([{ zone_id: 'not-an-id', name: 'Tema' }])).toBeUndefined();
    expect(parseCandidates(undefined)).toBeUndefined();
  });
});

describe('the zones of a hub (Run G1, D-S7-5)', () => {
  // Break caught: the list the API gave read as something else (a zone lost, a name changed, the order of the API not kept), or a zone with more than its identifier and its name given to a screen.
  it('reads the list the API gave, in its order, with each zone’s identifier and name and nothing else', () => {
    const zones = parseZoneList(load('destination-zones'));
    expect(zones?.map((zone) => zone.name)).toEqual([
      'Accra Central',
      'Amasaman & Environs',
      'Dansoman',
      'Kasoa Corridor',
      'Lapaz/Sowutuom',
      'Madina/Adenta',
      'Tema',
    ]);
    for (const zone of zones ?? [])
      expect(Object.keys(zone).toSorted()).toEqual(['name', 'zone_id']);
  });

  it('reads a hub with no zone as an empty list, and refuses what is not the list', () => {
    expect(parseZoneList({ items: [] })).toEqual([]);
    for (const wrong of [undefined, null, 'Tema', [], {}, { items: {} }, { items: [null] }]) {
      expect(parseZoneList(wrong), JSON.stringify(wrong)).toBeUndefined();
    }
  });

  // Break caught: a zone offered twice, or by an identifier that is not one, or with no name or an empty one, or a hub that names more zones than a person can choose from.
  it('refuses a zone offered twice, one with no usable identifier or name, and an absurd number of zones', () => {
    const id = '5eed0101-0000-4000-8000-000000000001';
    expect(
      parseZoneList({
        items: [
          { zone_id: id, name: 'A' },
          { zone_id: id, name: 'B' },
        ],
      }),
    ).toBeUndefined();
    expect(parseZoneList({ items: [{ zone_id: 'x', name: 'A' }] })).toBeUndefined();
    expect(parseZoneList({ items: [{ zone_id: id, name: '' }] })).toBeUndefined();
    expect(parseZoneList({ items: [{ zone_id: id }] })).toBeUndefined();
    const many = Array.from({ length: 201 }, (_, index) => ({
      zone_id: `5eed0101-0000-4000-8000-${String(index).padStart(12, '0')}`,
      name: `Zone ${String(index)}`,
    }));
    expect(parseZoneList({ items: many })).toBeUndefined();
  });
});

describe('an order', () => {
  // Break caught: the picture of the parcel lost from the order (the page then shows no parcel), taken from the wrong member, or an identifier that is not one given to the viewer as the photo to ask for.
  it('reads the photo of the order’s parcel, null where there is none and where the API does not say, and refuses what is not an identifier', () => {
    expect(parseOrder(load('order-with-photo'))?.intake_parcel_photo_evidence_id).toBe(
      '01a124d3-7400-7813-9625-17ccd5742a66',
    );
    expect(parseOrder(load('order'))?.intake_parcel_photo_evidence_id).toBeNull();
    const none = copy(load('order-with-photo')) as Record<string, unknown>;
    none.intake_parcel_photo_evidence_id = null;
    expect(parseOrder(none)?.intake_parcel_photo_evidence_id).toBeNull();
    for (const wrong of ['not-an-id', 7, {}, '']) {
      const broken = copy(load('order-with-photo')) as Record<string, unknown>;
      broken.intake_parcel_photo_evidence_id = wrong;
      expect(parseOrder(broken), JSON.stringify(wrong)).toBeUndefined();
    }
  });

  it('accepts an order whose price is fixed, with its portions and its history', () => {
    const order = parseOrder(load('order'));
    expect(order?.price_status).toBe('FROZEN');
    expect(order?.locked_price?.amount_minor).toBe(3500);
    expect(order?.payer_allocation).toEqual({ sender_minor: 0, recipient_minor: 3500 });
    expect(order?.recipient?.name).toBe('Ama Mensah');
    expect(order?.amendments).toEqual([]);
  });

  it('accepts an order that waits for its parcel: calculated, not locked, and its quote told apart from a price', () => {
    const order = parseOrder(load('order-early'));
    expect(order?.price_status).toBe('EARLY_QUOTE');
    expect(order?.locked_price).toBeNull();
    expect(order?.calculated_total_minor).toBe(3500);
    expect(order?.intake_parcel_state).toBe('EXPECTED');
  });

  it('accepts an order whose arrival was taken back, with who and why', () => {
    const order = parseOrder(load('order-reversed'));
    expect(order?.commercial_state).toBe('REVERSED');
    expect(order?.reversal?.note).toBe('The parcel was not on the table');
    // The price is kept: a reversal erases nothing.
    expect(order?.locked_price).not.toBeNull();
  });

  // Break caught: an order that says its price is fixed and holds none, or holds one and says it is a quote (a screen would draw two prices as one).
  it('refuses an order that contradicts itself about its price', () => {
    const frozenWithNone = copy(load('order')) as Record<string, unknown>;
    frozenWithNone.locked_price = null;
    expect(parseOrder(frozenWithNone)).toBeUndefined();
    const quoteWithPrice = copy(load('order')) as Record<string, unknown>;
    quoteWithPrice.price_status = 'EARLY_QUOTE';
    expect(parseOrder(quoteWithPrice)).toBeUndefined();
  });

  it('accepts what a save and an amendment answer, as an order', () => {
    expect(parseOrder(load('order-saved'))).toBeDefined();
    expect(parseOrder(load('amend-saved'))).toBeDefined();
  });

  it('refuses an order with a code that is not an operational code, or a size that is not one', () => {
    const code = copy(load('order')) as Record<string, unknown>;
    code.code = 'not a code';
    expect(parseOrder(code)).toBeUndefined();
    const size = copy(load('order')) as Record<string, unknown>;
    size.size_class = 'HUGE';
    expect(parseOrder(size)).toBeUndefined();
  });

  it('accepts what a reversal answers and refuses one that is for no order or leaves the order unreversed', () => {
    expect(parseReversal(load('reversal'))?.parcel_state).toBe('MISSING');
    const notReversed = copy(load('reversal')) as Record<string, unknown>;
    notReversed.commercial_state = 'PRICED';
    expect(parseReversal(notReversed)).toBeUndefined();
  });
});

describe('the close', () => {
  it('accepts what closing finds for a vendor that has parity', () => {
    const closure = parseClosure(load('closure-ready'));
    expect(closure).toMatchObject({
      can_close: true,
      needs_exception: false,
      blockers: [],
      outstanding_count: 0,
    });
  });

  it('accepts what closing finds for a vendor with a parcel left without an order, with the parcel named', () => {
    const closure = parseClosure(load('closure-exception'));
    expect(closure?.needs_exception).toBe(true);
    expect(closure?.can_close).toBe(false);
    expect(closure?.outstanding_count).toBe(1);
    expect(closure?.outstanding_parcels).toHaveLength(1);
    expect(closure?.assessment_token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('accepts a closure read after the close, with the reason that was given', () => {
    const closure = parseClosure(load('closure-closed'));
    expect(closure?.closed_at).not.toBeNull();
    expect(closure?.parity_exception_note).toBe('One parcel is on the rider’s bike');
  });

  it('accepts the assessment that comes back when what closing finds is not what the senior read', () => {
    const current = detailsOf('close-assessment-changed').current_assessment;
    const closure = parseClosure(current);
    expect(closure?.ordered).toBe(3);
    expect(closure?.can_close).toBe(true);
  });

  // Break caught: a closure with no digest (the exception could not be closed against what the senior read), or a count that is negative or a blocker that is not one.
  it.each([
    ['no digest', (closure: Record<string, unknown>) => delete closure.assessment_token],
    ['a negative count', (closure: Record<string, unknown>) => (closure.ordered = -1)],
    [
      'a blocker that is not one',
      (closure: Record<string, unknown>) => (closure.blockers = ['because']),
    ],
    [
      'a parcel named twice',
      (closure: Record<string, unknown>) => {
        const parcels = closure.outstanding_parcels as unknown[];
        closure.outstanding_parcels = [...parcels, ...parcels];
      },
    ],
  ])('refuses %s', (_name, change) => {
    const broken = copy(load('closure-exception')) as Record<string, unknown>;
    change(broken);
    expect(parseClosure(broken)).toBeUndefined();
  });

  it('believes only that a closed vendor is closed', () => {
    expect(parseClosed(load('close-parity'))?.id).toBeDefined();
    expect(
      parseClosed({ id: '01a124d3-7400-7e71-bd8d-a560d31a60e3', state: 'ITEMIZING' }),
    ).toBeUndefined();
  });

  // Break caught: a closed vendor named by its code alone, or a name read from the wrong member, in the list a senior finds the work a close left behind in (Run G1, Part 2, item 9).
  it('names each closed vendor by its vendor, counted without photos or not', () => {
    const page = parseClosedExceptionPage(load('closed-exceptions-named'));
    expect(page?.items.map((item) => [item.receiving_mode, item.vendor_name])).toEqual([
      ['BLIND_COUNT', 'Fixture Sender'],
      ['PHOTO_CHECK_IN', 'Fixture Sender'],
    ]);
    // The captured list of Run F named none, and says so as no name.
    expect(parseClosedExceptionPage(load('closed-exceptions'))?.items[0]?.vendor_name).toBeNull();
    const broken = copy(load('closed-exceptions-named')) as { items: { vendor_name: unknown }[] };
    broken.items[0] = { ...broken.items[0], vendor_name: 7 };
    expect(parseClosedExceptionPage(broken)).toBeUndefined();
  });

  // Break caught (the security review of b568c3a): the list a senior finds the work a close left behind in made unreadable by one vendor's name that does not pass as a name (a number that could be dialled, too long):
  // the row is read and told by its code, and the number is never drawn.
  it.each(['024 123 4567 Shop', 'x'.repeat(500), 'Kente\nCrafts'])(
    'reads a closed vendor whose name is %j as a vendor with no name',
    (name) => {
      const page = copy(load('closed-exceptions-named')) as { items: { vendor_name: unknown }[] };
      page.items[0] = { ...page.items[0], vendor_name: name };
      const read = parseClosedExceptionPage(page);
      expect(read?.items).toHaveLength(2);
      expect(read?.items[0]?.vendor_name).toBeNull();
      expect(read?.items[1]?.vendor_name).toBe('Fixture Sender');
    },
  );

  it('accepts the closes that left work, newest first, and none that has nothing left', () => {
    const page = parseClosedExceptionPage(load('closed-exceptions'));
    expect(page?.items).toHaveLength(1);
    expect(page?.items[0]?.outstanding_count).toBe(1);
    const none = copy(load('closed-exceptions')) as { items: { outstanding_count: number }[] };
    none.items[0] = { ...none.items[0], outstanding_count: 0 };
    expect(parseClosedExceptionPage(none)).toBeUndefined();
  });
});

describe('what a reopen answers', () => {
  // Break caught: a reopen taken for done on an answer that is still a closed vendor, or on another vendor's.
  it('accepts a vendor that is being itemized again and nothing else', () => {
    const id = '01a124d3-7400-7e71-bd8d-a560d31a60e3';
    expect(parseReopened({ id, state: 'ITEMIZING' })?.id).toBe(id);
    expect(parseReopened({ id, state: 'CLOSED' })).toBeUndefined();
    expect(parseReopened({ id: 'x', state: 'ITEMIZING' })).toBeUndefined();
    expect(parseReopened(null)).toBeUndefined();
  });
});

describe('the summary of a closed vendor', () => {
  // Break caught: a price drawn for a reader who was not given one, or a price that was given and is lost.
  it('keeps a price where the server gave one and none where it did not', () => {
    const officer = parseSummary(load('summary-officer'));
    expect(officer?.orders.every((order) => order.locked_price?.amount_minor === 3500)).toBe(true);
    const reader = parseSummary(load('summary-no-price'));
    expect(reader?.orders).toHaveLength(2);
    expect(reader?.orders.every((order) => order.locked_price === null)).toBe(true);
  });

  // Break caught: the current price dropped by the parser, so that the table and the cards say the first price is what is owed (the review of 27 November 2026).
  it('keeps the price in force beside the locked price, and falls back to the locked price when the answer has none', () => {
    const repriced = copy(load('summary-officer')) as { orders: Record<string, unknown>[] };
    repriced.orders[0] = {
      ...repriced.orders[0],
      price_in_force: { amount_minor: 5000, currency: 'GHS' },
    };
    const read = parseSummary(repriced);
    expect(read?.orders[0]?.locked_price?.amount_minor).toBe(3500);
    expect(read?.orders[0]?.price_in_force?.amount_minor).toBe(5000);
    expect(parseSummary(load('summary-officer'))?.orders[0]?.price_in_force?.amount_minor).toBe(
      3500,
    );
    expect(
      parseSummary(load('summary-no-price'))?.orders.every(
        (order) => order.price_in_force === null,
      ),
    ).toBe(true);
  });

  // Break caught: the version of a corrected summary dropped (a reopen and a new close would read as the first), or a summary with no version accepted.
  it('keeps the version of the summary and refuses a summary with none, or one that is not a whole number from one', () => {
    expect(parseSummary(load('summary-officer'))?.version).toBe(1);
    const corrected = copy(load('summary-officer')) as Record<string, unknown>;
    corrected.version = 2;
    expect(parseSummary(corrected)?.version).toBe(2);
    for (const bad of [undefined, 0, 1.5, '2', null]) {
      const given = copy(load('summary-officer')) as Record<string, unknown>;
      if (bad === undefined) delete given.version;
      else given.version = bad;
      expect(parseSummary(given)).toBeUndefined();
    }
  });

  it('refuses a summary with a price that is not money, or the same order twice', () => {
    const bad = copy(load('summary-officer')) as { orders: Record<string, unknown>[] };
    bad.orders[0] = { ...bad.orders[0], locked_price: { amount_minor: 'free', currency: 'GHS' } };
    expect(parseSummary(bad)).toBeUndefined();
    const twice = copy(load('summary-officer')) as { orders: Record<string, unknown>[] };
    twice.orders.push(structuredClone(twice.orders[0] ?? {}));
    expect(parseSummary(twice)).toBeUndefined();
  });
});

describe('who pays after the price is fixed', () => {
  it('accepts a correction as it was asked for, in actual amounts, and as it was decided', () => {
    const asked = parseCorrection(load('correction'));
    expect(asked).toMatchObject({
      state: 'REQUESTED',
      proposed_commercial_state: 'PAYMENT_REQUIRED',
    });
    expect(asked?.proposed_allocation).toEqual({ sender_minor: 3500, recipient_minor: 0 });
    expect(asked?.total?.amount_minor).toBe(3500);
    const decided = parseCorrection(load('correction-decided'));
    expect(decided?.state).toBe('APPROVED');
    expect(decided?.resulting_allocation).toEqual({ sender_minor: 3500, recipient_minor: 0 });
  });

  it('accepts the queue of corrections', () => {
    expect(parseCorrectionPage(load('corrections-list'))?.items.length).toBeGreaterThan(0);
  });

  // Break caught (contract 5.209.0, the review of PR #158, finding 1): the facts a checker decides on, or what an approval rested on, dropped by the judge (a page that cannot say what is missing), or accepted where
  // they cannot be (facts of a decided correction, evidence of one that waits, an agreement told with no amount).
  it('reads the facts a correction is decided on and what its approval rested on, as the API tells them', () => {
    const needs = parseCorrection(load('correction-read-needs-agreement'));
    expect(needs?.decision_facts).toEqual({
      recipient_agreement: { state: 'MISSING' },
      vendor_consent: 'NOT_NEEDED',
    });
    const given = parseCorrection(load('correction-recorded'));
    expect(given?.decision_facts?.recipient_agreement).toMatchObject({
      state: 'GIVEN',
      amount_due_minor: 3500,
      recorded: { channel: 'PHONE_CALL' },
    });
    expect(parseCorrection(load('correction-read-needs-consent'))?.decision_facts).toEqual({
      recipient_agreement: { state: 'NOT_NEEDED' },
      vendor_consent: 'REQUIRED',
    });
    expect(parseCorrection(load('correction-decided-evidenced'))?.decision_evidence).toMatchObject({
      recipient_agreement: { source: 'RECORDED', amount_due_minor: 3500, channel: 'PHONE_CALL' },
      vendor_consent: null,
    });
    expect(parseCorrection(load('correction-decided-consented'))?.decision_evidence).toMatchObject({
      recipient_agreement: null,
      vendor_consent: { channel: 'WHATSAPP', given_by: 'Kwame, who runs the shop' },
    });
    // A correction decided before the evidence was kept has none, and is not made to look as if it had.
    expect(parseCorrection(load('correction-decided'))?.decision_evidence).toBeUndefined();
  });

  it('refuses facts that contradict the state or themselves', () => {
    const decidedWithFacts = copy(load('correction-decided')) as Record<string, unknown>;
    decidedWithFacts.decision_facts = (
      load('correction-read-needs-agreement') as Record<string, unknown>
    ).decision_facts;
    expect(parseCorrection(decidedWithFacts)).toBeUndefined();
    const waitingWithEvidence = copy(load('correction-read-needs-agreement')) as Record<
      string,
      unknown
    >;
    waitingWithEvidence.decision_evidence = (
      load('correction-decided-evidenced') as Record<string, unknown>
    ).decision_evidence;
    expect(parseCorrection(waitingWithEvidence)).toBeUndefined();
    // An agreement that stands says what was agreed; one that does not stand says nothing of it.
    const missingWithAmount = copy(load('correction-read-needs-agreement')) as {
      decision_facts: { recipient_agreement: Record<string, unknown> };
    };
    missingWithAmount.decision_facts.recipient_agreement.amount_due = {
      amount_minor: 3500,
      currency: 'GHS',
    };
    expect(parseCorrection(missingWithAmount)).toBeUndefined();
    const unknownState = copy(load('correction-read-needs-agreement')) as {
      decision_facts: { recipient_agreement: Record<string, unknown> };
    };
    unknownState.decision_facts.recipient_agreement.state = 'SPOKEN_BY_RECEIVER';
    expect(parseCorrection(unknownState)).toBeUndefined();
  });

  // Break caught: an approval that carries no result (a decision that says nothing of what it did), or a correction not yet decided that says it was.
  it('refuses a correction that contradicts its state', () => {
    const noResult = copy(load('correction-decided')) as Record<string, unknown>;
    noResult.resulting_allocation = null;
    expect(parseCorrection(noResult)).toBeUndefined();
    const early = copy(load('correction')) as Record<string, unknown>;
    early.decided_at = '2026-11-22T10:00:00.000Z';
    expect(parseCorrection(early)).toBeUndefined();
  });
});

describe('a parcel the officer is waiting on the vendor’s details for (Run G1, D-S7-12)', () => {
  const waiting = (over: Record<string, unknown> = {}) => {
    const list = copy(load('worklist-needs-order')) as {
      progress: Record<string, unknown>;
      items: { parcel: Record<string, unknown>; work_state: string; order: unknown }[];
    };
    const row = list.items.find((item) => item.work_state === 'NEEDS_ORDER');
    if (row === undefined) throw new Error('the fixture has a parcel that needs an order');
    row.parcel = { ...row.parcel, ...over };
    return { list, row };
  };

  // Break caught: a mark the page cannot read (the tab and the note would be empty), a mark with no moment, a note that is not text.
  it('reads the mark of a parcel: since when and the note, and none for a parcel that is not waiting', () => {
    const { list } = waiting({
      waiting_for_vendor: { since: '2026-11-24T10:30:00.000Z', note: 'Called the vendor' },
    });
    const page = parseWorklist(list);
    const marked = page?.items.find((item) => item.parcel?.waiting_for_vendor !== null);
    expect(marked?.parcel?.waiting_for_vendor).toEqual({
      since: '2026-11-24T10:30:00.000Z',
      note: 'Called the vendor',
    });
    // An answer that does not say it (an earlier version's, the captured ones) is a parcel that is not waiting.
    expect(
      parseWorklist(copy(load('worklist-needs-order')))?.items.every(
        (item) => item.parcel?.waiting_for_vendor === null,
      ),
    ).toBe(true);
    expect(
      parseWorklist(
        waiting({ waiting_for_vendor: { since: '2026-11-24T10:30:00.000Z', note: null } }).list,
      ),
    ).toBeDefined();
    for (const bad of [
      { since: 'yesterday', note: null },
      { note: null },
      { since: '2026-11-24T10:30:00.000Z', note: 5 },
      'waiting',
    ]) {
      expect(
        parseWorklist(waiting({ waiting_for_vendor: bad }).list),
        JSON.stringify(bad),
      ).toBeUndefined();
    }
  });

  // Break caught: a parcel that has its order drawn as one that is waited on (the mark ends when the order is made).
  it('refuses a mark on a parcel that has an order', () => {
    const { list, row } = waiting({
      waiting_for_vendor: { since: '2026-11-24T10:30:00.000Z', note: null },
    });
    row.work_state = 'ITEMIZED';
    row.order = (copy(load('worklist-photo')) as { items: { order: unknown }[] }).items[0]?.order;
    expect(parseWorklist(list)).toBeUndefined();
  });

  // Break caught: the count of the parcels that wait read as zero when the server did not say (a missing figure is never zero), or read when it is not a count.
  it('reads the count of the parcels that wait, and none when the answer did not give it', () => {
    const { list } = waiting();
    expect(parseWorklist(list)?.progress.waiting_for_vendor).toBeNull();
    list.progress.waiting_for_vendor = 2;
    expect(parseWorklist(list)?.progress.waiting_for_vendor).toBe(2);
    list.progress.waiting_for_vendor = -1;
    expect(parseWorklist(list)).toBeUndefined();
    list.progress.waiting_for_vendor = 'two';
    expect(parseWorklist(list)).toBeUndefined();
  });
});

describe('the vendors a hub has cleared for their orders', () => {
  it('accepts a vendor checked in against photos, and keeps what the list says of it', () => {
    const page = parseIntakeListPage(load('intakes-itemizing'));
    expect(page?.items.length).toBeGreaterThan(0);
    expect(page?.items[0]).toMatchObject({ mode: 'PHOTO_CHECK_IN', state: 'ITEMIZING' });
    expect(page?.items[0]?.vendor_name).not.toBeNull();
  });

  // Break caught: a vendor counted without photos, in the list of vendors, called by its code alone, so that an officer cannot tell one from another (Run G1, Part 2, item 9).
  it('names a vendor counted without photos by its vendor', () => {
    const page = parseIntakeListPage(load('intakes-ready-blind-named'));
    expect(page?.items).toHaveLength(1);
    expect(page?.items[0]).toMatchObject({ mode: 'BLIND_COUNT', vendor_name: 'Fixture Sender' });
  });

  it('accepts the vendors that are ready for their first order', () => {
    expect(
      parseIntakeListPage(load('intakes-ready'))?.items.every(
        (item) => item.state === 'READY_FOR_ITEMIZATION',
      ),
    ).toBe(true);
  });

  // Break caught (D-S7-11, 24 November 2026): the reason a senior is needed that the Product Owner withdrew (a vendor with parcels still to order is the officer's) read as one, so that a page would draw it.
  it('knows one reason a senior is needed, an arrival taken back, and refuses the withdrawn one', () => {
    const page = copy(load('intakes-itemizing')) as { items: Record<string, unknown>[] };
    page.items[0] = {
      ...page.items[0],
      state: 'RECONCILIATION_REQUIRED',
      senior_needed: 'ARRIVAL_TAKEN_BACK',
    };
    expect(parseIntakeListPage(page)?.items[0]?.senior_needed).toBe('ARRIVAL_TAKEN_BACK');
    page.items[0] = { ...page.items[0], state: 'ITEMIZING', senior_needed: 'CLOSE_EXCEPTION' };
    expect(parseIntakeListPage(page)).toBeUndefined();
  });

  // Break caught: a vendor that is not cleared for orders in a list of those that are.
  it('refuses a vendor that is not cleared for orders', () => {
    const page = copy(load('intakes-itemizing')) as { items: Record<string, unknown>[] };
    page.items[0] = { ...page.items[0], state: 'AWAITING_COUNT' };
    expect(parseIntakeListPage(page)).toBeUndefined();
  });
});

/**
 * The vendors whose check-in is open (Run G2, Part 2, item 1; D-D6): the list the officer begins early orders from. The server's `AWAITING_COUNT` filter answers a vendor checked in against its photos **and** a vendor
 * counted without them that waits for its count; only the first has a photo to make an order from, so the second is left out, and one that is anywhere else is not this list's.
 */
describe('the vendors whose check-in is open', () => {
  const NOT_HERE = [1, 2, 3].map((n) => parcelFixture(n));
  const open = (over: Record<string, unknown> = {}) =>
    checkInFixture(NOT_HERE, { state: 'AWAITING_COUNT', ...over });
  const pageOf = (...items: unknown[]) => ({ items, next_page_token: null });

  // Break caught: a vendor whose check-in is open refused with the page (the list of vendors cleared for orders refuses it), so that the officer who wants to begin early orders is told the list could not be read; or
  // the parcels it expects not kept, and the screen left to say "0 parcels" of a vendor that arrived with three.
  it('keeps how many parcels the vendor expects and how many are here, and leaves out a vendor counted without photos', () => {
    const page = parseIntakeListPage(
      pageOf(open(), preCountFixture({ id: 'b1b1b1b1-2222-4333-8444-555555555555' })),
      {
        checkingIn: true,
      },
    );
    expect(page?.items).toHaveLength(1);
    expect(page?.items[0]).toMatchObject({
      mode: 'PHOTO_CHECK_IN',
      state: 'AWAITING_COUNT',
      expected: 3,
      received: 0,
    });
  });

  // Break caught: a vendor that is past its check-in in the list of those whose check-in is open (it is not one an early order is made for).
  it('refuses a vendor whose check-in is not open', () => {
    expect(
      parseIntakeListPage(pageOf(open({ state: 'ITEMIZING' })), { checkingIn: true }),
    ).toBeUndefined();
  });

  // Break caught: the early list's leniency leaking into the list of the vendors cleared for orders, which refuses a vendor that is not cleared (above) and says nothing of what it expects.
  it('keeps no expected count for a vendor counted without photos in the ordinary list', () => {
    expect(parseIntakeListPage(load('intakes-ready-blind-named'))?.items[0]?.expected).toBeNull();
  });
});

/**
 * The history of an order (Run G2, Part 1, item 3; contract 5.121.0): each record of a change says what changed **by name and never by value**. For the correction of a confirmed order's recipient the API names the
 * parts of the recipient it corrected (`recipient.name`, `recipient.phone`, `recipient.address`), and the shape judged only words of `a-z` and `_`, so that **the whole order was refused** the day the API said one.
 */
describe('the history of an order', () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    id: '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    amended_by: '6b2c3d4e-5f60-4b7c-8d8e-0f1a2b3c4d5e',
    amended_at: '2026-11-24T09:15:00Z',
    note: 'The surname was typed wrongly at the door',
    changed: ['recipient.name'],
    kind: 'RECIPIENT_CORRECTION',
    ...over,
  });
  const withHistory = (...entries: Record<string, unknown>[]): unknown => {
    const order = copy(load('order')) as Record<string, unknown>;
    order.amendments = entries;
    return order;
  };

  // Break caught: an order refused whole because its history names a part of the recipient, or the kind of the record dropped (the page cannot word a correction apart from an amendment).
  it('accepts the correction of a recipient, which names the parts it corrected, and keeps its kind', () => {
    const order = parseOrder(
      withHistory(entry({ changed: ['recipient.address', 'recipient.name', 'recipient.phone'] })),
    );

    expect(order?.amendments).toEqual([
      expect.objectContaining({
        kind: 'RECIPIENT_CORRECTION',
        changed: ['recipient.address', 'recipient.name', 'recipient.phone'],
      }),
    ]);
  });

  it('accepts an amendment before the price froze, which names the members of the order', () => {
    const order = parseOrder(
      withHistory(entry({ kind: 'AMENDMENT', changed: ['recipient', 'size_class'] })),
    );

    expect(order?.amendments).toEqual([
      expect.objectContaining({ kind: 'AMENDMENT', changed: ['recipient', 'size_class'] }),
    ]);
  });

  // Break caught: a member of a shape no name has taken (a value, a path of three, a word with a capital or a hyphen), which could carry a person's details into a screen.
  it.each([
    'recipient.',
    '.name',
    'Recipient.name',
    'recipient.name.first',
    'recipient name',
    'recipient.na-me',
    '',
    '0244123456',
  ])('refuses a member that is not the name of one: %j', (member) => {
    expect(parseOrder(withHistory(entry({ changed: [member] })))).toBeUndefined();
  });

  // Break caught: a record of a kind the contract does not have drawn as an amendment, or one with no kind at all (the contract requires it).
  it('refuses a kind the contract does not have, and a record with none', () => {
    expect(parseOrder(withHistory(entry({ kind: 'REFUND' })))).toBeUndefined();
    const without: Record<string, unknown> = entry();
    delete without.kind;
    expect(parseOrder(withHistory(without))).toBeUndefined();
  });
});

describe('a change of where a confirmed order goes (S1.39g)', () => {
  const route = (): Record<string, unknown> =>
    structuredClone(captured('terms-change-route-requested'));
  const reprice = (): Record<string, unknown> =>
    structuredClone(captured('terms-change-reprice-requested'));

  it('reads what the API gave for a route that keeps the price and for a repricing, in the amounts the API gave', () => {
    expect(parseTermsChange(route())).toMatchObject({
      kind: 'ROUTE_ONLY',
      state: 'REQUESTED',
      price_delta_minor: 0,
      notice_required: false,
    });
    expect(parseTermsChange(reprice())).toMatchObject({
      kind: 'REPRICE',
      price_delta_minor: 4500,
      notice_required: true,
      proposed: { price: { amount_minor: 8000 } },
    });
  });

  // Break caught (B9-08): the day a change moves the order to dropped by the judge, so that a checker approves a change of day and price without seeing the day; a body that leaves the member out read as
  // one that keeps the day; a route that keeps the price said to move the day; a date that is not a date. The answers are the API's own, captured on a disposable database: null where the day stays, a date
  // where the change moves it.
  it('reads the day a change moves the order to, and null where the day does not move', () => {
    expect(parseTermsChange(route())?.new_committed_date).toBeNull();
    expect(parseTermsChange(reprice())?.new_committed_date).toBeNull();
    const moves = structuredClone(captured('terms-change-reprice-moves-day'));
    expect(parseTermsChange(moves)).toMatchObject({
      kind: 'REPRICE',
      new_committed_date: '2026-12-28',
      price_delta_minor: 4500,
    });

    const silent = structuredClone(moves);
    delete silent.new_committed_date;
    expect(parseTermsChange(silent)).toBeUndefined();
    const keepsThePrice = route();
    keepsThePrice.new_committed_date = '2026-12-28';
    expect(parseTermsChange(keepsThePrice)).toBeUndefined();
    for (const bad of ['28/12/2026', '2026-02-30', 20261228, true]) {
      const broken = structuredClone(moves);
      broken.new_committed_date = bad;
      expect(parseTermsChange(broken), String(bad)).toBeUndefined();
    }
  });

  // Break caught: an answer that contradicts itself drawn as true: a route that keeps the price with a difference, a notice that does not follow the difference, or a decision that is not one.
  it('refuses an answer that says one thing twice', () => {
    const moved = route();
    (moved.proposed as Record<string, unknown>).price_delta = {
      amount_minor: 100,
      currency: 'GHS',
    };
    expect(parseTermsChange(moved)).toBeUndefined();
    const silent = reprice();
    silent.notice_required = false;
    expect(parseTermsChange(silent)).toBeUndefined();
    const decided = route();
    decided.state = 'APPROVED';
    expect(parseTermsChange(decided)).toBeUndefined();
    const early = route();
    early.decided_at = '2026-11-27T12:00:00.000Z';
    expect(parseTermsChange(early)).toBeUndefined();
  });

  // Break caught: the notices of a change dropped or invented by the judge, a held notice with no reason or a reason on one that was not held, a value outside the contract's lists, or a list with no end.
  it('reads the notices the API gave, and refuses a list that says one thing twice or names what the contract does not', () => {
    expect(parseTermsChange(captured('terms-change-reprice-held'))?.notices).toEqual([
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
    ]);
    expect(parseTermsChange(route())?.notices).toEqual([]);
    const withNotices = (notices: unknown): unknown => ({ ...reprice(), notices });
    const notice = (over: Record<string, unknown>) => ({
      audience: 'RECIPIENT',
      channel: 'SMS',
      outcome: 'SENT',
      held_reason: null,
      ...over,
    });
    expect(parseTermsChange(withNotices([notice({})]))).toBeDefined();
    for (const bad of [
      undefined,
      'sent',
      [notice({ outcome: 'HELD' })],
      [notice({ held_reason: 'WORDING_NOT_APPROVED' })],
      [notice({ outcome: 'HELD', held_reason: 'BECAUSE' })],
      [notice({ outcome: 'ARRIVED' })],
      [notice({ audience: 'NEIGHBOUR' })],
      [notice({ channel: 'PIGEON' })],
      [notice({ channel: undefined })],
      Array.from({ length: 9 }, () => notice({})),
    ]) {
      expect(parseTermsChange(withNotices(bad))).toBeUndefined();
    }
  });

  // Break caught: the notices of a payer correction dropped or invented by its judge, or a held one with no reason.
  it('reads the notices of a payer correction as the API gave them, and refuses a correction that has none to say', () => {
    expect(parseCorrection(captured('correction-decided-held'))?.notices).toEqual([
      { audience: 'SENDER', channel: 'FEED', outcome: 'HELD', held_reason: 'WORDING_NOT_APPROVED' },
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
    ]);
    expect(parseCorrection(captured('correction-requested'))?.notices).toEqual([]);
    const without = structuredClone<Record<string, unknown>>(captured('correction-decided'));
    delete without.notices;
    expect(parseCorrection(without)).toBeUndefined();
    const reasonless = structuredClone<Record<string, unknown>>(
      captured('correction-decided-held'),
    );
    const [only] = reasonless.notices as Record<string, unknown>[];
    if (only === undefined) throw new Error('the captured correction has a notice');
    only.held_reason = null;
    expect(parseCorrection(reasonless)).toBeUndefined();
  });

  it('refuses a kind, a state, a digest, a currency and a zone that are not the contract’s', () => {
    for (const change of [
      (body: Record<string, unknown>) => (body.kind = 'REFUND'),
      (body: Record<string, unknown>) => (body.state = 'WAITING'),
      (body: Record<string, unknown>) => (body.reviewed_terms = 'not-a-digest'),
      (body: Record<string, unknown>) => delete body.reviewed_terms,
      (body: Record<string, unknown>) =>
        ((body.proposed as Record<string, unknown>).price = {
          amount_minor: 3500,
          currency: 'USD',
        }),
      (body: Record<string, unknown>) =>
        ((body.proposed as Record<string, unknown>).destination_zone_snapshot = {
          scope: 'OUTSIDE_SERVICE_AREA',
        }),
      (body: Record<string, unknown>) => (body.note = '   '),
    ]) {
      const broken = route();
      change(broken);
      expect(parseTermsChange(broken)).toBeUndefined();
    }
  });

  it('refuses a page with a change twice, and one with a change that is not one', () => {
    expect(
      parseTermsChangePage({ items: [route(), reprice()], next_page_token: null })?.items,
    ).toHaveLength(2);
    expect(
      parseTermsChangePage({ items: [route(), route()], next_page_token: null }),
    ).toBeUndefined();
    expect(parseTermsChangePage({ items: [{}], next_page_token: null })).toBeUndefined();
  });

  it('reads the terms in force of an order, and refuses a count of changes that the adjustments do not match', () => {
    const order = structuredClone(captured('order-with-terms-reprice'));
    const read = parseOrder(order);
    expect(read?.terms_in_force).toMatchObject({ changes: 1, price: { amount_minor: 8000 } });
    const wrong = structuredClone(order) as { terms_in_force: { changes: number } };
    wrong.terms_in_force.changes = 2;
    expect(parseOrder(wrong)).toBeUndefined();
  });

  // Break caught: an order sent outside every service area (a station drop, a third-party delivery), which the API says with `OUTSIDE_SERVICE_AREA` and no zone, refused whole by the portal (the review of 27 November 2026).
  it('reads the terms in force of an order that goes outside every service area, with no zone to name', () => {
    const order = structuredClone(captured('order-with-terms-route')) as {
      terms_in_force: { destination_zone_snapshot: Record<string, unknown>; changes: number };
    };
    order.terms_in_force.destination_zone_snapshot = { scope: 'OUTSIDE_SERVICE_AREA' };
    order.terms_in_force.changes = 0;
    (order.terms_in_force as unknown as { adjustments: unknown[] }).adjustments = [];
    const read = parseOrder(order);
    expect(read).toBeDefined();
    expect(read?.terms_in_force).toMatchObject({ zone_name: null, service_area: null });
  });

  // Break caught: the history of changes of one order cut off at 1,000, which the contract does not say, so that the order itself became unreadable.
  // Break caught: an order refused whole because it was moved more than a thousand times, a window longer than the server gives, a window that is not the whole history with no way to read the rest, or the way to read the rest with nothing left.
  it('reads an order whose history of changes is longer than its window, with the position of the rest, and refuses a window that says something else', () => {
    const order = () =>
      structuredClone(captured('order-with-terms-route')) as {
        terms_in_force: {
          changes: number;
          adjustments: Record<string, unknown>[];
          adjustments_next_page_token: string | null;
        };
      };
    const window = (length: number, last: number) => {
      const first = order().terms_in_force.adjustments[0] ?? {};
      return Array.from({ length }, (_, index) => ({
        ...first,
        id: `0f0f0f0f-0000-4000-8000-${String(index).padStart(12, '0')}`,
        sequence: last - length + index + 1,
      }));
    };
    const long = order();
    long.terms_in_force.adjustments = window(25, 1001);
    long.terms_in_force.changes = 1001;
    long.terms_in_force.adjustments_next_page_token = 'earlier';
    const read = parseOrder(long)?.terms_in_force;
    expect(read?.adjustments).toHaveLength(25);
    expect(read?.changes).toBe(1001);
    expect(read?.adjustments_next_page_token).toBe('earlier');
    // A window longer than twenty-five, a window with no way to the rest, and a way to the rest with nothing left are not what the API says.
    const tooLong = order();
    tooLong.terms_in_force.adjustments = window(26, 1001);
    tooLong.terms_in_force.changes = 1001;
    tooLong.terms_in_force.adjustments_next_page_token = 'earlier';
    expect(parseOrder(tooLong)).toBeUndefined();
    const stranded = order();
    stranded.terms_in_force.adjustments = window(25, 1001);
    stranded.terms_in_force.changes = 1001;
    stranded.terms_in_force.adjustments_next_page_token = null;
    expect(parseOrder(stranded)).toBeUndefined();
    const needless = order();
    needless.terms_in_force.adjustments_next_page_token = 'earlier';
    expect(parseOrder(needless)).toBeUndefined();
  });
});

/**
 * What a checker decides a change on (contract 5.202.0, Batch 14's repairs, C). The real read is `terms-change-reprice-read`, captured from the API; each other body below is that read with only its facts changed, and says so
 * (SYNTHETIC variations of one member). A body that tells the facts inconsistently is refused whole: nothing is read in its place.
 */
describe('the facts a checker decides a change on', () => {
  const RECORDER = '4f1c2e0a-7b7e-4f6a-9d0e-2a1b3c4d5e6f';
  const RECORDING = {
    channel: 'WHATSAPP',
    recorded_by: RECORDER,
    recorded_by_name: 'Ama Mensah',
    recorded_at: '2026-12-22T10:00:00.000Z',
  } as const;
  /** The agreement an officer recorded, as the API tells it (the real answer is `terms-change-reprice-recorded`; this is that member with a part changed, a SYNTHETIC variation). */
  const GIVEN_BY_AN_OFFICER = {
    state: 'GIVEN',
    agreed_by: 'RECIPIENT',
    amount_due: { amount_minor: 8000, currency: 'GHS' },
    service_date: '2026-12-22',
    recorded: RECORDING,
  } as const;
  const read = (): Record<string, unknown> =>
    structuredClone(captured('terms-change-reprice-read'));
  const withFacts = (change: Record<string, unknown>, more: Record<string, unknown>) => ({
    ...change,
    decision_facts: { ...(change.decision_facts as Record<string, unknown>), ...more },
  });

  it('reads the real read, and the reason a last day cannot be told where it cannot', () => {
    // No call is behind this change and the recipient's share rises, so the agreement is asked for and none is recorded (contract 5.208.0: a rise needs the agreement whatever the change is behind).
    expect(parseTermsChange(read())?.decision_facts).toMatchObject({
      recipient_agreement: { state: 'MISSING' },
    });
    for (const reason of ['WINDOW_UNSET', 'WINDOW_INVALID', 'NO_PROMISE']) {
      expect(
        parseTermsChange(withFacts(read(), { last_new_day: null, last_new_day_unknown: reason }))
          ?.decision_facts,
      ).toMatchObject({ last_new_day: null, last_new_day_unknown: reason });
    }
  });

  it.each([
    ['a reason beside a day', { last_new_day_unknown: 'WINDOW_UNSET' }],
    ['a reason it does not know', { last_new_day: null, last_new_day_unknown: 'THE_HUB_FORGOT' }],
    [
      'a state of the agreement it does not know',
      { recipient_agreement: { state: 'NOT_A_STATE' } },
    ],
    [
      'evidence beside a refusal of the price',
      { recipient_agreement: { state: 'PRICE_REFUSED', agreed_by: 'RECIPIENT' } },
    ],
    // The state the contract withdrew (5.208.0): a body that still tells it is not the API's.
    [
      'the withdrawn state of an agreement nobody was asked for',
      { recipient_agreement: { state: 'NOT_ASKED' } },
    ],
    [
      'a recording beside an agreement that is not given',
      {
        recipient_agreement: {
          state: 'MISSING',
          recorded: {
            channel: 'WHATSAPP',
            recorded_by: RECORDER,
            recorded_at: '2026-12-22T10:00:00.000Z',
          },
        },
      },
    ],
    [
      'a recording by a channel it does not know',
      {
        recipient_agreement: { ...GIVEN_BY_AN_OFFICER, recorded: { ...RECORDING, channel: 'SMS' } },
      },
    ],
    [
      'a recording that names no officer',
      {
        recipient_agreement: {
          ...GIVEN_BY_AN_OFFICER,
          recorded: { ...RECORDING, recorded_by: 'someone' },
        },
      },
    ],
    [
      'a recording with no time',
      {
        recipient_agreement: {
          ...GIVEN_BY_AN_OFFICER,
          recorded: { channel: 'PHONE_CALL', recorded_by: RECORDER },
        },
      },
    ],
  ])('refuses the whole change that tells %s', (_name, more) => {
    expect(parseTermsChange(withFacts(read(), more))).toBeUndefined();
  });

  // The real answer of the recording (captured from the API): the change with its facts, the agreement now standing and how it was recorded.
  it('reads the agreement an officer recorded, with how it was received, who recorded it and when, and tells a call’s agreement with none of it', () => {
    const recorded = parseTermsChange(structuredClone(captured('terms-change-reprice-recorded')));
    expect(recorded?.decision_facts?.recipient_agreement).toMatchObject({
      state: 'GIVEN',
      agreed_by: 'RECIPIENT',
      recorded: { channel: 'WHATSAPP' },
    });
    expect(recorded?.decision_facts?.recipient_agreement.recorded?.recorded_at).toMatch(/^2026-/);
    // The agreement a call carries has no recording: absent, it is never told as one.
    const fromACall = parseTermsChange(
      withFacts(read(), {
        recipient_agreement: {
          state: 'GIVEN',
          agreed_by: 'RECIPIENT',
          amount_due: { amount_minor: 8000, currency: 'GHS' },
          service_date: '2026-12-22',
        },
      }),
    );
    expect(fromACall?.decision_facts?.recipient_agreement.recorded).toBeUndefined();
    // A recorder without a name is told as unknown, never as a name made up.
    const nameless = parseTermsChange(
      withFacts(read(), {
        recipient_agreement: {
          ...GIVEN_BY_AN_OFFICER,
          recorded: {
            channel: 'PHONE_CALL',
            recorded_by: RECORDER,
            recorded_by_name: null,
            recorded_at: '2026-12-22T10:00:00.000Z',
          },
        },
      }),
    );
    expect(nameless?.decision_facts?.recipient_agreement.recorded).toMatchObject({
      channel: 'PHONE_CALL',
      recorded_by_name: null,
    });
  });

  it('reads each state of the agreement the contract names', () => {
    for (const state of AGREEMENT_STATES) {
      const evidence =
        state === 'GIVEN'
          ? {
              agreed_by: 'RECIPIENT',
              amount_due: { amount_minor: 8000, currency: 'GHS' },
              service_date: '2026-12-22',
            }
          : state === 'SPOKEN_BY_RECEIVER'
            ? { agreed_by: 'DESIGNATED_RECEIVER', service_date: '2026-12-22' }
            : {};
      expect(
        parseTermsChange(withFacts(read(), { recipient_agreement: { state, ...evidence } }))
          ?.decision_facts?.recipient_agreement.state,
      ).toBe(state);
    }
  });
});

describe('how each payer’s own share moves in a change of terms (review of Batch 11, finding D)', () => {
  const reprice = (): Record<string, unknown> => captured('terms-change-reprice-requested');
  const read = (
    previous: { sender_minor: number; recipient_minor: number },
    proposed: { sender_minor: number; recipient_minor: number },
  ) => {
    const change = parseTermsChange(termsChangeWithShares(reprice(), previous, proposed));
    if (change === undefined) throw new Error('the judge reads a change the fixture makes');
    return change;
  };

  // Break caught: a rise of the sender's own share read as the recipient's (the two portions swapped), a share that does not move said to move, or a fall said to be a rise.
  it('says, for each payer, whether the share rises, falls or stays, by comparing the two figures the API gave', () => {
    expect(
      shareMovesOf(
        read(
          { sender_minor: 3500, recipient_minor: 0 },
          { sender_minor: 8000, recipient_minor: 0 },
        ),
      ),
    ).toEqual({ sender: 'rises', recipient: 'stays' });
    // The captured answer as the API gave it: the recipient pays, and the sender pays nothing before or after.
    const asCaptured = parseTermsChange(reprice());
    if (asCaptured === undefined) throw new Error('the judge reads the captured change');
    expect(shareMovesOf(asCaptured)).toEqual({ sender: 'stays', recipient: 'rises' });
    expect(
      shareMovesOf(
        read(
          { sender_minor: 8000, recipient_minor: 0 },
          { sender_minor: 3500, recipient_minor: 0 },
        ),
      ),
    ).toEqual({ sender: 'falls', recipient: 'stays' });
    expect(
      shareMovesOf(
        read(
          { sender_minor: 1000, recipient_minor: 2500 },
          { sender_minor: 3000, recipient_minor: 5000 },
        ),
      ),
    ).toEqual({ sender: 'rises', recipient: 'rises' });
    // A share that goes down while the other goes up: each is its own.
    expect(
      shareMovesOf(
        read(
          { sender_minor: 3000, recipient_minor: 500 },
          { sender_minor: 1000, recipient_minor: 7000 },
        ),
      ),
    ).toEqual({ sender: 'falls', recipient: 'rises' });
  });

  // Break caught: a comparison of two numbers that is not strict (a share that stays said to rise), or one that reads a difference of the total for the share.
  it('compares whole pesewas strictly, and a total that moves with no share of this payer moving is no move of it', () => {
    expect(shareMove(0, 0)).toBe('stays');
    expect(shareMove(3500, 3500)).toBe('stays');
    expect(shareMove(3500, 3501)).toBe('rises');
    expect(shareMove(3501, 3500)).toBe('falls');
    const dearer = read(
      { sender_minor: 0, recipient_minor: 3500 },
      { sender_minor: 0, recipient_minor: 8000 },
    );
    expect(dearer.price_delta_minor).toBe(4500);
    expect(shareMovesOf(dearer).sender).toBe('stays');
  });

  // Break caught: the answer of a route that keeps the price drawn as one that moves a share.
  it('says every share of a route that keeps the price stays', () => {
    const route = parseTermsChange(captured('terms-change-route-requested'));
    expect(route).toBeDefined();
    if (route === undefined) return;
    expect(shareMovesOf(route)).toEqual({ sender: 'stays', recipient: 'stays' });
  });
});
