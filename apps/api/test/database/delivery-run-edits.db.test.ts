import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import {
  asApplication,
  doorstepOrders,
  staffContext,
  type DoorstepFacts,
  type Refused,
} from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task C2: a draft gains and loses parcels, two drafts exchange them, a draft is cancelled and the same run reopened (openapi.yaml
 * `addDeliveryStops`, `removeDeliveryStop`, `transferDeliveryStops`, `cancelDeliveryRun`, `reopenDeliveryRun`; features/dispatch/
 * delivery-run-build.md `AC-SLICE-002-26` to `-28`, `-54`, `-58`). Real orders, real keys and the real database. The reasons are **fixtures** of the
 * two new catalogues, whose words the Product Owner has not given (D-02-42).
 */
const RUNS = `${API}/delivery-runs`;
const REMOVAL = 'FIXTURE_STOP_REMOVAL';
const REMOVAL_WITH_NOTE = 'FIXTURE_STOP_OTHER';
const CANCELLATION = 'FIXTURE_RUN_CANCEL';

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let outsider: Actor;
let rider: ArrangedRider;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  outsider = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_STOP_REMOVAL', 'Fixture other', 'MELARC', true),
       ($3, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [REMOVAL, REMOVAL_WITH_NOTE, CANCELLATION],
  );
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Stop {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly skip_reason_code: string | null;
  readonly new_since_release?: boolean;
  readonly visit_key?: string;
}
interface Run {
  readonly id: string;
  readonly state: string;
  readonly service_date: string;
  readonly assigned_rider_id: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly cancelled_at: string | null;
  readonly cancellation_reason_code: string | null;
  readonly stops: readonly Stop[];
  readonly not_restored?: readonly { readonly order_id: string; readonly rules: string[] }[];
}
interface Problem {
  readonly code: string;
  readonly details?: {
    readonly rule?: string;
    readonly violations?: readonly { readonly pointer: string; readonly rule: string }[];
  };
}

const someone = (n: number, more: DoorstepFacts = {}): DoorstepFacts => ({
  name: `Recipient ${String(n)}`,
  phone: `+2332400${String(20000 + n)}`,
  address: `${String(n)} Edit Road`,
  ...more,
});
const orders = async (parcels: readonly DoorstepFacts[]): Promise<string[]> =>
  doorstepOrders(routes, vendor, days, parcels);

const problem = (response: TestResponse): Problem => response.json() as Problem;
const violations = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((v) => `${v.pointer} ${v.rule}`);

