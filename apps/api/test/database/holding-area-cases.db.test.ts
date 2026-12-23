import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, staffContext, type DoorstepFacts } from './support/doorstep-orders.js';
import { holdingArea, noAnswer, post, ruleOf } from './support/holding-area.js';
import { waitUntilBlockedBy } from './support/lock-wait.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { APPROVE_CORRECTION } from './support/terms-agreement.js';

/**
 * SLICE-002, tasks B9, B2 and B3: the cases of the holding area that the owner's instruction of 16 December 2026 names (section 5), through the real
 * routes and the lanes: a sender told only of what is still held, the next day by the destination's calendar, the fourteenth day, a hold with no
 * agreement, two approvals at once, a change of rider and a text that fails.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let otherSenior: Actor;
let first: ArrangedRider;
let second: ArrangedRider;
let work: BuiltService;
let api: BuiltService;
let lane: DeliveryDayEnd;
let area: ReturnType<typeof holdingArea>;

let plate = 7000;
/** A rider of the hub, checked in today with a bike that passed its check. */
async function readyRider(): Promise<ArrangedRider> {
  const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  plate += 1;
  const response = await rider.client.put(
    `${API}/riders/${rider.id}/readiness`,
    {
      service_date: days.today,
      status: 'CHECKED_IN',
      motorcycle_registration: `GW-${String(plate)}-26`,
      motorcycle_serviceable: true,
    },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
  return rider;
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  otherSenior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  first = await readyRider();
  second = await readyRider();
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  api = buildService(routes.database, { poolMax: 2 });
  lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
  area = holdingArea({ routes, officer, lane });
}, 300_000);

afterAll(async () => {
  await api.close();
  await work.close();
  await routes.stop();
});

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Case ${String(next)}`,
    phone: `+2332408${String(10000 + next)}`,
    address: `${String(next)} Clock Street`,
    date: days.today,
    ...more,
  };
};

/** Orders of today on one released draft of a rider's. */
async function onDraft(
  facts: readonly DoorstepFacts[],
  rider: ArrangedRider = first,
  sender: ArrangedVendor = vendor,
): Promise<{ run: string; orders: string[] }> {
  const orders = await doorstepOrders(routes, sender, days, facts);
  const { id } = await arrangedDeliveryRun(routes.admin, {
    orders,
    date: days.today,
    rider: rider.id,
    released: true,
  });
  return { run: id, orders };
}

async function held(more: DoorstepFacts = {}): Promise<{ run: string; order: string }> {
  const made = await onDraft([parcel(more)]);
  const [order] = made.orders;
  if (order === undefined) throw new Error('an order');
  return { run: made.run, order };
}

/** A fixture's move of a run's row, with the guards off: a departure (no bundle is granted the start) or a day that has passed. */
async function moveRun(run: string, assignment: string): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(`update delivery_run set ${assignment} where id = $1`, [run]);
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

const promised = async (order: string): Promise<string | undefined> =>
  (
    await area.rows<{ day: string }>(
      `select committed_date::text as day from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.day;

