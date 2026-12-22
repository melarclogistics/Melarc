import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { nextOperatingDay } from '../../src/pickup/booking-rules.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { DoorstepFacts } from './support/doorstep-orders.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import {
  bundleThatApproves,
  loadArrangements,
  seniorBundleThatApproves,
} from './support/load-approvals.js';
import {
  acknowledged,
  acknowledges,
  approvedLoad,
  recalls,
  reports,
  staffReads,
  type Approved,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { unsetHubSetting } from './support/unset-setting.js';

/**
 * SLICE-002, task C5 (D-02-38, D-02-42; R3 section 3.7; X42, X44, X110): the system's day-end acts on the drafts, through the lane as the worker's own login. Real orders, runs, approvals and receipts over
 * a real PostgreSQL; the lane is the worker's (`melarc_worker_runtime` with the `delivery_day_end` capability), the hub's end of day is its setting (`delivery_operating_day_end`), and **no midnight is
 * assumed**: with no setting nothing is judged. The cutoffs are moved by new versions of the setting (it is effective-dated and append-only), as an owner would move them.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let work: BuiltService;
let lane: DeliveryDayEnd;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
const clock = new SystemClock();

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  ({ parcel, releasedRun, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  lane = new DeliveryDayEnd({ database: work.service, clock });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

/** The hub's end of day, as a new version of the setting that takes effect now. */
async function setDayEnd(time: string): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select $1, $2, 'delivery_operating_day_end', '', coalesce(max(version), 0) + 1, to_jsonb($3::text), 'time of day, Africa/Accra', clock_timestamp(), $4
       from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''`,
    [randomUUID(), HUB_A, time, randomUUID()],
  );
}

const accraTimeNow = async (): Promise<string> =>
  (
    await rows<{ t: string }>(`select to_char(now() at time zone 'Africa/Accra', 'HH24:MI') as t`)
  )[0]?.t ?? '';

const commitmentsOf = (order: string) =>
  rows<{
    sequence: number;
    committed_date: string;
    default_date: string;
    change_reason_code: string | null;
    requested_by_party: string | null;
    superseded: boolean;
  }>(
    `select sequence, committed_date::text, default_date::text, change_reason_code, requested_by_party, superseded_at is not null as superseded
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );
const runOf = async (runId: string) =>
  (
    await rows<{ state: string; snapshot: Record<string, unknown> | null }>(
      `select state, cancellation_snapshot as snapshot from delivery_run where id = $1`,
      [runId],
    )
  )[0];
const stopsOf = (runId: string) =>
  rows<{ order_id: string; state: string; released: boolean; reason: string | null }>(
    `select order_id, state, released_at is not null as released, skip_snapshot ->> 'reason_code' as reason from delivery_stop where delivery_run_id = $1 order by sequence`,
    [runId],
  );
