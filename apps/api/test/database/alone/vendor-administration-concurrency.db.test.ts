// Runs alone: it reads the server's count of deadlocks and the advisory locks of pg_locks, and what it judges is what the server did while several requests were in flight.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { OPS, codeOf, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  HUB_A,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * S8.29, the races of vendor administration on its real routes (`AC-VENDOR-04`, `-08`, `-10`; `AC-VSUSP-01`, `-11`, `-14`; the race harness of SLICE-000, `concurrency.db.test.ts`, and of SLICE-001, `pickup-concurrency.db.test.ts`):
 * requests that arrive together are told what one request at a time would have told them, and **the server's own count of the deadlocks it broke does not move**.
 *
 * - **The races made here**, each with its one winner (or the order the criterion allows), each run in several rounds on records the round makes: two approvers of one application; an approval against a suspension of the
 *   same application; two suspensions of one vendor; a lift against a termination; two decisions of one allowance; an allowance decision against the decision on its application.
 * - **The races held where they live**, listed so that none is forgotten, each by the file and the title of the test that makes it (`HELD_ELSEWHERE`): two escalations of one held item, and two first locations saved together.
 *   This file reads each test file and fails when its title is no longer there.
 * - **What must hold after any of them, whatever won** (`invariants`): at most one open suspension for a vendor, and a suspended vendor with one; at most one setup grant for an account, and none for an application that was
 *   refused; an allowance never enabled on an application that is not approved; no advisory lock left held.
 * - **The instruments are shown to see**: a deadlock made on purpose is counted by the server and recognised in its error, and an advisory lock held is found by the check of the end.
 *
 * **The verdict on a deadlock is the server's** (`pg_stat_database.deadlocks`), read before and after. A deadlock here is a specification defect for the owner, not a test to be retried.
 */

const DEADLOCK = '40P01';
const ROUNDS = 3;
const ORGANISATIONS = '/api/v1/vendor-organizations';
const EMAIL = 'owner@race.example';
const PHONE = '+233201234567';

let routes: VendorRoutes;
let makers: Actor[] = [];
let seniors: Actor[] = [];
let admins: Actor[] = [];
let turn = 0;

/** The officers answer in turn: a session is allowed 120 requests a minute, and the rounds make a good many. */
const next = (pool: readonly Actor[]): Actor => {
  const found = pool[turn % pool.length];
  turn += 1;
  if (found === undefined) throw new Error('no officer');
  return found;
};

/** The server's count of the deadlocks it had broken when the last race ended: each race is judged against the one before it. */
let counted = 0;

