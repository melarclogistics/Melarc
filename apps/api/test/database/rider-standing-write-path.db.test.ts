import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUTHENTICATION_PRINCIPAL_ID } from '../../src/platform/auth/sessions/session-parameters.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { insertRider, riderRow } from './support/riders.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.14 (SLICE-009, Milestone B; migrations 0160 to 0162; state-machines.md section 27; domain-model.md section 6.8), against a real PostgreSQL: the write path of a rider's standing. The claims, as the API's login
 * (`melarc_api_runtime`) in a STAFF context whose authorization key is the key of the act, and as the cluster administrator where a rule is held for every writer:
 *
 * - **The machine is the table's, for every writer.** Of the forty-two ordered pairs of two different statuses, exactly those the table of state-machines.md section 27 lists are accepted (the two decisions, the six moves among the
 *   three availability statuses, the three suspensions, the lift and the four offboardings) and every other is refused, whoever writes. The test states the allowed set itself and never reads it from the migration.
 * - **A suspension has its grounds, and only a suspension does.** One of the four, set when the rider is suspended, kept while it stands and gone when it is lifted or the rider is offboarded.
 * - **The API's login changes a status only under the key of the act that makes the move**, with the rider's hub in the caller's grant: each of the four keys makes its own moves and no other, and the key of the decision makes none
 *   of them.
 * - **Nothing else of the rider is written**: not the name, the number, the hub or the maker, never the PIN or its lockout by a staff context, and not the decision again.
 * - **The facts an act reads under the rider's lock** are read under the four keys (and the three device keys) and under no other, for a rider the caller's scope shows.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';

const AVAILABILITY_KEY = 'staff.rider_availability.set';
const SUSPEND_KEY = 'staff.suspension.create';
const LIFT_KEY = 'staff.suspension.lift';
const OFFBOARD_KEY = 'staff.identity.offboard';
const APPROVE_KEY = 'staff.identity.approve';
const ROSTER_KEY = 'dispatch.read';
const STANDING_KEYS = [AVAILABILITY_KEY, SUSPEND_KEY, LIFT_KEY, OFFBOARD_KEY] as const;

const STATUSES = [
  'PENDING_APPROVAL',
  'ACTIVE',
  'INACTIVE',
  'TEMPORARILY_UNAVAILABLE',
  'SUSPENDED',
  'OFFBOARDED',
  'REJECTED',
] as const;
const AVAILABILITY = ['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'] as const;
const isAvailability = (status: string): boolean =>
  (AVAILABILITY as readonly string[]).includes(status);

