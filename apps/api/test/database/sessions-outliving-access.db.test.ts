import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createDeliveryWorkerRuntime } from '../../src/delivery-worker-runtime.js';
import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { SessionStandingCheck } from '../../src/platform/auth/identity-administration/session-standing-check.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import {
  API_RUNTIME_ROLE,
  WORKER_RUNTIME_ROLE,
  WORKER_SESSION_STANDING_CHECK_ROLE,
} from '../../src/platform/database/technical-roles.js';
import { loadWorkerConfig } from '../../src/platform/delivery/worker/worker-config.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../src/platform/metrics/alert-rules.js';
import { localKeys } from '../../src/test-support/key-config.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { freePort } from '../support/api-process.js';
import { closeAll } from '../support/teardown.js';
import {
  insertSessionRow,
  insertStaff,
  sessionRow,
  staffRow,
  type SessionRow,
} from './support/identities.js';
import { insertRider, riderRow } from './support/riders.js';
import { systemContext } from './support/rls-fixture.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';
import { insertVendor, vendorRow } from './support/vendors.js';

/**
 * D-09-23, the production detector of an access-ending act that succeeded and left a session usable (the Product Owner's decisions of 6 and 7 December 2026; OBSERVABILITY_AND_RECOVERY.md section 3, the *Identity
 * administration* row, and section 4.3f), against a real PostgreSQL, as the worker's own login:
 *
 * - **the counts** (`melarc.sessions_outliving_access`): the sessions no act has ended of a person who is not `ACTIVE` (a staff member, a rider, a vendor account), and the staff sessions issued from a bundle the person no
 *   longer holds. Every act that ends access ends **all** the person's unended sessions in its own transaction, so in a working platform each count is zero, and a session whose time has passed but that nothing marked
 *   ended still counts;
 * - **the capability** is a barrier: the role holds the `EXECUTE` of the function and nothing else, the function answers its own capability alone, and the policies admit the function's statements only;
 * - **the gauges** are read by the worker's private metrics endpoint at every read, by kind of person, and a read that fails is `503`, never a zero; the two rules fire on real readings and fall quiet once the session ends.
 *
 * A session that outlives its person is a defect, so the tests arrange it the way a defect would leave it: the person's standing or bundle is changed with the triggers off and the session is left as it was.
 */
let database: TestDatabase;
let admin: pg.Client;
let work: BuiltService;
let check: SessionStandingCheck;
const clock = new SystemClock();

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  work = buildService(database, { poolMax: 2, login: WORKER_RUNTIME_ROLE });
  check = new SessionStandingCheck({ database: work.service, clock });
}, 120_000);

afterAll(async () => {
  await closeAll([
    () => (work as BuiltService | undefined)?.close(),
    () => (admin as pg.Client | undefined)?.end(),
    () => (database as TestDatabase | undefined)?.drop(),
  ]);
});

/** Runs a statement with the triggers off, in a transaction of its own: how a test arranges what the guards would refuse. */
async function withoutGuards(statement: string, values: unknown[] = []): Promise<void> {
  await admin.query('begin');
  try {
    await admin.query('set local session_replication_role = replica');
    await admin.query(statement, values);
    await admin.query('commit');
  } catch (error) {
    await admin.query('rollback').catch(() => undefined);
    throw error;
  }
}

// Each test counts what it arranged: every session the earlier tests left live is ended first.
beforeEach(async () => {
  await withoutGuards(
    `update session set terminated_at = greatest(clock_timestamp(), issued_at), termination_reason = 'SIGNED_OUT' where terminated_at is null`,
  );
});

const NOTHING = { standing: { STAFF: 0, RIDER: 0, VENDOR: 0 }, bundle: 0 } as const;

/** An `ACTIVE` Ops Staff member and a live session issued under the bundle they hold. */
async function staffWithSession(over: Partial<SessionRow> = {}): Promise<string> {
  const staff = await insertStaff(admin, staffRow());
  await insertSessionRow(
    admin,
    sessionRow({
      principalType: 'STAFF',
      principalId: staff.id,
      bundleId: staff.roleBundleId,
      ...over,
    }),
  );
  return staff.id;
}

/** An `ACTIVE` rider and the live session of their registered handset. */
async function riderWithSession(over: Partial<SessionRow> = {}): Promise<string> {
  const rider = await insertRider(admin, riderRow());
  await insertSessionRow(
    admin,
    sessionRow({
      principalType: 'RIDER',
      principalId: rider.id,
      bundleId: BUNDLE_IDS.rider,
      policyRevision: 1,
      registeredDeviceId: randomUUID(),
      ...over,
    }),
  );
  return rider.id;
}

