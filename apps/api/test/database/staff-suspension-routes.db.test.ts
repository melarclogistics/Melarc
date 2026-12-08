import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import { insertStaff, staffRow } from './support/identities.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import {
  act,
  actNow,
  eventsOf,
  everythingAbout,
  liveSessionsOf,
  moreSessions,
  reasonOnly,
  rememberedBrowsers,
  sessionsOf,
  signInAgain,
  signedInStaff,
  storedOf,
  suspension,
  validBrowsersOf,
  viewOf,
  SESSION_URL,
  SPELLINGS,
} from './support/staff-standing.js';
import { HUB_A, HUB_B, codeOf, outcomeOf, versionOf, type Actor } from './support/staff-routes.js';

/**
 * `suspendStaffIdentity` and `reactivateStaffIdentity` (SLICE-009 Milestone C, S9.22: `AC-STAFFADM-01` to `-06`, `-14`) against the real application and a real PostgreSQL, with staff who have **really signed in** over HTTP. The claims: a suspension cites one of
 * **four grounds** and a reason, both judged before the record is read, by Senior Ops at the person's hub for an Ops Staff member and by a Platform Admin for anyone, **a privileged target needing a Platform Admin whatever its bundle is called**; it ends every live session as `SUSPENDED`
 * and every valid trusted browser with the cause `SUSPENDED` in the same transaction, keeps the password and the factor, and the person cannot sign in (answered as a wrong password is); **nobody suspends their own record, and the last active Platform Admin is never
 * suspended**; every other pair of a status and an act is `STATE_CONFLICT` and writes nothing. The lift is the suspension's own authority, needs a reason, **restores no session and no browser**, and lets the person sign in afresh. The offboarding is `staff-offboarding-routes.db.test.ts`'s.
 */
let routes: RecoveryRoutes;
let ops: Actor;
let senior: Actor;
let seniorB: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
  // A Platform Admin signs in with an authenticator: the one acting here can, so it counts as another administrator who can sign in (the last-administrator rule, 7 December 2026).
  await activateFactor(
    routes.admin,
    (await insertFactor(routes.admin, factorRow(admin.identity.id))).id,
  );
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

/** An Ops Staff member of the first hub with a password the application verifies, and two live sessions. */
async function opsStaffWithSessions() {
  const staff = await routes.staffMember({
    primaryHubId: HUB_A,
    roleBundleId: BUNDLE_IDS.opsStaff,
  });
  const first = await signedInStaff(routes, staff);
  const second = await signedInStaff(routes, staff);
  return { staff, first, second };
}

/** A privileged person of the first hub, signed in by the real protocol (a persona: the session is the one the issue protocol made). */
const seniorTarget = (): Promise<Actor> => routes.actor(BUNDLE_IDS.seniorOps, HUB_A);

