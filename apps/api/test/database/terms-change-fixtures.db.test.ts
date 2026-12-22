import { randomUUID } from 'node:crypto';
import { statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import { templateOf, type Template } from '../../src/platform/notifications/templates.js';
import { loadContract } from '../../src/test-support/contract.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { nextWeekday, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { handOver } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The answers the Ops Portal's tests of the changes of address are made of (`apps/ops-web/test/fixtures/orders/terms-change*.json`, `terms-changes-list.json`), **as the real application sends them over a real PostgreSQL**
 * (B9-08: the contract requires `new_committed_date` of every `OrderTermsChange`, and the captured answers of 27 November 2026 predate it): a route that keeps the price (requested, read, listed, decided), a repricing
 * (requested, read, the recipient's agreement recorded by the officer who received it, decided, its notice held for its words, its notice sent) and a change that moves the day. Every order is made through the application's own routes (a photo intake, its check-in, the preview and the save, the
 * close of the intake where the day is judged), so that its code and its identifiers are the application's and not an arrangement's: the portal's judges refuse a code that is not.
 *
 * - **It always asserts**: each answer has every member the contract's schema requires and none it does not name; `new_committed_date` is `null` for a change of the place and the day the change names for a change of
 *   the day, and once that change is approved the order is promised for that very day, while a change of the place leaves the day it is promised for as it was.
 * - **It writes only when it is asked to.** With `MELARC_CAPTURE_TERMS_CHANGE_FIXTURES=<an existing directory>` the last test writes the eleven answers there, all of them or none, as two-space JSON with a trailing newline
 *   (the way the fixtures are kept); without the variable it writes nothing. Each answer is kept in memory by the test that held it to the contract and is written only when every test has: a failed test leaves
 *   every fixture as it was. A fixture is never written by hand: this is how it is made.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/terms-change-fixtures.db.test.ts`
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_TERMS_CHANGE_FIXTURES;

/** The answers this test holds to the contract, and the names the Ops Portal's fixtures keep them under. */
const FIXTURES = [
  'terms-change-route-requested',
  'terms-change-route-read',
  'terms-change-route-decided',
  'terms-change-reprice-requested',
  'terms-change-reprice-read',
  'terms-change-reprice-recorded',
  'terms-change-reprice-decided',
  'terms-change-reprice-held',
  'terms-change-reprice-sent',
  'terms-changes-list',
  'terms-change-reprice-moves-day',
] as const;

const ORDERS = (id: string): string => `${API}/hub-intakes/${id}/orders`;
const ORDER = (id: string): string => `${API}/orders/${id}`;
const CHANGES = `${API}/order-terms-changes`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MADINA_ADDRESS = '12 Madina Estate, near the market';
const KASOA_ADDRESS = '7 Kasoa Main Road, near the junction';

const [ZONE_A, ZONE_B] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const KASOA = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (ZONE_A === undefined || ZONE_B === undefined || KASOA === undefined) {
  throw new Error('The seed has the zones the tests use');
}

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let senior: Actor;
let worker: BuiltService;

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
  // The hub's window of days from the original scheduled date, which a change of the day is judged inside.
  await setRescheduleWindow(routes, 30);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  worker = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
}, 300_000);

// A session is allowed 120 requests a minute: each test is made by officers of its own, as the people of a hub are.
beforeEach(async () => {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
});

afterAll(async () => {
  await worker.close();
  await routes.stop();
});

/**
 * The weekday of the Kasoa corridor's flat fee (a new version of the setting, in force at once): Friday as the seed has it, or Sunday, a day the hub does not serve, so that every day it does serve is an off day for the
 * corridor and a move into the corridor costs the same on every day of the week (`hub-terms-change.db.test.ts`). A change of the day needs the first, a change of the place the second.
 */
async function setCorridorFlatFeeDay(day: 'FRI' | 'SUN'): Promise<void> {
  const made = await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1,
            jsonb_build_object('amount_minor', s.value -> 'amount_minor', 'days', jsonb_build_array($2::text)),
            s.unit, clock_timestamp(), s.created_by
       from hub_setting as s
      where s.hub_id = $1 and s.setting_key = 'service_area_base_fee' and s.scope_ref = 'KASOA_CORRIDOR'
        and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)`,
    [HUB_A, day],
  );
  expect(made.rowCount).toBe(1);
}

