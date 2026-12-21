import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, staffContext } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  contentTypesOf,
  expectRefused,
  formsOfNumber,
  type Effects,
  globalEffects,
  movedToHub,
  refusalOf,
  refusedToEveryoneElse,
  renewed,
  retriedBy,
  revoked,
  riderCaller as riding,
  riderEffectsOf,
  runEffectsOf,
  sent,
  signedInVendor,
  sinksText,
  staffCaller as staff,
  vendorCaller as sending,
  type Caller,
} from './support/negative-access.js';
import { insertRider, riderRow } from './support/riders.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { clientFor, sqlState } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 5 of 9): **the planning of a delivery run, its edits and the rider's own reorder refuse whoever may not make or read them**, at the five surfaces of
 * `standards/engineering-standards.md` section 3.1 and for the rows of `standards/security-test-matrix.md` they are held to (`GBT-GS14` for the pool's and the runs' lists, `GBT-I1`, `GBT-I3`, `GBT-I4`, `GBT-I5` and
 * `GBT-I6` for the writes' retries, `GBT-D4`, `GBT-D5`, `GBT-D8`, `GBT-F4` and `GBT-F6` at the database, `GBT-Y5` and `GBT-Y8` for the worker). The operations are `listReadyPool`, `createDeliveryRun`,
 * `listDeliveryRuns`, `getDeliveryRun`, `setDeliveryStopOrder`, `assignDeliveryRider`, `releaseDeliveryRunForConfirmation`, `addDeliveryStops`, `removeDeliveryStop`, `transferDeliveryStops`, `cancelDeliveryRun`,
 * `reopenDeliveryRun` and `reorderMyDeliveryStops`. For each, **a valid control succeeds** and **each principal that must be refused is refused with its own status and code and leaves nothing behind** (no row of any
 * table of the run, no event, no envelope, no notification, no stored answer, no move of the run's state, version, rider or stops, no move of the parcels it carries): an officer of another hub, a staff member holding
 * neither key (Finance), a session that lost the key or was revoked, a Vendor (the sender of the parcels included), the rider that holds the run, a rider that does not and the rider the run was taken from.
 *
 * What the sweeps (`negative-access-sweep`, `refusal-order-sweep`) and the family's own files already hold is not repeated: the caller with no session, the principal types an operation does not serve, the existence
 * rule for a Vendor and a Rider; the rules of the planning and the edits themselves (`delivery-run-planning`, `-edits`, `-release`). The day's readiness is `rider-readiness-negative-access`'s.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-planning-negative-access.db.test.ts`
 */
const RUNS = `${API}/delivery-runs`;
const POOL = `${API}/ready-pool`;
const REMOVAL = 'FIXTURE_NA_STOP_REMOVAL';
const CANCELLATION = 'FIXTURE_NA_RUN_CANCEL';

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let vendorBrowser: TestClient;
let officer: Actor;
let senior: Actor;
let officerB: Actor;
let finance: Actor;
let holder: ArrangedRider;
let stranger: ArrangedRider;
let former: ArrangedRider;

/** The parcels of the file, one intake of them, handed out in the order they are asked for. */
let parcels: string[] = [];
let taken = 0;
const take = (count: number): string[] => {
  const given = parcels.slice(taken, taken + count);
  if (given.length !== count) throw new Error('the file arranged too few parcels');
  taken += count;
  return given;
};

/** A run of the file: the run, the order of its stops and the token it was last read at. */
interface Planned {
  readonly id: string;
  readonly etag: string;
  readonly orders: readonly string[];
  readonly stops: readonly string[];
}

/** An officer of the first hub of its own: `renewed` changes the identity it is given, so each narrowing starts from one that was not narrowed before. */
const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  officer = await anOfficer();
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  former = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [REMOVAL, CANCELLATION],
  );
  parcels = await doorstepOrders(
    routes,
    vendor,
    days,
    Array.from({ length: 50 }, (_unused, index) => ({
      name: `Planning ${String(index)}`,
      phone: `+23324083${String(1000 + index)}`,
      address: `${String(index + 1)} Planning Refusal Street`,
      date: days.day,
    })),
  );
}, 400_000);

afterAll(async () => {
  await routes.stop();
});

/** A write of the staff or of a rider: the body, the headers it carries and the origin its surface sends. */
const write = (
  who: Caller,
  method: 'post' | 'put',
  path: string,
  body: Record<string, unknown> | undefined,
  headers: Record<string, string>,
): Promise<TestResponse> => sent(who, method, `${API}${path}`, body, headers);

const tagOf = async (who: Caller, run: string): Promise<string> => {
  const answer = await who.client.get(`${RUNS}/${run}`);
  expect(answer.status, answer.text).toBe(200);
  return answer.header('etag') ?? '';
};

/** A draft of the first hub, made through the route by the officer (`createDeliveryRun`), each stop in the order given. */
async function drafted(orders: readonly string[], maker: Actor = officer): Promise<Planned> {
  const made = await maker.client.post(
    RUNS,
    { order_ids: orders, service_date: days.day },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(made.status, made.text).toBe(201);
  const run = made.json() as { id: string; stops: { id: string }[] };
  return {
    id: run.id,
    etag: made.header('etag') ?? '',
    orders,
    stops: run.stops.map((stop) => stop.id),
  };
}

/** The rider of a run set by the officer through the route (`assignDeliveryRider`), the token the answer gives. */
async function given(run: Planned, rider: ArrangedRider): Promise<Planned> {
  const answer = await officer.client.post(
    `${RUNS}/${run.id}/assign-rider`,
    { rider_id: rider.id },
    { origin: OPS, headers: { 'If-Match': run.etag } },
  );
  expect(answer.status, answer.text).toBe(200);
  return { ...run, etag: answer.header('etag') ?? run.etag };
}

/** Whose reads a run is: its run, taken from the former rider and given to the holder. */
let reads: Planned;
/** The stranger's own draft, so that it is "a rider of another run" and not a rider with nothing. */
let strangers: Planned;
/** Two parcels no run holds: the pool of the day. */
let pooled: string[] = [];

const GROUPS = {
  /** The staff-only members of a run's read: the blockers and the token of the approval, the counts and the money of the draft, the approvals and the recall. */
  staffOnly: [
    'blockers',
    'review_token',
    'parcel_count',
    'visit_count',
    'possible_collection_minor',
    'approval',
    'approval_history',
    'recall',
  ],
} as const;

describe('the pool, the list and one run: who reads what (query and API surfaces; lists; GBT-GS14)', () => {
  beforeAll(async () => {
    const [a = '', b = ''] = take(2);
    reads = await drafted([a, b]);
    reads = await given(reads, former);
    reads = await given(reads, holder);
    const [c = ''] = take(1);
    strangers = await given(await drafted([c]), stranger);
    pooled = take(2);
  }, 120_000);

  const poolOf = (who: Caller, query = ''): Promise<TestResponse> =>
    who.client.get(`${POOL}?service_date=${days.day}&page_size=100${query}`);

  // Break caught: a pool that gives another hub's parcels, a refusal where the hub is not the session's (which says which hubs exist), a pool served to a Vendor, a staff member without the key or a rider.
  it('shows the hub’s parcels to its officers alone, and a hub outside the grant and a hub that does not exist are one empty page (GBT-GS14)', async () => {
    const own = poolOf(staff(officer));
    const items = ((await own).json() as { items: { order_id: string }[] }).items.map(
      (item) => item.order_id,
    );
    expect(items).toEqual(expect.arrayContaining(pooled));
    expect(items).not.toEqual(expect.arrayContaining([...reads.orders]));
    const other = await poolOf(staff(officerB));
    expect(other.status, other.text).toBe(200);
    expect((other.json() as { items: unknown[] }).items).toEqual([]);

    const outside = await poolOf(staff(officer), `&hub_id=${HUB_B}`);
    const nowhere = await poolOf(staff(officer), `&hub_id=${randomUUID()}`);
    expect(outside.status, outside.text).toBe(200);
    expect(outside.json()).toEqual(nowhere.json());
    expect((outside.json() as { items: unknown[] }).items).toEqual([]);
    expect((await poolOf(staff(officerB), `&hub_id=${HUB_A}`)).json()).toEqual(outside.json());
    const everywhere = await routes.platformAdmin();
    const admin = await poolOf(staff(everywhere), `&hub_id=${HUB_A}`);
    expect(
      (admin.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id),
    ).toEqual(expect.arrayContaining(pooled));
    expect((await poolOf(staff(everywhere), `&hub_id=${randomUUID()}`)).json()).toEqual(
      outside.json(),
    );

    // No statement against the pool for a hub outside the grant: the time of its walk would tell whether the hub exists and how much it holds.
    const touching = (statements: readonly string[]): string[] =>
      statements.filter((statement) => statement.includes('ready_pool'));
    const seen = await routes.kit.trace(() => poolOf(staff(officer), `&hub_id=${HUB_A}`));
    expect(
      touching(seen.statements).length,
      'the finder sees the read of the hub’s own pool',
    ).toBeGreaterThan(0);
    const foreign = await routes.kit.trace(() => poolOf(staff(officer), `&hub_id=${HUB_B}`));
    expect(touching(foreign.statements)).toEqual([]);

    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    for (const [label, who, expected] of [
      ['a revoked session', staff(ended), [401, 'SESSION_INVALID']],
      ['a session that lost the key', staff(narrowed), [403, 'PERMISSION_DENIED']],
      ['Finance', staff(finance), [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', sending(vendorBrowser), [403, 'PERMISSION_DENIED']],
      ['a rider (the pool is the portal’s alone)', riding(holder), [401, 'SESSION_INVALID']],
    ] as const) {
      expect(refusalOf(await poolOf(who)), label).toEqual(expected);
    }
  });

  // Break caught: a list that gives another hub's runs, a rider that reads a draft that is not its own (or one it was taken from), a rider given the staff's counts, or a hub outside the grant that is asked of the database.
  it('lists the hub’s runs to its officers, a rider’s own runs to the rider, and a hub outside the grant is one empty page (GBT-GS14)', async () => {
    const idsOf = async (who: Caller, query = ''): Promise<string[]> => {
      const answer = await who.client.get(`${RUNS}?page_size=100${query}`);
      expect(answer.status, answer.text).toBe(200);
      return (answer.json() as { items: { id: string }[] }).items.map((item) => item.id);
    };
    expect(await idsOf(staff(officer))).toEqual(expect.arrayContaining([reads.id, strangers.id]));
    expect(await idsOf(staff(officerB))).toEqual([]);
    expect(await idsOf(riding(holder))).toEqual([reads.id]);
    expect(await idsOf(riding(stranger))).toEqual([strangers.id]);
    expect(await idsOf(riding(former))).toEqual([]);
    const rider = await riding(holder).client.get(RUNS);
    for (const member of ['parcel_count', 'visit_count', 'possible_collection_minor']) {
      expect(rider.text, `the rider's list holds no ${member}`).not.toContain(`"${member}"`);
    }

    const outside = await officer.client.get(`${RUNS}?hub_id=${HUB_B}`);
    const nowhere = await officer.client.get(`${RUNS}?hub_id=${randomUUID()}`);
    expect(outside.status, outside.text).toBe(200);
    expect(outside.json()).toEqual(nowhere.json());
    expect((outside.json() as { items: unknown[] }).items).toEqual([]);
    expect((await officerB.client.get(`${RUNS}?hub_id=${HUB_A}`)).json()).toEqual(outside.json());
    const touching = (statements: readonly string[]): string[] =>
      statements.filter((statement) => /\bfrom delivery_run as r\b/.test(statement));
    const seen = await routes.kit.trace(() => officer.client.get(`${RUNS}?hub_id=${HUB_A}`));
    expect(
      touching(seen.statements).length,
      'the finder sees the read of the hub’s own runs',
    ).toBeGreaterThan(0);
    const foreign = await routes.kit.trace(() => officer.client.get(`${RUNS}?hub_id=${HUB_B}`));
    expect(touching(foreign.statements)).toEqual([]);

    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    for (const [label, who, expected] of [
      ['a revoked session', ended.client, [401, 'SESSION_INVALID']],
      ['a session that lost the key', narrowed.client, [403, 'PERMISSION_DENIED']],
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', vendorBrowser, [403, 'PERMISSION_DENIED']],
    ] as const) {
      expect(refusalOf(await who.get(RUNS)), label).toEqual(expected);
    }
  });

  // Break caught: a run read by an officer of another hub (or told apart from one that does not exist), by a rider that does not hold it or no longer holds it, by a Vendor or by Finance; the staff's blockers, token and counts read by a rider.
  it('gives a run to the officers of its hub and to the rider that holds it, in its own form, and to no one else', async () => {
    const runPath = `${RUNS}/${reads.id}`;
    const asStaff = await officer.client.get(runPath);
    expect(asStaff.status, asStaff.text).toBe(200);
    const staffRun = asStaff.json() as Record<string, unknown>;
    for (const member of GROUPS.staffOnly) {
      expect(staffRun, `the officer's read holds ${member}`).toHaveProperty(member);
    }
    expect(asStaff.text, 'staff are given no number to dial').not.toContain('"recipient_phone":');

    const asRider = await holder.client.get(runPath);
    expect(asRider.status, asRider.text).toBe(200);
    for (const member of GROUPS.staffOnly) {
      expect(asRider.json(), `the rider's read holds no ${member}`).not.toHaveProperty(member);
    }
    expect((asRider.json() as { assigned_rider_id: string }).assigned_rider_id).toBe(holder.id);

    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    const before = await runEffectsOf(routes, reads.id);
    for (const [label, who, expected] of [
      ['a revoked session', ended.client, [401, 'SESSION_INVALID']],
      ['a session that lost the key', narrowed.client, [403, 'PERMISSION_DENIED']],
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', vendorBrowser, [403, 'PERMISSION_DENIED']],
      ['an officer of another hub', officerB.client, [403, 'HUB_SCOPE_VIOLATION']],
      ['a rider of another run', stranger.client, [404, 'NOT_FOUND']],
      ['the rider the run was taken from', former.client, [404, 'NOT_FOUND']],
    ] as const) {
      expect(refusalOf(await who.get(runPath)), label).toEqual(expected);
    }
    // A run that does not exist is what a rider that does not hold one is told, to the letter.
    const absent = await stranger.client.get(`${RUNS}/${randomUUID()}`);
    const notMine = await stranger.client.get(runPath);
    const strip = (text: string): string => text.replace(/"request_id":"[^"]+"/, '');
    expect(strip(notMine.text)).toEqual(strip(absent.text));
    expect(refusalOf(await officer.client.get(`${RUNS}/${randomUUID()}`))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(await runEffectsOf(routes, reads.id), 'a read writes nothing').toEqual(before);
  });
});

