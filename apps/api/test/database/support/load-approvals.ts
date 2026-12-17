import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun, type ArrangedRun } from './delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './doorstep-orders.js';
import type { ManifestDays } from './manifest-days.js';
import { arrangedRider, type ArrangedRider } from './runs.js';
import { API, HUB_A, OPS, type Actor } from './staff-routes.js';
import type { ArrangedVendor, VendorRoutes } from './vendor-routes.js';

/**
 * What the tests of a load's approval arrange (SLICE-002, task D1): the fixture bundle that may approve (no seeded bundle holds
 * `dispatch.run.dispatch`), the end of the hub's day, a checked-in rider, and released drafts of today whose parcels the rider has confirmed.
 */

/** A fixture bundle: Operations Staff's grants and the dispatch key at the reach of the run-building key. */
export async function bundleThatApproves(routes: VendorRoutes): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into role_bundle (id, name, audience, privileged)
     select $1::uuid, 'Approver ' || $1::text, audience, privileged from role_bundle where id = $2`,
    [id, BUNDLE_IDS.opsStaff],
  );
  await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2`,
    [id, BUNDLE_IDS.opsStaff],
  );
  await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, 'dispatch.run.dispatch', hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2 and permission_key = 'dispatch.run.create'`,
    [id, BUNDLE_IDS.opsStaff],
  );
  return id;
}

/** The hub's day ends a minute before midnight, so that today's approval is open. */
export async function dayEndsAt2359(routes: VendorRoutes): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     values ($1, $2, 'delivery_operating_day_end', '', (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''), '"23:59"'::jsonb, 'time of day, Africa/Accra', now() - interval '1 minute', $3)
     on conflict do nothing`,
    [randomUUID(), HUB_A, randomUUID()],
  );
}

export interface Ready {
  readonly rider: ArrangedRider;
  readonly registration: string;
  readonly run: ArrangedRun;
  readonly orders: readonly string[];
}

export type Caller = Actor | ArrangedRider;
/** Shared by every arrangement of a file, so that no two parcels or motorcycles collide. */
let next = 0;
let bikes = 0;

const isRider = (caller: Caller): caller is ArrangedRider => !('sessionId' in caller);

export function loadArrangements(
  routes: VendorRoutes,
  vendor: ArrangedVendor,
  days: ManifestDays,
  officer: Actor,
) {
  /** A doorstep parcel of today with a recipient of its own. */
  const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
    next += 1;
    return {
      name: `Load ${String(next)}`,
      phone: `+2332407${String(10000 + next)}`,
      address: `${String(next)} Load Street`,
      date: days.today,
      ...more,
    };
  };

  /** A rider of the hub checked in today with a motorcycle of its own. */
  const checkedIn = async (): Promise<{ rider: ArrangedRider; registration: string }> => {
    bikes += 1;
    const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const registration = `GW-${String(8000 + bikes)}-26`;
    const response = await rider.client.put(
      `${API}/riders/${rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: registration,
        motorcycle_serviceable: true,
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(response.status, response.text).toBe(200);
    return { rider, registration };
  };

  /** A released draft of today for a checked-in rider, holding new orders not yet called. */
  const releasedRun = async (parcels: readonly DoorstepFacts[]): Promise<Ready> => {
    const orders = await doorstepOrders(routes, vendor, days, parcels);
    const { rider, registration } = await checkedIn();
    const run = await arrangedDeliveryRun(routes.admin, {
      orders,
      date: days.today,
      rider: rider.id,
      released: true,
    });
    return { rider, registration, run, orders };
  };

  /** A call recorded through the route, about the facts as they stand. */
  const called = async (
    caller: Caller,
    order: string,
    body: Record<string, unknown>,
  ): Promise<{ confirmation_attempts: { attempt_id: string }[] }> => {
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    expect(record.status, record.text).toBe(200);
    const response = await caller.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: (record.json() as { contact_version: string }).contact_version, ...body },
      {
        ...(isRider(caller) ? {} : { origin: OPS }),
        headers: { 'Idempotency-Key': randomUUID() },
      },
    );
    expect(response.status, response.text).toBe(201);
    return response.json() as { confirmation_attempts: { attempt_id: string }[] };
  };

  /** A released run whose parcels its rider has confirmed on the day. */
  const confirmedRun = async (parcels: readonly DoorstepFacts[]): Promise<Ready> => {
    const ready = await releasedRun(parcels);
    for (const order of ready.orders) await called(ready.rider, order, { outcome: 'confirmed' });
    return ready;
  };

  return { parcel, checkedIn, releasedRun, called, confirmedRun };
}

/** A fixture bundle: Senior Ops's grants and the dispatch key at the reach of the run-building key and at its tier, for the acts only a Senior Ops does (task D2 part 2). */
export async function seniorBundleThatApproves(routes: VendorRoutes): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into role_bundle (id, name, audience, privileged)
     select $1::uuid, 'Senior approver ' || $1::text, audience, privileged from role_bundle where id = $2`,
    [id, BUNDLE_IDS.seniorOps],
  );
  await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2`,
    [id, BUNDLE_IDS.seniorOps],
  );
  await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, 'dispatch.run.dispatch', hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2 and permission_key = 'dispatch.run.create'`,
    [id, BUNDLE_IDS.seniorOps],
  );
  return id;
}
