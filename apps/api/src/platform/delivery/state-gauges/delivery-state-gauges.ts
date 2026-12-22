import { sql } from 'drizzle-orm';

import type { Clock } from '../../auth/ports/clock.port.js';
import { randomUUIDv7 } from '../../auth/crypto/uuid-v7.js';
import type { DatabaseService } from '../../database/database.service.js';
import type { SecurityContext } from '../../database/transaction-context.js';
import type { GaugeReading } from '../../metrics/exposition.js';
import {
  DELIVERY_CASE_STATES,
  type DeliveryCaseState,
} from '../../metrics/delivery-signals-vocabulary.js';
import { DELIVERY_WORKER_PRINCIPAL_ID } from '../delivery-parameters.js';

/**
 * **The four state gauges of the delivery day** (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h): how many parcels are held, how many loads were approved and never
 * received, how many reports of a load are open and how many parcels are held as not recovered, and how long the oldest of each has stood. The alerts of section 3.2 read **events**, a counter is the memory of one process and
 * a restart gives it back at zero; these are **states**, which stay in the database until an act ends them, so what is read here survives the alert, the window of the counters and the restart of any process.
 *
 * **Everything it reads is one database function** (`melarc.delivery_cases_outstanding`, migration 0265), executable by the capability role `melarc_worker_cap_delivery_state_gauges` alone, which the worker's login
 * inherits: the role holds no privilege on any table, the function is read-only and answers counts and ages and nothing of a case, and the worker's private metrics endpoint reads it **at every read** (no lane, no
 * schedule, no cache), so a figure is never older than the scrape. **The four answers are kept apart** (section 4.3h): *zero* is a read that succeeded and found nothing; *unavailable* is a read that failed or answered
 * something that is not what the database gives, which makes the endpoint answer `503` (`process-metrics.ts`) and is never a zero and never the last value; *unknown* is an age the tables cannot give, counted in its own
 * series and never folded into a number; *stale* is a scrape older than the scraper's own bound, which this never carries forward (it keeps nothing). No automatic action follows a reading, and no threshold is set here.
 */

/** The longest a read of the gauges may take: a statement that runs longer is ended by the database and the read fails (unavailable), as the counts of the queue summary are bounded. */
export const DELIVERY_STATE_GAUGES_BOUND_MS = 3000;

/** What the database says of one state: the cases outstanding, the age in whole seconds of the oldest that can be dated (`null` where none can), and the cases that cannot be dated. */
export interface DeliveryCaseReading {
  readonly state: DeliveryCaseState;
  readonly count: number;
  readonly oldestAgeSeconds: number | null;
  readonly withoutAge: number;
}

export interface DeliveryStateGaugesOptions {
  /** The database the worker connects through, as `melarc_worker_runtime`: the `delivery_state_gauges` capability is opened over it. */
  readonly database: Pick<DatabaseService, 'transactionWithContext'>;
  /** The time of the correlation identifiers it makes (UUIDv7). */
  readonly clock: Pick<Clock, 'now'>;
}

interface FunctionRow {
  readonly out_state: unknown;
  readonly out_count: unknown;
  readonly out_oldest_seconds: unknown;
  readonly out_without_age: unknown;
}

/** A whole, non-negative number the database gave, or a refusal: an answer that is not what the function gives is not read as a count. */
function whole(value: unknown, what: string): number {
  const number = typeof value === 'string' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0) {
    throw new Error(`The delivery state gauges answered ${what} that is not a count`);
  }
  return number;
}

/**
 * The reading of an answer of the function, judged: **each of the four states once and no other**, a count and a number of cases without an age that are whole numbers, and an age that is a whole number or nothing, and
 * **never an age for a state with no case that can be dated** (the number of cases with an age is the count less those without). Anything else is an answer that cannot be told as a reading, and the read is unavailable.
 */
export function readingOf(rows: readonly FunctionRow[]): DeliveryCaseReading[] {
  const found = new Map<DeliveryCaseState, DeliveryCaseReading>();
  for (const row of rows) {
    const state = DELIVERY_CASE_STATES.find((each) => each === row.out_state);
    if (state === undefined || found.has(state)) {
      throw new Error('The delivery state gauges answered a state it does not count, or one twice');
    }
    const count = whole(row.out_count, 'a count');
    const withoutAge = whole(row.out_without_age, 'a number of cases without an age');
    const age = row.out_oldest_seconds === null ? null : whole(row.out_oldest_seconds, 'an age');
    // An age belongs to a case that can be dated: with none, there is no age; with all of them undated, there is none either.
    if (withoutAge > count || (age !== null && withoutAge >= count)) {
      throw new Error('The delivery state gauges answered an age that no case can have');
    }
    found.set(state, { state, count, oldestAgeSeconds: age, withoutAge });
  }
  return DELIVERY_CASE_STATES.map((state) => {
    const reading = found.get(state);
    if (reading === undefined) throw new Error('The delivery state gauges left a state out');
    return reading;
  });
}

export class DeliveryStateGauges {
  readonly #database: Pick<DatabaseService, 'transactionWithContext'>;
  readonly #clock: Pick<Clock, 'now'>;

  constructor(options: DeliveryStateGaugesOptions) {
    this.#database = options.database;
    this.#clock = options.clock;
  }

  /**
   * One read, in a transaction of its own under the gauges' own capability: **read-only** (the transaction is made read only before the function is asked, so that nothing it runs could write) and **bounded** (no
   * statement runs longer than the bound; the pool's own limit, where it is lower, stays). Nothing is cached: a read that fails throws, and the caller serves no value in its place.
   */
  async read(): Promise<DeliveryCaseReading[]> {
    const context: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: DELIVERY_WORKER_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'delivery_state_gauges',
      correlationId: randomUUIDv7(this.#clock),
    };
    const rows = await this.#database.transactionWithContext(context, async (tx) => {
      // `least` ignores a NULL: a configured `0` (`nullif`) leaves the bound itself, so a statement is never unbounded for want of a row to compute from.
      await tx.execute(
        sql`select set_config('transaction_read_only', 'on', true),
                   set_config('statement_timeout', least(nullif((select setting::int from pg_settings where name = 'statement_timeout'), 0), ${String(DELIVERY_STATE_GAUGES_BOUND_MS)}::int)::text, true)`,
      );
      const result = await tx.execute(
        sql`select out_state, out_count, out_oldest_seconds, out_without_age from melarc.delivery_cases_outstanding()`,
      );
      return result.rows as unknown as FunctionRow[];
    });
    return readingOf(rows);
  }
}

/**
 * The gauges of a reading, as the worker's metrics endpoint serves them: for each of the four states **the count and the cases without an age, always** (zero included), and **the age of the oldest case only where one can be
 * dated**, so that an absent age is told apart from an age of zero seconds. No label is anything but the state.
 */
export function deliveryCaseGauges(reading: readonly DeliveryCaseReading[]): GaugeReading[] {
  return reading.flatMap((each) => [
    { name: 'delivery_cases_outstanding', labels: { state: each.state }, value: each.count },
    { name: 'delivery_cases_without_age', labels: { state: each.state }, value: each.withoutAge },
    ...(each.oldestAgeSeconds === null
      ? []
      : [
          {
            name: 'delivery_cases_oldest_age_seconds',
            labels: { state: each.state },
            value: each.oldestAgeSeconds,
          },
        ]),
  ]);
}
