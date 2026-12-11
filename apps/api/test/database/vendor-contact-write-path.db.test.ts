import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { RESERVED_SYSTEM_ACTOR_ID } from '../../src/staff/reserved-system-actor.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';
import { insertVendor, vendorRow } from './support/vendors.js';

/**
 * The write path of the correction of a vendor's business contact (SLICE-008, D-08-15 (4); migration 0187) against a real PostgreSQL, as the API's login (`melarc_api_runtime`) in a
 * STAFF context whose authorization key is the key of the act, and as the cluster administrator where a rule is held for every writer. The claims:
 *
 * - **The key, the hub and the standing.** `vendor.contact.correct` changes the two contact columns of an organisation of the caller's hubs that is `ACTIVE` or `SUSPENDED`, and of no
 *   other: not another hub's, not one that waits, is rejected or is terminated.
 * - **Only that key.** Another key's policy that reaches the row (the approval's, the suspension's) cannot be used to change a contact: the runtime login changes one under the key of the
 *   correction alone, whatever else the row lets it write.
 * - **Nothing else.** The login holds no `UPDATE` of any other column the correction could reach (the name, the hub, the maker).
 * - **For every writer**, the contact moves while the organisation is `ACTIVE` or `SUSPENDED` and in no statement that also moves its standing or its decision, and a vendor never holds
 *   neither contact (the table's own check).
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';
const KEY = 'vendor.contact.correct';

let database: TestDatabase;
let admin: pg.Client;
let built: BuiltService;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  await admin.query(`insert into hub (id, name) values ($1, 'Kumasi')`, [HUB_B]);
  built = buildService(database, { poolMax: 3 });
});

afterAll(async () => {
  await admin.end();
  await built.close();
  await database.drop();
});

/** A staff member's context for the operation whose key is given, as the guard builds it from the grant that authorizes it. */
function acting(
  key: string,
  hubs: readonly string[] | 'ALL' = [HUB_A],
  principalId: string = randomUUID(),
): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'vendor-contact-write-path-test',
    hubScopeMode: hubs === 'ALL' ? 'ALL' : 'SET',
    authorizedHubIds: hubs === 'ALL' ? [] : hubs,
    authorizationKey: key,
  };
}

type Work = Parameters<BuiltService['service']['transactionWithContext']>[1];
type Tx = Parameters<Work>[0];

/** The SQLSTATE and constraint the server refused the work with, or `undefined` when it did not refuse. */
async function refusal(
  context: SecurityContext,
  work: Work,
): Promise<{ readonly code: string; readonly constraint: string | undefined } | undefined> {
  try {
    await built.service.transactionWithContext(context, work);
    return undefined;
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return { code: failure.code, constraint: failure.constraint };
  }
}

/** The number of rows the statement changed under the context (a row the policies hide is not changed, and is no error). */
async function changed(
  context: SecurityContext,
  statement: ReturnType<typeof sql>,
): Promise<number> {
  let rows = -1;
  await built.service.transactionWithContext(context, async (tx) => {
    const result = await tx.execute(statement);
    rows = result.rowCount ?? -1;
  });
  return rows;
}

async function organisation(status: string, hub: string = HUB_A): Promise<string> {
  const row = vendorRow({ hubId: hub, organizationStatus: status });
  await insertVendor(admin, row);
  return row.organizationId;
}

const phoneOf = async (id: string): Promise<string | null> =>
  (
    (await admin.query(`select contact_phone from vendor_organization where id = $1`, [id]))
      .rows[0] as { contact_phone: string | null } | undefined
  )?.contact_phone ?? null;

const setPhone = (id: string) =>
  sql`update vendor_organization set contact_phone = '+233201234567' where id = ${id}::uuid`;

describe('the key, the hub and the standing of the correction', () => {
  // Break caught: a correction the policy does not allow where it should (the act would fail for a vendor it is for), or one that is allowed for the wrong hub.
  it('changes the contact of an active or suspended organisation of the caller’s hubs', async () => {
    for (const status of ['ACTIVE', 'SUSPENDED']) {
      const id = await organisation(status);
      expect(await changed(acting(KEY), setPhone(id)), status).toBe(1);
      expect(await phoneOf(id), status).toBe('+233201234567');
    }
    const elsewhere = await organisation('ACTIVE', HUB_B);
    expect(await changed(acting(KEY, 'ALL'), setPhone(elsewhere))).toBe(1);
  });

  // Break caught: the organisation of another hub, or one that waits, is rejected or is terminated, changed under the key (the hub or the standing dropped from the policy).
  it('changes none of another hub’s, and none that waits, is rejected or is terminated', async () => {
    const other = await organisation('ACTIVE', HUB_B);
    expect(await changed(acting(KEY, [HUB_A]), setPhone(other))).toBe(0);
    expect(await phoneOf(other)).toBeNull();
    for (const status of ['PENDING_SENIOR_OPS_REVIEW', 'REJECTED', 'TERMINATED']) {
      const id = await organisation(status);
      expect(await changed(acting(KEY), setPhone(id)), status).toBe(0);
      expect(await phoneOf(id), status).toBeNull();
    }
  });
});

