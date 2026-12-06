import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUTHENTICATION_PRINCIPAL_ID } from '../../src/platform/auth/sessions/session-parameters.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { RESERVED_SYSTEM_ACTOR_ID } from '../../src/staff/reserved-system-actor.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { insertStaff, staffRow } from './support/identities.js';
import { insertManifest, manifestRow } from './support/manifests.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.5 (SLICE-009, Milestone A; migrations 0157 to 0159; state-machines.md section 27; domain-model.md section 6.8), against a real PostgreSQL, as the API's login
 * (`melarc_api_runtime`) in a STAFF context whose authorization key is the key of the operation, and as the cluster administrator where a rule is held for every writer.
 * The claims:
 *
 * - **The creation** writes a rider that is `PENDING_APPROVAL`, made by the caller, undecided, with no PIN, in a hub of the caller's grant, under `staff.identity.create` and
 *   no other key; the creator reads back the one row it made while it is pending and no other rider.
 * - **The decision** writes the decision columns of a pending rider of the caller's hubs and nothing else, under `staff.identity.approve`, to `ACTIVE` or `REJECTED` only,
 *   the decider being the caller; a rejection carries its reason code and an approval none.
 * - **The machine** of the onboarding rows is held for every writer: a pending rider is decided once, `REJECTED` is terminal and nothing moves into `PENDING_APPROVAL`.
 * - **The checker** is not the maker unless the maker's bundle holds the approval at tier P (a Platform Admin) or the maker is the reserved system actor, for every writer.
 * - **The phone** is held by one rider that is not `REJECTED`, so a rejection releases it.
 * - **The names** on an application are read by one function, for the keys that show the application, and never a phone number.
 */
const HUB_A = HUBS[0]?.id ?? '';
const HUB_B = 'b0b0b0b0-0000-4000-8000-00000000000b';
const CREATE = 'staff.identity.create';
const APPROVE = 'staff.identity.approve';
const ROSTER = 'dispatch.read';
const CHECKER_CONSTRAINT = 'rider_identity_checker_is_not_maker';
const REJECTION_REASON = 'RIDER_DETAILS_INCORRECT';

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
    correlationId: 'rider-write-path-test',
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
  readonly detail: string | undefined;
  readonly hint: string | undefined;
}

/** What the server refused the work with, or `undefined` when it did not refuse. */
async function refusal(context: SecurityContext, work: Work): Promise<Refusal | undefined> {
  try {
    await built.service.transactionWithContext(context, work);
    return undefined;
  } catch (error) {
    const failure = serverErrorIn(error);
    if (failure?.code === undefined) throw error;
    return {
      code: failure.code,
      constraint: failure.constraint,
      detail: failure.detail,
      hint: failure.hint,
    };
  }
}
const codeOf = async (context: SecurityContext, work: Work): Promise<string | undefined> =>
  (await refusal(context, work))?.code;

