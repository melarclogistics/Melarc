import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  activateFactor,
  factorRow,
  grantRow,
  insertFactor,
  insertGrant,
} from './support/credentials.js';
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
  SPELLINGS,
} from './support/staff-standing.js';
import { HUB_A, HUB_B, codeOf, outcomeOf, versionOf, type Actor } from './support/staff-routes.js';

/**
 * `offboardStaffIdentity` (SLICE-009 Milestone C, S9.23: `AC-STAFFADM-07` to `-09`, `-14`) against the real application and a real PostgreSQL, with staff who have **really signed in** over HTTP and a recovery link a person was **really sent**. The claims: an offboarding is
 * reasoned, immediate, terminal and **not maker-checker**, by Senior Ops at the person's hub for an Ops Staff member and by a Platform Admin for anyone and for a privileged target; **in one transaction** it ends every session (`OFFBOARDED`), removes every valid trusted browser (the cause
 * `OFFBOARDED`), supersedes every pending recovery request and setup grant and cancels the message that carries each, with its sealed payload erased, so that a link already in a message arrives dead; **nothing is deleted** (the record, its credential and its events stay); an
 * offboarded identity cannot recover (a request for it is answered as one for an unknown address, a completion of an older link is `RECOVERY_TOKEN_INVALID`, an administrator's recovery is `STATE_CONFLICT`), and a suspended one stays eligible. Nobody offboards their own record. The bootstrap administrator's
 * succession is `staff-bootstrap-succession.db.test.ts`'s, and the races of an offboarding with a recovery are `alone/staff-offboarding-race.db.test.ts`'s.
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
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

const NEW_PASSWORD = 'a new long staff password';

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

/** A recovery link the person was really sent: asked for over HTTP, and opened from the queued message the way the worker would deliver it. */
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

const completeRecovery = (token: string, password = NEW_PASSWORD): Promise<TestResponse> =>
  routes.opsBrowser().post('/api/v1/auth/recovery/complete', { token, new_credential: password });

