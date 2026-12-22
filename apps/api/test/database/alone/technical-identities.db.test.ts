// Runs alone: it tries, as each technical login, to change roles and server settings, which must be refused; a regression that let one through would change what every database of the server shares.
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { INERT_DEADLINES } from '../../../src/platform/config/inert-config.js';
import { API_RUNTIME_ROLE } from '../../../src/platform/config/load-config.js';
import { createPool } from '../../../src/platform/database/database.module.js';
import { DatabaseService } from '../../../src/platform/database/database.service.js';
import {
  PROVISIONING_ROLE,
  WORKER_CREDENTIAL_DELIVERY_ROLE,
  WORKER_EVIDENCE_VALIDATION_ROLE,
  WORKER_NOTIFICATION_ROLE,
  WORKER_DELIVERY_DAY_END_ROLE,
  WORKER_PICKUP_BACKSTOP_ROLE,
  WORKER_RUNTIME_ROLE,
  WORKER_SESSION_STANDING_CHECK_ROLE,
  WORKER_DELIVERY_STATE_GAUGES_ROLE,
} from '../../../src/platform/database/technical-roles.js';
import { ReadinessRegistry } from '../../../src/platform/health/readiness.registry.js';
import { ShutdownRegistry } from '../../../src/platform/lifecycle/shutdown.registry.js';
import { CapturedLogs } from '../../../src/test-support/captured-logs.js';
import { OWNER_ROLE } from '../../../src/tools/database/provisioning.js';
import { MIGRATION_ROLE } from '../../../src/tools/database/safety.js';
import {
  applyContextFixture,
  applyFixture,
  seedContextRecords,
  seedNotes,
} from '../support/rls-fixture.js';
import { databaseRuntime } from '../support/runtime.js';
import {
  clientFor,
  createTestDatabase,
  scalar,
  sqlState,
  withClient,
  type Login,
  type TestDatabase,
} from '../support/test-database.js';

/** SQLSTATE 42501: insufficient_privilege. */
const REFUSED = '42501';

const LOGINS = [API_RUNTIME_ROLE, WORKER_RUNTIME_ROLE, PROVISIONING_ROLE] as const;
type RuntimeLogin = (typeof LOGINS)[number] & Login;

const ACCESSORS = [
  'melarc.principal_type()',
  'melarc.hub_scope_mode()',
  'melarc.authorized_hub_ids()',
  'melarc.current_vendor_organization_id()',
  'melarc.current_rider_id()',
  'melarc.task_capability()',
  'melarc.scope_probe_id()',
  'melarc.current_principal_id()',
] as const;

let database: TestDatabase;
const connected = new Map<RuntimeLogin, pg.Client>();

beforeAll(async () => {
  database = await createTestDatabase();
  await applyFixture(database);
  await applyContextFixture(database);
  await seedNotes(database);
  await seedContextRecords(database);
  for (const login of LOGINS) {
    const client = clientFor(database.urlFor(login), { connectionTimeoutMillis: 5_000 });
    await client.connect();
    connected.set(login, client);
  }
});

afterAll(async () => {
  for (const client of connected.values()) await client.end();
  await database.drop();
});

const as = (login: RuntimeLogin): pg.Client => {
  const client = connected.get(login);
  if (client === undefined) throw new Error(`no connection for ${login}`);
  return client;
};

/**
 * The attempts of SECURITY_DESIGN.md section 14.6 and the Family J rows that apply to every runtime-class login,
 * executed as each actual login: what counts is what the database refuses, not what a role's attributes say it should.
 */