/** The same words with the approval taken off: the mechanism that holds a text back is shown with it (as `hub-terms-change.db.test.ts` does). */
const asDraft = (kind: string, version: number): Template | undefined => {
  const found = templateOf(kind, version);
  return found === undefined
    ? undefined
    : { ...found, approvedBy: null, approvedOn: null, approvedDigest: null };
};

/** One tick of the notification lane of the delivery worker, over the same database, with a sender that accepts every text it is given (and sends none) and a policy that holds back a text whose words nobody approved. */
async function relay(
  templates?: (kind: string, version: number) => Template | undefined,
): Promise<void> {
  const sender: TextMessageSender = {
    send: () => Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: 'ref' }),
    status: () => Promise.resolve({ state: 'PENDING' }),
  };
  const lane = new NotificationLane({
    store: new NotificationStore({
      database: worker.service,
      clock: new SystemClock(),
      workerId: 'terms-change-fixtures',
    }),
    sender,
    policy: createLanePolicy({ realProvider: true, settings: OPEN_SETTINGS }),
    logger: worker.logs.logger,
    ...(templates === undefined ? {} : { templates }),
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
  await lane.runOnce(new AbortController().signal);
}

interface Order {
  readonly id: string;
  readonly pickup_intake_id: string;
}

interface Notice {
  readonly audience: string;
  readonly channel: string | null;
  readonly outcome: string;
  readonly held_reason: string | null;
}

interface Change {
  readonly id: string;
  readonly kind: 'ROUTE_ONLY' | 'REPRICE';
  readonly state: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  readonly new_committed_date: string | null;
  readonly reviewed_terms: string;
  readonly notice_required: boolean;
  readonly proposed: {
    readonly price_delta: { readonly amount_minor: number };
    readonly payer_allocation: { readonly sender_minor: number; readonly recipient_minor: number };
  };
  readonly notices: readonly Notice[];
  /** The facts a checker decides on, beside a change that waits (Batch 14, item 06). */
  readonly decision_facts?: {
    readonly original_promise: string | null;
    readonly last_new_day: string | null;
    readonly draft: unknown;
    readonly recipient_agreement: {
      readonly state: string;
      readonly recorded?: { readonly channel: string; readonly recorded_by: string };
    };
  };
}

const custodyMoment = (): Date => new Date(Date.now() - 3 * 60 * 60 * 1000);

const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

/** A photo intake, cleared, and an order made through the routes for its one parcel (at Madina, a zone of Accra & Tema, unless an address says otherwise): the order is confirmed and frozen. */
async function confirmedOrder(address: string = MADINA_ADDRESS): Promise<Order> {
  const done = await handOver(routes, vendor, days, { collected: [1], photos: true });
  const intakeId = done.intakes[0]?.id ?? '';
  const stopId = done.run.stops[0]?.id ?? '';
  await routes.admin.query(
    `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = $2 where pickup_stop_id = $1`,
    [stopId, custodyMoment()],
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
      phone: '024 123 4567',
      location: { address },
    },
    size_class: 'SMALL',
  };
  const preview = await officer.client.post(`${ORDERS(intakeId)}/preview`, sent, { origin: OPS });
  expect(preview.status, preview.text).toBe(200);
  const after = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
  const made = await officer.client.post(
    ORDERS(intakeId),
    { ...sent, reviewed_terms: (preview.json() as { terms_token: string }).terms_token },
    {
      origin: OPS,
      headers: { 'If-Match': after.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(made.status, made.text).toBe(201);
  return made.json() as Order;
}

/** The officer closes the vendor's intake: its recipient is then to be called, and the order awaits that call, which is where a change of its day is judged (before dispatch). */
async function closeIntake(intakeId: string): Promise<void> {
  const closed = await officer.client.post(`${API}/hub-intakes/${intakeId}/close`, undefined, {
    origin: OPS,
    headers: {
      'If-Match': await etagOf(officer, `${API}/hub-intakes/${intakeId}`),
      'Idempotency-Key': randomUUID(),
    },
  });
  expect(closed.status, closed.text).toBe(200);
}

/** The officer asks for a confirmed order to go to another address. */
const askPlace = async (orderId: string, address: string): Promise<TestResponse> =>
  officer.client.post(
    `${ORDER(orderId)}/terms-change`,
    { location: { address }, note: 'The recipient gave the address again' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(orderId)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );

/** The officer asks for a confirmed order to be promised for another day, a day whose price is not the price in force. */
const askDay = async (orderId: string, day: string): Promise<TestResponse> =>
  officer.client.post(
    `${ORDER(orderId)}/terms-change`,
    {
      committed_date: day,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      note: 'The recipient asked for another day of the week',
    },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(orderId)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );

/** The checker reads a change. */
const readChange = (id: string): Promise<TestResponse> => senior.client.get(`${CHANGES}/${id}`);

/** The officer who received the recipient's agreement to a dearer share records it, as it was received: financial consent and nothing else (the owner's decision 1 of 22 December 2026). */
const agree = async (change: Change): Promise<TestResponse> =>
  officer.client.post(
    `${CHANGES}/${change.id}/recipient-agreement`,
    {
      channel: 'WHATSAPP',
      recipient_amount: {
        amount_minor: change.proposed.payer_allocation.recipient_minor,
        currency: 'GHS',
      },
    },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, `${CHANGES}/${change.id}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );

/** The checker approves the terms they read. */
const approve = async (change: Change): Promise<TestResponse> =>
  senior.client.post(
    `${CHANGES}/${change.id}/decision`,
    { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${CHANGES}/${change.id}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );

const changeOf = (response: TestResponse, status: number): Change => {
  expect(response.status, response.text).toBe(status);
  return response.json() as Change;
};

/** The day an order is promised for now (the commitment that has not been superseded). */
const promised = async (order: string): Promise<string | undefined> =>
  (
    await routes.rows<{ d: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as d from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.d;

interface SchemaOfTheContract {
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, unknown>>;
}
const SCHEMAS = (
  loadContract() as unknown as {
    components: { schemas: Readonly<Record<string, SchemaOfTheContract | undefined>> };
  }
).components.schemas;

/** An answer of the application has every member the contract's schema requires and none it does not name, read from the contract itself (the test of the Ops Portal's fixtures holds them to the same). */
function holds(schemaName: 'OrderTermsChange' | 'OrderTermsChangePage', answer: unknown): void {
  const schema = SCHEMAS[schemaName];
  if (schema === undefined) throw new Error(`The contract has no schema ${schemaName}`);
  const members = Object.keys(answer as Record<string, unknown>);
  for (const required of schema.required ?? []) {
    expect(members, `${schemaName} requires ${required}`).toContain(required);
  }
  for (const member of members) {
    expect(Object.keys(schema.properties ?? {}), `${schemaName} does not name ${member}`).toContain(
      member,
    );
  }
}

/** A change of the place or of the price alone does not move the day, and the answer says so with a `null`, never by leaving the member out. */
function staysOnItsDay(change: Change): void {
  holds('OrderTermsChange', change);
  expect(change.new_committed_date).toBeNull();
}

/** What a test that held its answers to the contract kept, to be written at the end if it is asked for and every test kept its own. */
const staged = new Map<string, unknown>();
function stage(name: (typeof FIXTURES)[number], answer: unknown): void {
  staged.set(name, answer);
}

describe('a change that moves the day (a day whose price is not the price in force)', () => {
  beforeAll(async () => {
    await setCorridorFlatFeeDay('FRI');
  });

  // Break caught: a change of the day answered without the day it moves the order to (or with another), a day that is not a date, an approval that promises the order another day than the one the officer read.
  it('says the day it moves the order to, and the order is promised for that very day once it is approved', async () => {
    // An order made through the routes for the Kasoa corridor is promised for the corridor's own batch day, the Friday the seed names, at the flat fee: it is moved to the Monday after, which costs the off-day fee.
    const made = await confirmedOrder(KASOA_ADDRESS);
    await closeIntake(made.pickup_intake_id);
    const order = made.id;
    const friday = await promised(order);
    if (friday === undefined) throw new Error('the order is promised for no day');
    expect(weekdayOf(friday)).toBe(5);
    const monday = nextWeekday(friday, 1);

    const requested = changeOf(await askDay(order, monday), 201);
    holds('OrderTermsChange', requested);
    expect(requested.kind).toBe('REPRICE');
    expect(requested.state).toBe('REQUESTED');
    expect(requested.proposed.price_delta.amount_minor).toBeGreaterThan(0);
    expect(requested.new_committed_date).toMatch(DAY);
    expect(requested.new_committed_date).toBe(monday);
    // The checker is told the same day on reading it, and the order is promised for the day it was until a decision.
    const opened = changeOf(await readChange(requested.id), 200);
    holds('OrderTermsChange', opened);
    expect(opened.new_committed_date).toBe(monday);
    expect(await promised(order)).toBe(friday);

    // The recipient who pays the new charge agrees to it on a call, and a senior officer approves the terms they read.
    const version = (
      await routes.rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id;
    const called = await officer.client.post(
      `${ORDER(order)}/confirmation/attempts`,
      {
        contact_version: version,
        outcome: 'reschedule',
        requested_date: monday,
        agreement: {
          agreed_by: 'RECIPIENT',
          amount_due_minor: requested.proposed.payer_allocation.recipient_minor,
        },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    const decided = changeOf(await approve(requested), 200);
    holds('OrderTermsChange', decided);
    expect(decided.state).toBe('APPROVED');
    expect(decided.new_committed_date).toBe(monday);
    expect(await promised(order)).toBe(decided.new_committed_date);

    stage('terms-change-reprice-moves-day', requested);
  });
});

describe('a change of the place (the day the order is promised for stays as it was)', () => {
  beforeAll(async () => {
    await setCorridorFlatFeeDay('SUN');
  });

  // Break caught: a change of the place answered without `new_committed_date` (the contract requires it), a day the change did not ask for, or a page whose items lack it.
  it('a route that keeps the price: requested, read, listed and decided, with no day in it and the order promised for the day it was', async () => {
    const made = await confirmedOrder();
    const day = await promised(made.id);
    expect(day).toMatch(DAY);
    const requested = changeOf(await askPlace(made.id, '5 Adenta Road, behind the church'), 201);
    staysOnItsDay(requested);
    expect(requested.kind).toBe('ROUTE_ONLY');
    expect(requested.state).toBe('REQUESTED');
    expect(requested.notice_required).toBe(false);

    const opened = changeOf(await readChange(requested.id), 200);
    staysOnItsDay(opened);
    expect(opened.id).toBe(requested.id);
    expect(opened.state).toBe('REQUESTED');

    const page = (await senior.client.get(`${CHANGES}?order_id=${made.id}`)).json() as {
      items: Change[];
    };
    holds('OrderTermsChangePage', page);
    expect(page.items.map((item) => item.id)).toEqual([requested.id]);
    for (const item of page.items) staysOnItsDay(item);

    const decided = changeOf(await approve(requested), 200);
    staysOnItsDay(decided);
    expect(decided.state).toBe('APPROVED');
    expect(decided.notices).toEqual([]);
    expect(await promised(made.id)).toBe(day);

    stage('terms-change-route-requested', requested);
    stage('terms-change-route-read', opened);
    stage('terms-changes-list', page);
    stage('terms-change-route-decided', decided);
  });

  // Break caught: a repricing answered without `new_committed_date`, or a notice that is not what became of it (waiting when decided, held for its words, sent to the recipient's own number).
  it('a repricing: requested, decided with its notice waiting, then held for its words, and the same notice of another order sent', async () => {
    const made = await confirmedOrder();
    const day = await promised(made.id);
    expect(day).toMatch(DAY);
    const requested = changeOf(await askPlace(made.id, KASOA_ADDRESS), 201);
    staysOnItsDay(requested);
    expect(requested.kind).toBe('REPRICE');
    expect(requested.state).toBe('REQUESTED');
    expect(requested.notice_required).toBe(true);
    expect(requested.proposed.price_delta.amount_minor).not.toBe(0);
    // The detail read of a change that waits (the page the checker decides on): the facts of the decision beside it (Batch 14, item 06). No call is behind this change and the recipient's share rises, so the approval asks
    // for the recipient's agreement and none is recorded yet (the owner's decision 1 of 22 December 2026).
    const waiting = changeOf(await readChange(requested.id), 200);
    expect(waiting.decision_facts).toMatchObject({
      original_promise: day,
      recipient_agreement: { state: 'MISSING' },
    });
    expect(waiting.decision_facts?.last_new_day).toMatch(DAY);

    // The officer who received the recipient's agreement records it as it was received (a message on WhatsApp): the answer is the change with its facts, the agreement now standing and how it was recorded.
    const recorded = changeOf(await agree(requested), 201);
    holds('OrderTermsChange', recorded);
    expect(recorded.decision_facts?.recipient_agreement).toMatchObject({
      state: 'GIVEN',
      recorded: { channel: 'WHATSAPP' },
    });

    const decided = changeOf(await approve(requested), 200);
    staysOnItsDay(decided);
    expect(decided.state).toBe('APPROVED');
    // Written in the transaction of the decision and not yet relayed: the recipient's own portion moved and the sender's did not, so only the recipient is told.
    expect(decided.notices).toEqual([
      { audience: 'RECIPIENT', channel: null, outcome: 'WAITING', held_reason: null },
    ]);
    expect(await promised(made.id)).toBe(day);

    // The words are drafts nobody approved: the lane holds the text back, and the decision stands.
    await relay(asDraft);
    const held = changeOf(await readChange(requested.id), 200);
    staysOnItsDay(held);
    expect(held.notices).toEqual([
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
    ]);

    // Another order, whose words are the approved ones: the text was accepted by the provider and waits for the network's word.
    const second = await confirmedOrder();
    const asked = changeOf(await askPlace(second.id, KASOA_ADDRESS), 201);
    changeOf(await agree(asked), 201);
    changeOf(await approve(asked), 200);
    await relay();
    const sent = changeOf(await readChange(asked.id), 200);
    staysOnItsDay(sent);
    expect(sent.notices).toEqual([
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'SENT', held_reason: null },
    ]);

    stage('terms-change-reprice-requested', requested);
    stage('terms-change-reprice-read', waiting);
    stage('terms-change-reprice-recorded', recorded);
    stage('terms-change-reprice-decided', decided);
    stage('terms-change-reprice-held', held);
    stage('terms-change-reprice-sent', sent);
  });
});

describe('the capture', () => {
  it('has every answer held to the contract, and writes them when it is asked to, all of them or none, and writes nothing otherwise', () => {
    expect([...staged.keys()].toSorted()).toEqual([...FIXTURES].toSorted());
    if (CAPTURE_TO === undefined || CAPTURE_TO.trim() === '') return;
    const directory = resolve(CAPTURE_TO);
    expect(statSync(directory).isDirectory(), `${directory} is not a directory`).toBe(true);
    for (const [name, answer] of staged) {
      writeFileSync(resolve(directory, `${name}.json`), `${JSON.stringify(answer, null, 2)}\n`);
    }
  });
});