/** An `ACTIVE` vendor account of an active organisation and the live session of its registered browser. */
async function vendorWithSession(over: Partial<SessionRow> = {}): Promise<string> {
  const vendor = await insertVendor(admin, vendorRow());
  await insertSessionRow(
    admin,
    sessionRow({
      principalType: 'VENDOR',
      principalId: vendor.accountId,
      bundleId: BUNDLE_IDS.vendor,
      policyRevision: 1,
      registeredDeviceId: randomUUID(),
      ...over,
    }),
  );
  return vendor.accountId;
}

const endSessionsOf = (principalId: string): Promise<void> =>
  withoutGuards(
    `update session set terminated_at = greatest(clock_timestamp(), issued_at), termination_reason = 'SUSPENDED' where principal_id = $1 and terminated_at is null`,
    [principalId],
  );

describe('the counts (D-09-23): what no act has ended, and must be zero', () => {
  // Break caught: a count that reads a session of an active person, or a staff session under the bundle the person holds, as one that outlived its access; the alert would page for every person at work.
  it('are zero while every live session is of a person who is ACTIVE on the bundle they hold', async () => {
    await staffWithSession();
    await riderWithSession();
    await vendorWithSession();
    expect(await check.read()).toEqual(NOTHING);
  });

  // Break caught: a staff member's standing not read (a suspension or an offboarding that left a session would raise nothing), or an ended session counted.
  it.each(['SUSPENDED', 'OFFBOARDED'])(
    'counts the live session of a staff member who is %s, and not the ended one',
    async (status) => {
      const id = await staffWithSession();
      await insertSessionRow(
        admin,
        sessionRow({
          principalType: 'STAFF',
          principalId: id,
          bundleId: BUNDLE_IDS.opsStaff,
          terminatedAt: new Date(),
          terminationReason: 'SIGNED_OUT',
        }),
      );
      await withoutGuards(`update staff_identity set status = $2 where id = $1`, [id, status]);
      expect(await check.read()).toEqual({
        ...NOTHING,
        standing: { ...NOTHING.standing, STAFF: 1 },
      });
      await endSessionsOf(id);
      expect(await check.read()).toEqual(NOTHING);
    },
  );

  // Break caught: a rider's standing not read, or read as two states only (D-09-05: every move out of ACTIVE ends the session, the availability act included).
  it.each(['SUSPENDED', 'OFFBOARDED', 'TEMPORARILY_UNAVAILABLE', 'INACTIVE'])(
    'counts the live session of a rider who is %s',
    async (status) => {
      const id = await riderWithSession();
      await withoutGuards(
        `update rider_identity set status = $2, suspension_grounds = case when $2 = 'SUSPENDED' then 'SAFETY_VIOLATION' end where id = $1`,
        [id, status],
      );
      expect(await check.read()).toEqual({
        ...NOTHING,
        standing: { ...NOTHING.standing, RIDER: 1 },
      });
      await endSessionsOf(id);
      expect(await check.read()).toEqual(NOTHING);
    },
  );

  // Break caught: vendors left out (the owner's decision of 7 December 2026: they are included), or the organisation's status read in place of the account's, which is what a vendor's sign-in and a suspension judge.
  it('counts the live session of a vendor account that is SUSPENDED', async () => {
    const id = await vendorWithSession();
    await withoutGuards(`update vendor_account set status = 'SUSPENDED' where id = $1`, [id]);
    expect(await check.read()).toEqual({
      ...NOTHING,
      standing: { ...NOTHING.standing, VENDOR: 1 },
    });
    await endSessionsOf(id);
    expect(await check.read()).toEqual(NOTHING);
  });

  // Break caught: the bundle not compared (an approved bundle change that left a session would raise nothing), or a changed bundle counted as a standing.
  it('counts a live staff session issued from a bundle the person no longer holds, as a bundle and not as a standing', async () => {
    const id = await staffWithSession();
    await withoutGuards(`update staff_identity set role_bundle_id = $2 where id = $1`, [
      id,
      BUNDLE_IDS.seniorOps,
    ]);
    expect(await check.read()).toEqual({ ...NOTHING, bundle: 1 });
    await endSessionsOf(id);
    expect(await check.read()).toEqual(NOTHING);
  });

  // Break caught: a count of the sessions usable now (by expiry) in place of every session nothing ended. An act ends all of them, and one it skipped because its time had passed is the defect too.
  it('counts a session whose time has passed and that nothing ended', async () => {
    const issuedAt = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    const id = await staffWithSession({
      issuedAt,
      lastActivityAt: issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 12 * 60 * 60_000),
    });
    await withoutGuards(`update staff_identity set status = 'SUSPENDED' where id = $1`, [id]);
    expect((await check.read()).standing.STAFF).toBe(1);
  });

  // Break caught: a count of people in place of sessions, which would hide the second session an act left.
  it('counts each session, and every kind of person at once', async () => {
    const staff = await staffWithSession();
    await insertSessionRow(
      admin,
      sessionRow({ principalType: 'STAFF', principalId: staff, bundleId: BUNDLE_IDS.opsStaff }),
    );
    const rider = await riderWithSession();
    const vendor = await vendorWithSession();
    await withoutGuards(`update staff_identity set status = 'SUSPENDED' where id = $1`, [staff]);
    await withoutGuards(`update rider_identity set status = 'OFFBOARDED' where id = $1`, [rider]);
    await withoutGuards(`update vendor_account set status = 'SUSPENDED' where id = $1`, [vendor]);
    expect(await check.read()).toEqual({ standing: { STAFF: 2, RIDER: 1, VENDOR: 1 }, bundle: 0 });
  });
});

