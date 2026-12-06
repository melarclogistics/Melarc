import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUTHENTICATION_PRINCIPAL_ID } from '../../src/platform/auth/sessions/session-parameters.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { insertSessionRow, sessionRow } from './support/identities.js';
import { insertManifest, manifestRow, type ManifestState } from './support/manifests.js';
import { insertRider, insertRiderDevice, randomToken, riderRow } from './support/riders.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.14 (SLICE-009, Milestone B; migration 0162; state-machines.md section 27; data-scope-registry.md section 5.2), against a real PostgreSQL, as the API's login in a STAFF context under the key of the act: **what the acts end**, and the fact
 * they carry.
 *
 * - **The sessions of the rider** are seen and ended with the reason of the act's own key (`ADMIN_REVOKED` for an availability move, `SUSPENDED` for a suspension, `OFFBOARDED` for an offboarding), for the rider the act has locked and no other
 *   rider, no staff member, and with no other reason. The lift names none: it ends nothing and restores nothing.
 * - **The offboarding alone ends the device and the pending grants** of the rider it has locked, as `REVOKED` and `SUPERSEDED`, and in no other way.
 * - **The four keys read the rider's devices and the officers' names**, for a rider the scope shows, as the record they answer lists them.
 * - **Whether the rider holds a run in progress** is one boolean, for the officers who read and stand riders, for a rider their own read shows; a run that is not in progress, another rider's run and a rider outside the scope are all
 *   answered `false`, and the capability that reads the runs reaches none for any statement of the API's login.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';

const AVAILABILITY_KEY = 'staff.rider_availability.set';
const SUSPEND_KEY = 'staff.suspension.create';
const LIFT_KEY = 'staff.suspension.lift';
const OFFBOARD_KEY = 'staff.identity.offboard';
const STANDING_KEYS = [AVAILABILITY_KEY, SUSPEND_KEY, LIFT_KEY, OFFBOARD_KEY] as const;
/** The reason each key ends a session with: the lift has none. */
const REASON_OF: Readonly<Record<string, string | undefined>> = {
  [AVAILABILITY_KEY]: 'ADMIN_REVOKED',
  [SUSPEND_KEY]: 'SUSPENDED',
  [OFFBOARD_KEY]: 'OFFBOARDED',
};
const ENDING_KEYS = [AVAILABILITY_KEY, SUSPEND_KEY, OFFBOARD_KEY] as const;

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

function acting(key: string | null, scope: Scope = OWN_A): SecurityContext {
  return {
    principalType: 'STAFF',
    principalId: randomUUID(),
    surface: 'OPS_PORTAL',
    correlationId: 'rider-standing-arms-test',
    hubScopeMode: scope.mode,
    authorizedHubIds: scope.hubs ?? [],
    ...(key === null ? {} : { authorizationKey: key }),
  };
}

type Work = Parameters<BuiltService['service']['transactionWithContext']>[1];
type Tx = Parameters<Work>[0];

interface Outcome<T> {
  readonly code?: string;
  readonly value?: T;
}

/** What the work answered, or the code the server refused it with. */
async function outcome<T>(
  context: SecurityContext,
  work: (tx: Tx) => Promise<T>,
): Promise<Outcome<T>> {
  try {
    let value: T | undefined;
    await built.service.transactionWithContext(context, async (tx: Tx) => {
      value = await work(tx);
    });
    return value === undefined ? {} : { value };
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return { code: failure.code };
  }
}

const lock = (tx: Tx, id: string): Promise<unknown> =>
  tx.execute(sql`select * from melarc.rider_locked_facts(${id}::uuid)`);

/** A rider of the hub with a live session on its `ACTIVE` device, as the sign-in leaves one. */
async function riderWithSession(hub: string = HUB_A): Promise<{
  readonly rider: string;
  readonly device: string;
  readonly session: string;
}> {
  const rider = (await insertRider(admin, riderRow({ hubId: hub }))).id;
  const device = (await insertRiderDevice(admin, rider)).id;
  const session = (
    await insertSessionRow(
      admin,
      sessionRow({
        principalType: 'RIDER',
        principalId: rider,
        bundleId: BUNDLE_IDS.rider,
        policyRevision: 1,
        registeredDeviceId: device,
      }),
    )
  ).id;
  return { rider, device, session };
}

