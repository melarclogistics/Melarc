import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import {
  spokenAmount,
  templateOf,
  type Template,
} from '../../src/platform/notifications/templates.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { handOver } from './support/handed-over.js';
import { waitUntilBlocked } from './support/policy-fixtures.js';
import { clientFor } from './support/test-database.js';
import { presenting } from './support/http-sessions.js';
import { buildService, type BuiltService } from './support/service.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * S1.39g, the change of where a confirmed order goes and of what it costs (`requestOrderTermsChange`, `listOrderTermsChanges`, `getOrderTermsChange`, `decideOrderTermsChange`; contract 5.123.0; migrations
 * `0129` and `0130`; the Product Owner's brief of 27 November 2026), against the real application and a real PostgreSQL:
 *
 * - **A route that keeps the service area and the price** is requested under `hub.intake.itemize` and decided under `pricing.correction.approve`; no money moves and no notice is raised.
 * - **A route that crosses a service area** is controlled repricing: requested under `pricing.reprice.request`, decided under `pricing.reprice.approve`, a linked debit or credit beside the frozen price.
 * - **The frozen price, its components and its snapshots are never rewritten**: the order keeps them and its terms in force come from one calculation.
 * - **The checker is not the maker unless a Platform Admin, and approves the terms they reviewed.**
 */
const ORDERS = (id: string): string => `${API}/hub-intakes/${id}/orders`;
const ORDER = (id: string): string => `${API}/orders/${id}`;
const CHANGES = `${API}/order-terms-changes`;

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
let admin: Actor;
let worker: BuiltService;

/**
 * The weekday of the Kasoa corridor's flat fee, moved to Sunday for these tests (found on Thursday 3 December 2026, when twelve of them failed that day and pass on every other). The seed prices the corridor at the flat fee of
 * Accra & Tema on its batch day, Friday, and at its own, higher off-day fee on any other day the hub serves, and an order is committed for the first day the hub serves after the day custody passed (here three hours ago): from Thursday
 * 03:00 UTC to Friday 03:00 UTC that day is a Friday, and a move into the corridor then costs what the order already cost, so nothing is repriced and no notice is written. The next version of the corridor's base fee is written with
 * the same amount for Sunday, a day the hub does not serve, so that every day it does serve is an off day for the corridor and the tests mean the same on every day of the week. The seed's own version stays as it was (settings are
 * versioned); the end-to-end arrangement `set-corridor-batch-day` does the same for the journeys.
 */
