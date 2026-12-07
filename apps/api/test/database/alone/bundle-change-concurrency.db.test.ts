// Runs alone: it reads the server's count of deadlocks and orders requests by the locks they wait for, and what it judges is what the server did while several requests were in flight.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import {
  bundleEventsOf,
  bundleOf,
  decide,
  historyOf,
  itemsOf,
  proposed,
  propose,
  storedChanges,
  withAuthenticator,
  type ChangeView,
} from '../support/bundle-change.js';
import { startRecoveryRoutes, type RecoveryRoutes } from '../support/recovery-routes.js';
import {
  SIGN_IN,
  act,
  eventsOf,
  liveSessionsOf,
  sessionsOf,
  signedInStaff,
  storedOf,
  variantBundle,
} from '../support/staff-standing.js';
import { HUB_A, codeOf, outcomeOf, versionOf, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';

/**
 * The races of a staff member's bundle change (SLICE-009 Milestone D, S9.30; `AC-STAFFADM-15` with an approval, the last-administrator rule of D-09-09 (g), the exact proposal and version of D-09-09 (e), and the order of the locks of migration 0168; SECURITY_DESIGN.md section 13.10a) on the real PostgreSQL. **The verdict on
 * a deadlock is the server's** (`pg_stat_database.deadlocks`), read before and after: a deadlock is a specification defect for the owner, never a test to be retried.
 *
 * - **The critical case: two active administrators, one demoted while the other is suspended or offboarded, in both orders.** The two acts are made by officers who hold the tier but are not administrators themselves, so that the last-administrator rule is what decides and not the loser's own ended session. **Only a
 *   combination that leaves an active administrator commits**: the one served first does, the other is `STATE_CONFLICT` with the rule `last_platform_admin`, and what it leaves is the account unchanged, its sessions live, no success event and no ended-session event.
 * - **Two administrators demote each other at once**: the lock on the set of administrators serializes them; the loser, whose own sessions the winner's approval ended while it waited, is refused as the session it is (`SESSION_INVALID`), and one administrator remains.
 * - **An officer whose authority ends while a decision of theirs waits** (suspended, or demoted by an approval, with three administrators so that the last-administrator rule decides nothing): the decision served after it leaves the person's change, bundle and sessions untouched and writes nothing; the decision served first commits.
 * - **Two decisions on one proposal and one version** (two approvals, an approval and a refusal), **an approval and a suspension of the person**: exactly one is accepted and the other is `STATE_CONFLICT`, with one resulting state, one set of ended sessions and no duplicate event.
 * - **Two proposals for one person at once**: one is made, the other is `STATE_CONFLICT`, and one change is open.
 * - **A sign-in racing an approval, in both orders**: no live session of the person stands on the bundle they held before the approval.
 *   The order of each race is made, not hoped for: a lock is held, the first request is started and seen waiting, the second is started and seen waiting, and only then is the lock let go, so that the two are served in the order they queued.
 */
let routes: RecoveryRoutes;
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

afterAll(async () => {
  expect(await deadlocks()).toBe(deadlocksBefore);
  await routes.stop();
});

/** The number of backends waiting for a lock, as the database itself reports it (the test runs alone, so every one is a request it made). */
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

/** Two requests served in the order given: a lock is held on a connection of its own, the first request is started and seen waiting, the second likewise, and only then is the lock released. */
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
const SET = `select pg_advisory_lock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;
const UNSET = `select pg_advisory_unlock(pg_catalog.hashtextextended('melarc.administrator_set', 0))`;
const HOLD_ROW = `select id from staff_identity where id = $1 for no key update`;
const NOTHING = `select 1`;

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

/**
 * The Platform Admins of this database are exactly `count` new ones: every earlier administrator leaves the Platform Admin's bundle, so what the last-administrator rule sees is what the test arranged.
 * **Each signs in with the authenticator it holds**, as a Platform Admin does, so each counts as an administrator who can sign in (the last-administrator rule since 7 December 2026).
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
    await withAuthenticator(routes, administrator.identity.id);
    made.push(administrator);
  }
  return made;
}

/** An officer who holds the Platform Admin's authority to act on anyone (every key at tier P, every hub) and **is not an administrator** (no authority to reset a factor): what the last-administrator rule meets when it is the rule that decides. */
async function tierHolder(): Promise<Actor> {
  const bundle = await variantBundle(routes.admin, { without: 'staff.mfa.reset' });
  return routes.actor(bundle, null);
}

/** The active administrators of the database, by the one definition. */
async function activeAdministrators(): Promise<number> {
  return Number(
    (
      await routes.admin.query<{ n: string }>(
        `select count(*)::text as n from staff_identity where status = 'ACTIVE' and melarc.is_administrator_bundle(role_bundle_id)`,
      )
    ).rows[0]?.n ?? 0,
  );
}

const APPROVE = (change: ChangeView) => ({ bundle_change_id: change.id, approved: true });
const REFUSE = (change: ChangeView) => ({ bundle_change_id: change.id, approved: false });
const SUSPEND = { grounds: 'SAFETY_VIOLATION', reason: 'Raced with an approval' };
const OFFBOARD = { reason: 'Raced with an approval' };

/** An Ops Staff member of the first hub who has really signed in. */
async function signedIn() {
  const staff = await routes.staffMember({
    primaryHubId: HUB_A,
    roleBundleId: BUNDLE_IDS.opsStaff,
  });
  const person = await signedInStaff(routes, staff);
  return { staff, id: staff.row.id, person };
}

describe('two active administrators: one demoted while the other is suspended or offboarded (D-09-09 (g))', () => {
  const ACTS = [
    ['a suspension', 'suspend', SUSPEND, 'staff.identity.suspended'],
    ['an offboarding', 'offboard', OFFBOARD, 'staff.identity.offboarded'],
  ] as const;
  const ORDERS = ['the demotion first', 'the act first'] as const;

  // Break caught: a demotion and a suspension (or an offboarding) that both commit, leaving the platform with nobody who can reset a factor or recover a credential; a loser that is not the last-administrator rule; a loser that leaves the account changed, a session ended, or any success event.
  it.each(ACTS.flatMap((act) => ORDERS.map((order) => [...act, order] as const)))(
    '%s against a demotion, with %s served: exactly one commits, the other is last_platform_admin and leaves its account as it was',
    async (_name, which, body, event, order) => {
      for (let round = 0; round < 2; round += 1) {
        const [a, b] = (await administrators(2)) as [Actor, Actor];
        const x = await tierHolder();
        const y = await tierHolder();
        // The demotion of A is proposed by Y and decided by X: neither is an administrator, so the rule is what judges.
        const change = await proposed(y, a.identity.id, BUNDLE_IDS.opsStaff);
        const versionA = await versionOf(x, a.identity.id);
        const versionB = await versionOf(y, b.identity.id);
        const demote = () => decide(x, a.identity.id, APPROVE(change), versionA);
        const standing = () => act(y, b.identity.id, which, body, versionB);
        const [first, second] =
          order === 'the demotion first'
            ? await ordered(SET, UNSET, demote, standing)
            : await ordered(SET, UNSET, standing, demote);
        const [demoted, other] = order === 'the demotion first' ? [first, second] : [second, first];

        const winner = order === 'the demotion first' ? demoted : other;
        const loser = order === 'the demotion first' ? other : demoted;
        expect(outcomeOf(winner)).toEqual([200, undefined]);
        expect([loser.status, codeOf(loser), ruleOf(loser)]).toEqual([
          409,
          'STATE_CONFLICT',
          'last_platform_admin',
        ]);
        expect(await activeAdministrators()).toBe(1);

        if (order === 'the demotion first') {
          // The demotion committed: A holds the bundle proposed and has no session; B, the loser, is as it was.
          expect(await bundleOf(routes, a.identity.id)).toBe(BUNDLE_IDS.opsStaff);
          expect((await storedChanges(routes, a.identity.id))[0]?.state).toBe('APPROVED');
          expect(await liveSessionsOf(routes, a.identity.id)).toEqual([]);
          expect((await storedOf(routes, b.identity.id))?.status).toBe('ACTIVE');
          expect(await liveSessionsOf(routes, b.identity.id)).toEqual([b.sessionId]);
          expect(await eventsOf(routes, b.identity.id, event)).toEqual([]);
        } else {
          // The act committed: B is suspended or offboarded; A, the loser, is as it was, and the change stays open.
          expect((await storedOf(routes, b.identity.id))?.status).toBe(
            which === 'suspend' ? 'SUSPENDED' : 'OFFBOARDED',
          );
          expect(await bundleOf(routes, a.identity.id)).toBe(BUNDLE_IDS.platformAdmin);
          expect((await storedChanges(routes, a.identity.id))[0]).toMatchObject({
            id: change.id,
            state: 'PROPOSED',
            approved_by: null,
          });
          expect(await liveSessionsOf(routes, a.identity.id)).toEqual([a.sessionId]);
          expect(
            await bundleEventsOf(
              routes,
              a.identity.id,
              'permission.bundle.assigned',
              'auth.session.authority_revoked',
            ),
          ).toEqual([]);
        }
      }
    },
  );

  // Break caught: the last-administrator rule refusing a change that leaves the person an administrator (a change between two bundles that both make one), or a rule that asks nothing of the bundle proposed.
  it('does not refuse a change to a bundle that is also an administrator’s, however few are active', async () => {
    const [a] = (await administrators(1)) as [Actor];
    const x = await tierHolder();
    const y = await tierHolder();
    // A copy of the Platform Admin's bundle: it holds both authorities of recovery, so the person stays the administrator they were.
    const alike = await variantBundle(routes.admin, {});
    // A role that needs an authenticator is given only to a person who holds one (finding 1 of the review of 6 December 2026): the administrator holds the one they enrolled (`administrators`), which is what this test does not judge.
    const change = await proposed(y, a.identity.id, alike);
    expect(await activeAdministrators()).toBe(1);

    const decided = await decide(
      x,
      a.identity.id,
      APPROVE(change),
      await versionOf(x, a.identity.id),
    );

    expect(outcomeOf(decided)).toEqual([200, undefined]);
    expect(await bundleOf(routes, a.identity.id)).toBe(alike);
    expect(await activeAdministrators()).toBe(1);
  });

  // Break caught: a refusal of the change (which changes no one's authority) held back by the last-administrator rule, or a demotion that is refused when it leaves an administrator.
  it('lets a refusal of the demotion, and a demotion that leaves an administrator, through whatever else is happening', async () => {
    const [a, b] = (await administrators(2)) as [Actor, Actor];
    const x = await tierHolder();
    const y = await tierHolder();
    const change = await proposed(y, a.identity.id, BUNDLE_IDS.opsStaff);
    // B is suspended first, so that A is the last administrator; a refusal of A's demotion then changes nothing and is allowed.
    expect(
      outcomeOf(await act(y, b.identity.id, 'suspend', SUSPEND, await versionOf(y, b.identity.id))),
    ).toEqual([200, undefined]);
    expect(
      outcomeOf(await decide(x, a.identity.id, APPROVE(change), await versionOf(x, a.identity.id))),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(
      outcomeOf(await decide(x, a.identity.id, REFUSE(change), await versionOf(x, a.identity.id))),
    ).toEqual([200, undefined]);
    expect(await bundleOf(routes, a.identity.id)).toBe(BUNDLE_IDS.platformAdmin);
    expect(await activeAdministrators()).toBe(1);
  });
});

describe('two administrators demote each other at once', () => {
  // Break caught: both demoted (nobody left), the loser's decision let through on the session it came from, or a pair of acts that wait for each other (the lock on the set serializes them, so none can form).
  it('is decided one way: one is demoted, the other is refused as an ended session, and one administrator remains', async () => {
    for (let round = 0; round < 3; round += 1) {
      const [a, b] = (await administrators(2)) as [Actor, Actor];
      const y = await tierHolder();
      const demoteA = await proposed(y, a.identity.id, BUNDLE_IDS.opsStaff);
      const demoteB = await proposed(y, b.identity.id, BUNDLE_IDS.opsStaff);
      const [versionOfA, versionOfB] = [
        await versionOf(y, a.identity.id),
        await versionOf(y, b.identity.id),
      ];
      const [first, second] = await ordered(
        SET,
        UNSET,
        () => decide(a, b.identity.id, APPROVE(demoteB), versionOfB),
        () => decide(b, a.identity.id, APPROVE(demoteA), versionOfA),
      );
      expect(outcomeOf(first)).toEqual([200, undefined]);
      expect(outcomeOf(second)).toEqual([401, 'SESSION_INVALID']);
      expect(await bundleOf(routes, b.identity.id)).toBe(BUNDLE_IDS.opsStaff);
      expect(await bundleOf(routes, a.identity.id)).toBe(BUNDLE_IDS.platformAdmin);
      expect((await storedChanges(routes, a.identity.id))[0]?.state).toBe('PROPOSED');
      expect(await liveSessionsOf(routes, a.identity.id)).toEqual([a.sessionId]);
      expect(await liveSessionsOf(routes, b.identity.id)).toEqual([]);
      expect(await bundleEventsOf(routes, a.identity.id, 'permission.bundle.assigned')).toEqual([]);
      expect(await activeAdministrators()).toBe(1);
    }
  });
});

describe('an officer whose authority ends while a decision of theirs waits, with three administrators', () => {
  /** Three administrators, so that the last-administrator rule can decide nothing: what the test finds is the officer's own standing. The target is an Ops Staff member who has really signed in, with a change to Finance proposed by the third. */
  async function scene() {
    const [a, b, c] = (await administrators(3)) as [Actor, Actor, Actor];
    const target = await signedIn();
    const change = await proposed(c, target.id, BUNDLE_IDS.finance);
    return { a, b, c, target, change, version: await versionOf(a, target.id) };
  }

  // Break caught (the order of the locks and the standing of the officer): a decision of an officer who another officer suspends while it waits for the lock on the set of administrators, which goes on to change the person's bundle and end their sessions on the authority of a session that had ended.
  it('a decision of an officer who is suspended first: the person’s bundle, change and sessions are untouched and nothing is written', async () => {
    const { a, b, target, change, version } = await scene();
    const versionOfA = await versionOf(b, a.identity.id);
    const [suspended, decided] = await ordered(
      SET,
      UNSET,
      () => act(b, a.identity.id, 'suspend', SUSPEND, versionOfA),
      () => decide(a, target.id, APPROVE(change), version),
    );
    expect(outcomeOf(suspended)).toEqual([200, undefined]);
    expect(outcomeOf(decided)).toEqual([401, 'SESSION_INVALID']);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]).toMatchObject({
      id: change.id,
      state: 'PROPOSED',
    });
    expect(await liveSessionsOf(routes, target.id)).toEqual([target.person.sessionId]);
    expect(
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      ),
    ).toEqual([]);
  });

  // Break caught: a decision that was served first and committed, undone or refused because of what came after it.
  it('a decision served first commits, and the suspension of the officer that follows changes nothing already done', async () => {
    const { a, b, target, change, version } = await scene();
    const versionOfA = await versionOf(b, a.identity.id);
    const [decided, suspended] = await ordered(
      SET,
      UNSET,
      () => decide(a, target.id, APPROVE(change), version),
      () => act(b, a.identity.id, 'suspend', SUSPEND, versionOfA),
    );
    expect(outcomeOf(decided)).toEqual([200, undefined]);
    expect(outcomeOf(suspended)).toEqual([200, undefined]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
    expect(
      (await bundleEventsOf(routes, target.id, 'permission.bundle.assigned')).map(
        (event) => event.actor_id,
      ),
    ).toEqual([a.identity.id]);
    expect((await storedOf(routes, a.identity.id))?.status).toBe('SUSPENDED');
  });

  // Break caught: the authority of the officer judged once, before the wait for the lock, so that an officer whose own bundle is changed (and whose sessions the approval ended) goes on to decide on the authority of the bundle they no longer hold.
  it('a decision of an officer whose own bundle is changed first: refused as the session it is, the person untouched', async () => {
    const { a, b, c, target, change, version } = await scene();
    const demotion = await proposed(c, a.identity.id, BUNDLE_IDS.opsStaff);
    const versionOfA = await versionOf(b, a.identity.id);
    const [demoted, decided] = await ordered(
      SET,
      UNSET,
      () => decide(b, a.identity.id, APPROVE(demotion), versionOfA),
      () => decide(a, target.id, APPROVE(change), version),
    );
    expect(outcomeOf(demoted)).toEqual([200, undefined]);
    expect(outcomeOf(decided)).toEqual([401, 'SESSION_INVALID']);
    expect(await bundleOf(routes, a.identity.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await sessionsOf(routes, a.identity.id)).map((row) => row.termination_reason)).toEqual([
      'AUTHORITY_CHANGED',
    ]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
    expect(await liveSessionsOf(routes, target.id)).toEqual([target.person.sessionId]);
  });
});

describe('two decisions on one proposal and one version, and an approval against a suspension of the person (AC-STAFFADM-15)', () => {
  const PAIRS = [
    ['two approvals', true, true],
    ['an approval and a refusal', true, false],
    ['a refusal and an approval', false, true],
  ] as const;

  // Break caught: two decisions that both commit on one proposal (a change both approved and refused, or approved twice with the sessions ended twice and the enhanced event written twice), a loser that is not a conflict, or a deadlock between them.
  it.each(PAIRS)(
    '%s: exactly one is accepted, the other is STATE_CONFLICT, with one resulting state and no duplicate event',
    async (_name, firstApproves, secondApproves) => {
      for (let round = 0; round < 3; round += 1) {
        const proposer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const one = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const two = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const target = await signedIn();
        const change = await proposed(proposer, target.id, BUNDLE_IDS.finance);
        const version = await versionOf(one, target.id);
        const [first, second] = await ordered(
          SET,
          UNSET,
          () =>
            decide(
              one,
              target.id,
              { bundle_change_id: change.id, approved: firstApproves },
              version,
            ),
          () =>
            decide(
              two,
              target.id,
              { bundle_change_id: change.id, approved: secondApproves },
              version,
            ),
        );
        expect(outcomeOf(first)).toEqual([200, undefined]);
        expect(outcomeOf(second)).toEqual([409, 'STATE_CONFLICT']);
        const stored = await storedChanges(routes, target.id);
        expect(stored).toHaveLength(1);
        expect(stored[0]).toMatchObject({
          state: firstApproves ? 'APPROVED' : 'REJECTED',
          approved_by: one.identity.id,
        });
        expect(await bundleOf(routes, target.id)).toBe(
          firstApproves ? BUNDLE_IDS.finance : BUNDLE_IDS.opsStaff,
        );
        expect(
          await bundleEventsOf(
            routes,
            target.id,
            'permission.bundle.assigned',
            'permission.bundle.change_refused',
          ),
        ).toHaveLength(1);
        expect(
          await bundleEventsOf(routes, target.id, 'auth.session.authority_revoked'),
        ).toHaveLength(firstApproves ? 1 : 0);
        expect((await sessionsOf(routes, target.id)).map((row) => row.termination_reason)).toEqual(
          firstApproves ? ['AUTHORITY_CHANGED'] : [null],
        );
      }
    },
  );

  const ORDERS = ['the approval first', 'the suspension first'] as const;
  // Break caught: an approval and a suspension of the person that both commit on one version, a person left in two states or with two sets of ended sessions, or a loser that is not a conflict.
  it.each(ORDERS)(
    'an approval and a suspension of the person at once, with %s: one is accepted and the person is in one resulting state',
    async (order) => {
      for (let round = 0; round < 3; round += 1) {
        const proposer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const decider = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const suspender = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
        const target = await signedIn();
        const change = await proposed(proposer, target.id, BUNDLE_IDS.finance);
        const version = await versionOf(decider, target.id);
        const approve = () => decide(decider, target.id, APPROVE(change), version);
        const suspend = () => act(suspender, target.id, 'suspend', SUSPEND, version);
        const [first, second] =
          order === 'the approval first'
            ? await ordered(SET, UNSET, approve, suspend)
            : await ordered(SET, UNSET, suspend, approve);
        expect(outcomeOf(first)).toEqual([200, undefined]);
        expect(outcomeOf(second)).toEqual([409, 'STATE_CONFLICT']);
        const reasons = (await sessionsOf(routes, target.id)).map((row) => row.termination_reason);
        if (order === 'the approval first') {
          expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
          expect((await storedOf(routes, target.id))?.status).toBe('ACTIVE');
          expect(reasons).toEqual(['AUTHORITY_CHANGED']);
          expect(await eventsOf(routes, target.id, 'staff.identity.suspended')).toEqual([]);
        } else {
          expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
          expect((await storedOf(routes, target.id))?.status).toBe('SUSPENDED');
          expect(reasons).toEqual(['SUSPENDED']);
          expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
          expect(
            await bundleEventsOf(
              routes,
              target.id,
              'permission.bundle.assigned',
              'auth.session.authority_revoked',
            ),
          ).toEqual([]);
        }
      }
    },
  );
});

describe('two proposals for one person at once', () => {
  // Break caught: two changes open for one person (the identity's lock and the table's index both hold the rule), a loser that is not a conflict, or a deadlock between the two.
  it('one is made and the other is STATE_CONFLICT, with one change open', async () => {
    for (let round = 0; round < 3; round += 1) {
      const one = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const two = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const target = await signedIn();
      const version = await versionOf(one, target.id);
      const body = (to: string) => ({ to_role_bundle_id: to, reason_code: 'ROLE_CHANGE' });
      const [first, second] = await ordered(
        HOLD_ROW,
        NOTHING,
        () => propose(one, target.id, body(BUNDLE_IDS.finance), version),
        () => propose(two, target.id, body(BUNDLE_IDS.seniorOps), version),
        [target.id],
      );
      expect(outcomeOf(first)).toEqual([200, undefined]);
      expect(outcomeOf(second)).toEqual([409, 'STATE_CONFLICT']);
      const stored = await storedChanges(routes, target.id);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        state: 'PROPOSED',
        proposed_by: one.identity.id,
        to_role_bundle_id: BUNDLE_IDS.finance,
      });
      expect(itemsOf(await historyOf(one, target.id))).toHaveLength(1);
    }
  });
});

describe('a sign-in racing an approval, in both orders', () => {
  const ORDERS = ['the sign-in first', 'the approval first'] as const;

  // Break caught: a session that outlives the approval on the bundle the person held before it (a sign-in that commits first and is not ended by the approval that follows), or a session issued after the approval from the old bundle's snapshot.
  it.each(ORDERS)(
    'with %s ordered: no live session of the person stands on the bundle they held before',
    async (order) => {
      const proposer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const decider = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const staff = await routes.staffMember({
        primaryHubId: HUB_A,
        roleBundleId: BUNDLE_IDS.opsStaff,
      });
      const id = staff.row.id;
      const change = await proposed(proposer, id, BUNDLE_IDS.finance);
      const version = await versionOf(decider, id);
      const startSignIn = () =>
        routes.opsBrowser().post(SIGN_IN, { email: staff.row.workEmail, password: staff.password });
      const startApproval = () => decide(decider, id, APPROVE(change), version);
      const [first, second] =
        order === 'the sign-in first'
          ? await ordered(HOLD_ROW, NOTHING, startSignIn, startApproval, [id])
          : await ordered(HOLD_ROW, NOTHING, startApproval, startSignIn, [id]);
      const [sign, approved] = order === 'the sign-in first' ? [first, second] : [second, first];

      expect(outcomeOf(approved)).toEqual([200, undefined]);
      expect(sign.status).toBe(200);
      expect(await bundleOf(routes, id)).toBe(BUNDLE_IDS.finance);
      const sessions = await routes.rows<{
        bundle_id: string;
        terminated_at: Date | null;
        termination_reason: string | null;
      }>(
        `select bundle_id::text, terminated_at, termination_reason from session where principal_type = 'STAFF' and principal_id = $1 order by issued_at, id`,
        [id],
      );
      expect(sessions).toHaveLength(1);
      if (order === 'the sign-in first') {
        expect(sessions[0]).toMatchObject({
          bundle_id: BUNDLE_IDS.opsStaff,
          termination_reason: 'AUTHORITY_CHANGED',
        });
      } else {
        expect(sessions[0]).toMatchObject({ bundle_id: BUNDLE_IDS.finance, terminated_at: null });
      }
      // The invariant, asked of the database and not of the sessions this test read: no live session of the person stands on a bundle other than the one they are assigned.
      const stale = await routes.rows<{ n: string }>(
        `select count(*)::text as n from session s join staff_identity i on i.id = s.principal_id
        where s.principal_type = 'STAFF' and s.principal_id = $1 and s.terminated_at is null and s.bundle_id <> i.role_bundle_id`,
        [id],
      );
      expect(stale[0]?.n).toBe('0');
    },
  );
});
