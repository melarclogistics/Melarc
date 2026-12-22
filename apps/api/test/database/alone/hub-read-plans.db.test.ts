// Runs alone: it loads a launch hub's data set (hundreds of orders, a year of runs, a hundred and fifty vendors) and reads each list of the delivery day over it, taking its plans with the whole server to itself, which other files' load would stretch.
import os from 'node:os';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { nextOperatingDay } from '../../../src/pickup/booking-rules.js';
import { RESERVED_SYSTEM_ACTOR_ID } from '../../../src/staff/reserved-system-actor.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../../src/tools/seed/hub-configuration.js';
import { arrangedDeliveryRun } from '../support/delivery-runs.js';
import {
  asApplication,
  doorstepOrders,
  rowsOf,
  staffContext,
  type DoorstepFacts,
} from '../support/doorstep-orders.js';
import { dayEndsAt2359 } from '../support/load-approvals.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import {
  capturingStatements,
  countsOf,
  describeCounts,
  describePlans,
  describeSamples,
  keepPlans,
  kindOf,
  numberFromEnvironment,
  replayedPlans,
  sampled,
  transactionsOf,
  type SentStatement,
} from '../support/measurement.js';
import { liftProviderCeiling } from '../support/provider-ceiling.js';
import { insertRider, riderRow } from '../support/riders.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part E, item 4 (the owner's order of 21 December 2026): **the four reads of the delivery day over a launch hub's data set, taken through the real routes and read with the database's own plans.** The
 * ready pool (zone grouping and priority), the confirmation queue and its searches, the holding area and the run list. For each read it reports every timing sample one by one (no percentile: n is small), the
 * statements the request sent (the incidental session write apart), **how many rows the database gave and how many the answer holds** (whether the API still loads the whole hub's work to answer a page), and the plans of
 * the statements the request ran, nested ones included (`support/measurement.ts`: `auto_explain` loaded for a replay's session alone, read-only and rolled back), as the planner chose them and with sequential scans turned
 * off, which shows the access paths that exist when the data set is too small for the planner to want them.
 *
 * - **The documented scale** (OBSERVABILITY_AND_RECOVERY.md section 5.2, all eight assumptions; the master specification section 40.3): one hub, about 150 vendors, about 10 riders and fewer than 50 parcels a day. **The
 *   defaults of this file are that scale for the work in flight** (`MELARC_PLANS_PARCELS_PER_DAY` 40 over `MELARC_PLANS_SERVICE_DAYS` 3, from `MELARC_PLANS_INTAKES` 6 vendors' intakes) **with a short history**
 *   (`MELARC_PLANS_DRAFT_SHARE` 25 percent of the first day on drafts, `MELARC_PLANS_HISTORY_ORDERS` 120 orders already delivered, `MELARC_PLANS_HISTORY_RUNS` 300 runs, `MELARC_PLANS_VENDORS` 150, `MELARC_PLANS_RIDERS` 10, `MELARC_PLANS_HELD` 20 held parcels): a size one run of the
 *   gate can build. **A year at that scale** is the documented-scale measurement and is not built here by default: `MELARC_PLANS_SERVICE_DAYS=5 MELARC_PLANS_PARCELS_PER_DAY=49 MELARC_PLANS_INTAKES=10
 *   MELARC_PLANS_HISTORY_ORDERS=12000 MELARC_PLANS_HISTORY_RUNS=3000 MELARC_PLANS_HELD=60` (orders: the real intake and itemization functions, about 40 ms each). The planner reads the statistics of what is there, so the
 *   plans of the small set say which access paths exist, and the large one says which the planner takes.
 * - **What is arranged and what is not**: the in-flight orders are made by the real intake and itemization (a closed photo intake of each vendor), spread over the first operating days, the seven seeded zones (weighted to
 *   Accra and Tema), both payers, a tenth with the corridor's off-day fee, and recipients that share a number and a place (visits of two); a quarter of the first day is on released drafts, some are held by a physical hold,
 *   the vendors and riders are rows and the history of runs is rows (COMPLETED, no stops), the history of orders is the same orders turned to `DELIVERED` past the guards. **Not arranged**: a second commitment (priority levels 2 and
 *   6 need the revision act), calls and confirmations, the holds of a recipient's dispute, stops on the history's runs.
 * - **Nothing is asserted about a time** (no wall-clock bound: the numbers are this machine's, and a single observation cannot establish a 95th percentile; the limits are told beside the samples). What is asserted is
 *   what must hold: the data set is the size it says, an answer is the page that was asked for, the statements a request sends do not depend on the page, the zone filter or the view (so they are not parcels' statements), and
 *   every held parcel and every run is found.
 *
 * Run it (this size): `pnpm --filter @melarc/api run build` then `pnpm --filter @melarc/api exec vitest run --project database-alone test/database/alone/hub-read-plans.db.test.ts`; the full plans go to the file
 * named by `MELARC_PLANS_OUT` where it is set.
 */
const NORMAL_MS = 3_000;
const SHAPE = {
  parcelsPerDay: numberFromEnvironment('MELARC_PLANS_PARCELS_PER_DAY', 40),
  serviceDays: Math.max(1, numberFromEnvironment('MELARC_PLANS_SERVICE_DAYS', 3)),
  intakes: Math.max(1, numberFromEnvironment('MELARC_PLANS_INTAKES', 6)),
  vendors: numberFromEnvironment('MELARC_PLANS_VENDORS', 150),
  riders: Math.max(1, numberFromEnvironment('MELARC_PLANS_RIDERS', 10)),
  historyOrders: numberFromEnvironment('MELARC_PLANS_HISTORY_ORDERS', 120),
  historyRuns: numberFromEnvironment('MELARC_PLANS_HISTORY_RUNS', 300),
  held: numberFromEnvironment('MELARC_PLANS_HELD', 20),
  /** The share of the first day's parcels that are already on released drafts, in percent: what leaves the pool. */
  draftShare: Math.min(100, numberFromEnvironment('MELARC_PLANS_DRAFT_SHARE', 25)),
  samples: Math.max(5, numberFromEnvironment('MELARC_PLANS_SAMPLES', 7)),
} as const;
/** The zones the in-flight parcels go to, weighted as the launch hub's service areas are: Accra and Tema five of seven, the other two areas a tenth each. */
const ZONE_WHEEL = [0, 0, 1, 1, 2, 3, 4, 4, 5, 6] as const;

let routes: VendorRoutes;
let days: ManifestDays;
let officer: Actor;
let serviceDays: string[] = [];
const inFlight: string[] = [];
const history: string[] = [];
let draftOrders: string[] = [];
let heldOrders: string[] = [];
let draftRuns = 0;
let sharedNumberOrder = '';
let sharedNumber = '';
let totalRuns = 0;
const buildSeconds: Record<string, number> = {};

/** What one in-flight parcel is, by its place in the series: the pair of parcels `2k` and `2k+1` share a day, a zone, and from every sixth pair a recipient and a place (a visit of two). */
function parcelFacts(index: number): DoorstepFacts {
  const pair = Math.floor(index / 2);
  const shared = pair % 6 === 3;
  const zone = SERVICE_ZONES[ZONE_WHEEL[pair % ZONE_WHEEL.length] ?? 0];
  return {
    name: shared ? `Shared ${String(pair)}` : `Plan ${String(index)}`,
    phone: shared
      ? `+23324080${String(pair).padStart(4, '0')}`
      : `+23324081${String(index).padStart(4, '0')}`,
    address: shared ? `${String(pair)} Shared Street` : `${String(index)} Plan Street`,
    date: serviceDays[pair % serviceDays.length] ?? days.first,
    ...(zone === undefined ? {} : { zone }),
    intent: index % 10 < 7 ? 'RECIPIENT_PAYS' : 'SENDER_PAYS_FULL',
    premium: index % 10 === 3,
  };
}

async function timedStep<T>(name: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await work();
  } finally {
    buildSeconds[name] = Math.round((performance.now() - started) / 100) / 10;
  }
}

/** Intakes of real parcels, one closed photo intake for each vendor: the orders in the order the facts were given. */
async function ordersOf(
  count: number,
  intakes: number,
  facts: (index: number) => DoorstepFacts,
): Promise<string[]> {
  const made: string[] = new Array<string>(count).fill('');
  for (let intake = 0; intake < Math.min(intakes, Math.max(count, 1)); intake += 1) {
    const mine = Array.from({ length: count }, (_, index) => index).filter(
      (index) => index % intakes === intake,
    );
    if (mine.length === 0) continue;
    const vendor: ArrangedVendor = await routes.vendor();
    const orders = await doorstepOrders(
      routes,
      vendor,
      days,
      mine.map((index) => facts(index)),
    );
    mine.forEach((index, at) => {
      made[index] = orders[at] ?? '';
    });
  }
  return made;
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  serviceDays = [days.first];
  while (serviceDays.length < SHAPE.serviceDays) {
    serviceDays.push(nextOperatingDay(serviceDays.at(-1) ?? days.first));
  }

  // The vendors of the hub: rows, as the hub's filter test makes them; the intakes below are of the first few.
  await timedStep('vendors', () =>
    routes.admin.query(
      `insert into vendor_organization (id, responsible_hub_id, legal_name, trading_name, contact_email, operational_status, created_by, decided_by, decided_at, decision_reason)
       select gen_random_uuid(), $1::uuid, 'Plan vendor ' || g, null, 'contact@example.test', 'ACTIVE', $2::uuid, $2::uuid, now(), null
         from generate_series(1, $3::int) g`,
      [HUB_A, RESERVED_SYSTEM_ACTOR_ID, SHAPE.vendors],
    ),
  );
  const riders: string[] = [];
  for (let each = 0; each < SHAPE.riders; each += 1) {
    riders.push((await insertRider(routes.admin, riderRow({ hubId: HUB_A }))).id);
  }

  // The work in flight: real intakes and itemization.
  const total = SHAPE.parcelsPerDay * SHAPE.serviceDays;
  inFlight.push(
    ...(await timedStep('in-flight orders', () => ordersOf(total, SHAPE.intakes, parcelFacts))),
  );

  // The history: orders of an earlier day, turned to delivered (the machine of an order is not run here).
  history.push(
    ...(await timedStep('history orders', () =>
      ordersOf(SHAPE.historyOrders, Math.max(1, Math.ceil(SHAPE.historyOrders / 400)), (index) => ({
        name: `Past ${String(index)}`,
        phone: `+23324082${String(index).padStart(4, '0')}`,
        address: `${String(index)} Past Street`,
        date: days.past,
      })),
    )),
  );
  if (history.length > 0) {
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set fulfilment_state = 'DELIVERED' where id = any($1::uuid[])`,
        [history],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
  }

  // A quarter of the first day's parcels are on released drafts of three riders; the rest of the first day is the pool.
  const firstDay = inFlight.filter(
    (_, index) => serviceDays[Math.floor(index / 2) % serviceDays.length] === days.first,
  );
  draftOrders = firstDay.slice(0, Math.floor((firstDay.length * SHAPE.draftShare) / 100));
  const perDraft = Math.max(1, Math.ceil(draftOrders.length / 3));
  for (let draft = 0; draft * perDraft < draftOrders.length; draft += 1) {
    await arrangedDeliveryRun(routes.admin, {
      orders: draftOrders.slice(draft * perDraft, (draft + 1) * perDraft),
      date: days.first,
      rider: riders[draft % riders.length] ?? null,
      released: true,
    });
    draftRuns += 1;
  }

  // Held parcels: a physical hold each (the holding area's category PHYSICAL), taken from the parcels that are on no draft.
  const held = inFlight.filter((order) => !draftOrders.includes(order)).slice(-SHAPE.held);
  heldOrders = SHAPE.held === 0 ? [] : held;
  if (heldOrders.length > 0) {
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       select gen_random_uuid(), o.id, o.responsible_hub_id, case when n.i % 2 = 0 then 'DAMAGED' else 'MISSING' end, 'STAFF', $2::uuid, 'INC-PLAN-' || n.i, $2::uuid
         from unnest($1::uuid[]) with ordinality as n(id, i) join "order" o on o.id = n.id`,
      [heldOrders, officer.identity.id],
    );
  }

  // A year of runs: completed rows of the ten riders (a run for a rider a day), past the guards.
  await timedStep('history runs', async () => {
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `insert into delivery_run (id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, started_at, completed_at, created_by, created_at)
         select gen_random_uuid(), 'ACC-DR-' || translate(lpad(to_hex(g + 100000), 6, '0'), '0123456789abcdef', '23456789ABCDEFGH'), $1::uuid,
                (now() at time zone 'Africa/Accra')::date - (1 + g % 365), 'COMPLETED', ($2::uuid[])[1 + g % $3::int],
                now() - ((1 + g % 365) || ' days')::interval, now() - ((1 + g % 365) || ' days')::interval, now() - ((1 + g % 365) || ' days')::interval,
                now() - ((1 + g % 365) || ' days')::interval, $4::uuid, now() - ((1 + g % 365) || ' days')::interval - ((g % 80000) || ' seconds')::interval
           from generate_series(1, $5::int) g`,
        [HUB_A, riders, riders.length, RESERVED_SYSTEM_ACTOR_ID, SHAPE.historyRuns],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
  });
  await routes.admin.query('analyze');
  totalRuns = Number(
    (await routes.rows<{ n: string }>(`select count(*) as n from delivery_run`))[0]?.n,
  );

  // A number two parcels share, for the queue's search.
  const shared = await routes.rows<{ id: string; phone: string }>(
    `select o.id, o.recipient ->> 'phone' as phone from "order" o
      where o.id = any($1::uuid[]) and o.recipient ->> 'name' like 'Shared %' order by o.created_at limit 1`,
    [inFlight],
  );
  sharedNumberOrder = shared[0]?.id ?? '';
  sharedNumber = shared[0]?.phone ?? '';
}, 3_600_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

/** What the database answers a statement of the application's login under the key and the hub of a read (the function a request calls, counted). */
async function databaseCount(statement: string): Promise<number> {
  const found = rowsOf(
    await asApplication(routes, staffContext('dispatch.read', undefined, [HUB_A]), statement),
  );
  return Number(found[0]?.n);
}

const block = (title: string, lines: readonly string[]): void => {
  console.info(`\n=== ${title} ===\n${lines.join('\n')}`);
};

/** The shapes of the statements of the act's own transactions, in order: what the database was asked, with the values taken out. */
const actShapes = (statements: readonly SentStatement[]): string[] =>
  transactionsOf(statements)
    .filter((group) => kindOf(group) === 'act')
    .flatMap((group) => group.map((each) => each.shape));

/** One request with every statement it sent. */
async function requested(actor: Actor, path: string, body?: Record<string, unknown>) {
  return capturingStatements(async () => {
    const response =
      body === undefined
        ? await actor.client.get(path)
        : await actor.client.post(path, body, { origin: OPS });
    expect(response.status, response.text).toBe(200);
    return response;
  });
}

/** The plans of the request's own transactions, as the planner chose them and with sequential scans off: told, kept, and returned for what the test asserts. */
async function plansOf(title: string, statements: readonly SentStatement[]): Promise<string[]> {
  const lines: string[] = [];
  for (const pass of [
    { name: 'as the planner chose', seqScan: true },
    { name: 'sequential scans off', seqScan: false },
  ]) {
    const all: string[] = [];
    let nested = true;
    let why: string | undefined;
    for (const group of transactionsOf(statements).filter((each) => kindOf(each) === 'act')) {
      const replay = await replayedPlans(routes.database, group, { seqScan: pass.seqScan });
      keepPlans(title, replay, pass.name);
      all.push(...replay.plans);
      nested = nested && replay.nested;
      why = replay.why ?? why;
    }
    lines.push(
      `plans, ${pass.name} (${nested ? 'nested statements explained' : `top-level statements only: ${why ?? ''}`}; ${String(all.length)} statements explained):`,
      ...describePlans(all),
    );
  }
  return lines;
}

describe('the data set', () => {
  // Break caught: a data set smaller than it says (a read that is fast because the table is empty), or one that is not the shape of a launch hub (no zones, no visits, no holds).
  it('is the size it says, in the distribution it says', async () => {
    const [version] = await rows<{ v: string }>(`select version() as v`);
    const settings = await rows<{ name: string; setting: string }>(
      `select name, setting from pg_settings where name in ('shared_buffers', 'work_mem', 'effective_cache_size', 'random_page_cost', 'max_parallel_workers_per_gather', 'jit', 'synchronous_commit')`,
    );
    const byState = await rows<{ state: string; day: string; n: number }>(
      `select o.fulfilment_state as state, coalesce(d.committed_date::text, '-') as day, count(*)::int as n
         from "order" o left join delivery_commitment d on d.order_id = o.id and d.superseded_at is null group by 1, 2 order by 2, 1`,
    );
    const byZone = await rows<{ zone: string; n: number }>(
      `select o.destination_zone_snapshot ->> 'zone_code' as zone, count(*)::int as n from "order" o where o.fulfilment_state <> 'DELIVERED' group by 1 order by 2 desc`,
    );
    const payers = await rows<{ payer: string; premium: boolean; n: number }>(
      `select o.payer_override ->> 'payer_intent' as payer, o.price_components_snapshot::text like '%CORRIDOR_OFF_DAY_FEE%' as premium, count(*)::int as n
         from "order" o where o.fulfilment_state <> 'DELIVERED' group by 1, 2 order by 1, 2`,
    );
    const visits = await rows<{ size: number; n: number }>(
      `select c as size, count(*)::int as n from (select count(*) as c from "order" o where o.fulfilment_state <> 'DELIVERED' group by o.recipient ->> 'phone', o.recipient -> 'location' ->> 'address') g group by 1 order by 1`,
    );
    const counts = await rows<Record<string, number>>(
      `select (select count(*)::int from vendor_organization) as vendors, (select count(*)::int from rider_identity) as riders,
              (select count(*)::int from delivery_run) as runs, (select count(*)::int from delivery_run where state = 'DRAFT') as drafts,
              (select count(*)::int from delivery_stop) as stops, (select count(*)::int from parcel_hold where released_at is null) as holds,
              (select count(*)::int from "order") as orders, (select count(*)::int from delivery_commitment) as commitments,
              (select count(*)::int from recipient_confirmation) as confirmations`,
    );
    const indexes = await rows<{ t: string; i: string; d: string }>(
      `select tablename as t, indexname as i, regexp_replace(indexdef, '^.* USING ', '') as d from pg_indexes
        where schemaname = 'public' and tablename in ('order', 'delivery_commitment', 'recipient_confirmation', 'delivery_run', 'delivery_stop', 'parcel_hold', 'delivery_load_discrepancy', 'recipient_contact_attempt') order by 1, 2`,
    );
    const heldPhysical = Number(
      (
        await rows<{ n: string }>(`select count(*) as n from parcel_hold where released_at is null`)
      )[0]?.n,
    );
    block('THE DATA SET', [
      `size: ${String(SHAPE.parcelsPerDay)} parcels a day over ${String(SHAPE.serviceDays)} service days = ${String(inFlight.length)} orders in flight from ${String(Math.min(SHAPE.intakes, inFlight.length))} intakes; ${String(history.length)} delivered orders; ${String(heldOrders.length)} held; ${String(draftOrders.length)} on drafts; ${JSON.stringify(counts[0])}`,
      `service days: ${serviceDays.join(', ')}; today ${days.today}`,
      `orders by state and committed day: ${byState.map((each) => `${each.state}/${each.day}=${String(each.n)}`).join(' ')}`,
      `in-flight by zone: ${byZone.map((each) => `${each.zone}=${String(each.n)}`).join(' ')}`,
      `in-flight by payer and off-day fee: ${payers.map((each) => `${each.payer}/${each.premium ? 'premium' : 'plain'}=${String(each.n)}`).join(' ')}`,
      `in-flight visits (parcels of one number and place): ${visits.map((each) => `${String(each.size)} parcel(s) x ${String(each.n)}`).join(', ')}`,
      `build seconds: ${JSON.stringify(buildSeconds)}`,
      `environment: ${version?.v ?? ''}; Node ${process.version} on ${os.platform()} ${os.release()}; ${String(os.cpus().length)} logical cores, ${String(Math.round(os.totalmem() / 2 ** 30))} GiB; ${settings.map((each) => `${each.name}=${each.setting}`).join(', ')}`,
      `indexes of the tables the reads touch:`,
      ...indexes.map((each) => `  ${each.t}.${each.i}: ${each.d}`),
    ]);
    expect(inFlight.filter((each) => each === '')).toEqual([]);
    expect(new Set(inFlight).size).toBe(SHAPE.parcelsPerDay * SHAPE.serviceDays);
    expect(Number(counts[0]?.vendors)).toBeGreaterThanOrEqual(SHAPE.vendors);
    expect(Number(counts[0]?.riders)).toBeGreaterThanOrEqual(SHAPE.riders);
    expect(Number(counts[0]?.runs)).toBe(SHAPE.historyRuns + draftRuns);
    expect(heldPhysical).toBe(heldOrders.length);
    expect(
      byState.filter((each) => each.state === 'DELIVERED').reduce((sum, each) => sum + each.n, 0),
    ).toBe(history.length);
  }, 120_000);
});

describe('the ready pool, with its zone grouping and its priority', () => {
  // Break caught: a pool that loads work for every page (statements that grow with the page or the filter), or an answer that is not the page asked for.
  it('is read, sampled, counted and planned, and the zone and the page do not reach the database', async () => {
    const actor = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const day = days.first;
    const path = (more = '') => `${API}/ready-pool?service_date=${day}&hub_id=${HUB_A}${more}`;
    const loaded = await databaseCount(
      `select count(*)::int as n from melarc.ready_pool('${day}'::date, '${HUB_A}'::uuid)`,
    );
    const times = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.get(path('&page_size=25'));
      expect(response.status, response.text).toBe(200);
    });
    const page = await requested(actor, path('&page_size=25'));
    const small = await requested(actor, path('&page_size=5'));
    const everything = await requested(actor, path('&page_size=100'));
    const zone = SERVICE_ZONES[0]?.id ?? '';
    const filtered = await requested(actor, path(`&page_size=25&zone=${zone}`));
    const body = (response: { json(): unknown }) =>
      response.json() as {
        items: {
          order_id: string;
          priority: { level: number };
          visit_size: number;
          zone: { name: string };
        }[];
        next_page_token: string | null;
      };
    const whole = body(everything.result);
    const levels = new Map<number, number>();
    const zones = new Map<string, number>();
    const visits = new Map<number, number>();
    for (const item of whole.items) {
      levels.set(item.priority.level, (levels.get(item.priority.level) ?? 0) + 1);
      zones.set(item.zone.name, (zones.get(item.zone.name) ?? 0) + 1);
      visits.set(item.visit_size, (visits.get(item.visit_size) ?? 0) + 1);
    }
    const lines = [
      `the pool of ${day} (service day, hub ${HUB_A.slice(0, 8)}): the database gave ${String(loaded)} rows and ${String(loaded)} cards, the answer holds ${String(body(page.result).items.length)} (page 25) / ${String(body(small.result).items.length)} (page 5) / ${String(whole.items.length)} (page 100, next page ${whole.next_page_token === null ? 'none' : 'yes'}) / ${String(body(filtered.result).items.length)} (one zone)`,
      `the pool by priority level ${JSON.stringify([...levels])}, by zone ${JSON.stringify([...zones])}, by visit size ${JSON.stringify([...visits])} (all computed in the API from the whole pool)`,
      describeSamples('listReadyPool, page 25 (NORMAL)', times, NORMAL_MS),
      `statements, page 25: ${describeCounts(countsOf(page.statements))}`,
      `statements, page 5: ${describeCounts(countsOf(small.statements))}; page 100: ${describeCounts(countsOf(everything.statements))}; one zone: ${describeCounts(countsOf(filtered.statements))}`,
      `the act's statements: ${actShapes(page.statements)
        .map((shape) => shape.slice(0, 90))
        .join(' | ')}`,
      ...(await plansOf('listReadyPool', page.statements)),
    ];
    block('READ 1: the ready pool', lines);
    expect(loaded).toBeGreaterThan(0);
    expect(body(page.result).items.length).toBe(Math.min(25, loaded));
    expect(body(small.result).items).toHaveLength(Math.min(5, loaded));
    expect(whole.items).toHaveLength(Math.min(100, loaded));
    // The page and the zone are the API's: the database was asked the same thing, however much of it was wanted.
    expect(actShapes(small.statements)).toEqual(actShapes(everything.statements));
    expect(actShapes(filtered.statements)).toEqual(actShapes(page.statements));
    expect(countsOf(small.statements).withoutActivity).toBe(
      countsOf(everything.statements).withoutActivity,
    );
  }, 300_000);
});

describe('the confirmation queue, with its searches', () => {
  // Break caught: a queue that asks the database for each parcel (statements that grow with the page), or an answer that is not the page asked for.
  it('is read, sampled, counted and planned, with its view, its number search and the lookup', async () => {
    const actor = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const queue = (more = '') => `${API}/recipient-confirmations?hub_id=${HUB_A}${more}`;
    const loaded = await databaseCount(
      `select count(*)::int as n from melarc.recipient_queue_facts(null, null, null)`,
    );
    const times = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.get(queue('&view=ALL&page_size=25'));
      expect(response.status, response.text).toBe(200);
    });
    const all = await requested(actor, queue('&view=ALL&page_size=25'));
    const small = await requested(actor, queue('&view=ALL&page_size=5'));
    const needs = await requested(actor, queue('&page_size=25'));
    const sharedRead = await requested(actor, queue(`&same_number_as=${sharedNumberOrder}`));
    const byName = await requested(actor, `${API}/ops/lookup`, { q: 'Shared' });
    const byNumber = await requested(actor, `${API}/ops/lookup`, { q: sharedNumber });
    const sharedTimes = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.get(queue(`&same_number_as=${sharedNumberOrder}`));
      expect(response.status, response.text).toBe(200);
    });
    const nameTimes = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.post(
        `${API}/ops/lookup`,
        { q: 'Shared' },
        { origin: OPS },
      );
      expect(response.status, response.text).toBe(200);
    });
    const numberTimes = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.post(
        `${API}/ops/lookup`,
        { q: sharedNumber },
        { origin: OPS },
      );
      expect(response.status, response.text).toBe(200);
    });
    const page = (response: { json(): unknown }) =>
      response.json() as {
        items: unknown[];
        next_page_token: string | null;
        counts_by_view?: Record<string, number>;
      };
    const looked = (response: { json(): unknown }) =>
      (response.json() as { items: { kind: string }[] }).items.filter(
        (item) => item.kind === 'RECIPIENT_CONFIRMATION',
      ).length;
    const lines = [
      `the queue: the database gave ${String(loaded)} rows of facts (every parcel before departure of the hub), the answer holds ${String(page(all.result).items.length)} (page 25) / ${String(page(small.result).items.length)} (page 5) / ${String(page(needs.result).items.length)} (the view that needs Ops) / ${String(page(sharedRead.result).items.length)} (the parcels of one number); counts by view ${JSON.stringify(page(all.result).counts_by_view ?? {})}`,
      `the lookup: ${String(looked(byName.result))} calls found by the name word, ${String(looked(byNumber.result))} by the number`,
      describeSamples('listRecipientConfirmations, view ALL, page 25 (NORMAL)', times, NORMAL_MS),
      describeSamples(
        'listRecipientConfirmations, the parcels of one number (NORMAL)',
        sharedTimes,
        NORMAL_MS,
      ),
      describeSamples('lookupRecords, a name word (NORMAL)', nameTimes, NORMAL_MS),
      describeSamples('lookupRecords, an exact number (NORMAL)', numberTimes, NORMAL_MS),
      `statements, page 25: ${describeCounts(countsOf(all.statements))}`,
      `statements, page 5: ${describeCounts(countsOf(small.statements))}; the view that needs Ops: ${describeCounts(countsOf(needs.statements))}; one number: ${describeCounts(countsOf(sharedRead.statements))}`,
      `statements, lookup by name: ${describeCounts(countsOf(byName.statements))}; by number: ${describeCounts(countsOf(byNumber.statements))}`,
      ...(await plansOf('listRecipientConfirmations (view ALL, page 25)', all.statements)),
      ...(await plansOf('listRecipientConfirmations (same_number_as)', sharedRead.statements)),
      ...(await plansOf('lookupRecords (a name word)', byName.statements)),
      ...(await plansOf('lookupRecords (an exact number)', byNumber.statements)),
    ];
    block('READ 2: the confirmation queue and its searches', lines);
    expect(loaded).toBeGreaterThan(0);
    expect(page(all.result).items).toHaveLength(Math.min(25, loaded));
    expect(page(small.result).items).toHaveLength(Math.min(5, loaded));
    expect(page(sharedRead.result).items.length).toBeGreaterThanOrEqual(2);
    // The page and the view are the API's: the database was asked the same thing for each, but for the one read of the names of the riders that the page's parcels are on, which exists only where a page holds a rider
    // (a parcel on a released draft, as the file's default size has, is on the page of 25 and not on the page of 5: the statement is the page's, never a parcel's).
    const withoutRiderNames = (statements: readonly SentStatement[]): string[] =>
      actShapes(statements).filter((shape) => !shape.includes('rider_identity'));
    const riderNameReads = (statements: readonly SentStatement[]): number =>
      actShapes(statements).length - withoutRiderNames(statements).length;
    expect(withoutRiderNames(small.statements)).toEqual(withoutRiderNames(all.statements));
    expect(riderNameReads(all.statements), 'the riders of a page are read once').toBeLessThan(2);
    expect(riderNameReads(small.statements), 'the riders of a page are read once').toBeLessThan(2);
    const factsOf = (statements: readonly SentStatement[]): string[] =>
      actShapes(statements).filter((shape) => shape.includes('recipient_queue_facts'));
    expect(factsOf(all.statements)).toHaveLength(1);
    expect(factsOf(needs.statements)).toEqual(factsOf(all.statements));
    expect(looked(byName.result)).toBeGreaterThanOrEqual(2);
    expect(looked(byNumber.result)).toBeGreaterThanOrEqual(2);
  }, 600_000);
});