async function moveTheCorridorsFlatFeeToSunday(): Promise<void> {
  const made = await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1,
            jsonb_build_object('amount_minor', s.value -> 'amount_minor', 'days', jsonb_build_array('SUN'::text)),
            s.unit, clock_timestamp(), s.created_by
       from hub_setting as s
      where s.hub_id = $1 and s.setting_key = 'service_area_base_fee' and s.scope_ref = 'KASOA_CORRIDOR'
        and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)`,
    [HUB_A],
  );
  expect(made.rowCount).toBe(1);
}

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
  await moveTheCorridorsFlatFeeToSunday();
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  worker = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
}, 300_000);

// A session is allowed 120 requests a minute: each test is made by officers of its own, as the people of a hub are.
beforeEach(async () => {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
});

afterAll(async () => {
  await worker.close();
  await routes.stop();
});

/** The same words with the approval taken off: the mechanism that holds a text back is shown with it, now that the Product Owner has approved these words (28 November 2026, OB-S1-173). */
const asDraft = (kind: string, version: number): Template | undefined => {
  const found = templateOf(kind, version);
  return found === undefined
    ? undefined
    : { ...found, approvedBy: null, approvedOn: null, approvedDigest: null };
};

/**
 * One tick of the notification lane of the delivery worker: the worker's own login, over the same database, with a sender that keeps what it was asked to send and a policy that stands in front of it as the policy of a
 * real provider does, which holds a text back whose words nobody approved.
 */
async function relay(
  sent: { destination: string; text: string }[],
  templates?: (kind: string, version: number) => Template | undefined,
): Promise<void> {
  const sender: TextMessageSender = {
    send: (message) => {
      sent.push({ destination: message.destination, text: message.text });
      return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: 'ref' });
    },
    status: () => Promise.resolve({ state: 'PENDING' }),
  };
  const lane = new NotificationLane({
    store: new NotificationStore({
      database: worker.service,
      clock: new SystemClock(),
      workerId: 'terms-change-test',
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

/** The code of the pickup request an order belongs to: the one thing the words of a notice say of it. */
const requestCodeOfOrder = async (orderId: string): Promise<string> =>
  (
    await routes.rows<{ code: string }>(
      `select r.code from "order" o join pickup_intake i on i.id = o.pickup_intake_id join pickup_request r on r.id = i.pickup_request_id where o.id = $1`,
      [orderId],
    )
  )[0]?.code ?? '';

interface Order {
  readonly id: string;
  readonly code: string;
  readonly pickup_intake_id: string;
  readonly commercial_state: string | null;
  readonly locked_price: { amount_minor: number } | null;
  readonly payer_allocation?: { sender_minor: number; recipient_minor: number };
  readonly destination_zone_snapshot: { zone_id?: string; service_area?: string };
  readonly recipient: { location: { address: string } };
  readonly price_components_snapshot: { total_minor: number };
  readonly terms_in_force?: {
    destination_zone_snapshot: {
      zone_id?: string;
      service_area?: string;
      authorization_note?: string;
    };
    location?: { address: string; landmark?: string };
    price: { amount_minor: number };
    changes: number;
    adjustments_next_page_token: string | null;
    adjustments: { kind: string; sequence: number; price_delta: { amount_minor: number } }[];
  };
}

interface Change {
  readonly id: string;
  readonly kind: 'ROUTE_ONLY' | 'REPRICE';
  readonly state: string;
  readonly reviewed_terms: string;
  readonly notice_required: boolean;
  readonly previous: { price: { amount_minor: number } };
  readonly proposed: {
    price: { amount_minor: number };
    price_delta: { amount_minor: number };
    commercial_state: string;
    payer_allocation: { sender_minor: number; recipient_minor: number };
  };
  readonly resulting_commercial_state: string | null;
  readonly sequence: number | null;
  readonly notices?: {
    audience: string;
    channel: string | null;
    outcome: string;
    held_reason: string | null;
  }[];
}

const custodyMoment = (): Date => new Date(Date.now() - 3 * 60 * 60 * 1000);

/** A photo intake, cleared, and an order made for its one parcel at Madina (a zone of Accra & Tema): the order is confirmed and frozen. */
async function confirmedOrder(
  placed: { address: string; authorization?: { zone_id: string; note: string } } = {
    address: '12 Madina Estate, near the market',
  },
): Promise<Order> {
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
      location: { address: placed.address },
    },
    size_class: 'SMALL',
    ...(placed.authorization === undefined
      ? {}
      : { destination_zone_authorization: placed.authorization }),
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

const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

const request = async (
  actor: Actor,
  orderId: string,
  address: string,
  over: {
    etag?: string;
    key?: string;
    note?: string;
    authorization?: { zone_id: string; note: string };
  } = {},
): Promise<TestResponse> =>
  actor.client.post(
    `${ORDER(orderId)}/terms-change`,
    {
      location: { address },
      note: over.note ?? 'The recipient gave the address again',
      ...(over.authorization === undefined
        ? {}
        : { destination_zone_authorization: over.authorization }),
    },
    {
      origin: OPS,
      headers: {
        'If-Match': over.etag ?? (await etagOf(actor, ORDER(orderId))),
        'Idempotency-Key': over.key ?? randomUUID(),
      },
    },
  );

const decide = async (
  actor: Actor,
  change: Change,
  decision: 'APPROVE' | 'REJECT',
  over: { etag?: string; key?: string; reviewed?: string | null; note?: string } = {},
): Promise<TestResponse> =>
  actor.client.post(
    `${CHANGES}/${change.id}/decision`,
    {
      decision,
      ...(decision === 'APPROVE' && over.reviewed !== null
        ? { reviewed_terms: over.reviewed ?? change.reviewed_terms }
        : {}),
      ...(over.note === undefined ? {} : { note: over.note }),
    },
    {
      origin: OPS,
      headers: {
        'If-Match': over.etag ?? (await etagOf(actor, `${CHANGES}/${change.id}`)),
        'Idempotency-Key': over.key ?? randomUUID(),
      },
    },
  );

const changeOf = (response: TestResponse, status = 201): Change => {
  expect(response.status, response.text).toBe(status);
  return response.json() as Change;
};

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

const readOrder = async (actor: Actor, id: string): Promise<Order> =>
  (await actor.client.get(ORDER(id))).json() as Order;

describe('a route that keeps the service area and the price (ROUTE_ONLY)', () => {
  it('is requested by an officer, decided by a senior, and moves the route in force and nothing the order froze', async () => {
    const made = await confirmedOrder();
    expect(made.commercial_state).toBe('NO_VENDOR_CHARGE');
    const before = await readOrder(officer, made.id);
    expect(before.terms_in_force?.changes).toBe(0);
    expect(before.terms_in_force?.location?.address).toBe('12 Madina Estate, near the market');

    const requested = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    expect(requested.kind).toBe('ROUTE_ONLY');
    expect(requested.state).toBe('REQUESTED');
    expect(requested.notice_required).toBe(false);
    expect(requested.proposed.price_delta.amount_minor).toBe(0);
    expect(requested.proposed.price.amount_minor).toBe(requested.previous.price.amount_minor);
    // Nothing is in force until a checker decides.
    expect((await readOrder(officer, made.id)).terms_in_force?.changes).toBe(0);

    const decided = changeOf(await decide(senior, requested, 'APPROVE'), 200);
    expect(decided.state).toBe('APPROVED');
    expect(decided.sequence).toBe(1);

    const after = await readOrder(officer, made.id);
    // The frozen price, the portions, the state and the snapshots are as they were.
    expect(after.locked_price).toEqual(before.locked_price);
    expect(after.payer_allocation).toEqual(before.payer_allocation);
    expect(after.commercial_state).toBe(before.commercial_state);
    expect(after.destination_zone_snapshot).toEqual(before.destination_zone_snapshot);
    expect(after.recipient.location.address).toBe('12 Madina Estate, near the market');
    expect(after.price_components_snapshot).toEqual(before.price_components_snapshot);
    // The terms in force are the new route, at the same price.
    expect(after.terms_in_force?.changes).toBe(1);
    expect(after.terms_in_force?.location?.address).toBe('5 Adenta Road, behind the church');
    expect(after.terms_in_force?.destination_zone_snapshot.zone_id).toBe(ZONE_B.id);
    expect(after.terms_in_force?.destination_zone_snapshot.zone_id).not.toBe(
      after.destination_zone_snapshot.zone_id,
    );
    expect(after.terms_in_force?.price.amount_minor).toBe(before.locked_price?.amount_minor);
    expect(after.terms_in_force?.adjustments).toEqual([
      expect.objectContaining({ kind: 'ROUTE_ONLY', sequence: 1 }),
    ]);
  });
});

/** The payer of the order set by a payer correction the senior approved: the vendor pays all of it, so that a change of price is the vendor's and a notice has one party to go to. */
async function senderPays(orderId: string): Promise<void> {
  const asked = await officer.client.post(
    `${ORDER(orderId)}/payer-correction`,
    { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'The vendor will pay for this parcel' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, ORDER(orderId)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(asked.status, asked.text).toBe(201);
  const correction = asked.json() as { id: string };
  const decided = await senior.client.post(
    `${API}/payer-corrections/${correction.id}/decision`,
    { decision: 'APPROVE' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${API}/payer-corrections/${correction.id}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(decided.status, decided.text).toBe(200);
}

const KASOA_ADDRESS = '7 Kasoa Main Road, near the junction';

describe('a route that crosses a service area (REPRICE: controlled repricing, MSC-DEC-207)', () => {
  it('is a linked debit or credit beside the frozen price: the price in force, the portions and the gate move, the notice is written, the locked price and its components stay', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    const before = await readOrder(officer, made.id);
    expect(before.commercial_state).toBe('PAYMENT_REQUIRED');
    const locked = before.locked_price?.amount_minor ?? 0;
    expect(before.payer_allocation).toEqual({ sender_minor: locked, recipient_minor: 0 });

    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    expect(requested.kind).toBe('REPRICE');
    expect(requested.notice_required).toBe(true);
    const delta = requested.proposed.price_delta.amount_minor;
    expect(delta).not.toBe(0);
    expect(requested.proposed.price.amount_minor).toBe(locked + delta);
    expect(requested.proposed.payer_allocation).toEqual({
      sender_minor: locked + delta,
      recipient_minor: 0,
    });

    const decided = changeOf(await decide(senior, requested, 'APPROVE'), 200);
    expect(decided.state).toBe('APPROVED');
    expect(decided.resulting_commercial_state).toBe('PAYMENT_REQUIRED');

    const after = await readOrder(officer, made.id);
    // The frozen price, its components and the snapshots are never rewritten.
    expect(after.locked_price).toEqual(before.locked_price);
    expect(after.price_components_snapshot).toEqual(before.price_components_snapshot);
    expect(after.destination_zone_snapshot).toEqual(before.destination_zone_snapshot);
    expect(after.recipient.location.address).toBe('12 Madina Estate, near the market');
    // The terms in force: the price with the debit or credit, the new route, and the portions that add up to it.
    expect(after.terms_in_force?.price.amount_minor).toBe(locked + delta);
    expect(after.terms_in_force?.destination_zone_snapshot.service_area).toBe('KASOA_CORRIDOR');
    expect(after.terms_in_force?.location?.address).toBe(KASOA_ADDRESS);
    expect(after.terms_in_force?.adjustments).toEqual([
      expect.objectContaining({
        kind: 'REPRICE',
        sequence: 1,
        price_delta: { amount_minor: delta, currency: 'GHS' },
      }),
    ]);
    expect(after.payer_allocation).toEqual({ sender_minor: locked + delta, recipient_minor: 0 });
    expect(after.commercial_state).toBe('PAYMENT_REQUIRED');

    // The notice of the price that changed was written in the transaction of the decision, to the sender's request.
    const notices = await routes.rows<{ aggregate_id: string; operation_id: string }>(
      `select aggregate_id, operation_id from outbox where event_type = 'order.terms.repriced' and payload ->> 'terms_change' = $1`,
      [requested.id],
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.operation_id).toBe('decideOrderTermsChange');
    // The sender paid it all and still does, at the new price: the sender's own portion moved, so the sender's notice names the amount that was saved. The recipient's portion stayed at nothing: no notice for the recipient.
    const saved = await routes.rows<{ event_type: string; payload: { amount_minor?: string } }>(
      `select event_type, payload from outbox where payload ->> 'terms_change' = $1 order by event_type`,
      [requested.id],
    );
    expect(saved.map((each) => each.event_type)).toEqual(['order.terms.repriced']);
    expect(saved[0]?.payload.amount_minor).toBe(String(after.payer_allocation?.sender_minor));
    // The audit trail: the repricing approved, enhanced, with the before and the after, and the adjustment posted.
    const events = await routes.rows<{ event_code: string; enhanced: boolean }>(
      `select event_code, enhanced from audit_event where object_id = $1 and event_code in ('pricing.reprice.approved', 'pricing.correction.applied', 'pricing.correction.requested') order by recorded_at, id`,
      [made.id],
    );
    expect(events.map((event) => event.event_code)).toEqual(
      expect.arrayContaining(['pricing.reprice.approved', 'pricing.correction.applied']),
    );
    expect(events.find((event) => event.event_code === 'pricing.reprice.approved')?.enhanced).toBe(
      true,
    );
  });

  it('judges a later payer correction on the price in force and not on the locked price', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    changeOf(await decide(senior, requested, 'APPROVE'), 200);
    const settled = await readOrder(officer, made.id);
    const inForce = settled.terms_in_force?.price.amount_minor ?? 0;
    expect(inForce).not.toBe(settled.locked_price?.amount_minor);

    const asked = await officer.client.post(
      `${ORDER(made.id)}/payer-correction`,
      { proposed: { payer_intent: 'RECIPIENT_PAYS' }, note: 'The recipient will pay after all' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(made.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const correction = asked.json() as { id: string };
    // What the checker is shown is what the approval writes: the price in force, never the locked price (the review of 27 November 2026).
    const reviewed = (
      await senior.client.get(`${API}/payer-corrections/${correction.id}`)
    ).json() as {
      total: { amount_minor: number };
      proposed_allocation: { sender_minor: number; recipient_minor: number };
    };
    expect(reviewed.total.amount_minor).toBe(inForce);
    expect(reviewed.proposed_allocation).toEqual({ sender_minor: 0, recipient_minor: inForce });
    const listed = (await senior.client.get(`${API}/payer-corrections?state=REQUESTED`)).json() as {
      items: { id: string; total?: { amount_minor: number } }[];
    };
    const inList = listed.items.find((item) => item.id === correction.id);
    if (inList?.total !== undefined) expect(inList.total.amount_minor).toBe(inForce);
    const decided = await senior.client.post(
      `${API}/payer-corrections/${correction.id}/decision`,
      { decision: 'APPROVE' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(senior, `${API}/payer-corrections/${correction.id}`),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(decided.status, decided.text).toBe(200);
    const after = await readOrder(officer, made.id);
    // The portions add up to the price in force, never to the locked price.
    expect(after.payer_allocation).toEqual({ sender_minor: 0, recipient_minor: inForce });
    // ... and the figures written are the figures the checker read.
    expect(after.payer_allocation).toEqual(reviewed.proposed_allocation);
    expect(after.commercial_state).toBe('NO_VENDOR_CHARGE');
  });

  it('is approved when the recipient’s portion changes, and the recipient’s notice is written in the same transaction, once, whatever the retries', async () => {
    const made = await confirmedOrder();
    expect(made.commercial_state).toBe('NO_VENDOR_CHARGE');
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    expect(requested.kind).toBe('REPRICE');
    // What the recipient pays moves, and the sender paid nothing and pays nothing: only the recipient has a notice to be told.
    expect(requested.proposed.payer_allocation.recipient_minor).not.toBe(
      made.payer_allocation?.recipient_minor,
    );
    expect(requested.proposed.payer_allocation.sender_minor).toBe(0);
    const key = randomUUID();
    const decided = changeOf(await decide(senior, requested, 'APPROVE', { key }), 200);
    expect(decided.state).toBe('APPROVED');
    // The retry of the same decision under its key is answered as the first was, writes nothing more and applies nothing twice: one adjustment.
    const again = await decide(senior, requested, 'APPROVE', { key });
    expect(again.status, again.text).toBe(200);
    expect((await readOrder(officer, made.id)).terms_in_force?.adjustments).toHaveLength(1);

    const envelopes = await routes.rows<{
      event_type: string;
      operation_id: string;
      payload: Record<string, string>;
    }>(
      `select event_type, operation_id, payload from outbox where payload ->> 'terms_change' = $1 order by event_type`,
      [requested.id],
    );
    expect(envelopes.map((each) => each.event_type)).toEqual(['order.terms.recipient_repriced']);
    expect(envelopes[0]?.operation_id).toBe('decideOrderTermsChange');
    // The envelope names the change, the order, its code and the recipient's own new portion in whole pesewas: neither a number, a name nor an address.
    expect(envelopes[0]?.payload).toEqual({
      terms_change: requested.id,
      order: made.id,
      order_code: made.code,
      amount_minor: String(requested.proposed.payer_allocation.recipient_minor),
    });
    const read = (await senior.client.get(`${CHANGES}/${requested.id}`)).json() as Change;
    expect(read.state).toBe('APPROVED');
  });

  // Break caught: a decision saved with no way to tell a payer whose portion it changes, or one that refuses and leaves the charge half applied. A required notice that cannot be recorded refuses the decision whole.
  it('is refused whole, with the charge as it was, when the recipient whose portion would change has no number a text can go to, or when the notice cannot be written', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    const refusedNothing = async () => {
      const after = await readOrder(officer, made.id);
      expect(after.terms_in_force?.changes).toBe(0);
      expect(after.payer_allocation).toEqual(made.payer_allocation);
      expect(((await senior.client.get(`${CHANGES}/${requested.id}`)).json() as Change).state).toBe(
        'REQUESTED',
      );
      expect(
        await routes.rows(`select 1 from outbox where payload ->> 'terms_change' = $1`, [
          requested.id,
        ]),
      ).toEqual([]);
    };

    // A number a text cannot go to.
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `update "order" set recipient = jsonb_set(recipient, '{phone}', '"12"') where id = $1`,
      [made.id],
    );
    await routes.admin.query('commit');
    expect(refusal(await decide(senior, requested, 'APPROVE'))).toEqual([
      422,
      'NOTIFICATION_FAILED',
      'recipient_no_number',
    ]);
    await refusedNothing();
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `update "order" set recipient = jsonb_set(recipient, '{phone}', '"+233241234567"') where id = $1`,
      [made.id],
    );
    await routes.admin.query('commit');

    // An envelope the outbox refuses: nothing is changed either.
    await routes.admin.query(
      `alter table outbox add constraint tmp_refuse_recipient_notice check (event_type <> 'order.terms.recipient_repriced') not valid`,
    );
    try {
      expect(refusal(await decide(senior, requested, 'APPROVE'))).toEqual([
        422,
        'NOTIFICATION_FAILED',
        'notice_not_recorded',
      ]);
      await refusedNothing();
    } finally {
      await routes.admin.query('alter table outbox drop constraint tmp_refuse_recipient_notice');
    }
    // The checker may still decide it, now that nothing stands in the way.
    expect(changeOf(await decide(senior, requested, 'APPROVE'), 200).state).toBe('APPROVED');
  });

  // Break caught (the final review of 28 November 2026): the four required inserts are INSERT ... SELECT, so a statement that wrote no row raised nothing, and the decision stood with a payer who was never told. A trigger that skips the row
  // (a BEFORE INSERT that returns null) makes exactly that: no error, no row.
  it('is refused whole when the notice the decision needs is written as no row at all, which no error announces', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    await routes.admin.query(
      `create function public.tmp_skip_recipient_notice() returns trigger language plpgsql as $$ begin return null; end $$`,
    );
    await routes.admin.query(
      `create trigger tmp_skip_recipient_notice before insert on outbox for each row when (new.event_type = 'order.terms.recipient_repriced') execute function public.tmp_skip_recipient_notice()`,
    );
    try {
      expect(refusal(await decide(senior, requested, 'APPROVE'))).toEqual([
        422,
        'NOTIFICATION_FAILED',
        'notice_not_recorded',
      ]);
      const after = await readOrder(officer, made.id);
      expect(after.terms_in_force?.changes).toBe(0);
      expect(after.payer_allocation).toEqual(made.payer_allocation);
      expect(((await senior.client.get(`${CHANGES}/${requested.id}`)).json() as Change).state).toBe(
        'REQUESTED',
      );
    } finally {
      await routes.admin.query('drop trigger tmp_skip_recipient_notice on outbox');
      await routes.admin.query('drop function public.tmp_skip_recipient_notice()');
    }
    expect(changeOf(await decide(senior, requested, 'APPROVE'), 200).state).toBe('APPROVED');
  });

  it('writes no notice for a route that keeps the price, and none for a payer whose own portion does not move', async () => {
    const route = await confirmedOrder();
    const kept = changeOf(await request(officer, route.id, '5 Adenta Housing Down, by the school'));
    expect(kept.kind).toBe('ROUTE_ONLY');
    // A route that keeps every share tells nobody, and its change says so.
    expect(changeOf(await decide(senior, kept, 'APPROVE'), 200).notices).toEqual([]);
    expect(
      await routes.rows(`select 1 from outbox where payload ->> 'terms_change' = $1`, [kept.id]),
    ).toEqual([]);
  });

  it('is not undone by a notice that is held back, and shows what became of each notice on the change: waiting, then held for its words, then sent to the recipient’s own number', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    // Nothing is written, and so nothing is told, until the change is approved.
    expect(requested.notices).toEqual([]);
    const decided = changeOf(await decide(senior, requested, 'APPROVE'), 200);
    const waiting = [
      { audience: 'RECIPIENT', channel: null, outcome: 'WAITING', held_reason: null },
    ];
    const noticesOf = async () =>
      (
        (await senior.client.get(`${CHANGES}/${requested.id}`)).json() as {
          notices: unknown[];
        }
      ).notices;

    // Written and not yet relayed: the notice is waiting, in the answer of the decision and in every later read.
    expect(decided.notices).toEqual(waiting);
    expect(await noticesOf()).toEqual(waiting);
    // The lane relays them: the words are drafts nobody approved, so both are held back, and the decision stands.
    const sent: { destination: string; text: string }[] = [];
    await relay(sent, asDraft);
    expect(await noticesOf()).toEqual([
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
    ]);
    const firstCode = await requestCodeOfOrder(made.id);
    expect(sent.filter((message) => message.text.includes(firstCode))).toEqual([]);
    expect((await readOrder(officer, made.id)).terms_in_force?.changes).toBe(1);

    // Another order, whose recipient's words are approved for this test only: the text goes to the recipient's own number, and says no amount, no address and no link.
    const second = await confirmedOrder();
    const asked = changeOf(await request(officer, second.id, KASOA_ADDRESS));
    changeOf(await decide(senior, asked, 'APPROVE'), 200);
    await relay(sent);
    const secondCode = await requestCodeOfOrder(second.id);
    const mine = sent.filter((message) => message.text.includes(secondCode));
    expect(mine).toHaveLength(1);
    expect(mine[0]?.destination).toBe('+233241234567');
    // The words name the order and the recipient's own new amount, the one amount a text may say, and nothing of the address, the sender's side or a link.
    expect(mine[0]?.text).toBe(
      `Melarc: the delivery charge for order ${second.code} (pickup ${secondCode}) is now ${spokenAmount(asked.proposed.payer_allocation.recipient_minor)}. Please contact us if you have a question.`,
    );
    expect(mine[0]?.text).toMatch(/^[\x20-\x7e]+$/);
    expect(mine[0]?.text).not.toMatch(/Kasoa|Madina|http|www/i);
    // The recipient's text was accepted by the provider and waits for the network's word; the vendor's entry in the app is delivered as soon as it is written.
    expect(
      (
        (await senior.client.get(`${CHANGES}/${asked.id}`)).json() as {
          notices: unknown[];
        }
      ).notices,
    ).toEqual([{ audience: 'RECIPIENT', channel: 'SMS', outcome: 'SENT', held_reason: null }]);
  });
});

describe('a payer correction tells each payer whose own portion it moves their own new amount (Run K, the same rule for the same fact)', () => {
  const askCorrection = async (orderId: string, intent: string) => {
    const asked = await officer.client.post(
      `${ORDER(orderId)}/payer-correction`,
      { proposed: { payer_intent: intent }, note: 'The vendor will pay for this parcel' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(orderId)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    return asked.json() as { id: string; notices?: unknown[] };
  };
  const approveCorrection = async (id: string, key: string = randomUUID()) =>
    senior.client.post(
      `${API}/payer-corrections/${id}/decision`,
      { decision: 'APPROVE' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(senior, `${API}/payer-corrections/${id}`),
          'Idempotency-Key': key,
        },
      },
    );
  const noticesOfCorrection = async (id: string) =>
    (
      (await senior.client.get(`${API}/payer-corrections/${id}`)).json() as {
        notices: unknown[];
      }
    ).notices;

  it('writes both payers’ envelopes with the approval, once, for the portions the approval wrote, and says each is waiting, then held for its words, then sent to the recipient’s own number', async () => {
    const made = await confirmedOrder();
    expect(made.payer_allocation?.sender_minor).toBe(0);
    const price = made.locked_price?.amount_minor ?? 0;
    const correction = await askCorrection(made.id, 'SENDER_PAYS_FULL');
    // Nothing is told before a decision.
    expect(correction.notices).toEqual([]);
    // What the checker is shown, what the approval saves and what the notices say are one figure.
    const shown = (await senior.client.get(`${API}/payer-corrections/${correction.id}`)).json() as {
      proposed_allocation: { sender_minor: number; recipient_minor: number };
    };
    expect(shown.proposed_allocation).toEqual({ sender_minor: price, recipient_minor: 0 });
    const key = randomUUID();
    const decided = await approveCorrection(correction.id, key);
    expect(decided.status, decided.text).toBe(200);
    const waiting = [
      { audience: 'SENDER', channel: null, outcome: 'WAITING', held_reason: null },
      { audience: 'RECIPIENT', channel: null, outcome: 'WAITING', held_reason: null },
    ];
    expect((decided.json() as { notices: unknown[] }).notices).toEqual(waiting);
    // The retry under its key is answered as the first was, writes nothing more and applies nothing twice.
    expect((await approveCorrection(correction.id, key)).status).toBe(200);
    const saved = await readOrder(officer, made.id);
    expect(saved.payer_allocation).toEqual(shown.proposed_allocation);
    const envelopes = await routes.rows<{
      event_type: string;
      operation_id: string;
      payload: Record<string, string>;
    }>(
      `select event_type, operation_id, payload from outbox where payload ->> 'correction' = $1 order by event_type`,
      [correction.id],
    );
    expect(envelopes).toEqual([
      {
        event_type: 'order.payer.recipient_changed',
        operation_id: 'approvePayerCorrection',
        payload: {
          correction: correction.id,
          order: made.id,
          order_code: made.code,
          amount_minor: String(saved.payer_allocation?.recipient_minor),
        },
      },
      {
        event_type: 'order.payer.sender_changed',
        operation_id: 'approvePayerCorrection',
        payload: {
          correction: correction.id,
          order: made.id,
          order_code: made.code,
          amount_minor: String(saved.payer_allocation?.sender_minor),
        },
      },
    ]);

    // The words are drafts nobody approved: the lane holds both back, and the approval stands.
    const sent: { destination: string; text: string }[] = [];
    await relay(sent, asDraft);
    expect(await noticesOfCorrection(correction.id)).toEqual([
      { audience: 'SENDER', channel: 'FEED', outcome: 'HELD', held_reason: 'WORDING_NOT_APPROVED' },
      {
        audience: 'RECIPIENT',
        channel: 'SMS',
        outcome: 'HELD',
        held_reason: 'WORDING_NOT_APPROVED',
      },
    ]);
    const code = await requestCodeOfOrder(made.id);
    expect(sent.filter((message) => message.text.includes(code))).toEqual([]);
    expect((await readOrder(officer, made.id)).payer_allocation?.recipient_minor).toBe(0);

    // Another order, whose words are approved for this test only: the text goes to the recipient's own number and says the order and the recipient's own amount.
    const second = await confirmedOrder();
    const asked = await askCorrection(second.id, 'SENDER_PAYS_FULL');
    expect((await approveCorrection(asked.id)).status).toBe(200);
    await relay(sent);
    const secondCode = await requestCodeOfOrder(second.id);
    const mine = sent.filter((message) => message.text.includes(secondCode));
    expect(mine).toHaveLength(1);
    expect(mine[0]?.destination).toBe('+233241234567');
    expect(mine[0]?.text).toBe(
      `Melarc: what you pay for delivery of order ${second.code} (pickup ${secondCode}) is now ${spokenAmount(0)}. Please contact us if you have a question.`,
    );
    // The vendor's entry in the app is delivered as soon as it is written; the recipient's text was accepted by the provider and waits for the network's word.
    expect(await noticesOfCorrection(asked.id)).toEqual([
      { audience: 'SENDER', channel: 'FEED', outcome: 'DELIVERED', held_reason: null },
      { audience: 'RECIPIENT', channel: 'SMS', outcome: 'SENT', held_reason: null },
    ]);
  });

  // Break caught: a correction approved with no notice recorded for a payer whose portion it moved: the decision is refused whole and the charge stays as it was.
  it('is refused whole, with the charge as it was, when the recipient whose portion would change has no number a text can go to', async () => {
    const made = await confirmedOrder();
    const correction = await askCorrection(made.id, 'SENDER_PAYS_FULL');
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `update "order" set recipient = jsonb_set(recipient, '{phone}', '"12"') where id = $1`,
      [made.id],
    );
    await routes.admin.query('commit');
    expect(refusal(await approveCorrection(correction.id))).toEqual([
      422,
      'NOTIFICATION_FAILED',
      'recipient_no_number',
    ]);
    expect((await readOrder(officer, made.id)).payer_allocation).toEqual(made.payer_allocation);
    expect(
      await routes.rows(`select 1 from outbox where payload ->> 'correction' = $1`, [
        correction.id,
      ]),
    ).toEqual([]);
  });

  it('writes no notice for a correction that leaves the recipient’s portion as it was, or that is rejected', async () => {
    const same = await confirmedOrder();
    const unchanged = await askCorrection(same.id, 'RECIPIENT_PAYS');
    expect((await approveCorrection(unchanged.id)).status).toBe(200);
    const rejected = await confirmedOrder();
    const turned = await askCorrection(rejected.id, 'SENDER_PAYS_FULL');
    const refused = await senior.client.post(
      `${API}/payer-corrections/${turned.id}/decision`,
      { decision: 'REJECT' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(senior, `${API}/payer-corrections/${turned.id}`),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(refused.status, refused.text).toBe(200);
    expect(
      await routes.rows(`select 1 from outbox where payload ->> 'correction' = any($1::text[])`, [
        [unchanged.id, turned.id],
      ]),
    ).toEqual([]);
    expect(await noticesOfCorrection(unchanged.id)).toEqual([]);
  });

  interface CorrectionDetail {
    state: string;
    total: { amount_minor: number };
    proposed_allocation: { sender_minor: number; recipient_minor: number };
    resulting_allocation: { sender_minor: number; recipient_minor: number } | null;
    proposed_commercial_state: string;
  }
  const detailOf = async (id: string): Promise<CorrectionDetail> =>
    (await senior.client.get(`${API}/payer-corrections/${id}`)).json() as CorrectionDetail;
  const rejectCorrection = async (id: string) =>
    senior.client.post(
      `${API}/payer-corrections/${id}/decision`,
      { decision: 'REJECT' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(senior, `${API}/payer-corrections/${id}`),
          'Idempotency-Key': randomUUID(),
        },
      },
    );

  // Break caught (the final review of 28 November 2026, finding 4): the detail of a correction always divided the price of today, so after a later repricing the screen said the sender was asked to pay an amount nobody asked for, beside a result that was
  // the amount actually approved.
  it('shows an approved correction as it was saved, whatever a later repricing did to the price', async () => {
    // Approved, then repriced.
    const approved = await confirmedOrder();
    const priceThen = approved.locked_price?.amount_minor ?? 0;
    const first = await askCorrection(approved.id, 'SENDER_PAYS_FULL');
    expect((await approveCorrection(first.id)).status).toBe(200);
    const repriced = changeOf(await request(officer, approved.id, KASOA_ADDRESS));
    changeOf(await decide(senior, repriced, 'APPROVE'), 200);
    const now = (await readOrder(officer, approved.id)).terms_in_force?.price.amount_minor ?? 0;
    expect(now).not.toBe(priceThen);
    const saved = await detailOf(first.id);
    expect(saved.state).toBe('APPROVED');
    expect(saved.total.amount_minor).toBe(priceThen);
    expect(saved.proposed_allocation).toEqual({ sender_minor: priceThen, recipient_minor: 0 });
    expect(saved.resulting_allocation).toEqual(saved.proposed_allocation);
  });

  it('shows a rejected correction as it was asked, on the price of the day it was asked, whatever a later repricing did to the price', async () => {
    const rejected = await confirmedOrder();
    const asked = await askCorrection(rejected.id, 'SENDER_PAYS_FULL');
    const priceAsked = rejected.locked_price?.amount_minor ?? 0;
    expect((await rejectCorrection(asked.id)).status).toBe(200);
    changeOf(
      await decide(senior, changeOf(await request(officer, rejected.id, KASOA_ADDRESS)), 'APPROVE'),
      200,
    );
    expect((await readOrder(officer, rejected.id)).terms_in_force?.price.amount_minor).not.toBe(
      priceAsked,
    );
    const refused = await detailOf(asked.id);
    expect(refused.state).toBe('REJECTED');
    expect(refused.total.amount_minor).toBe(priceAsked);
    expect(refused.proposed_allocation).toEqual({ sender_minor: priceAsked, recipient_minor: 0 });
    expect(refused.resulting_allocation).toBeNull();
  });

  it('shows a review that is still open on the price in force now', async () => {
    const open = await confirmedOrder();
    changeOf(
      await decide(senior, changeOf(await request(officer, open.id, KASOA_ADDRESS)), 'APPROVE'),
      200,
    );
    const pending = await askCorrection(open.id, 'SENDER_PAYS_FULL');
    const inForce = (await readOrder(officer, open.id)).terms_in_force?.price.amount_minor ?? 0;
    const shown = await detailOf(pending.id);
    expect(shown.state).toBe('REQUESTED');
    expect(shown.total.amount_minor).toBe(inForce);
    expect(shown.proposed_allocation).toEqual({ sender_minor: inForce, recipient_minor: 0 });
  });

  const recipientTexts = (sent: { destination: string; text: string }[], code: string) =>
    sent.filter((message) => message.text.includes(code));
  const recipientNoticeOf = (notices: { audience: string }[]) =>
    notices.find((notice) => notice.audience === 'RECIPIENT');

  // Break caught (the final review of 28 November 2026, finding 3): the four money texts always passed the test of still being true, so a text that waited in retry said that an amount that no longer stood "is now" what the payer owes.
  it('does not tell a payer an amount that a later decision replaced: the older text waits, the newer one is sent, and the older is held back as overtaken and says so on its change', async () => {
    const made = await confirmedOrder();
    const asked = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    const repriced = changeOf(await decide(senior, asked, 'APPROVE'), 200);
    const owed = repriced.proposed.payer_allocation.recipient_minor;
    expect(owed).toBeGreaterThan(0);
    // Before any text is relayed, the sender takes the whole charge: the recipient's portion becomes nothing.
    const correction = await askCorrection(made.id, 'SENDER_PAYS_FULL');
    expect((await approveCorrection(correction.id)).status).toBe(200);
    expect((await readOrder(officer, made.id)).payer_allocation?.recipient_minor).toBe(0);

    const sent: { destination: string; text: string }[] = [];
    await relay(sent);
    const code = await requestCodeOfOrder(made.id);
    const told = recipientTexts(sent, code);
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain(spokenAmount(0));
    expect(told.some((message) => message.text.includes(spokenAmount(owed)))).toBe(false);
    // The change whose amount was replaced says its notice was overtaken, and the correction that replaced it says its own was sent.
    const olderChange = (await senior.client.get(`${CHANGES}/${repriced.id}`)).json() as {
      notices: { audience: string; outcome: string; held_reason: string | null }[];
    };
    expect(recipientNoticeOf(olderChange.notices)).toMatchObject({
      outcome: 'HELD',
      held_reason: 'OVERTAKEN',
    });
    expect(
      recipientNoticeOf((await noticesOfCorrection(correction.id)) as { audience: string }[]),
    ).toMatchObject({
      outcome: 'SENT',
    });
  });

  it('tells the amount that stands when the later decision raised it again, and holds the older text back, in the other direction', async () => {
    const made = await confirmedOrder();
    const first = await askCorrection(made.id, 'SENDER_PAYS_FULL');
    expect((await approveCorrection(first.id)).status).toBe(200);
    const second = await askCorrection(made.id, 'RECIPIENT_PAYS');
    expect((await approveCorrection(second.id)).status).toBe(200);
    const standing = (await readOrder(officer, made.id)).payer_allocation?.recipient_minor ?? 0;
    expect(standing).toBeGreaterThan(0);

    const sent: { destination: string; text: string }[] = [];
    await relay(sent);
    const told = recipientTexts(sent, await requestCodeOfOrder(made.id));
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain(spokenAmount(standing));
    expect(told[0]?.text).not.toContain(spokenAmount(0));
    expect(
      recipientNoticeOf((await noticesOfCorrection(first.id)) as { audience: string }[]),
    ).toMatchObject({
      outcome: 'HELD',
      held_reason: 'OVERTAKEN',
    });
  });

  it('writes to the number the order holds when the text is sent, and to the old one never, when the recipient’s contact was corrected after the decision', async () => {
    const made = await confirmedOrder();
    const correction = await askCorrection(made.id, 'SENDER_PAYS_FULL');
    expect((await approveCorrection(correction.id)).status).toBe(200);
    const corrected = await officer.client.post(
      `${ORDER(made.id)}/recipient-correction`,
      { note: 'The recipient gave another number', recipient: { phone: '024 555 0199' } },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(made.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);

    const sent: { destination: string; text: string }[] = [];
    await relay(sent);
    const told = recipientTexts(sent, await requestCodeOfOrder(made.id));
    expect(told).toHaveLength(1);
    expect(told[0]?.destination).toBe('+233245550199');
    expect(
      sent.some(
        (message) => message.destination === '+233241234567' && message.text.includes(made.code),
      ),
    ).toBe(false);
  });
});

describe('a second change of where an order goes, and a rate that moves while one waits (the review of 27 November 2026)', () => {
  const SECOND_KASOA_ADDRESS = '9 Kasoa Market Road, behind the mosque';

  // Break caught: the next change of an order that was repriced started from the components the order was first priced with, so that a legitimate same-price move was refused (the price of the old zone against the
  // total in force), and a correction of the address written on the record that is no longer the address in force.
  it('starts from where the order goes now: a street of the same zone keeps the price in force, and the recipient’s own correction is no longer how an address changes', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    changeOf(
      await decide(senior, changeOf(await request(officer, made.id, KASOA_ADDRESS)), 'APPROVE'),
      200,
    );
    const afterFirst = await readOrder(officer, made.id);
    const inForce = afterFirst.terms_in_force?.price.amount_minor ?? 0;
    expect(inForce).not.toBe(afterFirst.locked_price?.amount_minor);

    const second = changeOf(await request(officer, made.id, SECOND_KASOA_ADDRESS));
    expect(second.kind).toBe('ROUTE_ONLY');
    expect(second.proposed.price.amount_minor).toBe(inForce);
    expect(second.proposed.price_delta.amount_minor).toBe(0);
    changeOf(await decide(senior, second, 'APPROVE'), 200);

    const after = await readOrder(officer, made.id);
    expect(after.terms_in_force).toMatchObject({
      changes: 2,
      price: { amount_minor: inForce },
      location: { address: SECOND_KASOA_ADDRESS },
    });
    expect(after.terms_in_force?.adjustments.map((each) => each.kind)).toEqual([
      'REPRICE',
      'ROUTE_ONLY',
    ]);
    // The very same address again is no change.
    expect(refusal(await request(officer, made.id, SECOND_KASOA_ADDRESS))[2]).toBe(
      'no_route_change',
    );
    // The recipient's correction would be judged on the address the order was made with and write it: it is refused, and the way is the change of address.
    const corrected = await officer.client.post(
      `${ORDER(made.id)}/recipient-correction`,
      {
        note: 'The street was misspelled',
        recipient: { location: { address: '11 Kasoa Market Road' } },
      },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(made.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(refusal(corrected)).toEqual([409, 'STATE_CONFLICT', 'address_moved']);
  });

  async function raiseKasoaRates(): Promise<() => Promise<void>> {
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    const made = await routes.admin.query<{ id: string }>(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1, jsonb_set(s.value, '{amount_minor}', ((s.value ->> 'amount_minor')::int + 500)::text::jsonb), s.unit, clock_timestamp() - interval '1 second', s.created_by
         from hub_setting as s
        where s.hub_id = $1 and s.scope_ref = 'KASOA_CORRIDOR' and s.value ? 'amount_minor'
          and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)
       returning id`,
      [HUB_A],
    );
    await routes.admin.query('commit');
    const ids = made.rows.map((row) => row.id);
    expect(ids.length).toBeGreaterThan(0);
    return async () => {
      await routes.admin.query('begin');
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query('delete from hub_setting where id = any($1::uuid[])', [ids]);
      await routes.admin.query('commit');
    };
  }

  // Break caught: an approval made on the price the rates gave on the day the change was asked, though a rate moved while it waited: the checker's review is of terms that are no longer the rules'.
  it('is not approved on rates that moved since it was asked: it is asked again and the new terms are reviewed', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    const asked = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    const restore = await raiseKasoaRates();
    try {
      const refused = await decide(senior, asked, 'APPROVE');
      expect(refusal(refused)).toEqual([409, 'STATE_CONFLICT', 'terms_changed']);
      const unchanged = await readOrder(officer, made.id);
      expect(unchanged.terms_in_force?.changes ?? 0).toBe(0);
      expect(((await senior.client.get(`${CHANGES}/${asked.id}`)).json() as Change).state).toBe(
        'REQUESTED',
      );
      // It may still be rejected, and asked again on the rates in force.
      changeOf(await decide(senior, asked, 'REJECT'), 200);
      const again = changeOf(await request(officer, made.id, KASOA_ADDRESS));
      expect(again.proposed.price.amount_minor).toBe(asked.proposed.price.amount_minor + 500);
      changeOf(await decide(senior, again, 'APPROVE'), 200);
    } finally {
      await restore();
    }
  });

  // Break caught (the final review of 28 November 2026, finding 5): the service compared the configuration and then called the function that takes the change's lock and the order's, so a rate that moved while the approval waited for them was not
  // seen: the decision recorded a price that the rates no longer gave. A configuration change never takes the order's lock, so nothing but a comparison made after the locks can see it.
  it('is judged on the rates in force when the approval holds its locks: a rate that moves while it waits for the order is told, nothing is written, and the officer asks again', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    const asked = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    const etag = await etagOf(senior, `${CHANGES}/${asked.id}`);
    // Another session holds the order: the approval's service checks pass on the rates it read, and the approval waits for the lock.
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    let restore: (() => Promise<void>) | undefined;
    try {
      await holder.query('begin');
      await holder.query('select 1 from "order" where id = $1 for update', [made.id]);
      const waiting = decide(senior, asked, 'APPROVE', { etag });
      await waitUntilBlocked(routes.admin, routes.database.name, /decide_order_terms_change/);
      // While it waits, a rate of the service area moves. The order's version does not.
      restore = await raiseKasoaRates();
      await holder.query('commit');
      const refused = await waiting;
      expect(refusal(refused)).toEqual([409, 'STATE_CONFLICT', 'configuration_moved']);
    } finally {
      await holder.end();
    }
    try {
      const after = await readOrder(officer, made.id);
      expect(after.terms_in_force?.changes ?? 0).toBe(0);
      expect(after.locked_price).toEqual(made.locked_price);
      expect(((await senior.client.get(`${CHANGES}/${asked.id}`)).json() as Change).state).toBe(
        'REQUESTED',
      );
      // Asked again on the rates in force, the new terms are reviewed and approved.
      changeOf(await decide(senior, asked, 'REJECT'), 200);
      const again = changeOf(await request(officer, made.id, KASOA_ADDRESS));
      expect(again.proposed.price.amount_minor).toBe(asked.proposed.price.amount_minor + 500);
      changeOf(await decide(senior, again, 'APPROVE'), 200);
    } finally {
      await restore();
    }
  });
});