/** Every principal a write on a run is refused to, with the run counted before and after, and a run that does not exist told as such. */
async function refusedOnARun(
  run: string,
  key: string,
  ask: (who: Caller, id: string) => Promise<TestResponse>,
): Promise<void> {
  await refusedToEveryoneElse(routes, {
    capable: anOfficer,
    key,
    effects: () => runEffectsOf(routes, run),
    ask: (who) => ask(who, run),
    finance,
    vendor: vendorBrowser,
    // The guard tells a run of another hub from one that does not exist, to a staff member alone: `HUB_SCOPE_VIOLATION`.
    foreign: [officerB, 403, 'HUB_SCOPE_VIOLATION'],
    // The routes of the planning serve the Ops portal alone: a rider holding the run, a rider of another and the rider it was taken from are refused by the surface, before the assignment is looked at.
    riders: [
      ['the rider that holds the run', holder, 403, 'PERMISSION_DENIED'],
      ['a rider of another run', stranger, 403, 'PERMISSION_DENIED'],
      ['the rider the run was taken from', former, 403, 'PERMISSION_DENIED'],
    ],
  });
  await expectRefused(
    'a run that does not exist',
    () => runEffectsOf(routes, run),
    () => ask(staff(officer), randomUUID()),
    [404, 'NOT_FOUND'],
  );
}