describe('suspendStaffIdentity (AC-STAFFADM-01, -03)', () => {
  // Break caught: a suspension that leaves a session standing, ends it with another reason, touches the credential, lets the person sign in, or records the grounds nowhere an auditor can filter on.
  it('suspends with one of the four grounds and a reason: every session ends as SUSPENDED, the credential stays, and one enhanced event carries the grounds and the reason', async () => {
    const { staff, first, second } = await opsStaffWithSessions();
    const id = staff.row.id;
    const before = await storedOf(routes, id);

    const response = await actNow(
      senior,
      id,
      'suspend',
      suspension('SECURITY_BREACH', 'Shared a credential'),
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(viewOf(response)).toMatchObject({ id, status: 'SUSPENDED', primary_hub_id: HUB_A });
    expect(response.header('etag')).toBe(await versionOf(senior, id));
    expect(
      (await sessionsOf(routes, id)).map((row) => [row.id, row.termination_reason]).toSorted(),
    ).toEqual(
      [
        [first.sessionId, 'SUSPENDED'],
        [second.sessionId, 'SUSPENDED'],
      ].toSorted(),
    );
    for (const person of [first, second]) {
      const next = await person.client.get(SESSION_URL);
      expect([next.status, codeOf(next)]).toEqual([401, 'SESSION_INVALID']);
    }
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'SUSPENDED',
      credential_generation: before?.credential_generation,
      credential_hash_kept: true,
      approved_by: before?.approved_by,
    });

    expect(await eventsOf(routes, id, 'staff.identity.suspended')).toEqual([
      expect.objectContaining({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: senior.identity.id,
        object_type: 'StaffIdentity',
        responsible_hub_id: HUB_A,
        previous_state: 'ACTIVE',
        resulting_state: 'SUSPENDED',
        note: 'Shared a credential',
        before_after: { status: { before: 'ACTIVE', after: 'SUSPENDED' } },
        // What ended is counted on the event and recorded one by one in the events of the sessions and browsers themselves.
        detail: { grounds: 'SECURITY_BREACH', ended_sessions: 2, revoked_trusted_browsers: 0 },
      }),
    ]);
    const terminated = await eventsOf(routes, id, 'auth.session.terminated');
    expect(terminated.map((event) => [event.object_id, event.reason_code]).toSorted()).toEqual(
      [
        [first.sessionId, 'SUSPENDED'],
        [second.sessionId, 'SUSPENDED'],
      ].toSorted(),
    );
  });

  // Break caught: a suspended person who can sign in, or who is told they are suspended (the refusal is the answer to any wrong password, and counts nothing).
  it('cannot sign in while suspended: the answer is that of a wrong password and nothing is counted', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    const refused = await signInAgain(routes, staff);
    const wrong = await routes.opsBrowser().post('/api/v1/auth/staff/sign-in', {
      email: staff.row.workEmail,
      password: 'a password that is not theirs',
    });
    expect([refused.status, codeOf(refused)]).toEqual([wrong.status, codeOf(wrong)]);
    expect(codeOf(refused)).toBe('INVALID_CREDENTIALS');
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    expect(
      (
        await routes.rows<{ failed_attempt_count: number }>(
          `select failed_attempt_count from staff_identity where id = $1`,
          [id],
        )
      )[0]?.failed_attempt_count,
    ).toBe(0);
  });

  // Break caught: a body judged after the version or the state, so that a suspension of a stale record is told as a conflict and the officer learns nothing of the fault in what they sent.
  it('judges the body before the version: a stale version with an invalid body is the body’s refusal', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    const sessionsBefore = await liveSessionsOf(routes, id);
    const stale = '"' + 'A'.repeat(43) + '"';
    expect(outcomeOf(await act(senior, id, 'suspend', suspension('LAZINESS'), stale))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(outcomeOf(await act(senior, id, 'suspend', { reason: 'no grounds' }, stale))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcomeOf(await act(senior, id, 'suspend', suspension('SAFETY_VIOLATION', '   '), stale)),
    ).toEqual([422, 'REASON_REQUIRED']);
    expect(
      outcomeOf(await act(senior, id, 'suspend', { ...suspension(), status: 'SUSPENDED' }, stale)),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, id)).toEqual(sessionsBefore);
  });

  // Break caught: a stale or a missing version accepted, or answered with the wrong code.
  it('refuses a stale version as a conflict and a missing one as invalid, and writes nothing', async () => {
    const { staff, first } = await opsStaffWithSessions();
    const id = staff.row.id;
    const stale = '"' + 'B'.repeat(43) + '"';
    expect(outcomeOf(await act(senior, id, 'suspend', suspension(), stale))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await act(senior, id, 'suspend', suspension(), undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, id)).toContain(first.sessionId);
  });
});

