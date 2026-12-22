import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import {
  DeliveryDayEnd,
  deliveryDayEndTask,
  textsUnjudgedGauges,
} from '../../src/platform/delivery/day-end/delivery-day-end.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../src/platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../../src/platform/metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import {
  templateFor,
  templateOf,
  wordingDigest,
  type Template,
} from '../../src/platform/notifications/templates.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { holdingArea } from './support/holding-area.js';
import { dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { formsOfNumber } from './support/negative-access.js';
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

/**
 * SLICE-002, Batch 12, Part E (item 1): **what the notification lane and the day-end lane count of the notices of the delivery day**, on the real lanes over a real PostgreSQL and a sender of the test's (no provider is
 * reached), read from the registry the worker counts in. For each: **a draft is told apart from a message that left** (`DECIDED`, `QUEUED` and `PUBLISHED` are what the platform wrote, `SENT` is what the provider took),
 * **a message held back is counted with its reason** (a morning text withheld for its amount is `AMOUNT_UNRESOLVED`), **a failed send and an uncertain one are their own stages, a send whose record could not be written
 * is not counted as sent, and an uncertain text is never sent again**; the parts of the lane and the moves of the holding clock are counted once their transaction has committed. The series are `delivery_notices_total`,
 * `delivery_notices_withheld_total`, `delivery_day_end_parts_total` and `delivery_hold_clock_parcels_total` (OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g). The words are drafts: this file's lane reads a
 * test-only approval of them, and nothing here approves a word of the product.
 *
 * **A closed day (decision 5 of 22 December 2026):** its runs are fixtures dated today and no case makes a run through the planning route, so **every case runs on every day, a Sunday included** (shown on 22 December 2026 by reading today as a closed day: nothing failed and nothing is deferred).
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-notice-signals.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let dayEnd: DeliveryDayEnd;
let area: ReturnType<typeof holdingArea>;
let loads: ReturnType<typeof loadArrangements>;
/** The worker's own registry, as its private endpoint serves it: not the API's. */
const metrics = new BoundedMetrics({ policy: 'throw', clock: new SystemClock() });
let sent: { destination: string; text: string }[] = [];
let answer: Awaited<ReturnType<TextMessageSender['send']>> | undefined;
/** What the sender does between the provider's asking and its answer: how a test interrupts a send. */
let whileAsked: (() => Promise<void>) | undefined;
/** What the provider says of a text it took, when the network is asked. */
let networkSays: Awaited<ReturnType<TextMessageSender['status']>> = { state: 'PENDING' };

const task = () =>
  deliveryDayEndTask({
    lane: dayEnd,
    logger: work.logs.logger,
    metrics,
    clock: new SystemClock(),
    intervalMs: 15 * 60_000,
  });

/** A hub setting as the owner would set it: a new version, effective now. */
const setting = async (key: string, value: unknown, scope = ''): Promise<void> => {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), $1, $2, $3, coalesce(max(h.version), 0) + 1, $4::jsonb, 'test', clock_timestamp(), $5
       from hub_setting as h where h.hub_id = $1 and h.setting_key = $2 and h.scope_ref = $3`,
    [HUB_A, key, scope, JSON.stringify(value), randomUUID()],
  );
};

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  dayEnd = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
  area = holdingArea({ routes, officer, lane: dayEnd });
  loads = loadArrangements(routes, vendor, days, officer);
  await setting('delivery_morning_sms_time', '00:00');
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

/** A test-only approval of the draft words, so that sending can be exercised; nothing in the application approves a word. */
const approvedForTest = (
  kind: string,
  version: number,
  parameters?: Readonly<Record<string, string>>,
): Template | undefined => {
  const found =
    parameters === undefined ? templateOf(kind, version) : templateFor(kind, version, parameters);
  return found === undefined
    ? undefined
    : {
        ...found,
        approvedBy: 'Test fixture',
        approvedOn: '2026-01-01',
        approvedDigest: wordingDigest(found),
      };
};
const sender: TextMessageSender = {
  send: async (message) => {
    sent.push({ destination: message.destination, text: message.text });
    if (whileAsked !== undefined) await whileAsked();
    return answer ?? { outcome: 'ACCEPTED', providerMessageRef: randomUUID() };
  },
  status: () => Promise.resolve(networkSays),
};
const lane = (
  batch: { envelopes: number; sends: number; receipts: number } = {
    envelopes: 200,
    sends: 200,
    receipts: 0,
  },
): NotificationLane =>
  new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock: new SystemClock(),
      workerId: `signals-${randomUUID()}`,
    }),
    sender,
    policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    metrics,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    templates: approvedForTest,
    batch,
  });
const deliver = async (batch?: {
  envelopes: number;
  sends: number;
  receipts: number;
}): Promise<void> => {
  await lane(batch).runOnce(new AbortController().signal);
};
/** Everything outstanding has left the lane, so that a case reads only its own. */
const clear = async (): Promise<void> => {
  await task().run(new AbortController().signal);
  await deliver();
  await deliver();
  sent = [];
  answer = undefined;
  whileAsked = undefined;
  networkSays = { state: 'PENDING' };
};

// ---- what the registry says ---------------------------------------------------------------------------------------

const WATCHED =
  /^(delivery_notices_|delivery_day_end_parts_|delivery_hold_clock_|notification_sends_|notification_receipts_)/;
/** The series of the lanes that are not zero, as the exposition writes them (name, then labels in alphabetical order). */
const series = (): Map<string, number> =>
  new Map(
    [...parseExposition(renderExposition(metrics.snapshot(), [])).entries()].filter(
      ([name, value]) => WATCHED.test(name) && value !== 0,
    ),
  );
/** What the series moved by while `act` ran. */
async function counting(act: () => Promise<unknown>): Promise<Record<string, number>> {
  const before = series();
  await act();
  const counted: Record<string, number> = {};
  for (const [name, value] of series()) {
    const moved = value - (before.get(name) ?? 0);
    if (moved !== 0) counted[name] = moved;
  }
  return counted;
}
const notice = (name: string, channel: string, stage: string) =>
  `delivery_notices_total{channel="${channel}",notice="${name}",stage="${stage}"}`;
const withheld = (name: string, reason: string) =>
  `delivery_notices_withheld_total{notice="${name}",reason="${reason}"}`;
const part = (name: string, outcome: string) =>
  `delivery_day_end_parts_total{outcome="${outcome}",part="${name}"}`;
const moved = (result: string) => `delivery_hold_clock_parcels_total{result="${result}"}`;

// ---- the arrangements ---------------------------------------------------------------------------------------------

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Signal ${String(next)}`,
    phone: `+2332411${String(10000 + next)}`,
    address: `${String(next)} Signal Street`,
    date: days.today,
    ...more,
  };
};
const textsOf = async (order: string): Promise<string[]> => {
  const phone =
    (
      await routes.rows<{ phone: string }>(
        `select recipient ->> 'phone' as phone from "order" where id = $1`,
        [order],
      )
    )[0]?.phone ?? '';
  return sent.filter((each) => each.destination === phone).map((each) => each.text);
};
const dispute = { outcome: 'unreachable', reason_code: 'FEE_DISPUTED', note: 'Says the shop pays' };
async function vendorShop(phone: string): Promise<ArrangedVendor> {
  const shop = await routes.vendor();
  await routes.admin.query('update vendor_organization set contact_phone = $2 where id = $1', [
    shop.row.organizationId,
    phone,
  ]);
  return shop;
}
/** A parcel of the shop, on a released draft of today. */
async function heldParcel(shop: ArrangedVendor): Promise<string> {
  const [order = ''] = await doorstepOrders(routes, shop, days, [parcel()]);
  await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  return order;
}

