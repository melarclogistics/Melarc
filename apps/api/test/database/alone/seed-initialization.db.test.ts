// Runs alone: it watches the provisioning login's sessions across the whole server.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUILD_FIXED_POLICY } from '../../../src/platform/auth/sessions/build-fixed-policy.js';
import { API_RUNTIME_ROLE } from '../../../src/platform/config/load-config.js';
import { serverErrorIn } from '../../../src/platform/database/database-failures.js';
import {
  APPROVED_DEFINER_EXECUTE,
  ROLE_POSTURE_SQL,
  rolePostureParameters,
  unsafeFlags,
} from '../../../src/platform/database/role-posture.js';
import {
  PROVISIONING_ROLE,
  WORKER_NOTIFICATION_ROLE,
  WORKER_DELIVERY_DAY_END_ROLE,
  WORKER_PICKUP_BACKSTOP_ROLE,
  WORKER_RUNTIME_ROLE,
  WORKER_SESSION_STANDING_CHECK_ROLE,
  WORKER_DELIVERY_STATE_GAUGES_ROLE,
} from '../../../src/platform/database/technical-roles.js';
import { catalogViolations } from '../../../src/tools/database/catalog-invariants.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { referenceSeedPlan } from '../../../src/tools/seed/reference-seed.js';
import { REASON_FIXTURES, fixturePlan } from '../../../src/tools/fixtures/fixtures.js';
import { openAdmin } from '../support/admin.js';
import {
  clientFor,
  createTestDatabase,
  scalar,
  sqlState,
  withClient,
  type TestDatabase,
} from '../support/test-database.js';

/**
 * Initial seeding enforced by the database (correction F02 of Stage 1; migration 0005). The provisioning login holds no privilege on
 * the seven reference tables; `melarc.initialize_reference_data` is the only way in, and it fills the tables once, in one statement,
 * serialized against any other initialization, and refuses unless all seven are empty. These tests call the functions as raw SQL,
 * with no seed helper and no policy lock in front, so that what they show is the database's and not the application's.
 */

const TABLES = [
  'hub',
  'permission',
  'role_bundle',
  'role_bundle_grant',
  'fixed_permission_policy',
  'setting',
  'reason_code',
] as const;

const INITIALIZE = 'select melarc.initialize_reference_data($1::jsonb) as report';
const FIXTURES = 'select melarc.add_reason_fixtures($1::jsonb) as report';

const PLAN = referenceSeedPlan();
const DOCUMENT = JSON.stringify(PLAN.payload);
const PLANNED = Object.fromEntries(
  Object.entries(PLAN.payload).map(([table, rows]) => [table, rows.length]),
);

const SEED_LABEL = { 'melarc.principal_type': 'SYSTEM', 'melarc.task_capability': 'seed' } as const;

type Counts = Record<(typeof TABLES)[number], number>;
const EMPTY = Object.fromEntries(TABLES.map((table) => [table, 0])) as Counts;

const countAll = (db: TestDatabase): Promise<Counts> =>
  withClient(db.urlFor('postgres'), async (client) => {
    const counts = {} as Counts;
    for (const table of TABLES) {
      counts[table] = Number(await scalar(client, `select count(*)::int from ${table}`));
    }
    return counts;
  });

/** Every row of the seven tables, as the administrator reads them: what a refused call must leave exactly as it was. */
const snapshot = (db: TestDatabase): Promise<Record<string, unknown[]>> =>
  withClient(db.urlFor('postgres'), async (client) => {
    const result: Record<string, unknown[]> = {};
    for (const table of TABLES) {
      result[table] = (await client.query(`select * from ${table} order by 1, 2`)).rows;
    }
    return result;
  });

/** A connection of `login`, in a transaction, with the settings applied; the transaction is rolled back at the end. */
async function inTransaction<T>(
  db: TestDatabase,
  login: Parameters<TestDatabase['urlFor']>[0],
  settings: Readonly<Record<string, string>>,
  work: (client: pg.Client) => Promise<T>,
): Promise<T> {
  return withClient(db.urlFor(login), async (client) => {
    await client.query('begin');
    try {
      for (const [name, value] of Object.entries(settings)) {
        await client.query('select set_config($1, $2, true)', [name, value]);
      }
      return await work(client);
    } finally {
      await client.query('rollback');
    }
  });
}

/** What the functions answer: the number of rows each table received. */
interface Report {
  readonly report: Readonly<Record<string, number>>;
}

interface Counters {
  readonly revision: number;
  readonly reduction_floor?: number;
  readonly minimum_revision?: number;
}

const initializeAs = (db: TestDatabase, login: Parameters<TestDatabase['urlFor']>[0]) =>
  withClient(db.urlFor(login), (client) => client.query<Report>(INITIALIZE, [DOCUMENT]));

/**
 * Whether nothing has been reduced: every bundle is at revision 1 and floor 1, and every fixed policy is at the revision `revisionOf`
 * says (its audience's) and floor 1.
 */
async function startsUnreduced(
  db: TestDatabase,
  revisionOf: (principalType: string) => number,
): Promise<boolean> {
  return withClient(db.urlFor('postgres'), async (client) => {
    const bundles = await client.query<Counters>(
      'select revision, reduction_floor from role_bundle',
    );
    const fixed = await client.query<Counters & { principal_type: string }>(
      'select principal_type, revision, minimum_revision from fixed_permission_policy',
    );
    return (
      bundles.rows.length > 0 &&
      fixed.rows.length === 2 &&
      bundles.rows.every((row) => row.revision === 1 && row.reduction_floor === 1) &&
      fixed.rows.every(
        (row) => row.revision === revisionOf(row.principal_type) && row.minimum_revision === 1,
      )
    );
  });
}

const failureOf = (promise: Promise<unknown>): Promise<pg.DatabaseError | undefined> =>
  promise.then(
    () => undefined,
    (error: unknown) => serverErrorIn(error),
  );