describe('the holding area', () => {
  // Break caught: a holding area that loses a held parcel to its paging (a page that repeats or skips) or asks the database once for each parcel.
  it('is read, sampled, counted and planned, and every held parcel is found, each once', async () => {
    const actor = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const held = (more = '') => `${API}/held-parcels?hub_id=${HUB_A}${more}`;
    const times = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.get(held('&page_size=100'));
      expect(response.status, response.text).toBe(200);
    });
    const whole = await requested(actor, held('&page_size=100'));
    const small = await requested(actor, held('&page_size=5'));
    const physical = await requested(actor, held('&category=PHYSICAL&page_size=100'));
    const found: string[] = [];
    let token = '';
    do {
      const response = await actor.client.get(held(`&page_size=5${token}`));
      expect(response.status, response.text).toBe(200);
      const read = response.json() as {
        items: { order_id: string }[];
        next_page_token: string | null;
      };
      found.push(...read.items.map((item) => item.order_id));
      token = read.next_page_token === null ? '' : `&page_token=${read.next_page_token}`;
    } while (token !== '');
    const body = (response: { json(): unknown }) =>
      response.json() as {
        items: { order_id: string; category: string; custody: string; age_days: number | null }[];
      };
    const categories = new Map<string, number>();
    for (const item of body(whole.result).items) {
      categories.set(item.category, (categories.get(item.category) ?? 0) + 1);
    }
    const lines = [
      `the holding area: ${String(heldOrders.length)} parcels held; the answer holds ${String(body(whole.result).items.length)} (page 100) / ${String(body(small.result).items.length)} (page 5) / ${String(body(physical.result).items.length)} (category PHYSICAL); every page of 5 found ${String(found.length)} parcels, ${String(new Set(found).size)} different; by category ${JSON.stringify([...categories])}; custody ${JSON.stringify([...new Set(body(whole.result).items.map((item) => item.custody))])}`,
      describeSamples('listHeldParcels, page 100 (NORMAL)', times, NORMAL_MS),
      `statements, page 100: ${describeCounts(countsOf(whole.statements))}; page 5: ${describeCounts(countsOf(small.statements))}; PHYSICAL: ${describeCounts(countsOf(physical.statements))}`,
      `the act's statements: ${actShapes(whole.statements)
        .map((shape) => shape.slice(0, 90))
        .join(' | ')}`,
      ...(await plansOf('listHeldParcels', whole.statements)),
    ];
    block('READ 3: the holding area', lines);
    expect(body(whole.result).items).toHaveLength(heldOrders.length);
    expect(new Set(found)).toEqual(new Set(heldOrders));
    expect(found).toHaveLength(heldOrders.length);
    expect(actShapes(small.statements)).toEqual(actShapes(whole.statements));
  }, 300_000);
});