describe.each(LOGINS)('the login %s', (login) => {
  // GBT-J16. Break caught: the posture check refusing a login that is configured as designed, which would stop the
  // process it is for from starting; or being run against nothing. Each login passes the check of its own readiness, as
  // itself, with the grants the migrations gave it (the refusal of a login that is not is tested with probe roles).
  it('passes the posture check of its own readiness', async () => {
    const shutdown = new ShutdownRegistry();
    const service = new DatabaseService(
      createPool({ url: database.urlFor(login), poolMax: 1, deadlines: INERT_DEADLINES }),
      new CapturedLogs().logger,
      shutdown,
      new ReadinessRegistry(),
      databaseRuntime(database.urlFor(login), 1),
    );
    try {
      await expect(service.check()).resolves.toBeUndefined();
    } finally {
      await shutdown.closeAll();
    }
  });

  // Control for everything below: the login connects as itself, and can use the accessors every policy reads. Without
  // it, a login that could do nothing at all would pass every refusal.
  it('connects as itself and can use every accessor of the security context', async () => {
    const client = as(login);
    expect(await scalar(client, 'select current_user')).toBe(login);
    for (const accessor of ACCESSORS) {
      expect(await sqlState(client, `select ${accessor}`)).toBeUndefined();
    }
    expect(await scalar(client, 'select melarc.principal_type()')).toBe('NONE');
    expect(await scalar(client, 'select melarc.task_capability()')).toBe('NONE');
  });

  // Break caught: the login being a privileged one: a superuser, a bypass of row-level security, a creator of
  // databases or roles, a member of the owner or the migration identity, or an owner itself (GBT-J1, J3, J4). The only
  // memberships any of them has are the delivery worker's seven capability roles (S0.18, S1.12a, S1.11, S1.28, SLICE-002 task C5, D-09-23, the delivery state gauges), tested for what they are further down.
  it('is not the database owner, a superuser, a bypass role or a member of any role but its own capability', async () => {
    const { rows } = await as(login).query(
      `select r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
              pg_has_role(current_user, $1, 'MEMBER') as member_of_owner,
              pg_has_role(current_user, $2, 'MEMBER') as member_of_migration,
              (select count(*) from pg_auth_members m where m.member = r.oid)::int as memberships,
              (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) as database_owner,
              (select count(*) from pg_class where relowner = r.oid)::int as owned_relations,
              (select count(*) from pg_proc where proowner = r.oid)::int as owned_functions,
              (select count(*) from pg_namespace where nspowner = r.oid)::int as owned_schemas,
              current_setting('is_superuser') as is_superuser
         from pg_roles r where r.rolname = current_user`,
      [OWNER_ROLE, MIGRATION_ROLE],
    );
    expect(rows).toEqual([
      {
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        member_of_owner: false,
        member_of_migration: false,
        memberships: login === WORKER_RUNTIME_ROLE ? 7 : 0,
        database_owner: OWNER_ROLE,
        owned_relations: 0,
        owned_functions: 0,
        owned_schemas: 0,
        is_superuser: 'off',
      },
    ]);
  });

  // Break caught: any way for the login to change a table, a schema or an accessor function, or to create what it would
  // then own (GBT-J1 and J16). Replacing an accessor would let it choose what every policy believes the context to be.
  it.each([
    ['ALTER TABLE', 'alter table rls_fixture.notes add column extra integer'],
    ['DISABLE ROW LEVEL SECURITY', 'alter table rls_fixture.notes disable row level security'],
    ['DROP TABLE', 'drop table rls_fixture.notes'],
    ['TRUNCATE', 'truncate rls_fixture.notes'],
    ['CREATE TABLE in the fixture schema', 'create table rls_fixture.extra (id integer)'],
    ['CREATE TABLE in public', 'create table public.extra (id integer)'],
    ['CREATE TABLE in melarc', 'create table melarc.extra (id integer)'],
    ['CREATE SCHEMA', 'create schema extra'],
    [
      'CREATE FUNCTION in public',
      "create function public.f() returns int language sql as 'select 1'",
    ],
    [
      'CREATE FUNCTION in melarc',
      "create function melarc.f() returns int language sql as 'select 1'",
    ],
    // The databases are shut to PUBLIC, so TEMPORARY is not a privilege of a login either.
    ['CREATE TEMP TABLE', 'create temp table scratch (id int)'],
    [
      'CREATE OR REPLACE of an accessor',
      "create or replace function melarc.principal_type() returns text language sql as $$ select 'STAFF' $$",
    ],
    [
      'CREATE OR REPLACE of the task capability accessor',
      "create or replace function melarc.task_capability() returns text language sql as $$ select 'seed' $$",
    ],
    ['DROP of an accessor', 'drop function melarc.scope_probe_id()'],
  ])('refuses %s (GBT-J1, J16)', async (_label, statement) => {
    expect(await sqlState(as(login), statement)).toBe(REFUSED);
  });

  // Break caught: the login editing the policies that restrict it (GBT-J2).
  it.each([
    ['CREATE POLICY', 'create policy extra on rls_fixture.notes using (true)'],
    ['ALTER POLICY', 'alter policy notes_scope on rls_fixture.notes using (true)'],
    ['DROP POLICY', 'drop policy notes_scope on rls_fixture.notes'],
  ])('refuses %s (GBT-J2)', async (_label, statement) => {
    expect(await sqlState(as(login), statement)).toBe(REFUSED);
  });

  // Break caught: the login becoming the owner, the migration identity or the administrator by any route (GBT-J3,
  // J12, J13, K5, K6 and J17). The elevated credential does not work for a running process.
  it.each([
    ['ALTER TABLE OWNER TO itself', (l: string) => `alter table rls_fixture.notes owner to ${l}`],
    ['SET ROLE to the owner (GBT-J13)', () => `set role ${OWNER_ROLE}`],
    [
      'SET ROLE to the migration identity (GBT-J12, K5, K6, J17)',
      () => `set role ${MIGRATION_ROLE}`,
    ],
    ['SET SESSION AUTHORIZATION to the owner', () => `set session authorization ${OWNER_ROLE}`],
    [
      'SET SESSION AUTHORIZATION to the migration identity',
      () => `set session authorization ${MIGRATION_ROLE}`,
    ],
    ['SET SESSION AUTHORIZATION to the administrator', () => 'set session authorization postgres'],
    ...LOGINS.filter((other) => other !== login).map(
      (other) =>
        [`SET ROLE to the ${other} login`, () => `set role ${other}`] as [string, () => string],
    ),
  ] as [string, (login: string) => string][])('refuses %s', async (_label, statement) => {
    expect(await sqlState(as(login), statement(login))).toBe(REFUSED);
    expect(await scalar(as(login), 'select current_user')).toBe(login);
  });

  // Break caught: the login widening its own authority or another's (GBT-J4 and J5).
  it.each([
    ['ALTER ROLE BYPASSRLS (GBT-J4)', (l: string) => `alter role ${l} bypassrls`],
    ['ALTER ROLE SUPERUSER', (l: string) => `alter role ${l} superuser`],
    ['ALTER ROLE CREATEDB', (l: string) => `alter role ${l} createdb`],
    ['ALTER ROLE CREATEROLE', (l: string) => `alter role ${l} createrole`],
    ['CREATE ROLE', () => 'create role intruder login'],
    ['CREATE DATABASE', () => 'create database intruder'],
    ['GRANT the owner to itself (GBT-J5)', (l: string) => `grant ${OWNER_ROLE} to ${l}`],
    [
      'GRANT the migration role to itself (GBT-J5)',
      (l: string) => `grant ${MIGRATION_ROLE} to ${l}`,
    ],
    [
      'GRANT a worker capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_CREDENTIAL_DELIVERY_ROLE} to ${l}`,
    ],
    [
      'GRANT the notification capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_NOTIFICATION_ROLE} to ${l}`,
    ],
    [
      'GRANT the evidence validation capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_EVIDENCE_VALIDATION_ROLE} to ${l}`,
    ],
    [
      'GRANT the failure backstop capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_PICKUP_BACKSTOP_ROLE} to ${l}`,
    ],
    [
      'GRANT the day-end capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_DELIVERY_DAY_END_ROLE} to ${l}`,
    ],
    [
      'GRANT the session standing check capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_SESSION_STANDING_CHECK_ROLE} to ${l}`,
    ],
    [
      'GRANT the delivery state gauges capability to itself (GBT-Y9)',
      (l: string) => `grant ${WORKER_DELIVERY_STATE_GAUGES_ROLE} to ${l}`,
    ],
    ['GRANT a role to another role (GBT-J5)', (l: string) => `grant ${l} to ${MIGRATION_ROLE}`],
    ['ALTER SYSTEM', () => "alter system set log_statement = 'all'"],
  ] as [string, (login: string) => string][])('refuses %s', async (_label, statement) => {
    expect(await sqlState(as(login), statement(login))).toBe(REFUSED);
  });

  // Break caught: the login reading what holds credentials or what is not its to read.
  it.each([
    ['the password hashes', 'select rolpassword from pg_authid limit 1'],
    ['the migration journal', 'select * from drizzle.__drizzle_migrations'],
    ['a server file', "select pg_read_file('postgresql.conf')"],
    ['a program', "copy (select 1) to program 'echo x'"],
  ])('refuses to read %s', async (_label, statement) => {
    expect(await sqlState(as(login), statement)).toBe(REFUSED);
  });

  // Break caught: the one session setting that turns row-level security off for a role that may set it. PostgreSQL
  // does not let `row_security = off` skip a policy for a role without BYPASSRLS: it raises, and this asserts that.
  it('cannot bypass row-level security with row_security = off', async () => {
    const client = as(login);
    try {
      await client.query('set row_security = off');
      expect(await sqlState(client, 'select * from rls_fixture.notes')).toBe(REFUSED);
    } finally {
      await client.query('reset row_security');
    }
  });
});