async function opened(
  orderIds: readonly string[],
  date: string = days.day,
): Promise<{ run: Run; etag: string }> {
  const response = await officer.client.post(
    RUNS,
    { order_ids: orderIds, service_date: date },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(201);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

async function read(id: string): Promise<{ run: Run; etag: string }> {
  const response = await officer.client.get(`${RUNS}/${id}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const act = (
  id: string,
  path: 'add-stops' | 'remove-stop' | 'transfer-stops' | 'cancel' | 'reopen',
  body: Record<string, unknown>,
  etag: string,
  key: string = randomUUID(),
  caller: Actor = officer,
) =>
  caller.client.post(`${RUNS}/${id}/${path}`, body, {
    origin: OPS,
    headers: { 'If-Match': etag, 'Idempotency-Key': key },
  });

const assign = (id: string, riderId: string, etag: string) =>
  officer.client.post(
    `${RUNS}/${id}/assign-rider`,
    { rider_id: riderId },
    { origin: OPS, headers: { 'If-Match': etag } },
  );

function ok(response: TestResponse): { run: Run; etag: string } {
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const stopOf = (run: Run, order: string | undefined): Stop => {
  const found = run.stops.find((stop) => stop.order_id === order && stop.state === 'PENDING');
  if (found === undefined) throw new Error(`no pending stop for ${String(order)}`);
  return found;
};

/** The orders of the pool of a date, among those given. */
async function pooled(ids: readonly string[], date: string = days.day): Promise<string[]> {
  const found: string[] = [];
  let token = '';
  do {
    const response = await officer.client.get(
      `${API}/ready-pool?service_date=${date}&page_size=100${token}`,
    );
    expect(response.status, response.text).toBe(200);
    const page = response.json() as {
      items: { order_id: string }[];
      next_page_token: string | null;
    };
    found.push(...page.items.map((item) => item.order_id));
    token = page.next_page_token === null ? '' : `&page_token=${page.next_page_token}`;
  } while (token !== '');
  return ids.filter((id) => found.includes(id));
}

const events = async (code: string, objectId: string) =>
  routes.rows<{
    related_ids: Record<string, unknown>;
    detail: Record<string, unknown> | null;
    note: string | null;
    reason_code: string | null;
  }>(
    `select related_ids, detail, note, reason_code from audit_event
      where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

/** The rider's calls, by order. */
async function callsOfRider(): Promise<string[]> {
  const response = await rider.client.get(`${API}/recipient-confirmations`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id);
}

describe('adding parcels to a draft', () => {
  // Break caught: an added order not judged, a partial addition, the sequence reusing a place, a repeat writing twice or a stale token taken.
  it('adds after the last stop, judged as at creation, once per key, and changes no order', async () => {
    const [a, b, c] = await orders([someone(1), someone(2), someone(3)]);
    const { run, etag } = await opened([a ?? '', b ?? '']);
    const key = randomUUID();
    const added = ok(await act(run.id, 'add-stops', { order_ids: [c] }, etag, key));
    expect(added.run.stops.map((stop) => [stop.order_id, stop.sequence, stop.state])).toEqual([
      [a, 1, 'PENDING'],
      [b, 2, 'PENDING'],
      [c, 3, 'PENDING'],
    ]);
    const replay = ok(await act(run.id, 'add-stops', { order_ids: [c] }, etag, key));
    expect(replay.etag).toBe(added.etag);
    const stale = await act(run.id, 'add-stops', { order_ids: [c] }, etag);
    expect(stale.status).toBe(409);
    expect(problem(stale).details?.rule).toBe('etag_mismatch');
    const [state] = await routes.rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = $1`,
      [c],
    );
    expect(state?.fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await events('dispatch.run.stops_added', run.id)).map((e) => e.related_ids)).toEqual([
      { order_ids: [c], stop_ids: [stopOf(added.run, c).id] },
    ]);
    const hubB = await act(
      run.id,
      'add-stops',
      { order_ids: [c] },
      added.etag,
      randomUUID(),
      outsider,
    );
    expect(hubB.status).toBe(403);
  });

  // Break caught: a list with one bad order partly added, or its refusals told without their places.
  // AC-SLICE-002-08: adding a stop judges the order again and names the check that failed.
  it('adds nothing when one order is refused, telling each at its place', async () => {
    const [a, taken, otherDay] = await orders([
      someone(4),
      someone(5),
      someone(6, { date: days.nextDay }),
    ]);
    const elsewhere = await opened([taken ?? '']);
    const { run, etag } = await opened([a ?? '']);
    const refused = await act(run.id, 'add-stops', { order_ids: [otherDay, taken] }, etag);
    expect(refused.status, refused.text).toBe(400);
    expect(violations(refused)).toEqual([
      '/order_ids/0 date_mismatch',
      '/order_ids/1 already_on_a_run',
    ]);
    expect((await read(run.id)).etag).toBe(etag);
    expect(elsewhere.run.stops).toHaveLength(1);
  });

  // Break caught: work put on a day that has passed.
  // AC-SLICE-002-08: clause: the date is judged again on adding.
  it('adds nothing to a run of a day that has passed', async () => {
    const [a] = await orders([someone(7, { date: days.past })]);
    const arranged = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.past });
    const { etag } = await read(arranged.id);
    const refused = await act(arranged.id, 'add-stops', { order_ids: [a] }, etag);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('SERVICE_DATE_NOT_PERMITTED');
  });
});

describe('taking parcels off a draft', () => {
  // Break caught: a stop deleted or left claiming, a visit half removed, the order left out of the pool, or the act untold.
  // AC-SLICE-002-27: a stop taken off a draft is skipped, never deleted, with its reason, and its claim released.
  it('takes a visit off with one reason, releasing each claim and keeping the history', async () => {
    const [a, aToo, other] = await orders([someone(10), someone(10), someone(11)]);
    const { run, etag } = await opened([a ?? '', aToo ?? '', other ?? '']);
    const visit = [stopOf(run, a), stopOf(run, aToo)];
    expect(visit[0]?.visit_key).toBe(visit[1]?.visit_key);
    const removed = ok(
      await act(
        run.id,
        'remove-stop',
        { stop_ids: visit.map((stop) => stop.id), reason_code: REMOVAL },
        etag,
      ),
    );
    expect(
      removed.run.stops.map((stop) => [stop.order_id, stop.state, stop.skip_reason_code]),
    ).toEqual([
      [a, 'SKIPPED', 'STOP_REMOVED'],
      [aToo, 'SKIPPED', 'STOP_REMOVED'],
      [other, 'PENDING', null],
    ]);
    expect(await pooled([a ?? '', aToo ?? '', other ?? ''])).toEqual([a, aToo]);
    const [event] = await events('dispatch.run.stop_removed', run.id);
    expect(event?.reason_code).toBe(REMOVAL);
    expect(event?.related_ids).toEqual({ stop_ids: visit.map((s) => s.id), order_ids: [a, aToo] });
    const again = await act(
      run.id,
      'remove-stop',
      { stop_ids: [visit[0]?.id], reason_code: REMOVAL },
      removed.etag,
    );
    expect(violations(again)).toEqual(['/stop_ids/0 not_pending']);
  });

  // Break caught: an act without its reason, a note skipped where the reason asks, or a stop of another run taken off.
  // AC-SLICE-002-27: clause: a removal needs a reason of the list (and its note where it asks one).
  it('refuses a removal without a reason of the list or its note, and another run’s stop', async () => {
    const [a, b] = await orders([someone(12), someone(13)]);
    const { run, etag } = await opened([a ?? '']);
    const second = await opened([b ?? '']);
    const stop = stopOf(run, a).id;
    for (const [body, code] of [
      [{ stop_ids: [stop], reason_code: '' }, 'REASON_REQUIRED'],
      [{ stop_ids: [stop], reason_code: 'NOT_A_CODE' }, 'REASON_NOT_ACTIVE'],
      [{ stop_ids: [stop], reason_code: CANCELLATION }, 'REASON_NOT_ACTIVE'],
      [{ stop_ids: [stop], reason_code: REMOVAL_WITH_NOTE }, 'REASON_REQUIRED'],
    ] as const) {
      const refused = await act(run.id, 'remove-stop', body, etag);
      expect(refused.status, refused.text).toBe(422);
      expect(problem(refused).code).toBe(code);
    }
    const foreign = await act(
      run.id,
      'remove-stop',
      { stop_ids: [stopOf(second.run, b).id], reason_code: REMOVAL },
      etag,
    );
    expect(violations(foreign)).toEqual(['/stop_ids/0 not_on_run']);
    expect((await read(run.id)).etag).toBe(etag);
    const withNote = await act(
      run.id,
      'remove-stop',
      { stop_ids: [stop], reason_code: REMOVAL_WITH_NOTE, note: 'The sender asked' },
      etag,
    );
    expect(withNote.status, withNote.text).toBe(200);
  });

  // Break caught: the rider still holding the call of a parcel taken off the run it was released on.
  it('ends the rider’s calls of a parcel taken off a released run', async () => {
    const [a, b] = await orders([someone(14), someone(15)]);
    const arranged = await arrangedDeliveryRun(routes.admin, {
      orders: [a ?? '', b ?? ''],
      date: days.day,
      rider: rider.id,
      released: true,
    });
    expect((await callsOfRider()).toSorted()).toEqual([a, b].toSorted());
    const { etag } = await read(arranged.id);
    ok(
      await act(
        arranged.id,
        'remove-stop',
        { stop_ids: [arranged.stops[0]], reason_code: REMOVAL },
        etag,
      ),
    );
    expect(await callsOfRider()).toEqual([b]);
    // Its confirmation record is kept: the parcel's call is the order's, not the stop's.
    const [kept] = await routes.rows<{ state: string }>(
      `select state from recipient_confirmation where order_id = $1`,
      [a],
    );
    expect(kept?.state).toBe('AWAITING_ATTEMPT');
    await routes.admin.query(`update delivery_stop set released_at = now() where id = $1`, [
      arranged.stops[1],
    ]);
  });
});

describe('moving parcels between drafts', () => {
  // Break caught: a parcel on neither draft or both, a half-moved list, a stale or foreign target taken.
  it('moves them to another draft of the hub, all or none', async () => {
    const [a, b, c, d] = await orders([
      someone(20),
      someone(21),
      someone(22),
      someone(23, { date: days.nextDay }),
    ]);
    const source = await opened([a ?? '', b ?? '']);
    const target = await opened([c ?? '']);
    const later = await opened([d ?? ''], days.nextDay);
    const hubB = await arrangedDeliveryRun(routes.admin, {
      orders: [],
      date: days.day,
      hub: HUB_B,
    });
    const moving = stopOf(source.run, a).id;
    const body = { stop_ids: [moving], target_run_id: target.run.id, target_etag: target.etag };
    for (const [given, expected] of [
      [{ ...body, target_run_id: source.run.id }, '/target_run_id same_run'],
      [{ ...body, target_run_id: hubB.id }, '/target_run_id no_target'],
      [
        { stop_ids: [moving], target_run_id: later.run.id, target_etag: later.etag },
        '/stop_ids/0 date_mismatch',
      ],
    ] as const) {
      const refused = await act(source.run.id, 'transfer-stops', given, source.etag);
      expect(refused.status, refused.text).toBe(400);
      expect(violations(refused)).toEqual([expected]);
    }
    const staleTarget = await act(
      source.run.id,
      'transfer-stops',
      { ...body, target_etag: source.etag },
      source.etag,
    );
    expect(staleTarget.status).toBe(409);
    expect(problem(staleTarget).details?.rule).toBe('target_etag_mismatch');
    expect((await read(source.run.id)).etag).toBe(source.etag);

    const moved = ok(await act(source.run.id, 'transfer-stops', body, source.etag));
    expect(
      moved.run.stops.map((stop) => [stop.order_id, stop.state, stop.skip_reason_code]),
    ).toEqual([
      [a, 'SKIPPED', 'STOP_REMOVED'],
      [b, 'PENDING', null],
    ]);
    const landed = await read(target.run.id);
    expect(landed.run.stops.map((stop) => [stop.order_id, stop.sequence, stop.state])).toEqual([
      [c, 1, 'PENDING'],
      [a, 2, 'PENDING'],
    ]);
    const [event] = await events('dispatch.run.stops_transferred', source.run.id);
    expect(event?.related_ids).toMatchObject({ target_run_id: target.run.id, order_ids: [a] });
  });

  // Break caught: two officers moving parcels between the same two runs in opposite directions deadlocking, or both succeeding on stale reads.
  it('lets one of two opposite transfers through and refuses the other', async () => {
    const [a, b] = await orders([someone(24), someone(25)]);
    const left = await opened([a ?? '']);
    const right = await opened([b ?? '']);
    const answers: TestResponse[] = await Promise.all([
      act(
        left.run.id,
        'transfer-stops',
        {
          stop_ids: [stopOf(left.run, a).id],
          target_run_id: right.run.id,
          target_etag: right.etag,
        },
        left.etag,
      ),
      act(
        right.run.id,
        'transfer-stops',
        { stop_ids: [stopOf(right.run, b).id], target_run_id: left.run.id, target_etag: left.etag },
        right.etag,
        randomUUID(),
        senior,
      ),
    ]);
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 409]);
    const claims = await routes.rows<{ order_id: string; n: string }>(
      `select order_id, count(*) as n from delivery_stop where order_id = any($1) and released_at is null group by order_id`,
      [[a, b]],
    );
    expect(claims.map((row) => Number(row.n))).toEqual([1, 1]);
  });
});

describe('two sessions at once', () => {
  // Break caught: a transfer that locks the run it leaves before the other, so that two opposite transfers deadlock in the database.
  it('locks both runs in one order, so opposite transfers never deadlock', async () => {
    const [a, b] = await orders([someone(26), someone(27)]);
    const one = await arrangedDeliveryRun(routes.admin, { orders: [a ?? ''], date: days.day });
    const two = await arrangedDeliveryRun(routes.admin, { orders: [b ?? ''], date: days.day });
    const [lower, higher] = [one.id, two.id].toSorted();
    const holder = clientFor(routes.database.urlFor('postgres'));
    const probe = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    await probe.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [lower]);
      const move = (from: typeof one, to: typeof two) =>
        asApplication(
          routes,
          staffContext('dispatch.run.create'),
          `select melarc.transfer_delivery_stops('${from.id}', '${to.id}', '{${from.stops[0] ?? ''}}'::uuid[], '{${randomUUID()}}'::uuid[])`,
        );
      const both = Promise.all([move(one, two), move(two, one)]);
      // Both are waiting for the lower run, and neither holds the higher one while it waits.
      const deadline = performance.now() + 15_000;
      for (;;) {
        const waiting = await probe.query<{ n: string }>(
          `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (Number(waiting.rows[0]?.n) >= 2 || performance.now() > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await probe.query('begin');
      await expect(
        probe.query('select 1 from delivery_run where id = $1 for update nowait', [higher]),
      ).resolves.toMatchObject({ rowCount: 1 });
      await probe.query('rollback');
      await holder.query('commit');
      for (const answer of await both)
        expect(Array.isArray(answer), JSON.stringify(answer)).toBe(true);
    } finally {
      await holder.end();
      await probe.end();
    }
    const claims = await routes.rows<{ order_id: string; delivery_run_id: string }>(
      `select order_id, delivery_run_id from delivery_stop where order_id = any($1) and released_at is null order by order_id`,
      [[a, b]],
    );
    expect(Object.fromEntries(claims.map((c) => [c.order_id, c.delivery_run_id]))).toEqual({
      [a ?? '']: two.id,
      [b ?? '']: one.id,
    });
  });
});

describe('cancelling a draft and reopening it', () => {
  // Break caught: a parcel left claimed by a cancelled run, a cancelled run edited, or a reopening that restores what was taken off or moved.
  it('releases every parcel, then reopens the same run with the eligible ones on new stops', async () => {
    const [a, b, c] = await orders([someone(30), someone(31), someone(32)]);
    const made = await opened([a ?? '', b ?? '', c ?? '']);
    const assigned = ok(await assign(made.run.id, rider.id, made.etag));
    const trimmed = ok(
      await act(
        made.run.id,
        'remove-stop',
        { stop_ids: [stopOf(assigned.run, c).id], reason_code: REMOVAL },
        assigned.etag,
      ),
    );
    const unknown = await act(made.run.id, 'cancel', { reason_code: REMOVAL }, trimmed.etag);
    expect(problem(unknown).code).toBe('REASON_NOT_ACTIVE');
    const cancelled = ok(
      await act(made.run.id, 'cancel', { reason_code: CANCELLATION }, trimmed.etag),
    );
    expect(cancelled.run).toMatchObject({
      state: 'CANCELLED',
      cancellation_reason_code: CANCELLATION,
    });
    expect(
      cancelled.run.stops.map((stop) => [stop.order_id, stop.state, stop.skip_reason_code]),
    ).toEqual([
      [a, 'SKIPPED', 'RUN_CANCELLED'],
      [b, 'SKIPPED', 'RUN_CANCELLED'],
      [c, 'SKIPPED', 'STOP_REMOVED'],
    ]);
    expect(await pooled([a ?? '', b ?? '', c ?? ''])).toEqual([a, b, c]);
    for (const path of ['cancel', 'add-stops'] as const) {
      const body = path === 'cancel' ? { reason_code: CANCELLATION } : { order_ids: [a] };
      const frozen = await act(made.run.id, path, body, cancelled.etag);
      expect(frozen.status, frozen.text).toBe(409);
    }

    // One parcel goes to another run meanwhile.
    await opened([b ?? '']);
    const blank = await act(made.run.id, 'reopen', { note: ' ' }, cancelled.etag);
    expect(problem(blank).code).toBe('REASON_REQUIRED');
    const reopened = ok(
      await act(made.run.id, 'reopen', { note: 'The rider is back' }, cancelled.etag),
    );
    expect(reopened.run).toMatchObject({
      state: 'DRAFT',
      assigned_rider_id: rider.id,
      cancelled_at: null,
      cancellation_reason_code: null,
      released_for_confirmation_at: null,
    });
    expect(reopened.run.not_restored).toEqual([{ order_id: b, rules: ['already_on_a_run'] }]);
    expect(reopened.run.stops.map((stop) => [stop.order_id, stop.sequence, stop.state])).toEqual([
      [a, 1, 'SKIPPED'],
      [b, 2, 'SKIPPED'],
      [c, 3, 'SKIPPED'],
      [a, 4, 'PENDING'],
    ]);
    const [event] = await events('dispatch.run.reopened', made.run.id);
    expect(event?.related_ids).toEqual({
      restored_order_ids: [a],
      not_restored_order_ids: [b],
    });
    expect(event?.note).toBe('The rider is back');
    const again = await act(made.run.id, 'reopen', { note: 'Twice' }, reopened.etag);
    expect(problem(again).details?.rule).toBe('not_cancelled');
  });

  // Break caught: a reopened run keeping the release, so that the rider's calls began again without Ops.
  it('asks a new release of a reopened run, and drops a rider no longer active', async () => {
    const [a] = await orders([someone(33, { date: days.today })]);
    const arranged = await arrangedDeliveryRun(routes.admin, {
      orders: [a ?? ''],
      date: days.today,
      rider: rider.id,
      released: true,
    });
    expect(await callsOfRider()).toContain(a);
    const { etag } = await read(arranged.id);
    const cancelled = ok(await act(arranged.id, 'cancel', { reason_code: CANCELLATION }, etag));
    expect(await callsOfRider()).not.toContain(a);
    const back = ok(await act(arranged.id, 'reopen', { note: 'Back' }, cancelled.etag));
    expect(back.run).toMatchObject({
      released_for_confirmation_at: null,
      assigned_rider_id: rider.id,
    });
    expect(await callsOfRider()).not.toContain(a);
    const again = ok(await act(arranged.id, 'cancel', { reason_code: CANCELLATION }, back.etag));
    await routes.admin.query(
      `update rider_identity set status = 'SUSPENDED', suspension_grounds = 'SECURITY_BREACH' where id = $1`,
      [rider.id],
    );
    const dropped = ok(await act(arranged.id, 'reopen', { note: 'Without them' }, again.etag));
    expect(dropped.run.assigned_rider_id).toBeNull();
    await routes.admin.query(
      `update rider_identity set status = 'ACTIVE', suspension_grounds = null where id = $1`,
      [rider.id],
    );
  });

  // Break caught: an expired date revived, by a passed calendar day or by a day whose work the hub ended.
  it('revives no run of a day that has passed or ended', async () => {
    const past = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.past });
    const pastRead = await read(past.id);
    const gone = ok(await act(past.id, 'cancel', { reason_code: CANCELLATION }, pastRead.etag));
    const refused = await act(past.id, 'reopen', { note: 'Again' }, gone.etag);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).details?.rule).toBe('past');
    const today = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.today });
    const todayRead = await read(today.id);
    const closed = ok(await act(today.id, 'cancel', { reason_code: CANCELLATION }, todayRead.etag));
    // The hub ends its day at one minute past midnight: today's work is over.
    await routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_operating_day_end', '', (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''), '"00:01"'::jsonb, 'time of day, Africa/Accra', clock_timestamp(), $3)`,
      [randomUUID(), HUB_A, randomUUID()],
    );
    const ended = await act(today.id, 'reopen', { note: 'Too late' }, closed.etag);
    expect(ended.status, ended.text).toBe(422);
    expect(problem(ended).details?.rule).toBe('day_closed');
  });
});

