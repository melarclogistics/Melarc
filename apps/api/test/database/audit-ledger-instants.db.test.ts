import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import {
  PRINCIPAL_1,
  applyContextFixture,
  applyFixture,
  staffContext,
  HUB_A,
} from './support/rls-fixture.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * D-CL17 (the owner's decision of 5 December 2026; OB-S1-61; migration 0197) against a real PostgreSQL: **two properties of the audit ledger**, as the application's login and as the administrator.
 *
 * - **The database assigns `recorded_at`**: whatever a statement says, the row carries the moment the database inserted it (the default has been the database's clock since 0015, but a default an explicit value
 *   overrides, and the runtime login holds INSERT).
 * - **An `occurred_at` in the future is refused** (SQLSTATE 23514), for every writer, with a tolerance of one minute for the two clocks; the past is the writer's to say (a rider's offline act is reported hours late).
 * - **The count's event is held once for a record**, for every writer (the unique violation 23505, the administrator's statement included), and no other event, and no other record, is touched.
 */
const RECORD = '44444444-4444-4444-8444-444444444444';
const OTHER_RECORD = '55555555-5555-4555-8555-555555555555';

let database: TestDatabase;
let built: BuiltService;
let admin: pg.Client;

beforeAll(async () => {
  database = await createTestDatabase();
  await applyFixture(database);
  await applyContextFixture(database);
  built = buildService(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
}, 180_000);

afterAll(async () => {
  await admin.end();
  await built.close();
  await database.drop();
});

/** The one direct insert of the tests: a system event of the code and object given, at the instants given (SQL text). */
const insertSql = (code: string, object: string, occurred: string, recorded?: string): string =>
  `insert into audit_event (id, event_code, occurred_at, ${recorded === undefined ? '' : 'recorded_at,'} actor_type, surface_context, object_type, object_id, correlation_id, outcome, enhanced, serialisation_version)
   values (gen_random_uuid(), '${code}', ${occurred}, ${recorded === undefined ? '' : `${recorded},`} 'SYSTEM', 'SYSTEM', 'CollectionRecord', '${object}', 'instants', 'SUCCEEDED', false, 1)`;

const stateOf = async (attempt: Promise<unknown>): Promise<string | undefined> => {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    return serverErrorIn(error)?.code ?? (error as { code?: string }).code;
  }
};

/** The same kind of insert as a staff member of the application's login writes it (an event of its own: the actor is that staff member). */
const asStaff = (occurred: string, recorded?: string): Promise<unknown> =>
  built.service.transactionWithContext(staffContext([HUB_A]), (tx) =>
    tx.execute(
      sql.raw(
        `insert into audit_event (id, event_code, occurred_at, ${recorded === undefined ? '' : 'recorded_at,'} actor_type, actor_id, surface_context, object_type, correlation_id, outcome, enhanced, serialisation_version)
         values (gen_random_uuid(), 'auth.mfa.failed', ${occurred}, ${recorded === undefined ? '' : `${recorded},`} 'STAFF', '${PRINCIPAL_1}'::uuid, 'OPS_PORTAL', 'MfaFactor', 'instants-staff', 'REJECTED', false, 1)`,
      ),
    ),
  );

describe('the ledger’s own instant (D-CL17, OB-S1-61)', () => {
  // Break caught: a writer that says when the ledger recorded its row: the explicit value of the statement is kept, as the administrator's and as the application's.
  it('assigns recorded_at itself, whatever the statement says', async () => {
    await admin.query(
      insertSql(
        'pickup.collection.recorded',
        RECORD,
        'now()',
        `'2020-01-01T00:00:00Z'::timestamptz`,
      ),
    );
    await asStaff('now()', `'2020-01-01T00:00:00Z'::timestamptz`);
    const rows = (
      await admin.query<{ age_seconds: number }>(
        `select extract(epoch from (clock_timestamp() - recorded_at))::float8 as age_seconds
           from audit_event where correlation_id in ('instants', 'instants-staff')`,
      )
    ).rows;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.age_seconds).toBeGreaterThanOrEqual(0);
      expect(row.age_seconds).toBeLessThan(60);
    }
  });

  // Break caught: no refusal of the future, or one that refuses the writer's own past (a rider's offline act reported hours late) or a clock that is a moment ahead.
  it('refuses an occurred_at in the future, for every writer, and takes the past and a moment ahead', async () => {
    const future = `now() + interval '2 minutes'`;
    expect(await stateOf(admin.query(insertSql('hub.zone.created', RECORD, future)))).toBe('23514');
    expect(await stateOf(asStaff(future))).toBe('23514');
    expect(await stateOf(asStaff(`now() + interval '1 day'`))).toBe('23514');

    const accepted = [
      `now() + interval '20 seconds'`,
      `now()`,
      `now() - interval '6 hours'`,
      `now() - interval '40 days'`,
    ];
    for (const occurred of accepted) {
      expect(
        await stateOf(admin.query(insertSql('hub.zone.created', RECORD, occurred))),
        occurred,
      ).toBeUndefined();
      expect(await stateOf(asStaff(occurred)), occurred).toBeUndefined();
    }
  });
});

describe('the count’s event, held once for a record (D-CL17, OB-S1-61)', () => {
  // Break caught: a count's event written again for the same record from direct SQL, which duplicates the history; or an index that is wider than the one event (another event of the record, or another record's).
  it('refuses a second pickup.collection.recorded for a record, whoever writes it, and touches nothing else', async () => {
    // The first one of RECORD was written by the first test of this file.
    expect(
      await stateOf(admin.query(insertSql('pickup.collection.recorded', RECORD, 'now()'))),
    ).toBe('23505');
    // The same record's other events, and another record's count, are untouched.
    expect(
      await stateOf(admin.query(insertSql('pickup.stop.collected', RECORD, 'now()'))),
    ).toBeUndefined();
    expect(
      await stateOf(admin.query(insertSql('pickup.stop.collected', RECORD, 'now()'))),
    ).toBeUndefined();
    expect(
      await stateOf(admin.query(insertSql('pickup.collection.recorded', OTHER_RECORD, 'now()'))),
    ).toBeUndefined();
    expect(
      (
        await admin.query<{ n: number }>(
          `select count(*)::int as n from audit_event where event_code = 'pickup.collection.recorded' and object_id = $1`,
          [RECORD],
        )
      ).rows[0]?.n,
    ).toBe(1);
  });
});
