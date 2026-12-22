import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDeliveryWorkerRuntime } from '../../src/delivery-worker-runtime.js';
import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import {
  API_RUNTIME_ROLE,
  WORKER_DELIVERY_STATE_GAUGES_ROLE,
  WORKER_RUNTIME_ROLE,
} from '../../src/platform/database/technical-roles.js';
import { DeliveryStateGauges } from '../../src/platform/delivery/state-gauges/delivery-state-gauges.js';
import { loadWorkerConfig } from '../../src/platform/delivery/worker/worker-config.js';
import { localKeys } from '../../src/test-support/key-config.js';
import { freePort } from '../support/api-process.js';
import { closeAll } from '../support/teardown.js';
import { systemContext } from './support/rls-fixture.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * The four state gauges of the delivery day (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h; migration 0265), against a real PostgreSQL, as the worker's own login:
 *
 * - **the capability is a barrier**: the role holds the `EXECUTE` of the one function and nothing else, the function answers its own capability alone, the capability adds no policy and reaches no row by a statement of
 *   its own, and the function is a read-only definer that the owner holds;
 * - **the counts**: each of the four states is counted apart, from the rows that stand and by nothing that ended, the age of the oldest case is told in whole seconds, and a state with no case that can be dated has
 *   **no age**, which is never a zero;
 * - **the endpoint**: the worker's private metrics endpoint reads the function at every scrape and serves the counts and the ages with no label but the state and no identifier, a restarted worker serves what the
 *   database still holds (nothing is kept in a process), and a read that fails is `503`, never a zero.
 *
 * The real cases (a parcel held, a load approved and never received, a report left open, a parcel held as not recovered) are made through the routes by the fifth rehearsal of `delivery-day-rehearsals`, which reads the
 * gauges beside the officer's own lookup. This file builds the rows by hand, with the triggers off, to control **their dates and their number**: a row no route makes here is said to be built by hand.
 */
let database: TestDatabase;
let admin: pg.Client;
let work: BuiltService;
let gauges: DeliveryStateGauges;
const clock = new SystemClock();
const SECOND = 1;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
/** What a read may be late by, between the moment a row was dated and the moment the function was asked: far longer than a test takes, far shorter than any age it asserts. */
const SLACK = 600 * SECOND;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  work = buildService(database, { poolMax: 2, login: WORKER_RUNTIME_ROLE });
  gauges = new DeliveryStateGauges({ database: work.service, clock });
}, 120_000);

afterAll(async () => {
  await closeAll([
    () => (work as BuiltService | undefined)?.close(),
    () => (admin as pg.Client | undefined)?.end(),
    () => (database as TestDatabase | undefined)?.drop(),
  ]);
});

/** Runs statements with the triggers off, in a transaction of its own: how a test builds a row that no route makes here. */
async function withoutGuards(
  statements: readonly { text: string; values?: unknown[] }[],
): Promise<void> {
  await admin.query('begin');
  try {
    await admin.query('set local session_replication_role = replica');
    for (const statement of statements) await admin.query(statement.text, statement.values ?? []);
    await admin.query('commit');
  } catch (error) {
    await admin.query('rollback').catch(() => undefined);
    throw error;
  }
}

const sqlstateOf = async (attempt: Promise<unknown>): Promise<string | undefined> => {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return serverErrorIn(error)?.code;
  }
};

/** The refusal of the function itself (its own message), which a missing EXECUTE ("permission denied for function") is not. */
const refusalOfTheFunction = async (attempt: Promise<unknown>): Promise<string | undefined> => {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    const refused = serverErrorIn(error);
    return refused?.code === '42501' && refused.message.includes('permission denied')
      ? 'permission denied'
      : refused?.message;
  }
};

const rows = async <T extends pg.QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<T[]> => (await admin.query<T>(text, values)).rows;

const FUNCTION = 'melarc.delivery_cases_outstanding()';