/** The first date from today on whose weekday (0 is Sunday) is wanted. */
function firstFromToday(wanted: (weekday: number) => boolean): string {
  const date = new Date(`${days.today}T00:00:00Z`);
  while (!wanted(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** The notification lane as the worker runs it, over a sender of the test's: draft words are sent to it and to nobody. */
function notificationLane(sender: TextMessageSender): NotificationLane {
  return new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock: new SystemClock(),
      workerId: 'holding-area-cases',
    }),
    sender,
    policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
}

/** The payer correction that leaves the recipient nothing to pay, asked by an officer and approved by Senior Ops, through the routes. */
async function approvedPayerCorrection(order: string): Promise<void> {
  const etagOf = async (actor: Actor, path: string): Promise<string> =>
    (await actor.client.get(path)).header('etag') ?? '';
  const asked = await officer.client.post(
    `${API}/orders/${order}/payer-correction`,
    { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'The shop agreed to pay' },
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(officer, `${API}/orders/${order}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(asked.status, asked.text).toBe(201);
  const correction = (asked.json() as { id: string }).id;
  const approved = await senior.client.post(
    `${API}/payer-corrections/${correction}/decision`,
    APPROVE_CORRECTION,
    {
      origin: OPS,
      headers: {
        'If-Match': await etagOf(senior, `${API}/payer-corrections/${correction}`),
        'Idempotency-Key': randomUUID(),
      },
    },
  );
  expect(approved.status, approved.text).toBe(200);
}

// AC-SLICE-002-22: clause: a routine missed call tells the Vendor nothing, and a parcel kept from going out is told once.
describe('a Vendor with many calls missed the same day (AC-SLICE-002-69)', () => {
  // Break caught: a sender told of a call that a later call made good, or a status sent for a parcel that went out.
  it('is told of only the two parcels still unanswered when the day ends, after six of eight confirmed', async () => {
    const out = await onDraft(Array.from({ length: 6 }, () => parcel()));
    const kept = await onDraft(
      Array.from({ length: 2 }, () => parcel()),
      second,
    );
    const all = [...out.orders, ...kept.orders];
    const notices = async (orders: readonly string[]) =>
      area.rows<{ order_id: string; kind: string; channels: string[] }>(
        `select order_id, kind, channels from vendor_contact_notice where order_id = any($1::uuid[]) order by order_id`,
        [orders],
      );

    for (const order of out.orders)
      expect((await area.call(first, order, noAnswer)).status).toBe(201);
    for (const order of kept.orders)
      expect((await area.call(second, order, noAnswer)).status).toBe(201);
    // A routine missed call sends nothing.
    expect(await notices(all)).toEqual([]);

    for (const order of out.orders) {
      const answered = await area.call(first, order, { outcome: 'confirmed' });
      expect(answered.status, answered.text).toBe(201);
    }
    // The six leave; the two are still on their draft when the day ends.
    await moveRun(out.run, `state = 'DISPATCHED', dispatched_at = now()`);
    await moveRun(kept.run, `service_date = service_date - 1`);
    for (const order of all) await area.age(order, 1);
    expect((await lane.runOnce()).failed).toBe(0);
    await area.tick();
    await area.tick();

    expect(await notices(out.orders)).toEqual([]);
    expect(await notices(kept.orders)).toEqual(
      [...kept.orders]
        .sort()
        .map((order_id) => ({ order_id, kind: 'PARCEL_HELD_STATUS', channels: ['PORTAL'] })),
    );
  });
});

describe('the next day of a held parcel (AC-SLICE-002-41)', () => {
  // Break caught: a corridor parcel queued for a day its corridor is not served, a premium one held back to the batch day, or a Sunday.
  it('is the corridor’s batch day for a corridor parcel and the next working day for a premium one', async () => {
    const corridor = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
    if (corridor === undefined) throw new Error('The seed has a corridor zone');
    const made = await onDraft([
      parcel({ zone: corridor }),
      parcel({ zone: corridor, premium: true }),
    ]);
    const [batch, premium] = made.orders as [string, string];
    for (const order of made.orders)
      expect((await area.call(first, order, noAnswer)).status).toBe(201);
    for (const order of made.orders) await area.age(order, 1);
    await area.tick();

    expect(await promised(batch)).toBe(firstFromToday((weekday) => weekday === 5));
    expect(await promised(premium)).toBe(firstFromToday((weekday) => weekday !== 0));
  });

  // Break caught: a Saturday's miss queued for a Sunday, or a corridor's for the next working day. The database's own function, on fixed dates.
  it('never falls on a Sunday, and waits for the corridor’s day', async () => {
    const after = async (
      serviceArea: string,
      operatingOnly: boolean,
    ): Promise<string | undefined> =>
      (
        await area.rows<{ day: string }>(
          `select melarc.next_service_day($1, $2, date '2027-01-02', $3)::text as day`,
          [HUB_A, serviceArea, operatingOnly],
        )
      )[0]?.day;
    expect(await after('ACCRA_TEMA', false)).toBe('2027-01-04');
    expect(await after('KASOA_CORRIDOR', false)).toBe('2027-01-08');
    expect(await after('KASOA_CORRIDOR', true)).toBe('2027-01-04');
  });
});

describe('the age of a hold', () => {
  // Break caught: a review a day early or a day late, or an age that skips Sundays.
  it('reaches the senior queue on the fourteenth calendar day and not on the thirteenth', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    await area.age(order, 13);
    await area.tick();
    expect(await area.listed(order)).toMatchObject({ category: 'CONTACT', age_days: 13 });
    expect(await area.stateOf(order)).not.toBe('ESCALATED');

    await area.age(order, 1);
    await area.tick();
    expect(await area.stateOf(order)).toBe('ESCALATED');
    expect(await area.listed(order)).toMatchObject({ age_days: 14 });
  });

  // Break caught: a sender reminded after it has already answered.
  it('sends no reminder once the Vendor has given an instruction', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const told = await post(
      { client: browser },
      `/orders/${order}/hold-instruction`,
      { instruction_type: 'MORE_TIME_REQUESTED' },
      'http://127.0.0.1:5174',
    );
    expect(told.status, told.text).toBe(201);
    expect(await area.listed(order)).toMatchObject({
      custody: 'HUB',
      instruction: { source: 'PORTAL', type: 'MORE_TIME_REQUESTED' },
    });
    await area.age(order, 2);
    await area.tick();
    expect((await area.noticesOf(order)).map((notice) => notice.kind)).not.toContain(
      'HOLD_REMINDER',
    );
  });

  // Break caught: a call that was answered but gave no workable day counted as a failed day (a status to the sender, help asked), or its date moved by the clock.
  it('holds a parcel whose call gave no day, with no failed day and no new date', async () => {
    const { order } = await held();
    const answered = await area.call(officer, order, { outcome: 'reschedule' });
    expect(answered.status, answered.text).toBe(201);
    expect(await area.stateOf(order)).toBe('DETAILS_CORRECTION_REQUIRED');
    const versions = async () =>
      Number(
        (
          await area.rows<{ n: string }>(
            `select count(*) as n from delivery_commitment where order_id = $1`,
            [order],
          )
        )[0]?.n,
      );
    await area.age(order, 3);
    await area.tick();
    await area.tick();

    expect(await versions()).toBe(1);
    expect(await area.listed(order)).toMatchObject({
      category: 'ARRANGEMENT',
      failed_days: 0,
      age_days: 3,
      contact_owner: 'OPS',
      next_step: 'DECIDE_ARRANGEMENT',
    });
    expect((await area.noticesOf(order)).map((notice) => notice.kind)).toEqual(['HOLD_REMINDER']);
  });
});

describe('the one extension (AC-SLICE-002-44)', () => {
  // Break caught: two approvals that each see none and both write: a parcel with two extensions, or a second that stretches the deadline.
  it('is written once when two Senior Ops approve at the same moment', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let holding: (pid: number) => void = () => undefined;
    const holder = new Promise<number>((resolve) => (holding = resolve));
    const approve = (actor: Actor, meanwhile?: Promise<void>): Promise<void> =>
      api.service.transactionWithContext(
        staffContext('dispatch.recipient_confirmation.work', actor.identity.id),
        async (tx) => {
          await tx.execute(
            sql`select * from melarc.decide_hold_extension(${order}::uuid, 'Travelling', 'The shop agreed on the telephone', true)`,
          );
          if (meanwhile === undefined) return;
          const found = await tx.execute(sql`select pg_backend_pid() as pid`);
          holding((found.rows[0] as { pid: number }).pid);
          await meanwhile;
        },
      );

    const winner = approve(senior, released);
    const pid = await holder;
    const loser = approve(otherSenior).then(
      () => 'written',
      (error: unknown) => serverErrorIn(error)?.hint,
    );
    await waitUntilBlockedBy(routes.admin, pid, 'the second approval', loser);
    release();
    await winner;

    expect(await loser).toBe('rule=extension_used');
    expect(
      await area.rows(`select approved_by from recipient_hold_extension where order_id = $1`, [
        order,
      ]),
    ).toEqual([{ approved_by: senior.identity.id }]);
    const again = await post(otherSenior, `/orders/${order}/hold-extension`, {
      reason: 'Travelling',
      vendor_agreement: 'The shop agreed again',
    });
    expect(ruleOf(again)).toBe('extension_used');
  });
});

describe('a change of rider', () => {
  // Break caught: a hold made young again by a reassignment, or a parcel left readable by the rider that no longer holds it.
  it('keeps the age of the hold and moves the call with the run', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const { run, order } = await held();
    expect((await area.call(first, order, noAnswer)).status).toBe(201);
    await area.age(order, 1);
    const before = await area.listed(order);
    expect(before).toMatchObject({ age_days: 1, failed_days: 1, contact_owner: 'RIDER' });
    await area.tick();

    const taker = await readyRider();
    const etag = (await officer.client.get(`${API}/delivery-runs/${run}`)).header('etag') ?? '';
    const assigned = await officer.client.post(
      `${API}/delivery-runs/${run}/assign-rider`,
      { rider_id: taker.id },
      { origin: OPS, headers: { 'If-Match': etag } },
    );
    expect(assigned.status, assigned.text).toBe(200);

    expect((await first.client.get(`${API}/orders/${order}/confirmation`)).status).toBe(404);
    expect((await taker.client.get(`${API}/orders/${order}/confirmation`)).status).toBe(200);
    expect(await area.listed(order)).toMatchObject({
      held_since: before?.held_since,
      age_days: 1,
      failed_days: 1,
      contact_owner: 'RIDER',
    });
  });
});

describe('a notice whose text fails (AC-SLICE-002-70)', () => {
  // Break caught: a failed text that drops the notice, makes a second one, or sends again what had already gone.
  it('keeps the one notice and tries the text again, and nothing else', async () => {
    const shop = await routes.vendor();
    const phone = '+233200000777';
    await routes.admin.query('update vendor_organization set contact_phone = $2 where id = $1', [
      shop.row.organizationId,
      phone,
    ]);
    const made = await onDraft([parcel()], first, shop);
    const [order] = made.orders as [string];
    await area.unreachedTwoDays(order);
    // The request for help goes first: the text the reminder's sender counts is the reminder's alone.
    await notificationLane({
      send: () => Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() }),
      status: () => Promise.resolve({ state: 'PENDING' }),
    }).runOnce(new AbortController().signal);
    await area.age(order, 5);
    await area.tick();

    const sent: string[] = [];
    let failures = 1;
    const sender: TextMessageSender = {
      send: (message) => {
        if (message.destination !== phone) {
          return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() });
        }
        sent.push(message.text);
        failures -= 1;
        return Promise.resolve(
          failures >= 0
            ? { outcome: 'UNKNOWN' }
            : { outcome: 'ACCEPTED', providerMessageRef: randomUUID() },
        );
      },
      status: () => Promise.resolve({ state: 'PENDING' }),
    };
    const notifications = notificationLane(sender);
    const texts = () =>
      area.rows<{ id: string; state: string; attempt_count: number }>(
        `select n.id, n.state, n.attempt_count from notification n
           join pickup_intake i on i.pickup_request_id = n.subject_id join "order" o on o.pickup_intake_id = i.id
          where o.id = $1 and n.message_kind = 'VENDOR_HOLD_REMINDER_SMS'`,
        [order],
      );

    await notifications.runOnce(new AbortController().signal);
    const [failed] = await texts();
    expect(failed).toMatchObject({ state: 'RETRYABLE', attempt_count: 1 });
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set next_attempt_at = clock_timestamp() - interval '1 second' where id = $1`,
        [failed?.id],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await notifications.runOnce(new AbortController().signal);
    await notifications.runOnce(new AbortController().signal);

    expect(sent).toHaveLength(2);
    const after = await texts();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ attempt_count: 2 });
    expect(after[0]?.state).not.toBe('RETRYABLE');
    expect(
      await area.rows(
        `select count(*)::int as n from vendor_contact_notice where order_id = $1 and kind = 'HOLD_REMINDER'`,
        [order],
      ),
    ).toEqual([{ n: 1 }]);
  });
});

