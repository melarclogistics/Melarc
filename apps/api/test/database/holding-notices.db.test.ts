import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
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
 * SLICE-002, the Batch 6 review's finding 6: **a message is published or sent only while what it tells still stands**, bound to its own matter, and an officer reads what became of each channel. The lane runs
 * over a sender of the test's (no provider is reached), with the draft words or with a test-only approval of them; production words stay drafts.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let area: ReturnType<typeof holdingArea>;
let sent: { destination: string; text: string }[] = [];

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

/** A test-only approval of the draft words, so that publishing and sending can be exercised; nothing in the application approves a word. */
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
  send: (message) => {
    sent.push({ destination: message.destination, text: message.text });
    return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() });
  },
  status: () => Promise.resolve({ state: 'PENDING' }),
};
function lane(approved = true, over: TextMessageSender = sender): NotificationLane {
  return new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock: new SystemClock(),
      workerId: `notices-${randomUUID()}`,
    }),
    sender: over,
    policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    leaseMs: 30_000,
    firstReceiptCheckMs: 0,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    ...(approved ? { templates: approvedForTest } : {}),
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
}
const runLane = async (approved = true): Promise<void> => {
  await lane(approved).runOnce(new AbortController().signal);
};

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Notice ${String(next)}`,
    phone: `+2332410${String(10000 + next)}`,
    address: `${String(next)} Notice Street`,
    date: days.today,
    ...more,
  };
};
async function draftOf(orders: string[]): Promise<void> {
  await arrangedDeliveryRun(routes.admin, {
    orders,
    date: days.today,
    rider: rider.id,
    released: true,
  });
}
async function vendorShop(phone: string): Promise<ArrangedVendor> {
  const shop = await routes.vendor();
  await routes.admin.query('update vendor_organization set contact_phone = $2 where id = $1', [
    shop.row.organizationId,
    phone,
  ]);
  return shop;
}
async function held(sender_: ArrangedVendor = vendor, count = 1): Promise<string[]> {
  const orders = await doorstepOrders(
    routes,
    sender_,
    days,
    Array.from({ length: count }, () => parcel()),
  );
  await draftOf(orders);
  return orders;
}
const call = async (order: string, body: Record<string, unknown>): Promise<void> => {
  const answer = await area.call(officer, order, body);
  expect(answer.status, answer.text).toBe(201);
};
const refusal = { outcome: 'unreachable', reason_code: 'RECIPIENT_DECLINED', note: 'Declines' };
const dispute = { outcome: 'unreachable', reason_code: 'FEE_DISPUTED', note: 'Says the shop pays' };
const messagesOf = (order: string) =>
  area.rows<{ kind: string; channel: string; state: string; reason: string | null }>(
    `select m.message_kind as kind, m.channel, m.state, m.suppression_reason as reason
       from notification m join vendor_contact_notice n on n.id = m.contact_notice_id
      where n.order_id = $1 and n.kind <> 'ORDER_CHANGED' order by n.decided_at, m.message_kind`,
    [order],
  );
const codeOfOrder = async (order: string): Promise<string> =>
  (await area.rows<{ code: string }>(`select code from "order" where id = $1`, [order]))[0]?.code ??
  '';
interface Notice {
  kind: string;
  current: boolean;
  portal_access?: string;
  next_action?: string;
  deliveries?: { channel: string; outcome: string }[];
  entry?: { title: string; text: string } | null;
}
const exceptionOf = async (order: string, caller: Pick<Actor, 'client'>): Promise<Notice[]> => {
  const response = await caller.client.get(`${API}/orders/${order}/contact-exceptions`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { notices: Notice[] }).notices;
};
const reinstate = async (order: string): Promise<void> => {
  for (const party of ['VENDOR', 'RECIPIENT']) {
    const word = await post(officer, `/orders/${order}/confirmation/reinstate`, {
      party,
      note: 'Wants it after all',
    });
    expect(word.status, word.text).toBe(200);
  }
};

describe('what still stands is what is told', () => {
  // Break caught: an entry published although the matter had ended before the lane ran, or a text sent for it.
  it('publishes and sends nothing for a matter resolved before the lane runs', async () => {
    const shop = await vendorShop('+233200000601');
    const [order] = await held(shop);
    await call(order ?? '', refusal);
    await reinstate(order ?? '');
    sent = [];
    await runLane();
    await runLane();
    expect(sent.filter((each) => each.destination === '+233200000601')).toEqual([]);
    expect(await messagesOf(order ?? '')).toEqual([
      {
        kind: 'VENDOR_PARCEL_ISSUE_FEED',
        channel: 'FEED',
        state: 'SUPPRESSED',
        reason: 'OVERTAKEN',
      },
      { kind: 'VENDOR_PARCEL_ISSUE_SMS', channel: 'SMS', state: 'SUPPRESSED', reason: 'OVERTAKEN' },
    ]);
  });

  // Break caught: an old issue's text revived by a new, different issue on the same parcel.
  it('binds each notice to its own matter: a new dispute never revives the old refusal', async () => {
    const shop = await vendorShop('+233200000602');
    const [order] = await held(shop);
    await call(order ?? '', refusal);
    await runLane();
    sent = [];
    await reinstate(order ?? '');
    await call(order ?? '', dispute);
    await runLane();
    await runLane();
    const texts = sent
      .filter((each) => each.destination === '+233200000602')
      .map((each) => each.text);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('disputes the delivery fee');
    const notices = await exceptionOf(order ?? '', officer);
    expect(
      notices.filter((each) => each.kind === 'PARCEL_ISSUE_RAISED').map((each) => each.current),
    ).toEqual([false, true]);
  });
});

describe('a Vendor’s portal entries are its parcels’ own', () => {
  // Break caught: two parcels of one pickup told apart by nothing, a pickup code in place of the order’s, or a draft shown as published.
  it('names each parcel’s order and recipient, and shows nothing until the words are approved', async () => {
    const shop = await vendorShop('+233200000603');
    const orders = await held(shop, 2);
    for (const order of orders) await call(order, refusal);
    const browser = routes.browser(shop.device.credential.token);
    expect((await routes.signIn(browser, shop.row.accountIdentifier, shop.secret)).status).toBe(
      200,
    );
    await runLane(false);
    for (const order of orders) {
      const [notice] = await exceptionOf(order, { client: browser });
      expect(notice?.entry).toBeNull();
      expect(notice).not.toHaveProperty('deliveries');
    }
    const [other] = await held(shop, 1);
    await call(other ?? '', refusal);
    const [another] = await held(shop, 1);
    await call(another ?? '', refusal);
    await runLane();
    const entries = await Promise.all(
      [other ?? '', another ?? ''].map(async (order) => ({
        order,
        code: await codeOfOrder(order),
        text: (await exceptionOf(order, { client: browser }))[0]?.entry?.text ?? '',
      })),
    );
    for (const entry of entries) {
      expect(entry.text).toContain(entry.code);
      expect(entry.text).toContain('Notice ');
      expect(entry.text).toContain('The recipient declined delivery.');
    }
    expect(entries[0]?.text).not.toBe(entries[1]?.text);
  });
});

describe('a number written into a name (the second review, section C)', () => {
  // Break caught: digits written with strokes in a recipient's name reaching the Vendor's text.
  it('says no number a name holds, from the officer’s correction to the text sent', async () => {
    const phone = '+233200000611';
    const shop = await vendorShop(phone);
    const [order] = await held(shop);
    const read = await officer.client.get(`${API}/orders/${order ?? ''}`);
    const corrected = await officer.client.post(
      `${API}/orders/${order ?? ''}/recipient-correction`,
      { note: 'As the shop spelled it', recipient: { name: 'Ama 024/123/45/67' } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    await call(order ?? '', refusal);
    sent = [];
    await runLane();
    const texts = sent.filter((each) => each.destination === phone).map((each) => each.text);
    const about = texts.find((text) => text.includes('on hold')) ?? '';
    expect(about).toContain(' for Ama on hold.');
    for (const text of texts) expect(text).not.toMatch(/024|\//);
  });
});

describe('words approved after a notice was held', () => {
  // Break caught: a draft held back being published once its words are approved, after the matter it told may have changed.
  it('sends nothing that was held, however the words are approved afterwards', async () => {
    const shop = await vendorShop('+233200000612');
    const [order] = await held(shop);
    await call(order ?? '', refusal);
    await runLane(false);
    const before = await messagesOf(order ?? '');
    expect(before.find((each) => each.channel === 'FEED')).toMatchObject({
      state: 'SUPPRESSED',
      reason: 'WORDING_NOT_APPROVED',
    });
    sent = [];
    await runLane(true);
    await runLane(true);
    expect(await messagesOf(order ?? '')).toEqual(before);
    expect(sent.filter((each) => each.destination === '+233200000612')).toEqual([]);
  });
});

describe('what an officer reads of each channel (X119)', () => {
  // Break caught: a suspended portal or a sender with no usable number shown as told, or the text sent to somebody else.
  it('shows the portal suspended and the sender to be contacted, and the number unusable', async () => {
    const shop = await vendorShop('+233200000604');
    const [order] = await held(shop);
    await call(order ?? '', refusal);
    await routes.admin.query(
      `update vendor_account set status = 'SUSPENDED' where vendor_organization_id = $1`,
      [shop.row.organizationId],
    );
    await runLane(false);
    const [notice] = await exceptionOf(order ?? '', officer);
    // The text points to the account nobody there can open: the provider took it, and Ops still tells the Vendor itself.
    expect(notice).toMatchObject({
      portal_access: 'SUSPENDED',
      next_action: 'CONTACT_SENDER',
      deliveries: [
        { channel: 'PORTAL', outcome: 'WORDING_HELD' },
        { channel: 'SMS', outcome: 'ACCEPTED_BY_PROVIDER' },
      ],
    });
    // A portal-only status in a portal nobody can open reaches nobody: Ops is to tell the Vendor itself.
    const [unreached] = await held(shop);
    await call(unreached ?? '', noAnswer);
    await area.age(unreached ?? '', 1);
    await area.tick();
    await runLane();
    expect(
      (await exceptionOf(unreached ?? '', officer)).find(
        (each) => each.kind === 'PARCEL_HELD_STATUS',
      ),
    ).toMatchObject({
      portal_access: 'SUSPENDED',
      next_action: 'CONTACT_SENDER',
      deliveries: [{ channel: 'PORTAL', outcome: 'IN_PORTAL' }],
    });
    // A Vendor with no business phone, and an individual whose text the provider refuses: held or failed, shown to Ops, and sent to nobody else.
    const silent = await routes.vendor();
    await routes.admin.query('update vendor_organization set contact_phone = null where id = $1', [
      silent.row.organizationId,
    ]);
    const [unreachable] = await held(silent);
    await call(unreachable ?? '', refusal);
    const individualPhone = '+233240000640';
    const sender_ = await insertAdHocSender(routes.admin, { phone: individualPhone });
    const [individual] = await doorstepOrders(routes, vendor, days, [parcel()], {
      adHocSenderId: sender_.id,
    });
    await draftOf([individual ?? '']);
    await call(individual ?? '', refusal);
    sent = [];
    await lane(true, {
      send: (message) => {
        sent.push({ destination: message.destination, text: message.text });
        return Promise.resolve({ outcome: 'REJECTED' as const, outcomeClass: 'REQUEST_INVALID' });
      },
      status: () => Promise.resolve({ state: 'PENDING' }),
    }).runOnce(new AbortController().signal);
    // (The sender's own check-in text goes too: only the text about the hold is looked at.)
    expect(
      sent.filter((each) => each.text.includes('on hold')).map((each) => each.destination),
    ).toEqual([individualPhone]);
    expect(await exceptionOf(individual ?? '', officer)).toMatchObject([
      {
        kind: 'PARCEL_ISSUE_RAISED',
        next_action: 'CONTACT_SENDER',
        deliveries: [{ channel: 'SMS', outcome: 'FAILED' }],
      },
    ]);
    expect((await exceptionOf(unreachable ?? '', officer))[0]).toMatchObject({
      next_action: 'WAIT',
      deliveries: [
        { channel: 'PORTAL', outcome: 'IN_PORTAL' },
        { channel: 'SMS', outcome: 'NO_USABLE_NUMBER' },
      ],
      portal_access: 'AVAILABLE',
    });
  });
});

describe('an individual sender, from its intake to its texts', () => {
  // Break caught: a text to the recipient or to a Vendor in place of the individual sender, or an issue, reminder or request for help that never reaches it.
  it('is told of the issue, reminded and asked for help at its own number alone', async () => {
    const individualPhone = '+233240000650';
    const sender_ = await insertAdHocSender(routes.admin, {
      name: 'Yaw Owusu',
      phone: individualPhone,
    });
    const orders = await doorstepOrders(routes, vendor, days, [parcel(), parcel()], {
      adHocSenderId: sender_.id,
    });
    await draftOf(orders);
    const [issued, unreached] = orders as [string, string];
    const recipients = await area.rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where id = any($1::uuid[])`,
      [orders],
    );
    sent = [];
    await call(issued, dispute);
    await call(unreached, noAnswer);
    await area.age(unreached, 1);
    await area.tick();
    await call(unreached, noAnswer);
    await area.age(unreached, 1);
    await area.tick();
    await area.age(issued, 2);
    await area.tick();
    await runLane();
    await runLane();
    const texts = sent
      .filter((each) => each.destination === individualPhone)
      .map((each) => each.text);
    expect(texts.some((text) => text.includes('disputes the delivery fee'))).toBe(true);
    expect(texts.some((text) => text.includes('is still holding order'))).toBe(true);
    expect(texts.some((text) => text.includes('with another contact'))).toBe(true);
    expect(texts.every((text) => text.length <= 160)).toBe(true);
    for (const { phone } of recipients) {
      expect(sent.filter((each) => each.destination === phone)).toEqual([]);
    }
    // Every intake names the request its notices go through: the schema leaves no intake without one.
    expect(
      await area.rows(
        `select table_name, column_name, is_nullable from information_schema.columns
          where (table_name, column_name) in (('pickup_intake', 'pickup_request_id'), ('order', 'pickup_intake_id')) order by table_name`,
      ),
    ).toEqual([
      { table_name: 'order', column_name: 'pickup_intake_id', is_nullable: 'NO' },
      { table_name: 'pickup_intake', column_name: 'pickup_request_id', is_nullable: 'NO' },
    ]);
  });
});