describe('the capability is a barrier', () => {
  const can = async (role: string): Promise<boolean> =>
    (
      await rows<{ allowed: boolean }>(
        `select has_function_privilege($1, '${FUNCTION}', 'EXECUTE') as allowed`,
        [role],
      )
    )[0]?.allowed ?? false;

  // Break caught: the function executable by PUBLIC or by the API's login, or the capability role given a privilege on a table, so that the label would read cases outside the function.
  it('lets only the capability role, and the worker login that inherits it, execute the function, and gives the role no table', async () => {
    expect(await can(WORKER_DELIVERY_STATE_GAUGES_ROLE)).toBe(true);
    expect(await can(WORKER_RUNTIME_ROLE)).toBe(true);
    expect(await can(API_RUNTIME_ROLE)).toBe(false);
    expect(await can('public')).toBe(false);
    const tables = await rows(
      `select 1 from information_schema.role_table_grants where grantee = $1
       union all select 1 from information_schema.role_column_grants where grantee = $1`,
      [WORKER_DELIVERY_STATE_GAUGES_ROLE],
    );
    expect(tables).toEqual([]);
  });

  // Break caught: the function answering a context that is not the gauges': another capability of the same login (the planning capability whose rows the function reads belongs to the API's login, which holds no EXECUTE of it: the first test).
  it('refuses a context that is not the gauges’', async () => {
    for (const capability of [
      'notification',
      'credential_delivery',
      'pickup_backstop',
      'delivery_day_end',
      'session_standing_check',
    ] as const) {
      const refused = await refusalOfTheFunction(
        work.service.transactionWithContext(systemContext(capability), async (tx) =>
          tx.execute(sql.raw(`select * from ${FUNCTION}`)),
        ),
      );
      expect(refused, capability).toBe(
        'the cases still outstanding are counted by the delivery state gauges, and by nobody else',
      );
    }
  });

  // Break caught: the function reached under no capability at all (a context with none).
  it('refuses a statement under no capability', async () => {
    const code = await sqlstateOf(
      work.service.transactionWithContext(systemContext('notification'), async (tx) =>
        tx
          .execute(sql`select set_config('melarc.task_capability', '', true)`)
          .then(() => tx.execute(sql.raw(`select * from ${FUNCTION}`))),
      ),
    );
    expect(code).toBe('42501');
  });

  // Break caught: a policy added for the label, which would let its statements read cases directly and not only inside the function (the capability "names no table and adds no policy").
  it('adds no policy: none names the capability', async () => {
    const named = await rows<{ polname: string }>(
      `select polname from pg_policy
        where coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '') like '%delivery_state_gauges%'`,
    );
    expect(named).toEqual([]);
  });

  // Break caught: a function that could write (a volatile one: PL/pgSQL refuses a write only in a function that is not), that runs as its caller, or that the owner does not hold.
  it('is a read-only definer that the owner holds', async () => {
    const [found] = await rows<{ volatility: string; definer: boolean; owner: string }>(
      `select p.provolatile::text as volatility, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'melarc' and p.proname = 'delivery_cases_outstanding'`,
    );
    expect(found).toEqual({ volatility: 's', definer: true, owner: 'melarc_owner' });
  });
});