describe('the authority of a standing act (AC-STAFFADM-02, -14)', () => {
  // Break caught: the tier read from a name or not at all: a Senior Ops that suspends a Senior Ops or a Platform Admin, or a Platform Admin refused.
  it('needs a Platform Admin where the target holds a privileged bundle, and a Senior Ops suffices for an Ops Staff member', async () => {
    const target = await seniorTarget();
    // A Platform Admin placed at the hub, so that it is the tier and not the hub that a Senior Ops of the hub is refused for.
    const another = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const sessionsBefore = await liveSessionsOf(routes, target.identity.id);
    expect(sessionsBefore).toHaveLength(1);

    for (const privileged of [target, another]) {
      const refused = await actNow(senior, privileged.identity.id, 'suspend', suspension(), admin);
      expect([refused.status, codeOf(refused)], privileged.identity.id).toEqual([
        403,
        'INSUFFICIENT_AUTHORITY',
      ]);
      expect((await storedOf(routes, privileged.identity.id))?.status).toBe('ACTIVE');
    }
    expect(await liveSessionsOf(routes, target.identity.id)).toEqual(sessionsBefore);

    expect(outcomeOf(await actNow(admin, target.identity.id, 'suspend', suspension()))).toEqual([
      200,
      undefined,
    ]);
    expect(outcomeOf(await actNow(admin, another.identity.id, 'suspend', suspension()))).toEqual([
      200,
      undefined,
    ]);
    expect(await liveSessionsOf(routes, target.identity.id)).toEqual([]);
  });

  // Break caught: a tier decided by a bundle's name: a privileged bundle with any other name is as privileged, and the name of a seeded bundle on a bundle that is not privileged asks nothing more.
  it('reads the tier from the bundle’s flag and never from its name', async () => {
    await routes.admin.query(
      `insert into role_bundle (id, name, audience, revision, reduction_floor, privileged) values ($1, 'Floor Lead', 'STAFF', 1, 1, true)`,
      [randomUUID().replace(/^......../, '5eed0002')],
    );
    const bundle = (
      await routes.rows<{ id: string }>(`select id from role_bundle where name = 'Floor Lead'`)
    )[0]?.id;
    const target = await routes.staffMember({ primaryHubId: HUB_A, roleBundleId: bundle ?? '' });
    const refused = await actNow(senior, target.row.id, 'suspend', suspension(), admin);
    expect([refused.status, codeOf(refused)]).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    expect(outcomeOf(await actNow(admin, target.row.id, 'suspend', suspension()))).toEqual([
      200,
      undefined,
    ]);
  });

  // Break caught: the act served to a holder of no key (Ops Staff hold none of the three) or of another hub's grant.
  it('refuses an Ops Staff caller and a Senior Ops of another hub, and writes nothing', async () => {
    const { staff, first } = await opsStaffWithSessions();
    const id = staff.row.id;
    const version = await versionOf(senior, id);
    const denied = await act(ops, id, 'suspend', suspension(), version);
    expect([denied.status, codeOf(denied)]).toEqual([403, 'PERMISSION_DENIED']);
    const elsewhere = await act(seniorB, id, 'suspend', suspension(), version);
    expect([elsewhere.status, codeOf(elsewhere)]).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, id)).toContain(first.sessionId);
  });

  // Break caught: a record that does not exist told differently from one outside the hubs (it is NOT_FOUND here).
  it('answers an identity that does not exist as not found', async () => {
    const missing = await act(
      senior,
      randomUUID(),
      'suspend',
      suspension(),
      '"' + 'C'.repeat(43) + '"',
    );
    expect([missing.status, codeOf(missing)]).toEqual([404, 'NOT_FOUND']);
  });
});

