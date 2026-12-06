import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_CHANGE_GRANTS, BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import {
  CHECKER_ID,
  insertSessionRow,
  insertStaff,
  sessionRow,
  staffRow,
} from './support/identities.js';
import { seedReferenceData } from './support/seeded.js';
import { NEARLY_ADMINISTRATORS, variantBundle } from './support/staff-standing.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.27 (SLICE-009, Milestone D; migrations 0167 and 0168; state-machines.md section 28; permissions.md sections 6 and 7; the Product Owner's decision D-09-09 of 5 December 2026), against a real PostgreSQL: the write path of a staff member's bundle change, as the API's login
 * (`melarc_api_runtime`) in a STAFF context whose authorization key is the key of the act, and as the cluster administrator where a rule is held for every writer. The claims:
 *
 * - **A proposal changes nothing and is made under one key** (`permission.bundle.assign`): a person who is `ACTIVE` in a hub of the caller's grant, **against the bundle the person holds**, for a bundle of the staff audience that is not the one held, by the caller, undecided. The person's row is not written (its version is as it was).
 * - **At most one change is `PROPOSED` for a person**, nobody proposes or decides a change on their own account, and a change is decided once and never edited (its person, bundles, reason, proposer and moment are kept; the moment of the decision is the database's own).
 * - **The decider is not the proposer unless the deciding grant is at tier P, and a privileged bundle on either side needs a decider at tier P**, for every writer (the application states both first).
 * - **A person's bundle moves only with the approval of a change made in this very transaction**, to the bundle it recorded and from the bundle it recorded, decided by the caller, for a person who stays `ACTIVE`; no other key, no other move.
 * - **The sessions of the person end with `AUTHORITY_CHANGED` under the approval's key alone**, for the identity the transaction has locked, and no other act can end a session with that reason.
 * - **The facts, the lock on the set of administrators and the history** are available to the keys of the bundle change as to the keys of a standing, and to no other; **an administrator is one definition** (`melarc.is_administrator_bundle`).
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';

const ASSIGN = 'permission.bundle.assign';
const APPROVE = 'permission.bundle.approve';
const READ = 'staff.read';
const REASON = 'ROLE_CHANGE';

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

/** A staff member's context for the act whose key is given, as the guard builds it from the grant that authorizes it. */
function acting(key: string | null, scope: Scope, principalId: string): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'bundle-change-write-path-test',
    hubScopeMode: scope.mode,
    authorizedHubIds: scope.hubs ?? [],
    ...(key === null ? {} : { authorizationKey: key }),
  };
}

type Work = Parameters<BuiltService['service']['transactionWithContext']>[1];
type Tx = Parameters<Work>[0];

interface Refusal {
  readonly code: string;
  readonly constraint: string | undefined;
}

/** What the server refused the work with, or `undefined` when it did not refuse. */
async function refusal(context: SecurityContext, work: Work): Promise<Refusal | undefined> {
  try {
    await built.service.transactionWithContext(context, work);
    return undefined;
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return { code: failure.code, constraint: failure.constraint };
  }
}

async function adminRefusal(
  text: string,
  values: readonly unknown[],
): Promise<Refusal | undefined> {
  try {
    await admin.query(text, [...values]);
    return undefined;
  } catch (error) {
    const failure = error as { code?: string; constraint?: string };
    if (failure.code === undefined) throw error;
    return { code: failure.code, constraint: failure.constraint };
  }
}

/** The rows a statement answers, in the caller's own context. */
async function rowsOf<T>(context: SecurityContext, text: ReturnType<typeof sql>): Promise<T[]> {
  return built.service.transactionWithContext(
    context,
    async (tx: Tx) => (await tx.execute(text)).rows as unknown as T[],
  );
}

interface Arrangement {
  readonly hub?: string | null;
  readonly bundle?: string;
  readonly status?: string;
  readonly name?: string;
}

/** A staff identity arranged by the administrator, in the status given. */
async function arranged(options: Arrangement = {}): Promise<string> {
  const status = options.status ?? 'ACTIVE';
  const pending = status === 'PENDING_APPROVAL';
  const row = staffRow({
    status,
    primaryHubId: options.hub === undefined ? HUB_A : options.hub,
    roleBundleId: options.bundle ?? BUNDLE_IDS.opsStaff,
    approvedBy: pending ? null : CHECKER_ID,
    ...(options.name === undefined ? {} : { fullName: options.name }),
    ...(pending ? { credentialHash: null, credentialEstablishedAt: null } : {}),
  });
  return (await insertStaff(admin, row)).id;
}

/** A proven (`ACTIVE`) authenticator for a person, arranged as the administrator: what a role that needs one is approved for (the review of 6 December 2026, finding 1). */
async function proven(person: string): Promise<void> {
  const factor = await insertFactor(admin, factorRow(person));
  await activateFactor(admin, factor.id);
}

/** A Senior Ops of hub A and a Platform Admin: officers whose bundles hold the keys by the seed's own grants. */
const senior = (name = 'Senior One'): Promise<string> =>
  arranged({ bundle: BUNDLE_IDS.seniorOps, name });
const platformAdmin = (name = 'Admin One'): Promise<string> =>
  arranged({ bundle: BUNDLE_IDS.platformAdmin, hub: null, name });

interface ProposalOptions {
  readonly key?: string | null;
  readonly scope?: Scope;
  readonly from?: string;
  readonly reason?: string;
  readonly proposer?: string;
  readonly state?: string;
}

/** The proposal's own sequence: the person locked under the key (which binds the transaction to it), then the insert, as the application writes it. */
const propose = (
  actor: string,
  person: string,
  to: string,
  options: ProposalOptions = {},
): Promise<Refusal | undefined> =>
  refusal(
    acting(options.key === undefined ? ASSIGN : options.key, options.scope ?? OWN_A, actor),
    async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      await tx.execute(sql`
      insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
      values (${person}::uuid, ${options.from ?? BUNDLE_IDS.opsStaff}::uuid, ${to}::uuid, ${options.proposer ?? actor}::uuid, ${options.reason ?? REASON})`);
    },
  );

