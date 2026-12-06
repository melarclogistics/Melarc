import { randomUUID } from 'node:crypto';

import type pg from 'pg';

import type { TestClient, TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { activateFactor, factorRow, insertFactor } from './credentials.js';
import type { ArrangedStaff, RecoveryRoutes } from './recovery-routes.js';
import { API, OPS, versionOf, type Actor } from './staff-routes.js';

/**
 * What the route tests of a staff member's standing share (SLICE-009, Milestone C: `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`): the three acts as an officer sends them, a person who has **really signed in** (a password the
 * application's own hasher made, a sign-in over HTTP from the Ops origin, a session the real issue protocol made), and what the database and the audit hold afterwards. Every act is the real act over HTTP; nothing here is the API handset test kit (that is a
 * rider's, and a staff member is a browser).
 */
export const STAFF = `${API}/staff-identities`;
export const SIGN_IN = `${API}/auth/staff/sign-in`;
export const SESSION_URL = `${API}/auth/session`;

export type StaffAct = 'suspend' | 'reactivate' | 'offboard';
export const actUrl = (id: string, which: StaffAct): string => `${STAFF}/${id}/${which}`;

/** An act as an officer sends it, on the version given (none sends no `If-Match`). */
export const act = (
  actor: Actor,
  id: string,
  which: StaffAct,
  body: unknown,
  ifMatch: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(actUrl(id, which), body, {
    origin: OPS,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
  });

/** An act on the version `reader` reads now, as a person sends it (the reader holds `staff.read`; the actor may be another). */
export const actNow = async (
  actor: Actor,
  id: string,
  which: StaffAct,
  body: unknown,
  reader: Actor = actor,
): Promise<TestResponse> => act(actor, id, which, body, await versionOf(reader, id));

export const suspension = (grounds = 'SAFETY_VIOLATION', reason = 'Shared a credential') => ({
  grounds,
  reason,
});
export const reasonOnly = (reason = 'Reviewed with the hub manager') => ({ reason });

/**
 * The spellings of an identifier that the contract accepts (`format: uuid`: hyphenated hexadecimal in either case) and the database reads as one account. A route that names a person in any of them names the same person, so a rule about *whose* account an act is on must
 * hold for each (D-09-08).
 */
export const SPELLINGS: readonly (readonly [name: string, spell: (id: string) => string])[] = [
  ['in lower case', (id) => id.toLowerCase()],
  ['in capitals', (id) => id.toUpperCase()],
  [
    'in mixed case',
    (id) =>
      id
        .toLowerCase()
        .replace(/[a-f]/g, (letter: string, index: number) =>
          index % 2 === 0 ? letter.toUpperCase() : letter,
        ),
  ],
];

/**
 * `count` more sessions for a person that no act has ended, arranged as the administrator: **a third are live, and two thirds are what a person's history is made of, sessions that were abandoned** (issued days ago, past their end, never marked, because **a staff member's sessions have no cap and end
 * lazily**: only a request that presents one, a sign-out or an act that ends the person's sessions marks it). The rows a person leaves with are the history they accumulated, and a suspension or an offboarding must end every one of them however many there are.
 */
export async function moreSessions(
  routes: Pick<RecoveryRoutes, 'admin'>,
  identityId: string,
  count: number,
): Promise<string[]> {
  // One statement, whatever the count (a statement costs far more than a row): each new session is a copy of a session the person already holds, with its own identifier and token hashes and the age the case says.
  const made = await routes.admin.query<{ id: string }>(
    `insert into session (id, principal_type, principal_id, bundle_snapshot, bundle_id, bundle_revision, policy_revision, authorized_hub_ids,
                          registered_device_id, client_root_signal, token_hash, csrf_token_hash, issued_at, expires_at, last_activity_at, terminated_at, termination_reason)
     select gen_random_uuid(), 'STAFF', template.principal_id, template.bundle_snapshot, template.bundle_id, template.bundle_revision, template.policy_revision,
            template.authorized_hub_ids, null, null, sha256(gen_random_uuid()::text::bytea), sha256(gen_random_uuid()::text::bytea),
            aged.issued, aged.issued + interval '12 hours', aged.issued, null, null
       from (select * from session where principal_type = 'STAFF' and principal_id = $1 order by issued_at limit 1) as template
      cross join (select now() - case when n % 3 = 0 then interval '1 minute' else interval '3 days' end - make_interval(secs => n) as issued
                    from generate_series(1, $2::int) as n) as aged
     returning id::text`,
    [identityId, count],
  );
  if (made.rowCount !== count) {
    throw new Error('The person holds no session to copy: sign them in first');
  }
  return made.rows.map((row) => row.id);
}

/**
 * A password-and-code sign-in as the protocol leaves it: **a challenge of the identity, issued on a credential generation and consumed** (`completeStaffMfaSignIn` is the only operation that consumes one, in the transaction that issues the privileged session). The row is arranged as the administrator with the
 * table's triggers set aside, because the case is often a history the triggers would not let be made now (a challenge on a credential since replaced, one issued before the authenticator the person holds today). Defaults: the credential the person holds now, issued now, consumed.
 */
export async function consumedChallenge(
  admin: Pick<pg.Client, 'query'>,
  identityId: string,
  options: {
    readonly generation?: number;
    readonly issuedSecondsAgo?: number;
    readonly state?: 'CONSUMED' | 'PENDING' | 'UNUSABLE' | 'EXPIRED';
  } = {},
): Promise<string> {
  const generation =
    options.generation ??
    Number(
      (
        await admin.query<{ g: string }>(
          `select credential_generation::text as g from staff_identity where id = $1`,
          [identityId],
        )
      ).rows[0]?.g ?? 1,
    );
  const ago = options.issuedSecondsAgo ?? 0;
  await admin.query('begin');
  try {
    await admin.query('set local session_replication_role = replica');
    const made = await admin.query<{ id: string }>(
      `insert into mfa_challenge (id, staff_identity_id, credential_generation, issued_at, expires_at, state, attempt_count)
       values (gen_random_uuid(), $1, $2, clock_timestamp() - make_interval(secs => $3::double precision),
               clock_timestamp() - make_interval(secs => $3::double precision) + interval '5 minutes', $4, 0)
       returning id::text`,
      [identityId, generation, ago, options.state ?? 'CONSUMED'],
    );
    await admin.query('commit');
    return made.rows[0]?.id ?? '';
  } catch (error) {
    await admin.query('rollback');
    throw error;
  }
}

/**
 * A role bundle that is the Platform Admin's but for one grant: **without** a key, with a key's **hub scope** changed, or with a key's **tier** changed. It is what a person holds who is *nearly* an administrator: the authority to recover is the catalogue's two keys, each at tier `P` and
 * for all hubs (permissions.md), and a bundle's name decides nothing.
 */
export async function variantBundle(
  admin: Pick<pg.Client, 'query'>,
  change: {
    readonly without?: string;
    readonly scope?: readonly [key: string, scope: string];
    readonly tier?: readonly [key: string, tier: string];
  },
): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `insert into role_bundle (id, name, audience, privileged)
     select $1::uuid, 'Variant ' || $1::text, audience, privileged from role_bundle where id = $2`,
    [id, BUNDLE_IDS.platformAdmin],
  );
  await admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, g.permission_key,
            case when g.permission_key = $4::text then $5::text else g.hub_scope end,
            g.ownership_scope,
            case when g.permission_key = $6::text then $7::text else g.tier end
       from role_bundle_grant g
      where g.bundle_id = $2 and g.permission_key <> coalesce($3::text, '')`,
    [
      id,
      BUNDLE_IDS.platformAdmin,
      change.without ?? null,
      change.scope?.[0] ?? null,
      change.scope?.[1] ?? null,
      change.tier?.[0] ?? null,
      change.tier?.[1] ?? null,
    ],
  );
  return id;
}

/** The people who are *nearly* administrators: each lacks exactly one part of the authority to recover (permissions.md: reset a factor, recover a credential, each at tier `P` and for all hubs). */
export const NEARLY_ADMINISTRATORS: readonly (readonly [
  string,
  Parameters<typeof variantBundle>[1],
])[] = [
  ['without the authority to reset a factor', { without: 'staff.mfa.reset' }],
  ['without the authority to recover a credential', { without: 'staff.credential.recover' }],
  [
    'with the authority to reset a factor for the person’s own hub alone',
    { scope: ['staff.mfa.reset', 'own'] },
  ],
  [
    'with the authority to recover a credential for the person’s own hub alone',
    { scope: ['staff.credential.recover', 'own'] },
  ],
  [
    'with the authority to recover a credential at a tier below the Platform Admin’s',
    { tier: ['staff.credential.recover', 'S'] },
  ],
];

/** A person's valid trusted browsers, by identifier. */
export const validBrowsersOf = async (
  routes: Pick<RecoveryRoutes, 'rows'>,
  identityId: string,
): Promise<string[]> =>
  (
    await routes.rows<{ id: string }>(
      `select id::text from trusted_browser where staff_identity_id = $1 and revoked_at is null order by id`,
      [identityId],
    )
  ).map((row) => row.id);

/** Valid trusted browsers for a person (a factor to bind them to, then each browser), arranged as the administrator: what an act on the person must leave standing when it is refused. */
export async function rememberedBrowsers(
  routes: Pick<RecoveryRoutes, 'admin' | 'rows'>,
  identityId: string,
  count = 2,
): Promise<string[]> {
  const existing = await routes.rows<{ id: string }>(
    `select id::text from mfa_factor where staff_identity_id = $1 and status = 'ACTIVE'`,
    [identityId],
  );
  let factorId = existing[0]?.id;
  if (factorId === undefined) {
    const factor = await insertFactor(routes.admin, factorRow(identityId));
    await activateFactor(routes.admin, factor.id);
    factorId = factor.id;
  }
  const browsers: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const browser = randomUUID();
    await routes.admin.query(
      `insert into trusted_browser (id, staff_identity_id, token_hash, factor_id, credential_generation, label, created_at, expires_at)
       select $1, $2, sha256(gen_random_uuid()::text::bytea), $3, credential_generation, 'Chrome on Windows', now(), now() + interval '7 days'
         from staff_identity where id = $2`,
      [browser, identityId, factorId],
    );
    browsers.push(browser);
  }
  return browsers.toSorted();
}

/** What a staff identity answers, as far as the tests read it. */
export interface StaffView {
  readonly id: string;
  readonly status: string;
  readonly role_bundle_id: string;
  readonly primary_hub_id: string | null;
  readonly approved_by: string | null;
}
export const viewOf = (response: TestResponse): StaffView => response.json() as StaffView;

export interface SignedInStaff {
  readonly staff: ArrangedStaff;
  readonly client: TestClient;
  readonly sessionId: string;
}

/** A staff member who has signed in as a browser does: the credential is the one the application verifies, and the next call with the cookie is `200` until something ends the session. */
export async function signedInStaff(
  routes: RecoveryRoutes,
  staff: ArrangedStaff,
): Promise<SignedInStaff> {
  const client = routes.opsBrowser();
  const signed = await client.post(SIGN_IN, {
    email: staff.row.workEmail,
    password: staff.password,
  });
  if (signed.status !== 200)
    throw new Error(`the staff member could not sign in: ${String(signed.status)}`);
  const current = await client.get(SESSION_URL);
  if (current.status !== 200) throw new Error('the session just issued does not answer');
  return { staff, client, sessionId: (current.json() as { id: string }).id };
}

/** A sign-in with the person's own correct password from a browser with no session. */
export const signInAgain = (routes: RecoveryRoutes, staff: ArrangedStaff): Promise<TestResponse> =>
  routes.opsBrowser().post(SIGN_IN, { email: staff.row.workEmail, password: staff.password });

export interface SessionRow {
  readonly id: string;
  readonly terminated_at: Date | null;
  readonly termination_reason: string | null;
}
export const sessionsOf = (
  routes: Pick<RecoveryRoutes, 'rows'>,
  principalId: string,
): Promise<SessionRow[]> =>
  routes.rows<SessionRow>(
    `select id::text, terminated_at, termination_reason from session where principal_type = 'STAFF' and principal_id = $1 order by issued_at, id`,
    [principalId],
  );
export const liveSessionsOf = async (
  routes: Pick<RecoveryRoutes, 'rows'>,
  principalId: string,
): Promise<string[]> =>
  (await sessionsOf(routes, principalId))
    .filter((row) => row.terminated_at === null)
    .map((row) => row.id);

export interface Stored {
  readonly status: string;
  readonly credential_generation: string;
  readonly credential_hash_kept: boolean;
  readonly approved_by: string | null;
}
export const storedOf = async (
  routes: Pick<RecoveryRoutes, 'rows'>,
  id: string,
): Promise<Stored | undefined> =>
  (
    await routes.rows<Stored>(
      `select status, credential_generation::text, (credential_hash is not null) as credential_hash_kept, approved_by::text from staff_identity where id = $1`,
      [id],
    )
  )[0];

export interface EventRow {
  readonly event_code: string;
  readonly enhanced: boolean;
  readonly outcome: string;
  readonly actor_id: string | null;
  readonly object_type: string;
  readonly object_id: string | null;
  readonly responsible_hub_id: string | null;
  readonly previous_state: string | null;
  readonly resulting_state: string | null;
  readonly note: string | null;
  readonly reason_code: string | null;
  readonly before_after: Record<string, { before: unknown; after: unknown }> | null;
  readonly related_ids: Record<string, unknown> | null;
  readonly detail: Record<string, unknown> | null;
}

/** The events of the given codes that are about the identity: it is their object, or the principal they name. */
export const eventsOf = (
  routes: Pick<RecoveryRoutes, 'rows'>,
  id: string,
  ...codes: string[]
): Promise<EventRow[]> =>
  routes.rows<EventRow>(
    `select event_code, enhanced, outcome, actor_id::text, object_type, object_id::text, responsible_hub_id::text, previous_state, resulting_state,
            note, reason_code, before_after, related_ids, detail
       from audit_event
      where event_code = any($2::text[]) and (object_id = $1::uuid or related_ids->>'principal_id' = $1::text)
      order by recorded_at, id`,
    [id, `{${codes.join(',')}}`],
  );

/** Everything the audit holds about the identity, as one text: what a test looks in for a credential, a link or an address that must never be there. */
export const everythingAbout = async (
  routes: Pick<RecoveryRoutes, 'rows'>,
  id: string,
): Promise<string> =>
  (
    await routes.rows<{ t: string }>(
      `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a
        where a.object_id = $1::uuid or a.related_ids->>'principal_id' = $1::text or a.related_ids::text like '%' || $1 || '%'`,
      [id],
    )
  )[0]?.t ?? '';
