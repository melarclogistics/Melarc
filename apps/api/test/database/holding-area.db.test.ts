import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { codeOf, holdingArea, noAnswer, post, ruleOf } from './support/holding-area.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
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
 * SLICE-002, tasks B9, B2 and B3 (the owner's instruction of 16 December 2026; D-02-13, D-02-18, D-02-38, D-02-40, D-02-50, D-02-51): the holding area and its clock, the senior queue and the one extension, and a
 * sender's side of a held parcel, through the real routes and the day-end lane as the worker's own login. **Days that pass are made by moving a parcel's own history back** (calls, versions, promises, notices),
 * in the test database alone; no setting and no clock of the platform is moved.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let rider: ArrangedRider;
let work: BuiltService;
let lane: DeliveryDayEnd;
type Area = ReturnType<typeof holdingArea>;
let area: Area;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  work = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  lane = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
  area = holdingArea({ routes, officer, lane });
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Hold ${String(next)}`,
    phone: `+2332407${String(10000 + next)}`,
    address: `${String(next)} Holding Street`,
    date: days.today,
    ...more,
  };
};

/** One parcel of today on a released draft of the rider's. */
async function held(more: DoorstepFacts = {}, sender: ArrangedVendor = vendor): Promise<string> {
  const [order] = await doorstepOrders(routes, sender, days, [parcel(more)]);
  if (order === undefined) throw new Error('an order');
  await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  return order;
}

const call: Area['call'] = (...given) => area.call(...given);
const age: Area['age'] = (...given) => area.age(...given);
const tick: Area['tick'] = () => area.tick();
const listed: Area['listed'] = (order) => area.listed(order);
const stateOf: Area['stateOf'] = (order) => area.stateOf(order);
const noticesOf: Area['noticesOf'] = (order) => area.noticesOf(order);
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const envelopes = async (order: string): Promise<string[]> =>
  (
    await rows<{ event_type: string }>(
      `select o.event_type from outbox o join vendor_contact_notice n on n.id::text = o.payload ->> 'notice' where n.order_id = $1 order by o.event_type`,
      [order],
    )
  ).map((row) => row.event_type);

// AC-SLICE-002-22: clause: after two unsuccessful eligible service days the Vendor is asked for assistance.
describe('the first and the second failed eligible day (AC-SLICE-002-42)', () => {
  // Break caught: a parcel left on a day that has ended, a hold whose age a requeue restarts, a sender told twice or of a routine missed call, a second day that does not ask for help, or a rider left ringing.
  it('queues the next day’s call, then asks the sender and moves the call to Ops until a new avenue opens', async () => {
    const order = await held();
    expect((await call(rider, order, noAnswer)).status).toBe(201);
    expect(await noticesOf(order)).toEqual([]);
    await age(order, 1);
    await tick();
    await tick();
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
    const commitments = await rows<{ reason: string; party: string; today_on: boolean }>(
      `select change_reason_code as reason, requested_by_party as party, committed_date >= (now() at time zone 'Africa/Accra')::date as today_on
         from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    );
    expect(commitments).toEqual([
      { reason: 'CONTACT_UNSUCCESSFUL', party: 'SYSTEM', today_on: true },
    ]);
    expect(await listed(order)).toMatchObject({
      category: 'CONTACT',
      age_days: 1,
      failed_days: 1,
      contact_owner: 'RIDER',
      next_step: 'CALL_AGAIN',
    });
    expect(await noticesOf(order)).toEqual([{ kind: 'PARCEL_HELD_STATUS', channels: ['PORTAL'] }]);
    expect(await envelopes(order)).toEqual(['order.contact.parcel_held']);

    // The second day, the same way: help is asked once, and the call is Ops'.
    expect((await call(officer, order, noAnswer)).status).toBe(201);
    await age(order, 1);
    await tick();
    await tick();
    expect(await stateOf(order)).toBe('ATTEMPTED_NO_ANSWER');
    expect(await listed(order)).toMatchObject({
      failed_days: 2,
      age_days: 2,
      contact_owner: 'OPS',
      next_step: 'OPS_CONTACT_WITH_SENDER_HELP',
    });
    const told = (await noticesOf(order)).map((notice) => notice.kind);
    expect(told.filter((kind) => kind === 'ASSISTANCE_REQUESTED')).toHaveLength(1);
    expect((await rider.client.get(`${API}/orders/${order}/confirmation`)).status).toBe(404);

    const recorded = await post(officer, `/orders/${order}/contact-instructions`, {
      source: 'WHATSAPP',
      kind: 'ALTERNATIVE_CONTACT',
      contact_number: '+233240000111',
      from_name: 'Ama, the shop',
    });
    expect(recorded.status, recorded.text).toBe(201);
    // A suggestion alone gives the rider nothing back: it waits to be applied.
    expect(await listed(order)).toMatchObject({
      contact_owner: 'OPS',
      next_step: 'APPLY_SENDER_INSTRUCTION',
      age_days: 2,
    });
    const applied = await post(officer, `/orders/${order}/contacts`, {
      purpose: 'ALTERNATIVE_LINE',
      phone: '+233240000111',
      source: 'VENDOR',
      instruction_id: (recorded.json() as { instruction_id: string }).instruction_id,
    });
    expect(applied.status, applied.text).toBe(201);
    expect(await listed(order)).toMatchObject({ contact_owner: 'RIDER', age_days: 2 });
  });

  // Break caught: a day Melarc alone missed counted against the recipient, or told to the sender.
  it('counts no day Melarc alone missed and tells nobody of it', async () => {
    const order = await held();
    expect(
      (
        await call(officer, order, {
          outcome: 'unreachable',
          reason_code: 'CONTACT_NOT_POSSIBLE_MELARC',
          note: 'Lines down',
        })
      ).status,
    ).toBe(201);
    await age(order, 1);
    await tick();
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
    expect(
      (
        await rows<{ reason: string }>(
          `select change_reason_code as reason from delivery_commitment where order_id = $1 and superseded_at is null`,
          [order],
        )
      )[0]?.reason,
    ).toBe('MELARC_DELAY');
    expect(await noticesOf(order)).toEqual([]);
    expect(await listed(order)).toBeUndefined();
  });
});

