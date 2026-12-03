import { randomInt, randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { runSeed } from '../../src/platform/database/seed/seed-helper.js';
import { PROVISIONING_ROLE } from '../../src/platform/database/technical-roles.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { RESERVED_SYSTEM_ACTOR_ID } from '../../src/staff/reserved-system-actor.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { vendorFixturePlan } from '../../src/tools/fixtures/vendor-fixture.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { builtBefore } from './support/history-before.js';
import { HUB_A as HISTORY_HUB } from './support/rls-fixture.js';
import { insertStaff, staffRow } from './support/identities.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';
import { insertVendor, vendorRow, type VendorRow } from './support/vendors.js';

/**
 * S8.6, S8.7 and S8.8 (SLICE-008 Milestone A; migrations 0137, 0138 and 0139), against a real PostgreSQL, as the API's login (`melarc_api_runtime`) in a STAFF context whose
 * authorization key is the key of the operation, and as the cluster administrator where a rule is held for every writer. The claims:
 *
 * - **The creation** writes the organisation (`PENDING_SENIOR_OPS_REVIEW`, made by the caller, undecided, in a hub of its grant), its `ACTIVE` account, its credential with no secret and
 *   no delivery channel, and its allowance, under `vendor.organization.create` and no other key; and reads back only the one row it made while it is pending.
 * - **The decision** writes the four decision columns of an organisation of the caller's hubs and nothing else, under `vendor.organization.approve`; the delivery channel is chosen by one
 *   function, for the account the transaction has locked and for a kind the account registered.
 * - **The machine** (state-machines.md section 24) is held for every writer: every pair of statuses but the five of the table is refused, a decision is written once and the identity of an
 *   organisation is kept; an approval needs the channel chosen.
 * - **The checker** is not the maker unless the maker's bundle holds the approval at tier P (a Platform Admin) or the maker is the reserved system actor, for every kind of maker.
 * - **The allowance**: one row for each organisation, safe from the first day, read by an all-hub `vendor.read` and by the vendor it is about, written by the creation and the seed alone;
 *   the row of an organisation that existed before the migration is made by it, and the fixture makes its own.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';
const CREATE = 'vendor.organization.create';
const APPROVE = 'vendor.organization.approve';
const READ = 'vendor.read';
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CHECKER_CONSTRAINT = 'vendor_organization_checker_is_not_maker';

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

interface Scope {
  readonly mode: 'SET' | 'ALL';
  readonly hubs?: readonly string[];
}
const OWN_A: Scope = { mode: 'SET', hubs: [HUB_A] };
const OWN_B: Scope = { mode: 'SET', hubs: [HUB_B] };
const ALL: Scope = { mode: 'ALL' };

/** A staff member's context for the operation whose key is given, as the guard builds it from the grant that authorizes it. */
function acting(
  key: string | null,
  scope: Scope = OWN_A,
  principalId: string = randomUUID(),
): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'vendor-organization-write-path-test',
    hubScopeMode: scope.mode,
    authorizedHubIds: scope.hubs ?? [],
    ...(key === null ? {} : { authorizationKey: key }),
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
const codeOf = async (context: SecurityContext, work: Work): Promise<string | undefined> =>
  (await refusal(context, work))?.code;

/** Runs the work and lets a refusal by the server pass: what a test then asserts is that nothing changed. */
async function attempt(context: SecurityContext, work: Work): Promise<void> {
  await refusal(context, work);
}

const identifier = (): string =>
  Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

interface Made {
  readonly organizationId: string;
  readonly accountId: string;
  readonly maker: string;
}

/** What the creation sends, in its order: the organisation, the account, the credential and the allowance. No `RETURNING`: the creator's own read is not what admits the writes. */
function creation(
  maker: string,
  options: {
    readonly hub?: string;
    readonly status?: string;
    readonly createdBy?: string;
    readonly decidedBy?: string | null;
    readonly accountStatus?: string;
    readonly secret?: boolean;
    readonly channel?: string | null;
    readonly lockout?: boolean;
    readonly allowanceState?: string;
    readonly skip?: 'allowance';
  } = {},
): { made: Made; work: Work } {
  const made = { organizationId: randomUUID(), accountId: randomUUID(), maker };
  const work: Work = async (tx: Tx) => {
    await tx.execute(sql`
      insert into vendor_organization (id, responsible_hub_id, legal_name, contact_phone, operational_status, created_by, decided_by, decided_at)
      values (${made.organizationId}::uuid, ${options.hub ?? HUB_A}::uuid, 'Asante Fabrics Ltd', '+233241234567',
              ${options.status ?? 'PENDING_SENIOR_OPS_REVIEW'}, ${options.createdBy ?? maker}::uuid,
              ${options.decidedBy ?? null}::uuid, ${options.decidedBy === undefined || options.decidedBy === null ? null : new Date()}::timestamptz)`);
    await tx.execute(sql`
      insert into vendor_account (id, vendor_organization_id, account_identifier, status)
      values (${made.accountId}::uuid, ${made.organizationId}::uuid, ${identifier()}, ${options.accountStatus ?? 'ACTIVE'})`);
    await tx.execute(
      options.secret === true
        ? sql`insert into vendor_credential (vendor_account_id, recovery_email, secret_hash, credential_established_at, credential_generation)
              values (${made.accountId}::uuid, 'owner@asante.example', 'x', now(), 1)`
        : options.channel === undefined || options.channel === null
          ? options.lockout === true
            ? sql`insert into vendor_credential (vendor_account_id, recovery_email, failed_attempt_count)
                  values (${made.accountId}::uuid, 'owner@asante.example', 1)`
            : sql`insert into vendor_credential (vendor_account_id, recovery_email)
                  values (${made.accountId}::uuid, 'owner@asante.example')`
          : sql`insert into vendor_credential (vendor_account_id, recovery_email, delivery_channel)
                values (${made.accountId}::uuid, 'owner@asante.example', ${options.channel})`,
    );
    if (options.skip !== 'allowance') {
      await tx.execute(
        sql`insert into vendor_account_allowance (id, vendor_organization_id, state)
            values (${randomUUID()}::uuid, ${made.organizationId}::uuid, ${options.allowanceState ?? 'DISABLED_PREPAYMENT_ONLY'})`,
      );
    }
  };
  return { made, work };
}

/** A pending application arranged as the administrator, by the maker given (a staff identity may exist for it or not), with the credential holding what `recovery` says. */
async function pendingApplication(
  maker: string = RESERVED_SYSTEM_ACTOR_ID,
  recovery: { readonly email?: string | null; readonly phone?: string | null } = {},
  hub: string = HUB_A,
): Promise<VendorRow & { readonly makerId: string }> {
  const row = vendorRow({
    organizationStatus: 'PENDING_SENIOR_OPS_REVIEW',
    hubId: hub,
    recoveryEmail: recovery.email === undefined ? 'owner@asante.example' : recovery.email,
    recoveryPhone: recovery.phone === undefined ? null : recovery.phone,
    deliveryChannel: null,
  });
  await insertVendor(admin, row);
  if (maker !== RESERVED_SYSTEM_ACTOR_ID) {
    await admin.query(`alter table vendor_organization disable trigger user`);
    try {
      await admin.query(`update vendor_organization set created_by = $2 where id = $1`, [
        row.organizationId,
        maker,
      ]);
    } finally {
      await admin.query(`alter table vendor_organization enable trigger user`);
    }
  }
  return { ...row, makerId: maker };
}

const stored = async (
  organizationId: string,
): Promise<{
  operational_status: string;
  decided_by: string | null;
  decision_reason: string | null;
}> =>
  (
    await admin.query<{
      operational_status: string;
      decided_by: string | null;
      decision_reason: string | null;
    }>(
      `select operational_status, decided_by, decision_reason from vendor_organization where id = $1`,
      [organizationId],
    )
  ).rows[0] ?? { operational_status: '', decided_by: null, decision_reason: null };

describe('the creation (vendor.organization.create)', () => {
  it('writes the organisation, its account, its credential and its allowance, in the safe shape', async () => {
    const maker = randomUUID();
    const { made, work } = creation(maker);
    expect(await refusal(acting(CREATE, OWN_A, maker), work)).toBeUndefined();
    expect(
      (
        await admin.query(
          `select operational_status, created_by, decided_by, decided_at, decision_reason, responsible_hub_id from vendor_organization where id = $1`,
          [made.organizationId],
        )
      ).rows,
    ).toEqual([
      {
        operational_status: 'PENDING_SENIOR_OPS_REVIEW',
        created_by: maker,
        decided_by: null,
        decided_at: null,
        decision_reason: null,
        responsible_hub_id: HUB_A,
      },
    ]);
    expect(
      (
        await admin.query(
          `select a.status as account_status, c.secret_hash, c.credential_generation, c.failed_attempt_count, c.locked_until, c.delivery_channel, c.recovery_email, c.recovery_phone
             from vendor_account a join vendor_credential c on c.vendor_account_id = a.id where a.id = $1`,
          [made.accountId],
        )
      ).rows,
    ).toEqual([
      {
        account_status: 'ACTIVE',
        secret_hash: null,
        credential_generation: '0',
        failed_attempt_count: 0,
        locked_until: null,
        delivery_channel: null,
        recovery_email: 'owner@asante.example',
        recovery_phone: null,
      },
    ]);
    expect(
      (
        await admin.query(
          `select state, decided_by, decided_at, reason from vendor_account_allowance where vendor_organization_id = $1`,
          [made.organizationId],
        )
      ).rows,
    ).toEqual([
      { state: 'DISABLED_PREPAYMENT_ONLY', decided_by: null, decided_at: null, reason: null },
    ]);
  });

  // Break caught: the key of the decision, or a read key, or none, being able to make a vendor.
  it.each([[APPROVE], [READ], ['vendor.credential.recover'], ['staff.identity.create'], [null]])(
    'is refused under the key %s, and writes nothing',
    async (key) => {
      const maker = randomUUID();
      const { made, work } = creation(maker);
      expect(await codeOf(acting(key, OWN_A, maker), work)).toBe('42501');
      expect(
        (
          await admin.query(`select 1 from vendor_organization where id = $1`, [
            made.organizationId,
          ])
        ).rowCount,
      ).toBe(0);
    },
  );

  // Break caught: a vendor placed in a hub the officer's grant does not reach; and the all-hub grant of a Platform Admin being narrowed to nothing.
  it('places an organisation only in a hub of the grant: another hub is refused, and the all-hub grant reaches every hub', async () => {
    const maker = randomUUID();
    expect(await codeOf(acting(CREATE, OWN_A, maker), creation(maker, { hub: HUB_B }).work)).toBe(
      '42501',
    );
    expect(await codeOf(acting(CREATE, OWN_B, maker), creation(maker, { hub: HUB_A }).work)).toBe(
      '42501',
    );
    expect(
      await refusal(acting(CREATE, ALL, maker), creation(maker, { hub: HUB_B }).work),
    ).toBeUndefined();
    expect(
      await refusal(acting(CREATE, OWN_B, maker), creation(maker, { hub: HUB_B }).work),
    ).toBeUndefined();
  });

  // Break caught: an organisation made in the name of another officer, one that arrives decided or already active, an account that is not ACTIVE, a credential that arrives with a secret, a lockout or a chosen channel, an allowance that arrives enabled.
  it.each([
    ['another officer’s name', { createdBy: randomUUID() }],
    ['a status other than pending', { status: 'ACTIVE' }],
    ['a decision already made', { status: 'ACTIVE', decidedBy: randomUUID() }],
    ['an account that is not active', { accountStatus: 'SUSPENDED' }],
    ['a secret', { secret: true }],
    ['a delivery channel already chosen', { channel: 'EMAIL' }],
    ['a lockout', { lockout: true }],
    ['an allowance that is enabled', { allowanceState: 'ENABLED' }],
  ] as const)('refuses %s', async (_name, options) => {
    const maker = randomUUID();
    const { made, work } = creation(maker, options);
    const refused = await codeOf(acting(CREATE, OWN_A, maker), work);
    expect(['42501', '23514']).toContain(refused);
    expect(
      (await admin.query(`select 1 from vendor_organization where id = $1`, [made.organizationId]))
        .rowCount,
    ).toBe(0);
  });

  // Break caught: a credential or an allowance made for an organisation the creator did not just make, or one it can no longer read.
  it('writes an account only beside an organisation it made and still reads, and an allowance the same', async () => {
    const maker = randomUUID();
    const other = await pendingApplication();
    expect(
      await codeOf(acting(CREATE, OWN_A, maker), async (tx) => {
        await tx.execute(
          sql`insert into vendor_account (id, vendor_organization_id, account_identifier, status)
              values (${randomUUID()}::uuid, ${other.organizationId}::uuid, ${identifier()}, 'ACTIVE')`,
        );
      }),
    ).toBe('42501');
    const decided = await insertVendor(admin, vendorRow());
    expect(
      await codeOf(acting(CREATE, OWN_A, maker), async (tx) => {
        await tx.execute(
          sql`insert into vendor_account_allowance (id, vendor_organization_id)
              values (${randomUUID()}::uuid, ${decided.organizationId}::uuid)`,
        );
      }),
    ).toBe('42501');
  });

  // Break caught: the creator reading the other applications of its hub, or the one it made after it was decided.
  it('reads back only the pending organisation it made', async () => {
    const maker = randomUUID();
    const { made, work } = creation(maker);
    const mine = await built.service.transactionWithContext(
      acting(CREATE, OWN_A, maker),
      async (tx) => {
        await work(tx);
        const own = await tx.execute(
          sql`select id from vendor_organization where id = ${made.organizationId}::uuid`,
        );
        const rest = await tx.execute(sql`select id from vendor_organization`);
        return { own: own.rows.length, all: rest.rows.length };
      },
    );
    expect(mine).toEqual({ own: 1, all: 1 });
    await pendingApplication();
    await insertVendor(admin, vendorRow());
    const later = await built.service.transactionWithContext(
      acting(CREATE, OWN_A, maker),
      async (tx) =>
        (await tx.execute(sql`select id from vendor_organization`)).rows.map((row) => row.id),
    );
    expect(later).toEqual([made.organizationId]);
  });

  // Break caught: a grant of DELETE, or of an update of the recovery channel's address columns or of the secret, slipping in with the write path.
  it('cannot delete an organisation, change a recovery address or write a secret afterwards', async () => {
    const maker = randomUUID();
    const { made, work } = creation(maker);
    expect(await refusal(acting(CREATE, OWN_A, maker), work)).toBeUndefined();
    const context = acting(CREATE, OWN_A, maker);
    expect(
      await codeOf(context, (tx) =>
        tx.execute(sql`delete from vendor_organization where id = ${made.organizationId}::uuid`),
      ),
    ).toBe('42501');
    expect(
      await codeOf(context, (tx) =>
        tx.execute(
          sql`update vendor_credential set recovery_email = 'someone@else.example' where vendor_account_id = ${made.accountId}::uuid`,
        ),
      ),
    ).toBe('42501');
    // The column is the authentication capability's: a staff context holds the privilege the capability's policy needs, but no policy of a staff key admits the row, so nothing is written.
    await attempt(context, (tx) =>
      tx.execute(
        sql`update vendor_credential set secret_hash = 'x' where vendor_account_id = ${made.accountId}::uuid`,
      ),
    );
    expect(
      (
        await admin.query(
          `select secret_hash from vendor_credential where vendor_account_id = $1`,
          [made.accountId],
        )
      ).rows,
    ).toEqual([{ secret_hash: null }]);
  });
});

describe('the delivery channel (melarc.choose_vendor_delivery_channel)', () => {
  const lockedChoice =
    (accountId: string, channel: string, lockId: string = accountId): Work =>
    async (tx) => {
      await tx.execute(sql`select * from melarc.vendor_locked_facts(${lockId}::uuid)`);
      const answer = await tx.execute(
        sql`select melarc.choose_vendor_delivery_channel(${accountId}::uuid, ${channel}) as chosen`,
      );
      if (answer.rows[0]?.chosen !== true) throw new Error('not chosen');
    };
  const channelOf = async (accountId: string): Promise<string | null> =>
    (
      await admin.query<{ delivery_channel: string | null }>(
        `select delivery_channel from vendor_credential where vendor_account_id = $1`,
        [accountId],
      )
    ).rows[0]?.delivery_channel ?? null;

  it('records the kind the approver chose, for the account the transaction locked', async () => {
    const application = await pendingApplication(undefined, {
      email: 'a@x.example',
      phone: '+233201234567',
    });
    expect(
      await refusal(acting(APPROVE, OWN_A), lockedChoice(application.accountId, 'PHONE')),
    ).toBeUndefined();
    expect(await channelOf(application.accountId)).toBe('PHONE');
  });

  // Break caught: a kind the account never registered being stored, which a setup link would then be queued to.
  it('answers false, and writes nothing, for a kind the account never registered', async () => {
    const application = await pendingApplication(undefined, { email: 'a@x.example', phone: null });
    const answer = await built.service.transactionWithContext(
      acting(APPROVE, OWN_A),
      async (tx) => {
        await tx.execute(
          sql`select * from melarc.vendor_locked_facts(${application.accountId}::uuid)`,
        );
        return (
          await tx.execute(
            sql`select melarc.choose_vendor_delivery_channel(${application.accountId}::uuid, 'PHONE') as chosen`,
          )
        ).rows[0]?.chosen;
      },
    );
    expect(answer).toBe(false);
    expect(await channelOf(application.accountId)).toBeNull();
  });

  // Break caught: the choice being made under another key, for an account the transaction did not lock, for a kind that is not one, or after the decision.
  it('refuses another key, an account that was not locked, a kind that is not one, and an application that is no longer pending', async () => {
    const application = await pendingApplication();
    const other = await pendingApplication();
    for (const key of [READ, CREATE, 'vendor.credential.recover', null]) {
      expect(
        await codeOf(acting(key, OWN_A), async (tx) => {
          await tx.execute(
            sql`select melarc.choose_vendor_delivery_channel(${application.accountId}::uuid, 'EMAIL')`,
          );
        }),
      ).toBe('42501');
    }
    expect(
      await codeOf(
        acting(APPROVE, OWN_A),
        lockedChoice(application.accountId, 'EMAIL', other.accountId),
      ),
    ).toBe('42501');
    expect(
      await codeOf(acting(APPROVE, OWN_A), async (tx) => {
        await tx.execute(
          sql`select * from melarc.vendor_locked_facts(${application.accountId}::uuid)`,
        );
        await tx.execute(
          sql`select melarc.choose_vendor_delivery_channel(${application.accountId}::uuid, 'FAX')`,
        );
      }),
    ).toBe('22023');
    const decided = await insertVendor(admin, vendorRow());
    expect(
      await codeOf(acting(APPROVE, OWN_A), async (tx) => {
        await tx.execute(sql`select * from melarc.vendor_locked_facts(${decided.accountId}::uuid)`);
        await tx.execute(
          sql`select melarc.choose_vendor_delivery_channel(${decided.accountId}::uuid, 'EMAIL')`,
        );
      }),
    ).toBe('55000');
    expect(await channelOf(application.accountId)).toBeNull();
  });

  it('does not lock, and so does not choose for, an account outside the hubs of the grant', async () => {
    const application = await pendingApplication(undefined, {}, HUB_B);
    expect(await codeOf(acting(APPROVE, OWN_A), lockedChoice(application.accountId, 'EMAIL'))).toBe(
      '42501',
    );
    expect(await channelOf(application.accountId)).toBeNull();
  });
});

describe('the decision (vendor.organization.approve)', () => {
  /** The decision as the service writes it: the account locked, the channel chosen (an approval), then the four columns of the organisation. */
  const decide =
    (
      application: { organizationId: string; accountId: string },
      decider: string,
      status: string,
      options: { reason?: string | null; chooseChannel?: boolean; by?: string; at?: boolean } = {},
    ): Work =>
    async (tx) => {
      await tx.execute(
        sql`select * from melarc.vendor_locked_facts(${application.accountId}::uuid)`,
      );
      if (status === 'ACTIVE' && options.chooseChannel !== false) {
        await tx.execute(
          sql`select melarc.choose_vendor_delivery_channel(${application.accountId}::uuid, 'EMAIL')`,
        );
      }
      await tx.execute(
        sql`update vendor_organization
               set operational_status = ${status}, decided_by = ${options.by ?? decider}::uuid,
                   decided_at = ${options.at === false ? null : sql`now()`}, decision_reason = ${options.reason ?? null}
             where id = ${application.organizationId}::uuid`,
      );
    };

  it('approves a pending application of its hub, and records the decider and the moment', async () => {
    const application = await pendingApplication();
    const decider = randomUUID();
    expect(
      await refusal(acting(APPROVE, OWN_A, decider), decide(application, decider, 'ACTIVE')),
    ).toBeUndefined();
    const row = await stored(application.organizationId);
    expect(row).toMatchObject({ operational_status: 'ACTIVE', decided_by: decider });
  });

  it('rejects with its reason, and a rejection without one is refused by the table', async () => {
    const application = await pendingApplication();
    const other = await pendingApplication();
    const decider = randomUUID();
    expect(
      await refusal(
        acting(APPROVE, OWN_A, decider),
        decide(application, decider, 'REJECTED', { reason: 'Not a registered business' }),
      ),
    ).toBeUndefined();
    expect(await stored(application.organizationId)).toMatchObject({
      operational_status: 'REJECTED',
      decision_reason: 'Not a registered business',
    });
    expect(await codeOf(acting(APPROVE, OWN_A, decider), decide(other, decider, 'REJECTED'))).toBe(
      '23514',
    );
    expect((await stored(other.organizationId)).operational_status).toBe(
      'PENDING_SENIOR_OPS_REVIEW',
    );
  });

  // Break caught: an approval that leaves a vendor active with nowhere to send its setup link, whoever writes it.
  it('refuses an approval while no delivery channel is chosen, for the caller and for any writer', async () => {
    const application = await pendingApplication();
    const decider = randomUUID();
    expect(
      await refusal(
        acting(APPROVE, OWN_A, decider),
        decide(application, decider, 'ACTIVE', { chooseChannel: false }),
      ),
    ).toMatchObject({ code: '23514', constraint: 'vendor_organization_approval_has_channel' });
    await expect(
      admin.query(
        `update vendor_organization set operational_status = 'ACTIVE', decided_by = $2, decided_at = now() where id = $1`,
        [application.organizationId, decider],
      ),
    ).rejects.toMatchObject({ constraint: 'vendor_organization_approval_has_channel' });
    expect((await stored(application.organizationId)).operational_status).toBe(
      'PENDING_SENIOR_OPS_REVIEW',
    );
  });

  // Break caught: the decision written under another key, in another officer's name, to a status a decision never makes, without a moment, or for an organisation of another hub.
  it('is refused under any other key, in another name, to another status, or without a moment', async () => {
    const decider = randomUUID();
    for (const key of [READ, CREATE, 'vendor.credential.recover', null]) {
      const application = await pendingApplication();
      // An error for a key the lock function refuses, and a statement that finds no row to change for a key the policy of the decision does not name.
      await attempt(
        acting(key, OWN_A, decider),
        decide(application, decider, 'REJECTED', { reason: 'no' }),
      );
      expect((await stored(application.organizationId)).operational_status).toBe(
        'PENDING_SENIOR_OPS_REVIEW',
      );
    }
    const application = await pendingApplication();
    expect(
      await codeOf(
        acting(APPROVE, OWN_A, decider),
        decide(application, decider, 'REJECTED', { reason: 'no', by: randomUUID() }),
      ),
    ).toBe('42501');
    expect(
      await codeOf(
        acting(APPROVE, OWN_A, decider),
        decide(application, decider, 'SUSPENDED', { reason: 'no' }),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        acting(APPROVE, OWN_A, decider),
        decide(application, decider, 'REJECTED', { reason: 'no', at: false }),
      ),
    ).toBeDefined();
    expect((await stored(application.organizationId)).operational_status).toBe(
      'PENDING_SENIOR_OPS_REVIEW',
    );
  });

  it('changes nothing of an organisation outside the hubs of its grant', async () => {
    const application = await pendingApplication(undefined, {}, HUB_B);
    const decider = randomUUID();
    // The lock finds no account in the scope and the update finds no row: nothing is written, and nothing is said of the record.
    await attempt(
      acting(APPROVE, OWN_A, decider),
      decide(application, decider, 'REJECTED', { reason: 'no' }),
    );
    expect((await stored(application.organizationId)).operational_status).toBe(
      'PENDING_SENIOR_OPS_REVIEW',
    );
    expect(
      await refusal(
        acting(APPROVE, ALL, decider),
        decide(application, decider, 'REJECTED', { reason: 'no' }),
      ),
    ).toBeUndefined();
  });

  // Break caught: the decision being used to rewrite anything but the four columns.
  it('writes no other column of the organisation', async () => {
    const application = await pendingApplication();
    const decider = randomUUID();
    for (const column of ['legal_name', 'responsible_hub_id', 'created_by', 'contact_phone']) {
      expect(
        await codeOf(acting(APPROVE, OWN_A, decider), async (tx) => {
          await tx.execute(
            sql.raw(
              `update vendor_organization set ${column} = ${column} where id = '${application.organizationId}'`,
            ),
          );
        }),
      ).toBe('42501');
    }
  });
});

describe('the machine of an organisation, for every writer (state-machines.md section 24)', () => {
  const STATUSES = [
    'CREATED_BY_OPS',
    'PENDING_SENIOR_OPS_REVIEW',
    'ACTIVE',
    'REJECTED',
    'SUSPENDED',
    'TERMINATED',
  ] as const;
  const ALLOWED = new Set([
    'PENDING_SENIOR_OPS_REVIEW>ACTIVE',
    'PENDING_SENIOR_OPS_REVIEW>REJECTED',
    'ACTIVE>SUSPENDED',
    'SUSPENDED>ACTIVE',
    'SUSPENDED>TERMINATED',
  ]);

  /** The update that would make the move, with the decision columns the table's own checks need for the target. */
  function moveTo(from: string, to: string): string {
    if (from === 'PENDING_SENIOR_OPS_REVIEW' && to === 'ACTIVE') {
      return `operational_status = 'ACTIVE', decided_by = '${randomUUID()}', decided_at = now()`;
    }
    if (from === 'PENDING_SENIOR_OPS_REVIEW' && to === 'REJECTED') {
      return `operational_status = 'REJECTED', decided_by = '${randomUUID()}', decided_at = now(), decision_reason = 'no'`;
    }
    return `operational_status = '${to}'`;
  }

  // Break caught: a pair the table of section 24 refuses being made by a writer that is not the API (a migration, an administrator, a later task), or an allowed pair refused.
  it.each(
    STATUSES.flatMap((from) =>
      STATUSES.filter((to) => to !== from).map(
        (to) => [from, to, ALLOWED.has(`${from}>${to}`)] as const,
      ),
    ),
  )('%s to %s is %s', async (from, to, allowed) => {
    const row = await insertVendor(
      admin,
      vendorRow({
        organizationStatus: from,
        deliveryChannel: from === 'PENDING_SENIOR_OPS_REVIEW' ? 'EMAIL' : 'EMAIL',
      }),
    );
    const move = admin.query(`update vendor_organization set ${moveTo(from, to)} where id = $1`, [
      row.organizationId,
    ]);
    if (allowed) {
      await expect(move).resolves.toBeDefined();
      expect((await stored(row.organizationId)).operational_status).toBe(to);
    } else {
      await expect(move).rejects.toMatchObject({
        code: '23514',
        constraint: 'vendor_organization_transition',
      });
      expect((await stored(row.organizationId)).operational_status).toBe(from);
    }
  });

  // Break caught: a decision rewritten after it was made, by a later move or on its own, or an organisation that changes hands.
  it('keeps the decision once it is written, and the identity, the maker and the hub of the organisation', async () => {
    const row = await insertVendor(admin, vendorRow());
    for (const change of [
      `decision_reason = 'changed'`,
      `decided_by = '${randomUUID()}'`,
      `decided_at = now()`,
      `operational_status = 'SUSPENDED', decided_by = '${randomUUID()}'`,
      `created_by = '${randomUUID()}'`,
      `responsible_hub_id = '${HUB_B}'`,
      `created_at = now() - interval '1 day'`,
      `id = '${randomUUID()}'`,
    ]) {
      await expect(
        admin.query(`update vendor_organization set ${change} where id = $1`, [row.organizationId]),
      ).rejects.toMatchObject({ code: '23514' });
    }
    expect((await stored(row.organizationId)).operational_status).toBe('ACTIVE');
  });
});

describe('the checker is not the maker unless the maker is a Platform Admin (migration 0138)', () => {
  /** A staff identity of the bundle given, and a pending application it made. */
  async function applicationOf(bundle: string): Promise<{ maker: string; application: VendorRow }> {
    const maker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, roleBundleId: bundle, primaryHubId: HUB_A }));
    const application = await pendingApplication(maker);
    return { maker, application };
  }
  const approve =
    (application: VendorRow, by: string): Work =>
    async (tx) => {
      await tx.execute(
        sql`select * from melarc.vendor_locked_facts(${application.accountId}::uuid)`,
      );
      await tx.execute(
        sql`select melarc.choose_vendor_delivery_channel(${application.accountId}::uuid, 'EMAIL')`,
      );
      await tx.execute(
        sql`update vendor_organization set operational_status = 'ACTIVE', decided_by = ${by}::uuid, decided_at = now()
           where id = ${application.organizationId}::uuid`,
      );
    };

  // Break caught: the one test of every kind of maker, so that a rule that fails open for one of them is seen. Senior Ops and Ops Staff are refused with the
  // constraint's own name; a Platform Admin is accepted and both actors are recorded; the fixture's reserved actor is accepted; a maker that is no identity is no Platform Admin.
  it('refuses a Senior Ops and an Ops Staff maker deciding their own row, accepts a Platform Admin and the fixture’s actor', async () => {
    const senior = await applicationOf(BUNDLE_IDS.seniorOps);
    expect(
      await refusal(
        acting(APPROVE, OWN_A, senior.maker),
        approve(senior.application, senior.maker),
      ),
    ).toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
    expect((await stored(senior.application.organizationId)).operational_status).toBe(
      'PENDING_SENIOR_OPS_REVIEW',
    );

    const staff = await applicationOf(BUNDLE_IDS.opsStaff);
    expect(
      await refusal(acting(APPROVE, OWN_A, staff.maker), approve(staff.application, staff.maker)),
    ).toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });

    const admins = await applicationOf(BUNDLE_IDS.platformAdmin);
    expect(
      await refusal(acting(APPROVE, ALL, admins.maker), approve(admins.application, admins.maker)),
    ).toBeUndefined();
    expect(await stored(admins.application.organizationId)).toMatchObject({
      operational_status: 'ACTIVE',
      decided_by: admins.maker,
    });
    const recorded = await admin.query<{ created_by: string; decided_by: string }>(
      `select created_by, decided_by from vendor_organization where id = $1`,
      [admins.application.organizationId],
    );
    expect(recorded.rows[0]).toEqual({ created_by: admins.maker, decided_by: admins.maker });

    // The fixture: made and decided by the reserved system actor, as the seed writes it.
    const fixture = await insertVendor(admin, vendorRow());
    expect(
      (
        await admin.query(`select 1 from vendor_organization where id = $1`, [
          fixture.organizationId,
        ])
      ).rowCount,
    ).toBe(1);

    // A maker the table cannot find as an identity is no Platform Admin: the rule fails closed.
    const ghost = randomUUID();
    const orphan = await pendingApplication(ghost);
    // The channel is chosen, so that the machine has nothing to refuse and only this rule can.
    await admin.query(
      `update vendor_credential set delivery_channel = 'EMAIL' where vendor_account_id = $1`,
      [orphan.accountId],
    );
    await expect(
      admin.query(
        `update vendor_organization set operational_status = 'ACTIVE', decided_by = $2, decided_at = now() where id = $1`,
        [orphan.organizationId, ghost],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
  });

  it('holds for a row written directly as well: a decided organisation made and decided by one Senior Ops', async () => {
    const maker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, roleBundleId: BUNDLE_IDS.seniorOps }));
    await expect(
      admin.query(
        `insert into vendor_organization (id, responsible_hub_id, legal_name, contact_email, operational_status, created_by, decided_by, decided_at)
         values ($1, $2, 'Self Decided Ltd', 'a@b.example', 'ACTIVE', $3, $3, now())`,
        [randomUUID(), HUB_A, maker],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
  });

  it('is asked of the decider alone: a different decider is accepted whoever the maker was', async () => {
    const senior = await applicationOf(BUNDLE_IDS.seniorOps);
    const other = randomUUID();
    expect(
      await refusal(acting(APPROVE, OWN_A, other), approve(senior.application, other)),
    ).toBeUndefined();
    expect((await stored(senior.application.organizationId)).decided_by).toBe(other);
  });
});

