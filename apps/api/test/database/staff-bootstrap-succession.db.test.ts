import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import { insertSessionRow, insertStaff, sessionRow, staffRow } from './support/identities.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import {
  actNow,
  consumedChallenge,
  eventsOf,
  liveSessionsOf,
  NEARLY_ADMINISTRATORS,
  reasonOnly,
  sessionsOf,
  storedOf,
  variantBundle,
} from './support/staff-standing.js';
import { codeOf, outcomeOf, type Actor } from './support/staff-routes.js';

/**
 * The succession of a bootstrap administrator (SLICE-009 Milestone C, S9.23: `AC-STAFFADM-11`, `-12`, `-13`; MIGRATION_AND_SEEDING.md section 3.4; the IMPLEMENTATION_PLAN section 4c obligation) against the real application and a real PostgreSQL. The claims: a bootstrap administrator
 * (`origin` `BOOTSTRAP`) is offboarded **only against two successors, each meeting five conditions answered apart and in order**: created through the maker-checker process and approved; a permanent credential established; an `ACTIVE` second factor; authentication-ready (active, **not locked out at
 * this moment**, with both); and **a completed password-and-code sign-in on the credential and the authenticator the person holds now** (a consumed challenge: a privileged session alone cannot say which credential or which authenticator it was issued on). **A successor is a Platform Admin by the two authorities
 * of recovery** (reset a factor, recover a credential), each at tier `P` for all hubs, and by no name. **The refusal names the first condition that fewer than two meet** (`STATE_CONFLICT`, `details.rule`) and writes nothing. A bootstrap identity, a person who holds less than both authorities, a pending, suspended or offboarded profile never counts.
 * **The condition is the two successors and is not multiplied by the number of bootstrap identities retired**: the same two serve both, `auth.bootstrap.succeeded` is written once for each, and neither identity is ever deleted.
 *
 * The routes kit holds **no other Platform Admin than the two bootstrap identities** while a case runs: the candidates a case arranges are moved out of the Platform Admin's bundle when it ends, so that every case is judged on its own.
 */
let routes: RecoveryRoutes;
let boot1: Actor;
let boot2: Actor;

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  boot1 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
  boot2 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
  // The bootstrap administrator who retires the other signs in with an authenticator, so it is another administrator who can sign in (the last-administrator rule, 7 December 2026) and
  // the refusals here are the succession's: it is a bootstrap identity, never a successor.
  const factor = await insertFactor(routes.admin, factorRow(boot2.identity.id));
  await activateFactor(routes.admin, factor.id);
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

/** A privileged session the administrator's own protocol would have issued, arranged for an identity that signed in a moment ago. */
const privilegedSession = (principalId: string) =>
  insertSessionRow(
    routes.admin,
    sessionRow({
      principalType: 'STAFF',
      principalId,
      bundleId: BUNDLE_IDS.platformAdmin,
      snapshot: {
        format: 1,
        name: 'Platform Admin',
        audience: 'STAFF',
        privileged: true,
        grants: [],
      },
      terminatedAt: new Date(),
      terminationReason: 'SIGNED_OUT',
    }),
  );

const activeFactor = async (principalId: string): Promise<void> => {
  const factor = await insertFactor(routes.admin, factorRow(principalId));
  await activateFactor(routes.admin, factor.id);
};

/** Every candidate a case arranged, so that a case that fails half way leaves no administrator behind for the cases after it. */
const made: string[] = [];
afterEach(async () => {
  await neutralize(made.splice(0));
});

/** What a candidate's sign-in is, for the case: the real thing, or each thing that looks like it and is not. */
type SignIn =
  | 'proven'
  | 'a privileged session only'
  | 'on a credential since replaced'
  | 'before the authenticator held now'
  | 'never completed'
  | 'none';