/** The proposal as the administrator wrote it, for the tests of the decision and of the move. */
async function proposed(
  proposer: string,
  person: string,
  to: string,
  from: string = BUNDLE_IDS.opsStaff,
): Promise<string> {
  const written = await admin.query<{ id: string }>(
    `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
     values ($1, $2, $3, $4, $5) returning id`,
    [person, from, to, proposer, REASON],
  );
  const id = written.rows[0]?.id;
  if (id === undefined) throw new Error('the change was not written');
  return id;
}

interface StoredChange {
  readonly state: string;
  readonly approved_by: string | null;
  readonly decided_at: Date | null;
  readonly reason_code: string;
}
const changeOf = async (id: string): Promise<StoredChange | undefined> =>
  (
    await admin.query<StoredChange>(
      `select state, approved_by, decided_at, reason_code from bundle_change where id = $1`,
      [id],
    )
  ).rows[0];
const bundleOf = async (person: string): Promise<string | undefined> =>
  (
    await admin.query<{ role_bundle_id: string }>(
      `select role_bundle_id from staff_identity where id = $1`,
      [person],
    )
  ).rows[0]?.role_bundle_id;
const versionOf = async (person: string): Promise<number | undefined> =>
  (
    await admin.query<{ version: number }>(`select version from staff_identity where id = $1`, [
      person,
    ])
  ).rows[0]?.version;
const changesOf = async (person: string): Promise<number> =>
  Number(
    (
      await admin.query<{ n: string }>(
        `select count(*)::text as n from bundle_change where staff_identity_id = $1`,
        [person],
      )
    ).rows[0]?.n,
  );

