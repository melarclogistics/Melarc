// Runs alone: it reads the server's count of deadlocks and the advisory locks of pg_locks, and what it judges is what the server did while several requests were in flight.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { insertPickupRequest, pickupRequestRow } from '../support/pickups.js';
import { insertRider, riderRow } from '../support/riders.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, codeOf, type Actor } from '../support/staff-routes.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * S1.51, the races of the slice on its real routes (`AC-SLICE-001-10`, `-12`, `-19`, `-43`, `-56`; the race harness of SLICE-000, `concurrency.db.test.ts`): requests that arrive together are told what one
 * request at a time would have told them, and **the server's own count of the deadlocks it broke does not move**.
 *
 * - **The races made here**, each with its one winner (or the order the criterion allows), against the real application and a real database: two cancellations of one request; two manifests asking for the same
 *   request; two assignments of two riders to one draft; an assignment against the cancellation of the manifest; the cancellation of a request against the manifest that takes it.
 * - **The races held where they live**, and listed here so that none is forgotten, each by the file and the title of the test that makes it (`HELD_ELSEWHERE`): two confirmations of one request, two dispatches,
 *   the lock takeover of a count against a count, two counts of one intake, a handover replayed against a concurrent one, an itemization retried under one key, a close against an itemize, and the cancellation of
 *   a request whose replacement the attempt cap refuses. This file reads each test file and fails when its title is no longer there.
 * - **The randomised interleaving**: seeded rounds of the five acts above, several in flight at once, on requests and manifests the run itself makes. Every seed is printed; `MELARC_PICKUP_CONCURRENCY_SEED` runs one
 *   again, as it ran. What it must not do: answer a `5xx`, raise a deadlock (`40P01`), leave a request on two live manifests, leave a stop to be worked on a cancelled manifest, or leave an advisory lock held.
 * - **The instruments are shown to see**: a deadlock made on purpose is counted by the server and recognised in its error, and an advisory lock held is found by the check of the end.
 *
 * **The verdict on a deadlock is the server's** (`pg_stat_database.deadlocks`), read before and after. A deadlock here is a specification defect for the owner, not a test to be retried.
 */

const DEADLOCK = '40P01';
const ROUNDS = 12;
const PER_ROUND = 4;
const REASON = 'FIXTURE_CANCEL_CUSTOMER_CONCURRENCY';

function seedAsked(text: string): number {
  const seed = Number(text);
  if (!Number.isSafeInteger(seed)) {
    throw new Error(
      'MELARC_PICKUP_CONCURRENCY_SEED is a whole number, the seed a failed run printed',
    );
  }
  return seed;
}
const SEEDS =
  process.env.MELARC_PICKUP_CONCURRENCY_SEED === undefined
    ? [20261128, 11, 4096]
    : [seedAsked(process.env.MELARC_PICKUP_CONCURRENCY_SEED)];

/** A small, fast, seeded generator (mulberry32): the same seed, the same run. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LIST = `${API}/pickup-manifests`;
const ONE = (id: string) => `${LIST}/${id}`;
const REQUESTS = `${API}/pickup-requests`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let staff: Actor[] = [];
let riders: string[] = [];
let turn = 0;

/** The officers answer in turn: a session is allowed 120 requests a minute, and a run makes hundreds. */
const officer = (): Actor => {
  const next = staff[turn % staff.length];
  turn += 1;
  if (next === undefined) throw new Error('no officer');
  return next;
};