const events = (code: string, runId: string) =>
  rows<{
    actor_type: string;
    actor_id: string | null;
    related_ids: { order_ids?: string[] };
    detail: Record<string, unknown>;
  }>(
    `select actor_type, actor_id, related_ids, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, runId],
  );
const confirmationOf = async (order: string) =>
  (
    await rows<{ state: string; fulfilment_state: string }>(
      `select c.state, o.fulfilment_state from recipient_confirmation c join "order" o on o.id = c.order_id where c.order_id = $1`,
      [order],
    )
  )[0];

/** The first operating day after a day (Monday to Saturday). */
const nextOperating = (date: string): string => nextOperatingDay(date);

/** The first Friday strictly after a day: a corridor's batch day. */
function nextFriday(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  do next.setUTCDate(next.getUTCDate() + 1);
  while (next.getUTCDay() !== 5);
  return next.toISOString().slice(0, 10);
}

const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

async function approvedRun(count: number, facts: Partial<DoorstepFacts> = {}): Promise<Approved> {
  // An approval is made while the hub's day is open: the end is put at its latest minute first, and a test that wants the day over moves it after.
  await setDayEnd('23:59');
  const ready = await confirmedRun(
    Array.from({ length: count }, () => parcel({ ...recipientPays, ...facts })),
  );
  return approvedLoad(ready, approver, senior);
}

describe('a hub that has set no end of day', () => {
  // Break caught: a midnight (or 23:59) assumed for a hub whose end of day is not set, so that its drafts are cancelled by a guess.
  it('is not judged, is told to the worker, and nothing of its drafts is touched', async () => {
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_operating_day_end');
    const ready = await releasedRun([parcel(recipientPays), parcel(recipientPays)]);
    const report = await lane.runOnce();
    expect(report.expired).toBe(0);
    expect(report.rolled).toBe(0);
    expect(report.unjudgedHubs).toContain(HUB_A);
    expect((await runOf(ready.run.id))?.state).toBe('DRAFT');
    expect(await commitmentsOf(ready.orders[0] ?? '')).toHaveLength(1);
    expect(await events('dispatch.run.expired', ready.run.id)).toHaveLength(0);
  });
});

describe('a day that has not ended', () => {
  // Break caught: a draft cancelled before the hub's day ended (the cutoff read as midnight, or the day's start), or a draft of a day to come expired.
  // AC-SLICE-002-56: clause: a future draft is untouched and a draft of today is left until its cutoff.
  it('leaves a draft of today alone before its cutoff and a draft of a day to come always', async () => {
    await setDayEnd('23:59');
    const ready = await releasedRun([parcel(recipientPays)]);
    const futureOrders = await doorstepOrders(routes, vendor, days, [
      parcel({ ...recipientPays, date: days.day }),
    ]);
    const future = await arrangedDeliveryRun(routes.admin, {
      orders: futureOrders,
      date: days.day,
    });
    const report = await lane.runOnce();
    const now = await accraTimeNow();
    // The minute before the cutoff is the only time today's draft is due beside this setting; the test does not make a claim about it.
    if (now < '23:50') {
      expect(report.expired).toBe(0);
      expect((await runOf(ready.run.id))?.state).toBe('DRAFT');
    }
    expect((await runOf(future.id))?.state).toBe('DRAFT');
    expect(report.unjudgedHubs).toEqual([]);
  });
});

describe('a draft whose day has ended', () => {
  // Break caught (X42, X44): a draft left to stand after its day (a stale approval), the approval left live, a parcel left on no day, a promise erased, or a second rollover by a lane that ran twice.
  // AC-SLICE-002-56: an undispatched draft is cancelled by the system at the end of its day and its parcels go to the next eligible day.
  it('is cancelled by the system once, its approval ended, its parcels moved to the next day with the original promise kept, and one event written', async () => {
    const approved = await approvedRun(3);
    const { ready } = approved;
    await setDayEnd('00:00');
    // Two lanes at once and a third after them: the run is expired once.
    const second = new DeliveryDayEnd({ database: work.service, clock });
    const [one, two] = await Promise.all([lane.runOnce(), second.runOnce()]);
    expect(one.failed + two.failed).toBe(0);
    expect(one.expired + two.expired).toBeGreaterThanOrEqual(1);
    const later = await lane.runOnce();
    expect(later.expired).toBe(0);
    const run = await runOf(ready.run.id);
    expect(run?.state).toBe('CANCELLED');
    expect(run?.snapshot).toMatchObject({ reason_code: 'DAY_END', system: true });
    // Every stop released by the system's cancellation.
    expect(
      (await stopsOf(ready.run.id)).every(
        (each) => each.state === 'SKIPPED' && each.released && each.reason === 'RUN_CANCELLED',
      ),
    ).toBe(true);
    // The approval ended by the day, in the system's name.
    const approval = await rows<{ state: string; ended_cause: string | null }>(
      `select state, ended_cause from delivery_run_approval where id = $1`,
      [approved.approval],
    );
    expect(approval[0]).toEqual({ state: 'WITHDRAWN', ended_cause: 'DAY_ENDED' });
    // The promise of each parcel: the original kept and superseded, the next day written, attributed to Melarc, the default date and the first date untouched.
    const tomorrow = nextOperating(days.today);
    for (const order of ready.orders) {
      const [first, revised, ...rest] = await commitmentsOf(order);
      expect(rest).toEqual([]);
      expect(first).toMatchObject({
        sequence: 1,
        committed_date: days.today,
        superseded: true,
        change_reason_code: null,
      });
      expect(revised).toMatchObject({
        sequence: 2,
        committed_date: tomorrow,
        default_date: first?.default_date,
        change_reason_code: 'MELARC_DELAY',
        requested_by_party: 'MELARC',
        superseded: false,
      });
      // The call that was confirmed for today is reset: the parcel awaits a fresh confirmation for its new day.
      expect(await confirmationOf(order)).toEqual({
        state: 'AWAITING_ATTEMPT',
        fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
      });
    }
    // One event for the run, in the system's name, naming the parcels it moved; the approval's own event stands beside it.
    const written = await events('dispatch.run.expired', ready.run.id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ actor_type: 'SYSTEM', actor_id: null });
    expect((written[0]?.related_ids.order_ids ?? []).toSorted()).toEqual(
      [...ready.orders].toSorted(),
    );
    expect(written[0]?.detail).toMatchObject({
      stop_count: 3,
      rolled_count: 3,
      kept_count: 0,
      approval_ended: true,
      confirmations_reset: 3,
    });
    expect(await events('dispatch.run.approval_withdrawn', ready.run.id)).toHaveLength(1);
    // No text, no push, no fee, no Return: nothing was written to the outbox or the cash custody for the run.
    expect(
      await rows(`select 1 from outbox where aggregate_id = any($1::uuid[])`, [ready.orders]),
    ).toHaveLength(0);
    expect(
      await rows(`select 1 from rider_cash_custody where delivery_run_id = $1`, [ready.run.id]),
    ).toHaveLength(0);
    // The parcels are in the pool of their new day and of no other.
    const pool = await senior.client.get(
      `${API}/ready-pool?service_date=${tomorrow}&page_size=100`,
    );
    expect(pool.status, pool.text).toBe(200);
    const pooled = (pool.json() as { items: { order_id: string }[] }).items.map(
      (item) => item.order_id,
    );
    for (const order of ready.orders) expect(pooled).toContain(order);
    const today = await senior.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100`,
    );
    for (const order of ready.orders) {
      expect(
        (today.json() as { items: { order_id: string }[] }).items.map((item) => item.order_id),
      ).not.toContain(order);
    }
  });

  // Break caught: a later change of the cutoff (a day extended, a shortening put back) that revives an expired draft or moves its parcels again.
  it('is not revived or moved again by a later change of the hub’s cutoff', async () => {
    const before = await rows<{ n: string }>(
      `select count(*) as n from audit_event where event_code = 'dispatch.run.expired'`,
    );
    await setDayEnd('23:59');
    const report = await lane.runOnce();
    expect(report.expired).toBe(0);
    await setDayEnd('00:00');
    const again = await lane.runOnce();
    expect(again.expired).toBe(0);
    const after = await rows<{ n: string }>(
      `select count(*) as n from audit_event where event_code = 'dispatch.run.expired'`,
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  // Break caught: a parcel held by a dispute, a hold or a report moved as if it were ordinary, an incident claim released with the draft, or a report left unseen by Senior Ops.
  // AC-SLICE-002-56: clause: a held parcel stays held.
  it('keeps an incident’s claim and a held parcel where they are, hands the report to Senior Ops and moves only the ordinary parcels', async () => {
    const approved = await approvedRun(4);
    const { ready } = approved;
    const [ordinary, held, lost, other] = ready.orders as [string, string, string, string];
    const made = await reports(ready.rider, ready.run.id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: lost,
    });
    expect(made.status, made.text).toBe(201);
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, holder_basis, incident_reference, recorded_by)
         values ($1, $2, $3, 'MISSING', 'HUB', $3, 'HUB_CUSTODY', 'INC-C5-1', $4)`,
        [randomUUID(), held, HUB_A, randomUUID()],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    await setDayEnd('00:00');
    const report = await lane.runOnce();
    expect(report.failed).toBe(0);
    expect(report.expired).toBeGreaterThanOrEqual(1);
    const stops = await stopsOf(ready.run.id);
    const stopOf = (order: string) => stops.find((each) => each.order_id === order);
    expect(stopOf(lost)).toMatchObject({
      state: 'SKIPPED',
      released: false,
      reason: 'UNDER_REPORT',
    });
    for (const order of [ordinary, held, other])
      expect(stopOf(order)).toMatchObject({
        state: 'SKIPPED',
        released: true,
        reason: 'RUN_CANCELLED',
      });
    // The ordinary parcels moved; the held one and the one under report did not.
    expect((await commitmentsOf(ordinary)).map((each) => each.sequence)).toEqual([1, 2]);
    expect((await commitmentsOf(other)).map((each) => each.sequence)).toEqual([1, 2]);
    expect((await commitmentsOf(held)).map((each) => each.sequence)).toEqual([1]);
    expect((await commitmentsOf(lost)).map((each) => each.sequence)).toEqual([1]);
    // The report stays open, handed over; the hold is untouched.
    const open = await rows<{ state: string; escalated_at: string | null }>(
      `select state, escalated_at from delivery_load_discrepancy where delivery_run_id = $1`,
      [ready.run.id],
    );
    expect(open[0]?.state).toBe('OPEN');
    expect(open[0]?.escalated_at).not.toBeNull();
    expect(
      (await rows(`select 1 from parcel_hold where order_id = $1 and released_at is null`, [held]))
        .length,
    ).toBe(1);
    const written = await events('dispatch.run.expired', ready.run.id);
    expect(written[0]?.detail).toMatchObject({
      rolled_count: 2,
      kept_count: 1,
      incident_claims: 1,
    });
    // The parcel under report is not in the pool; the ordinary ones are of their new day.
    const status = await staffReads(senior, ready.run.id);
    expect(status.run.state).toBe('CANCELLED');
  });

  // Break caught: an empty draft left standing, a received load cancelled by the day (a rider holding parcels with no run), or a receipt that lands on a run the day ended.
  // AC-SLICE-002-56: clauses: a dispatched run is untouched and the receipt ends at the same boundary as the draft.
  it('cancels an empty draft, leaves a received load alone, and refuses the receipt of the load it expired', async () => {
    const empty = (await arrangedDeliveryRun(routes.admin, { orders: [], date: days.today })).id;
    // A load received before the lane looked stays received (set the end later so the receipt may be made, then move it back).
    const received = await approvedRun(2);
    const done = await acknowledged(received.ready.rider, received);
    expect(done.status, done.text).toBe(200);
    // And a load approved and not received when the day ends.
    const waiting = await approvedRun(2);
    await setDayEnd('00:00');
    const report = await lane.runOnce();
    expect(report.failed).toBe(0);
    expect(report.expired).toBeGreaterThanOrEqual(2);
    expect((await runOf(empty))?.state).toBe('CANCELLED');
    expect((await events('dispatch.run.expired', empty))[0]?.detail).toMatchObject({
      stop_count: 0,
      rolled_count: 0,
    });
    expect((await runOf(received.ready.run.id))?.state).toBe('DISPATCHED');
    expect(await commitmentsOf(received.ready.orders[0] ?? '')).toHaveLength(1);
    // The rider acknowledges what the lane expired: refused, and nothing is received.
    const late = await acknowledges(
      waiting.ready.rider,
      waiting.ready.run.id,
      { approval_id: waiting.approval, review_token: waiting.token },
      'x',
    );
    expect(late.status, late.text).toBeGreaterThanOrEqual(400);
    expect(late.status, late.text).toBeLessThan(500);
    expect(
      await rows(`select 1 from delivery_run_receipt where delivery_run_id = $1`, [
        waiting.ready.run.id,
      ]),
    ).toHaveLength(0);
  });
});

describe('a recalled draft whose parcels were not all handed back', () => {
  // Break caught: the day's end releasing the claim of a parcel held as not recovered (the rider's accountability and the hold lost with the draft), or moving it to another day.
  it('keeps the claim and the hold of the parcel not recovered, and moves the parcels that were verified back', async () => {
    const approved = await approvedRun(3);
    const { ready } = approved;
    const [p1, p2, p3] = ready.orders as [string, string, string];
    const done = await acknowledged(ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    const verified = [p1, p2].map((order) => ({
      order_id: order,
      reference: `BIN-${order.slice(0, 6)}`,
    }));
    const recalled = await recalls(seniorApprover, ready.run.id, {
      verified,
      held: [{ order_id: p3, incident_reference: 'INC-C5-2' }],
    });
    expect(recalled.status, recalled.text).toBe(200);
    await setDayEnd('00:00');
    const report = await lane.runOnce();
    expect(report.failed).toBe(0);
    expect(report.expired).toBeGreaterThanOrEqual(1);
    const stops = await stopsOf(ready.run.id);
    expect(stops.find((each) => each.order_id === p3)).toMatchObject({
      state: 'SKIPPED',
      released: false,
      reason: 'NOT_RECOVERED',
    });
    for (const order of [p1, p2]) {
      expect(stops.find((each) => each.order_id === order)).toMatchObject({
        state: 'SKIPPED',
        released: true,
        reason: 'RUN_CANCELLED',
      });
      expect((await commitmentsOf(order)).map((each) => each.sequence)).toEqual([1, 2]);
    }
    expect((await commitmentsOf(p3)).map((each) => each.sequence)).toEqual([1]);
    expect(
      await rows(`select 1 from parcel_hold where order_id = $1 and released_at is null`, [p3]),
    ).toHaveLength(1);
    expect((await runOf(ready.run.id))?.state).toBe('CANCELLED');
  });
});

describe('the next day a parcel is served', () => {
  // Break caught: a corridor's parcel put on the next calendar day (a day it is not served), a premium parcel put on a batch day it did not pay for, a Sunday promised.
  it('is the corridor’s next batch day for an ordinary parcel and the next operating day for a premium one', async () => {
    await setDayEnd('23:59');
    const corridor = SERVICE_ZONES.find((zone) => zone.serviceArea === 'AMASAMAN_ENVIRONS');
    expect(corridor).toBeDefined();
    const plain = await approvedRun(1, { zone: corridor });
    const premium = await approvedRun(1, { zone: corridor, premium: true });
    await setDayEnd('00:00');
    const report = await lane.runOnce();
    expect(report.failed).toBe(0);
    expect(report.expired).toBeGreaterThanOrEqual(2);
    const [plainOrder] = plain.ready.orders as [string];
    const [premiumOrder] = premium.ready.orders as [string];
    expect((await commitmentsOf(plainOrder))[1]?.committed_date).toBe(nextFriday(days.today));
    expect((await commitmentsOf(premiumOrder))[1]?.committed_date).toBe(nextOperating(days.today));
  });

  // Break caught: the database's calendar and the pricing domain's saying different things (a day served by one and not by the other), a Sunday served, an area with no days invented one.
  it('is the same day the pricing domain’s calendar says, for every seeded area and every day of three weeks, and no Sunday', async () => {
    const { ConfigurationReader } =
      await import('../../src/platform/settings/configuration-reader.js');
    const { defaultDeliveryDate } = await import('../../src/pricing/delivery-date.js');
    const config = await new ConfigurationReader(routes.built.service).forHub(HUB_A);
    const areas = [...new Set(SERVICE_ZONES.map((zone) => zone.serviceArea))];
    for (let ahead = 0; ahead < 21; ahead += 1) {
      const after = new Date(Date.UTC(2026, 11, 14 + ahead)).toISOString().slice(0, 10);
      for (const area of areas) {
        const asked = await rows<{ day: string | null }>(
          `select melarc.next_service_day($1, $2, $3::date, false)::text as day`,
          [HUB_A, area, after],
        );
        const expected = defaultDeliveryDate(
          config,
          { kind: 'IN_AREA_DOORSTEP', serviceArea: area } as never,
          new Date(`${after}T12:00:00Z`),
        );
        expect(asked[0]?.day, `${area} after ${after}`).toBe(expected);
      }
      const operating = await rows<{ day: string | null }>(
        `select melarc.next_service_day($1, null, $2::date, true)::text as day`,
        [HUB_A, after],
      );
      expect(new Date(`${operating[0]?.day ?? ''}T00:00:00Z`).getUTCDay(), after).not.toBe(0);
    }
    // An area whose settings name no days is served on none the database invents.
    const unknown = await rows<{ day: string | null }>(
      `select melarc.next_service_day($1, 'NO_SUCH_AREA', '2026-12-16'::date, false)::text as day`,
      [HUB_A],
    );
    expect(unknown[0]?.day).toBeNull();
  });
});

describe('who may expire a draft', () => {
  // Break caught: a function any context may call, or a capability role with a privilege on a table, so that a login of another purpose expires drafts.
  it('is the day-end lane’s alone: no other capability, no table and no API login reaches it', async () => {
    const asCapability = async (taskCapability: string): Promise<string | undefined> => {
      try {
        await work.service.transactionWithContext(
          {
            principalType: 'SYSTEM',
            principalId: randomUUID(),
            surface: 'SYSTEM',
            taskCapability: taskCapability as never,
            correlationId: 'day-end-refusal',
          },
          async (tx) => tx.execute(sql`select * from melarc.expire_delivery_drafts(1)`),
        );
        return undefined;
      } catch (error) {
        return serverErrorIn(error)?.code;
      }
    };
    expect(await asCapability('pickup_backstop')).toBe('42501');
    // The plan's own capability is not the worker's to open at all.
    expect(await asCapability('delivery_plan')).toBeUndefined();
    const privileges = await rows<{ grantee: string }>(
      `select grantee::regrole::text as grantee from (select (aclexplode(coalesce(proacl, acldefault('f', proowner)))).grantee as grantee
         from pg_proc where oid = 'melarc.expire_delivery_drafts(integer)'::regprocedure) as x order by 1`,
    );
    expect(privileges.map((row) => row.grantee)).toEqual([
      'melarc_owner',
      'melarc_worker_cap_delivery_day_end',
    ]);
    for (const table of [
      'delivery_run',
      'delivery_stop',
      'delivery_commitment',
      'delivery_run_approval',
      'audit_event',
    ]) {
      const held = await rows<{ any: boolean }>(
        `select has_table_privilege('melarc_worker_cap_delivery_day_end', $1, 'SELECT,INSERT,UPDATE,DELETE') as any`,
        [table],
      );
      expect(held[0]?.any, table).toBe(false);
    }
  });
});

describe('whether a hub’s day has ended', () => {
  // Break caught: a hub whose end of day is not set taken as ended (a midnight the code guesses), or the day of a hub that has ended not told so.
  it('is told as ended only where the hub has set its end of day and it has passed, and is not judged where it has none', async () => {
    const hubs = await rows<{ id: string }>(
      `select id from hub where id <> $1 order by id limit 1`,
      [HUB_A],
    );
    const other = hubs[0]?.id;
    if (other === undefined) throw new Error('a second hub');
    const [past, future] = (
      await rows<{ past: string; future: string }>(
        `select to_char(((now() at time zone 'Africa/Accra')::date - 2), 'YYYY-MM-DD') as past, to_char(((now() at time zone 'Africa/Accra')::date + 2), 'YYYY-MM-DD') as future`,
      )
    ).map((each) => [each.past, each.future] as const)[0] ?? ['', ''];
    const asked = async (hub: string, day: string): Promise<boolean | null> => {
      const answer = await routes.admin.query<{ ended: boolean | null }>(
        `select melarc.day_has_ended($1::uuid, $2::date) as ended`,
        [hub, day],
      );
      return answer.rows[0]?.ended ?? null;
    };
    // This hub set its end of day: a day well past has ended and a day ahead has not.
    expect(await asked(HUB_A, past)).toBe(true);
    expect(await asked(HUB_A, future)).toBe(false);
    // A hub that has set none is not judged: no midnight is invented.
    expect(await asked(other, past)).toBeNull();
    // And one whose setting is not a time of day is not judged either.
    await routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_operating_day_end', '', (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''), '"noon"'::jsonb, 'time of day, Africa/Accra', now() - interval '1 minute', $3)`,
      [randomUUID(), other, randomUUID()],
    );
    expect(await asked(other, past)).toBeNull();
  });
});

