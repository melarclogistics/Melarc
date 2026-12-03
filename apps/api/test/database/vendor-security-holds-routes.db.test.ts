import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { seedHubConfiguration } from './support/seeded.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The vendor-level security and risk holds (SLICE-008 Milestone D, S8.26: `AC-VSUSP-18`, `-19`; `MSC-DEC-414`) against the real application and a real PostgreSQL. A Platform Admin opens and clears them with a reason each way; an
 * open hold stops **new business and nothing in flight**, which the derived eligibility says as `false` and never as a hold; the vendor keeps signing in and cannot read the hold; **no suspension hold is made**; holds coexist
 * and the restriction lifts only when the last is cleared; a cleared hold stays on the record.
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';
const CLEAR = (id: string) => `/api/v1/security-holds/${id}/clear`;
const ELIGIBILITY = (id: string) => `/api/v1/vendors/${id}/operational-eligibility`;

let routes: VendorRoutes;
let admin: Actor;
let seniorA: Actor;
let opsA: Actor;
let finance: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  admin = await routes.platformAdmin();
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  opsA = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  finance = await routes.actor(BUNDLE_IDS.finance, null);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Hold {
  readonly id: string;
  readonly state: string;
  readonly opened_by: string;
  readonly open_reason: string;
  readonly cleared_by: string | null;
  readonly clear_reason: string | null;
}