describe('every other pair of a status and an act is a conflict (AC-STAFFADM-06)', () => {
  /**
   * A person in the status given. A pending or a rejected profile never held a session; a suspended or an offboarded one is signed in first and moved by the
   * administrator past the application, so that the session it holds is the one a refusal must leave alone.
   */
  async function inStatus(status: string) {
    if (status === 'PENDING_APPROVAL' || status === 'REJECTED') {
      const staff = await routes.staffMember({
        primaryHubId: HUB_A,
        status,
        ...(status === 'PENDING_APPROVAL'
          ? { approvedBy: null, credentialHash: null, credentialEstablishedAt: null }
          : {}),
      });
      return { staff, sessions: [] as string[] };
    }
    const staff = await routes.staffMember({ primaryHubId: HUB_A });
    await signedInStaff(routes, staff);
    await routes.admin.query(`update staff_identity set status = $2 where id = $1`, [
      staff.row.id,
      status,
    ]);
    return { staff, sessions: await liveSessionsOf(routes, staff.row.id) };
  }

  // Break caught: a suspension of a person who is not active (a pending or rejected profile, one already suspended or offboarded) accepted, or one that touches a session it should not.
  it.each(['PENDING_APPROVAL', 'REJECTED', 'SUSPENDED', 'OFFBOARDED'])(
    'refuses a suspension of a person who is %s and touches no session',
    async (status) => {
      const { staff, sessions } = await inStatus(status);
      const refused = await actNow(senior, staff.row.id, 'suspend', suspension());
      expect([refused.status, codeOf(refused)]).toEqual([409, 'STATE_CONFLICT']);
      expect((await storedOf(routes, staff.row.id))?.status).toBe(status);
      expect(await liveSessionsOf(routes, staff.row.id)).toEqual(sessions);
    },
  );

  it('refuses a reactivation of a person who is not suspended', async () => {
    const { staff, first } = await opsStaffWithSessions();
    const refused = await actNow(senior, staff.row.id, 'reactivate', reasonOnly());
    expect([refused.status, codeOf(refused)]).toEqual([409, 'STATE_CONFLICT']);
    expect(await liveSessionsOf(routes, staff.row.id)).toContain(first.sessionId);
  });
});

describe('an act on oneself and the last active Platform Admin (D-09-08)', () => {
  // Break caught: a Platform Admin who suspends their own record (a lockout nobody could recover from), or a refusal that does not name its rule.
  it('refuses the officer’s own record, naming the rule, and writes nothing', async () => {
    const mine = await routes.platformAdmin();
    await routes.platformAdmin();
    const refused = await actNow(mine, mine.identity.id, 'suspend', suspension());
    expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
      409,
      'STATE_CONFLICT',
      'act_on_oneself',
    ]);
    expect((await storedOf(routes, mine.identity.id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, mine.identity.id)).toContain(mine.sessionId);
  });

  // Break caught: the refusal of one's own account judged on the text of the route and not on the account (a route that spells the identifier in capitals, which the contract accepts and the database reads as the same account, would suspend the officer who sent it).
  it.each(SPELLINGS)(
    'refuses the officer’s own record named %s, with the rule, and leaves the account, its sessions and its trusted browsers as they were',
    async (name, spell) => {
      const mine = await routes.platformAdmin();
      await routes.platformAdmin();
      const browsers = await rememberedBrowsers(routes, mine.identity.id);
      const version = await versionOf(mine, mine.identity.id);
      const named = spell(mine.identity.id);
      // A spelling the test did not change would prove nothing about the others.
      if (name !== 'in lower case') expect(named).not.toBe(mine.identity.id);

      const refused = await act(mine, named, 'suspend', suspension(), version);

      expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
        409,
        'STATE_CONFLICT',
        'act_on_oneself',
      ]);
      expect((await storedOf(routes, mine.identity.id))?.status).toBe('ACTIVE');
      expect(await liveSessionsOf(routes, mine.identity.id)).toContain(mine.sessionId);
      expect(await validBrowsersOf(routes, mine.identity.id)).toEqual(browsers);
      expect(
        await eventsOf(
          routes,
          mine.identity.id,
          'staff.identity.suspended',
          'auth.session.terminated',
          'auth.trusted_browser.revoked',
        ),
      ).toEqual([]);
    },
  );
});

