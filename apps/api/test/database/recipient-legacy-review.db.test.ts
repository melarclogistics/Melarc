import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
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
import { applyMigration } from './support/earlier-seed.js';
import { historyBefore } from './support/history-before.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { clientFor, createTestDatabase } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B4 close-out (the Product Owner's approval of 14 December 2026): the confirmations made before a call named the version of its
 * facts, on a database as it was before migration 0200, upgraded by the real runner. A legacy confirmation stands only where its call is shown to be
 * about the present facts (the number it rang, and no change of number or place ever recorded for its order: a change's recorded time proves no
 * commit order; the date of an order with a confirmation could never change). Otherwise it returns to the call queue; a confirmation that stands and
 * whose gate had opened is cleared once. Nothing else moves, and running the repair again changes nothing.
 */
const ZONE = SERVICE_ZONES.find((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (ZONE === undefined) throw new Error('The seed has an Accra & Tema zone');

const PHONE = '+233200000001';
const OTHER_PHONE = '024 555 0199';
const REPAIR = '0202_recipient_legacy_review.sql';

interface World {
  readonly routes: VendorRoutes;
  readonly vendor: ArrangedVendor;
  readonly days: ManifestDays;
  readonly officer: Actor;
  readonly senior: Actor;
  readonly rider: ArrangedRider;
}

/** The application on a database migrated to before 0200, as an environment held it before task B4. */
async function legacyWorld(): Promise<World> {
  const database = await createTestDatabase({ migrate: false });
  const older = historyBefore(200);
  try {
    await runMigrations({ url: database.urlFor(MIGRATION_ROLE), folder: older });
  } finally {
    rmSync(older, { recursive: true, force: true });
  }
  const routes = await startVendorRoutes({ database });
  await seedHubConfiguration(routes.database);
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'madina', 'AREA')`,
    [randomUUID(), HUB_A, ZONE?.id],
  );
  return {
    routes,
    days: await manifestDays(routes.admin),
    vendor: await routes.vendor(),
    officer: await routes.actor(BUNDLE_IDS.opsStaff, HUB_A),
    senior: await routes.actor(BUNDLE_IDS.seniorOps, HUB_A),
    rider: await arrangedRider(routes.kit, routes.admin, HUB_A),
  };
}

const upgrade = (world: World, folder?: string) =>
  runMigrations({
    url: world.routes.database.urlFor(MIGRATION_ROLE),
    ...(folder === undefined ? {} : { folder }),
  });

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The acts of the platform as it was: the call as migration 0194 held it, and the writers through their routes.

async function legacyCall(
  world: World,
  order: string,
  outcome: string,
  extra: { reason?: string; note?: string; landmark?: string; address?: string } = {},
): Promise<void> {
  const text = (value: string | undefined): string =>
    value === undefined ? 'null' : `'${value.replaceAll("'", "''")}'`;
  const place =
    extra.address === undefined
      ? 'null'
      : `'${JSON.stringify({ address: extra.address }).replaceAll("'", "''")}'::jsonb`;
  rowsOf(
    await asApplication(
      world.routes,
      staffContext('dispatch.recipient_confirmation.work', world.officer.identity.id),
      `select * from melarc.record_recipient_call('${order}', '${outcome}', ${text(extra.reason)}, ${text(extra.note)}, ${text(extra.landmark)}, ${place})`,
    ),
  );
}

const ORDER = (id: string): string => `${API}/orders/${id}`;
const etagOf = async (actor: Actor, url: string): Promise<string> =>
  (await actor.client.get(url)).header('etag') ?? '';

async function correct(
  world: World,
  order: string,
  recipient: Record<string, unknown>,
): Promise<void> {
  const response = await world.officer.client.post(
    `${ORDER(order)}/recipient-correction`,
    { note: 'The recipient gave it again', recipient },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(world.officer, ORDER(order)),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(response.status, response.text).toBe(200);
}

/**
 * The payer corrected as the platform did it before versions: through the two functions of the database that the routes call, as the officer who asks and the senior officer who decides. The routes of the
 * application read what a later migration adds (the evidence of a decision, 0266), which a database migrated to before 0200 does not hold; this test is about what the repair does to the records, not about the route.
 */
async function payRecipient(world: World, order: string): Promise<void> {
  const asks = staffContext('pricing.correction.create', world.officer.identity.id);
  const [read] = rowsOf(
    await asApplication(world.routes, asks, `select version from "order" where id = '${order}'`),
  );
  const id = randomUUID();
  rowsOf(
    await asApplication(
      world.routes,
      asks,
      `select melarc.request_payer_correction('${id}', '${order}', '{"payer_intent": "RECIPIENT_PAYS"}'::jsonb, 'The vendor and the recipient agreed', ${String(read?.version)})`,
    ),
  );
  rowsOf(
    await asApplication(
      world.routes,
      // The notice an approval writes carries the request's correlation, which is an identifier.
      {
        ...staffContext('pricing.correction.approve', world.senior.identity.id),
        correlationId: randomUUID(),
      },
      `select * from melarc.decide_payer_correction('${id}', 'APPROVE', 1)`,
    ),
  );
}

/** A correction of the place that begins before a call and commits after it: what the database recorded as its time is the time it began. */
async function correctAroundACall(world: World, order: string): Promise<void> {
  let release: () => void = () => undefined;
  const called = new Promise<void>((resolve) => {
    release = resolve;
  });
  let begun: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const correcting = world.routes.built.service.transactionWithContext(
    staffContext('hub.intake.itemize', world.officer.identity.id),
    async (tx) => {
      await tx.execute(sql`select transaction_timestamp()`);
      begun();
      await called;
      const [row] = (
        await tx.execute(sql`select version, recipient from "order" where id = ${order}::uuid`)
      ).rows as { version: number; recipient: { location: Record<string, unknown> } }[];
      const recipient = {
        ...row?.recipient,
        location: { ...row?.recipient.location, address: '14 Madina Estate, by the pharmacy' },
      };
      await tx.execute(
        sql`select * from melarc.correct_order_recipient(${order}::uuid, ${Number(row?.version)}::integer, ${randomUUID()}::uuid, ${'Gave another place'}::text, ${JSON.stringify(recipient)}::jsonb)`,
      );
    },
  );
  await started;
  await legacyCall(world, order, 'confirmed');
  release();
  await correcting;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// What is read after.

interface Standing {
  readonly confirmation: string;
  readonly fulfilment: string;
  readonly landmark: string | null;
}
async function standing(world: World, order: string): Promise<Standing> {
  const [row] = await world.routes.rows<Standing>(
    `select c.state as confirmation, o.fulfilment_state as fulfilment, c.refined_location_note as landmark
       from recipient_confirmation c join "order" o on o.id = c.order_id where c.order_id = $1`,
    [order],
  );
  if (row === undefined) throw new Error('no confirmation');
  return row;
}
const events = (world: World, code: string, order: string) =>
  world.routes.rows<{ cause: string | null; order_returned: boolean | null }>(
    `select detail ->> 'cause' as cause, (detail ->> 'order_returned')::boolean as order_returned
       from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, order],
  );
const resets = (world: World, order: string) => events(world, 'dispatch.confirmation.reset', order);
const clearances = (world: World, order: string) =>
  events(world, 'delivery.dispatch.cleared', order);
const attemptCount = async (world: World, order: string): Promise<number> =>
  (
    await world.routes.rows<{ n: number }>(
      `select count(*)::int as n from recipient_contact_attempt where order_id = $1`,
      [order],
    )
  )[0]?.n ?? 0;
const guardsEnabled = async (world: World): Promise<string[]> =>
  (
    await world.routes.rows<{ tgname: string; tgenabled: string }>(
      `select tgname, tgenabled from pg_trigger where tgname in ('order_guard', 'recipient_confirmation_guard') order by tgname`,
    )
  ).map((row) => `${row.tgname}:${row.tgenabled}`);

interface Detail {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly {
    readonly outcome: string;
    readonly superseded: boolean;
  }[];
}
async function detail(world: World, order: string): Promise<Detail> {
  const response = await world.officer.client.get(`${ORDER(order)}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Detail;
}
async function item(
  world: World,
  order: string,
): Promise<{ state: string; contact_version: string; last_outcome: string | null }> {
  const response = await world.officer.client.get(
    `${API}/recipient-confirmations?view=ALL&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  const found = (
    response.json() as {
      items: {
        order_id: string;
        state: string;
        contact_version: string;
        last_outcome: string | null;
      }[];
    }
  ).items.find((each) => each.order_id === order);
  if (found === undefined) throw new Error('the order is not listed');
  return found;
}
function call(world: World, order: string, body: Record<string, unknown>): Promise<TestResponse> {
  return world.officer.client.post(`${ORDER(order)}/confirmation/attempts`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': randomUUID() },
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------

describe('the records made before versions, upgraded in one run (SLICE-002, task B4 close-out)', () => {
  let world: World;
  const orders: Record<
    | 'stands'
    | 'openGate'
    | 'closedGate'
    | 'restored'
    | 'overlap'
    | 'changedBefore'
    | 'landmark'
    | 'held'
    | 'refused'
    | 'unevidenced'
    | 'restoredThenGate',
    string
  > = {
    stands: '',
    openGate: '',
    closedGate: '',
    restored: '',
    overlap: '',
    changedBefore: '',
    landmark: '',
    held: '',
    refused: '',
    unevidenced: '',
    restoredThenGate: '',
  };

  beforeAll(async () => {
    world = await legacyWorld();
    const senderPays: DoorstepFacts = { intent: 'SENDER_PAYS_FULL' };
    const made = await doorstepOrders(world.routes, world.vendor, world.days, [
      {},
      senderPays,
      senderPays,
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      senderPays,
    ]);
    Object.keys(orders).forEach((name, index) => {
      orders[name as keyof typeof orders] = made[index] ?? '';
    });

    await legacyCall(world, orders.stands, 'confirmed');
    await legacyCall(world, orders.openGate, 'confirmed');
    await payRecipient(world, orders.openGate);
    await legacyCall(world, orders.closedGate, 'confirmed');
    await legacyCall(world, orders.restored, 'confirmed');
    await correct(world, orders.restored, { phone: OTHER_PHONE });
    await correct(world, orders.restored, { phone: PHONE });
    await correctAroundACall(world, orders.overlap);
    await correct(world, orders.changedBefore, { location: { address: '16 Madina Estate' } });
    await legacyCall(world, orders.changedBefore, 'confirmed');

    const run = randomUUID();
    await world.routes.admin.query(
      `insert into delivery_run (id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, created_by)
       values ($1, 'ACC-DR-GGCCAA', $2, $3, 'DRAFT', $4, now(), $5)`,
      [run, HUB_A, world.days.day, world.rider.id, randomUUID()],
    );
    await world.routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 1)`,
      [randomUUID(), run, orders.landmark, HUB_A],
    );
    await legacyCall(world, orders.landmark, 'confirmed', { landmark: 'The blue gate' });
    await correct(world, orders.landmark, { location: { address: '18 Madina Estate' } });
    await legacyCall(world, orders.held, 'address_correction', {
      landmark: 'Behind the school',
      address: '30 Ridge Road',
    });
    await correct(world, orders.held, { location: { address: '20 Madina Estate' } });
    await legacyCall(world, orders.refused, 'unreachable', {
      reason: 'RECIPIENT_DECLINED',
      note: 'Said no',
    });
    await legacyCall(world, orders.unevidenced, 'confirmed');
    await world.routes.admin.query('begin');
    await world.routes.admin.query('set local session_replication_role = replica');
    await world.routes.admin.query(`delete from recipient_contact_attempt where order_id = $1`, [
      orders.unevidenced,
    ]);
    await world.routes.admin.query('commit');
    await legacyCall(world, orders.restoredThenGate, 'confirmed');
    await correct(world, orders.restoredThenGate, { phone: OTHER_PHONE });
    await correct(world, orders.restoredThenGate, { phone: PHONE });
    await payRecipient(world, orders.restoredThenGate);

    await upgrade(world);
  }, 600_000);

  afterAll(async () => {
    await world.routes.stop();
  });

  // Break caught: a confirmation the facts no longer support kept, one that is proved reset, or a parcel cleared on an uncertain call.
  it('keeps what is shown to be about the present facts, clears an open gate once and returns the rest to the call queue', async () => {
    const expected: Record<keyof typeof orders, [string, string]> = {
      stands: ['CONFIRMED', 'READY_FOR_DISPATCH'],
      openGate: ['CONFIRMED', 'READY_FOR_DISPATCH'],
      closedGate: ['CONFIRMED', 'AWAITING_RECIPIENT_CONFIRMATION'],
      restored: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
      overlap: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
      changedBefore: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
      landmark: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
      held: ['DETAILS_CORRECTION_REQUIRED', 'AWAITING_RECIPIENT_CONFIRMATION'],
      refused: ['REFUSED', 'AWAITING_RECIPIENT_CONFIRMATION'],
      unevidenced: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
      restoredThenGate: ['AWAITING_ATTEMPT', 'AWAITING_RECIPIENT_CONFIRMATION'],
    };
    const resetCounts: Partial<Record<keyof typeof orders, number>> = {
      restored: 1,
      overlap: 1,
      changedBefore: 1,
      landmark: 1,
      unevidenced: 1,
      restoredThenGate: 1,
    };
    for (const [name, [confirmation, fulfilment]] of Object.entries(expected)) {
      const order = orders[name as keyof typeof orders];
      const after = await standing(world, order);
      expect([name, after.confirmation, after.fulfilment]).toEqual([
        name,
        confirmation,
        fulfilment,
      ]);
      expect([name, (await resets(world, order)).length]).toEqual([
        name,
        resetCounts[name as keyof typeof orders] ?? 0,
      ]);
      expect([name, (await clearances(world, order)).length]).toEqual([
        name,
        name === 'openGate' ? 1 : 0,
      ]);
    }
    expect(await clearances(world, orders.openGate)).toEqual([
      { cause: 'LEGACY_REVIEW', order_returned: null },
    ]);
    expect(await resets(world, orders.overlap)).toEqual([
      { cause: 'LEGACY_REVIEW', order_returned: true },
    ]);
    expect(await guardsEnabled(world)).toEqual(['order_guard:O', 'recipient_confirmation_guard:O']);
  });

  // Break caught: a landmark of the former place left for the rider, a hold lifted, or history rewritten.
  it('clears obsolete landmarks, keeps holds and rewrites no call', async () => {
    expect((await standing(world, orders.landmark)).landmark).toBeNull();
    const [stop] = await world.routes.rows<{ refined_location_note: string | null }>(
      `select refined_location_note from delivery_stop where order_id = $1`,
      [orders.landmark],
    );
    expect(stop?.refined_location_note).toBeNull();
    expect((await standing(world, orders.held)).landmark).toBeNull();
    const requests = await world.routes.rows(
      `select id from location_change_request where order_id = $1`,
      [orders.held],
    );
    expect(requests).toHaveLength(1);
    for (const order of [orders.stands, orders.overlap, orders.refused]) {
      expect(await attemptCount(world, order)).toBe(1);
    }
    expect(await attemptCount(world, orders.unevidenced)).toBe(0);
    const attributed = await world.routes.rows(
      `select 1 from recipient_contact_attempt where contact_version_id is not null`,
    );
    expect(attributed).toEqual([]);
  });

  // Break caught: the summary and the record disagreeing, a call made before versions told as the last call of the present facts, or a reset parcel
  // that no ordinary call can bring back (a dummy edit needed).
  it('tells the queue and the record alike, and brings a returned parcel back by an ordinary call', async () => {
    for (const order of [orders.stands, orders.overlap, orders.held]) {
      const [listed, read] = [await item(world, order), await detail(world, order)];
      expect([listed.state, listed.contact_version, listed.last_outcome]).toEqual([
        read.state,
        read.contact_version,
        null,
      ]);
    }
    expect((await detail(world, orders.overlap)).confirmation_attempts).toMatchObject([
      { outcome: 'confirmed', superseded: false },
    ]);
    const made = await call(world, orders.overlap, {
      outcome: 'confirmed',
      contact_version: (await detail(world, orders.overlap)).contact_version,
    });
    expect(made.status, made.text).toBe(201);
    expect(await standing(world, orders.overlap)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
    expect((await item(world, orders.overlap)).last_outcome).toBe('confirmed');
  });

  // Break caught: the date of a confirmed order changed after its call, which would make a version's date unproved.
  it('holds the date every earlier call was made under: no amendment reaches a confirmed order', async () => {
    const [before] = await world.routes.rows<{ committed: string; versioned: string }>(
      `select d.committed_date::text as committed, v.committed_date::text as versioned
         from delivery_commitment d join recipient_contact_version v on v.order_id = d.order_id
        where d.order_id = $1`,
      [orders.stands],
    );
    expect(before?.versioned).toBe(before?.committed);
    const [row] = await world.routes.rows<{ version: number }>(
      `select version from "order" where id = $1`,
      [orders.stands],
    );
    const amended = await asApplication(
      world.routes,
      staffContext('hub.intake.itemize', world.officer.identity.id),
      `select * from melarc.amend_order('${orders.stands}', ${String(row?.version)}, '${randomUUID()}', 'A new day', '{}'::jsonb)`,
    );
    expect(amended).toMatchObject({ code: '23514', detail: 'reason=STATE_CONFLICT' });
    await expect(
      world.routes.admin.query(
        `update delivery_commitment set committed_date = committed_date + 1 where order_id = $1`,
        [orders.stands],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const commitments = await world.routes.rows(
      `select sequence from delivery_commitment where order_id = $1`,
      [orders.stands],
    );
    expect(commitments).toHaveLength(1);
  });

  // Break caught: a second run of the repair resetting or clearing again.
  it('changes nothing and tells nothing when it runs again', async () => {
    const before = await world.routes.rows(
      `select count(*)::int as n from audit_event where event_code in ('dispatch.confirmation.reset', 'delivery.dispatch.cleared')`,
    );
    const migration = clientFor(world.routes.database.urlFor(MIGRATION_ROLE));
    await migration.connect();
    try {
      await applyMigration(migration, REPAIR);
    } finally {
      await migration.end();
    }
    expect(
      await world.routes.rows(
        `select count(*)::int as n from audit_event where event_code in ('dispatch.confirmation.reset', 'delivery.dispatch.cleared')`,
      ),
    ).toEqual(before);
    expect(await standing(world, orders.openGate)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
  });
});

describe('a database already through migration 0201 (SLICE-002, task B4 close-out)', () => {
  let world: World;
  let cleared = '';
  let recalled = '';
  let stands = '';

  beforeAll(async () => {
    world = await legacyWorld();
    [cleared = '', recalled = '', stands = ''] = await doorstepOrders(
      world.routes,
      world.vendor,
      world.days,
      [{ intent: 'SENDER_PAYS_FULL' }, {}, {}],
    );
    // A confirmation that 0201 cannot tell is stale: the place changed around its call. And one it resets, recalled after it.
    await correctAroundACall(world, cleared);
    await legacyCall(world, recalled, 'confirmed');
    await correct(world, recalled, { phone: OTHER_PHONE });
    await legacyCall(world, stands, 'confirmed');
    const through0201 = historyBefore(202);
    try {
      await upgrade(world, through0201);
    } finally {
      rmSync(through0201, { recursive: true, force: true });
    }
    // Work after 0201: the gate opens on the doubtful one (the platform clears it), and the reset one is called again.
    await payRecipient(world, cleared);
    expect(await standing(world, cleared)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
    // By the call of 0201 itself: a database stopped there is upgraded, never served, and the application reads the schema it ships with.
    const [version] = await world.routes.rows<{ id: string }>(
      `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
      [recalled],
    );
    rowsOf(
      await asApplication(
        world.routes,
        staffContext('dispatch.recipient_confirmation.work', world.officer.identity.id),
        `select * from melarc.record_recipient_call('${recalled}', 'confirmed', null, null, null, null::jsonb, '${version?.id ?? ''}')`,
      ),
    );
  }, 600_000);

  afterAll(async () => {
    await world.routes.stop();
  });

  // Break caught: a repair that fails part-way leaving a record moved, a guard disabled or an event written.
  it('takes the whole repair back when any part of it fails', async () => {
    await world.routes.admin.query(`
      create function public.refuse_review() returns trigger language plpgsql as $$
      begin
        if new.detail ->> 'cause' = 'LEGACY_REVIEW' then raise exception 'stopped by the test'; end if;
        return new;
      end $$`);
    await world.routes.admin.query(
      `create trigger refuse_review before insert on audit_event for each row execute function public.refuse_review()`,
    );
    try {
      await expect(upgrade(world)).rejects.toThrow();
    } finally {
      await world.routes.admin.query(`drop trigger refuse_review on audit_event`);
      await world.routes.admin.query(`drop function public.refuse_review()`);
    }
    expect(await standing(world, cleared)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
    expect(await resets(world, cleared)).toEqual([]);
    expect(await guardsEnabled(world)).toEqual(['order_guard:O', 'recipient_confirmation_guard:O']);
  });

  // Break caught: a parcel left cleared on a doubtful call because a later change cleared it, or a later valid call undone with the legacy ones.
  it('returns a doubtful parcel even once cleared, and keeps a later valid call', async () => {
    await upgrade(world);
    expect(await standing(world, cleared)).toMatchObject({
      confirmation: 'AWAITING_ATTEMPT',
      fulfilment: 'AWAITING_RECIPIENT_CONFIRMATION',
    });
    expect(await resets(world, cleared)).toEqual([
      { cause: 'LEGACY_REVIEW', order_returned: true },
    ]);
    expect(await standing(world, recalled)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
    expect((await resets(world, recalled)).map((event) => event.cause)).toEqual(['BACKFILL']);
    expect(await standing(world, stands)).toMatchObject({
      confirmation: 'CONFIRMED',
      fulfilment: 'READY_FOR_DISPATCH',
    });
    expect(await resets(world, stands)).toEqual([]);
    expect(await clearances(world, recalled)).toEqual([]);
  });
});