/** The moves a key makes, stated here and nowhere else: the table of state-machines.md section 27, by key. */
function keyMakes(key: string, from: string, to: string): boolean {
  switch (key) {
    case AVAILABILITY_KEY:
      return isAvailability(from) && isAvailability(to) && from !== to;
    case SUSPEND_KEY:
      return isAvailability(from) && to === 'SUSPENDED';
    case LIFT_KEY:
      return from === 'SUSPENDED' && to === 'ACTIVE';
    case OFFBOARD_KEY:
      return (isAvailability(from) || from === 'SUSPENDED') && to === 'OFFBOARDED';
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
function acting(key: string | null, scope: Scope = OWN_A): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId: randomUUID(),
    surface: 'OPS_PORTAL',
    correlationId: 'rider-standing-write-path-test',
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

/** A rider arranged as the administrator, in the status given (a suspended one carries its grounds). */
async function arranged(status: string, hub: string = HUB_A): Promise<string> {
  return (await insertRider(admin, riderRow({ status, hubId: hub }))).id;
}

interface Stored {
  readonly status: string;
  readonly suspension_grounds: string | null;
  readonly full_name: string;
  readonly phone: string;
}
const stored = async (id: string): Promise<Stored | undefined> =>
  (
    await admin.query<Stored>(
      `select status, suspension_grounds, full_name, phone from rider_identity where id = $1`,
      [id],
    )
  ).rows[0];

/** What the administrator's move of a rider sends: the status, with the decision a move out of pending carries and the grounds a suspension must. */
const adminMove = (id: string, from: string, to: string): Promise<Refusal | undefined> =>
  adminRefusal(
    `update rider_identity
        set status = $2,
            approved_by = case when $3::boolean then $4::uuid else approved_by end,
            decided_at = case when $3::boolean then clock_timestamp() else decided_at end,
            decision_reason_code = case when $3::boolean and $2 = 'REJECTED' then 'RIDER_DETAILS_INCORRECT' else decision_reason_code end,
            suspension_grounds = case when $2 = 'SUSPENDED' then 'SAFETY_VIOLATION' else null end
      where id = $1`,
    [id, to, from === 'PENDING_APPROVAL', randomUUID()],
  );

/** The act's own sequence: the rider locked under the key (the facts, which bind the transaction to it; the decision's key locks the row itself), then the move and the grounds that belong to it. */
const moveUnder =
  (key: string, id: string, to: string): Work =>
  async (tx: Tx) => {
    if (key === APPROVE_KEY) {
      await tx.execute(sql`select id from rider_identity where id = ${id}::uuid for no key update`);
    } else {
      await tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`);
    }
    await tx.execute(
      sql`update rider_identity set status = ${to}, suspension_grounds = ${to === 'SUSPENDED' ? 'SAFETY_VIOLATION' : null}
           where id = ${id}::uuid`,
    );
  };

describe('the machine of a rider’s status, for every writer (the cluster administrator; AC-RIDER-23)', () => {
  // Break caught: a pair the table of section 27 does not list accepted (a suspended rider made available, a rejected or offboarded one brought back, a pending one suspended, anything moved into pending), or a pair it
  // lists refused.
  it.each(ORDERED_PAIRS)('%s to %s', async (from, to) => {
    const id = await arranged(from);
    const failure = await adminMove(id, from, to);
    if (machineAllows(from, to)) {
      expect(failure).toBeUndefined();
      expect((await stored(id))?.status).toBe(to);
    } else {
      expect(failure).toEqual({ code: '23514', constraint: 'rider_identity_transition' });
      expect((await stored(id))?.status).toBe(from);
    }
  });

  it('states the allowed set as the table of section 27 does: 2 decisions, 6 availability moves, 3 suspensions, 1 lift and 4 offboardings', () => {
    expect(ORDERED_PAIRS).toHaveLength(42);
    expect(ORDERED_PAIRS.filter(([from, to]) => machineAllows(from, to))).toHaveLength(16);
    expect(STANDING_PAIRS).toHaveLength(14);
  });
});

describe('the grounds of a suspension, for every writer', () => {
  // Break caught: a rider suspended with no grounds, which no reviewer could then explain.
  it('refuses a suspension with no grounds', async () => {
    const id = await arranged('ACTIVE');
    expect(
      await adminRefusal(`update rider_identity set status = 'SUSPENDED' where id = $1`, [id]),
    ).toEqual({ code: '23514', constraint: 'rider_identity_suspension_has_grounds' });
    expect((await stored(id))?.status).toBe('ACTIVE');
  });

  // Break caught: a fifth ground arriving by interpretation.
  it('refuses a ground that is not one of the four', async () => {
    const id = await arranged('ACTIVE');
    expect(
      await adminRefusal(
        `update rider_identity set status = 'SUSPENDED', suspension_grounds = 'SLOW_DELIVERIES' where id = $1`,
        [id],
      ),
    ).toEqual({ code: '23514', constraint: 'rider_identity_grounds_closed' });
  });

  it.each([
    'SAFETY_VIOLATION',
    'POLICY_OR_CONDUCT_VIOLATION',
    'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
    'SECURITY_BREACH',
  ])('accepts the ground %s', async (ground) => {
    const id = await arranged('ACTIVE');
    expect(
      await adminRefusal(
        `update rider_identity set status = 'SUSPENDED', suspension_grounds = $2 where id = $1`,
        [id, ground],
      ),
    ).toBeUndefined();
    expect((await stored(id))?.suspension_grounds).toBe(ground);
  });

  // Break caught: grounds left on a rider that is not suspended, which would read as a suspension that is not in force.
  it('refuses grounds on a rider that is not suspended', async () => {
    const id = await arranged('ACTIVE');
    expect(
      await adminRefusal(
        `update rider_identity set suspension_grounds = 'SAFETY_VIOLATION' where id = $1`,
        [id],
      ),
    ).toEqual({ code: '23514', constraint: 'rider_identity_grounds_while_suspended' });
  });

  // Break caught: a lift or an offboarding that leaves the grounds of the suspension behind.
  it.each(['ACTIVE', 'OFFBOARDED'])(
    'refuses to leave suspension for %s with the grounds still on the record',
    async (to) => {
      const id = await arranged('SUSPENDED');
      expect(
        await adminRefusal(`update rider_identity set status = $2 where id = $1`, [id, to]),
      ).toEqual({ code: '23514', constraint: 'rider_identity_grounds_while_suspended' });
      expect((await stored(id))?.status).toBe('SUSPENDED');
    },
  );

  // Break caught: grounds rewritten while the suspension stands (the audit event of the suspension would then disagree with the record).
  it('refuses to change the grounds of a suspension in force', async () => {
    const id = await arranged('SUSPENDED');
    expect(
      await adminRefusal(
        `update rider_identity set suspension_grounds = 'SECURITY_BREACH' where id = $1`,
        [id],
      ),
    ).toEqual({ code: '23514', constraint: 'rider_identity_grounds_kept' });
    expect((await stored(id))?.suspension_grounds).toBe('SAFETY_VIOLATION');
  });
});

describe('the API’s login moves a status only under the key of the act that makes the move', () => {
  const KEYS = [...STANDING_KEYS, APPROVE_KEY] as const;
  const cases = KEYS.flatMap((key) => STANDING_PAIRS.map(([from, to]) => [key, from, to] as const));

  // Break caught: a key that makes a move that is not its own (the availability key suspending or offboarding, the suspension key lifting, the offboarding key making a rider available, the decision's key moving a
  // rider that is no longer pending), or a key that cannot make its own.
  it.each(cases)('under %s: %s to %s', async (key, from, to) => {
    const id = await arranged(from);
    const failure = await refusal(acting(key), moveUnder(key, id, to));
    if (keyMakes(key, from, to)) {
      expect(failure).toBeUndefined();
      expect(await stored(id)).toMatchObject({
        status: to,
        suspension_grounds: to === 'SUSPENDED' ? 'SAFETY_VIOLATION' : null,
      });
    } else {
      expect(failure?.code).toBe('42501');
      expect((await stored(id))?.status).toBe(from);
    }
  });

  // Break caught: a standing key that makes a move the machine itself refuses for everyone (the database answers with the machine, not with the key).
  it.each(STANDING_KEYS)('under %s a pair the machine refuses is refused', async (key) => {
    const id = await arranged('OFFBOARDED');
    expect((await refusal(acting(key), moveUnder(key, id, 'ACTIVE')))?.code).not.toBeUndefined();
    expect((await stored(id))?.status).toBe('OFFBOARDED');
    const suspended = await arranged('SUSPENDED');
    expect(
      (await refusal(acting(key), moveUnder(key, suspended, 'INACTIVE')))?.code,
    ).not.toBeUndefined();
    expect((await stored(suspended))?.status).toBe('SUSPENDED');
  });

  // Break caught: a standing key that writes anything of the rider but its status and grounds.
  it.each([
    ['full_name', `'Someone Else'`],
    ['phone', `'+233245550999'`],
    ['primary_hub_id', `'${HUB_B}'`],
    ['created_by', `'${randomUUID()}'`],
  ])('never writes the column %s', async (column, value) => {
    const id = await arranged('ACTIVE');
    const before = await stored(id);
    for (const key of STANDING_KEYS) {
      const failure = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`);
        await tx.execute(
          sql.raw(`update rider_identity set ${column} = ${value} where id = '${id}'`),
        );
      });
      expect(failure?.code, `${key} ${column}`).toBe('42501');
    }
    expect(await stored(id)).toEqual(before);
  });

  // Break caught: a standing key rewriting the decision of a rider (the approval is made once and kept), or writing the PIN or its lockout, which only the authentication capability does.
  it('never rewrites the decision or writes the PIN or its lockout', async () => {
    const id = await arranged('ACTIVE');
    for (const key of STANDING_KEYS) {
      const decision = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`);
        await tx.execute(
          sql`update rider_identity set approved_by = ${randomUUID()}::uuid where id = ${id}::uuid`,
        );
      });
      expect(decision, key).toEqual({ code: '23514', constraint: 'rider_identity_decision_kept' });
      const pin = await refusal(acting(key), async (tx: Tx) => {
        await tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`);
        await tx.execute(
          sql`update rider_identity set failed_attempt_count = 1 where id = ${id}::uuid`,
        );
      });
      expect(pin?.code, key).toBe('42501');
    }
  });

  // Break caught: the sign-in's own context (the authentication capability) moving a status, which would let the sign-in suspend or revive a rider.
  it('refuses the authentication capability a change of status', async () => {
    const id = await arranged('ACTIVE');
    const system: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: AUTHENTICATION_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'authentication',
      correlationId: 'rider-standing-write-path-test',
    };
    const failure = await refusal(system, async (tx: Tx) => {
      await tx.execute(sql`update rider_identity set status = 'INACTIVE' where id = ${id}::uuid`);
    });
    expect(failure?.code).toBe('42501');
    expect((await stored(id))?.status).toBe('ACTIVE');
  });
});

