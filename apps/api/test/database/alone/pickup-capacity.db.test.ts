// Runs alone: it measures time, so it must have the machine to itself; and it is skipped unless MELARC_BENCHMARK=1.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { environmentRecord } from '../../../src/tools/benchmark/argon2-benchmark.js';
import { stageResult, type StageResult } from '../../../src/tools/benchmark/capacity-model.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../../src/tools/seed/hub-configuration.js';
import { handOver } from '../support/handed-over.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { insertPickupRequest, pickupRequestRow } from '../support/pickups.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * The capacity measurement of the pickup and hub slice (S1.54; OBSERVABILITY_AND_RECOVERY.md sections 5.1 to 5.5a; the tool of SLICE-000, `capacity-benchmark.db.test.ts`): what the paged lists, an itemization and the
 * hub's queue of runs take on this machine, at **development scale**, labelled so. `MELARC_BENCHMARK=1` runs it and `MELARC_BENCHMARK_OUTPUT=<file>` names where the figures are written as JSON; without the first it is
 * skipped. It asserts only that the measurement is sound (every request answered, none lost to the harness), **never a speed**, and it proposes and changes no setting.
 *
 * **What is measured, and how.** The application as the database tests run it (the real application over real HTTP on a pool of one, with the runtime login) on a real PostgreSQL on the same machine, so the figures
 * carry the cost of the test harness's own process and are an upper bound of the server's own time; they are **not** the compiled process of the SLICE-000 measurement and are not comparable with its sign-in figures.
 * A session is allowed 120 requests a minute, so the reads are spread over sixteen officers, as the people of a hub are. The sizes are those of a development database: the rows a run of the suites can make in a few minutes (`REQUESTS`, `INTAKE_RUNS`), not the sizes of the launch capacity assumptions of section 5.2, which are G2's.
 *
 * **What is not measured, and why.** The evidence burst needs the object store the launch uses (a stand-in of the store would measure the stand-in); the rider's reconnect after a day offline needs the Rider app
 * (SLICE-016); both are named in the report as not measured. A sign-in's cost is SLICE-000's.
 */

const ENABLED = process.env.MELARC_BENCHMARK === '1';
const OUTPUT = process.env.MELARC_BENCHMARK_OUTPUT;
const REQUESTS = 2_000;
const READS = 150;
const CONCURRENT = 8;
const INTAKE_RUNS = 6;
const ITEMIZATIONS = 10;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
const report: Record<string, unknown> = {};

