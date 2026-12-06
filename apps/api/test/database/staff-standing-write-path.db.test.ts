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
  setGrantState,
} from './support/credentials.js';
import {
  CHECKER_ID,
  insertSessionRow,
  insertStaff,
  sessionRow,
  staffRow,
} from './support/identities.js';
import { seedReferenceData } from './support/seeded.js';
import {
  NEARLY_ADMINISTRATORS,
  consumedChallenge,
  variantBundle,
} from './support/staff-standing.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.21 (SLICE-009, Milestone C; migrations 0163 and 0164; state-machines.md sections 13.3 and 23; permissions.md section 7; the Product Owner's decisions of 4 December 2026, D-09-03, D-09-07 and D-09-08), against a real PostgreSQL: the write path of a staff
 * member's standing. The claims, as the API's login (`melarc_api_runtime`) in a STAFF context whose authorization key is the key of the act, and as the cluster administrator where a rule is held for every writer:
 *
 * - **The machine is the table's, for every writer** (`AC-STAFFADM-06`): of the twenty ordered pairs of two different statuses, exactly the six of state-machines.md section 13.3 are accepted (the two decisions of a pending profile, the suspension, the lift
 *   and the two offboardings) and every other is refused, whoever writes. The test states the allowed set itself and never reads it from the migration.
 * - **The API's login changes a status only under the key of the act that makes the move**, with the person's hub in the caller's grant: each of the three keys makes its own moves and no other, and the key of the approval makes none of them.
 * - **Nothing else of the person is written**: not the name, the email, the hub or the bundle, and never the credential, its generation or its lockout by a staff context.
 * - **The facts an act reads under the identity's lock** (`melarc.staff_locked_facts`) are read under the three keys as under the four it already admitted, and under no other.
 * - **What the acts end**: the sessions with the reason of the act (`SUSPENDED`, `OFFBOARDED`) and the trusted browsers with its cause, only for the identity the act has locked; the lift ends nothing.
 * - **The cleanup of an offboarding** (`melarc.end_staff_outstanding_credentials`): the pending setup grants and recovery requests and the queued messages of the one identity the act has locked and offboarded in this transaction, and nothing else.
 * - **The facts a suspension and an offboarding judge** (`melarc.staff_standing_facts`): whether the target is a Platform Admin, how many others are active, and the five conditions of a bootstrap administrator's successors, each counted apart.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';

const SUSPEND_KEY = 'staff.suspension.create';
const LIFT_KEY = 'staff.suspension.lift';
const OFFBOARD_KEY = 'staff.identity.offboard';
const APPROVE_KEY = 'staff.identity.approve';
const ROSTER_KEY = 'staff.read';
const STANDING_KEYS = [SUSPEND_KEY, LIFT_KEY, OFFBOARD_KEY] as const;

const STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'OFFBOARDED'] as const;

/** The moves a key makes, stated here and nowhere else: the table of state-machines.md section 13.3, by key. */
function keyMakes(key: string, from: string, to: string): boolean {
  switch (key) {
    case SUSPEND_KEY:
      return from === 'ACTIVE' && to === 'SUSPENDED';
    case LIFT_KEY:
      return from === 'SUSPENDED' && to === 'ACTIVE';
    case OFFBOARD_KEY:
      return (from === 'ACTIVE' || from === 'SUSPENDED') && to === 'OFFBOARDED';
    default:
      return false;
  }
}
const isDecision = (from: string, to: string): boolean =>
  from === 'PENDING_APPROVAL' && (to === 'ACTIVE' || to === 'REJECTED');
/** Whether the machine accepts the move, whoever writes. */
const machineAllows = (from: string, to: string): boolean =>
  isDecision(from, to) || STANDING_KEYS.some((key) => keyMakes(key, from, to));

const ORDERED_PAIRS = STATUSES.flatMap((from) =>
  STATUSES.filter((to) => to !== from).map((to) => [from, to] as const),
);
const STANDING_PAIRS = ORDERED_PAIRS.filter(
  ([from, to]) => !isDecision(from, to) && machineAllows(from, to),
);
/** One move the key makes, for the tests that need a legal one. */
function pairOf(key: string): readonly [string, string] {
  const found = STANDING_PAIRS.find(([from, to]) => keyMakes(key, from, to));
  if (found === undefined) throw new Error(`no move is made under ${key}`);
  return found;
}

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
function acting(
  key: string | null,
  scope: Scope = OWN_A,
  principalId: string = randomUUID(),
): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId,
    surface: 'OPS_PORTAL',
    correlationId: 'staff-standing-write-path-test',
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

/** What the cluster administrator's statement was refused with, or `undefined`. */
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

interface Arrangement {
  readonly hub?: string;
  readonly bundle?: string;
  readonly origin?: 'BOOTSTRAP' | 'MAKER_CHECKER';
}

/** A staff identity arranged as the administrator in the status given (a pending profile holds no credential and no checker). */
async function arranged(status: string, options: Arrangement = {}): Promise<string> {
  const pending = status === 'PENDING_APPROVAL';
  const row = staffRow({
    status,
    primaryHubId: options.hub ?? HUB_A,
    roleBundleId: options.bundle ?? BUNDLE_IDS.opsStaff,
    origin: options.origin ?? 'MAKER_CHECKER',
    approvedBy: pending ? null : CHECKER_ID,
    ...(pending ? { credentialHash: null, credentialEstablishedAt: null } : {}),
  });
  return (await insertStaff(admin, row)).id;
}

interface Stored {
  readonly status: string;
  readonly full_name: string;
  readonly role_bundle_id: string;
  readonly primary_hub_id: string | null;
  readonly credential_generation: string;
}
const stored = async (id: string): Promise<Stored | undefined> =>
  (
    await admin.query<Stored>(
      `select status, full_name, role_bundle_id, primary_hub_id, credential_generation::text from staff_identity where id = $1`,
      [id],
    )
  ).rows[0];