/** The decision's own sequence: the person locked under the key, then the decision (and, where asked, the move of the person's bundle in the same transaction). */
const decide = (
  actor: string,
  person: string,
  change: string,
  state: 'APPROVED' | 'REJECTED',
  options: { readonly scope?: Scope; readonly move?: string; readonly decider?: string } = {},
): Promise<Refusal | undefined> =>
  refusal(acting(APPROVE, options.scope ?? OWN_A, actor), async (tx: Tx) => {
    await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
    await tx.execute(
      sql`update bundle_change set state = ${state}, approved_by = ${options.decider ?? actor}::uuid where id = ${change}::uuid`,
    );
    if (options.move !== undefined) {
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${options.move}::uuid where id = ${person}::uuid`,
      );
    }
  });

describe('a proposal (permission.bundle.assign)', () => {
  // Break caught: a proposal that writes anything of the person (its bundle, its version), or one that is not recorded as made by the caller, undecided, against the bundle in force.
  it('is recorded as made by the caller, undecided, against the bundle the person holds, and changes nothing of the person', async () => {
    const officer = await senior();
    const person = await arranged();
    const before = await versionOf(person);

    expect(await propose(officer, person, BUNDLE_IDS.finance)).toBeUndefined();

    const rows = (
      await admin.query<Record<string, unknown>>(
        `select * from bundle_change where staff_identity_id = $1`,
        [person],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      staff_identity_id: person,
      from_role_bundle_id: BUNDLE_IDS.opsStaff,
      to_role_bundle_id: BUNDLE_IDS.finance,
      state: 'PROPOSED',
      proposed_by: officer,
      approved_by: null,
      decided_at: null,
      reason_code: REASON,
    });
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.opsStaff);
    expect(await versionOf(person)).toBe(before);
  });

  // Break caught: a proposal under a key that is not the proposal's (the approval's, the read's, none), by a person who is not the caller, or already decided.
  it('is made under the proposal’s key alone, by the caller, undecided', async () => {
    const officer = await senior();
    const other = await senior('Senior Two');
    const person = await arranged();
    for (const key of [APPROVE, READ, 'staff.suspension.create', null] as const) {
      expect((await propose(officer, person, BUNDLE_IDS.finance, { key }))?.code, String(key)).toBe(
        '42501',
      );
    }
    expect((await propose(officer, person, BUNDLE_IDS.finance, { proposer: other }))?.code).toBe(
      '42501',
    );
    expect(
      (
        await refusal(acting(ASSIGN, OWN_A, officer), async (tx: Tx) => {
          await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
          await tx.execute(sql`
            insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code, state, approved_by)
            values (${person}::uuid, ${BUNDLE_IDS.opsStaff}::uuid, ${BUNDLE_IDS.finance}::uuid, ${officer}::uuid, ${REASON}, 'APPROVED', ${officer}::uuid)`);
        })
      )?.code,
    ).toBeDefined();
    expect(await changesOf(person)).toBe(0);
  });

  // Break caught: a proposal for a person outside the caller's hubs, or for one who is not active, or against a bundle the person no longer holds.
  it('needs a person who is active in a hub of the caller’s grant, against the bundle they hold', async () => {
    const officer = await senior();
    const elsewhere = await arranged({ hub: HUB_B });
    expect((await propose(officer, elsewhere, BUNDLE_IDS.finance))?.code).toBeDefined();
    for (const status of ['PENDING_APPROVAL', 'REJECTED', 'SUSPENDED', 'OFFBOARDED']) {
      const person = await arranged({ status });
      expect((await propose(officer, person, BUNDLE_IDS.finance))?.code, status).toBeDefined();
      expect(await changesOf(person), status).toBe(0);
    }
    const holder = await arranged({ bundle: BUNDLE_IDS.finance });
    expect(
      (await propose(officer, holder, BUNDLE_IDS.seniorOps, { from: BUNDLE_IDS.opsStaff }))?.code,
    ).toBeDefined();
    expect(await changesOf(holder)).toBe(0);
    expect(await changesOf(elsewhere)).toBe(0);
  });

  // Break caught: a fixed Rider or Vendor bundle accepted as the bundle proposed, or the bundle in force proposed again.
  it('names a bundle of the staff audience that is not the one in force', async () => {
    const officer = await senior();
    const person = await arranged();
    for (const target of [BUNDLE_IDS.rider, BUNDLE_IDS.vendor]) {
      expect((await propose(officer, person, target))?.code, target).toBe('23514');
    }
    const same = await propose(officer, person, BUNDLE_IDS.opsStaff);
    expect([same?.code, same?.constraint]).toEqual(['23514', 'bundle_change_bundles_differ']);
    expect(await changesOf(person)).toBe(0);
  });

  // Break caught: a second change open for a person (the index is the table's, whoever writes).
  it('is the only change open for the person, whoever writes', async () => {
    const officer = await senior();
    const person = await arranged();
    expect(await propose(officer, person, BUNDLE_IDS.finance)).toBeUndefined();
    const second = await propose(officer, person, BUNDLE_IDS.seniorOps);
    expect([second?.code, second?.constraint]).toEqual([
      '23505',
      'bundle_change_one_open_per_person',
    ]);
    const asAdmin = await adminRefusal(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code) values ($1, $2, $3, $4, $5)`,
      [person, BUNDLE_IDS.opsStaff, BUNDLE_IDS.platformAdmin, officer, REASON],
    );
    expect(asAdmin?.code).toBe('23505');
    expect(await changesOf(person)).toBe(1);
  });

  // Break caught (D-09-21, decided 6 December 2026: nobody proposes a change on their own account, for any writer).
  it('is never made on the caller’s own account', async () => {
    const officer = await senior();
    const own = await propose(officer, officer, BUNDLE_IDS.finance, { from: BUNDLE_IDS.seniorOps });
    expect([own?.code, own?.constraint]).toEqual(['23514', 'bundle_change_not_on_oneself']);
    const asAdmin = await adminRefusal(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code) values ($1, $2, $3, $1, $4)`,
      [officer, BUNDLE_IDS.seniorOps, BUNDLE_IDS.finance, REASON],
    );
    expect(asAdmin?.constraint).toBe('bundle_change_not_on_oneself');
    expect(await changesOf(officer)).toBe(0);
  });

  // Break caught: a change that holds a person of a hub the caller does not reach, or a hub officer's proposal for a person with no hub.
  it('reaches only the people of the caller’s hubs: an all-hub scope for a person with no hub, a hub scope for one hub', async () => {
    const adminOfficer = await platformAdmin();
    const hubless = await arranged({ hub: null });
    const hubOfficer = await senior();
    expect((await propose(hubOfficer, hubless, BUNDLE_IDS.finance))?.code).toBeDefined();
    expect(
      await propose(adminOfficer, hubless, BUNDLE_IDS.finance, { scope: ALL }),
    ).toBeUndefined();
    const otherHub = await arranged({ hub: HUB_B });
    expect(
      (await propose(hubOfficer, otherHub, BUNDLE_IDS.finance, { scope: OWN_A }))?.code,
    ).toBeDefined();
    expect(
      await propose(hubOfficer, otherHub, BUNDLE_IDS.finance, { scope: OWN_B }),
    ).toBeUndefined();
  });
});

describe('the decision (permission.bundle.approve)', () => {
  // Break caught: a decision that leaves the moment to the caller, that does not record the decider, or that edits what the proposal recorded.
  it('records the decider and the database’s own moment, and keeps what the proposal recorded', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);

    const moment = await admin.query<{ now: Date }>(`select now() as now`);
    expect(await decide(decider, person, change, 'APPROVED')).toBeUndefined();

    const decided = await changeOf(change);
    expect(decided?.state).toBe('APPROVED');
    expect(decided?.approved_by).toBe(decider);
    expect(decided?.decided_at).toBeInstanceOf(Date);
    expect(
      (decided?.decided_at?.getTime() ?? 0) >= (moment.rows[0]?.now.getTime() ?? 0) - 1000,
    ).toBe(true);
    expect(decided?.reason_code).toBe(REASON);
  });

  // Break caught: a decision to any state but approved or refused, by nobody, with the proposal edited, or under the key of the proposal or the read.
  it('is a decision to approved or refused by the caller, under the approval’s key alone, and edits nothing the proposal recorded', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);

    expect(
      (await decide(decider, person, change, 'REJECTED', { decider: proposer }))?.code,
    ).toBeDefined();
    // A key that is not the approval's sees no change to decide: the statement updates nothing, and the change is as it was.
    for (const key of [ASSIGN, READ, null] as const) {
      await refusal(acting(key, OWN_A, decider), async (tx: Tx) => {
        await tx.execute(
          sql`update bundle_change set state = 'REJECTED', approved_by = ${decider}::uuid where id = ${change}::uuid`,
        );
      });
      expect((await changeOf(change))?.state, String(key)).toBe('PROPOSED');
    }
    for (const edit of [
      `reason_code = 'ACCESS_REDUCTION'`,
      `to_role_bundle_id = '${BUNDLE_IDS.platformAdmin}'`,
      `from_role_bundle_id = '${BUNDLE_IDS.seniorOps}'`,
      `proposed_by = '${decider}'`,
      `staff_identity_id = '${decider}'`,
    ]) {
      const edited = await adminRefusal(`update bundle_change set ${edit} where id = $1`, [change]);
      expect(edited?.code, edit).toBeDefined();
    }
    expect((await changeOf(change))?.state).toBe('PROPOSED');
    const pending = await adminRefusal(
      `update bundle_change set state = 'PROPOSED', approved_by = $2 where id = $1`,
      [change, decider],
    );
    expect(pending?.code).toBeDefined();
    expect((await changeOf(change))?.approved_by).toBeNull();
  });

  // Break caught: a change decided twice, or a decided change edited (the proposal is decided once).
  it('is made once: a decided change is never edited, by anyone', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    expect(await decide(decider, person, change, 'REJECTED')).toBeUndefined();
    for (const state of ['APPROVED', 'REJECTED'] as const) {
      // The policy of the decision shows only a change that is proposed, so the caller's statement updates nothing; the cluster administrator's is refused by the guard.
      await decide(decider, person, change, state);
      expect(
        (
          await adminRefusal(
            `update bundle_change set state = $2, approved_by = approved_by where id = $1`,
            [change, state],
          )
        )?.code,
        state,
      ).toBe('23514');
    }
    const kept = await changeOf(change);
    expect([kept?.state, kept?.approved_by]).toEqual(['REJECTED', decider]);
  });

  // Break caught: a decision on a person outside the caller's hubs, or on one the caller is.
  it('reaches the people of the caller’s hubs and never the caller', async () => {
    const proposer = await platformAdmin();
    const hubOfficer = await senior();
    const person = await arranged({ hub: HUB_B });
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    // A person outside the caller's hubs is not shown, so the change of that person is not either: the statement updates nothing.
    await decide(hubOfficer, person, change, 'APPROVED', { scope: OWN_A });
    expect((await changeOf(change))?.state).toBe('PROPOSED');

    const adminTwo = await platformAdmin('Admin Two');
    // The table's own exclusion is what this judges: the person holds the authenticator a role that needs one is approved for (finding 1 of the review of 6 December 2026), so that nothing refuses first.
    await proven(adminTwo);
    const own = await adminRefusal(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code) values ($1, $2, $3, $4, $5)`,
      [adminTwo, BUNDLE_IDS.platformAdmin, BUNDLE_IDS.seniorOps, proposer, REASON],
    );
    expect(own).toBeUndefined();
    const ownChange =
      (
        await admin.query<{ id: string }>(
          `select id from bundle_change where staff_identity_id = $1`,
          [adminTwo],
        )
      ).rows[0]?.id ?? '';
    const decidedOwn = await decide(adminTwo, adminTwo, ownChange, 'APPROVED', { scope: ALL });
    expect(decidedOwn?.constraint).toBe('bundle_change_not_on_oneself');
    expect((await changeOf(ownChange))?.state).toBe('PROPOSED');
  });
});

