import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import { fileContractSource } from '../../../src/platform/contract/contract-source.js';
import { renderExposition } from '../../../src/platform/metrics/exposition.js';
import type { TestClient, TestResponse } from '../../../src/test-support/test-client.js';
import { IMPLEMENTED_OPERATIONS } from '../../../src/tools/contract/implemented-scope.js';
import { presenting } from './http-sessions.js';
import type { ArrangedRider } from './runs.js';
import { HUB_B, OPS, type Actor } from './staff-routes.js';
import { VENDOR, type ArrangedVendor, type VendorRoutes } from './vendor-routes.js';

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
  'order_terms_agreement',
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

/** The counts a record's effects are made of: a number of rows or a text (the record's own state). */
export type Effects = Readonly<Record<string, number | string>>;

/**
 * What the application holds about **one record** and in the places an act of it writes outside it, as `effectsOf` does for an order (SLICE-002, Batch 12, Part D1, the run's side): the rows of each table that
 * names the record, the audit events about it, the global counts of the outbox, the notifications, the stored answers and the audit ledger, and the record's own state (`state` is one statement, `$1` the
 * record, whose one `state` column says what a refused act must not move: the version, the rider, the stops, the orders). The proof that a refused request **did nothing**, and that an allowed one did exactly what it should.
 */
export async function effectsAbout(
  routes: VendorRoutes,
  id: string,
  spec: {
    readonly tables: readonly (readonly [table: string, column: string])[];
    readonly state: string;
  },
): Promise<Effects> {
  const counts: Record<string, number | string> = {};
  for (const [table, column] of spec.tables) {
    const [row] = await routes.rows<{ count: number }>(
      `select count(*)::int as count from ${table} where ${column} = $1`,
      [id],
    );
    counts[table] = row?.count ?? -1;
  }
  const [events] = await routes.rows<{ count: number }>(
    `select count(*)::int as count from audit_event where object_id = $1`,
    [id],
  );
  counts.audit_event = events?.count ?? -1;
  const [state] = await routes.rows<{ state: string }>(spec.state, [id]);
  counts.state = state?.state ?? '-';
  return { ...counts, ...(await globalEffects(routes)) };
}

/** The places an act writes outside the record it is about, as counts of rows: the outbox, the notifications, the stored answers and the audit ledger. */
export async function globalEffects(routes: VendorRoutes): Promise<Effects> {
  const counts: Record<string, number> = {};
  for (const table of ['outbox', 'notification', 'idempotency_record', 'audit_event']) {
    const [row] = await routes.rows<{ count: number }>(
      `select count(*)::int as count from ${table}`,
    );
    counts[`all ${table}`] = row?.count ?? -1;
  }
  return counts;
}

/**
 * A delivery run's effects: its stops, approvals (and the attempts to approve), receipts, reports against the load, recalls, the cash expected of each parcel and the parcels a cancelled run holds, and its own
 * state (the state and the version, the rider, whether it was released or cancelled, each stop with its place, state and release, and the state of each order it carries). No act of the run's side writes an
 * envelope or a notification (`all outbox` and `all notification` are held by each refusal and by each success that says so).
 */
export const RUN_EFFECTS = {
  tables: [
    ['delivery_stop', 'delivery_run_id'],
    ['delivery_run_approval', 'delivery_run_id'],
    ['delivery_run_approval_attempt', 'delivery_run_id'],
    ['delivery_run_receipt', 'delivery_run_id'],
    ['delivery_load_discrepancy', 'delivery_run_id'],
    ['delivery_run_recall', 'delivery_run_id'],
    ['rider_cash_custody', 'delivery_run_id'],
    ['delivery_carry_restriction', 'source_run_id'],
  ],
  state: `select r.state || '/' || r.version::text || '/' || coalesce(r.assigned_rider_id::text, '-') || '/' || (r.released_for_confirmation_at is not null)::text || '/' || (r.cancelled_at is not null)::text
            || '/' || coalesce((select string_agg(right(s.id::text, 8) || ':' || s.state || ':' || s.sequence::text || ':' || (s.released_at is not null)::text, ',' order by s.sequence, s.id) from delivery_stop s where s.delivery_run_id = r.id), '-')
            || '/' || coalesce((select string_agg(o.fulfilment_state, ',' order by o.id) from "order" o where o.id in (select order_id from delivery_stop where delivery_run_id = r.id)), '-')
            || '/' || coalesce((select string_agg(x.state, ',' order by x.id) from delivery_run_approval x where x.delivery_run_id = r.id), '-')
            || '/' || coalesce((select string_agg(x.state, ',' order by x.id) from delivery_run_receipt x where x.delivery_run_id = r.id), '-')
            || '/' || coalesce((select string_agg(x.state, ',' order by x.id) from delivery_load_discrepancy x where x.delivery_run_id = r.id), '-')
            || '/' || coalesce((select string_agg(x.state, ',' order by x.id) from delivery_run_recall x where x.delivery_run_id = r.id), '-')
            || '/' || coalesce((select string_agg(x.state, ',' order by x.id) from rider_cash_custody x where x.delivery_run_id = r.id), '-') as state
       from delivery_run r where r.id = $1`,
} as const;

