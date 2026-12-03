import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { seedHubConfiguration } from './support/seeded.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The held items of a hub and the decision on one (SLICE-008 Milestone D, S8.22: `AC-VSUSP-08`, `-09`; D-08-11, approved on 30 November 2026), and the termination that follows a suspension (S8.25: `AC-VSUSP-14`, `-15`),
 * against the real application and a real PostgreSQL. A hub's Senior Ops sees the items its hub **answers for** and no others, with the vendor's name, where the item is, its state, the grounds category and for how long, **and never
 * the suspension's reason or who suspended**; it continues a hold with a reason, with no expiry, **whether or not the parcel is still with a rider**; a return is refused and writes nothing; and a vendor is terminated only from
 * `SUSPENDED` with nothing still held, ending its access and not its debt.
 */
const HOLDS = '/api/v1/vendor-suspension-holds';
const ORGANISATIONS = '/api/v1/vendor-organizations';
const REASON = 'Six weeks unpaid, a reason that no hub reads';

let routes: VendorRoutes;
let seniorA: Actor;
let seniorB: Actor;
let ops: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  admin = await routes.platformAdmin();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Item {
  readonly id: string;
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

async function arrangeOrder(
  vendor: ArrangedVendor,
  state: string,
  hub: string = HUB_A,
): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id)
       values ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $6, false, 'DOORSTEP', '{}'::jsonb, $7, $6, $8)`,
      [
        id,
        `ORD-${id.slice(0, 6).toUpperCase()}`,
        randomUUID(),
        hub,
        state,
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return id;
}

const version = async (id: string): Promise<string> =>
  (await admin.client.get(`/api/v1/vendor-organizations/${id}`)).header('etag') ?? '';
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

/** A vendor suspended by a Senior Ops of the first hub, with an item at each hub and one with a rider; its items in the order they were arranged. */
async function suspendedVendor(): Promise<{
  vendor: ArrangedVendor;
  ready: string;
  rider: string;
  other: string;
}> {
  const vendor = await routes.vendor();
  const ready = await arrangeOrder(vendor, 'READY_FOR_DISPATCH');
  const rider = await arrangeOrder(vendor, 'OUT_FOR_DELIVERY');
  const other = await arrangeOrder(vendor, 'AWAITING_RECIPIENT_CONFIRMATION', HUB_B);
  const response = await post(
    admin,
    `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
    { grounds: 'NON_PAYMENT_OVERDUE', reason: REASON },
    await version(vendor.row.organizationId),
  );
  expect(response.status).toBe(200);
  return { vendor, ready, rider, other };
}

const itemsOf = async (actor: Actor, query = ''): Promise<Item[]> => {
  const response = await actor.client.get(`${HOLDS}${query}`);
  expect(response.status).toBe(200);
  return (response.json() as { items: Item[] }).items;
};
const itemFor = async (actor: Actor, order: string): Promise<Item> => {
  const found = (await itemsOf(actor, '?page_size=100')).find((item) => item.order_id === order);
  if (found === undefined) throw new Error('The item is not in the worklist');
  return found;
};
const decide = (
  actor: Actor,
  item: Item,
  body: unknown = { outcome: 'CONTINUE_HOLD', reason: 'Keep it while they settle' },
  versionHeader: string | null = item.version,
) => post(actor, `${HOLDS}/${item.id}/disposition`, body, versionHeader ?? undefined);