/** What the administrator's move sends: the status, with the checker a move out of pending carries. */
const adminMove = (id: string, from: string, to: string): Promise<Refusal | undefined> =>
  adminRefusal(
    `update staff_identity
        set status = $2, approved_by = case when $3::boolean then $4::uuid else approved_by end
      where id = $1`,
    [id, to, from === 'PENDING_APPROVAL', CHECKER_ID],
  );

/** The act's own sequence: the identity locked under the key (the facts, which bind the transaction to it), then the move. */
const moveUnder =
  (id: string, to: string, decision = false): Work =>
  async (tx: Tx) => {
    await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
    await tx.execute(
      decision
        ? sql`update staff_identity set status = ${to}, approved_by = melarc.current_principal_id() where id = ${id}::uuid`
        : sql`update staff_identity set status = ${to} where id = ${id}::uuid`,
    );
  };

describe('the machine of a staff status, for every writer (the cluster administrator)', () => {
  // Break caught: a pair the table of section 13.3 does not list accepted (a suspended person made pending, a rejected or offboarded one brought back, a pending one suspended or offboarded), or a pair it lists refused.
  it.each(ORDERED_PAIRS)('%s to %s', async (from, to) => {
    const id = await arranged(from);
    const failure = await adminMove(id, from, to);
    if (machineAllows(from, to)) {
      expect(failure).toBeUndefined();
      expect((await stored(id))?.status).toBe(to);
    } else {
      expect(failure?.code).toBe('23514');
      expect((await stored(id))?.status).toBe(from);
    }
  });

  it('states the allowed set as the table of section 13.3 does: 2 decisions, 1 suspension, 1 lift and 2 offboardings', () => {
    expect(ORDERED_PAIRS).toHaveLength(20);
    expect(ORDERED_PAIRS.filter(([from, to]) => machineAllows(from, to))).toHaveLength(6);
    expect(STANDING_PAIRS).toHaveLength(4);
  });
});

describe('the API’s login moves a status only under the key of the act that makes the move', () => {
  const KEYS = [...STANDING_KEYS, APPROVE_KEY] as const;
  const cases = KEYS.flatMap((key) => STANDING_PAIRS.map(([from, to]) => [key, from, to] as const));

  // Break caught: a key that makes a move that is not its own (the suspension key lifting or offboarding, the lift suspending, the offboarding key reactivating, the approval's key moving a person that is no longer pending), or a key that cannot make its own.
  it.each(cases)('under %s: %s to %s', async (key, from, to) => {
    const id = await arranged(from);
    const failure = await refusal(acting(key), moveUnder(id, to));
    if (keyMakes(key, from, to)) {
      expect(failure).toBeUndefined();
      expect((await stored(id))?.status).toBe(to);
    } else {
      expect(failure?.code).toBe('42501');
      expect((await stored(id))?.status).toBe(from);
    }
  });

  // Break caught: the approval's key still deciding a pending profile after the restatement of the guard (the decision's own clause), or the standing keys deciding one.
  it('still lets the key of the approval decide a pending profile, and no standing key', async () => {
    for (const to of ['ACTIVE', 'REJECTED']) {
      const id = await arranged('PENDING_APPROVAL');
      expect(await refusal(acting(APPROVE_KEY), moveUnder(id, to, true))).toBeUndefined();
      expect((await stored(id))?.status).toBe(to);
      for (const key of STANDING_KEYS) {
        const other = await arranged('PENDING_APPROVAL');
        const failure = await refusal(acting(key), async (tx: Tx) => {
          await tx.execute(sql`select * from melarc.staff_locked_facts(${other}::uuid)`);
          await tx.execute(
            sql`update staff_identity set status = ${to}, approved_by = melarc.current_principal_id() where id = ${other}::uuid`,
          );
        });
        expect(failure?.code, key).toBe('42501');
        expect((await stored(other))?.status, key).toBe('PENDING_APPROVAL');
      }
    }
  });

  // Break caught: a standing key that makes a move the machine itself refuses for everyone (the database answers with the machine, not with the key).
  it.each(STANDING_KEYS)('under %s a pair the machine refuses is refused', async (key) => {
    const id = await arranged('OFFBOARDED');
    expect((await refusal(acting(key), moveUnder(id, 'ACTIVE')))?.code).not.toBeUndefined();
    expect((await stored(id))?.status).toBe('OFFBOARDED');
    const rejected = await arranged('REJECTED');
    expect(
      (await refusal(acting(key), moveUnder(rejected, 'SUSPENDED')))?.code,
    ).not.toBeUndefined();
    expect((await stored(rejected))?.status).toBe('REJECTED');
  });

  // Break caught: a standing key that writes anything of the person but its status.
  it.each([
    ['full_name', `'Someone Else'`],
    ['work_email', `'someone.else@example.test'`],
    ['primary_hub_id', `'${HUB_B}'`],
    ['role_bundle_id', `'${BUNDLE_IDS.platformAdmin}'`],
    ['created_by', `'${randomUUID()}'`],
  ])('never writes the column %s', async (column, value) => {
    const id = await arranged('ACTIVE');
    const before = await stored(id);
    for (const key of STANDING_KEYS) {
      const failure = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
        await tx.execute(
          sql.raw(`update staff_identity set ${column} = ${value} where id = '${id}'`),
        );
      });
      expect(failure?.code, `${key} ${column}`).toBe('42501');
    }
    expect(await stored(id)).toEqual(before);
  });

  // Break caught: a standing key rewriting the checker (the approval is made once and kept), or writing the credential, its generation or its lockout, which only the authentication capability does.
  it('never rewrites the checker or writes the credential or its lockout', async () => {
    const id = await arranged('ACTIVE');
    for (const key of STANDING_KEYS) {
      const checker = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
        await tx.execute(
          sql`update staff_identity set approved_by = ${randomUUID()}::uuid where id = ${id}::uuid`,
        );
      });
      expect(checker?.code, key).toBe('23514');
      for (const change of [
        sql`update staff_identity set credential_generation = credential_generation + 1 where id = ${id}::uuid`,
        sql`update staff_identity set failed_attempt_count = 1 where id = ${id}::uuid`,
      ]) {
        const failure = await refusal(acting(key), async (tx: Tx) => {
          await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
          await tx.execute(change);
        });
        expect(failure?.code, key).toBe('42501');
      }
    }
    expect((await stored(id))?.credential_generation).toBe('1');
  });
});

