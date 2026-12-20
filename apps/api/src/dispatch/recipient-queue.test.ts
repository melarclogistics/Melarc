import { describe, expect, it } from 'vitest';

import type { DeliveryCardView } from './delivery-card.js';
import {
  countsOf,
  maskedCardOf,
  maskedOriginalOf,
  maskNumbers,
  queueViewsOf,
  type QueueFacts,
  type QueueSignals,
} from './recipient-queue.js';

const TODAY = '2026-12-17';
const quiet: QueueSignals = { senderFollowUp: false, riderCalling: false };
const facts = (over: Partial<QueueFacts> = {}): QueueFacts => ({
  confirmation_state: 'AWAITING_ATTEMPT',
  committed_date: TODAY,
  held_category: null,
  contact_owner: null,
  carry_due: false,
  review_flagged: false,
  instruction_pending: false,
  morning_state: null,
  morning_reason: null,
  run_state: null,
  run_released: null,
  rider_confirmed: false,
  ...over,
});
const views = (over: Partial<QueueFacts> = {}, signals: Partial<QueueSignals> = {}) =>
  queueViewsOf(facts(over), { ...quiet, ...signals }, TODAY);

describe('the views of the confirmation queue (R6 section 6.2)', () => {
  // Break caught: work that is waiting on somebody else shown as an officer's, or an officer's work hidden in the wait.
  it('tells what an officer can act on from what only waits', () => {
    expect(views()).toEqual(['ALL']);
    expect(views({ held_category: 'SCHEDULED' })).toEqual(['ON_HOLD', 'ALL']);
    expect(views({ held_category: 'CONTACT', contact_owner: 'RIDER' })).toEqual(['ON_HOLD', 'ALL']);
    expect(views({ held_category: 'DISPUTE', contact_owner: 'OPS' })).toEqual([
      'NEEDS_OPS',
      'ON_HOLD',
      'ALL',
    ]);
    expect(views({ carry_due: true })).toContain('NEEDS_OPS');
    // Flagged for the dispatch decision, it leaves Needs Ops; the flag decides nothing.
    expect(views({ carry_due: true, review_flagged: true })).toEqual(['ALL']);
    expect(views({ instruction_pending: true })).toContain('NEEDS_OPS');
    expect(views({}, { senderFollowUp: true })).toContain('NEEDS_OPS');
  });

  // Break caught: a failed or unsendable recipient text nobody sees, or a text that is merely waiting treated as work.
  it('asks Ops of a morning text only where Ops can act on it', () => {
    for (const [state, reason] of [
      ['FAILED', 'REJECTED'],
      ['UNCERTAIN', null],
      ['MISSED', null],
      ['SUPPRESSED', 'AMOUNT_UNRESOLVED'],
      ['BLOCKED', 'NO_NUMBER'],
    ] as const) {
      expect(views({ morning_state: state, morning_reason: reason }), state).toContain('NEEDS_OPS');
    }
    for (const [state, reason] of [
      ['QUEUED', null],
      ['ACCEPTED', null],
      ['NOT_DUE', null],
      ['DUE', null],
      ['NOT_CONFIGURED', null],
      ['SUPPRESSED', 'WORDING_NOT_APPROVED'],
      ['BLOCKED', 'HELD'],
    ] as const) {
      expect(views({ morning_state: state, morning_reason: reason }), state).toEqual(['ALL']);
    }
  });

  // Break caught: a rider's due call missed, one of a confirmed rider counted, or confirmation read as more than contact.
  it('lists the calls due on a released run and those a rider holds, and confirmation as contact alone', () => {
    const released = { run_state: 'DRAFT', run_released: true };
    expect(views(released)).toEqual(['RIDER_CALLS', 'ALL']);
    expect(views({ ...released, confirmation_state: 'CONFIRMED' })).toEqual([
      'RIDER_CALLS',
      'CONFIRMED',
      'ALL',
    ]);
    expect(views({ ...released, confirmation_state: 'CONFIRMED', rider_confirmed: true })).toEqual([
      'CONFIRMED',
      'ALL',
    ]);
    expect(views({ run_state: 'DRAFT', run_released: false })).toEqual(['ALL']);
    expect(views({ ...released, committed_date: '2026-12-18' })).toEqual(['ALL']);
    expect(views({}, { riderCalling: true })).toEqual(['RIDER_CALLS', 'ALL']);
    // Confirmed with a dispute open is in both: confirmation is contact only.
    expect(
      views({ confirmation_state: 'CONFIRMED', held_category: 'DISPUTE', contact_owner: 'OPS' }),
    ).toEqual(['NEEDS_OPS', 'ON_HOLD', 'CONFIRMED', 'ALL']);
  });

  it('counts each parcel once in each of its views, never summed', () => {
    expect(countsOf([views(), views({ carry_due: true })])).toEqual({
      needs_ops: 1,
      on_hold: 0,
      rider_calls: 0,
      confirmed: 0,
      all: 2,
    });
  });
});