describe('the exclusion of the proposer and the tier of a privileged bundle, for every writer', () => {
  // Break caught: a proposer who decides their own change below tier P (any writer), or a Platform Admin who cannot (the exception is the tier of the grant).
  it('keeps the proposer from deciding unless the deciding grant is at tier P', async () => {
    const proposer = await senior();
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    const own = await decide(proposer, person, change, 'APPROVED');
    expect([own?.code, own?.constraint]).toEqual([
      '23514',
      'bundle_change_decider_is_not_proposer',
    ]);
    expect((await changeOf(change))?.state).toBe('PROPOSED');

    const chief = await platformAdmin('Chief');
    const target = await arranged();
    const hers = await proposed(chief, target, BUNDLE_IDS.finance);
    expect(await decide(chief, target, hers, 'APPROVED', { scope: ALL })).toBeUndefined();
    const decided = await changeOf(hers);
    expect([decided?.state, decided?.approved_by]).toEqual(['APPROVED', chief]);
  });

  // Break caught: a Senior Ops who decides a change that touches a privileged bundle on either side, and a Platform Admin who cannot decide it; a privilege read from a name.
  it('needs a decider at tier P where either bundle is privileged, and no more where neither is', async () => {
    const proposer = await platformAdmin();
    const decider = await senior('Senior Two');
    const chief = await platformAdmin('Chief');

    const intoPrivileged = await arranged();
    // A role that needs an authenticator is approved only for a person who holds one (finding 1 of the review of 6 December 2026): the tier is what this test judges.
    await proven(intoPrivileged);
    const up = await proposed(proposer, intoPrivileged, BUNDLE_IDS.seniorOps);
    expect((await decide(decider, intoPrivileged, up, 'APPROVED'))?.code).toBe('42501');
    expect((await decide(decider, intoPrivileged, up, 'REJECTED'))?.code).toBe('42501');
    expect((await changeOf(up))?.state).toBe('PROPOSED');
    expect(await decide(chief, intoPrivileged, up, 'APPROVED', { scope: ALL })).toBeUndefined();

    const outOfPrivileged = await arranged({ bundle: BUNDLE_IDS.seniorOps });
    const down = await proposed(
      proposer,
      outOfPrivileged,
      BUNDLE_IDS.opsStaff,
      BUNDLE_IDS.seniorOps,
    );
    expect((await decide(decider, outOfPrivileged, down, 'APPROVED'))?.code).toBe('42501');
    expect(await decide(chief, outOfPrivileged, down, 'APPROVED', { scope: ALL })).toBeUndefined();

    const plain = await arranged();
    const level = await proposed(proposer, plain, BUNDLE_IDS.finance);
    expect(await decide(decider, plain, level, 'APPROVED')).toBeUndefined();
  });
});