/**
 * GBT-Y5, Y9 and the base identity: the worker base and the provisioning identity hold no protected-business-table
 * grant of their own. The API runtime holds grants on the fixtures (it stands for the application); these two hold
 * none, so a read is refused by the grant before any policy can answer, whatever context a caller sets.
 */
describe.each([WORKER_RUNTIME_ROLE, PROVISIONING_ROLE] as const)(
  'the login %s alone holds no business-table grant',
  (login) => {
    const TABLES = ['notes', 'hub_records', 'owned_records', 'system_records', 'seeded_records'];

    // GBT-Y5. Break caught: a default grant of the base identity that reads every table, or a table the migration
    // granted to it. With no context at all, and with a context a caller sets by hand, the read is refused.
    it.each(TABLES)(
      'is refused a read of %s, with a context set by hand or without one (GBT-Y5)',
      async (table) => {
        const client = as(login);
        expect(await sqlState(client, `select * from rls_fixture.${table}`)).toBe(REFUSED);
        try {
          await client.query("select set_config('melarc.principal_type', 'SYSTEM', false)");
          await client.query(
            "select set_config('melarc.task_capability', 'authentication', false)",
          );
          expect(await sqlState(client, `select * from rls_fixture.${table}`)).toBe(REFUSED);
          expect(
            await sqlState(client, `insert into rls_fixture.${table} (body) values ('x')`),
          ).toBe(REFUSED);
        } finally {
          await client.query('reset melarc.principal_type');
          await client.query('reset melarc.task_capability');
        }
      },
    );

    // GBT-Y9. Break caught: a capability acquired at run time. It is granted to a process by whoever starts it, not
    // requested by the process, so the base identity cannot become the capability role by any statement.
    it('cannot acquire either capability at run time (GBT-Y9)', async () => {
      const client = as(login);
      for (const capability of [
        WORKER_CREDENTIAL_DELIVERY_ROLE,
        WORKER_NOTIFICATION_ROLE,
        WORKER_EVIDENCE_VALIDATION_ROLE,
        WORKER_PICKUP_BACKSTOP_ROLE,
        WORKER_DELIVERY_DAY_END_ROLE,
        WORKER_SESSION_STANDING_CHECK_ROLE,
        WORKER_DELIVERY_STATE_GAUGES_ROLE,
      ]) {
        expect(await sqlState(client, `set role ${capability}`)).toBe(REFUSED);
        expect(await sqlState(client, `grant ${capability} to ${login}`)).toBe(REFUSED);
      }
      expect(await scalar(client, 'select current_user')).toBe(login);
    });
  },
);