describe('reactivateStaffIdentity (AC-STAFFADM-05)', () => {
  // Break caught: a reactivation that restores a session, issues one, or leaves the suspended person unable to sign in afresh; or one that writes no event of its own.
  it('makes the person active and signs nobody in: they sign in afresh, and the events say who and why', async () => {
    const { staff, first } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    const sessionsBefore = await sessionsOf(routes, id);

    const response = await actNow(
      senior,
      id,
      'reactivate',
      reasonOnly('Cleared by the hub manager'),
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(viewOf(response)).toMatchObject({ id, status: 'ACTIVE' });
    expect(await sessionsOf(routes, id)).toEqual(sessionsBefore);
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    const old = await first.client.get(SESSION_URL);
    expect([old.status, codeOf(old)]).toEqual([401, 'SESSION_INVALID']);
    expect((await signInAgain(routes, staff)).status).toBe(200);
    expect(await eventsOf(routes, id, 'staff.identity.reactivated')).toEqual([
      expect.objectContaining({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: senior.identity.id,
        previous_state: 'SUSPENDED',
        resulting_state: 'ACTIVE',
        note: 'Cleared by the hub manager',
        before_after: { status: { before: 'SUSPENDED', after: 'ACTIVE' } },
      }),
    ]);
  });

  // Break caught: a reason that is not required, or judged after the version.
  it('needs a reason, judged before the version', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    const stale = '"' + 'D'.repeat(43) + '"';
    expect(outcomeOf(await act(senior, id, 'reactivate', { reason: '' }, stale))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
    expect(outcomeOf(await act(senior, id, 'reactivate', {}, stale))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await storedOf(routes, id))?.status).toBe('SUSPENDED');
  });

  // Break caught: the lift decided by the tier of whoever suspended (a record nothing keeps), or a Senior Ops lifting a privileged person's suspension.
  it('is the suspension’s own authority: a Senior Ops lifts an Ops Staff member’s, and a privileged person’s needs a Platform Admin', async () => {
    const privileged = await seniorTarget();
    expect(outcomeOf(await actNow(admin, privileged.identity.id, 'suspend', suspension()))).toEqual(
      [200, undefined],
    );
    const refused = await actNow(senior, privileged.identity.id, 'reactivate', reasonOnly(), admin);
    expect([refused.status, codeOf(refused)]).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    expect((await storedOf(routes, privileged.identity.id))?.status).toBe('SUSPENDED');
    expect(
      outcomeOf(await actNow(admin, privileged.identity.id, 'reactivate', reasonOnly())),
    ).toEqual([200, undefined]);

    const { staff } = await opsStaffWithSessions();
    await actNow(admin, staff.row.id, 'suspend', suspension());
    expect(outcomeOf(await actNow(senior, staff.row.id, 'reactivate', reasonOnly()))).toEqual([
      200,
      undefined,
    ]);
  });

  // Break caught: a recovery of the credential that lifts a suspension (a person must not be able to reactivate themselves by recovering their password).
  it('is not undone by a recovery of the credential: a recovery lifts nothing', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    expect((await routes.requestRecovery('STAFF', staff.row.workEmail)).status).toBe(202);
    const request = (await routes.requestsOf(id)).at(-1);
    const message = await routes.deliveredFor(routes.admin, request?.id ?? '');
    const done = await routes.opsBrowser().post('/api/v1/auth/recovery/complete', {
      token: message?.token ?? '',
      new_credential: 'a new long staff password',
    });
    expect(done.status).toBe(204);
    expect((await storedOf(routes, id))?.status).toBe('SUSPENDED');
    expect(
      (await signInAgain(routes, { ...staff, password: 'a new long staff password' })).status,
    ).toBe(422);
  });
});

