import { describe, expect, it } from 'vitest';

import { renderExposition } from '../../metrics/exposition.js';
import type { MetricsSnapshot } from '../../metrics/metrics-snapshot.js';
import {
  DELIVERY_STATE_GAUGES_BOUND_MS,
  DeliveryStateGauges,
  deliveryCaseGauges,
  readingOf,
  type DeliveryCaseReading,
} from './delivery-state-gauges.js';

/**
 * The four state gauges of the delivery day (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h), judged without a database: **what is read, what is served, and what a failed
 * read is.** The database's own answers, the authority of the one function and an unresolved case that survives the alert window and a restart are `delivery-state-gauges.db.test.ts` and rehearsal 5.
 */
const answer = (
  state: string,
  count: number | string,
  oldest: number | string | null,
  without: number | string,
) => ({
  out_state: state,
  out_count: count,
  out_oldest_seconds: oldest,
  out_without_age: without,
});
const FOUR = [
  answer('HELD', 3, 7200, 2),
  answer('APPROVED_NOT_RECEIVED', 1, 3600, 0),
  answer('REPORT_OPEN', 0, null, 0),
  answer('NOT_RECOVERED', 2, 90_000, 0),
];
const EMPTY: MetricsSnapshot = { counters: [], observations: [] };

describe('the reading of what the database answers', () => {
  // Break caught: the four states read in the order the database happened to give them, or the numbers of a driver that gives a bigint as text taken as text.
  it('reads the four states, in the catalogue’s order, whatever the order and the type the driver gave', () => {
    const shuffled = [FOUR[3], FOUR[1], FOUR[0], FOUR[2]].map((row) => ({
      ...row,
      out_count: String(row?.out_count),
      out_oldest_seconds: row?.out_oldest_seconds === null ? null : String(row?.out_oldest_seconds),
    }));
    expect(readingOf(shuffled as never)).toEqual<DeliveryCaseReading[]>([
      { state: 'HELD', count: 3, oldestAgeSeconds: 7200, withoutAge: 2 },
      { state: 'APPROVED_NOT_RECEIVED', count: 1, oldestAgeSeconds: 3600, withoutAge: 0 },
      { state: 'REPORT_OPEN', count: 0, oldestAgeSeconds: null, withoutAge: 0 },
      { state: 'NOT_RECOVERED', count: 2, oldestAgeSeconds: 90_000, withoutAge: 0 },
    ]);
  });

  // Break caught: an answer that is not what the function gives, served as if it were a reading (a state left out is a zero nobody read; a state twice, a count that is not a count, or an age no case can have is an
  // answer nobody should believe): each is unavailable.
  it.each([
    ['a state left out', FOUR.slice(0, 3)],
    ['a state it does not count', [...FOUR.slice(0, 3), answer('PARCELS_LOST', 1, 5, 0)]],
    ['a state twice', [...FOUR, answer('HELD', 1, 5, 0)]],
    ['no rows at all', []],
    ['a negative count', [answer('HELD', -1, null, 0), ...FOUR.slice(1)]],
    ['a count that is not whole', [answer('HELD', 1.5, 10, 0), ...FOUR.slice(1)]],
    ['a count that is text that is no number', [answer('HELD', 'many', 10, 0), ...FOUR.slice(1)]],
    ['an age for a state with no case', [answer('HELD', 0, 5, 0), ...FOUR.slice(1)]],
    ['an age where every case is undated', [answer('HELD', 2, 5, 2), ...FOUR.slice(1)]],
    ['more cases without an age than cases', [answer('HELD', 1, null, 2), ...FOUR.slice(1)]],
    ['a negative age', [answer('HELD', 2, -5, 0), ...FOUR.slice(1)]],
  ])(
    'refuses an answer with %s, which is a read that is unavailable and never a reading',
    (_name, rows) => {
      expect(() => readingOf(rows as never)).toThrow();
    },
  );

  it('keeps a state with cases that cannot be dated and none that can, with no age', () => {
    const rows = [answer('HELD', 2, null, 2), ...FOUR.slice(1)];
    expect(readingOf(rows as never)[0]).toEqual({
      state: 'HELD',
      count: 2,
      oldestAgeSeconds: null,
      withoutAge: 2,
    });
  });
});