describe('the first initialization', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.drop();
  });

  // Control for everything below: the provisioning login, which holds no table privilege, fills an empty database by the function.
  // Nothing the caller sets is needed: the function sets the seed label itself for its own statements.
  it('fills an empty database from the provisioning login, in one call, and reports each table', async () => {
    const result = await initializeAs(database, PROVISIONING_ROLE);

    expect(result.rows[0]?.report).toEqual(PLANNED);
    expect(await countAll(database)).toEqual(PLANNED);
  });

  // Break caught: a function that takes a floor from the document, or leaves the revisions to chance. A bundle starts at revision 1 and
  // floor 1 whatever the document says; a fixed policy starts at the revision of the build that seeds (migration 0046), with floor 1.
  it('starts every bundle at revision 1 and floor 1, and every fixed policy at the build’s revision with floor 1', async () => {
    expect(
      await startsUnreduced(
        database,
        (type) => BUILD_FIXED_POLICY[type as keyof typeof BUILD_FIXED_POLICY] ?? 0,
      ),
    ).toBe(true);
  });

  // Break caught: the revision of a fixed policy ignored (a database seeded at the build's revision trailing it, which makes a reduction
  // end no session), or a payload that names none refused (the seed of 27 October 2026 named none and started at 1).
  it('takes the revision of a fixed policy from the document, and starts at 1 where it names none', async () => {
    const named = await createTestDatabase();
    const unnamed = await createTestDatabase();
    try {
      const payload = structuredClone(PLAN.payload) as Record<string, Record<string, unknown>[]>;
      for (const row of payload.fixed_permission_policy ?? []) row.revision = 5;
      await withClient(named.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(INITIALIZE, [JSON.stringify(payload)]),
      );
      expect(await startsUnreduced(named, () => 5)).toBe(true);

      const old = structuredClone(PLAN.payload) as Record<string, Record<string, unknown>[]>;
      old.fixed_permission_policy = (old.fixed_permission_policy ?? []).map((row) => ({
        principal_type: row.principal_type,
      }));
      await withClient(unnamed.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(INITIALIZE, [JSON.stringify(old)]),
      );
      expect(await startsUnreduced(unnamed, () => 1)).toBe(true);
    } finally {
      await named.drop();
      await unnamed.drop();
    }
  });

  it('ignores a floor the document names and a revision of a bundle, and a column it does not take', async () => {
    const doctored = await createTestDatabase();
    try {
      const payload = structuredClone(PLAN.payload) as Record<string, Record<string, unknown>[]>;
      for (const row of payload.role_bundle ?? []) {
        row.revision = 7;
        row.reduction_floor = 7;
      }
      for (const row of payload.fixed_permission_policy ?? []) {
        row.revision = 7;
        row.minimum_revision = 7;
      }
      await withClient(doctored.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(INITIALIZE, [JSON.stringify(payload)]),
      );
      // The bundles stay at the first revision and floor; the fixed policies take the revision named and ignore the floor named.
      expect(await startsUnreduced(doctored, () => 7)).toBe(true);
    } finally {
      await doctored.drop();
    }
  });

  // Break caught: a function that leaves the SYSTEM context and the seed capability set on the caller's transaction after it
  // returns, so that the statements that follow run under a label nobody gave them.
  it('puts back the context the caller had set', async () => {
    const fresh = await createTestDatabase();
    try {
      await withClient(fresh.urlFor(PROVISIONING_ROLE), async (client) => {
        await client.query('begin');
        await client.query("select set_config('melarc.principal_type', 'STAFF', true)");
        await client.query(INITIALIZE, [DOCUMENT]);
        expect(await scalar(client, "select current_setting('melarc.principal_type', true)")).toBe(
          'STAFF',
        );
        expect(
          await scalar(
            client,
            "select coalesce(nullif(current_setting('melarc.task_capability', true), ''), 'unset')",
          ),
        ).toBe('unset');
        await client.query('rollback');
      });
    } finally {
      await fresh.drop();
    }
  });
});

describe('a repeat, and a partly filled database', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
    await initializeAs(database, PROVISIONING_ROLE);
  });
  afterAll(async () => {
    await database.drop();
  });

  // Break caught: a second run that adds to what is there, or "completes" it. It refuses, names the first table with rows and how
  // many it holds, and every row is as it was.
  it('refuses a second initialization with SQLSTATE 55000, naming the table, and changes nothing', async () => {
    const before = await snapshot(database);

    const failure = await failureOf(initializeAs(database, PROVISIONING_ROLE));

    expect(failure?.code).toBe('55000');
    expect(failure?.table).toBe('hub');
    expect(failure?.detail).toBe(`rows=${String(PLANNED.hub)}`);
    expect(failure?.message).toMatch(/already initialized/);
    expect(await snapshot(database)).toEqual(before);
  });

  it('refuses the same call as many times as it is made', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await failureOf(initializeAs(database, PROVISIONING_ROLE)))?.code).toBe('55000');
    }
    expect(await countAll(database)).toEqual(PLANNED);
  });

  // Break caught: a partly filled database "completed" by a call that skips the table it finds filled. One filled table refuses the
  // whole call, after all seven were counted and before any was written: the others stay empty.
  it.each(TABLES)(
    'refuses when only %s has rows, and writes nothing to the others',
    async (table) => {
      const other = await createTestDatabase();
      try {
        // A row of the right shape for each table, written by the administrator (who bypasses row-level security).
        const rows: Record<(typeof TABLES)[number], string> = {
          hub: "insert into hub (id, name) values ('5eed0100-0000-4000-8000-0000000000aa', 'Elsewhere')",
          permission: "insert into permission (key, domain) values ('pickup.invented', 'pickup')",
          role_bundle:
            "insert into role_bundle (id, name, audience, privileged) values ('5eed0001-0000-4000-8000-0000000000aa', 'Invented', 'STAFF', false)",
          role_bundle_grant: `insert into permission (key, domain) values ('pickup.other', 'pickup');
           insert into role_bundle (id, name, audience, privileged) values ('5eed0001-0000-4000-8000-0000000000aa', 'Invented', 'STAFF', false);
           insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
           values ('5eed0001-0000-4000-8000-0000000000aa', 'pickup.other', 'all', 'any', 'A')`,
          fixed_permission_policy:
            "insert into fixed_permission_policy (principal_type) values ('VENDOR')",
          setting: `insert into setting (key, scope, value_type, value, unit, description)
           values ('invented_setting', 'COMPANY', 'string', '"x"', 'text', 'Invented')`,
          reason_code: `insert into reason_code (code, domain, label, attribution)
           values ('INVENTED', 'DELIVERY_FAILURE', 'Invented', 'MELARC')`,
        };
        await withClient(other.urlFor('postgres'), (admin) => admin.query(rows[table]));
        const before = await countAll(other);

        const failure = await failureOf(initializeAs(other, PROVISIONING_ROLE));

        expect(failure?.code).toBe('55000');
        // The first table, in the fixed order, that holds a row: the one that was filled, or the one the extra rows needed first.
        expect(TABLES.indexOf(failure?.table as (typeof TABLES)[number])).toBeLessThanOrEqual(
          TABLES.indexOf(table),
        );
        expect(await countAll(other)).toEqual(before);
      } finally {
        await other.drop();
      }
    },
  );
});