describe('the history of the approved changes of an order is bounded (Run K, finding 9 of the review of 27 November 2026)', () => {
  // Break caught: the order's answer growing with its history (every approved change listed), or the count of the changes cut to what is listed, or the window taken from the oldest end, so that the latest change is the one left out.
  it('lists the last twenty-five, counts them all, and leaves the rest to the paged list of changes', async () => {
    const made = await confirmedOrder();
    const changes = 27;
    let maker = officer;
    let checker = senior;
    for (let at = 1; at <= changes; at += 1) {
      // A session is allowed 120 requests a minute: the officers of a hub are changed as the people of a hub are.
      if (at % 8 === 0) {
        maker = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
        checker = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      }
      const asked = changeOf(
        await request(maker, made.id, `${String(at)} Adenta Housing Down, by the school`),
      );
      expect(asked.kind).toBe('ROUTE_ONLY');
      changeOf(await decide(checker, asked, 'APPROVE'), 200);
    }
    const order = await readOrder(officer, made.id);
    expect(order.terms_in_force?.changes).toBe(changes);
    expect(order.terms_in_force?.adjustments).toHaveLength(25);
    // The window is the latest: the oldest two are out, in the order they were approved.
    expect(order.terms_in_force?.adjustments.map((each) => each.sequence)).toEqual(
      Array.from({ length: 25 }, (_, at) => at + 3),
    );
    // The order opens at once with its current terms and the position of the rest; the rest is read, a page at a time, newest first, from where the window ends: every change once, none repeated or skipped.
    const token = order.terms_in_force?.adjustments_next_page_token ?? null;
    expect(token).not.toBeNull();
    const older: number[] = [];
    let next = token;
    for (let pages = 0; next !== null; pages += 1) {
      expect(pages).toBeLessThan(5);
      const page = (
        await senior.client.get(
          `${ORDER(made.id)}/terms-adjustments?page_size=1&page_token=${encodeURIComponent(next)}`,
        )
      ).json() as { items: { sequence: number }[]; next_page_token: string | null };
      expect(page.items).toHaveLength(1);
      older.push(...page.items.map((each) => each.sequence));
      next = page.next_page_token;
    }
    expect(older).toEqual([2, 1]);
    // From the start the same read lists every change, newest first, in pages that limit one answer and nothing else.
    const all: number[] = [];
    let from: string | null = null;
    for (let pages = 0; pages < 5; pages += 1) {
      const page = (
        await senior.client.get(
          `${ORDER(made.id)}/terms-adjustments?page_size=10${from === null ? '' : `&page_token=${encodeURIComponent(from)}`}`,
        )
      ).json() as { items: { sequence: number }[]; next_page_token: string | null };
      all.push(...page.items.map((each) => each.sequence));
      from = page.next_page_token;
      if (from === null) break;
    }
    expect(all).toEqual(Array.from({ length: changes }, (_, at) => changes - at));
    // A reader without the key, and a token that is not one, are refused; an order that is not the reader's does not exist.
    expect(
      (await senior.client.get(`${ORDER(made.id)}/terms-adjustments?page_token=nonsense`)).status,
    ).toBe(400);
    expect((await senior.client.get(`${ORDER(randomUUID())}/terms-adjustments`)).status).toBe(404);
  }, 240_000);
});

