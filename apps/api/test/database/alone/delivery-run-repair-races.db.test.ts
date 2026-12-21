// Runs alone: two requests meet at one run's lock, and the application's lock timeout (two seconds) must not be spent by the load of other files.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { doorstepOrders } from '../support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from '../support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  recorded,
  reports,
  riderReads,
  staffReads,
  starts,
  type Approved,
  type RunFacts,
} from '../support/load-receipts.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, the repair of Batch 4 (the owner's instruction of 15 December 2026), A1, A2 and A8: **what an officer does to an approved load and what the rider does to it meet at the
 * run's lock, and one wins, in either order**; a start that waited for a lock judges the Accra day when it is let through, and not when its request arrived. Each pair is queued behind
 * a lock a transaction of the test holds, the first seen waiting before the second is sent, and let go together, so that the order is made to happen and is not left to the machine.
 */
const CANCELLATION = 'FIXTURE_RACE_CANCEL';
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ({ parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [CANCELLATION],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

async function approvedRun(count: number): Promise<Approved> {
  const ready = await confirmedRun(
    Array.from({ length: count }, () => parcel({ intent: 'RECIPIENT_PAYS' })),
  );
  return approvedLoad(ready, approver, senior);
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

/** Requests sent in this order behind a hold of the run's lock, each seen waiting before the next is sent, then let go together (`between` runs while they all wait). */
async function queuedAll(
  runId: string,
  requests: readonly (() => Promise<TestResponse>)[],
  between?: () => Promise<void>,
): Promise<TestResponse[]> {
  const holder = clientFor(routes.database.urlFor('postgres'));
  await holder.connect();
  const sent: Promise<TestResponse>[] = [];
  try {
    await holder.query('begin');
    await holder.query('select 1 from delivery_run where id = $1 for update', [runId]);
    for (const request of requests) {
      sent.push(request());
      await waitingOnLocks(sent.length);
    }
    if (between !== undefined) await between();
    await holder.query('commit');
  } finally {
    await holder.end();
  }
  return Promise.all(sent);
}

/** Two requests, the first of which reached the run's lock first. */
async function queued(
  runId: string,
  first: () => Promise<TestResponse>,
  second: () => Promise<TestResponse>,
): Promise<[TestResponse, TestResponse]> {
  const [one, two] = await queuedAll(runId, [first, second]);
  if (one === undefined || two === undefined) throw new Error('two requests were sent');
  return [one, two];
}

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const runState = async (runId: string) =>
  (await rows<{ state: string }>(`select state from delivery_run where id = $1`, [runId]))[0]
    ?.state;
const approvalState = async (approvalId: string) =>
  (
    await rows<{ state: string; ended_cause: string | null }>(
      `select state, ended_cause from delivery_run_approval where id = $1`,
      [approvalId],
    )
  )[0];
const receiptsOf = (runId: string) =>
  rows<{ state: string }>(`select state from delivery_run_receipt where delivery_run_id = $1`, [
    runId,
  ]);
const custodyOf = (runId: string) =>
  rows<{ state: string }>(`select state from rider_cash_custody where delivery_run_id = $1`, [
    runId,
  ]);

describe('the cancellation of an approved load and its receipt (X39, X43)', () => {
  const accounted = (orders: readonly string[]) =>
    orders.map((order) => ({ order_id: order, reference: `COUNT-${order.slice(0, 6)}` }));

  async function raced(first: 'cancel' | 'receipt') {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const staffEtag = (await staffReads(approver, ready.run.id)).etag;
    const riderEtag = (await riderReads(ready.rider, ready.run.id)).etag;
    const cancel = (): Promise<TestResponse> =>
      officer.client.post(
        `${RUNS}/${ready.run.id}/cancel`,
        { reason_code: CANCELLATION, accounted_for: accounted(ready.orders) },
        { origin: OPS, headers: { 'If-Match': staffEtag, 'Idempotency-Key': randomUUID() } },
      );
    const receive = (): Promise<TestResponse> =>
      ready.rider.client.post(
        `${RUNS}/${ready.run.id}/acknowledge-load`,
        { approval_id: approved.approval, review_token: approved.token },
        { headers: { 'If-Match': riderEtag } },
      );
    const [one, two] =
      first === 'cancel'
        ? await queued(ready.run.id, cancel, receive)
        : await queued(ready.run.id, receive, cancel);
    return {
      cancelled: first === 'cancel' ? one : two,
      received: first === 'cancel' ? two : one,
      approved,
    };
  }

  // Break caught: a cancellation that leaves a receipt behind it (a run cancelled with a rider holding its load) or a receipt that lands on a cancelled run.
  // AC-SLICE-002-57: clause: a cancellation invalidates the pending receipt of an approved load.
  it('cancels the run when the cancellation reached it first, and refuses the receipt with nothing recorded', async () => {
    const { cancelled, received, approved } = await raced('cancel');
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(received.status, received.text).toBeGreaterThanOrEqual(400);
    expect(received.status, received.text).toBeLessThan(500);
    const run = approved.ready.run.id;
    expect(await runState(run)).toBe('CANCELLED');
    expect(await receiptsOf(run)).toHaveLength(0);
    expect(await custodyOf(run)).toHaveLength(0);
    expect((await approvalState(approved.approval))?.state).toBe('WITHDRAWN');
    expect(
      await rows(
        `select 1 from delivery_stop where delivery_run_id = $1 and skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED' and skip_snapshot ? 'accounted_reference'`,
        [run],
      ),
    ).toHaveLength(2);
  });

  // Break caught: a receipt followed by a cancellation that takes the received load off the run, instead of a recall.
  // AC-SLICE-002-57: clause: if the receipt succeeded first, the recall applies and not the cancellation.
  it('keeps the receipt when it reached the run first, and refuses the cancellation: a received load is recalled', async () => {
    const { cancelled, received, approved } = await raced('receipt');
    expect(received.status, received.text).toBe(200);
    expect(cancelled.status, cancelled.text).toBe(409);
    const run = approved.ready.run.id;
    expect(await runState(run)).toBe('DISPATCHED');
    expect((await receiptsOf(run)).map((row) => row.state)).toEqual(['ACTIVE']);
    expect((await approvalState(approved.approval))?.state).toBe('RECEIVED');
    expect(
      await rows(`select 1 from delivery_stop where delivery_run_id = $1 and state <> 'PENDING'`, [
        run,
      ]),
    ).toHaveLength(0);
  });
});

describe('an addition or a withdrawal and the receipt of the same load (X39, X43)', () => {
  /** One more parcel for the draft, a new order of the hub. */
  async function extra(): Promise<string> {
    const [order] = await doorstepOrders(routes, vendor, days, [
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    return order ?? '';
  }

  async function raced(
    first: 'act' | 'receipt',
    kind: 'add' | 'withdraw',
  ): Promise<{ act: TestResponse; receipt: TestResponse; approved: Approved }> {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const added = kind === 'add' ? await extra() : '';
    const staffEtag = (await staffReads(approver, ready.run.id)).etag;
    const riderEtag = (await riderReads(ready.rider, ready.run.id)).etag;
    const act = (): Promise<TestResponse> =>
      kind === 'add'
        ? officer.client.post(
            `${RUNS}/${ready.run.id}/add-stops`,
            { order_ids: [added] },
            { origin: OPS, headers: { 'If-Match': staffEtag, 'Idempotency-Key': randomUUID() } },
          )
        : approver.client.post(
            `${RUNS}/${ready.run.id}/withdraw-approval`,
            { reason: 'Loading is delayed' },
            { origin: OPS, headers: { 'If-Match': staffEtag, 'Idempotency-Key': randomUUID() } },
          );
    const receive = (): Promise<TestResponse> =>
      ready.rider.client.post(
        `${RUNS}/${ready.run.id}/acknowledge-load`,
        { approval_id: approved.approval, review_token: approved.token },
        { headers: { 'If-Match': riderEtag } },
      );
    const [one, two] =
      first === 'act'
        ? await queued(ready.run.id, act, receive)
        : await queued(ready.run.id, receive, act);
    return { act: first === 'act' ? one : two, receipt: first === 'act' ? two : one, approved };
  }

  for (const kind of ['add', 'withdraw'] as const) {
    // Break caught: an approval that survives the edit it was made before, so that the rider receives a load nobody approved; or an edit of a load already received.
    it(`ends the approval when the ${kind === 'add' ? 'addition' : 'withdrawal'} reached the run first, and the receipt is refused`, async () => {
      const { act, receipt, approved } = await raced('act', kind);
      expect(act.status, act.text).toBe(200);
      expect(receipt.status, receipt.text).toBe(409);
      const run = approved.ready.run.id;
      expect(await runState(run)).toBe('DRAFT');
      expect(await receiptsOf(run)).toHaveLength(0);
      expect((await approvalState(approved.approval))?.state).toBe('WITHDRAWN');
    });

    it(`leaves the load received when the receipt reached the run first, and the ${kind === 'add' ? 'addition' : 'withdrawal'} is refused`, async () => {
      const { act, receipt, approved } = await raced('receipt', kind);
      expect(receipt.status, receipt.text).toBe(200);
      expect(act.status, act.text).toBe(409);
      const run = approved.ready.run.id;
      expect(await runState(run)).toBe('DISPATCHED');
      expect((await receiptsOf(run)).map((row) => row.state)).toEqual(['ACTIVE']);
      expect(
        await rows(`select 1 from delivery_stop where delivery_run_id = $1`, [run]),
      ).toHaveLength(2);
    });
  }
});

describe('a report and the receipt of the same load (A1)', () => {
  async function raced(first: 'report' | 'receipt') {
    const approved = await approvedRun(2);
    const { ready } = approved;
    const lost = ready.orders[1] ?? '';
    const staffEtag = (await staffReads(approver, ready.run.id)).etag;
    const report = (): Promise<TestResponse> =>
      reports(ready.rider, ready.run.id, {
        approval_id: approved.approval,
        kind: 'MISSING',
        order_id: lost,
      });
    const receive = (): Promise<TestResponse> =>
      recorded(approver, approved, {}, { etag: staffEtag });
    const [one, two] =
      first === 'report'
        ? await queued(ready.run.id, report, receive)
        : await queued(ready.run.id, receive, report);
    return {
      report: first === 'report' ? one : two,
      receipt: first === 'report' ? two : one,
      approved,
    };
  }

  // Break caught: a receipt that lands on a load whose approval the rider's report has already ended, or a report that withdraws an approval already consumed.
  it('ends the approval when the report reached the run first, and the receipt is refused', async () => {
    const { report, receipt, approved } = await raced('report');
    expect(report.status, report.text).toBe(201);
    expect(receipt.status, receipt.text).toBe(409);
    expect(await receiptsOf(approved.ready.run.id)).toHaveLength(0);
    expect((await approvalState(approved.approval))?.ended_cause).toBe('LOAD_DISCREPANCY');
  });

  it('keeps the receipt when it reached the run first, and tells the report it was received, so that the rider disputes the receipt instead', async () => {
    const { report, receipt, approved } = await raced('receipt');
    expect(receipt.status, receipt.text).toBe(200);
    expect(report.status, report.text).toBe(409);
    expect((report.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'approval_received',
    );
    const { ready } = approved;
    expect((await receiptsOf(ready.run.id)).map((row) => row.state)).toEqual(['ACTIVE']);
    expect(
      await rows(`select 1 from delivery_load_discrepancy where delivery_run_id = $1`, [
        ready.run.id,
      ]),
    ).toHaveLength(0);
    // The genuine dispute of the receipt is made by naming it.
    const receiptId = (receipt.json() as RunFacts).receipt?.id ?? '';
    const dispute = await reports(ready.rider, ready.run.id, {
      receipt_id: receiptId,
      kind: 'MISSING',
      order_id: ready.orders[1],
    });
    expect(dispute.status, dispute.text).toBe(201);
  });
});

describe('a start that waited for the run’s lock judges the day when it is let through (A8)', () => {
  /** The day the hub is on, as the database tells it; a test moves it with the function and puts it back. */
  const acting = async (days_: number): Promise<void> => {
    await routes.admin.query(
      `create or replace function melarc.accra_today() returns date language sql volatile set search_path = pg_catalog, pg_temp as
       $f$ select ((pg_catalog.clock_timestamp() at time zone 'Africa/Accra')::date + ${String(days_)}) $f$`,
    );
  };

  // Break caught: a start judged on the day its request arrived: a rider held at the lock across midnight departs on a day that is no longer the run's, or one that is closed for the day.
  it('refuses a start that crossed midnight while it waited, sends nothing, and starts on the same run once the day is its own again', async () => {
    const { approved } = await (async () => {
      const made = await approvedRun(2);
      const done = await acknowledged(made.ready.rider, made);
      expect(done.status, done.text).toBe(200);
      return { approved: made };
    })();
    const { ready } = approved;
    const etag = (await riderReads(ready.rider, ready.run.id)).etag;
    try {
      // The start is queued behind the lock; midnight passes while it waits (the day the database tells moves on by one); the lock is let go.
      const [started] = await queuedAll(
        ready.run.id,
        [() => starts(ready.rider, ready.run.id, etag)],
        () => acting(1),
      );
      expect(started?.status, started?.text).toBe(422);
      const told = started?.json() as { code: string; details?: { rule?: string } };
      expect(told.code).toBe('SERVICE_DATE_NOT_PERMITTED');
      expect(told.details?.rule).toBe('service_date_passed');
    } finally {
      await acting(0);
    }
    expect(await runState(ready.run.id)).toBe('DISPATCHED');
    expect(
      await rows(
        `select 1 from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 and p.departed_at is not null`,
        [ready.run.id],
      ),
    ).toHaveLength(0);
    expect(
      (
        await rows(
          `select 1 from audit_event where event_code = 'dispatch.run.started' and object_id = $1`,
          [ready.run.id],
        )
      ).length,
    ).toBe(0);
    // The day is the run's again: the same rider starts it, once, and the orders go out.
    const fresh = await starts(ready.rider, ready.run.id);
    expect(fresh.status, fresh.text).toBe(200);
    expect(await runState(ready.run.id)).toBe('IN_PROGRESS');
    expect(
      (
        await rows(
          `select 1 from audit_event where event_code = 'dispatch.run.started' and object_id = $1`,
          [ready.run.id],
        )
      ).length,
    ).toBe(1);
    const again = await starts(ready.rider, ready.run.id);
    expect(again.status, again.text).toBe(409);
  });
});
