import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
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
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { bundleThatRevises, setRescheduleWindow } from './support/commitment-fixtures.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { holdingArea, noAnswer, post } from './support/holding-area.js';
import { dayEndsAt2359 } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertAdHocSender } from './support/pickups.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

// The Vendor's read shows approved words alone and nothing approves a word of the product: this file's reads see a test-only approval of the drafts as they stand. The lane is not touched.
vi.mock('../../src/dispatch/contact-exception-view.js', async (original) => {
  const view = await original<typeof import('../../src/dispatch/contact-exception-view.js')>();
  const { templateFor, wordingDigest } = await vi.importActual<
    typeof import('../../src/platform/notifications/templates.js')
  >('../../src/platform/notifications/templates.js');
  const wording: typeof templateFor = (kind, version, parameters) => {
    const template = templateFor(kind, version, parameters);
    return template === undefined
      ? undefined
      : {
          ...template,
          approvedBy: 'Test fixture',
          approvedOn: '2026-01-01',
          approvedDigest: wordingDigest(template),
        };
  };
  return {
    ...view,
    vendorNoticeOf: (notice: Parameters<typeof view.vendorNoticeOf>[0]) =>
      view.vendorNoticeOf(notice, wording),
  };
});

/**
 * SLICE-002, the second Batch 6 review, section B: **one answer on when a sender is asked for help, and one review date.** Contact help is asked after the second unanswered day and no reminder asks it
 * first; the day a hold will be reviewed is derived where it is told, so an extension granted since moves it and a day that has come is never promised; and a status that names a next call is not
 * told once the promise has been revised. **Days that pass are made by moving a parcel's own history back**, in the test database alone.
 */
let routes: VendorRoutes;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let reviser: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
  days = await manifestDays(routes.admin);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  area = holdingArea({
    routes,
    officer,
    lane: new DeliveryDayEnd({ database: work.service, clock: new SystemClock() }),
  });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

/** A test-only approval of the draft words, so that publishing can be exercised; nothing in the application approves a word. */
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
const runLane = async (): Promise<void> => {
  await new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock: new SystemClock(),
      workerId: `timing-${randomUUID()}`,
    }),
    sender: {
      send: () => Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() }),
      status: () => Promise.resolve({ state: 'PENDING' }),
    },
    policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    templates: approvedForTest,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  }).runOnce(new AbortController().signal);
};

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Timing ${String(next)}`,
    phone: `+2332415${String(10000 + next)}`,
    address: `${String(next)} Timing Street`,
    date: days.today,
    ...more,
  };
};
/** A Vendor of its own for a parcel, so that one Vendor's day's reminder text does not speak for another's. */
async function ofVendor(
  more: DoorstepFacts = {},
): Promise<{ order: string; vendor: ArrangedVendor }> {
  const vendor = await routes.vendor();
  const [order] = await doorstepOrders(routes, vendor, days, [parcel(more)]);
  if (order === undefined) throw new Error('an order');
  await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  return { order, vendor };
}
async function ofIndividual(): Promise<string> {
  const sender = await insertAdHocSender(routes.admin, { phone: '+233240002001' });
  const vendor = await routes.vendor();
  const [order] = await doorstepOrders(routes, vendor, days, [parcel()], {
    adHocSenderId: sender.id,
  });
  if (order === undefined) throw new Error('an order');
  return order;
}
const missed = async (order: string): Promise<void> => {
  await area.toToday(order);
  const answer = await area.call(officer, order, noAnswer);
  expect(answer.status, answer.text).toBe(201);
};
const pass = async (order: string, count = 1): Promise<void> => {
  await area.age(order, count);
  await area.tick();
};
const ASKS = ['ASSISTANCE_REQUESTED', 'SENDER_HELP_REQUIRED', 'HOLD_REMINDER'];
/** What the sender was asked, and on which reminder day, in the order decided. */
const asked = async (order: string): Promise<string[]> =>
  (
    await area.rows<{ kind: string; day: string | null }>(
      `select kind, facts ->> 'day' as day from vendor_contact_notice where order_id = $1 and kind = any($2::text[]) order by decided_at, kind`,
      [order, ASKS],
    )
  ).map((row) => (row.day === null ? row.kind : `${row.kind} ${row.day}`));
const extension = { reason: 'Travelling', vendor_agreement: 'The shop agreed on the telephone' };
/** The calendar day `count` days after today. */
const fromToday = (count: number): string => {
  const date = new Date(`${days.today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};
