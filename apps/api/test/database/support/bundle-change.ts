import { randomUUID } from 'node:crypto';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { activateFactor, factorRow, insertFactor } from './credentials.js';
import type { RecoveryRoutes } from './recovery-routes.js';
import { API, OPS, versionOf, type Actor } from './staff-routes.js';
import type { EventRow } from './staff-standing.js';

/**
 * What the route tests of a staff member's bundle change share (SLICE-009, Milestone D: `proposeBundleChange`, `approveBundleChange`, `listStaffBundleChanges`): the three operations as an officer sends them, on the version the officer reads or on a version they are given, and what the database and the audit
 * hold afterwards. Every call is the real operation over HTTP from the Ops origin; nothing here writes what an operation writes.
 */
export const STAFF = `${API}/staff-identities`;
export const bundleUrl = (id: string): string => `${STAFF}/${id}/bundle`;
export const approveUrl = (id: string): string => `${STAFF}/${id}/bundle/approve`;
export const changesUrl = (id: string): string => `${STAFF}/${id}/bundle-changes`;

export const ROLE_CHANGE = 'ROLE_CHANGE';

/** A change as the three operations answer it. */
export interface ChangeView {
  readonly id: string;
  readonly staff_identity_id: string;
  readonly from_role_bundle_id: string;
  readonly from_role_bundle_name: string;
  readonly to_role_bundle_id: string;
  readonly to_role_bundle_name: string;
  readonly state: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  readonly proposed_by: string;
  readonly proposed_by_name: string;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  readonly reason_code: string;
  readonly reason_label: string;
  readonly proposed_at: string;
  readonly decided_at: string | null;
}
export const changeOf = (response: TestResponse): ChangeView => response.json() as ChangeView;
export const itemsOf = (response: TestResponse): ChangeView[] =>
  (response.json() as { items: ChangeView[] }).items;