describe('what the function counts, and how old', () => {
  const hub = randomUUID();
  const person = randomUUID();
  /** Nothing built by hand is a case of the order, the run or the parcel of a route: each row names ids no table holds. */
  const ids = (n: number): string[] => Array.from({ length: n }, () => randomUUID());

  // Built by hand, once, and changed by the tests in order: four holds (two MISSING that are open, 5 days and 2 hours old, and a DAMAGED one and a released one that no count includes), three reports (two open, one resolved), five approvals (two that stand).
  const holds = ids(4);
  const reports = ids(3);
  const approvals = ids(5);
  const runs = ids(5);
  const orders = ids(8);

  beforeAll(async () => {
    const hold = (
      id: string,
      order: string,
      kind: string,
      age: string,
      released: string | null,
    ): { text: string; values: unknown[] } => ({
      text: `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by, recorded_at, released_at, released_by, disposition)
             values ($1, $2, $3, $4, 'RIDER', $5, 'INC-GAUGES', $5, clock_timestamp() - $6::interval,
                     case when $7::text is null then null else clock_timestamp() - $7::interval end,
                     case when $7::text is null then null else $5::uuid end,
                     case when $7::text is null then null else 'FOUND' end)`,
      values: [id, order, hub, kind, person, age, released],
    });
    const report = (
      id: string,
      run: string,
      approval: string,
      kind: string,
      order: string | null,
      age: string,
      resolved: boolean,
    ): { text: string; values: unknown[] } => ({
      text: `insert into delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, reported_by, reported_at, kind, order_id, note, state, resolution, resolved_by, resolved_at)
             values ($1, $2, $3, $4, $5, clock_timestamp() - $6::interval, $7, $8, 'built by hand', $9,
                     case when $10 then 'NOTED' end, case when $10 then $5::uuid end, case when $10 then clock_timestamp() end)`,
      values: [
        id,
        run,
        hub,
        approval,
        person,
        age,
        kind,
        order,
        resolved ? 'RESOLVED' : 'OPEN',
        resolved,
      ],
    });
    const approval = (
      id: string,
      run: string,
      age: string,
      state: 'APPROVED' | 'RECEIVED' | 'WITHDRAWN' | 'SUPERSEDED',
    ): { text: string; values: unknown[] } => ({
      text: `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by, approved_at, state, ended_at, ended_by, ended_cause, end_note)
             values ($1, $2, $3, $4, current_date, $4, clock_timestamp() - $5::interval, $6,
                     case when $6 = 'APPROVED' then null else clock_timestamp() end,
                     case when $6 = 'WITHDRAWN' then $4::uuid end,
                     case $6 when 'APPROVED' then null when 'RECEIVED' then 'RECEIVED' when 'WITHDRAWN' then 'OFFICER' else 'REPLACED' end,
                     case when $6 = 'WITHDRAWN' then 'built by hand' end)`,
      values: [id, run, hub, person, age, state],
    });
    await withoutGuards([
      // Holds: the 5 days and the 2 hours count; a DAMAGED hold and a released one do not.
      hold(holds[0] ?? '', orders[0] ?? '', 'MISSING', '5 days', null),
      hold(holds[1] ?? '', orders[1] ?? '', 'MISSING', '2 hours', null),
      hold(holds[2] ?? '', orders[2] ?? '', 'DAMAGED', '40 days', null),
      hold(holds[3] ?? '', orders[3] ?? '', 'MISSING', '30 days', '29 days'),
      // Reports: the 3 days and the 1 hour are open (every open one counts, whatever kind it is); the resolved one (10 days) does not.
      report(
        reports[0] ?? '',
        runs[0] ?? '',
        approvals[0] ?? '',
        'MISSING',
        orders[4] ?? '',
        '3 days',
        false,
      ),
      report(reports[1] ?? '', runs[1] ?? '', approvals[1] ?? '', 'OTHER', null, '1 hour', false),
      report(
        reports[2] ?? '',
        runs[2] ?? '',
        approvals[2] ?? '',
        'MISSING',
        orders[5] ?? '',
        '10 days',
        true,
      ),
      // Approvals: the 2 days and the 10 minutes stand with no receipt; a received, a withdrawn and a superseded one do not.
      approval(approvals[0] ?? '', runs[0] ?? '', '2 days', 'APPROVED'),
      approval(approvals[1] ?? '', runs[1] ?? '', '10 minutes', 'APPROVED'),
      approval(approvals[2] ?? '', runs[2] ?? '', '20 days', 'RECEIVED'),
      approval(approvals[3] ?? '', runs[3] ?? '', '15 days', 'WITHDRAWN'),
      approval(approvals[4] ?? '', runs[4] ?? '', '12 days', 'SUPERSEDED'),
    ]);
  });

  const byState = async () =>
    Object.fromEntries((await gauges.read()).map((each) => [each.state, each]));

  // Break caught: a state counted from the wrong rows (a released or damaged hold, a resolved report, an approval that was received, withdrawn or superseded), a state missing, or an age of the newest case in place of the oldest.
  it('counts each state from the rows that stand, apart, and dates the oldest', async () => {
    const read = await gauges.read();
    expect(read.map((each) => [each.state, each.count, each.withoutAge])).toEqual([
      ['HELD', 0, 0],
      ['APPROVED_NOT_RECEIVED', 2, 0],
      ['REPORT_OPEN', 2, 0],
      ['NOT_RECOVERED', 2, 0],
    ]);
    const age = Object.fromEntries(read.map((each) => [each.state, each.oldestAgeSeconds]));
    // A state with no case has no age: never a zero.
    expect(age.HELD).toBeNull();
    // Each age is of the OLDEST case, in whole seconds on the database's own clock.
    for (const [state, expected] of [
      ['APPROVED_NOT_RECEIVED', 2 * DAY],
      ['REPORT_OPEN', 3 * DAY],
      ['NOT_RECOVERED', 5 * DAY],
    ] as const) {
      const seen = age[state];
      expect(seen, state).not.toBeNull();
      expect(Number.isInteger(seen), state).toBe(true);
      expect(seen ?? 0, state).toBeGreaterThanOrEqual(expected);
      expect(seen ?? 0, state).toBeLessThan(expected + SLACK);
    }
  });

  // Break caught: a gauge that reads a table directly instead of through the one function (the label reaching a case the function was not asked about), or a policy admitting it by accident.
  it('reaches no row by a statement of its own: the capability is for the function', async () => {
    for (const table of ['parcel_hold', 'delivery_run_approval', 'delivery_load_discrepancy']) {
      let seen: number | string;
      try {
        const result = await work.service.transactionWithContext(
          systemContext('delivery_state_gauges'),
          async (tx) => tx.execute(sql.raw(`select count(*)::int as n from ${table}`)),
        );
        seen = (result.rows[0] as { n: number }).n;
      } catch (error) {
        seen = serverErrorIn(error)?.code ?? 'other';
      }
      // The rows exist (the test above counted them): a count of anything but zero is a leak, and a refusal is the other way the label is kept out.
      expect(seen === 0 || seen === '42501', `${table}: ${String(seen)}`).toBe(true);
    }
  });

  // Break caught: a count kept by the process (a cache or a last value) in place of the database's state: each act that ends a case takes it from the very next read, and the age is of the oldest that remains.
  it('reads the database at every read: a case that ends is not counted again, and the oldest is the oldest that remains', async () => {
    // The 5-day hold is found: it leaves the count and the age is of the 2-hour one.
    await withoutGuards([
      {
        text: `update parcel_hold set released_at = clock_timestamp(), released_by = $2, disposition = 'FOUND' where id = $1`,
        values: [holds[0], person],
      },
    ]);
    const afterFound = (await byState()).NOT_RECOVERED;
    expect(afterFound?.count).toBe(1);
    expect(afterFound?.oldestAgeSeconds ?? -1).toBeGreaterThanOrEqual(2 * HOUR);
    expect(afterFound?.oldestAgeSeconds ?? Infinity).toBeLessThan(2 * HOUR + SLACK);
    // The last one is found: the state is zero and has no age, and the other three states have not moved.
    await withoutGuards([
      {
        text: `update parcel_hold set released_at = clock_timestamp(), released_by = $2, disposition = 'FOUND' where id = $1`,
        values: [holds[1], person],
      },
    ]);
    const settled = await byState();
    expect(settled.NOT_RECOVERED).toMatchObject({
      count: 0,
      oldestAgeSeconds: null,
      withoutAge: 0,
    });
    expect([settled.APPROVED_NOT_RECEIVED?.count, settled.REPORT_OPEN?.count]).toEqual([2, 2]);
    // The load of the 2-day approval is received: the age of the oldest unreceived load is the 10-minute one's.
    await withoutGuards([
      {
        text: `update delivery_run_approval set state = 'RECEIVED', ended_at = clock_timestamp(), ended_cause = 'RECEIVED' where id = $1`,
        values: [approvals[0]],
      },
    ]);
    const unreceived = (await byState()).APPROVED_NOT_RECEIVED;
    expect(unreceived?.count).toBe(1);
    expect(unreceived?.oldestAgeSeconds ?? -1).toBeGreaterThanOrEqual(10 * 60);
    expect(unreceived?.oldestAgeSeconds ?? Infinity).toBeLessThan(10 * 60 + SLACK);
  });
});