/** A Platform Admin arranged to meet each of the five conditions but the ones the case leaves out. */
async function candidate(
  options: {
    approved?: boolean;
    credential?: boolean;
    factor?: boolean;
    status?: string;
    signIn?: SignIn;
    /** A lock in force now, or one that has run out. */
    locked?: 'now' | 'run out';
    bundle?: string;
  } = {},
): Promise<string> {
  const approved = options.approved ?? true;
  const credential = (options.credential ?? true) && approved;
  // A person with no credential has signed in with nothing (a challenge is issued on a generation of one or more).
  const signIn = credential ? (options.signIn ?? 'proven') : 'none';
  const row = await insertStaff(
    routes.admin,
    staffRow({
      status: approved ? (options.status ?? 'ACTIVE') : 'PENDING_APPROVAL',
      primaryHubId: null,
      roleBundleId: options.bundle ?? BUNDLE_IDS.platformAdmin,
      ...(approved ? {} : { approvedBy: null }),
      ...(credential ? {} : { credentialHash: null, credentialEstablishedAt: null }),
      ...(signIn === 'on a credential since replaced' ? { credentialGeneration: 2 } : {}),
    }),
  );
  // A sign-in that preceded the authenticator the person holds now is older than it: it comes first.
  made.push(row.id);
  if (signIn === 'before the authenticator held now') {
    await consumedChallenge(routes.admin, row.id, { issuedSecondsAgo: 3600 });
  }
  if (options.factor ?? true) await activeFactor(row.id);
  if (signIn === 'proven') await consumedChallenge(routes.admin, row.id);
  if (signIn === 'on a credential since replaced') {
    await consumedChallenge(routes.admin, row.id, { generation: 1 });
  }
  if (signIn === 'never completed') {
    await consumedChallenge(routes.admin, row.id, { state: 'PENDING' });
  }
  // A sign-in that was completed issued a session, whatever credential or authenticator it was on: so the old evidence ("a privileged session exists") counts every one of these as proven and only the consumed challenge on what the person holds now tells them apart. A challenge never completed issued none.
  if (signIn !== 'none' && signIn !== 'never completed') await privilegedSession(row.id);
  if (options.locked !== undefined) {
    await routes.admin.query(
      `update staff_identity set failed_attempt_count = 5,
              locked_until = clock_timestamp() + make_interval(mins => $2::int) where id = $1`,
      [row.id, options.locked === 'now' ? 10 : -1],
    );
  }
  return row.id;
}

/** The proven successor: every condition met. */
const proven = (): Promise<string> => candidate();

/** After a case, its candidates leave the Platform Admin's bundle: they are no longer candidates, and no other case sees them. */
async function neutralize(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await routes.admin.query(
    `update staff_identity set role_bundle_id = $2 where id = any($1::uuid[])`,
    [ids, BUNDLE_IDS.opsStaff],
  );
}

const offboard = (actor: Actor, target: Actor): Promise<TestResponse> =>
  actNow(actor, target.identity.id, 'offboard', reasonOnly('Retired against its successors'));

/** What a refused offboarding must leave exactly as it was. */
async function expectUntouched(target: Actor, sessions: readonly string[]): Promise<void> {
  expect((await storedOf(routes, target.identity.id))?.status).toBe('ACTIVE');
  expect(await liveSessionsOf(routes, target.identity.id)).toEqual(sessions);
  expect(
    await eventsOf(
      routes,
      target.identity.id,
      'auth.bootstrap.succeeded',
      'staff.identity.offboarded',
    ),
  ).toEqual([]);
}