describe('a failure part-way leaves nothing and can be run again', () => {
  // Break caught: a function that commits what it wrote before a later table fails, or one that leaves a lock behind. A write to
  // the last table is refused by a trigger the test kit puts there; every table before it is rolled back with it, and once the
  // table is mended the same call fills the database.
  it('rolls back every table when the last one fails, and fills the database on the next run', async () => {
    const database = await createTestDatabase();
    const admin = await openAdmin(database);
    try {
      const broken = await admin.breakWrites('reason_code');

      const failure = await failureOf(initializeAs(database, PROVISIONING_ROLE));

      expect(failure?.code).toBe('P0001');
      expect(failure?.message).toMatch(/write refused by the test kit/);
      expect(await countAll(database)).toEqual(EMPTY);

      await broken.mend();
      const result = await initializeAs(database, PROVISIONING_ROLE);
      expect(result.rows[0]?.report).toEqual(PLANNED);
      expect(await countAll(database)).toEqual(PLANNED);
    } finally {
      await admin.close();
      await database.drop();
    }
  });

  // Break caught: a short insert that the function lets through. A document whose row is dropped would otherwise leave a catalogue
  // with a hole in it. (A row the table refuses is an error, not a short insert, so the count check is the second line.)
  it('refuses a document whose row a constraint refuses, with nothing written', async () => {
    const database = await createTestDatabase();
    try {
      const payload = structuredClone(PLAN.payload) as Record<string, Record<string, unknown>[]>;
      const last = payload.reason_code?.at(-1);
      if (last === undefined) throw new Error('the reference plan has no reason');
      last.domain = 'NOT_A_DOMAIN';
      const failure = await failureOf(
        withClient(database.urlFor(PROVISIONING_ROLE), (client) =>
          client.query(INITIALIZE, [JSON.stringify(payload)]),
        ),
      );
      expect(failure?.code).toBe('23514');
      expect(await countAll(database)).toEqual(EMPTY);
    } finally {
      await database.drop();
    }
  });
});

/** Waits until a session of the provisioning login is waiting on a lock inside the initialization. */
async function untilBlocked(admin: pg.Client): Promise<void> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const blocked = await admin.query(
      `select 1 from pg_stat_activity
        where usename = $1 and wait_event_type = 'Lock' and query like '%initialize_reference_data%'`,
      [PROVISIONING_ROLE],
    );
    if (blocked.rowCount !== 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no initialization was waiting on a lock');
}

describe('two initializations at once cannot both populate', () => {
  async function twoSessions(database: TestDatabase) {
    const first = clientFor(database.urlFor(PROVISIONING_ROLE));
    const second = clientFor(database.urlFor(PROVISIONING_ROLE));
    for (const client of [first, second]) client.on('error', () => undefined);
    await first.connect();
    await second.connect();
    const admin = clientFor(database.urlFor('postgres'));
    admin.on('error', () => undefined);
    await admin.connect();
    return {
      first,
      second,
      admin,
      end: async () => {
        await Promise.all(
          [first.end(), second.end(), admin.end()].map((end) => end.catch(() => undefined)),
        );
      },
    };
  }

  // Break caught: no lock between the check and the inserts, so that two transactions both see empty tables and both fill them.
  // The second waits for the first, then finds the tables filled, and refuses.
  it('makes the second wait for the first, and refuse once the first has committed', async () => {
    const database = await createTestDatabase();
    const sessions = await twoSessions(database);
    try {
      await sessions.first.query('begin');
      await sessions.first.query(INITIALIZE, [DOCUMENT]);
      await sessions.second.query('begin');
      const second = sessions.second.query(INITIALIZE, [DOCUMENT]).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );

      await untilBlocked(sessions.admin);
      // Nothing of the first is visible to anyone yet, and the second has not written anything.
      expect(await countAll(database)).toEqual(EMPTY);
      await sessions.first.query('commit');

      const outcome = await second;
      expect(outcome.ok).toBe(false);
      expect(serverErrorIn((outcome as { error: unknown }).error)?.code).toBe('55000');
      await sessions.second.query('rollback');
      expect(await countAll(database)).toEqual(PLANNED);
    } finally {
      await sessions.end();
      await database.drop();
    }
  });

  // Break caught: a lock that is not held to the end of the transaction, or one that a lock timeout cannot reach. A second call
  // that will not wait is ended by lock_timeout and writes nothing.
  it('ends a second call that will not wait with the lock timeout, and writes nothing', async () => {
    const database = await createTestDatabase();
    const sessions = await twoSessions(database);
    try {
      await sessions.first.query('begin');
      await sessions.first.query(INITIALIZE, [DOCUMENT]);
      await sessions.second.query('begin');
      await sessions.second.query("set local lock_timeout = '300ms'");

      const failure = await failureOf(sessions.second.query(INITIALIZE, [DOCUMENT]));

      expect(failure?.code).toBe('55P03');
      await sessions.second.query('rollback');
      await sessions.first.query('commit');
      expect(await countAll(database)).toEqual(PLANNED);
    } finally {
      await sessions.end();
      await database.drop();
    }
  });

  // The other side: the first one fails or is rolled back, and the second, which waited for it, fills the database, once.
  it('lets the second one run when the first is rolled back, and the database is filled once', async () => {
    const database = await createTestDatabase();
    const sessions = await twoSessions(database);
    try {
      await sessions.first.query('begin');
      await sessions.first.query(INITIALIZE, [DOCUMENT]);
      await sessions.second.query('begin');
      const second = sessions.second.query<Report>(INITIALIZE, [DOCUMENT]);

      await untilBlocked(sessions.admin);
      await sessions.first.query('rollback');

      expect((await second).rows[0]?.report).toEqual(PLANNED);
      await sessions.second.query('commit');
      expect(await countAll(database)).toEqual(PLANNED);
    } finally {
      await sessions.end();
      await database.drop();
    }
  });
});

