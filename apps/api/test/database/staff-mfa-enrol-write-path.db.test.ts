import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import {
  activateFactor,
  factorRow,
  grantRow,
  insertFactor,
  insertGrant,
} from './support/credentials.js';
import { hashOf, insertStaff, staffRow, type StaffRow } from './support/identities.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * D-09-22 (migration 0185; AC-STAFFADM-26): what an officer who sends a staff member the link to a first authenticator may read and write, against a real
 * PostgreSQL, as the API's login in a STAFF context under the key of the act, `staff.mfa.enrol` (a Senior Ops at its own hub, a Platform
 * Admin at every hub). The mechanism is the reset's (migration 0030, `staff-sessions-mfa-reset.db.test.ts`): the rows only the
 * `authentication` capability reached are admitted to the act's own key, bound to a person the caller's scope shows and to the exact shape
 * of the act. The person is `ACTIVE`, in a role that signs in without an authenticator, has a password and holds no `ACTIVE` factor; the
 * act issues one `MFA_FIRST_ENROLMENT` grant and queues its message, and creates no factor and changes no identity.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000c';
const ENROL = 'staff.mfa.enrol';
const RESET = 'staff.mfa.reset';

let database: TestDatabase;
let admin: pg.Client;
let built: BuiltService;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  await admin.connect();
  await admin.query(`insert into hub (id, name) values ($1, 'Takoradi')`, [HUB_B]);
  built = buildService(database, { poolMax: 3 });
});

afterAll(async () => {
  await admin.end();
  await built.close();
  await database.drop();
});

interface Scope {
  readonly mode: 'SET' | 'ALL';
  readonly hubs?: readonly string[];
}
const OWN_A: Scope = { mode: 'SET', hubs: [HUB_A] };
const ALL: Scope = { mode: 'ALL' };

function acting(
  key: string | null,
  scope: Scope = ALL,
  principalId: string = randomUUID(),
): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'staff-mfa-enrol-write-path-test',
    hubScopeMode: scope.mode,
    authorizedHubIds: scope.hubs ?? [],
    ...(key === null ? {} : { authorizationKey: key }),
  };
}

type Tx = Parameters<Parameters<BuiltService['service']['transactionWithContext']>[1]>[0];

async function codeOf(
  context: SecurityContext,
  work: (tx: Tx) => Promise<unknown>,
): Promise<string | undefined> {
  try {
    await built.service.transactionWithContext(context, work);
    return undefined;
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return failure.code;
  }
}

const run = <T>(context: SecurityContext, work: (tx: Tx) => Promise<T>): Promise<T> =>
  built.service.transactionWithContext(context, work);

/** Runs `work` after the person has been locked as the act locks it first (`melarc.staff_locked_facts`), which binds the arms below. */
const locked =
  <T>(id: string, work: (tx: Tx) => Promise<T>) =>
  async (tx: Tx): Promise<T> => {
    await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
    return work(tx);
  };

/** Sets the binding directly, for a key the function refuses: it shows that an arm names its key, whatever binds. */
const bound =
  <T>(id: string, work: (tx: Tx) => Promise<T>) =>
  async (tx: Tx): Promise<T> => {
    await tx.execute(sql`select set_config('melarc.locked_identity', ${id}, true)`);
    return work(tx);
  };

/** The person a first authenticator is sent to: `ACTIVE`, Ops Staff (a role that signs in without one), with a password, in the hub given. */
const ordinary = (
  hub: string | null = HUB_A,
  overrides: Partial<StaffRow> = {},
): Promise<StaffRow> => insertStaff(admin, staffRow({ primaryHubId: hub, ...overrides }));

const activeFactorOf = async (target: StaffRow): Promise<void> => {
  const factor = await insertFactor(admin, factorRow(target.id));
  await activateFactor(admin, factor.id);
};