beforeAll(async () => {
  routes = await startVendorRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  await seedHubConfiguration(routes.database);
  makers = await Promise.all(
    Array.from({ length: 3 }, () => routes.actor(BUNDLE_IDS.opsStaff, HUB_A)),
  );
  seniors = await Promise.all(
    Array.from({ length: 4 }, () => routes.actor(BUNDLE_IDS.seniorOps, HUB_A)),
  );
  admins = await Promise.all(Array.from({ length: 4 }, () => routes.platformAdmin()));
  counted = await settledDeadlocks();
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Application {
  readonly id: string;
  readonly vendor_account_id: string;
}

const outcome = (answer: TestResponse): string =>
  answer.status < 300
    ? String(answer.status)
    : `${String(answer.status)} ${String(codeOf(answer))}`;

/** An application, made by an Ops Staff member, waiting for a second officer. */
async function applied(): Promise<Application> {
  const response = await next(makers).client.post(
    ORGANISATIONS,
    {
      responsible_hub_id: HUB_A,
      legal_name: `Race ${randomUUID().slice(0, 8)} Ltd`,
      contact_phone: '+233241234567',
      recovery_email: EMAIL,
      recovery_phone: PHONE,
    },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
  return response.json() as Application;
}

const etagOf = async (actor: Actor, url: string): Promise<string> => {
  const read = await actor.client.get(url);
  expect(read.status, read.text).toBe(200);
  return read.header('etag') ?? '';
};
const versionOf = (id: string): Promise<string> => etagOf(next(admins), `${ORGANISATIONS}/${id}`);

const post = (actor: Actor, url: string, body: unknown, version: string): Promise<TestResponse> =>
  actor.client.post(url, body, { origin: OPS, headers: { 'If-Match': version } });
const approve = (actor: Actor, id: string, version: string) =>
  post(
    actor,
    `${ORGANISATIONS}/${id}/decision`,
    { approved: true, delivery_channel: 'EMAIL' },
    version,
  );
const reject = (actor: Actor, id: string, version: string) =>
  post(
    actor,
    `${ORGANISATIONS}/${id}/decision`,
    { approved: false, reason: 'A duplicate' },
    version,
  );
const suspend = (actor: Actor, id: string, version: string) =>
  post(
    actor,
    `${ORGANISATIONS}/${id}/suspension`,
    { grounds: 'NON_PAYMENT_OVERDUE', reason: 'The race' },
    version,
  );
const lift = (actor: Actor, id: string, version: string) =>
  post(actor, `${ORGANISATIONS}/${id}/suspension/lift`, { reason: 'The race' }, version);
const terminate = (actor: Actor, id: string, version: string) =>
  post(actor, `${ORGANISATIONS}/${id}/termination`, { reason: 'The race' }, version);
const decideAllowance = (
  actor: Actor,
  id: string,
  direction: 'enable' | 'disable',
  version: string,
) => post(actor, `${ORGANISATIONS}/${id}/allowance/${direction}`, { reason: 'The race' }, version);
const allowanceVersion = (id: string): Promise<string> =>
  etagOf(next(admins), `${ORGANISATIONS}/${id}/allowance`);

/**
 * An order as the receiving flow leaves it, arranged past the flow's guards for the one statement (the replica role switches the triggers and the keys of the administrator's own session off, and is put back): the
 * suspension reads an order's state, its hub and its vendor and nothing of how it was made.
 */
async function arrangeOrder(vendor: ArrangedVendor, state: string): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, commercial_state, commercial_mode, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id, locked_price_minor, locked_at, payer_allocation)
       values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $8, false, case when $7::text is null then 'DOORSTEP' else 'THIRD_PARTY_HANDOFF' end, '{}'::jsonb, $9, $8, $10,
          case when $6::text is null then null else 3500 end, case when $6::text is null then null else clock_timestamp() end,
          case when $6::text is null then null else '{"payer_intent":"SENDER_PAYS_FULL","sender_minor":3500,"recipient_minor":0}'::jsonb end)`,
      [
        id,
        `ORD-${id.slice(0, 6).toUpperCase()}`,
        randomUUID(),
        HUB_A,
        state,
        null,
        null,
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return id;
}

/** The server's count of the deadlocks it broke in this database. Cumulative statistics are flushed late, so the reader waits for them. */
async function deadlocks(): Promise<number> {
  const client = clientFor(routes.database.urlFor('postgres'));
  await client.connect();
  try {
    const { rows } = await client.query<{ deadlocks: string }>(
      `select deadlocks from pg_stat_database where datname = current_database()`,
    );
    return Number(rows[0]?.deadlocks ?? 0);
  } finally {
    await client.end();
  }
}

/** The count once it is stable: the backends' statistics are flushed within ten seconds of their going idle. */
async function settledDeadlocks(): Promise<number> {
  let latest = await deadlocks();
  const deadline = performance.now() + 12_000;
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    latest = await deadlocks();
  }
  return latest;
}

/** Whether any error in a failure's chain is the server's deadlock. */
function isDeadlock(error: unknown): boolean {
  for (
    let current: unknown = error, depth = 0;
    current !== undefined && current !== null && depth < 8;
    depth += 1
  ) {
    const code =
      (current as { code?: unknown; sqlState?: unknown }).code ??
      (current as { sqlState?: unknown }).sqlState;
    if (code === DEADLOCK) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** What must hold after any traffic, whatever won (see the header). */
async function invariants(): Promise<void> {
  const twice = await routes.rows(
    `select vendor_organization_id from vendor_suspension where lifted_at is null group by 1 having count(*) > 1`,
  );
  expect(twice, 'a vendor with two open suspensions').toEqual([]);
  const none = await routes.rows(
    `select o.id from vendor_organization o where o.operational_status = 'SUSPENDED'
        and not exists (select 1 from vendor_suspension s where s.vendor_organization_id = o.id and s.lifted_at is null)`,
  );
  expect(none, 'a suspended vendor with no open suspension').toEqual([]);
  const grants = await routes.rows(
    `select principal_id from setup_grant where principal_type = 'VENDOR' and purpose = 'VENDOR_CREDENTIAL_SETUP' group by 1 having count(*) > 1`,
  );
  expect(grants, 'an account with two setup grants').toEqual([]);
  const refused = await routes.rows(
    `select o.id from vendor_organization o join vendor_account a on a.vendor_organization_id = o.id
        join setup_grant g on g.principal_type = 'VENDOR' and g.principal_id = a.id
      where o.operational_status in ('PENDING_SENIOR_OPS_REVIEW', 'REJECTED')`,
  );
  expect(refused, 'a setup grant for an application that is not approved').toEqual([]);
  const enabled = await routes.rows(
    `select a.vendor_organization_id from vendor_account_allowance a join vendor_organization o on o.id = a.vendor_organization_id
      where a.state = 'ENABLED' and o.operational_status in ('PENDING_SENIOR_OPS_REVIEW', 'REJECTED')`,
  );
  expect(enabled, 'an allowance enabled on an application that is not approved').toEqual([]);
  const locks = await routes.rows<{ count: number }>(
    `select count(*)::int as count from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())`,
  );
  expect(locks[0]?.count, 'an advisory lock left held').toBe(0);
}

/** The end of a race: the server broke no deadlock since the one before, and the invariants hold. */
async function settled(): Promise<void> {
  const now = await settledDeadlocks();
  expect(now, 'deadlocks the server broke').toBe(counted);
  counted = now;
  await invariants();
}

const count = async (text: string, values: unknown[] = []): Promise<number> =>
  Number((await routes.rows<{ n: string }>(text, values))[0]?.n ?? 0);
const grantsOf = (application: Application): Promise<number> =>
  count(
    `select count(*) as n from setup_grant where principal_type = 'VENDOR' and principal_id = $1`,
    [application.vendor_account_id],
  );
const statusOfOrganisation = async (id: string): Promise<string | undefined> =>
  (
    await routes.rows<{ operational_status: string }>(
      `select operational_status from vendor_organization where id = $1`,
      [id],
    )
  )[0]?.operational_status;
const allowanceState = async (id: string): Promise<string | undefined> =>
  (
    await routes.rows<{ state: string }>(
      `select state from vendor_account_allowance where vendor_organization_id = $1`,
      [id],
    )
  )[0]?.state;

describe('the races of vendor administration, each with its one winner', () => {
  // Break caught: two approvers that both win (two grants, two messages), or that deadlock on the account's lock and the organisation's.
  it('lets one of two approvers of one application win and tells the other STATE_CONFLICT: one grant', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const application = await applied();
      const version = await versionOf(application.id);
      const answers = await Promise.all([
        approve(next(seniors), application.id, version),
        approve(next(seniors), application.id, version),
      ]);
      expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
      expect(await grantsOf(application)).toBe(1);
      expect(await statusOfOrganisation(application.id)).toBe('ACTIVE');
    }
    await settled();
  }, 240_000);

  // Break caught: an approval and a suspension that both succeed, so that a vendor is suspended before it was ever approved, or a grant is issued to a vendor that was suspended.
  it('lets an approval and a suspension of the same application meet: the application is approved, once, and never suspended', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const application = await applied();
      const version = await versionOf(application.id);
      const [approved, suspended] = await Promise.all([
        approve(next(seniors), application.id, version),
        suspend(next(admins), application.id, version),
      ]);
      expect([outcome(approved), outcome(suspended)]).toEqual(['200', '409 STATE_CONFLICT']);
      expect(await statusOfOrganisation(application.id)).toBe('ACTIVE');
      expect(await grantsOf(application)).toBe(1);
      expect(
        await count(
          `select count(*) as n from vendor_suspension where vendor_organization_id = $1`,
          [application.id],
        ),
      ).toBe(0);
    }
    await settled();
  }, 240_000);

  // Break caught: two suspensions that both succeed, so that every order is held twice and one lift leaves the other's holds behind.
  it('lets one of two suspensions of one vendor win, holding each order once, and tells the other STATE_CONFLICT', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const vendor = await routes.vendor();
      await arrangeOrder(vendor, 'AWAITING_RECIPIENT_CONFIRMATION');
      await arrangeOrder(vendor, 'READY_FOR_DISPATCH');
      const id = vendor.row.organizationId;
      const version = await versionOf(id);
      const answers = await Promise.all([
        suspend(next(admins), id, version),
        suspend(next(seniors), id, version),
      ]);
      expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
      expect(await statusOfOrganisation(id)).toBe('SUSPENDED');
      expect(
        await count(
          `select count(*) as n from vendor_suspension where vendor_organization_id = $1`,
          [id],
        ),
      ).toBe(1);
      expect(
        await count(
          `select count(*) as n from vendor_suspension_hold where vendor_organization_id = $1`,
          [id],
        ),
      ).toBe(2);
    }
    await settled();
  }, 240_000);

  // Break caught: a lift and a termination that both succeed, so that a vendor is terminated and active at once, or a terminated vendor's sessions come back.
  it('lets a lift and a termination of one suspension meet: one wins, the other is told STATE_CONFLICT, and the vendor is active or terminated, never both', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const vendor = await routes.vendor();
      const id = vendor.row.organizationId;
      expect((await suspend(next(admins), id, await versionOf(id))).status).toBe(200);
      const version = await versionOf(id);
      const answers = await Promise.all([
        lift(next(admins), id, version),
        terminate(next(admins), id, version),
      ]);
      expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
      const status = await statusOfOrganisation(id);
      expect(['ACTIVE', 'TERMINATED']).toContain(status);
      const [suspension] = await routes.rows<{ lifted_at: string | null }>(
        `select lifted_at from vendor_suspension where vendor_organization_id = $1`,
        [id],
      );
      // The suspension is lifted exactly when the lift won, and the account is as the winner left it (a terminated vendor's account stays suspended: its relationship is what ended).
      expect(suspension?.lifted_at !== null).toBe(status === 'ACTIVE');
      const [account] = await routes.rows<{ status: string }>(
        `select status from vendor_account where id = $1`,
        [vendor.row.accountId],
      );
      expect(account?.status).toBe(status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED');
    }
    await settled();
  }, 240_000);

  // Break caught: two decisions of one allowance that both succeed (two events, a state that is neither), or that deadlock on the allowance row and the organisation's.
  it('lets one of two decisions of one allowance, made on the version read, win and tells the other STATE_CONFLICT', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const vendor = await routes.vendor();
      const id = vendor.row.organizationId;
      expect(
        (await decideAllowance(next(admins), id, 'enable', await allowanceVersion(id))).status,
      ).toBe(200);
      const version = await allowanceVersion(id);
      const answers = await Promise.all([
        decideAllowance(next(admins), id, 'disable', version),
        decideAllowance(next(admins), id, 'disable', version),
      ]);
      expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
      expect(await allowanceState(id)).toBe('DISABLED_PREPAYMENT_ONLY');
      expect(
        await count(
          `select count(*) as n from audit_event where event_code = 'vendor.allowance.disabled' and vendor_organization_id = $1`,
          [id],
        ),
      ).toBe(1);
    }
    await settled();
  }, 240_000);

  // Break caught: an allowance enabled on an application that was refused, because the decision on the application and the allowance act read the organisation at different moments.
  it('never leaves an allowance enabled on an application that was rejected, and approves and enables in either order a request at a time would allow', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const refusedOne = await applied();
      const [rejected, enabledOnRefused] = await Promise.all([
        reject(next(seniors), refusedOne.id, await versionOf(refusedOne.id)),
        decideAllowance(
          next(admins),
          refusedOne.id,
          'enable',
          await allowanceVersion(refusedOne.id),
        ),
      ]);
      expect([outcome(rejected), outcome(enabledOnRefused)]).toEqual(['200', '409 STATE_CONFLICT']);
      expect(await statusOfOrganisation(refusedOne.id)).toBe('REJECTED');
      expect(await allowanceState(refusedOne.id)).toBe('DISABLED_PREPAYMENT_ONLY');

      // An approval and an enabling: the enabling is refused when it came first (the application was not approved) and made when it came after, and the approval is made either way.
      const approvedOne = await applied();
      const [approved, enabled] = await Promise.all([
        approve(next(seniors), approvedOne.id, await versionOf(approvedOne.id)),
        decideAllowance(
          next(admins),
          approvedOne.id,
          'enable',
          await allowanceVersion(approvedOne.id),
        ),
      ]);
      expect(outcome(approved)).toBe('200');
      expect(['200', '409 STATE_CONFLICT']).toContain(outcome(enabled));
      expect(await statusOfOrganisation(approvedOne.id)).toBe('ACTIVE');
      expect(await allowanceState(approvedOne.id)).toBe(
        outcome(enabled) === '200' ? 'ENABLED' : 'DISABLED_PREPAYMENT_ONLY',
      );
      expect(await grantsOf(approvedOne)).toBe(1);
    }
    await settled();
  }, 240_000);
});

const HELD_ELSEWHERE: readonly { race: string; file: string; title: string }[] = [
  {
    race: 'two escalations of one held item',
    file: 'vendor-held-items-escalation-routes.db.test.ts',
    title:
      'make one: the one that loses the lock is told STATE_CONFLICT, and only one set of notices is written',
  },
  {
    race: 'two first locations saved together',
    file: 'vendor-pickup-location-routes.db.test.ts',
    title: 'lets two first locations saved together make one default',
  },
];

describe('the races held where they live', () => {
  // Break caught: a race whose test was renamed or removed with this list still saying it is covered.
  it('is still made by the test each names', () => {
    for (const held of HELD_ELSEWHERE) {
      const text = readFileSync(resolve(import.meta.dirname, '..', held.file), 'utf8');
      expect(text, `${held.race} (${held.file})`).toContain(held.title);
    }
  });
});

describe('the instruments see', () => {
  // Break caught: a deadlock verdict read from a counter that never moves, or a lock-leak check that cannot see a lock. Last in the file, so that the deadlock it makes on purpose is counted against no race above.
  it('counts a deadlock the server breaks, recognises its error, and sees an advisory lock that is held', async () => {
    const first = clientFor(routes.database.urlFor('postgres'));
    const second = clientFor(routes.database.urlFor('postgres'));
    await first.connect();
    await second.connect();
    try {
      await first.query(`create table instrument_rows (id int primary key, n int)`);
      await first.query(`insert into instrument_rows values (1, 0), (2, 0)`);
      const before = await deadlocks();
      await first.query('begin');
      await second.query('begin');
      await first.query(`update instrument_rows set n = 1 where id = 1`);
      await second.query(`update instrument_rows set n = 1 where id = 2`);
      const crossing = await Promise.allSettled([
        first.query(`update instrument_rows set n = 2 where id = 2`),
        second.query(`update instrument_rows set n = 2 where id = 1`),
      ]);
      await first.query('rollback');
      await second.query('rollback');
      const broken = crossing.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(broken).toHaveLength(1);
      expect(isDeadlock(broken[0]?.reason)).toBe(true);
      let after = before;
      const deadline = performance.now() + 15_000;
      while (after === before && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        after = await deadlocks();
      }
      expect(after - before).toBe(1);

      await first.query(`select pg_advisory_lock(424242)`);
      await expect(invariants()).rejects.toThrow(/advisory lock left held/);
      await first.query(`select pg_advisory_unlock(424242)`);
      await invariants();
    } finally {
      await first.end();
      await second.end();
    }
  }, 120_000);
});
