import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { arrangedDeliveryRun, arrangedRunCode } from './support/delivery-runs.js';
import {
  asApplication,
  doorstepOrders,
  staffContext,
  type Refused,
} from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { unsetHubSetting } from './support/unset-setting.js';

/**
 * SLICE-002, task C1: what holds the draft run whoever writes it (migrations 0203 and 0204). The API's login writes no dispatch table and calls only
 * the functions, which judge the caller; the guards hold the birth of a run and of a stop for every writer; a claim is taken once, under the order's
 * lock, even when two officers race; **a rider holds the call of a draft only once it is released**; the end of the operating day has no default.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let rider: ArrangedRider;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

let next = 0;
const orderFor = async (): Promise<string> => {
  next += 1;
  const [order] = await doorstepOrders(routes, vendor, days, [
    {
      name: `Writer ${String(next)}`,
      phone: `+23324011${String(1000 + next)}`,
      address: `${String(next)} Kanda Road`,
    },
  ]);
  return order ?? '';
};

const refusal = async (text: string, values: unknown[] = []): Promise<string> => {
  try {
    await routes.admin.query(text, values);
  } catch (error) {
    return (error as { code?: string; message: string }).message;
  }
  return 'accepted';
};

describe('the API’s own login', () => {
  // Break caught: a direct write of a dispatch table by the application, around the functions that judge the caller.
  it.each([
    [
      `insert into delivery_run (id, code, responsible_hub_id, service_date, created_by) values (gen_random_uuid(), 'ACC-DR-WWWWWW', '${HUB_A}', '2026-11-03', gen_random_uuid())`,
    ],
    [`update delivery_run set service_date = service_date`],
    [`update delivery_stop set sequence = sequence`],
    [`insert into parcel_hold (id) values (gen_random_uuid())`],
    [`select * from parcel_hold`],
  ])('cannot %s', async (statement) => {
    const result = await asApplication(routes, staffContext('dispatch.run.create'), statement);
    expect((result as Refused).code).toBe('42501');
  });

  // Break caught: a function answering a caller without its key, or writing at a hub outside the grant.
  it('may call a function only under its key', async () => {
    const wrongKey = await asApplication(
      routes,
      staffContext('dispatch.read'),
      `select * from melarc.lock_delivery_orders(array[gen_random_uuid()]::uuid[])`,
    );
    expect((wrongKey as Refused).code).toBe('42501');
    const elsewhere = await asApplication(
      routes,
      staffContext('dispatch.run.create', randomUUID(), [randomUUID()]),
      `select melarc.create_delivery_run(gen_random_uuid(), '${arrangedRunCode()}', '${HUB_A}', '2026-11-03', array[gen_random_uuid()]::uuid[], array[gen_random_uuid()]::uuid[])`,
    );
    expect((elsewhere as Refused).code).toBe('42501');
  });

  // Break caught: the creation function trusting its caller's judgement, so that an order it may not take is put on a run.
  it('opens no run for an order it may not take, whatever the application judged', async () => {
    const [vendorPays] = await doorstepOrders(routes, vendor, days, [
      {
        name: 'Unpaid',
        phone: '+233240119999',
        address: '1 Unpaid Road',
        intent: 'SENDER_PAYS_FULL',
      },
    ]);
    const refused = await asApplication(
      routes,
      staffContext('dispatch.run.create', officer.identity.id),
      `select melarc.create_delivery_run(gen_random_uuid(), '${arrangedRunCode()}', '${HUB_A}', '${days.day}', array[gen_random_uuid()]::uuid[], array['${vendorPays ?? ''}']::uuid[])`,
    );
    expect(refused).toMatchObject({ code: '23514', hint: 'rule=not_plannable' });
  });

  // Break caught: the sequence or the rider of a run that left the hub changed through a function.
  it('changes neither the sequence nor the rider of a run that left', async () => {
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: [await orderFor()],
      rider: rider.id,
      state: 'DISPATCHED',
    });
    for (const [key, text] of [
      [
        'dispatch.run.sequence',
        `select melarc.set_delivery_stop_order('${run.id}', array['${run.stops[0] ?? ''}']::uuid[])`,
      ],
      [
        'dispatch.run.assign',
        `select melarc.assign_delivery_rider('${run.id}', gen_random_uuid())`,
      ],
    ] as const) {
      const refused = await asApplication(routes, staffContext(key, officer.identity.id), text);
      expect(refused, key).toMatchObject({ code: '23514', detail: 'reason=STATE_CONFLICT' });
    }
  });

  // Break caught: the capability's label reaching orders for a statement of the API's own.
  it('reads no order by asserting the planning capability', async () => {
    const rows = await asApplication(
      routes,
      {
        principalType: 'SYSTEM',
        principalId: randomUUID(),
        surface: 'SYSTEM',
        taskCapability: 'delivery_plan',
        correlationId: 'probe',
      },
      `select id from "order" limit 1`,
    );
    expect(rows).toEqual([]);
  });
});

describe('a run and a stop, for every writer', () => {
  // Break caught: a run born dispatched or with a rider, or a stop born skipped or onto a run that left the hub.
  // AC-SLICE-002-51: clause: a draft with no rider is allowed.
  it('are born a draft with no rider and a pending stop on a draft', async () => {
    expect(
      await refusal(
        `insert into delivery_run (id, code, responsible_hub_id, service_date, assigned_rider_id, assigned_at, created_by) values ($1, $2, $3, '2026-11-03', $4, now(), $5)`,
        [randomUUID(), arrangedRunCode(), HUB_A, rider.id, randomUUID()],
      ),
    ).toMatch(/opened as a draft with no rider/);
    const dispatched = await arrangedDeliveryRun(routes.admin, {
      orders: [],
      rider: rider.id,
      state: 'DISPATCHED',
    });
    const order = await orderFor();
    expect(
      await refusal(
        `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 1)`,
        [randomUUID(), dispatched.id, order, HUB_A],
      ),
    ).toMatch(/made on a draft run/);
    expect(
      await refusal(
        `update delivery_run set assigned_rider_id = null, assigned_at = null where id = $1`,
        [dispatched.id],
      ),
    ).toMatch(/rider of a delivery run is set while it is a draft/);
  });

  // Break caught: the sequence of a run that left the hub rewritten, or a release written twice.
  it('keep the sequence of a run that left and a release once written', async () => {
    const order = await orderFor();
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: [order],
      rider: rider.id,
      released: true,
    });
    expect(
      await refusal(
        `update delivery_run set released_for_confirmation_at = now() + interval '1 minute' where id = $1`,
        [run.id],
      ),
    ).toMatch(/release of a delivery run is written once/);
    await routes.admin.query(`set session_replication_role = replica`);
    await routes.admin.query(
      `update delivery_run set state = 'DISPATCHED', dispatched_at = now() where id = $1`,
      [run.id],
    );
    await routes.admin.query(`reset session_replication_role`);
    expect(
      await refusal(`update delivery_stop set sequence = 2 where id = $1`, [run.stops[0]]),
    ).toMatch(/sequence of a delivery run is set while it is a draft/);
  });

  // Break caught: two officers taking one order onto two runs, or one of the two left half made.
  // AC-SLICE-002-11: two officers racing for one order make one run and leave nothing of the other.
  // AC-SLICE-002-51: clause: the first saved assignment reserves the parcel.
  it('give a claimed order to one of two officers who race, and leave nothing of the other', async () => {
    const order = await orderFor();
    const create = (caller: Actor) =>
      caller.client.post(
        `${API}/delivery-runs`,
        { order_ids: [order], service_date: days.day },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
    const before = Number(
      (await routes.rows<{ n: string }>(`select count(*) as n from delivery_run`))[0]?.n,
    );
    const answers: TestResponse[] = await Promise.all([create(officer), create(senior)]);
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409]);
    expect(
      Number((await routes.rows<{ n: string }>(`select count(*) as n from delivery_run`))[0]?.n),
    ).toBe(before + 1);
    const claims = await routes.rows(
      `select 1 from delivery_stop where order_id = $1 and released_at is null`,
      [order],
    );
    expect(claims).toHaveLength(1);
  });
});

describe('the calls of a draft', () => {
  // Break caught: a rider shown the calls of a draft Ops has not released (the C1 and C4 gap), by list, by detail or by a submission.
  it('are the rider’s only once the run is released', async () => {
    const order = await orderFor();
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: [order],
      date: days.day,
      rider: rider.id,
    });
    const callsOf = async () =>
      (
        (await rider.client.get(`${API}/recipient-confirmations`)).json() as {
          items: { order_id: string }[];
        }
      ).items.map((i) => i.order_id);
    expect(await callsOf()).not.toContain(order);
    expect((await rider.client.get(`${API}/orders/${order}/confirmation`)).status).toBe(404);
    // The card reader gives nothing of the draft either, whatever ids a rider's statement names (it runs as the owner, whose stop arm sees drafts).
    const cards = await asApplication(
      routes,
      {
        principalType: 'RIDER',
        principalId: rider.id,
        sessionId: randomUUID(),
        surface: 'RIDER_ANDROID',
        authorizationKey: 'dispatch.read',
        riderId: rider.id,
        correlationId: 'probe',
      },
      `select order_id from melarc.delivery_cards(array['${order}']::uuid[])`,
    );
    expect(cards).toEqual([]);
    const version = (
      await routes.rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id;
    const submit = () =>
      rider.client.post(
        `${API}/orders/${order}/confirmation/attempts`,
        { contact_version: version, outcome: 'confirmed' },
        { headers: { 'Idempotency-Key': randomUUID() } },
      );
    expect((await submit()).status).toBe(404);
    await routes.admin.query(
      `update delivery_run set released_for_confirmation_at = now(), released_for_confirmation_by = $2 where id = $1`,
      [run.id, randomUUID()],
    );
    expect(await callsOf()).toContain(order);
    const called = await submit();
    expect(called.status, called.text).toBe(201);
    // Ops calls a draft's recipient whether it is released or not.
    const other = await orderFor();
    await arrangedDeliveryRun(routes.admin, { orders: [other], date: days.day });
    const opsSees = await officer.client.get(`${API}/orders/${other}/confirmation`);
    expect(opsSees.status, opsSees.text).toBe(200);
  });
});

describe('the end of the operating day', () => {
  const closesAt = (day: string) =>
    asApplication(
      routes,
      staffContext('dispatch.read'),
      `select melarc.operating_day_closes_at('${HUB_A}', '${day}') as at`,
    );

  // Break caught: a silent midnight where the owner has set nothing, or a cutoff read as UTC or as the start of the day.
  it('is unset until the hub sets it, and then the hub’s own time of day', async () => {
    const asOwner = async (day: string): Promise<string> => {
      try {
        const found = await routes.admin.query<{ at: Date }>(
          `select melarc.operating_day_closes_at($1, $2) as at`,
          [HUB_A, day],
        );
        return found.rows[0]?.at.toISOString() ?? '';
      } catch (error) {
        return (error as { detail?: string }).detail ?? String(error);
      }
    };
    // The application's login may not ask: no consumer of the boundary exists yet.
    expect(((await closesAt('2026-12-15')) as Refused).code).toBe('42501');
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_operating_day_end');
    expect(await asOwner('2026-12-15')).toBe('reason=SETTING_MISSING');
    await routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_operating_day_end', '', (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_operating_day_end' and scope_ref = ''), '"18:30"'::jsonb, 'time of day, Africa/Accra', clock_timestamp(), $3)`,
      [randomUUID(), HUB_A, randomUUID()],
    );
    expect(await asOwner('2026-12-15')).toBe('2026-12-15T18:30:00.000Z');
  });
});