describe('who may ask, who may decide, and what is refused', () => {
  it('lets an officer ask and refuses an officer the decision (the checker is a senior officer)', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    expect(refusal(await decide(officer, requested, 'APPROVE'))).toEqual([
      403,
      'PERMISSION_DENIED',
      undefined,
    ]);
    expect((await readOrder(officer, made.id)).terms_in_force?.changes).toBe(0);
  });

  it('refuses a checker the decision on a request they made, except a Platform Admin, whose decision is told as the exception it is', async () => {
    const made = await confirmedOrder();
    const own = changeOf(await request(senior, made.id, '5 Adenta Road, behind the church'));
    expect(refusal(await decide(senior, own, 'APPROVE'))).toEqual([
      422,
      'SELF_APPROVAL_FORBIDDEN',
      undefined,
    ]);
    // The database holds the same rule for a writer that is not the application: the decider asks the bundle of the decider.
    const other = await confirmedOrder();
    const byAdmin = changeOf(await request(admin, other.id, '5 Adenta Road, behind the church'));
    const done = changeOf(await decide(admin, byAdmin, 'APPROVE'), 200);
    expect(done.state).toBe('APPROVED');
    const events = await routes.rows<{ detail: { platform_admin_exception?: boolean } }>(
      `select detail from audit_event where object_id = $1 and event_code = 'pricing.correction.approved'`,
      [other.id],
    );
    expect(events[0]?.detail.platform_admin_exception).toBe(true);
  });

  it('approves the terms that were reviewed and no others, on the version that was read', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    const stale = await etagOf(senior, `${CHANGES}/${requested.id}`);
    // Another terms digest is not the terms reviewed; none at all is not a decision on anything.
    expect(
      refusal(await decide(senior, requested, 'APPROVE', { reviewed: '0'.repeat(64) })),
    ).toEqual([409, 'STATE_CONFLICT', 'terms_not_reviewed']);
    expect(refusal(await decide(senior, requested, 'APPROVE', { reviewed: null }))[0]).toBe(400);
    expect(
      refusal(await decide(senior, requested, 'APPROVE', { etag: 'W/"not-the-etag"' })),
    ).toEqual([409, 'STATE_CONFLICT', 'stale']);
    // A change of the order meanwhile (a correction of the recipient moves its version) makes the request another one.
    const corrected = await officer.client.post(
      `${ORDER(made.id)}/recipient-correction`,
      { note: 'The surname was wrong', recipient: { name: 'Ama Mensah-Boateng' } },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(made.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    // A correction of the recipient is refused while a change is open, or it moves the version: either way the approval must not go through on the old version.
    if (corrected.status === 200) {
      expect(refusal(await decide(senior, requested, 'APPROVE', { etag: stale }))[0]).toBe(409);
      expect((await readOrder(officer, made.id)).terms_in_force?.changes).toBe(0);
    }
  });

  it('has one open correction for an order at a time, a payer correction included, and a retry makes nothing twice', async () => {
    const made = await confirmedOrder();
    const key = randomUUID();
    const first = await request(officer, made.id, '5 Adenta Road, behind the church', { key });
    const requested = changeOf(first);
    const again = await request(officer, made.id, '5 Adenta Road, behind the church', { key });
    expect(again.status).toBe(201);
    expect(again.text).toBe(first.text);
    expect(
      await routes.rows(`select 1 from order_terms_change where order_id = $1`, [made.id]),
    ).toHaveLength(1);
    expect(refusal(await request(officer, made.id, KASOA_ADDRESS))).toEqual([
      409,
      'STATE_CONFLICT',
      'correction_open',
    ]);
    const payer = await officer.client.post(
      `${ORDER(made.id)}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'The vendor will pay' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(made.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(refusal(payer)).toEqual([409, 'STATE_CONFLICT', 'correction_open']);
    // And the other way round: a change of terms is not asked beside an open payer correction.
    changeOf(await decide(senior, requested, 'REJECT'), 200);
    const other = await confirmedOrder();
    const asked = await officer.client.post(
      `${ORDER(other.id)}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'The vendor will pay' },
      {
        origin: OPS,
        headers: {
          'If-Match': await etagOf(officer, ORDER(other.id)),
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    expect(refusal(await request(officer, other.id, KASOA_ADDRESS))).toEqual([
      409,
      'STATE_CONFLICT',
      'correction_open',
    ]);
  });

  it('refuses an address that goes nowhere new, one the server cannot place, a reason left out and an order of another hub', async () => {
    const made = await confirmedOrder();
    expect(refusal(await request(officer, made.id, '99 Madina Close'))).toEqual([
      409,
      'STATE_CONFLICT',
      'no_route_change',
    ]);
    const unplaced = await request(officer, made.id, '1 Nowhere Lane, Atlantis');
    expect(unplaced.status).toBe(400);
    expect(
      (unplaced.json() as { details: { violations: { pointer: string; rule: string }[] } }).details
        .violations[0],
    ).toEqual({ in: 'body', pointer: '/location/address', rule: 'zone_unresolved' });
    const blank = await request(officer, made.id, '5 Adenta Road', { note: '   ' });
    expect(refusal(blank)[1]).toBe('REASON_REQUIRED');
    const foreign = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
    const missed = await request(foreign, made.id, '5 Adenta Road, behind the church');
    expect([403, 404]).toContain(missed.status);
    expect(
      await routes.rows(`select 1 from order_terms_change where order_id = $1`, [made.id]),
    ).toHaveLength(0);
  });

  it('lists the queue of both kinds to an officer who holds the reprice key, and reads one change with its ETag and its digest', async () => {
    const made = await confirmedOrder();
    const route = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    const page = (await senior.client.get(`${CHANGES}?order_id=${made.id}`)).json() as {
      items: Change[];
    };
    expect(page.items.map((item) => item.id)).toEqual([route.id]);
    const one = await senior.client.get(`${CHANGES}/${route.id}`);
    expect(one.status).toBe(200);
    expect(one.header('etag')).toBeTruthy();
    expect((one.json() as Change).reviewed_terms).toBe(route.reviewed_terms);
    expect((await senior.client.get(`${CHANGES}?kind=REPRICE&order_id=${made.id}`)).json()).toEqual(
      {
        items: [],
        next_page_token: null,
      },
    );
  });
});

describe('a retry is shown only to a session whose key of the change reaches its hub (the final review of 28 November 2026, finding 1)', () => {
  /**
   * The same officer, with a new session: the retry store belongs to the principal and the operation, so it crosses sessions. A session's authority is fixed when it is issued, so what changes is what the identity holds
   * when the new one is issued: a bundle without one key, or with one key reaching every hub, or another primary hub. The first session stays as it was.
   */
  const renewed = async (
    actor: Actor,
    change: { without?: string; widen?: string; hub?: string },
  ): Promise<Actor> => {
    if (change.without !== undefined || change.widen !== undefined) {
      const id = randomUUID();
      await routes.admin.query(
        `insert into role_bundle (id, name, audience, privileged) select $1::uuid, 'Narrowed ' || $1::text, audience, privileged from role_bundle where id = $2`,
        [id, actor.identity.roleBundleId],
      );
      await routes.admin.query(
        `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier) select $1::uuid, permission_key, case when permission_key = $4 then 'all' else hub_scope end, ownership_scope, tier from role_bundle_grant where bundle_id = $2 and permission_key <> $3`,
        [id, actor.identity.roleBundleId, change.without ?? '', change.widen ?? ''],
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
  };

  /** A repricing asked and approved: the order's version has moved since the request was made, so a retry of the request is read as a route until the stored answer is found. */
  const approvedReprice = async (): Promise<{
    order: Order;
    etag: string;
    key: string;
    asked: Change;
    decision: { etag: string; key: string };
  }> => {
    const order = await confirmedOrder();
    await senderPays(order.id);
    const etag = await etagOf(officer, ORDER(order.id));
    const key = randomUUID();
    const asked = changeOf(await request(officer, order.id, KASOA_ADDRESS, { etag, key }));
    expect(asked.kind).toBe('REPRICE');
    const decision = { etag: await etagOf(senior, `${CHANGES}/${asked.id}`), key: randomUUID() };
    changeOf(await decide(senior, asked, 'APPROVE', decision), 200);
    return { order, etag, key, asked, decision };
  };

  // Break caught: the stored answer of the maker's request was returned before the key of its kind was asked: the request's version was stale by then, so the retry was read as a route and the base key opened the answer.
  it('answers the maker’s own retry as the first was after the change is decided, and refuses it, with nothing of the change in the answer, to a new session that lost the key of repricing', async () => {
    const { order, etag, key, asked } = await approvedReprice();
    const again = await request(officer, order.id, KASOA_ADDRESS, { etag, key });
    expect(again.status, again.text).toBe(201);
    expect((again.json() as Change).id).toBe(asked.id);

    const withoutKey = await renewed(officer, { without: 'pricing.reprice.request' });
    const refused = await request(withoutKey, order.id, KASOA_ADDRESS, { etag, key });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.text).not.toContain(asked.reviewed_terms);
    expect(refused.text).not.toContain(String(asked.proposed.price.amount_minor));
  });

  it('refuses the maker’s retry from a new session that reaches every hub for the base key and no longer reaches the order’s hub for the key of repricing', async () => {
    const { order, etag, key, asked } = await approvedReprice();
    const elsewhere = await renewed(officer, { widen: 'hub.intake.itemize', hub: HUB_B });
    const refused = await request(elsewhere, order.id, KASOA_ADDRESS, { etag, key });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.text).not.toContain(asked.reviewed_terms);
  });

  it('answers the checker’s retry as the first was, and refuses it, with nothing of the change, to a new session that lost the checker’s key of repricing or does not reach the change’s hub for it', async () => {
    const { asked, decision } = await approvedReprice();
    const again = await decide(senior, asked, 'APPROVE', decision);
    expect(again.status, again.text).toBe(200);
    expect((again.json() as Change).id).toBe(asked.id);

    const withoutKey = await renewed(senior, { without: 'pricing.reprice.approve' });
    const noKey = await decide(withoutKey, asked, 'APPROVE', decision);
    expect(noKey.status, noKey.text).toBe(403);
    expect(noKey.text).not.toContain(asked.reviewed_terms);

    const elsewhere = await renewed(senior, { widen: 'pricing.correction.approve', hub: HUB_B });
    const outside = await decide(elsewhere, asked, 'APPROVE', decision);
    expect(outside.status, outside.text).toBe(403);
    expect(outside.text).not.toContain(asked.reviewed_terms);
  });
});

describe('the database holds the rules for every writer, not only for the application', () => {
  const attempt = async (text: string, values: unknown[] = []): Promise<string> => {
    await routes.admin.query('begin');
    try {
      await routes.admin.query(text, values);
      await routes.admin.query('rollback');
      return 'ALLOWED';
    } catch (error) {
      await routes.admin.query('rollback');
      return (error as Error).message;
    }
  };

  it('refuses a move of the counter, a rewrite of the locked price, a rewrite of the portions and an approval that no checker made', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    expect(
      await attempt(`update "order" set terms_changes = terms_changes + 1 where id = $1`, [
        made.id,
      ]),
    ).toContain('only by a change that was approved');
    expect(
      await attempt(
        `update "order" set locked_price_minor = locked_price_minor + 1 where id = $1`,
        [made.id],
      ),
    ).toMatch(/never rewritten|kept as it was/);
    expect(
      await attempt(
        `update "order" set payer_allocation = '{"sender_minor":1,"recipient_minor":1}'::jsonb where id = $1`,
        [made.id],
      ),
    ).toMatch(/payer correction|kept as it was|add up/);
    expect(
      await attempt(`update order_terms_change set state = 'APPROVED' where id = $1`, [
        requested.id,
      ]),
    ).toMatch(/key of the checker|constraint|decision/);
    expect(await attempt(`delete from order_terms_change where id = $1`, [requested.id])).toContain(
      'never removed',
    );
    // A request that no officer made, and one that states terms the rules do not give.
    expect(
      await attempt(
        `insert into order_terms_change (id, order_id, responsible_hub_id, kind, requested_by, order_version, proposed_location, previous_terms, proposed_terms, terms_digest, note)
         values (gen_random_uuid(), $1, $2, 'ROUTE_ONLY', gen_random_uuid(), 1, '{"address":"x"}', '{}', '{}', '', 'n')`,
        [made.id, HUB_A],
      ),
    ).toContain('holds the key of its kind');
  });

  it('never lets an approved change be undone, and its decision is of the terms and the version it was made on', async () => {
    const made = await confirmedOrder();
    const requested = changeOf(await request(officer, made.id, '5 Adenta Road, behind the church'));
    changeOf(await decide(senior, requested, 'APPROVE'), 200);
    expect(
      await attempt(
        `update order_terms_change set state = 'REJECTED', decided_by = decided_by where id = $1`,
        [requested.id],
      ),
    ).toMatch(/decided|kept as it was|constraint/);
    expect(
      await attempt(`update order_terms_change set proposed_terms = '{}'::jsonb where id = $1`, [
        requested.id,
      ]),
    ).toMatch(/kept as it was/);
    expect(await attempt(`update "order" set terms_changes = 0 where id = $1`, [made.id])).toMatch(
      /one approved change|only by a change/,
    );
  });
});

describe('the database holds the rules again for a writer that goes around the application (the second writer)', () => {
  const context = (key: string, principalId: string): SecurityContext => ({
    principalType: 'STAFF',
    principalId,
    sessionId: randomUUID(),
    surface: 'OPS_PORTAL',
    authorizationKey: key,
    hubScopeMode: 'SET',
    authorizedHubIds: [HUB_A],
    correlationId: 'hub-terms-change',
  });

  /** What the application's login does under a context: the rows of the last statement, or the SQLSTATE, the reason and the rule of the refusal. */
  async function asLogin(
    given: SecurityContext,
    text: string,
  ): Promise<{ ok: true } | { ok: false; code?: string; reason?: string; rule?: string }> {
    try {
      await routes.built.service.transactionWithContext(given, async (tx) => {
        await tx.execute(sql.raw(text));
      });
      return { ok: true };
    } catch (error) {
      const server = serverErrorIn(error);
      return {
        ok: false,
        ...(server?.code === undefined ? {} : { code: server.code }),
        ...(server?.detail === undefined ? {} : { reason: server.detail.replace(/^reason=/, '') }),
        ...(server?.hint === undefined ? {} : { rule: server.hint.replace(/^rule=/, '') }),
      };
    }
  }

  const orderVersion = async (id: string): Promise<number> =>
    Number(
      (await routes.rows<{ version: number }>(`select version from "order" where id = $1`, [id]))[0]
        ?.version,
    );

  /** The route of a zone as an order keeps it, and a price calculated for it: the total moved by `delta`, the components still adding up to it. */
  const proposal = async (
    orderId: string,
    zone: { id: string; code: string; name: string; serviceArea: string },
    delta: number,
  ): Promise<{ zone: string; components: string }> => {
    const found = (
      await routes.rows<{
        price_components_snapshot: { total_minor: number; components: { amount_minor: number }[] };
      }>(`select price_components_snapshot from "order" where id = $1`, [orderId])
    )[0];
    const snapshot = found?.price_components_snapshot;
    if (snapshot === undefined) throw new Error('the order has no price');
    const components = snapshot.components.map((component, index) =>
      index === 0 ? { ...component, amount_minor: component.amount_minor + delta } : component,
    );
    return {
      zone: JSON.stringify({
        scope: 'SERVICE_AREA',
        zone_id: zone.id,
        zone_code: zone.code,
        zone_name: zone.name,
        service_area: zone.serviceArea,
      }),
      components: JSON.stringify({
        ...snapshot,
        total_minor: snapshot.total_minor + delta,
        components,
      }),
    };
  };

  const callRequest = (
    orderId: string,
    version: number,
    kind: string,
    wanted: { zone: string; components: string },
  ): string =>
    `select melarc.request_order_terms_change('${randomUUID()}'::uuid, '${orderId}'::uuid, ${String(version)}, '${kind}', '{"address":"7 Somewhere"}'::jsonb, '${wanted.zone}'::jsonb, '${wanted.components}'::jsonb, 'a reason')`;

  /** The rows of a statement as the application's login reads them under a context, or the SQLSTATE of its refusal. */
  async function rowsAsLogin(
    given: SecurityContext,
    text: string,
  ): Promise<{ rows: Record<string, unknown>[] } | { code?: string }> {
    try {
      let rows: Record<string, unknown>[] = [];
      await routes.built.service.transactionWithContext(given, async (tx) => {
        rows = (await tx.execute(sql.raw(text))).rows;
      });
      return { rows };
    } catch (error) {
      const server = serverErrorIn(error);
      return server?.code === undefined ? {} : { code: server.code };
    }
  }

  // Break caught: the number of a recipient handed to a caller that is not the notification lane (the application's own login, a member of staff), or the notices of a change read by an officer of another hub or by
  // a key that has nothing to do with the corrections.
  it('gives a recipient’s number to the notification lane alone, and the notices of a change to the officers who may read it', async () => {
    const made = await confirmedOrder();
    const asked = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    changeOf(await decide(senior, asked, 'APPROVE'), 200);
    // The application's login cannot execute the function that gives a number, whoever it acts as.
    expect(
      await rowsAsLogin(
        context('pricing.reprice.approve', senior.identity.id),
        'select melarc.notification_party_notice()',
      ),
    ).toEqual({ code: '42501' });
    const notices = (key: string, hub: string) =>
      rowsAsLogin(
        { ...context(key, senior.identity.id), authorizedHubIds: [hub] },
        `select change_id, event_type, audience, state from melarc.order_change_notices(array['${asked.id}']::uuid[])`,
      );
    // An officer of the hub reads the one envelope of the change (the recipient's: the sender's own portion did not move), without a number, a text or a code.
    const seen = await notices('pricing.correction.approve', HUB_A);
    expect('rows' in seen && seen.rows.map((row) => row.event_type).toSorted()).toEqual([
      'order.terms.recipient_repriced',
    ]);
    expect('rows' in seen && seen.rows.map((row) => Object.keys(row).toSorted())).toEqual([
      ['audience', 'change_id', 'event_type', 'state'],
    ]);
    // An officer of another hub finds nothing of it; a key that has nothing to do with the corrections is refused.
    expect(await notices('pricing.correction.approve', HUB_B)).toEqual({ rows: [] });
    expect(await notices('hub.read', HUB_A)).toEqual({ code: '42501' });
  });

  it('refuses the checker of a change the same officer asked for, without the service to say so first', async () => {
    const made = await confirmedOrder();
    const own = changeOf(await request(senior, made.id, '5 Adenta Road, behind the church'));
    const row = (
      await routes.rows<{ version: number }>(
        `select version from order_terms_change where id = $1`,
        [own.id],
      )
    )[0];
    const result = await asLogin(
      context('pricing.correction.approve', senior.identity.id),
      `select melarc.decide_order_terms_change('${own.id}'::uuid, 'APPROVE', ${String(row?.version)}, '${own.reviewed_terms}', null)`,
    );
    expect(result).toEqual({
      ok: false,
      code: '23514',
      reason: 'SELF_APPROVAL_FORBIDDEN',
      rule: 'self_approval',
    });
    expect((await readOrder(officer, made.id)).terms_in_force?.changes).toBe(0);
  });

  it('holds the classification: a route that keeps the service area moves no price, and a price that moves is a repricing', async () => {
    const made = await confirmedOrder();
    const version = await orderVersion(made.id);
    const kasoa = {
      id: KASOA.id,
      code: KASOA.code,
      name: KASOA.name,
      serviceArea: 'KASOA_CORRIDOR',
    };
    const adenta = {
      id: ZONE_B.id,
      code: ZONE_B.code,
      name: ZONE_B.name,
      serviceArea: 'ACCRA_TEMA',
    };
    // A route in the same area that carries a debit: not a route.
    const dear = await asLogin(
      context('hub.intake.itemize', officer.identity.id),
      callRequest(made.id, version, 'ROUTE_ONLY', await proposal(made.id, adenta, 500)),
    );
    expect(dear).toMatchObject({ ok: false, reason: 'STATE_CONFLICT', rule: 'kind_mismatch' });
    // Another service area asked as a route: the price moves or the area does, and it is a repricing.
    const crossed = await asLogin(
      context('hub.intake.itemize', officer.identity.id),
      callRequest(made.id, version, 'ROUTE_ONLY', await proposal(made.id, kasoa, 0)),
    );
    expect(crossed).toMatchObject({ ok: false, reason: 'STATE_CONFLICT', rule: 'kind_mismatch' });
    // A change that neither crosses an area nor changes the mode asked as a repricing moves no money.
    const idle = await asLogin(
      context('pricing.reprice.request', officer.identity.id),
      callRequest(made.id, version, 'REPRICE', await proposal(made.id, adenta, 0)),
    );
    expect(idle).toMatchObject({
      ok: false,
      reason: 'NO_PRICING_CHANGE',
      rule: 'no_pricing_change',
    });
    // The key of the kind is the key that asks: the key of a route does not ask for a repricing.
    const wrongKey = await asLogin(
      context('hub.intake.itemize', officer.identity.id),
      callRequest(made.id, version, 'REPRICE', await proposal(made.id, kasoa, 500)),
    );
    expect(wrongKey).toMatchObject({ ok: false, code: '42501' });
    // And nothing was written by any of them.
    expect(
      await routes.rows(`select 1 from order_terms_change where order_id = $1`, [made.id]),
    ).toHaveLength(0);
  });
});

describe('what the vendor of the order is told of the terms in force', () => {
  it('reads the price in force and the route of its own order, never the recipient’s address, and the summary of the closed intake says both prices', async () => {
    const made = await confirmedOrder();
    await senderPays(made.id);
    const requested = changeOf(await request(officer, made.id, KASOA_ADDRESS));
    changeOf(await decide(senior, requested, 'APPROVE'), 200);
    const staffView = await readOrder(officer, made.id);
    const inForce = staffView.terms_in_force?.price.amount_minor ?? 0;
    const locked = staffView.locked_price?.amount_minor ?? 0;
    expect(inForce).not.toBe(locked);

    // The intake is closed, so that the vendor has a summary.
    const intakeId = made.pickup_intake_id;
    const intakeNow = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
    const closed = await officer.client.post(`${API}/hub-intakes/${intakeId}/close`, undefined, {
      origin: OPS,
      headers: { 'If-Match': intakeNow.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    });
    expect(closed.status, closed.text).toBe(200);

    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const seen = (await browser.get(ORDER(made.id))).json() as Order;
    expect(seen.terms_in_force?.price.amount_minor).toBe(inForce);
    expect(seen.terms_in_force?.destination_zone_snapshot.service_area).toBe('KASOA_CORRIDOR');
    expect(seen.terms_in_force).not.toHaveProperty('location');
    expect(JSON.stringify(seen)).not.toContain('Kasoa Main Road');
    // The vendor reads the portions that add up to the price in force.
    expect(
      (seen.payer_allocation?.sender_minor ?? 0) + (seen.payer_allocation?.recipient_minor ?? 0),
    ).toBe(inForce);

    const summary = (await browser.get(`${API}/hub-intakes/${intakeId}/summary`)).json() as {
      orders: {
        id: string;
        locked_price?: { amount_minor: number };
        price_in_force?: { amount_minor: number };
      }[];
    };
    const line = summary.orders.find((order) => order.id === made.id);
    expect(line?.locked_price?.amount_minor).toBe(locked);
    expect(line?.price_in_force?.amount_minor).toBe(inForce);

    // The vendor reads no change of terms: who asked and what was decided is Melarc's.
    expect([401, 403]).toContain((await browser.get(CHANGES)).status);
  });

  // Break caught: the whole destination snapshot handed to the vendor, with the officer's free-text note of why a zone was chosen and the alias that decided it (the review of 27 November 2026).
  it('is told the public route of an order whose zone an officer chose, and never the officer’s note or the alias', async () => {
    const note = 'Internal: the sender phoned from Adenta and is a known reseller';
    const made = await confirmedOrder({
      address: 'Madina Adenta road',
      authorization: { zone_id: ZONE_B.id, note },
    });
    await senderPays(made.id);
    // A frozen order with no change of address at all (the case the review found).
    const intakeId = made.pickup_intake_id;
    const intakeNow = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
    const closed = await officer.client.post(`${API}/hub-intakes/${intakeId}/close`, undefined, {
      origin: OPS,
      headers: { 'If-Match': intakeNow.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    });
    expect(closed.status, closed.text).toBe(200);

    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const raw = (await browser.get(ORDER(made.id))).text;
    const seen = JSON.parse(raw) as Order;
    expect(seen.terms_in_force?.destination_zone_snapshot).toMatchObject({
      scope: 'SERVICE_AREA',
      zone_id: ZONE_B.id,
      service_area: 'ACCRA_TEMA',
    });
    expect(seen.terms_in_force?.destination_zone_snapshot).not.toHaveProperty('authorization_note');
    expect(seen.terms_in_force?.destination_zone_snapshot).not.toHaveProperty('alias');
    expect(raw).not.toContain('authorization_note');
    expect(raw).not.toContain('known reseller');

    // The officer, who may read the whole, still does.
    const staff = await readOrder(officer, made.id);
    expect(staff.terms_in_force?.destination_zone_snapshot).toMatchObject({
      authorization_note: note,
    });
  });

  // Break caught (the final review of 28 November 2026, finding 2): the vendor arm of the read policy of the table admitted whole rows to the runtime login, so a statement in a vendor's context reached the proposed address, the officers and
  // their notes of an approved change, and the in-force functions told a vendor the address and the alias beside the route.
  it('gives a vendor’s database context the public result of an approved change and never the record: no row of the table, the route without the address or the alias, and the page of adjustments without the officers or the notes', async () => {
    const made = await confirmedOrder({
      address: 'Madina Adenta road',
      authorization: { zone_id: ZONE_B.id, note: 'Internal: a known reseller' },
    });
    await senderPays(made.id);
    const asked = changeOf(
      await request(officer, made.id, KASOA_ADDRESS, {
        note: 'Private: the recipient phoned twice',
      }),
    );
    changeOf(
      await decide(senior, asked, 'APPROVE', { note: 'Private: the senior checked the map' }),
      200,
    );
    const organization = (
      await routes.rows<{ vendor_organization_id: string }>(
        `select vendor_organization_id from "order" where id = $1`,
        [made.id],
      )
    )[0]?.vendor_organization_id;
    const asVendor = async (
      organizationId: string,
      key: string,
      text: string,
    ): Promise<Record<string, unknown>[] | { code?: string }> => {
      try {
        let rows: Record<string, unknown>[] = [];
        await routes.built.service.transactionWithContext(
          {
            principalType: 'VENDOR',
            principalId: randomUUID(),
            sessionId: randomUUID(),
            surface: 'VENDOR_PWA',
            authorizationKey: key,
            vendorOrganizationId: organizationId,
            correlationId: 'hub-terms-change-vendor',
          },
          async (tx) => {
            rows = (await tx.execute(sql.raw(text))).rows;
          },
        );
        return rows;
      } catch (error) {
        const server = serverErrorIn(error);
        return server?.code === undefined ? {} : { code: server.code };
      }
    };
    expect(organization).toBeDefined();
    const own = organization ?? '';

    // The table: no row, under either key a vendor reads under, whatever the statement asks for.
    for (const key of ['pricing.read', 'pickup.read']) {
      expect(
        await asVendor(own, key, `select * from order_terms_change where order_id = '${made.id}'`),
      ).toEqual([]);
      expect(
        await asVendor(
          own,
          key,
          `select proposed_location, requested_by, note from order_terms_change`,
        ),
      ).toEqual([]);
    }

    // The terms in force, as the vendor's own context is told them: the route as named and the price, never the address, the alias, the note.
    const terms = (await asVendor(
      own,
      'pricing.read',
      `select melarc.order_terms_in_force('${made.id}') as terms`,
    )) as { terms: Record<string, unknown> }[];
    const told = JSON.stringify(terms);
    expect(told).toContain('KASOA_CORRIDOR');
    expect(told).not.toContain('Kasoa Main Road');
    expect(told).not.toContain('known reseller');
    expect(told).not.toContain('authorization_note');
    expect(terms[0]?.terms).toMatchObject({ location: {}, changes: 1 });

    // The page of adjustments: the public members and no others.
    const page = (await asVendor(
      own,
      'pricing.read',
      `select * from melarc.order_terms_adjustments('${made.id}'::uuid, null, 10)`,
    )) as Record<string, unknown>[];
    expect(page).toHaveLength(1);
    expect(Object.keys(page[0] ?? {}).toSorted()).toEqual([
      'decided_at',
      'id',
      'kind',
      'price_delta_minor',
      'sequence',
    ]);
    expect(JSON.stringify(page)).not.toContain('Private');

    // Another vendor is told nothing: the function answers as it does for an order that does not exist.
    const other = randomUUID();
    expect(
      await asVendor(
        other,
        'pricing.read',
        `select * from melarc.order_terms_adjustments('${made.id}'::uuid, null, 10)`,
      ),
    ).toEqual([]);
    expect(
      await asVendor(
        other,
        'pricing.read',
        `select melarc.order_terms_in_force('${made.id}') as terms`,
      ),
    ).toEqual([{ terms: null }]);
    // The officer still reads the whole record under the key of the corrections.
    expect((await senior.client.get(`${CHANGES}/${asked.id}`)).status).toBe(200);
  });
});

describe('an address the server cannot place: the officer chooses the zone, with a note (D-CL63, OB-S1-174)', () => {
  const NOWHERE = '1 Nowhere Lane, Atlantis';
  const violationsOf = (response: TestResponse) =>
    (
      response.json() as {
        details?: {
          violations?: { pointer: string; rule: string }[];
          candidates?: { zone_id: string }[];
        };
      }
    ).details;
  const noChangeWritten = async (orderId: string): Promise<void> => {
    expect(
      await routes.rows(`select 1 from order_terms_change where order_id = $1`, [orderId]),
    ).toHaveLength(0);
  };

  // Break caught: an address no zone matches that cannot be sent anywhere (the refusal that offered no choice, and that refused every change of address while no address data is loaded), a choice that
  // is not recorded as the officer's with its note, a choice the checker cannot approve (the terms read again from the address, which the server cannot place), or a price that is not the chosen
  // zone's.
  it('sends the order to the zone the officer chose, as a repricing the checker approves, with the choice and its note kept in the terms', async () => {
    const made = await confirmedOrder();
    // Without a choice it is refused, as before.
    const refused = await request(officer, made.id, NOWHERE);
    expect(refusal(refused)).toEqual([400, 'VALIDATION_FAILED', 'zone_unresolved']);
    await noChangeWritten(made.id);

    const chosen = {
      zone_id: KASOA.id,
      note: 'The recipient said the street is in Kasoa',
    };
    const requested = changeOf(await request(officer, made.id, NOWHERE, { authorization: chosen }));
    // It is another service area: a repricing, at the rates in force now, as for an address the server places there.
    expect(requested.kind).toBe('REPRICE');
    expect(requested.notice_required).toBe(true);

    const decided = changeOf(await decide(senior, requested, 'APPROVE'), 200);
    expect(decided.state).toBe('APPROVED');
    const after = await readOrder(officer, made.id);
    expect(after.terms_in_force?.destination_zone_snapshot).toMatchObject({
      zone_id: KASOA.id,
      service_area: 'KASOA_CORRIDOR',
      authorization_note: chosen.note,
    });
    expect(after.terms_in_force?.location?.address).toBe(NOWHERE);
    // The zone the order was made in is not rewritten.
    expect(after.destination_zone_snapshot.zone_id).toBe(ZONE_A.id);
  });

  // Break caught: an address that matches two zones that is guessed at, a refusal that does not name the zones for the officer to choose from, or a choice among them that is not a route.
  it('offers the zones an ambiguous address matched, and a choice among them is a route in the service area', async () => {
    const made = await confirmedOrder();
    const ambiguous = await request(officer, made.id, 'Madina Adenta road');
    expect(refusal(ambiguous)).toEqual([400, 'VALIDATION_FAILED', 'zone_ambiguous']);
    expect(
      (violationsOf(ambiguous)?.candidates ?? []).map((zone) => zone.zone_id).toSorted(),
    ).toEqual([ZONE_A.id, ZONE_B.id].toSorted());
    await noChangeWritten(made.id);

    const requested = changeOf(
      await request(officer, made.id, 'Madina Adenta road', {
        authorization: { zone_id: ZONE_B.id, note: 'The sender phoned from Adenta' },
      }),
    );
    expect(requested.kind).toBe('ROUTE_ONLY');
    expect(requested.proposed.price_delta.amount_minor).toBe(0);
    changeOf(await decide(senior, requested, 'APPROVE'), 200);
    const after = await readOrder(officer, made.id);
    expect(after.terms_in_force?.destination_zone_snapshot).toMatchObject({
      zone_id: ZONE_B.id,
      authorization_note: 'The sender phoned from Adenta',
    });
  });

  // Break caught: a choice made where the server places the address (the officer overriding the server), one that names a zone the hub does not have, a note left blank, and a refusal that
  // writes something.
  it('refuses a choice where the server places the address, a zone that is not the hub’s, and a choice with no note, and writes nothing', async () => {
    const made = await confirmedOrder();
    const placed = await request(officer, made.id, '5 Adenta Road, behind the church', {
      authorization: { zone_id: KASOA.id, note: 'Because I say so' },
    });
    expect(placed.status).toBe(400);
    expect(violationsOf(placed)?.violations?.[0]).toEqual({
      in: 'body',
      pointer: '/destination_zone_authorization',
      rule: 'zone_resolved',
    });

    const elsewhere = await request(officer, made.id, NOWHERE, {
      authorization: { zone_id: randomUUID(), note: 'Somewhere else' },
    });
    expect(elsewhere.status).toBe(400);
    expect(violationsOf(elsewhere)?.violations?.[0]).toEqual({
      in: 'body',
      pointer: '/destination_zone_authorization/zone_id',
      rule: 'zone_not_available',
    });

    const blank = await request(officer, made.id, NOWHERE, {
      authorization: { zone_id: KASOA.id, note: '   ' },
    });
    expect(refusal(blank)[1]).toBe('REASON_REQUIRED');
    await noChangeWritten(made.id);
  });

  // Break caught: a retry of the same request that makes a second change, or another body under the same key accepted.
  it('answers a retry with the change it made, and the same key for another zone is a conflict', async () => {
    const made = await confirmedOrder();
    const key = randomUUID();
    const chosen = { zone_id: KASOA.id, note: 'The recipient said the street is in Kasoa' };
    const first = await request(officer, made.id, NOWHERE, { key, authorization: chosen });
    const requested = changeOf(first);
    const again = await request(officer, made.id, NOWHERE, { key, authorization: chosen });
    expect(again.status).toBe(201);
    expect(again.text).toBe(first.text);
    expect(
      await routes.rows(`select 1 from order_terms_change where order_id = $1`, [made.id]),
    ).toHaveLength(1);
    const other = await request(officer, made.id, NOWHERE, {
      key,
      authorization: { zone_id: ZONE_B.id, note: 'Another' },
    });
    expect(refusal(other)[1]).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(requested.kind).toBe('REPRICE');
  });
});