describe('offboardStaffIdentity (AC-STAFFADM-07)', () => {
  // Break caught: an offboarding that leaves a session standing, ends it with another reason, deletes or alters the credential or the record, lets the person sign in, or records the reason nowhere.
  it('offboards at once and for good: every session ends as OFFBOARDED, nothing is deleted, the person cannot sign in, and one enhanced event carries the reason', async () => {
    const { staff, first, second } = await opsStaffWithSessions();
    const id = staff.row.id;
    const before = await storedOf(routes, id);

    const response = await actNow(senior, id, 'offboard', reasonOnly('Left the company on Friday'));

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(viewOf(response)).toMatchObject({ id, status: 'OFFBOARDED', primary_hub_id: HUB_A });
    expect(response.header('etag')).toBe(await versionOf(senior, id));
    expect(
      (await sessionsOf(routes, id)).map((row) => [row.id, row.termination_reason]).toSorted(),
    ).toEqual(
      [
        [first.sessionId, 'OFFBOARDED'],
        [second.sessionId, 'OFFBOARDED'],
      ].toSorted(),
    );
    // Nothing is deleted: the record and its credential are as they were, and only the status says the person has left.
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'OFFBOARDED',
      credential_generation: before?.credential_generation,
      credential_hash_kept: true,
      approved_by: before?.approved_by,
    });
    const refused = await signInAgain(routes, staff);
    expect([refused.status, codeOf(refused)]).toEqual([422, 'INVALID_CREDENTIALS']);

    expect(await eventsOf(routes, id, 'staff.identity.offboarded')).toEqual([
      expect.objectContaining({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: senior.identity.id,
        object_type: 'StaffIdentity',
        responsible_hub_id: HUB_A,
        previous_state: 'ACTIVE',
        resulting_state: 'OFFBOARDED',
        note: 'Left the company on Friday',
        before_after: { status: { before: 'ACTIVE', after: 'OFFBOARDED' } },
        // What it ended is counted (the two sessions of this person), never listed.
        detail: {
          bootstrap: false,
          ended_sessions: 2,
          revoked_trusted_browsers: 0,
          superseded_setup_grants: 0,
          ended_recovery_requests: 0,
          cancelled_delivery_jobs: 0,
        },
      }),
    ]);
    expect(await eventsOf(routes, id, 'auth.bootstrap.succeeded')).toEqual([]);
  });

  // Break caught: a suspended person who cannot be offboarded (the machine allows it), or one whose offboarding is recorded as from the wrong status.
  it('offboards a suspended person, recording the status they were in', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    expect(outcomeOf(await actNow(senior, id, 'offboard', reasonOnly()))).toEqual([200, undefined]);
    expect((await eventsOf(routes, id, 'staff.identity.offboarded'))[0]).toMatchObject({
      previous_state: 'SUSPENDED',
      resulting_state: 'OFFBOARDED',
    });
  });

  // Break caught: a reason that is not required or is judged after the version, or a body that carries more than a reason (a second approver, a successor).
  it('needs a reason, judged before the version, and takes nothing else', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    const stale = '"' + 'A'.repeat(43) + '"';
    expect(outcomeOf(await act(senior, id, 'offboard', { reason: '   ' }, stale))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
    expect(outcomeOf(await act(senior, id, 'offboard', {}, stale))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcomeOf(await act(senior, id, 'offboard', { reason: 'x', approver: randomUUID() }, stale)),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
  });

  // Break caught: a stale version accepted, or a missing one answered with the wrong code, or one that writes before it refuses.
  it('refuses a stale version as a conflict and a missing one as invalid, and writes nothing', async () => {
    const { staff, first } = await opsStaffWithSessions();
    const id = staff.row.id;
    const stale = '"' + 'B'.repeat(43) + '"';
    expect(outcomeOf(await act(senior, id, 'offboard', reasonOnly(), stale))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await act(senior, id, 'offboard', reasonOnly(), undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await storedOf(routes, id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, id)).toContain(first.sessionId);
  });

  // Break caught: the tier read from a name or not at all, the act served to a holder of no key or of another hub's grant.
  it('needs a Platform Admin for a privileged target, and refuses a caller with no key and a Senior Ops of another hub', async () => {
    const target = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const refused = await actNow(senior, target.identity.id, 'offboard', reasonOnly(), admin);
    expect([refused.status, codeOf(refused)]).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    expect((await storedOf(routes, target.identity.id))?.status).toBe('ACTIVE');

    const { staff, first } = await opsStaffWithSessions();
    const version = await versionOf(senior, staff.row.id);
    const denied = await act(ops, staff.row.id, 'offboard', reasonOnly(), version);
    expect([denied.status, codeOf(denied)]).toEqual([403, 'PERMISSION_DENIED']);
    const elsewhere = await act(seniorB, staff.row.id, 'offboard', reasonOnly(), version);
    expect([elsewhere.status, codeOf(elsewhere)]).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await storedOf(routes, staff.row.id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, staff.row.id)).toContain(first.sessionId);

    expect(outcomeOf(await actNow(admin, target.identity.id, 'offboard', reasonOnly()))).toEqual([
      200,
      undefined,
    ]);
  });

  // Break caught: an offboarding of a profile that is not approved, or of one that has already left (terminal), accepted; or one that touches the sessions it should not.
  it.each(['PENDING_APPROVAL', 'REJECTED', 'OFFBOARDED'])(
    'refuses an offboarding of a person who is %s',
    async (status) => {
      const staff = await routes.staffMember({
        primaryHubId: HUB_A,
        status,
        ...(status === 'PENDING_APPROVAL'
          ? { approvedBy: null, credentialHash: null, credentialEstablishedAt: null }
          : {}),
      });
      const refused = await actNow(senior, staff.row.id, 'offboard', reasonOnly());
      expect([refused.status, codeOf(refused)]).toEqual([409, 'STATE_CONFLICT']);
      expect((await storedOf(routes, staff.row.id))?.status).toBe(status);
    },
  );

  it('refuses a second offboarding and writes nothing more', async () => {
    const { staff } = await opsStaffWithSessions();
    expect(outcomeOf(await actNow(senior, staff.row.id, 'offboard', reasonOnly()))).toEqual([
      200,
      undefined,
    ]);
    const again = await actNow(senior, staff.row.id, 'offboard', reasonOnly());
    expect([again.status, codeOf(again)]).toEqual([409, 'STATE_CONFLICT']);
    expect(await eventsOf(routes, staff.row.id, 'staff.identity.offboarded')).toHaveLength(1);
  });

  // Break caught: a Platform Admin who offboards their own record (the platform would lose them for nothing), or a refusal that does not name its rule.
  it('refuses the officer’s own record, naming the rule, and writes nothing', async () => {
    const mine = await routes.platformAdmin();
    const refused = await actNow(mine, mine.identity.id, 'offboard', reasonOnly());
    expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
      409,
      'STATE_CONFLICT',
      'act_on_oneself',
    ]);
    expect((await storedOf(routes, mine.identity.id))?.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, mine.identity.id)).toContain(mine.sessionId);
  });

  // Break caught: the refusal of one's own account judged on the text of the route and not on the account (a route that spells the identifier in capitals, which the contract accepts and the database reads as the same account, would offboard the officer who sent it).
  it.each(SPELLINGS)(
    'refuses the officer’s own record named %s, with the rule, and leaves the account, its sessions and its trusted browsers as they were',
    async (name, spell) => {
      const mine = await routes.platformAdmin();
      const browsers = await rememberedBrowsers(routes, mine.identity.id);
      const version = await versionOf(mine, mine.identity.id);
      const named = spell(mine.identity.id);
      // A spelling the test did not change would prove nothing about the others.
      if (name !== 'in lower case') expect(named).not.toBe(mine.identity.id);

      const refused = await act(mine, named, 'offboard', reasonOnly(), version);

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
          'staff.identity.offboarded',
          'auth.session.terminated',
          'auth.trusted_browser.revoked',
        ),
      ).toEqual([]);
    },
  );
});

