// Runs alone: it reads the server's count of deadlocks and orders requests by the row locks they wait for, and what it judges is what the server did while several requests were in flight.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Hasher } from '../../../src/platform/auth/ports/hasher.port.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import {
  challengeOf,
  enrolledRider,
  post as postSignIn,
  requestChallenge,
  signChallenge,
  type Enrolled,
} from '../support/rider-sign-in.js';
import {
  act,
  detailOf,
  etagOf,
  eventsOf,
  hasherOf,
  liveSessionsOf,
  sessionsOf,
  storedOf,
  type Act,
} from '../support/rider-standing.js';
import {
  HUB_A,
  codeOf,
  outcomeOf,
  startStaffRoutes,
  type Actor,
  type StaffRoutes,
} from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';

/**
 * The races of a rider's standing (SLICE-009 Milestone B, S9.19; `AC-RIDER-25`, `-26`; SECURITY_DESIGN.md section 13.10a) on the real routes and two real connections, against a real PostgreSQL. **The verdict on a deadlock is the server's**
 * (`pg_stat_database.deadlocks`), read before and after: a deadlock is a specification defect for the owner, never a test to be retried.
 *
 * - **Two officers act on one rider on the same version** (`AC-RIDER-25`): **every pair of the four acts that two officers can meet on one version**, from an active rider (a suspension against an offboarding, two availability changes, a suspension against an availability
 *   change, an availability change against an offboarding, two suspensions, two offboardings) and from a suspended one (a reactivation against an offboarding, two reactivations); S9.32 added the availability change against an offboarding, the two suspensions and the two pairs from a suspended rider. **Exactly one is accepted** and the other is
 *   `STATE_CONFLICT`; the rider ends in the one status the winner made, with one set of ended sessions and one event for each accepted act.
 * - **A sign-in races each act, in both orders** (`AC-RIDER-26`): the order is made, not hoped for. The test holds the rider's row lock, starts the first request and waits until the server says it is waiting for that lock, starts the second and waits
 *   again, and only then lets the lock go, so the two are served in the order they queued. Either the sign-in commits first and the act ends its session in the same transaction as the status, or the act commits first and the sign-in is refused: **no
 *   live session ever stands against a status that forbids one**.
 */
let routes: StaffRoutes;
let hasher: Hasher;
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
  routes = await startStaffRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  hasher = hasherOf(routes);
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

interface Move {
  readonly which: Act;
  readonly body: unknown;
  /** The status the act leaves the rider in, and the termination reason of the sessions it ends. */
  readonly to: string;
  readonly reason: string;
}
const AVAILABILITY_INACTIVE: Move = {
  which: 'availability',
  body: { status: 'INACTIVE' },
  to: 'INACTIVE',
  reason: 'ADMIN_REVOKED',
};
const AVAILABILITY_TEMPORARY: Move = {
  which: 'availability',
  body: { status: 'TEMPORARILY_UNAVAILABLE' },
  to: 'TEMPORARILY_UNAVAILABLE',
  reason: 'ADMIN_REVOKED',
};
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
const EVENT_OF: Record<Act, string> = {
  availability: 'staff.rider.availability_set',
  suspend: 'staff.rider.suspended',
  reactivate: 'staff.rider.reactivated',
  offboard: 'staff.rider.offboarded',
};
const ALL_EVENTS = Object.values(EVENT_OF);

