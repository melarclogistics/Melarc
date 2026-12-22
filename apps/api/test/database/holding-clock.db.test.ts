import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import {
  DeliveryDayEnd,
  deliveryDayEndTask,
  HOLD_CLOCK_BATCH_SIZE,
  MAX_HOLD_CLOCK_ROUNDS,
} from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { clientFor } from './support/test-database.js';
import { HUB_A, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, B9 (the Batch 6 review, finding 1): **every held parcel is checked, however many there are**. Two thousand and one parcels stay held, so that one check of the lane (twenty pages of a hundred) can
 * never reach them all; each case is proved by what the clock did to the parcel (the review it places on the day a hold is fourteen days old), never by the clock's own figures alone.
 */
const PARCELS = MAX_HOLD_CLOCK_ROUNDS * HOLD_CLOCK_BATCH_SIZE + 1;
/** Identifiers below any the platform draws, so that the order of the check is the order of their numbers. */
const idOf = (n: number): string => `01800000-0000-7000-8000-${String(n).padStart(12, '0')}`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let work: BuiltService;
let template: string;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  const [order] = await doorstepOrders(routes, vendor, days, [
    { name: 'Clock Template', phone: '+233241000001', address: '1 Clock Street', date: days.today },
  ]);
  if (order === undefined) throw new Error('an order');
  template = order;
  await heldParcels(1, PARCELS);
}, 600_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

/** Copies of the template parcel held in the senior queue since now, numbered `from` to `to`: each waits on nothing until its hold is fourteen days old. */
async function heldParcels(from: number, to: number): Promise<void> {
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(
      `insert into "order"
       select (jsonb_populate_record(o, jsonb_build_object('id', x.id, 'code', 'ACC-OR-K' || lpad(x.n::text, 6, '0'), 'intake_parcel_id', null,
                                                          'fulfilment_state', 'AWAITING_RECIPIENT_CONFIRMATION'))).*
         from "order" o, (select n, ('01800000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid as id from generate_series($2::int, $3::int) as n) as x
        where o.id = $1`,
      [template, from, to],
    );
    await routes.admin.query(
      `insert into recipient_confirmation
       select (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'order_id', x.id, 'state', 'ESCALATED', 'escalated_at', now()))).*
         from recipient_confirmation c, (select ('01800000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid as id from generate_series($2::int, $3::int) as n) as x
        where c.order_id = $1`,
      [template, from, to],
    );
    await routes.admin.query(
      `insert into recipient_escalation (id, order_id, responsible_hub_id, reason_code, note, escalated_by, escalated_at)
       select gen_random_uuid(), o.id, o.responsible_hub_id, 'RECIPIENT_NO_DATE', 'Away', $3, now()
         from "order" o where o.id in (select ('01800000-0000-7000-8000-' || lpad(n::text, 12, '0'))::uuid from generate_series($1::int, $2::int) as n)`,
      [from, to, officer.identity.id],
    );
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
}

/** Makes a parcel's hold `count` days old: its escalation moves back, as if those days had passed. */
async function age(n: number, count: number): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(
      `update recipient_escalation set escalated_at = escalated_at - make_interval(days => $2) where order_id = $1`,
      [idOf(n), count],
    );
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

const reviewed = async (n: number): Promise<number> =>
  Number(
    (
      await routes.rows<{ n: string }>(
        `select count(*) as n from recipient_escalation where order_id = $1 and reason_code = 'HOLD_REVIEW_14_DAYS'`,
        [idOf(n)],
      )
    )[0]?.n,
  );
const progress = async () =>
  (
    await routes.rows<{ after: string | null; retry: string[] }>(
      `select after_order_id as after, retry_order_ids::text[] as retry from recipient_hold_clock where id = 1`,
    )
  )[0];
const newLane = (): DeliveryDayEnd =>
  new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
/** One check of the worker, as it runs it: under the worker’s own budget of a run. */
async function check(lane: DeliveryDayEnd = newLane()): Promise<void> {
  const task = deliveryDayEndTask({
    lane,
    logger: pino({ level: 'silent' }),
    metrics: { increment: () => undefined, observe: () => undefined },
    clock: new SystemClock(),
    intervalMs: 60_000,
  });
  await task.run(new AbortController().signal);
}
/** Pages of the clock to the end of its cycle. */
async function cycle(lane: DeliveryDayEnd = newLane()): Promise<void> {
  for (let page = 0; page < 3 * MAX_HOLD_CLOCK_ROUNDS; page += 1) {
    const report = await lane.runHoldClock();
    expect(report.failed).toBe(0);
    if (!report.more) return;
  }
  throw new Error('the cycle did not end');
}

