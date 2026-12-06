import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import type { TestClient } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { decideNow, proposed } from './support/bundle-change.js';
import { SESSION_URL as RIDER_SESSION_URL, enrolledRider } from './support/rider-sign-in.js';
import {
  act as riderAct,
  etagOf as riderEtag,
  hasherOf,
  liveSessionsOf as liveRiderSessions,
  sessionsOf as riderSessions,
  signedIn as signedInRider,
  storedOf as storedRider,
} from './support/rider-standing.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import { HUB_A, outcomeOf, type Actor, type StaffRoutes } from './support/staff-routes.js';
import {
  SESSION_URL as STAFF_SESSION_URL,
  actNow as staffActNow,
  liveSessionsOf as liveStaffSessions,
  moreSessions,
  reasonOnly,
  sessionsOf as staffSessions,
  signedInStaff,
  storedOf as storedStaff,
  suspension,
} from './support/staff-standing.js';

/**
 * **What an act that ends someone's access leaves usable, when it succeeds** (the review of 6 December 2026, finding 7; OBSERVABILITY_AND_RECOVERY.md section 4.3f). The failure counters see an act that did not complete; **they cannot see an act that
 * returned success and overlooked a session**, because that act raises nothing. This is the check that does, made independently of the code that ends the sessions:
 *
 * - **The sessions the act is meant to end are read from the database before it, by the administrator**, and not from what the application says it ended: every live row of the person (a staff member's sessions have no cap and are not all made by a sign-in a test
 *   holds the credential of: a third of the extra rows are live and two thirds are abandoned history). The credentials the test holds are shown to be among them, so that nothing is checked that was not meant to be.
 * - **After the act, each of them is unusable**: no row of the person is live, each row that was live carries the reason of the act, and **every credential the test holds is presented to the API and answered `401 SESSION_INVALID`**: usable is what a session is
 *   answered, and a row that says it ended is not the claim.
 * - **A person with no session at all stays valid**: the act succeeds, there is nothing to end, and nothing is reported.
 *
 * The six acts are the six that end access (`IDENTITY_ACCESS_REMOVAL_ACTS`): a rider made unavailable, suspended or offboarded; a staff member suspended or offboarded; and the approval of a bundle change. The checks of the application's own tests of each act (one session, the row)
 * are not repeated; these are made on a person who holds several sessions at once and on one who holds none.
 */
let routes: RecoveryRoutes;
/** The same routes as the rider helpers take them (`StaffRoutes`): the recovery kit lacks the two shortcuts for an officer, which they never use. */
let staffRoutes: StaffRoutes;
let hasher: Hasher;
let senior: Actor;
let seniorTwo: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  staffRoutes = {
    ...routes,
    opsStaff: (hub) => routes.actor(BUNDLE_IDS.opsStaff, hub),
    seniorOps: (hub) => routes.actor(BUNDLE_IDS.seniorOps, hub),
  };
  hasher = hasherOf(staffRoutes);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorTwo = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Held {
  readonly id: string;
  /** The sessions whose credential the test holds, with the answer each gives to a request that presents it. */
  readonly credentials: readonly { readonly sessionId: string; readonly client: TestClient }[];
  /** Every session row of the person that is live now, from the database. */
  readonly live: () => Promise<string[]>;
  readonly ended: () => Promise<{ id: string; reason: string | null }[]>;
  readonly sessionUrl: string;
}

/** A staff member who has really signed in `signedCount` times, with `extra` more rows of the person's history (a third live, the rest abandoned). */
async function staffHolding(signedCount: number, extra: number): Promise<Held> {
  const staff = await routes.staffMember({
    primaryHubId: HUB_A,
    roleBundleId: BUNDLE_IDS.opsStaff,
  });
  const credentials: Held['credentials'][number][] = [];
  for (let index = 0; index < signedCount; index += 1) {
    const signed = await signedInStaff(routes, staff);
    credentials.push({ sessionId: signed.sessionId, client: signed.client });
  }
  if (extra > 0) await moreSessions(routes, staff.row.id, extra);
  return {
    id: staff.row.id,
    credentials,
    live: () => liveStaffSessions(routes, staff.row.id),
    ended: async () =>
      (await staffSessions(routes, staff.row.id)).map((row) => ({
        id: row.id,
        reason: row.termination_reason,
      })),
    sessionUrl: STAFF_SESSION_URL,
  };
}

/** A rider who has really signed in (one session at a time: a sign-in replaces the last). */
async function riderHolding(): Promise<Held> {
  const rider = await signedInRider(staffRoutes, hasher);
  const id = rider.subject.rider.id;
  return {
    id,
    credentials: [{ sessionId: rider.sessionId, client: rider.client }],
    live: () => liveRiderSessions(staffRoutes, id),
    ended: async () =>
      (await riderSessions(staffRoutes, id)).map((row) => ({
        id: row.id,
        reason: row.termination_reason,
      })),
    sessionUrl: RIDER_SESSION_URL,
  };
}