describe('a bootstrap administrator is retired only against two proven successors (AC-STAFFADM-11, -12)', () => {
  const REFUSALS: readonly (readonly [string, () => Promise<string[]>, string])[] = [
    [
      'no candidate at all',
      () => Promise.resolve<string[]>([]),
      'bootstrap_successor_not_approved',
    ],
    ['one proven candidate only', async () => [await proven()], 'bootstrap_successor_not_approved'],
    [
      'a candidate not created through the maker-checker process and approved',
      async () => [
        await proven(),
        await candidate({ approved: false, factor: false, signIn: 'none' }),
      ],
      'bootstrap_successor_not_approved',
    ],
    [
      'a candidate with no established credential',
      async () => [await proven(), await candidate({ credential: false })],
      'bootstrap_successor_no_credential',
    ],
    [
      'a candidate with no active second factor',
      async () => [await proven(), await candidate({ factor: false })],
      'bootstrap_successor_no_active_factor',
    ],
    [
      'a candidate that is not authentication-ready (suspended)',
      async () => [await proven(), await candidate({ status: 'SUSPENDED' })],
      'bootstrap_successor_not_ready',
    ],
    [
      'a candidate that is locked out of signing in at this moment',
      async () => [await proven(), await candidate({ locked: 'now' })],
      'bootstrap_successor_not_ready',
    ],
    // A lock that has run out is no lock (the sign-in judges it so): the candidate is ready, and the refusal moves on to the condition they do not meet.
    [
      'a candidate whose lock has run out, who never signed in',
      async () => [await proven(), await candidate({ locked: 'run out', signIn: 'none' })],
      'bootstrap_successor_no_sign_in',
    ],
    [
      'a candidate that never signed in through the second factor',
      async () => [await proven(), await candidate({ signIn: 'none' })],
      'bootstrap_successor_no_sign_in',
    ],
    [
      'a candidate whose only evidence is a privileged session (which cannot say which credential or authenticator it was issued on)',
      async () => [await proven(), await candidate({ signIn: 'a privileged session only' })],
      'bootstrap_successor_no_sign_in',
    ],
    [
      'a candidate whose sign-in was on a credential since replaced',
      async () => [await proven(), await candidate({ signIn: 'on a credential since replaced' })],
      'bootstrap_successor_no_sign_in',
    ],
    [
      'a candidate whose sign-in preceded the authenticator they hold now',
      async () => [
        await proven(),
        await candidate({ signIn: 'before the authenticator held now' }),
      ],
      'bootstrap_successor_no_sign_in',
    ],
    [
      'a candidate whose challenge was never completed',
      async () => [await proven(), await candidate({ signIn: 'never completed' })],
      'bootstrap_successor_no_sign_in',
    ],
  ];

  // Break caught: a condition counted by the others (a candidate missing one counted as a successor), a refusal that names another condition than the first that fewer than two meet, or an offboarding that writes before it refuses.
  it.each(REFUSALS)(
    'refuses with %s, naming the condition, and writes nothing',
    async (_name, arrange, rule) => {
      const candidates = await arrange();
      const sessions = await liveSessionsOf(routes, boot1.identity.id);
      try {
        const refused = await offboard(boot2, boot1);
        expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
          409,
          'STATE_CONFLICT',
          rule,
        ]);
        await expectUntouched(boot1, sessions);
      } finally {
        await neutralize(candidates);
      }
    },
  );

  // Break caught: a bootstrap identity, or a person who is not a Platform Admin, counted as a successor.
  it('never counts another bootstrap identity or a person who holds no Platform Admin’s grant', async () => {
    const mine = await proven();
    const senior = await routes.actor(BUNDLE_IDS.seniorOps, null);
    await activeFactor(senior.identity.id);
    const sessions = await liveSessionsOf(routes, boot1.identity.id);
    try {
      // boot2 is a bootstrap identity that is active, with a credential and sessions; the Senior Ops meets every condition but the grant: neither is the second successor.
      const refused = await offboard(boot2, boot1);
      expect([refused.status, ruleOf(refused)]).toEqual([409, 'bootstrap_successor_not_approved']);
      await expectUntouched(boot1, sessions);
    } finally {
      await neutralize([mine, senior.identity.id]);
    }
  });

  // Break caught: the refusals of the platform judged after the succession (an act on oneself told as a missing successor).
  it('judges an act on oneself before the succession', async () => {
    const refused = await offboard(boot1, boot1);
    expect([refused.status, ruleOf(refused)]).toEqual([409, 'act_on_oneself']);
  });
});

describe('only a holder of both authorities of recovery is a successor (AC-STAFFADM-11)', () => {
  // Break caught: a person counted as a successor by the one authority they hold, by a tier that is not the Platform Admin's, or by a scope that does not reach every hub (they could not reset the factor or recover the credential of the person they replace), or by the name of a role.
  it.each(NEARLY_ADMINISTRATORS)(
    'does not count a person %s, though every condition of a successor is met',
    async (_name, change) => {
      const bundle = await variantBundle(routes.admin, change);
      const mine = await proven();
      const nearly = await candidate({ bundle });
      const sessions = await liveSessionsOf(routes, boot1.identity.id);
      try {
        const refused = await offboard(boot2, boot1);
        // A person without the authority is no candidate at all: the two who are needed are not there.
        expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
          409,
          'STATE_CONFLICT',
          'bootstrap_successor_not_approved',
        ]);
        await expectUntouched(boot1, sessions);
      } finally {
        await neutralize([mine, nearly]);
      }
    },
  );
});

