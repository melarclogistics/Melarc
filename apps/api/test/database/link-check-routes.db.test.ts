import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Sha256TokenService } from '../../src/platform/auth/crypto/sha256.token-service.adapter.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { grantRow, insertGrant, setGrantState } from './support/credentials.js';
import { insertStaff, staffRow } from './support/identities.js';
import { COMPLETE, startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import { codeOf, OPS } from './support/staff-routes.js';
import { VENDOR } from './support/vendor-routes.js';

/**
 * The three checks of a link: a link from a message is checked **when its page opens** (the Product Owner's order of 6 December 2026), and the
 * page that asks for a password or a code is never drawn for a link that cannot be used. `checkStaffCredentialSetupLink`,
 * `checkMfaReenrolmentLink` and `checkCredentialRecoveryLink` (`AC-SLICE-000-140`, `-141`, `-142`), against the real application and a real
 * PostgreSQL. Each is a **read**: it judges the link as the operation that consumes it does before it spends anything, answers `204` for a link
 * that can be used now and the consumer's own one refusal for every other (unknown, expired, used, replaced, another purpose's, another
 * surface's, or for a person who cannot take it), and **changes nothing**: the link is still good afterwards, no row moves, no event is written
 * and no message is queued. Each is limited in the bucket and under the key of the operation it stands before, so a check is no cheaper to
 * repeat than the act.
 */
const CREDENTIAL = '/api/v1/auth/staff/setup/credential';
const CREDENTIAL_CHECK = `${CREDENTIAL}/check`;
const BEGIN = '/api/v1/auth/staff/setup/mfa/begin';
const BEGIN_CHECK = `${BEGIN}/check`;
const RECOVERY_CHECK = `${COMPLETE}/check`;
const PASSWORD = 'a password to set at the first setup';
const NEW_PASSWORD = 'a new password set by recovery';
const NEW_SECRET = 'a new shared secret set by recovery';

const tokens = new Sha256TokenService();
let routes: RecoveryRoutes;

beforeAll(async () => {
  routes = await startRecoveryRoutes();
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

const withoutRequest = (response: TestResponse) => ({
  ...(response.json() as object),
  request_id: undefined,
});

const minutesFromNow = (minutes: number): Date => new Date(Date.now() + minutes * 60_000);

/**
 * What a check may not touch: the grants and the requests **and the clock of each** (when it was issued and when it ends: a check neither consumes a link
 * nor restarts its 30 minutes, the Product Owner's rule of 6 December 2026), the people, the sessions, the audit trail and the queue of messages.
 */
async function worldCounts(): Promise<Record<string, string | null>> {
  const [counts] = await rows<Record<string, string | null>>(
    `select (select count(*) from audit_event)::text as audit,
            (select count(*) from session)::text as sessions,
            (select count(*) from credential_delivery_job)::text as jobs,
            (select string_agg(state, ',' order by id) from setup_grant)::text as grants,
            (select string_agg(state, ',' order by id) from recovery_request)::text as requests,
            (select string_agg(id::text || '/' || issued_at::text || '/' || coalesce(expires_at::text, '-'), ',' order by id) from setup_grant)::text as grant_clock,
            (select string_agg(id::text || '/' || issued_at::text || '/' || expires_at::text, ',' order by id) from recovery_request)::text as request_clock,
            (select string_agg(credential_generation::text, ',' order by id) from staff_identity)::text as generations`,
  );
  return counts ?? {};
}

interface ArrangedGrant {
  readonly token: string;
  readonly grantId: string;
  readonly staffId: string;
}

interface GrantOptions {
  readonly purpose?: 'STAFF_CREDENTIAL_SETUP' | 'BOOTSTRAP_SETUP' | 'MFA_REENROLMENT';
  readonly state?: 'CONSUMED' | 'SUPERSEDED' | 'EXPIRED';
  /** The grant's lifetime has passed (it is issued forty minutes ago and expired ten minutes ago). */
  readonly lapsed?: boolean;
  readonly status?: string;
  /** The person already holds a password; a re-enrolment is for such a person, a first-password link for one who does not. */
  readonly withPassword?: boolean;
}

/** A `PENDING` grant of `purpose` for a staff member as its message would carry it, moved to `state` or lapsed when the test says so. */
async function arrangeGrant(options: GrantOptions = {}): Promise<ArrangedGrant> {
  const purpose = options.purpose ?? 'STAFF_CREDENTIAL_SETUP';
  const withPassword = options.withPassword ?? purpose === 'MFA_REENROLMENT';
  const status = options.status ?? 'ACTIVE';
  const staff = await insertStaff(
    routes.admin,
    withPassword
      ? staffRow({ status })
      : staffRow({ status, credentialHash: null, credentialEstablishedAt: null }),
  );
  const issued = tokens.issue();
  const grant = await insertGrant(
    routes.admin,
    grantRow({
      principalId: staff.id,
      purpose,
      tokenHash: Buffer.from(issued.hash),
      ...(purpose === 'MFA_REENROLMENT' ? { episodeId: randomUUID() } : {}),
      ...(options.lapsed === true
        ? { issuedAt: minutesFromNow(-40), expiresAt: minutesFromNow(-10) }
        : {}),
    }),
  );
  if (options.state !== undefined) await setGrantState(routes.admin, grant.id, options.state);
  return { token: issued.token, grantId: grant.id, staffId: staff.id };
}

const grantStates = (grantId: string) =>
  rows(`select state from setup_grant where id = $1`, [grantId]);

type Arrange = () => Promise<{ readonly token: string }>;

const unknownToken: Arrange = () => Promise.resolve({ token: tokens.issue().token });

describe('the check of a first-password link (checkStaffCredentialSetupLink, AC-SLICE-000-140)', () => {
  const check = (token: string, origin?: string | null) =>
    routes
      .opsBrowser()
      .post(CREDENTIAL_CHECK, { setup_token: token }, origin === undefined ? {} : { origin });
  const act = (token: string) =>
    routes.opsBrowser().post(CREDENTIAL, { setup_token: token, password: PASSWORD });

  // Break caught: a check that cannot tell a good link from a bad one, answers with a body or a cookie, or lets a browser keep the answer.
  it('answers 204 with no body, no cookie and no caching for a link that can be used now', async () => {
    const grant = await arrangeGrant();

    const answer = await check(grant.token);

    expect([answer.status, answer.text, answer.setCookies]).toEqual([204, '', []]);
    expect(answer.header('cache-control')).toBe('no-store');
  });

  // Break caught: a check that spends the link or writes a row, an event or a message: opening a page would use up what it is checking.
  it('changes nothing, and the same link still sets the password afterwards', async () => {
    const grant = await arrangeGrant();
    const before = await worldCounts();

    for (let time = 0; time < 3; time += 1) expect((await check(grant.token)).status).toBe(204);

    expect(await worldCounts()).toEqual(before);
    expect(await grantStates(grant.grantId)).toEqual([{ state: 'PENDING' }]);
    expect((await act(grant.token)).status).toBe(200);
  });

  // Break caught: a check that judges less than the act does (an expiry it forgets, a state it ignores, a person it does not look at), so
  // that a page opens for a link which the very next request refuses.
  it.each<[string, Arrange]>([
    ['an unknown token', unknownToken],
    ['a grant that lapsed', () => arrangeGrant({ lapsed: true })],
    ['a grant marked expired', () => arrangeGrant({ lapsed: true, state: 'EXPIRED' })],
    ['a grant already used', () => arrangeGrant({ state: 'CONSUMED' })],
    ['a grant replaced by a newer one', () => arrangeGrant({ state: 'SUPERSEDED' })],
    ['a grant of another purpose', () => arrangeGrant({ purpose: 'MFA_REENROLMENT' })],
    ['a grant for a suspended person', () => arrangeGrant({ status: 'SUSPENDED' })],
    ['a grant for a person who already has a password', () => arrangeGrant({ withPassword: true })],
  ])(
    'refuses %s as the one SETUP_GRANT_INVALID, as the act that follows would',
    async (_label, arrange) => {
      const grant = await arrange();

      const checked = await check(grant.token);
      const acted = await act(grant.token);

      expect([checked.status, codeOf(checked)]).toEqual([422, 'SETUP_GRANT_INVALID']);
      expect([acted.status, codeOf(acted)]).toEqual([422, 'SETUP_GRANT_INVALID']);
      expect(withoutRequest(checked)).toEqual(withoutRequest(acted));
    },
  );

  // Break caught: an answer that says which way a link was dead (an unknown token, a used link, a suspended person), which would tell a
  // stranger which links exist or had been used.
  it('gives the same answer, word for word, for every link that cannot be used', async () => {
    const answers = [
      await check(tokens.issue().token),
      await check((await arrangeGrant({ lapsed: true })).token),
      await check((await arrangeGrant({ state: 'CONSUMED' })).token),
      await check((await arrangeGrant({ status: 'SUSPENDED' })).token),
    ];

    expect(new Set(answers.map((answer) => JSON.stringify(withoutRequest(answer)))).size).toBe(1);
    expect(new Set(answers.map((answer) => answer.status))).toEqual(new Set([422]));
  });

  // Break caught: the bootstrap secret, which never expires, refused by a check that knows only the ordinary grant.
  it('accepts the bootstrap secret, which the first-password operation serves (AC-SLICE-000-92)', async () => {
    const grant = await arrangeGrant({ purpose: 'BOOTSTRAP_SETUP' });

    expect((await check(grant.token)).status).toBe(204);
    expect(await grantStates(grant.grantId)).toEqual([{ state: 'PENDING' }]);
  });

  // Break caught: a check that answers a request from a page that is not the Ops Portal's, or one with no origin.
  it('is held to the Ops origin before the token is examined', async () => {
    const grant = await arrangeGrant();

    for (const origin of [null, 'https://evil.example', VENDOR]) {
      const refused = await check(grant.token, origin);
      expect([refused.status, codeOf(refused)], String(origin)).toEqual([
        403,
        'CSRF_VALIDATION_FAILED',
      ]);
    }
    expect((await check(grant.token, OPS)).status).toBe(204);
  });

  // Break caught: a body that is not closed (a member naming a person or a password), a missing token, or a token that is not text.
  it('refuses a body the contract does not describe', async () => {
    for (const body of [{}, { setup_token: 7 }, { setup_token: 'x', password: PASSWORD }, null]) {
      const refused = await routes.opsBrowser().post(CREDENTIAL_CHECK, body);
      expect([refused.status, codeOf(refused)], JSON.stringify(body)).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
  });

  // Break caught: a check with no limit, a free way to try tokens; or one with a key that is not the act's, which leaves the act's own
  // budget untouched by it.
  it('shares the budget of the act it stands before: ten a minute for one link (AC-SLICE-000-125)', async () => {
    const grant = await arrangeGrant();

    for (let time = 0; time < 10; time += 1) expect((await check(grant.token)).status).toBe(204);
    const eleventh = await check(grant.token);
    const acted = await act(grant.token);

    expect([eleventh.status, codeOf(eleventh)]).toEqual([429, 'RATE_LIMITED']);
    expect([acted.status, codeOf(acted)]).toEqual([429, 'RATE_LIMITED']);
    // Another link has a key of its own.
    expect((await check((await arrangeGrant()).token)).status).toBe(204);
  });
});

describe('the check of an authenticator link (checkMfaReenrolmentLink, AC-SLICE-000-141)', () => {
  const check = (token: string, client: TestClient = routes.opsBrowser()) =>
    client.post(BEGIN_CHECK, { setup_token: token });
  const act = (token: string) => routes.opsBrowser().post(BEGIN, { setup_token: token });

  it('answers 204 for a link that can be used now, changes nothing, and leaves it good for the act', async () => {
    const grant = await arrangeGrant({ purpose: 'MFA_REENROLMENT' });
    const before = await worldCounts();

    const answers = [await check(grant.token), await check(grant.token)];

    expect(answers.map((answer) => [answer.status, answer.text, answer.setCookies])).toEqual([
      [204, '', []],
      [204, '', []],
    ]);
    expect(answers[0]?.header('cache-control')).toBe('no-store');
    expect(await worldCounts()).toEqual(before);
    expect(await grantStates(grant.grantId)).toEqual([{ state: 'PENDING' }]);
    expect((await act(grant.token)).status).toBe(200);
  });

  it.each<[string, Arrange]>([
    ['an unknown token', unknownToken],
    ['a grant that lapsed', () => arrangeGrant({ purpose: 'MFA_REENROLMENT', lapsed: true })],
    ['a grant already used', () => arrangeGrant({ purpose: 'MFA_REENROLMENT', state: 'CONSUMED' })],
    [
      'a grant replaced by a newer one',
      () => arrangeGrant({ purpose: 'MFA_REENROLMENT', state: 'SUPERSEDED' }),
    ],
    [
      'a first-password grant (another purpose)',
      () => arrangeGrant({ purpose: 'STAFF_CREDENTIAL_SETUP' }),
    ],
    [
      'a grant for a suspended person',
      () => arrangeGrant({ purpose: 'MFA_REENROLMENT', status: 'SUSPENDED' }),
    ],
  ])(
    'refuses %s as the one SETUP_GRANT_INVALID, as the act that follows would',
    async (_label, arrange) => {
      const grant = await arrange();

      const checked = await check(grant.token);
      const acted = await act(grant.token);

      expect([checked.status, codeOf(checked)]).toEqual([422, 'SETUP_GRANT_INVALID']);
      expect([acted.status, codeOf(acted)]).toEqual([422, 'SETUP_GRANT_INVALID']);
      expect(withoutRequest(checked)).toEqual(withoutRequest(acted));
    },
  );

  it('is held to the Ops origin, and to a body the contract describes', async () => {
    const grant = await arrangeGrant({ purpose: 'MFA_REENROLMENT' });

    const foreign = await check(grant.token, routes.surfaceOf('VENDOR'));
    const nowhere = await routes
      .opsBrowser()
      .post(BEGIN_CHECK, { setup_token: grant.token }, { origin: null });
    expect([foreign.status, codeOf(foreign)]).toEqual([403, 'CSRF_VALIDATION_FAILED']);
    expect([nowhere.status, codeOf(nowhere)]).toEqual([403, 'CSRF_VALIDATION_FAILED']);
    for (const body of [{}, { setup_token: 7 }, { setup_token: grant.token, extra: 1 }, null]) {
      const refused = await routes.opsBrowser().post(BEGIN_CHECK, body);
      expect([refused.status, codeOf(refused)], JSON.stringify(body)).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
    expect(await grantStates(grant.grantId)).toEqual([{ state: 'PENDING' }]);
  });

  it('shares the budget of the act it stands before: ten a minute for one link', async () => {
    const grant = await arrangeGrant({ purpose: 'MFA_REENROLMENT' });

    for (let time = 0; time < 10; time += 1) expect((await check(grant.token)).status).toBe(204);
    const eleventh = await check(grant.token);
    const acted = await act(grant.token);

    expect([eleventh.status, codeOf(eleventh)]).toEqual([429, 'RATE_LIMITED']);
    expect([acted.status, codeOf(acted)]).toEqual([429, 'RATE_LIMITED']);
  });
});

describe('the check of a recovery link (checkCredentialRecoveryLink, AC-SLICE-000-142)', () => {
  /** Asks for a link for a principal through the operation and returns its token, as the message carries it; a new link must be issued. */
  async function linkFor(
    type: 'STAFF' | 'VENDOR',
    identifier: string,
    principalId: string,
  ): Promise<{ id: string; token: string }> {
    const before = (await routes.requestsOf(principalId)).length;
    expect((await routes.requestRecovery(type, identifier)).status).toBe(202);
    const requests = await routes.requestsOf(principalId);
    expect(requests).toHaveLength(before + 1);
    const newest = requests[requests.length - 1];
    const message = await routes.deliveredFor(routes.admin, newest?.id ?? '');
    if (message === undefined) throw new Error('no message was queued for the link');
    return { id: newest?.id ?? '', token: message.token };
  }

  /** Moves a request's issue back in time, as if it had been issued that long ago: the arrangement sets the guard aside. */
  async function age(id: string, seconds: number): Promise<void> {
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `update recovery_request set issued_at = issued_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2)
          where id = $1`,
        [id, seconds],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
  }

  const check = (token: string, client: TestClient = routes.opsBrowser()) =>
    client.post(RECOVERY_CHECK, { token });
  const complete = (token: string, newCredential = NEW_PASSWORD, client = routes.opsBrowser()) =>
    client.post(COMPLETE, { token, new_credential: newCredential });

  // Break caught (the Product Owner's rule of 6 December 2026: a check neither consumes the link nor restarts the clock): a snapshot that does not see the
  // lifetime of a link, so that a check that moved a link's 30 minutes would pass as one that changed nothing.
  it('is held to a snapshot that sees the lifetime of a grant and of a recovery request move', async () => {
    const grant = await arrangeGrant();
    const staff = await routes.staffMember();
    const link = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    const before = await worldCounts();

    // The administrator moves the end of a grant (a grant keeps everything but its state, so the table's own triggers are set aside for the one statement).
    await routes.admin.query('alter table setup_grant disable trigger user');
    try {
      await routes.admin.query(
        `update setup_grant set expires_at = expires_at + interval '1 minute' where id = $1`,
        [grant.grantId],
      );
    } finally {
      await routes.admin.query('alter table setup_grant enable trigger user');
    }
    const grantMoved = await worldCounts();
    expect(grantMoved.grant_clock).not.toBe(before.grant_clock);
    expect(grantMoved.request_clock).toBe(before.request_clock);

    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `update recovery_request set expires_at = expires_at + interval '1 minute' where id = $1`,
        [link.id],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    expect((await worldCounts()).request_clock).not.toBe(grantMoved.request_clock);
  });

  it('answers 204 for a link that can be used now, changes nothing, and leaves it good for the completion', async () => {
    const staff = await routes.staffMember();
    const link = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    const before = await worldCounts();

    const answers = [await check(link.token), await check(link.token)];

    expect(answers.map((answer) => [answer.status, answer.text, answer.setCookies])).toEqual([
      [204, '', []],
      [204, '', []],
    ]);
    expect(answers[0]?.header('cache-control')).toBe('no-store');
    expect(await worldCounts()).toEqual(before);
    expect(await rows(`select state from recovery_request where id = $1`, [link.id])).toEqual([
      { state: 'PENDING' },
    ]);
    expect((await complete(link.token)).status).toBe(204);
  });

  // Break caught: a check that judges less than the completion does, or answers each way a link can be dead in its own words.
  it('refuses a malformed, unknown, expired, consumed and superseded link alike, as the completion would', async () => {
    const staff = await routes.staffMember();
    const first = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    await age(first.id, 61);
    const second = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    // The second completes, which consumes it and supersedes the first.
    expect((await complete(second.token)).status).toBe(204);
    const other = await routes.staffMember();
    const lapsed = await linkFor('STAFF', other.row.workEmail, other.row.id);
    await age(lapsed.id, 31 * 60);

    const answers: TestResponse[] = [];
    for (const token of [
      'not a token at all',
      randomBytes(32).toString('base64url'),
      lapsed.token,
      second.token,
      first.token,
    ]) {
      const checked = await check(token);
      const completed = await complete(token, 'yet another password');
      expect([checked.status, codeOf(checked)], token).toEqual([422, 'RECOVERY_TOKEN_INVALID']);
      expect(withoutRequest(checked), token).toEqual(withoutRequest(completed));
      answers.push(checked);
    }

    const [firstAnswer] = answers;
    if (firstAnswer === undefined) throw new Error('no answer was given');
    for (const answer of answers) {
      expect(withoutRequest(answer)).toEqual(withoutRequest(firstAnswer));
    }
  });

  // Break caught: a link judged by its state alone, so that a person offboarded since is still sent to a page that cannot finish.
  it('refuses the link of a person who was offboarded since, as the completion does', async () => {
    const staff = await routes.staffMember();
    const link = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    await routes.admin.query(`update staff_identity set status = 'OFFBOARDED' where id = $1`, [
      staff.row.id,
    ]);

    const checked = await check(link.token);
    const completed = await complete(link.token);

    expect([checked.status, codeOf(checked)]).toEqual([422, 'RECOVERY_TOKEN_INVALID']);
    expect(withoutRequest(checked)).toEqual(withoutRequest(completed));
  });

  // Break caught: the eligibility of the first-password link applied to a recovery link: a suspended member may still recover.
  it('judges a suspended person’s link usable, as the completion does', async () => {
    const staff = await routes.staffMember({ status: 'SUSPENDED' });
    const link = await linkFor('STAFF', staff.row.workEmail, staff.row.id);

    expect((await check(link.token)).status).toBe(204);
    expect((await complete(link.token)).status).toBe(204);
  });

  // Break caught: a link carried to the other surface's page opening there (a vendor's link shown on an Ops page, or the other way round).
  it('holds a link to its own surface: from the other one it is the same invalid link, and it stays usable', async () => {
    const staff = await routes.staffMember();
    const vendor = await routes.vendor();
    const staffLink = await linkFor('STAFF', staff.row.workEmail, staff.row.id);
    const vendorLink = await linkFor('VENDOR', vendor.row.accountIdentifier, vendor.row.accountId);

    for (const [client, token] of [
      [routes.browser(), staffLink.token],
      [routes.opsBrowser(), vendorLink.token],
    ] as const) {
      const foreign = await check(token, client);
      expect([foreign.status, codeOf(foreign)]).toEqual([422, 'RECOVERY_TOKEN_INVALID']);
      expect(foreign.setCookies).toEqual([]);
    }

    expect((await check(staffLink.token)).status).toBe(204);
    expect((await check(vendorLink.token, routes.browser())).status).toBe(204);
    expect((await complete(vendorLink.token, NEW_SECRET, routes.browser())).status).toBe(204);
  });

  it('is held to the origins of the two surfaces, and to a body the contract describes', async () => {
    const staff = await routes.staffMember();
    const link = await linkFor('STAFF', staff.row.workEmail, staff.row.id);

    for (const origin of [null, 'https://evil.example']) {
      const refused = await routes
        .opsBrowser()
        .post(RECOVERY_CHECK, { token: link.token }, { origin });
      expect([refused.status, codeOf(refused)], String(origin)).toEqual([
        403,
        'CSRF_VALIDATION_FAILED',
      ]);
    }
    for (const body of [
      {},
      { token: 7 },
      { token: link.token, new_credential: NEW_PASSWORD },
      null,
    ]) {
      const refused = await routes.opsBrowser().post(RECOVERY_CHECK, body);
      expect([refused.status, codeOf(refused)], JSON.stringify(body)).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
    expect(await rows(`select state from recovery_request where id = $1`, [link.id])).toEqual([
      { state: 'PENDING' },
    ]);
  });

  it('shares the budget of the completion it stands before: ten a minute for one link, a made-up one included (AC-SLICE-000-125)', async () => {
    const made = randomBytes(32).toString('base64url');

    for (let time = 0; time < 10; time += 1) {
      expect((await check(made)).status).toBe(422);
    }
    const eleventh = await check(made);
    const completed = await complete(made);

    expect([eleventh.status, codeOf(eleventh)]).toEqual([429, 'RATE_LIMITED']);
    expect([completed.status, codeOf(completed)]).toEqual([429, 'RATE_LIMITED']);
    // Another token has a key of its own.
    expect((await check(randomBytes(32).toString('base64url'))).status).toBe(422);
  });
});