describe('after the initialization, the initialization authority cannot append policy content (F02)', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
    await initializeAs(database, PROVISIONING_ROLE);
  });
  afterAll(async () => {
    await database.drop();
  });

  // The headline of F02. Reproduced on the migrations up to 0004, where this statement succeeded. The provisioning login asserts
  // the seed label by hand and adds a permission to an existing bundle: refused by the privilege, because it holds none.
  it('refuses a grant added to an existing bundle by the provisioning login with the seed label asserted', async () => {
    await inTransaction(database, PROVISIONING_ROLE, SEED_LABEL, async (client) => {
      const failure = await client
        .query(
          `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
           values ($1, 'pickup.request.create', 'all', 'any', 'A')`,
          [BUNDLE_IDS.opsStaff],
        )
        .catch((error: unknown) => error as pg.DatabaseError);
      expect((failure as pg.DatabaseError).code).toBe('42501');
      expect((failure as pg.DatabaseError).message).toMatch(
        /permission denied for table role_bundle_grant/,
      );
    });
  });

  // Break caught: a privilege on any of the seven left with the provisioning login: to insert, to read, to change or to remove.
  it.each(TABLES)('gives the provisioning login no privilege at all on %s', async (table) => {
    await withClient(database.urlFor('postgres'), async (admin) => {
      for (const privilege of [
        'SELECT',
        'INSERT',
        'UPDATE',
        'DELETE',
        'TRUNCATE',
        'REFERENCES',
        'TRIGGER',
      ]) {
        expect(
          await scalar<boolean>(
            admin,
            `select has_table_privilege('${PROVISIONING_ROLE}', 'public.${table}', '${privilege}')`,
          ),
          `${privilege} ${table}`,
        ).toBe(false);
        if (['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'].includes(privilege)) {
          expect(
            await scalar<boolean>(
              admin,
              `select has_any_column_privilege('${PROVISIONING_ROLE}', 'public.${table}', '${privilege}')`,
            ),
            `column ${privilege} ${table}`,
          ).toBe(false);
        }
      }
    });
  });

  it('refuses every statement on every table, under the seed label or not, by the privilege', async () => {
    for (const table of TABLES) {
      for (const settings of [SEED_LABEL, {}]) {
        await inTransaction(database, PROVISIONING_ROLE, settings, async (client) => {
          for (const statement of [
            `select count(*) from ${table}`,
            `delete from ${table}`,
            `truncate ${table}`,
          ]) {
            await client.query('savepoint attempt');
            expect(await sqlState(client, statement), `${table}: ${statement}`).toBe('42501');
            await client.query('rollback to savepoint attempt');
          }
        });
      }
    }
  });

  // GBT-E6 carried to the function. Break caught: EXECUTE left with PUBLIC, or given to the runtime or the base worker.
  it.each([API_RUNTIME_ROLE, WORKER_RUNTIME_ROLE] as const)(
    'refuses %s the initialization and the fixtures, by the privilege on the function',
    async (login) => {
      for (const statement of [
        "select melarc.initialize_reference_data('{}'::jsonb)",
        "select melarc.add_reason_fixtures('{}'::jsonb)",
      ]) {
        await inTransaction(database, login, SEED_LABEL, async (client) => {
          const failure = await client
            .query(statement)
            .catch((error: unknown) => error as pg.DatabaseError);
          expect((failure as pg.DatabaseError).code, statement).toBe('42501');
          expect((failure as pg.DatabaseError).message, statement).toMatch(
            /permission denied for function/,
          );
        });
      }
    },
  );

  it.each([API_RUNTIME_ROLE, WORKER_RUNTIME_ROLE] as const)(
    'refuses %s a grant added to an existing bundle, with the seed label asserted',
    async (login) => {
      await inTransaction(database, login, SEED_LABEL, async (client) => {
        expect(
          await sqlState(
            client,
            `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
             values ('${BUNDLE_IDS.opsStaff}', 'pickup.request.create', 'all', 'any', 'A')`,
          ),
        ).toBe('42501');
      });
    },
  );
});

