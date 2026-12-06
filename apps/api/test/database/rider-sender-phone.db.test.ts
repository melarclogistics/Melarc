import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  guardReasonIn,
  guardRuleIn,
  serverErrorIn,
} from '../../src/platform/database/database-failures.js';
import { AUTHENTICATION_PRINCIPAL_ID } from '../../src/platform/auth/sessions/session-parameters.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { RESERVED_SYSTEM_ACTOR_ID } from '../../src/staff/reserved-system-actor.js';
import { HUBS } from '../../src/tools/seed/hubs.js';
import { backendPidOf, waitUntilBlockedBy } from './support/lock-wait.js';
import { seedReferenceData } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor, createTestDatabase, type TestDatabase } from './support/test-database.js';

/**
 * S9.5 and S9.6 (SLICE-009, Milestone A; migration 0159; domain-model.md sections 6.8 and 29.7; the Product Owner's review of 4 December 2026, finding 2), against a real PostgreSQL. A phone number belongs to one kind of person: a
 * rider that is not `REJECTED`, or an ad-hoc sender, never both. The claims:
 *
 * - **Both creation orders**: a rider is refused a number a sender holds, and a sender a number a rider holds (a pending rider included), and the two refusals are told apart (`rule=phone_is_a_sender`, `rule=phone_is_a_rider`) with the
 *   reason `VALIDATION_FAILED`, for the API's login in its own staff context and for the administrator alike.
 * - **A rejection releases the number**: a rejected rider holds none.
 * - **One simultaneous attempt**: two transactions that each see the number free serialise on a lock on it, so the second is refused, whichever kind it is; a rollback of the first lets the second succeed.
 * - **The capability** that asks the other table reaches no row for any login that asserts it.
 */
const HUB_A = HUBS[0]?.id ?? '';
const CREATE_RIDER = 'staff.identity.create';
const BOOK = 'pickup.request.create';

let database: TestDatabase;
let admin: pg.Client;
let holder: pg.Client;
let waiter: pg.Client;
let built: BuiltService;

beforeAll(async () => {
  database = await createTestDatabase();
  await seedReferenceData(database);
  admin = clientFor(database.urlFor('postgres'));
  holder = clientFor(database.urlFor('postgres'));
  waiter = clientFor(database.urlFor('postgres'));
  await Promise.all([admin.connect(), holder.connect(), waiter.connect()]);
  built = buildService(database, { poolMax: 3 });
});

afterAll(async () => {
  await Promise.all([admin.end(), holder.end(), waiter.end()]);
  await built.close();
  await database.drop();
});

/** A number no fixture holds. */
const phone = (): string => `+23357${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

const staff = (key: string, principalId: string = randomUUID()): SecurityContext => ({
  principalType: 'STAFF',
  principalId,
  surface: 'OPS_PORTAL',
  correlationId: 'rider-sender-phone-test',
  hubScopeMode: 'SET',
  authorizedHubIds: [HUB_A],
  authorizationKey: key,
});

type Work = Parameters<BuiltService['service']['transactionWithContext']>[1];

interface Refusal {
  readonly code: string;
  readonly constraint: string | undefined;
  readonly reason: string | undefined;
  readonly rule: string | undefined;
}

/** What the server refused the work with, as the application reads it, or `undefined` when it did not refuse. */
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
      reason: guardReasonIn(error),
      rule: guardRuleIn(error),
    };
  }
}

const SENDER_HELD = {
  code: '23514',
  constraint: 'identity_phone_one_holder',
  reason: 'VALIDATION_FAILED',
  rule: 'phone_is_a_sender',
};
const RIDER_HELD = {
  code: '23514',
  constraint: 'identity_phone_one_holder',
  reason: 'VALIDATION_FAILED',
  rule: 'phone_is_a_rider',
};

/** A sender arranged as the administrator. */
async function sender(number: string): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Walk-in Sender', $2, $2, $3)`,
    [id, number, RESERVED_SYSTEM_ACTOR_ID],
  );
  return id;
}