describe('everything outstanding ends in one transaction (AC-STAFFADM-08)', () => {
  /** A person holding a live session, a recovery link they were sent, and a setup grant with its queued message. */
  async function holdingEverything() {
    const { staff, first } = await opsStaffWithSessions();
    const id = staff.row.id;
    const link = await linkFor(staff);
    const grant = await insertGrant(
      routes.admin,
      grantRow({ principalId: id, purpose: 'MFA_ENROLMENT' }),
    );
    await routes.admin.query(
      `insert into credential_delivery_job (id, kind, redemption_record_type, redemption_record_id, principal_type, principal_id, channel, state,
                                            next_attempt_at, expires_at, provider_dedupe_id, payload_ciphertext, payload_nonce, payload_key_version, payload_envelope_version)
       values (gen_random_uuid(), 'SETUP_GRANT', 'SETUP_GRANT', $1, 'STAFF', $2, 'EMAIL', 'QUEUED', clock_timestamp(), clock_timestamp() + interval '30 minutes',
               'dedupe-' || gen_random_uuid()::text, '\\x01'::bytea, '\\x02'::bytea, 1, 1)`,
      [grant.id, id],
    );
    return { staff, first, link, grant };
  }
  const standing = async (id: string) => ({
    grants: await routes.rows<{ purpose: string; state: string }>(
      `select purpose, state from setup_grant where principal_id = $1 order by purpose`,
      [id],
    ),
    requests: await routes.rows<{ state: string }>(
      `select state from recovery_request where principal_id = $1`,
      [id],
    ),
    jobs: await routes.rows<{ kind: string; state: string; erased: boolean }>(
      `select kind, state, payload_ciphertext is null as erased from credential_delivery_job where principal_id = $1 order by kind`,
      [id],
    ),
  });

  // Break caught: an offboarding that leaves a link, a grant or a queued message usable, one that erases no payload, or one that leaves the old link working: the message already sent arrives as a link that is dead.
  it('ends the sessions, supersedes the grants and requests, cancels and erases the messages, and the link already sent is dead', async () => {
    const held = await holdingEverything();
    const id = held.staff.row.id;
    expect(await standing(id)).toMatchObject({
      requests: [{ state: 'PENDING' }],
      grants: [{ purpose: 'MFA_ENROLMENT', state: 'PENDING' }],
    });

    expect(outcomeOf(await actNow(senior, id, 'offboard', reasonOnly()))).toEqual([200, undefined]);

    expect(await liveSessionsOf(routes, id)).toEqual([]);
    expect(await standing(id)).toEqual({
      grants: [{ purpose: 'MFA_ENROLMENT', state: 'SUPERSEDED' }],
      requests: [{ state: 'SUPERSEDED' }],
      jobs: [
        { kind: 'RECOVERY_LINK', state: 'CANCELLED', erased: true },
        { kind: 'SETUP_GRANT', state: 'CANCELLED', erased: true },
      ],
    });
    // The link that was already in a message is refused and changes nothing.
    const before = await storedOf(routes, id);
    const late = await completeRecovery(held.link.token);
    expect([late.status, codeOf(late)]).toEqual([422, 'RECOVERY_TOKEN_INVALID']);
    expect(await storedOf(routes, id)).toEqual(before);
    expect((await signInAgain(routes, held.staff)).status).toBe(422);

    // The event of the act counts what ended, and nothing a person could use. Each grant has an event of its own (below), and each session and browser (the suspension's tests), and the requests and the messages are the rows that hold their own state (above).
    const offboarded = (await eventsOf(routes, id, 'staff.identity.offboarded'))[0];
    expect(offboarded?.detail).toEqual({
      bootstrap: false,
      ended_sessions: 2,
      revoked_trusted_browsers: 0,
      superseded_setup_grants: 1,
      ended_recovery_requests: 1,
      cancelled_delivery_jobs: 2,
    });
    expect(await eventsOf(routes, id, 'auth.setup_grant.superseded')).toEqual([
      expect.objectContaining({
        object_id: held.grant.id,
        previous_state: 'PENDING',
        resulting_state: 'SUPERSEDED',
      }),
    ]);
  });

  // Break caught: a credential, a token, a link or an address in what the audit holds about an offboarded person.
  it('puts no credential, token, link or address in any event about the person', async () => {
    const held = await holdingEverything();
    const id = held.staff.row.id;
    await actNow(senior, id, 'offboard', reasonOnly());
    const text = await everythingAbout(routes, id);
    for (const secret of [held.staff.password, held.link.token, held.staff.row.workEmail]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).not.toMatch(/argon2|https?:\/\//i);
  });

  // Break caught: an offboarding that removes another person's grant, request or message.
  it('touches nothing of any other person', async () => {
    const held = await holdingEverything();
    const other = await holdingEverything();
    const before = await standing(other.staff.row.id);
    await actNow(senior, held.staff.row.id, 'offboard', reasonOnly());
    expect(await standing(other.staff.row.id)).toEqual(before);
    expect(await liveSessionsOf(routes, other.staff.row.id)).toContain(other.first.sessionId);
  });

  // Break caught: an event that names the person as the route spelled them (the contract accepts an identifier in either case, the writer keeps a related identifier as it is given): the events of the offboarding of a person named in capitals could then not be found by the person's own identifier.
  it('names the person in one form in every event, whatever spelling the route carried', async () => {
    const held = await holdingEverything();
    const id = held.staff.row.id;
    const version = await versionOf(senior, id);

    const response = await act(senior, id.toUpperCase(), 'offboard', reasonOnly(), version);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    // The event of the grant that was superseded is about the grant and names the person only as a related identifier: it is found by the person's own identifier.
    expect(await eventsOf(routes, id, 'auth.setup_grant.superseded')).toHaveLength(1);
    const named = await routes.rows<{ n: string }>(
      `select count(*)::text as n from audit_event
        where (object_id = $1::uuid or related_ids->>'principal_id' ilike $2::text) and related_ids::text ~ '[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}'`,
      [id, id],
    );
    expect(named[0]?.n).toBe('0');
  });

  // Break caught: the identifiers of everything the act ended listed in the fields of its event, which the writer refuses above 64 entries in a list or 4096 bytes in a field (the lists together can pass the second long before any passes the first): a person with enough sessions or links could not be
  // offboarded at all, and would keep their access while the officer was told the platform failed. The act commits whole whatever the person's history; the event counts what ended, and each session, browser and setup grant has an event of its own.
  it('offboards a person who holds more live sessions than one audit field can list, with a link and a grant outstanding, and ends and records all of it', async () => {
    const held = await holdingEverything();
    const id = held.staff.row.id;
    await moreSessions(routes, id, 298);
    // A trusted browser is only ever issued to a privileged identity (the table's own guard): the person holds a privileged role for this arrangement, so a Platform Admin offboards them.
    await routes.admin.query(`update staff_identity set role_bundle_id = $2 where id = $1`, [
      id,
      BUNDLE_IDS.seniorOps,
    ]);
    await rememberedBrowsers(routes, id, 5);
    expect(await liveSessionsOf(routes, id)).toHaveLength(300);

    expect(outcomeOf(await actNow(admin, id, 'offboard', reasonOnly()))).toEqual([200, undefined]);

    expect((await storedOf(routes, id))?.status).toBe('OFFBOARDED');
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    const sessions = await sessionsOf(routes, id);
    expect(sessions).toHaveLength(300);
    expect(sessions.every((row) => row.termination_reason === 'OFFBOARDED')).toBe(true);
    expect(
      (await eventsOf(routes, id, 'auth.session.terminated'))
        .map((event) => event.object_id)
        .toSorted(),
    ).toEqual(sessions.map((row) => row.id).toSorted());
    expect(await validBrowsersOf(routes, id)).toEqual([]);
    expect(await eventsOf(routes, id, 'auth.trusted_browser.revoked')).toHaveLength(5);
    expect((await eventsOf(routes, id, 'staff.identity.offboarded'))[0]?.detail).toEqual({
      bootstrap: false,
      ended_sessions: 300,
      revoked_trusted_browsers: 5,
      superseded_setup_grants: 1,
      ended_recovery_requests: 1,
      cancelled_delivery_jobs: 2,
    });
  });
});

describe('an offboarded identity cannot recover (AC-STAFFADM-09, GBT-B15: the offboarding operation’s own half)', () => {
  /** The answer a person is given: the same for an identity that cannot recover as for an address nobody holds (the answer has no body). */
  const answerOf = (response: TestResponse) => [response.status, response.text];

  // Break caught: a request for an offboarded identity that is answered differently from one for an address nobody holds, or that makes a request, queues a message or writes an event.
  it('answers a request for the offboarded identity as one for an unknown address and writes nothing', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'offboard', reasonOnly());
    const events = async () => (await eventsOf(routes, id, 'auth.recovery.requested')).length;
    const before = { requests: (await routes.requestsOf(id)).length, events: await events() };

    const offboarded = await routes.requestRecovery('STAFF', staff.row.workEmail);
    const unknown = await routes.requestRecovery('STAFF', `nobody-${randomUUID()}@example.test`);

    expect(answerOf(offboarded)).toEqual(answerOf(unknown));
    expect({ requests: (await routes.requestsOf(id)).length, events: await events() }).toEqual(
      before,
    );
  });

  // Break caught: an administrator's recovery of an offboarded identity accepted (a link to a person who has left).
  it('refuses an administrator’s recovery of the offboarded identity', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'offboard', reasonOnly());
    const refused = await admin.client.post(
      `/api/v1/ops/staff/${id}/credential/recover`,
      { reason_code: 'CREDENTIAL_RECOVERY_ASSISTANCE' },
      { origin: 'http://127.0.0.1:5173', headers: { 'if-match': await versionOf(admin, id) } },
    );
    expect([refused.status, codeOf(refused)]).toEqual([409, 'STATE_CONFLICT']);
    expect(await routes.requestsOf(id)).toEqual([]);
  });

  // The contrast: a suspended identity stays eligible, and its recovery lifts nothing (the suspension routes test proves the second half).
  it('leaves a suspended identity eligible: its request is accepted and queues a message', async () => {
    const { staff } = await opsStaffWithSessions();
    const id = staff.row.id;
    await actNow(senior, id, 'suspend', suspension());
    const link = await linkFor(staff);
    expect((await routes.requestsOf(id)).map((request) => request.id)).toContain(link.id);
  });
});