beforeAll(async () => {
  if (!ENABLED) return;
  routes = await startVendorRoutes({
    env: { DATABASE_STATEMENT_TIMEOUT_MS: '25000', DATABASE_TRANSACTION_TIMEOUT_MS: '30000' },
  });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  // The seed holds no zone alias (OB-S1-02): the address of an order is placed by one the measurement arranges, as the database tests of the orders do.
  const zone = SERVICE_ZONES.find((each) => each.serviceArea === 'ACCRA_TEMA');
  if (zone === undefined) throw new Error('the seed has the zones the measurement uses');
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'madina', 'AREA')`,
    [randomUUID(), HUB_A, zone.id],
  );
  officer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  report.environment = environmentRecord();
  report.postgres = (await routes.admin.query<{ version: string }>('select version()')).rows[0]
    ?.version;
}, 600_000);

afterAll(async () => {
  if (OUTPUT !== undefined && ENABLED) writeFileSync(OUTPUT, JSON.stringify(report, null, 2));
  if (ENABLED) await routes.stop();
});

/** The officer whose turn it is: the reads go round them. */
function actorAt(actors: readonly Actor[], turn: number): Actor {
  const found = actors[turn % actors.length];
  if (found === undefined) throw new Error('no officer');
  return found;
}

/** One read, timed, and the answer it was given. */
async function timed(
  actor: Actor,
  url: string,
): Promise<{ ms: number; status: number; bytes: number }> {
  const started = performance.now();
  const answer = await actor.client.get(url);
  return { ms: performance.now() - started, status: answer.status, bytes: answer.text.length };
}

/** `count` reads one at a time, then `count` reads `width` at a time, each a stage of the model of SLICE-000. */
async function stages(
  actors: readonly Actor[],
  url: string,
  count: number,
): Promise<{ sequential: StageResult; concurrent: StageResult; bytes: number }> {
  const answers: number[] = [];
  let bytes = 0;
  let refused = 0;
  const first = performance.now();
  const statuses = new Map<number, number>();
  for (let at = 0; at < count; at += 1) {
    const one = await timed(actorAt(actors, at), url);
    if (one.status === 200) {
      answers.push(one.ms);
      bytes = one.bytes;
    } else {
      refused += 1;
      statuses.set(one.status, (statuses.get(one.status) ?? 0) + 1);
    }
  }
  if (refused > 0) {
    throw new Error(
      `${url}: ${String(refused)} reads were not answered 200: ${JSON.stringify([...statuses])}`,
    );
  }
  const sequential = stageResult(1, answers, performance.now() - first, refused);
  const concurrentAnswers: number[] = [];
  let concurrentRefused = 0;
  const second = performance.now();
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENT }, async (_, lane) => {
      while (next < count) {
        next += 1;
        const one = await timed(actorAt(actors, lane + next), url);
        if (one.status === 200) concurrentAnswers.push(one.ms);
        else concurrentRefused += 1;
      }
    }),
  );
  return {
    sequential,
    concurrent: stageResult(
      CONCURRENT,
      concurrentAnswers,
      performance.now() - second,
      concurrentRefused,
    ),
    bytes,
  };
}

describe.skipIf(!ENABLED)(
  'the capacity of the pickup and hub slice, at development scale (S1.54)',
  () => {
    it('measures the paged lists of requests, with the queue counts, at the size of a development database', async () => {
      const watchers: Actor[] = [];
      for (let each = 0; each < 16; each += 1) {
        watchers.push(await routes.actor(BUNDLE_IDS.seniorOps, HUB_A));
      }
      for (let each = 0; each < REQUESTS; each += 1) {
        await insertPickupRequest(
          routes.admin,
          pickupRequestRow(vendor.row.organizationId, HUB_A, {
            state: each % 3 === 0 ? 'CANCELLED' : 'CONFIRMED',
            serviceDate: days.day,
          }),
        );
      }
      const first = await stages(watchers, `${API}/pickup-requests?page_size=50`, READS);
      // A page far down the list: the token of the fortieth page.
      let token: string | null = null;
      for (let page = 0; page < 39; page += 1) {
        const read: TestResponse | undefined = await watchers[0]?.client.get(
          `${API}/pickup-requests?page_size=50${token === null ? '' : `&page_token=${encodeURIComponent(token)}`}`,
        );
        token = (read?.json() as { next_page_token: string | null }).next_page_token;
        if (token === null) break;
      }
      const deep = await stages(
        watchers,
        `${API}/pickup-requests?page_size=50${token === null ? '' : `&page_token=${encodeURIComponent(token)}`}`,
        READS,
      );
      const confirmedOnly = await stages(
        watchers,
        `${API}/pickup-requests?page_size=50&state=CONFIRMED`,
        READS,
      );
      const summary = await stages(watchers, `${API}/ops/queue-summary`, READS);
      report.pickupRequests = { rows: REQUESTS, first, deep, confirmedOnly, queueSummary: summary };
      for (const each of [first, deep, confirmedOnly, summary]) {
        expect(each.sequential.refused).toBe(0);
        expect(each.concurrent.refused).toBe(0);
      }
    }, 900_000);

    it('measures the receiving queue by run and the vendors of a run, over handed-over runs', async () => {
      for (let each = 0; each < INTAKE_RUNS; each += 1) {
        await handOver(routes, vendor, days, { collected: [3, 3, 3, 3, 3], photos: false });
      }
      const readers: Actor[] = [];
      for (let each = 0; each < 16; each += 1) {
        readers.push(await routes.actor(BUNDLE_IDS.seniorOps, HUB_A));
      }
      const queue = await stages(readers, `${API}/receiving-runs`, READS);
      const intakes = await stages(readers, `${API}/hub-intakes?page_size=50`, READS);
      report.receiving = { runs: INTAKE_RUNS, intakesPerRun: 5, queue, intakes };
      for (const each of [queue, intakes]) {
        expect(each.sequential.refused).toBe(0);
        expect(each.concurrent.refused).toBe(0);
      }
    }, 900_000);

    it('measures an itemization, from the check of the price to the saved order', async () => {
      const previews: number[] = [];
      const saves: number[] = [];
      for (let each = 0; each < ITEMIZATIONS; each += 1) {
        const done = await handOver(routes, vendor, days, { collected: [1], photos: true });
        const intakeId = done.intakes[0]?.id ?? '';
        await routes.admin.query(
          `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = $2 where pickup_stop_id = $1`,
          [done.run.stops[0]?.id, new Date(Date.now() - 3 * 60 * 60 * 1000)],
        );
        const intake = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
        const parcel = (intake.json() as { parcels: { id: string }[] }).parcels[0];
        const finished = await officer.client.post(
          `${API}/hub-intakes/${intakeId}/check-in`,
          { all_arrived: true, confirmed_count: 1 },
          {
            origin: OPS,
            headers: { 'If-Match': intake.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
          },
        );
        expect(finished.status, finished.text).toBe(200);
        const sent = {
          parcel_id: parcel?.id,
          recipient: {
            name: 'Ama Mensah',
            phone: '024 123 4567',
            location: { address: '12 Madina Estate, near the market' },
          },
          size_class: 'SMALL',
        };
        const started = performance.now();
        const preview = await officer.client.post(
          `${API}/hub-intakes/${intakeId}/orders/preview`,
          sent,
          {
            origin: OPS,
          },
        );
        previews.push(performance.now() - started);
        expect(preview.status, preview.text).toBe(200);
        const after = await officer.client.get(`${API}/hub-intakes/${intakeId}`);
        const savedAt = performance.now();
        const made = await officer.client.post(
          `${API}/hub-intakes/${intakeId}/orders`,
          { ...sent, reviewed_terms: (preview.json() as { terms_token: string }).terms_token },
          {
            origin: OPS,
            headers: { 'If-Match': after.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
          },
        );
        saves.push(performance.now() - savedAt);
        expect(made.status, made.text).toBe(201);
      }
      report.itemization = {
        runs: ITEMIZATIONS,
        preview: stageResult(
          1,
          previews,
          previews.reduce((a, b) => a + b, 0),
          0,
        ),
        save: stageResult(
          1,
          saves,
          saves.reduce((a, b) => a + b, 0),
          0,
        ),
      };
      expect(previews).toHaveLength(ITEMIZATIONS);
      expect(saves).toHaveLength(ITEMIZATIONS);
    }, 900_000);

    it('records what it did not measure, and why', () => {
      report.notMeasured = [
        'The evidence burst: it needs the object store the launch uses, and a stand-in of the store would measure the stand-in (the launch store is G2).',
        'The rider reconnect after a day offline: it needs the Rider app (SLICE-016); the sign-in it ends with is measured by SLICE-000 (S0.65).',
        'The launch sizes of OBSERVABILITY_AND_RECOVERY.md section 5.2: release capacity is G2.',
      ];
      expect((report.notMeasured as string[]).length).toBe(3);
    });
  },
);

describe.skipIf(ENABLED)('the capacity measurement of the pickup and hub slice', () => {
  // The measurement runs on request and is not a speed test: skipped, it says so.
  it('is run with MELARC_BENCHMARK=1 and asserts no speed', () => {
    expect(ENABLED).toBe(false);
  });
});