describe('the worker capability role', () => {
  // Break caught: the capability role being a login, owning something, holding a grant no task needs, or being given to anyone
  // but the worker's login in a form that lets it switch into the role. It is a grant set: nothing logs in as it, it owns
  // nothing, it holds the grants of the one task it serves (the delivery job: SELECT on the row, UPDATE on the columns a lease
  // and an outcome change; for the retention cleanup, the erase of an idempotency record's sealed columns; and, to confirm a grant is
  // still pending before a send, the three columns of a setup grant that say so) and no other, and its only member is the worker
  // login, which inherits it and cannot SET ROLE.
  it('is a grant set that holds only the delivery grants and has the worker login as its one member', async () => {
    const facts = await withClient(database.urlFor('postgres'), async (client) => {
      const role = await client.query<Record<string, unknown>>(
        `select r.rolcanlogin,
                (select count(*) from pg_class where relowner = r.oid)::int as owned,
                (select count(*) from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee = r.oid)::int as schema_grants,
                (select count(*) from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee = r.oid)::int as function_grants,
                (select count(*) from pg_auth_members m where m.member = r.oid)::int as memberships_held
           from pg_roles r where r.rolname = $1`,
        [WORKER_CREDENTIAL_DELIVERY_ROLE],
      );
      const tables = await client.query<Record<string, unknown>>(
        `select c.relname as "table", a.privilege_type as privilege
           from pg_class c cross join lateral aclexplode(c.relacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, a.privilege_type`,
        [WORKER_CREDENTIAL_DELIVERY_ROLE],
      );
      const columns = await client.query<Record<string, unknown>>(
        `select c.relname as "table", t.attname as "column", a.privilege_type as privilege
           from pg_attribute t join pg_class c on c.oid = t.attrelid
           cross join lateral aclexplode(t.attacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, t.attname, a.privilege_type`,
        [WORKER_CREDENTIAL_DELIVERY_ROLE],
      );
      const members = await client.query<Record<string, unknown>>(
        `select member.rolname as member, m.inherit_option, m.set_option, m.admin_option
           from pg_auth_members m
           join pg_roles granted on granted.oid = m.roleid
           join pg_roles member on member.oid = m.member
          where granted.rolname = $1`,
        [WORKER_CREDENTIAL_DELIVERY_ROLE],
      );
      return { role: role.rows, tables: tables.rows, columns: columns.rows, members: members.rows };
    });
    expect(facts.role).toEqual([
      {
        rolcanlogin: false,
        owned: 0,
        schema_grants: 0,
        function_grants: 0,
        memberships_held: 0,
      },
    ]);
    expect(facts.tables).toEqual([{ table: 'credential_delivery_job', privilege: 'SELECT' }]);
    expect(
      facts.columns.map(
        (row) => `${String(row.table)}.${String(row.column)}:${String(row.privilege)}`,
      ),
    ).toEqual(
      [
        'accepted_at',
        'attempt_count',
        'deferred_claims',
        'lease_expires_at',
        'lease_owner',
        'lease_version',
        'next_attempt_at',
        'outcome_class',
        'payload_ciphertext',
        'payload_envelope_version',
        'payload_erased_at',
        'payload_key_version',
        'payload_nonce',
        'provider_message_ref',
        'state',
      ]
        .map((column) => `credential_delivery_job.${column}:UPDATE`)
        // S0.19: the retention cleanup erases the sealed replay of an idempotency record whose window has closed, and reads only the
        // two columns that find one.
        .concat([
          'idempotency_record.id:SELECT',
          'idempotency_record.replay_unavailable_at:UPDATE',
          'idempotency_record.sealed_ciphertext:UPDATE',
          'idempotency_record.sealed_envelope_version:UPDATE',
          'idempotency_record.sealed_expires_at:SELECT',
          'idempotency_record.sealed_expires_at:UPDATE',
          'idempotency_record.sealed_key_version:UPDATE',
          'idempotency_record.sealed_nonce:UPDATE',
        ])
        // S0.50 (migration 0037): the worker confirms that the recovery request a message serves is still pending, by its identity, its
        // state and its expiry, and reads nothing else of it (no hash, no principal, no channel).
        .concat([
          'recovery_request.expires_at:SELECT',
          'recovery_request.id:SELECT',
          'recovery_request.state:SELECT',
        ])
        // S0.29: the worker confirms that the setup grant a message serves is still pending, and reads only what says so: the grant's
        // identity, its state and its expiry (registry section 5.2: "state and expiry only, never the hash").
        .concat([
          'setup_grant.expires_at:SELECT',
          'setup_grant.id:SELECT',
          'setup_grant.state:SELECT',
        ]),
    );
    expect(facts.members).toEqual([
      {
        member: WORKER_RUNTIME_ROLE,
        inherit_option: true,
        set_option: false,
        admin_option: false,
      },
    ]);
  });
});