describe('the account allowance (migration 0139)', () => {
  it('has exactly one row for each organisation, which a second row for it refuses', async () => {
    const maker = randomUUID();
    const { made, work } = creation(maker);
    expect(await refusal(acting(CREATE, OWN_A, maker), work)).toBeUndefined();
    await expect(
      admin.query(
        `insert into vendor_account_allowance (id, vendor_organization_id) values ($1, $2)`,
        [randomUUID(), made.organizationId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  // Break caught: a decided state without who, when and why; a decision recorded in part; a blank reason.
  it('holds who, when and why together, an enabled row decided, and no amount', async () => {
    const row = await insertVendor(admin, vendorRow());
    const change = (set: string) =>
      admin.query(`update vendor_account_allowance set ${set} where vendor_organization_id = $1`, [
        row.organizationId,
      ]);
    await expect(change(`state = 'ENABLED'`)).rejects.toMatchObject({ code: '23514' });
    await expect(change(`decided_by = '${randomUUID()}'`)).rejects.toMatchObject({ code: '23514' });
    await expect(
      change(`decided_by = '${randomUUID()}', decided_at = now(), reason = '  '`),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      change(
        `state = 'ENABLED', decided_by = '${randomUUID()}', decided_at = now(), reason = 'Reviewed'`,
      ),
    ).resolves.toBeDefined();
    const columns = (
      await admin.query<{ column_name: string }>(
        `select column_name from information_schema.columns where table_name = 'vendor_account_allowance' order by ordinal_position`,
      )
    ).rows.map((column) => column.column_name);
    expect(columns).toEqual([
      'id',
      'vendor_organization_id',
      'state',
      'decided_by',
      'decided_at',
      'reason',
      'created_at',
    ]);
  });

  // Break caught: an all-hub read widened to a hub's staff, the vendor reading another's, or any identity changing or removing the row.
  it('is read by an all-hub vendor.read and by its own vendor, and written by no one but the creation and the seed', async () => {
    const row = await insertVendor(admin, vendorRow());
    const read = (context: SecurityContext) =>
      built.service.transactionWithContext(
        context,
        async (tx) =>
          (
            await tx.execute(
              sql`select state from vendor_account_allowance where vendor_organization_id = ${row.organizationId}::uuid`,
            )
          ).rows.length,
      );
    expect(await read(acting(READ, ALL))).toBe(1);
    expect(await read(acting(READ, OWN_A))).toBe(0);
    expect(await read(acting(APPROVE, ALL))).toBe(0);
    expect(
      await read({
        principalType: 'VENDOR',
        principalId: row.accountId,
        surface: 'VENDOR_PWA',
        correlationId: 'vendor-allowance-test',
        hubScopeMode: 'SET',
        authorizedHubIds: [],
        vendorOrganizationId: row.organizationId,
      }),
    ).toBe(1);
    expect(
      await read({
        principalType: 'VENDOR',
        principalId: randomUUID(),
        surface: 'VENDOR_PWA',
        correlationId: 'vendor-allowance-test',
        hubScopeMode: 'SET',
        authorizedHubIds: [],
        vendorOrganizationId: randomUUID(),
      }),
    ).toBe(0);
    const write = (statement: string) =>
      codeOf(acting(APPROVE, ALL), (tx) => tx.execute(sql.raw(statement)));
    // The decisions of Milestone C (migration 0147) are moved by the two allowance keys alone: under the approval's key the update reaches no row (the policy of the keys names them), and nothing deletes one.
    await write(`update vendor_account_allowance set state = 'ENABLED' where true`);
    expect(
      (
        await admin.query(
          `select 1 from vendor_account_allowance where vendor_organization_id = $1 and state = 'ENABLED'`,
          [row.organizationId],
        )
      ).rows,
    ).toEqual([]);
    expect(await write(`delete from vendor_account_allowance where true`)).toBe('42501');
  });

  it('is made for an organisation that existed before the migration, by the migration', async () => {
    const before = await builtBefore(139);
    try {
      const row = await insertVendor(before.admin, vendorRow({ hubId: HISTORY_HUB }));
      await runMigrations({ url: before.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });
      const rows = (
        await before.admin.query(
          `select state, decided_by, decided_at, reason from vendor_account_allowance where vendor_organization_id = $1`,
          [row.organizationId],
        )
      ).rows;
      expect(rows).toEqual([
        { state: 'DISABLED_PREPAYMENT_ONLY', decided_by: null, decided_at: null, reason: null },
      ]);
      expect(
        (await before.admin.query(`select count(*)::int as n from vendor_account_allowance`))
          .rows[0],
      ).toEqual({ n: 1 });
    } finally {
      await before.done();
    }
  });

  it('is made by the fixture beside the organisation it makes', async () => {
    const target = await createTestDatabase();
    const clean = clientFor(target.urlFor('postgres'));
    try {
      await seedReferenceData(target);
      await clean.connect();
      const provisioning = buildService(target, { login: PROVISIONING_ROLE, poolMax: 1 });
      try {
        await runSeed(provisioning.service, vendorFixturePlan());
      } finally {
        await provisioning.close();
      }
      const rows = (
        await clean.query(
          `select a.state, a.decided_by from vendor_account_allowance a join vendor_organization o on o.id = a.vendor_organization_id`,
        )
      ).rows;
      expect(rows).toEqual([{ state: 'DISABLED_PREPAYMENT_ONLY', decided_by: null }]);
    } finally {
      await clean.end();
      await target.drop();
    }
  });
});

describe('the correction batch (migration 0142): hub, account and source state', () => {
  const names = async (scope: Scope, key: string, ids: readonly string[]): Promise<string[]> => {
    let found: string[] = [];
    await built.service.transactionWithContext(acting(key, scope), async (tx) => {
      const result = await tx.execute(
        sql`select display_name from melarc.vendor_organization_names(${`{${ids.join(',')}}`}::uuid[]) order by display_name`,
      );
      found = (result.rows as unknown as { display_name: string }[]).map((row) => row.display_name);
    });
    return found;
  };

  // Break caught: a reader of one hub given the names on an application of another, because the organisation's read policies name keys and no hub.
  it('names the officers of the applications of the caller’s hubs and of no other hub', async () => {
    const makerA = randomUUID();
    const makerB = randomUUID();
    await insertStaff(
      admin,
      staffRow({ id: makerA, fullName: 'Hub A Maker', primaryHubId: HUB_A }),
    );
    await insertStaff(
      admin,
      staffRow({ id: makerB, fullName: 'Hub B Maker', primaryHubId: HUB_B }),
    );
    const inA = await pendingApplication(makerA, {}, HUB_A);
    const inB = await pendingApplication(makerB, {}, HUB_B);
    const both = [inA.organizationId, inB.organizationId];

    expect(await names(OWN_A, READ, both)).toEqual(['Hub A Maker']);
    expect(await names(OWN_B, READ, both)).toEqual(['Hub B Maker']);
    expect(await names(OWN_A, READ, [inB.organizationId])).toEqual([]);
    expect(await names(OWN_A, APPROVE, [inB.organizationId])).toEqual([]);
    expect(await names(ALL, READ, both)).toEqual(['Hub A Maker', 'Hub B Maker']);
  });

  /** An account with no credential yet, arranged as the administrator: the account the creation's third statement would write for. */
  async function bareAccount(
    maker: string,
    status: 'PENDING_SENIOR_OPS_REVIEW' | 'ACTIVE' = 'PENDING_SENIOR_OPS_REVIEW',
  ): Promise<{ organizationId: string; accountId: string }> {
    const application = await pendingApplication(maker);
    if (status === 'ACTIVE') {
      await admin.query(`alter table vendor_organization disable trigger user`);
      try {
        await admin.query(
          `update vendor_organization set operational_status = 'ACTIVE', decided_by = $2, decided_at = now() where id = $1`,
          [application.organizationId, randomUUID()],
        );
      } finally {
        await admin.query(`alter table vendor_organization enable trigger user`);
      }
    }
    await admin.query(`delete from vendor_credential where vendor_account_id = $1`, [
      application.accountId,
    ]);
    return { organizationId: application.organizationId, accountId: application.accountId };
  }
  const credentialFor =
    (accountId: string): Work =>
    async (tx) => {
      await tx.execute(
        sql`insert into vendor_credential (vendor_account_id, recovery_email) values (${accountId}::uuid, 'owner@asante.example')`,
      );
    };

  // Break caught: a creator initializing the credential of an account that is not the account of its own pending application.
  it('writes a credential only for the account of the creator’s own pending application', async () => {
    const creator = randomUUID();
    const someoneElses = await bareAccount(randomUUID());
    const mine = await bareAccount(creator);
    const decided = await bareAccount(creator, 'ACTIVE');

    expect(
      await codeOf(acting(CREATE, OWN_A, creator), credentialFor(someoneElses.accountId)),
    ).toBe('42501');
    expect(await codeOf(acting(CREATE, OWN_A, creator), credentialFor(decided.accountId))).toBe(
      '42501',
    );
    expect(
      await codeOf(acting(CREATE, OWN_A, creator), credentialFor(mine.accountId)),
    ).toBeUndefined();
    const written = await admin.query(
      `select 1 from vendor_credential where vendor_account_id = any($1)`,
      [[someoneElses.accountId, decided.accountId, mine.accountId]],
    );
    expect(written.rowCount).toBe(1);
  });

  // Break caught: the key of the decision reaching an organisation that is not awaiting review, which would have let it set a suspended organisation active again (the reactivation's act, under its own key).
  it('lets the key of the decision act on an application that awaits review and on no other', async () => {
    const decider = randomUUID();
    for (const source of ['ACTIVE', 'SUSPENDED', 'REJECTED', 'TERMINATED'] as const) {
      const row = vendorRow({ organizationStatus: source });
      await insertVendor(admin, row);
      // The officer who decided it originally is the one who holds the key now, as the review found: only the status moves, so the decision columns are the caller's own already.
      await admin.query(`alter table vendor_organization disable trigger user`);
      try {
        await admin.query(
          `update vendor_organization set decided_by = $2, decided_at = coalesce(decided_at, now()) where id = $1`,
          [row.organizationId, decider],
        );
      } finally {
        await admin.query(`alter table vendor_organization enable trigger user`);
      }
      await attempt(acting(APPROVE, OWN_A, decider), async (tx) => {
        await tx.execute(
          sql`update vendor_organization set operational_status = 'ACTIVE' where id = ${row.organizationId}::uuid`,
        );
      });
      expect([source, (await stored(row.organizationId)).operational_status]).toEqual([
        source,
        source,
      ]);
    }
    // The ordinary decision of an application that waits is untouched.
    const waiting = await pendingApplication();
    expect(
      await refusal(acting(APPROVE, OWN_A, decider), async (tx) => {
        await tx.execute(sql`select * from melarc.vendor_locked_facts(${waiting.accountId}::uuid)`);
        await tx.execute(
          sql`update vendor_organization
                 set operational_status = 'REJECTED', decided_by = ${decider}::uuid, decided_at = now(), decision_reason = 'Not a registered business'
               where id = ${waiting.organizationId}::uuid`,
        );
      }),
    ).toBeUndefined();
    expect((await stored(waiting.organizationId)).operational_status).toBe('REJECTED');
  });
});