/** The grant the act issues, as the store writes it; `overrides` bend one column at a time. */
const issue =
  (
    target: StaffRow,
    issuedBy: string,
    overrides: { purpose?: string; episode?: string | null; id?: string } = {},
  ) =>
  (tx: Tx) =>
    tx.execute(sql`
      insert into setup_grant (id, principal_type, principal_id, purpose, token_hash, issued_at, expires_at, state, issued_by, episode_id)
      values (${overrides.id ?? randomUUID()}::uuid, 'STAFF', ${target.id}::uuid, ${overrides.purpose ?? 'MFA_FIRST_ENROLMENT'},
              ${hashOf(randomUUID())}, clock_timestamp(), clock_timestamp() + interval '30 minutes', 'PENDING', ${issuedBy}::uuid,
              ${overrides.episode ?? null}::uuid)`);

describe('the person a first authenticator is sent to (staff.mfa.enrol)', () => {
  const select = (id: string) => (tx: Tx) =>
    tx.execute(sql`select id from staff_identity where id = ${id}::uuid`);
  const lock = (id: string) => (tx: Tx) =>
    tx.execute(sql`select id from staff_identity where id = ${id}::uuid for no key update`);

  // Break caught: the scope not applying to the act's read and lock (a Senior Ops reaching another hub's people), or the key not named.
  it('reads and locks the people of its scope, and no other, under its own key alone', async () => {
    const here = await ordinary(HUB_A);
    const there = await ordinary(HUB_B);
    const hubless = await ordinary(null);

    for (const work of [select, lock]) {
      expect((await run(acting(ENROL, OWN_A), work(here.id))).rows).toHaveLength(1);
      expect((await run(acting(ENROL, OWN_A), work(there.id))).rows).toHaveLength(0);
      // A person with no primary hub is reached by the all-hub scope alone (a Platform Admin's).
      expect((await run(acting(ENROL, OWN_A), work(hubless.id))).rows).toHaveLength(0);
      expect((await run(acting(ENROL, ALL), work(there.id))).rows).toHaveLength(1);
      expect((await run(acting(ENROL, ALL), work(hubless.id))).rows).toHaveLength(1);
    }
    for (const key of ['settings.reason.read', null]) {
      expect((await run(acting(key, ALL), select(there.id))).rows).toHaveLength(0);
    }
  });

  // Break caught: the lock arm admitting a change: the act sends a link and never rewrites the person.
  it('changes nothing of the person', async () => {
    const target = await ordinary(HUB_A);
    const noop = (tx: Tx) =>
      tx.execute(sql`update staff_identity set status = status where id = ${target.id}::uuid`);

    expect(await codeOf(acting(ENROL, ALL), noop)).toBe('42501');
  });

  // Break caught: the facts the act reads under the lock refused to its key (the act could not judge the person), or given to any key.
  it('reads the facts of the person under the lock, under its key', async () => {
    const target = await ordinary(HUB_A);
    const facts = (tx: Tx) =>
      tx.execute(
        sql`select privileged, has_credential, has_active_factor from melarc.staff_locked_facts(${target.id}::uuid)`,
      );

    expect((await run(acting(ENROL, OWN_A), facts)).rows).toEqual([
      { privileged: false, has_credential: true, has_active_factor: false },
    ]);
    expect(await codeOf(acting('settings.reason.read', ALL), facts)).toBe('42501');
  });
});

