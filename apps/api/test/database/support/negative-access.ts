import { randomUUID } from 'node:crypto';

import { renderExposition } from '../../../src/platform/metrics/exposition.js';
import type { TestClient, TestResponse } from '../../../src/test-support/test-client.js';
import { presenting } from './http-sessions.js';
import { HUB_B, type Actor } from './staff-routes.js';
import type { ArrangedVendor, VendorRoutes } from './vendor-routes.js';

/**
 * What the negative-access files of the recipient's side share (SLICE-002, Batch 12, Part D1; standards section 3.1): the principals a refusal is asked of that the
 * repository's kit does not make by itself, and the three things every refusal is held to beside its status and code, that **nothing was written**.
 */

/** The status and the code of an answer: what a refusal is judged by. */
export const refusalOf = (response: TestResponse): [number, string | undefined] => [
  response.status,
  (response.json() as { code?: string } | null)?.code,
];

/** A Vendor's browser, signed in as the Vendor PWA's would be (its device cookie, then its secret). */
export async function signedInVendor(
  routes: VendorRoutes,
  vendor: ArrangedVendor,
): Promise<TestClient> {
  const browser = routes.browser(vendor.device.credential.token);
  const answer = await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret);
  if (answer.status !== 200) throw new Error(`the Vendor could not sign in: ${answer.text}`);
  return browser;
}

/**
 * The same officer under a new session issued after the bundle or the hub changed: `without` takes one key from the bundle, `hub` moves the primary hub. A session's authority is fixed when it is issued, so
 * the first session stays as it was and the idempotency store, which belongs to the principal and the operation, crosses both: the shape of a retry by someone who no longer holds what the first call needed.
 */
export async function renewed(
  routes: VendorRoutes,
  actor: Actor,
  change: { readonly without?: string; readonly hub?: string },
): Promise<Actor> {
  if (change.without !== undefined) {
    const id = randomUUID();
    await routes.admin.query(
      `insert into role_bundle (id, name, audience, privileged) select $1::uuid, 'Narrowed ' || $1::text, audience, privileged from role_bundle where id = $2`,
      [id, actor.identity.roleBundleId],
    );
    await routes.admin.query(
      `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier) select $1::uuid, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2 and permission_key <> $3`,
      [id, actor.identity.roleBundleId, change.without],
    );
    await routes.admin.query(`update staff_identity set role_bundle_id = $2 where id = $1`, [
      actor.identity.id,
      id,
    ]);
  }
  if (change.hub !== undefined) {
    await routes.admin.query(`update staff_identity set primary_hub_id = $2 where id = $1`, [
      actor.identity.id,
      change.hub,
    ]);
  }
  const issued = await routes.machinery.issuer.issue({
    principal: { type: 'STAFF', id: actor.identity.id },
    correlationId: `renewed-${randomUUID()}`,
    verifiedCredentialGeneration: Math.max(1, actor.identity.credentialGeneration),
  });
  return {
    ...actor,
    client: presenting(routes.kit, issued.token, issued.csrfToken ?? undefined),
    token: issued.token,
    csrf: issued.csrfToken ?? undefined,
    sessionId: issued.session.id,
  };
}

/** The session ended by an administrator, as a revocation leaves it (`activity.db.test.ts`): what its holder is told afterwards is the one `SESSION_INVALID`. */
export async function revoked(routes: VendorRoutes, sessionId: string): Promise<void> {
  await routes.admin.query(
    `update session set terminated_at = clock_timestamp(), termination_reason = 'ADMIN_REVOKED' where id = $1`,
    [sessionId],
  );
}

/** An order of the first hub made the second hub's, in the order, its record of the call and its contact versions (the guards put aside, as the queue's own test does). */
export async function movedToHub(
  routes: VendorRoutes,
  order: string,
  hub: string = HUB_B,
): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    for (const [table, column] of [
      ['"order"', 'id'],
      ['recipient_confirmation', 'order_id'],
      ['recipient_contact_version', 'order_id'],
    ] as const) {
      await routes.admin.query(`update ${table} set responsible_hub_id = $1 where ${column} = $2`, [
        hub,
        order,
      ]);
    }
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

/** The version of the facts a call about the order is made about (the contract's `contact_version`: the newest row of the order's versions), read as the database holds it. */
export async function versionOf(routes: VendorRoutes, order: string): Promise<string> {
  const [row] = await routes.rows<{ id: string }>(
    `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
    [order],
  );
  if (row === undefined) throw new Error(`the order ${order} has no contact version`);
  return row.id;
}

/** The tables a recipient-side act writes about one order. */
const WRITTEN_ABOUT_AN_ORDER = [
  'recipient_contact_attempt',
  'recipient_call_claim',
  'recipient_contact_version',
  'recipient_agreement',
  'location_change_request',
  'recipient_hold_follow_up',
  'recipient_escalation',
  'recipient_hold_extension',
  'recipient_refusal_reinstatement',
  'vendor_hold_instruction',
  'contact_instruction',
  'vendor_contact_notice',
  'order_contact',
  'recipient_notice',
] as const;

/**
 * What the application holds about one order and in the places an act of the recipient's side writes outside it, as a count of rows: the proof that a refused request **did nothing** (no row, no event, no
 * envelope, no text, no stored answer), and that a request that was allowed did exactly what it should. The confirmation's own version stands for the order's `ETag` (it moves with every call).
 */
export async function effectsOf(
  routes: VendorRoutes,
  order: string,
): Promise<Readonly<Record<string, number | string>>> {
  const counts: Record<string, number | string> = {};
  for (const table of WRITTEN_ABOUT_AN_ORDER) {
    const [row] = await routes.rows<{ count: number }>(
      `select count(*)::int as count from ${table} where order_id = $1`,
      [order],
    );
    counts[table] = row?.count ?? -1;
  }
  const [events] = await routes.rows<{ count: number }>(
    `select count(*)::int as count from audit_event where object_id = $1`,
    [order],
  );
  counts.audit_event = events?.count ?? -1;
  for (const table of ['outbox', 'notification', 'idempotency_record', 'audit_event']) {
    const [row] = await routes.rows<{ count: number }>(
      `select count(*)::int as count from ${table}`,
    );
    counts[`all ${table}`] = row?.count ?? -1;
  }
  const [state] = await routes.rows<{ state: string; version: string }>(
    `select c.state, (select max(generation)::text from recipient_contact_version where order_id = c.order_id) as version from recipient_confirmation c where c.order_id = $1`,
    [order],
  );
  counts.state = `${state?.state ?? '-'}/${state?.version ?? '-'}`;
  return counts;
}

/** The forms a telephone number is written in (E.164, without the plus, and the national form with its zero): what a search for it in a sink must look for. */
export const formsOfNumber = (number: string): string[] => [
  number,
  number.slice(1),
  `0${number.slice(4)}`,
];

/** What every sink an act could leave a number in holds as text: the API's log, the metrics' exposition, the audit ledger, the outbox and the notifications. */
export async function sinksText(routes: VendorRoutes): Promise<string> {
  // One after the other: the administrator's connection is one client, and a second query sent while the first runs is the pattern `pg` is removing.
  const tables: string[] = [];
  for (const table of ['audit_event', 'outbox', 'notification']) {
    const rows = await routes.rows<{ text: string }>(
      `select row_to_json(t)::text as text from ${table} t`,
    );
    tables.push(rows.map((row) => row.text).join('\n'));
  }
  return [
    routes.kit.app.logs.text(),
    renderExposition(routes.metrics.snapshot(), []),
    ...tables,
  ].join('\n');
}