interface Entry {
  kind: string;
  current: boolean;
  entry?: { title: string; text: string } | null;
}
async function vendorEntries(order: string, vendor: ArrangedVendor): Promise<Entry[]> {
  const browser = routes.browser(vendor.device.credential.token);
  expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
    200,
  );
  const response = await browser.get(`${API}/orders/${order}/contact-exceptions`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { notices: Entry[] }).notices;
}
const reminderText = async (order: string, vendor: ArrangedVendor): Promise<string> =>
  (await vendorEntries(order, vendor)).filter((notice) => notice.kind === 'HOLD_REMINDER').at(-1)
    ?.entry?.text ?? '';
const spoken = (date: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );

describe('contact help is asked after the second unanswered day, and by no reminder before it (section B)', () => {
  // Break caught: the day-2 reminder asking for another number after one unanswered day.
  it('tells the status alone after one unanswered day, however long it has been', async () => {
    const { order } = await ofVendor();
    await missed(order);
    await pass(order, 2);
    await area.tick();
    expect(await asked(order)).toEqual([]);
    await pass(order, 5);
    expect(await asked(order)).toEqual([]);
  });

  // Break caught: a corridor parcel, served on Fridays alone, asked about on the Sunday after one failed Friday.
  it('asks nothing for a corridor parcel that has had one Friday', async () => {
    const corridor = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
    if (corridor === undefined) throw new Error('The seed has a corridor zone');
    const { order } = await ofVendor({ zone: corridor });
    await missed(order);
    const back = (new Date(`${days.today}T00:00:00Z`).getUTCDay() - 5 + 7) % 7 || 7;
    await pass(order, back < 2 ? back + 7 : back);
    expect(await area.listed(order)).toMatchObject({ failed_days: 1 });
    expect(await asked(order)).toEqual([]);
  });

  // Break caught: the request and the day's reminder both asking for the same thing in one check, also when the worker was late.
  it.each([
    ['on time', 6, true],
    ['after the worker was down', 6, false],
  ])(
    'asks once when the second day fails on the seventh (%s), and reminds on the twelfth',
    async (_, gap, ran) => {
      const { order } = await ofVendor();
      await missed(order);
      if (ran) {
        await pass(order, gap);
        await missed(order);
        await pass(order, 1);
      } else {
        await pass(order, 1);
        await missed(order);
        await pass(order, gap);
      }
      expect(await asked(order)).toEqual(['ASSISTANCE_REQUESTED']);
      await area.tick();
      expect(await asked(order)).toEqual(['ASSISTANCE_REQUESTED']);
      await pass(order, 5);
      expect(await asked(order)).toEqual(['ASSISTANCE_REQUESTED', 'HOLD_REMINDER 12']);
    },
  );

  // Break caught: the reminder lost for a parcel whose sender was asked, or told on the very day it was asked.
  it('reminds on the due days after the request, and not on the day of it', async () => {
    const { order } = await ofVendor();
    await area.unreachedTwoDays(order);
    await area.tick();
    expect(await asked(order)).toEqual(['ASSISTANCE_REQUESTED']);
    await pass(order, 5);
    expect(await asked(order)).toEqual(['ASSISTANCE_REQUESTED', 'HOLD_REMINDER 7']);
    await pass(order, 5);
    expect(await asked(order)).toEqual([
      'ASSISTANCE_REQUESTED',
      'HOLD_REMINDER 7',
      'HOLD_REMINDER 12',
    ]);
  });

  // Break caught: an individual sender asked twice in one check, or reminded before being asked.
  it('asks an individual sender the same way', async () => {
    const order = await ofIndividual();
    await missed(order);
    await pass(order, 2);
    expect(await asked(order)).toEqual([]);
    await missed(order);
    await pass(order, 5);
    expect(await asked(order)).toEqual(['SENDER_HELP_REQUIRED']);
    await pass(order, 5);
    expect(await asked(order)).toEqual(['SENDER_HELP_REQUIRED', 'HOLD_REMINDER 12']);
  });

  // Break caught: a sender asked, or reminded, about a recipient who called back before the second day failed.
  it('asks nothing when a call back settles it first', async () => {
    const { order } = await ofVendor();
    await missed(order);
    await pass(order, 1);
    const reached = await area.call(officer, order, { outcome: 'confirmed' });
    expect(reached.status, reached.text).toBe(201);
    await pass(order, 6);
    expect(await asked(order)).toEqual([]);
  });
});