interface Ended {
  readonly terminated_at: Date | null;
  readonly termination_reason: string | null;
}
const sessionOf = async (id: string): Promise<Ended | undefined> =>
  (
    await admin.query<Ended>(
      `select terminated_at, termination_reason from session where id = $1`,
      [id],
    )
  ).rows[0];

/** The act's sequence for a session: the rider locked, then the live sessions of the rider ended with the reason given. */
const ending =
  (id: string, reason: string, options: { readonly locked?: boolean } = {}) =>
  async (tx: Tx): Promise<number> => {
    if (options.locked !== false) await lock(tx, id);
    return (
      await tx.execute(
        sql`update session set terminated_at = clock_timestamp(), termination_reason = ${reason}
             where principal_type = 'RIDER' and principal_id = ${id}::uuid and terminated_at is null
         returning id`,
      )
    ).rows.length;
  };

describe('the sessions of the rider whose standing changes', () => {
  // Break caught: a key that cannot end the sessions of the rider it acts on (the move out of `ACTIVE` would then leave a session standing), or one that ends them with a reason that is not its own.
  it.each(ENDING_KEYS)(
    'ends the rider’s sessions with the reason of the key under %s',
    async (key) => {
      const one = await riderWithSession();
      const reason = REASON_OF[key] ?? '';
      const done = await outcome(acting(key), ending(one.rider, reason));
      expect(done).toEqual({ value: 1 });
      expect(await sessionOf(one.session)).toMatchObject({ termination_reason: reason });
      expect((await sessionOf(one.session))?.terminated_at).not.toBeNull();
    },
  );

  // Break caught: a reason that is not the key's own accepted (an offboarding recorded as an availability move, a suspension as an offboarding): the record of why a session ended would then be wrong.
  it.each(
    ENDING_KEYS.flatMap((key) =>
      ['ADMIN_REVOKED', 'SUSPENDED', 'OFFBOARDED', 'SIGNED_OUT', 'AUTHORITY_CHANGED']
        .filter((reason) => reason !== REASON_OF[key])
        .map((reason) => [key, reason] as const),
    ),
  )('refuses to end a session under %s with the reason %s', async (key, reason) => {
    const one = await riderWithSession();
    const done = await outcome(acting(key), ending(one.rider, reason));
    expect(done.code).toBe('42501');
    expect((await sessionOf(one.session))?.terminated_at).toBeNull();
  });

  // Break caught: the lift ending, or even seeing, a session: it restores none and ends none.
  it('sees and ends nothing under the lift', async () => {
    const one = await riderWithSession();
    for (const reason of ['ADMIN_REVOKED', 'SUSPENDED', 'OFFBOARDED']) {
      expect(await outcome(acting(LIFT_KEY), ending(one.rider, reason))).toEqual({ value: 0 });
    }
    expect((await sessionOf(one.session))?.terminated_at).toBeNull();
  });

  // Break caught: a session reachable without a lock (the binding is the lock's: an act that never locked a rider ends nobody's session).
  it.each(ENDING_KEYS)('ends nothing when the rider was not locked, under %s', async (key) => {
    const one = await riderWithSession();
    const done = await outcome(
      acting(key),
      ending(one.rider, REASON_OF[key] ?? '', { locked: false }),
    );
    expect(done).toEqual({ value: 0 });
    expect((await sessionOf(one.session))?.terminated_at).toBeNull();
  });

  // Break caught: a lock on one rider that reaches another rider's session or a staff member's (the arm is bound to the rider the act has locked, and to riders).
  it.each(ENDING_KEYS)(
    'ends no one else’s session while a rider is locked, under %s',
    async (key) => {
      const mine = await riderWithSession();
      const other = await riderWithSession();
      const staffSession = (await insertSessionRow(admin, sessionRow())).id;
      const reason = REASON_OF[key] ?? '';
      const done = await outcome(acting(key), async (tx: Tx) => {
        await lock(tx, mine.rider);
        const others = await tx.execute(
          sql`update session set terminated_at = clock_timestamp(), termination_reason = ${reason}
             where id in (${other.session}::uuid, ${staffSession}::uuid) and terminated_at is null returning id`,
        );
        return others.rows.length;
      });
      expect(done).toEqual({ value: 0 });
      expect((await sessionOf(other.session))?.terminated_at).toBeNull();
      expect((await sessionOf(staffSession))?.terminated_at).toBeNull();
      expect((await sessionOf(mine.session))?.terminated_at).toBeNull();
    },
  );

  // Break caught: a lock on one rider that lets the act READ another rider's sessions or a staff member's (the read arm is bound to the locked rider as the ending arm is: a session carries a credential's hash and a device, which no act on
  // another rider may see), though it could not end them.
  it.each(ENDING_KEYS)(
    'sees no one else’s session while a rider is locked, and sees its own, under %s',
    async (key) => {
      const mine = await riderWithSession();
      const other = await riderWithSession();
      const staffSession = (await insertSessionRow(admin, sessionRow())).id;
      const seen = await outcome(acting(key), async (tx: Tx) => {
        await lock(tx, mine.rider);
        const ids = (
          await tx.execute(
            sql`select id::text as id from session where id in (${mine.session}::uuid, ${other.session}::uuid, ${staffSession}::uuid)`,
          )
        ).rows as unknown as { id: string }[];
        return ids.map((row) => row.id);
      });
      expect(seen).toEqual({ value: [mine.session] });
    },
  );

  // Break caught: an officer of another hub ending the sessions of a rider it cannot see (the lock binds nothing for a rider outside the scope).
  it.each(ENDING_KEYS)('ends nothing for a rider outside the scope, under %s', async (key) => {
    const one = await riderWithSession(HUB_A);
    const done = await outcome(acting(key, OWN_B), ending(one.rider, REASON_OF[key] ?? ''));
    expect(done).toEqual({ value: 0 });
    expect((await sessionOf(one.session))?.terminated_at).toBeNull();
  });

  // Break caught: the decision's key, the roster's or none ending a rider's session.
  it.each([['staff.identity.approve'], ['dispatch.read'], [null]])(
    'ends nothing under %s',
    async (key) => {
      const one = await riderWithSession();
      const done = await outcome(
        acting(key),
        async (tx: Tx) =>
          (
            await tx.execute(
              sql`update session set terminated_at = clock_timestamp(), termination_reason = 'ADMIN_REVOKED'
                 where principal_id = ${one.rider}::uuid and terminated_at is null returning id`,
            )
          ).rows.length,
      );
      expect(done.code === undefined ? done.value : 0).toBe(0);
      expect((await sessionOf(one.session))?.terminated_at).toBeNull();
    },
  );
});