describe('the worklist of a hub (D-08-11)', () => {
  it('shows a hub the items it answers for, with the columns of the worklist and never the reason or the suspender', async () => {
    const { vendor, ready, rider, other } = await suspendedVendor();

    const mine = (await itemsOf(seniorA, '?page_size=100')).filter((item) =>
      [ready, rider, other].includes(item.order_id),
    );

    expect(mine.map((item) => item.order_id).sort()).toEqual([ready, rider].sort());
    const item = mine.find((entry) => entry.order_id === rider);
    expect(item).toMatchObject({
      vendor_name: vendor.row.legalName,
      responsible_hub_id: HUB_A,
      custody_location: 'With a rider',
      state: 'HELD',
      grounds: 'NON_PAYMENT_OVERDUE',
      decided_at: null,
      decision_reason: null,
    });
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'custody_location',
      'decided_at',
      'decision_reason',
      'grounds',
      'held_since',
      'id',
      'order_code',
      'order_id',
      'responsible_hub_id',
      'state',
      'vendor_name',
      'vendor_organization_id',
      'version',
    ]);
    // Neither the reason nor who suspended is read by this answer, whatever the page.
    const everything = JSON.stringify(await itemsOf(seniorA, '?page_size=100'));
    expect(everything).not.toContain(REASON);
    expect(everything).not.toContain(admin.identity.id);
    // Another hub sees its own item and none of these two; a Platform Admin sees all three.
    const theirs = (await itemsOf(seniorB, '?page_size=100')).map((entry) => entry.order_id);
    expect(theirs).toContain(other);
    expect(theirs).not.toContain(ready);
    expect(theirs).not.toContain(rider);
    const all = (await itemsOf(admin, '?page_size=100')).map((entry) => entry.order_id);
    for (const order of [ready, rider, other]) expect(all).toContain(order);
  });

  it('is for the holders of the key only, narrows by state, and pages', async () => {
    await suspendedVendor();
    expect(outcomeOf(await ops.client.get(HOLDS))).toEqual([403, 'PERMISSION_DENIED']);
    expect(await itemsOf(seniorA, '?state=RESUMED')).toEqual([]);
    expect((await seniorA.client.get(`${HOLDS}?state=NOPE`)).status).toBe(400);

    const first = await seniorA.client.get(`${HOLDS}?page_size=1`);
    const body = first.json() as { items: Item[]; next_page_token: string | null };
    expect(body.items).toHaveLength(1);
    expect(body.next_page_token).not.toBeNull();
    const next = await seniorA.client.get(
      `${HOLDS}?page_size=1&page_token=${body.next_page_token ?? ''}`,
    );
    const second = (next.json() as { items: Item[] }).items;
    expect(second).toHaveLength(1);
    expect(second[0]?.id).not.toBe(body.items[0]?.id);
  });

  it('answers one item with its version, tells another hub’s item as PERMISSION_DENIED and an item that does not exist as NOT_FOUND', async () => {
    const { ready, other } = await suspendedVendor();
    const mine = await itemFor(seniorA, ready);
    const read = await seniorA.client.get(`${HOLDS}/${mine.id}`);
    expect(outcomeOf(read)).toEqual([200, undefined]);
    expect(read.header('etag')).toBe(mine.version);
    expect(read.json()).toEqual(mine);

    const foreign = await itemFor(seniorB, other);
    expect(outcomeOf(await seniorA.client.get(`${HOLDS}/${foreign.id}`))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await seniorA.client.get(`${HOLDS}/${randomUUID()}`))).toEqual([
      404,
      'NOT_FOUND',
    ]);
  });
});