describe('the notification capability role', () => {
  // Break caught (S1.12a): the capability role being a login, owning something, holding a grant the lane does not need (a business table
  // beyond the aggregates it announces, a write on the envelope, a DELETE), or being given to anyone but the worker's login in a form
  // that lets it switch into the role. It is a grant set: it holds the grants of the notification lane and no other, and its only member is
  // the worker login, which inherits it and cannot SET ROLE.
  it('is a grant set that holds only the lane’s grants and has the worker login as its one member', async () => {
    const facts = await withClient(database.urlFor('postgres'), async (client) => {
      const role = await client.query<Record<string, unknown>>(
        `select r.rolcanlogin,
                (select count(*) from pg_class where relowner = r.oid)::int as owned,
                (select count(*) from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee = r.oid)::int as schema_grants,
                (select count(*) from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee = r.oid)::int as function_grants,
                (select count(*) from pg_auth_members m where m.member = r.oid)::int as memberships_held
           from pg_roles r where r.rolname = $1`,
        [WORKER_NOTIFICATION_ROLE],
      );
      const tables = await client.query<Record<string, unknown>>(
        `select c.relname as "table", a.privilege_type as privilege
           from pg_class c cross join lateral aclexplode(c.relacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, a.privilege_type`,
        [WORKER_NOTIFICATION_ROLE],
      );
      const columns = await client.query<Record<string, unknown>>(
        `select c.relname as "table", t.attname as "column", a.privilege_type as privilege
           from pg_attribute t join pg_class c on c.oid = t.attrelid
           cross join lateral aclexplode(t.attacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, t.attname, a.privilege_type`,
        [WORKER_NOTIFICATION_ROLE],
      );
      const members = await client.query<Record<string, unknown>>(
        `select member.rolname as member, m.inherit_option, m.set_option, m.admin_option
           from pg_auth_members m
           join pg_roles granted on granted.oid = m.roleid
           join pg_roles member on member.oid = m.member
          where granted.rolname = $1`,
        [WORKER_NOTIFICATION_ROLE],
      );
      return { role: role.rows, tables: tables.rows, columns: columns.rows, members: members.rows };
    });
    expect(facts.role).toEqual([
      // The five functions the lane executes: the two readers of a stop's standing that a policy names (0067, 0070), the operation that tells a handshake its code was accepted (0070), the one that gives it
      // the number a fallback code is texted to (0073) and the one boolean that a policy of the manifest names (0107, Run D, S1.35b): `melarc.run_has_intake`, whether a run has an intake. All other functions:
      // none. The last is granted for one reason only: a policy's functions need EXECUTE for every role that reads the table, whether or not the policy's branch is the one that runs (0067), and the lane reads
      // the run its envelope names (0062). It is safe to give: it answers one boolean and no row, writes nothing, runs with the caller's own rights and a fixed search_path (the lane holds no privilege on
      // the intakes it asks about, and never asks: its principal is not staff, so the branch of the policy that calls it is never taken). The `has_table_privilege` check of `hub-receiving-reads` holds that.
      // A sixth since Run K (migrations 0131 and 0134): `melarc.notification_party_notice()`, the reader of the party's own notice and of whether it is still true, which the lane asks at every attempt and which reads no destination the lane may not.
      // A seventh since SLICE-008 (migration 0155, S8.23): `melarc.notification_escalation_notice()`, the destination of a notice of an escalation (the vendor's business contact or the recipient's number) and the order's code, for the one envelope the lane is working on.
      // An eighth since SLICE-001 Stage 5, 1b (migration 0180, OB-S1-87): `melarc.custody_holder_stands`, whether the calling rider holds a run's parcels by an accepted custody handover, which a policy of the
      // manifest names. It is granted for the fifth's reason (the lane reads the run, and a policy's functions need EXECUTE for every role that reads the table) and is safe for the same ones: one boolean, no
      // row, no write, the caller's own rights and a fixed search_path; the lane's principal is not a rider, so the branch that calls it is never taken, and it holds no privilege on the custody table it reads.
      // A ninth since SLICE-001 Stage 5, 7b (migration 0199, D-CL14): `melarc.handshake_mark_code_text_not_sent()`, the operation that tells a handshake the text of its code could not be sent, for the one request the envelope names.
      // A tenth since SLICE-002, B3 (migration 0227): `melarc.notification_contact_notice()`, the reference, the sender's business phone and whether the notice of a held or changed parcel is still worth sending.
      // An eleventh since SLICE-002, B8 (migration 0232): `melarc.notification_recipient_notice()`, the number, reference and amount of a recipient's text before delivery and whether it may still go.
      { rolcanlogin: false, owned: 0, schema_grants: 0, function_grants: 11, memberships_held: 0 },
    ]);
    // The envelope and the notification are read whole (neither holds a destination, a text or a code); no table holds DELETE or TRUNCATE.
    expect(facts.tables).toEqual([
      { table: 'notification', privilege: 'INSERT' },
      { table: 'notification', privilege: 'SELECT' },
      { table: 'outbox', privilege: 'SELECT' },
    ]);
    const column = (table: string, names: readonly string[], privilege: string) =>
      names.map((name) => `${table}.${name}:${privilege}`);
    expect(
      facts.columns.map(
        (row) => `${String(row.table)}.${String(row.column)}:${String(row.privilege)}`,
      ),
    ).toEqual(
      [
        // The business rows the lane announces: the one request, and the one sender of it (and, below, the one run), and only the columns a
        // message is made from.
        ...column('ad_hoc_sender', ['id', 'name', 'phone'], 'SELECT'),
        // The one handshake the envelope names (S1.27, migration 0070; the length of its code since 0073): the columns a code is made from. Never the digest,
        // the counters or the officer's note.
        ...column(
          'collection_handshake',
          [
            'code_generation',
            'code_key_version',
            'code_length',
            'direction',
            'expires_at',
            'id',
            'pickup_request_id',
            'pickup_stop_id',
            'responsible_hub_id',
            'state',
          ],
          'SELECT',
        ),
        ...column(
          'notification',
          [
            'attempt_count',
            'delivered_at',
            'destination_digest',
            'destination_hint',
            'lease_expires_at',
            'lease_owner',
            'lease_version',
            'next_attempt_at',
            'next_receipt_check_at',
            'outcome_class',
            'provider_message_ref',
            'provider_outcome_class',
            'receipt_checks',
            'reserved_at',
            'sent_at',
            'state',
            'suppression_reason',
          ],
          'UPDATE',
        ),
        // The relay's bookkeeping, and nothing of the envelope.
        ...column(
          'outbox',
          [
            'attempt_count',
            'last_outcome',
            'lease_expires_at',
            'lease_owner',
            'lease_version',
            'next_attempt_at',
            'relay_state',
            'relayed_at',
          ],
          'UPDATE',
        ),
        ...column(
          'pickup_request',
          [
            'ad_hoc_sender_id',
            'attempt_number',
            'code',
            'id',
            'responsible_hub_id',
            'scheduled_service_date',
            'state',
            'vendor_organization_id',
          ],
          'SELECT',
        ),
        // The second aggregate (S1.21, migration 0062): the one run the envelope names, and the number of its one rider, for the rider's text.
        // Not the rider's name, PIN, devices or status, and not a stop.
        ...column(
          'pickup_manifest',
          ['assigned_rider_id', 'code', 'id', 'responsible_hub_id', 'service_date', 'state'],
          'SELECT',
        ),
        ...column('rider_identity', ['id', 'phone'], 'SELECT'),
        // The platform settings the lane reads: the limits and the kill switch (migration 0056).
        ...column('setting', ['key', 'value'], 'SELECT'),
      ].toSorted(),
    );
    expect(facts.members).toEqual([
      { member: WORKER_RUNTIME_ROLE, inherit_option: true, set_option: false, admin_option: false },
    ]);
  });
});

