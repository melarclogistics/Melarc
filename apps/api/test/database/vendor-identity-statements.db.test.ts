import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PrincipalRef } from '../../src/platform/auth/ports/identity-directory.port.js';
import type { TransactionHandle } from '../../src/platform/auth/ports/unit-of-work.port.js';
import { PostgresUnitOfWork } from '../../src/platform/database/postgres.unit-of-work.adapter.js';
import { transactionOf } from '../../src/platform/database/transaction-handle.js';
import { PostgresVendorAccountDirectory } from '../../src/vendor/postgres.vendor-account-directory.adapter.js';
import { openAdmin, type Admin } from './support/admin.js';
import { assemble, type Machinery } from './support/personas.js';
import { systemContext, vendorContext } from './support/rls-fixture.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';
import { SOME_SECRET_HASH, insertVendor, vendorRow, type VendorRow } from './support/vendors.js';

/**
 * SLICE-002, the second Batch 6 review, section E: the vendor identity read and its row lock are **prepared once for each connection**. A prepared statement keeps a plan and never a row, proven here on
 * **one pooled connection**: reused across accounts, judged by row security at every execution (under a generic plan), through a rollback, a new connection, a change of policy and a failed audit write.
 */
let database: TestDatabase;
let built: BuiltService;
let admin: pg.Client;
let adminKit: Admin;
let unitOfWork: PostgresUnitOfWork;
let machinery: Machinery;
const vendors = new PostgresVendorAccountDirectory();

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  built = buildService(database, { poolMax: 1 });
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  adminKit = await openAdmin(database);
  unitOfWork = new PostgresUnitOfWork(built.service);
  machinery = assemble(built, { identities: vendors, compiledPolicy: { VENDOR: 1, RIDER: 1 } });
}, 180_000);

afterAll(async () => {
  await adminKit.close();
  await admin.end();
  await built.close();
  await database.drop();
});

const vendor = (overrides: Partial<VendorRow> = {}): Promise<VendorRow> =>
  insertVendor(admin, vendorRow(overrides));
const inside = <T>(work: (handle: TransactionHandle) => Promise<T>) =>
  unitOfWork.run(systemContext('authentication'), work);
const ref = (row: VendorRow): PrincipalRef => ({ type: 'VENDOR', id: row.accountId });
const rows = async <T>(handle: TransactionHandle, text: ReturnType<typeof sql>): Promise<T[]> =>
  (await transactionOf(handle).execute(text)).rows as unknown as T[];
const prepared = async (handle: TransactionHandle): Promise<string[]> =>
  (
    await rows<{ name: string }>(
      handle,
      sql`select name from pg_prepared_statements where name like 'vendor_identity%' order by name`,
    )
  ).map((row) => row.name);
const backend = async (handle: TransactionHandle): Promise<number> =>
  (await rows<{ pid: number }>(handle, sql`select pg_backend_pid() as pid`))[0]?.pid ?? 0;
const genericPlans = (handle: TransactionHandle) =>
  transactionOf(handle).execute(
    sql`select set_config('plan_cache_mode', 'force_generic_plan', true)`,
  );

