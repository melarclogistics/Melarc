import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  asApplication,
  doorstepOrders,
  rowsOf,
  staffContext,
  type DoorstepFacts,
} from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import {
  APPROVE_CORRECTION,
  recordsCorrectionAgreementIfNeeded,
} from './support/terms-agreement.js';

/**
 * SLICE-002, Batch 12, finding F1 of the independent review of Batch 11 (migration 0245; openapi.yaml 5.192.0): **a stale selection is reconciled by the server at the save**. The pool gives each order an
 * opaque `revision` (`melarc.order_planning_revision`: what the planner reviews on the card and its visit); `createDeliveryRun` and `addDeliveryStops` take `reviewed`, the revisions the planner saw, and
 * under the locks the operation already takes any difference refuses the whole save (`409 STATE_CONFLICT`, rule `parcel_changed`, each changed order named in `details.violations`) with nothing created and
 * nothing added. Every change here is made by the operation that makes it, between the read and the save, as another officer would make it.
 */
const [ZONE, OTHER_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (ZONE === undefined || OTHER_ZONE === undefined)
  throw new Error('The seed has two Accra & Tema zones');

const POOL = `${API}/ready-pool`;
const RUNS = `${API}/delivery-runs`;
const ORDER = (id: string): string => `${API}/orders/${id}`;
const CHANGES = `${API}/order-terms-changes`;

/** A recipient who shares nothing with another test's, at an address the hub's aliases place in the first zone. */
const someone = (n: number, more: DoorstepFacts = {}): DoorstepFacts => ({
  name: `Recipient ${String(n)}`,
  phone: `+2332400${String(10000 + n)}`,
  address: `${String(n)} Madina Estate`,
  ...more,
});

/** The orders of the file, by the part each plays: one for each kind of change, so that a test owns what it changes. */
const PARCELS = {
  plain: someone(1),
  swapA: someone(2),
  swapB: someone(3),
  visitA: someone(4),
  visitB: someone(4),
  byName: someone(5),
  byNumber: someone(6),
  byAddress: someone(7),
  byLandmark: someone(8),
  byNote: someone(9),
  byZone: someone(10),
  byPayer: someone(11),
  byAmount: someone(26),
  bySize: someone(12),
  byHandling: someone(13),
  byDay: someone(14),
  quiet: someone(15),
  unlisted: someone(16),
  unlistedAdd: someone(17),
  lists: someone(18),
  listsToo: someone(19),
  replayed: someone(20),
  raced: someone(21),
  draftBase: someone(22),
  addA: someone(23),
  addB: someone(23),
  addLater: someone(24),
  firstOfTwo: someone(25),
} as const satisfies Record<string, DoorstepFacts>;
type Part = keyof typeof PARCELS;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let colleague: Actor;
let senior: Actor;
let order: Record<Part, string>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  // The addresses of the recipients are placed by these aliases, and a move to Adenta is a move of the zone (as `recipient-contact-versions` arranges them).
  for (const [alias, zone] of [
    ['madina', ZONE],
    ['adenta', OTHER_ZONE],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const parts = Object.keys(PARCELS) as Part[];
  const made = await doorstepOrders(
    routes,
    vendor,
    days,
    parts.map((part) => PARCELS[part]),
  );
  order = Object.fromEntries(parts.map((part, index) => [part, made[index] ?? ''])) as Record<
    Part,
    string
  >;
}, 300_000);

// A session is allowed 120 requests a minute: each test is made by officers of its own.
beforeEach(async () => {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  colleague = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
});

afterAll(async () => {
  await routes.stop();
});

interface PoolItem {
  readonly order_id: string;
  readonly revision: string;
  readonly card: { readonly recipient_name: string };
}
interface Problem {
  readonly code: string;
  readonly details?: {
    readonly rule?: string;
    readonly violations?: readonly {
      readonly pointer: string;
      readonly rule: string;
      readonly code?: string;
    }[];
  };
}
interface Run {
  readonly id: string;
  readonly stops?: readonly { readonly order_id: string; readonly state: string }[];
}

const problem = (response: TestResponse): Problem => response.json() as Problem;
const violated = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((v) =>
    `${v.pointer} ${v.rule} ${v.code ?? ''}`.trim(),
  );

/** The pool of the day, as an officer reads it. */
async function poolItems(caller: Actor = officer): Promise<PoolItem[]> {
  const response = await caller.client.get(`${POOL}?service_date=${days.day}&page_size=100`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: PoolItem[] }).items;
}

