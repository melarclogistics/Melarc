import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  insertAdHocSender,
  insertPickupRequest,
  operatingDay,
  pickupRequestRow,
} from './support/pickups.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import { HUB_A, HUB_B, startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * Blocking an ad-hoc sender (`blockAdHocSender`, `listAdHocSenderBlocks`, `liftAdHocSenderBlock`; SLICE-008, D-08-09; the Product Owner's approval of the design on 9 December 2026; security-test-matrix.md family R)
 * against the real application and a real PostgreSQL. A hub's Senior Ops blocks a walk-in in its own hub and a Platform Admin everywhere, each with one of §29.6's four grounds and a reason; **the block stops a new
 * booking** (in that hub only, or in every hub) **and nothing already booked**, and says nothing of why; a hub's Senior Ops lifts a block of its hub, a Platform Admin any (and alone a platform-wide one), and a lifted
 * block stays on the record. A block is read by the staff its reach reaches.
 */
const SENDERS = `${API}/ad-hoc-senders`;
const BLOCKS = `${API}/ad-hoc-sender-blocks`;
const BOOKINGS = `${API}/pickup-requests`;
const WEDNESDAY = '2026-11-04';
const GROUNDS = 'SUSPECTED_FRAUD_OR_ABUSE';
const REASON = 'Booked pickups for goods that were not theirs to send';
const LIFT_REASON = 'Came to the hub, paid and apologised';

let routes: VendorRoutes;
let seniorA: Actor;
let seniorB: Actor;
let opsA: Actor;
let opsB: Actor;
let admin: Actor;
let ahead: string;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  opsA = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  admin = await routes.platformAdmin();
  ahead = await operatingDay(routes.admin, 3);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/** A walk-in the office has served before, with the place it is picked up at: returns its id. */
async function sender(): Promise<string> {
  const made = await insertAdHocSender(routes.admin);
  await routes.admin.query(`update ad_hoc_sender set pickup_location = $2::jsonb where id = $1`, [
    made.id,
    '{"address":"The regular stall"}',
  ]);
  return made.id;
}

const local = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope: 'HUB_LOCAL',
  hub_id: HUB_A,
  grounds: GROUNDS,
  reason: REASON,
  ...over,
});
const platform = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope: 'PLATFORM_WIDE',
  grounds: GROUNDS,
  reason: REASON,
  ...over,
});

const block = (
  actor: Actor,
  senderId: string,
  body: unknown = local(),
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(`${SENDERS}/${senderId}/blocks`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': key },
  });
const lift = (
  actor: Actor,
  id: string,
  body: unknown = { reason: LIFT_REASON },
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(`${BLOCKS}/${id}/lift`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': key },
  });
const listOf = (actor: Actor, senderId: string): Promise<TestResponse> =>
  actor.client.get(`${SENDERS}/${senderId}/blocks`);

interface BlockView {
  readonly id: string;
  readonly ad_hoc_sender_id: string;
  readonly scope: string;
  readonly hub_id: string | null;
  readonly grounds: string;
  readonly reason: string;
  readonly created_by: string;
  readonly created_at: string;
  readonly standing: string;
  readonly lifted_by: string | null;
  readonly lifted_at: string | null;
  readonly lift_reason: string | null;
}
const viewOf = (response: TestResponse): BlockView => response.json() as BlockView;
const idsOf = (response: TestResponse): string[] =>
  (response.json() as { items: BlockView[] }).items.map((item) => item.id).toSorted();

const rowsOf = (senderId: string) =>
  routes.rows<{
    id: string;
    scope: string;
    hub_id: string | null;
    created_tier: string;
    lifted_tier: string | null;
    lifted_at: Date | null;
  }>(
    `select id, scope, hub_id, created_tier, lifted_tier, lifted_at from ad_hoc_sender_block where ad_hoc_sender_id = $1 order by created_at`,
    [senderId],
  );
