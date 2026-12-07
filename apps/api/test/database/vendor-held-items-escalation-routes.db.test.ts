import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import {
  CaptureTextMessageSender,
  type TextCaptureEntry,
} from '../../src/platform/notifications/capture.text-message-sender.adapter.js';
import {
  createLanePolicy,
  OPEN_SETTINGS,
  type NotificationSettings,
} from '../../src/platform/notifications/lane-policy.js';
import {
  destinationDigest,
  destinationHint,
  NotificationLane,
} from '../../src/platform/notifications/notification-lane.js';
import {
  NOTIFICATION_LANE_PRINCIPAL_ID,
  NotificationStore,
} from '../../src/platform/notifications/notification-store.js';
import { templateOf } from '../../src/platform/notifications/templates.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { insertPickupRequest, pickupRequestRow } from './support/pickups.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The escalation of a held item and the notices it writes (SLICE-008 Milestone D, S8.23: `AC-VSUSP-10`; the Product Owner's decision of 3 December 2026: the notice goes to the vendor's business contact, by phone or by
 * email, whichever the vendor registered), against the real application and a real PostgreSQL. A Platform Admin's act, on the version read and with a reason; **in the same transaction** it writes the notices 29.6 requires (the
 * vendor's business contact and, where a delivery attempt had already started, the recipient), each naming the order and nothing else, and **a notice that is part of the rule and cannot be recorded refuses the whole
 * escalation** (`NOTIFICATION_FAILED`, the rule named) and changes nothing.
 *
 * The second half runs **the notification lane over those envelopes** (the worker's own login, a sender that reaches nobody): the vendor is texted at its business phone or emailed at its business address, the recipient is texted where
 * an attempt had started, each notice names the order and nothing else, a real provider is handed neither the draft words nor an email, an email is counted in none of the text limits, and the one function the lane reads a
 * destination through answers for the one envelope it works on and for no other.
 */
const HOLDS = '/api/v1/vendor-suspension-holds';
const ORGANISATIONS = '/api/v1/vendor-organizations';
const REASON = 'A reason that no notice may carry: suspected fraud, found at the hub';
const SUSPENSION_REASON = 'Six weeks unpaid, a reason that no notice reads';
const PHONE = '+233201234567';

let routes: VendorRoutes;
let seniorA: Actor;
let seniorB: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
}, 180_000);

