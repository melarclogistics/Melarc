// Runs alone: it builds a load of the largest size one run takes (64 parcels) and times each step of the path to the rider's departure, which the load of other files would stretch.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { liftProviderCeiling } from '../support/provider-ceiling.js';
import { doorstepOrders } from '../support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from '../support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  riderReads,
  staffReads,
  starts,
  type RunFacts,
} from '../support/load-receipts.js';
import { MAX_RUN_ORDERS } from '../../../src/dispatch/delivery-run-schemas.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, task D2 and D3: the whole path at the size of the largest run (`MAX_RUN_ORDERS`, a technical bound and never a rider's capacity, D-02-24), measured. It asserts what
 * must hold at that size (every parcel received, the amounts recorded once, every order out for delivery) and **reports each step's time in the log without asserting one**: the
 * numbers are this machine's, on a local database with one connection for the application, and the owner's targets are the performance catalogue's. Real orders and routes; the
 * parcels' intake and itemization are the database's functions (fixtures), as in every test of the slice.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let called: ReturnType<typeof loadArrangements>['called'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, called, checkedIn } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

describe(`a load of ${String(MAX_RUN_ORDERS)} parcels, from the draft to the departure`, () => {
  it('is approved, received and started, and reports the time of each step', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const steps: Record<string, number> = {};
    const timed = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      try {
        return await work();
      } finally {
        steps[name] = Math.round(performance.now() - started);
      }
    };
    const orders = await timed('fixture: intake and itemization', () =>
      doorstepOrders(
        routes,
        vendor,
        days,
        Array.from({ length: MAX_RUN_ORDERS }, () => parcel({ intent: 'RECIPIENT_PAYS' })),
      ),
    );
    const { rider } = await checkedIn();
    const created = await timed('createDeliveryRun', () =>
      officer.client.post(
        `${API}/delivery-runs`,
        { order_ids: orders, service_date: days.today },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      ),
    );
    expect(created.status, created.text).toBe(201);
    const run = created.json() as RunFacts;
    const assigned = await timed('assignDeliveryRider', () =>
      officer.client.post(
        `${API}/delivery-runs/${run.id}/assign-rider`,
        { rider_id: rider.id },
        { origin: OPS, headers: { 'If-Match': created.header('etag') ?? '' } },
      ),
    );
    expect(assigned.status, assigned.text).toBe(200);
    const released = await timed('releaseDeliveryRunForConfirmation', () =>
      officer.client.post(
        `${API}/delivery-runs/${run.id}/release`,
        {},
        {
          origin: OPS,
          headers: { 'If-Match': assigned.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
        },
      ),
    );
    expect(released.status, released.text).toBe(200);
    await timed(`the rider's ${String(orders.length)} calls (one each)`, async () => {
      for (const order of orders) await called(rider, order, { outcome: 'confirmed' });
    });
    const stops = (await staffReads(senior, run.id)).run.stops?.map((stop) => stop.id) ?? [];
    const ready = { rider, registration: '', run: { id: run.id, stops }, orders };
    const shown = await timed('getDeliveryRun (staff)', () => staffReads(senior, run.id));
    expect(shown.run.review_token).toBeTruthy();
    const approved = await timed('approveDeliveryRunLoad', () =>
      approvedLoad(ready, approver, senior),
    );
    const draftRead = await timed('getDeliveryRun (rider, approved draft)', () =>
      riderReads(rider, run.id),
    );
    expect(draftRead.run.approved_load?.parcel_count).toBe(MAX_RUN_ORDERS);
    const received = await timed('acknowledgeDeliveryRunLoad', () => acknowledged(rider, approved));
    expect(received.status, received.text).toBe(200);
    const custody = await routes.rows<{ n: string }>(
      `select count(*) as n from rider_cash_custody where delivery_run_id = $1 and state = 'EXPECTED'`,
      [run.id],
    );
    expect(Number(custody[0]?.n)).toBe(MAX_RUN_ORDERS);
    const dispatched = await timed('getDeliveryRun (rider, dispatched)', () =>
      riderReads(rider, run.id),
    );
    const started = await timed('startDeliveryRun', () => starts(rider, run.id, dispatched.etag));
    expect(started.status, started.text).toBe(200);
    const out = await routes.rows<{ n: string }>(
      `select count(*) as n from "order" where id = any($1::uuid[]) and fulfilment_state = 'OUT_FOR_DELIVERY'`,
      [orders],
    );
    expect(Number(out[0]?.n)).toBe(MAX_RUN_ORDERS);
    console.info(
      `D2/D3 path at ${String(MAX_RUN_ORDERS)} parcels (milliseconds, this machine): ${JSON.stringify(steps)}`,
    );
  }, 600_000);
});