/** What a planner reviewed: the revision the pool gives of each order, as the page sends it back. */
async function reviewed(orders: readonly string[], caller: Actor = officer) {
  const items = await poolItems(caller);
  return orders.map((id) => {
    const item = items.find((each) => each.order_id === id);
    if (item === undefined) throw new Error(`the pool does not hold ${id}`);
    return { order_id: id, revision: item.revision };
  });
}
const revisionOf = async (id: string): Promise<string> =>
  (await reviewed([id])).map((each) => each.revision)[0] ?? '';

const create = (caller: Actor, body: Record<string, unknown>, key: string = randomUUID()) =>
  caller.client.post(RUNS, body, { origin: OPS, headers: { 'Idempotency-Key': key } });
const addStops = (
  caller: Actor,
  run: string,
  etag: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
) =>
  caller.client.post(`${RUNS}/${run}/add-stops`, body, {
    origin: OPS,
    headers: { 'If-Match': etag, 'Idempotency-Key': key },
  });

async function readRun(id: string): Promise<{ run: Run; etag: string }> {
  const response = await officer.client.get(`${RUNS}/${id}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const runCount = async (): Promise<number> =>
  Number((await routes.rows<{ n: string }>(`select count(*) as n from delivery_run`))[0]?.n);
const stopCount = async (...orders: string[]): Promise<number> =>
  Number(
    (
      await routes.rows<{ n: string }>(
        `select count(*) as n from delivery_stop where order_id = any ($1::uuid[])`,
        [orders],
      )
    )[0]?.n,
  );

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The operations that change what a planner reviewed, each as the route that makes it.

const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

async function correctRecipient(id: string, recipient: Record<string, unknown>): Promise<void> {
  const response = await officer.client.post(
    `${ORDER(id)}/recipient-correction`,
    { note: 'The recipient gave it again', recipient },
    {
      origin: OPS,
      headers: { 'If-Match': await etagOf(officer, ORDER(id)), 'Idempotency-Key': randomUUID() },
    },
  );
  expect(response.status, response.text).toBe(200);
}

async function recordCall(id: string, body: Record<string, unknown>): Promise<void> {
  const record = await officer.client.get(`${ORDER(id)}/confirmation`);
  expect(record.status, record.text).toBe(200);
  const response = await officer.client.post(
    `${ORDER(id)}/confirmation/attempts`,
    { contact_version: (record.json() as { contact_version: string }).contact_version, ...body },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(201);
}

async function moveZone(id: string, address: string): Promise<void> {
  const requested = await officer.client.post(
    `${ORDER(id)}/terms-change`,
    { location: { address }, note: 'The recipient gave the address again' },
    {
      origin: OPS,
      headers: { 'If-Match': await etagOf(officer, ORDER(id)), 'Idempotency-Key': randomUUID() },
    },
  );
  expect(requested.status, requested.text).toBe(201);
  const change = requested.json() as { id: string; reviewed_terms: string };
  const decided = await senior.client.post(
    `${CHANGES}/${change.id}/decision`,
    { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${CHANGES}/${change.id}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(decided.status, decided.text).toBe(200);
}

async function correctPayer(id: string, intent: string): Promise<void> {
  const asked = await officer.client.post(
    `${ORDER(id)}/payer-correction`,
    { proposed: { payer_intent: intent }, note: 'The vendor and the recipient agreed' },
    {
      origin: OPS,
      headers: { 'If-Match': await etagOf(officer, ORDER(id)), 'Idempotency-Key': randomUUID() },
    },
  );
  expect(asked.status, asked.text).toBe(201);
  const correction = `${API}/payer-corrections/${(asked.json() as { id: string }).id}`;
  await recordsCorrectionAgreementIfNeeded(officer, (asked.json() as { id: string }).id);
  const decided = await senior.client.post(`${correction}/decision`, APPROVE_CORRECTION, {
    origin: OPS,
    headers: { 'If-Match': await etagOf(senior, correction), 'Idempotency-Key': randomUUID() },
  });
  expect(decided.status, decided.text).toBe(200);
}

async function reviseDay(id: string, to: string): Promise<void> {
  const read = await officer.client.get(`${ORDER(id)}/delivery-commitments`);
  expect(read.status, read.text).toBe(200);
  const done = await officer.client.post(
    `${ORDER(id)}/delivery-commitment`,
    {
      committed_date: to,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
    },
    {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(done.status, done.text).toBe(201);
}

/**
 * What no operation can change on a confirmed order (`amendOrder` refuses it: `order_confirmed`): its size and its handling. The administrator puts them there with the triggers off, so that
 * the revision is proved to read them, and the save to compare it.
 */
async function arranged(...statements: readonly (readonly [string, unknown[]])[]): Promise<void> {
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    for (const [text, values] of statements) await routes.admin.query(text, values);
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------

describe('the revision the pool gives of each order', () => {
  // Break caught: an item with no revision, one that moves with no change, one made of what a planner reviews (a name, a number, an address), or one two orders share.
  it('is there for every order, steady between reads, opaque and one order’s own', async () => {
    const first = await poolItems();
    const second = await poolItems();
    expect(first.length).toBeGreaterThanOrEqual(Object.keys(PARCELS).length);
    for (const item of first) {
      expect(item.revision, item.order_id).toMatch(/^[0-9a-f]{32}$/);
      expect(second.find((each) => each.order_id === item.order_id)?.revision).toBe(item.revision);
    }
    const plain = first.find((item) => item.order_id === order.plain);
    // The text of a revision holds nothing of the recipient, the place or the order: it is thirty-two hexadecimal characters and nothing else.
    for (const covered of ['Recipient 1', '2332400', 'Madina', 'Near the market', order.plain]) {
      expect(plain?.revision).not.toContain(covered);
    }
    // Two orders of one visit (the same recipient at the same place) have each its own: a revision is compared with its own order's and no other.
    const [one, other] = [order.visitA, order.visitB].map(
      (id) => first.find((item) => item.order_id === id)?.revision,
    );
    expect(one).toBeDefined();
    expect(one).not.toBe(other);
  });
});

describe('who may ask for a revision (melarc.order_planning_revision)', () => {
  const asked = (key: string, hubs: readonly string[], id: string) =>
    asApplication(
      routes,
      staffContext(key, undefined, hubs),
      `select melarc.order_planning_revision('${id}') as revision`,
    );

  // Break caught: a revision that depends on the key it is asked under, so that what the pool gave (a read) is not what the save checks (a run's creation).
  it('gives the value the pool gave under the key that reads the pool and under the key that builds a run', async () => {
    const [given] = await reviewed([order.plain]);
    const read = rowsOf(await asked('dispatch.read', [HUB_A], order.plain));
    const build = rowsOf(await asked('dispatch.run.create', [HUB_A], order.plain));
    expect(read[0]?.revision).toBe(given?.revision);
    expect(build[0]?.revision).toBe(given?.revision);
  });

  // Break caught: a digest handed to a caller that is neither the pool's reader nor a run's builder.
  it('is refused to staff under any other key', async () => {
    for (const key of ['hub.intake.itemize', 'dispatch.recipient_confirmation.work']) {
      expect(await asked(key, [HUB_A], order.plain), key).toMatchObject({ code: '42501' });
    }
  });

  // Break caught: a digest of a parcel of another hub, which would tell a planner whether a parcel it may not read has changed.
  it('has none for a parcel the caller’s hubs do not reach', async () => {
    const rows = rowsOf(await asked('dispatch.read', [HUB_B], order.plain));
    expect(rows[0]?.revision).toBeNull();
  });
});

describe('a direct plan (createDeliveryRun)', () => {
  // Break caught: a save that refuses what the planner reviewed unchanged, or one that does not take the revisions the pool gave.
  it('saves the run when the revisions are those the pool gave', async () => {
    const before = await runCount();
    const response = await create(officer, {
      order_ids: [order.plain],
      service_date: days.day,
      reviewed: await reviewed([order.plain]),
    });
    expect(response.status, response.text).toBe(201);
    const run = response.json() as Run;
    expect(run.stops?.map((stop) => stop.order_id)).toEqual([order.plain]);
    expect(await runCount()).toBe(before + 1);
    expect((await poolItems()).some((item) => item.order_id === order.plain)).toBe(false);
  });

  // Break caught: a change after the read that the save does not see, for any kind of fact the planner reviewed; or a refusal that leaves a run, a stop or a claim behind.
  const CLASSES: readonly (readonly [string, Part, (id: string) => Promise<void>])[] = [
    ['the recipient’s name', 'byName', (id) => correctRecipient(id, { name: 'Ama Serwaa' })],
    [
      'the recipient’s number',
      'byNumber',
      (id) => correctRecipient(id, { phone: '+233240700999' }),
    ],
    [
      'the address',
      'byAddress',
      (id) => correctRecipient(id, { location: { address: '70 Madina Estate, by the pharmacy' } }),
    ],
    [
      'the landmark',
      'byLandmark',
      (id) =>
        correctRecipient(id, {
          location: { address: '8 Madina Estate', landmark: 'Behind the clinic' },
        }),
    ],
    [
      'the note a call took',
      'byNote',
      (id) => recordCall(id, { outcome: 'confirmed', refined_location_note: 'The blue gate' }),
    ],
    ['the zone', 'byZone', (id) => moveZone(id, '5 Adenta Road, behind the church')],
    [
      'who pays',
      'byAmount',
      // No operation changes who pays of a parcel that stays cleared for a run (an approved correction to the sender takes it out of the pool: see the test after these), so the administrator does.
      (id) =>
        arranged([
          `update "order" set payer_allocation = payer_allocation || '{"payer_intent": "SPLIT"}'::jsonb where id = $1`,
          [id],
        ]),
    ],
    [
      'the size class',
      'bySize',
      (id) => arranged([`update "order" set size_class = 'LARGE' where id = $1`, [id]]),
    ],
    [
      'the handling',
      'byHandling',
      (id) =>
        arranged([
          `update "order" set is_serialized_goods = true, serial_imei = '356938035643809' where id = $1`,
          [id],
        ]),
    ],
    [
      'the day, revised and revised back',
      'byDay',
      async (id) => {
        await reviseDay(id, days.nextDay);
        await reviseDay(id, days.day);
      },
    ],
  ];

  it.each(CLASSES)(
    'refuses a save that reviewed %s as it was, and nothing is created',
    async (_what, part, change) => {
      const id = order[part];
      const seen = await reviewed([id]);
      await change(id);
      expect(await revisionOf(id)).not.toBe(seen[0]?.revision);

      const runs = await runCount();
      const refused = await create(officer, {
        order_ids: [id],
        service_date: days.day,
        reviewed: seen,
      });
      expect(refused.status, refused.text).toBe(409);
      expect(problem(refused).code).toBe('STATE_CONFLICT');
      expect(problem(refused).details?.rule).toBe('parcel_changed');
      expect(violated(refused)).toEqual(['/order_ids/0 parcel_changed STATE_CONFLICT']);
      expect(await runCount()).toBe(runs);
      expect(await stopCount(id)).toBe(0);
      expect((await poolItems()).some((item) => item.order_id === id)).toBe(true);

      // The planner who reads it again saves what the pool shows now.
      const again = await create(officer, {
        order_ids: [id],
        service_date: days.day,
        reviewed: await reviewed([id]),
      });
      expect(again.status, again.text).toBe(201);
    },
  );

  // Break caught: a parcel that a payer correction takes out of the commercial gate being told as a changed parcel (the older rule says why, first), or saved.
  it('tells a parcel an approved payer correction took out of the pool by the commercial gate, which is judged first', async () => {
    const id = order.byPayer;
    const seen = await reviewed([id]);
    await correctPayer(id, 'SENDER_PAYS_FULL');
    expect((await poolItems()).some((item) => item.order_id === id)).toBe(false);
    const runs = await runCount();
    const refused = await create(officer, {
      order_ids: [id],
      service_date: days.day,
      reviewed: seen,
    });
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('ORDER_NOT_COMMERCIALLY_CLEARED');
    expect(violated(refused)).toEqual([
      '/order_ids/0 not_commercially_cleared ORDER_NOT_COMMERCIALLY_CLEARED',
    ]);
    expect(await runCount()).toBe(runs);
  });

  // Break caught: a save that checks the first parcel only, or one that saves the parcels that did not change.
  it('refuses the whole save when only the second parcel of a visit changed, and the first is not taken', async () => {
    const seen = await reviewed([order.visitA, order.visitB]);
    await correctRecipient(order.visitB, { name: 'Ama Serwaa' });

    const runs = await runCount();
    const refused = await create(officer, {
      order_ids: [order.visitA, order.visitB],
      service_date: days.day,
      reviewed: seen,
    });
    expect(refused.status, refused.text).toBe(409);
    expect(problem(refused).details?.rule).toBe('parcel_changed');
    // Only the parcel that changed is named, at its place in the list.
    expect(violated(refused)).toEqual(['/order_ids/1 parcel_changed STATE_CONFLICT']);
    expect(await runCount()).toBe(runs);
    expect(await stopCount(order.visitA, order.visitB)).toBe(0);
    const pool = (await poolItems()).map((item) => item.order_id);
    expect(pool).toEqual(expect.arrayContaining([order.visitA, order.visitB]));
  });

  // Break caught: a revision that is no order's own (swapped between two orders it passes), or a made-up one that passes.
  it('judges each order by its own revision: another order’s, or none the pool gave, is a changed parcel', async () => {
    const [a, b] = await reviewed([order.swapA, order.swapB]);
    const runs = await runCount();
    const swapped = await create(officer, {
      order_ids: [order.swapA, order.swapB],
      service_date: days.day,
      reviewed: [
        { order_id: order.swapA, revision: b?.revision },
        { order_id: order.swapB, revision: a?.revision },
      ],
    });
    expect(swapped.status, swapped.text).toBe(409);
    expect(violated(swapped)).toEqual([
      '/order_ids/0 parcel_changed STATE_CONFLICT',
      '/order_ids/1 parcel_changed STATE_CONFLICT',
    ]);
    const invented = await create(officer, {
      order_ids: [order.swapA],
      service_date: days.day,
      reviewed: [{ order_id: order.swapA, revision: 'not-a-revision' }],
    });
    expect(invented.status, invented.text).toBe(409);
    expect(await runCount()).toBe(runs);
  });

  // Break caught: a refusal of what the planner could not have changed: a call that confirms a parcel and alters nothing of what was reviewed.
  it('does not refuse a save because the recipient was called and confirmed, which changes nothing reviewed', async () => {
    const seen = await reviewed([order.quiet]);
    await recordCall(order.quiet, { outcome: 'confirmed' });
    expect(await revisionOf(order.quiet)).toBe(seen[0]?.revision);
    const saved = await create(officer, {
      order_ids: [order.quiet],
      service_date: days.day,
      reviewed: seen,
    });
    expect(saved.status, saved.text).toBe(201);
  });

  // Break caught: a client that sends no list is refused, or one that sends a wrong list is read as none.
  it('keeps its old behaviour for a request without the list, and refuses a list that is not the request’s', async () => {
    // Older clients: a change after the read is not seen, as before.
    await correctRecipient(order.unlisted, { name: 'Ama Serwaa' });
    const unlisted = await create(officer, { order_ids: [order.unlisted], service_date: days.day });
    expect(unlisted.status, unlisted.text).toBe(201);

    const seen = await reviewed([order.lists, order.listsToo]);
    const runs = await runCount();
    const attempt = async (list: readonly Record<string, unknown>[]): Promise<TestResponse> =>
      create(officer, {
        order_ids: [order.lists, order.listsToo],
        service_date: days.day,
        reviewed: list,
      });
    const incomplete = await attempt([seen[0] ?? {}]);
    expect(incomplete.status, incomplete.text).toBe(400);
    expect(problem(incomplete).code).toBe('VALIDATION_FAILED');
    expect(violated(incomplete)).toEqual(['/reviewed reviewed_incomplete']);

    const foreign = await attempt([...seen, { order_id: randomUUID(), revision: 'a'.repeat(32) }]);
    expect(foreign.status, foreign.text).toBe(400);
    expect(violated(foreign)).toEqual(['/reviewed/2 reviewed_foreign']);

    const twice = await attempt([...seen, seen[0] ?? {}]);
    expect(twice.status, twice.text).toBe(400);
    expect(violated(twice)).toEqual(['/reviewed/2 reviewed_duplicate']);
    expect(await runCount()).toBe(runs);
  });

  // Break caught: a retry that is judged again by the revisions of the day, or one that makes a second run.
  it('answers a retry under its key as it answered, and judges nothing again', async () => {
    const key = randomUUID();
    const body = {
      order_ids: [order.replayed],
      service_date: days.day,
      reviewed: await reviewed([order.replayed]),
    };
    const first = await create(officer, body, key);
    expect(first.status, first.text).toBe(201);
    const runs = await runCount();
    // What the save reviewed is no longer what the order is.
    await correctRecipient(order.replayed, { name: 'Ama Serwaa' });
    const retry = await create(officer, body, key);
    expect(retry.status, retry.text).toBe(201);
    expect((retry.json() as Run).id).toBe((first.json() as Run).id);
    expect(await runCount()).toBe(runs);
  });

  // Break caught: a loser of two saves of one order that is told it was changed, or both saved.
  it('lets one of two officers take an order and tells the other by the rule that already held', async () => {
    const seen = await reviewed([order.raced]);
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    const runs = await runCount();
    try {
      await holder.query('begin');
      await holder.query(`select 1 from "order" where id = $1 for update`, [order.raced]);
      const body = { order_ids: [order.raced], service_date: days.day, reviewed: seen };
      const both = Promise.all([create(officer, body), create(colleague, body)]);
      // Both are waiting for the order when the holder lets it go.
      for (let waited = 0; waited < 600; waited += 1) {
        const waiting = await routes.admin.query<{ n: string }>(
          `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (Number(waiting.rows[0]?.n ?? 0) >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.query('commit');
      const answers = await both;
      expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409]);
      const loser = answers.find((answer) => answer.status === 409);
      expect(loser === undefined ? [] : violated(loser)).toEqual([
        '/order_ids/0 already_on_a_run STATE_CONFLICT',
      ]);
    } finally {
      await holder.end();
    }
    expect(await runCount()).toBe(runs + 1);
    expect(await stopCount(order.raced)).toBe(1);
  });
});