describe('reminders on their days (AC-SLICE-002-43)', () => {
  // Break caught: a reminder repeated after a restart, or a lane that was down telling days two and seven after twelve.
  it('tells days two, seven and twelve once each, and only the latest after a lane was down', async () => {
    const [order] = await held(await vendorShop('+233200000607'));
    // A disputed fee is reminded from its second day: an issue awaits the sender from the call that raised it.
    await call(order ?? '', dispute);
    const reminders = async () =>
      (
        await area.rows<{ day: number }>(
          `select (facts ->> 'day')::int as day from vendor_contact_notice where order_id = $1 and kind = 'HOLD_REMINDER' order by decided_at`,
          [order],
        )
      ).map((row) => row.day);
    for (const [after, expected] of [
      [2, [2]],
      [5, [2, 7]],
      [5, [2, 7, 12]],
    ] as const) {
      await area.age(order ?? '', after);
      await area.tick();
      await area.tick();
      expect(await reminders()).toEqual(expected);
    }
    const [down] = await held(await vendorShop('+233200000608'));
    await call(down ?? '', dispute);
    await area.age(down ?? '', 13);
    await area.tick();
    await area.tick();
    expect(
      (
        await area.rows<{ day: number }>(
          `select (facts ->> 'day')::int as day from vendor_contact_notice where order_id = $1 and kind = 'HOLD_REMINDER'`,
          [down],
        )
      ).map((row) => row.day),
    ).toEqual([12]);
  });

  // Break caught: two workers sending the day's text twice, the text lost when the first parcel was answered, or sent when every parcel was.
  it('texts a Vendor once a day across two workers, and not at all once every parcel is answered', async () => {
    const phone = '+233200000609';
    const shop = await vendorShop(phone);
    const orders = await held(shop, 2);
    for (const order of orders) await area.unreachedTwoDays(order);
    await runLane();
    for (const order of orders) await area.age(order, 5);
    await area.tick();
    sent = [];
    await Promise.all([runLane(), runLane()]);
    await runLane();
    expect(sent.filter((each) => each.destination === phone)).toHaveLength(1);

    const other = await vendorShop('+233200000610');
    const others = await held(other, 2);
    for (const order of others) await area.unreachedTwoDays(order);
    await runLane();
    for (const order of others) await area.age(order, 5);
    await area.tick();
    for (const order of others) {
      const instructed = await post(officer, `/orders/${order}/contact-instructions`, {
        source: 'TELEPHONE',
        kind: 'ALTERNATIVE_CONTACT',
        contact_number: '+233240000611',
        from_name: 'Ama',
      });
      expect(instructed.status, instructed.text).toBe(201);
    }
    sent = [];
    await runLane();
    await runLane();
    expect(sent.filter((each) => each.destination === '+233200000610')).toEqual([]);
  });
});
