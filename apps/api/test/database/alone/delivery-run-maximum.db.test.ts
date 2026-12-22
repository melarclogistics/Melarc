// Runs alone: it builds a run of the largest size (`MAX_RUN_ORDERS`, 64 parcels) and a run of one, approves and receives each several times and reports their times and statements, which the load of other files would stretch.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MAX_RUN_ORDERS } from '../../../src/dispatch/delivery-run-schemas.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from '../support/load-approvals.js';
import {
  acknowledges,
  approvedLoad,
  riderReads,
  staffReads,
  type RunFacts,
} from '../support/load-receipts.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import {
  capturingStatements,
  countsOf,
  describeCounts,
  describeSamples,
  numberFromEnvironment,
  type StatementCounts,
} from '../support/measurement.js';
import { runEffectsOf } from '../support/negative-access.js';
import { liftProviderCeiling } from '../support/provider-ceiling.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from '../support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part E, item 5 (the owner's order of 21 December 2026): **the run of the largest size against a run of one**, for the approval and the receipt, through the real routes. What must hold at both sizes is
 * asserted; the times are **reported one by one, never as a percentile** (the targets of OBSERVABILITY_AND_RECOVERY.md section 5.1 are 95th percentiles, which a handful of observations cannot establish) and **are this machine's**.
 *
 * - **The size** is the documented maximum (`MAX_RUN_ORDERS`, a technical bound and never a rider's capacity, D-02-24) unless `MELARC_MAX_RUN_PARCELS` says another (a quick look on a small machine: `8`); the number of samples
 *   of the approval (`MELARC_MAX_RUN_APPROVAL_SAMPLES`, 5) and of the receipt (`MELARC_MAX_RUN_RECEIPT_SAMPLES`, 3; a receipt is made once for a run, so each sample is a run of its own) are parameters too.
 * - **Statements** are what the application's login sent while the request ran, counted by the work-shape of the kit and grouped by transaction (`support/measurement.ts`): the act's own, the authentication of the session
 *   and **the incidental session write** that records activity only where the session last wrote more than the coalescing window ago (30 s), which is counted apart. Each size is measured with that write due and with
 *   it not due, so both are told. The count must not depend on the number of parcels (`delivery-run-approval.db.test.ts` holds the approval's total at 64 against 1 on a pull request; this file holds the receipt's too, and
 *   the parts).
 * - **Atomicity**: a receipt whose last write fails (the cash expected of a parcel) leaves nothing, and the same request made again is received whole; **stale list revalidation**: an approval asked with the review token of
 *   an old read is refused (`facts_changed`) and writes nothing, and a fresh read is approved; **no dropped stop**: every parcel is in the approval, the receipt, the expected cash and the assigned orders; **one refusal
 *   attempt and its `dispatch.run.rollback` event** for each refused approval however many parcels fail, and none for a stored answer told again.
 * - **The limits** are the performance catalogue's: a normal connected action 3 seconds, a critical write 5 seconds (`approveDeliveryRunLoad` and `acknowledgeDeliveryRunLoad` are `CRITICAL_WRITE`, `getDeliveryRun`
 *   is `NORMAL`: OBSERVABILITY_AND_RECOVERY.md section 5.3). No time is asserted, no timeout is raised and nothing is retried: a sample over its limit is a finding.
 *
 * Run it (the documented size, on a machine with nothing else running): `pnpm --filter @melarc/api exec vitest run --project database-alone test/database/alone/delivery-run-maximum.db.test.ts`.
 */
const NORMAL_MS = 3_000;
const CRITICAL_MS = 5_000;
const MAX = numberFromEnvironment('MELARC_MAX_RUN_PARCELS', MAX_RUN_ORDERS);
const APPROVAL_SAMPLES = numberFromEnvironment('MELARC_MAX_RUN_APPROVAL_SAMPLES', 5);
const RECEIPT_SAMPLES = numberFromEnvironment('MELARC_MAX_RUN_RECEIPT_SAMPLES', 3);
const SIZES = MAX <= 1 ? [1] : [1, MAX];
const RUNS = `${API}/delivery-runs`;
const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: Parameters<typeof loadArrangements>[1];
let senior: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
}, 600_000);