describe('the hub and the principal', () => {
  // Break caught: an officer of another hub moving a rider it cannot see (the row is no row to it: nothing is written, and nothing says the rider exists).
  it.each(STANDING_KEYS)('an officer of another hub changes nothing under %s', async (key) => {
    const [from, to] = pairOf(key);
    const id = await arranged(from, HUB_A);
    const failure = await refusal(acting(key, OWN_B), moveUnder(key, id, to));
    expect(failure).toBeUndefined();
    expect((await stored(id))?.status).toBe(from);
  });

  // Break caught: a scope of all hubs that does not reach a hub (or one that reaches the hub it should not), for a Platform Admin's grant.
  it.each(STANDING_KEYS)(
    'an officer of all hubs moves a rider of either hub under %s',
    async (key) => {
      const [from, to] = pairOf(key);
      for (const hub of [HUB_A, HUB_B]) {
        const id = await arranged(from, hub);
        expect(await refusal(acting(key, ALL), moveUnder(key, id, to))).toBeUndefined();
        expect((await stored(id))?.status).toBe(to);
      }
    },
  );

  // Break caught: a context that is not an officer under a standing key (a rider, a vendor, an officer under the roster's key or none, the decision's key) writing a status.
  it('changes nothing for a rider, a vendor, or an officer under another key', async () => {
    const id = await arranged('ACTIVE');
    const asRider: SecurityContext = {
      principalType: 'RIDER',
      principalId: id,
      surface: 'RIDER_ANDROID',
      riderId: id,
      authorizationKey: AVAILABILITY_KEY,
      hubScopeMode: 'SET',
      authorizedHubIds: [],
      correlationId: 'rider-standing-write-path-test',
    };
    const asVendor: SecurityContext = {
      principalType: 'VENDOR',
      principalId: randomUUID(),
      surface: 'VENDOR_PWA',
      vendorOrganizationId: randomUUID(),
      authorizationKey: AVAILABILITY_KEY,
      hubScopeMode: 'SET',
      authorizedHubIds: [],
      correlationId: 'rider-standing-write-path-test',
    };
    const update: Work = async (tx: Tx) => {
      await tx.execute(sql`update rider_identity set status = 'INACTIVE' where id = ${id}::uuid`);
    };
    for (const context of [
      asRider,
      asVendor,
      acting(ROSTER_KEY),
      acting(APPROVE_KEY),
      acting(null),
    ]) {
      const failure = await refusal(context, update);
      expect(failure === undefined || failure.code === '42501', context.principalType).toBe(true);
      expect((await stored(id))?.status, context.principalType).toBe('ACTIVE');
    }
  });
});

