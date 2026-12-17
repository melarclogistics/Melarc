import { describe, expect, it } from 'vitest';

import {
  decodePoolToken,
  departsFromPriority,
  encodePoolToken,
  pageOfPool,
  priorityOf,
  visitsOf,
  type RankFacts,
  type VisitSubject,
} from './ready-pool.js';

const HUB = '10000000-0000-4000-8000-000000000001';
const id = (n: number): string => `20000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

const facts = (more: Partial<RankFacts> = {}): RankFacts => ({
  change_reason_code: null,
  commitment_sequence: 1,
  off_day_premium: false,
  batch_day: false,
  ...more,
});

describe('the priority a parcel of the pool carries', () => {
  // Break caught: a level guessed where its fact does not exist, or a lower level hiding a higher one (R2 §2.6).
  it.each([
    ['nothing special', facts(), 7, []],
    [
      'postponed',
      facts({ commitment_sequence: 2, change_reason_code: 'RECIPIENT_REQUEST' }),
      6,
      ['postponed'],
    ],
    ['due on its corridor day', facts({ batch_day: true }), 5, ['batch_day']],
    [
      'paid as a premium day',
      facts({ off_day_premium: true, batch_day: true }),
      4,
      ['premium', 'batch_day'],
    ],
    [
      'owed for our delay',
      facts({ change_reason_code: 'MELARC_DELAY', commitment_sequence: 2, off_day_premium: true }),
      2,
      ['overdue_recovery', 'premium', 'postponed'],
    ],
  ] as const)('ranks a parcel that is %s', (_case, subject, level, named) => {
    expect(priorityOf(subject)).toEqual({ level, facts: named });
  });
});

describe('a visit', () => {
  const subject = (n: number, more: Partial<VisitSubject> = {}): VisitSubject => ({
    order_id: id(n),
    responsible_hub_id: HUB,
    recipient_name: 'Ama Mensah',
    recipient_phone: '+233241110001',
    zone_name: 'Osu',
    address: '12 Oxford Street',
    landmark: null,
    ...more,
  });

  // Break caught: parcels of one recipient and place listed apart because of spacing or letter case.
  it('holds the orders of one recipient at one place, whatever the spacing and the case', () => {
    const visits = visitsOf([
      subject(2),
      subject(1, { recipient_name: '  ama   MENSAH ', address: '12 oxford  street' }),
    ]);
    expect(visits.get(id(2))).toEqual({ key: id(1), size: 2 });
    expect(visits.get(id(1))).toEqual({ key: id(1), size: 2 });
  });

  // Break caught: a visit made by a telephone number alone (D-02-39), or across places, zones or hubs.
  it.each([
    ['another name', { recipient_name: 'Kofi Mensah' }],
    ['another number', { recipient_phone: '+233241110002' }],
    ['another address', { address: '14 Oxford Street' }],
    ['another landmark', { landmark: 'blue gate' }],
    ['another zone', { zone_name: 'Labone' }],
    ['another hub', { responsible_hub_id: '10000000-0000-4000-8000-000000000002' }],
  ] as const)('keeps apart an order with %s', (_case, more) => {
    const visits = visitsOf([subject(1), subject(2, more)]);
    expect(visits.get(id(2))).toEqual({ key: id(2), size: 1 });
  });
});

describe('the pages of the pool', () => {
  const row = (level: number, createdAt: string, n: number) => ({ level, createdAt, id: id(n) });
  const rows = [
    row(7, '2026-12-14 09:00:00.000000+00', 1),
    row(4, '2026-12-14 11:00:00.000000+00', 2),
    row(7, '2026-12-14 08:00:00.000000+00', 3),
    row(4, '2026-12-14 11:00:00.000000+00', 4),
  ];

  // Break caught: an order of the pool skipped or repeated between pages, or the pages ordered by age before rank.
  it('walks by rank, then age, then id, once each', () => {
    const first = pageOfPool(rows, undefined, 3);
    expect(first.items.map((r) => r.id)).toEqual([id(2), id(4), id(3)]);
    const after = decodePoolToken(first.next ?? '');
    expect(after).toBeDefined();
    const second = pageOfPool(rows, after, 3);
    expect(second.items.map((r) => r.id)).toEqual([id(1)]);
    expect(second.next).toBeNull();
  });

  it('reads back only a position it wrote', () => {
    const token = encodePoolToken({
      level: 5,
      createdAt: '2026-12-14 09:00:00.000000+00',
      id: id(1),
    });
    expect(decodePoolToken(token)).toEqual({
      level: 5,
      createdAt: '2026-12-14 09:00:00.000000+00',
      id: id(1),
    });
    for (const text of ['', 'x', '9.abc', `0.${token.slice(2)}`, token.slice(2)]) {
      expect(decodePoolToken(text), text).toBeUndefined();
    }
  });
});

describe('a departure from the priority order', () => {
  const pool = [
    { order_id: id(1), zone: 'a', level: 7 },
    { order_id: id(2), zone: 'a', level: 4 },
    { order_id: id(3), zone: 'b', level: 2 },
  ];

  // Break caught: a lower-priority parcel taken while a higher one of the same zone stays behind, with no reason asked (R2 §2.6).
  it('is a lower level taken while a higher one of the same zone is left', () => {
    expect(departsFromPriority([id(1)], pool)).toBe(true);
  });

  it('is nothing when the higher one goes too, or lies in another zone, or nothing is left', () => {
    expect(departsFromPriority([id(1), id(2)], pool)).toBe(false);
    expect(departsFromPriority([id(2)], pool)).toBe(false);
    expect(departsFromPriority([id(3), id(2)], pool)).toBe(false);
  });
});