describe('the hub and the principal', () => {
  // Break caught: an officer of another hub moving a person it cannot see (the row is no row to it: nothing is written, and nothing says the person exists).
  it.each(STANDING_KEYS)('an officer of another hub changes nothing under %s', async (key) => {
    const [from, to] = pairOf(key);
    const id = await arranged(from, { hub: HUB_A });
    const failure = await refusal(acting(key, OWN_B), moveUnder(id, to));
    expect(failure).toBeUndefined();
    expect((await stored(id))?.status).toBe(from);
  });

  // Break caught: a read under a standing key that ignores the hub (an officer of one hub reading the people of another, or an officer of all hubs not reading them): the read is the tier rule's and the record's, before any lock.
  it.each(STANDING_KEYS)(
    'under %s a plain read shows the people of the officer’s hubs and no other',
    async (key) => {
      const mine = await arranged('ACTIVE', { hub: HUB_A });
      const theirs = await arranged('ACTIVE', { hub: HUB_B });
      const seen = async (scope: Scope): Promise<string[]> => {
        let ids: string[] = [];
        await built.service.transactionWithContext(acting(key, scope), async (tx: Tx) => {
          const read = await tx.execute(
            sql`select id::text as id from staff_identity where id = any(${`{${mine},${theirs}}`}::uuid[])`,
          );
          ids = read.rows.map((row) => (row as { id: string }).id);
        });
        return ids.toSorted();
      };
      expect(await seen(OWN_A)).toEqual([mine]);
      expect(await seen(OWN_B)).toEqual([theirs]);
      expect(await seen(ALL)).toEqual([mine, theirs].toSorted());
    },
  );

  // Break caught: a scope of all hubs that does not reach a hub, for a Platform Admin's grant.
  it.each(STANDING_KEYS)(
    'an officer of all hubs moves a person of either hub under %s',
    async (key) => {
      const [from, to] = pairOf(key);
      for (const hub of [HUB_A, HUB_B]) {
        const id = await arranged(from, { hub });
        expect(await refusal(acting(key, ALL), moveUnder(id, to))).toBeUndefined();
        expect((await stored(id))?.status).toBe(to);
      }
    },
  );

  // Break caught: a person with no hub reached by an officer scoped to hubs (an identity with no hub is a Platform Admin's, and only an all-hub scope sees it).
  it.each(STANDING_KEYS)(
    'a person with no hub is seen by an officer of all hubs and by none other, under %s',
    async (key) => {
      const [from, to] = pairOf(key);
      const id = await insertStaff(
        admin,
        staffRow({ status: from, primaryHubId: null, approvedBy: CHECKER_ID }),
      ).then((row) => row.id);
      expect(await refusal(acting(key, OWN_A), moveUnder(id, to))).toBeUndefined();
      expect((await stored(id))?.status).toBe(from);
      expect(await refusal(acting(key, ALL), moveUnder(id, to))).toBeUndefined();
      expect((await stored(id))?.status).toBe(to);
    },
  );

  // Break caught: a context that is not an officer under a standing key (a rider, a vendor, an officer under the roster's key or none) writing a status.
  it('changes nothing for a rider, a vendor, or an officer under another key', async () => {
    const id = await arranged('ACTIVE');
    const asRider: SecurityContext = {
      principalType: 'RIDER',
      principalId: id,
      surface: 'RIDER_ANDROID',
      riderId: id,
      authorizationKey: SUSPEND_KEY,
      hubScopeMode: 'SET',
      authorizedHubIds: [HUB_A],
      correlationId: 'staff-standing-write-path-test',
    };
    const asVendor: SecurityContext = {
      principalType: 'VENDOR',
      principalId: randomUUID(),
      surface: 'VENDOR_PWA',
      vendorOrganizationId: randomUUID(),
      authorizationKey: SUSPEND_KEY,
      hubScopeMode: 'SET',
      authorizedHubIds: [HUB_A],
      correlationId: 'staff-standing-write-path-test',
    };
    const update: Work = async (tx: Tx) => {
      await tx.execute(sql`update staff_identity set status = 'SUSPENDED' where id = ${id}::uuid`);
    };
    for (const context of [asRider, asVendor, acting(ROSTER_KEY), acting(null)]) {
      const failure = await refusal(context, update);
      expect(failure === undefined || failure.code === '42501', context.principalType).toBe(true);
      expect((await stored(id))?.status, context.principalType).toBe('ACTIVE');
    }
  });
});