/** A number no fixture holds: the reserved +999 range belongs to the fixtures. */
const phone = (): string => `+23355${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

interface Draft {
  readonly id: string;
  readonly phone: string;
  readonly hub: string;
  readonly maker: string;
}

function draft(maker: string, overrides: Partial<Draft> = {}): Draft {
  const id = overrides.id ?? randomUUID();
  return { id, phone: phone(), hub: HUB_A, maker, ...overrides };
}

/** What the creation sends: the profile, the status and the maker, and nothing of the PIN, the decision or the version. */
const creation =
  (
    d: Draft,
    options: {
      readonly status?: string;
      readonly createdBy?: string;
      readonly extra?: string;
    } = {},
  ): Work =>
  async (tx: Tx) => {
    await tx.execute(
      sql`insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by)
          values (${d.id}::uuid, ${d.phone}, 'Kofi Boateng', ${options.status ?? 'PENDING_APPROVAL'}, ${d.hub}::uuid,
                  ${options.createdBy ?? d.maker}::uuid)`,
    );
  };

/** A pending rider arranged as the administrator, made by `maker`. */
async function pending(maker: string, hub: string = HUB_A): Promise<Draft> {
  const d = draft(maker, { hub });
  await admin.query(
    `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by)
     values ($1, $2, 'Kofi Boateng', 'PENDING_APPROVAL', $3, $4)`,
    [d.id, d.phone, d.hub, d.maker],
  );
  return d;
}

/** What the decision sends, under the lock of the row the approver reads. */
const decision =
  (id: string, by: string, status: string, reason: string | null): Work =>
  async (tx: Tx) => {
    await tx.execute(sql`select id from rider_identity where id = ${id}::uuid for no key update`);
    await tx.execute(
      sql`update rider_identity set status = ${status}, approved_by = ${by}::uuid, decided_at = now(), decision_reason_code = ${reason}
          where id = ${id}::uuid`,
    );
  };

interface Stored {
  readonly status: string;
  readonly created_by: string;
  readonly approved_by: string | null;
  readonly decided_at: Date | null;
  readonly decision_reason_code: string | null;
  readonly pin_hash: string | null;
  readonly credential_generation: string;
  readonly phone: string;
  readonly full_name: string;
  readonly primary_hub_id: string;
}
const stored = async (id: string): Promise<Stored | undefined> =>
  (
    await admin.query<Stored>(
      `select status, created_by, approved_by, decided_at, decision_reason_code, pin_hash, credential_generation, phone, full_name, primary_hub_id
         from rider_identity where id = $1`,
      [id],
    )
  ).rows[0];

describe('the creation (staff.identity.create)', () => {
  it('writes a pending rider made by the caller, undecided, with no PIN, in a hub of the grant', async () => {
    const maker = randomUUID();
    const d = draft(maker);
    expect(await refusal(acting(CREATE, OWN_A, maker), creation(d))).toBeUndefined();
    expect(await stored(d.id)).toMatchObject({
      status: 'PENDING_APPROVAL',
      created_by: maker,
      approved_by: null,
      decided_at: null,
      decision_reason_code: null,
      pin_hash: null,
      credential_generation: '0',
      phone: d.phone,
      full_name: 'Kofi Boateng',
      primary_hub_id: HUB_A,
    });
  });

  // Break caught: the key of the decision, a read key, the device keys or none being able to make a rider.
  it.each([[APPROVE], [ROSTER], ['staff.device.register'], ['staff.device.reregister'], [null]])(
    'is refused under the key %s, and writes nothing',
    async (key) => {
      const maker = randomUUID();
      const d = draft(maker);
      expect(await codeOf(acting(key, OWN_A, maker), creation(d))).toBe('42501');
      expect(await stored(d.id)).toBeUndefined();
    },
  );

  // Break caught: a rider placed in a hub the officer's grant does not reach; the all-hub grant of a Platform Admin narrowed to nothing.
  it('places a rider only in a hub of the grant: another hub is refused, and the all-hub grant reaches every hub', async () => {
    const maker = randomUUID();
    const elsewhere = draft(maker, { hub: HUB_B });
    expect(await codeOf(acting(CREATE, OWN_A, maker), creation(elsewhere))).toBe('42501');
    expect(await stored(elsewhere.id)).toBeUndefined();
    const own = draft(maker, { hub: HUB_B });
    expect(await refusal(acting(CREATE, OWN_B, maker), creation(own))).toBeUndefined();
    const everywhere = draft(maker, { hub: HUB_B });
    expect(await refusal(acting(CREATE, ALL, maker), creation(everywhere))).toBeUndefined();
  });

  // Break caught: 30.8's independent approval bypassed by a rider created `ACTIVE`; a creator that is not the caller; a decision or a PIN written at creation.
  it.each([
    ['ACTIVE status', { status: 'ACTIVE' }],
    ['REJECTED status', { status: 'REJECTED' }],
    ['another maker', { createdBy: randomUUID() }],
  ])('refuses %s at creation', async (_name, options) => {
    const maker = randomUUID();
    const d = draft(maker);
    expect(await codeOf(acting(CREATE, OWN_A, maker), creation(d, options))).not.toBeUndefined();
    expect(await stored(d.id)).toBeUndefined();
  });

  it('refuses a decision, a checker or a PIN written with the creation', async () => {
    const maker = randomUUID();
    for (const columns of [
      `approved_by = '${randomUUID()}'`,
      `decided_at = now()`,
      `decision_reason_code = '${REJECTION_REASON}'`,
    ]) {
      const d = draft(maker);
      const work: Work = async (tx: Tx) => {
        await tx.execute(
          sql`insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at, decision_reason_code)
              values (${d.id}::uuid, ${d.phone}, 'Kofi Boateng', 'PENDING_APPROVAL', ${HUB_A}::uuid, ${maker}::uuid,
                      ${columns.startsWith('approved_by') ? randomUUID() : null}::uuid,
                      ${columns.startsWith('decided_at') ? new Date() : null}::timestamptz,
                      ${columns.startsWith('decision_reason_code') ? REJECTION_REASON : null})`,
        );
      };
      expect(await codeOf(acting(CREATE, OWN_A, maker), work)).not.toBeUndefined();
      expect(await stored(d.id)).toBeUndefined();
    }
    const d = draft(maker);
    const withPin: Work = async (tx: Tx) => {
      await tx.execute(
        sql`insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, pin_hash, pin_established_at, credential_generation)
            values (${d.id}::uuid, ${d.phone}, 'Kofi Boateng', 'PENDING_APPROVAL', ${HUB_A}::uuid, ${maker}::uuid, 'x', now(), 1)`,
      );
    };
    expect(await codeOf(acting(CREATE, OWN_A, maker), withPin)).toBe('42501');
    expect(await stored(d.id)).toBeUndefined();
  });

  // Break caught: a staff-made rider in the range the fixtures use, which a real person cannot hold and the seed alone writes.
  it('refuses a number of the range the fixtures use', async () => {
    const maker = randomUUID();
    const d = draft(maker, { phone: '+99900000123' });
    expect(await codeOf(acting(CREATE, OWN_A, maker), creation(d))).toBe('42501');
    expect(await stored(d.id)).toBeUndefined();
  });

  // Break caught: the creator's read widened to the roster: it reads the one row it made while it is pending, and no other rider.
  it('reads back the one row it made while it is pending, and no other rider', async () => {
    const maker = randomUUID();
    const mine = await pending(maker);
    const theirs = await pending(randomUUID());
    const active = (
      await admin.query<{ id: string }>(
        `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at)
         values ($1, $2, 'Ama Owusu', 'ACTIVE', $3, $4, $5, now()) returning id`,
        [randomUUID(), phone(), HUB_A, RESERVED_SYSTEM_ACTOR_ID, RESERVED_SYSTEM_ACTOR_ID],
      )
    ).rows[0]?.id;
    let seen: readonly string[] = [];
    await built.service.transactionWithContext(acting(CREATE, OWN_A, maker), async (tx: Tx) => {
      const rows = await tx.execute(sql`select id from rider_identity`);
      seen = (rows.rows as { id: string }[]).map((row) => row.id);
    });
    expect(seen).toEqual([mine.id]);
    expect(seen).not.toContain(theirs.id);
    expect(seen).not.toContain(active);
  });
});

describe('the decision (staff.identity.approve)', () => {
  it('approves a pending rider of the grant: ACTIVE, the caller as checker, and the profile and the PIN as they were', async () => {
    const maker = randomUUID();
    const checker = randomUUID();
    const d = await pending(maker);
    expect(
      await refusal(acting(APPROVE, OWN_A, checker), decision(d.id, checker, 'ACTIVE', null)),
    ).toBeUndefined();
    const row = await stored(d.id);
    expect(row).toMatchObject({
      status: 'ACTIVE',
      created_by: maker,
      approved_by: checker,
      decision_reason_code: null,
      pin_hash: null,
      credential_generation: '0',
      phone: d.phone,
      full_name: 'Kofi Boateng',
      primary_hub_id: HUB_A,
    });
    expect(row?.decided_at).toBeInstanceOf(Date);
  });

  it('rejects a pending rider of the grant with its reason code, REJECTED, the caller as checker', async () => {
    const maker = randomUUID();
    const checker = randomUUID();
    const d = await pending(maker);
    expect(
      await refusal(
        acting(APPROVE, OWN_A, checker),
        decision(d.id, checker, 'REJECTED', REJECTION_REASON),
      ),
    ).toBeUndefined();
    expect(await stored(d.id)).toMatchObject({
      status: 'REJECTED',
      approved_by: checker,
      decision_reason_code: REJECTION_REASON,
    });
  });

  // Break caught: the key of the creation, a read key, the device keys or none deciding a rider. A policy that does not admit the row hides it, so the statement is refused or changes no row; either way nothing changes.
  it.each([[CREATE], [ROSTER], ['staff.device.revoke'], ['staff.device.register'], [null]])(
    'changes nothing under the key %s',
    async (key) => {
      const checker = randomUUID();
      const d = await pending(randomUUID());
      await refusal(acting(key, OWN_A, checker), decision(d.id, checker, 'ACTIVE', null));
      expect(await stored(d.id)).toMatchObject({
        status: 'PENDING_APPROVAL',
        approved_by: null,
        decided_at: null,
      });
    },
  );

  // Break caught: an approver reaching a rider of a hub the grant does not reach; the all-hub grant narrowed.
  it('decides only a rider of the hubs of the grant, and the all-hub grant reaches every hub', async () => {
    const checker = randomUUID();
    const other = await pending(randomUUID(), HUB_B);
    // A rider outside the grant is not found by the approver's own read, so the lock reads no row and the update changes none.
    await built.service.transactionWithContext(acting(APPROVE, OWN_A, checker), async (tx: Tx) => {
      const found = await tx.execute(
        sql`select id from rider_identity where id = ${other.id}::uuid for no key update`,
      );
      expect(found.rows).toHaveLength(0);
      const changed = await tx.execute(
        sql`update rider_identity set status = 'ACTIVE', approved_by = ${checker}::uuid, decided_at = now() where id = ${other.id}::uuid`,
      );
      expect(changed.rowCount).toBe(0);
    });
    expect((await stored(other.id))?.status).toBe('PENDING_APPROVAL');
    expect(
      await refusal(acting(APPROVE, ALL, checker), decision(other.id, checker, 'ACTIVE', null)),
    ).toBeUndefined();
  });

  // Break caught: a decision made in another name; a status the machine does not decide to; a reason on an approval; a rejection without one.
  it.each([
    ['another officer as the checker', 'ACTIVE', null, true],
    ['SUSPENDED', 'SUSPENDED', null, false],
    ['INACTIVE', 'INACTIVE', null, false],
    ['PENDING_APPROVAL again', 'PENDING_APPROVAL', null, false],
    ['an approval that carries a reason', 'ACTIVE', REJECTION_REASON, false],
    ['a rejection with no reason', 'REJECTED', null, false],
  ])('refuses %s', async (_name, status, reason, otherChecker) => {
    const checker = randomUUID();
    const d = await pending(randomUUID());
    const by = otherChecker ? randomUUID() : checker;
    expect(
      await codeOf(acting(APPROVE, OWN_A, checker), decision(d.id, by, status, reason)),
    ).not.toBeUndefined();
    expect((await stored(d.id))?.status).toBe('PENDING_APPROVAL');
  });

  // Break caught: a column grant wide enough for the approver to rewrite what it approves: the profile, the PIN and the maker are not the decision's.
  it.each([
    ['the phone', `phone = '+23350000000'`],
    ['the name', `full_name = 'Someone Else'`],
    ['the hub', `primary_hub_id = '${HUB_B}'`],
    ['the maker', `created_by = '${randomUUID()}'`],
    ['the PIN', `pin_hash = 'x'`],
  ])('does not let the decision write %s', async (_name, assignment) => {
    const checker = randomUUID();
    const d = await pending(randomUUID());
    const work: Work = async (tx: Tx) => {
      await tx.execute(
        sql.raw(`update rider_identity set ${assignment} where id = '${d.id}'::uuid`),
      );
    };
    expect(await codeOf(acting(APPROVE, OWN_A, checker), work)).toBe('42501');
    expect(await stored(d.id)).toMatchObject({
      phone: d.phone,
      full_name: 'Kofi Boateng',
      primary_hub_id: HUB_A,
      created_by: d.maker,
    });
  });

  it('decides a rider once: an ACTIVE or REJECTED rider is not decided again, by the approval key or any other writer of the API', async () => {
    const checker = randomUUID();
    const approved = await pending(randomUUID());
    expect(
      await refusal(
        acting(APPROVE, OWN_A, checker),
        decision(approved.id, checker, 'ACTIVE', null),
      ),
    ).toBeUndefined();
    expect(
      await codeOf(
        acting(APPROVE, OWN_A, checker),
        decision(approved.id, checker, 'REJECTED', REJECTION_REASON),
      ),
    ).toBe('23514');
    const rejected = await pending(randomUUID());
    expect(
      await refusal(
        acting(APPROVE, OWN_A, checker),
        decision(rejected.id, checker, 'REJECTED', REJECTION_REASON),
      ),
    ).toBeUndefined();
    expect(
      await codeOf(acting(APPROVE, OWN_A, checker), decision(rejected.id, checker, 'ACTIVE', null)),
    ).toBe('23514');
    expect((await stored(approved.id))?.status).toBe('ACTIVE');
    expect((await stored(rejected.id))?.status).toBe('REJECTED');
  });

  // Break caught: the status or the decision written under the authentication capability or the device keys, which hold the PIN's columns and the lock.
  it('writes the status only in the decision of a pending rider: not under the authentication capability and not by the device keys', async () => {
    const active =
      (
        await admin.query<{ id: string }>(
          `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at)
         values ($1, $2, 'Ama Owusu', 'ACTIVE', $3, $4, $5, now()) returning id`,
          [randomUUID(), phone(), HUB_A, RESERVED_SYSTEM_ACTOR_ID, RESERVED_SYSTEM_ACTOR_ID],
        )
      ).rows[0]?.id ?? '';
    const system: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: AUTHENTICATION_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'authentication',
      correlationId: 'rider-write-path-test',
    };
    const suspend: Work = async (tx: Tx) => {
      await tx.execute(
        sql`update rider_identity set status = 'SUSPENDED', suspension_grounds = 'SAFETY_VIOLATION' where id = ${active}::uuid`,
      );
    };
    expect(await codeOf(system, suspend)).toBe('42501');
    expect(await codeOf(acting('staff.device.revoke', OWN_A), suspend)).not.toBeUndefined();
    expect((await stored(active))?.status).toBe('ACTIVE');
  });
});

describe('the machine of the onboarding rows, for every writer (state-machines.md section 27)', () => {
  const decide = async (
    id: string,
    status: string,
    by: string,
    reason: string | null,
  ): Promise<unknown> =>
    admin.query(
      `update rider_identity set status = $2, approved_by = $3, decided_at = now(), decision_reason_code = $4 where id = $1`,
      [id, status, by, reason],
    );

  it('moves a pending rider to ACTIVE or REJECTED with its decision, and to no other status', async () => {
    const checker = randomUUID();
    for (const status of ['SUSPENDED', 'OFFBOARDED', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE']) {
      const d = await pending(randomUUID());
      await expect(decide(d.id, status, checker, null)).rejects.toMatchObject({ code: '23514' });
      expect((await stored(d.id))?.status).toBe('PENDING_APPROVAL');
    }
    const a = await pending(randomUUID());
    await decide(a.id, 'ACTIVE', checker, null);
    const r = await pending(randomUUID());
    await decide(r.id, 'REJECTED', checker, REJECTION_REASON);
    expect((await stored(a.id))?.status).toBe('ACTIVE');
    expect((await stored(r.id))?.status).toBe('REJECTED');
  });

  // Break caught: a pending rider moved on with no decision recorded: the status alone, or the checker alone.
  it('refuses a move out of pending that records no decision, and a decision recorded with no move', async () => {
    const d = await pending(randomUUID());
    await expect(
      admin.query(`update rider_identity set status = 'ACTIVE' where id = $1`, [d.id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admin.query(`update rider_identity set approved_by = $2, decided_at = now() where id = $1`, [
        d.id,
        randomUUID(),
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    expect((await stored(d.id))?.status).toBe('PENDING_APPROVAL');
  });

  it('holds a rejection as terminal and keeps the decision of every rider once it is written', async () => {
    const checker = randomUUID();
    const r = await pending(randomUUID());
    await decide(r.id, 'REJECTED', checker, REJECTION_REASON);
    for (const status of ['ACTIVE', 'PENDING_APPROVAL', 'SUSPENDED']) {
      await expect(
        admin.query(`update rider_identity set status = $2 where id = $1`, [r.id, status]),
      ).rejects.toMatchObject({ code: '23514' });
    }
    const a = await pending(randomUUID());
    await decide(a.id, 'ACTIVE', checker, null);
    await expect(
      admin.query(`update rider_identity set approved_by = $2 where id = $1`, [a.id, randomUUID()]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admin.query(`update rider_identity set decided_at = now() - interval '1 day' where id = $1`, [
        a.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admin.query(`update rider_identity set created_by = $2 where id = $1`, [a.id, randomUUID()]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      admin.query(`update rider_identity set status = 'PENDING_APPROVAL' where id = $1`, [a.id]),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await stored(a.id)).toMatchObject({ status: 'ACTIVE', approved_by: checker });
  });

  // Break caught: the rows the table can hold at rest: a checker exactly when the rider has left pending, a reason exactly on a rejection, nothing of a credential on a rider that grants nothing.
  it.each([
    [
      'a pending rider with a checker',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at) values (gen_random_uuid(), '+23356000001', 'X', 'PENDING_APPROVAL', '${HUB_A}', gen_random_uuid(), gen_random_uuid(), now())`,
    ],
    [
      'an active rider with no checker',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by) values (gen_random_uuid(), '+23356000002', 'X', 'ACTIVE', '${HUB_A}', gen_random_uuid())`,
    ],
    [
      'a rejected rider with no reason',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at) values (gen_random_uuid(), '+23356000003', 'X', 'REJECTED', '${HUB_A}', gen_random_uuid(), gen_random_uuid(), now())`,
    ],
    [
      'an active rider with a rejection reason',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at, decision_reason_code) values (gen_random_uuid(), '+23356000004', 'X', 'ACTIVE', '${HUB_A}', gen_random_uuid(), gen_random_uuid(), now(), '${REJECTION_REASON}')`,
    ],
    [
      'a decision with no moment',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by) values (gen_random_uuid(), '+23356000005', 'X', 'ACTIVE', '${HUB_A}', gen_random_uuid(), gen_random_uuid())`,
    ],
    [
      'a pending rider with a PIN',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, pin_hash, pin_established_at, credential_generation) values (gen_random_uuid(), '+23356000006', 'X', 'PENDING_APPROVAL', '${HUB_A}', gen_random_uuid(), 'x', now(), 1)`,
    ],
    [
      'a status outside the closed set',
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at) values (gen_random_uuid(), '+23356000007', 'X', 'ARCHIVED', '${HUB_A}', gen_random_uuid(), gen_random_uuid(), now())`,
    ],
  ])('does not hold %s', async (_name, statement) => {
    await expect(admin.query(statement)).rejects.toMatchObject({ code: '23514' });
  });
});