export const runEffectsOf = (routes: VendorRoutes, run: string): Promise<Effects> =>
  effectsAbout(routes, run, RUN_EFFECTS);

/**
 * An order's promise and the requests for a different place: the commitments (each with its sequence, its day and whether it was superseded), the requests (and whether each was decided), the calls and the confirmation's
 * state and version (a revision of the day or an accepted place resets or moves them), and the orders' own state.
 */
export const PROMISE_EFFECTS = {
  tables: [
    ['delivery_commitment', 'order_id'],
    ['location_change_request', 'order_id'],
    ['recipient_contact_attempt', 'order_id'],
    ['recipient_contact_version', 'order_id'],
  ],
  state: `select coalesce((select string_agg(c.sequence::text || ':' || c.committed_date::text || ':' || (c.superseded_at is not null)::text, ',' order by c.sequence) from delivery_commitment c where c.order_id = $1), '-')
            || '/' || coalesce((select string_agg(right(l.id::text, 8) || ':' || coalesce(l.decision, '-'), ',' order by l.id) from location_change_request l where l.order_id = $1), '-')
            || '/' || coalesce((select rc.state from recipient_confirmation rc where rc.order_id = $1), '-')
            || '/' || coalesce((select o.fulfilment_state from "order" o where o.id = $1), '-') as state`,
} as const;

export const promiseEffectsOf = (routes: VendorRoutes, order: string): Promise<Effects> =>
  effectsAbout(routes, order, PROMISE_EFFECTS);

/** A draft pickup manifest's effects: its stops and its own state (the state, the version, the rider, each stop with its place and state). */
export const MANIFEST_EFFECTS = {
  tables: [['pickup_stop', 'pickup_manifest_id']],
  state: `select m.state || '/' || m.version::text || '/' || coalesce(m.assigned_rider_id::text, '-')
            || '/' || coalesce((select string_agg(right(s.id::text, 8) || ':' || s.state || ':' || s.sequence::text || ':' || (s.released_at is not null)::text, ',' order by s.sequence, s.id) from pickup_stop s where s.pickup_manifest_id = m.id), '-') as state
       from pickup_manifest m where m.id = $1`,
} as const;

export const manifestEffectsOf = (routes: VendorRoutes, manifest: string): Promise<Effects> =>
  effectsAbout(routes, manifest, MANIFEST_EFFECTS);

/** A rider's day: its readiness records, the bike it holds and the reports of a bike, and its own state (the live bike, the check-in of each day). */
export const RIDER_EFFECTS = {
  tables: [
    ['rider_day_readiness', 'rider_id'],
    ['motorcycle_allocation', 'rider_id'],
  ],
  state: `select coalesce((select string_agg(a.registration || ':' || (a.released_at is not null)::text, ',' order by a.allocated_at, a.id) from motorcycle_allocation a where a.rider_id = $1), '-')
            || '/' || coalesce((select string_agg(c.service_date::text || ':' || c.status || ':' || coalesce(c.motorcycle_registration, '-'), ',' order by c.service_date) from rider_day_readiness c where c.rider_id = $1), '-')
            || '/' || (select count(*)::text || ':' || (count(*) filter (where cleared_at is not null))::text from motorcycle_report) as state`,
} as const;

export const riderEffectsOf = (routes: VendorRoutes, rider: string): Promise<Effects> =>
  effectsAbout(routes, rider, RIDER_EFFECTS);

/**
 * One request asked of one principal that must be refused: **the answer is the refusal named** (status and code) **and the application holds exactly what it held before** (`effects` read before and after). The
 * layer that refuses is the one the request reaches first, so the principals are asked in the order of the layers: the session that is gone (the guard), a key the session does not hold (authorization), a surface the
 * route does not serve, the scope of the record, and last the operation's own refusal.
 */