describe('the device and the pending grants of an offboarded rider', () => {
  async function riderWithDeviceAndGrants(hub: string = HUB_A): Promise<{
    readonly rider: string;
    readonly device: string;
    readonly grants: readonly string[];
  }> {
    const rider = (await insertRider(admin, riderRow({ hubId: hub }))).id;
    const grants: string[] = [];
    const grant = async (purpose: string): Promise<void> => {
      const id = randomUUID();
      await admin.query(
        `insert into setup_grant (id, principal_type, principal_id, purpose, token_hash, issued_at, expires_at, state, issued_by, attestation_challenge_hash)
         values ($1, 'RIDER', $2, $3, $4, clock_timestamp(), clock_timestamp() + interval '1 hour', 'PENDING', $5, $6)`,
        [id, rider, purpose, randomToken().hash, randomUUID(), randomToken().hash],
      );
      grants.push(id);
    };
    // A first-registration grant is issued to a rider with no device, a re-registration grant to one that has held one: the order of the two arrangements is the guard's.
    await grant('RIDER_DEVICE_ENROLMENT');
    const device = (await insertRiderDevice(admin, rider)).id;
    await grant('RIDER_DEVICE_REREGISTRATION');
    return { rider, device, grants };
  }
  const stateOf = async (id: string): Promise<string | undefined> =>
    (await admin.query<{ state: string }>(`select state from setup_grant where id = $1`, [id]))
      .rows[0]?.state;
  const deviceStatus = async (id: string): Promise<string | undefined> =>
    (
      await admin.query<{ status: string }>(`select status from registered_device where id = $1`, [
        id,
      ])
    ).rows[0]?.status;

  const revoke = (id: string) => async (tx: Tx) => {
    await lock(tx, id);
    return (
      await tx.execute(
        sql`update registered_device set status = 'REVOKED', ended_at = clock_timestamp()
             where rider_identity_id = ${id}::uuid and principal_type = 'RIDER' and status = 'ACTIVE' returning id`,
      )
    ).rows.length;
  };
  const supersede = (id: string) => async (tx: Tx) => {
    await lock(tx, id);
    return (
      await tx.execute(
        sql`update setup_grant set state = 'SUPERSEDED'
             where principal_type = 'RIDER' and principal_id = ${id}::uuid and state = 'PENDING' returning id`,
      )
    ).rows.length;
  };

  // Break caught: an offboarding that leaves the handset bound, or the enrolment code a pending grant stands for usable.
  it('ends the ACTIVE device as REVOKED and both pending grants as SUPERSEDED, under the offboarding key', async () => {
    const one = await riderWithDeviceAndGrants();
    expect(await outcome(acting(OFFBOARD_KEY), revoke(one.rider))).toEqual({ value: 1 });
    expect(await outcome(acting(OFFBOARD_KEY), supersede(one.rider))).toEqual({ value: 2 });
    expect(await deviceStatus(one.device)).toBe('REVOKED');
    for (const id of one.grants) expect(await stateOf(id)).toBe('SUPERSEDED');
  });

  // Break caught: any other key ending a device or a grant (a suspension keeps the binding, an availability move keeps it, the lift has nothing to end).
  it.each([
    [AVAILABILITY_KEY],
    [SUSPEND_KEY],
    [LIFT_KEY],
    ['staff.identity.approve'],
    ['staff.device.register'],
  ])('ends no device and no grant under %s', async (key) => {
    const one = await riderWithDeviceAndGrants();
    const revoked = await outcome(acting(key), async (tx: Tx) => {
      const rows = await tx.execute(
        sql`update registered_device set status = 'REVOKED', ended_at = clock_timestamp()
               where rider_identity_id = ${one.rider}::uuid and status = 'ACTIVE' returning id`,
      );
      return rows.rows.length;
    });
    expect(revoked.code === undefined ? revoked.value : 0).toBe(0);
    const superseded = await outcome(acting(key), async (tx: Tx) => {
      const rows = await tx.execute(
        sql`update setup_grant set state = 'SUPERSEDED'
               where principal_id = ${one.rider}::uuid and state = 'PENDING' returning id`,
      );
      return rows.rows.length;
    });
    expect(superseded.code === undefined ? superseded.value : 0).toBe(0);
    expect(await deviceStatus(one.device)).toBe('ACTIVE');
    for (const id of one.grants) expect(await stateOf(id)).toBe('PENDING');
  });

  // Break caught: the offboarding of one rider ending another rider's device or grants (the arms are bound to the rider the act has locked).
  it('touches no other rider’s device or grants while one rider is locked', async () => {
    const mine = await riderWithDeviceAndGrants();
    const other = await riderWithDeviceAndGrants();
    const done = await outcome(acting(OFFBOARD_KEY), async (tx: Tx) => {
      await lock(tx, mine.rider);
      const devices = await tx.execute(
        sql`update registered_device set status = 'REVOKED', ended_at = clock_timestamp()
             where rider_identity_id = ${other.rider}::uuid and status = 'ACTIVE' returning id`,
      );
      const grants = await tx.execute(
        sql`update setup_grant set state = 'SUPERSEDED'
             where principal_id = ${other.rider}::uuid and state = 'PENDING' returning id`,
      );
      return devices.rows.length + grants.rows.length;
    });
    expect(done).toEqual({ value: 0 });
    expect(await deviceStatus(other.device)).toBe('ACTIVE');
    for (const id of other.grants) expect(await stateOf(id)).toBe('PENDING');
  });

  // Break caught: a way other than REVOKED to end a device, or other than SUPERSEDED to end a grant (consumed is the rider's own enrolment, replaced is a replacement's).
  it('ends a device only as REVOKED and a grant only as SUPERSEDED', async () => {
    const one = await riderWithDeviceAndGrants();
    const replaced = await outcome(acting(OFFBOARD_KEY), async (tx: Tx) => {
      await lock(tx, one.rider);
      await tx.execute(
        sql`update registered_device set status = 'REPLACED', ended_at = clock_timestamp() where rider_identity_id = ${one.rider}::uuid and status = 'ACTIVE'`,
      );
    });
    expect(replaced.code).toBe('42501');
    const expired = await outcome(acting(OFFBOARD_KEY), async (tx: Tx) => {
      await lock(tx, one.rider);
      await tx.execute(
        sql`update setup_grant set state = 'EXPIRED' where principal_id = ${one.rider}::uuid and state = 'PENDING'`,
      );
    });
    expect(expired.code).toBeDefined();
    expect(await deviceStatus(one.device)).toBe('ACTIVE');
    for (const id of one.grants) expect(await stateOf(id)).toBe('PENDING');
  });

  // Break caught: an officer of another hub ending the device or the grants of a rider it cannot see.
  it('ends nothing for a rider outside the scope', async () => {
    const one = await riderWithDeviceAndGrants(HUB_A);
    const revoked = await outcome(acting(OFFBOARD_KEY, OWN_B), revoke(one.rider));
    const superseded = await outcome(acting(OFFBOARD_KEY, OWN_B), supersede(one.rider));
    expect([revoked, superseded]).toEqual([{ value: 0 }, { value: 0 }]);
    expect(await deviceStatus(one.device)).toBe('ACTIVE');
  });
});