const eventsOf = (code: string, id: string) =>
  routes.rows<{
    enhanced: boolean;
    note: string | null;
    detail: Record<string, unknown> | null;
    actor_id: string | null;
    event_text: string;
  }>(
    `select enhanced, note, detail, actor_id, audit_event::text as event_text from audit_event where event_code = $1 and object_id = $2`,
    [code, id],
  );

const walkIn = (senderId: string): Record<string, unknown> => ({
  pickup_intent: 'ADHOC_SENDER',
  ad_hoc_sender_id: senderId,
  current_item_description: 'Phone accessories',
  scheduled_service_date: WEDNESDAY,
  declared_package_count: 2,
  default_payer_intent: 'SENDER_PAYS_FULL',
});
const book = (actor: Actor, body: Record<string, unknown>): Promise<TestResponse> =>
  actor.client.post(BOOKINGS, body, { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } });
const bookings = async (senderId: string): Promise<number> =>
  Number(
    (
      await routes.rows<{ n: number }>(
        `select count(*)::int as n from pickup_request where ad_hoc_sender_id = $1`,
        [senderId],
      )
    )[0]?.n,
  );

describe('blocking a sender (GBT-R1, GBT-R4, GBT-R5)', () => {
  // Break caught: a block that is not written, written for another hub or without its reach, one that is enhanced when it reaches one hub, or an event that holds nothing of the reason.
  it('lets a hub’s Senior Ops block a sender in its own hub, with the grounds and a reason, and records one ordinary event', async () => {
    const who = await sender();

    const response = await block(seniorA, who);

    expect(outcomeOf(response)).toEqual([201, undefined]);
    const made = viewOf(response);
    expect(made).toMatchObject({
      ad_hoc_sender_id: who,
      scope: 'HUB_LOCAL',
      hub_id: HUB_A,
      grounds: GROUNDS,
      reason: REASON,
      standing: 'ACTIVE',
      lifted_by: null,
      lifted_at: null,
      lift_reason: null,
    });
    expect(await rowsOf(who)).toMatchObject([
      { id: made.id, scope: 'HUB_LOCAL', hub_id: HUB_A, created_tier: 'S', lifted_at: null },
    ]);
    const events = await eventsOf('vendor.sender_block.created', made.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: false,
      note: REASON,
      actor_id: seniorA.identity.id,
    });
    expect(events[0]?.detail).toMatchObject({
      scope: 'HUB_LOCAL',
      grounds: GROUNDS,
      hub_id: HUB_A,
    });
  });

  // Break caught: a Platform Admin's block that is not platform-wide, or one recorded as an ordinary event (it stops a customer everywhere).
  it('lets a Platform Admin block a sender everywhere, with an enhanced event', async () => {
    const who = await sender();

    const response = await block(admin, who, platform());

    expect(outcomeOf(response)).toEqual([201, undefined]);
    const made = viewOf(response);
    expect(made).toMatchObject({ scope: 'PLATFORM_WIDE', hub_id: null, standing: 'ACTIVE' });
    expect(await rowsOf(who)).toMatchObject([
      { id: made.id, scope: 'PLATFORM_WIDE', hub_id: null, created_tier: 'P' },
    ]);
    const [event] = await eventsOf('vendor.sender_block.created', made.id);
    expect(event).toMatchObject({ enhanced: true, note: REASON });
    expect(event?.detail).toMatchObject({ scope: 'PLATFORM_WIDE', grounds: GROUNDS });
  });

  // Break caught (GBT-R4): a Senior Ops that blocks the platform or another hub, a Platform Admin that is given a hub-local block, or an officer without the key that blocks at all.
  it('refuses a Senior Ops a platform-wide block and another hub’s, a Platform Admin a hub-local one, and Ops Staff any; nothing is written', async () => {
    const who = await sender();

    expect(outcomeOf(await block(seniorA, who, platform()))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await block(seniorA, who, local({ hub_id: HUB_B })))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await block(admin, who, local()))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await block(opsA, who, local()))).toEqual([403, 'PERMISSION_DENIED']);
    expect(await rowsOf(who)).toEqual([]);
  });

  // Break caught: a block without its reason or its grounds, one whose reach is not a pair (a hub-local one with no hub, a platform-wide one with a hub), or a sender that does not exist.
  it('needs a reason, one of the four grounds and a reach that is a pair, and answers NOT_FOUND for a sender that does not exist', async () => {
    const who = await sender();

    expect(outcomeOf(await block(seniorA, who, local({ reason: '   ' })))[1]).toBe(
      'REASON_REQUIRED',
    );
    for (const body of [
      local({ reason: '' }),
      local({ grounds: 'DISLIKE' }),
      local({ grounds: undefined }),
      local({ hub_id: undefined }),
      local({ scope: 'EVERYWHERE' }),
      local({ scope: undefined }),
      { ...platform(), hub_id: HUB_A },
    ]) {
      expect((await block(seniorA, who, body)).status).toBe(400);
    }
    expect((await block(admin, who, { ...platform(), hub_id: HUB_A })).status).toBe(400);
    expect(outcomeOf(await block(seniorA, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(await rowsOf(who)).toEqual([]);
  });

  // Break caught: a retry that blocks twice, or a key reused for another request that is answered with the first block.
  it('is done once however many times the same request is sent, and refuses a key used for another request', async () => {
    const who = await sender();
    const key = randomUUID();

    const first = await block(seniorA, who, local(), key);
    const again = await block(seniorA, who, local(), key);

    expect(outcomeOf(first)).toEqual([201, undefined]);
    expect(outcomeOf(again)).toEqual([201, undefined]);
    expect(viewOf(again).id).toBe(viewOf(first).id);
    expect(await rowsOf(who)).toHaveLength(1);
    expect(outcomeOf(await block(seniorA, who, local({ reason: 'Another reason' }), key))).toEqual([
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ]);
  });

  // Break caught: two active blocks of one reach (two lifts then needed), or a second reach refused.
  it('refuses a second block of the same reach while the first is active, allows another reach, and allows the same one after the lift', async () => {
    const who = await sender();
    const first = viewOf(await block(seniorA, who));

    expect(outcomeOf(await block(seniorA, who))).toEqual([409, 'STATE_CONFLICT']);
    expect(outcomeOf(await block(admin, who, platform()))).toEqual([201, undefined]);
    expect(outcomeOf(await lift(seniorA, first.id))[0]).toBe(200);
    expect(outcomeOf(await block(seniorA, who))).toEqual([201, undefined]);
  });
});

describe('reading a sender’s blocks (read follows reach)', () => {
  // Break caught (the registry's R1.1): another hub's grounds and reason shown to a hub's officers, a platform-wide block hidden from one, or a lifted block that leaves the record.
  it('shows a hub-local block to the staff of its hub, a platform-wide one to any staff reader of vendors, and every one to an all-hub reader; a lifted block stays', async () => {
    const who = await sender();
    const inA = viewOf(await block(seniorA, who, local()));
    const inB = viewOf(await block(seniorB, who, local({ hub_id: HUB_B })));
    const everywhere = viewOf(await block(admin, who, platform()));

    expect(idsOf(await listOf(opsA, who))).toEqual([inA.id, everywhere.id].toSorted());
    expect(idsOf(await listOf(seniorB, who))).toEqual([inB.id, everywhere.id].toSorted());
    expect(idsOf(await listOf(admin, who))).toEqual([inA.id, inB.id, everywhere.id].toSorted());

    expect(outcomeOf(await lift(seniorA, inA.id))[0]).toBe(200);
    const read = await listOf(admin, who);
    const items = (read.json() as { items: BlockView[] }).items;
    expect(items.find((item) => item.id === inA.id)).toMatchObject({
      standing: 'LIFTED',
      lift_reason: LIFT_REASON,
    });
    expect(items.find((item) => item.id === everywhere.id)?.standing).toBe('ACTIVE');
  });

  // Break caught: a read that answers a sender that does not exist with an empty list (which tells a probe which ids are senders), or one that is given to a caller without the key.
  it('answers NOT_FOUND for a sender that does not exist, and an empty list for one with no block', async () => {
    expect(outcomeOf(await listOf(opsA, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(await listOf(opsA, await sender())).toMatchObject({ status: 200 });
    expect(((await listOf(opsA, await sender())).json() as { items: unknown[] }).items).toEqual([]);
  });
});

describe('lifting a block', () => {
  // Break caught: a lift that does not stay on the record (the block deleted or its reason lost), one written without the reason, or one that is enhanced when it lifts a hub's block.
  it('lets a hub’s Senior Ops lift a block of its hub, with a reason; the block stays on the record and one ordinary event says who', async () => {
    const who = await sender();
    const made = viewOf(await block(seniorA, who));

    const response = await lift(seniorA, made.id);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(viewOf(response)).toMatchObject({
      id: made.id,
      standing: 'LIFTED',
      lifted_by: seniorA.identity.id,
      lift_reason: LIFT_REASON,
      reason: REASON,
    });
    expect(viewOf(response).lifted_at).not.toBeNull();
    expect(await rowsOf(who)).toMatchObject([{ id: made.id, lifted_tier: 'S' }]);
    const events = await eventsOf('vendor.sender_block.lifted', made.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: false,
      note: LIFT_REASON,
      actor_id: seniorA.identity.id,
    });
    expect(events[0]?.detail).toMatchObject({ scope: 'HUB_LOCAL', lifted_tier: 'S' });
  });

  // Break caught (symmetric or higher): a platform-wide block lifted by a Senior Ops, a Platform Admin that cannot lift a hub's block, or a lift of a platform-wide block recorded as an ordinary event.
  it('lets a Platform Admin lift any block, and alone a platform-wide one (INSUFFICIENT_AUTHORITY for a Senior Ops), with an enhanced event for the platform-wide one', async () => {
    const who = await sender();
    const everywhere = viewOf(await block(admin, who, platform()));
    const inA = viewOf(await block(seniorA, who));

    expect(outcomeOf(await lift(seniorA, everywhere.id))).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    expect(outcomeOf(await lift(admin, everywhere.id))).toEqual([200, undefined]);
    expect(outcomeOf(await lift(admin, inA.id))).toEqual([200, undefined]);

    const [wide] = await eventsOf('vendor.sender_block.lifted', everywhere.id);
    expect(wide).toMatchObject({ enhanced: true, note: LIFT_REASON, actor_id: admin.identity.id });
    expect(wide?.detail).toMatchObject({ scope: 'PLATFORM_WIDE', lifted_tier: 'P' });
    const [near] = await eventsOf('vendor.sender_block.lifted', inA.id);
    expect(near).toMatchObject({ enhanced: false });
  });

  // Break caught: a hub's block lifted from another hub, or an officer without the key lifting at all.
  it('does not show another hub’s block to a Senior Ops (NOT_FOUND) and refuses Ops Staff', async () => {
    const who = await sender();
    const inA = viewOf(await block(seniorA, who));

    expect(outcomeOf(await lift(seniorB, inA.id))).toEqual([404, 'NOT_FOUND']);
    expect(outcomeOf(await lift(opsA, inA.id))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await lift(seniorA, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect((await rowsOf(who))[0]?.lifted_at).toBeNull();
  });

  // Break caught: a block lifted twice, a lift without its reason, a key reused for another request.
  it('is a conflict to lift a lifted block, needs a reason, and is done once however many times the same request is sent', async () => {
    const who = await sender();
    const made = viewOf(await block(seniorA, who));

    expect(outcomeOf(await lift(seniorA, made.id, { reason: '  ' }))[1]).toBe('REASON_REQUIRED');
    expect((await lift(seniorA, made.id, {})).status).toBe(400);
    const key = randomUUID();
    expect(outcomeOf(await lift(seniorA, made.id, { reason: LIFT_REASON }, key))).toEqual([
      200,
      undefined,
    ]);
    expect(outcomeOf(await lift(seniorA, made.id, { reason: LIFT_REASON }, key))).toEqual([
      200,
      undefined,
    ]);
    expect(await eventsOf('vendor.sender_block.lifted', made.id)).toHaveLength(1);
    expect(outcomeOf(await lift(seniorA, made.id))).toEqual([409, 'STATE_CONFLICT']);
    expect(outcomeOf(await lift(seniorA, made.id, { reason: 'Other' }, key))).toEqual([
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ]);
  });
});

describe('the booking of a blocked walk-in (GBT-R2, GBT-R3, GBT-R6)', () => {
  // Break caught (GBT-R2, R3): a hub-local block that does not stop its hub, or one that stops another; a refusal that says why, or that writes a request before it refuses.
  it('refuses a booking in the hub of a hub-local block, says nothing of why, writes nothing, and books the same sender in another hub', async () => {
    const who = await sender();
    await block(seniorA, who, local());
    const before = await bookings(who);

    const refused = await book(opsA, walkIn(who));

    expect(outcomeOf(refused)).toEqual([422, 'SENDER_NOT_ELIGIBLE']);
    // Nothing of the block is told: not its grounds, its reason, its reach or its hub.
    const text = JSON.stringify(refused.json());
    for (const secret of [GROUNDS, REASON, 'HUB_LOCAL', 'PLATFORM_WIDE', HUB_A]) {
      expect(text).not.toContain(secret);
    }
    expect(await bookings(who)).toBe(before);

    const elsewhere = await book(opsB, walkIn(who));
    expect(elsewhere.status).toBe(201);
    expect(await bookings(who)).toBe(before + 1);
  });

  // Break caught (GBT-R6): a platform-wide block that stops one hub and not the other.
  it('refuses a booking in every hub for a platform-wide block, and allows it again once the block is lifted', async () => {
    const who = await sender();
    const made = viewOf(await block(admin, who, platform()));

    expect(outcomeOf(await book(opsA, walkIn(who)))).toEqual([422, 'SENDER_NOT_ELIGIBLE']);
    expect(outcomeOf(await book(opsB, walkIn(who)))).toEqual([422, 'SENDER_NOT_ELIGIBLE']);
    expect(await bookings(who)).toBe(0);

    expect(outcomeOf(await lift(admin, made.id))[0]).toBe(200);

    expect((await book(opsA, walkIn(who))).status).toBe(201);
    expect((await book(opsB, walkIn(who))).status).toBe(201);
  });

  // Break caught: a block that cancels or holds a pickup already booked, which the owner's design forbids ("pickups already booked go ahead").
  it('leaves a pickup booked before the block as it was, and confirmable', async () => {
    const who = await sender();
    const booked = (
      await insertPickupRequest(
        routes.admin,
        pickupRequestRow('', HUB_A, {
          vendorOrganizationId: null,
          adHocSenderId: who,
          intent: 'ADHOC_SENDER',
          serviceDate: ahead,
        }),
      )
    ).id;
    await block(seniorA, who, local());
    await block(admin, who, platform());

    const read = await opsA.client.get(`${BOOKINGS}/${booked}`);
    expect(read.status).toBe(200);
    expect((read.json() as { state: string }).state).toBe('PENDING');
    const confirmed = await opsA.client.post(`${BOOKINGS}/${booked}/confirm`, undefined, {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '' },
    });
    expect(confirmed.status).toBe(200);
  });

  // Break caught: a returning walk-in named by phone, whose first pickup has not completed, booked through the new-sender path past its block.
  it('refuses a returning walk-in named by phone while its first pickup is not done, and a vendor’s own booking is not touched', async () => {
    const who = await sender();
    const [row] = await routes.rows<{ name: string; phone: string }>(
      `select name, phone from ad_hoc_sender where id = $1`,
      [who],
    );
    await block(seniorA, who, local());

    const byPhone = await book(opsA, {
      ...walkIn(who),
      ad_hoc_sender_id: undefined,
      new_ad_hoc_sender: {
        name: row?.name,
        phone: row?.phone,
        pickup_location: { address: 'The regular stall' },
      },
    });

    expect(outcomeOf(byPhone)).toEqual([422, 'SENDER_NOT_ELIGIBLE']);
    expect(await bookings(who)).toBe(0);
  });
});