// AC-SLICE-002-22: clause: a fee dispute is told to the Vendor at once.
describe('a disputed fee (AC-SLICE-002-40)', () => {
  // Break caught: a disputed parcel that a later call confirms dropping out of the holding area though it still cannot leave, its reminders stopping, or
  // anything but the approved correction that answers it closing the dispute.
  it('stays held and reminded after a later call confirms it, until the payer correction that answers it', async () => {
    const { order } = await held();
    const disputed = await area.call(officer, order, {
      outcome: 'unreachable',
      reason_code: 'FEE_DISPUTED',
      note: 'Says the shop pays for delivery',
    });
    expect(disputed.status, disputed.text).toBe(201);
    // An answered call: a dispute, and not a day on which nobody was reached.
    expect(await area.listed(order)).toMatchObject({
      category: 'DISPUTE',
      failed_days: 0,
      custody: 'HUB',
    });
    const confirmed = await area.call(officer, order, { outcome: 'confirmed' });
    expect(confirmed.status, confirmed.text).toBe(201);
    expect(await area.stateOf(order)).toBe('CONFIRMED');
    expect(await area.listed(order)).toMatchObject({
      category: 'DISPUTE',
      contact_owner: 'OPS',
      next_step: 'RESOLVE_DISPUTE',
    });
    await area.age(order, 2);
    await area.tick();
    expect((await area.noticesOf(order)).map((notice) => notice.kind)).toContain('HOLD_REMINDER');

    await approvedPayerCorrection(order);
    expect(await area.listed(order)).toBeUndefined();
  });
});