describe('the link to a first authenticator', () => {
  // Break caught: no arm to issue the link, or one that is not bound to the person the act locked.
  it('is issued to an ordinary person of its scope who has a password and no authenticator, once locked', async () => {
    const target = await ordinary(HUB_A);
    const enroller = acting(ENROL, OWN_A);

    expect(await codeOf(enroller, issue(target, enroller.principalId))).toBe('42501');
    expect(
      (await run(enroller, locked(target.id, issue(target, enroller.principalId)))).rowCount,
    ).toBe(1);
  });

  // Break caught: each condition of the person, and each column of the grant, that the arm must hold.
  it.each([
    ['a person in a role that needs an authenticator', { roleBundleId: BUNDLE_IDS.seniorOps }, {}],
    ['a person with no password', { credentialHash: null, credentialEstablishedAt: null }, {}],
    ['a suspended person', { status: 'SUSPENDED' }, {}],
    ['a grant of another purpose', {}, { purpose: 'MFA_REENROLMENT' }],
    ['a grant that carries a reset episode', {}, { episode: randomUUID() }],
  ] as const)('refuses the link for %s', async (_name, person, grant) => {
    const target = await ordinary(HUB_A, person);
    const enroller = acting(ENROL, ALL);

    expect(
      await codeOf(enroller, bound(target.id, issue(target, enroller.principalId, grant))),
    ).toBe('42501');
  });

  // Break caught (the definition of the act): a person who already holds an ACTIVE authenticator sent a link to add another.
  it('refuses the link for a person who holds an active authenticator', async () => {
    const target = await ordinary(HUB_A);
    await activeFactorOf(target);
    const enroller = acting(ENROL, ALL);

    expect(await codeOf(enroller, locked(target.id, issue(target, enroller.principalId)))).toBe(
      '42501',
    );
  });

  // Break caught: the link issued in another officer's name, to the caller themselves, or under another key.
  it('refuses a link in another officer’s name, to oneself, or under another key', async () => {
    const target = await ordinary(HUB_A);
    const enroller = acting(ENROL, ALL);

    expect(await codeOf(enroller, locked(target.id, issue(target, randomUUID())))).toBe('42501');
    expect(
      await codeOf(acting(ENROL, ALL, target.id), bound(target.id, issue(target, target.id))),
    ).toBe('42501');
    const resetter = acting(RESET, ALL);
    expect(await codeOf(resetter, bound(target.id, issue(target, resetter.principalId)))).toBe(
      '42501',
    );
  });

  // Break caught: the read and update arms not bound to the locked person and to the act's own purpose.
  it('reads and ends the pending link of the locked person, and no other grant', async () => {
    const target = await ordinary(HUB_A);
    const other = await ordinary(HUB_A);
    const enroller = acting(ENROL, ALL);
    const mine = await insertGrant(
      admin,
      grantRow({
        principalId: target.id,
        purpose: 'MFA_FIRST_ENROLMENT',
        issuedBy: enroller.principalId,
      }),
    );
    const reenrolment = await insertGrant(
      admin,
      grantRow({ principalId: target.id, purpose: 'MFA_REENROLMENT', episodeId: randomUUID() }),
    );
    const theirs = await insertGrant(
      admin,
      grantRow({ principalId: other.id, purpose: 'MFA_FIRST_ENROLMENT', issuedBy: randomUUID() }),
    );
    const read = (tx: Tx) =>
      tx.execute(
        sql`select id from setup_grant where id = any(${`{${[mine.id, reenrolment.id, theirs.id].join(',')}}`}::uuid[])`,
      );
    const end = (id: string, state: string) => (tx: Tx) =>
      tx.execute(sql`update setup_grant set state = ${state} where id = ${id}::uuid`);

    expect((await run(enroller, locked(target.id, read))).rows).toEqual([{ id: mine.id }]);
    expect((await run(enroller, read)).rows).toEqual([]);
    expect(
      (await run(enroller, locked(target.id, end(reenrolment.id, 'SUPERSEDED')))).rowCount,
    ).toBe(0);
    expect((await run(enroller, locked(target.id, end(theirs.id, 'SUPERSEDED')))).rowCount).toBe(0);
    expect(await codeOf(enroller, locked(target.id, end(mine.id, 'CONSUMED')))).toBe('42501');
    expect((await run(enroller, locked(target.id, end(mine.id, 'SUPERSEDED')))).rowCount).toBe(1);
  });
});