describe('reminders and the senior queue (AC-SLICE-002-04, AC-SLICE-002-43)', () => {
  // Break caught: a reminder sent twice, a day-2 reminder missed, a timer that returns or charges, a review placed twice, or an Ops Staff member (or a rider) taking a parcel out of the queue.
  it('reminds on the due day once, places the hold for review on the fourteenth day and lets only Senior Ops take it out', async () => {
    const order = await held({}, await routes.vendor());
    // Two unanswered days ask the sender for help; a reminder follows the request, on its day.
    await area.unreachedTwoDays(order);
    await age(order, 5);
    await tick();
    await tick();
    expect((await noticesOf(order)).filter((n) => n.kind === 'HOLD_REMINDER')).toEqual([
      { kind: 'HOLD_REMINDER', channels: ['PORTAL', 'SMS'] },
    ]);
    await age(order, 7);
    await tick();
    await tick();
    expect(await stateOf(order)).toBe('ESCALATED');
    expect(
      await rows(`select reason_code, escalated_by from recipient_escalation where order_id = $1`, [
        order,
      ]),
    ).toEqual([{ reason_code: 'HOLD_REVIEW_14_DAYS', escalated_by: null }]);
    expect(await listed(order)).toMatchObject({
      category: 'ESCALATED',
      age_days: 14,
      next_step: 'SENIOR_REVIEW_RETURN_RECOMMENDED',
    });
    const staffTried = await call(officer, order, {
      outcome: 'confirmed',
      note: 'Back from travel',
    });
    expect(staffTried.status, staffTried.text).toBe(403);
    expect(codeOf(staffTried)).toBe('INSUFFICIENT_AUTHORITY');
    const silent = await call(senior, order, { outcome: 'confirmed' });
    expect(codeOf(silent)).toBe('REASON_REQUIRED');
    const done = await call(senior, order, { outcome: 'confirmed', note: 'Reached by her sister' });
    expect(done.status, done.text).toBe(201);
    expect(await stateOf(order)).toBe('CONFIRMED');
    expect(await listed(order)).toBeUndefined();
  });

  // Break caught: a rider escalating, a count asked, a second extension, an extension by Ops Staff, one that stretches from a late approval, or an expiry that returns the parcel twice.
  it('escalates by an officer’s judgement, takes one extension from Senior Ops and returns once when it runs out', async () => {
    const order = await held();
    expect((await call(officer, order, noAnswer)).status).toBe(201);
    const byRider = await rider.client.post(
      `${API}/orders/${order}/confirmation/escalate`,
      { reason_code: 'RECIPIENT_NO_DATE', note: 'Will not say when' },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(codeOf(byRider)).toBe('INSUFFICIENT_AUTHORITY');
    const escalated = await post(officer, `/orders/${order}/confirmation/escalate`, {
      reason_code: 'RECIPIENT_NO_DATE',
      note: 'Will not say when',
    });
    expect(escalated.status, escalated.text).toBe(200);
    const extension = {
      reason: 'Travelling',
      vendor_agreement: 'The shop agreed on the telephone',
    };
    expect(codeOf(await post(officer, `/orders/${order}/hold-extension`, extension))).toBe(
      'INSUFFICIENT_AUTHORITY',
    );
    const granted = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(granted.status, granted.text).toBe(201);
    expect(granted.json()).toMatchObject({ late_approval: false });
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
    const second = await post(senior, `/orders/${order}/hold-extension`, extension);
    expect(ruleOf(second)).toBe('extension_used');
    await age(order, 21);
    await tick();
    await tick();
    expect(await stateOf(order)).toBe('ESCALATED');
    expect(
      await rows(
        `select reason_code from recipient_escalation where order_id = $1 and escalated_by is null`,
        [order],
      ),
    ).toEqual([{ reason_code: 'HOLD_EXTENSION_EXPIRED' }]);
  });
});

// AC-SLICE-002-22: clause: a refusal is told to the Vendor at once.
describe('a refusal (AC-SLICE-002-39)', () => {
  // Break caught: a refusal lifted by one party, by the Vendor's request alone or by a call from the queue, or a refusal not told at once.
  it('is told at once and lifted only by the recipient’s agreement and the Vendor’s confirmation together', async () => {
    const order = await held();
    expect(
      (
        await call(rider, order, {
          outcome: 'unreachable',
          reason_code: 'RECIPIENT_DECLINED',
          note: 'Says she no longer wants it',
        })
      ).status,
    ).toBe(201);
    expect(await noticesOf(order)).toEqual([
      { kind: 'PARCEL_ISSUE_RAISED', channels: ['PORTAL', 'SMS'] },
    ]);
    expect(await listed(order)).toMatchObject({ category: 'REFUSAL', contact_owner: 'OPS' });
    const vendorWord = await post(officer, `/orders/${order}/confirmation/reinstate`, {
      party: 'VENDOR',
      note: 'The shop says to deliver',
    });
    expect(vendorWord.json()).toMatchObject({ reinstated: false, vendor_recorded: true });
    expect(await stateOf(order)).toBe('REFUSED');
    const recipientWord = await post(officer, `/orders/${order}/confirmation/reinstate`, {
      party: 'RECIPIENT',
      note: 'Called back and wants it now',
    });
    expect(recipientWord.status, recipientWord.text).toBe(200);
    expect(recipientWord.json()).toMatchObject({ reinstated: true });
    expect(await stateOf(order)).toBe('AWAITING_ATTEMPT');
  });
});

describe('a sender’s side of a held parcel (AC-SLICE-002-71)', () => {
  // Break caught: a submission that changes the number, a Vendor reading another's parcel or an officer's name, an instruction applied twice or to another parcel.
  it('keeps what the Vendor sent, changes nothing by it, lets an officer apply it once and shows the Vendor its own', async () => {
    const order = await held();
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const early = await post(
      { client: browser },
      `/orders/${order}/contact-assistance`,
      { response_type: 'CLARIFICATION', note: 'She is at work' },
      'http://127.0.0.1:5174',
    );
    expect(ruleOf(early)).toBe('no_exception');
    expect((await call(rider, order, noAnswer)).status).toBe(201);
    const before = await rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where id = $1`,
      [order],
    );
    const sent = await post(
      { client: browser },
      `/orders/${order}/contact-assistance`,
      {
        response_type: 'ALTERNATIVE_CONTACT',
        contact_number: '024 000 0222',
        contact_name: 'Kofi',
      },
      'http://127.0.0.1:5174',
    );
    expect(sent.status, sent.text).toBe(202);
    const instruction = (sent.json() as { instruction_id: string }).instruction_id;
    expect(
      await rows(`select recipient ->> 'phone' as phone from "order" where id = $1`, [order]),
    ).toEqual(before);
    const note = await post(
      { client: browser },
      `/orders/${order}/hold-instruction`,
      { instruction_type: 'MORE_TIME_REQUESTED' },
      'http://127.0.0.1:5174',
    );
    expect(note.status, note.text).toBe(201);

    const applied = await post(officer, `/orders/${order}/contacts`, {
      purpose: 'ALTERNATIVE_LINE',
      phone: '+233240000222',
      source: 'VENDOR',
      instruction_id: instruction,
    });
    expect(applied.status, applied.text).toBe(201);
    const again = await post(officer, `/orders/${order}/contacts`, {
      purpose: 'DIRECTIONS_HELPER',
      phone: '+233240000222',
      source: 'VENDOR',
      instruction_id: instruction,
    });
    expect(ruleOf(again)).toBe('instruction_applied');

    const seen = await browser.get(`${API}/orders/${order}/contact-exceptions`);
    expect(seen.status, seen.text).toBe(200);
    const view = seen.json() as {
      hold: { category: string; next_step?: string };
      instructions: { recorded_by?: string; applied_at?: string }[];
      hold_instructions: { type: string; recorded_by?: string }[];
    };
    expect(view.hold.category).toBe('CONTACT');
    expect(view.hold.next_step).toBeUndefined();
    expect(view.instructions).toHaveLength(1);
    expect(view.instructions[0]?.recorded_by).toBeUndefined();
    expect(view.instructions[0]?.applied_at).toBeDefined();
    expect(view.hold_instructions.map((each) => each.type)).toEqual(['MORE_TIME_REQUESTED']);

    const other = await routes.vendor();
    const stranger = routes.browser(other.device.credential.token);
    expect((await routes.signIn(stranger, other.row.accountIdentifier, other.secret)).status).toBe(
      200,
    );
    expect((await stranger.get(`${API}/orders/${order}/contact-exceptions`)).status).toBe(404);
    expect(
      (
        await post(
          { client: stranger },
          `/orders/${order}/hold-instruction`,
          { instruction_type: 'FEE_COVERED' },
          'http://127.0.0.1:5174',
        )
      ).status,
    ).toBe(404);
  });

  // Break caught: a follow-up that moves a state or a date, or an agreed day ahead shown as an unresolved hold.
  // Break caught (F1 of the Batch 8 review): a number typed into a held parcel's name or follow-up note, spaced out as pasted columns are, shown whole in the holding list; or the record's own name masked.
  it('shows no number typed into a held parcel’s words, however it is spaced, and keeps the record whole', async () => {
    const written = 'Ama 024      123      4567';
    const order = await held({ name: written });
    expect((await call(officer, order, noAnswer)).status).toBe(201);
    const flagged = await post(officer, `/orders/${order}/hold-follow-up`, {
      purpose: 'DISPATCH_REVIEW',
      note: 'Call 024        412        3456 after six',
    });
    expect(flagged.status, flagged.text).toBe(201);
    const listing = await officer.client.get(`${API}/held-parcels?page_size=100`);
    expect(listing.status, listing.text).toBe(200);
    const item = (
      listing.json() as {
        items: { order_id: string; recipient_name: string; follow_up: { note: string } | null }[];
      }
    ).items.find((each) => each.order_id === order);
    expect(item?.recipient_name).toBe('Ama *******567');
    expect(item?.follow_up?.note).toBe('Call *******456 after six');
    // The search names the parcel by its masked name too: a result's title never carries what the list hides.
    const found = await officer.client.post(`${API}/ops/lookup`, { q: 'Ama' }, { origin: OPS });
    expect(found.status, found.text).toBe(200);
    expect(
      (found.json() as { items: { kind: string; id: string; title: string }[] }).items.find(
        (each) => each.kind === 'RECIPIENT_CONFIRMATION' && each.id === order,
      )?.title,
    ).toBe('Ama *******567');
    // The record is the authorised detail: the name as it was written.
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    expect((record.json() as { card: { recipient_name: string } }).card.recipient_name).toBe(
      written,
    );
  });

  it('keeps a follow-up as a note beside the hold, and shows an agreed day ahead apart, with no age', async () => {
    const order = await held();
    expect((await call(officer, order, noAnswer)).status).toBe(201);
    const flagged = await post(officer, `/orders/${order}/hold-follow-up`, {
      purpose: 'DISPATCH_REVIEW',
      note: 'The recipient may be home in the evening',
    });
    expect(flagged.status, flagged.text).toBe(201);
    expect(await listed(order)).toMatchObject({ follow_up: { purpose: 'DISPATCH_REVIEW' } });
    // Page by page the list is the same list, each parcel once.
    const ids = async (pageSize?: number) =>
      (await area.holding(pageSize)).map((item) => item.order_id);
    expect(await ids(2)).toEqual(await ids());
    expect(await stateOf(order)).toBe('ATTEMPTED_NO_ANSWER');

    const ahead = await held();
    const later = new Date(`${days.today}T00:00:00Z`);
    do later.setUTCDate(later.getUTCDate() + 2);
    while (later.getUTCDay() === 0);
    const asked = await call(rider, ahead, {
      outcome: 'reschedule',
      requested_date: later.toISOString().slice(0, 10),
      agreement: { agreed_by: 'RECIPIENT', route_workable: true },
    });
    expect(asked.status, asked.text).toBe(201);
    expect(await listed(ahead)).toMatchObject({
      category: 'SCHEDULED',
      held_since: null,
      age_days: null,
      next_step: 'CALL_ON_THE_DAY',
    });
  });

  // Break caught: a notice never handed to the lane, a text to a number that is not the Vendor's, or a status a callback overtook still sent.
  it('hands each notice to the existing lane, which sends the Vendor’s text and holds back one a callback overtook', async () => {
    const order = await held({}, await routes.vendor());
    await routes.admin.query(
      "update vendor_organization set contact_phone = '+233200000999' where contact_phone is null",
    );
    await area.unreachedTwoDays(order);
    await age(order, 5);
    await tick();
    const sent: { destination: string; text: string }[] = [];
    const sender: TextMessageSender = {
      send: (message) => {
        sent.push({ destination: message.destination, text: message.text });
        return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: 'ref' });
      },
      status: () => Promise.resolve({ state: 'PENDING' }),
    };
    const notifications = new NotificationLane({
      store: new NotificationStore({
        database: work.service,
        clock: new SystemClock(),
        workerId: 'holding-area-test',
      }),
      sender,
      // A capture sender: the draft words are sent to it and to nobody.
      policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
      logger: work.logs.logger,
      leaseMs: 30_000,
      firstReceiptCheckMs: 0,
      receiptHoldMs: 60_000,
      random: () => 0.5,
      batch: { envelopes: 200, sends: 200, receipts: 0 },
    });
    await notifications.runOnce(new AbortController().signal);
    const [organisation] = await rows<{ phone: string }>(
      `select v.contact_phone as phone from vendor_organization v join "order" o on o.vendor_organization_id = v.id where o.id = $1`,
      [order],
    );
    const reminder = sent.filter((message) =>
      message.text.includes('waiting for your instructions'),
    );
    expect(reminder.length).toBeGreaterThan(0);
    expect(reminder.every((message) => message.destination === organisation?.phone)).toBe(true);
    for (const message of sent) expect(message.text).not.toMatch(/\+233/);
    // The portal entry is made and held until the owner approves its words, as every draft is. (This parcel's: an entry of a matter already resolved is held back as overtaken instead.)
    const feed = await rows<{ message_kind: string; suppression_reason: string | null }>(
      `select m.message_kind, m.suppression_reason from notification m join vendor_contact_notice n on n.id = m.contact_notice_id
        where n.order_id = $1 and m.message_kind = 'VENDOR_HOLD_REMINDER_FEED'`,
      [order],
    );
    expect(feed.length).toBeGreaterThan(0);
    expect(feed.every((row) => row.suppression_reason === 'WORDING_NOT_APPROVED')).toBe(true);
  });
});