describe('the moves, for every writer', () => {
  const refusal = async (text: string, values: unknown[] = []): Promise<string> => {
    try {
      await routes.admin.query(text, values);
      return 'accepted';
    } catch (error) {
      return (error as Error).message;
    }
  };

  // Break caught: a stop skipped without its release or a reason of the list, a skip rewritten, or a run cancelled over a held parcel.
  it('refuses a skip or a cancellation that no operation makes', async () => {
    const [a] = await orders([someone(40)]);
    const arranged = await arrangedDeliveryRun(routes.admin, { orders: [a ?? ''], date: days.day });
    const stop = arranged.stops[0];
    expect(
      await refusal(
        `update delivery_stop set state = 'SKIPPED', skip_snapshot = '{"reason_code":"RUN_CANCELLED"}' where id = $1`,
        [stop],
      ),
    ).toBe('a delivery stop taken off releases its claim in the same change');
    expect(
      await refusal(
        `update delivery_stop set state = 'SKIPPED', released_at = now(),
                skip_snapshot = '{"reason_code":"STOP_REMOVED","removal":{"reason_code":"NOT_A_CODE"}}' where id = $1`,
        [stop],
      ),
    ).toBe('a parcel is taken off for a reason of the catalogue');
    expect(
      await refusal(
        `update delivery_run set state = 'CANCELLED', cancelled_at = now(), cancellation_snapshot = $2::jsonb where id = $1`,
        [arranged.id, JSON.stringify({ reason_code: CANCELLATION })],
      ),
    ).toBe('a cancelled delivery run holds no parcel');
    expect(
      await refusal(
        `update delivery_stop set state = 'SKIPPED', released_at = now(), skip_snapshot = '{"reason_code":"RUN_CANCELLED"}'
          where id = $1`,
        [stop],
      ),
    ).toBe('accepted');
    expect(
      await refusal(
        `update delivery_stop set skip_snapshot = '{"reason_code":"STOP_REMOVED"}' where id = $1`,
        [stop],
      ),
    ).toBe('the reason a delivery stop was skipped is written once');
  });

  // Break caught: a definer callable under a key that may not make its change.
  it('admits the functions only under the key that builds runs', async () => {
    const found = await asApplication(
      routes,
      staffContext('dispatch.read'),
      `select melarc.cancel_delivery_run('${randomUUID()}', '{}'::jsonb, null, '[]'::jsonb)`,
    );
    expect((found as Refused).code).toBe('42501');
  });
});