describe('what a suspension does to the trusted browsers (AC-STAFFADM-04)', () => {
  /** A privileged person with an active factor and two valid trusted browsers, past the application (the table's own guard admits them). */
  async function withBrowsers(): Promise<{ id: string; browsers: string[] }> {
    const target = await seniorTarget();
    const factor = await insertFactor(routes.admin, factorRow(target.identity.id));
    await activateFactor(routes.admin, factor.id);
    const browsers: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const browser = randomUUID();
      await routes.admin.query(
        `insert into trusted_browser (id, staff_identity_id, token_hash, factor_id, credential_generation, label, created_at, expires_at)
         select $1, $2, sha256(gen_random_uuid()::text::bytea), $3, credential_generation, 'Chrome on Windows', now(), now() + interval '7 days'
           from staff_identity where id = $2`,
        [browser, target.identity.id, factor.id],
      );
      browsers.push(browser);
    }
    return { id: target.identity.id, browsers };
  }
  const state = (id: string) =>
    routes.rows<{
      id: string;
      revoked_at: Date | null;
      revocation_cause: string | null;
      revoked_by: string | null;
    }>(
      `select id::text, revoked_at, revocation_cause, revoked_by::text from trusted_browser where staff_identity_id = $1 order by created_at, id`,
      [id],
    );

  // Break caught: a suspension that leaves the browsers valid (a reactivation inside the seven days would then honour them), or removes them with another cause or in no one's name.
  it('removes every valid browser with the cause SUSPENDED in the officer’s name, writes an event for each, and a reactivation brings none back', async () => {
    const { id, browsers } = await withBrowsers();
    expect(outcomeOf(await actNow(admin, id, 'suspend', suspension()))).toEqual([200, undefined]);
    expect(await state(id)).toEqual(
      browsers.map((browser): unknown =>
        expect.objectContaining({
          id: browser,
          revocation_cause: 'SUSPENDED',
          revoked_by: admin.identity.id,
        }),
      ),
    );
    const events = await eventsOf(routes, id, 'auth.trusted_browser.revoked');
    expect(events.map((event) => event.related_ids?.trusted_browser_id).toSorted()).toEqual(
      [...browsers].toSorted(),
    );
    expect(events.every((event) => event.detail?.cause === 'SUSPENDED')).toBe(true);

    expect(outcomeOf(await actNow(admin, id, 'reactivate', reasonOnly()))).toEqual([
      200,
      undefined,
    ]);
    expect((await state(id)).map((row) => row.revocation_cause)).toEqual([
      'SUSPENDED',
      'SUSPENDED',
    ]);
    const valid = await routes.rows<{ n: string }>(
      `select count(*)::text as n from trusted_browser where staff_identity_id = $1 and revoked_at is null`,
      [id],
    );
    expect(valid[0]?.n).toBe('0');
  });
});

describe('what a suspension ends is not bounded by what an audit field can list', () => {
  // Break caught: the identifiers of everything the act ended listed in one field of its event, which the writer refuses above 64 entries or 4096 bytes: a person with enough sessions (a staff member's have no cap, and an abandoned one is never marked) could then not be suspended at all, and the
  // officer would be told the platform failed while the person kept their access. The act commits whole whatever the person's history, and the event counts what ended while each session has an event of its own.
  it('suspends a person who holds more live sessions than one audit field can list, ends and records every one of them, and counts them on the event of the act', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await moreSessions(routes, id, 298);
    expect(await liveSessionsOf(routes, id)).toHaveLength(300);

    const response = await actNow(senior, id, 'suspend', suspension());

    expect(outcomeOf(response), response.text).toEqual([200, undefined]);
    expect((await storedOf(routes, id))?.status).toBe('SUSPENDED');
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    const sessions = await sessionsOf(routes, id);
    expect(sessions).toHaveLength(300);
    expect(sessions.every((row) => row.termination_reason === 'SUSPENDED')).toBe(true);
    const terminated = await eventsOf(routes, id, 'auth.session.terminated');
    expect(terminated.map((event) => event.object_id).toSorted()).toEqual(
      sessions.map((row) => row.id).toSorted(),
    );
    expect((await eventsOf(routes, id, 'staff.identity.suspended'))[0]?.detail).toEqual({
      grounds: 'SAFETY_VIOLATION',
      ended_sessions: 300,
      revoked_trusted_browsers: 0,
    });
  });
});