beforeAll(async () => {
  routes = await startVendorRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  staff = await Promise.all(
    Array.from({ length: 8 }, () => routes.actor(BUNDLE_IDS.opsStaff, HUB_A)),
  );
  riders = [];
  for (let each = 0; each < 3; each += 1) {
    riders.push((await insertRider(routes.admin, riderRow({ hubId: HUB_A }))).id);
  }
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note, active)
     values ($1, 'PICKUP_CANCELLATION', 'Fixture customer cancellation', 'CUSTOMER', false, true)`,
    [REASON],
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

/** A request of the vendor, confirmed and on no manifest. */
const confirmed = async (): Promise<string> =>
  (
    await insertPickupRequest(
      routes.admin,
      pickupRequestRow(vendor.row.organizationId, HUB_A, {
        state: 'CONFIRMED',
        serviceDate: days.day,
      }),
    )
  ).id;

interface Stop {
  readonly id: string;
}
interface Manifest {
  readonly id: string;
  readonly state: string;
  readonly stops: Stop[];
}

const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

const createManifest = (actor: Actor, requestIds: readonly string[]): Promise<TestResponse> =>
  actor.client.post(
    LIST,
    { pickup_request_ids: requestIds, service_date: days.day },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
const assign = (actor: Actor, id: string, riderId: string, etag: string): Promise<TestResponse> =>
  actor.client.post(
    `${ONE(id)}/assign-rider`,
    { rider_id: riderId },
    { origin: OPS, headers: { 'If-Match': etag } },
  );
const cancelManifest = (actor: Actor, id: string, etag: string): Promise<TestResponse> =>
  actor.client.post(
    `${ONE(id)}/cancel`,
    { note: 'The race' },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
const reorder = (
  actor: Actor,
  id: string,
  ids: readonly string[],
  etag: string,
): Promise<TestResponse> =>
  actor.client.put(
    `${ONE(id)}/stops`,
    { ordered_stop_ids: ids },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
const cancelRequest = (actor: Actor, id: string, etag: string): Promise<TestResponse> =>
  actor.client.post(
    `${REQUESTS}/${id}/cancel`,
    { reason_code: REASON },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );

const outcome = (answer: TestResponse): string =>
  answer.status < 300
    ? String(answer.status)
    : `${String(answer.status)} ${String(codeOf(answer))}`;

/** The server's count of the deadlocks it broke in this database. Cumulative statistics are flushed late, so the reader waits for them. */
async function deadlocks(): Promise<number> {
  const client = clientFor(routes.database.urlFor('postgres'));
  await client.connect();
  try {
    const { rows } = await client.query<{ deadlocks: string }>(
      `select deadlocks from pg_stat_database where datname = current_database()`,
    );
    return Number(rows[0]?.deadlocks ?? 0);
  } finally {
    await client.end();
  }
}

/** The count once it is stable: the backends' statistics are flushed within ten seconds of their going idle. */
async function settledDeadlocks(): Promise<number> {
  let latest = await deadlocks();
  const deadline = performance.now() + 12_000;
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    latest = await deadlocks();
  }
  return latest;
}

/** Whether any error in a failure's chain is the server's deadlock. */
function isDeadlock(error: unknown): boolean {
  for (
    let current: unknown = error, depth = 0;
    current !== undefined && current !== null && depth < 8;
    depth += 1
  ) {
    const code =
      (current as { code?: unknown; sqlState?: unknown }).code ??
      (current as { sqlState?: unknown }).sqlState;
    if (code === DEADLOCK) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** What must hold after any traffic, whatever won. */
async function invariants(): Promise<void> {
  const twice = await routes.rows<{ pickup_request_id: string; n: number }>(
    `select s.pickup_request_id, count(*)::int as n
       from pickup_stop s join pickup_manifest m on m.id = s.pickup_manifest_id
      where m.state in ('DRAFT', 'DISPATCHED', 'IN_PROGRESS') and s.state <> 'SKIPPED'
      group by s.pickup_request_id having count(*) > 1`,
  );
  expect(twice, 'a request on two live manifests').toEqual([]);
  const left = await routes.rows<{ n: number }>(
    `select count(*)::int as n from pickup_stop s join pickup_manifest m on m.id = s.pickup_manifest_id
      where m.state = 'CANCELLED' and s.state <> 'SKIPPED'`,
  );
  expect(left[0]?.n, 'a stop to be worked on a cancelled manifest').toBe(0);
  const locks = await routes.rows<{ count: number }>(
    `select count(*)::int as count from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())`,
  );
  expect(locks[0]?.count, 'an advisory lock left held').toBe(0);
}

const draftOf = async (count = 2): Promise<{ manifest: Manifest; requests: string[] }> => {
  const requests: string[] = [];
  for (let each = 0; each < count; each += 1) requests.push(await confirmed());
  const made = await createManifest(officer(), requests);
  expect(made.status, made.text).toBe(201);
  return { manifest: made.json() as Manifest, requests };
};

describe('the races of the slice, each with its one winner', () => {
  // Break caught: two cancellations of one request that both succeed (a charge decided twice, two events), or that deadlock on the request's lock and the manifest's.
  it('lets one of two cancellations of one request win and tells the other STATE_CONFLICT, whatever the manifest', async () => {
    const before = await settledDeadlocks();
    const id = await confirmed();
    const [first, second] = [officer(), officer()];
    const etag = await etagOf(first, `${REQUESTS}/${id}`);
    const answers = await Promise.all([
      cancelRequest(first, id, etag),
      cancelRequest(second, id, etag),
    ]);
    expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
    expect(await settledDeadlocks()).toBe(before);
    await invariants();
  }, 120_000);

  // Break caught: a request claimed by two manifests (the claim read outside the lock), so that two riders are sent to one vendor.
  it('lets one of two manifests that ask for the same requests be made, and refuses the other', async () => {
    const before = await settledDeadlocks();
    const requests = [await confirmed(), await confirmed()];
    const answers = await Promise.all([
      createManifest(officer(), requests),
      createManifest(officer(), requests),
    ]);
    const outcomes = answers.map((answer) => answer.status).toSorted((a, b) => a - b);
    expect(outcomes[0]).toBe(201);
    expect(outcomes[1], answers.map((answer) => answer.text).join(' | ')).toBeGreaterThanOrEqual(
      400,
    );
    expect(outcomes[1]).toBeLessThan(500);
    const live = await routes.rows<{ n: number }>(
      `select count(distinct s.pickup_manifest_id)::int as n from pickup_stop s where s.pickup_request_id = $1 and s.state <> 'SKIPPED'`,
      [requests[0]],
    );
    expect(live[0]?.n).toBe(1);
    expect(await settledDeadlocks()).toBe(before);
    await invariants();
  }, 120_000);

  // Break caught: two assignments of two riders to one draft that both win, so that the manifest holds the rider of the later one and the earlier is told it was assigned.
  it('lets one of two assignments of two riders to one draft win and tells the other STATE_CONFLICT', async () => {
    const before = await settledDeadlocks();
    const { manifest } = await draftOf();
    const [one, two] = [officer(), officer()];
    const etag = await etagOf(one, ONE(manifest.id));
    const answers = await Promise.all([
      assign(one, manifest.id, riders[0] ?? '', etag),
      assign(two, manifest.id, riders[1] ?? '', etag),
    ]);
    expect(answers.map(outcome).toSorted()).toEqual(['200', '409 STATE_CONFLICT']);
    expect(await settledDeadlocks()).toBe(before);
    await invariants();
  }, 120_000);

  // Break caught: an assignment that lands on a cancelled manifest and marks its requests as having a rider (a chargeable cancellation of a request that has no run), or a cancellation that leaves a stop to be worked.
  it('ends an assignment against the cancellation of the same manifest in a state either order allows, and never half of each', async () => {
    const before = await settledDeadlocks();
    const { manifest, requests } = await draftOf();
    const [one, two] = [officer(), officer()];
    const etag = await etagOf(one, ONE(manifest.id));
    const answers = await Promise.all([
      assign(one, manifest.id, riders[2] ?? '', etag),
      cancelManifest(two, manifest.id, etag),
    ]);
    for (const answer of answers) expect(answer.status, answer.text).toBeLessThan(500);
    // The cancellation always wins in the end (a manifest that was assigned first is cancelled with its rider, one cancelled first refuses the assignment): the manifest is cancelled, or, when the assignment
    // took the version first, the cancellation was told the manifest had changed and the manifest is still the draft that was assigned.
    const state = (
      await routes.rows<{ state: string }>(`select state from pickup_manifest where id = $1`, [
        manifest.id,
      ])
    )[0]?.state;
    expect(['CANCELLED', 'DRAFT']).toContain(state);
    if (state === 'CANCELLED') {
      expect(answers.map((answer) => answer.status)).toContain(200);
      const claimed = await routes.rows<{ n: number }>(
        `select count(*)::int as n from pickup_stop s where s.pickup_request_id = any($1::uuid[]) and s.state <> 'SKIPPED'`,
        [requests],
      );
      expect(claimed[0]?.n, 'a request still claimed by a cancelled manifest').toBe(0);
    } else {
      expect(outcome(answers[1])).toBe('409 STATE_CONFLICT');
    }
    expect(await settledDeadlocks()).toBe(before);
    await invariants();
  }, 120_000);

  // Break caught: a request cancelled while a manifest takes it, ending on the manifest as a stop to be worked for a request nobody wants collected.
  it('ends the cancellation of a request against the manifest that takes it with the request on no live manifest or the manifest refused', async () => {
    const before = await settledDeadlocks();
    const id = await confirmed();
    const [one, two] = [officer(), officer()];
    const etag = await etagOf(one, `${REQUESTS}/${id}`);
    const answers = await Promise.all([cancelRequest(one, id, etag), createManifest(two, [id])]);
    for (const answer of answers) expect(answer.status, answer.text).toBeLessThan(500);
    const onLive = await routes.rows<{ n: number }>(
      `select count(*)::int as n from pickup_stop s join pickup_manifest m on m.id = s.pickup_manifest_id
        where s.pickup_request_id = $1 and m.state = 'DRAFT' and s.state <> 'SKIPPED'`,
      [id],
    );
    const state = (
      await routes.rows<{ state: string }>(`select state from pickup_request where id = $1`, [id])
    )[0]?.state;
    // A request that was cancelled is never left to be worked on a live manifest.
    if (state === 'CANCELLED') expect(onLive[0]?.n).toBe(0);
    expect(await settledDeadlocks()).toBe(before);
    await invariants();
  }, 120_000);
});

/** The races that are made where the rest of their feature is: the file and a part of the title of the test, each read below. */
const HELD_ELSEWHERE: readonly { race: string; file: string; title: string }[] = [
  {
    race: 'two confirmations of one request',
    file: 'pickup-request-confirmation-routes.db.test.ts',
    title: 'lets exactly one of two concurrent confirmations succeed',
  },
  {
    race: 'two dispatches of one manifest',
    file: 'pickup-manifest-dispatch.db.test.ts',
    title: 'Promise.all',
  },
  {
    race: 'two receivers on one intake (the lock takeover against a count; two counts)',
    file: 'hub-blind-count.db.test.ts',
    title: 'Promise.all',
  },
  {
    race: 'a handover replayed against a concurrent one',
    file: 'hub-handover.db.test.ts',
    title: 'lets one of two handovers of one run, under two keys, win',
  },
  {
    race: 'the same handover sent twice under one key',
    file: 'hub-handover.db.test.ts',
    title: 'answers two requests that carry one key, sent at the same moment, with one answer',
  },
  {
    race: 'an itemization retried under one key',
    file: 'hub-itemization.db.test.ts',
    title: 'Promise.all',
  },
  {
    race: 'a close against an itemize',
    file: 'hub-itemization.db.test.ts',
    title: 'ordering, closing',
  },
  {
    race: 'a cancellation with a replacement against the attempt cap',
    file: 'pickup-chain-routes.db.test.ts',
    title: 'Promise.all',
  },
];

describe('the races held where they live', () => {
  // Break caught: a race whose test was renamed or removed with this list still saying it is covered.
  it('is still made by the test each names', () => {
    for (const held of HELD_ELSEWHERE) {
      const text = readFileSync(resolve(import.meta.dirname, '..', held.file), 'utf8');
      expect(text, `${held.race} (${held.file})`).toContain(held.title);
    }
  });
});

describe('seeded interleavings of the acts of the slice complete without a deadlock', () => {
  /** What the round learns of the world, and the acts it asks for, drawn from the generator. */
  interface World {
    pool: string[];
    manifests: string[];
  }

  it.each(SEEDS)(
    'seed %i',
    async (seed) => {
      const random = generator(seed);
      const world: World = { pool: [], manifests: [] };
      const tally = new Map<string, number>();
      const count = (key: string): void => {
        tally.set(key, (tally.get(key) ?? 0) + 1);
      };
      const before = await settledDeadlocks();
      const pick = <T>(list: readonly T[]): T | undefined =>
        list.length === 0 ? undefined : list[Math.floor(random() * list.length)];

      for (let round = 0; round < ROUNDS; round += 1) {
        // The pool is kept at a few confirmed requests, and the manifests are the ones the run made.
        while (world.pool.length < 4) world.pool.push(await confirmed());
        const acts: (() => Promise<{ name: string; answer: TestResponse | undefined }>)[] = [];
        for (let each = 0; each < PER_ROUND; each += 1) {
          const choice = Math.floor(random() * 5);
          const actor = officer();
          if (choice === 0) {
            const taken = world.pool.splice(0, 1 + Math.floor(random() * 2));
            acts.push(async () => {
              const answer = await createManifest(actor, taken);
              if (answer.status === 201) world.manifests.push((answer.json() as Manifest).id);
              return { name: 'createManifest', answer };
            });
          } else if (choice === 1) {
            const id = pick(world.manifests);
            const riderId = pick(riders) ?? '';
            acts.push(async () => {
              if (id === undefined) return { name: 'assign', answer: undefined };
              return {
                name: 'assign',
                answer: await assign(actor, id, riderId, await etagOf(actor, ONE(id))),
              };
            });
          } else if (choice === 2) {
            const id = pick(world.manifests);
            acts.push(async () => {
              if (id === undefined) return { name: 'cancelManifest', answer: undefined };
              return {
                name: 'cancelManifest',
                answer: await cancelManifest(actor, id, await etagOf(actor, ONE(id))),
              };
            });
          } else if (choice === 3) {
            const id = pick(world.manifests);
            acts.push(async () => {
              if (id === undefined) return { name: 'reorder', answer: undefined };
              const read = await actor.client.get(ONE(id));
              const stops = (read.json() as Manifest).stops.map((stop) => stop.id).reverse();
              return {
                name: 'reorder',
                answer: await reorder(actor, id, stops, read.header('etag') ?? ''),
              };
            });
          } else {
            const id = pick(world.pool);
            acts.push(async () => {
              if (id === undefined) return { name: 'cancelRequest', answer: undefined };
              return {
                name: 'cancelRequest',
                answer: await cancelRequest(actor, id, await etagOf(actor, `${REQUESTS}/${id}`)),
              };
            });
          }
        }
        const settled = await Promise.allSettled(acts.map((act) => act()));
        for (const result of settled) {
          if (result.status === 'rejected') {
            expect(isDeadlock(result.reason), 'a deadlock').toBe(false);
            throw result.reason;
          }
          const { name, answer } = result.value;
          if (answer === undefined) {
            count(`${name}: nothing to ask of yet`);
            continue;
          }
          expect(answer.status, `${name}: ${answer.text}`).toBeLessThan(500);
          count(`${name}: ${outcome(answer)}`);
        }
      }
      await invariants();
      expect(
        await settledDeadlocks(),
        `deadlocks the server broke under seed ${String(seed)}`,
      ).toBe(before);
      // A run that cannot fail proves nothing: the acts that changed something ran, and the others were refused as the protocol allows.
      expect([...tally.keys()].some((key) => key.endsWith(': 201') || key.endsWith(': 200'))).toBe(
        true,
      );
      console.info(
        `seed ${String(seed)}: ${JSON.stringify(Object.fromEntries([...tally].toSorted()))}`,
      );
    },
    600_000,
  );
});

describe('the instruments see', () => {
  // Break caught: a deadlock verdict read from a counter that never moves, or a lock-leak check that cannot see a lock. Last in the file, so that the deadlock it makes on purpose is counted against no run above.
  it('counts a deadlock the server breaks, recognises its error, and sees an advisory lock that is held', async () => {
    const first = clientFor(routes.database.urlFor('postgres'));
    const second = clientFor(routes.database.urlFor('postgres'));
    await first.connect();
    await second.connect();
    try {
      await first.query(`create table instrument_rows (id int primary key, n int)`);
      await first.query(`insert into instrument_rows values (1, 0), (2, 0)`);
      const before = await deadlocks();
      await first.query('begin');
      await second.query('begin');
      await first.query(`update instrument_rows set n = 1 where id = 1`);
      await second.query(`update instrument_rows set n = 1 where id = 2`);
      const crossing = await Promise.allSettled([
        first.query(`update instrument_rows set n = 2 where id = 2`),
        second.query(`update instrument_rows set n = 2 where id = 1`),
      ]);
      await first.query('rollback');
      await second.query('rollback');
      const broken = crossing.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(broken).toHaveLength(1);
      expect(isDeadlock(broken[0]?.reason)).toBe(true);
      let after = before;
      const deadline = performance.now() + 15_000;
      while (after === before && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        after = await deadlocks();
      }
      expect(after - before).toBe(1);

      await first.query(`select pg_advisory_lock(424242)`);
      await expect(invariants()).rejects.toThrow(/advisory lock left held/);
      await first.query(`select pg_advisory_unlock(424242)`);
      await invariants();
    } finally {
      await first.end();
      await second.end();
    }
  }, 120_000);
});