describe('what an offboarding does to the trusted browsers (AC-STAFFADM-04, the offboarding half)', () => {
  // Break caught: an offboarding that leaves a browser valid or removes it with another cause, or in no one's name.
  it('removes every valid browser with the cause OFFBOARDED in the officer’s name and writes an event for each', async () => {
    const target = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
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
    expect(outcomeOf(await actNow(admin, target.identity.id, 'offboard', reasonOnly()))).toEqual([
      200,
      undefined,
    ]);
    const state = await routes.rows<{
      id: string;
      revocation_cause: string | null;
      revoked_by: string | null;
    }>(
      `select id::text, revocation_cause, revoked_by::text from trusted_browser where staff_identity_id = $1 order by created_at, id`,
      [target.identity.id],
    );
    expect(state).toEqual(
      browsers.map((browser): unknown =>
        expect.objectContaining({
          id: browser,
          revocation_cause: 'OFFBOARDED',
          revoked_by: admin.identity.id,
        }),
      ),
    );
    const events = await eventsOf(routes, target.identity.id, 'auth.trusted_browser.revoked');
    expect(events.map((event) => event.related_ids?.trusted_browser_id).toSorted()).toEqual(
      [...browsers].toSorted(),
    );
    expect(events.every((event) => event.detail?.cause === 'OFFBOARDED')).toBe(true);
  });
});