describe('the message of the link', () => {
  const queue =
    (target: StaffRow, grantId: string, kind = 'MFA_FIRST_ENROLMENT') =>
    (tx: Tx) =>
      tx.execute(sql`
      insert into credential_delivery_job (id, kind, redemption_record_type, redemption_record_id, principal_type, principal_id, channel, state,
                                           next_attempt_at, expires_at, provider_dedupe_id, payload_ciphertext, payload_nonce, payload_key_version,
                                           payload_envelope_version)
      values (${randomUUID()}::uuid, ${kind}, 'SETUP_GRANT', ${grantId}::uuid, 'STAFF', ${target.id}::uuid, 'EMAIL', 'QUEUED',
              clock_timestamp(), clock_timestamp() + interval '30 minutes', ${randomUUID()}, ${Buffer.alloc(40, 7)}, ${Buffer.alloc(12, 3)}, 1, 1)`);

  // Break caught: no arm to queue the message, or one that queues another kind, for a grant another officer issued, or unbound.
  it('queues the message of a link it issued to the locked person, and no other', async () => {
    const target = await ordinary(HUB_A);
    const enroller = acting(ENROL, ALL);
    const mine = await insertGrant(
      admin,
      grantRow({
        principalId: target.id,
        purpose: 'MFA_FIRST_ENROLMENT',
        issuedBy: enroller.principalId,
      }),
    );
    const other = await ordinary(HUB_A);
    const theirs = await insertGrant(
      admin,
      grantRow({ principalId: other.id, purpose: 'MFA_FIRST_ENROLMENT', issuedBy: randomUUID() }),
    );

    expect(await codeOf(enroller, queue(target, mine.id))).toBe('42501');
    expect(
      await codeOf(enroller, locked(target.id, queue(target, mine.id, 'MFA_REENROLMENT'))),
    ).toBe('42501');
    expect(await codeOf(enroller, locked(other.id, queue(other, theirs.id)))).toBe('42501');
    expect((await run(enroller, locked(target.id, queue(target, mine.id)))).rowCount).toBe(1);

    const cancel = (tx: Tx) =>
      tx.execute(sql`
        update credential_delivery_job
           set state = 'CANCELLED', outcome_class = 'CANCELLED', payload_ciphertext = null, payload_nonce = null, payload_key_version = null,
               payload_envelope_version = null, payload_erased_at = clock_timestamp()
         where redemption_record_id = ${mine.id}::uuid and state in ('QUEUED', 'LEASED', 'RETRYABLE')`);
    expect((await run(enroller, cancel)).rowCount).toBe(0);
    expect((await run(enroller, locked(target.id, cancel))).rowCount).toBe(1);
  });
});

describe('the factors of the person', () => {
  // Break caught: the act able to create a factor, or to rewrite one: the code that activates a factor is the person's alone.
  it('reads the locked person’s factors and creates or changes none', async () => {
    const target = await ordinary(HUB_A);
    const factor = await insertFactor(admin, factorRow(target.id));
    const enroller = acting(ENROL, ALL);
    const read = (tx: Tx) =>
      tx.execute(sql`select id from mfa_factor where staff_identity_id = ${target.id}::uuid`);

    expect((await run(enroller, locked(target.id, read))).rows).toEqual([{ id: factor.id }]);
    expect((await run(enroller, read)).rows).toEqual([]);
    expect(
      (
        await run(
          enroller,
          locked(target.id, (tx) =>
            tx.execute(sql`update mfa_factor set status = 'REVOKED' where id = ${factor.id}::uuid`),
          ),
        )
      ).rowCount,
    ).toBe(0);
    expect(
      await codeOf(
        enroller,
        locked(target.id, (tx) =>
          tx.execute(sql`
            insert into mfa_factor (id, staff_identity_id, factor_type, status, secret_ciphertext, secret_nonce, secret_key_version,
                                    secret_envelope_version, created_by_purpose)
            values (${randomUUID()}::uuid, ${target.id}::uuid, 'TOTP', 'PENDING', ${Buffer.alloc(40, 7)}, ${Buffer.alloc(12, 3)}, 1, 1,
                    'MFA_FIRST_ENROLMENT')`),
        ),
      ),
    ).toBe('42501');
  });
});