/** A proposal as an officer sends it, on the version given (none sends no `If-Match`). */
export const propose = (
  actor: Actor,
  id: string,
  body: unknown,
  ifMatch: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(bundleUrl(id), body, {
    origin: OPS,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
  });

/** A proposal on the version `reader` reads now (the reader holds `staff.read`; the proposer may be another). */
export const proposeNow = async (
  actor: Actor,
  id: string,
  to: string,
  options: { readonly reason?: string; readonly note?: string; readonly reader?: Actor } = {},
): Promise<TestResponse> =>
  propose(
    actor,
    id,
    {
      to_role_bundle_id: to,
      reason_code: options.reason ?? ROLE_CHANGE,
      ...(options.note === undefined ? {} : { note: options.note }),
    },
    await versionOf(options.reader ?? actor, id),
  );

/** A decision as an officer sends it, on the version given. */
export const decide = (
  actor: Actor,
  id: string,
  body: unknown,
  ifMatch: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(approveUrl(id), body, {
    origin: OPS,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
  });

/** A decision on the proposal and the version the checker has just read (the reader holds `staff.read`; the decider may be another). */
export const decideNow = async (
  actor: Actor,
  id: string,
  changeId: string,
  approved: boolean,
  options: { readonly note?: string; readonly reader?: Actor } = {},
): Promise<TestResponse> =>
  decide(
    actor,
    id,
    {
      bundle_change_id: changeId,
      approved,
      ...(options.note === undefined ? {} : { note: options.note }),
    },
    await versionOf(options.reader ?? actor, id),
  );

/** The history of a person as `reader` reads it. */
export const historyOf = (reader: Actor, id: string): Promise<TestResponse> =>
  reader.client.get(changesUrl(id));

/** The one change in `PROPOSED` for the person, read through the history as a checker finds it. */
export async function openChangeOf(reader: Actor, id: string): Promise<ChangeView> {
  const read = await historyOf(reader, id);
  const open = itemsOf(read).find((each) => each.state === 'PROPOSED');
  if (open === undefined) throw new Error('the person has no change in PROPOSED');
  return open;
}

/** A proposal made as the real operation and answered `200`, for the tests that need a change to decide. */
export async function proposed(
  actor: Actor,
  id: string,
  to: string,
  reader: Actor = actor,
): Promise<ChangeView> {
  const response = await proposeNow(actor, id, to, { reader });
  if (response.status !== 200) {
    throw new Error(`the proposal was refused: ${String(response.status)} ${response.text}`);
  }
  return changeOf(response);
}

/** What the database holds of the person's changes: the rows themselves, newest first. */
export interface StoredChange {
  readonly id: string;
  readonly state: string;
  readonly from_role_bundle_id: string;
  readonly to_role_bundle_id: string;
  readonly proposed_by: string;
  readonly approved_by: string | null;
  readonly reason_code: string;
  readonly decided_at: Date | null;
}
export const storedChanges = (
  routes: Pick<RecoveryRoutes, 'rows'>,
  personId: string,
): Promise<StoredChange[]> =>
  routes.rows<StoredChange>(
    `select id::text, state, from_role_bundle_id::text, to_role_bundle_id::text, proposed_by::text, approved_by::text, reason_code, decided_at
       from bundle_change where staff_identity_id = $1::uuid order by proposed_at desc, id`,
    [personId],
  );

/** The person's bundle as the table holds it now. */
export const bundleOf = async (
  routes: Pick<RecoveryRoutes, 'rows'>,
  personId: string,
): Promise<string | undefined> =>
  (
    await routes.rows<{ role_bundle_id: string }>(
      `select role_bundle_id::text from staff_identity where id = $1::uuid`,
      [personId],
    )
  )[0]?.role_bundle_id;

/** The events of the given codes about the person's bundle changes: the change is their object, or the person is named in their related ids. */
export const bundleEventsOf = (
  routes: Pick<RecoveryRoutes, 'rows'>,
  personId: string,
  ...codes: string[]
): Promise<EventRow[]> =>
  routes.rows<EventRow>(
    `select event_code, enhanced, outcome, actor_id::text, object_type, object_id::text, responsible_hub_id::text, previous_state, resulting_state,
            note, reason_code, before_after, related_ids, detail
       from audit_event
      where event_code = any($2::text[])
        and (related_ids->>'staff_identity_id' = $1::text or related_ids->>'principal_id' = $1::text)
      order by recorded_at, id`,
    [personId, `{${codes.join(',')}}`],
  );

/**
 * A proven (`ACTIVE`) authenticator for a staff member, arranged as the administrator: **a role that needs one is given only to a person who holds one** (the review of 6 December 2026, finding 1), so a test that promotes a person to a privileged bundle arranges it first. A `PENDING`
 * factor (created and never proved) is `withUnprovenAuthenticator`: it is no proof.
 */
export async function withAuthenticator(
  routes: Pick<RecoveryRoutes, 'admin'>,
  personId: string,
): Promise<string> {
  const factor = await insertFactor(routes.admin, factorRow(personId));
  await activateFactor(routes.admin, factor.id);
  return factor.id;
}
export async function withUnprovenAuthenticator(
  routes: Pick<RecoveryRoutes, 'admin'>,
  personId: string,
): Promise<string> {
  return (await insertFactor(routes.admin, factorRow(personId))).id;
}

/**
 * A staff bundle of the given name and privilege, made by the administrator: a bundle the maker's form lists (the `STAFF` audience), holding no grant, so that a change to or from it is judged by its flag and by nothing it is called (`AC-STAFFADM-20`: the flag is the bundle's, never its name).
 */
export async function bundleNamed(
  routes: Pick<RecoveryRoutes, 'admin'>,
  name: string,
  privileged: boolean,
): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into role_bundle (id, name, audience, privileged) values ($1, $2, 'STAFF', $3)`,
    [id, `${name} ${id.slice(0, 8)}`, privileged],
  );
  return id;
}