const open = (
  actor: Actor,
  vendor: ArrangedVendor,
  body: unknown = { reason: 'A forged waybill is being looked into' },
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(`${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': key },
  });
const clear = (
  actor: Actor,
  id: string,
  body: unknown = { reason: 'Looked into and found sound' },
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(CLEAR(id), body, { origin: OPS, headers: { 'Idempotency-Key': key } });
const holdsOf = async (vendor: ArrangedVendor): Promise<Hold[]> => {
  const response = await admin.client.get(
    `${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`,
  );
  expect(response.status).toBe(200);
  return (response.json() as { items: Hold[] }).items;
};
const eligibility = async (actor: Actor, vendor: ArrangedVendor) =>
  (await actor.client.get(ELIGIBILITY(vendor.row.organizationId))).json() as Record<
    string,
    unknown
  >;

describe('opening and clearing (AC-VSUSP-18, -19)', () => {
  it('lets a Platform Admin open a hold with a reason, and stops new business and nothing else, saying so without saying why', async () => {
    const vendor = await routes.vendor();
    expect(await eligibility(opsA, vendor)).toMatchObject({
      mayCreatePickup: true,
      mayConfirmVendorPaidOrder: true,
    });

    const response = await open(admin, vendor);

    expect(outcomeOf(response)).toEqual([201, undefined]);
    expect(response.json()).toMatchObject({
      vendor_organization_id: vendor.row.organizationId,
      state: 'OPEN',
      opened_by: admin.identity.id,
      open_reason: 'A forged waybill is being looked into',
      cleared_by: null,
    });
    // The officer of the hub is told the effect and never the hold, and the restriction category names nothing.
    const told = await eligibility(opsA, vendor);
    expect(told).toMatchObject({ mayCreatePickup: false, mayConfirmVendorPaidOrder: false });
    expect(JSON.stringify(told)).not.toMatch(/hold|risk|security|fraud|waybill/i);
    expect(told.restrictionCategory ?? null).toBeNull();
    // Work in flight, the vendor's standing and its sign-in are as they were, and no suspension hold was made.
    const [org] = await routes.rows<{ operational_status: string }>(
      `select operational_status from vendor_organization where id = $1`,
      [vendor.row.organizationId],
    );
    expect(org?.operational_status).toBe('ACTIVE');
    expect(
      await routes.rows(`select 1 from vendor_suspension where vendor_organization_id = $1`, [
        vendor.row.organizationId,
      ]),
    ).toEqual([]);
    expect(
      await routes.rows(`select 1 from vendor_suspension_hold where vendor_organization_id = $1`, [
        vendor.row.organizationId,
      ]),
    ).toEqual([]);
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const [event] = await routes.rows<{ enhanced: boolean; note: string | null }>(
      `select enhanced, note from audit_event where event_code = 'vendor.security_hold.opened' and vendor_organization_id = $1`,
      [vendor.row.organizationId],
    );
    expect(event).toMatchObject({ enhanced: true, note: 'A forged waybill is being looked into' });
  });

  it('is a Platform Admin’s alone: Senior Ops, Ops Staff and Finance are refused both ways, and the vendor cannot read it', async () => {
    const vendor = await routes.vendor();
    for (const actor of [seniorA, opsA, finance]) {
      expect(outcomeOf(await open(actor, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    }
    const made = (await open(admin, vendor)).json() as Hold;
    for (const actor of [seniorA, opsA, finance]) {
      expect(outcomeOf(await clear(actor, made.id))).toEqual([403, 'PERMISSION_DENIED']);
    }
    expect((await holdsOf(vendor))[0]?.state).toBe('OPEN');
    // Its own session reads nothing of it, and the list is an all-hub reader's: a hub's Senior Ops reads none.
    const browser = routes.browser(vendor.device.credential.token);
    await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret);
    expect(
      (await browser.get(`${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`)).status,
    ).toBe(403);
    expect(
      outcomeOf(
        await seniorA.client.get(`${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`),
      ),
    ).toEqual([403, 'PERMISSION_DENIED']);
    expect(
      (await finance.client.get(`${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`))
        .status,
    ).toBe(200);
  });

  it('needs a reason each way, and answers NOT_FOUND for what does not exist', async () => {
    const vendor = await routes.vendor();
    expect(outcomeOf(await open(admin, vendor, { reason: '   ' }))[1]).toBe('REASON_REQUIRED');
    expect((await open(admin, vendor, { reason: '' })).status).toBe(400);
    expect(await holdsOf(vendor)).toEqual([]);
    const made = (await open(admin, vendor)).json() as Hold;
    expect(outcomeOf(await clear(admin, made.id, { reason: ' ' }))[1]).toBe('REASON_REQUIRED');
    expect(outcomeOf(await clear(admin, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(
      outcomeOf(await admin.client.get(`${ORGANISATIONS}/${randomUUID()}/security-holds`)),
    ).toEqual([404, 'NOT_FOUND']);
    expect((await holdsOf(vendor))[0]?.state).toBe('OPEN');
  });

  it('makes one hold of a retried opening under one key, and refuses the key with another request', async () => {
    const vendor = await routes.vendor();
    const key = randomUUID();
    const one = await open(admin, vendor, { reason: 'Same reason' }, key);
    const again = await open(admin, vendor, { reason: 'Same reason' }, key);
    const other = await open(admin, vendor, { reason: 'Another reason' }, key);

    expect(one.status).toBe(201);
    expect([again.status, again.json()]).toEqual([201, one.json()]);
    expect(outcomeOf(other)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await holdsOf(vendor)).toHaveLength(1);
  });

  it('lets holds coexist, lifts the restriction only when the last is cleared, and keeps the cleared on the record with who and why', async () => {
    const vendor = await routes.vendor();
    const first = (await open(admin, vendor, { reason: 'First concern' })).json() as Hold;
    const second = (await open(admin, vendor, { reason: 'Second concern' })).json() as Hold;
    expect(await holdsOf(vendor)).toHaveLength(2);

    expect(outcomeOf(await clear(admin, first.id, { reason: 'First is settled' }))).toEqual([
      200,
      undefined,
    ]);
    expect(await eligibility(opsA, vendor)).toMatchObject({
      mayCreatePickup: false,
      mayConfirmVendorPaidOrder: false,
    });

    expect(outcomeOf(await clear(admin, second.id, { reason: 'Second is settled' }))).toEqual([
      200,
      undefined,
    ]);
    expect(await eligibility(opsA, vendor)).toMatchObject({
      mayCreatePickup: true,
      mayConfirmVendorPaidOrder: true,
    });

    const holds = await holdsOf(vendor);
    expect(holds.map((hold) => [hold.state, hold.cleared_by, hold.clear_reason])).toEqual([
      ['CLEARED', admin.identity.id, 'First is settled'],
      ['CLEARED', admin.identity.id, 'Second is settled'],
    ]);
    const events = await routes.rows<{ detail: Record<string, unknown> }>(
      `select detail from audit_event where event_code = 'vendor.security_hold.cleared' and vendor_organization_id = $1 order by occurred_at`,
      [vendor.row.organizationId],
    );
    expect(events.map((event) => event.detail.restriction_lifted)).toEqual([false, true]);
    // A hold already cleared is refused as the state it is in.
    expect(outcomeOf(await clear(admin, first.id))).toEqual([409, 'STATE_CONFLICT']);
  });
});