const sqlstateOf = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
    return undefined;
  } catch (error) {
    return serverErrorIn(error)?.code;
  }
};

/** The refusal of the function itself (its own message), which a missing EXECUTE ("permission denied for function") is not. */
const refusalOfTheFunction = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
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

describe('the capability is a barrier', () => {
  const can = async (role: string): Promise<boolean> =>
    (
      await rows<{ allowed: boolean }>(
        `select has_function_privilege($1, 'melarc.sessions_outliving_access()', 'EXECUTE') as allowed`,
        [role],
      )
    )[0]?.allowed ?? false;

  // Break caught: the function executable by PUBLIC or by the API's login, or the capability role given a privilege on a table, so that the label would read sessions or people outside the function.
  it('lets only the capability role, and the worker login that inherits it, execute the function, and gives the role no table', async () => {
    expect(await can(WORKER_SESSION_STANDING_CHECK_ROLE)).toBe(true);
    expect(await can(WORKER_RUNTIME_ROLE)).toBe(true);
    expect(await can(API_RUNTIME_ROLE)).toBe(false);
    expect(await can('public')).toBe(false);
    const tables = await rows(
      `select 1 from information_schema.role_table_grants where grantee = $1
       union all select 1 from information_schema.role_column_grants where grantee = $1`,
      [WORKER_SESSION_STANDING_CHECK_ROLE],
    );
    expect(tables).toEqual([]);
  });

  // Break caught: the function answering a context that is not the check's: another capability of the same login.
  it('refuses a context that is not the check’s', async () => {
    for (const capability of ['notification', 'credential_delivery', 'pickup_backstop'] as const) {
      const refused = await refusalOfTheFunction(
        work.service.transactionWithContext(systemContext(capability), async (tx) =>
          tx.execute(sql`select * from melarc.sessions_outliving_access()`),
        ),
      );
      expect(refused, capability).toBe(
        'the sessions that outlive their access are counted by the session standing check, and by nobody else',
      );
    }
  });

  // Break caught: the policies admitting the capability to statements of the login itself (not inside the function), so that the label would read sessions or people directly.
  it('reaches no row by a statement of its own: the capability is for the function', async () => {
    await staffWithSession();
    await riderWithSession();
    await vendorWithSession();
    for (const table of ['session', 'staff_identity', 'rider_identity', 'vendor_account']) {
      let seen: number | string;
      try {
        const result = await work.service.transactionWithContext(
          systemContext('session_standing_check'),
          async (tx) => tx.execute(sql.raw(`select count(*)::int as n from ${table}`)),
        );
        seen = (result.rows[0] as { n: number }).n;
      } catch (error) {
        seen = serverErrorIn(error)?.code ?? 'other';
      }
      expect(seen === 0 || seen === '42501', `${table}: ${String(seen)}`).toBe(true);
    }
  });

  // Break caught: a policy that reads for a login that is not the owner the function runs as, or one that names another table, which every sign-in would then lock (migration 0156: every sign-in reads `session`).
  it('has each policy ask for the capability and the owner, read only, and name no other table', async () => {
    const policies = await rows<{ polname: string; table: string; command: string; check: string }>(
      `select polname, polrelid::regclass::text as "table", polcmd::text as command,
              coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '') as "check"
         from pg_policy where polname like '%session_standing%' order by polname`,
    );
    expect(policies.map((policy) => [policy.polname, policy.table, policy.command])).toEqual([
      ['rider_identity_session_standing_read', 'rider_identity', 'r'],
      ['session_session_standing_read', 'session', 'r'],
      ['staff_identity_session_standing_read', 'staff_identity', 'r'],
      ['vendor_account_session_standing_read', 'vendor_account', 'r'],
    ]);
    for (const policy of policies) {
      expect(policy.check, policy.polname).toContain("'session_standing_check'");
      expect(policy.check, policy.polname).toContain("'melarc_owner'");
      expect(policy.check, policy.polname).not.toMatch(/\bfrom\b|\bjoin\b/i);
    }
  });

  // Break caught: a function that could write (a volatile one: PL/pgSQL refuses a write only in a function that is not), that runs as its caller, or that the owner does not hold.
  it('is a read-only definer that the owner holds', async () => {
    const [found] = await rows<{ volatility: string; definer: boolean; owner: string }>(
      `select p.provolatile::text as volatility, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'melarc' and p.proname = 'sessions_outliving_access'`,
    );
    expect(found).toEqual({ volatility: 's', definer: true, owner: 'melarc_owner' });
  });

  // Break caught: the function reached under no capability at all (a context with none).
  it('refuses a statement under no capability', async () => {
    const code = await sqlstateOf(
      work.service.transactionWithContext(systemContext('notification'), async (tx) =>
        tx
          .execute(sql`select set_config('melarc.task_capability', '', true)`)
          .then(() => tx.execute(sql`select * from melarc.sessions_outliving_access()`)),
      ),
    );
    expect(code).toBe('42501');
  });
});