describe('the run list', () => {
  // Break caught: a list that loses a run to its paging, or reads the stops of every run of the hub rather than the page's.
  it('is read, sampled, counted and planned, and every run is found, each once', async () => {
    const actor = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const runs = (more = '') => `${API}/delivery-runs?hub_id=${HUB_A}${more}`;
    const times = await sampled(SHAPE.samples, async () => {
      const response = await actor.client.get(runs('&page_size=25'));
      expect(response.status, response.text).toBe(200);
    });
    const first = await requested(actor, runs('&page_size=25'));
    const small = await requested(actor, runs('&page_size=5'));
    const completed = await requested(actor, runs('&state=COMPLETED&page_size=25'));
    const draft = await requested(
      actor,
      runs(`&state=DRAFT&service_date=${days.first}&page_size=25`),
    );
    const body = (response: { json(): unknown }) =>
      response.json() as {
        items: { id: string; state: string; parcel_count?: number }[];
        next_page_token: string | null;
      };
    // Every run of the hub, a page of 100 at a time (the hub holds more than a page): found once.
    const found: string[] = [];
    let token = '';
    let pages = 0;
    do {
      const response = await actor.client.get(runs(`&page_size=100${token}`));
      expect(response.status, response.text).toBe(200);
      const read = body(response);
      found.push(...read.items.map((item) => item.id));
      token = read.next_page_token === null ? '' : `&page_token=${read.next_page_token}`;
      pages += 1;
    } while (token !== '' && pages < 200);
    const lines = [
      `the run list: the hub holds ${String(totalRuns)} runs (${String(SHAPE.historyRuns)} completed and the drafts); the answer holds ${String(body(first.result).items.length)} (page 25) / ${String(body(small.result).items.length)} (page 5) / ${String(body(completed.result).items.length)} (COMPLETED) / ${String(body(draft.result).items.length)} (today's drafts); ${String(pages)} pages of 100 found ${String(found.length)} runs, ${String(new Set(found).size)} different`,
      describeSamples('listDeliveryRuns, page 25 (NORMAL)', times, NORMAL_MS),
      `statements, page 25: ${describeCounts(countsOf(first.statements))}; page 5: ${describeCounts(countsOf(small.statements))}; COMPLETED: ${describeCounts(countsOf(completed.statements))}; drafts of the day: ${describeCounts(countsOf(draft.statements))}`,
      `the act's statements: ${actShapes(first.statements)
        .map((shape) => shape.slice(0, 120))
        .join(' | ')}`,
      ...(await plansOf('listDeliveryRuns (page 25)', first.statements)),
      ...(await plansOf('listDeliveryRuns (drafts of the day)', draft.statements)),
    ];
    block('READ 4: the run list', lines);
    expect(body(first.result).items).toHaveLength(Math.min(25, totalRuns));
    expect(body(small.result).items).toHaveLength(5);
    expect(found).toHaveLength(totalRuns);
    expect(new Set(found).size).toBe(totalRuns);
  }, 300_000);
});