describe('what the acts write and never write (AC-STAFFADM-14)', () => {
  // Break caught: a credential, a hash, a link, a token or an address in an event of the act.
  it('puts no credential, token, link or address in any event about the person', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    await actNow(senior, id, 'reactivate', reasonOnly());
    const text = await everythingAbout(routes, id);
    for (const secret of [
      staff.password,
      staff.row.credentialHash ?? '',
      staff.row.workEmail,
      '@',
    ]) {
      if (secret === '') continue;
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toMatch(/argon2|token|https?:\/\//i);
  });
});

// This file's last test, because it moves every Platform Admin of the database but one out of `ACTIVE`, past the application.
describe('the last active Platform Admin (D-09-08)', () => {
  // Break caught: the last active Platform Admin suspended, which would leave nobody who can reset a factor or recover a credential. The actor is a Platform Admin whose own status the database has just moved: it holds a session and the key, and is no longer one of the active,
  // which is what the loser of two administrators suspending each other at once finds (`alone/staff-standing-concurrency.db.test.ts` proves that race with two real connections).
  it('refuses the suspension of the last active Platform Admin, naming the rule', async () => {
    const stale = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const target = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const version = await versionOf(stale, target.identity.id);
    // Every other Platform Admin of this database is moved out of `ACTIVE`, past the application: the sessions they hold stay.
    await routes.admin.query(
      `update staff_identity set status = 'SUSPENDED'
        where status = 'ACTIVE' and id <> $1
          and exists (select 1 from role_bundle_grant g where g.bundle_id = staff_identity.role_bundle_id and g.permission_key = 'staff.mfa.reset' and g.tier = 'P')`,
      [target.identity.id],
    );
    const refused = await act(stale, target.identity.id, 'suspend', suspension(), version);
    expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
      409,
      'STATE_CONFLICT',
      'last_platform_admin',
    ]);
    expect((await storedOf(routes, target.identity.id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, target.identity.id)).toContain(target.sessionId);
  });

  /** Every Platform Admin of the database but those kept moved out of `ACTIVE`, past the application (the sessions they hold stay), as the test above does. */
  const onlyActiveAdministrators = (keep: readonly string[]) =>
    routes.admin.query(
      `update staff_identity set status = 'SUSPENDED'
        where status = 'ACTIVE' and not (id = any($1::uuid[]))
          and exists (select 1 from role_bundle_grant g where g.bundle_id = staff_identity.role_bundle_id and g.permission_key = 'staff.mfa.reset' and g.tier = 'P')`,
      [keep],
    );

  // The Product Owner's ruling of 7 December 2026 (the SLICE-009 findings, item 1): another Platform Admin counts only if they can sign in, a password set and an authenticator proved. One count serves
  // the suspension, the offboarding and the demotion (`melarc.staff_standing_facts`).
  // Break caught: an administrator who never set a password, or never proved an authenticator, counted as the one who remains.
  it.each([
    ['has set no password', { credentialHash: null, credentialEstablishedAt: null }, false],
    ['holds an authenticator never proved', {}, true],
  ] as const)(
    'refuses the suspension while the only other Platform Admin %s, naming the rule',
    async (_, row, unproven) => {
      const stale = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
      const target = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
      const other = await insertStaff(
        routes.admin,
        staffRow({ roleBundleId: BUNDLE_IDS.platformAdmin, ...row }),
      );
      if (unproven) await insertFactor(routes.admin, factorRow(other.id));
      const version = await versionOf(stale, target.identity.id);
      await onlyActiveAdministrators([target.identity.id, other.id]);

      const refused = await act(stale, target.identity.id, 'suspend', suspension(), version);

      expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
        409,
        'STATE_CONFLICT',
        'last_platform_admin',
      ]);
      expect((await storedOf(routes, target.identity.id))?.status).toBe('ACTIVE');
    },
  );

  // Break caught: an administrator locked out for a few minutes not counted, though the lockout ends by itself.
  it('suspends while the only other Platform Admin can sign in, a lockout of the moment included', async () => {
    const stale = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const target = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const other = await insertStaff(
      routes.admin,
      staffRow({ roleBundleId: BUNDLE_IDS.platformAdmin }),
    );
    const factor = await insertFactor(routes.admin, factorRow(other.id));
    await activateFactor(routes.admin, factor.id);
    await routes.admin.query(
      `update staff_identity set failed_attempt_count = 5, locked_until = now() + interval '15 minutes' where id = $1`,
      [other.id],
    );
    const version = await versionOf(stale, target.identity.id);
    await onlyActiveAdministrators([target.identity.id, other.id]);

    const accepted = await act(stale, target.identity.id, 'suspend', suspension(), version);

    expect(accepted.status).toBe(200);
    expect((await storedOf(routes, target.identity.id))?.status).toBe('SUSPENDED');
  });
});