describe('a resumed plan (addDeliveryStops)', () => {
  let draft = '';

  // Break caught: a draft that cannot be opened beside the list (the base of the cases below).
  it('opens a draft the planner then adds to', async () => {
    const response = await create(officer, {
      order_ids: [order.draftBase],
      service_date: days.day,
      reviewed: await reviewed([order.draftBase]),
    });
    expect(response.status, response.text).toBe(201);
    draft = (response.json() as Run).id;
  });

  // Break caught: an addition that does not look at the list, one that takes the parcels that did not change, or one that moves the run's version while it refuses.
  it('refuses the whole addition when a parcel changed, and the draft stays as it was', async () => {
    const seen = await reviewed([order.addA, order.addB]);
    await correctRecipient(order.addB, { name: 'Ama Serwaa' });
    const before = await readRun(draft);

    const refused = await addStops(officer, draft, before.etag, {
      order_ids: [order.addA, order.addB],
      reviewed: seen,
    });
    expect(refused.status, refused.text).toBe(409);
    expect(problem(refused).code).toBe('STATE_CONFLICT');
    expect(problem(refused).details?.rule).toBe('parcel_changed');
    expect(violated(refused)).toEqual(['/order_ids/1 parcel_changed STATE_CONFLICT']);

    const after = await readRun(draft);
    expect(after.etag).toBe(before.etag);
    expect(after.run.stops?.map((stop) => stop.order_id)).toEqual([order.draftBase]);
    expect(await stopCount(order.addA, order.addB)).toBe(0);
  });

  // Break caught: an addition that refuses what the planner reviewed unchanged, or that is not told what the pool gave now.
  it('adds the parcels when the planner has read them again', async () => {
    const before = await readRun(draft);
    const added = await addStops(officer, draft, before.etag, {
      order_ids: [order.addA, order.addB],
      reviewed: await reviewed([order.addA, order.addB]),
    });
    expect(added.status, added.text).toBe(200);
    expect((added.json() as Run).stops?.map((stop) => stop.order_id)).toEqual([
      order.draftBase,
      order.addA,
      order.addB,
    ]);
  });

  // Break caught: a list that is judged for the addition and not for the creation, or the other way: its shape is the same for both.
  it('keeps its old behaviour for a request without the list, and refuses a list that is not the request’s', async () => {
    const seen = await reviewed([order.addLater, order.unlistedAdd]);
    const before = await readRun(draft);
    const incomplete = await addStops(officer, draft, before.etag, {
      order_ids: [order.addLater, order.unlistedAdd],
      reviewed: [seen[0] ?? {}],
    });
    expect(incomplete.status, incomplete.text).toBe(400);
    expect(violated(incomplete)).toEqual(['/reviewed reviewed_incomplete']);
    expect((await readRun(draft)).etag).toBe(before.etag);

    // Without the list a change after the read is not seen, as before.
    await correctRecipient(order.unlistedAdd, { name: 'Ama Serwaa' });
    const plain = await addStops(officer, draft, before.etag, {
      order_ids: [order.addLater, order.unlistedAdd],
    });
    expect(plain.status, plain.text).toBe(200);
  });

  // Break caught: a first parcel that is taken while the second is refused, in the first plan of a draft that the pool offered with another.
  it('also holds for the first of two parcels, whichever changed', async () => {
    const seen = await reviewed([order.firstOfTwo]);
    await correctRecipient(order.firstOfTwo, { phone: '+233240700998' });
    const before = await readRun(draft);
    const refused = await addStops(officer, draft, before.etag, {
      order_ids: [order.firstOfTwo],
      reviewed: seen,
    });
    expect(refused.status, refused.text).toBe(409);
    expect(violated(refused)).toEqual(['/order_ids/0 parcel_changed STATE_CONFLICT']);
    expect((await readRun(draft)).etag).toBe(before.etag);
    expect(await stopCount(order.firstOfTwo)).toBe(0);
  });
});
