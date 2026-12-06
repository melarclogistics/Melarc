import { HASHER, type Hasher } from '../../../src/platform/auth/ports/hasher.port.js';
import type { TestClient, TestResponse } from '../../../src/test-support/test-client.js';
import {
  attempt,
  enrolledRider,
  native,
  SESSION_URL,
  type Enrolled,
  type EnrolledOptions,
} from './rider-sign-in.js';
import { API, OPS, type Actor, type StaffRoutes } from './staff-routes.js';

/**
 * What the route tests of a rider's standing (SLICE-009, Milestone B: `setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider`) share: a rider who has **really signed in** (a PIN the application's own hasher made, a device whose key the
 * test holds, a sign-in over HTTP signed from the protocol's published words), the four acts as an officer sends them, and what the database and the audit hold afterwards.
 *
 * **Which parts use the API handset test kit** (the Rider app is `SLICE-016`'s, and the owner's walk of Milestone B names these): the rider's PIN and device are arranged as the administrator and its sign-in is made here with the test-held key, in
 * `signedIn`, `signInAgain` and `attempt` of `rider-sign-in.ts`. Everything an officer does is the real act over HTTP.
 */
export const RIDERS = `${API}/ops/riders`;

export type Act = 'availability' | 'suspend' | 'reactivate' | 'offboard';
export const standingUrl = (id: string, which: Act): string => `${RIDERS}/${id}/${which}`;

export const hasherOf = (routes: StaffRoutes): Hasher =>
  routes.kit.app.app.get<Hasher>(HASHER, { strict: false });

export interface Detail {
  readonly rider: {
    readonly id: string;
    readonly status: string;
    readonly phone: string;
    readonly primary_hub_id: string;
    readonly pin_established: boolean;
    readonly has_active_device: boolean;
  };
  readonly devices: readonly { readonly id: string; readonly status: string }[];
  readonly application?: { readonly outcome: string };
  readonly standing: {
    readonly holds_run_in_progress: boolean;
    readonly suspension_grounds: string | null;
    readonly runs?: readonly StandingRun[];
  };
}

/** A run the rider's standing leaves Ops to resolve, as `getRider` names it to a reader who may read the run. */
export interface StandingRun {
  readonly id: string;
  readonly state: string;
  readonly service_date: string;
  readonly assigned_to_rider: boolean;
}
export const detailOf = (response: TestResponse): Detail => response.json() as Detail;

/** The version an officer reads of a rider: the ETag the four acts take back in `If-Match`. */
export async function etagOf(reader: Actor, id: string): Promise<string> {
  const response = await reader.client.get(`${RIDERS}/${id}`);
  if (response.status !== 200)
    throw new Error(`the read of the rider answered ${String(response.status)}`);
  const etag = response.header('etag');
  if (etag === null) throw new Error('the read carries no ETag');
  return etag;
}

/** An act as an officer sends it, on the version given (none sends no `If-Match`). */
export const act = (
  actor: Actor,
  id: string,
  which: Act,
  body: unknown,
  ifMatch: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(standingUrl(id, which), body, {
    origin: OPS,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
  });

/** An act on the version the officer reads now, as a person sends it. */
export const actNow = async (
  actor: Actor,
  id: string,
  which: Act,
  body: unknown,
): Promise<TestResponse> => act(actor, id, which, body, await etagOf(actor, id));

export const subjectOf = (enrolled: Enrolled) => ({
  phone: enrolled.rider.phone,
  pin: enrolled.pin,
  ...(enrolled.device === null ? {} : { key: enrolled.device.key.privateKey }),
});

export interface SignedIn {
  readonly subject: Enrolled;
  /** The rider's bearer credential, from a real sign-in. */
  readonly token: string;
  readonly client: TestClient;
  readonly sessionId: string;
}

/** A rider who has signed in as the Rider app does: the credential is the one the application issued, and the next call with it is `200` until something ends the session. */
export async function signedIn(
  routes: StaffRoutes,
  hasher: Hasher,
  options: EnrolledOptions = {},
): Promise<SignedIn> {
  const subject = await enrolledRider(routes, hasher, options);
  const signed = await attempt(routes, subjectOf(subject));
  if (signed.response.status !== 200) {
    throw new Error(`the rider could not sign in: ${String(signed.response.status)}`);
  }
  const token = (signed.response.json() as { access_token: string }).access_token;
  const client = native(routes).bearer(token);
  const current = await client.get(SESSION_URL);
  if (current.status !== 200) throw new Error('the session just issued does not answer');
  return { subject, token, client, sessionId: (current.json() as { id: string }).id };
}

/** The sign-in of a rider who is already enrolled, from its registered handset: what the Rider app does at the start of a shift. */
export const signInAgain = (routes: StaffRoutes, subject: Enrolled) =>
  attempt(routes, subjectOf(subject));

export interface SessionRow {
  readonly id: string;
  readonly terminated_at: Date | null;
  readonly termination_reason: string | null;
}
export const sessionsOf = (routes: StaffRoutes, riderId: string): Promise<SessionRow[]> =>
  routes.rows<SessionRow>(
    `select id::text, terminated_at, termination_reason from session where principal_type = 'RIDER' and principal_id = $1 order by issued_at, id`,
    [riderId],
  );
export const liveSessionsOf = async (routes: StaffRoutes, riderId: string): Promise<string[]> =>
  (await sessionsOf(routes, riderId))
    .filter((row) => row.terminated_at === null)
    .map((row) => row.id);

export interface Stored {
  readonly status: string;
  readonly suspension_grounds: string | null;
  readonly credential_generation: string;
  readonly pin_hash: string | null;
}
export const storedOf = async (routes: StaffRoutes, riderId: string): Promise<Stored | undefined> =>
  (
    await routes.rows<Stored>(
      `select status, suspension_grounds, credential_generation::text, pin_hash from rider_identity where id = $1`,
      [riderId],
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

/** The events of the given codes that are about the rider: it is their object, or the principal they name. Only the reading of rows is asked of the routes, so a test that started the vendor routes may ask too. */
export const eventsOf = (
  routes: Pick<StaffRoutes, 'rows'>,
  riderId: string,
  ...codes: string[]
): Promise<EventRow[]> =>
  routes.rows<EventRow>(
    `select event_code, enhanced, outcome, actor_id::text, object_type, object_id::text, responsible_hub_id::text, previous_state, resulting_state,
            note, reason_code, before_after, related_ids, detail
       from audit_event
      where event_code = any($2::text[]) and (object_id = $1::uuid or related_ids->>'principal_id' = $1::text)
      order by recorded_at, id`,
    [riderId, `{${codes.join(',')}}`],
  );

/** Everything the audit holds about the rider, as one text: what a test looks in for a number, a PIN or a key that must never be there. */
export const everythingAbout = async (routes: StaffRoutes, riderId: string): Promise<string> =>
  (
    await routes.rows<{ t: string }>(
      `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a
        where a.object_id = $1::uuid or a.related_ids->>'principal_id' = $1::text or a.related_ids::text like '%' || $1 || '%'`,
      [riderId],
    )
  )[0]?.t ?? '';
