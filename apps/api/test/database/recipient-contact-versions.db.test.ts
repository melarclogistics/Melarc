import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { arrangedDeliveryRun, comingDay } from './support/delivery-runs.js';
import { applyMigration } from './support/earlier-seed.js';
import { handOver } from './support/handed-over.js';
import { waitUntilBlockedBy } from './support/lock-wait.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  APPROVE_CORRECTION,
  consentOf,
  recordsAgreementIfNeeded,
  recordsCorrectionAgreementIfNeeded,
  type MovesShares,
} from './support/terms-agreement.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B4 (`AC-SLICE-002-24`, the clearance side of `-03`; the Product Owner's six answers of 14 December 2026 to the plan's section 9.3): a
 * call is bound to the version of the facts it was made about (the official number, the destination in force and the committed date); a call about
 * former facts is kept and counts for nothing; the three writers of those facts keep the confirmation and the order in step; and no payer is
 * corrected once an order is past dispatch. Orders are made through the routes, as the hub makes them, and closed, so each has its confirmation.
 */
const [ZONE_A, ZONE_B] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const KASOA = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (ZONE_A === undefined || ZONE_B === undefined || KASOA === undefined) {
  throw new Error('The seed has the zones the tests use');
}

const PHONE = '024 123 4567';
const DIALLED = '+233241234567';
const OTHER_PHONE = '024 555 0199';

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let senior: Actor;
let opsOfB: Actor;
let rider: ArrangedRider;
let otherRider: ArrangedRider;