describe('the numbers of a staff list', () => {
  // Break caught (A1 of the Batch 7 review): a number written with slashes, many spaces or other punctuation left whole in a list's words.
  it.each([
    ['024/123/45/67', '567'],
    ['024   123   4567', '567'],
    ['024 - 123 - 4567', '567'],
    ['(024) 123 4567', '567'],
    ['024.123_4567', '567'],
    ['024,123,4567', '567'],
    ['+233 24 123 4567', '567'],
    ['+233 (0) 24 123 4567', '567'],
    ['00233241234567', '567'],
    ['233-24-123-4567', '567'],
    ['24 123 4567', '567'],
    ['０２４１２３４５６７', '567'],
    ['024​123​4567', '567'],
    ['+44 20 7946 0958', '958'],
    // Numbers of no shape the platform knows are masked too (fail closed): a foreign one without its plus, a short one.
    ['0803 123 4567', '567'],
    ['07 12 34 56 78', '678'],
    ['1 555 123 4567', '567'],
    ['030 276 1234', '234'],
    ['1234567', '567'],
    ['24,123,4567', '567'],
    // A gap of any width: pasted columns, a tab, a no-break or an ideographic space (a run of white space reads as one).
    ['024      123      4567', '567'],
    ['024' + ' '.repeat(40) + '123' + ' '.repeat(40) + '4567', '567'],
    ['024\t \t \t \t 123 \t\t \t \t  4567', '567'],
    ['024 \u00a0\u00a0\u00a0 / \u3000\u3000 123      4567', '567'],
    ['+233' + ' '.repeat(12) + '24 123 4567', '567'],
  ])('masks %s', (written, last) => {
    const masked = maskNumbers(`Ama ${written} at the gate`);
    expect(masked.replaceAll(/\D/g, '')).toBe(last);
    expect(masked.startsWith('Ama ')).toBe(true);
    expect(masked.endsWith(' at the gate')).toBe(true);
    expect(maskNumbers(masked)).toBe(masked);
  });

  // Break caught: a date, a reference, a digital address, a house number, an amount or an approved hint destroyed by the masking.
  it.each([
    'since 2026-12-17 09:00',
    'order ACC-OR-7K3M9Q',
    'GA-543-0125, near AK-039-5028',
    'House 12, Block 3456, GHS 35.00',
    'call +233******567',
    'on 17/12/2026 or 17.12.2026',
    'open 10:00 - 17:30',
    'GHS 1,250,000.00 paid',
    'order ACC-OR-234567 2nd floor',
    'Plots 12, 14, 16, 18',
    // A gap of any width does not make a number of what is not one, and a valid address beside it stays.
    '12 Palm Road,       GA-543-0125',
    'GHS       1,250,000.00 paid',
    'Block       3456       Plot       12',
  ])('keeps %s', (words) => {
    expect(maskNumbers(words)).toBe(words);
  });

  // Break caught: a full number left in any words of a list's card.
  it('shows the recipient’s number as a hint and masks any number typed into the card’s words', () => {
    const card: DeliveryCardView = {
      order_id: '0',
      order_code: 'ACC-OR-ABC123',
      sender_name: 'Shop 024 123 4567',
      recipient_name: 'Ama Mensah',
      recipient_phone: '+233241234567',
      destination: { address: '12 Ring Road, call 0241234568', landmark: 'near +233-24-123-4569' },
      refined_location_note: 'Ask (024) 1234570 at the gate',
      zone_name: 'Accra Central',
      committed_date: TODAY,
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: 'SMALL',
      handling_flags: [],
      parcel_photo_evidence_id: null,
    };
    const masked = maskedCardOf(card);
    expect(masked).not.toHaveProperty('recipient_phone');
    expect(masked.recipient_phone_hint).toBe('+233******567');
    const words = [
      masked.recipient_name,
      masked.sender_name,
      masked.refined_location_note,
      masked.destination.address,
      masked.destination.landmark,
    ].join(' | ');
    expect(words).not.toMatch(/\d(?:[\s().-]{0,2}\d){6,}/);
    expect(maskNumbers('since 2026-12-17')).toBe('since 2026-12-17');
    expect(masked.destination.address).toContain('12 Ring Road');
    // A house number or an amount stays.
    expect(maskNumbers('House 12, Block 3456, GHS 35.00')).toBe('House 12, Block 3456, GHS 35.00');
  });

  // Break caught (Batch 12, finding E): the staff projection applied twice (a stored answer told again, or a card that is already masked) changing the card: a hint made of a hint, a word changed again, a member lost.
  it('gives the same card again when it is already the staff form, and takes the number off a full card once', () => {
    const card: DeliveryCardView = {
      order_id: '0',
      order_code: 'ACC-OR-ABC123',
      sender_name: 'Shop 024 123 4567',
      recipient_name: 'Ama Mensah (call 0241234566)',
      recipient_phone: '+233241234567',
      destination: { address: '12 Ring Road, call 0241234568', landmark: 'near +233-24-123-4569' },
      refined_location_note: null,
      zone_name: 'Accra Central',
      committed_date: TODAY,
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: 'SMALL',
      handling_flags: ['HIGH_VALUE'],
      parcel_photo_evidence_id: null,
    };
    const staff = maskedCardOf(card);
    expect(staff).toEqual({
      order_id: '0',
      order_code: 'ACC-OR-ABC123',
      sender_name: 'Shop *******567',
      recipient_name: 'Ama Mensah (call *******566)',
      recipient_phone_hint: '+233******567',
      destination: { address: '12 Ring Road, call *******568', landmark: 'near *********569' },
      refined_location_note: null,
      zone_name: 'Accra Central',
      committed_date: TODAY,
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: 'SMALL',
      handling_flags: ['HIGH_VALUE'],
      parcel_photo_evidence_id: null,
    });
    expect(maskedCardOf(staff)).toEqual(staff);
    expect(maskedCardOf(maskedCardOf(staff))).toEqual(staff);
    // The card it was made from is not changed.
    expect(card.recipient_phone).toBe('+233241234567');
    expect(card.destination.address).toBe('12 Ring Road, call 0241234568');
  });

  // Break caught (Batch 12, finding E): a number of the recipient's left in what was written on the parcel for staff, a number typed into its words left whole, or a name or place that does not come through.
  it('gives staff what was written on the parcel with no number of the recipient’s and any number in the words masked', () => {
    const original = {
      recipient_name: 'Ama Mensah (call 0241234566)',
      recipient_phone: '+233241234567',
      destination: { address: '12 Ring Road, call 0241234568', landmark: 'near +233-24-123-4569' },
    };
    const staff = maskedOriginalOf(original);
    expect(staff).toEqual({
      recipient_name: 'Ama Mensah (call *******566)',
      destination: { address: '12 Ring Road, call *******568', landmark: 'near *********569' },
    });
    expect(staff).not.toHaveProperty('recipient_phone');
    expect(maskedOriginalOf(staff)).toEqual(staff);
    expect(original.recipient_phone).toBe('+233241234567');
    expect(original.destination.address).toBe('12 Ring Road, call 0241234568');
  });
});
