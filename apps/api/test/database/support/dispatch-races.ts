import type pg from 'pg';

import { backendPidOf } from './lock-wait.js';
import { clientFor, type TestDatabase } from './test-database.js';

/**
 * The barrier of the races of the dispatch family (SLICE-002, Batch 12, Part D2 of E7; `alone/dispatch-concurrency.db.test.ts`). A race here is two real requests of the application, each on a
 * connection of its own, that meet at **one lock a third connection of the test holds**: the test sends the first, **sees it waiting** (the database's own `pg_stat_activity` and `pg_blocking_pids`),
 * then sends the second and sees it waiting too, and only then lets the lock go. The queue of the lock is the order in which the requests were sent, so each order of the two is made to happen,
 * and it is **shown** that the two were in flight together: two server processes, neither the holder's nor the observer's, each inside its transaction and waiting for a lock, the first for the
 * holder's and the second for the holder's or the first's. Nothing waits for a time: a bound exists only so that a request that never reached the lock fails the test, saying so.
 */

const OBSERVATION_BOUND_MS = 30_000;
const POLL_MS = 15;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** One request of a race: what it is called in the answers and how it is sent. */
export interface Act<T> {
  readonly name: string;
  readonly send: () => Promise<T>;
}

/** What the barrier saw of the two requests while they waited. */
export interface Meeting {
  /** The server process of the connection that held the lock. */
  readonly holderPid: number;
  /** The server process each request waited in, by name. */
  readonly pids: Readonly<Record<string, number>>;
  /** The names in the order they were sent, which is the order of the lock's queue. */
  readonly sent: readonly string[];
  /** For each request, the server processes the database said it waited for when it was first seen. */
  readonly blockedBy: Readonly<Record<string, readonly number[]>>;
  /** For each request, the state of its connection when every request was waiting: inside a transaction and active. */
  readonly inFlight: Readonly<
    Record<string, { readonly state: string; readonly inTransaction: boolean }>
  >;
}

interface Seen {
  readonly pid: number;
  readonly blockedBy: number[];
}

/** Resolves with the one server process that began to wait for a lock and is not among `known`; fails, saying so, if the request ended first or none waits within the bound. */
async function newWaiter(
  watcher: pg.Client,
  known: ReadonlySet<number>,
  unless: Promise<unknown>,
  what: string,
): Promise<Seen> {
  const work = { ended: false };
  void unless.then(
    () => {
      work.ended = true;
    },
    () => {
      work.ended = true;
    },
  );
  const deadline = Date.now() + OBSERVATION_BOUND_MS;
  for (;;) {
    const found = await watcher.query<{ pid: number; blocked_by: number[] }>(
      `select pid, pg_blocking_pids(pid) as blocked_by from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and pid <> all ($1::int[])
        order by pid`,
      [[...known]],
    );
    if (found.rows.length > 1) {
      throw new Error(`${what}: more than one new server process waits for a lock`);
    }
    const row = found.rows[0];
    if (row !== undefined) return { pid: row.pid, blockedBy: row.blocked_by };
    if (work.ended) throw new Error(`${what} ended before it was seen waiting for a lock`);
    if (Date.now() > deadline) {
      throw new Error(
        `${what} was not seen waiting for a lock within ${String(OBSERVATION_BOUND_MS)} ms`,
      );
    }
    await sleep(POLL_MS);
  }
}

/**
 * Sends the acts, one after the other, behind the lock `hold` takes on a connection of the test, sees each waiting (and shows that the acts are in flight together), lets the lock go and
 * answers what each act answered. `whileWaiting` runs once every act waits and before the lock is let go (a fact that moves while they wait). `release` is how the holder ends: a commit keeps
 * what it did, a rollback leaves the world as it was.
 */