/** The postcondition of a succeeded act, judged on what the database held before it. */
async function expectNothingUsable(held: Held, before: readonly string[], reason: string) {
  // The credentials the test holds are among the sessions that were live: nothing was checked that was not meant to be.
  for (const credential of held.credentials) expect(before).toContain(credential.sessionId);
  // No row of the person is live, and every one that was live carries the reason of the act.
  expect(await held.live()).toEqual([]);
  const ended = new Map((await held.ended()).map((row) => [row.id, row.reason]));
  for (const id of before) expect(ended.get(id), id).toBe(reason);
  // And each credential the test holds is answered as an ended session is: a row that says it ended is not the claim, an answer is.
  for (const credential of held.credentials) {
    expect(outcomeOf(await credential.client.get(held.sessionUrl)), credential.sessionId).toEqual([
      401,
      'SESSION_INVALID',
    ]);
  }
}

const ACTS = [
  [
    'a rider made unavailable',
    'RIDER',
    async (held: Held) =>
      riderAct(
        senior,
        held.id,
        'availability',
        { status: 'INACTIVE' },
        await riderEtag(senior, held.id),
      ),
    'ADMIN_REVOKED',
  ],
  [
    'a rider suspended',
    'RIDER',
    async (held: Held) =>
      riderAct(senior, held.id, 'suspend', suspension(), await riderEtag(senior, held.id)),
    'SUSPENDED',
  ],
  [
    'a rider offboarded',
    'RIDER',
    async (held: Held) =>
      riderAct(senior, held.id, 'offboard', reasonOnly(), await riderEtag(senior, held.id)),
    'OFFBOARDED',
  ],
  [
    'a staff member suspended',
    'STAFF',
    (held: Held) => staffActNow(admin, held.id, 'suspend', suspension()),
    'SUSPENDED',
  ],
  [
    'a staff member offboarded',
    'STAFF',
    (held: Held) => staffActNow(admin, held.id, 'offboard', reasonOnly()),
    'OFFBOARDED',
  ],
  [
    'the approval of a bundle change',
    'STAFF',
    async (held: Held) => {
      const change = await proposed(senior, held.id, BUNDLE_IDS.finance);
      return decideNow(seniorTwo, held.id, change.id, true);
    },
    'AUTHORITY_CHANGED',
  ],
] as const;

describe('an act that ends access and succeeded leaves no session usable (the review of 6 December 2026, finding 7)', () => {
  // Break caught: an act that returns success and overlooks a session (one of several the person holds, one an older sign-in, one the history of the person keeps live): the failure counters raise nothing for it, and the person goes on working.
  it.each(ACTS)(
    '%s: every session the person held is unusable, the credentials presented are refused, and the rows say why',
    async (_name, kind, run, reason) => {
      const held = kind === 'RIDER' ? await riderHolding() : await staffHolding(3, 6);
      const before = await held.live();
      // A staff member holds the three sessions a test signed in and six more rows of history that no act has ended (two issued a minute ago, four abandoned days ago and never marked); a rider holds the one.
      expect(before).toHaveLength(kind === 'RIDER' ? 1 : 3 + 6);

      const answer = await run(held);

      expect(outcomeOf(answer)).toEqual([200, undefined]);
      await expectNothingUsable(held, before, reason);
    },
    180_000,
  );

  // Break caught: an act that refuses a person who has nothing to end, or reports one (the rule is that nothing usable remains, and a person with no session satisfies it from the start).
  it.each(ACTS)(
    '%s, for a person who holds no session: succeeds, and there is nothing to end',
    async (_name, kind, run) => {
      const held: Held =
        kind === 'RIDER'
          ? await sessionlessRider()
          : await (async () => {
              const staff = await routes.staffMember({
                primaryHubId: HUB_A,
                roleBundleId: BUNDLE_IDS.opsStaff,
              });
              return {
                id: staff.row.id,
                credentials: [],
                live: () => liveStaffSessions(routes, staff.row.id),
                ended: () => Promise.resolve([]),
                sessionUrl: STAFF_SESSION_URL,
              };
            })();
      expect(await held.live()).toEqual([]);

      const answer = await run(held);

      expect(outcomeOf(answer)).toEqual([200, undefined]);
      expect(await held.live()).toEqual([]);
      // The act did what it was for, whether or not there was a session: the person's standing (or bundle) is the act's.
      if (kind === 'RIDER') {
        expect((await storedRider(staffRoutes, held.id))?.status).not.toBe('ACTIVE');
      } else if (_name !== 'the approval of a bundle change') {
        expect((await storedStaff(routes, held.id))?.status).not.toBe('ACTIVE');
      }
    },
    180_000,
  );
});

/** A rider who has been enrolled and has never signed in. */
async function sessionlessRider(): Promise<Held> {
  const subject = await enrolledRider(staffRoutes, hasher);
  const id = subject.rider.id;
  return {
    id,
    credentials: [],
    live: () => liveRiderSessions(staffRoutes, id),
    ended: () => Promise.resolve([]),
    sessionUrl: RIDER_SESSION_URL,
  };
}
