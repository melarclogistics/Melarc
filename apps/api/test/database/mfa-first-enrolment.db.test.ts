import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hotp } from '../../src/platform/auth/crypto/hotp.js';
import { HASHER, type Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import { decodeBase32 } from '../../src/test-support/base32.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import {
  API,
  HUB_A,
  OPS,
  outcomeOf,
  startStaffRoutes,
  versionOf,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * D-09-22, the link page's two operations against the real application and a real PostgreSQL: `checkMfaFirstEnrolmentLink` answers whether a
 * first authenticator's link can be used, and `beginMfaFirstEnrolment` takes **the link and the person's current password**: a wrong password is
 * counted toward the sign-in's lock and refused as `INVALID_CREDENTIALS` with the link still usable; the right one provisions a `PENDING` factor
 * and the continuation, which `completeMfaEnrolment` proves as it always has; and then the role that needs an authenticator can be given.
 */
let routes: StaffRoutes;
let hasher: Hasher;
const PASSWORD = 'a first authenticator, with its password';

beforeAll(async () => {
  routes = await startStaffRoutes();
  hasher = routes.kit.app.app.get<Hasher>(HASHER, { strict: false });
});

afterAll(async () => {
  await routes.stop();
});

const CHECK = `${API}/auth/staff/setup/authenticator/check`;
const BEGIN = `${API}/auth/staff/setup/authenticator/begin`;
const COMPLETE = `${API}/auth/staff/setup/mfa`;
const post = (path: string, body: Record<string, unknown>): Promise<TestResponse> =>
  routes.kit.client.post(path, body, { origin: OPS });

/** An ordinary person (Ops Staff, a password the test knows, a live session) and the officer of their hub who sends them the link. */
async function withLink(): Promise<{
  person: Actor;
  officer: Actor;
  token: string;
  grantId: string;
}> {
  const person = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A, {
    credentialHash: await hasher.hash('STAFF_PASSWORD', PASSWORD),
  });
  const officer = await routes.seniorOps(HUB_A);
  const sent = await officer.client.post(
    `${API}/ops/staff/${person.identity.id}/mfa/enrol`,
    { reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR' },
    { origin: OPS, headers: { 'if-match': await versionOf(officer, person.identity.id) } },
  );
  expect(sent.status).toBe(200);
  const [grant] = await routes.rows<{ id: string }>(
    `select id from setup_grant where principal_id = $1 and purpose = 'MFA_FIRST_ENROLMENT'`,
    [person.identity.id],
  );
  const delivered = await routes.deliveredFor(routes.admin, grant?.id ?? '');
  if (delivered === undefined) throw new Error('the link was not queued');
  return { person, officer, token: delivered.token, grantId: grant?.id ?? '' };
}

/** The TOTP code an authenticator holding `seed` shows now, on the clock the application was given. */
const codeFor = (seed: Uint8Array): string =>
  hotp(seed, Math.floor(routes.kit.clock.now().getTime() / 30_000), 6);

function provisioningOf(response: TestResponse): { seed: Uint8Array; mfaToken: string } {
  const body = response.json() as {
    mfa_provisioning: { otpauth_uri: string };
    mfa_setup_token: string;
  };
  const secret = new URL(body.mfa_provisioning.otpauth_uri).searchParams.get('secret') ?? '';
  return { seed: decodeBase32(secret), mfaToken: body.mfa_setup_token };
}

const factorsOf = (id: string) =>
  routes.rows<{ status: string; created_by_purpose: string }>(
    `select status, created_by_purpose from mfa_factor where staff_identity_id = $1 order by ordinal`,
    [id],
  );
const grantStateOf = async (id: string): Promise<string | undefined> =>
  (await routes.rows<{ state: string }>(`select state from setup_grant where id = $1`, [id]))[0]
    ?.state;
const failuresOf = async (id: string) =>
  (
    await routes.rows<{ failed_attempt_count: number; locked: boolean }>(
      `select failed_attempt_count, coalesce(locked_until > now(), false) as locked from staff_identity where id = $1`,
      [id],
    )
  )[0];

describe('the link page of a first authenticator (AC-STAFFADM-27, -28)', () => {
  // Break caught: a page drawn for a link that cannot be used, or a check that spends the link.
  it('checks the link without spending it, and refuses one that is not this purpose’s', async () => {
    const { token, grantId } = await withLink();

    expect((await post(CHECK, { setup_token: token })).status).toBe(204);
    expect((await post(CHECK, { setup_token: token })).status).toBe(204);
    expect(await grantStateOf(grantId)).toBe('PENDING');
    expect(outcomeOf(await post(CHECK, { setup_token: 'A'.repeat(43) }))).toEqual([
      422,
      'SETUP_GRANT_INVALID',
    ]);
  });

  // Break caught (the design's proof): a link alone beginning the enrolment, a wrong password not counted toward the lock, or the link spent by
  // a wrong password.
  it('refuses a wrong password as the sign-in does, counts it, and leaves the link usable', async () => {
    const { person, token, grantId } = await withLink();

    expect(
      outcomeOf(await post(BEGIN, { setup_token: token, password: 'not the password' })),
    ).toEqual([422, 'INVALID_CREDENTIALS']);
    expect(await failuresOf(person.identity.id)).toEqual({
      failed_attempt_count: 1,
      locked: false,
    });
    expect(await grantStateOf(grantId)).toBe('PENDING');
    expect(await factorsOf(person.identity.id)).toEqual([]);
    expect(
      await routes.rows(
        `select detail->>'cause' as cause from audit_event where event_code = 'auth.mfa.first_enrolment_refused' and object_id = $1`,
        [person.identity.id],
      ),
    ).toEqual([{ cause: 'WRONG_PASSWORD' }]);
    expect((await post(CHECK, { setup_token: token })).status).toBe(204);
  });

  // Break caught: the lock not shared with the sign-in, or announced: once locked, the right password is refused too, as one refusal.
  it('locks the credential at the sign-in’s count, and then refuses the right password too', async () => {
    const { person, token } = await withLink();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await post(BEGIN, { setup_token: token, password: `wrong ${String(attempt)}` });
      if ((await failuresOf(person.identity.id))?.locked === true) break;
    }
    expect((await failuresOf(person.identity.id))?.locked).toBe(true);

    expect(outcomeOf(await post(BEGIN, { setup_token: token, password: PASSWORD }))).toEqual([
      422,
      'INVALID_CREDENTIALS',
    ]);
    expect(await factorsOf(person.identity.id)).toEqual([]);
  });

  // Break caught: the factor not provisioned from the link and the password, made ACTIVE without a code, or not counted afterwards; and the
  // whole point of the act: the role that needs an authenticator is given only once the person holds one.
  it('provisions a pending factor with the right password, proves it with a code, and then the promotion is accepted', async () => {
    const { person, token, grantId } = await withLink();
    const admin = await routes.platformAdmin();
    const promote = async () =>
      admin.client.post(
        `${API}/staff-identities/${person.identity.id}/bundle`,
        { to_role_bundle_id: BUNDLE_IDS.seniorOps, reason_code: 'ROLE_CHANGE' },
        { origin: OPS, headers: { 'if-match': await versionOf(admin, person.identity.id) } },
      );
    const refused = await promote();
    expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
    expect((refused.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'authenticator_required',
    );

    const begun = await post(BEGIN, { setup_token: token, password: PASSWORD });

    expect(begun.status).toBe(200);
    expect(begun.header('cache-control')).toBe('no-store');
    expect(await grantStateOf(grantId)).toBe('CONSUMED');
    expect(await factorsOf(person.identity.id)).toEqual([
      { status: 'PENDING', created_by_purpose: 'MFA_FIRST_ENROLMENT' },
    ]);
    expect(
      await routes.rows(
        `select event_code from audit_event where event_code = 'auth.mfa.first_enrolment_begun' and actor_id = $1`,
        [person.identity.id],
      ),
    ).toHaveLength(1);
    // No session was issued and the person's own session is as it was: their role still signs in without an authenticator.
    expect(
      await routes.rows(
        `select id from session where principal_id = $1 and terminated_at is null`,
        [person.identity.id],
      ),
    ).toEqual([{ id: person.sessionId }]);

    const { seed, mfaToken } = provisioningOf(begun);
    const completed = await post(COMPLETE, { setup_token: mfaToken, totp_code: codeFor(seed) });
    expect(completed.status).toBe(200);
    expect(await factorsOf(person.identity.id)).toEqual([
      { status: 'ACTIVE', created_by_purpose: 'MFA_FIRST_ENROLMENT' },
    ]);

    expect((await promote()).status).toBe(200);
  });
});

describe('a link whose person has changed since it was sent (AC-STAFFADM-27)', () => {
  // Break caught (Review Focus 1): a link still usable by a person who can no longer act (an offboarding also ends every pending grant,
  // whatever its purpose: `melarc.end_staff_outstanding_credentials`).
  it('is refused once the person is suspended', async () => {
    const { person, token, grantId } = await withLink();
    await routes.admin.query(`update staff_identity set status = 'SUSPENDED' where id = $1`, [
      person.identity.id,
    ]);

    expect(outcomeOf(await post(CHECK, { setup_token: token }))).toEqual([
      422,
      'SETUP_GRANT_INVALID',
    ]);
    expect(outcomeOf(await post(BEGIN, { setup_token: token, password: PASSWORD }))).toEqual([
      422,
      'SETUP_GRANT_INVALID',
    ]);
    expect(await grantStateOf(grantId)).toBe('PENDING');
  });

  // Break caught (Review Focus 2): the password the link is begun with judged against a credential the person no longer holds.
  it('checks the current password, not the one the person had when the link was sent', async () => {
    const { person, token } = await withLink();
    const replaced = 'the password after a recovery';
    await routes.admin.query(
      `update staff_identity set credential_hash = $2, credential_generation = credential_generation + 1 where id = $1`,
      [person.identity.id, await hasher.hash('STAFF_PASSWORD', replaced)],
    );

    expect(outcomeOf(await post(BEGIN, { setup_token: token, password: PASSWORD }))).toEqual([
      422,
      'INVALID_CREDENTIALS',
    ]);
    expect((await post(BEGIN, { setup_token: token, password: replaced })).status).toBe(200);
  });

  // Break caught (Review Focus 3): a second authenticator begun for a person who has proved one meanwhile.
  it('is refused once the person holds an active authenticator', async () => {
    const { person, token } = await withLink();
    const factor = await insertFactor(routes.admin, factorRow(person.identity.id));
    await activateFactor(routes.admin, factor.id);

    expect(outcomeOf(await post(BEGIN, { setup_token: token, password: PASSWORD }))).toEqual([
      422,
      'SETUP_GRANT_INVALID',
    ]);
  });
});
