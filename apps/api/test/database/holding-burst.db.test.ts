import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { codeOf, holdingArea } from './support/holding-area.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the Batch 6 review's finding 6: **a burst of queued calls against the rule of twenty a minute** (a call that can send a text counts against the provider-initiating ceiling; it is not lifted here).
 * A throttled call writes nothing and is made again with its key; a lost response replays. Nothing is dropped or doubled, and no day fails that did not.
 */
const PARCELS = 25;
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;
let orders: string[] = [];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  area = holdingArea({
    routes,
    officer,
    lane: new DeliveryDayEnd({ database: work.service, clock: new SystemClock() }),
  });
  orders = await doorstepOrders(
    routes,
    vendor,
    days,
    Array.from({ length: PARCELS }, (_, at) => ({
      name: `Burst ${String(at + 1)}`,
      phone: `+2332411${String(10000 + at)}`,
      address: `${String(at + 1)} Burst Street`,
      date: days.today,
    })),
  );
  await arrangedDeliveryRun(routes.admin, {
    orders,
    date: days.today,
    rider: rider.id,
    released: true,
  });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

describe('a burst of queued calls', () => {
  // Break caught: a throttled call recorded or half recorded, a retry or a replay doubling an attempt or a notice, or a day failed by the throttle.
  it('records each call once, throttled or lost, and fails each parcel’s day once', async () => {
    const queued: { order: string; key: string; body: Record<string, unknown> }[] = [];
    for (const order of orders) {
      const read = await rider.client.get(`${API}/orders/${order}/confirmation`);
      expect(read.status, read.text).toBe(200);
      queued.push({
        order,
        key: randomUUID(),
        body: {
          contact_version: (read.json() as { contact_version: string }).contact_version,
          outcome: 'unreachable',
          reason_code: 'NO_ANSWER',
        },
      });
    }
    const send = (each: (typeof queued)[number]): Promise<TestResponse> =>
      rider.client.post(`${API}/orders/${each.order}/confirmation/attempts`, each.body, {
        headers: { 'Idempotency-Key': each.key },
      });
    const answers: TestResponse[] = [];
    for (const each of queued) answers.push(await send(each));
    const throttled = queued.filter((_, at) => answers[at]?.status === 429);
    expect(answers.filter((each) => each.status === 201)).toHaveLength(20);
    expect(throttled).toHaveLength(PARCELS - 20);
    for (const refused of answers.filter((each) => each.status === 429)) {
      expect(codeOf(refused)).toBe('RATE_LIMITED');
      expect(Number(refused.header('retry-after'))).toBeGreaterThan(0);
    }
    const attempts = async () =>
      (
        await area.rows<{ n: number }>(
          `select count(*)::int as n from recipient_contact_attempt where order_id = any($1::uuid[])`,
          [orders],
        )
      )[0]?.n;
    expect(await attempts()).toBe(20);
    // The minute passes; the refused calls are made again with their own keys, and one that had been answered is sent again (its response lost).
    await routes.admin.query(
      `update rate_limit_admission set admitted_at = admitted_at - interval '61 seconds'`,
    );
    for (const each of throttled) expect((await send(each)).status).toBe(201);
    const [first] = queued;
    if (first === undefined) throw new Error('a queued call');
    const replayed = await send(first);
    expect(replayed.status, replayed.text).toBe(201);
    expect(replayed.json()).toEqual(answers[0]?.json());
    expect(await attempts()).toBe(PARCELS);
    expect(
      await area.rows(
        `select count(*)::int as n from vendor_contact_notice where order_id = any($1::uuid[])`,
        [orders],
      ),
    ).toEqual([{ n: 0 }]);
    expect(await area.rows(`select count(*)::int as n from delivery_run_approval`)).toEqual([
      { n: 0 },
    ]);
    // The day ends: each parcel failed one day and is told once.
    for (const order of orders) await area.age(order, 1);
    await area.tick();
    await area.tick();
    expect(
      await area.rows(
        `select kind, count(*)::int as n, count(distinct order_id)::int as parcels from vendor_contact_notice
          where order_id = any($1::uuid[]) and kind <> 'ORDER_CHANGED' group by kind`,
        [orders],
      ),
    ).toEqual([{ kind: 'PARCEL_HELD_STATUS', n: PARCELS, parcels: PARCELS }]);
    const listed = (await area.holding()).filter((item) => orders.includes(item.order_id));
    expect(listed.map((item) => item.failed_days)).toEqual(
      Array.from({ length: PARCELS }, () => 1),
    );
  }, 300_000);
});