describe('the record an act answers', () => {
  // Break caught: a key that cannot read the devices the rider has held, so that the answer (and the version it compares) would list none.
  it.each(STANDING_KEYS)('lists the rider’s devices under %s', async (key) => {
    const one = await riderWithSession();
    const seen = await outcome(acting(key), async (tx: Tx) =>
      (
        await tx.execute(
          sql`select id from registered_device where rider_identity_id = ${one.rider}::uuid and principal_type = 'RIDER'`,
        )
      ).rows.map((row) => (row as { id: string }).id),
    );
    expect(seen).toEqual({ value: [one.device] });
  });

  // Break caught: the devices of a rider outside the scope listed.
  it.each(STANDING_KEYS)('lists no device of a rider outside the scope under %s', async (key) => {
    const one = await riderWithSession(HUB_A);
    const seen = await outcome(
      acting(key, OWN_B),
      async (tx: Tx) =>
        (
          await tx.execute(
            sql`select id from registered_device where rider_identity_id = ${one.rider}::uuid and principal_type = 'RIDER'`,
          )
        ).rows.length,
    );
    expect(seen).toEqual({ value: 0 });
  });

  // Break caught: the names function closed to the keys that answer the record, or open to any other.
  it.each([...STANDING_KEYS, 'dispatch.read', 'staff.identity.approve', 'staff.identity.create'])(
    'answers the names under %s',
    async (key) => {
      const one = await riderWithSession();
      const done = await outcome(
        acting(key),
        async (tx: Tx) =>
          (
            await tx.execute(
              sql`select staff_id, display_name from melarc.rider_application_names(${`{${one.rider}}`}::uuid[])`,
            )
          ).rows.length,
      );
      expect(done.code).toBeUndefined();
    },
  );

  it.each([['pickup.read'], ['staff.device.register'], [null]])(
    'refuses the names under %s',
    async (key) => {
      const one = await riderWithSession();
      const done = await outcome(
        acting(key),
        async (tx: Tx) =>
          (
            await tx.execute(
              sql`select staff_id from melarc.rider_application_names(${`{${one.rider}}`}::uuid[])`,
            )
          ).rows.length,
      );
      expect(done.code).toBe('42501');
    },
  );
});