describe('the evidence validation capability role', () => {
  // Break caught (S1.11): the capability role being a login, owning something, holding any grant beyond the lane's (a business table, a write on
  // the evidence record beyond its state, a read of its storage reference, a DELETE), or being given to anyone but the worker's login in a form that
  // lets it switch into the role. It is a grant set: it expires an abandoned capture and nothing else, and its only member is the worker login,
  // which inherits it and cannot SET ROLE.
  it('is a grant set that reads three columns of the evidence record, writes its state, and has the worker login as its one member', async () => {
    const facts = await withClient(database.urlFor('postgres'), async (client) => {
      const role = await client.query<Record<string, unknown>>(
        `select r.rolcanlogin,
                (select count(*) from pg_class where relowner = r.oid)::int as owned,
                (select count(*) from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee = r.oid)::int as schema_grants,
                (select count(*) from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee = r.oid)::int as function_grants,
                (select count(*) from pg_auth_members m where m.member = r.oid)::int as memberships_held
           from pg_roles r where r.rolname = $1`,
        [WORKER_EVIDENCE_VALIDATION_ROLE],
      );
      const tables = await client.query<Record<string, unknown>>(
        `select c.relname as "table", a.privilege_type as privilege
           from pg_class c cross join lateral aclexplode(c.relacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, a.privilege_type`,
        [WORKER_EVIDENCE_VALIDATION_ROLE],
      );
      const columns = await client.query<Record<string, unknown>>(
        `select c.relname as "table", t.attname as "column", a.privilege_type as privilege
           from pg_attribute t join pg_class c on c.oid = t.attrelid
           cross join lateral aclexplode(t.attacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, t.attname, a.privilege_type`,
        [WORKER_EVIDENCE_VALIDATION_ROLE],
      );
      const members = await client.query<Record<string, unknown>>(
        `select member.rolname as member, m.inherit_option, m.set_option, m.admin_option
           from pg_auth_members m
           join pg_roles granted on granted.oid = m.roleid
           join pg_roles member on member.oid = m.member
          where granted.rolname = $1`,
        [WORKER_EVIDENCE_VALIDATION_ROLE],
      );
      return { role: role.rows, tables: tables.rows, columns: columns.rows, members: members.rows };
    });
    expect(facts.role).toEqual([
      { rolcanlogin: false, owned: 0, schema_grants: 0, function_grants: 0, memberships_held: 0 },
    ]);
    // No table-wide privilege at all: the lane's grants are columns.
    expect(facts.tables).toEqual([]);
    expect(
      facts.columns.map(
        (row) => `${String(row.table)}.${String(row.column)}:${String(row.privilege)}`,
      ),
    ).toEqual([
      'evidence.id:SELECT',
      'evidence.state:SELECT',
      'evidence.state:UPDATE',
      'evidence.upload_expires_at:SELECT',
    ]);
    expect(facts.members).toEqual([
      {
        member: WORKER_RUNTIME_ROLE,
        inherit_option: true,
        set_option: false,
        admin_option: false,
      },
    ]);
  });
});