describe('a holding area larger than one check', () => {
  // Break caught (the review's probe): every check starting again at the first parcel, so that the last one is never reached; a restart that forgets the place.
  it('reaches the last parcel in the next check, from where the first stopped, after a restart too', async () => {
    await age(PARCELS, 15);
    const started = performance.now();
    await check();
    expect(await reviewed(PARCELS)).toBe(0);
    expect((await progress())?.after).not.toBeNull();
    // A worker started again is a new lane: the place is the database's. Checks under the normal budget reach the last one, each from where the one before stopped.
    let checks = 1;
    while ((await reviewed(PARCELS)) === 0) {
      await check(newLane());
      checks += 1;
      expect(checks).toBeLessThanOrEqual(4);
    }
    console.info(
      `${String(PARCELS)} held parcels at the normal budget: ${String(checks)} checks, ${String(Math.round(performance.now() - started))} ms`,
    );
    expect((await progress())?.after).toBeNull();
  }, 600_000);

  // Break caught: a parcel another writer holds skipped for ever or blocking the check; a parcel added while the check runs never reached; an earlier parcel never visited again.
  it('tries a locked parcel again, reaches one added during the check, and visits earlier ones again in the next cycle', async () => {
    await cycle();
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from "order" where id = $1 for no key update', [idOf(3)]);
      await age(3, 15);
      const lane = newLane();
      const first = await lane.runHoldClock();
      expect(first.more).toBe(true);
      expect(await reviewed(3)).toBe(0);
      expect((await progress())?.retry).toEqual([idOf(3)]);
      // Added while the cycle runs: one ahead of the place and one behind it.
      await heldParcels(PARCELS + 1, PARCELS + 1);
      await heldParcels(0, 0);
      await age(PARCELS + 1, 15);
      await age(0, 15);
      await holder.query('commit');
      await cycle(lane);
      expect(await reviewed(3)).toBe(1);
      expect(await reviewed(PARCELS + 1)).toBe(1);
      expect((await progress())?.retry).toEqual([]);
      // The one behind the place and a parcel already visited whose day has since come are reached in the next cycle.
      expect(await reviewed(0)).toBe(0);
      await age(7, 15);
      await cycle();
      expect(await reviewed(0)).toBe(1);
      expect(await reviewed(7)).toBe(1);
      // No review is placed twice, however many cycles pass.
      await cycle();
      for (const n of [0, 3, 7, PARCELS, PARCELS + 1]) expect(await reviewed(n), String(n)).toBe(1);
    } finally {
      await holder.end();
    }
  }, 600_000);

  // Break caught: two workers checking the same parcels at once: a duplicated review, or one worker waiting on the other.
  it('lets one worker check at a time, and two at once place nothing twice', async () => {
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from recipient_hold_clock where id = 1 for update');
      const busy = await newLane().runHoldClock();
      expect(busy).toMatchObject({ busy: true, checked: 0, more: false });
      await holder.query('commit');
    } finally {
      await holder.end();
    }
    await age(11, 15);
    await Promise.all([cycle(), cycle()]);
    expect(await reviewed(11)).toBe(1);
  }, 600_000);
});

describe('a hub whose hold numbers cannot be used', () => {
  // Break caught: held parcels silently unjudged (the gauge counts drafts alone), or the figure kept after the numbers are set again.
  it('is named for as long as it holds parcels the clock cannot judge', async () => {
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update hub_setting set value = '"fourteen"'::jsonb where hub_id = $1 and setting_key = 'hold_review_days'`,
        [HUB_A],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const lane = newLane();
    const page = await lane.runHoldClock();
    expect(page.unjudged).toBeGreaterThan(0);
    expect(page.unjudgedHubs).toEqual([HUB_A]);
    await check(lane);
    expect(lane.unjudgedHubs).toBe(1);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update hub_setting set value = '14'::jsonb where hub_id = $1 and setting_key = 'hold_review_days'`,
        [HUB_A],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await check(lane);
    expect(lane.unjudgedHubs).toBe(0);
  }, 600_000);
});

describe('the clock is the day-end lane’s', () => {
  // Break caught: the check reachable by the application's login.
  it('is refused to anyone else', async () => {
    const api = buildService(routes.database, { poolMax: 1 });
    try {
      await expect(
        api.service.transactionWithContext(
          {
            principalType: 'SYSTEM',
            principalId: randomUUID(),
            surface: 'SYSTEM',
            taskCapability: 'delivery_plan',
            correlationId: randomUUID(),
          },
          (tx) => tx.execute(sql`select * from melarc.hold_clock_run(1)`),
        ),
      ).rejects.toThrow();
    } finally {
      await api.close();
    }
  });
});