export async function meetAt<T>(
  database: TestDatabase,
  hold: (holder: pg.Client) => Promise<void>,
  acts: readonly Act<T>[],
  options: {
    readonly release?: 'commit' | 'rollback';
    readonly whileWaiting?: (holder: pg.Client) => Promise<void>;
  } = {},
): Promise<{ readonly answers: Readonly<Record<string, T>>; readonly meeting: Meeting }> {
  const holder = clientFor(database.urlFor('postgres'));
  const watcher = clientFor(database.urlFor('postgres'));
  await holder.connect();
  await watcher.connect();
  const requests = new Map<string, Promise<T>>();
  const pids: Record<string, number> = {};
  const blockedBy: Record<string, readonly number[]> = {};
  const inFlight: Record<string, { state: string; inTransaction: boolean }> = {};
  const state = { holderPid: 0 };
  try {
    state.holderPid = await backendPidOf(holder);
    const watcherPid = await backendPidOf(watcher);
    await holder.query('begin');
    await hold(holder);
    const known = new Set<number>([state.holderPid, watcherPid]);
    for (const act of acts) {
      const request = act.send();
      // A request that is refused before it reaches the lock is told here, and not as a rejection nobody awaits.
      request.catch(() => undefined);
      requests.set(act.name, request);
      const seen = await newWaiter(watcher, known, request, `the request '${act.name}'`);
      known.add(seen.pid);
      pids[act.name] = seen.pid;
      blockedBy[act.name] = seen.blockedBy;
    }
    // Everything waits at once: show it from the database's own view, the requests' connections side by side.
    const waiting = await watcher.query<{
      pid: number;
      state: string;
      in_transaction: boolean;
      wait_event_type: string | null;
    }>(
      `select pid, state, xact_start is not null as in_transaction, wait_event_type from pg_stat_activity
        where datname = current_database() and pid = any ($1::int[])`,
      [Object.values(pids)],
    );
    for (const act of acts) {
      const row = waiting.rows.find((each) => each.pid === pids[act.name]);
      if (row?.wait_event_type !== 'Lock' || !row.in_transaction) {
        throw new Error(
          `the request '${act.name}' was not waiting inside a transaction when the others were`,
        );
      }
      inFlight[act.name] = { state: row.state, inTransaction: row.in_transaction };
    }
    if (new Set(Object.values(pids)).size !== acts.length) {
      throw new Error('two requests waited in one server process');
    }
    const [first] = acts;
    if (first !== undefined && !(blockedBy[first.name] ?? []).includes(state.holderPid)) {
      throw new Error(`the request '${first.name}' did not wait for the lock the holder held`);
    }
    if (options.whileWaiting !== undefined) await options.whileWaiting(holder);
    await holder.query(options.release === 'rollback' ? 'rollback' : 'commit');
  } catch (error) {
    await holder.query('rollback').catch(() => undefined);
    await Promise.allSettled([...requests.values()]);
    throw error;
  } finally {
    await holder.end().catch(() => undefined);
    await watcher.end().catch(() => undefined);
  }
  const answers: Record<string, T> = {};
  for (const [name, request] of requests) answers[name] = await request;
  return {
    answers,
    meeting: {
      holderPid: state.holderPid,
      pids,
      sent: acts.map((act) => act.name),
      blockedBy,
      inFlight,
    },
  };
}

/** The answer of the request called `name`; a request that was not sent is a mistake of the test. */
export function answerOf<T>(answers: Readonly<Record<string, T>>, name: string): T {
  const found = answers[name];
  if (found === undefined) throw new Error(`no request called '${name}' was sent`);
  return found;
}

/** The lock of a row the two acts meet at, taken by the holder: `for update` on the row of `table` (a plain, trusted table name) with the id. */
export const lockRow =
  (table: 'delivery_run' | '"order"' | 'rider' | 'pickup_manifest', ...ids: readonly string[]) =>
  async (holder: pg.Client): Promise<void> => {
    for (const id of [...ids].toSorted()) {
      await holder.query(`select 1 from ${table} where id = $1 for update`, [id]);
    }
  };

/** The server's own count of the deadlocks it broke in this database (cumulative statistics, flushed late). */
export async function deadlocksOf(database: TestDatabase): Promise<number> {
  const client = clientFor(database.urlFor('postgres'));
  await client.connect();
  try {
    const { rows } = await client.query<{ deadlocks: string }>(
      `select deadlocks from pg_stat_database where datname = current_database()`,
    );
    return Number(rows[0]?.deadlocks ?? 0);
  } finally {
    await client.end();
  }
}

/** The count once it is stable: the backends' statistics are flushed within ten seconds of their going idle. */
export async function settledDeadlocks(database: TestDatabase): Promise<number> {
  let latest = await deadlocksOf(database);
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    await sleep(1_000);
    latest = await deadlocksOf(database);
  }
  return latest;
}

/** Whether any error in a failure's chain is the server's deadlock (`40P01`). */
export function isDeadlock(error: unknown): boolean {
  for (
    let current: unknown = error, depth = 0;
    current !== undefined && current !== null && depth < 8;
    depth += 1
  ) {
    const code =
      (current as { code?: unknown; sqlState?: unknown }).code ??
      (current as { sqlState?: unknown }).sqlState;
    if (code === '40P01') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Holds **the transaction that inserts a row** at the moment it has inserted it, for a race at a unique key that no earlier lock orders: a trigger of the test, after the insert of the one row `when` names
 * (a trusted condition of the test's own making), asks for the advisory lock `key`, which the test holds until it lets the first request go. The row is then written and not committed, so a second
 * request that inserts the same key waits for the first, and the order of the two is the order they were sent in. Returns what takes the trigger away. The function it runs belongs to the disposable database.
 */
export async function holdAfterInsert(
  admin: Pick<pg.Client, 'query'>,
  table: 'motorcycle_allocation' | 'recipient_notice',
  when: string,
  key: string,
): Promise<() => Promise<void>> {
  const trigger = `melarc_test_hold_${table}`;
  await admin.query(`
    create or replace function public.melarc_test_hold_after_insert() returns trigger language plpgsql set search_path = pg_catalog as $$
    begin
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(tg_argv[0], 0));
      return null;
    end $$`);
  await admin.query(`drop trigger if exists ${trigger} on public.${table}`);
  await admin.query(
    `create trigger ${trigger} after insert on public.${table} for each row when (${when}) execute function public.melarc_test_hold_after_insert('${key}')`,
  );
  return async () => {
    await admin.query(`drop trigger if exists ${trigger} on public.${table}`);
  };
}

/** The advisory lock a `holdAfterInsert` waits for, taken by the holder of a race. */
export const holdKey =
  (key: string) =>
  async (holder: pg.Client): Promise<void> => {
    await holder.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [key]);
  };