describe('the functions, as the catalogue and the posture check see them', () => {
  let database: TestDatabase;
  const NAMES = ['initialize_reference_data', 'add_reason_fixtures'] as const;

  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.drop();
  });

  // Break caught: a definer function that runs with the caller's search_path, is owned by someone else, or is executable by anyone
  // but the one login that is meant to run it.
  it('are SECURITY DEFINER, owned by the owner role, with a fixed search_path, executable by the provisioning login alone', async () => {
    await withClient(database.urlFor('postgres'), async (admin) => {
      const { rows } = await admin.query<{
        proname: string;
        prosecdef: boolean;
        owner: string;
        proconfig: string[] | null;
        public_can: boolean;
        provisioning_can: boolean;
        api_can: boolean;
        worker_can: boolean;
        migration_can: boolean;
      }>(
        `select p.proname, p.prosecdef, pg_get_userbyid(p.proowner) as owner, p.proconfig,
                has_function_privilege('public', p.oid, 'EXECUTE') as public_can,
                has_function_privilege($1, p.oid, 'EXECUTE') as provisioning_can,
                has_function_privilege($2, p.oid, 'EXECUTE') as api_can,
                has_function_privilege($3, p.oid, 'EXECUTE') as worker_can,
                has_function_privilege('melarc_migration_elevated', p.oid, 'EXECUTE') as migration_can
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'melarc' and p.proname = any($4) order by p.proname`,
        [PROVISIONING_ROLE, API_RUNTIME_ROLE, WORKER_RUNTIME_ROLE, [...NAMES]],
      );
      expect(rows.map((row) => row.proname)).toEqual([...NAMES].toSorted());
      for (const row of rows) {
        expect(row.prosecdef, row.proname).toBe(true);
        expect(row.owner, row.proname).toBe('melarc_owner');
        expect(row.proconfig, row.proname).toEqual(['search_path=pg_catalog, pg_temp']);
        expect(row.public_can, row.proname).toBe(false);
        expect(row.provisioning_can, row.proname).toBe(true);
        expect(row.api_can, row.proname).toBe(false);
        expect(row.worker_can, row.proname).toBe(false);
      }
    });
  });

  it('are the whole of the allow-list, and the catalogue holds', async () => {
    // The two seed functions, the one function of migration 0017 that the seed takes its exclusive policy locks with (S0.27), and the
    // four of migration 0019 that the bootstrap seed and the resume command are (S0.30; bootstrap-functions.db.test.ts).
    expect(APPROVED_DEFINER_EXECUTE[PROVISIONING_ROLE]?.toSorted()).toEqual(
      [
        ...NAMES.map((name) => `melarc.${name}`),
        'melarc.lock_policy_keys',
        'melarc.bootstrap_status',
        'melarc.seed_bootstrap_administrators',
        'melarc.bootstrap_identity_state',
        'melarc.resume_bootstrap_identity',
        // S0.47 (migration 0034): the non-production vendor fixture's one entry point.
        'melarc.add_vendor_fixture',
        // S0.53 (migration 0040): the non-production rider fixture's one entry point.
        'melarc.add_rider_fixture',
        // S1.4 (migration 0042): the launch hub's service zones and settings.
        'melarc.seed_hub_configuration',
      ].toSorted(),
    );
    // And the runtime's: the read of a credential hash for the authentication capability (migration 0016), the facts of a second factor
    // for a staff read (0027) and the lock and facts of an identity for the two mutations that act on them (0029, S0.36), and the two
    // authentication-only readers of a secret column (0031, F01 of 23 October 2026: a session by its token hash, a factor's sealed seed).
    // A definer function added to either list is a reviewed line here, and no other login is on the list.
    expect(APPROVED_DEFINER_EXECUTE[API_RUNTIME_ROLE]).toEqual([
      'melarc.staff_credential_hash',
      'melarc.staff_reset_facts',
      'melarc.staff_locked_facts',
      'melarc.session_by_token_hash',
      'melarc.mfa_factor_sealed_seed',
      'melarc.use_trusted_browser',
      'melarc.trusted_browser_id_for',
      // S0.47 (migration 0034): the vendor's secret hash and browser for the authentication capability, a secret's facts for the reads,
      // and the lock and facts of an account for the administrators' acts.
      'melarc.vendor_secret_hash',
      'melarc.vendor_device_by_credential',
      'melarc.vendor_credential_facts',
      'melarc.vendor_locked_facts',
      // S0.53 (migration 0040): the rider's PIN hash and device key for the authentication capability, and the facts and lock of a rider
      // for the officers' device acts.
      'melarc.rider_pin_hash',
      'melarc.rider_active_device',
      'melarc.rider_locked_facts',
      // S1.26 (migration 0068): the two narrow operations of the rider's count.
      'melarc.collection_handshake_type',
      'melarc.promote_collected_sender',
      // S1.27 (migration 0070): the five operations of the collection handshake.
      'melarc.handshake_issue',
      'melarc.handshake_verify',
      'melarc.handshake_sms_fallback',
      'melarc.handshake_override',
      'melarc.handshake_resolve',
      // S1.29 (migration 0071): the vendor's dispute of a collection.
      'melarc.dispute_collection',
      // S1.28 (migration 0073): the one read of a hub's door wait, for the rider's failure key.
      'melarc.rider_door_wait_minutes',
      // S1.11 (migration 0080): the derivation of the scope of the evidence of a stop.
      'melarc.evidence_pickup_stop_scope',
      // S1.28 and OB-S1-51: the outbox envelopes of the rider's failure and short count.
      'melarc.failure_envelope',
      'melarc.shortfall_envelope',
      // D-D5 (migration 0099): the outbox envelope of a count above the booking.
      'melarc.over_count_envelope',
      // D-A10 (migration 0088): Ops's exception for the day the camera fails, once for a stop and before its count.
      'melarc.authorise_parcel_photo_exception',
      // S1.32 and S1.33 (migrations 0093 and 0094): what a counted intake carries beyond the columns the login can read (the declaration, the photos), and the commit of the count.
      'melarc.hub_intake_after_count',
      'melarc.commit_blind_count',
      // S1.34 (migration 0096): the receiver's condition and Senior Ops's adjudication, each written with the move of the intake.
      'melarc.record_intake_condition',
      'melarc.adjudicate_discrepancy',
      // Run D, S1.35b (migration 0103): the handover's opening of a photo intake's parcels.
      'melarc.open_intake_parcels',
      // Run D, S1.35b (migration 0104): the check-in of a photo intake's parcels (the tap and the find, the finish, the extra) and a senior's correction of a count or a check-in.
      'melarc.record_parcel_arrival',
      'melarc.finish_check_in',
      'melarc.add_extra_parcel',
      'melarc.correct_intake_count',
      // Run D, S1.35b (migration 0106): the display names of the vendor, the rider and the officers of the intakes the caller may see.
      'melarc.receiving_names',
      // SLICE-008, Milestone C (migration 0145, S8.17): the state of the account allowance for the derived eligibility of a vendor, never a row of it.
      'melarc.vendor_allowance_state_for_eligibility',
      // SLICE-008, Milestone D (migration 0150, S8.21): the holds of a suspension, one for each non-terminal order of the suspended vendor.
      'melarc.create_vendor_suspension_holds',
      'melarc.vendor_hold_hub',
      'melarc.vendor_security_hold_open',
      // D-08-13 (migration 0175): whether a vendor is under an open security hold, for the booking that refuses it.
      'melarc.vendor_booking_hold_open',
      // D-08-09 (migration 0189): whether a walk-in sender is blocked from booking in a hub, for the booking that refuses it.
      'melarc.ad_hoc_sender_booking_block_open',
      // SLICE-008, Milestone D (migration 0155, S8.23): the notices of an escalation, for the item just escalated.
      'melarc.record_escalation_notices',
      // Run D, S1.35b (migration 0107): the queue by run, the missing parcels and the codes of runs.
      'melarc.receiving_runs',
      'melarc.missing_parcels',
      'melarc.receiving_run_codes',
      // S1.36 (migration 0110): what an order is made from, the order with its first commitment, and the confirmation of the orders that waited for a parcel.
      'melarc.itemization_source',
      'melarc.itemize_order',
      'melarc.freeze_orders',
      // S1.38 (migration 0112): the facts of a close, the close and the vendor's summary of a closed intake.
      'melarc.intake_close_facts',
      'melarc.close_intake',
      'melarc.intake_summary',
      'melarc.reopen_intake',
      // S1.39 (migration 0113): the portion of a locked price, the request and the decision of a payer correction and the payer edit before the freeze.
      'melarc.payer_portion',
      'melarc.request_payer_correction',
      'melarc.decide_payer_correction',
      'melarc.amend_request_payer',
      // S1.39g (migrations 0129 to 0135): who pays an order now, the price and the terms in force (the vendor reads the public result through them and never the record), the older changes of an order, the terms a change proposes, the request and the decision of a change of where an order goes, the names of a change and the notices it wrote.
      'melarc.order_payer_arrangement',
      'melarc.order_price_in_force',
      'melarc.order_terms_in_force',
      'melarc.order_terms_adjustments',
      'melarc.order_terms_proposed',
      'melarc.request_order_terms_change',
      'melarc.decide_order_terms_change',
      'melarc.terms_change_names',
      'melarc.order_change_notices',
      // Stage 7 (migrations 0114 and 0115): the worklist, the counts and the assessment of a close (no money in any of them), the names a correction shows, the amendment and the
      // reversal of an arrival, and the preview of a price.
      'melarc.intake_worklist',
      'melarc.intake_progress',
      'melarc.intake_closure_assessment',
      'melarc.correction_names',
      'melarc.amend_order',
      'melarc.reverse_order_arrival',
      'melarc.payer_preview',
      // The review of 20 November 2026 (migration 0118): the lock on the request's payer arrangement taken before the payer is calculated, and the condition on the evidence an order cites, asked before the order is made.
      'melarc.hold_request_payer',
      'melarc.evidence_citable',
      // The intakes closed with the approved exception that still have work left (OB-S1-151).
      'melarc.closed_intake_exceptions',
      // What a vendor is told of the parcel of its own order (migration 0122, D-S7-4).
      'melarc.vendor_order_parcel_state',
      // Whether a vendor waits for a senior officer (migration 0123, D-S7-7).
      'melarc.intake_senior_needed',
      // The correction of the recipient of a confirmed order (migration 0124, D-S7-1).
      'melarc.correct_order_recipient',
      'melarc.order_recipient_corrected_here',
      // The mark of a parcel the officer is waiting on the vendor's details for (migration 0126, D-S7-12).
      'melarc.set_parcel_vendor_wait',
      // SLICE-008, Milestone A (migrations 0137, 0140, 0142): the choice of a credential's delivery channel at an approval, the names on the applications of the caller's hubs, and the cleanup a rejection owes.
      'melarc.choose_vendor_delivery_channel',
      'melarc.vendor_organization_names',
      // SLICE-009 (migration 0158): the names of the maker and the decider of the rider applications the caller may see, read-only.
      'melarc.rider_application_names',
      // SLICE-009, Milestone B (migration 0162): whether a rider holds a pickup run in progress, one boolean, for the officers who read riders and stand them.
      'melarc.rider_holds_run',
      'melarc.rider_standing_runs',
      // SLICE-001 Stage 5, 1c (migration 0182; D-CL2): whether a custody handover of a run took parcels, whichever party took them, one boolean, for a caller whose own read shows the run.
      'melarc.run_custody_parcels_taken',
      'melarc.end_vendor_outstanding_credentials',
      // SLICE-009, Milestone C (migration 0164): what a suspension and an offboarding of a staff member judge, and the cleanup an offboarding owes.
      'melarc.staff_standing_facts',
      'melarc.end_staff_outstanding_credentials',
      // SLICE-009, Milestone D (migration 0168): the history of a person's bundle changes, by name, as the caller reads it.
      'melarc.staff_bundle_changes',
      // The review of 6 December 2026, finding 1 (migration 0170): whether the person holds a proven authenticator, asked by the guard of the bundle change for the identity the approval has locked.
      'melarc.staff_has_active_factor',
      // SLICE-002, task A2 (migration 0172): whether the current rider holds the call of an order, one boolean, for the policies of the confirmation and the attempt.
      'melarc.rider_holds_call',
      // SLICE-002, task B1 (migration 0194): the call card, and the recipient's call before dispatch.
      'melarc.delivery_cards',
      'melarc.record_recipient_call',
      // SLICE-002, task C1 (migration 0203): the planning of a delivery run.
      'melarc.ready_pool',
      'melarc.lock_delivery_orders',
      'melarc.create_delivery_run',
      'melarc.lock_delivery_run',
      'melarc.set_delivery_stop_order',
      'melarc.assign_delivery_rider',
      'melarc.rider_day_pickups',
      // SLICE-002, task C4 (migration 0205): readiness, the motorcycle, the release, the rider's plan and its reorder; each judges its caller first.
      'melarc.rider_readiness_failures',
      'melarc.record_rider_readiness',
      'melarc.report_motorcycle',
      'melarc.clear_motorcycle_report',
      'melarc.release_delivery_run',
      'melarc.rider_draft_runs',
      'melarc.rider_draft_stops',
      'melarc.rider_is_assigned_to_run',
      'melarc.lock_my_delivery_run',
      'melarc.reorder_my_delivery_stops',
      // SLICE-002, task C2 (migration 0207): the changes of a draft, under the key that builds runs.
      'melarc.add_delivery_stops',
      'melarc.remove_delivery_stops',
      'melarc.transfer_delivery_stops',
      'melarc.cancel_delivery_run',
      'melarc.reopen_delivery_run',
      // SLICE-002, task B6 (migration 0208): the facts a parcel not reached is judged on, and who is calling; each judges its caller first.
      'melarc.carry_facts',
      'melarc.claim_recipient_call',
      // SLICE-002, task D1 (migration 0210): the blockers of a draft, the approval of its load and its withdrawal; each judges its caller first.
      'melarc.delivery_run_blockers',
      'melarc.approve_delivery_run_load',
      'melarc.withdraw_load_approval',
      // SLICE-002, the repair pass (migration 0211): whether the day of an approval has ended, and the digest of the facts an approval is asked with.
      'melarc.approval_is_expired',
      'melarc.delivery_run_review',
      // SLICE-002, task D2 (migration 0213): the receipt of an approved load.
      'melarc.receive_delivery_run_load',
      'melarc.rider_load_approval',
      'melarc.lock_run_for_receipt',
      'melarc.report_load_discrepancy',
      'melarc.resolve_load_discrepancy',
      'melarc.recall_delivery_run_load',
      'melarc.receipt_recorder_display',
      'melarc.day_has_ended',
      'melarc.next_service_day',
      'melarc.append_delivery_commitment',
      'melarc.expire_delivery_drafts',
      'melarc.add_order_contact',
      'melarc.end_order_contact',
      'melarc.list_order_contacts',
      'melarc.reschedule_judgement',
      'melarc.apply_routine_reschedule',
      'melarc.list_delivery_commitments',
      'melarc.revise_delivery_commitment',
      // SLICE-002, the Batch 5 corrections (migrations 0220 to 0222).
      'melarc.call_made_by_rider',
      'melarc.call_record_after',
      'melarc.confirm_order_contact',
      'melarc.decide_location_change',
      'melarc.list_location_changes',
      // SLICE-002, tasks B9, B2 and B3 (migrations 0226 and 0227).
      'melarc.list_held_parcels',
      'melarc.record_hold_follow_up',
      'melarc.escalate_recipient_confirmation',
      'melarc.decide_hold_extension',
      'melarc.record_contact_instruction',
      'melarc.record_vendor_hold_instruction',
      'melarc.apply_contact_instruction',
      'melarc.reinstate_refused_confirmation',
      'melarc.order_contact_exception',
      'melarc.official_number_unreached',
      'melarc.start_delivery_run',
      'melarc.delivery_card_originals',
      // SLICE-002, task B8 (migration 0232): an officer's early send of the morning text and the read of what became of it.
      'melarc.request_morning_notice',
      'melarc.read_morning_notice',
      // SLICE-002, Batch 14, item 05 (migration 0255): whether an officer's early send would be accepted now, judged as the read of the text is.
      'melarc.morning_text_may_go_now',
      // SLICE-002, Batch 14, item 06 (migration 0256): the facts a checker decides a change of terms on, for the change's own order (judged as the names of a change are).
      'melarc.terms_change_decision_facts',
      // SLICE-002, Batch 14's repairs, C2 (migration 0260): the change that waits for the recipient's agreement on a held parcel, told to the staff who read the record (judged as the read of the record is).
      'melarc.agreement_follow_up_of',
      'melarc.lock_change_for_agreement',
      'melarc.record_terms_agreement',
      // SLICE-002, the review of PR #158, finding 1 (migration 0266): the record of the recipient's agreement to a payer correction, its lock and the facts of the decision.
      // SLICE-002, the review of PR #158, finding 3 (migration 0267): who answered a call that agreed nothing.
      'melarc.record_call_speaker',
      'melarc.lock_correction_for_agreement',
      'melarc.record_correction_agreement',
      'melarc.payer_correction_decision_facts',
      // SLICE-002, task B10 (migration 0233): the queue's facts and its search.
      'melarc.recipient_queue_facts',
      'melarc.search_recipient_calls',
      // SLICE-002, Batch 8 A5 (migration 0238): the call's state in effect.
      'melarc.call_state_in_effect',
      // SLICE-002, Batch 12, finding A (migration 0244): whether a held record names nothing for Ops to decide.
      'melarc.undated_hold',
      // SLICE-002, Batch 12, finding F1 (migration 0245): the revision of a parcel as the pool shows it.
      'melarc.order_planning_revision',
      // SLICE-002, Batch 12, finding B (migration 0246): whether the rider that holds the call of an order holds it on a run.
      'melarc.rider_holds_call_on_run',
      // SLICE-002, Batch 13, A2 (migration 0248): the judgement of a held parcel's one extension for a page of the holding area.
      'melarc.hold_extension_offers',
    ]);
    // And the notification lane's, through its grant set and through the worker login that inherits it (the check asks both): the one operation that tells a
    // handshake its code was accepted by the provider (0070), and the one that gives the lane the number a fallback code is texted to (0073, F-23).
    expect(APPROVED_DEFINER_EXECUTE[WORKER_NOTIFICATION_ROLE]).toEqual([
      'melarc.handshake_mark_delivered',
      // Stage 5, 7b (migration 0199, D-CL14): the one that tells a handshake the text of its code could not be sent.
      'melarc.handshake_mark_code_text_not_sent',
      'melarc.notification_handshake_number',
      // Run K (migrations 0131, 0134): the party's own notice and whether it is still true, asked at every attempt.
      'melarc.notification_party_notice',
      // SLICE-008 (migration 0155, S8.23): the destination of a notice of an escalation, for the one envelope the lane is working on.
      'melarc.notification_escalation_notice',
      // SLICE-002, B3 (migration 0227): the reference, the sender's business phone and whether a contact notice is still worth sending.
      'melarc.notification_contact_notice',
      // SLICE-002, B8 (migration 0232): the recipient's text before delivery, for the one envelope the lane is working on.
      'melarc.notification_recipient_notice',
    ]);
    // And the failure backstop's (S1.28, migration 0084): the one operation that escalates the failures left undecided beyond their hub's threshold, executable by its
    // capability role alone and, through it, by the worker login that inherits it.
    expect(APPROVED_DEFINER_EXECUTE[WORKER_PICKUP_BACKSTOP_ROLE]).toEqual([
      'melarc.failure_backstop_escalate',
    ]);
    // And the day-end lane's (SLICE-002, task C5, migration 0217): the one operation that expires the drafts whose operating day has ended.
    expect(APPROVED_DEFINER_EXECUTE[WORKER_DELIVERY_DAY_END_ROLE]).toEqual([
      'melarc.expire_delivery_drafts',
      'melarc.hold_clock_run',
      'melarc.send_recipient_notices',
    ]);
    // And the session standing check's (D-09-23, migration 0181): the one read-only count of the sessions that outlived their person, executable by its capability role alone and,
    // through it, by the worker login that inherits it.
    expect(APPROVED_DEFINER_EXECUTE[WORKER_SESSION_STANDING_CHECK_ROLE]).toEqual([
      'melarc.sessions_outliving_access',
    ]);
    // And the delivery state gauges' (SLICE-002, the owner's decision 6 of 22 December 2026, migration 0265): the one read-only count of the cases still outstanding on the delivery day, executable by its
    // capability role alone and, through it, by the worker login that inherits it.
    expect(APPROVED_DEFINER_EXECUTE[WORKER_DELIVERY_STATE_GAUGES_ROLE]).toEqual([
      'melarc.delivery_cases_outstanding',
    ]);
    // The worker login holds the lanes' operations and the check's read through the roles it inherits.
    expect(APPROVED_DEFINER_EXECUTE[WORKER_RUNTIME_ROLE]).toEqual([
      'melarc.handshake_mark_delivered',
      'melarc.handshake_mark_code_text_not_sent',
      'melarc.notification_handshake_number',
      'melarc.notification_party_notice',
      'melarc.notification_escalation_notice',
      'melarc.notification_contact_notice',
      'melarc.notification_recipient_notice',
      'melarc.failure_backstop_escalate',
      'melarc.expire_delivery_drafts',
      'melarc.hold_clock_run',
      'melarc.send_recipient_notices',
      'melarc.sessions_outliving_access',
      'melarc.delivery_cases_outstanding',
    ]);
    expect(Object.keys(APPROVED_DEFINER_EXECUTE).toSorted()).toEqual(
      [
        API_RUNTIME_ROLE,
        PROVISIONING_ROLE,
        WORKER_NOTIFICATION_ROLE,
        WORKER_PICKUP_BACKSTOP_ROLE,
        WORKER_DELIVERY_DAY_END_ROLE,
        WORKER_SESSION_STANDING_CHECK_ROLE,
        WORKER_DELIVERY_STATE_GAUGES_ROLE,
        WORKER_RUNTIME_ROLE,
      ].toSorted(),
    );
    const violations = await withClient(database.urlFor('postgres'), (client) =>
      catalogViolations(client),
    );
    expect(violations).toEqual([]);
  });

  // Break caught: an allow-list that is decoration. Without it the provisioning login is reported as able to run a definer
  // function; with it the same login is clean. And the runtime, given EXECUTE, is reported at once.
  it('make the posture check report the login that may execute them unless the allow-list names them', async () => {
    await withClient(database.urlFor('postgres'), async (admin) => {
      const posture = async (role: string, allowed: unknown) =>
        (
          await admin.query<Record<string, unknown>>(ROLE_POSTURE_SQL, [
            role,
            JSON.stringify(allowed),
          ])
        ).rows[0];
      expect(unsafeFlags((await posture(PROVISIONING_ROLE, {})) ?? {})).toEqual([
        'can_execute_definer',
      ]);
      expect(
        unsafeFlags((await posture(PROVISIONING_ROLE, APPROVED_DEFINER_EXECUTE)) ?? {}),
      ).toEqual([]);
      const [role, allowed] = rolePostureParameters(PROVISIONING_ROLE);
      expect(unsafeFlags((await posture(String(role), JSON.parse(allowed))) ?? {})).toEqual([]);

      await admin.query('begin');
      try {
        await admin.query(
          `grant execute on function melarc.initialize_reference_data(jsonb) to ${API_RUNTIME_ROLE}`,
        );
        expect(
          unsafeFlags((await posture(API_RUNTIME_ROLE, APPROVED_DEFINER_EXECUTE)) ?? {}),
        ).toEqual(['can_execute_definer']);
        const violations = await catalogViolations(admin);
        expect(violations).toContainEqual(
          expect.stringMatching(
            /role melarc_api_runtime is not a safe runtime identity: can_execute_definer/,
          ),
        );
      } finally {
        await admin.query('rollback');
      }
    });
  });
});