describe('the gauges in the worker’s runtime, and the two rules on real readings', () => {
  let sink: string;

  beforeAll(async () => {
    sink = await mkdtemp(join(tmpdir(), 'melarc-session-check-sink-'));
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

  // Break caught: the gauges not served, served only once a defect exists (a worker that says nothing is not one that found nothing), served by a kind of person short, or a failed read served as zero.
  it('serves both gauges at every read, by kind of person, and answers 503 while the check cannot be read', async () => {
    const port = await freePort();
    const runtime = createDeliveryWorkerRuntime(workerConfig(port), {
      destination: { write: () => undefined },
    });
    await runtime.startMetrics();
    const read = (): Promise<Response> => fetch(`http://127.0.0.1:${String(port)}/metrics`);
    try {
      const quiet = await (await read()).text();
      expect(quiet).toMatch(/\nidentity_sessions_outliving_standing\{principal="STAFF"\} 0\n/);
      expect(quiet).toMatch(/\nidentity_sessions_outliving_standing\{principal="RIDER"\} 0\n/);
      expect(quiet).toMatch(/\nidentity_sessions_outliving_standing\{principal="VENDOR"\} 0\n/);
      expect(quiet).toMatch(/\nidentity_sessions_outliving_bundle 0\n/);

      const rider = await riderWithSession();
      await withoutGuards(`update rider_identity set status = 'OFFBOARDED' where id = $1`, [rider]);
      expect(await (await read()).text()).toMatch(
        /\nidentity_sessions_outliving_standing\{principal="RIDER"\} 1\n/,
      );

      await admin.query(
        `revoke execute on function melarc.sessions_outliving_access() from ${WORKER_SESSION_STANDING_CHECK_ROLE}`,
      );
      try {
        expect((await read()).status).toBe(503);
      } finally {
        await admin.query(
          `grant execute on function melarc.sessions_outliving_access() to ${WORKER_SESSION_STANDING_CHECK_ROLE}`,
        );
      }
      expect((await read()).status).toBe(200);
    } finally {
      expect(await runtime.shutdown()).toBe('clean');
    }
  }, 60_000);

  // Break caught: a rule that does not fire on a session left behind, fires at a severity other than SEV-2, or keeps firing once the session is ended: the plan's rehearsal, on the worker's own readings.
  it('fires the two SEV-2 rules while a session outlives its person or its bundle, and falls quiet once it is ended', async () => {
    const port = await freePort();
    const runtime = createDeliveryWorkerRuntime(workerConfig(port), {
      destination: { write: () => undefined },
    });
    await runtime.startMetrics();
    const history: Scrape[] = [];
    const scrape = async (minutes: number): Promise<string[]> => {
      const text = await (await fetch(`http://127.0.0.1:${String(port)}/metrics`)).text();
      history.push({ at: minutes * 60_000, instance: 'worker-1', samples: parseExposition(text) });
      return firingAlerts(history)
        .filter((rule) => rule.alert === 'Identity administration')
        .map((rule) => `${rule.id}:${rule.severity}`)
        .toSorted();
    };
    try {
      expect(await scrape(0)).toEqual([]);
      const staff = await staffWithSession();
      await withoutGuards(`update staff_identity set status = 'SUSPENDED' where id = $1`, [staff]);
      expect(await scrape(1)).toEqual(['identity_session_outlives_standing:SEV-2']);
      await endSessionsOf(staff);
      expect(await scrape(2)).toEqual([]);

      const moved = await staffWithSession();
      await withoutGuards(`update staff_identity set role_bundle_id = $2 where id = $1`, [
        moved,
        BUNDLE_IDS.finance,
      ]);
      expect(await scrape(3)).toEqual(['identity_session_outlives_bundle:SEV-2']);
      await endSessionsOf(moved);
      expect(await scrape(4)).toEqual([]);
    } finally {
      expect(await runtime.shutdown()).toBe('clean');
    }
  }, 60_000);
});
