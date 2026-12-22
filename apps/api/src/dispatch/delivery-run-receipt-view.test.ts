import { describe, expect, it } from 'vitest';

import { differencesOf, type StopOriginalView } from './delivery-run-receipt-view.js';
import { recipientParcelCounts } from './delivery-run-view.js';

/**
 * What the receipt's read says beside each parcel (SLICE-002, task D2; R4 §4.2 Q1, Q2): what was written on it against what its card says, and how many
 * parcels go to one recipient. The rules are pure; the database tests prove them through the routes.
 */
const original: StopOriginalView = {
  recipient_name: 'Ama Twin',
  recipient_phone: '+233240000001',
  destination: { address: '12 Twin Lane', landmark: 'Blue gate' },
};
const same = {
  recipient_name: 'Ama Twin',
  recipient_phone: '+233240000001',
  destination: { address: '12 Twin Lane', landmark: 'Blue gate' },
} as const;

describe('differencesOf', () => {
  // Break caught: a difference reported where the parcel and the card agree, or one lost.
  it('marks nothing where the parcel and its card agree, however the place is ordered', () => {
    expect(differencesOf(original, same)).toEqual([]);
    expect(
      differencesOf(original, {
        ...same,
        destination: { landmark: 'Blue gate', address: '12 Twin Lane' },
      }),
    ).toEqual([]);
  });

  // Break caught: a change the rider must see that is not marked.
  it('marks the name, the number and the place, each by itself and in a fixed order', () => {
    expect(differencesOf(original, { ...same, recipient_name: 'Ama Twin-Mensah' })).toEqual([
      'RECIPIENT_NAME',
    ]);
    expect(differencesOf(original, { ...same, recipient_phone: '+233240000002' })).toEqual([
      'RECIPIENT_PHONE',
    ]);
    expect(
      differencesOf(original, {
        ...same,
        destination: { address: '14 Twin Lane', landmark: 'Blue gate' },
      }),
    ).toEqual(['DESTINATION']);
    expect(differencesOf(original, { ...same, destination: { address: '12 Twin Lane' } })).toEqual([
      'DESTINATION',
    ]);
    expect(
      differencesOf(original, {
        recipient_name: 'Other',
        recipient_phone: '+233240000009',
        destination: { address: 'Elsewhere' },
      }),
    ).toEqual(['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION']);
  });
});

describe('recipientParcelCounts', () => {
  // Break caught: a parcel counted beside a recipient it does not go to, a taken-off stop counted, or a parcel with no visit given a count.
  it('counts the parcels of each visit that were not taken off, and gives a stop with no visit none', () => {
    const stops = [
      { order_id: 'a', state: 'PENDING' },
      { order_id: 'b', state: 'PENDING' },
      { order_id: 'c', state: 'PENDING' },
      { order_id: 'd', state: 'SKIPPED' },
      { order_id: 'e', state: 'PENDING' },
    ];
    const visits = new Map([
      ['a', { key: 'one' }],
      ['b', { key: 'one' }],
      ['c', { key: 'two' }],
      ['d', { key: 'one' }],
    ]);
    const counts = recipientParcelCounts(stops, visits);
    expect([...counts.entries()].toSorted()).toEqual([
      ['a', 2],
      ['b', 2],
      ['c', 1],
    ]);
  });
});