describe('the end of the day applies to eligibility before any lane has run', () => {
  // Break caught: a parcel of a day that has ended still offered, planned or added to a draft while the worker is late or down.
  it('offers nothing of an ended day, opens no run for it and adds nothing to its draft, until the day is open again', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    await setDayEnd('23:59');
    const [ready, spare] = await doorstepOrders(routes, vendor, days, [
      parcel(recipientPays),
      parcel(recipientPays),
    ]);
    if (ready === undefined || spare === undefined) throw new Error('two orders');
    const drafted = await arrangedDeliveryRun(routes.admin, { orders: [spare], date: days.today });
    const pooled = async (): Promise<string[]> => {
      const response = await senior.client.get(
        `${API}/ready-pool?service_date=${days.today}&page_size=100`,
      );
      expect(response.status, response.text).toBe(200);
      return (response.json() as { items: { order_id: string }[] }).items.map(
        (item) => item.order_id,
      );
    };
    expect(await pooled()).toContain(ready);

    await setDayEnd('00:00');
    expect(await pooled()).not.toContain(ready);
    const opened = await senior.client.post(
      `${API}/delivery-runs`,
      { service_date: days.today, order_ids: [ready] },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(opened.status, opened.text).toBe(422);
    expect(opened.json()).toMatchObject({
      code: 'SERVICE_DATE_NOT_PERMITTED',
      details: { rule: 'day_ended' },
    });
    const read = await senior.client.get(`${API}/delivery-runs/${drafted.id}`);
    const added = await senior.client.post(
      `${API}/delivery-runs/${drafted.id}/add-stops`,
      { order_ids: [ready] },
      {
        origin: OPS,
        headers: { 'Idempotency-Key': randomUUID(), 'If-Match': read.header('etag') ?? '' },
      },
    );
    expect(added.status, added.text).toBe(422);
    expect(added.json()).toMatchObject({ details: { rule: 'day_ended' } });
    expect(await rows(`select 1 from delivery_stop where order_id = $1`, [ready])).toHaveLength(0);

    await setDayEnd('23:59');
    expect(await pooled()).toContain(ready);
  });
});