afterAll(async () => {
  await routes.stop();
});

/** What one size came to: every sample, in the order taken, with the statements of each. */
interface SizeReport {
  readonly size: number;
  read: number[];
  approve: number[];
  approveCounts: StatementCounts[];
  withdraw: number[];
  receipt: number[];
  receiptCounts: StatementCounts[];
  refused: StatementCounts[];
  stale: StatementCounts[];
}
const reports = new Map<number, SizeReport>();

interface Problem {
  readonly code: string;
  readonly details?: {
    rule?: string;
    violations?: { rule: string; stop_id?: string; order_id?: string }[];
  };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;

/** The request, timed from where it is sent to where its answer is read, with every statement the login sent meanwhile. */
async function measuring(
  work: () => Promise<TestResponse>,
): Promise<{ response: TestResponse; milliseconds: number; counts: StatementCounts }> {
  let milliseconds = Number.NaN;
  const { result, statements } = await capturingStatements(async () => {
    const started = performance.now();
    const response = await work();
    milliseconds = performance.now() - started;
    return response;
  });
  return { response: result, milliseconds, counts: countsOf(statements) };
}

/**
 * The session's activity as the request meets it: just written (the request has no activity to record) or last written longer ago than the coalescing window (30 s) and still well inside any idle limit (the request
 * records it). The arrangement of a test, made as the administrator, as `delivery-run-approval.db.test.ts` makes it.
 */
async function activity(principal: string, due: boolean): Promise<void> {
  // The guard of a session refuses to move its activity back (a request never does), and its row never has activity before its issue: the session is aged whole, past the guard, as the administrator, so
  // that its last activity is a session's that has not written for more than the coalescing window.
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(
      `update session
          set issued_at = case when $2::boolean then issued_at - interval '2 minutes' else issued_at end,
              expires_at = case when $2::boolean then expires_at - interval '2 minutes' else expires_at end,
              last_activity_at = clock_timestamp() - case when $2::boolean then interval '45 seconds' else interval '0 seconds' end
        where principal_id = $1 and terminated_at is null`,
      [principal, due],
    );
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

const approveRoute = (
  runId: string,
  token: string,
  etag: string,
  key: string = randomUUID(),
): Promise<TestResponse> =>
  approver.client.post(
    `${RUNS}/${runId}/approve-load`,
    { review_token: token },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
  );

const withdrawRoute = (runId: string, etag: string): Promise<TestResponse> =>
  approver.client.post(
    `${RUNS}/${runId}/withdraw-approval`,
    { reason: 'Withdrawn to be approved again' },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );

const count = async (text: string, values: unknown[]): Promise<number> =>
  Number((await routes.rows<{ n: string }>(text, values))[0]?.n);

const attemptsOf = (run: string): Promise<number> =>
  count(`select count(*) as n from delivery_run_approval_attempt where delivery_run_id = $1`, [
    run,
  ]);
const rollbackEventsOf = (run: string): Promise<number> =>
  count(
    `select count(*) as n from audit_event where event_code = 'dispatch.run.rollback' and object_id = $1`,
    [run],
  );

/** What a run holds of itself, without the places every act writes beside it (the stored answers, the ledger): the run's own rows and the state of its parcels. */
const ownEffectsOf = async (run: string): Promise<Record<string, number | string>> =>
  Object.fromEntries(
    Object.entries(await runEffectsOf(routes, run)).filter(([name]) => !name.startsWith('all ')),
  );

/**
 * A released run of `size` parcels, each confirmed by its rider on the day. **Each run is arranged by an officer of its own**: a session may make 120 requests in a minute (`429` past that), and the arrangement of a
 * run of the largest size reads each of its parcels' records once as the officer, so that three such runs in a minute would be refused to one officer's session and not to the act this file measures.
 */
const inRun = async (size: number): Promise<Ready> => {
  const arranging = loadArrangements(
    routes,
    vendor,
    days,
    await routes.actor(BUNDLE_IDS.opsStaff, HUB_A),
  );
  return arranging.confirmedRun(
    Array.from({ length: size }, () => arranging.parcel(recipientPays)),
  );
};

describe.each(SIZES)('a run of %i parcel(s)', (size) => {
  const report: SizeReport = {
    size,
    read: [],
    approve: [],
    approveCounts: [],
    withdraw: [],
    receipt: [],
    receiptCounts: [],
    refused: [],
    stale: [],
  };
  reports.set(size, report);
  let approvalRun: Ready | undefined;

  // Break caught: a judgement that grows with the parcels (a statement for each, a read of the cards for each), an approval that drops a parcel, or a withdrawal that leaves one.
  it('is approved and withdrawn again and again, every parcel in each approval, the same statements whatever the size', async () => {
    const ready = await inRun(size);
    approvalRun = ready;
    for (let each = 0; each < APPROVAL_SAMPLES; each += 1) {
      const started = performance.now();
      const shown = await staffReads(approver, ready.run.id);
      report.read.push(performance.now() - started);
      // The even samples have no activity to record, the odd ones have: both are told.
      await activity(approver.identity.id, each % 2 === 1);
      const approved = await measuring(() =>
        approveRoute(ready.run.id, shown.run.review_token ?? '', shown.etag),
      );
      expect(approved.response.status, approved.response.text).toBe(200);
      const parcels = (approved.response.json() as { approval: { parcels: unknown[] } }).approval
        .parcels;
      expect(parcels, 'every parcel is in the approval').toHaveLength(size);
      report.approve.push(approved.milliseconds);
      report.approveCounts.push(approved.counts);
      const standing = await staffReads(approver, ready.run.id);
      const withdrawn = await measuring(() => withdrawRoute(ready.run.id, standing.etag));
      expect(withdrawn.response.status, withdrawn.response.text).toBe(200);
      report.withdraw.push(withdrawn.milliseconds);
    }
    const state = (
      await routes.rows<{ state: string; n: string }>(
        `select a.state, count(*) as n from delivery_run_approval a where a.delivery_run_id = $1 group by a.state`,
        [ready.run.id],
      )
    ).map((row) => `${row.state}:${row.n}`);
    expect(state, 'each approval was withdrawn: none is left live').toEqual([
      `WITHDRAWN:${String(APPROVAL_SAMPLES)}`,
    ]);
  }, 900_000);

  // Break caught: an approval of an old list taken as of the facts now (a parcel the officer never saw), or a refusal that writes anything.
  it('refuses an approval asked with the token of an old list, writing nothing, and approves the list read again', async () => {
    const ready = approvalRun;
    if (ready === undefined) throw new Error('the approval run was not made');
    const shown = await staffReads(approver, ready.run.id);
    const last = ready.orders.at(-1) ?? '';
    // The amount a recipient owes moves on the last parcel, as an approved change of payer would move it, with the stops as they were.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set payer_allocation = jsonb_set(jsonb_set(payer_allocation, '{recipient_minor}', '0'), '{sender_minor}', (payer_allocation ->> 'recipient_minor')::jsonb) where id = $1`,
        [last],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const before = await ownEffectsOf(ready.run.id);
    await activity(approver.identity.id, false);
    const stale = await measuring(() =>
      approveRoute(ready.run.id, shown.run.review_token ?? '', shown.etag),
    );
    expect(stale.response.status, stale.response.text).toBe(409);
    expect(problem(stale.response).details?.rule).toBe('facts_changed');
    expect(await ownEffectsOf(ready.run.id), 'the stale request wrote nothing').toEqual(before);
    report.stale.push(stale.counts);
    const fresh = await staffReads(approver, ready.run.id);
    expect(fresh.run.review_token).not.toBe(shown.run.review_token);
    const done = await approveRoute(ready.run.id, fresh.run.review_token ?? '', fresh.etag);
    expect(done.status, done.text).toBe(200);
  }, 300_000);

  // Break caught: a refusal that writes an attempt for each parcel that fails, or a second event, or an attempt again for the stored answer told once more.
  it('refuses a list of parcels nobody has called with one attempt and one rollback event, and none again for the answer told once more', async () => {
    const ready = await releasedRun(Array.from({ length: size }, () => parcel(recipientPays)));
    const key = randomUUID();
    const shown = await staffReads(approver, ready.run.id);
    await activity(approver.identity.id, false);
    const first = await measuring(() =>
      approveRoute(ready.run.id, shown.run.review_token ?? '', shown.etag, key),
    );
    expect(problem(first.response).code, first.response.text).toBe('DISPATCH_NOT_CLEARED');
    const violations = problem(first.response).details?.violations ?? [];
    expect(new Set(violations.map((each) => each.rule))).toEqual(new Set(['not_called']));
    const named = violations.flatMap((each) => each.stop_id ?? each.order_id ?? []);
    if (named.length > 0) {
      expect(new Set(named).size, 'every parcel that fails is told, none is dropped').toBe(size);
    }
    expect(await attemptsOf(ready.run.id), 'one attempt however many parcels fail').toBe(1);
    expect(await rollbackEventsOf(ready.run.id)).toBe(1);
    report.refused.push(first.counts);
    const told = await approveRoute(ready.run.id, shown.run.review_token ?? '', shown.etag, key);
    expect(problem(told).code).toBe('DISPATCH_NOT_CLEARED');
    expect(await attemptsOf(ready.run.id), 'the stored refusal told again writes none').toBe(1);
    expect(await rollbackEventsOf(ready.run.id)).toBe(1);
    const another = await staffReads(approver, ready.run.id);
    const again = await approveRoute(ready.run.id, another.run.review_token ?? '', another.etag);
    expect(problem(again).code).toBe('DISPATCH_NOT_CLEARED');
    expect(await attemptsOf(ready.run.id), 'a new request is a refusal of its own').toBe(2);
    expect(await rollbackEventsOf(ready.run.id)).toBe(2);
  }, 300_000);

  // Break caught: a receipt that is not all or none (a run dispatched with some parcels' cash expected, or an approval spent by a receipt that failed), a statement for each parcel, or a parcel dropped from the receipt.
  it('is received whole or not at all, with every parcel, and the same statements whatever the size', async () => {
    for (let each = 0; each < RECEIPT_SAMPLES; each += 1) {
      const ready = await inRun(size);
      const approved = await approvedLoad(ready, approver, senior);
      const body = { approval_id: approved.approval, review_token: approved.token };
      if (each === 0) {
        // The last thing the receipt writes fails: the transaction rolls back whole, and the same request made again is received.
        const before = await runEffectsOf(routes, ready.run.id);
        const etag = (await riderReads(ready.rider, ready.run.id)).etag;
        const broken = await routes.kit.admin.breakWrites('rider_cash_custody');
        let failed: TestResponse;
        try {
          failed = await acknowledges(ready.rider, ready.run.id, body, etag);
        } finally {
          await broken.mend();
        }
        expect(failed.status, failed.text).toBeGreaterThanOrEqual(500);
        expect(await runEffectsOf(routes, ready.run.id), 'nothing of it was kept').toEqual(before);
      }
      const etag = (await riderReads(ready.rider, ready.run.id)).etag;
      await activity(ready.rider.id, each % 2 === 1);
      const received = await measuring(() => acknowledges(ready.rider, ready.run.id, body, etag));
      expect(received.response.status, received.response.text).toBe(200);
      const run = received.response.json() as RunFacts;
      expect(run.state).toBe('DISPATCHED');
      expect(run.receipt?.parcel_count, 'every parcel is in the receipt').toBe(size);
      expect(
        await count(
          `select count(*) as n from rider_cash_custody where delivery_run_id = $1 and state = 'EXPECTED'`,
          [ready.run.id],
        ),
        'the cash of every parcel is expected, once',
      ).toBe(size);
      expect(
        await count(
          `select count(*) as n from "order" where id = any($1::uuid[]) and fulfilment_state = 'ASSIGNED'`,
          [ready.orders],
        ),
        'every order is assigned',
      ).toBe(size);
      expect(
        await count(
          `select count(*) as n from delivery_stop where delivery_run_id = $1 and state = 'PENDING' and released_at is null`,
          [ready.run.id],
        ),
        'no stop was dropped',
      ).toBe(size);
      expect(
        await count(
          `select count(*) as n from delivery_run_approval where delivery_run_id = $1 and state = 'RECEIVED'`,
          [ready.run.id],
        ),
        'the approval was consumed once',
      ).toBe(1);
      report.receipt.push(received.milliseconds);
      report.receiptCounts.push(received.counts);
    }
  }, 900_000);
});

describe('the run of one against the run of the largest size', () => {
  // Break caught: a statement for each parcel in the approval, its refusals or the receipt: the count at the largest size is the count at one, when the session's incidental write is set apart.
  it('sends the same statements at both sizes, and tells every sample against the limit of its class', () => {
    const lines: string[] = [];
    const sizes = [...reports.values()];
    for (const report of sizes) {
      lines.push(`--- a run of ${String(report.size)} parcel(s) ---`);
      lines.push(describeSamples('getDeliveryRun (staff, NORMAL)', report.read, NORMAL_MS));
      lines.push(
        describeSamples('approveDeliveryRunLoad (CRITICAL_WRITE)', report.approve, CRITICAL_MS),
      );
      lines.push(
        describeSamples(
          'withdrawDeliveryRunApproval (CRITICAL_WRITE)',
          report.withdraw,
          CRITICAL_MS,
        ),
      );
      lines.push(
        describeSamples('acknowledgeDeliveryRunLoad (CRITICAL_WRITE)', report.receipt, CRITICAL_MS),
      );
      report.approveCounts.forEach((counts, index) =>
        lines.push(`approval sample ${String(index + 1)}: ${describeCounts(counts)}`),
      );
      report.receiptCounts.forEach((counts, index) =>
        lines.push(`receipt sample ${String(index + 1)}: ${describeCounts(counts)}`),
      );
      report.refused.forEach((counts) => lines.push(`refused approval: ${describeCounts(counts)}`));
      report.stale.forEach((counts) =>
        lines.push(`approval of an old list: ${describeCounts(counts)}`),
      );
    }
    console.info(
      `1 against ${String(MAX)} parcels, this machine (${String(APPROVAL_SAMPLES)} approval samples and ${String(RECEIPT_SAMPLES)} receipt samples of each size):\n${lines.join('\n')}`,
    );
    const distinct = (values: readonly number[]): number[] => [...new Set(values)].toSorted();
    const pick = (read: (report: SizeReport) => readonly StatementCounts[]) =>
      sizes.flatMap((report) => read(report));
    // The request's own statements, with the incidental session write left out, are one number for every sample of both sizes.
    expect(
      distinct(pick((report) => report.approveCounts).map((each) => each.withoutActivity)),
      'an approval costs the same statements whatever the size',
    ).toHaveLength(1);
    expect(
      distinct(pick((report) => report.receiptCounts).map((each) => each.withoutActivity)),
      'a receipt costs the same statements whatever the size',
    ).toHaveLength(1);
    expect(
      distinct(pick((report) => report.refused).map((each) => each.withoutActivity)),
      'a refusal costs the same statements whatever the size',
    ).toHaveLength(1);
    expect(
      distinct(pick((report) => report.stale).map((each) => each.withoutActivity)),
      'a stale request costs the same statements whatever the size',
    ).toHaveLength(1);
    // The incidental write, where it is due, is one fixed number of statements; where it is not, none.
    for (const read of [
      (report: SizeReport) => report.approveCounts,
      (report: SizeReport) => report.receiptCounts,
    ]) {
      expect(
        distinct(
          pick(read)
            .map((each) => each.activity)
            .filter((each) => each > 0),
        ).length,
        'the activity write is the same statements each time it is made',
      ).toBeLessThanOrEqual(1);
    }
  });
});