describe('the reason fixtures function', () => {
  let database: TestDatabase;
  const FIXTURE_DOCUMENT = JSON.stringify(fixturePlan().payload);

  beforeAll(async () => {
    database = await createTestDatabase();
    await initializeAs(database, PROVISIONING_ROLE);
  });
  afterAll(async () => {
    await database.drop();
  });

  const reason = (code: string) => ({ ...(fixturePlan().payload.reason_code?.[0] ?? {}), code });

  // Break caught: a second way to write the reason table that takes any code. The function writes FIXTURE_ codes and nothing else,
  // and a code that merely looks like the prefix (the underscore is not a wildcard) is refused.
  it.each([
    ['a real reason code', 'SESSION_SECURITY_CONCERN_TWO'],
    ['a code without the prefix', 'ANOTHER_REASON'],
    ['a code that only resembles the prefix', 'FIXTUREX_ODD'],
    ['a code in lower case', 'fixture_lower'],
  ])('refuses %s, and writes nothing', async (_label, code) => {
    const before = await countAll(database);
    const failure = await failureOf(
      withClient(database.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(FIXTURES, [JSON.stringify({ reason_code: [reason(code)] })]),
      ),
    );
    expect(failure?.code).toBe('22023');
    expect(await countAll(database)).toEqual(before);
  });

  it.each([
    ['a document with another table in it', { reason_code: [reason('FIXTURE_X')], hub: [] }],
    ['a document with no rows', { reason_code: [] }],
    ['a document without the reason table', {}],
    ['a list', [reason('FIXTURE_X')]],
  ])('refuses %s', async (_label, document) => {
    const failure = await failureOf(
      withClient(database.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(FIXTURES, [JSON.stringify(document)]),
      ),
    );
    expect(failure?.code).toBe('22023');
  });

  // Break caught: the fixtures function run at a snapshot taken before it waited for the table lock, which would count the fixtures
  // already there as they were before another call committed. It has the initialization's guard: read committed only.
  it.each(['repeatable read', 'serializable'])(
    'refuses to run at %s isolation, and writes nothing',
    async (level) => {
      const before = await countAll(database);
      const failure = await failureOf(
        withClient(database.urlFor(PROVISIONING_ROLE), async (client) => {
          await client.query(`begin isolation level ${level}`);
          try {
            await client.query(FIXTURES, [FIXTURE_DOCUMENT]);
          } finally {
            await client.query('rollback');
          }
        }),
      );
      expect(failure?.code).toBe('25000');
      expect(failure?.message).toMatch(/read committed/);
      expect(await countAll(database)).toEqual(before);
    },
  );

  it('adds the fixtures once, beside the seeded reasons, and refuses a second time', async () => {
    const before = await countAll(database);

    const result = await withClient(database.urlFor(PROVISIONING_ROLE), (client) =>
      client.query<Report>(FIXTURES, [FIXTURE_DOCUMENT]),
    );

    expect(result.rows[0]?.report).toEqual({ reason_code: REASON_FIXTURES.length });
    expect(await countAll(database)).toEqual({
      ...before,
      reason_code: before.reason_code + REASON_FIXTURES.length,
    });
    const failure = await failureOf(
      withClient(database.urlFor(PROVISIONING_ROLE), (client) =>
        client.query(FIXTURES, [FIXTURE_DOCUMENT]),
      ),
    );
    expect(failure?.code).toBe('55000');
    expect(failure?.table).toBe('reason_code');
    expect(failure?.detail).toBe(`rows=${String(REASON_FIXTURES.length)}`);
  });
});