describe('the delivery-morning text, from its decision to its send (delivery_notices_total)', () => {
  // Break caught: a draft told as a message that left (the decision or the queued text counted as sent), a text counted twice, or one counted again for a second check that decides nothing.
  it('counts the decision, the queued text and the send, once each, and a second check and a second pass of the lane count nothing', async () => {
    await clear();
    const ready = await loads.releasedRun([parcel()]);
    const [order = ''] = ready.orders;
    const decided = await counting(() => task().run(new AbortController().signal));
    expect(decided[notice('MORNING_TEXT', 'SMS', 'DECIDED')], JSON.stringify(decided)).toBe(1);
    // A draft is not a message that left: nothing is queued, sent or delivered yet.
    expect(Object.keys(decided).filter((name) => /stage="(QUEUED|SENT)"/.test(name))).toEqual([]);
    const queuedAndSent = await counting(deliver);
    expect(queuedAndSent).toMatchObject({
      [notice('MORNING_TEXT', 'SMS', 'QUEUED')]: 1,
      [notice('MORNING_TEXT', 'SMS', 'SENT')]: 1,
      'notification_sends_total{result="SENT"}': 1,
    });
    expect(await textsOf(order)).toHaveLength(1);
    // Another check and another pass: the notice is decided once for a parcel and a day, and sent once.
    const again = await counting(async () => {
      await task().run(new AbortController().signal);
      await deliver();
    });
    expect(
      Object.keys(again).filter((name) => name.startsWith('delivery_notices_total')),
      'nothing more is decided, queued or sent',
    ).toEqual([]);
    expect(await textsOf(order)).toHaveLength(1);
  });

  // Break caught: a text the lane held back for its amount counted as sent, or as held back for no reason (the owner reads the reason), or counted when its amount was settled.
  it('counts a morning text withheld for an amount that cannot be resolved, with its reason, and sends nothing', async () => {
    await clear();
    const ready = await loads.releasedRun([parcel()]);
    const [order = ''] = ready.orders;
    await task().run(new AbortController().signal);
    // The decision stands; a payer correction then makes the amount unresolved before the lane sends: it judges again at the send.
    const asked = await officer.client.post(
      `${API}/orders/${order}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed by both' },
      {
        origin: OPS,
        headers: {
          'If-Match': (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '',
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const counted = await counting(deliver);
    expect(counted).toMatchObject({
      [notice('MORNING_TEXT', 'SMS', 'QUEUED')]: 1,
      [withheld('MORNING_TEXT', 'AMOUNT_UNRESOLVED')]: 1,
    });
    expect(Object.keys(counted).filter((name) => name.includes('stage="SENT"'))).toEqual([]);
    expect(await textsOf(order)).toEqual([]);
  });

  // Break caught: a text the provider refused counted as sent, an uncertain one counted as failed (or sent again), or the two read as the same.
  it('counts a text the provider refused as failed and one whose answer was lost as uncertain, and sends the uncertain one once', async () => {
    await clear();
    const refused = await loads.releasedRun([parcel()]);
    await task().run(new AbortController().signal);
    answer = { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    const failed = await counting(deliver);
    expect(failed).toMatchObject({
      [notice('MORNING_TEXT', 'SMS', 'QUEUED')]: 1,
      [notice('MORNING_TEXT', 'SMS', 'FAILED')]: 1,
      'notification_sends_total{result="REJECTED"}': 1,
    });
    expect(Object.keys(failed).filter((name) => /stage="(SENT|UNCERTAIN)"/.test(name))).toEqual([]);
    expect(refused.orders).toHaveLength(1);

    await clear();
    const lost = await loads.releasedRun([parcel()]);
    const [order = ''] = lost.orders;
    await task().run(new AbortController().signal);
    answer = { outcome: 'UNKNOWN' };
    const uncertain = await counting(deliver);
    expect(uncertain).toMatchObject({
      [notice('MORNING_TEXT', 'SMS', 'UNCERTAIN')]: 1,
      'notification_sends_total{result="UNCERTAIN"}': 1,
    });
    expect(Object.keys(uncertain).filter((name) => /stage="(SENT|FAILED)"/.test(name))).toEqual([]);
    // It is not sent again, and nothing is counted for a second pass.
    const repeated = await counting(deliver);
    expect(Object.keys(repeated).filter((name) => name.startsWith('delivery_notices_'))).toEqual(
      [],
    );
    expect(await textsOf(order)).toHaveLength(1);
  });

  // Break caught: a send whose record could not be written counted as sent; or, after the lease ends, the text sent a second time or not counted as uncertain.
  it('does not count as sent a text whose record could not be written, counts it uncertain once its lease has ended, and never sends it again', async () => {
    await clear();
    const interrupted = await loads.releasedRun([parcel()]);
    const [order = ''] = interrupted.orders;
    await task().run(new AbortController().signal);
    // The provider is asked and answers; the lane's record of the answer fails (the database refuses the write): the send is known to nobody.
    const broken: { mend?: () => Promise<void> } = {};
    whileAsked = async () => {
      broken.mend = (await routes.kit.admin.breakWrites('notification')).mend;
    };
    const cut = await counting(deliver);
    await broken.mend?.();
    whileAsked = undefined;
    expect(await textsOf(order), 'the provider was asked once').toHaveLength(1);
    expect(
      Object.keys(cut).filter((name) => /stage="(SENT|FAILED|UNCERTAIN)"/.test(name)),
      'a send that was not recorded is counted as nothing',
    ).toEqual([]);
    expect(cut['notification_sends_total{result="SENT"}']).toBeUndefined();
    // Its lease ends with a place reserved: what became of it is unknown, and a message that is never sent twice is not sent again.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set lease_expires_at = clock_timestamp() - interval '1 second'
          where id in (select m.id from recipient_notice n join outbox e on e.correlation_id = n.id::text join notification m on m.outbox_id = e.id where n.order_id = $1)`,
        [order],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const settled = await counting(deliver);
    expect(settled).toMatchObject({ [notice('MORNING_TEXT', 'SMS', 'UNCERTAIN')]: 1 });
    expect(await textsOf(order), 'and it was not sent again').toHaveLength(1);
  });
});

describe('the network’s word and the end of a schedule (delivery_notices_total)', () => {
  /** What the notices already sent are not asked about again, so that a case reads only its own. */
  const settled = async (): Promise<void> => {
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set next_receipt_check_at = null where state = 'SENT'`,
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
  };

  // Break caught: a message the network delivered counted with the sends (a send is not a delivery), the network's refusal counted as delivered, or either counted again at the next look.
  it('counts what the network said of a text the provider took, delivered or not, once', async () => {
    await clear();
    await settled();
    const first = await loads.releasedRun([parcel()]);
    expect(first.orders).toHaveLength(1);
    await task().run(new AbortController().signal);
    await deliver();
    networkSays = { state: 'DELIVERED' };
    const delivered = await counting(() => deliver({ envelopes: 0, sends: 0, receipts: 10 }));
    expect(delivered).toEqual({
      [notice('MORNING_TEXT', 'SMS', 'DELIVERED')]: 1,
      'notification_receipts_total{result="DELIVERED"}': 1,
    });
    expect(
      await counting(() => deliver({ envelopes: 0, sends: 0, receipts: 10 })),
      'asked once: the message is final',
    ).toEqual({});

    await clear();
    await settled();
    const second = await loads.releasedRun([parcel()]);
    expect(second.orders).toHaveLength(1);
    await task().run(new AbortController().signal);
    await deliver();
    networkSays = { state: 'FAILED', outcomeClass: 'UNDELIVERABLE' };
    const notDelivered = await counting(() => deliver({ envelopes: 0, sends: 0, receipts: 10 }));
    expect(notDelivered).toEqual({
      [notice('MORNING_TEXT', 'SMS', 'NOT_DELIVERED')]: 1,
      'notification_receipts_total{result="FAILED"}': 1,
    });
  });

  // Break caught: a message that gave up after its schedule counted as sent, or not counted at all (the person is never told and nothing says so).
  it('counts a text whose schedule has ended as failed, and sends nothing', async () => {
    await clear();
    const ready = await loads.releasedRun([parcel()]);
    const [order = ''] = ready.orders;
    await task().run(new AbortController().signal);
    // The relay writes the text and the lane does not send it yet; every attempt the schedule allows is then spent.
    await deliver({ envelopes: 200, sends: 0, receipts: 0 });
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set attempt_count = 99
          where id in (select m.id from recipient_notice n join outbox e on e.correlation_id = n.id::text join notification m on m.outbox_id = e.id where n.order_id = $1)`,
        [order],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const exhausted = await counting(deliver);
    expect(exhausted).toMatchObject({
      [notice('MORNING_TEXT', 'SMS', 'FAILED')]: 1,
      'notification_sends_total{result="SCHEDULE_EXHAUSTED"}': 1,
    });
    expect(await textsOf(order)).toEqual([]);
  });
});