/** A rider arranged as the administrator, in the status given (a decided status carries the reserved actor as both actors, as the fixture's rider does). */
async function rider(number: string, status = 'ACTIVE'): Promise<string> {
  const id = randomUUID();
  if (status === 'PENDING_APPROVAL') {
    await admin.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by) values ($1, $2, 'Kofi Boateng', $3, $4, $5)`,
      [id, number, status, HUB_A, RESERVED_SYSTEM_ACTOR_ID],
    );
  } else {
    await admin.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at, decision_reason_code)
       values ($1, $2, 'Kofi Boateng', $3, $4, $5, $5, now(), $6)`,
      [
        id,
        number,
        status,
        HUB_A,
        RESERVED_SYSTEM_ACTOR_ID,
        status === 'REJECTED' ? 'RIDER_DETAILS_INCORRECT' : null,
      ],
    );
  }
  return id;
}

/** What the booking writes for a new ad-hoc sender: one insert that does nothing when the number is already a sender's. */
const booking =
  (number: string): Work =>
  async (tx) => {
    await tx.execute(
      sql`insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by)
          values (${randomUUID()}::uuid, 'Walk-in Sender', ${number}, ${number}, ${randomUUID()}::uuid)
          on conflict (phone) do nothing`,
    );
  };

const countOf = async (
  table: 'rider_identity' | 'ad_hoc_sender',
  number: string,
): Promise<number> =>
  Number(
    (
      await admin.query<{ n: string }>(`select count(*) as n from ${table} where phone = $1`, [
        number,
      ])
    ).rows[0]?.n ?? 0,
  );

describe('a rider is created second: the number a sender holds is refused', () => {
  it('refuses the creation of a rider whose number an ad-hoc sender holds, for the API login and for the administrator, and writes no rider', async () => {
    const number = phone();
    await sender(number);
    // The creation as the API's login: the maker is the caller, so the policy admits the row and the trigger is the refusal.
    const maker = randomUUID();
    const work: Work = async (tx) => {
      await tx.execute(
        sql`insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by)
            values (${randomUUID()}::uuid, ${number}, 'Kofi Boateng', 'PENDING_APPROVAL', ${HUB_A}::uuid, ${maker}::uuid)`,
      );
    };
    expect(await refusal(staff(CREATE_RIDER, maker), work)).toEqual(SENDER_HELD);
    await expect(rider(number)).rejects.toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
    });
    expect(await countOf('rider_identity', number)).toBe(0);
  });

  // Break caught: the rule judged only at the insert: a number moved onto a rider afterwards.
  it('refuses to move a rider onto a number a sender holds', async () => {
    const taken = phone();
    await sender(taken);
    const free = phone();
    const id = await rider(free);
    await expect(
      admin.query(`update rider_identity set phone = $2 where id = $1`, [id, taken]),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
    });
    expect(
      (await admin.query(`select phone from rider_identity where id = $1`, [id])).rows[0],
    ).toEqual({ phone: free });
  });
});

describe('a sender is created second: the number a rider holds is refused', () => {
  it.each([['PENDING_APPROVAL'], ['ACTIVE'], ['SUSPENDED'], ['OFFBOARDED']])(
    'refuses a booking that names a new sender with the number of a %s rider, and writes no sender',
    async (status) => {
      const number = phone();
      await rider(number, status);
      expect(await refusal(staff(BOOK), booking(number))).toEqual(RIDER_HELD);
      expect(await countOf('ad_hoc_sender', number)).toBe(0);
    },
  );

  // Break caught: a rejection that keeps the number for good, so that a person whose application failed can never book as a walk-in.
  it('accepts a number only a rejected rider held, and then refuses a rider the number again', async () => {
    const number = phone();
    await rider(number, 'REJECTED');
    expect(await refusal(staff(BOOK), booking(number))).toBeUndefined();
    expect(await countOf('ad_hoc_sender', number)).toBe(1);
    await expect(rider(number, 'PENDING_APPROVAL')).rejects.toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
    });
  });

  it('lets the booking of a sender that already exists pass, which writes nothing and is no creation', async () => {
    const number = phone();
    await sender(number);
    expect(await refusal(staff(BOOK), booking(number))).toBeUndefined();
    expect(await countOf('ad_hoc_sender', number)).toBe(1);
  });

  it('refuses to move a sender onto the number of a rider that is not rejected', async () => {
    const taken = phone();
    await rider(taken);
    const id = await sender(phone());
    await expect(
      admin.query(`update ad_hoc_sender set phone = $2 where id = $1`, [id, taken]),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
    });
  });
});