describe('the prepared identity statements of a vendor', () => {
  // Break caught: an answer kept from one account to the next, or a lock of another account than the one named.
  it('serves different accounts through the one prepared statement of a connection', async () => {
    const [first, second] = [await vendor(), await vendor()];
    const pid = await inside(async (handle) => {
      for (let round = 0; round < 6; round += 1) {
        const [one, two] = [
          await vendors.readIdentity(handle, ref(first)),
          await vendors.readIdentity(handle, ref(second)),
        ];
        expect([one?.ref.id, two?.ref.id]).toEqual([first.accountId, second.accountId]);
      }
      expect((await vendors.lockIdentity(handle, ref(second)))?.ref.id).toBe(second.accountId);
      expect(await prepared(handle)).toEqual(['vendor_identity_lock', 'vendor_identity_read']);
      expect(await vendors.readIdentity(handle, { type: 'VENDOR', id: randomUUID() })).toBeNull();
      expect(await vendors.lockIdentity(handle, { type: 'VENDOR', id: randomUUID() })).toBeNull();
      return backend(handle);
    });
    await inside(async (handle) => {
      expect(await backend(handle)).toBe(pid);
      expect((await vendors.readIdentity(handle, ref(first)))?.ref.id).toBe(first.accountId);
    });
  });

  // Break caught: a plan made for one context answering another, the row policies judged once and not at each execution.
  it('judges row security at every execution, under a generic plan, on the same connection', async () => {
    const [mine, theirs] = [await vendor(), await vendor()];
    const pid = await inside(async (handle) => {
      await genericPlans(handle);
      expect((await vendors.readIdentity(handle, ref(mine)))?.ref.id).toBe(mine.accountId);
      return backend(handle);
    });
    // Another context on the same connection, with the same prepared statement and a generic plan: a vendor reads no credential, its own or another's.
    for (const row of [mine, theirs]) {
      await unitOfWork.run(vendorContext(mine.organizationId), async (handle) => {
        await genericPlans(handle);
        expect(await backend(handle)).toBe(pid);
        expect(await vendors.readIdentity(handle, ref(row))).toBeNull();
      });
    }
  });

  // Break caught: a connection left unusable, or a statement lost, by a transaction that did not commit.
  it('goes on after a transaction that was rolled back', async () => {
    const account = await vendor();
    await expect(
      inside(async (handle) => {
        await vendors.readIdentity(handle, ref(account));
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    await inside(async (handle) => {
      expect((await vendors.readIdentity(handle, ref(account)))?.ref.id).toBe(account.accountId);
      expect(await prepared(handle)).toContain('vendor_identity_read');
    });
  });

  // Break caught: a name prepared on a connection that is gone, expected on the new one.
  it('is prepared again on a new connection', async () => {
    const account = await vendor();
    const pid = await inside(async (handle) => {
      await vendors.readIdentity(handle, ref(account));
      return backend(handle);
    });
    await admin.query('select pg_terminate_backend($1)', [pid]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await inside(async (handle) => {
      expect(await backend(handle)).not.toBe(pid);
      expect((await vendors.readIdentity(handle, ref(account)))?.ref.id).toBe(account.accountId);
    });
  });

  // Break caught: a plan that keeps an old policy after the policy changed.
  it('is planned again when a policy of the table changes', async () => {
    const account = await vendor();
    const read = () =>
      inside(async (handle) => {
        await genericPlans(handle);
        return vendors.readIdentity(handle, ref(account));
      });
    expect((await read())?.ref.id).toBe(account.accountId);
    await admin.query(
      'create policy zz_nothing_to_read on vendor_account as restrictive for select using (false)',
    );
    try {
      expect(await read()).toBeNull();
    } finally {
      await admin.query('drop policy zz_nothing_to_read on vendor_account');
    }
    expect((await read())?.ref.id).toBe(account.accountId);
  });

  // Break caught: a session issued and left when its event could not be written, or an event under another actor than the account.
  it('issues the session and its event together, or neither, through the prepared statements', async () => {
    const account = await vendor({ secretHash: SOME_SECRET_HASH });
    const issue = () =>
      machinery.issuer.issue({
        principal: ref(account),
        correlationId: `prepared-${account.accountId}`,
        verifiedCredentialGeneration: 1,
        registeredDeviceId: randomUUID(),
      });
    const sessions = async () =>
      (
        await admin.query<{ n: number }>(
          'select count(*)::int as n from session where principal_id = $1',
          [account.accountId],
        )
      ).rows[0]?.n;
    const broken = await adminKit.breakWrites('audit_event');
    try {
      await expect(issue()).rejects.toThrow();
    } finally {
      await broken.mend();
    }
    expect(await sessions()).toBe(0);
    await issue();
    expect(await sessions()).toBe(1);
    expect(
      (
        await admin.query<{ actor: string }>(
          `select actor_id as actor from audit_event where correlation_id = $1 and event_code like 'auth.%'`,
          [`prepared-${account.accountId}`],
        )
      ).rows.map((row) => row.actor),
    ).toContain(account.accountId);
  });
});