// A session of its own for each test: the authenticated limiter counts the requests of one session in a minute, and these tests make many.
beforeEach(async () => {
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

interface Item {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly vendor_name: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly responsible_hub_id: string;
  readonly custody_location: string | null;
  readonly state: string;
  readonly grounds: string;
  readonly held_since: string;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly version: string;
}

interface Arrangement {
  /** The order's state (`fulfilment_state`). */
  readonly state?: string;
  /** The delivery attempts the order has counted. */
  readonly attempts?: number;
  /** The recipient's number as the order holds it; null is an order whose recipient has none. */
  readonly recipientPhone?: string | null;
  readonly hub?: string;
}

/** A confirmed request of the vendor, its intake and an order, as the hub would have made them: the order is what a suspension holds, and the request is what an escalation's notices are about. */
async function arrangeOrder(
  vendor: ArrangedVendor,
  arrangement: Arrangement = {},
): Promise<{ readonly order: string; readonly request: string; readonly code: string }> {
  const hub = arrangement.hub ?? HUB_A;
  const request = await insertPickupRequest(
    routes.admin,
    pickupRequestRow(vendor.row.organizationId, hub, { state: 'CONFIRMED' }),
  );
  const intake = randomUUID();
  const order = randomUUID();
  const code = `ORD-${order.slice(0, 6).toUpperCase()}`;
  const phone = arrangement.recipientPhone === undefined ? PHONE : arrangement.recipientPhone;
  // An order with a carrier is a third-party hand-off with the commercial mode the carrier's delivery is made in; every other order here is a doorstep delivery.
  const carrier = arrangement.state === 'HANDED_TO_CARRIER';
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into pickup_intake (id, code, responsible_hub_id, pickup_request_id, pickup_manifest_id, handed_over_by, declaration_captured_at, rider_declared_count, prefilled_count)
       values ($1, $2, $3, $4, $5, $6, now(), 0, 0)`,
      [
        intake,
        `HUB-IN-${intake.slice(0, 6).toUpperCase()}`,
        hub,
        request.id,
        randomUUID(),
        randomUUID(),
      ],
    );
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, delivery_attempt_count, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, commercial_mode, carrier_cost_minor, carrier_waybill_evidence_id, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $8, false, $11, $12, $13, $14, '{}'::jsonb, $9, $8, $10)`,
      [
        order,
        code,
        intake,
        hub,
        arrangement.state ?? 'READY_FOR_DISPATCH',
        arrangement.attempts ?? 0,
        JSON.stringify(phone === null ? { name: 'Kofi Mensah' } : { name: 'Kofi Mensah', phone }),
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
        carrier ? 'THIRD_PARTY_HANDOFF' : 'DOORSTEP',
        carrier ? 'MELARC_COVERED_THIRD_PARTY_DELIVERY' : null,
        carrier ? 5000 : null,
        carrier ? randomUUID() : null,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return { order, request: request.id, code };
}

/** The vendor's business contact as the organisation holds it. */
async function setContact(
  vendor: ArrangedVendor,
  phone: string | null,
  email: string | null,
): Promise<void> {
  await routes.admin.query(
    `update vendor_organization set contact_phone = $2, contact_email = $3 where id = $1`,
    [vendor.row.organizationId, phone, email],
  );
}

const version = async (id: string): Promise<string> =>
  (await admin.client.get(`${ORGANISATIONS}/${id}`)).header('etag') ?? '';
const post = (
  actor: Actor,
  path: string,
  body: unknown,
  versionHeader: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(path, body, {
    origin: OPS,
    ...(versionHeader === undefined ? {} : { headers: { 'If-Match': versionHeader } }),
  });

/** The vendor, suspended by a Platform Admin, with the orders arranged before the suspension (one hold for each). */
async function suspend(vendor: ArrangedVendor): Promise<void> {
  const response = await post(
    admin,
    `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
    { grounds: 'SUSPECTED_FRAUD_OR_ABUSE', reason: SUSPENSION_REASON },
    await version(vendor.row.organizationId),
  );
  expect(response.status).toBe(200);
}

const itemFor = async (actor: Actor, order: string): Promise<Item> => {
  const response = await actor.client.get(`${HOLDS}?page_size=100&state=HELD`);
  expect(response.status).toBe(200);
  const found = (response.json() as { items: Item[] }).items.find(
    (item) => item.order_id === order,
  );
  if (found === undefined) throw new Error('The item is not in the worklist');
  return found;
};

const escalate = (
  actor: Actor,
  item: Item,
  body: unknown = { reason: REASON },
  versionHeader: string | null = item.version,
): Promise<TestResponse> =>
  post(actor, `${HOLDS}/${item.id}/escalate`, body, versionHeader ?? undefined);

interface Envelope {
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly responsible_hub_id: string;
  readonly vendor_organization_id: string;
  readonly operation_id: string;
  readonly originating_principal_id: string;
  readonly payload: Record<string, unknown>;
}
const envelopesOf = (hold: string): Promise<Envelope[]> =>
  routes.rows<Envelope>(
    `select event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, operation_id, originating_principal_id, payload
       from outbox where payload ->> 'hold' = $1 order by event_type`,
    [hold],
  );
const eventsOf = (
  hold: string,
): Promise<{ detail: Record<string, unknown>; note: string | null }[]> =>
  routes.rows<{ detail: Record<string, unknown>; note: string | null }>(
    `select detail, note from audit_event where event_code = 'vendor.held_parcel.escalated' and object_id = $1`,
    [hold],
  );

/** An item as it stands in the table, for a test of what an escalation did not change. */
const holdRow = async (hold: string): Promise<Record<string, unknown>> =>
  (await routes.rows(`select * from vendor_suspension_hold where id = $1`, [hold]))[0] ?? {};

describe('who may escalate, and what an escalation answers (AC-VSUSP-10)', () => {
  it('is a Platform Admin’s alone: a Senior Ops of the item’s own hub is told PERMISSION_DENIED and nothing is written', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    for (const actor of [seniorA, seniorB]) {
      expect(outcomeOf(await escalate(actor, item))).toEqual([403, 'PERMISSION_DENIED']);
    }

    expect((await itemFor(seniorA, order)).state).toBe('HELD');
    expect(await envelopesOf(item.id)).toEqual([]);
    expect(await eventsOf(item.id)).toEqual([]);
  });

  it('moves a held item to its authorized exception, with a reason, and answers the item as the worklist reads it, never the suspension’s reason or its maker', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);
    const rowBefore = await holdRow(item.id);

    const response = await escalate(admin, item);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const escalated = response.json() as Item;
    expect(escalated).toMatchObject({
      id: item.id,
      state: 'AUTHORIZED_EXCEPTION_DISPOSITION',
      decision_reason: REASON,
      custody_location: item.custody_location,
      grounds: 'SUSPECTED_FRAUD_OR_ABUSE',
    });
    expect(escalated.decided_at).not.toBeNull();
    expect(escalated.version).not.toBe(item.version);
    expect(response.header('etag')).toBe(escalated.version);
    // The suspension's reason is on no answer of this operation, and nobody who made the suspension is named.
    expect(JSON.stringify(response.json())).not.toContain(SUSPENSION_REASON);
    expect(JSON.stringify(response.json())).not.toContain(admin.identity.id);
    // The item left the held worklist and is listed under its new state; nothing else of the hold changed.
    const held = (await seniorA.client.get(`${HOLDS}?page_size=100&state=HELD`)).json() as {
      items: Item[];
    };
    expect(held.items.map((entry) => entry.id)).not.toContain(item.id);
    const listed = (
      await seniorA.client.get(`${HOLDS}?page_size=100&state=AUTHORIZED_EXCEPTION_DISPOSITION`)
    ).json() as { items: Item[] };
    expect(listed.items.map((entry) => entry.id)).toContain(item.id);
    const rowAfter = await holdRow(item.id);
    for (const column of [
      'id',
      'vendor_suspension_id',
      'vendor_organization_id',
      'order_id',
      'order_code',
      'responsible_hub_id',
      'custody_location',
      'grounds',
      'reason',
      'created_by',
      'created_at',
    ]) {
      expect(rowAfter[column], column).toEqual(rowBefore[column]);
    }
    expect(rowAfter).toMatchObject({
      state: 'AUTHORIZED_EXCEPTION_DISPOSITION',
      decided_by: admin.identity.id,
      decision_reason: REASON,
    });
  });

  it('records one enhanced event with the reason as its note, who was told and nothing of a number, an address or a wording', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, 'office@vendor.example.test');
    const { order } = await arrangeOrder(vendor, { state: 'OUT_FOR_DELIVERY' });
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    const [event, ...rest] = await routes.rows<{
      enhanced: boolean;
      note: string | null;
      previous_state: string | null;
      resulting_state: string | null;
      detail: Record<string, unknown>;
      vendor_organization_id: string | null;
      responsible_hub_id: string | null;
    }>(
      `select enhanced, note, previous_state, resulting_state, detail, vendor_organization_id, responsible_hub_id
         from audit_event where event_code = 'vendor.held_parcel.escalated' and object_id = $1`,
      [item.id],
    );
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      enhanced: true,
      note: REASON,
      previous_state: 'HELD',
      resulting_state: 'AUTHORIZED_EXCEPTION_DISPOSITION',
      vendor_organization_id: vendor.row.organizationId,
      responsible_hub_id: HUB_A,
      detail: {
        custody_location: 'With a rider',
        vendor_notice: 'SMS',
        recipient_notice: true,
      },
    });
    const text = JSON.stringify(event);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain('office@vendor.example.test');
  });

  it('needs a reason, the version read and an item that is still held', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    for (const reason of ['', '   ']) {
      expect(outcomeOf(await escalate(admin, item, { reason }))[1]).toBe('REASON_REQUIRED');
    }
    expect((await escalate(admin, item, { reason: 'x' }, null)).status).toBe(400);
    expect(outcomeOf(await escalate(admin, item, undefined, '"x"'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect((await escalate(admin, item, { reason: REASON, extra: true })).status).toBe(400);
    expect((await itemFor(seniorA, order)).state).toBe('HELD');
    expect(await envelopesOf(item.id)).toEqual([]);

    expect((await escalate(admin, item)).status).toBe(200);
    // The first version is stale once the item has moved, and an item that is no longer held is not escalated again.
    expect(outcomeOf(await escalate(admin, item))).toEqual([409, 'STATE_CONFLICT']);
    const again = await admin.client.get(`${HOLDS}/${item.id}`);
    expect(outcomeOf(await escalate(admin, again.json() as Item))).toEqual([409, 'STATE_CONFLICT']);
    expect(await eventsOf(item.id)).toHaveLength(1);
  });

  it('tells an item that does not exist NOT_FOUND', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect(outcomeOf(await escalate(admin, { ...item, id: randomUUID() }))).toEqual([
      404,
      'NOT_FOUND',
    ]);
  });

  it('escalates an item of any hub (a Platform Admin answers at all of them)', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor, { hub: HUB_B });
    await suspend(vendor);
    const item = await itemFor(admin, order);
    expect(item.responsible_hub_id).toBe(HUB_B);

    expect(outcomeOf(await escalate(admin, item))).toEqual([200, undefined]);
    expect((await envelopesOf(item.id)).map((envelope) => envelope.responsible_hub_id)).toEqual([
      HUB_B,
    ]);
  });
});

describe('the notices an escalation writes (29.6)', () => {
  it('writes one envelope to a vendor’s business phone and none to a recipient when no delivery attempt had started', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order, request, code } = await arrangeOrder(vendor, { state: 'READY_FOR_DISPATCH' });
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    const envelopes = await envelopesOf(item.id);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({
      event_type: 'vendor.held_parcel.escalated_sms',
      aggregate_type: 'PICKUP_REQUEST',
      aggregate_id: request,
      responsible_hub_id: HUB_A,
      vendor_organization_id: vendor.row.organizationId,
      operation_id: 'escalateHeldParcel',
      originating_principal_id: admin.identity.id,
    });
    // The payload names the hold, the order and its code, and nothing else: no reason, no grounds, no number, no address, no name.
    expect(envelopes[0]?.payload).toEqual({ hold: item.id, order, order_code: code });
    const everything = JSON.stringify(envelopes);
    for (const secret of [
      REASON,
      SUSPENSION_REASON,
      PHONE,
      'SUSPECTED_FRAUD',
      'Kofi',
      'example.test',
    ]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('writes a second envelope to the recipient where a delivery attempt had already started, whatever the state says of it', async () => {
    for (const arrangement of [
      { state: 'OUT_FOR_DELIVERY' },
      { state: 'ATTEMPT_FAILED' },
      { state: 'AT_HUB_AFTER_FAILURE' },
      { state: 'READY_FOR_REATTEMPT' },
      { state: 'HANDED_TO_CARRIER' },
      // An attempt counted is an attempt made, whatever state the order has come back to.
      { state: 'READY_FOR_DISPATCH', attempts: 1 },
    ] satisfies Arrangement[]) {
      const vendor = await routes.vendor();
      await setContact(vendor, PHONE, null);
      const { order, code } = await arrangeOrder(vendor, arrangement);
      await suspend(vendor);
      const item = await itemFor(seniorA, order);

      expect((await escalate(admin, item)).status, arrangement.state).toBe(200);

      const envelopes = await envelopesOf(item.id);
      expect(
        envelopes.map((envelope) => envelope.event_type),
        arrangement.state,
      ).toEqual(['vendor.held_parcel.escalated_recipient', 'vendor.held_parcel.escalated_sms']);
      for (const envelope of envelopes) {
        expect(envelope.payload).toEqual({ hold: item.id, order, order_code: code });
      }
      expect(JSON.stringify(envelopes)).not.toContain(PHONE);
    }
  });

  it('writes an email envelope for a vendor that registered only an address', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, null, 'office@vendor.example.test');
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    const envelopes = await envelopesOf(item.id);
    expect(envelopes.map((envelope) => envelope.event_type)).toEqual([
      'vendor.held_parcel.escalated_email',
    ]);
    expect(JSON.stringify(envelopes)).not.toContain('office@vendor.example.test');
    expect((await eventsOf(item.id))[0]?.detail).toMatchObject({
      vendor_notice: 'EMAIL',
      recipient_notice: false,
    });
  });

  // The business phone is the approved transactional channel and the one a real provider can carry now, so a vendor that registered both is texted and not emailed.
  it('prefers the phone when the vendor registered both, and writes one vendor notice and not two', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, 'office@vendor.example.test');
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    expect((await envelopesOf(item.id)).map((envelope) => envelope.event_type)).toEqual([
      'vendor.held_parcel.escalated_sms',
    ]);
  });

  it('uses the address when the phone is not a number a text can go to', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, '0200000000', 'office@vendor.example.test');
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    expect((await envelopesOf(item.id)).map((envelope) => envelope.event_type)).toEqual([
      'vendor.held_parcel.escalated_email',
    ]);
  });

  it('refuses the whole escalation, with the rule, when the vendor has no business contact a notice can go to, and changes nothing', async () => {
    const vendor = await routes.vendor();
    // The table holds that a contact is registered; one that a notice cannot go to is registered (a local number, an address with no domain).
    await setContact(vendor, '0200000000', 'no-domain');
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);
    const rowBefore = await holdRow(item.id);

    const response = await escalate(admin, item);

    expect(outcomeOf(response)).toEqual([422, 'NOTIFICATION_FAILED']);
    expect(response.json()).toMatchObject({ details: { rule: 'vendor_no_contact' } });
    expect(await holdRow(item.id)).toEqual(rowBefore);
    expect(await envelopesOf(item.id)).toEqual([]);
    expect(await eventsOf(item.id)).toEqual([]);
    // Nothing was spent on the way: the item is still held and can be escalated once a contact is registered.
    await setContact(vendor, PHONE, null);
    const again = await itemFor(seniorA, order);
    expect(again.version).toBe(item.version);
    expect((await escalate(admin, again)).status).toBe(200);
  });

  it('refuses the whole escalation when a recipient who must be told has no number a text can go to, and changes nothing', async () => {
    for (const recipientPhone of [null, '0201234567', '+2330']) {
      const vendor = await routes.vendor();
      await setContact(vendor, PHONE, null);
      const { order } = await arrangeOrder(vendor, { state: 'OUT_FOR_DELIVERY', recipientPhone });
      await suspend(vendor);
      const item = await itemFor(seniorA, order);
      const rowBefore = await holdRow(item.id);

      const response = await escalate(admin, item);

      expect(outcomeOf(response), String(recipientPhone)).toEqual([422, 'NOTIFICATION_FAILED']);
      expect(response.json()).toMatchObject({ details: { rule: 'recipient_no_number' } });
      expect(await holdRow(item.id)).toEqual(rowBefore);
      expect(await envelopesOf(item.id)).toEqual([]);
      expect(await eventsOf(item.id)).toEqual([]);
    }
  });

  it('does not need the recipient’s number when no delivery attempt had started', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor, {
      state: 'READY_FOR_DISPATCH',
      recipientPhone: null,
    });
    await suspend(vendor);
    const item = await itemFor(seniorA, order);

    expect((await escalate(admin, item)).status).toBe(200);

    expect((await envelopesOf(item.id)).map((envelope) => envelope.event_type)).toEqual([
      'vendor.held_parcel.escalated_sms',
    ]);
  });

  // The outbox's own guards are the last judge of an envelope: one they refuse is a notice that cannot be recorded, and the escalation does not stand without it.
  it('refuses the whole escalation when the outbox refuses an envelope, and changes nothing', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, order);
    const rowBefore = await holdRow(item.id);
    await routes.admin.query(
      `create function public.refuse_escalation_envelope() returns trigger language plpgsql as $$ begin raise exception 'refused for the test'; end $$`,
    );
    await routes.admin.query(
      `create trigger refuse_escalation_envelope before insert on outbox for each row when (new.event_type like 'vendor.held_parcel.escalated_%') execute function public.refuse_escalation_envelope()`,
    );
    try {
      const response = await escalate(admin, item);

      expect(outcomeOf(response)).toEqual([422, 'NOTIFICATION_FAILED']);
      expect(response.json()).toMatchObject({ details: { rule: 'notice_not_recorded' } });
      expect(await holdRow(item.id)).toEqual(rowBefore);
      expect(await envelopesOf(item.id)).toEqual([]);
      expect(await eventsOf(item.id)).toEqual([]);
    } finally {
      await routes.admin.query(`drop trigger refuse_escalation_envelope on outbox`);
      await routes.admin.query(`drop function public.refuse_escalation_envelope()`);
    }
    expect((await escalate(admin, item)).status).toBe(200);
  });

  it('changes no order, price or obligation, and writes nothing for another item of the same vendor', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const first = await arrangeOrder(vendor, { state: 'OUT_FOR_DELIVERY' });
    const second = await arrangeOrder(vendor);
    await suspend(vendor);
    const item = await itemFor(seniorA, first.order);
    const other = await itemFor(seniorA, second.order);
    const orders = await routes.rows(
      `select * from "order" where vendor_organization_id = $1 order by id`,
      [vendor.row.organizationId],
    );
    const intakes = await routes.rows(`select * from pickup_intake order by id`);

    expect((await escalate(admin, item)).status).toBe(200);

    expect(
      await routes.rows(`select * from "order" where vendor_organization_id = $1 order by id`, [
        vendor.row.organizationId,
      ]),
    ).toEqual(orders);
    expect(await routes.rows(`select * from pickup_intake order by id`)).toEqual(intakes);
    // The other item of the vendor is still held, untouched, and nothing was written for it.
    expect((await itemFor(seniorA, second.order)).version).toBe(other.version);
    expect(await envelopesOf(other.id)).toEqual([]);
    expect(await eventsOf(other.id)).toEqual([]);
  });
});

describe('two escalations of one item', () => {
  it('make one: the one that loses the lock is told STATE_CONFLICT, and only one set of notices is written', async () => {
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor, { state: 'OUT_FOR_DELIVERY' });
    await suspend(vendor);
    const item = await itemFor(seniorA, order);
    const second = await routes.platformAdmin();

    const [one, two] = await Promise.all([escalate(admin, item), escalate(second, item)]);

    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect((await envelopesOf(item.id)).map((envelope) => envelope.event_type)).toEqual([
      'vendor.held_parcel.escalated_recipient',
      'vendor.held_parcel.escalated_sms',
    ]);
    expect(await eventsOf(item.id)).toHaveLength(1);
  });
});

// ---- the lane -------------------------------------------------------------------------------------------------------------

const RECIPIENT_PHONE = '+233209876543';
const ADDRESS = 'office@vendor.example.test';
const clock = new SystemClock();
let worker: BuiltService;

/**
 * One tick of the notification lane of the delivery worker over the same database: the worker's own login, a sender that keeps what it was asked to send and reaches nobody, and the policy the worker's composition
 * makes (`delivery-worker-runtime.ts`): a real provider holds back the words nobody approved and cannot carry an email; a sender that reaches nobody carries both.
 */
async function tick(
  realProvider = false,
  settings: NotificationSettings = OPEN_SETTINGS,
): Promise<TextCaptureEntry[]> {
  const captured: TextCaptureEntry[] = [];
  const lane = new NotificationLane({
    store: new NotificationStore({
      database: worker.service,
      clock,
      workerId: 'escalation-lane-test',
    }),
    sender: new CaptureTextMessageSender({
      sink: { record: (entry) => Promise.resolve(void captured.push(entry)) },
      clock,
    }),
    emailAvailable: !realProvider,
    policy: createLanePolicy({ realProvider, settings }),
    logger: worker.logs.logger,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
  await lane.runOnce(new AbortController().signal);
  return captured;
}

/** The words of a notice with the one placeholder of these notices filled, as the lane fills it. */
const wording = (kind: string, code: string): string =>
  (templateOf(kind, 1)?.wording ?? '').replace('{order}', code);

interface Escalated {
  readonly vendor: ArrangedVendor;
  readonly request: string;
  readonly code: string;
  readonly item: Item;
}

/** A vendor with the contact given and an order of it in a state, suspended and escalated by a Platform Admin: the envelopes of its notices are written and wait for the lane. */
async function escalated(
  contact: { readonly phone: string | null; readonly email: string | null },
  arrangement: Arrangement = {},
): Promise<Escalated> {
  const vendor = await routes.vendor();
  await setContact(vendor, contact.phone, contact.email);
  const { order, request, code } = await arrangeOrder(vendor, arrangement);
  await suspend(vendor);
  const item = await itemFor(seniorA, order);
  expect((await escalate(admin, item)).status).toBe(200);
  return { vendor, request, code, item };
}

interface Notice {
  readonly message_kind: string;
  readonly audience: string;
  readonly channel: string;
  readonly state: string;
  readonly suppression_reason: string | null;
  readonly destination_hint: string | null;
  readonly destination_digest: string | null;
}

/** The notices written for a request, as the table keeps them, in the order of their kinds. */
const noticesOf = (request: string): Promise<Notice[]> =>
  routes.rows<Notice>(
    `select message_kind, audience, channel, state, suppression_reason, destination_hint, destination_digest
       from notification where subject_id = $1 order by message_kind`,
    [request],
  );

/** What a notice is expected to be: a destination, where one was kept, is told by its masked hint and its one-way digest. */
const notice = (
  kind: string,
  audience: string,
  channel: string,
  state: string,
  destination: string | null,
  over: { readonly hint?: string | null; readonly reason?: string } = {},
): Notice => ({
  message_kind: kind,
  audience,
  channel,
  state,
  suppression_reason: over.reason ?? null,
  destination_hint:
    over.hint !== undefined
      ? over.hint
      : destination === null
        ? null
        : destinationHint(destination),
  destination_digest: destination === null ? null : destinationDigest(destination),
});

/** Everything the tables keep of a request's notices and envelopes, as one text, for a test of what they never hold. */
const keptFor = async (request: string): Promise<string> =>
  (
    await routes.rows<{ everything: string }>(
      `select (select string_agg(row_to_json(n)::text, ' ') from notification n where n.subject_id = $1)
           || ' ' || (select string_agg(row_to_json(o)::text, ' ') from outbox o where o.aggregate_id = $1) as everything`,
      [request],
    )
  )[0]?.everything ?? '';

describe('the notices of an escalation, in the lane (S8.23)', () => {
  beforeAll(async () => {
    worker = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
    // What the tests above left waiting is relayed and sent first, so that each test below finds its own notices and no other.
    await tick();
  });

  afterAll(async () => {
    await worker.close();
  });

  // Break caught: a notice that says more than the order (the reason, the grounds, the suspension, a name, a link), one sent to a number the vendor never registered, or a recipient told of an order whose delivery had not started.
  it('texts the vendor’s business phone and, where an attempt had started, the recipient, in the approved words that name the order and nothing else', async () => {
    const { vendor, request, code } = await escalated(
      { phone: PHONE, email: ADDRESS },
      { state: 'OUT_FOR_DELIVERY', recipientPhone: RECIPIENT_PHONE },
    );

    const sent = (await tick()).filter((entry) => entry.text.includes(code));

    expect(sent).toHaveLength(2);
    expect(sent.find((entry) => entry.destination === PHONE)?.text).toBe(
      wording('HELD_PARCEL_ESCALATED_VENDOR_SMS', code),
    );
    expect(sent.find((entry) => entry.destination === RECIPIENT_PHONE)?.text).toBe(
      wording('HELD_PARCEL_ESCALATED_RECIPIENT', code),
    );
    for (const entry of sent) {
      // A text: no channel and no subject, and the address the vendor also registered is written to by nobody.
      expect(entry.channel).toBeUndefined();
      expect(entry.subject).toBeUndefined();
      for (const word of [
        REASON,
        SUSPENSION_REASON,
        'suspen',
        'fraud',
        'Kofi',
        vendor.row.legalName,
        'http',
      ]) {
        expect(entry.text.toLowerCase(), word).not.toContain(word.toLowerCase());
      }
    }
    expect(sent.map((entry) => entry.destination)).not.toContain(ADDRESS);
    expect(await noticesOf(request)).toEqual([
      notice('HELD_PARCEL_ESCALATED_RECIPIENT', 'RECIPIENT', 'SMS', 'SENT', RECIPIENT_PHONE),
      notice('HELD_PARCEL_ESCALATED_VENDOR_SMS', 'VENDOR_CONTACT', 'SMS', 'SENT', PHONE),
    ]);
  });

  // Break caught: a number, an address, a wording or a reason kept in a column or a log, which every reader of the message log would then see.
  it('keeps no number, no address, no wording and no reason in any column or any log line', async () => {
    const { request } = await escalated(
      { phone: PHONE, email: ADDRESS },
      { state: 'OUT_FOR_DELIVERY', recipientPhone: RECIPIENT_PHONE },
    );
    await tick();

    const kept = await keptFor(request);

    expect(kept).not.toBe('');
    for (const secret of [
      PHONE,
      PHONE.slice(1),
      RECIPIENT_PHONE,
      RECIPIENT_PHONE.slice(1),
      ADDRESS,
      'office@',
      REASON,
      SUSPENSION_REASON,
      'has approved an exception',
      'will not be delivered',
    ]) {
      expect(kept, secret).not.toContain(secret);
      expect(worker.logs.text(), secret).not.toContain(secret);
    }
  });

  // Break caught: an email handed to the text provider's sender as a text, or one dropped for want of a place to send it.
  it('emails the business address, under the title as its subject, where that is the only contact registered, and keeps no address', async () => {
    const { request, code } = await escalated({ phone: null, email: ADDRESS });

    const sent = (await tick()).filter((entry) => entry.text.includes(code));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      channel: 'EMAIL',
      destination: ADDRESS,
      text: wording('HELD_PARCEL_ESCALATED_VENDOR_EMAIL', code),
    });
    const title = templateOf('HELD_PARCEL_ESCALATED_VENDOR_EMAIL', 1)?.title ?? '';
    expect(title).not.toBe('');
    expect(sent[0]?.subject).toBe(title);
    // A hint is a number's (its country part and last digits): an address keeps none, and only the one-way digest a reserved place needs.
    expect(await noticesOf(request)).toEqual([
      notice('HELD_PARCEL_ESCALATED_VENDOR_EMAIL', 'VENDOR_CONTACT', 'EMAIL', 'SENT', ADDRESS, {
        hint: null,
      }),
    ]);
    expect(await keptFor(request)).not.toContain(ADDRESS);
    expect(worker.logs.text()).not.toContain(ADDRESS);
  });

  // Break caught: the approved texts kept from a real provider, or an email handed to a real text provider where no email service is set up. The words of the three notices were approved by the Product Owner
  // on 6 December 2026 (D-08-04), so a real provider is given the texts in exactly those words; the email waits for an email service (`CHANNEL_NOT_AVAILABLE`), which a deployment with real texts and no email
  // provider does not have.
  it('hands a real provider the approved texts, and holds back the email where no email service is set up', async () => {
    const texted = await escalated(
      { phone: PHONE, email: null },
      { state: 'OUT_FOR_DELIVERY', recipientPhone: RECIPIENT_PHONE },
    );
    const mailed = await escalated({ phone: null, email: ADDRESS });

    const sent = (await tick(true)).filter(
      (entry) => entry.text.includes(texted.code) || entry.text.includes(mailed.code),
    );

    expect(sent.map((entry) => [entry.destination, entry.text]).toSorted()).toEqual(
      [
        [PHONE, wording('HELD_PARCEL_ESCALATED_VENDOR_SMS', texted.code)],
        [RECIPIENT_PHONE, wording('HELD_PARCEL_ESCALATED_RECIPIENT', texted.code)],
      ].toSorted(),
    );
    expect(sent.map((entry) => entry.destination)).not.toContain(ADDRESS);
    expect(await noticesOf(texted.request)).toEqual([
      notice('HELD_PARCEL_ESCALATED_RECIPIENT', 'RECIPIENT', 'SMS', 'SENT', RECIPIENT_PHONE),
      notice('HELD_PARCEL_ESCALATED_VENDOR_SMS', 'VENDOR_CONTACT', 'SMS', 'SENT', PHONE),
    ]);
    expect(await noticesOf(mailed.request)).toEqual([
      notice('HELD_PARCEL_ESCALATED_VENDOR_EMAIL', 'VENDOR_CONTACT', 'EMAIL', 'SUPPRESSED', null, {
        reason: 'CHANNEL_NOT_AVAILABLE',
      }),
    ]);
  });

  // Break caught: an email counted against the text provider's day limits (they bound what that provider is paid for), or a text that escapes them.
  it('counts an email in none of the day’s text limits, and holds a text back when the day has no room', async () => {
    const texted = await escalated({ phone: PHONE, email: null });
    const mailed = await escalated({ phone: null, email: ADDRESS });
    const noRoom: NotificationSettings = {
      ...OPEN_SETTINGS,
      limits: () => Promise.resolve({ perNumberPerDay: 0, perDay: 0 }),
    };

    const sent = (await tick(false, noRoom)).filter(
      (entry) => entry.text.includes(texted.code) || entry.text.includes(mailed.code),
    );

    expect(sent.map((entry) => entry.channel)).toEqual(['EMAIL']);
    expect(await noticesOf(texted.request)).toMatchObject([
      { state: 'SUPPRESSED', suppression_reason: 'NUMBER_LIMIT' },
    ]);
    expect(await noticesOf(mailed.request)).toMatchObject([{ state: 'SENT' }]);
  });

  // Break caught: a notice sent to a number or an address that is not one, because the contact was changed after the escalation.
  it('holds back, with its reason, a notice whose vendor no longer has a contact it can go to', async () => {
    const texted = await escalated({ phone: PHONE, email: null });
    const mailed = await escalated({ phone: null, email: ADDRESS });
    await setContact(texted.vendor, '0200000000', null);
    await setContact(mailed.vendor, null, 'no-domain');

    const sent = (await tick()).filter(
      (entry) => entry.text.includes(texted.code) || entry.text.includes(mailed.code),
    );

    expect(sent).toEqual([]);
    expect(await noticesOf(texted.request)).toMatchObject([
      { state: 'SUPPRESSED', suppression_reason: 'NO_DESTINATION' },
    ]);
    expect(await noticesOf(mailed.request)).toMatchObject([
      { state: 'SUPPRESSED', suppression_reason: 'NO_DESTINATION' },
    ]);
  });

  // Break caught: a notice told to the number the vendor had when the item was escalated and not to the one it has now, or a recipient told of the vendor's.
  it('reads the contact at the send: a number the vendor corrected after the escalation is the number it is told', async () => {
    const { vendor, request, code } = await escalated({ phone: PHONE, email: null });
    const corrected = '+233200000099';
    await setContact(vendor, corrected, null);

    const sent = (await tick()).filter((entry) => entry.text.includes(code));

    expect(sent.map((entry) => entry.destination)).toEqual([corrected]);
    expect(await noticesOf(request)).toMatchObject([{ state: 'SENT' }]);
  });
});

describe('what the lane may read of an escalation notice (S8.23)', () => {
  beforeAll(() => {
    worker = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  });

  afterAll(async () => {
    await worker.close();
  });

  const lane = (
    envelope: { id: string; hubId: string; aggregateId: string } | undefined,
  ): SecurityContext => ({
    principalType: 'SYSTEM',
    principalId: NOTIFICATION_LANE_PRINCIPAL_ID,
    surface: 'SYSTEM',
    taskCapability: 'notification',
    correlationId: randomUUID(),
    ...(envelope === undefined ? {} : { outbox: envelope }),
  });
  const rowsOf = (context: SecurityContext, text: string): Promise<unknown[]> =>
    worker.service.transactionWithContext(
      context,
      async (tx) => (await tx.execute(sql.raw(text))).rows,
    );
  const refusedWith = async (work: () => Promise<unknown>): Promise<string | undefined> => {
    try {
      await work();
    } catch (error) {
      return (
        (error as { cause?: { code?: string }; code?: string }).cause?.code ??
        (error as { code?: string }).code
      );
    }
    return undefined;
  };
  const NOTICE = 'select destination, order_code from melarc.notification_escalation_notice()';
  const envelopeOf = async (hold: string, event: string): Promise<string> => {
    const [found] = await routes.rows<{ id: string }>(
      `select id from outbox where payload ->> 'hold' = $1 and event_type = $2`,
      [hold, event],
    );
    if (found === undefined) throw new Error(`The envelope of ${event} is not written`);
    return found.id;
  };

  // Break caught: a reader that answers for an envelope other than the one the lane is working on, or that answers the destination of another vendor, another order or another kind of notice.
  it('gives each of the three notices its own destination and the code of its order, for the one envelope the lane works on', async () => {
    const one = await escalated(
      { phone: PHONE, email: null },
      { state: 'OUT_FOR_DELIVERY', recipientPhone: RECIPIENT_PHONE },
    );
    const other = await escalated({ phone: '+233200000002', email: null });
    const mailed = await escalated({ phone: null, email: ADDRESS });

    const texting = await envelopeOf(one.item.id, 'vendor.held_parcel.escalated_sms');
    const recipient = await envelopeOf(one.item.id, 'vendor.held_parcel.escalated_recipient');
    const emailing = await envelopeOf(mailed.item.id, 'vendor.held_parcel.escalated_email');
    const othering = await envelopeOf(other.item.id, 'vendor.held_parcel.escalated_sms');

    expect(
      await rowsOf(lane({ id: texting, hubId: HUB_A, aggregateId: one.request }), NOTICE),
    ).toEqual([{ destination: PHONE, order_code: one.code }]);
    expect(
      await rowsOf(lane({ id: recipient, hubId: HUB_A, aggregateId: one.request }), NOTICE),
    ).toEqual([{ destination: RECIPIENT_PHONE, order_code: one.code }]);
    expect(
      await rowsOf(lane({ id: emailing, hubId: HUB_A, aggregateId: mailed.request }), NOTICE),
    ).toEqual([{ destination: ADDRESS, order_code: mailed.code }]);
    // Another vendor's envelope is answered with that vendor's own contact and no other.
    expect(
      await rowsOf(lane({ id: othering, hubId: HUB_A, aggregateId: other.request }), NOTICE),
    ).toEqual([{ destination: '+233200000002', order_code: other.code }]);
  });

  // Break caught: a reader open to a context that is not the notification lane, to a lane with no envelope, or to an envelope of another event.
  it('gives nothing for an envelope of another event, and refuses a lane with no envelope and a connection that is not the lane', async () => {
    const one = await escalated({ phone: PHONE, email: null });
    const confirmed = randomUUID();
    await routes.admin.query(
      `insert into outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type,
                           originating_principal_id, operation_id, correlation_id)
       values ($1, 'pickup.request.confirmed', 'PICKUP_REQUEST', $2, $3, $4, 'STAFF', $5, 'confirmPickupRequest', $6)`,
      [
        confirmed,
        one.request,
        HUB_A,
        one.vendor.row.organizationId,
        admin.identity.id,
        randomUUID(),
      ],
    );

    expect(
      await rowsOf(lane({ id: confirmed, hubId: HUB_A, aggregateId: one.request }), NOTICE),
    ).toEqual([]);
    expect(await refusedWith(() => rowsOf(lane(undefined), NOTICE))).toBe('42501');
    // A connection that holds no context of the lane (the administrator's) is refused too, and not answered with an empty list.
    expect(await refusedWith(() => routes.admin.query(NOTICE))).toBe('42501');
  });
});