describe('what the functions refuse in the call itself', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(async () => {
    await database.drop();
  });

  const call = (document: string, before?: string) =>
    withClient(database.urlFor(PROVISIONING_ROLE), async (client) => {
      if (before !== undefined) {
        await client.query('begin');
        await client.query(before);
      }
      return client.query(INITIALIZE, [document]);
    });

  // Break caught: a document the function reads loosely: a table it does not know, a table left out, an empty table, or no object.
  it.each([
    ['a document that is not an object', '[]'],
    [
      'a document with a table that is not part of it',
      JSON.stringify({ ...PLAN.payload, audit_event: [{}] }),
    ],
    [
      'a document without one of the seven tables',
      JSON.stringify({ ...PLAN.payload, hub: undefined }),
    ],
    ['a document with an empty table', JSON.stringify({ ...PLAN.payload, hub: [] })],
    [
      'a document whose table is not an array',
      JSON.stringify({ ...PLAN.payload, hub: { id: 'x' } }),
    ],
    ['no document at all', 'null'],
  ])('refuses %s, with SQLSTATE 22023 and nothing written', async (_label, document) => {
    const failure = await failureOf(call(document));
    expect(failure?.code).toBe('22023');
    expect(await countAll(database)).toEqual(EMPTY);
  });

  // Break caught: the function run at a snapshot taken before it waited for another initialization's locks, which would count the
  // tables as they were before that one committed.
  it.each(['repeatable read', 'serializable'])('refuses to run at %s isolation', async (level) => {
    const failure = await failureOf(
      withClient(database.urlFor(PROVISIONING_ROLE), async (client) => {
        await client.query(`begin isolation level ${level}`);
        try {
          await client.query(INITIALIZE, [DOCUMENT]);
        } finally {
          await client.query('rollback');
        }
      }),
    );
    expect(failure?.code).toBe('25000');
    expect(await countAll(database)).toEqual(EMPTY);
  });
});
