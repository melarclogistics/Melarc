// Runs alone: two requests race for one run's lock, and the application's lock timeout (two seconds) must not be spent by the load of other files.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from '../support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  recalls,
  riderReads,
  staffReads,
  starts,
  type Approved,
} from '../support/load-receipts.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { HUB_A, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, task D3 (X108): the start races a recall of the same received load, with nothing between them but the run's lock. **One wins**: the run departs and the recall is
 * refused, or the recall completes and the start is refused; no order is left half moved, no parcel both out for delivery and verified back, no run in progress and a draft.
 * Real orders, real routes, the real database. Each round is a new received load.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

async function receivedLoad(count: number): Promise<Approved> {
  const ready = await confirmedRun(
    Array.from({ length: count }, () => parcel({ intent: 'RECIPIENT_PAYS' })),
  );
  const approved = await approvedLoad(ready, approver, senior);
  const done = await acknowledged(ready.rider, approved);
  expect(done.status, done.text).toBe(200);
  return approved;
}

/** Resolves when `count` backends of this database wait for a lock; fails, saying so, if they do not within the bound (a test whose work never met the lock proved nothing). */
async function waitingOnLocks(count: number): Promise<void> {
  const probe = clientFor(routes.database.urlFor('postgres'));
  await probe.connect();
  try {
    const deadline = performance.now() + 30_000;
    for (;;) {
      const waiting = await probe.query<{ n: string }>(
        `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (Number(waiting.rows[0]?.n) >= count) return;
      if (performance.now() > deadline)
        throw new Error(
          `fewer than ${String(count)} requests were seen waiting for the run's lock`,
        );
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } finally {
    await probe.end();
  }
}

/**
 * The two requests are held at the run's lock by a transaction of the test, sent one after the other with the first seen waiting before the second is sent, and let go
 * together: the lock queue is the order of the requests, so each order of the two is made to happen and is not left to the machine.
 */
async function raced(first: 'start' | 'recall'): Promise<{
  started: TestResponse;
  recalled: TestResponse;
  orders: readonly string[];
  run: string;
}> {
  const { ready } = await receivedLoad(2);
  const riderEtag = (await riderReads(ready.rider, ready.run.id)).etag;
  const staffEtag = (await staffReads(approver, ready.run.id)).etag;
  const verified = ready.orders.map((order) => ({
    order_id: order,
    reference: `BIN-${order.slice(0, 6)}`,
  }));
  const start = (): Promise<TestResponse> => starts(ready.rider, ready.run.id, riderEtag);
  const recall = (): Promise<TestResponse> =>
    recalls(approver, ready.run.id, { verified }, staffEtag);
  const holder = clientFor(routes.database.urlFor('postgres'));
  await holder.connect();
  let startRequest: Promise<TestResponse>;
  let recallRequest: Promise<TestResponse>;
  try {
    await holder.query('begin');
    await holder.query('select 1 from delivery_run where id = $1 for update', [ready.run.id]);
    if (first === 'start') {
      startRequest = start();
      await waitingOnLocks(1);
      recallRequest = recall();
    } else {
      recallRequest = recall();
      await waitingOnLocks(1);
      startRequest = start();
    }
    await waitingOnLocks(2);
    await holder.query('commit');
  } finally {
    await holder.end();
  }
  const [started, recalled] = await Promise.all([startRequest, recallRequest]);
  return { started, recalled, orders: ready.orders, run: ready.run.id };
}

describe('a start and a recall of the same load, one after the other at the run’s lock', () => {
  // Break caught: a start that goes out after the recall took the load back, or a recall that completes on a run that has departed.
  it('lets the start through when it reached the run first, and refuses the recall with nothing restored', async () => {
    const { started, recalled, orders, run } = await raced('start');
    expect(started.status, started.text).toBe(200);
    expect(recalled.status, recalled.text).toBe(409);
    expect(
      (
        await routes.rows<{ state: string }>(`select state from delivery_run where id = $1`, [run])
      )[0]?.state,
    ).toBe('IN_PROGRESS');
    expect(
      (
        await routes.rows<{ fulfilment_state: string }>(
          `select fulfilment_state from "order" where id = any($1::uuid[])`,
          [orders],
        )
      ).map((row) => row.fulfilment_state),
    ).toEqual(['OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY']);
    expect(
      await routes.rows(`select 1 from delivery_run_recall where delivery_run_id = $1`, [run]),
    ).toHaveLength(0);
  });

  // Break caught: a recall that completes and a start that still sends the parcels it took back.
  it('lets the recall through when it reached the run first, and refuses the start with nothing sent', async () => {
    const { started, recalled, orders, run } = await raced('recall');
    expect(recalled.status, recalled.text).toBe(200);
    expect(started.status, started.text).toBe(409);
    expect(
      (
        await routes.rows<{ state: string; started_at: string | null }>(
          `select state, started_at from delivery_run where id = $1`,
          [run],
        )
      )[0],
    ).toMatchObject({ state: 'DRAFT', started_at: null });
    expect(
      (
        await routes.rows<{ fulfilment_state: string }>(
          `select fulfilment_state from "order" where id = any($1::uuid[])`,
          [orders],
        )
      ).map((row) => row.fulfilment_state),
    ).toEqual(['READY_FOR_DISPATCH', 'READY_FOR_DISPATCH']);
    expect(
      await routes.rows(
        `select 1 from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 and p.departed_at is not null`,
        [run],
      ),
    ).toHaveLength(0);
  });
});

describe('a start and a recall of the same load at the same moment', () => {
  // Break caught: a start and a recall that both succeed, or a run left started with its orders restored, or a run restored with a parcel out for delivery.
  it('lets one of them win and leaves no order half moved, whichever the machine lets through first', async () => {
    const outcomes: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      const { ready } = await receivedLoad(2);
      const riderEtag = (await riderReads(ready.rider, ready.run.id)).etag;
      const staffEtag = (await staffReads(approver, ready.run.id)).etag;
      const verified = ready.orders.map((order) => ({
        order_id: order,
        reference: `BIN-${order.slice(0, 6)}`,
      }));
      const [started, recalled] = await Promise.all([
        starts(ready.rider, ready.run.id, riderEtag),
        recalls(approver, ready.run.id, { verified }, staffEtag),
      ]);
      const states = await routes.rows<{ fulfilment_state: string }>(
        `select fulfilment_state from "order" where id = any($1::uuid[])`,
        [ready.orders],
      );
      const run = (
        await routes.rows<{
          state: string;
          started_at: string | null;
          dispatched_at: string | null;
        }>(`select state, started_at, dispatched_at from delivery_run where id = $1`, [
          ready.run.id,
        ])
      )[0];
      const receipts = await routes.rows<{ state: string }>(
        `select state from delivery_run_receipt where delivery_run_id = $1`,
        [ready.run.id],
      );
      const sent = await routes.rows<{ n: string }>(
        `select count(*) as n from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 and p.departed_at is not null`,
        [ready.run.id],
      );
      if (started.status === 200) {
        // The start won: the run departed, the recall was refused, and nothing was restored.
        outcomes.push('start');
        expect(recalled.status, recalled.text).toBe(409);
        expect(run?.state).toBe('IN_PROGRESS');
        expect(states.map((row) => row.fulfilment_state)).toEqual([
          'OUT_FOR_DELIVERY',
          'OUT_FOR_DELIVERY',
        ]);
        expect(receipts.map((row) => row.state)).toEqual(['ACTIVE']);
        expect(Number(sent[0]?.n)).toBe(2);
      } else {
        // The recall won: the run is a draft, the orders are back, and the start was refused with nothing sent.
        outcomes.push('recall');
        expect(started.status, started.text).toBe(409);
        expect(recalled.status, recalled.text).toBe(200);
        expect(run).toMatchObject({ state: 'DRAFT', started_at: null, dispatched_at: null });
        expect(states.map((row) => row.fulfilment_state)).toEqual([
          'READY_FOR_DISPATCH',
          'READY_FOR_DISPATCH',
        ]);
        expect(receipts.map((row) => row.state)).toEqual(['RECALLED']);
        expect(Number(sent[0]?.n)).toBe(0);
      }
    }
    // Whatever won, never both: every round had exactly one outcome.
    expect(outcomes).toHaveLength(4);
  });
});