describe('the transfer of the largest run (A9: the audit bound of the related identifiers)', () => {
  // Break caught: the event of the largest transfer refused for its size (the route answering 500 and the transfer rolled back with it), or truncated, or an identifier of it lost.
  it('moves 63 parcels into a draft that holds one, names every one of them in its event, whole, and is told by that event alone', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const orders = await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: MAX_RUN_ORDERS }, () => parcel({ intent: 'RECIPIENT_PAYS' })),
    );
    const open = async (ids: readonly string[]): Promise<RunFacts> => {
      const made = await officer.client.post(
        `${API}/delivery-runs`,
        { order_ids: ids, service_date: days.today },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
      expect(made.status, made.text).toBe(201);
      return made.json() as RunFacts;
    };
    const moving = orders.slice(0, MAX_RUN_ORDERS - 1);
    const source = await open(moving);
    const target = await open(orders.slice(MAX_RUN_ORDERS - 1));
    const stopIds = (await staffReads(senior, source.id)).run.stops?.map((stop) => stop.id) ?? [];
    expect(stopIds).toHaveLength(MAX_RUN_ORDERS - 1);
    const moved = await officer.client.post(
      `${API}/delivery-runs/${source.id}/transfer-stops`,
      {
        stop_ids: stopIds,
        target_run_id: target.id,
        target_etag: (await staffReads(senior, target.id)).etag,
      },
      {
        origin: OPS,
        headers: {
          'If-Match': (await staffReads(senior, source.id)).etag,
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(moved.status, moved.text).toBe(200);
    const written = await routes.rows<{
      related_ids: Record<string, string | string[]>;
      bytes: number;
    }>(
      `select related_ids, octet_length(related_ids::text) as bytes from audit_event where event_code = 'dispatch.run.stops_transferred' and object_id = $1`,
      [source.id],
    );
    expect(written).toHaveLength(1);
    const ids = written[0]?.related_ids ?? {};
    // Three lists of 63 and the run they went to: more than the 4 KB of the other facts of an event and less than the 8 KB of the related identifiers.
    expect((ids.order_ids as string[]).toSorted()).toEqual(moving.toSorted());
    expect((ids.stop_ids as string[]).toSorted()).toEqual(stopIds.toSorted());
    expect(ids.target_run_id).toBe(target.id);
    expect(ids.target_stop_ids as string[]).toHaveLength(MAX_RUN_ORDERS - 1);
    expect(new Set(ids.target_stop_ids as string[]).size).toBe(MAX_RUN_ORDERS - 1);
    expect(written[0]?.bytes).toBeGreaterThan(4096);
    expect(written[0]?.bytes).toBeLessThanOrEqual(8192);
    console.info(
      `A9: the event of a transfer of ${String(MAX_RUN_ORDERS - 1)} parcels is ${String(written[0]?.bytes)} bytes of related identifiers`,
    );
    // The target holds all 64, in the sequence they arrived in.
    const held = (await staffReads(senior, target.id)).run.stops ?? [];
    expect(held).toHaveLength(MAX_RUN_ORDERS);
  }, 600_000);
});