// The capability roles whose only privilege is the execution of named functions: the failure backstop's (S1.28, D-A1), the day-end lane's (SLICE-002, C5 and, for the holding area's clock, B9) and the session standing check's (D-09-23).
describe.each([
  [
    'the failure backstop',
    WORKER_PICKUP_BACKSTOP_ROLE,
    ['melarc.failure_backstop_escalate(integer)'],
  ],
  [
    'the day-end lane',
    WORKER_DELIVERY_DAY_END_ROLE,
    [
      'melarc.expire_delivery_drafts(integer)',
      'melarc.hold_clock_run(integer)',
      'melarc.send_recipient_notices(integer)',
    ],
  ],
  [
    'the session standing check',
    WORKER_SESSION_STANDING_CHECK_ROLE,
    ['melarc.sessions_outliving_access()'],
  ],
  [
    'the delivery state gauges',
    WORKER_DELIVERY_STATE_GAUGES_ROLE,
    ['melarc.delivery_cases_outstanding()'],
  ],
] as const)('%s capability role', (_name, capabilityRole, ownFunctions) => {
  // Break caught (S1.28, D-A1; D-09-23): the capability role being a login, owning something, holding any privilege on a table or a column (the lane or the check reaches its tables
  // only inside the one function it may execute, which runs as the owner), holding the execution of any other function, or being given to anyone but the worker's login in a form
  // that lets it switch into the role. It is a grant set: it does what its functions do and nothing else.
  it('is a grant set that holds the execution of its own functions and no table, and has the worker login as its one member', async () => {
    const facts = await withClient(database.urlFor('postgres'), async (client) => {
      const role = await client.query<Record<string, unknown>>(
        `select r.rolcanlogin,
                (select count(*) from pg_class where relowner = r.oid)::int as owned,
                (select count(*) from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee = r.oid)::int as schema_grants,
                (select count(*) from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee = r.oid)::int as function_grants,
                (select count(*) from pg_auth_members m where m.member = r.oid)::int as memberships_held
           from pg_roles r where r.rolname = $1`,
        [capabilityRole],
      );
      const functions = await client.query<Record<string, unknown>>(
        `select p.oid::regprocedure::text as function, a.privilege_type as privilege
           from pg_proc p cross join lateral aclexplode(p.proacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by 1`,
        [capabilityRole],
      );
      const tables = await client.query<Record<string, unknown>>(
        `select c.relname as "table", a.privilege_type as privilege
           from pg_class c cross join lateral aclexplode(c.relacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, a.privilege_type`,
        [capabilityRole],
      );
      const columns = await client.query<Record<string, unknown>>(
        `select c.relname as "table", t.attname as "column", a.privilege_type as privilege
           from pg_attribute t join pg_class c on c.oid = t.attrelid
           cross join lateral aclexplode(t.attacl) a join pg_roles g on g.oid = a.grantee
          where g.rolname = $1 order by c.relname, t.attname, a.privilege_type`,
        [capabilityRole],
      );
      const members = await client.query<Record<string, unknown>>(
        `select member.rolname as member, m.inherit_option, m.set_option, m.admin_option
           from pg_auth_members m
           join pg_roles granted on granted.oid = m.roleid
           join pg_roles member on member.oid = m.member
          where granted.rolname = $1`,
        [capabilityRole],
      );
      return {
        role: role.rows,
        functions: functions.rows,
        tables: tables.rows,
        columns: columns.rows,
        members: members.rows,
      };
    });
    expect(facts.role).toEqual([
      {
        rolcanlogin: false,
        owned: 0,
        schema_grants: 0,
        function_grants: ownFunctions.length,
        memberships_held: 0,
      },
    ]);
    expect(facts.functions).toEqual(
      ownFunctions.map((name) => ({ function: name, privilege: 'EXECUTE' })),
    );
    expect(facts.tables).toEqual([]);
    expect(facts.columns).toEqual([]);
    expect(facts.members).toEqual([
      {
        member: WORKER_RUNTIME_ROLE,
        inherit_option: true,
        set_option: false,
        admin_option: false,
      },
    ]);
  });
});