describe('the bundle of a person moves only with the approval of a change made in this transaction', () => {
  // Break caught: an approval that records the decision and leaves the bundle, or a move that is not the approval's (the bundle moved to the one proposed, from the one in force, by the decider, in the transaction).
  it('moves to the bundle the approved change recorded, in the transaction that decides it, and moves the person’s version', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    const before = await versionOf(person);

    expect(
      await decide(decider, person, change, 'APPROVED', { move: BUNDLE_IDS.finance }),
    ).toBeUndefined();

    expect(await bundleOf(person)).toBe(BUNDLE_IDS.finance);
    expect((await versionOf(person)) ?? 0).toBeGreaterThan(before ?? 0);
    expect((await changeOf(change))?.state).toBe('APPROVED');
  });

  // Break caught: a move with no approval, with a refusal, to another bundle than the change recorded, by someone else's decision, for another person, or leaving the status; and the same by any key but the approval's.
  it.each([
    ['with no change decided at all', false, BUNDLE_IDS.finance],
    ['to a bundle other than the one the change recorded', true, BUNDLE_IDS.seniorOps],
  ] as const)('refuses a move %s', async (_name, decided, move) => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    const failure = await refusal(acting(APPROVE, OWN_A, decider), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      if (decided) {
        await tx.execute(
          sql`update bundle_change set state = 'APPROVED', approved_by = ${decider}::uuid where id = ${change}::uuid`,
        );
      }
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${move}::uuid where id = ${person}::uuid`,
      );
    });
    expect(failure?.code).toBe('42501');
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.opsStaff);
    expect((await changeOf(change))?.state).toBe('PROPOSED');
  });

  // Break caught: a move after a refusal, after a change decided in another transaction, or on the strength of another person's change.
  it('refuses a move on the strength of a refusal, of a change decided earlier, or of another person’s change', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const other = await arranged();

    const refused = await proposed(proposer, person, BUNDLE_IDS.finance);
    const failureAfterRefusal = await refusal(acting(APPROVE, OWN_A, decider), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      await tx.execute(
        sql`update bundle_change set state = 'REJECTED', approved_by = ${decider}::uuid where id = ${refused}::uuid`,
      );
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${BUNDLE_IDS.finance}::uuid where id = ${person}::uuid`,
      );
    });
    expect(failureAfterRefusal?.code).toBe('42501');

    const earlier = await proposed(proposer, other, BUNDLE_IDS.finance);
    expect(await decide(decider, other, earlier, 'APPROVED')).toBeUndefined();
    const failureLater = await refusal(acting(APPROVE, OWN_A, decider), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${other}::uuid)`);
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${BUNDLE_IDS.finance}::uuid where id = ${other}::uuid`,
      );
    });
    expect(failureLater?.code).toBe('42501');

    // The change of another person, decided in this transaction, is no warrant for the move of this one.
    const third = await arranged();
    const theirs = await proposed(proposer, third, BUNDLE_IDS.finance);
    const failureOther = await refusal(acting(APPROVE, OWN_A, decider), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      await tx.execute(sql`select * from melarc.staff_locked_facts(${third}::uuid)`);
      await tx.execute(
        sql`update bundle_change set state = 'APPROVED', approved_by = ${decider}::uuid where id = ${theirs}::uuid`,
      );
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${BUNDLE_IDS.finance}::uuid where id = ${person}::uuid`,
      );
    });
    expect(failureOther?.code).toBe('42501');
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.opsStaff);
    expect(await bundleOf(third)).toBe(BUNDLE_IDS.opsStaff);
    expect(await bundleOf(other)).toBe(BUNDLE_IDS.opsStaff);
  });

  // Break caught: the approval's move that also changes the status or the checker, or a move under a key that is not the approval's (a key of a standing, the read, the proposal).
  it('is the one column, for a person who stays active, under the approval’s key alone', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    const alsoSuspended = await refusal(acting(APPROVE, OWN_A, decider), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      await tx.execute(
        sql`update bundle_change set state = 'APPROVED', approved_by = ${decider}::uuid where id = ${change}::uuid`,
      );
      await tx.execute(
        sql`update staff_identity set role_bundle_id = ${BUNDLE_IDS.finance}::uuid, status = 'SUSPENDED' where id = ${person}::uuid`,
      );
    });
    expect(alsoSuspended?.code).toBe('42501');
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.opsStaff);

    // A key whose policy shows the person and does not admit the write is refused; a key that shows no person updates nothing: either way the bundle stays.
    for (const key of [
      ASSIGN,
      READ,
      'staff.suspension.create',
      'staff.identity.offboard',
      'staff.identity.approve',
      null,
    ] as const) {
      await refusal(acting(key, OWN_A, decider), async (tx: Tx) => {
        await tx.execute(
          sql`update staff_identity set role_bundle_id = ${BUNDLE_IDS.finance}::uuid where id = ${person}::uuid`,
        );
      });
      expect(await bundleOf(person), String(key)).toBe(BUNDLE_IDS.opsStaff);
    }
  });
});

describe('the sessions the approval ends', () => {
  const live = async (person: string): Promise<string[]> =>
    (
      await admin.query<{ id: string }>(
        `select id from session where principal_id = $1 and terminated_at is null order by id`,
        [person],
      )
    ).rows.map((row) => row.id);
  const reasons = async (person: string): Promise<(string | null)[]> =>
    (
      await admin.query<{ termination_reason: string | null }>(
        `select termination_reason from session where principal_id = $1 order by id`,
        [person],
      )
    ).rows.map((row) => row.termination_reason);

  async function withSessions(person: string, count = 2): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      await insertSessionRow(admin, sessionRow({ principalType: 'STAFF', principalId: person }));
    }
  }

  const end = (
    key: string | null,
    person: string,
    locked: string,
    reason: string,
  ): Promise<Refusal | undefined> =>
    refusal(acting(key, OWN_A, randomUUID()), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${locked}::uuid)`);
      await tx.execute(
        sql`update session set terminated_at = now(), termination_reason = ${reason} where principal_id = ${person}::uuid and principal_type = 'STAFF' and terminated_at is null`,
      );
    });

  // Break caught: an approval that leaves a session of the person standing, ends one of another person, or ends them with another reason.
  it('end every live session of the locked person with AUTHORITY_CHANGED, and no other person’s', async () => {
    const person = await arranged();
    const other = await arranged();
    await withSessions(person, 3);
    await withSessions(other, 1);
    expect(await end(APPROVE, person, person, 'AUTHORITY_CHANGED')).toBeUndefined();
    expect(await live(person)).toEqual([]);
    expect(await reasons(person)).toEqual([
      'AUTHORITY_CHANGED',
      'AUTHORITY_CHANGED',
      'AUTHORITY_CHANGED',
    ]);
    expect(await live(other)).toHaveLength(1);
  });

  // Break caught: the approval's key ending sessions with the reason of a suspension or an offboarding, or a person other than the one it locked.
  it('end with no other reason, and none of a person the transaction has not locked', async () => {
    const person = await arranged();
    const other = await arranged();
    await withSessions(person, 1);
    await withSessions(other, 1);
    for (const reason of ['SUSPENDED', 'OFFBOARDED', 'ADMIN_REVOKED', 'SIGNED_OUT']) {
      expect((await end(APPROVE, person, person, reason))?.code, reason).toBeDefined();
    }
    expect((await end(APPROVE, other, person, 'AUTHORITY_CHANGED')) === undefined).toBe(true);
    expect(await live(person)).toHaveLength(1);
    expect(await live(other)).toHaveLength(1);
  });

  // Break caught (the policies of one command are combined by OR): a suspension, an offboarding, the proposal or the read ending a session with the reason of a change of authority.
  it('are ended with that reason by no other key', async () => {
    const person = await arranged();
    await withSessions(person, 1);
    // A key whose policy admits the update and not the reason is refused; a key that shows no session updates nothing: either way the session stands.
    for (const key of [
      ASSIGN,
      READ,
      'staff.suspension.create',
      'staff.identity.offboard',
      'staff.suspension.lift',
      null,
    ] as const) {
      await end(key, person, person, 'AUTHORITY_CHANGED');
      expect(await live(person), String(key)).toHaveLength(1);
    }
  });
});