describe('one review date (section B)', () => {
  // Break caught: the day-7 reminder promising a review on day 14 after an extension has moved it.
  it('tells the extension’s day where an early extension moved the review', async () => {
    const { order, vendor } = await ofVendor();
    await area.unreachedTwoDays(order);
    const granted = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(granted.status, granted.text).toBe(201);
    await pass(order, 5);
    await runLane();
    // The hold is seven days old: the review was day 14, and the extension moved it to day 21.
    expect(await area.listed(order)).toMatchObject({ review_on: fromToday(14) });
    expect(await reminderText(order, vendor)).toContain(spoken(fromToday(14)));
  });

  // Break caught: an entry queued before the extension published with the day it no longer names.
  it('tells the new day when an extension arrives between queueing and publication', async () => {
    const { order, vendor } = await ofVendor();
    await area.unreachedTwoDays(order);
    await pass(order, 5);
    expect(await asked(order)).toContain('HOLD_REMINDER 7');
    const granted = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(granted.status, granted.text).toBe(201);
    await runLane();
    const text = await reminderText(order, vendor);
    expect(text).toContain(spoken(fromToday(14)));
    expect(text).not.toContain(spoken(fromToday(7)));
  });

  // Break caught: a lane that was down promising, in the future tense, a review that has already taken place.
  it('promises no day that has come', async () => {
    const { order, vendor } = await ofVendor();
    await area.unreachedTwoDays(order);
    await pass(order, 13);
    await runLane();
    expect(await reminderText(order, vendor)).not.toContain('review it on');
    expect(await reminderText(order, vendor)).toContain('still on hold');
  });

  // Break caught: an entry already published becoming unreadable, or still promising its day, once that day has come.
  it('keeps a published entry readable, without its day, once the day has come', async () => {
    const { order, vendor } = await ofVendor();
    await area.unreachedTwoDays(order);
    await pass(order, 5);
    await runLane();
    expect(await reminderText(order, vendor)).toContain('review it on');
    await area.age(order, 7);
    const later = await reminderText(order, vendor);
    expect(later).toContain('still on hold');
    expect(later).not.toContain('review it on');
  });

  // Break caught: a status naming the next call published after Ops moved the day.
  it('tells no status naming a next call the promise has since moved off', async () => {
    const { order } = await ofVendor();
    await missed(order);
    await pass(order, 1);
    const read = await reviser.client.get(`${API}/orders/${order}/delivery-commitments`);
    const later = fromToday(new Date(`${fromToday(3)}T00:00:00Z`).getUTCDay() === 0 ? 4 : 3);
    const revised = await reviser.client.post(
      `${API}/orders/${order}/delivery-commitment`,
      {
        committed_date: later,
        // Melarc's own move: the recipient asked for nothing, so the hold stands and only the day changes.
        change_reason_code: 'MELARC_DELAY',
        requested_by_party: 'MELARC',
      },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(revised.status, revised.text).toBe(201);
    await runLane();
    expect(
      await area.rows(
        `select m.state, m.suppression_reason as reason from notification m join vendor_contact_notice n on n.id = m.contact_notice_id
          where n.order_id = $1 and n.kind = 'PARCEL_HELD_STATUS'`,
        [order],
      ),
    ).toEqual([{ state: 'SUPPRESSED', reason: 'OVERTAKEN' }]);
  });
});

describe('a draft being changed holds up its own parcel and no other (section D)', () => {
  const promisedFor = async (order: string): Promise<string | null> =>
    (
      await area.rows<{ reason: string | null }>(
        `select change_reason_code as reason from delivery_commitment where order_id = $1 and superseded_at is null`,
        [order],
      )
    )[0]?.reason ?? null;

  // Break caught: the check waiting on a draft's lock held by someone changing it, so that every other parcel waits too, or the parcel counted failed and forgotten until the next cycle.
  it('takes the other parcel while one draft is locked, and takes that one at the next check', async () => {
    const lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
    await area.tick();
    const locked = await ofVendor();
    const free = await ofVendor();
    for (const each of [locked, free]) {
      await missed(each.order);
      await area.age(each.order, 1);
    }
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query(
        `select r.id from delivery_run r join delivery_stop s on s.delivery_run_id = r.id where s.order_id = $1 for update of r`,
        [locked.order],
      );
      const page = await lane.runHoldClock();
      expect(page).toMatchObject({ busy: false, failed: 0 });
      expect(await promisedFor(free.order)).toBe('CONTACT_UNSUCCESSFUL');
      expect(await promisedFor(locked.order)).toBeNull();
      expect(
        (
          await area.rows<{ waiting: string[] }>(
            `select retry_order_ids::text[] as waiting from recipient_hold_clock where id = 1`,
          )
        )[0]?.waiting,
      ).toContain(locked.order);
      await holder.query('commit');
    } finally {
      await holder.end();
    }
    await area.tick();
    expect(await promisedFor(locked.order)).toBe('CONTACT_UNSUCCESSFUL');
  });
});