describe('the facts an act reads under the identity’s lock (melarc.staff_locked_facts)', () => {
  interface Facts {
    readonly identity_id: string;
    readonly status: string;
    readonly origin: string;
    readonly privileged: boolean;
  }
  const factsOf =
    (id: string, seen: { facts?: Facts[]; bound?: string }): Work =>
    async (tx: Tx) => {
      seen.facts = (await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`))
        .rows as unknown as Facts[];
      seen.bound = (
        (await tx.execute(sql`select current_setting('melarc.locked_identity', true) as bound`))
          .rows[0] as { bound: string }
      ).bound;
    };

  // Break caught: a key that cannot lock the identity it acts on, or a lock that binds no identity (the arms of the session and the browser read the binding).
  it.each(STANDING_KEYS)(
    'answers the identity and binds the transaction to it under %s',
    async (key) => {
      const id = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect(await refusal(acting(key), factsOf(id, seen))).toBeUndefined();
      expect(seen.facts).toEqual([
        expect.objectContaining({
          identity_id: id,
          status: 'ACTIVE',
          origin: 'MAKER_CHECKER',
          privileged: true,
        }),
      ]);
      expect(seen.bound).toBe(id);
    },
  );

  // Break caught: an identity of another hub locked and bound, which would let an officer end the sessions of a person it cannot see.
  it.each(STANDING_KEYS)(
    'answers nothing and binds nothing for an identity outside the scope under %s',
    async (key) => {
      const id = await arranged('ACTIVE', { hub: HUB_A });
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect(await refusal(acting(key, OWN_B), factsOf(id, seen))).toBeUndefined();
      expect(seen.facts).toEqual([]);
      expect(seen.bound ?? '').toBe('');
    },
  );

  // Break caught: the keys it admitted before still admitted after the restatement of the function, and no key it had no business admitting.
  it.each([APPROVE_KEY, 'staff.mfa.reset', 'staff.session.revoke', 'staff.credential.recover'])(
    'still answers under %s',
    async (key) => {
      const id = await arranged('ACTIVE');
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect(await refusal(acting(key, ALL), factsOf(id, seen))).toBeUndefined();
      expect(seen.facts).toHaveLength(1);
    },
  );
  it.each([[ROSTER_KEY], ['dispatch.read'], ['staff.rider_availability.set'], [null]])(
    'is refused under %s',
    async (key) => {
      const id = await arranged('ACTIVE');
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect((await refusal(acting(key), factsOf(id, seen)))?.code).toBe('42501');
    },
  );
});

describe('what a suspension and an offboarding end: the sessions, with the reason of the act', () => {
  const live = async (id: string) =>
    (
      await admin.query<{
        id: string;
        terminated_at: Date | null;
        termination_reason: string | null;
      }>(
        `select id, terminated_at, termination_reason from session where principal_id = $1 order by issued_at, id`,
        [id],
      )
    ).rows;
  const sessionOf = (id: string) =>
    insertSessionRow(admin, sessionRow({ principalType: 'STAFF', principalId: id }));
  const endUnder =
    (key: string, id: string, reason: string, target: string = id): Work =>
    async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
      await tx.execute(
        sql`update session set terminated_at = clock_timestamp(), termination_reason = ${reason}
             where principal_type = 'STAFF' and principal_id = ${target}::uuid and terminated_at is null`,
      );
    };

  // Break caught: a suspension that ends no session, or ends them with another reason; an offboarding likewise.
  it.each([
    [SUSPEND_KEY, 'SUSPENDED'],
    [OFFBOARD_KEY, 'OFFBOARDED'],
  ])('under %s the live sessions of the locked identity end as %s', async (key, reason) => {
    const id = await arranged('ACTIVE');
    const first = await sessionOf(id);
    const second = await sessionOf(id);
    expect(await refusal(acting(key), endUnder(key, id, reason))).toBeUndefined();
    // Two sessions issued in the same instant have no order but their identifiers': the two are compared as a set.
    expect(
      (await live(id)).map((row) => [row.id, row.termination_reason] as const).toSorted(),
    ).toEqual(
      [
        [first.id, reason],
        [second.id, reason],
      ].toSorted(),
    );
  });

  // Break caught: a key that ends a session with a reason that is another act's (a suspension recorded as an offboarding, or as an administrator's revocation or a reset).
  it.each([
    [SUSPEND_KEY, 'OFFBOARDED'],
    [SUSPEND_KEY, 'ADMIN_REVOKED'],
    [SUSPEND_KEY, 'MFA_RESET'],
    [OFFBOARD_KEY, 'SUSPENDED'],
    [OFFBOARD_KEY, 'ADMIN_REVOKED'],
  ])('under %s a session cannot be ended as %s', async (key, reason) => {
    const id = await arranged('ACTIVE');
    await sessionOf(id);
    const failure = await refusal(acting(key), endUnder(key, id, reason));
    expect(failure?.code).toBe('42501');
    expect((await live(id)).map((row) => row.termination_reason)).toEqual([null]);
  });

  // Break caught: the arm reaching the sessions of an identity the act has not locked (the scope is not the binding).
  it.each([SUSPEND_KEY, OFFBOARD_KEY])(
    'under %s only the locked identity’s sessions are reached',
    async (key) => {
      const target = await arranged('ACTIVE');
      const other = await arranged('ACTIVE');
      await sessionOf(other);
      const reason = key === SUSPEND_KEY ? 'SUSPENDED' : 'OFFBOARDED';
      // Aimed at another identity while the transaction is bound to the target: nothing is reached, and nothing is refused.
      expect(await refusal(acting(key), endUnder(key, target, reason, other))).toBeUndefined();
      expect((await live(other)).map((row) => row.termination_reason)).toEqual([null]);
    },
  );

  // Break caught: the lift ending, or restoring, a session; the lift's key reaching sessions at all.
  it('under the lift key no session is seen or ended, and none is restored', async () => {
    const id = await arranged('SUSPENDED');
    const ended = await insertSessionRow(
      admin,
      sessionRow({
        principalType: 'STAFF',
        principalId: id,
        terminatedAt: new Date(),
        terminationReason: 'SUSPENDED',
      }),
    );
    const open = await sessionOf(id);
    const failure = await refusal(acting(LIFT_KEY), endUnder(LIFT_KEY, id, 'SUSPENDED'));
    expect(failure === undefined || failure.code === '42501').toBe(true);
    expect(
      (await live(id)).map((row) => [row.id, row.termination_reason] as const).toSorted(),
    ).toEqual(
      [
        [ended.id, 'SUSPENDED'],
        [open.id, null],
      ].toSorted(),
    );
  });
});

describe('what a suspension and an offboarding end: the trusted browsers, with the cause of the act', () => {
  /** A privileged, active identity with an active factor and two valid trusted browsers (the table's own guard admits them). */
  async function withBrowsers(): Promise<{ id: string; browsers: string[] }> {
    const id = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
    const factor = await insertFactor(admin, factorRow(id));
    await activateFactor(admin, factor.id);
    const browsers: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const browser = randomUUID();
      await admin.query(
        `insert into trusted_browser (id, staff_identity_id, token_hash, factor_id, credential_generation, label, created_at, expires_at)
         select $1, $2, sha256(gen_random_uuid()::text::bytea), $3, 1, 'Chrome on Windows', now(), now() + interval '7 days'`,
        [browser, id, factor.id],
      );
      browsers.push(browser);
    }
    return { id, browsers };
  }
  const state = async (id: string) =>
    (
      await admin.query<{
        id: string;
        revoked_at: Date | null;
        revocation_cause: string | null;
        revoked_by: string | null;
      }>(
        `select id, revoked_at, revocation_cause, revoked_by from trusted_browser where staff_identity_id = $1 order by created_at, id`,
        [id],
      )
    ).rows;
  const revokeUnder =
    (id: string, cause: string, by: string, target: string = id): Work =>
    async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
      await tx.execute(
        sql`update trusted_browser set revoked_at = clock_timestamp(), revocation_cause = ${cause}, revoked_by = ${by}::uuid
             where staff_identity_id = ${target}::uuid and revoked_at is null`,
      );
    };

  // Break caught: a suspension or an offboarding that leaves the person's browsers valid (a reactivation would bring them back), or removes them with another cause.
  it.each([
    [SUSPEND_KEY, 'SUSPENDED'],
    [OFFBOARD_KEY, 'OFFBOARDED'],
  ])(
    'under %s every valid browser of the locked identity is removed with the cause %s, by the officer',
    async (key, cause) => {
      const { id, browsers } = await withBrowsers();
      const officer = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
      expect(
        await refusal(acting(key, OWN_A, officer), revokeUnder(id, cause, officer)),
      ).toBeUndefined();
      expect(await state(id)).toEqual(
        browsers.map((browser): unknown =>
          expect.objectContaining({ id: browser, revocation_cause: cause, revoked_by: officer }),
        ),
      );
    },
  );

  // Break caught: a key removing a browser with another act's cause, in another officer's name, or one that is not the locked identity's.
  it.each([
    [SUSPEND_KEY, 'OFFBOARDED'],
    [SUSPEND_KEY, 'ADMINISTRATOR'],
    [OFFBOARD_KEY, 'SUSPENDED'],
    [OFFBOARD_KEY, 'FACTOR_RESET'],
  ])('under %s a browser cannot be removed as %s', async (key, cause) => {
    const { id } = await withBrowsers();
    const officer = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
    const failure = await refusal(acting(key, OWN_A, officer), revokeUnder(id, cause, officer));
    expect(failure?.code).toBe('42501');
    expect((await state(id)).map((row) => row.revocation_cause)).toEqual([null, null]);
  });
  it.each([SUSPEND_KEY, OFFBOARD_KEY])(
    'under %s a browser cannot be removed in another officer’s name',
    async (key) => {
      const { id } = await withBrowsers();
      const cause = key === SUSPEND_KEY ? 'SUSPENDED' : 'OFFBOARDED';
      const failure = await refusal(acting(key), revokeUnder(id, cause, randomUUID()));
      expect(failure?.code).toBe('42501');
    },
  );
  it.each([SUSPEND_KEY, OFFBOARD_KEY])(
    'under %s only the locked identity’s browsers are reached',
    async (key) => {
      const target = await withBrowsers();
      const other = await withBrowsers();
      const officer = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
      const cause = key === SUSPEND_KEY ? 'SUSPENDED' : 'OFFBOARDED';
      expect(
        await refusal(
          acting(key, OWN_A, officer),
          revokeUnder(target.id, cause, officer, other.id),
        ),
      ).toBeUndefined();
      expect((await state(other.id)).map((row) => row.revocation_cause)).toEqual([null, null]);
    },
  );

  // Break caught: the lift removing a browser, or a browser that comes back (a removed row never returns: the table's own guard).
  it('under the lift key no browser is reached', async () => {
    const { id } = await withBrowsers();
    const officer = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
    const failure = await refusal(
      acting(LIFT_KEY, OWN_A, officer),
      revokeUnder(id, 'SUSPENDED', officer),
    );
    expect(failure === undefined || failure.code === '42501').toBe(true);
    expect((await state(id)).map((row) => row.revocation_cause)).toEqual([null, null]);
  });

  // Break caught: a cause that has no revoker, or a revoker with the wrong cause, accepted by the table (every officer's act names the officer).
  it('records the officer for each of the two new causes and refuses a row that names none', async () => {
    const { id } = await withBrowsers();
    for (const cause of ['SUSPENDED', 'OFFBOARDED']) {
      const failure = await adminRefusal(
        `update trusted_browser set revoked_at = clock_timestamp(), revocation_cause = $2, revoked_by = null
          where id = (select id from trusted_browser where staff_identity_id = $1 and revoked_at is null limit 1)`,
        [id, cause],
      );
      expect(failure).toEqual({
        code: '23514',
        constraint: 'trusted_browser_revoker_follows_cause',
      });
    }
  });
});

describe('the cleanup of an offboarding (melarc.end_staff_outstanding_credentials)', () => {
  interface Ended {
    readonly setup_grants: { id: string; purpose: string; state: string }[];
    readonly recovery_requests: { id: string; state: string }[];
    readonly delivery_jobs: string[];
  }

  /** An identity with a pending setup grant, a pending recovery request and a queued message for each, and a grant already consumed. */
  async function holdingEverything() {
    const id = await arranged('ACTIVE');
    // One grant of a purpose is pending at a time: the consumed one is made first and ended the way the machine allows, then the two that are pending.
    const consumed = await insertGrant(
      admin,
      grantRow({ principalId: id, purpose: 'MFA_ENROLMENT' }),
    );
    await setGrantState(admin, consumed.id, 'CONSUMED');
    const grant = await insertGrant(
      admin,
      grantRow({ principalId: id, purpose: 'STAFF_CREDENTIAL_SETUP' }),
    );
    const enrolment = await insertGrant(
      admin,
      grantRow({ principalId: id, purpose: 'MFA_ENROLMENT' }),
    );
    await admin.query(
      `insert into recovery_request (id, principal_type, principal_id, channel, token_hash, issued_at, expires_at, state)
       values (gen_random_uuid(), 'STAFF', $1, 'EMAIL', sha256(gen_random_uuid()::text::bytea), clock_timestamp(), clock_timestamp() + interval '30 minutes', 'PENDING')`,
      [id],
    );
    const request = (
      await admin.query<{ id: string }>(
        `select id from recovery_request where principal_id = $1 and state = 'PENDING'`,
        [id],
      )
    ).rows[0]?.id;
    for (const [kind, type, record] of [
      ['SETUP_GRANT', 'SETUP_GRANT', grant.id],
      ['SETUP_GRANT', 'SETUP_GRANT', enrolment.id],
      ['RECOVERY_LINK', 'RECOVERY_REQUEST', request],
    ] as const) {
      await admin.query(
        `insert into credential_delivery_job (id, kind, redemption_record_type, redemption_record_id, principal_type, principal_id, channel, state,
                                              next_attempt_at, expires_at, provider_dedupe_id, payload_ciphertext, payload_nonce, payload_key_version, payload_envelope_version)
         values (gen_random_uuid(), $1, $2, $3, 'STAFF', $4, 'EMAIL', 'QUEUED', clock_timestamp(), clock_timestamp() + interval '30 minutes',
                 'dedupe-' || gen_random_uuid()::text, '\\x01'::bytea, '\\x02'::bytea, 1, 1)`,
        [kind, type, record, id],
      );
    }
    return { id, grant, enrolment, consumed, request };
  }
  const standing = async (id: string) => ({
    grants: (
      await admin.query<{ purpose: string; state: string }>(
        `select purpose, state from setup_grant where principal_id = $1 order by purpose, state`,
        [id],
      )
    ).rows,
    requests: (
      await admin.query<{ state: string }>(
        `select state from recovery_request where principal_id = $1`,
        [id],
      )
    ).rows,
    jobs: (
      await admin.query<{ state: string; erased: boolean }>(
        `select state, payload_ciphertext is null as erased from credential_delivery_job where principal_id = $1 order by kind, id`,
        [id],
      )
    ).rows,
  });

  /** The offboarding's own sequence: lock, move, clean up, in one transaction under the key and the context given. */
  const offboardAndClean =
    (id: string, seen: { ended?: Ended }, options: { move?: boolean; lock?: string } = {}): Work =>
    async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${options.lock ?? id}::uuid)`);
      if (options.move !== false) {
        await tx.execute(
          sql`update staff_identity set status = 'OFFBOARDED' where id = ${id}::uuid`,
        );
      }
      seen.ended = (
        await tx.execute(sql`select * from melarc.end_staff_outstanding_credentials(${id}::uuid)`)
      ).rows[0] as unknown as Ended;
    };

  // Break caught: a cleanup that leaves a link, a grant or a queued message usable after the offboarding, or one that erases nothing of the payload; one that touches a consumed grant.
  it('ends every pending grant and request of the offboarded identity and cancels the messages, with the payload erased', async () => {
    const held = await holdingEverything();
    const seen: { ended?: Ended } = {};
    expect(await refusal(acting(OFFBOARD_KEY), offboardAndClean(held.id, seen))).toBeUndefined();
    expect(seen.ended?.setup_grants.map((grant) => [grant.id, grant.state]).sort()).toEqual(
      [
        [held.grant.id, 'SUPERSEDED'],
        [held.enrolment.id, 'SUPERSEDED'],
      ].sort(),
    );
    expect(seen.ended?.recovery_requests).toEqual([{ id: held.request, state: 'SUPERSEDED' }]);
    expect(seen.ended?.delivery_jobs).toHaveLength(3);
    expect(await standing(held.id)).toEqual({
      grants: [
        { purpose: 'MFA_ENROLMENT', state: 'CONSUMED' },
        { purpose: 'MFA_ENROLMENT', state: 'SUPERSEDED' },
        { purpose: 'STAFF_CREDENTIAL_SETUP', state: 'SUPERSEDED' },
      ],
      requests: [{ state: 'SUPERSEDED' }],
      jobs: [
        { state: 'CANCELLED', erased: true },
        { state: 'CANCELLED', erased: true },
        { state: 'CANCELLED', erased: true },
      ],
    });
  });

  // Break caught: a grant or request that had already lapsed recorded as superseded (the history says what happened: it expired).
  it('records a grant or a request that had already lapsed as expired, and not as superseded', async () => {
    const id = await arranged('ACTIVE');
    const lapsed = await insertGrant(
      admin,
      grantRow({
        principalId: id,
        issuedAt: new Date(Date.now() - 90 * 60_000),
        expiresAt: new Date(Date.now() - 60_000),
      }),
    );
    const seen: { ended?: Ended } = {};
    expect(await refusal(acting(OFFBOARD_KEY), offboardAndClean(id, seen))).toBeUndefined();
    expect(seen.ended?.setup_grants).toEqual([
      { id: lapsed.id, purpose: 'STAFF_CREDENTIAL_SETUP', state: 'EXPIRED' },
    ]);
  });

  // Break caught: the cleanup of one identity touching another's grants, requests or messages.
  it('touches nothing of any other identity', async () => {
    const held = await holdingEverything();
    const other = await holdingEverything();
    const before = await standing(other.id);
    const seen: { ended?: Ended } = {};
    expect(await refusal(acting(OFFBOARD_KEY), offboardAndClean(held.id, seen))).toBeUndefined();
    expect(await standing(other.id)).toEqual(before);
  });

  // Break caught: the function runnable under another key (the suspension's, the lift's, the approval's), or for an identity the transaction has not locked, or for one that is not offboarded.
  it.each([SUSPEND_KEY, LIFT_KEY, APPROVE_KEY, ROSTER_KEY])('is refused under %s', async (key) => {
    const held = await holdingEverything();
    const failure = await refusal(acting(key), async (tx: Tx) => {
      await tx.execute(
        sql`select * from melarc.end_staff_outstanding_credentials(${held.id}::uuid)`,
      );
    });
    expect(failure?.code).toBe('42501');
    expect((await standing(held.id)).requests).toEqual([{ state: 'PENDING' }]);
  });
  it('is refused for an identity the transaction has not locked', async () => {
    const held = await holdingEverything();
    const other = await arranged('ACTIVE');
    const seen: { ended?: Ended } = {};
    const failure = await refusal(
      acting(OFFBOARD_KEY),
      offboardAndClean(held.id, seen, { lock: other }),
    );
    expect(failure?.code).toBe('42501');
    expect((await standing(held.id)).requests).toEqual([{ state: 'PENDING' }]);
  });
  it('is refused for an identity that is not offboarded in this transaction', async () => {
    const held = await holdingEverything();
    const seen: { ended?: Ended } = {};
    const failure = await refusal(
      acting(OFFBOARD_KEY),
      offboardAndClean(held.id, seen, { move: false }),
    );
    expect(failure?.code).toBe('55000');
    expect(await standing(held.id)).toMatchObject({ requests: [{ state: 'PENDING' }] });
  });
});