describe('what the keys of a bundle change read and hold', () => {
  // Break caught: the lock on the set of administrators held by no key of the approval, or by the proposal's, or by a key of neither.
  it('lets the approval take the lock on the set of administrators, and the proposal and the read not', async () => {
    const officer = await senior();
    const hold = (key: string | null): Promise<Refusal | undefined> =>
      refusal(acting(key, OWN_A, officer), async (tx: Tx) => {
        await tx.execute(sql`select melarc.hold_administrator_set()`);
      });
    expect(await hold(APPROVE)).toBeUndefined();
    expect(await hold('staff.suspension.create')).toBeUndefined();
    expect(await hold('staff.identity.offboard')).toBeUndefined();
    for (const key of [ASSIGN, READ, 'staff.suspension.lift', null] as const) {
      expect((await hold(key))?.code, String(key)).toBe('42501');
    }
  });

  // Break caught: the facts of a person read under a key that is not one of the nine, or the two keys of a bundle change not admitted.
  it('admit the two keys to the facts under the identity’s lock and refuse a key that is none of them', async () => {
    const officer = await senior();
    const person = await arranged();
    const facts = (key: string | null): Promise<Refusal | undefined> =>
      refusal(acting(key, OWN_A, officer), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
      });
    expect(await facts(ASSIGN)).toBeUndefined();
    expect(await facts(APPROVE)).toBeUndefined();
    expect((await facts(READ))?.code).toBe('42501');
    expect((await facts(null))?.code).toBe('42501');
  });

  // Break caught: the standing facts asked under the approval's key for a person the transaction has not locked, or under a key that is not one of the three.
  it('answers the standing facts under the approval’s key for the locked person alone', async () => {
    const officer = await senior();
    const chief = await platformAdmin('Chief');
    const person = await arranged({ bundle: BUNDLE_IDS.platformAdmin, hub: null });
    const factsOf = (
      key: string | null,
      locked: string,
      asked: string,
    ): Promise<Refusal | undefined> =>
      refusal(acting(key, ALL, officer), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_locked_facts(${locked}::uuid)`);
        await tx.execute(sql`select * from melarc.staff_standing_facts(${asked}::uuid)`);
      });
    expect(await factsOf(APPROVE, person, person)).toBeUndefined();
    expect((await factsOf(APPROVE, person, chief))?.code).toBe('42501');
    expect((await factsOf(ASSIGN, person, person))?.code).toBe('42501');
    const answered = await built.service.transactionWithContext(
      acting(APPROVE, ALL, officer),
      async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_locked_facts(${person}::uuid)`);
        return (await tx.execute(sql`select * from melarc.staff_standing_facts(${person}::uuid)`))
          .rows[0] as { target_is_platform_admin: boolean; other_active_platform_admins: number };
      },
    );
    expect(answered.target_is_platform_admin).toBe(true);
    expect(answered.other_active_platform_admins).toBeGreaterThanOrEqual(1);
  });

  // Break caught: an administrator told by one authority, by a lower tier, by a narrower hub scope or by a name.
  it('tells an administrator by both authorities of recovery, each at tier P for all hubs: one definition', async () => {
    const isAdministrator = async (bundle: string): Promise<boolean> =>
      (
        await admin.query<{ answer: boolean }>(
          `select melarc.is_administrator_bundle($1::uuid) as answer`,
          [bundle],
        )
      ).rows[0]?.answer === true;
    expect(await isAdministrator(BUNDLE_IDS.platformAdmin)).toBe(true);
    for (const bundle of [
      BUNDLE_IDS.opsStaff,
      BUNDLE_IDS.seniorOps,
      BUNDLE_IDS.finance,
      BUNDLE_IDS.rider,
      BUNDLE_IDS.vendor,
    ]) {
      expect(await isAdministrator(bundle), bundle).toBe(false);
    }
    for (const [name, change] of NEARLY_ADMINISTRATORS) {
      expect(await isAdministrator(await variantBundle(admin, change)), name).toBe(false);
    }
  });
});

