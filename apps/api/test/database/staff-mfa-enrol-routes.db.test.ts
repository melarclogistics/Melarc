import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import { insertStaff, staffRow, type StaffRow } from './support/identities.js';
import {
  API,
  HUB_A,
  HUB_B,
  OPS,
  outcomeOf,
  startStaffRoutes,
  versionOf,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * D-09-22, `enrolStaffMfa` against the real application and a real PostgreSQL: a Senior Ops (for a person of its own hub) or a Platform
 * Admin (for a person of any hub) sends a staff member in a role that signs in without an authenticator, who has a password and none, the
 * link to a first one, with a reason, to the verified work email only. It creates no factor, ends no session, changes no role and never
 * shows the officer the link; a second send while the link is usable coalesces.
 */
let routes: StaffRoutes;

beforeAll(async () => {
  routes = await startStaffRoutes();
});

afterAll(async () => {
  await routes.stop();
});

const ENROL = (id: string) => `${API}/ops/staff/${id}/mfa/enrol`;
const REASON = { reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR' };

const enrol = (
  officer: Actor,
  id: string,
  etag: string | undefined,
  body: Record<string, unknown> = REASON,
) =>
  officer.client.post(ENROL(id), body, {
    origin: OPS,
    headers: etag === undefined ? {} : { 'if-match': etag },
  });

/** Reads the person's version as the officer does, and sends the link. */
async function enrolling(officer: Actor, target: Actor, body: Record<string, unknown> = REASON) {
  return enrol(officer, target.identity.id, await versionOf(officer, target.identity.id), body);
}

const grantsOf = (id: string) =>
  routes.rows<{
    id: string;
    purpose: string;
    state: string;
    issued_by: string | null;
    episode_id: string | null;
    supersedes_grant_id: string | null;
  }>(
    `select id, purpose, state, issued_by, episode_id, supersedes_grant_id from setup_grant where principal_id = $1 order by issued_at, id`,
    [id],
  );
const jobsOf = (id: string) =>
  routes.rows<{
    id: string;
    kind: string;
    state: string;
    channel: string;
    redemption_record_id: string;
  }>(
    `select id, kind, state, channel, redemption_record_id from credential_delivery_job where principal_id = $1 order by created_at, id`,
    [id],
  );
const factorsOf = (id: string) =>
  routes.rows<{ id: string }>(`select id from mfa_factor where staff_identity_id = $1`, [id]);
const liveSessionsOf = (id: string) =>
  routes.rows<{ id: string }>(
    `select id from session where principal_id = $1 and terminated_at is null`,
    [id],
  );
const eventsOf = (id: string) =>
  routes.rows<{
    actor_id: string;
    enhanced: boolean;
    reason_code: string | null;
    resulting_state: string | null;
    related_ids: Record<string, unknown>;
  }>(
    // In the order the database wrote them (`recorded_at`, its own clock): `occurred_at` is the application's clock, which the tests hold still,
    // so two sends would tie on it and fall to the random part of their ids.
    `select actor_id, enhanced, reason_code, resulting_state, related_ids from audit_event
      where event_code = 'auth.mfa.enrolment_sent' and object_id = $1 order by recorded_at, id`,
    [id],
  );
const stateOf = async (reader: Actor, id: string): Promise<unknown> => {
  const response = await reader.client.get(`${API}/staff-identities/${id}`);
  expect(response.status).toBe(200);
  return (response.json() as { mfa_first_enrolment_state: unknown }).mfa_first_enrolment_state;
};

/** Lets a link's lifetime pass (issued two hours ago, run out an hour ago): the arrangement is the administrator's, with the table's triggers set aside. */
async function lapse(grantId: string): Promise<void> {
  await routes.admin.query('alter table setup_grant disable trigger user');
  try {
    await routes.admin.query(
      `update setup_grant set issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1`,
      [grantId],
    );
  } finally {
    await routes.admin.query('alter table setup_grant enable trigger user');
  }
}

describe('the link to a first authenticator, sent (AC-STAFFADM-26)', () => {
  // Break caught: the act not sending the link, sending it elsewhere than the work email, returning it, or doing more than send it (a factor
  // made, a session ended, a role moved).
  it('is sent by a Senior Ops to an ordinary person of its own hub, to the work email only, and nothing else changes', async () => {
    const officer = await routes.seniorOps(HUB_A);
    const target = await routes.opsStaff(HUB_A);
    expect(await stateOf(officer, target.identity.id)).toBe('ELIGIBLE');

    const response = await enrolling(officer, target);

    expect(response.status).toBe(200);
    expect(response.json()).toEqual({
      enrolment_grant_issued: true,
      coalesced: false,
      grant_expires_at: expect.any(String) as unknown,
    });
    const grants = await grantsOf(target.identity.id);
    expect(grants).toEqual([
      expect.objectContaining({
        purpose: 'MFA_FIRST_ENROLMENT',
        state: 'PENDING',
        issued_by: officer.identity.id,
        episode_id: null,
        supersedes_grant_id: null,
      }),
    ]);
    expect(await jobsOf(target.identity.id)).toEqual([
      expect.objectContaining({
        kind: 'MFA_FIRST_ENROLMENT',
        state: 'QUEUED',
        channel: 'EMAIL',
        redemption_record_id: grants[0]?.id,
      }),
    ]);
    const delivered = await routes.deliveredFor(routes.admin, grants[0]?.id ?? '');
    expect(delivered?.destination).toBe(target.identity.workEmail);
    expect(delivered?.link).toMatch(
      /^http:\/\/127\.0\.0\.1:5173\/setup\/authenticator#token=[A-Za-z0-9_-]{43}$/,
    );
    expect(response.text).not.toContain(delivered?.token ?? 'x');

    expect(await factorsOf(target.identity.id)).toEqual([]);
    expect(await liveSessionsOf(target.identity.id)).toEqual([{ id: target.sessionId }]);
    expect(
      await routes.rows(`select role_bundle_id from staff_identity where id = $1`, [
        target.identity.id,
      ]),
    ).toEqual([{ role_bundle_id: BUNDLE_IDS.opsStaff }]);
    expect(await eventsOf(target.identity.id)).toEqual([
      {
        actor_id: officer.identity.id,
        enhanced: true,
        reason_code: 'MFA_ROLE_NEEDS_AUTHENTICATOR',
        resulting_state: 'ISSUED',
        related_ids: expect.objectContaining({ new_grant_id: grants[0]?.id }) as unknown,
      },
    ]);
  });

  // Break caught: the Platform Admin held to a hub, or a person with no primary hub out of everyone's reach.
  it('is sent by a Platform Admin to a person of any hub, and to one with no primary hub', async () => {
    const admin = await routes.platformAdmin();
    for (const target of [await routes.opsStaff(HUB_B), await routes.opsStaff(null)]) {
      const response = await enrolling(admin, target);
      expect(response.status).toBe(200);
      expect((await grantsOf(target.identity.id)).map((grant) => grant.purpose)).toEqual([
        'MFA_FIRST_ENROLMENT',
      ]);
    }
  });

  // Break caught: the own-hub scope not applied (a Senior Ops reaching another hub's people), or the key given to Ops Staff.
  it('is refused to a Senior Ops for a person of another hub or of none, and to Ops Staff altogether', async () => {
    const officer = await routes.seniorOps(HUB_B);
    const here = await routes.opsStaff(HUB_A);
    const hubless = await routes.opsStaff(null);
    const opsStaff = await routes.opsStaff(HUB_A);
    const etag = await versionOf(await routes.platformAdmin(), here.identity.id);

    expect(outcomeOf(await enrol(officer, here.identity.id, etag))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcomeOf(await enrol(officer, hubless.identity.id, etag))).toEqual([404, 'NOT_FOUND']);
    expect(outcomeOf(await enrol(opsStaff, here.identity.id, etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    for (const target of [here, hubless]) {
      expect(await grantsOf(target.identity.id)).toEqual([]);
    }
  });
});

describe('the people it is not sent to (AC-STAFFADM-26)', () => {
  /** An ordinary person who already holds a proven authenticator. */
  async function withActiveFactor(): Promise<Actor> {
    const target = await routes.opsStaff(HUB_A);
    const factor = await insertFactor(routes.admin, factorRow(target.identity.id));
    await activateFactor(routes.admin, factor.id);
    return target;
  }

  // Break caught (the definition of the act): a link sent to a person whose role already needs an authenticator, who holds one, who has
  // no password yet (the first setup gives them one), or who is suspended; and the profile offering what the act refuses.
  /** A person who cannot hold a session (no password yet, or suspended): the row alone, as the administrator writes it. */
  const withoutSession = async (overrides: Partial<StaffRow>): Promise<{ identity: StaffRow }> => ({
    identity: await insertStaff(routes.admin, staffRow({ primaryHubId: HUB_A, ...overrides })),
  });

  it.each([
    ['in a role that needs an authenticator', () => routes.seniorOps(HUB_A)],
    ['who holds an active authenticator', withActiveFactor],
    [
      'who has no password yet',
      () => withoutSession({ credentialHash: null, credentialEstablishedAt: null }),
    ],
    ['who is suspended', () => withoutSession({ status: 'SUSPENDED' })],
  ] as const)('refuses a person %s, and changes nothing', async (_name, make) => {
    const admin = await routes.platformAdmin();
    const target: { identity: StaffRow } = await make();
    expect(await stateOf(admin, target.identity.id)).toBe('NOT_ELIGIBLE');

    expect(
      outcomeOf(await enrol(admin, target.identity.id, await versionOf(admin, target.identity.id))),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(await grantsOf(target.identity.id)).toEqual([]);
    expect(await jobsOf(target.identity.id)).toEqual([]);
    expect(await eventsOf(target.identity.id)).toEqual([]);
  });

  // Break caught: an officer sending the link to their own account (the rule names why, before anything else is judged).
  it('refuses one’s own account with the rule that says so', async () => {
    const admin = await routes.platformAdmin();
    const response = await enrolling(admin, admin);

    expect(outcomeOf(response)).toEqual([409, 'STATE_CONFLICT']);
    expect((response.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'act_on_oneself',
    );
    expect(await grantsOf(admin.identity.id)).toEqual([]);
  });

  // Break caught: a stale version acted on, or a reason that is missing, unknown or of another act accepted.
  it('refuses a stale version and a reason that is missing or of another act', async () => {
    const officer = await routes.seniorOps(HUB_A);
    const target = await routes.opsStaff(HUB_A);
    const etag = await versionOf(officer, target.identity.id);

    expect(outcomeOf(await enrol(officer, target.identity.id, `"${'A'.repeat(43)}"`))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await enrol(officer, target.identity.id, etag, { reason_code: '' }))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
    expect(
      outcomeOf(
        await enrol(officer, target.identity.id, etag, {
          reason_code: 'MFA_AUTHENTICATOR_UNAVAILABLE',
        }),
      ),
    ).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect(await grantsOf(target.identity.id)).toEqual([]);
  });
});

describe('a second send (AC-STAFFADM-26)', () => {
  // Break caught: a second link issued while the first can still be used (two live links to one person), or none sent once it has run out.
  it('coalesces while the link is usable, and sends a new one once it has run out', async () => {
    const officer = await routes.seniorOps(HUB_A);
    const target = await routes.opsStaff(HUB_A);
    const first = await enrolling(officer, target);
    const second = await enrolling(officer, target);

    expect(second.status).toBe(200);
    expect(second.json()).toEqual({
      enrolment_grant_issued: false,
      coalesced: true,
      grant_expires_at: (first.json() as { grant_expires_at: string }).grant_expires_at,
    });
    const grants = await grantsOf(target.identity.id);
    expect(grants).toHaveLength(1);
    expect(await jobsOf(target.identity.id)).toHaveLength(1);
    expect((await eventsOf(target.identity.id)).map((event) => event.resulting_state)).toEqual([
      'ISSUED',
      'COALESCED',
    ]);

    await lapse(grants[0]?.id ?? '');
    const third = await enrolling(officer, target);

    expect(third.json()).toMatchObject({ enrolment_grant_issued: true, coalesced: false });
    expect((await grantsOf(target.identity.id)).map((grant) => grant.state)).toEqual([
      'EXPIRED',
      'PENDING',
    ]);
  });
});