describe('only the key of the correction changes a contact', () => {
  // Break caught: the policy of another act's key (the approval's, the suspension's) used to rewrite a contact: the approval's reaches applications that wait and no active organisation,
  // and a standing key's check demands a move of the standing that a contact-only change does not make.
  it('changes none under the key of the approval, refuses the keys of the suspension and of its lift, and changes none under a key with no policy of its own', async () => {
    const id = await organisation('ACTIVE');
    const write = async (tx: Tx): Promise<void> => {
      await tx.execute(setPhone(id));
    };
    const decider = acting('vendor.organization.approve', [HUB_A], RESERVED_SYSTEM_ACTOR_ID);

    expect(await changed(decider, setPhone(id))).toBe(0);
    expect((await refusal(acting('vendor.suspension.create'), write))?.code).toBe('42501');
    expect(await changed(acting('vendor.read'), setPhone(id))).toBe(0);
    const suspended = await organisation('SUSPENDED');
    expect(
      (
        await refusal(acting('vendor.suspension.lift'), async (tx) => {
          await tx.execute(setPhone(suspended));
        })
      )?.code,
    ).toBe('42501');
    expect(await phoneOf(id)).toBeNull();
    expect(await phoneOf(suspended)).toBeNull();
  });

  // Break caught: the guard's own check of the key lost (it is what holds the rule if a policy of another key ever admits a contact-only change): the cluster administrator passes every
  // policy, so a STAFF context under another key is how the guard is reached.
  it('refuses a contact change made in a staff context under another key, whatever policy let the row through', async () => {
    const id = await organisation('ACTIVE');
    await admin.query(
      `select set_config('melarc.principal_type', 'STAFF', false), set_config('melarc.authorization_key', 'vendor.read', false)`,
    );
    try {
      await expect(
        admin.query(
          `update vendor_organization set contact_phone = '+233201234567' where id = $1`,
          [id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await admin.query(
        `select set_config('melarc.principal_type', '', false), set_config('melarc.authorization_key', '', false)`,
      );
    }
    expect(await phoneOf(id)).toBeNull();
  });

  // Break caught: a column grant wider than the two contact columns (the name, the hub or the maker of an organisation writable by the login).
  it('gives the login no update of any other column', async () => {
    const id = await organisation('ACTIVE');
    for (const column of ['legal_name', 'trading_name', 'responsible_hub_id', 'created_by']) {
      const value =
        column === 'responsible_hub_id' || column === 'created_by'
          ? `'${HUB_A}'::uuid`
          : `'Another'`;
      expect(
        (
          await refusal(acting(KEY), async (tx) => {
            await tx.execute(
              sql.raw(
                `update vendor_organization set ${column} = ${value} where id = '${id}'::uuid`,
              ),
            );
          })
        )?.code,
        column,
      ).toBe('42501');
    }
  });
});

describe('the machine of the contact, held for every writer', () => {
  // Break caught: a contact moved while the organisation waits for its decision or is rejected (by the owner of the table, which no policy holds back) or in the statement that also
  // moves it out of its standing or changes its decision.
  it('moves only while the organisation is active or suspended, and in no statement that moves its standing', async () => {
    const waiting = await organisation('PENDING_SENIOR_OPS_REVIEW');
    await expect(
      admin.query(`update vendor_organization set contact_phone = '+233201234567' where id = $1`, [
        waiting,
      ]),
    ).rejects.toMatchObject({ constraint: 'vendor_organization_contact_kept' });

    const active = await organisation('ACTIVE');
    await expect(
      admin.query(
        `update vendor_organization set contact_phone = '+233201234567', operational_status = 'SUSPENDED' where id = $1`,
        [active],
      ),
    ).rejects.toMatchObject({ constraint: 'vendor_organization_contact_kept' });
    expect(await phoneOf(active)).toBeNull();
  });

  // Break caught: the table's own check bypassed by a correction that removes the only contact.
  it('never leaves a vendor with neither contact', async () => {
    const id = await organisation('ACTIVE');
    const none = await refusal(acting(KEY), async (tx) => {
      await tx.execute(
        sql`update vendor_organization set contact_email = null where id = ${id}::uuid`,
      );
    });
    expect(none).toMatchObject({
      code: '23514',
      constraint: 'vendor_organization_contact_present',
    });
  });
});