/**
 * The number of backends waiting for a lock, as the database itself reports it. **A row lock is queued in two steps**: the first request to meet the holder waits for the holder's transaction and holds the tuple lock meanwhile, so the second waits for
 * the first and not for the holder: counting the backends blocked by the holder alone would never see it. The test runs alone and its observer is the only other connection that asks, so every backend waiting for a lock is one of the requests it made.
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
    if (Date.now() > deadline) throw new Error(`${what} was not seen waiting for the rider's lock`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

describe('two officers on one version (AC-RIDER-25)', () => {
  const PAIRS: readonly [string, Move, Move][] = [
    ['a suspension and an offboarding', SUSPEND, OFFBOARD],
    ['two availability changes', AVAILABILITY_INACTIVE, AVAILABILITY_TEMPORARY],
    ['a suspension and an availability change', SUSPEND, AVAILABILITY_INACTIVE],
    ['an availability change and an offboarding', AVAILABILITY_INACTIVE, OFFBOARD],
    ['two suspensions', SUSPEND, SUSPEND],
    ['two offboardings', OFFBOARD, OFFBOARD],
  ];

  // Break caught: two acts that both commit on one version (a rider that is suspended and offboarded at once, an availability change that undoes a suspension), a loser that is not a conflict, a second set of ended sessions or events, or a deadlock between the
  // two (the rider's lock is taken first by each, so none can form).
  it.each(PAIRS)(
    '%s: exactly one is accepted, the other is STATE_CONFLICT, with no deadlock',
    async (_name, first, second) => {
      for (let round = 0; round < 5; round += 1) {
        const subject = await enrolledRider(routes, hasher);
        const id = subject.rider.id;
        const etag = await etagOf(seniorA, id);
        const [one, two] = await Promise.all([
          act(seniorA, id, first.which, first.body, etag),
          act(seniorB, id, second.which, second.body, etag),
        ]);
        const outcomes = [one, two].map((response) => outcomeOf(response));
        expect(outcomes.filter(([status]) => status === 200)).toHaveLength(1);
        expect(
          outcomes.filter(([status, code]) => status === 409 && code === 'STATE_CONFLICT'),
        ).toHaveLength(1);
        const winner = one.status === 200 ? first : second;
        // One resulting status, the winner's.
        expect((await storedOf(routes, id))?.status).toBe(winner.to);
        // One event for the accepted act and none for the other, and nothing the loser wrote.
        const events = await eventsOf(routes, id, ...ALL_EVENTS);
        expect(events.map((event) => event.event_code)).toEqual([EVENT_OF[winner.which]]);
        // Nobody is signed in, so there is nothing to end: the sets are whole (none, and one event of the act).
        expect(await liveSessionsOf(routes, id)).toEqual([]);
      }
    },
  );

  // Break caught: a pair of acts on a rider with a live session in which the session is ended twice, or not at all, or by the loser.
  it('ends a live session once, by the act that was accepted', async () => {
    for (let round = 0; round < 5; round += 1) {
      const subject = await enrolledRider(routes, hasher);
      const id = subject.rider.id;
      await signIn(subject);
      const etag = await etagOf(seniorA, id);
      const [one, two] = await Promise.all([
        act(seniorA, id, SUSPEND.which, SUSPEND.body, etag),
        act(seniorB, id, OFFBOARD.which, OFFBOARD.body, etag),
      ]);
      const winner = one.status === 200 ? SUSPEND : OFFBOARD;
      expect([one, two].filter((response) => response.status === 200)).toHaveLength(1);
      const sessions = await sessionsOf(routes, id);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.termination_reason).toBe(winner.reason);
      expect(await liveSessionsOf(routes, id)).toEqual([]);
    }
  });
});

describe('two officers on one suspended rider (AC-RIDER-25, S9.32)', () => {
  // The pairs that start from a rider who is suspended: the lift against an offboarding, and two lifts. With the pairs above they are every pair of the four acts the machine allows two officers to meet on one version.
  const PAIRS: readonly [string, Move, Move][] = [
    ['a reactivation and an offboarding', REACTIVATE, OFFBOARD],
    ['two reactivations', REACTIVATE, REACTIVATE],
  ];

  // Break caught: a lift and an offboarding that both commit on one version (a rider brought back and closed at once), two lifts that both commit, a loser that is not a conflict, a second event, or a deadlock between the two.
  it.each(PAIRS)(
    '%s: exactly one is accepted, the other is STATE_CONFLICT, with no deadlock',
    async (_name, first, second) => {
      for (let round = 0; round < 5; round += 1) {
        const subject = await enrolledRider(routes, hasher);
        const id = subject.rider.id;
        // The rider is suspended first, by the real act, and both officers then read the version that stands.
        const suspended = await act(
          seniorA,
          id,
          SUSPEND.which,
          SUSPEND.body,
          await etagOf(seniorA, id),
        );
        expect(suspended.status).toBe(200);
        const etag = await etagOf(seniorA, id);
        const [one, two] = await Promise.all([
          act(seniorA, id, first.which, first.body, etag),
          act(seniorB, id, second.which, second.body, etag),
        ]);
        const outcomes = [one, two].map((response) => outcomeOf(response));
        expect(outcomes.filter(([status]) => status === 200)).toHaveLength(1);
        expect(
          outcomes.filter(([status, code]) => status === 409 && code === 'STATE_CONFLICT'),
        ).toHaveLength(1);
        const winner = one.status === 200 ? first : second;
        expect((await storedOf(routes, id))?.status).toBe(winner.to);
        // The suspension and the one accepted act, and nothing the loser wrote.
        expect(
          (await eventsOf(routes, id, ...ALL_EVENTS)).map((event) => event.event_code),
        ).toEqual([EVENT_OF.suspend, EVENT_OF[winner.which]]);
        expect(await liveSessionsOf(routes, id)).toEqual([]);
      }
    },
  );
});

/** A sign-in from the registered handset, as it is made when the app starts a shift. */
async function signIn(subject: Enrolled): Promise<TestResponse> {
  const challenge = challengeOf(await requestChallenge(routes, subject.rider.phone));
  return postSignIn(routes, signInBody(subject, challenge));
}
function keyOf(subject: Enrolled) {
  if (subject.device === null) throw new Error('the rider has no device');
  return subject.device.key.privateKey;
}
const signInBody = (subject: Enrolled, challenge: string) => ({
  phone: subject.rider.phone,
  pin: subject.pin,
  challenge,
  device_signature: signChallenge(keyOf(subject), challenge),
  client_root_signal: 'NOT_DETECTED',
});