describe('the facts an act reads under the rider’s lock (melarc.rider_locked_facts)', () => {
  interface Facts {
    readonly rider_id: string;
    readonly status: string;
    readonly primary_hub_id: string;
  }
  const factsOf =
    (id: string, seen: { facts?: Facts[]; bound?: string }): Work =>
    async (tx: Tx) => {
      seen.facts = (await tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`))
        .rows as unknown as Facts[];
      seen.bound = (
        (await tx.execute(sql`select current_setting('melarc.locked_rider', true) as bound`))
          .rows[0] as { bound: string }
      ).bound;
    };

  // Break caught: a key that cannot lock the rider it acts on, or a lock that binds no rider (the arms of the session, the device and the grant read the binding).
  it.each(STANDING_KEYS)(
    'answers the rider and binds the transaction to it under %s',
    async (key) => {
      const id = await arranged('ACTIVE');
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect(await refusal(acting(key), factsOf(id, seen))).toBeUndefined();
      expect(seen.facts).toEqual([
        expect.objectContaining({ rider_id: id, status: 'ACTIVE', primary_hub_id: HUB_A }),
      ]);
      expect(seen.bound).toBe(id);
    },
  );

  // Break caught: a rider of another hub locked and bound, which would let an officer end the sessions of a rider it cannot see.
  it.each(STANDING_KEYS)(
    'answers nothing and binds nothing for a rider outside the scope under %s',
    async (key) => {
      const id = await arranged('ACTIVE', HUB_A);
      const seen: { facts?: Facts[]; bound?: string } = {};
      expect(await refusal(acting(key, OWN_B), factsOf(id, seen))).toBeUndefined();
      expect(seen.facts).toEqual([]);
      expect(seen.bound ?? '').toBe('');
    },
  );

  // Break caught: the function reachable under a key that has no business locking a rider (the decision's, the roster's, none).
  it.each([[APPROVE_KEY], [ROSTER_KEY], [null]])('is refused under %s', async (key) => {
    const id = await arranged('ACTIVE');
    const seen: { facts?: Facts[]; bound?: string } = {};
    expect((await refusal(acting(key), factsOf(id, seen)))?.code).toBe('42501');
  });
});
