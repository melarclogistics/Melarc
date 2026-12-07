// Runs alone: it reads the server's count of deadlocks and orders requests by the locks they wait for, and what it judges is what the server did while several requests were in flight.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { activateFactor, factorRow, insertFactor } from '../support/credentials.js';
import { startRecoveryRoutes, type RecoveryRoutes } from '../support/recovery-routes.js';
import {
  act as riderAct,
  etagOf as riderEtagOf,
  eventsOf as riderEventsOf,
} from '../support/rider-standing.js';
import { insertRider, riderRow } from '../support/riders.js';
import {
  SIGN_IN,
  act,
  actNow,
  consumedChallenge,
  eventsOf,
  liveSessionsOf,
  sessionsOf,
  signedInStaff,
  storedOf,
  type StaffAct,
} from '../support/staff-standing.js';
import { HUB_A, codeOf, outcomeOf, versionOf, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';

/**
 * The races of a staff member's standing (SLICE-009 Milestone C, S9.25; `AC-STAFFADM-10`, `-15`, the last-administrator rule of D-09-08 and the order of the locks of migration 0164; SECURITY_DESIGN.md section 13.10a) on the real routes and real connections, against a real
 * PostgreSQL. **The verdict on a deadlock is the server's** (`pg_stat_database.deadlocks`), read before and after: a deadlock is a specification defect for the owner, never a test to be retried.
 *
 * - **Two officers act on one identity on the same version** (`AC-STAFFADM-15`): a suspension against an offboarding, two offboardings, two suspensions. **Exactly one is accepted** and the other is `STATE_CONFLICT`, with one resulting status, one set of ended sessions and one event.
 * - **Two Platform Admins suspend each other at once** (D-09-08): the lock on the set of administrators serializes them, and the loser, whose session the winner ended while it waited, is refused as the session it is (`SESSION_INVALID`), before any rule is judged: the platform is never left with none.
 * - **An officer who is suspended while a decision of theirs waits, with three administrators** (so that the last-administrator rule can decide nothing): the decision that is served after the suspension leaves its target untouched and writes no standing event, for a suspension, an offboarding and a
 *   reactivation (which waits for the person's row and not for the set); the decision that is served first commits, and the suspension that follows changes nothing already done. The order is made, not hoped for (below).
 * - **The succession against a successor's suspension, in both orders**: the same lock serializes them, so a bootstrap administrator is never retired against a successor that is suspended in the same instant.
 * - **A sign-in races each act, in both orders**: no live session stands against a status that forbids one.
 * - **An offboarding races a recovery completion and a recovery request, in both orders** (`AC-STAFFADM-10`, `GBT-B15`): never a usable link, a session or a pending message left. The order of each race is made, not hoped for: the lock is held, the first request is started and seen waiting, the second is
 *   started and seen waiting, and only then is the lock let go, so the two are served in the order they queued.
 */
let routes: RecoveryRoutes;
let seniorA: Actor;
let seniorB: Actor;
let deadlocksBefore = 0;

const deadlocks = async (): Promise<number> =>
  Number(
    (
      await routes.admin.query<{ n: string }>(
        `select deadlocks::text as n from pg_stat_database where datname = current_database()`,
      )
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  routes = await startRecoveryRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  deadlocksBefore = await deadlocks();
}, 180_000);

// A session of its own for each test: the authenticated limiter counts the requests of one session in a minute (120), and the later tests of this file, made after the races were added to it, meet the limit on a machine fast enough (the hosted run of PR #80: `429` on the read of a rider).
beforeEach(async () => {
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
});

afterAll(async () => {
  expect(await deadlocks()).toBe(deadlocksBefore);
  await routes.stop();
});

/**
 * The number of backends waiting for a lock, as the database itself reports it. **A row lock is queued in two steps**: the first request to meet the holder waits for the holder's transaction and holds the tuple lock meanwhile, so the second waits for the first and not
 * for the holder: counting the backends blocked by the holder alone would never see it. The test runs alone and its observer is the only other connection that asks, so every backend waiting for a lock is one of the requests it made.
 */
async function waiting(): Promise<number> {
  return Number(
    (
      await routes.admin.query<{ n: string }>(
        `select count(*)::text as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
      )
    ).rows[0]?.n ?? 0,
  );
}
async function waitForWaiters(count: number, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while ((await waiting()) < count) {
    if (Date.now() > deadline) throw new Error(`${what} was not seen waiting for the lock`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/**
 * Two requests served in the order given: a lock is held on a connection of its own, the first request is started and seen waiting, the second is started and seen waiting, and only then is the lock released. `hold` takes the lock (the row's, or the set of
 * administrators') and `release` lets it go.
 */
async function ordered<T, U>(
  hold: string,
  release: string,
  first: () => Promise<T>,
  second: () => Promise<U>,
  holdValues: unknown[] = [],
): Promise<[T, U]> {
  const holder = clientFor(routes.database.urlFor('postgres'));
  await holder.connect();
  try {
    await holder.query('begin');
    await holder.query(hold, holdValues);
    const one = first();
    await waitForWaiters(1, 'the first request');
    const two = second();
    await waitForWaiters(2, 'the second request');
    await holder.query(release);
    await holder.query('commit');
    return await Promise.all([one, two]);
  } finally {
    await holder.query('rollback').catch(() => undefined);
    await holder.end();
  }
}
const HOLD_ROW = `select id from staff_identity where id = $1 for no key update`;
const NOTHING = `select 1`;

interface Move {
  readonly which: StaffAct;
  readonly body: unknown;
  readonly to: string;
  readonly reason: string;
}
const SUSPEND: Move = {
  which: 'suspend',
  body: { grounds: 'SAFETY_VIOLATION', reason: 'Raced with another officer' },
  to: 'SUSPENDED',
  reason: 'SUSPENDED',
};
const OFFBOARD: Move = {
  which: 'offboard',
  body: { reason: 'Raced with another officer' },
  to: 'OFFBOARDED',
  reason: 'OFFBOARDED',
};
const REACTIVATE: Move = {
  which: 'reactivate',
  body: { reason: 'Raced with another officer' },
  to: 'ACTIVE',
  reason: '',
};
const EVENT_OF: Record<StaffAct, string> = {
  suspend: 'staff.identity.suspended',
  reactivate: 'staff.identity.reactivated',
  offboard: 'staff.identity.offboarded',
};
const ALL_EVENTS = Object.values(EVENT_OF);

/** An Ops Staff member of the first hub with a password the application verifies and one live session. */
async function signedIn() {
  const staff = await routes.staffMember({
    primaryHubId: HUB_A,
    roleBundleId: BUNDLE_IDS.opsStaff,
  });
  const person = await signedInStaff(routes, staff);
  return { staff, person };
}

describe('two officers on one version (AC-STAFFADM-15)', () => {
  const PAIRS: readonly [string, Move, Move][] = [
    ['a suspension and an offboarding', SUSPEND, OFFBOARD],
    ['two offboardings', OFFBOARD, OFFBOARD],
    ['two suspensions', SUSPEND, SUSPEND],
  ];

  // Break caught: two acts that both commit on one version (a person who is suspended and offboarded at once), a loser that is not a conflict, a second set of ended sessions or events, or a deadlock between the two (the identity's lock is taken first by each, after the
  // set's, so none can form).
  it.each(PAIRS)(
    '%s: exactly one is accepted, the other is STATE_CONFLICT, with no deadlock',
    async (_name, first, second) => {
      for (let round = 0; round < 5; round += 1) {
        const { staff, person } = await signedIn();
        const id = staff.row.id;
        const version = await versionOf(seniorA, id);
        const [one, two] = await Promise.all([
          act(seniorA, id, first.which, first.body, version),
          act(seniorB, id, second.which, second.body, version),
        ]);
        const outcomes = [one, two].map((response) => outcomeOf(response));
        expect(outcomes.filter(([status]) => status === 200)).toHaveLength(1);
        expect(
          outcomes.filter(([status, code]) => status === 409 && code === 'STATE_CONFLICT'),
        ).toHaveLength(1);
        const winner = one.status === 200 ? first : second;
        expect((await storedOf(routes, id))?.status).toBe(winner.to);
        // One event for the accepted act and none for the other, and one session ended once, with the winner's reason.
        expect(
          (await eventsOf(routes, id, ...ALL_EVENTS)).map((event) => event.event_code),
        ).toEqual([EVENT_OF[winner.which]]);
        const sessions = await sessionsOf(routes, id);
        expect(sessions.map((row) => [row.id, row.termination_reason])).toEqual([
          [person.sessionId, winner.reason],
        ]);
        expect(await liveSessionsOf(routes, id)).toEqual([]);
      }
    },
  );
});

describe('two officers on one suspended person (AC-STAFFADM-15, S9.32)', () => {
  // The pairs that start from a person who is suspended: the lift against an offboarding, and two lifts. With the pairs above they are every pair of the three acts that two officers can meet on one version.
  const PAIRS: readonly [string, Move, Move][] = [
    ['a reactivation and an offboarding', REACTIVATE, OFFBOARD],
    ['two reactivations', REACTIVATE, REACTIVATE],
  ];

  // Break caught: a lift and an offboarding that both commit on one version (a person brought back and closed at once), two lifts that both commit, a loser that is not a conflict, a second event, a session or a trusted browser the lift gave back, or a deadlock between the two.
  it.each(PAIRS)(
    '%s: exactly one is accepted, the other is STATE_CONFLICT, with no deadlock',
    async (_name, first, second) => {
      for (let round = 0; round < 5; round += 1) {
        const { staff, person } = await signedIn();
        const id = staff.row.id;
        // The person is suspended first, by the real act (which ends the session they hold), and both officers then read the version that stands.
        const suspended = await act(
          seniorA,
          id,
          SUSPEND.which,
          SUSPEND.body,
          await versionOf(seniorA, id),
        );
        expect(suspended.status).toBe(200);
        const version = await versionOf(seniorA, id);
        const [one, two] = await Promise.all([
          act(seniorA, id, first.which, first.body, version),
          act(seniorB, id, second.which, second.body, version),
        ]);
        const outcomes = [one, two].map((response) => outcomeOf(response));
        expect(outcomes.filter(([status]) => status === 200)).toHaveLength(1);
        expect(
          outcomes.filter(([status, code]) => status === 409 && code === 'STATE_CONFLICT'),
        ).toHaveLength(1);
        const winner = one.status === 200 ? first : second;
        expect((await storedOf(routes, id))?.status).toBe(winner.to);
        // The suspension and the one accepted act, and nothing the loser wrote; the one session ended once, by the suspension, and no lift gave it back.
        expect(
          (await eventsOf(routes, id, ...ALL_EVENTS)).map((event) => event.event_code),
        ).toEqual([EVENT_OF.suspend, EVENT_OF[winner.which]]);
        expect(
          (await sessionsOf(routes, id)).map((row) => [row.id, row.termination_reason]),
        ).toEqual([[person.sessionId, 'SUSPENDED']]);
        expect(await liveSessionsOf(routes, id)).toEqual([]);
      }
    },
  );
});

/**
 * The Platform Admins of this database are exactly `count` new ones: every earlier one leaves the Platform Admin's bundle, so what the last-administrator rule sees is what the test arranged. **Each signs
 * in with the authenticator it holds**, as a Platform Admin does, so each counts as an administrator who can sign in (the last-administrator rule since 7 December 2026).
 */
async function administrators(count: number): Promise<Actor[]> {
  await routes.admin.query(
    `update staff_identity set role_bundle_id = $1
      where exists (select 1 from role_bundle_grant g where g.bundle_id = staff_identity.role_bundle_id and g.permission_key = 'staff.mfa.reset' and g.tier = 'P')`,
    [BUNDLE_IDS.opsStaff],
  );
  const made: Actor[] = [];
  for (let index = 0; index < count; index += 1) {
    const administrator = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    const factor = await insertFactor(routes.admin, factorRow(administrator.identity.id));
    await activateFactor(routes.admin, factor.id);
    made.push(administrator);
  }
  return made;
}

describe('two Platform Admins suspend each other at once (D-09-08)', () => {
  // Break caught: both suspended (the platform left with none who can reset a factor or recover a credential), the loser's decision let through on the session it came from, or a pair of acts that wait for each other. The lock on the set of administrators serializes the two: the one that
  // is served second finds that the first has ended the session it came from, and is refused as the session it is (`SESSION_INVALID`), before the last-administrator rule has anything to say: a suspended officer decides nothing.
  it('is decided one way: one is suspended, the other is refused as an ended session, and one Platform Admin remains', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [a, b] = (await administrators(2)) as [Actor, Actor];
      const [versionB, versionA] = [
        await versionOf(a, b.identity.id),
        await versionOf(b, a.identity.id),
      ];
      const [one, two] = await Promise.all([
        act(a, b.identity.id, 'suspend', SUSPEND.body, versionB),
        act(b, a.identity.id, 'suspend', SUSPEND.body, versionA),
      ]);
      const outcomes = [one, two].map((response) => outcomeOf(response));
      expect(outcomes.filter(([status]) => status === 200)).toHaveLength(1);
      const loser = one.status === 200 ? two : one;
      expect(outcomeOf(loser)).toEqual([401, 'SESSION_INVALID']);
      const active = await routes.rows<{ n: string }>(
        `select count(*)::text as n from staff_identity where id = any($1::uuid[]) and status = 'ACTIVE'`,
        [[a.identity.id, b.identity.id]],
      );
      expect(active[0]?.n).toBe('1');
    }
  });
});

describe('an officer who is ended while a decision of theirs waits for the lock, with three administrators', () => {
  const SET = `select pg_advisory_lock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;
  const UNSET = `select pg_advisory_unlock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;

  /** Three administrators, so that the last-administrator rule can decide nothing: what the test finds is the officer's own standing, and an Ops Staff member who has really signed in as the target. */
  async function scene() {
    const [a, b, c] = (await administrators(3)) as [Actor, Actor, Actor];
    const { staff: target, person } = await signedIn();
    return { a, b, c, target, person, targetVersion: await versionOf(a, target.row.id) };
  }

  const ACTS: readonly [string, Move][] = [
    ['a suspension', SUSPEND],
    ['an offboarding', OFFBOARD],
  ];

  // Break caught (the order of the lock and the standing of the officer): a decision submitted by an officer who another officer suspends while it waits for the lock on the set of administrators, which goes on to change the person it was about, on the authority of a session that had
  // ended. The last-administrator rule cannot stop it here (two other administrators remain), so only the officer's own standing under the locks does.
  it.each(ACTS)(
    '%s decided by an officer who is suspended first, while it waits for the lock on the set of administrators: the target is untouched and no standing event of it is written',
    async (_name, move) => {
      const { a, b, target, person, targetVersion } = await scene();
      const versionOfA = await versionOf(b, a.identity.id);
      // The suspension of the officer is started and seen waiting first, the officer's own decision second: they are served in that order.
      const [suspended, decided] = await ordered(
        SET,
        UNSET,
        () => act(b, a.identity.id, 'suspend', SUSPEND.body, versionOfA),
        () => act(a, target.row.id, move.which, move.body, targetVersion),
      );

      expect(outcomeOf(suspended)).toEqual([200, undefined]);
      expect(outcomeOf(decided)).toEqual([401, 'SESSION_INVALID']);
      expect((await storedOf(routes, target.row.id))?.status).toBe('ACTIVE');
      expect(await liveSessionsOf(routes, target.row.id)).toEqual([person.sessionId]);
      expect(await eventsOf(routes, target.row.id, ...ALL_EVENTS)).toEqual([]);
      // The officer is what the other officer made them: suspended, with no session, by one event.
      expect((await storedOf(routes, a.identity.id))?.status).toBe('SUSPENDED');
      expect(await liveSessionsOf(routes, a.identity.id)).toEqual([]);
      expect(await eventsOf(routes, a.identity.id, 'staff.identity.suspended')).toHaveLength(1);
    },
  );

  // Break caught: a decision that was served first and committed, undone or refused because of what came after it. The order decides, and the two outcomes are both the product's.
  it.each(ACTS)(
    '%s decided by the same officer, served first: it commits, and the suspension of the officer that follows changes nothing already done',
    async (_name, move) => {
      const { a, b, target, targetVersion } = await scene();
      const versionOfA = await versionOf(b, a.identity.id);
      const [decided, suspended] = await ordered(
        SET,
        UNSET,
        () => act(a, target.row.id, move.which, move.body, targetVersion),
        () => act(b, a.identity.id, 'suspend', SUSPEND.body, versionOfA),
      );

      expect(outcomeOf(decided)).toEqual([200, undefined]);
      expect(outcomeOf(suspended)).toEqual([200, undefined]);
      expect((await storedOf(routes, target.row.id))?.status).toBe(move.to);
      expect(
        (await eventsOf(routes, target.row.id, ...ALL_EVENTS)).map((event) => event.actor_id),
      ).toEqual([a.identity.id]);
      expect((await storedOf(routes, a.identity.id))?.status).toBe('SUSPENDED');
    },
  );

  // Break caught: the standing of the officer judged once, before the wait for the lock of the person (a reactivation takes no lock on the set: its wait is the person's own row, and the officer can be suspended during it).
  it('a reactivation that waits for the person’s row, decided by an officer who is suspended meanwhile: the person stays suspended and no event is written', async () => {
    const { a, b, c, target } = await scene();
    // Suspended by the third administrator through the route, so that the person's session ends with it, as it does in the product: the database-wide invariant of the sign-in races holds for every person this file makes.
    expect(outcomeOf(await actNow(c, target.row.id, 'suspend', SUSPEND.body))).toEqual([
      200,
      undefined,
    ]);
    const version = await versionOf(a, target.row.id);
    const versionOfA = await versionOf(b, a.identity.id);
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(HOLD_ROW, [target.row.id]);
      const decided = act(a, target.row.id, 'reactivate', { reason: 'Cleared' }, version);
      await waitForWaiters(1, 'the reactivation');
      // The officer is suspended while the reactivation waits for the row: that request does not wait for anything the reactivation holds.
      expect(outcomeOf(await act(b, a.identity.id, 'suspend', SUSPEND.body, versionOfA))).toEqual([
        200,
        undefined,
      ]);
      await holder.query('commit');

      expect(outcomeOf(await decided)).toEqual([401, 'SESSION_INVALID']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await holder.end();
    }
    expect((await storedOf(routes, target.row.id))?.status).toBe('SUSPENDED');
    expect(await eventsOf(routes, target.row.id, 'staff.identity.reactivated')).toEqual([]);
  });

  // Break caught: the same gap in a rider's standing (its acts wait for the rider's row, and an officer can be suspended during the wait): a suspension of a rider decided on the authority of a session that had ended.
  it('a rider’s suspension that waits for the rider’s row, decided by an officer who is suspended meanwhile: the rider stays active and no event is written', async () => {
    const { a, b } = await scene();
    const rider = await insertRider(routes.admin, riderRow({ status: 'ACTIVE', hubId: HUB_A }));
    const version = await riderEtagOf(a, rider.id);
    const versionOfA = await versionOf(b, a.identity.id);
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(`select id from rider_identity where id = $1 for no key update`, [
        rider.id,
      ]);
      const decided = riderAct(
        a,
        rider.id,
        'suspend',
        { grounds: 'SAFETY_VIOLATION', reason: 'Raced with another officer' },
        version,
      );
      await waitForWaiters(1, 'the rider’s suspension');
      expect(outcomeOf(await act(b, a.identity.id, 'suspend', SUSPEND.body, versionOfA))).toEqual([
        200,
        undefined,
      ]);
      await holder.query('commit');

      expect(outcomeOf(await decided)).toEqual([401, 'SESSION_INVALID']);
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await holder.end();
    }
    expect(
      (
        await routes.rows<{ status: string }>(`select status from rider_identity where id = $1`, [
          rider.id,
        ])
      )[0]?.status,
    ).toBe('ACTIVE');
    expect(await riderEventsOf(routes, rider.id, 'staff.rider.suspended')).toEqual([]);
  });
});

describe('the succession against the suspension of a successor, in both orders (migration 0164: the lock on the set of administrators)', () => {
  const SET = `select pg_advisory_lock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;
  const UNSET = `select pg_advisory_unlock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;

  async function scene() {
    await routes.admin.query(
      `update staff_identity set role_bundle_id = $1
        where exists (select 1 from role_bundle_grant g where g.bundle_id = staff_identity.role_bundle_id and g.permission_key = 'staff.mfa.reset' and g.tier = 'P')`,
      [BUNDLE_IDS.opsStaff],
    );
    const boot1 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
    const boot2 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
    const first = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    const second = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    for (const successor of [first, second]) {
      const factor = await insertFactor(routes.admin, factorRow(successor.identity.id));
      await activateFactor(routes.admin, factor.id);
      // Each has signed in with its password and a code on the credential and the authenticator it holds now.
      await consumedChallenge(routes.admin, successor.identity.id);
    }
    return { boot1, boot2, first, second };
  }

  // Break caught: a succession judged on a set that a suspension changes before it commits (the retirement of a bootstrap administrator against a successor who is suspended in the same instant), an order the lock does not make, or a deadlock.
  it.each(['the offboarding first', 'the suspension first'] as const)(
    '%s: the outcome follows the order',
    async (order) => {
      const { boot1, boot2, first } = await scene();
      const versionBoot = await versionOf(boot2, boot1.identity.id);
      const versionFirst = await versionOf(boot2, first.identity.id);
      const offboard = () => act(boot2, boot1.identity.id, 'offboard', OFFBOARD.body, versionBoot);
      const suspend = () => act(boot2, first.identity.id, 'suspend', SUSPEND.body, versionFirst);
      const [one, two] =
        order === 'the offboarding first'
          ? await ordered(SET, UNSET, offboard, suspend)
          : await ordered(SET, UNSET, suspend, offboard);
      const offboarded = order === 'the offboarding first' ? one : two;
      const suspended = order === 'the offboarding first' ? two : one;

      expect(outcomeOf(suspended)).toEqual([200, undefined]);
      if (order === 'the offboarding first') {
        // The retirement was judged while both successors were proven and committed; the suspension that followed changes nothing already done.
        expect(outcomeOf(offboarded)).toEqual([200, undefined]);
        expect((await storedOf(routes, boot1.identity.id))?.status).toBe('OFFBOARDED');
      } else {
        // The suspension committed first, so the retirement found one proven successor: it names the condition and writes nothing.
        expect([
          offboarded.status,
          codeOf(offboarded),
          (offboarded.json() as { details?: { rule?: string } }).details?.rule,
        ]).toEqual([409, 'STATE_CONFLICT', 'bootstrap_successor_not_ready']);
        expect((await storedOf(routes, boot1.identity.id))?.status).toBe('ACTIVE');
        expect(await eventsOf(routes, boot1.identity.id, 'auth.bootstrap.succeeded')).toEqual([]);
      }
    },
  );
});

describe('a sign-in racing an act, in both orders', () => {
  const ACTS: readonly [string, Move][] = [
    ['a suspension', SUSPEND],
    ['an offboarding', OFFBOARD],
  ];
  const ORDERS = ['the sign-in first', 'the act first'] as const;

  async function raced(order: (typeof ORDERS)[number], move: Move) {
    const staff = await routes.staffMember({
      primaryHubId: HUB_A,
      roleBundleId: BUNDLE_IDS.opsStaff,
    });
    const id = staff.row.id;
    const version = await versionOf(seniorA, id);
    const startSignIn = () =>
      routes.opsBrowser().post(SIGN_IN, { email: staff.row.workEmail, password: staff.password });
    const startAct = () => act(seniorA, id, move.which, move.body, version);
    const [a, b] =
      order === 'the sign-in first'
        ? await ordered(HOLD_ROW, NOTHING, startSignIn, startAct, [id])
        : await ordered(HOLD_ROW, NOTHING, startAct, startSignIn, [id]);
    return {
      id,
      sign: order === 'the sign-in first' ? a : b,
      acted: order === 'the sign-in first' ? b : a,
    };
  }

  // Break caught: a session that outlives the act (a sign-in that commits first and is not ended by the act that follows), or a session issued after the act (a sign-in that does not meet the new status).
  it.each(ACTS.flatMap(([name, move]) => ORDERS.map((order) => [name, move, order] as const)))(
    '%s against the sign-in, with %s ordered: no live session stands against a status that forbids one',
    async (_name, move, order) => {
      const { id, sign, acted } = await raced(order, move);
      expect(outcomeOf(acted)).toEqual([200, undefined]);
      expect((await storedOf(routes, id))?.status).toBe(move.to);
      expect(await liveSessionsOf(routes, id)).toEqual([]);
      const sessions = await sessionsOf(routes, id);
      if (order === 'the sign-in first') {
        expect(sign.status).toBe(200);
        expect(sessions.map((row) => row.termination_reason)).toEqual([move.reason]);
      } else {
        expect([sign.status, codeOf(sign)]).toEqual([422, 'INVALID_CREDENTIALS']);
        expect(sessions).toEqual([]);
      }
      // The invariant of the whole table, asked of the database and not of this person: no live session of a staff member who is not ACTIVE.
      const standing = await routes.rows<{ n: string }>(
        `select count(*)::text as n from session s join staff_identity i on i.id = s.principal_id
          where s.principal_type = 'STAFF' and s.terminated_at is null and i.status <> 'ACTIVE'`,
      );
      expect(standing[0]?.n).toBe('0');
    },
  );
});

describe('an offboarding racing a recovery, in both orders (AC-STAFFADM-10, GBT-B15)', () => {
  const NEW_PASSWORD = 'a new long staff password';
  const ORDERS = ['the recovery first', 'the offboarding first'] as const;

  async function linkFor(staff: {
    row: { workEmail: string; id: string };
  }): Promise<{ id: string; token: string }> {
    const before = (await routes.requestsOf(staff.row.id)).length;
    expect((await routes.requestRecovery('STAFF', staff.row.workEmail)).status).toBe(202);
    const requests = await routes.requestsOf(staff.row.id);
    expect(requests).toHaveLength(before + 1);
    const newest = requests[requests.length - 1];
    const message = await routes.deliveredFor(routes.admin, newest?.id ?? '');
    if (message === undefined) throw new Error('no message was queued for the link');
    return { id: newest?.id ?? '', token: message.token };
  }
  /** Moves a request's issue back in time, as if it had been issued that long ago: a second request is not issued within the minute, so the arrangement sets the guard aside, as the recovery tests do. */
  async function age(id: string, seconds: number): Promise<void> {
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `update recovery_request set issued_at = issued_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2) where id = $1`,
        [id, seconds],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
  }
  const complete = (token: string): Promise<TestResponse> =>
    routes
      .opsBrowser()
      .post('/api/v1/auth/recovery/complete', { token, new_credential: NEW_PASSWORD });

  /** What an offboarded person must hold nothing of: a live session, a pending request or setup grant, a message not yet over. */
  async function leftNothing(id: string): Promise<void> {
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    expect(
      await routes.rows(
        `select id from recovery_request where principal_id = $1 and state = 'PENDING'`,
        [id],
      ),
    ).toEqual([]);
    expect(
      await routes.rows(
        `select id from setup_grant where principal_id = $1 and state = 'PENDING'`,
        [id],
      ),
    ).toEqual([]);
    expect(
      await routes.rows(
        `select id from credential_delivery_job where principal_id = $1 and state in ('QUEUED', 'LEASED', 'RETRYABLE')`,
        [id],
      ),
    ).toEqual([]);
  }

  // Break caught: a completion that waited behind an offboarding and still sets a credential, or a completion that commits first and leaves a link, a session or a message the offboarding then fails to end.
  it.each(ORDERS)(
    'against a completion, with %s ordered: nothing usable is left, and a lock timeout leaves nothing half applied',
    async (order) => {
      const { staff } = await signedIn();
      const id = staff.row.id;
      const link = await linkFor(staff);
      await age(link.id, 61);
      await linkFor(staff);
      const before = await storedOf(routes, id);
      const version = await versionOf(seniorA, id);
      const startComplete = () => complete(link.token);
      const startOffboard = () => act(seniorA, id, 'offboard', OFFBOARD.body, version);
      const [one, two] =
        order === 'the recovery first'
          ? await ordered(HOLD_ROW, NOTHING, startComplete, startOffboard, [id])
          : await ordered(HOLD_ROW, NOTHING, startOffboard, startComplete, [id]);
      const completed = order === 'the recovery first' ? one : two;
      const offboarded = order === 'the recovery first' ? two : one;

      if (order === 'the recovery first') {
        // The completion committed first and stands: the credential changed, the sessions ended as the credential's change ends them, the other links ended. **The replacement of the credential moves the version of the record**, so the offboarding, which
        // was sent on the version read before it, is stale (`STATE_CONFLICT`, as for any other writer that got there first) and is sent again on the version the completion made: it then ends what is left.
        expect(completed.status).toBe(204);
        expect(outcomeOf(offboarded)).toEqual([409, 'STATE_CONFLICT']);
        expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
        expect(
          outcomeOf(
            await act(seniorA, id, 'offboard', OFFBOARD.body, await versionOf(seniorA, id)),
          ),
        ).toEqual([200, undefined]);
        expect((await storedOf(routes, id))?.credential_generation).toBe(
          String(Number(before?.credential_generation) + 1),
        );
      } else {
        // The offboarding committed first: the completion is refused and changes nothing.
        expect(outcomeOf(offboarded)).toEqual([200, undefined]);
        expect([completed.status, codeOf(completed)]).toEqual([422, 'RECOVERY_TOKEN_INVALID']);
        expect(await storedOf(routes, id)).toMatchObject({
          credential_generation: before?.credential_generation,
          status: 'OFFBOARDED',
        });
      }
      expect((await storedOf(routes, id))?.status).toBe('OFFBOARDED');
      await leftNothing(id);
    },
  );

  // Break caught: a request that races an offboarding and leaves a pending request or message behind, or one that is issued after the offboarding.
  it.each(ORDERS)('against a request, with %s ordered: nothing usable is left', async (order) => {
    const { staff } = await signedIn();
    const id = staff.row.id;
    const version = await versionOf(seniorA, id);
    const startRequest = () => routes.requestRecovery('STAFF', staff.row.workEmail);
    const startOffboard = () => act(seniorA, id, 'offboard', OFFBOARD.body, version);
    const [one, two] =
      order === 'the recovery first'
        ? await ordered(HOLD_ROW, NOTHING, startRequest, startOffboard, [id])
        : await ordered(HOLD_ROW, NOTHING, startOffboard, startRequest, [id]);
    const offboarded = order === 'the recovery first' ? two : one;
    const requested = order === 'the recovery first' ? one : two;

    expect(outcomeOf(offboarded)).toEqual([200, undefined]);
    expect(requested.status).toBe(202);
    const requests = await routes.requestsOf(id);
    if (order === 'the recovery first') {
      // The request was issued, and the offboarding ended it and cancelled its message.
      expect(requests).toEqual([
        expect.objectContaining({ state: 'SUPERSEDED', job: 'CANCELLED' }),
      ]);
    } else {
      // The offboarding committed first: the request was excluded, as for an address nobody holds, and wrote no event.
      expect(requests).toEqual([]);
      expect(await eventsOf(routes, id, 'auth.recovery.requested')).toEqual([]);
    }
    await leftNothing(id);
  });
});