/** The retry of a write on a run: what the maker, the same officer under a session that lost the hub and the one that lost the key are told. */
const retriedOnARun = (
  run: string,
  key: string,
  status: number,
  ask: (who: Caller, id: string, idempotency: string, changed: boolean) => Promise<TestResponse>,
) =>
  retriedBy(routes, {
    capable: anOfficer,
    key,
    effects: () => runEffectsOf(routes, run),
    ask: (who, idempotency, changed) => ask(who, run, idempotency, changed),
    status,
    hub: [403, 'HUB_SCOPE_VIOLATION'],
  });

const stopsOf = async (run: string): Promise<string> =>
  (await runEffectsOf(routes, run)).state as string;

describe('opening a draft (createDeliveryRun; API and cached-response surfaces; GBT-I1, GBT-I3, GBT-I4, GBT-I5, GBT-I6)', () => {
  /** The rows the creation of a run writes beyond the run it makes: every run and stop of the file, the claim of the parcels and the global counts. */
  const creationEffects = async (orders: readonly string[]): Promise<Effects> => {
    const [row] = await routes.rows<{ runs: number; stops: number; claims: number }>(
      `select (select count(*)::int from delivery_run) as runs, (select count(*)::int from delivery_stop) as stops,
              (select count(*)::int from delivery_stop where order_id = any($1::uuid[])) as claims`,
      [orders],
    );
    return {
      runs: row?.runs ?? -1,
      stops: row?.stops ?? -1,
      claims: row?.claims ?? -1,
      ...(await globalEffects(routes)),
    };
  };
  const create = (who: Caller, body: Record<string, unknown>, key: string = randomUUID()) =>
    write(who, 'post', '/delivery-runs', body, { 'Idempotency-Key': key });

  // Break caught: a run opened by a principal that must be refused (another hub, no key, a Vendor, a rider), a refusal that wrote a run, a stop, a claim, an event or a stored answer, or the existence of a parcel of another hub told.
  it('is opened by the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = '', b = ''] = take(2);
    const body = { order_ids: [a, b], service_date: days.day };
    const effects = () => creationEffects([a, b]);
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.run.create' });
    for (const [label, who, expected] of [
      ['a revoked session', staff(ended), [401, 'SESSION_INVALID']],
      ['a session that lost the key', staff(narrowed), [403, 'PERMISSION_DENIED']],
      ['Finance, with neither key', staff(finance), [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', sending(vendorBrowser), [403, 'PERMISSION_DENIED']],
      ['the rider that holds a run', riding(holder), [403, 'PERMISSION_DENIED']],
      ['a rider of another run', riding(stranger), [403, 'PERMISSION_DENIED']],
      // An officer of another hub is told what it is told of a parcel that is not there: the parcels of another hub are not its own to take, and the refusal does not say that they exist.
      ['an officer of another hub', staff(officerB), [400, 'VALIDATION_FAILED']],
    ] as const) {
      await expectRefused(label, effects, () => create(who, body), expected);
    }
    const missing = await create(staff(officerB), {
      ...body,
      order_ids: [randomUUID(), randomUUID()],
    });
    const foreign = await create(staff(officerB), body);
    expect(
      (foreign.json() as { details?: { violations?: unknown } }).details?.violations,
      'a parcel of another hub is told as one that is not there',
    ).toEqual((missing.json() as { details?: { violations?: unknown } }).details?.violations);

    const before = await effects();
    const made = await create(staff(officer), body);
    expect(made.status, made.text).toBe(201);
    const after = await effects();
    expect(after.runs).toBe(Number(before.runs) + 1);
    expect(after.stops).toBe(Number(before.stops) + 2);
    expect(after.claims).toBe(2);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    // The run's side writes no envelope and no notification: nobody is told anything by the planning.
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I1`, `GBT-I3`, `GBT-I4`, `GBT-I5`, `GBT-I6`): a stored answer told to the same officer under a session that no longer reaches the hub (it names the run, its code and the parcels' cards), a changed body accepted under the key, one principal given another's answer, or another operation of the same principal refused for sharing the key.
  it('is the first answer to the officer that opened the run, a conflict for another request, and never an answer to a session that lost the hub or the key', async () => {
    const [a = '', b = '', c = ''] = take(3);
    const body = { order_ids: [a], service_date: days.day };
    const effects = () => creationEffects([a, b, c]);
    const { first, maker } = await retriedBy(routes, {
      capable: anOfficer,
      key: 'dispatch.run.create',
      effects,
      ask: (who, idempotency, changed) =>
        create(who, changed ? { ...body, order_ids: [b] } : body, idempotency),
      status: 201,
      // What a fresh key would be told by that session: the parcel is not its hub's.
      hub: [400, 'VALIDATION_FAILED'],
    });
    const opened = first.json() as { id: string; code: string };
    // I1 and I6: another principal under the same text of key executes on its own and is told its own answer.
    const key = randomUUID();
    const mine = await create(staff(maker), { order_ids: [b], service_date: days.day }, key);
    expect(mine.status, mine.text).toBe(201);
    const theirs = await create(staff(senior), { order_ids: [c], service_date: days.day }, key);
    expect(theirs.status, theirs.text).toBe(201);
    expect(theirs.text).not.toBe(mine.text);
    expect((theirs.json() as { id: string }).id).not.toBe((mine.json() as { id: string }).id);
    // I5: the same officer, the same key, another operation: no collision.
    const reordered = await write(
      staff(maker),
      'put',
      `/delivery-runs/${opened.id}/stops`,
      {
        ordered_stop_ids: (first.json() as { stops: { id: string }[] }).stops.map(
          (stop) => stop.id,
        ),
      },
      { 'If-Match': first.header('etag') ?? '', 'Idempotency-Key': key },
    );
    expect(reordered.status, reordered.text).toBe(200);
  });
});

describe('the order of the stops, the rider and the release (API and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  const orderOf = (
    who: Caller,
    id: string,
    stops: readonly string[],
    etag: string,
    key: string = randomUUID(),
  ) =>
    write(
      who,
      'put',
      `/delivery-runs/${id}/stops`,
      { ordered_stop_ids: stops },
      { 'If-Match': etag, 'Idempotency-Key': key },
    );

  // Break caught: a sequence set by a principal that must be refused (another hub, no key, a Vendor, a rider of any run), a refusal that moved a stop, the version or the token, or one that wrote an event or a stored answer.
  it('sets the sequence for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = '', b = '', c = ''] = take(3);
    const run = await drafted([a, b, c]);
    const reversed = [...run.stops].reverse();
    await refusedOnARun(run.id, 'dispatch.run.sequence', (who, id) =>
      orderOf(who, id, reversed, run.etag),
    );
    const before = await runEffectsOf(routes, run.id);
    const done = await orderOf(staff(officer), run.id, reversed, run.etag);
    expect(done.status, done.text).toBe(200);
    const after = await runEffectsOf(routes, run.id);
    expect(after.state).not.toBe(before.state);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
    expect((done.json() as { stops: { id: string }[] }).stops.map((stop) => stop.id)).toEqual(
      reversed,
    );
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a sequence told to a session that lost the hub or the key, or a changed request accepted under the key.
  it('is the first answer to the officer that set the sequence, and never an answer to a session that lost the hub or the key', async () => {
    const [a = '', b = ''] = take(2);
    const run = await drafted([a, b]);
    const [first = '', second = ''] = run.stops;
    await retriedOnARun(run.id, 'dispatch.run.sequence', 200, (who, id, key, changed) =>
      orderOf(who, id, changed ? [first, second] : [second, first], run.etag, key),
    );
  });

  // Break caught: a rider named for a run by a principal that must be refused, a refusal that moved the rider or wrote an event, or a rider of another hub taken.
  it('names the rider for the officers of the hub alone, and a rider of another hub is refused with nothing written', async () => {
    const [a = ''] = take(1);
    const run = await drafted([a]);
    const named = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const away = await insertRider(routes.admin, riderRow({ hubId: HUB_B }));
    const assign = (who: Caller, id: string, rider: string = named.id) =>
      write(
        who,
        'post',
        `/delivery-runs/${id}/assign-rider`,
        { rider_id: rider },
        { 'If-Match': run.etag },
      );
    await refusedOnARun(run.id, 'dispatch.run.assign', (who, id) => assign(who, id));
    await expectRefused(
      'a rider of another hub',
      () => runEffectsOf(routes, run.id),
      () => assign(staff(officer), run.id, away.id),
      [422, 'RIDER_UNAVAILABLE'],
    );
    const before = await runEffectsOf(routes, run.id);
    const done = await assign(staff(officer), run.id);
    expect(done.status, done.text).toBe(200);
    expect((done.json() as { assigned_rider_id: string }).assigned_rider_id).toBe(named.id);
    const after = await runEffectsOf(routes, run.id);
    expect(after.state).not.toBe(before.state);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });
});

describe('the release for calls (releaseDeliveryRunForConfirmation; API and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  let todays: string[] = [];
  let plate = 7000;
  beforeAll(async () => {
    todays = await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: 3 }, (_unused, index) => ({
        name: `Release ${String(index)}`,
        phone: `+23324084${String(1000 + index)}`,
        address: `${String(index + 1)} Release Refusal Street`,
        date: days.today,
      })),
    );
  }, 120_000);

  /** A run of today for a rider checked in today with a bike that passed its check, arranged as the release test arranges it: the release itself is the platform's own act. */
  async function ripe(order: string | undefined): Promise<string> {
    const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
    plate += 1;
    const checked = await rider.client.put(
      `${API}/riders/${rider.id}/readiness`,
      {
        service_date: days.today,
        status: 'CHECKED_IN',
        motorcycle_registration: `GW-${String(plate)}-26`,
        motorcycle_serviceable: true,
      },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(checked.status, checked.text).toBe(200);
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: [order ?? ''],
      date: days.today,
      rider: rider.id,
    });
    return run.id;
  }

  const release = (who: Caller, id: string, etag: string, key: string = randomUUID()) =>
    write(
      who,
      'post',
      `/delivery-runs/${id}/release`,
      {},
      { 'If-Match': etag, 'Idempotency-Key': key },
    );

  // Break caught: a run released for the rider's calls by a principal that must be refused (another hub, no key, a Vendor, a rider), or a refusal that began a call, moved the run or wrote an event.
  // AC-SLICE-002-52: clause: no customer gets a message (the release writes no outbox envelope and no notification).
  it('is released by the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const run = await ripe(todays[0]);
    const etag = await tagOf(staff(officer), run);
    await refusedOnARun(run, 'dispatch.run.assign', (who, id) => release(who, id, etag));
    const before = await runEffectsOf(routes, run);
    const done = await release(staff(officer), run, etag);
    expect(done.status, done.text).toBe(200);
    const after = await runEffectsOf(routes, run);
    expect(after.state).not.toBe(before.state);
    expect(after['all outbox'], 'nobody is told anything by the release').toBe(
      before['all outbox'],
    );
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a release told to a session that lost the hub or the key, or another run accepted under the key.
  it('is the first answer to the officer that released the run, and never an answer to a session that lost the hub or the key', async () => {
    const run = await ripe(todays[1]);
    const other = await ripe(todays[2]);
    const etag = await tagOf(staff(officer), run);
    const otherEtag = await tagOf(staff(officer), other);
    await retriedOnARun(run, 'dispatch.run.assign', 200, (who, id, key, changed) =>
      changed ? release(who, other, otherEtag, key) : release(who, id, etag, key),
    );
  });
});

describe('the edits of a draft (addDeliveryStops, removeDeliveryStop, transferDeliveryStops, cancelDeliveryRun, reopenDeliveryRun; API and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  type Act = 'add-stops' | 'remove-stop' | 'transfer-stops' | 'cancel' | 'reopen';
  const act = (
    who: Caller,
    id: string,
    path: Act,
    body: Record<string, unknown>,
    etag: string,
    key: string = randomUUID(),
  ) =>
    write(who, 'post', `/delivery-runs/${id}/${path}`, body, {
      'If-Match': etag,
      'Idempotency-Key': key,
    });

  /** What an allowed edit does: the run moves, one answer is stored and nobody is told anything. */
  async function allowed(run: string, ask: () => Promise<TestResponse>): Promise<TestResponse> {
    const before = await runEffectsOf(routes, run);
    const done = await ask();
    expect(done.status, done.text).toBe(200);
    const after = await runEffectsOf(routes, run);
    expect(after.state, 'the run moved').not.toBe(before.state);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    expect(after['all outbox'], 'nobody is told anything').toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
    return done;
  }

  // Break caught: a parcel added by a principal that must be refused, a refusal that took the parcel, wrote a stop, a claim or an event, or a parcel of another hub taken by its officer.
  it('adds parcels for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = '', x = ''] = take(2);
    const run = await drafted([a]);
    await refusedOnARun(run.id, 'dispatch.run.create', (who, id) =>
      act(who, id, 'add-stops', { order_ids: [x] }, run.etag),
    );
    await allowed(run.id, () =>
      act(staff(officer), run.id, 'add-stops', { order_ids: [x] }, run.etag),
    );
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of an addition (the run, its stops and their cards) told to a session that lost the hub or the key.
  it('is the first answer to the officer that added the parcels, and never an answer to a session that lost the hub or the key', async () => {
    const [a = '', x = '', y = ''] = take(3);
    const run = await drafted([a]);
    await retriedOnARun(run.id, 'dispatch.run.create', 200, (who, id, key, changed) =>
      act(who, id, 'add-stops', { order_ids: [changed ? y : x] }, run.etag, key),
    );
  });

  // Break caught: a parcel taken off a draft by a principal that must be refused, or a refusal that skipped a stop, released a claim or wrote an event.
  it('takes parcels off for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = '', b = ''] = take(2);
    const run = await drafted([a, b]);
    const body = { stop_ids: [run.stops[0]], reason_code: REMOVAL };
    await refusedOnARun(run.id, 'dispatch.run.create', (who, id) =>
      act(who, id, 'remove-stop', body, run.etag),
    );
    await allowed(run.id, () => act(staff(officer), run.id, 'remove-stop', body, run.etag));
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a removal told to a session that lost the hub or the key.
  it('is the first answer to the officer that took the parcels off, and never an answer to a session that lost the hub or the key', async () => {
    const [a = '', b = ''] = take(2);
    const run = await drafted([a, b]);
    await retriedOnARun(run.id, 'dispatch.run.create', 200, (who, id, key, changed) =>
      act(
        who,
        id,
        'remove-stop',
        { stop_ids: [run.stops[changed ? 1 : 0]], reason_code: REMOVAL },
        run.etag,
        key,
      ),
    );
  });

  // Break caught: a parcel moved to another draft by a principal that must be refused, or a refusal that left a parcel on neither draft or both, or wrote an event.
  it('moves parcels to another draft for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = '', b = '', c = ''] = take(3);
    const source = await drafted([a, b]);
    const target = await drafted([c]);
    const body = {
      stop_ids: [source.stops[0]],
      target_run_id: target.id,
      target_etag: target.etag,
    };
    await refusedOnARun(source.id, 'dispatch.run.create', (who, id) =>
      act(who, id, 'transfer-stops', body, source.etag),
    );
    expect(await stopsOf(target.id), 'the target kept what it had').toBe(
      (await runEffectsOf(routes, target.id)).state,
    );
    await allowed(source.id, () =>
      act(staff(officer), source.id, 'transfer-stops', body, source.etag),
    );
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a transfer told to a session that lost the hub or the key.
  it('is the first answer to the officer that moved the parcels, and never an answer to a session that lost the hub or the key', async () => {
    const [a = '', b = '', c = ''] = take(3);
    const source = await drafted([a, b]);
    const target = await drafted([c]);
    await retriedOnARun(source.id, 'dispatch.run.create', 200, (who, id, key, changed) =>
      act(
        who,
        id,
        'transfer-stops',
        {
          stop_ids: [source.stops[changed ? 1 : 0]],
          target_run_id: target.id,
          target_etag: target.etag,
        },
        source.etag,
        key,
      ),
    );
  });

  // Break caught: a run cancelled by a principal that must be refused, or a refusal that cancelled it, released a claim or wrote an event; the same for a cancelled run opened again.
  it('cancels a draft and opens it again for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [a = ''] = take(1);
    const run = await drafted([a]);
    const body = { reason_code: CANCELLATION };
    await refusedOnARun(run.id, 'dispatch.run.create', (who, id) =>
      act(who, id, 'cancel', body, run.etag),
    );
    const cancelled = await allowed(run.id, () =>
      act(staff(officer), run.id, 'cancel', body, run.etag),
    );
    const etag = cancelled.header('etag') ?? '';
    const back = { note: 'The rider is back' };
    await refusedOnARun(run.id, 'dispatch.run.create', (who, id) =>
      act(who, id, 'reopen', back, etag),
    );
    await allowed(run.id, () => act(staff(officer), run.id, 'reopen', back, etag));
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a cancellation or of an opening told to a session that lost the hub or the key.
  it.each([
    ['cancelDeliveryRun', 'cancel'],
    ['reopenDeliveryRun', 'reopen'],
  ] as const)(
    '%s is the first answer to the officer that did it, and never an answer to a session that lost the hub or the key',
    async (name, path) => {
      const [a = ''] = take(1);
      let run = await drafted([a]);
      if (name === 'reopenDeliveryRun') {
        const cancelled = await act(
          staff(officer),
          run.id,
          'cancel',
          { reason_code: CANCELLATION },
          run.etag,
        );
        expect(cancelled.status, cancelled.text).toBe(200);
        run = { ...run, etag: cancelled.header('etag') ?? '' };
      }
      await retriedOnARun(run.id, 'dispatch.run.create', 200, (who, id, key, changed) =>
        act(
          who,
          id,
          path,
          path === 'cancel'
            ? { reason_code: CANCELLATION, ...(changed ? { note: 'Another word' } : {}) }
            : { note: changed ? 'Another word' : 'Back' },
          run.etag,
          key,
        ),
      );
    },
  );
});

describe('the rider’s own reorder (reorderMyDeliveryStops; API and cached-response surfaces; GBT-D4, GBT-I3, GBT-I6)', () => {
  const reorder = (
    who: Caller,
    id: string,
    stops: readonly string[],
    etag: string,
    key: string = randomUUID(),
  ) =>
    write(
      who,
      'put',
      `/delivery-runs/${id}/my-stops`,
      { ordered_stop_ids: stops },
      { 'If-Match': etag, 'Idempotency-Key': key },
    );

  // Break caught: a reorder of a run by a staff member or a Vendor, by a rider that does not hold the run or no longer holds it (told apart from a run that does not exist), or a refusal that moved a stop.
  it('is the holding rider’s alone: every other principal is refused with nothing written, and a rider that does not hold the run is told what a run that does not exist is told', async () => {
    const [a = '', b = ''] = take(2);
    let run = await drafted([a, b]);
    const mine = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const left = await arrangedRider(routes.kit, routes.admin, HUB_A);
    run = await given(run, left);
    run = await given(run, mine);
    const own = await tagOf(riding(mine), run.id);
    const reversed = [...run.stops].reverse();
    const effects = () => runEffectsOf(routes, run.id);
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    for (const [label, who, expected] of [
      ['a revoked session', staff(ended), [401, 'SESSION_INVALID']],
      [
        'an officer of the hub (the route is the Rider app’s)',
        staff(officer),
        [403, 'PERMISSION_DENIED'],
      ],
      ['Finance', staff(finance), [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', sending(vendorBrowser), [403, 'PERMISSION_DENIED']],
      ['a rider of another run', riding(stranger), [404, 'NOT_FOUND']],
      ['the rider the run was taken from', riding(left), [404, 'NOT_FOUND']],
    ] as const) {
      await expectRefused(label, effects, () => reorder(who, run.id, reversed, own), expected);
    }
    await expectRefused(
      'a run that does not exist',
      effects,
      () => reorder(riding(mine), randomUUID(), reversed, own),
      [404, 'NOT_FOUND'],
    );
    const before = await effects();
    const done = await reorder(riding(mine), run.id, reversed, own);
    expect(done.status, done.text).toBe(200);
    const after = await effects();
    expect(after.state).not.toBe(before.state);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I1`, `GBT-I3`, `GBT-I6`): a retry of a reorder answered to the rider the run was taken from (it names the run and its stops), or the first rider's answer told to the second.
  it('is answered to the rider that holds the run now, and never to the rider it was taken from', async () => {
    const [a = '', b = ''] = take(2);
    let run = await drafted([a, b]);
    const first = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const second = await arrangedRider(routes.kit, routes.admin, HUB_A);
    run = await given(run, first);
    const key = randomUUID();
    const reversed = [...run.stops].reverse();
    const made = await reorder(
      riding(first),
      run.id,
      reversed,
      await tagOf(riding(first), run.id),
      key,
    );
    expect(made.status, made.text).toBe(200);
    const again = await reorder(riding(first), run.id, reversed, 'stale', key);
    expect(again.status, 'the holder is told the run as it reads it now').toBe(200);
    const taken = await given({ ...run, etag: await tagOf(staff(officer), run.id) }, second);
    const effects = () => runEffectsOf(routes, run.id);
    await expectRefused(
      'the rider the run was taken from, retrying',
      effects,
      () => reorder(riding(first), run.id, reversed, 'stale', key),
      [404, 'NOT_FOUND'],
    );
    // The second rider under the same text of key executes on its own (I1, I6).
    const mine = await reorder(
      riding(second),
      run.id,
      run.stops,
      await tagOf(riding(second), run.id),
      key,
    );
    expect(mine.status, mine.text).toBe(200);
    expect(taken.id).toBe(run.id);
  });
});

describe('the database: a rider reads and writes no other rider’s run, stop or bike, and a stop is of the hub of its run (query surface; GBT-D4, GBT-D5, GBT-D8, GBT-F4, GBT-F6)', () => {
  let ridings: { a: ArrangedRider; b: ArrangedRider };
  let theirs: { a: { run: string; stop: string }; b: { run: string; stop: string } };
  let allocations: { a: string; b: string };
  let moved = '';

  const riderContext = (rider: ArrangedRider, key = 'dispatch.read'): SecurityContext => ({
    principalType: 'RIDER',
    principalId: rider.id,
    riderId: rider.id,
    sessionId: randomUUID(),
    surface: 'RIDER_ANDROID',
    authorizationKey: key,
    correlationId: 'delivery-negative-access',
  });
  const visible = (context: SecurityContext, table: string, ids: readonly string[]) =>
    routes.built.service.transactionWithContext(context, async (tx) => {
      const found = await tx.execute(
        sql`select id from ${sql.identifier(table)} where id = any(${`{${ids.join(',')}}`}::uuid[]) order by id`,
      );
      return (found.rows as { id: string }[]).map((row) => row.id).toSorted();
    });
  /** What a statement did as a context: the rows it returned, or the refusal's SQLSTATE. */
  const attempt = (context: SecurityContext, text: string): Promise<string | readonly unknown[]> =>
    routes.built.service
      .transactionWithContext(context, async (tx) => (await tx.execute(sql.raw(text))).rows)
      .catch((error: unknown) => serverErrorIn(error)?.code ?? 'other');

  beforeAll(async () => {
    ridings = {
      a: await arrangedRider(routes.kit, routes.admin, HUB_A),
      b: await arrangedRider(routes.kit, routes.admin, HUB_A),
    };
    const [oa = '', ob = '', om = ''] = take(3);
    const run = async (order: string, rider: ArrangedRider) => {
      const arranged = await arrangedDeliveryRun(routes.admin, {
        orders: [order],
        date: days.day,
        rider: rider.id,
        released: true,
        state: 'DISPATCHED',
      });
      return { run: arranged.id, stop: arranged.stops[0] ?? '' };
    };
    theirs = { a: await run(oa, ridings.a), b: await run(ob, ridings.b) };
    moved = om;
    const allocate = async (rider: ArrangedRider, registration: string): Promise<string> => {
      const id = randomUUID();
      await routes.admin.query(
        `insert into motorcycle_allocation (id, registration, rider_id, responsible_hub_id, allocated_on, allocated_by_actor_type, allocated_by)
         values ($1, $2, $3, $4, $5::date, 'RIDER', $3)`,
        [id, registration, rider.id, HUB_A, days.today],
      );
      return id;
    };
    allocations = {
      a: await allocate(ridings.a, 'GD440126'),
      b: await allocate(ridings.b, 'GD440127'),
    };
  }, 120_000);

  // Break caught (`GBT-D4`, `GBT-D5`, `GBT-D8`): a policy of the run, the stop or the bike whose rider arm falls through to the hub (a rider of the same hub reads its colleague's run, stop or bike), or admits a Vendor.
  it('shows a rider its own dispatched run and stop and no colleague’s, shows no rider a bike of another, and shows no Vendor and no officer of another hub any of them (GBT-D4, GBT-D5, GBT-D8)', async () => {
    const runs = [theirs.a.run, theirs.b.run];
    const stops = [theirs.a.stop, theirs.b.stop];
    expect(await visible(riderContext(ridings.a), 'delivery_run', runs)).toEqual([theirs.a.run]);
    expect(await visible(riderContext(ridings.b), 'delivery_run', runs)).toEqual([theirs.b.run]);
    expect(await visible(riderContext(ridings.a), 'delivery_stop', stops)).toEqual([theirs.a.stop]);
    expect(await visible(riderContext(ridings.b), 'delivery_stop', stops)).toEqual([theirs.b.stop]);
    const bikes = [allocations.a, allocations.b];
    expect(await visible(riderContext(ridings.a), 'motorcycle_allocation', bikes)).not.toContain(
      allocations.b,
    );
    expect(await visible(riderContext(ridings.b), 'motorcycle_allocation', bikes)).not.toContain(
      allocations.a,
    );
    const own = staffContext('dispatch.read', randomUUID(), [HUB_A]);
    const other = staffContext('dispatch.read', randomUUID(), [HUB_B]);
    const vendorContext: SecurityContext = {
      principalType: 'VENDOR',
      principalId: vendor.row.accountId,
      sessionId: randomUUID(),
      surface: 'VENDOR_PWA',
      vendorOrganizationId: vendor.row.organizationId,
      authorizationKey: 'dispatch.read',
      correlationId: 'delivery-negative-access',
    };
    for (const [table, ids] of [
      ['delivery_run', runs],
      ['delivery_stop', stops],
      ['motorcycle_allocation', bikes],
    ] as const) {
      expect((await visible(own, table, ids)).toSorted(), `${table}: the hub’s officer`).toEqual(
        [...ids].toSorted(),
      );
      expect(await visible(other, table, ids), `${table}: another hub's officer`).toEqual([]);
      expect(await visible(vendorContext, table, ids), `${table}: a Vendor`).toEqual([]);
    }
  });

  // Break caught (`GBT-F4`): a rider that substitutes its colleague's assignment (the run's rider, a stop's run, the bike's rider) by a statement of its own, with the key of the act or the key of a read.
  it('refuses a rider every statement that takes its colleague’s run, stop or bike, and leaves them as they were (GBT-F4)', async () => {
    const a = ridings.a;
    const b = ridings.b;
    const before = await routes.rows<{ rider: string; state: string }>(
      `select assigned_rider_id::text as rider, state from delivery_run where id = $1`,
      [theirs.b.run],
    );
    for (const key of ['dispatch.read', 'dispatch.run.execute', 'dispatch.run.assign']) {
      for (const text of [
        `update delivery_run set assigned_rider_id = '${a.id}' where id = '${theirs.b.run}' returning id`,
        `update delivery_run set state = 'IN_PROGRESS', started_at = now() where id = '${theirs.b.run}' returning id`,
        `update delivery_stop set delivery_run_id = '${theirs.a.run}' where id = '${theirs.b.stop}' returning id`,
        `update delivery_stop set state = 'SKIPPED' where id = '${theirs.b.stop}' returning id`,
        `update motorcycle_allocation set rider_id = '${a.id}' where id = '${allocations.b}' returning id`,
        `delete from delivery_stop where id = '${theirs.b.stop}'`,
      ]) {
        const done = await attempt(riderContext(a, key), text);
        expect(typeof done === 'string' ? done : done.length, `${key}: ${text}`).toSatisfy(
          (value: unknown) => value === '42501' || value === 0,
        );
      }
    }
    expect(
      await routes.rows(
        `select assigned_rider_id::text as rider, state from delivery_run where id = $1`,
        [theirs.b.run],
      ),
    ).toEqual(before);
    expect(
      await routes.rows<{ rider_id: string }>(
        `select rider_id from motorcycle_allocation where id = $1`,
        [allocations.b],
      ),
    ).toEqual([{ rider_id: b.id }]);
  });

  // Break caught (`GBT-F6`): a stop of a hub other than its run's, which a plain foreign key on the run's identifier alone would accept.
  it('refuses a stop of another hub than its run’s by the composite foreign key, for every writer (GBT-F6)', async () => {
    // The parcel is the other hub's, so that its own foreign key holds and the run's is the one that judges (the guards put aside, as the queue's own test does).
    await movedToHub(routes, moved, HUB_B);
    const draft = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.day });
    const insert = async (): Promise<{ code?: string; constraint?: string }> => {
      try {
        await routes.admin.query(
          `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 9)`,
          [randomUUID(), draft.id, moved, HUB_B],
        );
        return {};
      } catch (error) {
        return error as { code?: string; constraint?: string };
      }
    };
    // With the guards of the table in force the stop is refused (a check, `23514`, or the constraint); with them put aside, the constraint is what refuses it.
    expect(['23503', '23514']).toContain((await insert()).code);
    await routes.admin.query('alter table delivery_stop disable trigger user');
    try {
      const refusal = await insert();
      expect([refusal.code, refusal.constraint]).toEqual(['23503', 'delivery_stop_run_fkey']);
    } finally {
      await routes.admin.query('alter table delivery_stop enable trigger user');
    }
    expect(
      await routes.rows(`select 1 from delivery_stop where order_id = $1`, [moved]),
      'no stop was written',
    ).toEqual([]);
  });
});