describe('the failed days that move the call to Ops (AC-SLICE-002-42)', () => {
  // Break caught: a miss from before the recipient answered counted with the misses after it, so that two misses apart ask the sender for help.
  it('counts only the misses since the recipient last answered', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    await area.age(order, 1);
    await area.tick();
    expect(await area.listed(order)).toMatchObject({ failed_days: 1 });
    const answered = await area.call(officer, order, { outcome: 'reschedule' });
    expect(answered.status, answered.text).toBe(201);
    expect(await area.listed(order)).toMatchObject({ category: 'ARRANGEMENT', failed_days: 0 });
  });
});

describe('the custody of a held parcel (AC-SLICE-002-41)', () => {
  // Break caught: a parcel that is not at the hub shown as if it were, or a physical incident closed by the parcel's contact work.
  it('is the hub’s until a physical hold names who answers for it, and no call releases that hold', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    expect(await area.listed(order)).toMatchObject({ custody: 'HUB', instruction: null });
    await routes.admin.query(
      `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
       values ($1, $2, $3, 'MISSING', 'RIDER', $4, 'INC-CUSTODY-1', $5)`,
      [randomUUID(), order, HUB_A, first.id, officer.identity.id],
    );
    const confirmed = await area.call(officer, order, { outcome: 'confirmed' });
    expect(confirmed.status, confirmed.text).toBe(201);
    expect(await area.listed(order)).toMatchObject({
      category: 'PHYSICAL',
      custody: 'RIDER',
      contact_owner: 'OPS',
      next_step: 'RESOLVE_PHYSICAL_HOLD',
    });
  });
});