export async function expectRefused(
  label: string,
  effects: () => Promise<Effects>,
  ask: () => Promise<TestResponse>,
  expected: readonly [number, string],
): Promise<TestResponse> {
  const before = await effects();
  const answer = await ask();
  expect(refusalOf(answer), `${label}: ${answer.text.slice(0, 200)}`).toEqual(expected);
  expect(await effects(), `${label} wrote nothing`).toEqual(before);
  return answer;
}

/** A principal asking: the client that carries its session and the origin its surface sends (the Ops portal's for staff, the Vendor's for a Vendor, none for a rider). */
export interface Caller {
  readonly client: TestClient;
  readonly origin: string | null;
}
export const staffCaller = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
export const riderCaller = (rider: ArrangedRider): Caller => ({
  client: rider.client,
  origin: null,
});
export const vendorCaller = (client: TestClient): Caller => ({ client, origin: VENDOR });

/** One request as a `Caller` makes it: its body, the headers it carries and the origin its surface sends. */
export function sent(
  who: Caller,
  method: 'get' | 'post' | 'put',
  path: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<TestResponse> {
  const options = { ...(who.origin === null ? {} : { origin: who.origin }), headers };
  return method === 'get' ? who.client.get(path, options) : who.client[method](path, body, options);
}

/**
 * The principals a write of the staff is refused to, in the order of the layers that refuse them, each with the status and the code the contract gives it and with **nothing written** (`effects` before and after):
 * the session that was revoked (the guard: `SESSION_INVALID`), the session that lost the key it was issued with (authorization: `PERMISSION_DENIED`), a staff member who never held it (Finance), the Vendor
 * that sent the parcels (the surface and the key), an officer of another hub holding the same bundle (`foreign`: the scope of the record), and each rider (`riders`: the surface of a route the Rider app does not
 * reach, or the act's own refusal). `capable` makes an officer of the first hub holding the key, so that each narrowing starts from one that was not narrowed before; `others` adds what an act refuses by itself.
 */
export async function refusedToEveryoneElse(
  routes: VendorRoutes,
  spec: {
    readonly capable: () => Promise<Actor>;
    /** The authorization key the act needs: the narrowed session is made without it. */
    readonly key: string;
    readonly effects: () => Promise<Effects>;
    readonly ask: (who: Caller) => Promise<TestResponse>;
    readonly finance: Actor;
    readonly vendor: TestClient;
    /** An officer of another hub holding the same bundle, and what it is told. */
    readonly foreign: readonly [Actor, number, string];
    readonly riders?: readonly (readonly [
      label: string,
      rider: ArrangedRider,
      status: number,
      code: string,
    ])[];
    readonly others?: readonly (readonly [
      label: string,
      who: Caller,
      status: number,
      code: string,
    ])[];
  },
): Promise<void> {
  const ended = await spec.capable();
  await revoked(routes, ended.sessionId);
  await expectRefused('a revoked session', spec.effects, () => spec.ask(staffCaller(ended)), [
    401,
    'SESSION_INVALID',
  ]);
  const narrowed = await renewed(routes, await spec.capable(), { without: spec.key });
  await expectRefused(
    'a session that lost the key',
    spec.effects,
    () => spec.ask(staffCaller(narrowed)),
    [403, 'PERMISSION_DENIED'],
  );
  await expectRefused(
    'Finance, with neither key',
    spec.effects,
    () => spec.ask(staffCaller(spec.finance)),
    [403, 'PERMISSION_DENIED'],
  );
  await expectRefused(
    'the Vendor that sent the parcels',
    spec.effects,
    () => spec.ask(vendorCaller(spec.vendor)),
    [403, 'PERMISSION_DENIED'],
  );
  const [foreign, status, code] = spec.foreign;
  await expectRefused(
    'an officer of another hub',
    spec.effects,
    () => spec.ask(staffCaller(foreign)),
    [status, code],
  );
  for (const [label, rider, riderStatus, riderCode] of spec.riders ?? []) {
    await expectRefused(label, spec.effects, () => spec.ask(riderCaller(rider)), [
      riderStatus,
      riderCode,
    ]);
  }
  for (const [label, who, otherStatus, otherCode] of spec.others ?? []) {
    await expectRefused(label, spec.effects, () => spec.ask(who), [otherStatus, otherCode]);
  }
}

/**
 * The retry of a write of the staff, asked as `standards/security-test-matrix.md` rows `GBT-I3`, `GBT-I4` and `GBT-I6` and the review of Batch 12 ask it: **a retry is told the first answer only by the principal that made it and
 * only while that principal still reaches what the answer is about**. The maker asks under its key (the status the first answer has), asks again (the same answer, the same text, nothing more written), asks another
 * request under the same key (`IDEMPOTENCY_KEY_CONFLICT`), and then asks again **as the same officer under a session that no longer reaches the hub** (`hub`: told as a fresh key would be, never the stored answer) and
 * **under a session that lost the key** (`PERMISSION_DENIED`). `ask` takes the key and says whether the body is the changed one; it carries whatever the request needs (a token taken before the first answer, as a
 * client's retry carries the one it first sent).
 */
export async function retriedBy(
  routes: VendorRoutes,
  spec: {
    readonly capable: () => Promise<Actor>;
    readonly key: string;
    readonly effects: () => Promise<Effects>;
    readonly ask: (who: Caller, idempotency: string, changed: boolean) => Promise<TestResponse>;
    readonly status: number;
    /** What a session that lost the hub is told, as a fresh key would be. */
    readonly hub: readonly [number, string];
  },
): Promise<{ readonly first: TestResponse; readonly maker: Actor }> {
  const maker = await spec.capable();
  const idempotency = randomUUID();
  const first = await spec.ask(staffCaller(maker), idempotency, false);
  expect(first.status, first.text.slice(0, 300)).toBe(spec.status);
  const stored = await spec.effects();
  const again = await spec.ask(staffCaller(maker), idempotency, false);
  expect([again.status, again.text], 'the retry is told the first answer').toEqual([
    spec.status,
    first.text,
  ]);
  expect(await spec.effects(), 'the retry wrote nothing').toEqual(stored);
  expect(
    refusalOf(await spec.ask(staffCaller(maker), idempotency, true)),
    'another request under the key',
  ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  expect(await spec.effects(), 'the conflict wrote nothing').toEqual(stored);
  // The first session stays as it was issued; the store belongs to the principal and the operation and crosses both sessions. A new session's own issue is an event of its own: the effects are read after it.
  const away = await renewed(routes, maker, { hub: HUB_B });
  const beforeMoved = await spec.effects();
  const moved = await spec.ask(staffCaller(away), idempotency, false);
  expect(refusalOf(moved), 'a session that lost the hub').toEqual(spec.hub);
  expect(moved.text, 'the stored answer is not told to a session that lost the hub').not.toBe(
    first.text,
  );
  expect(await spec.effects(), 'the refused retry wrote nothing').toEqual(beforeMoved);
  const narrowed = await renewed(routes, maker, { without: spec.key });
  const beforeLost = await spec.effects();
  const lost = await spec.ask(staffCaller(narrowed), idempotency, false);
  expect(refusalOf(lost), 'a session that lost the key').toEqual([403, 'PERMISSION_DENIED']);
  expect(await spec.effects(), 'the refused retry wrote nothing').toEqual(beforeLost);
  return { first, maker };
}

/**
 * The media types each of the operations answers and takes, read from the contract (the operations must be implemented): the proof that none of them is an export or a file (a CSV, a PDF, an image, a
 * multipart body), which would need its negative-access test at those surfaces of `standards/engineering-standards.md` section 3.1. The claim "the family has no export and no file" is this reading.
 */
export function contentTypesOf(operations: readonly string[]): Record<string, string[]> {
  const contract = fileContractSource.load() as unknown as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
    components: {
      responses?: Record<string, { content?: Record<string, unknown> }>;
      requestBodies?: Record<string, { content?: Record<string, unknown> }>;
    };
  };
  expect(operations.every((id) => IMPLEMENTED_OPERATIONS.includes(id))).toBe(true);
  const contentOf = (
    node: unknown,
    shared: Record<string, { content?: Record<string, unknown> }> | undefined,
  ): string[] => {
    const body = node as { $ref?: string; content?: Record<string, unknown> };
    const resolved = body.$ref === undefined ? body : shared?.[body.$ref.split('/').pop() ?? ''];
    return Object.keys(resolved?.content ?? {});
  };
  const found: Record<string, string[]> = {};
  for (const item of Object.values(contract.paths)) {
    for (const operation of Object.values(item)) {
      const id = operation.operationId;
      if (typeof id !== 'string' || !operations.includes(id)) continue;
      const types = new Set<string>();
      for (const response of Object.values(
        (operation.responses ?? {}) as Record<string, unknown>,
      )) {
        for (const type of contentOf(response, contract.components.responses)) types.add(type);
      }
      if (operation.requestBody !== undefined) {
        for (const type of contentOf(operation.requestBody, contract.components.requestBodies)) {
          types.add(type);
        }
      }
      found[id] = [...types].toSorted();
    }
  }
  return found;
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