beforeAll(async () => {
  routes = await startVendorRoutes({});
  await seedHubConfiguration(routes.database);
  for (const [alias, zone] of [
    ['madina', ZONE_A],
    ['adenta', ZONE_B],
    ['kasoa', KASOA],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  // As `hub-terms-change.db.test.ts` does: the corridor's flat fee moved to a day the hub does not serve, so that every day is an off day for it.
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1,
            jsonb_build_object('amount_minor', s.value -> 'amount_minor', 'days', jsonb_build_array('SUN'::text)), s.unit, clock_timestamp(), s.created_by
       from hub_setting as s
      where s.hub_id = $1 and s.setting_key = 'service_area_base_fee' and s.scope_ref = 'KASOA_CORRIDOR'
        and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)`,
    [HUB_A],
  );
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  otherRider = await arrangedRider(routes.kit, routes.admin, HUB_A);
}, 300_000);

// A session is allowed 120 requests a minute: each test is made by officers of its own.
beforeEach(async () => {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  opsOfB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
});

afterAll(async () => {
  await routes.stop();
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The database, as the application and as the administrator.

const staff = (key: string, principalId: string = randomUUID()): SecurityContext => ({
  principalType: 'STAFF',
  principalId,
  sessionId: randomUUID(),
  surface: 'OPS_PORTAL',
  authorizationKey: key,
  hubScopeMode: 'SET',
  authorizedHubIds: [HUB_A],
  correlationId: 'recipient-contact-versions',
});

async function asApplication(
  context: SecurityContext,
  text: string,
): Promise<Record<string, unknown>[] | { code: string; detail?: string; hint?: string }> {
  try {
    return await routes.built.service.transactionWithContext(
      context,
      async (tx) => (await tx.execute(sql.raw(text))).rows,
    );
  } catch (error) {
    const server = serverErrorIn(error);
    return {
      code: server?.code ?? 'other',
      ...(server?.detail === undefined ? {} : { detail: server.detail }),
      ...(server?.hint === undefined ? {} : { hint: server.hint }),
    };
  }
}

/** Statements run by the administrator with every trigger off: how a test puts a record into a state that no operation can make yet. */
async function arranged(...statements: readonly (readonly [string, unknown[]])[]): Promise<void> {
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    for (const [text, values] of statements) await routes.admin.query(text, values);
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
}

const orderRow = async (
  order: string,
): Promise<{ fulfilment_state: string; commercial_state: string; version: number }> => {
  const [row] = await routes.rows<{
    fulfilment_state: string;
    commercial_state: string;
    version: number;
  }>(`select fulfilment_state, commercial_state, version from "order" where id = $1`, [order]);
  if (row === undefined) throw new Error('no such order');
  return row;
};
const versionsOf = (order: string) =>
  routes.rows<{
    id: string;
    generation: number;
    official_phone: string;
    cause: string;
    destination: { address?: string };
  }>(
    `select id, generation, official_phone, cause, destination from recipient_contact_version where order_id = $1 order by generation`,
    [order],
  );
const attemptsOf = (order: string) =>
  routes.rows<{
    contact_version_id: string | null;
    superseded: boolean;
    contact_number_used: string | null;
    location_change_request_id: string | null;
    pre_dispatch_outcome: string;
  }>(
    `select contact_version_id, superseded, contact_number_used, location_change_request_id, pre_dispatch_outcome
       from recipient_contact_attempt where order_id = $1 order by performed_at, id`,
    [order],
  );
const events = (code: string, order: string) =>
  routes.rows<{
    previous_state: string | null;
    resulting_state: string | null;
    detail: Record<string, unknown> | null;
  }>(
    `select previous_state, resulting_state, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, order],
  );

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Orders, calls and the three writers through the routes.

const ORDER = (id: string): string => `${API}/orders/${id}`;
const CONFIRMATION = (id: string): string => `${ORDER(id)}/confirmation`;
const ATTEMPTS = (id: string): string => `${CONFIRMATION(id)}/attempts`;
const LIST = `${API}/recipient-confirmations`;
const CHANGES = `${API}/order-terms-changes`;

/** A photo intake, one order for its one parcel at Madina (confirmed and frozen, the recipient paying), and the intake closed: its confirmation is made. */
async function closedOrder(): Promise<string> {
  const done = await handOver(routes, vendor, days, { collected: [1], photos: true });
  const intakeId = done.intakes[0]?.id ?? '';
  const stopId = done.run.stops[0]?.id ?? '';
  await routes.admin.query(
    `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = $2 where pickup_stop_id = $1`,
    [stopId, new Date(Date.now() - 3 * 60 * 60 * 1000)],
  );
  const intake = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
  const parcel = (intake.json() as { parcels: { id: string }[] }).parcels[0];
  const finished = await officer.client.post(
    `${API}/hub-intakes/${intakeId}/check-in`,
    { all_arrived: true, confirmed_count: 1 },
    {
      origin: OPS,
      headers: { 'If-Match': intake.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(finished.status, finished.text).toBe(200);
  const sent = {
    parcel_id: parcel?.id,
    recipient: {
      name: 'Ama Mensah',
      phone: PHONE,
      location: { address: '12 Madina Estate, near the market' },
    },
    size_class: 'SMALL',
  };
  const preview = await officer.client.post(`${API}/hub-intakes/${intakeId}/orders/preview`, sent, {
    origin: OPS,
  });
  expect(preview.status, preview.text).toBe(200);
  const after = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
  const made = await officer.client.post(
    `${API}/hub-intakes/${intakeId}/orders`,
    { ...sent, reviewed_terms: (preview.json() as { terms_token: string }).terms_token },
    {
      origin: OPS,
      headers: { 'If-Match': after.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(made.status, made.text).toBe(201);
  const order = (made.json() as { id: string }).id;
  const closed = await asApplication(
    staff('hub.intake.close'),
    `select previous_state from melarc.close_intake('${intakeId}', null, null)`,
  );
  expect(Array.isArray(closed), JSON.stringify(closed)).toBe(true);
  return order;
}

interface Confirmation {
  readonly state: string;
  readonly contact_version: string;
  readonly refined_location_note: string | null;
  readonly confirmation_attempts: readonly {
    readonly outcome: string;
    readonly superseded: boolean;
    readonly reason_code: string | null;
  }[];
}
interface Item {
  readonly order_id: string;
  readonly contact_version: string;
  readonly last_outcome: string | null;
  readonly last_attempted_by: string | null;
}

async function confirmationOf(
  order: string,
  caller: Actor | ArrangedRider = officer,
): Promise<Confirmation> {
  const response = await caller.client.get(CONFIRMATION(order));
  expect(response.status, response.text).toBe(200);
  return response.json() as Confirmation;
}
const versionOf = async (order: string): Promise<string> =>
  (await confirmationOf(order)).contact_version;
async function itemOf(order: string): Promise<Item> {
  const response = await officer.client.get(`${LIST}?view=ALL&page_size=100`);
  expect(response.status, response.text).toBe(200);
  const found = (response.json() as { items: Item[] }).items.find(
    (item) => item.order_id === order,
  );
  if (found === undefined) throw new Error('the order is not listed');
  return found;
}

function call(
  caller: Actor | ArrangedRider,
  order: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> {
  return caller.client.post(ATTEMPTS(order), body, {
    headers: { 'Idempotency-Key': key },
    ...('identity' in caller ? { origin: OPS } : {}),
  });
}
async function confirmed(order: string): Promise<void> {
  const response = await call(officer, order, {
    outcome: 'confirmed',
    contact_version: await versionOf(order),
  });
  expect(response.status, response.text).toBe(201);
}

/**
 * A transaction of the application that runs one statement and then **holds its locks** until `release`. `pid` resolves with its backend once the
 * statement has run, and rejects if the statement fails, so that a test fails at once and never waits out its bound.
 */
function holding(
  context: SecurityContext,
  statement: string,
): { readonly pid: Promise<number>; readonly release: () => void; readonly done: Promise<void> } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held: (pid: number) => void = () => undefined;
  let failed: (error: unknown) => void = () => undefined;
  const pid = new Promise<number>((resolve, reject) => {
    held = resolve;
    failed = reject;
  });
  const done = routes.built.service.transactionWithContext(context, async (tx) => {
    await tx.execute(sql.raw(statement));
    const backend = await tx.execute(sql`select pg_backend_pid() as pid`);
    held((backend.rows[0] as { pid: number }).pid);
    await gate;
  });
  done.catch(failed);
  return { pid, release, done };
}

const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

const refusal = (response: TestResponse): [number, string | undefined, string | undefined] => {
  const parsed = response.json() as {
    code?: string;
    details?: { rule?: string; violations?: { rule?: string }[] };
  };
  return [
    response.status,
    parsed.code,
    parsed.details?.rule ?? parsed.details?.violations?.[0]?.rule,
  ];
};

async function correct(order: string, recipient: Record<string, unknown>): Promise<TestResponse> {
  return officer.client.post(
    `${ORDER(order)}/recipient-correction`,
    { note: 'The recipient gave it again', recipient },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(order)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
}
async function corrected(order: string, recipient: Record<string, unknown>): Promise<void> {
  const response = await correct(order, recipient);
  expect(response.status, response.text).toBe(200);
}

async function askPayer(order: string, intent: string): Promise<TestResponse> {
  return officer.client.post(
    `${ORDER(order)}/payer-correction`,
    { proposed: { payer_intent: intent }, note: 'The vendor and the recipient agreed' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(order)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
}
async function decidePayer(
  correction: string,
  decision: 'APPROVE' | 'REJECT',
): Promise<TestResponse> {
  // An approval that raises a payer's share rests on that payer's agreement (contract 5.209.0): recorded by the officer who asked, and the Vendor's consent named with the decision.
  if (decision === 'APPROVE') await recordsCorrectionAgreementIfNeeded(officer, correction);
  return senior.client.post(
    `${API}/payer-corrections/${correction}/decision`,
    decision === 'APPROVE' ? APPROVE_CORRECTION : { decision },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${API}/payer-corrections/${correction}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
}
async function payer(order: string, intent: 'SENDER_PAYS_FULL' | 'RECIPIENT_PAYS'): Promise<void> {
  const asked = await askPayer(order, intent);
  expect(asked.status, asked.text).toBe(201);
  const decided = await decidePayer((asked.json() as { id: string }).id, 'APPROVE');
  expect(decided.status, decided.text).toBe(200);
}

async function termsChange(order: string, address: string): Promise<string> {
  const requested = await officer.client.post(
    `${ORDER(order)}/terms-change`,
    { location: { address }, note: 'The recipient gave the address again' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(order)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(requested.status, requested.text).toBe(201);
  const change = requested.json() as MovesShares & { kind: string; reviewed_terms: string };
  // A share that rises is agreed by the one that pays it (the owner's decision 1 of 22 December 2026): the recipient's agreement is recorded by the officer who asked, the Vendor's consent goes with the decision.
  await recordsAgreementIfNeeded(officer, change);
  const decided = await senior.client.post(
    `${CHANGES}/${change.id}/decision`,
    { decision: 'APPROVE', reviewed_terms: change.reviewed_terms, ...consentOf(change) },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${CHANGES}/${change.id}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(decided.status, decided.text).toBe(200);
  return change.kind;
}

/** A draft run arranged by the administrator, with one stop for the order, assigned to the rider. */
/** A draft of one order released for calls, so that its rider holds the call (task C1's gate; C4 releases it through the API). */
async function draftRunWith(
  order: string,
  assigned: ArrangedRider,
): Promise<{ run: string; stop: string }> {
  const made = await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    rider: assigned.id,
    date: comingDay(),
    released: true,
  });
  return { run: made.id, stop: made.stops[0] ?? '' };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------

describe('a call is made against one version of the facts (SLICE-002, task B4)', () => {
  // Break caught: a read that names no version, a call accepted without one, or one for another order's facts, leaving an attempt behind.
  it('names the version on both reads, and refuses a call with none, an invented one or another order’s, writing nothing', async () => {
    const order = await closedOrder();
    const other = await closedOrder();
    const read = await confirmationOf(order);
    expect((await itemOf(order)).contact_version).toBe(read.contact_version);
    expect((await versionsOf(order)).map((row) => [row.id, row.generation, row.cause])).toEqual([
      [read.contact_version, 1, 'OPENED'],
    ]);
    const missing = await call(officer, order, { outcome: 'confirmed' });
    expect(refusal(missing).slice(0, 2)).toEqual([400, 'VALIDATION_FAILED']);
    for (const version of [randomUUID(), await versionOf(other)]) {
      const refused = await call(officer, order, {
        outcome: 'confirmed',
        contact_version: version,
      });
      expect(refusal(refused)).toEqual([400, 'VALIDATION_FAILED', 'contact_version_unknown']);
    }
    expect(await attemptsOf(order)).toEqual([]);
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
  });

  // Break caught: the application's login reading the number or place a version holds, writing one or running the reconciliation itself, or a
  // version changed after it was written.
  it('keeps the facts of a version from the application’s login, and a version as it was written', async () => {
    const order = await closedOrder();
    for (const statement of [
      `select official_phone from recipient_contact_version where order_id = '${order}'`,
      `select destination from recipient_contact_version where order_id = '${order}'`,
      `insert into recipient_contact_version (id, order_id, responsible_hub_id, generation, destination, cause) values (gen_random_uuid(), '${order}', '${HUB_A}', 2, '{}'::jsonb, 'OPENED')`,
      `select * from melarc.reconcile_recipient_confirmation('${order}', 'TERMS_CHANGE')`,
      `select * from melarc.recipient_contact_facts('${order}')`,
    ]) {
      expect(await asApplication(staff('dispatch.read'), statement), statement).toMatchObject({
        code: '42501',
      });
    }
    await expect(
      routes.admin.query(
        `update recipient_contact_version set generation = 2 where order_id = $1`,
        [order],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      routes.admin.query(`delete from recipient_contact_version where order_id = $1`, [order]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  // Break caught: a number corrected back to what it was reviving the version a call was made against before the first correction.
  it('keeps a call against a former version once, as made, and never revives that version when the number goes back', async () => {
    const order = await closedOrder();
    const first = await versionOf(order);
    await corrected(order, { phone: OTHER_PHONE });
    const second = await versionOf(order);
    await corrected(order, { phone: PHONE });
    const third = await versionOf(order);
    expect(new Set([first, second, third]).size).toBe(3);

    const key = randomUUID();
    const stale = {
      outcome: 'confirmed',
      refined_location_note: 'The blue gate',
      contact_version: first,
    };
    const refused = await call(officer, order, stale, key);
    expect(refusal(refused)).toEqual([409, 'STATE_CONFLICT', 'contact_superseded']);
    expect(await attemptsOf(order)).toEqual([
      {
        contact_version_id: first,
        superseded: true,
        contact_number_used: DIALLED,
        location_change_request_id: null,
        pre_dispatch_outcome: 'confirmed',
      },
    ]);
    const after = await confirmationOf(order);
    expect(after).toMatchObject({
      state: 'AWAITING_ATTEMPT',
      refined_location_note: null,
      contact_version: third,
    });
    expect(after.confirmation_attempts).toMatchObject([{ outcome: 'confirmed', superseded: true }]);
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await itemOf(order)).last_outcome).toBeNull();
    expect(
      (await events('dispatch.confirmation.attempted', order)).map((event) => event.detail),
    ).toEqual([expect.objectContaining({ superseded: true })]);
    expect(await events('dispatch.confirmation.confirmed', order)).toEqual([]);

    // The same request again is told the same, and nothing is written twice.
    const again = await call(officer, order, stale, key);
    expect(refusal(again)).toEqual([409, 'STATE_CONFLICT', 'contact_superseded']);
    expect(await attemptsOf(order)).toHaveLength(1);
    // The same key with another body is another request.
    const other = await call(officer, order, { ...stale, contact_version: third }, key);
    expect(refusal(other).slice(0, 2)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    // A call against the present version goes through.
    const made = await call(officer, order, { outcome: 'confirmed', contact_version: third });
    expect(made.status, made.text).toBe(201);
    expect((await orderRow(order)).fulfilment_state).toBe('READY_FOR_DISPATCH');
  });

  // Break caught: a superseded call that makes a location request, moves a held record out of its hold, or counts as the last call.
  it('lets a superseded call correct nothing, hold nothing and clear no hold', async () => {
    const order = await closedOrder();
    const first = await versionOf(order);
    const held = await call(officer, order, {
      outcome: 'address_correction',
      corrected_address: { address: '30 Ridge Road' },
      contact_version: first,
    });
    expect(held.status, held.text).toBe(201);
    await corrected(order, { phone: OTHER_PHONE });
    for (const body of [
      { outcome: 'confirmed' },
      { outcome: 'address_correction', corrected_address: { address: '31 Ridge Road' } },
      { outcome: 'unreachable', reason_code: 'RECIPIENT_DECLINED', note: 'Said no' },
    ]) {
      const refused = await call(officer, order, { ...body, contact_version: first });
      expect(refusal(refused)).toEqual([409, 'STATE_CONFLICT', 'contact_superseded']);
    }
    expect((await confirmationOf(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    const requests = await routes.rows(
      `select id from location_change_request where order_id = $1`,
      [order],
    );
    expect(requests).toHaveLength(1);
    expect(
      (await attemptsOf(order)).map((row) => [
        row.superseded,
        row.location_change_request_id !== null,
      ]),
    ).toEqual([
      [false, true],
      [true, false],
      [true, false],
      [true, false],
    ]);
    expect((await itemOf(order)).last_outcome).toBeNull();
  });
});

describe('the writers of the recipient’s facts keep the confirmation and the order in step (SLICE-002, task B4)', () => {
  // Break caught: a confirmed, ready parcel that stays cleared after its number changed, a name change that resets it, or a reset told twice.
  it('resets a confirmed, ready parcel once when its number changes, and changes nothing for a name', async () => {
    const order = await closedOrder();
    await confirmed(order);
    const version = await versionOf(order);
    await corrected(order, { name: 'Ama Serwaa' });
    expect(await confirmationOf(order)).toMatchObject({
      state: 'CONFIRMED',
      contact_version: version,
    });
    expect((await orderRow(order)).fulfilment_state).toBe('READY_FOR_DISPATCH');
    expect(await events('dispatch.confirmation.reset', order)).toEqual([]);

    const response = await correct(order, { phone: OTHER_PHONE });
    expect(response.status, response.text).toBe(200);
    // The answer carries the order's final version: the one a later act must name.
    expect(response.header('etag')).toBe(await etagOf(officer, ORDER(order)));
    expect(await confirmationOf(order)).toMatchObject({ state: 'AWAITING_ATTEMPT' });
    expect(await versionOf(order)).not.toBe(version);
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await events('dispatch.confirmation.reset', order)).toEqual([
      {
        previous_state: 'CONFIRMED',
        resulting_state: 'AWAITING_ATTEMPT',
        detail: expect.objectContaining({
          cause: 'RECIPIENT_CORRECTION',
          order_returned: true,
        }) as unknown,
      },
    ]);
    // The former call is in the record, and is not the last call of the present facts.
    expect((await confirmationOf(order)).confirmation_attempts).toMatchObject([
      { outcome: 'confirmed', superseded: false },
    ]);
    expect((await itemOf(order)).last_outcome).toBeNull();
  });

  // Break caught: a landmark of the former place left on the record or on the stop the rider will read.
  it('clears the landmark of a place that moved, on the record and on the draft stop', async () => {
    const order = await closedOrder();
    const { stop } = await draftRunWith(order, rider);
    const made = await call(rider, order, {
      outcome: 'confirmed',
      refined_location_note: 'The blue gate',
      contact_version: (await confirmationOf(order, rider)).contact_version,
    });
    expect(made.status, made.text).toBe(201);
    const stopNote = async () =>
      (
        await routes.rows<{ refined_location_note: string | null }>(
          `select refined_location_note from delivery_stop where id = $1`,
          [stop],
        )
      )[0]?.refined_location_note;
    expect(await stopNote()).toBe('The blue gate');
    await corrected(order, { location: { address: '14 Madina Estate, by the pharmacy' } });
    expect((await confirmationOf(order)).refined_location_note).toBeNull();
    expect(await stopNote()).toBeNull();
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
  });

  // Break caught: a change of route or a repricing that leaves a confirmation standing for the former place, or a repricing that clears it.
  it('resets the confirmation on a change of route and on a repricing', async () => {
    const routed = await closedOrder();
    await confirmed(routed);
    expect(await termsChange(routed, '5 Adenta Road, behind the church')).toBe('ROUTE_ONLY');
    expect((await confirmationOf(routed)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(routed)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(
      (await events('dispatch.confirmation.reset', routed)).map((event) => event.detail),
    ).toEqual([expect.objectContaining({ cause: 'TERMS_CHANGE' })]);

    const priced = await closedOrder();
    await payer(priced, 'SENDER_PAYS_FULL');
    await confirmed(priced);
    expect((await orderRow(priced)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await termsChange(priced, '7 Kasoa Main Road, near the junction')).toBe('REPRICE');
    expect((await confirmationOf(priced)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(priced)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await events('delivery.dispatch.cleared', priced)).toEqual([]);
  });

  // Break caught: a gate and a changed fact arriving together that clear the parcel on the former confirmation.
  it('invalidates the former confirmation before it looks at a gate that opened in the same act', async () => {
    const order = await closedOrder();
    await payer(order, 'SENDER_PAYS_FULL');
    await confirmed(order);
    await arranged([
      `update "order" set recipient = jsonb_set(recipient, '{phone}', '"+233245550199"'), commercial_state = 'NO_VENDOR_CHARGE' where id = $1`,
      [order],
    ]);
    // As the writers call it: the reconciliation is no login's to call, so the administrator stands in for the writer's definer.
    const done = await routes.admin.query<{ confirmation_reset: boolean; order_cleared: boolean }>(
      `select confirmation_reset, order_cleared from melarc.reconcile_recipient_confirmation($1, 'PAYER_CORRECTION')`,
      [order],
    );
    expect(done.rows).toEqual([{ confirmation_reset: true, order_cleared: false }]);
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });

  // Break caught: an order confirmed before its gate opened that stays held, a gate that closes undoing a confirmation, or a clearance told twice.
  it('clears a confirmed parcel once when its gate opens, keeps it when the gate closes and tells no second clearance', async () => {
    const order = await closedOrder();
    await payer(order, 'SENDER_PAYS_FULL');
    await confirmed(order);
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    const version = await versionOf(order);

    await payer(order, 'RECIPIENT_PAYS');
    expect(await orderRow(order)).toMatchObject({
      fulfilment_state: 'READY_FOR_DISPATCH',
      commercial_state: 'NO_VENDOR_CHARGE',
    });
    await payer(order, 'SENDER_PAYS_FULL');
    expect(await orderRow(order)).toMatchObject({
      fulfilment_state: 'READY_FOR_DISPATCH',
      commercial_state: 'PAYMENT_REQUIRED',
    });
    await payer(order, 'RECIPIENT_PAYS');
    expect((await confirmationOf(order)).state).toBe('CONFIRMED');
    expect(await versionOf(order)).toBe(version);
    expect(await events('delivery.dispatch.cleared', order)).toEqual([
      {
        previous_state: 'AWAITING_RECIPIENT_CONFIRMATION',
        resulting_state: 'READY_FOR_DISPATCH',
        detail: expect.objectContaining({ cause: 'PAYER_CORRECTION' }) as unknown,
      },
    ]);
  });

  // Break caught: a gate that opens clearing a parcel whose recipient has not confirmed.
  it('clears nothing that is not confirmed', async () => {
    const order = await closedOrder();
    await payer(order, 'SENDER_PAYS_FULL');
    await payer(order, 'RECIPIENT_PAYS');
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(await events('delivery.dispatch.cleared', order)).toEqual([]);
  });

  // Break caught: the amount recorded at the receipt moved by a later correction, asked or decided, whether the order was ready first or not.
  it('takes no payer request and no decision once an order is past dispatch, and none on a paid order', async () => {
    const order = await closedOrder();
    const asked = await askPayer(order, 'SENDER_PAYS_FULL');
    expect(asked.status, asked.text).toBe(201);
    const correction = (asked.json() as { id: string }).id;
    // A parcel carried conditionally goes to ASSIGNED straight from awaiting its recipient: no operation makes that move yet.
    for (const state of ['ASSIGNED', 'AT_HUB_AFTER_FAILURE']) {
      await arranged([`update "order" set fulfilment_state = $2 where id = $1`, [order, state]]);
      for (const decision of ['APPROVE', 'REJECT'] as const) {
        expect(refusal(await decidePayer(correction, decision))).toEqual([
          409,
          'STATE_CONFLICT',
          'order_dispatched',
        ]);
      }
    }
    const other = await closedOrder();
    await arranged([`update "order" set fulfilment_state = 'ASSIGNED' where id = $1`, [other]]);
    expect(refusal(await askPayer(other, 'SENDER_PAYS_FULL'))).toEqual([
      409,
      'STATE_CONFLICT',
      'order_dispatched',
    ]);

    await arranged([
      `update "order" set fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION', commercial_state = 'PREPAID' where id = $1`,
      [order],
    ]);
    expect(refusal(await decidePayer(correction, 'APPROVE'))).toEqual([
      409,
      'STATE_CONFLICT',
      'order_progressed',
    ]);
    expect(refusal(await correct(order, { phone: OTHER_PHONE }))).toEqual([
      409,
      'STATE_CONFLICT',
      'order_progressed',
    ]);
    const another = await closedOrder();
    await arranged([`update "order" set commercial_state = 'PREPAID' where id = $1`, [another]]);
    expect(refusal(await askPayer(another, 'SENDER_PAYS_FULL'))).toEqual([
      409,
      'STATE_CONFLICT',
      'order_not_correctable',
    ]);
    const [kept] = await routes.rows<{ state: string; payer_allocation: { sender_minor: number } }>(
      `select c.state, o.payer_allocation from payer_correction c join "order" o on o.id = c.order_id where c.id = $1`,
      [correction],
    );
    expect(kept).toMatchObject({ state: 'REQUESTED', payer_allocation: { sender_minor: 0 } });
    expect(await versionsOf(order)).toHaveLength(1);
  });

  // Break caught: a correction that commits while the confirmation it should reset does not.
  it('takes the whole correction back when the reconciliation fails', async () => {
    const order = await closedOrder();
    await confirmed(order);
    await routes.admin.query(`
      create function public.refuse_contact_version() returns trigger language plpgsql as $$
      begin raise exception 'no version' using errcode = '23514', detail = 'reason=STATE_CONFLICT', hint = 'rule=test'; end $$`);
    await routes.admin.query(
      `create trigger refuse_contact_version before insert on recipient_contact_version for each row execute function public.refuse_contact_version()`,
    );
    try {
      const refused = await correct(order, { phone: OTHER_PHONE });
      expect(refused.status).toBeGreaterThanOrEqual(400);
    } finally {
      await routes.admin.query(`drop trigger refuse_contact_version on recipient_contact_version`);
      await routes.admin.query(`drop function public.refuse_contact_version()`);
    }
    const [row] = await routes.rows<{ phone: string; amendments: number }>(
      `select o.recipient ->> 'phone' as phone, (select count(*)::int from order_amendment a where a.order_id = o.id) as amendments from "order" o where o.id = $1`,
      [order],
    );
    expect(row).toEqual({ phone: DIALLED, amendments: 0 });
    expect((await confirmationOf(order)).state).toBe('CONFIRMED');
    expect((await orderRow(order)).fulfilment_state).toBe('READY_FOR_DISPATCH');
    expect(await versionsOf(order)).toHaveLength(1);
  });
});

describe('a clearance the database refuses is told by name (SLICE-002, task B4; the two reasons B1 left unmapped)', () => {
  // Break caught: a refusal of the order's guard answered as a server fault, or half of the call kept when it is refused. With the call holding the
  // order's lock neither can happen today: a trigger before the guard stands in for a change that would allow one.
  it.each([
    ['ORDER_NOT_COMMERCIALLY_CLEARED', 'ORDER_NOT_COMMERCIALLY_CLEARED'],
    ['RECIPIENT_NOT_CONFIRMED', 'DISPATCH_NOT_CLEARED'],
  ])('answers %s as %s and keeps nothing of the call', async (reason, code) => {
    const order = await closedOrder();
    const version = await versionOf(order);
    await routes.admin.query(`
      create function public.refuse_clearance() returns trigger language plpgsql as $$
      begin
        if new.fulfilment_state = 'READY_FOR_DISPATCH' then
          raise exception 'refused' using errcode = '23514', detail = 'reason=${reason}';
        end if;
        return new;
      end $$`);
    await routes.admin.query(
      `create trigger aa_refuse_clearance before update on "order" for each row execute function public.refuse_clearance()`,
    );
    try {
      const refused = await call(officer, order, {
        outcome: 'confirmed',
        contact_version: version,
      });
      expect(refusal(refused).slice(0, 2)).toEqual([422, code]);
    } finally {
      await routes.admin.query(`drop trigger aa_refuse_clearance on "order"`);
      await routes.admin.query(`drop function public.refuse_clearance()`);
    }
    expect(await attemptsOf(order)).toEqual([]);
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });
});

describe('the database holds the reset and the return to the changed facts (SLICE-002, task B4; D-02-26)', () => {
  /** A statement as the database's owner under the reconciliation's own label, undone either way: what refused it, or `ran`. */
  async function underReset(text: string): Promise<string> {
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local role melarc_owner');
      await routes.admin.query(
        `select set_config('melarc.principal_type', 'SYSTEM', true), set_config('melarc.task_capability', 'confirmation_reset', true)`,
      );
      await routes.admin.query(text);
      return 'ran';
    } catch (error) {
      return `${serverErrorIn(error)?.code ?? 'other'}:${serverErrorIn(error)?.message ?? String(error)}`;
    } finally {
      await routes.admin.query('rollback');
    }
  }

  // Break caught: a confirmed call reset or a cleared order returned by a statement that changed no fact, whatever label it asserts, or a
  // superseded call moving the record.
  it('resets and returns for no statement that changed no fact, and moves nothing beside a superseded call', async () => {
    const order = await closedOrder();
    await confirmed(order);
    const reset = `update recipient_confirmation set state = 'AWAITING_ATTEMPT' where order_id = '${order}'`;
    const back = `update "order" set fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' where id = '${order}'`;
    await expect(routes.admin.query(reset)).rejects.toMatchObject({ code: '23514' });
    await expect(routes.admin.query(back)).rejects.toMatchObject({ code: '23514' });
    expect(await underReset(reset)).toMatch(
      /^23514:a recipient confirmation is reset only beside the version of its changed facts/,
    );
    expect(await underReset(back)).toMatch(
      /^23514:an order returns to await its recipient only when what the recipient confirmed changed/,
    );

    const other = await closedOrder();
    const version = await versionOf(other);
    await routes.admin.query('begin');
    try {
      await routes.admin.query(
        `insert into recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, performed_by_actor_type, performed_by, outcome, pre_dispatch_outcome,
                                                contact_number_used, contact_version_id, superseded)
         values (gen_random_uuid(), $1, $2, 'PRE_DISPATCH', 'OPS', gen_random_uuid(), 'SUCCESSFUL', 'confirmed', '+233241234567', $3, true)`,
        [other, HUB_A, version],
      );
      await expect(
        routes.admin.query(
          `update recipient_confirmation set state = 'CONFIRMED' where order_id = $1`,
          [other],
        ),
      ).rejects.toMatchObject({ code: '23514', message: 'a superseded call moves nothing' });
    } finally {
      await routes.admin.query('rollback');
    }
  });
});

describe('who may submit, and a call racing a correction (SLICE-002, task B4)', () => {
  // Break caught: a stored answer replayed to a rider who no longer holds the call, arrangements lost with a new rider, or another hub told of the order.
  it('refuses a replaced rider’s retry, keeps what was arranged and tells another hub nothing', async () => {
    const order = await closedOrder();
    const { run } = await draftRunWith(order, rider);
    const version = (await confirmationOf(order, rider)).contact_version;
    const key = randomUUID();
    const body = { outcome: 'confirmed', contact_version: version };
    const made = await call(rider, order, body, key);
    expect(made.status, made.text).toBe(201);
    await routes.admin.query(`update delivery_run set assigned_rider_id = $2 where id = $1`, [
      run,
      otherRider.id,
    ]);
    expect(refusal(await call(rider, order, body, key)).slice(0, 2)).toEqual([404, 'NOT_FOUND']);
    const read = await confirmationOf(order, otherRider);
    expect(read).toMatchObject({ state: 'CONFIRMED', contact_version: version });
    expect((await orderRow(order)).fulfilment_state).toBe('READY_FOR_DISPATCH');
    expect(refusal(await call(opsOfB, order, body)).slice(0, 2)).toEqual([404, 'NOT_FOUND']);
    expect(await attemptsOf(order)).toHaveLength(1);
  });

  // Break caught: a call that reads the facts before the correction commits and then confirms them, or a deadlock between the two.
  it('waits for a correction that is committing, then keeps the call as superseded', async () => {
    const order = await closedOrder();
    const version = await versionOf(order);
    const [row] = await routes.rows<{ recipient: Record<string, unknown>; version: number }>(
      `select recipient, version from "order" where id = $1`,
      [order],
    );
    const recipient = JSON.stringify({ ...row?.recipient, phone: '+233245550199' }).replaceAll(
      "'",
      "''",
    );
    const correcting = holding(
      staff('hub.intake.itemize', officer.identity.id),
      `select * from melarc.correct_order_recipient('${order}', ${String(row?.version)}, '${randomUUID()}', 'Gave another number', '${recipient}'::jsonb)`,
    );
    const holder = await correcting.pid;
    const calling = call(officer, order, { outcome: 'confirmed', contact_version: version });
    await waitUntilBlockedBy(routes.admin, holder, 'the call', calling);
    correcting.release();
    await correcting.done;
    expect(refusal(await calling)).toEqual([409, 'STATE_CONFLICT', 'contact_superseded']);
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await attemptsOf(order)).map((each) => each.superseded)).toEqual([true]);
  });

  // Break caught: a call that reads the gate before the correction that opens it commits, and so leaves a confirmed parcel held for ever: the call
  // takes the order's lock first, as the writers do (the confirmation's lock alone would let it read the gate as it was).
  it('waits for a gate that is opening, then clears what it confirms', async () => {
    const order = await closedOrder();
    await payer(order, 'SENDER_PAYS_FULL');
    const version = await versionOf(order);
    const asked = await askPayer(order, 'RECIPIENT_PAYS');
    expect(asked.status, asked.text).toBe(201);
    const correction = (asked.json() as { id: string }).id;
    const [row] = await routes.rows<{ version: number }>(
      `select version from payer_correction where id = $1`,
      [correction],
    );
    // The recipient's share rises (the Vendor paid it all): the officer who asked records what the recipient agreed to pay before the checker's decision, which the database asks for (contract 5.209.0). The record moves the
    // correction's version no more than a read does, so the version read next is the one decided.
    await recordsCorrectionAgreementIfNeeded(officer, correction);
    const deciding = holding(
      staff('pricing.correction.approve', senior.identity.id),
      `select * from melarc.decide_payer_correction('${correction}', 'APPROVE', ${String(row?.version)}, '{"channel": "PHONE", "given_by": "The shop owner"}'::jsonb)`,
    );
    const holder = await deciding.pid;
    const calling = call(officer, order, { outcome: 'confirmed', contact_version: version });
    await waitUntilBlockedBy(routes.admin, holder, 'the call', calling);
    deciding.release();
    await deciding.done;
    const response = await calling;
    expect(response.status, response.text).toBe(201);
    expect(await orderRow(order)).toMatchObject({
      fulfilment_state: 'READY_FOR_DISPATCH',
      commercial_state: 'NO_VENDOR_CHARGE',
    });
  });

  // Break caught: a correction that commits around a call in flight and leaves the call's confirmation standing for the new number.
  it('waits for a call that is committing, then resets what it confirmed', async () => {
    const order = await closedOrder();
    // An order still waiting on its gate: the call moves no version of the order, so the correction it races goes through (where the call clears the
    // order, the correction is told it is stale instead, by the version it read).
    await payer(order, 'SENDER_PAYS_FULL');
    const version = await versionOf(order);
    const calling = holding(
      staff('dispatch.recipient_confirmation.work'),
      `select * from melarc.record_recipient_call('${order}', 'confirmed', null, null, null, null, '${version}', null, null, null, null, null)`,
    );
    const holder = await calling.pid;
    const correcting = correct(order, { phone: OTHER_PHONE });
    await waitUntilBlockedBy(routes.admin, holder, 'the correction', correcting);
    calling.release();
    await calling.done;
    const response = await correcting;
    expect(response.status, response.text).toBe(200);
    expect((await confirmationOf(order)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect(
      (await attemptsOf(order)).map((each) => [each.superseded, each.contact_version_id]),
    ).toEqual([[false, version]]);
  });
});

describe('the records made before versions (SLICE-002, task B4; migration 0201)', () => {
  // Break caught: a confirmation with no version, an old call attributed to facts it was not made about, or a confirmation left standing for a
  // number changed since its call.
  it('gives every earlier confirmation one version, attributes no old call, and resets only what can no longer be verified', async () => {
    const stands = await closedOrder();
    await confirmed(stands);
    const changed = await closedOrder();
    await confirmed(changed);
    const unanswered = await closedOrder();
    const unmade = await call(officer, unanswered, {
      outcome: 'unreachable',
      reason_code: 'NO_ANSWER',
      contact_version: await versionOf(unanswered),
    });
    expect(unmade.status, unmade.text).toBe(201);
    const earlier = [stands, changed, unanswered];
    // As the database held them before this migration: no version, no attribution, and a number changed after its call with no reset.
    await arranged(
      [`delete from recipient_contact_version where order_id = any($1)`, [earlier]],
      [
        `update recipient_contact_attempt set contact_version_id = null where order_id = any($1)`,
        [earlier],
      ],
      [
        `update "order" set recipient = jsonb_set(recipient, '{phone}', '"+233245550199"') where id = $1`,
        [changed],
      ],
    );
    const migration = clientFor(routes.database.urlFor(MIGRATION_ROLE));
    await migration.connect();
    try {
      await applyMigration(migration, '0201_recipient_contact_version_backfill.sql');
      await applyMigration(migration, '0201_recipient_contact_version_backfill.sql');
    } finally {
      await migration.end();
    }
    for (const order of earlier) {
      expect((await versionsOf(order)).map((row) => [row.generation, row.cause])).toEqual([
        [1, 'BACKFILL'],
      ]);
      expect((await attemptsOf(order)).map((row) => row.contact_version_id)).toEqual([null]);
    }
    expect((await confirmationOf(stands)).state).toBe('CONFIRMED');
    expect((await orderRow(stands)).fulfilment_state).toBe('READY_FOR_DISPATCH');
    expect((await confirmationOf(changed)).state).toBe('AWAITING_ATTEMPT');
    expect((await orderRow(changed)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await confirmationOf(unanswered)).state).toBe('ATTEMPTED_NO_ANSWER');
  });
});
