// Runs alone: it bounds an approval of a run at its largest size within the critical-write target of 5 seconds of wall-clock time.
// Functional half, which runs on a pull request: ../delivery-run-approval.db.test.ts (a run of sixty-four parcels approved in the statements a run of one takes; no time asserted).
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { Worker } from 'node:worker_threads';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from '../support/load-approvals.js';
import { liftProviderCeiling } from '../support/provider-ceiling.js';
import { manifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import { startVendorRoutes, type VendorRoutes } from '../support/vendor-routes.js';

/** OBSERVABILITY_AND_RECOVERY.md section 3: the critical-write target (p95). Unchanged by the repair pass of 15 December 2026. */
const CRITICAL_WRITE_MS = 5_000;
/** The approval is taken this many times on one run of sixty-four parcels, withdrawn between, and every sample is kept. */
const SAMPLES = 5;

let routes: VendorRoutes;
let approver: Actor;
let full: Ready;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  const days = await manifestDays(routes.admin);
  const vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  const { parcel, confirmedRun } = loadArrangements(routes, vendor, days, officer);
  full = await confirmedRun(Array.from({ length: 64 }, () => parcel()));
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Sample {
  readonly approveMs: number;
  readonly withdrawMs: number;
  /** The most sessions of the database that waited on a lock while the approval ran. */
  readonly lockWaiters: number;
}

/** Counts, every 20 ms, the sessions of this database waiting on a lock, until it is told to stop. */
async function watchLocks(): Promise<() => Promise<number>> {
  const probe = clientFor(routes.database.urlFor('postgres'));
  await probe.connect();
  let most = 0;
  const stopped = new AbortController();
  const loop = (async () => {
    while (!stopped.signal.aborted) {
      const waiting = await probe.query<{ n: string }>(
        `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      most = Math.max(most, Number(waiting.rows[0]?.n));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })();
  return async () => {
    stopped.abort();
    await loop;
    await probe.end();
    return most;
  };
}

async function sample(): Promise<Sample> {
  const read = await approver.client.get(`${API}/delivery-runs/${full.run.id}`);
  const reviewed = (read.json() as { review_token: string }).review_token;
  const stop = await watchLocks();
  const started = performance.now();
  const response = await approver.client.post(
    `${API}/delivery-runs/${full.run.id}/approve-load`,
    { review_token: reviewed },
    {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  const approveMs = performance.now() - started;
  const lockWaiters = await stop();
  expect(response.status, response.text).toBe(200);
  const standing = await approver.client.get(`${API}/delivery-runs/${full.run.id}`);
  const withdrawStarted = performance.now();
  const withdrawn = await approver.client.post(
    `${API}/delivery-runs/${full.run.id}/withdraw-approval`,
    { reason: 'Timed, and taken again' },
    {
      origin: OPS,
      headers: { 'If-Match': standing.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  const withdrawMs = performance.now() - withdrawStarted;
  expect(withdrawn.status, withdrawn.text).toBe(200);
  return { approveMs, withdrawMs, lockWaiters };
}

/** The judgement of the run on its own (what the approval spends in the database before it writes), as the owner, in a transaction that is rolled back. */
async function judgementMs(): Promise<{ facts: number; violations: number; token: number }> {
  const admin = clientFor(routes.database.urlFor('postgres'));
  await admin.connect();
  try {
    await admin.query('begin');
    await admin.query(
      `select set_config('melarc.principal_type', 'SYSTEM', true), set_config('melarc.task_capability', 'delivery_plan', true)`,
    );
    const timed = async (statement: string): Promise<number> => {
      const started = performance.now();
      await admin.query(statement, [full.run.id]);
      return performance.now() - started;
    };
    const facts = await timed(
      `select count(*) from melarc.load_parcel_facts($1::uuid, current_date)`,
    );
    const violations = await timed(
      `select count(*) from melarc.load_violations($1::uuid, '[]'::jsonb)`,
    );
    const token = await timed(
      `select melarc.load_review_token($1::uuid, current_date, (select assigned_rider_id from delivery_run where id = $1::uuid))`,
    );
    await admin.query('rollback');
    return { facts, violations, token };
  } finally {
    await admin.end();
  }
}

/** Busy threads on all but one core for as long as the returned function is not called: a machine that is doing other work. */
function loadTheMachine(): () => Promise<void> {
  const busy = Math.max(1, os.cpus().length - 1);
  const workers = Array.from(
    { length: busy },
    () =>
      new Worker('const end = Date.now() + 600000; while (Date.now() < end) {}', { eval: true }),
  );
  return async () => {
    await Promise.all(workers.map((worker) => worker.terminate()));
  };
}

const told = (samples: readonly Sample[]): string =>
  JSON.stringify(
    samples.map((s) => ({
      approve: Math.round(s.approveMs),
      withdraw: Math.round(s.withdrawMs),
      waiters: s.lockWaiters,
    })),
  );

describe('the approval of a run at its largest size', () => {
  // Break caught: a judgement that works parcel by parcel, reads a run's cards more often than its answer needs, or a lock held that makes it wait.
  it('answers within the critical-write target on every sample, waiting on no lock', async () => {
    const samples: Sample[] = [];
    for (let each = 0; each < SAMPLES; each += 1) samples.push(await sample());
    const where = await judgementMs();
    // Every sample is the evidence: a sample over the target is a finding, not a retry.
    console.info(
      `approval, 64 parcels, idle: ${told(samples)}; judgement in the database (ms): ${JSON.stringify({ facts: Math.round(where.facts), violations: Math.round(where.violations), token: Math.round(where.token) })}`,
    );
    for (const each of samples) {
      expect(each.approveMs).toBeLessThan(CRITICAL_WRITE_MS);
      expect(each.lockWaiters).toBe(0);
    }
  }, 120_000);

  // Reported, never excused: the same samples while another process keeps every core but one busy. The target does not move for it, and this test says
  // what the machine did; a sample over the target under load is a finding for the release, not a pass of the idle samples.
  it('reports its samples while the machine is busy', async () => {
    const release = loadTheMachine();
    const samples: Sample[] = [];
    try {
      for (let each = 0; each < SAMPLES; each += 1) samples.push(await sample());
    } finally {
      await release();
    }
    console.info(
      `approval, 64 parcels, machine busy (${String(Math.max(1, os.cpus().length - 1))} of ${String(os.cpus().length)} cores): ${told(samples)}`,
    );
    expect(samples).toHaveLength(SAMPLES);
    for (const each of samples) expect(each.lockWaiters).toBe(0);
  }, 240_000);
});