describe('a held parcel’s reminders and the holding clock (delivery_notices_total, delivery_hold_clock_parcels_total)', () => {
  // Break caught: a reminder told by no notice (the sender's and the Vendor's alike), a draft counted as sent, the clock's decision not counted, or a failed reminder counted as sent.
  it('counts the Vendor’s reminder by its channel and stage, the holding clock’s decision, and a reminder the provider refused as failed', async () => {
    await clear();
    const order = await heldParcel(await vendorShop('+233200000761'));
    const disputed = await area.call(officer, order, dispute);
    expect(disputed.status, disputed.text).toBe(201);
    // The call's own notice (an issue) leaves with a sender that answers.
    await deliver();
    await deliver();
    // Two days of a disputed fee: the holding clock decides the Vendor's reminder; the lane publishes it and texts it.
    await area.age(order, 2);
    const clock = await counting(() => task().run(new AbortController().signal));
    expect(clock[moved('NOTICE_DECIDED')], JSON.stringify(clock)).toBeGreaterThanOrEqual(1);
    expect(clock).toMatchObject({
      [part('NOTICES', 'DONE')]: 1,
      [part('DRAFTS', 'DONE')]: 1,
      [part('CLOCK', 'DONE')]: 1,
    });
    answer = { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    const reminded = await counting(deliver);
    expect(reminded[notice('REMINDER_VENDOR', 'FEED', 'PUBLISHED')]).toBe(1);
    expect(reminded[notice('REMINDER_VENDOR', 'SMS', 'QUEUED')]).toBe(1);
    expect(reminded[notice('REMINDER_VENDOR', 'SMS', 'FAILED')], 'the provider refused it').toBe(1);
    expect(reminded[notice('REMINDER_VENDOR', 'SMS', 'SENT')]).toBeUndefined();
    expect(
      Object.keys(reminded).filter((name) => name.includes('REMINDER_SENDER')),
      'an individual sender was not told: the parcel is a Vendor’s',
    ).toEqual([]);

    // The same on the next parcel with a sender that answers: the reminder is sent, and counted as sent.
    answer = undefined;
    const other = await heldParcel(await vendorShop('+233200000762'));
    expect((await area.call(officer, other, dispute)).status).toBe(201);
    await deliver();
    await area.age(other, 2);
    await task().run(new AbortController().signal);
    const sentOk = await counting(deliver);
    expect(sentOk[notice('REMINDER_VENDOR', 'SMS', 'SENT')]).toBe(1);
    expect(sentOk[notice('REMINDER_VENDOR', 'FEED', 'PUBLISHED')]).toBe(1);
  });
});

describe('the parts of the day-end lane and what it could not judge', () => {
  // Break caught: a lane that checks and is not counted by part, or a figure of what the texts could not judge that is not kept for the worker's endpoint.
  it('counts each part of a run once, and keeps what the check of the texts could not judge for the metrics endpoint', async () => {
    await clear();
    const counted = await counting(() => task().run(new AbortController().signal));
    expect(counted).toMatchObject({
      [part('NOTICES', 'DONE')]: 1,
      [part('DRAFTS', 'DONE')]: 1,
      [part('CLOCK', 'DONE')]: 1,
    });
    const figures = dayEnd.textsUnjudged;
    expect(figures, 'a check has looked').toBeDefined();
    const text = renderExposition(
      metrics.snapshot(),
      textsUnjudgedGauges(figures ?? { hubNotSet: 0, hubUnusable: 0, zoneNotSet: 0 }),
    );
    expect(text).toMatch(/delivery_recipient_texts_unjudged\{cause="HUB_NOT_SET"\} \d+/);
  });
});

describe('what the worker serves of these notices, and the alert that reads it', () => {
  // Break caught: a label that identifies a parcel, a number or a person, which the exposition would write for anyone who can read the worker's private endpoint.
  it('holds no number, name or identifier in anything it serves, after every pass of this file', async () => {
    const exposition = renderExposition(metrics.snapshot(), []);
    expect(exposition).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
    expect(exposition).not.toMatch(/\d{9,}/);
    const numbers = await routes.rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where recipient ->> 'phone' is not null`,
    );
    expect(numbers.length).toBeGreaterThan(0);
    for (const { phone } of numbers) {
      for (const form of formsOfNumber(phone)) expect(exposition).not.toContain(form);
    }
    for (const text of ['Signal ', 'Says the shop pays', 'Test fixture']) {
      expect(exposition).not.toContain(text);
    }
  });

  // Break caught: an uncertain send that no alert reads, or a morning text that failed that is not told; the rules read the worker's own exposition, as the alerting tool is given it.
  it('tells an uncertain text and a morning text that failed, and a text that was sent, as the rules say', async () => {
    await clear();
    const reading = (minutes: number): Scrape => ({
      at: minutes * 60_000,
      instance: 'worker-1',
      samples: parseExposition(renderExposition(metrics.snapshot(), [])),
    });
    const before = reading(0);
    const lost = await loads.releasedRun([parcel()]);
    expect(lost.orders).toHaveLength(1);
    await task().run(new AbortController().signal);
    answer = { outcome: 'UNKNOWN' };
    await deliver();
    const uncertain = firingAlerts([before, reading(10)]).map((rule) => rule.id);
    expect(uncertain).toContain('delivery_notice_outcome_uncertain');
    expect(uncertain).not.toContain('delivery_morning_text_failed');

    await clear();
    const failing = await loads.releasedRun([parcel()]);
    expect(failing.orders).toHaveLength(1);
    const start = reading(20);
    await task().run(new AbortController().signal);
    answer = { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    await deliver();
    expect(firingAlerts([start, reading(30)]).map((rule) => rule.id)).toContain(
      'delivery_morning_text_failed',
    );
    await clear();
    const quiet = reading(40);
    const fine = await loads.releasedRun([parcel()]);
    expect(fine.orders).toHaveLength(1);
    await task().run(new AbortController().signal);
    await deliver();
    expect(
      firingAlerts([quiet, reading(50)])
        .map((rule) => rule.id)
        .filter((id) => id.startsWith('delivery_')),
    ).toEqual([]);
  });
});