describe('the history of a person’s bundle changes (melarc.staff_bundle_changes)', () => {
  // Break caught: a history that names no bundle, no officer or no reason; one that returns a free text column; or one that is not newest first.
  it('names both bundles, both officers and the reason, newest first, with no free text', async () => {
    const proposer = await senior('Pat Proposer');
    const decider = await platformAdmin('Dee Decider');
    const person = await arranged({ name: 'Una Person' });
    const first = await proposed(proposer, person, BUNDLE_IDS.finance);
    expect(await decide(decider, person, first, 'REJECTED', { scope: ALL })).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await proposed(proposer, person, BUNDLE_IDS.seniorOps);

    const rows = await rowsOf<Record<string, unknown>>(
      acting(READ, OWN_A, proposer),
      sql`select * from melarc.staff_bundle_changes(${person}::uuid)`,
    );
    expect(rows.map((row) => row.id)).toEqual([second, first]);
    expect(rows[0]).toMatchObject({
      staff_identity_id: person,
      from_role_bundle_name: 'Ops Staff',
      to_role_bundle_name: 'Senior Ops',
      state: 'PROPOSED',
      proposed_by: proposer,
      proposed_by_name: 'Pat Proposer',
      approved_by: null,
      approved_by_name: null,
      reason_code: REASON,
      reason_label: 'Role change',
      decided_at: null,
    });
    expect(rows[1]).toMatchObject({
      to_role_bundle_name: 'Finance/Reconciliation',
      state: 'REJECTED',
      approved_by: decider,
      approved_by_name: 'Dee Decider',
    });
    expect(Object.keys(rows[0] ?? {}).toSorted()).toEqual(
      [
        'approved_by',
        'approved_by_name',
        'decided_at',
        'from_role_bundle_id',
        'from_role_bundle_name',
        'id',
        'proposed_at',
        'proposed_by',
        'proposed_by_name',
        'reason_code',
        'reason_label',
        'staff_identity_id',
        'state',
        'to_role_bundle_id',
        'to_role_bundle_name',
      ].toSorted(),
    );

    const one = await rowsOf<{ id: string }>(
      acting(APPROVE, OWN_A, proposer),
      sql`select * from melarc.staff_bundle_changes(${person}::uuid, ${first}::uuid)`,
    );
    expect(one.map((row) => row.id)).toEqual([first]);
  });

  // Break caught: a history that shows a person of another hub, or that is readable under a key that is not the read's or the two acts'.
  it('shows only the people of the caller’s hubs, and only to the read and the two acts', async () => {
    const proposer = await platformAdmin();
    const person = await arranged({ hub: HUB_B });
    await proposed(proposer, person, BUNDLE_IDS.finance);
    const hubOfficer = await senior();
    const own = await rowsOf(
      acting(READ, OWN_A, hubOfficer),
      sql`select * from melarc.staff_bundle_changes(${person}::uuid)`,
    );
    expect(own).toHaveLength(0);
    const theirs = await rowsOf(
      acting(READ, OWN_B, hubOfficer),
      sql`select * from melarc.staff_bundle_changes(${person}::uuid)`,
    );
    expect(theirs).toHaveLength(1);
    const everywhere = await rowsOf(
      acting(READ, ALL, proposer),
      sql`select * from melarc.staff_bundle_changes(${person}::uuid)`,
    );
    expect(everywhere).toHaveLength(1);
    for (const key of ['staff.suspension.create', 'dispatch.read', null] as const) {
      const failure = await refusal(acting(key, ALL, proposer), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_bundle_changes(${person}::uuid)`);
      });
      expect(failure?.code, String(key)).toBe('42501');
    }
  });
});

describe('the keys and the reasons the migration gives and seeds', () => {
  // Break caught: a key held by a bundle it was not given to (Ops Staff, Finance, the Rider, the Vendor), or at another tier or scope than the seed's.
  it('gives Senior Ops and the Platform Admin both keys, at their tiers and scopes, and nobody else', async () => {
    const held = await admin.query<{
      bundle_id: string;
      permission_key: string;
      hub_scope: string;
      tier: string | null;
    }>(
      `select bundle_id, permission_key, hub_scope, tier from role_bundle_grant where permission_key in ($1, $2) and bundle_id = any($3::uuid[]) order by bundle_id, permission_key`,
      [ASSIGN, APPROVE, Object.values(BUNDLE_IDS)],
    );
    expect(held.rows).toEqual(
      BUNDLE_CHANGE_GRANTS.map((grant) => ({
        bundle_id: grant.bundleId,
        permission_key: grant.permissionKey,
        hub_scope: grant.bundleId === BUNDLE_IDS.platformAdmin ? 'all' : 'own',
        tier: grant.bundleId === BUNDLE_IDS.platformAdmin ? 'P' : 'S',
      })).toSorted((a, b) =>
        `${a.bundle_id}${a.permission_key}`.localeCompare(`${b.bundle_id}${b.permission_key}`),
      ),
    );
    for (const bundle of [
      BUNDLE_IDS.opsStaff,
      BUNDLE_IDS.finance,
      BUNDLE_IDS.rider,
      BUNDLE_IDS.vendor,
    ]) {
      expect(
        held.rows.some((row) => row.bundle_id === bundle),
        bundle,
      ).toBe(false);
    }
  });

  // Break caught: a reason domain missing from the closed set, a code seeded for another operation, or a proposal reason the validator would not find.
  it('seeds the three reasons of the BUNDLE_CHANGE domain, for the proposal alone', async () => {
    const reasons = await admin.query<{
      code: string;
      domain: string;
      permitted_operations: string[];
    }>(
      `select code, domain, permitted_operations from reason_code where domain = 'BUNDLE_CHANGE' order by code`,
    );
    expect(reasons.rows).toEqual([
      {
        code: 'ACCESS_REDUCTION',
        domain: 'BUNDLE_CHANGE',
        permitted_operations: ['proposeBundleChange'],
      },
      {
        code: 'ASSIGNMENT_CORRECTION',
        domain: 'BUNDLE_CHANGE',
        permitted_operations: ['proposeBundleChange'],
      },
      {
        code: 'ROLE_CHANGE',
        domain: 'BUNDLE_CHANGE',
        permitted_operations: ['proposeBundleChange'],
      },
    ]);
  });
});

describe('the reason of a proposal, for every writer (review of 6 December 2026, finding 8)', () => {
  const INVALID = ['23514', 'bundle_change_reason_valid'] as const;

  /** A code of the closed catalogue that is **not** a bundle change's: of another identity domain, and of a workflow domain. */
  const foreignCodes = async (): Promise<string[]> =>
    (
      await admin.query<{ code: string }>(
        `select min(code) as code from reason_code where domain in ('SESSION_REVOCATION', 'PICKUP_CANCELLATION') group by domain order by domain`,
      )
    ).rows.map((row) => row.code);

  const asAdmin = (reason: string, person: string, proposer: string) =>
    adminRefusal(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
       values ($1, $2, $3, $4, $5)`,
      [person, BUNDLE_IDS.opsStaff, BUNDLE_IDS.finance, proposer, reason],
    );

  /** A catalogue row retired for the length of `work` and restored after it, so that the other tests of this file meet the catalogue as it was seeded. */
  async function retired<T>(code: string, work: () => Promise<T>): Promise<T> {
    await admin.query(`update reason_code set active = false where code = $1`, [code]);
    try {
      return await work();
    } finally {
      await admin.query(`update reason_code set active = true where code = $1`, [code]);
    }
  }

  // Break caught: the table that checks a reason is not blank and nothing more, so that a code the catalogue does not hold (or one of another domain, which the application would refuse) is stored by any writer that does not ask the application, and is then shown in the history as it was typed.
  it('refuses a reason that is not in the catalogue or is of another domain, to the API’s login and to the cluster administrator alike, and writes nothing', async () => {
    const proposer = await senior();
    const person = await arranged();
    for (const reason of ['NO_SUCH_REASON', 'role_change', ...(await foreignCodes())]) {
      const byApi = await propose(proposer, person, BUNDLE_IDS.finance, { reason });
      expect([byApi?.code, byApi?.constraint], `api: ${reason}`).toEqual(INVALID);
      const byAdmin = await asAdmin(reason, person, proposer);
      expect([byAdmin?.code, byAdmin?.constraint], `admin: ${reason}`).toEqual(INVALID);
    }
    expect(await changesOf(person)).toBe(0);
  });

  // Break caught: a retired reason that can still be proposed with (the application refuses it with REASON_NOT_ACTIVE and the table does not), and a retirement that cannot be undone by the catalogue's owner.
  it('refuses a reason that is retired when the change is proposed, and takes it again when it is active', async () => {
    const proposer = await senior();
    const person = await arranged();
    await retired('ASSIGNMENT_CORRECTION', async () => {
      const byApi = await propose(proposer, person, BUNDLE_IDS.finance, {
        reason: 'ASSIGNMENT_CORRECTION',
      });
      expect([byApi?.code, byApi?.constraint]).toEqual(INVALID);
      const byAdmin = await asAdmin('ASSIGNMENT_CORRECTION', person, proposer);
      expect([byAdmin?.code, byAdmin?.constraint]).toEqual(INVALID);
      expect(await changesOf(person)).toBe(0);
    });
    expect(
      await propose(proposer, person, BUNDLE_IDS.finance, { reason: 'ASSIGNMENT_CORRECTION' }),
    ).toBeUndefined();
    expect(await changesOf(person)).toBe(1);
  });

  // Break caught: a history that loses a change, or shows the code as typed instead of the catalogue's words, once the reason it was made with is retired; and a decision that is refused because the reason has been retired since the proposal.
  it('keeps showing a retired reason by its own label, and still lets the change be decided', async () => {
    const proposer = await senior();
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.finance);
    const label = (
      await admin.query<{ label: string }>(`select label from reason_code where code = $1`, [
        REASON,
      ])
    ).rows[0]?.label;
    expect(label).toBeDefined();

    await retired(REASON, async () => {
      const rows = await rowsOf<{ id: string; reason_code: string; reason_label: string }>(
        acting(READ, OWN_A, proposer),
        sql`select * from melarc.staff_bundle_changes(${person}::uuid)`,
      );
      expect(rows.map((row) => [row.id, row.reason_code, row.reason_label])).toEqual([
        [change, REASON, label],
      ]);
      expect(await decide(decider, person, change, 'REJECTED')).toBeUndefined();
    });
    expect((await changeOf(change))?.state).toBe('REJECTED');
  });

  // Break caught: a catalogue row that can be removed while a change refers to it, so that the history would have no words for it and would fall back on the code.
  it('keeps the catalogue row of a reason a change was made with', async () => {
    const proposer = await senior();
    const person = await arranged();
    await proposed(proposer, person, BUNDLE_IDS.finance);
    await admin.query('begin');
    try {
      const removed = await adminRefusal(`delete from reason_code where code = $1`, [REASON]);
      expect(removed?.code).toBe('23001');
    } finally {
      await admin.query('rollback');
    }
    expect(
      (await admin.query(`select 1 from reason_code where code = $1`, [REASON])).rowCount,
    ).toBe(1);
  });
});

describe('a role that needs an authenticator is approved only for a person who holds a proven one, by the login that decides (review of 6 December 2026, finding 1)', () => {
  const NEEDS = ['23514', 'bundle_change_privileged_needs_authenticator'] as const;

  // Break caught: an approval into a privileged bundle for a person who holds no proven factor (their sessions would end and a password would lead to a challenge they cannot complete), a factor never proved taken for one, and an approval that is refused after a proof exists.
  it('refuses the approval into a privileged bundle for a person with no proven authenticator and accepts it once one is held', async () => {
    const proposer = await platformAdmin('Proposer');
    const chief = await platformAdmin('Chief');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.seniorOps);

    const none = await decide(chief, person, change, 'APPROVED', { scope: ALL });
    expect([none?.code, none?.constraint]).toEqual(NEEDS);
    expect((await changeOf(change))?.state).toBe('PROPOSED');

    // A factor that was created and never proved is no proof.
    const factor = await insertFactor(admin, factorRow(person));
    const unproved = await decide(chief, person, change, 'APPROVED', { scope: ALL });
    expect([unproved?.code, unproved?.constraint]).toEqual(NEEDS);
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.opsStaff);

    await activateFactor(admin, factor.id);
    expect(
      await decide(chief, person, change, 'APPROVED', { scope: ALL, move: BUNDLE_IDS.seniorOps }),
    ).toBeUndefined();
    expect(await bundleOf(person)).toBe(BUNDLE_IDS.seniorOps);
  });

  // Break caught: a rule asked of every decision, so that a refusal, or a change to a bundle that needs no authenticator, is refused for a person who holds none; and one that does not run before the tier of the decider (which has its own answer).
  it('asks nothing of a refusal or of a change into a role that needs none, and the tier of the decider is answered first', async () => {
    const proposer = await platformAdmin('Proposer');
    const chief = await platformAdmin('Chief');
    const decider = await senior('Senior Two');
    const person = await arranged();
    const change = await proposed(proposer, person, BUNDLE_IDS.seniorOps);

    expect((await decide(decider, person, change, 'APPROVED'))?.code).toBe('42501');
    expect(await decide(chief, person, change, 'REJECTED', { scope: ALL })).toBeUndefined();

    const plain = await arranged();
    const level = await proposed(proposer, plain, BUNDLE_IDS.finance);
    expect(await decide(chief, plain, level, 'APPROVED', { scope: ALL })).toBeUndefined();

    // A person who holds a role that needs one and has proved none is no exception: the role they hold does not stand for the proof.
    const alreadyPrivileged = await arranged({ bundle: BUNDLE_IDS.seniorOps });
    const lateral = await proposed(
      proposer,
      alreadyPrivileged,
      BUNDLE_IDS.platformAdmin,
      BUNDLE_IDS.seniorOps,
    );
    const refused = await decide(chief, alreadyPrivileged, lateral, 'APPROVED', { scope: ALL });
    expect([refused?.code, refused?.constraint]).toEqual(NEEDS);
    await proven(alreadyPrivileged);
    expect(
      await decide(chief, alreadyPrivileged, lateral, 'APPROVED', { scope: ALL }),
    ).toBeUndefined();
  });
});