describe('one simultaneous attempt', () => {
  /** Holds `first` open (uncommitted) on `number`, starts `second` for the same number from another connection, and returns once the second is seen waiting. */
  async function race(
    first: (client: pg.Client, number: string) => Promise<unknown>,
    second: (client: pg.Client, number: string) => Promise<unknown>,
    number: string,
  ): Promise<{ readonly outcome: Promise<unknown> }> {
    await holder.query('begin');
    await first(holder, number);
    await waiter.query('begin');
    const outcome = second(waiter, number).then(
      () => ({ failed: false as const }),
      (error: unknown) => ({ failed: true as const, error }),
    );
    await waitUntilBlockedBy(
      admin,
      await backendPidOf(holder),
      'the second creation of the number',
      outcome,
    );
    return { outcome };
  }

  const insertRider = (client: pg.Client, number: string): Promise<unknown> =>
    client.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by) values ($1, $2, 'Kofi Boateng', 'PENDING_APPROVAL', $3, $4)`,
      [randomUUID(), number, HUB_A, RESERVED_SYSTEM_ACTOR_ID],
    );
  const insertSender = (client: pg.Client, number: string): Promise<unknown> =>
    client.query(
      `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Walk-in Sender', $2, $2, $3)`,
      [randomUUID(), number, RESERVED_SYSTEM_ACTOR_ID],
    );

  // Break caught: a check without the lock, which lets both writers see the number free and both commit it.
  it('makes a rider and a sender created for one number at once one at a time: the sender, second, is refused', async () => {
    const number = phone();
    const { outcome } = await race(insertRider, insertSender, number);
    await holder.query('commit');
    const result = (await outcome) as { failed: boolean; error?: unknown };
    expect(result.failed).toBe(true);
    expect(serverErrorIn(result.error)).toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
      hint: 'rule=phone_is_a_rider',
    });
    await waiter.query('rollback');
    expect(await countOf('rider_identity', number)).toBe(1);
    expect(await countOf('ad_hoc_sender', number)).toBe(0);
  });

  it('and in the other order: the rider, second, is refused', async () => {
    const number = phone();
    const { outcome } = await race(insertSender, insertRider, number);
    await holder.query('commit');
    const result = (await outcome) as { failed: boolean; error?: unknown };
    expect(result.failed).toBe(true);
    expect(serverErrorIn(result.error)).toMatchObject({
      code: '23514',
      constraint: 'identity_phone_one_holder',
      hint: 'rule=phone_is_a_sender',
    });
    await waiter.query('rollback');
    expect(await countOf('rider_identity', number)).toBe(0);
    expect(await countOf('ad_hoc_sender', number)).toBe(1);
  });

  // Break caught: a lock that outlives the transaction, or a refusal that does not look again after the wait: the first rolled back, so the number is free.
  it('lets the second succeed when the first rolls back, and then holds the number', async () => {
    const number = phone();
    const { outcome } = await race(insertRider, insertSender, number);
    await holder.query('rollback');
    expect(((await outcome) as { failed: boolean }).failed).toBe(false);
    await waiter.query('commit');
    expect(await countOf('ad_hoc_sender', number)).toBe(1);
    expect(await countOf('rider_identity', number)).toBe(0);
  });

  it('does not make two riders of one number wait on a number that is another’s', async () => {
    const one = phone();
    const other = phone();
    await holder.query('begin');
    await insertRider(holder, one);
    // A different number takes a different lock: it is written at once, while the first transaction is still open.
    await expect(insertSender(admin, other)).resolves.toBeDefined();
    await holder.query('rollback');
  });
});

describe('the capability identity_phone_check', () => {
  // Break caught: a policy that admits the label alone, which would let any code of the API's login read every rider and every sender by asserting it.
  it('reaches no row of either table for the API’s login, which has no business reading either under it', async () => {
    const number = phone();
    await rider(number);
    await sender(phone());
    const system: SecurityContext = {
      principalType: 'SYSTEM',
      principalId: AUTHENTICATION_PRINCIPAL_ID,
      surface: 'SYSTEM',
      taskCapability: 'identity_phone_check',
      correlationId: 'rider-sender-phone-test',
    };
    const counts: number[] = [];
    await built.service.transactionWithContext(system, async (tx) => {
      for (const table of ['rider_identity', 'ad_hoc_sender']) {
        const rows = await tx.execute(sql.raw(`select count(*)::int as n from ${table}`));
        counts.push((rows.rows[0] as { n: number }).n);
      }
    });
    expect(counts).toEqual([0, 0]);
  });
});