describe('the series that are served', () => {
  const served = (rows: readonly ReturnType<typeof answer>[]) =>
    deliveryCaseGauges(readingOf(rows));

  // Break caught: zero, an unknown age and an age told as one figure: the four answers kept apart (zero is a count of zero with no age; an age the table cannot give is counted apart and never folded into a number).
  it('serves the count and the cases without an age for every state, and an age only where a case can be dated', () => {
    const gauges = served(FOUR);
    const of = (name: string, state: string) =>
      gauges.find((each) => each.name === name && each.labels?.state === state)?.value;
    for (const state of ['HELD', 'APPROVED_NOT_RECEIVED', 'REPORT_OPEN', 'NOT_RECOVERED']) {
      expect(of('delivery_cases_outstanding', state), state).toBeDefined();
      expect(of('delivery_cases_without_age', state), state).toBeDefined();
    }
    expect(of('delivery_cases_outstanding', 'HELD')).toBe(3);
    expect(of('delivery_cases_without_age', 'HELD')).toBe(2);
    expect(of('delivery_cases_oldest_age_seconds', 'HELD')).toBe(7200);
    // Zero: a read that found nothing is a zero count, and there is no age to give (never an age of zero seconds).
    expect(of('delivery_cases_outstanding', 'REPORT_OPEN')).toBe(0);
    expect(of('delivery_cases_without_age', 'REPORT_OPEN')).toBe(0);
    expect(of('delivery_cases_oldest_age_seconds', 'REPORT_OPEN')).toBeUndefined();
    expect(gauges).toHaveLength(4 * 2 + 3);
  });

  // Break caught: a label that is anything but the state (a hub, an order, a run, a person), or a series the catalogue does not hold.
  it('carries no label but the state, every series is in the catalogue and renders', () => {
    const gauges = served(FOUR);
    for (const gauge of gauges) expect(Object.keys(gauge.labels ?? {})).toEqual(['state']);
    const text = renderExposition(EMPTY, gauges);
    expect(text).toContain('# TYPE delivery_cases_outstanding gauge');
    expect(text).toContain('delivery_cases_outstanding{state="NOT_RECOVERED"} 2');
    expect(text).toContain('delivery_cases_oldest_age_seconds{state="APPROVED_NOT_RECEIVED"} 3600');
    expect(text).toContain('delivery_cases_without_age{state="HELD"} 2');
    // The catalogue refuses a label of another kind (the same rule that keeps an identifier out of every series).
    expect(() =>
      renderExposition(EMPTY, [
        { name: 'delivery_cases_outstanding', labels: { state: 'HELD', hub: 'h1' }, value: 1 },
      ]),
    ).toThrow();
    expect(() =>
      renderExposition(EMPTY, [
        { name: 'delivery_cases_outstanding', labels: { state: 'ORDER_7' }, value: 1 },
      ]),
    ).toThrow();
  });
});

describe('the read', () => {
  interface Statement {
    readonly text: string;
  }
  function database(handler: (statements: Statement[]) => unknown, seen: Statement[][]) {
    const contexts: unknown[] = [];
    return {
      contexts,
      service: {
        transactionWithContext: async (
          context: unknown,
          work: (tx: {
            execute: (query: unknown) => Promise<{ rows: unknown[] }>;
          }) => Promise<unknown>,
        ) => {
          contexts.push(context);
          const statements: Statement[] = [];
          seen.push(statements);
          return work({
            execute: (query: unknown) => {
              const text = JSON.stringify(query);
              statements.push({ text });
              const rows = handler(statements) as unknown[] | Error;
              return rows instanceof Error ? Promise.reject(rows) : Promise.resolve({ rows });
            },
          });
        },
      } as never,
    };
  }
  const clock = { now: () => new Date('2026-12-22T12:00:00Z') };

  // Break caught: the read opened under another capability (a label that is no gauge's), made read-write, or left unbounded: it is the gauges' own capability, read only, and bounded by a statement timeout.
  it('asks under the gauges’ own capability, in a transaction made read only and bounded, before it asks the function', async () => {
    const seen: Statement[][] = [];
    const db = database((statements) => (statements.length === 1 ? [{}] : FOUR), seen);
    const reading = await new DeliveryStateGauges({ database: db.service, clock }).read();
    expect(reading).toHaveLength(4);
    expect(db.contexts[0]).toMatchObject({
      principalType: 'SYSTEM',
      surface: 'SYSTEM',
      taskCapability: 'delivery_state_gauges',
    });
    const [first, second] = seen[0] ?? [];
    expect(first?.text).toContain('transaction_read_only');
    expect(first?.text).toContain('statement_timeout');
    expect(first?.text).toContain(String(DELIVERY_STATE_GAUGES_BOUND_MS));
    expect(second?.text).toContain('melarc.delivery_cases_outstanding()');
  });

  // Break caught (the four answers): a failed read served as a zero, or as the last reading. It throws, so the endpoint answers `503`; nothing is kept between reads; the next read is a read.
  it('throws when the read fails, serves nothing in its place and keeps nothing for the next read', async () => {
    let healthy = true;
    const seen: Statement[][] = [];
    const db = database(
      (statements) =>
        statements.length === 1 ? [{}] : healthy ? FOUR : new Error('the connection was lost'),
      seen,
    );
    const gauges = new DeliveryStateGauges({ database: db.service, clock });
    expect((await gauges.read()).find((each) => each.state === 'HELD')?.count).toBe(3);
    healthy = false;
    await expect(gauges.read()).rejects.toThrow('the connection was lost');
    healthy = true;
    expect((await gauges.read()).find((each) => each.state === 'NOT_RECOVERED')?.count).toBe(2);
    // One transaction of its own for each read: nothing is shared.
    expect(db.contexts).toHaveLength(3);
    expect(
      new Set(db.contexts.map((context) => (context as { correlationId: string }).correlationId))
        .size,
    ).toBe(3);
  });

  it('refuses an answer that is not four states, as a read that failed', async () => {
    const seen: Statement[][] = [];
    const db = database((statements) => (statements.length === 1 ? [{}] : FOUR.slice(0, 2)), seen);
    await expect(new DeliveryStateGauges({ database: db.service, clock }).read()).rejects.toThrow();
  });
});