describe('the worker’s capability on the run’s tables (GBT-Y5, GBT-Y8)', () => {
  /** The tables of the run's side: what the planning, the edits, the approval, the receipt, the recovery and the readiness write. */
  const TABLES = [
    'delivery_run',
    'delivery_stop',
    'delivery_run_approval',
    'delivery_run_approval_parcel',
    'delivery_run_approval_attempt',
    'delivery_run_receipt',
    'delivery_run_receipt_parcel',
    'delivery_load_discrepancy',
    'delivery_run_recall',
    'delivery_run_recall_parcel',
    'rider_cash_custody',
    'delivery_carry_restriction',
    'rider_day_readiness',
    'motorcycle_allocation',
    'motorcycle_report',
    'delivery_commitment',
    'location_change_request',
  ] as const;
  const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;
  const NOTIFICATION_ROLE = 'melarc_worker_cap_notification';
  const DAY_END_ROLE = 'melarc_worker_cap_delivery_day_end';

  // Break caught (`GBT-Y8`, the half that says no other table): a grant of a capability on a table of the run's side. The registry (data-scope-registry.md section 5.1) names `worker:notification` as a reader of `DeliveryRun`, `DeliveryStop`
  // and `DeliveryCommitment` and no worker as a writer of any table of the run's side; the capability holds **no privilege, on a table or on a column,** on any of them (the lane reads what a message is made from through the envelope and
  // the functions of the lane), and `worker:delivery_day_end` holds the `EXECUTE` of one function and no table: so the lanes reach the run's side only through the functions, and nothing a lane does reads or writes what an act of Ops, a rider
  // or a Vendor could not.
  it.each([
    [WORKER_RUNTIME_ROLE, 'the base worker identity'],
    [NOTIFICATION_ROLE, 'the notification capability'],
    [DAY_END_ROLE, 'the day-end capability'],
  ])('%s (%s) holds no privilege on any table of the run’s side (GBT-Y8)', async (role) => {
    const held: string[] = [];
    for (const table of TABLES) {
      for (const privilege of PRIVILEGES) {
        const [row] = await routes.rows<{ held: boolean; columns: boolean }>(
          `select has_table_privilege($1, $2, $3) as held, (case when $3 = 'DELETE' then false else has_any_column_privilege($1, $2, $3) end) as columns`,
          [role, `public.${table}`, privilege],
        );
        if (row?.held === true) held.push(`${privilege} on ${table}`);
        else if (row?.columns === true) held.push(`${privilege} on some column of ${table}`);
      }
    }
    expect(held).toEqual([]);
  });

  // Break caught (`GBT-Y5`): the worker's base identity reading or writing a protected table of the run's side, with a context set by hand or none; or taking a capability by asking.
  it('refuses the worker’s login every read and write of the run’s tables, with a context set by hand or none, and a capability it was not given (GBT-Y5)', async () => {
    const client: pg.Client = clientFor(routes.database.urlFor(WORKER_RUNTIME_ROLE));
    await client.connect();
    try {
      const refusals: Record<string, string | undefined> = {};
      for (const table of [
        'delivery_run',
        'delivery_stop',
        'delivery_run_approval',
        'rider_cash_custody',
      ]) {
        refusals[`select ${table}`] = await sqlState(client, `select * from ${table}`);
        refusals[`insert ${table}`] = await sqlState(client, `insert into ${table} default values`);
      }
      await client.query("select set_config('melarc.principal_type', 'SYSTEM', false)");
      await client.query("select set_config('melarc.task_capability', 'notification', false)");
      refusals['select delivery_run with a context'] = await sqlState(
        client,
        'select * from delivery_run',
      );
      refusals['select rider_cash_custody with a context'] = await sqlState(
        client,
        'select * from rider_cash_custody',
      );
      expect(Object.values(refusals).every((state) => state === '42501')).toBe(true);
      expect(await sqlState(client, `set role ${DAY_END_ROLE}`)).toBe('42501');
    } finally {
      await client.end();
    }
  });
});