describe('the gauges as the worker serves them', () => {
  let sink: string;

  beforeAll(async () => {
    sink = await mkdtemp(join(tmpdir(), 'melarc-delivery-gauges-sink-'));
  });

  afterAll(async () => {
    await rm(sink, { recursive: true, force: true });
  });

  function workerConfig(port: number) {
    const delivery = localKeys().purposes.credential_delivery;
    const secret = delivery.versions[delivery.activeVersion]?.reveal();
    if (secret === undefined) throw new Error('the test keys hold no delivery key');
    const loaded = loadWorkerConfig({
      NODE_ENV: 'development',
      APP_ENV: 'local',
      DATABASE_WORKER_URL: database.urlFor(WORKER_RUNTIME_ROLE),
      KEY_CUSTODY: 'local',
      KEY_CREDENTIAL_DELIVERY_MATERIAL: `${String(delivery.activeVersion)}:${secret}`,
      KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: String(delivery.activeVersion),
      DELIVERY_CAPTURE_DIRECTORY: sink,
      DELIVERY_WORKER_POLL_INTERVAL_MS: '100',
      PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
      DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
      SHUTDOWN_TIMEOUT_MS: '5000',
      DELIVERY_WORKER_METRICS_PORT: String(port),
      DELIVERY_WORKER_METRICS_HOST: '127.0.0.1',
    });
    if (!loaded.ok) throw new Error(`refused: ${loaded.problems.map((p) => p.key).join(', ')}`);
    return loaded.config;
  }

  /** A worker process, as the operator runs it: its metrics endpoint and nothing else is used. */
  async function startWorker() {
    const port = await freePort();
    const runtime = createDeliveryWorkerRuntime(workerConfig(port), {
      destination: { write: () => undefined },
    });
    await runtime.startMetrics();
    const scrape = async (): Promise<{ status: number; series: string[] }> => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/metrics`);
      const text = await response.text();
      return {
        status: response.status,
        series: text.split('\n').filter((line) => line.startsWith('delivery_cases_')),
      };
    };
    return { runtime, scrape };
  }

  const valueOf = (series: readonly string[], name: string, state: string): number | undefined => {
    const line = series.find((each) => each.startsWith(`${name}{state="${state}"} `));
    return line === undefined ? undefined : Number(line.slice(line.lastIndexOf(' ') + 1));
  };

  // Break caught: the gauges not served at every read, served by a state short, an age served for a state that has no case that can be dated (a zero for "unknown"), a label that is anything but the state, an identifier in a
  // series, or a figure kept by the process that restarted.
  it('serves the four states at every read with the state as the only label, an age only where one can be told, no identifier, and the same after a restart', async () => {
    // The database holds, from the file's first describe, no hold any longer (both found), one approval that stands, and two reports that are open (nothing has changed them).
    const first = await startWorker();
    let served: string[];
    try {
      const read = await first.scrape();
      expect(read.status).toBe(200);
      served = read.series;
      for (const state of ['HELD', 'APPROVED_NOT_RECEIVED', 'REPORT_OPEN', 'NOT_RECOVERED']) {
        expect(valueOf(served, 'delivery_cases_outstanding', state), state).toBeDefined();
        expect(valueOf(served, 'delivery_cases_without_age', state), state).toBeDefined();
      }
      expect(valueOf(served, 'delivery_cases_outstanding', 'HELD')).toBe(0);
      expect(valueOf(served, 'delivery_cases_outstanding', 'APPROVED_NOT_RECEIVED')).toBe(1);
      expect(valueOf(served, 'delivery_cases_outstanding', 'REPORT_OPEN')).toBe(2);
      expect(valueOf(served, 'delivery_cases_outstanding', 'NOT_RECOVERED')).toBe(0);
      // A state that has no case that can be dated is served with no age at all: never as a zero.
      expect(valueOf(served, 'delivery_cases_oldest_age_seconds', 'HELD')).toBeUndefined();
      expect(valueOf(served, 'delivery_cases_oldest_age_seconds', 'NOT_RECOVERED')).toBeUndefined();
      expect(
        valueOf(served, 'delivery_cases_oldest_age_seconds', 'REPORT_OPEN') ?? 0,
      ).toBeGreaterThanOrEqual(3 * DAY);
      // Every series is a gauge of the catalogue with the state as its one label, and says nothing of any case.
      for (const line of served) {
        expect(line, line).toMatch(
          /^delivery_cases_(outstanding|without_age|oldest_age_seconds)\{state="(HELD|APPROVED_NOT_RECEIVED|REPORT_OPEN|NOT_RECOVERED)"\} \d+$/,
        );
        expect(line, line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      }
    } finally {
      expect(await first.runtime.shutdown()).toBe('clean');
    }
    // A restart: a new process serves what the database still holds, the cases that stand and the ages that have grown.
    const second = await startWorker();
    try {
      const again = await second.scrape();
      expect(again.status).toBe(200);
      for (const state of ['HELD', 'APPROVED_NOT_RECEIVED', 'REPORT_OPEN', 'NOT_RECOVERED']) {
        expect(valueOf(again.series, 'delivery_cases_outstanding', state), state).toBe(
          valueOf(served, 'delivery_cases_outstanding', state),
        );
        expect(valueOf(again.series, 'delivery_cases_without_age', state), state).toBe(
          valueOf(served, 'delivery_cases_without_age', state),
        );
      }
      expect(
        valueOf(again.series, 'delivery_cases_oldest_age_seconds', 'REPORT_OPEN') ?? 0,
      ).toBeGreaterThanOrEqual(
        valueOf(served, 'delivery_cases_oldest_age_seconds', 'REPORT_OPEN') ?? 0,
      );
      // And an act that ends a case is read at the very next scrape, by the process that was already running.
      await withoutGuards([
        {
          text: `update delivery_load_discrepancy set state = 'RESOLVED', resolution = 'NOTED', resolved_by = reported_by, resolved_at = clock_timestamp() where state = 'OPEN'`,
        },
      ]);
      const settled = await second.scrape();
      expect(valueOf(settled.series, 'delivery_cases_outstanding', 'REPORT_OPEN')).toBe(0);
      expect(
        valueOf(settled.series, 'delivery_cases_oldest_age_seconds', 'REPORT_OPEN'),
      ).toBeUndefined();
    } finally {
      expect(await second.runtime.shutdown()).toBe('clean');
    }
  }, 90_000);

  // Break caught: a failed read served as a zero or as the last value: while the gauges cannot be read the endpoint answers 503 and serves no series, and it serves them again as soon as they can.
  it('answers 503 while the gauges cannot be read and serves them again once they can', async () => {
    const worker = await startWorker();
    try {
      expect((await worker.scrape()).status).toBe(200);
      await admin.query(
        `revoke execute on function ${FUNCTION} from ${WORKER_DELIVERY_STATE_GAUGES_ROLE}`,
      );
      try {
        const down = await worker.scrape();
        expect(down.status).toBe(503);
        expect(down.series).toEqual([]);
      } finally {
        await admin.query(
          `grant execute on function ${FUNCTION} to ${WORKER_DELIVERY_STATE_GAUGES_ROLE}`,
        );
      }
      const back = await worker.scrape();
      expect(back.status).toBe(200);
      expect(back.series.length).toBeGreaterThan(0);
    } finally {
      expect(await worker.runtime.shutdown()).toBe('clean');
    }
  }, 60_000);
});