describe('the checker is not the maker unless the maker is a Platform Admin (migration 0158)', () => {
  /** A staff identity of the bundle given, and a pending rider it made. */
  async function riderOf(bundle: string): Promise<{ maker: string; rider: Draft }> {
    const maker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, roleBundleId: bundle, primaryHubId: HUB_A }));
    return { maker, rider: await pending(maker) };
  }

  // Break caught: the one test of every kind of maker, so that a rule that fails open for one of them is seen.
  it('refuses a Senior Ops and an Ops Staff maker deciding their own rider, accepts a Platform Admin, and records both actors', async () => {
    const senior = await riderOf(BUNDLE_IDS.seniorOps);
    expect(
      await refusal(
        acting(APPROVE, OWN_A, senior.maker),
        decision(senior.rider.id, senior.maker, 'ACTIVE', null),
      ),
    ).toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
    expect((await stored(senior.rider.id))?.status).toBe('PENDING_APPROVAL');

    const staff = await riderOf(BUNDLE_IDS.opsStaff);
    expect(
      await refusal(
        acting(APPROVE, OWN_A, staff.maker),
        decision(staff.rider.id, staff.maker, 'ACTIVE', null),
      ),
    ).toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });

    const admins = await riderOf(BUNDLE_IDS.platformAdmin);
    expect(
      await refusal(
        acting(APPROVE, ALL, admins.maker),
        decision(admins.rider.id, admins.maker, 'ACTIVE', null),
      ),
    ).toBeUndefined();
    expect(await stored(admins.rider.id)).toMatchObject({
      status: 'ACTIVE',
      created_by: admins.maker,
      approved_by: admins.maker,
    });

    // A maker the table cannot find as an identity is no Platform Admin: the rule fails closed.
    const ghost = randomUUID();
    const orphan = await pending(ghost);
    await expect(
      admin.query(
        `update rider_identity set status = 'ACTIVE', approved_by = $2, decided_at = now() where id = $1`,
        [orphan.id, ghost],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
  });

  it('holds for a row written directly as well, and accepts the fixture’s reserved actor as both', async () => {
    const maker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, roleBundleId: BUNDLE_IDS.seniorOps }));
    await expect(
      admin.query(
        `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at)
         values ($1, $2, 'Self Decided', 'ACTIVE', $3, $4, $4, now())`,
        [randomUUID(), phone(), HUB_A, maker],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: CHECKER_CONSTRAINT });
    await admin.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at)
       values ($1, $2, 'Fixture Rider', 'ACTIVE', $3, $4, $4, now())`,
      [randomUUID(), phone(), HUB_A, RESERVED_SYSTEM_ACTOR_ID],
    );
  });

  it('is asked of the decider alone: a different decider is accepted whoever the maker was', async () => {
    const senior = await riderOf(BUNDLE_IDS.seniorOps);
    const other = randomUUID();
    expect(
      await refusal(
        acting(APPROVE, OWN_A, other),
        decision(senior.rider.id, other, 'ACTIVE', null),
      ),
    ).toBeUndefined();
    expect((await stored(senior.rider.id))?.approved_by).toBe(other);
  });
});

describe('the phone of a rider (migration 0157)', () => {
  // Break caught: the unique index left over every status: a rejected application would hold its number for good.
  it('is held by one rider that is not REJECTED: a second is refused, and a rejection releases the number', async () => {
    const maker = randomUUID();
    const first = draft(maker);
    expect(await refusal(acting(CREATE, OWN_A, maker), creation(first))).toBeUndefined();
    const second = draft(maker, { phone: first.phone });
    expect(await refusal(acting(CREATE, OWN_A, maker), creation(second))).toMatchObject({
      code: '23505',
      constraint: 'rider_identity_phone_key',
    });
    expect(await stored(second.id)).toBeUndefined();

    const checker = randomUUID();
    expect(
      await refusal(
        acting(APPROVE, OWN_A, checker),
        decision(first.id, checker, 'REJECTED', REJECTION_REASON),
      ),
    ).toBeUndefined();
    const again = draft(maker, { phone: first.phone });
    expect(await refusal(acting(CREATE, OWN_A, maker), creation(again))).toBeUndefined();

    // Two rows hold the number, one of them rejected, and a third that is not rejected is refused again.
    expect(
      (
        await admin.query(`select status from rider_identity where phone = $1 order by status`, [
          first.phone,
        ])
      ).rows,
    ).toEqual([{ status: 'PENDING_APPROVAL' }, { status: 'REJECTED' }]);
    const third = draft(maker, { phone: first.phone });
    expect(await refusal(acting(CREATE, OWN_A, maker), creation(third))).toMatchObject({
      code: '23505',
    });
  });
});

describe('the names on an application (melarc.rider_application_names)', () => {
  const namesOf =
    (ids: readonly string[]): Work =>
    async (tx: Tx) => {
      const rows = await tx.execute(
        sql`select staff_id, display_name from melarc.rider_application_names(${`{${ids.join(',')}}`}::uuid[])`,
      );
      names = rows.rows as { staff_id: string; display_name: string }[];
    };
  let names: { staff_id: string; display_name: string }[] = [];

  it('names the maker and the decider of the riders the caller’s own read shows, and nothing else of an officer', async () => {
    const maker = randomUUID();
    const checker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, fullName: 'Efua Maker', primaryHubId: HUB_A }));
    await insertStaff(
      admin,
      staffRow({
        id: checker,
        fullName: 'Yaw Checker',
        roleBundleId: BUNDLE_IDS.seniorOps,
        primaryHubId: HUB_A,
      }),
    );
    const d = await pending(maker);
    await admin.query(
      `update rider_identity set status = 'ACTIVE', approved_by = $2, decided_at = now() where id = $1`,
      [d.id, checker],
    );
    for (const key of [ROSTER, APPROVE]) {
      names = [];
      expect(await refusal(acting(key, OWN_A), namesOf([d.id]))).toBeUndefined();
      expect([...names].sort((a, b) => a.display_name.localeCompare(b.display_name))).toEqual([
        { staff_id: maker, display_name: 'Efua Maker' },
        { staff_id: checker, display_name: 'Yaw Checker' },
      ]);
    }
    // The creator, under its own key, reads the one pending row it made, and so is named it.
    const mine = await pending(maker);
    names = [];
    expect(await refusal(acting(CREATE, OWN_A, maker), namesOf([mine.id]))).toBeUndefined();
    expect(names).toEqual([{ staff_id: maker, display_name: 'Efua Maker' }]);
  });

  // Break caught: a name read for a rider the caller cannot see; the function open to a key that is no part of the application's reading.
  it('names nobody for a rider outside the caller’s grant, and is refused for a key that does not read riders', async () => {
    const maker = randomUUID();
    await insertStaff(admin, staffRow({ id: maker, fullName: 'Efua Maker' }));
    const elsewhere = await pending(maker, HUB_B);
    names = [];
    expect(await refusal(acting(ROSTER, OWN_A), namesOf([elsewhere.id]))).toBeUndefined();
    expect(names).toEqual([]);
    for (const key of ['staff.device.register', 'vendor.read', 'pickup.request.create', null]) {
      expect(await codeOf(acting(key, OWN_A), namesOf([elsewhere.id]))).toBe('42501');
    }
  });

  it('is asked for at most a thousand riders at a time', async () => {
    const ids = Array.from({ length: 1001 }, () => randomUUID());
    expect(await codeOf(acting(ROSTER, OWN_A), namesOf(ids))).toBe('22023');
  });
});

describe('a rider that is not approved holds no run (AC-RIDER-10)', () => {
  const give =
    (manifestId: string, riderId: string): Work =>
    async (tx: Tx) => {
      await tx.execute(
        sql`update pickup_manifest set assigned_rider_id = ${riderId}::uuid, assigned_at = now() where id = ${manifestId}::uuid`,
      );
    };

  // Break caught: the rule of a run's rider written as the statuses it refuses (a suspended rider, an offboarded one) and not the one it admits, which would let a pending or a rejected rider be given a run.
  it('refuses a draft run given to a pending or a rejected rider, and accepts an approved rider of the hub', async () => {
    const officer = randomUUID();
    const waiting = await pending(randomUUID());
    const refused = await pending(randomUUID());
    await admin.query(
      `update rider_identity set status = 'REJECTED', approved_by = $2, decided_at = now(), decision_reason_code = $3 where id = $1`,
      [refused.id, randomUUID(), REJECTION_REASON],
    );
    const approved = await pending(randomUUID());
    await admin.query(
      `update rider_identity set status = 'ACTIVE', approved_by = $2, decided_at = now() where id = $1`,
      [approved.id, randomUUID()],
    );
    const assigner = (): SecurityContext => acting('pickup.manifest.assign', OWN_A, officer);
    for (const rider of [waiting, refused]) {
      const draft = await insertManifest(admin, manifestRow(HUB_A));
      expect(await refusal(assigner(), give(draft.id, rider.id))).toMatchObject({ code: '23514' });
      expect(
        (
          await admin.query(`select assigned_rider_id from pickup_manifest where id = $1`, [
            draft.id,
          ])
        ).rows[0],
      ).toEqual({ assigned_rider_id: null });
    }
    const draft = await insertManifest(admin, manifestRow(HUB_A));
    expect(await refusal(assigner(), give(draft.id, approved.id))).toBeUndefined();
  });
});