describe('a sign-in racing an act, in both orders (AC-RIDER-26)', () => {
  const ACTS: readonly [string, Move][] = [
    ['an availability change', AVAILABILITY_INACTIVE],
    ['a suspension', SUSPEND],
    ['an offboarding', OFFBOARD],
  ];
  const ORDERS = ['the sign-in first', 'the act first'] as const;

  /**
   * The two requests, served in the order given: the rider's row lock is held, the first request is started and seen waiting, the second is started and seen waiting, and only then is the lock released. The act's version is read before either starts and is
   * the one it acts on: a sign-in changes no fact the version holds.
   */
  async function raced(
    subject: Enrolled,
    move: Move,
    order: (typeof ORDERS)[number],
  ): Promise<{ sign: TestResponse; acted: TestResponse }> {
    const id = subject.rider.id;
    const etag = await etagOf(seniorA, id);
    const challenge = challengeOf(await requestChallenge(routes, subject.rider.phone));
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(`select id from rider_identity where id = $1 for no key update`, [id]);
      const startSignIn = () => postSignIn(routes, signInBody(subject, challenge));
      const startAct = () => act(seniorA, id, move.which, move.body, etag);
      const first = order === 'the sign-in first' ? startSignIn() : startAct();
      await waitForWaiters(1, 'the first request');
      const second = order === 'the sign-in first' ? startAct() : startSignIn();
      await waitForWaiters(2, 'the second request');
      await holder.query('commit');
      const [a, b] = await Promise.all([first, second]);
      return order === 'the sign-in first' ? { sign: a, acted: b } : { sign: b, acted: a };
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await holder.end();
    }
  }

  // Break caught: a session that outlives the act (a sign-in that commits first and is not ended by the act that follows), a session issued after the act (a sign-in that does not meet the new status), or an act that is stale because a sign-in moved the
  // version.
  it.each(ACTS.flatMap(([name, move]) => ORDERS.map((order) => [name, move, order] as const)))(
    '%s against the sign-in, with %s ordered: no live session stands against a status that forbids one',
    async (_name, move, order) => {
      const subject = await enrolledRider(routes, hasher);
      const id = subject.rider.id;

      const { sign, acted } = await raced(subject, move, order);

      expect(outcomeOf(acted)).toEqual([200, undefined]);
      expect(detailOf(acted).rider.status).toBe(move.to);
      expect((await storedOf(routes, id))?.status).toBe(move.to);
      // The status forbids a session: none is live, whichever came first.
      expect(await liveSessionsOf(routes, id)).toEqual([]);
      const sessions = await sessionsOf(routes, id);
      if (order === 'the sign-in first') {
        // The sign-in committed first and was served: its session exists and the act ended it, with the act's own reason, in the act's transaction.
        expect(sign.status).toBe(200);
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.termination_reason).toBe(move.reason);
        const terminated = await eventsOf(routes, id, 'auth.session.terminated');
        expect(terminated).toHaveLength(1);
        expect(terminated[0]?.reason_code).toBe(move.reason);
      } else {
        // The act committed first: the sign-in met a status that refuses it, issued nothing and counted nothing. It had examined the handset before it waited, so the answer is the one a status gives (a wrong credential);
        // a sign-in that examined it after the offboarding would have met a rider with no active device. Either is a refusal and neither issues a session, which is the claim.
        expect(sign.status).toBe(422);
        expect(['INVALID_CREDENTIALS', 'DEVICE_NOT_ENROLLED']).toContain(codeOf(sign));
        expect(sessions).toEqual([]);
      }
      // The invariant of the whole table, asked of the database and not of this rider: no live session of a rider who is not ACTIVE.
      const standing = await routes.rows<{ n: string }>(
        `select count(*)::text as n from session s join rider_identity r on r.id = s.principal_id
          where s.principal_type = 'RIDER' and s.terminated_at is null and r.status <> 'ACTIVE'`,
      );
      expect(standing[0]?.n).toBe('0');
    },
  );

  // Break caught: a lifting that can be raced into leaving a session (a reactivation ends nothing and restores nothing, so a sign-in after it is the rider's own and stands; one before it never existed).
  it('leaves the sign-in that follows a reactivation standing: it is the rider’s own', async () => {
    const subject = await enrolledRider(routes, hasher, { status: 'SUSPENDED' });
    const id = subject.rider.id;
    const lifted = await act(
      seniorA,
      id,
      'reactivate',
      { reason: 'Back after review' },
      await etagOf(seniorA, id),
    );
    expect(lifted.status).toBe(200);
    const sign = await signIn(subject);
    expect(sign.status).toBe(200);
    expect(await liveSessionsOf(routes, id)).toHaveLength(1);
  });
});