describe('continuing a hold (AC-VSUSP-08, -09)', () => {
  it('keeps the item held with a reason and no expiry, and says where it physically is in the event', async () => {
    const { ready } = await suspendedVendor();
    const item = await itemFor(seniorA, ready);

    const response = await decide(seniorA, item);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const decided = response.json() as Item;
    expect(decided).toMatchObject({
      id: item.id,
      state: 'HELD',
      decision_reason: 'Keep it while they settle',
    });
    expect(decided.decided_at).not.toBeNull();
    expect(decided.version).not.toBe(item.version);
    expect(response.header('etag')).toBe(decided.version);
    const [event] = await routes.rows<{
      enhanced: boolean;
      note: string | null;
      detail: Record<string, unknown>;
    }>(
      `select enhanced, note, detail from audit_event where event_code = 'vendor.held_parcel.decided' and object_id = $1`,
      [item.id],
    );
    expect(event).toMatchObject({
      enhanced: true,
      note: 'Keep it while they settle',
      detail: { outcome: 'CONTINUE_HOLD', custody_location: null, expires: false },
    });
    expect(JSON.stringify(response.json())).not.toContain(REASON);
  });

  it('is decided by the hub that answers for the item even while the parcel is with a rider, and refused to another hub', async () => {
    const { rider } = await suspendedVendor();
    const item = await itemFor(seniorA, rider);
    expect(item.custody_location).toBe('With a rider');

    const otherHub = await decide(seniorB, item);

    expect(outcomeOf(otherHub)).toEqual([403, 'PERMISSION_DENIED']);
    expect((await itemFor(seniorA, rider)).state).toBe('HELD');
    expect((await itemFor(seniorA, rider)).decided_at).toBeNull();
    expect(outcomeOf(await decide(seniorA, item))).toEqual([200, undefined]);
  });

  it('needs a reason and the version read, and refuses a held item decided on a stale one', async () => {
    const { ready } = await suspendedVendor();
    const item = await itemFor(seniorA, ready);
    for (const reason of ['', '   ']) {
      expect(outcomeOf(await decide(seniorA, item, { outcome: 'CONTINUE_HOLD', reason }))[1]).toBe(
        'REASON_REQUIRED',
      );
    }
    expect(
      (await decide(seniorA, item, { outcome: 'CONTINUE_HOLD', reason: 'x' }, null)).status,
    ).toBe(400);
    expect(outcomeOf(await decide(seniorA, item, undefined, '"x"'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await decide(ops, item))).toEqual([403, 'PERMISSION_DENIED']);
    expect((await itemFor(seniorA, ready)).decided_at).toBeNull();

    expect((await decide(seniorA, item)).status).toBe(200);
    // The first version is stale once the item has moved.
    expect(outcomeOf(await decide(seniorA, item))).toEqual([409, 'STATE_CONFLICT']);
  });

  it('refuses a return to the vendor, names the rule and writes nothing (D-08-02)', async () => {
    const { ready } = await suspendedVendor();
    const item = await itemFor(seniorA, ready);

    const response = await decide(seniorA, item, {
      outcome: 'RETURN_TO_VENDOR',
      reason: 'Send it back',
    });

    expect(outcomeOf(response)).toEqual([409, 'STATE_CONFLICT']);
    expect(response.json()).toMatchObject({ details: { rule: 'return_not_available' } });
    expect(await itemFor(seniorA, ready)).toEqual(item);
    expect(
      await routes.rows(
        `select 1 from audit_event where event_code = 'vendor.held_parcel.decided' and object_id = $1`,
        [item.id],
      ),
    ).toEqual([]);
    // A return is the return record's, which no operation of this slice commits.
    expect(
      (
        await routes.rows<{ n: string }>(
          `select count(*) as n from "order" where fulfilment_state = 'RETURN_TO_VENDOR_IN_PROGRESS'`,
        )
      )[0]?.n,
    ).toBe('0');
  });
});

describe('terminating a vendor (AC-VSUSP-14, -15)', () => {
  const terminate = async (
    actor: Actor,
    vendor: ArrangedVendor,
    body: unknown = { reason: 'The relationship has ended' },
  ) =>
    post(
      actor,
      `${ORGANISATIONS}/${vendor.row.organizationId}/termination`,
      body,
      await version(vendor.row.organizationId),
    );
  const suspend = async (vendor: ArrangedVendor) =>
    post(
      admin,
      `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
      { grounds: 'SAFETY_OR_LEGAL_VIOLATION', reason: 'A banned item' },
      await version(vendor.row.organizationId),
    );

  it('refuses an active vendor and a suspended one with an item still held, and changes nothing', async () => {
    const active = await routes.vendor();
    expect(outcomeOf(await terminate(admin, active))).toEqual([409, 'STATE_CONFLICT']);

    const { vendor } = await suspendedVendor();
    expect(outcomeOf(await terminate(admin, vendor))).toEqual([409, 'STATE_CONFLICT']);
    const [status] = await routes.rows<{ operational_status: string }>(
      `select operational_status from vendor_organization where id = $1`,
      [vendor.row.organizationId],
    );
    expect(status?.operational_status).toBe('SUSPENDED');
  });

  it('is a Platform Admin’s alone, needs a reason, and ends the relationship and the access, not the debt', async () => {
    const vendor = await routes.vendor();
    expect((await suspend(vendor)).status).toBe(200);
    const orders = await routes.rows(`select * from "order" where vendor_organization_id = $1`, [
      vendor.row.organizationId,
    ]);

    expect(outcomeOf(await terminate(seniorA, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await terminate(admin, vendor, { reason: '  ' }))[1]).toBe('REASON_REQUIRED');
    const response = await terminate(admin, vendor);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({ operational_status: 'TERMINATED' });
    const [account] = await routes.rows<{ status: string }>(
      `select status from vendor_account where id = $1`,
      [vendor.row.accountId],
    );
    expect(account?.status).toBe('SUSPENDED');
    // The browsers the vendor held are revoked; nothing of an order, a price or a balance is read or written.
    const devices = await routes.rows<{ status: string }>(
      `select status from registered_device where principal_id = $1`,
      [vendor.row.accountId],
    );
    expect(devices.length).toBeGreaterThan(0);
    for (const device of devices) expect(device.status).toBe('REVOKED');
    expect(
      await routes.rows(`select * from "order" where vendor_organization_id = $1`, [
        vendor.row.organizationId,
      ]),
    ).toEqual(orders);
    const [event] = await routes.rows<{
      enhanced: boolean;
      note: string | null;
      detail: Record<string, unknown>;
    }>(
      `select enhanced, note, detail from audit_event where event_code = 'vendor.organization.terminated' and vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect(event).toMatchObject({
      enhanced: true,
      note: 'The relationship has ended',
      detail: { holds_held: 0, obligations_untouched: true },
    });
    expect((event?.detail.revoked_devices as number) > 0).toBe(true);
    // The end is for good: no lift, no second termination, no sign-in.
    expect(
      outcomeOf(
        await post(
          admin,
          `${ORGANISATIONS}/${vendor.row.organizationId}/suspension/lift`,
          { reason: 'Back' },
          await version(vendor.row.organizationId),
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(outcomeOf(await terminate(admin, vendor))).toEqual([409, 'STATE_CONFLICT']);
  });
});