describe('the retirement of both bootstrap identities against the same two successors (AC-STAFFADM-11, -13)', () => {
  // Break caught: an offboarding refused once the pair of successors exists, the condition multiplied by the number of identities retired, `auth.bootstrap.succeeded` written twice or not at all, or a row deleted.
  it('accepts with two proven successors, writes auth.bootstrap.succeeded once for each identity retired, and deletes nothing', async () => {
    const first = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    const second = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    // Each has signed in with its password and a code, on the credential and the authenticator it holds now.
    for (const successor of [first, second]) {
      await activeFactor(successor.identity.id);
      await consumedChallenge(routes.admin, successor.identity.id);
    }
    const before = {
      boot1: await storedOf(routes, boot1.identity.id),
      boot2: await storedOf(routes, boot2.identity.id),
    };
    const sessionsOne = await liveSessionsOf(routes, boot1.identity.id);
    expect(sessionsOne).toHaveLength(1);

    // boot2 retires boot1: the two successors are first and second.
    const one = await offboard(boot2, boot1);
    expect(outcomeOf(one)).toEqual([200, undefined]);
    expect((await storedOf(routes, boot1.identity.id))?.status).toBe('OFFBOARDED');
    expect(
      (await sessionsOf(routes, boot1.identity.id)).map((row) => row.termination_reason),
    ).toEqual(['OFFBOARDED']);

    // A successor retires boot2: the same two serve, and the condition is not asked twice over.
    const two = await offboard(first, boot2);
    expect(outcomeOf(two)).toEqual([200, undefined]);
    expect((await storedOf(routes, boot2.identity.id))?.status).toBe('OFFBOARDED');

    for (const target of [boot1, boot2]) {
      const succeeded = await eventsOf(routes, target.identity.id, 'auth.bootstrap.succeeded');
      expect(succeeded, target.identity.id).toEqual([
        expect.objectContaining({
          enhanced: true,
          outcome: 'SUCCEEDED',
          object_type: 'StaffIdentity',
          previous_state: 'ACTIVE',
          resulting_state: 'OFFBOARDED',
        }),
      ]);
      expect(await eventsOf(routes, target.identity.id, 'staff.identity.offboarded')).toEqual([
        expect.objectContaining({
          enhanced: true,
          detail: expect.objectContaining({ bootstrap: true, ended_sessions: 1 }) as unknown,
        }),
      ]);
    }
    // Both rows remain, with the credential and the maker and checker they were seeded with: nothing is deleted, rewritten or retired but the status.
    expect(await storedOf(routes, boot1.identity.id)).toMatchObject({
      credential_hash_kept: true,
      credential_generation: before.boot1?.credential_generation,
      approved_by: before.boot1?.approved_by,
    });
    expect(await storedOf(routes, boot2.identity.id)).toMatchObject({
      credential_hash_kept: true,
      credential_generation: before.boot2?.credential_generation,
      approved_by: before.boot2?.approved_by,
    });
    const rows = await routes.rows<{ n: string }>(
      `select count(*)::text as n from staff_identity where id = any($1::uuid[])`,
      [[boot1.identity.id, boot2.identity.id]],
    );
    expect(rows[0]?.n).toBe('2');
  });

  // Break caught: a second offboarding of a retired bootstrap identity accepted, or one that writes `auth.bootstrap.succeeded` again.
  it('refuses a second offboarding and does not write the event again', async () => {
    const again = await actNow(
      await routes.actor(BUNDLE_IDS.platformAdmin, null),
      boot1.identity.id,
      'offboard',
      reasonOnly(),
    );
    expect([again.status, codeOf(again)]).toEqual([409, 'STATE_CONFLICT']);
    expect(await eventsOf(routes, boot1.identity.id, 'auth.bootstrap.succeeded')).toHaveLength(1);
  });
});