describe('the reminders of one Vendor (AC-SLICE-002-43)', () => {
  // Break caught: a text for every parcel, a parcel left off the portal, or the day's one text dropped because the parcel it was written under was answered.
  it('lists each parcel in the portal and sends one text while any of them waits', async () => {
    const shop = await routes.vendor();
    const phone = '+233200000888';
    await routes.admin.query('update vendor_organization set contact_phone = $2 where id = $1', [
      shop.row.organizationId,
      phone,
    ]);
    const made = await onDraft([parcel(), parcel(), parcel()], second, shop);
    for (const order of made.orders) await area.unreachedTwoDays(order);
    for (const order of made.orders) await area.age(order, 5);
    await area.tick();
    const reminders = await area.rows<{ order_id: string; channels: string[] }>(
      `select order_id, channels from vendor_contact_notice where order_id = any($1::uuid[]) and kind = 'HOLD_REMINDER'`,
      [made.orders],
    );
    expect(reminders).toHaveLength(3);
    const texted = reminders.filter((reminder) => reminder.channels.includes('SMS'));
    expect(texted).toHaveLength(1);

    // The parcel the text was written under is answered before it leaves; the two others still wait.
    const answered = await post(
      officer,
      `/orders/${texted[0]?.order_id ?? ''}/contact-instructions`,
      { source: 'TELEPHONE', kind: 'CLARIFICATION', note: 'She is at work', from_name: 'Ama' },
    );
    expect(answered.status, answered.text).toBe(201);
    const sent: string[] = [];
    await notificationLane({
      send: (message) => {
        if (message.destination === phone) sent.push(message.text);
        return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() });
      },
      status: () => Promise.resolve({ state: 'PENDING' }),
    }).runOnce(new AbortController().signal);

    expect(sent.filter((text) => text.includes('waiting for your instructions'))).toHaveLength(1);
    expect(
      await area.rows(
        `select n.message_kind, count(*)::int as n from notification n
          where n.message_kind like 'VENDOR_HOLD_REMINDER_%'
            and n.subject_id = (select i.pickup_request_id from "order" o join pickup_intake i on i.id = o.pickup_intake_id where o.id = $1)
          group by n.message_kind order by n.message_kind`,
        [made.orders[0]],
      ),
    ).toEqual([
      { message_kind: 'VENDOR_HOLD_REMINDER_FEED', n: 3 },
      { message_kind: 'VENDOR_HOLD_REMINDER_SMS', n: 1 },
    ]);
  });
});