describe('the facts a suspension and an offboarding judge (melarc.staff_standing_facts)', () => {
  interface Facts {
    readonly target_is_platform_admin: boolean;
    readonly other_active_platform_admins: number;
    readonly target_is_bootstrap: boolean;
    readonly approved_successors: number;
    readonly credentialed_successors: number;
    readonly factored_successors: number;
    readonly ready_successors: number;
    readonly signed_in_successors: number;
  }
  const standingOf =
    (id: string, seen: { facts?: Facts }): Work =>
    async (tx: Tx) => {
      await tx.execute(sql`select melarc.hold_administrator_set()`);
      await tx.execute(sql`select * from melarc.staff_locked_facts(${id}::uuid)`);
      seen.facts = (await tx.execute(sql`select * from melarc.staff_standing_facts(${id}::uuid)`))
        .rows[0] as unknown as Facts;
    };

  /** A Platform Admin arranged as the administrator, with the parts of a proven successor (a credential is the default of the row), and the facts it is missing left out as the case says. */
  async function platformAdmin(
    options: {
      origin?: 'BOOTSTRAP' | 'MAKER_CHECKER';
      status?: string;
      factor?: 'ACTIVE' | 'PENDING' | 'NONE';
      credential?: boolean;
      /** A completed password-and-code sign-in on the credential and the authenticator held now (the default), or none. */
      signedIn?: boolean;
      /** A lock on the credential in force now, or one that has run out. */
      locked?: 'now' | 'run out';
      bundle?: string;
    } = {},
  ): Promise<string> {
    const status = options.status ?? 'ACTIVE';
    const row = staffRow({
      status,
      primaryHubId: null,
      roleBundleId: options.bundle ?? BUNDLE_IDS.platformAdmin,
      origin: options.origin ?? 'MAKER_CHECKER',
      approvedBy: status === 'PENDING_APPROVAL' ? null : CHECKER_ID,
      ...(options.credential === false || status === 'PENDING_APPROVAL'
        ? { credentialHash: null, credentialEstablishedAt: null }
        : {}),
    });
    const id = (await insertStaff(admin, row)).id;
    if ((options.factor ?? 'ACTIVE') !== 'NONE') {
      const factor = await insertFactor(admin, factorRow(id));
      if ((options.factor ?? 'ACTIVE') === 'ACTIVE') await activateFactor(admin, factor.id);
    }
    // After the factor: a challenge issued before the authenticator the person holds now would prove nothing of it.
    if (options.signedIn !== false) await consumedChallenge(admin, id);
    if (options.locked !== undefined) {
      await admin.query(
        `update staff_identity set failed_attempt_count = 5, locked_until = clock_timestamp() + make_interval(mins => $2::int) where id = $1`,
        [id, options.locked === 'now' ? 10 : -1],
      );
    }
    return id;
  }

  // Break caught: a Platform Admin told by a bundle's name, or one that is not told at all; a count that includes the target or an identity that is not active.
  /** The facts of an identity as the act reads them. The tests of this file share one database, so a count is taken as what an arrangement adds to the count before it. */
  async function factsFor(id: string): Promise<Facts> {
    const seen: { facts?: Facts } = {};
    expect(await refusal(acting(OFFBOARD_KEY, ALL), standingOf(id, seen))).toBeUndefined();
    if (seen.facts === undefined) throw new Error('the facts were not answered');
    return seen.facts;
  }

  it('says whether the target is a Platform Admin by its grants and counts the other active ones', async () => {
    const target = await platformAdmin();
    const before = await factsFor(target);
    await platformAdmin();
    await platformAdmin({ status: 'SUSPENDED' });
    await platformAdmin({ status: 'OFFBOARDED' });
    await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps, hub: HUB_A });
    const after = await factsFor(target);
    expect(after.target_is_platform_admin).toBe(true);
    // Only the active Platform Admin is added to the others: not a suspended or an offboarded one, not a Senior Ops, and never the target.
    expect(after.other_active_platform_admins - before.other_active_platform_admins).toBe(1);
    const senior = await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
    expect(await factsFor(senior)).toMatchObject({
      target_is_platform_admin: false,
      target_is_bootstrap: false,
    });
  });

  // Break caught: the five conditions counted together, so that a candidate missing one is counted by the others; a bootstrap identity, a person who is not a Platform Admin, a pending, suspended or offboarded profile counted as a successor.
  it('counts the successors of a bootstrap administrator condition by condition, as the cumulative filter the refusal names', async () => {
    const boot = await platformAdmin({ origin: 'BOOTSTRAP' });
    const before = await factsFor(boot);
    // The pair that meets all five, and one candidate missing each condition in turn.
    await platformAdmin();
    await platformAdmin();
    await platformAdmin({ status: 'PENDING_APPROVAL', factor: 'NONE', signedIn: false });
    await platformAdmin({ credential: false, factor: 'NONE', signedIn: false });
    await platformAdmin({ factor: 'PENDING', signedIn: false });
    await platformAdmin({ status: 'SUSPENDED' });
    await platformAdmin({ signedIn: false });
    // Never a successor: another bootstrap identity, a Senior Ops.
    await platformAdmin({ origin: 'BOOTSTRAP' });
    await arranged('ACTIVE', { bundle: BUNDLE_IDS.seniorOps });
    const after = await factsFor(boot);
    expect(after.target_is_bootstrap).toBe(true);
    expect({
      // approved: the two, the three missing one of the later conditions, the suspended one (a pending profile is not approved)
      approved: after.approved_successors - before.approved_successors,
      // with a credential: the pending-factor candidate, the suspended, the unsigned and the two proven; the one with no credential drops out
      credentialed: after.credentialed_successors - before.credentialed_successors,
      // with an active factor as well: the suspended, the unsigned and the two proven
      factored: after.factored_successors - before.factored_successors,
      // ready (active, with both): the unsigned and the two proven
      ready: after.ready_successors - before.ready_successors,
      // proven by a sign-in: the two
      signedIn: after.signed_in_successors - before.signed_in_successors,
    }).toEqual({ approved: 6, credentialed: 5, factored: 4, ready: 3, signedIn: 2 });
  });

  // Break caught: the counts computed for an identity that is not a bootstrap administrator (they are the offboarding of a bootstrap one's alone), or a succession that counts the target itself.
  it('answers no successor for a target that is not a bootstrap administrator', async () => {
    const target = await platformAdmin();
    await platformAdmin();
    const seen: { facts?: Facts } = {};
    expect(await refusal(acting(OFFBOARD_KEY, ALL), standingOf(target, seen))).toBeUndefined();
    expect(seen.facts).toMatchObject({
      target_is_bootstrap: false,
      approved_successors: 0,
      credentialed_successors: 0,
      factored_successors: 0,
      ready_successors: 0,
      signed_in_successors: 0,
    });
  });

  // Break caught: a candidate counted ready while the credential is locked (the sign-in refuses it at this moment: it is not a person who can sign in), or a lock that has run out counted as one still in force (the sign-in judges a lock by the clock, as this does).
  it('counts a candidate locked out at this moment as not ready, and one whose lock has run out as ready', async () => {
    const boot = await platformAdmin({ origin: 'BOOTSTRAP' });
    const before = await factsFor(boot);
    await platformAdmin({ locked: 'now' });
    const locked = await factsFor(boot);
    expect({
      approved: locked.approved_successors - before.approved_successors,
      credentialed: locked.credentialed_successors - before.credentialed_successors,
      factored: locked.factored_successors - before.factored_successors,
      ready: locked.ready_successors - before.ready_successors,
      signedIn: locked.signed_in_successors - before.signed_in_successors,
    }).toEqual({ approved: 1, credentialed: 1, factored: 1, ready: 0, signedIn: 0 });

    await platformAdmin({ locked: 'run out' });
    const ran = await factsFor(boot);
    expect({
      approved: ran.approved_successors - locked.approved_successors,
      credentialed: ran.credentialed_successors - locked.credentialed_successors,
      factored: ran.factored_successors - locked.factored_successors,
      ready: ran.ready_successors - locked.ready_successors,
      signedIn: ran.signed_in_successors - locked.signed_in_successors,
    }).toEqual({ approved: 1, credentialed: 1, factored: 1, ready: 1, signedIn: 1 });
  });

  // Break caught: a Platform Admin told by the name of a role or by one of the two authorities of recovery, or by a scope or a tier below the Platform Admin's: the last-administrator rule would be satisfied by someone who cannot reset a factor or recover a credential, and a succession would count them.
  it.each(NEARLY_ADMINISTRATORS)(
    'does not tell a person %s as a Platform Admin: not as the target, not among the other active ones, not as a successor',
    async (_name, change) => {
      const bundle = await variantBundle(admin, change);
      const boot = await platformAdmin({ origin: 'BOOTSTRAP' });
      const before = await factsFor(boot);
      const nearly = await platformAdmin({ bundle });
      const after = await factsFor(boot);
      expect(after.other_active_platform_admins - before.other_active_platform_admins).toBe(0);
      expect(after.approved_successors - before.approved_successors).toBe(0);
      expect(after.signed_in_successors - before.signed_in_successors).toBe(0);
      expect((await factsFor(nearly)).target_is_platform_admin).toBe(false);
    },
  );

  // Break caught: the facts readable under another key, or for an identity the transaction has not locked.
  it.each([LIFT_KEY, APPROVE_KEY, ROSTER_KEY])('is refused under %s', async (key) => {
    const id = await arranged('ACTIVE');
    const failure = await refusal(acting(key, ALL), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_standing_facts(${id}::uuid)`);
    });
    expect(failure?.code).toBe('42501');
  });
  it('is refused for an identity the transaction has not locked', async () => {
    const id = await arranged('ACTIVE');
    const other = await arranged('ACTIVE');
    const failure = await refusal(acting(OFFBOARD_KEY, ALL), async (tx: Tx) => {
      await tx.execute(sql`select * from melarc.staff_locked_facts(${other}::uuid)`);
      await tx.execute(sql`select * from melarc.staff_standing_facts(${id}::uuid)`);
    });
    expect(failure?.code).toBe('42501');
  });

  // Break caught: the lock on the set of administrators reachable by any key (it would let any officer stall every suspension), or not held at all.
  it.each([SUSPEND_KEY, OFFBOARD_KEY])(
    'lets the officer of %s take the lock on the set of administrators',
    async (key) => {
      expect(
        await refusal(acting(key), async (tx: Tx) => {
          await tx.execute(sql`select melarc.hold_administrator_set()`);
        }),
      ).toBeUndefined();
    },
  );
  it.each([LIFT_KEY, APPROVE_KEY, ROSTER_KEY, 'dispatch.read'])(
    'refuses the lock on the set of administrators under %s',
    async (key) => {
      const failure = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select melarc.hold_administrator_set()`);
      });
      expect(failure?.code).toBe('42501');
    },
  );
});