describe('free text on the planning’s side: a telephone number is refused and written nowhere (standards section 3.1; the sinks)', () => {
  const NUMBER = '+233244123456';
  const TEXT = `Call ${NUMBER} after six`;

  // Break caught: a number typed into the note, the reason or the description of an act of the planning that is kept (in the audit's note, a label or an envelope), or a refusal that wrote something of the act first.
  it('refuses a number typed into a note, a reason or a description of every act that takes one, and leaves it in no sink', async () => {
    const [a = '', b = '', c = ''] = take(3);
    const run = await drafted([a, b]);
    const toCancel = await drafted([c]);
    const cancelled = await write(
      staff(officer),
      'post',
      `/delivery-runs/${toCancel.id}/cancel`,
      { reason_code: CANCELLATION },
      { 'If-Match': toCancel.etag, 'Idempotency-Key': randomUUID() },
    );
    expect(cancelled.status, cancelled.text).toBe(200);
    const holding = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const registration = `GT-${String(9101)}-26`;
    expect(
      (
        await write(
          riding(holding),
          'put',
          `/riders/${holding.id}/readiness`,
          {
            service_date: days.today,
            status: 'CHECKED_IN',
            motorcycle_registration: registration,
          },
          { 'Idempotency-Key': randomUUID() },
        )
      ).status,
    ).toBe(200);
    const before = await sinksText(routes);
    const runEffects = () => runEffectsOf(routes, run.id);
    const cancelledEffects = () => runEffectsOf(routes, toCancel.id);
    const riderEffects = () => riderEffectsOf(routes, holding.id);
    const maker = staff(await anOfficer());
    for (const [label, effects, ask] of [
      [
        'a priority reason of a creation',
        runEffects,
        () =>
          write(
            maker,
            'post',
            '/delivery-runs',
            { order_ids: [run.orders[0]], service_date: days.day, priority_reason: TEXT },
            {
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
      [
        'the note of a removal',
        runEffects,
        () =>
          write(
            maker,
            'post',
            `/delivery-runs/${run.id}/remove-stop`,
            { stop_ids: [run.stops[0]], reason_code: REMOVAL, note: TEXT },
            {
              'If-Match': run.etag,
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
      [
        'the note of a cancellation',
        runEffects,
        () =>
          write(
            maker,
            'post',
            `/delivery-runs/${run.id}/cancel`,
            { reason_code: CANCELLATION, note: TEXT },
            {
              'If-Match': run.etag,
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
      [
        'the note of an opening',
        cancelledEffects,
        async () =>
          write(
            maker,
            'post',
            `/delivery-runs/${toCancel.id}/reopen`,
            { note: TEXT },
            {
              'If-Match': cancelled.header('etag') ?? '',
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
      [
        'the note of a check-in',
        riderEffects,
        () =>
          write(
            maker,
            'put',
            `/riders/${holding.id}/readiness`,
            { service_date: days.today, status: 'CHECKED_IN', note: TEXT },
            {
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
      [
        'the description of a report',
        riderEffects,
        () =>
          write(
            maker,
            'post',
            '/motorcycle-reports',
            {
              motorcycle_registration: registration,
              reference: 'ACC-INC-2',
              description: TEXT,
              hub_id: HUB_A,
            },
            {
              'Idempotency-Key': randomUUID(),
            },
          ),
      ],
    ] as const) {
      await expectRefused(label, effects, ask, [400, 'VALIDATION_FAILED']);
    }
    const after = await sinksText(routes);
    for (const form of formsOfNumber(NUMBER)) {
      expect(after.split(form).length, `${form} in a sink`).toBe(before.split(form).length);
    }
  });
});

describe('the surfaces the planning does not have: export and file (standards section 3.1)', () => {
  const OPERATIONS = [
    'listReadyPool',
    'createDeliveryRun',
    'listDeliveryRuns',
    'getDeliveryRun',
    'setDeliveryStopOrder',
    'addDeliveryStops',
    'removeDeliveryStop',
    'transferDeliveryStops',
    'cancelDeliveryRun',
    'reopenDeliveryRun',
    'assignDeliveryRider',
    'releaseDeliveryRunForConfirmation',
    'reorderMyDeliveryStops',
  ];

  // Break caught: an operation of the family that starts to produce an export or to serve or take a file (a CSV, a PDF, an image, a multipart body), which would need its negative-access test at that surface and
  // has none. The claim "the planning has no export and no file" is this test, read from the contract.
  it('answers and takes application/json alone, so that no operation of it is an export or a file', () => {
    expect(contentTypesOf(OPERATIONS)).toEqual(
      Object.fromEntries(OPERATIONS.map((id) => [id, ['application/json']])),
    );
  });
});