describe('a replaced official number (AC-SLICE-002-71)', () => {
  // Break caught: a number given by voice and never reached shown like a proven one, or the flag left on after the recipient answered it.
  it('is flagged to staff until a call is answered on it, and never to the rider', async () => {
    const { order } = await held();
    const read = async (caller: Pick<Actor, 'client'>) => {
      const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
      expect(response.status, response.text).toBe(200);
      return response.json() as { replacement_unreached?: boolean };
    };
    expect((await read(officer)).replacement_unreached).toBeUndefined();
    const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const replaced = await officer.client.post(
      `${API}/orders/${order}/recipient-correction`,
      { note: 'The shop gave a new number by telephone', recipient: { phone: '+233240000999' } },
      { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(replaced.status, replaced.text).toBe(200);
    expect((await read(officer)).replacement_unreached).toBe(true);
    expect((await read(first)).replacement_unreached).toBeUndefined();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    expect((await read(officer)).replacement_unreached).toBe(true);
    expect((await area.call(officer, order, { outcome: 'confirmed' })).status).toBe(201);
    expect((await read(officer)).replacement_unreached).toBeUndefined();
  });
});

describe('the extension and the date rule (AC-SLICE-002-44)', () => {
  // Break caught: an approved extension that still refuses a date inside it, or one that widens the window for other parcels.
  it('lets the extended parcel, and no other, be moved past the window', async () => {
    const day = new Date(`${days.today}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + 17);
    while (day.getUTCDay() === 0) day.setUTCDate(day.getUTCDate() + 1);
    const far = day.toISOString().slice(0, 10);
    const plain = await held();
    const extended = await held();
    const asked = async (order: string) =>
      area.call(officer, order, { outcome: 'reschedule', requested_date: far });

    expect((await asked(plain.order)).status).toBe(201);
    expect(await area.stateOf(plain.order)).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await promised(plain.order)).toBe(days.today);

    expect((await area.call(officer, extended.order, noAnswer)).status).toBe(201);
    const escalated = await post(officer, `/orders/${extended.order}/confirmation/escalate`, {
      reason_code: 'RECIPIENT_NO_DATE',
      note: 'Away for some weeks',
    });
    expect(escalated.status, escalated.text).toBe(200);
    const granted = await post(senior, `/orders/${extended.order}/hold-extension`, {
      reason: 'Away',
      vendor_agreement: 'The shop agreed',
    });
    expect(granted.status, granted.text).toBe(201);
    expect((await asked(extended.order)).status).toBe(201);
    expect(await promised(extended.order)).toBe(far);
    expect(await area.stateOf(extended.order)).toBe('AWAITING_ATTEMPT');
  });
});

describe('a corrected number received outside the app (AC-SLICE-002-71)', () => {
  // Break caught: a replacement applied as something the instruction does not say, applied twice, or a correction kept although its instruction was refused.
  it('is applied once through the recipient correction, and only as the instruction says', async () => {
    const { order } = await held();
    expect((await area.call(officer, order, noAnswer)).status).toBe(201);
    const recorded = await post(officer, `/orders/${order}/contact-instructions`, {
      source: 'TELEPHONE',
      kind: 'CORRECTED_NUMBER',
      contact_number: '+233240000555',
      from_name: 'Ama',
    });
    expect(recorded.status, recorded.text).toBe(201);
    const instruction = (recorded.json() as { instruction_id: string }).instruction_id;
    const correct = async (recipient: Record<string, unknown>) => {
      const read = await officer.client.get(`${API}/orders/${order}`);
      return officer.client.post(
        `${API}/orders/${order}/recipient-correction`,
        { note: 'The shop gave the right number', recipient, instruction_id: instruction },
        {
          origin: OPS,
          headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
        },
      );
    };
    const numberNow = async () =>
      (
        await area.rows<{ phone: string }>(
          `select recipient ->> 'phone' as phone from "order" where id = $1`,
          [order],
        )
      )[0]?.phone;
    const before = await numberNow();

    const other = await correct({ phone: '+233240000556' });
    expect(other.status, other.text).toBe(400);
    expect(other.json()).toMatchObject({
      details: { violations: [{ pointer: '/instruction_id', rule: 'instruction_mismatch' }] },
    });
    expect(await numberNow()).toBe(before);

    const done = await correct({ phone: '+233240000555' });
    expect(done.status, done.text).toBe(200);
    expect(await numberNow()).toBe('+233240000555');
    const again = await correct({ name: 'Ama A. Mensah' });
    expect(ruleOf(again)).toBe('instruction_applied');
    expect(
      await area.rows(
        `select applied_by, applied_at is not null as applied from contact_instruction where id = $1`,
        [instruction],
      ),
    ).toEqual([{ applied_by: officer.identity.id, applied: true }]);
  });
});

describe('two held parcels of one Vendor, resolved apart (R1: MEL-104 refused, MEL-105 disputed) (AC-SLICE-002-39, AC-SLICE-002-40)', () => {
  // Break caught: one parcel's instruction, correction or reinstatement stopping the other's reminders or releasing the other's hold.
  it('keeps each hold, reminder and release to its own parcel', async () => {
    const made = await onDraft([parcel(), parcel()]);
    const [refused, disputed] = made.orders as [string, string];
    const spoken = async (order: string, reason_code: string, note: string) =>
      (await area.call(first, order, { outcome: 'unreachable', reason_code, note })).status;
    expect(await spoken(refused, 'RECIPIENT_DECLINED', 'No longer wants it')).toBe(201);
    expect(await spoken(disputed, 'FEE_DISPUTED', 'Says the shop pays')).toBe(201);
    expect(await area.listed(refused)).toMatchObject({
      category: 'REFUSAL',
      custody: 'HUB',
      follow_up: null,
    });
    expect(await area.listed(disputed)).toMatchObject({
      category: 'DISPUTE',
      custody: 'HUB',
      follow_up: null,
    });

    // The Vendor agrees to cover the disputed bill: nothing more is asked about that parcel, and it stays held until the payer change takes effect.
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const covered = await post(
      { client: browser },
      `/orders/${disputed}/hold-instruction`,
      { instruction_type: 'FEE_COVERED' },
      'http://127.0.0.1:5174',
    );
    expect(covered.status, covered.text).toBe(201);
    for (const order of made.orders) await area.age(order, 2);
    await area.tick();
    const reminded = async (order: string) =>
      (await area.noticesOf(order)).some((notice) => notice.kind === 'HOLD_REMINDER');
    expect(await reminded(disputed)).toBe(false);
    expect(await reminded(refused)).toBe(true);
    expect(await area.listed(disputed)).toMatchObject({
      category: 'DISPUTE',
      instruction: { type: 'FEE_COVERED' },
    });
    expect(await area.listed(refused)).toMatchObject({ category: 'REFUSAL', instruction: null });

    // The refusal is lifted: the dispute beside it stands.
    for (const party of ['VENDOR', 'RECIPIENT']) {
      const word = await post(officer, `/orders/${refused}/confirmation/reinstate`, {
        party,
        note: 'Wants it after all',
      });
      expect(word.status, word.text).toBe(200);
    }
    expect(await area.stateOf(refused)).toBe('AWAITING_ATTEMPT');
    expect(await area.listed(disputed)).toMatchObject({ category: 'DISPUTE' });

    // The payer change takes effect: the dispute ends for its parcel alone.
    await approvedPayerCorrection(disputed);
    expect((await area.listed(disputed))?.category).not.toBe('DISPUTE');
    expect(await area.stateOf(refused)).toBe('AWAITING_ATTEMPT');
  });
});
