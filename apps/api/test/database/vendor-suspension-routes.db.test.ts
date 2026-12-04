import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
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
 * The suspension of a vendor and its lift (SLICE-008 Milestone D, S8.21 and S8.24: `AC-VSUSP-01` to `-07`, `-11` to `-13`) against the real application and a real PostgreSQL. A hub's Senior Ops or a Platform Admin suspends
 * an `ACTIVE` vendor on its version, with one of the four grounds and a reason; its sessions end, its account is `SUSPENDED`, **one item is held for each non-terminal order and none for a terminal one** (D-08-01: only
 * orders get a hold), and nothing else of money or goods moves. The lift is symmetric or higher, resumes every held item in one act and leaves the allowance as it was.
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';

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

/** The version of an organisation as an officer reads it: the `ETag` of `getVendorOrganization`. */
const versionOf = async (actor: Actor, id: string): Promise<string> => {
  const read = await actor.client.get(`${ORGANISATIONS}/${id}`);
  expect(read.status).toBe(200);
  return read.header('etag') ?? '';
};
const post = (
  actor: Actor,
  id: string,
  path: 'suspension' | 'suspension/lift',
  body: unknown,
  version: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(`${ORGANISATIONS}/${id}/${path}`, body, {
    origin: OPS,
    ...(version === undefined ? {} : { headers: { 'If-Match': version } }),
  });
const suspend = async (
  actor: Actor,
  vendor: ArrangedVendor,
  body: unknown = { grounds: 'NON_PAYMENT_OVERDUE', reason: 'Six weeks unpaid' },
): Promise<TestResponse> =>
  post(
    actor,
    vendor.row.organizationId,
    'suspension',
    body,
    await versionOf(admin, vendor.row.organizationId),
  );
const lift = async (
  actor: Actor,
  vendor: ArrangedVendor,
  body: unknown = { reason: 'They paid' },
): Promise<TestResponse> =>
  post(
    actor,
    vendor.row.organizationId,
    'suspension/lift',
    body,
    await versionOf(admin, vendor.row.organizationId),
  );

const statusOf = async (vendor: ArrangedVendor) => ({
  organisation: (
    await routes.rows<{ operational_status: string }>(
      `select operational_status from vendor_organization where id = $1`,
      [vendor.row.organizationId],
    )
  )[0]?.operational_status,
  account: (
    await routes.rows<{ status: string }>(`select status from vendor_account where id = $1`, [
      vendor.row.accountId,
    ])
  )[0]?.status,
});

/**
 * An order as the receiving flow leaves it, arranged past the flow's guards for the one statement (the replica role switches the triggers and the keys of the administrator's own session off, and is put back): the
 * suspension reads an order's state, its hub and its vendor and nothing of how it was made.
 */
async function arrangeOrder(
  vendor: ArrangedVendor,
  state: string,
  over: { readonly hub?: string; readonly commercial?: string | null; readonly mode?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, commercial_state, commercial_mode, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id, locked_price_minor, locked_at, payer_allocation)
       values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $8, false, case when $7::text is null then 'DOORSTEP' else 'THIRD_PARTY_HANDOFF' end, '{}'::jsonb, $9, $8, $10,
          case when $6::text is null then null else 3500 end, case when $6::text is null then null else clock_timestamp() end,
          case when $6::text is null then null else '{"payer_intent":"SENDER_PAYS_FULL","sender_minor":3500,"recipient_minor":0}'::jsonb end)`,
      [
        id,
        `ORD-${id.slice(0, 6).toUpperCase()}`,
        randomUUID(),
        over.hub ?? HUB_A,
        state,
        over.commercial ?? null,
        over.mode ?? null,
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

const holdsOf = (vendor: ArrangedVendor) =>
  routes.rows<{
    order_id: string;
    state: string;
    custody_location: string | null;
    responsible_hub_id: string;
    grounds: string;
  }>(
    `select order_id, state, custody_location, responsible_hub_id, grounds from vendor_suspension_hold where vendor_organization_id = $1 order by order_id`,
    [vendor.row.organizationId],
  );

const eventsOf = (code: string, vendor: ArrangedVendor) =>
  routes.rows<{
    enhanced: boolean;
    note: string | null;
    detail: Record<string, unknown> | null;
    related_ids: Record<string, unknown> | null;
  }>(
    `select enhanced, note, detail, related_ids from audit_event where event_code = $1 and vendor_organization_id = $2`,
    [code, vendor.row.organizationId],
  );

describe('suspending a vendor (AC-VSUSP-01, -02, -03, -06, -07)', () => {
  it('lets a hub’s Senior Ops suspend with one of the four grounds and a reason, and records who, at which tier and why', async () => {
    const vendor = await routes.vendor();

    const response = await suspend(seniorA, vendor);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      id: vendor.row.organizationId,
      operational_status: 'SUSPENDED',
    });
    expect(await statusOf(vendor)).toEqual({ organisation: 'SUSPENDED', account: 'SUSPENDED' });
    const records = await routes.rows<{
      suspended_tier: string;
      grounds: string;
      reason: string;
      suspended_by: string;
      lifted_at: string | null;
    }>(
      `select suspended_tier, grounds, reason, suspended_by, lifted_at from vendor_suspension where vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect(records).toEqual([
      {
        suspended_tier: 'S',
        grounds: 'NON_PAYMENT_OVERDUE',
        reason: 'Six weeks unpaid',
        suspended_by: seniorA.identity.id,
        lifted_at: null,
      },
    ]);
    const [event] = await eventsOf('vendor.suspension.created', vendor);
    expect(event).toMatchObject({
      enhanced: true,
      note: 'Six weeks unpaid',
      detail: { grounds: 'NON_PAYMENT_OVERDUE', suspended_tier: 'S', items_held: 0 },
    });
  });

  it('lets a Platform Admin suspend at any hub, as tier P', async () => {
    const vendor = await routes.vendor();

    const response = await suspend(admin, vendor, {
      grounds: 'SUSPECTED_FRAUD_OR_ABUSE',
      reason: 'A forged waybill',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const [record] = await routes.rows<{ suspended_tier: string }>(
      `select suspended_tier from vendor_suspension where vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect(record?.suspended_tier).toBe('P');
  });

  it('refuses a ground outside the four and a missing reason, and changes nothing', async () => {
    const vendor = await routes.vendor();
    const version = await versionOf(admin, vendor.row.organizationId);

    expect(
      outcomeOf(
        await post(
          seniorA,
          vendor.row.organizationId,
          'suspension',
          { grounds: 'BAD_MOOD', reason: 'x' },
          version,
        ),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);
    for (const reason of ['', '   ']) {
      expect(
        outcomeOf(
          await post(
            seniorA,
            vendor.row.organizationId,
            'suspension',
            { grounds: 'NON_PAYMENT_OVERDUE', reason },
            version,
          ),
        )[1],
      ).toBe('REASON_REQUIRED');
    }
    expect(await statusOf(vendor)).toEqual({ organisation: 'ACTIVE', account: 'ACTIVE' });
    expect(
      await routes.rows(`select 1 from vendor_suspension where vendor_organization_id = $1`, [
        vendor.row.organizationId,
      ]),
    ).toEqual([]);
  });

  it('ends every live session of the vendor and refuses its next sign-in', async () => {
    const vendor = await routes.vendor();
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    expect((await browser.get('/api/v1/auth/session')).status).toBe(200);

    expect((await suspend(seniorA, vendor)).status).toBe(200);

    const sessions = await routes.rows<{
      terminated_at: string | null;
      termination_reason: string | null;
    }>(
      `select terminated_at, termination_reason from session where principal_type = 'VENDOR' and principal_id = $1`,
      [vendor.row.accountId],
    );
    expect(sessions.length).toBeGreaterThan(0);
    for (const row of sessions) expect(row.termination_reason).toBe('SUSPENDED');
    expect((await browser.get('/api/v1/auth/session')).status).toBe(401);
    const again = await routes.signIn(
      routes.browser(vendor.device.credential.token),
      vendor.row.accountIdentifier,
      vendor.secret,
    );
    expect([again.status, (again.json() as { code?: string }).code]).toEqual([
      422,
      'INVALID_CREDENTIALS',
    ]);
  });

  it('refuses a Senior Ops of another hub, and an organisation that does not exist', async () => {
    const vendor = await routes.vendor();

    expect(outcomeOf(await suspend(seniorB, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(await statusOf(vendor)).toEqual({ organisation: 'ACTIVE', account: 'ACTIVE' });
    expect(
      outcomeOf(
        await post(
          admin,
          randomUUID(),
          'suspension',
          { grounds: 'NON_PAYMENT_OVERDUE', reason: 'x' },
          '"x"',
        ),
      ),
    ).toEqual([404, 'NOT_FOUND']);
  });

  it('refuses an officer without the key, a stale version and a vendor that is not active, and needs the version', async () => {
    const vendor = await routes.vendor();
    expect(outcomeOf(await suspend(ops, vendor))).toEqual([403, 'PERMISSION_DENIED']);

    const stale = await versionOf(admin, vendor.row.organizationId);
    expect((await suspend(seniorA, vendor)).status).toBe(200);
    expect(
      outcomeOf(
        await post(
          seniorA,
          vendor.row.organizationId,
          'suspension',
          { grounds: 'NON_PAYMENT_OVERDUE', reason: 'x' },
          stale,
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    // Already suspended, on the current version: refused as the state it is in.
    expect(outcomeOf(await suspend(seniorA, vendor))).toEqual([409, 'STATE_CONFLICT']);
    expect(
      outcomeOf(
        await post(
          seniorA,
          vendor.row.organizationId,
          'suspension',
          { grounds: 'NON_PAYMENT_OVERDUE', reason: 'x' },
          undefined,
        ),
      )[0],
    ).toBe(400);
  });
});

describe('what is held (AC-VSUSP-04, -05; D-08-01: only orders get a hold)', () => {
  it('holds one item for each non-terminal order, locates it, and holds none for a terminal one', async () => {
    const vendor = await routes.vendor();
    const ready = await arrangeOrder(vendor, 'READY_FOR_DISPATCH', { commercial: 'PREPAID' });
    const out = await arrangeOrder(vendor, 'OUT_FOR_DELIVERY', { commercial: 'PREPAID' });
    const waiting = await arrangeOrder(vendor, 'AWAITING_RECIPIENT_CONFIRMATION', { hub: HUB_B });
    const delivered = await arrangeOrder(vendor, 'DELIVERED', { commercial: 'CLOSED' });
    const returned = await arrangeOrder(vendor, 'RETURNED_TO_VENDOR');
    const carrier = await arrangeOrder(vendor, 'HANDED_TO_CARRIER', { mode: 'STATION_DROP' });
    const reversed = await arrangeOrder(vendor, 'AWAITING_RECIPIENT_CONFIRMATION', {
      commercial: 'REVERSED',
    });
    const elsewhere = await routes.vendor();
    const others = await arrangeOrder(elsewhere, 'READY_FOR_DISPATCH');
    const before = await routes.rows(
      `select * from "order" where vendor_organization_id = $1 order by id`,
      [vendor.row.organizationId],
    );

    expect(
      (
        await suspend(admin, vendor, {
          grounds: 'SAFETY_OR_LEGAL_VIOLATION',
          reason: 'A banned item',
        })
      ).status,
    ).toBe(200);

    const holds = await holdsOf(vendor);
    expect(holds.map((hold) => hold.order_id).sort()).toEqual([ready, out, waiting].sort());
    const by = (order: string) => holds.find((hold) => hold.order_id === order);
    expect(by(ready)).toMatchObject({
      state: 'HELD',
      custody_location: null,
      responsible_hub_id: HUB_A,
      grounds: 'SAFETY_OR_LEGAL_VIOLATION',
    });
    // Rider custody is recorded for an item out for delivery, and never a hub; the accountable hub is the order's own.
    expect(by(out)).toMatchObject({ custody_location: 'With a rider', responsible_hub_id: HUB_A });
    expect(by(waiting)).toMatchObject({ responsible_hub_id: HUB_B });
    for (const order of [delivered, returned, carrier, reversed, others])
      expect(by(order)).toBeUndefined();
    expect((await eventsOf('vendor.suspension.created', vendor))[0]?.detail).toMatchObject({
      items_held: 3,
    });
    // The suspension wrote no order, price or obligation: every order row is exactly as it was.
    expect(
      await routes.rows(`select * from "order" where vendor_organization_id = $1 order by id`, [
        vendor.row.organizationId,
      ]),
    ).toEqual(before);
    expect(await holdsOf(elsewhere)).toEqual([]);
  });

  it('holds a hub’s own items for its Senior Ops and shows a hub no reason and no maker', async () => {
    const vendor = await routes.vendor();
    await arrangeOrder(vendor, 'READY_FOR_DISPATCH');
    expect((await suspend(seniorA, vendor)).status).toBe(200);

    const context = (key: string, hubs: readonly string[]): SecurityContext => ({
      principalType: 'STAFF',
      principalId: randomUUID(),
      sessionId: randomUUID(),
      surface: 'OPS_PORTAL',
      authorizationKey: key,
      hubScopeMode: 'SET',
      authorizedHubIds: [...hubs],
      correlationId: 'vendor-suspension',
    });
    const run = async (key: string, hubs: readonly string[], text: string) => {
      try {
        return {
          rows: await routes.built.service.transactionWithContext(
            context(key, hubs),
            async (tx) => (await tx.execute(sql.raw(text))).rows,
          ),
        } as const;
      } catch (error) {
        return { code: serverErrorIn(error)?.code ?? 'other' } as const;
      }
    };
    // The worklist's columns are read; the reason and the maker are not (the login holds no privilege on them), and another hub sees nothing.
    expect(
      (
        await run(
          'vendor.held_parcel.decide',
          [HUB_A],
          `select id, state, grounds, custody_location, created_at from vendor_suspension_hold where vendor_organization_id = '${vendor.row.organizationId}'`,
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      await run('vendor.held_parcel.decide', [HUB_A], `select reason from vendor_suspension_hold`),
    ).toEqual({ code: '42501' });
    expect(
      await run(
        'vendor.held_parcel.decide',
        [HUB_A],
        `select created_by from vendor_suspension_hold`,
      ),
    ).toEqual({ code: '42501' });
    expect(
      (
        await run(
          'vendor.held_parcel.decide',
          [HUB_B],
          `select id from vendor_suspension_hold where vendor_organization_id = '${vendor.row.organizationId}'`,
        )
      ).rows,
    ).toEqual([]);
  });
});

describe('lifting a suspension (AC-VSUSP-11, -12, -13)', () => {
  it('is symmetric or higher: a Platform Admin’s suspension is lifted by a Platform Admin alone, with both actors on the event', async () => {
    const vendor = await routes.vendor();
    expect((await suspend(admin, vendor)).status).toBe(200);

    expect(outcomeOf(await lift(seniorA, vendor))).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    expect(await statusOf(vendor)).toEqual({ organisation: 'SUSPENDED', account: 'SUSPENDED' });
    const response = await lift(admin, vendor, { reason: 'Cleared by the owner' });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(await statusOf(vendor)).toEqual({ organisation: 'ACTIVE', account: 'ACTIVE' });
    const [event] = await eventsOf('vendor.suspension.lifted', vendor);
    expect(event).toMatchObject({
      enhanced: true,
      note: 'Cleared by the owner',
      related_ids: { suspended_by: admin.identity.id, lifted_by: admin.identity.id },
      detail: { suspended_tier: 'P', lifted_tier: 'P' },
    });
  });

  it('lets a hub’s Senior Ops lift what a hub’s Senior Ops made, and refuses a Senior Ops of another hub', async () => {
    const vendor = await routes.vendor();
    expect((await suspend(seniorA, vendor)).status).toBe(200);

    expect(outcomeOf(await lift(seniorB, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await lift(ops, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await lift(seniorA, vendor, { reason: '' }))[1]).toBe('REASON_REQUIRED');
    expect(outcomeOf(await lift(seniorA, vendor))).toEqual([200, undefined]);
    expect(await statusOf(vendor)).toEqual({ organisation: 'ACTIVE', account: 'ACTIVE' });
    // Lifted once: a second lift, and a lift of a vendor that is not suspended, are refused as the state they are in.
    expect(outcomeOf(await lift(seniorA, vendor))).toEqual([409, 'STATE_CONFLICT']);
    const [record] = await routes.rows<{ lifted_by: string; lifted_tier: string }>(
      `select lifted_by, lifted_tier from vendor_suspension where vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect(record).toEqual({ lifted_by: seniorA.identity.id, lifted_tier: 'S' });
  });

  it('resumes every held item in one act, with one event, and does not restore or touch the allowance', async () => {
    const vendor = await routes.vendor();
    const orders = [
      await arrangeOrder(vendor, 'READY_FOR_DISPATCH'),
      await arrangeOrder(vendor, 'OUT_FOR_DELIVERY'),
      await arrangeOrder(vendor, 'AWAITING_RECIPIENT_CONFIRMATION'),
    ];
    // The allowance was disabled when the vendor was suspended, and stays so.
    const allowanceBefore = await routes.rows(
      `select state, decided_by, reason from vendor_account_allowance where vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect((await suspend(seniorA, vendor)).status).toBe(200);
    expect(await holdsOf(vendor)).toHaveLength(3);

    expect((await lift(seniorA, vendor)).status).toBe(200);

    const holds = await holdsOf(vendor);
    expect(holds.map((hold) => hold.state)).toEqual(['RESUMED', 'RESUMED', 'RESUMED']);
    expect(holds.map((hold) => hold.order_id).sort()).toEqual(orders.sort());
    expect(await eventsOf('vendor.suspension.lifted', vendor)).toHaveLength(1);
    expect((await eventsOf('vendor.suspension.lifted', vendor))[0]?.detail).toMatchObject({
      items_resumed: 3,
    });
    expect(
      await routes.rows(
        `select state, decided_by, reason from vendor_account_allowance where vendor_organization_id = $1`,
        [vendor.row.organizationId],
      ),
    ).toEqual(allowanceBefore);
    expect(await eventsOf('vendor.allowance.enabled', vendor)).toEqual([]);
    expect(await eventsOf('vendor.allowance.disabled', vendor)).toEqual([]);
    // No session was issued: the vendor signs in again, normally.
    const browser: TestClient = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
  });

  it('may suspend again after a lift: the earlier suspension stays on the record and a new one opens', async () => {
    const vendor = await routes.vendor();
    expect((await suspend(seniorA, vendor)).status).toBe(200);
    expect((await lift(seniorA, vendor)).status).toBe(200);
    expect(
      (
        await suspend(seniorA, vendor, {
          grounds: 'REPEATED_SERVICE_QUALITY_FAILURE',
          reason: 'Late again',
        })
      ).status,
    ).toBe(200);

    const records = await routes.rows<{ grounds: string; lifted_at: string | null }>(
      `select grounds, lifted_at from vendor_suspension where vendor_organization_id = $1 order by suspended_at`,
      [vendor.row.organizationId],
    );
    expect(records.map((row) => [row.grounds, row.lifted_at === null])).toEqual([
      ['NON_PAYMENT_OVERDUE', false],
      ['REPEATED_SERVICE_QUALITY_FAILURE', true],
    ]);
  });
});