describe('whether a rider holds a run in progress (melarc.rider_holds_run)', () => {
  const holds = (id: string) => async (tx: Tx) =>
    (
      (await tx.execute(sql`select melarc.rider_holds_run(${id}::uuid) as holds`)).rows[0] as {
        holds: boolean;
      }
    ).holds;

  async function riderWithRun(state: ManifestState, hub: string = HUB_A): Promise<string> {
    const rider = (await insertRider(admin, riderRow({ hubId: hub }))).id;
    await insertManifest(admin, manifestRow(hub, { state, assignedRiderId: rider }));
    return rider;
  }

  // Break caught: a run in progress that is not seen, whichever key asks (the roster's read, the checker's answer and each of the four acts carry the fact).
  it.each(['dispatch.read', 'staff.identity.approve', ...STANDING_KEYS])(
    'is true for a rider with a run in progress, under %s',
    async (key) => {
      const rider = await riderWithRun('IN_PROGRESS');
      expect(await outcome(acting(key), holds(rider))).toEqual({ value: true });
    },
  );

  // Break caught: a run that has not started, or has ended, counted as goods in hand.
  it.each(['DRAFT', 'DISPATCHED', 'COMPLETED', 'CANCELLED'] as const)(
    'is false for a rider whose only run is %s',
    async (state) => {
      const rider = await riderWithRun(state);
      expect(await outcome(acting('dispatch.read'), holds(rider))).toEqual({ value: false });
    },
  );

  // Break caught: another rider's run answered for this rider.
  it('is false for a rider with no run, while another rider’s run is in progress', async () => {
    await riderWithRun('IN_PROGRESS');
    const idle = (await insertRider(admin, riderRow())).id;
    expect(await outcome(acting('dispatch.read'), holds(idle))).toEqual({ value: false });
  });

  // Break caught: a rider outside the caller's scope answered truthfully (nothing may say a rider of another hub exists, or that it holds a run).
  it('is false for a rider outside the scope, whatever it holds', async () => {
    const rider = await riderWithRun('IN_PROGRESS', HUB_A);
    expect(await outcome(acting('dispatch.read', OWN_B), holds(rider))).toEqual({ value: false });
  });

  // Break caught: the maker's key refused (the answer of `createRiderIdentity` carries the record and so the fact), or made to show a rider it cannot read: it reads only the one pending rider it made, which holds no run.
  it('is answered under the maker’s key, and is false for every rider it cannot read', async () => {
    const rider = await riderWithRun('IN_PROGRESS');
    expect(await outcome(acting('staff.identity.create'), holds(rider))).toEqual({ value: false });
  });

  // Break caught: the function reachable under keys that have no business asking, or by a context that is not an officer.
  it.each([['pickup.read'], ['staff.device.register'], [null]])(
    'is refused under %s',
    async (key) => {
      const rider = await riderWithRun('IN_PROGRESS');
      expect((await outcome(acting(key), holds(rider))).code).toBe('42501');
    },
  );

  it('is refused to a rider, a vendor and the system', async () => {
    const rider = await riderWithRun('IN_PROGRESS');
    const contexts: SecurityContext[] = [
      {
        principalType: 'RIDER',
        principalId: rider,
        surface: 'RIDER_ANDROID',
        riderId: rider,
        authorizationKey: 'dispatch.read',
        hubScopeMode: 'SET',
        authorizedHubIds: [],
        correlationId: 'rider-standing-arms-test',
      },
      {
        principalType: 'VENDOR',
        principalId: randomUUID(),
        surface: 'VENDOR_PWA',
        vendorOrganizationId: randomUUID(),
        authorizationKey: 'dispatch.read',
        hubScopeMode: 'SET',
        authorizedHubIds: [],
        correlationId: 'rider-standing-arms-test',
      },
      {
        principalType: 'SYSTEM',
        principalId: AUTHENTICATION_PRINCIPAL_ID,
        surface: 'SYSTEM',
        taskCapability: 'authentication',
        correlationId: 'rider-standing-arms-test',
      },
    ];
    for (const context of contexts) {
      expect((await outcome(context, holds(rider))).code, context.principalType).toBe('42501');
    }
  });

  /**
   * **Who holds a run is who holds its custody** (`melarc.run_custody_holder`: the assigned rider until a handover of it is completed, then the receiver of the latest completed one; the run's `assigned_rider_id` is never rewritten to effect
   * a transfer). A run in progress, assigned to the first rider, and a handover of it in the state given, to a second rider or to the hub.
   */
  async function handedOver(
    state: 'PENDING' | 'COMPLETED' | 'FAILED',
    to: 'RIDER' | 'HUB',
  ): Promise<{ readonly holder: string; readonly receiver: string }> {
    const holder = (await insertRider(admin, riderRow())).id;
    const receiver = (await insertRider(admin, riderRow())).id;
    const manifest = await insertManifest(
      admin,
      manifestRow(HUB_A, { state: 'IN_PROGRESS', assignedRiderId: holder }),
    );
    // A resolved handover is arranged as the administrator past the machine that makes one (the trigger bypassed for this transaction alone, as the tests of the intake rules do).
    await admin.query('begin');
    try {
      await admin.query('set local session_replication_role = replica');
      await admin.query(
        `insert into run_custody_handover (id, manifest_id, responsible_hub_id, from_rider_id, to_rider_id, to_hub_id, initiation_note, initiated_by,
                                           state, parcel_count_taken, accepted_by, failed_by, failure_note, resolved_at)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, 'Fixture handover', gen_random_uuid(), $6,
                 $7, $8, $9, $10, $11)`,
        [
          manifest.id,
          HUB_A,
          holder,
          to === 'RIDER' ? receiver : null,
          to === 'HUB' ? HUB_A : null,
          state,
          state === 'COMPLETED' ? 3 : null,
          state === 'COMPLETED' ? randomUUID() : null,
          state === 'FAILED' ? randomUUID() : null,
          state === 'FAILED' ? 'The receiver did not arrive' : null,
          state === 'PENDING' ? null : new Date(),
        ],
      );
      await admin.query('commit');
    } catch (error) {
      await admin.query('rollback');
      throw error;
    }
    return { holder, receiver };
  }
  const holdsNow = async (rider: string): Promise<unknown> =>
    (await outcome(acting('dispatch.read'), holds(rider))).value;

  // Break caught: a rider told it holds a run it has handed on (its `assigned_rider_id` is never rewritten, so a definition by assignment would say so for ever), or a receiver told it holds nothing.
  it('is the receiver’s and no longer the first rider’s once a handover of the run is completed', async () => {
    const { holder, receiver } = await handedOver('COMPLETED', 'RIDER');
    expect(await holdsNow(holder)).toBe(false);
    expect(await holdsNow(receiver)).toBe(true);
  });

  // Break caught: a handover that is only opened, or that failed, moving custody (opening moves nothing and a failed handover leaves custody where it was).
  it.each(['PENDING', 'FAILED'] as const)(
    'moves nothing while a handover is %s: the first rider still holds the run',
    async (state) => {
      const { holder, receiver } = await handedOver(state, 'RIDER');
      expect(await holdsNow(holder)).toBe(true);
      expect(await holdsNow(receiver)).toBe(false);
    },
  );

  // Break caught: a rider told it holds a run the hub holds (a completed handover to the hub has no receiving rider).
  it('is nobody’s while the hub holds the run', async () => {
    const { holder, receiver } = await handedOver('COMPLETED', 'HUB');
    expect(await holdsNow(holder)).toBe(false);
    expect(await holdsNow(receiver)).toBe(false);
  });

  // Break caught: a policy that admits the label alone, which would let any code of the API's login read every run in progress by asserting it.
  it('reaches no run for a statement of the API’s login under the capability, which has no business reading them', async () => {
    await riderWithRun('IN_PROGRESS');
    const system: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: AUTHENTICATION_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'rider_standing_check',
      correlationId: 'rider-standing-arms-test',
    };
    const seen = await outcome(
      system,
      async (tx: Tx) =>
        (await tx.execute(sql`select count(*)::int as n from pickup_manifest`)).rows[0] as {
          n: number;
        },
    );
    expect(seen).toEqual({ value: { n: 0 } });
  });
});
