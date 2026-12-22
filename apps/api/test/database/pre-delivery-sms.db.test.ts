import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../src/platform/delivery/day-end/delivery-day-end.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import {
  templateOf,
  wordingDigest,
  type Template,
} from '../../src/platform/notifications/templates.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import { approvedLoad, recorded, staffReads } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertAdHocSender } from './support/pickups.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { clientFor } from './support/test-database.js';
import { buildService, type BuiltService } from './support/service.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B8 (`AC-SLICE-002-48`, `-72`, `-73`; D-02-45, D-02-52, D-02-53): **the recipient's texts before delivery**. The delivery-morning SMS is decided by the day-end lane at the hub's time (set here
 * by the test: no default exists), or early by an officer under the same key, and sent by the notification lane to a sender of the test's (no provider is reached), judged again at the send. The words are
 * drafts: this file's lane reads a test-only approval of them; nothing here approves a word of the product.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let approver: Actor;
let work: BuiltService;
let dayEnd: DeliveryDayEnd;
let loads: ReturnType<typeof loadArrangements>;
let sent: { destination: string; text: string }[] = [];
let answer: Awaited<ReturnType<TextMessageSender['send']>> | undefined;

const kasoa = SERVICE_ZONES.find((zone) => zone.code === 'KASOA_CORRIDOR');
const accra = SERVICE_ZONES.find((zone) => zone.serviceArea === 'ACCRA_TEMA');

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
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  dayEnd = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
  loads = loadArrangements(routes, vendor, days, officer);
  await setting('delivery_morning_sms_time', '00:00');
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

const approvedForTest = (kind: string, version: number): Template | undefined => {
  const found = templateOf(kind, version);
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
    return Promise.resolve(answer ?? { outcome: 'ACCEPTED', providerMessageRef: randomUUID() });
  },
  status: () => Promise.resolve({ state: 'PENDING' }),
};
const lane = (realProvider = false): NotificationLane =>
  new NotificationLane({
    store: new NotificationStore({
      database: work.service,
      clock: new SystemClock(),
      workerId: `texts-${randomUUID()}`,
    }),
    sender,
    policy: createLanePolicy({ realProvider, settings: OPEN_SETTINGS }),
    logger: work.logs.logger,
    leaseMs: 30_000,
    firstReceiptCheckMs: 3_600_000,
    receiptHoldMs: 60_000,
    random: () => 0.5,
    templates: approvedForTest,
    batch: { envelopes: 200, sends: 200, receipts: 0 },
  });
const sweep = () => dayEnd.runRecipientNotices();
const deliver = async (realProvider = false): Promise<void> => {
  await lane(realProvider).runOnce(new AbortController().signal);
};
/** Everything the outstanding notices wrote has left the lane, so that a case reads only its own. */
const clear = async (): Promise<void> => {
  await deliver();
  sent = [];
  answer = undefined;
};

let next = 0;
const parcel = (more: DoorstepFacts = {}): DoorstepFacts => {
  next += 1;
  return {
    name: `Text ${String(next)}`,
    phone: `+2332409${String(10000 + next)}`,
    address: `${String(next)} Text Street`,
    date: days.today,
    ...more,
  };
};
const phoneOf = async (order: string): Promise<string> =>
  (
    await routes.rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where id = $1`,
      [order],
    )
  )[0]?.phone ?? '';
const codeOf = async (order: string): Promise<string> =>
  (await routes.rows<{ code: string }>(`select code from "order" where id = $1`, [order]))[0]
    ?.code ?? '';
const textsOf = async (order: string): Promise<string[]> => {
  const phone = await phoneOf(order);
  return sent.filter((each) => each.destination === phone).map((each) => each.text);
};
const noticesOf = async (order: string) =>
  routes.rows<{ kind: string; decided_by_type: string; service_date: string }>(
    `select kind, decided_by_type, service_date::text as service_date from recipient_notice where order_id = $1 order by decided_at`,
    [order],
  );
const messagesOf = async (order: string) =>
  routes.rows<{ state: string; reason: string | null; outcome: string | null; audience: string }>(
    `select m.state, m.suppression_reason as reason, m.outcome_class as outcome, m.audience
       from recipient_notice as n join outbox as e on e.correlation_id = n.id::text join notification as m on m.outbox_id = e.id
      where n.order_id = $1 order by m.created_at`,
    [order],
  );
/** The morning text as the record tells staff. */
const toldOf = async (order: string) => {
  const response = await officer.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return (response.json() as { morning_notice?: { state: string; reason?: string } })
    .morning_notice;
};
/** A post as the portal makes it, with a key of its own unless one is given. */
const act = (
  caller: Actor,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  caller.client.post(`${API}${path}`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': randomUUID(), ...headers },
  });
const early = (order: string, key: string = randomUUID()) =>
  act(officer, `/orders/${order}/pre-delivery-sms`, {}, { 'Idempotency-Key': key });
const hold = async (order: string): Promise<void> => {
  await routes.admin.query(
    `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
     values (gen_random_uuid(), $1, $2, 'DAMAGED', 'STAFF', $3, 'INC-TEXT', $3)`,
    [order, HUB_A, officer.identity.id],
  );
};

/** Makes every decision of one parcel's notice fail, as a defect would, until the returned call removes it. */
const refusing = async (...orders: string[]): Promise<() => Promise<void>> => {
  await routes.admin.query(
    `create function public.test_refuse_notice() returns trigger language plpgsql as
     $fn$ begin if new.order_id = any (array['${orders.join("','")}']::uuid[]) then raise exception 'refused by the test'; end if; return new; end $fn$;
     create trigger test_refuse_notice before insert on recipient_notice for each row execute function public.test_refuse_notice()`,
  );
  return async () => {
    await routes.admin.query(
      'drop trigger test_refuse_notice on recipient_notice; drop function public.test_refuse_notice()',
    );
  };
};

describe('the delivery-morning SMS (X80, X81; AC-SLICE-002-48, -72)', () => {
  // Break caught: a release that texts the recipient, a text before the hub's time, a second text for the parcel and day, or a later addition never sent.
  it('goes once for each parcel of today’s draft from the hub’s time, to the recipient, with their own amount, and releasing sends nothing', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '23:59');
    const ready = await loads.releasedRun([parcel()]);
    const [order] = ready.orders as [string];
    await sweep();
    expect(await noticesOf(order)).toEqual([]);
    expect(await toldOf(order)).toMatchObject({ state: 'NOT_DUE' });

    await setting('delivery_morning_sms_time', '00:00');
    await sweep();
    await sweep();
    expect(await noticesOf(order)).toEqual([
      { kind: 'DELIVERY_MORNING', decided_by_type: 'SYSTEM', service_date: days.today },
    ]);
    expect(await toldOf(order)).toMatchObject({ state: 'QUEUED' });
    await deliver();
    await deliver();
    expect(await textsOf(order)).toEqual([
      `Melarc Logistics plans to deliver parcel ${await codeOf(order)} today. Delivery fee due from you is GHS 35.00. Please expect a call from your rider.`,
    ]);
    expect(await toldOf(order)).toMatchObject({ state: 'ACCEPTED' });
    expect(await messagesOf(order)).toEqual([
      { state: 'SENT', reason: null, outcome: 'ACCEPTED', audience: 'RECIPIENT' },
    ]);
    // The decision is recorded once, by the system; nothing of it is a sender's notice.
    expect(
      await routes.rows(
        `select actor_type, actor_id from audit_event where event_code = 'delivery.pre_delivery_sms.requested' and object_id = $1`,
        [order],
      ),
    ).toEqual([{ actor_type: 'SYSTEM', actor_id: null }]);
    expect(
      await routes.rows(`select 1 from vendor_contact_notice where order_id = $1`, [order]),
    ).toEqual([]);

    // A parcel added after the time is caught by the next check.
    const [late] = (await doorstepOrders(routes, vendor, days, [parcel()])) as [string];
    await arrangedDeliveryRun(routes.admin, { orders: [late], date: days.today });
    await sweep();
    await deliver();
    expect(await textsOf(late)).toHaveLength(1);
  });

  // Break caught (Batch 13, C3): the early send decided by the hub's clock, so that with no time set the record could not say whether a parcel may be sent a text now and every parcel was offered the same ask,
  // or a parcel something holds back told as one that may be asked for.
  it('judges the parcel whether or not the hub has set a time: one nothing holds back may be sent now, one something holds back is blocked with its reason, and the early send is the only text', async () => {
    await clear();
    await setting('delivery_morning_sms_time', 'no time of day');
    try {
      const ready = await loads.releasedRun([parcel(), parcel()]);
      const [open, blocked] = ready.orders as [string, string];
      await hold(blocked);
      // Nothing is sent by itself while no time is set.
      await sweep();
      await sweep();
      expect(await noticesOf(open)).toEqual([]);
      expect(await toldOf(open)).toMatchObject({ state: 'NOT_CONFIGURED' });
      expect(await toldOf(blocked)).toMatchObject({ state: 'BLOCKED', reason: 'HELD' });
      // The request judges the same, at the send: the held parcel is refused with the rule that holds it, the other is sent once.
      const refused = await early(blocked);
      expect(refused.status, refused.text).toBe(409);
      expect((refused.json() as { details?: { rule?: string } }).details?.rule).toBe('held');
      const asked = await early(open);
      expect(asked.status, asked.text).toBe(200);
      expect(await toldOf(open)).toMatchObject({ state: 'QUEUED' });
      await deliver();
      await deliver();
      expect(await textsOf(open)).toHaveLength(1);
      expect(await textsOf(blocked)).toEqual([]);
      // The same parcel judged again at the send: a text asked for is still one text after the schedule would have run.
      await sweep();
      await deliver();
      expect(await textsOf(open)).toHaveLength(1);
    } finally {
      await setting('delivery_morning_sms_time', '00:00');
    }
  });

  // Break caught: the officer's early send doubled by the lane, or two sends from two asks.
  it('is replaced, never doubled, by an officer’s early send, and a parcel off every run is not sent', async () => {
    await clear();
    const [order] = (await loads.releasedRun([parcel()])).orders as [string];
    const [offRun] = (await doorstepOrders(routes, vendor, days, [parcel()])) as [string];
    const key = randomUUID();
    const [first] = await Promise.all([early(order, key), sweep()]);
    expect([200, 409]).toContain(first.status);
    const again = await early(order);
    expect(again.status, again.text).toBe(200);
    expect(await noticesOf(order)).toHaveLength(1);
    await sweep();
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    expect(await noticesOf(offRun)).toEqual([]);
    const refused = await early(offRun);
    expect(refused.status, refused.text).toBe(409);
    expect((refused.json() as { details?: { rule?: string } }).details?.rule).toBe('not_on_a_run');
  });

  // Break caught: the sender's share said as the recipient's, "no fee" said as an amount, or an amount guessed.
  it('states the recipient’s own share, or that none is due, and sends nothing while the amount is unsettled', async () => {
    await clear();
    const ready = await loads.releasedRun([
      parcel(),
      parcel({ intent: 'SENDER_PAYS_FULL' }),
      parcel(),
    ]);
    const [split, none, unsettled] = ready.orders as [string, string, string];
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set payer_allocation = '{"payer_intent": "SPLIT", "sender_minor": 1500, "recipient_minor": 2000}'::jsonb where id = $1`,
        [split],
      );
      // A sender who has paid: nothing of the fee is the recipient's.
      await routes.admin.query(`update "order" set commercial_state = 'PREPAID' where id = $1`, [
        none,
      ]);
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    const asked = await act(
      officer,
      `/orders/${unsettled}/payer-correction`,
      { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed by both' },
      { 'If-Match': (await officer.client.get(`${API}/orders/${unsettled}`)).header('etag') ?? '' },
    );
    expect(asked.status, asked.text).toBe(201);
    await sweep();
    await deliver();
    expect((await textsOf(split))[0]).toContain('Delivery fee due from you is GHS 20.00.');
    expect((await textsOf(none))[0]).toContain('No delivery fee is due.');
    expect(await noticesOf(unsettled)).toEqual([]);
    expect(await toldOf(unsettled)).toEqual({
      service_date: days.today,
      state: 'BLOCKED',
      reason: 'AMOUNT_UNRESOLVED',
      may_send_now: false,
    });
    const refused = await early(unsettled);
    expect((refused.json() as { details?: { rule?: string } }).details?.rule).toBe(
      'amount_unresolved',
    );
  });

  // Break caught: a text decided earlier sent to a replaced number, or for a parcel a hold has since taken out.
  it('is judged again at the send: the number the order holds then, and nothing for a parcel held since', async () => {
    await clear();
    const ready = await loads.releasedRun([parcel(), parcel()]);
    const [replaced, held] = ready.orders as [string, string];
    await sweep();
    const old = await phoneOf(replaced);
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update "order" set recipient = jsonb_set(recipient, '{phone}', '"+233240900999"') where id = $1`,
        [replaced],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await hold(held);
    await deliver();
    expect(sent.map((each) => each.destination)).toContain('+233240900999');
    expect(sent.map((each) => each.destination)).not.toContain(old);
    expect(await textsOf(held)).toEqual([]);
    expect(await messagesOf(held)).toEqual([
      { state: 'SUPPRESSED', reason: 'OVERTAKEN', outcome: null, audience: 'RECIPIENT' },
    ]);
    expect(await toldOf(held)).toMatchObject({ state: 'SUPPRESSED', reason: 'OVERTAKEN' });
  });

  // Break caught: a lost answer sent again, an attempt cut short sent again, or a failed text holding up the approval.
  // AC-SLICE-002-48: clause: a failure of the delivery-morning text (refused by the provider, or lost) is recorded for Ops and never blocks an approval; an uncertain text is never sent again. (Not AC-SLICE-002-18: this is the recipient's text failing BEFORE the approval, never the rider's notification failing after an approval or a receipt, which is owed to SLICE-013 and SLICE-016.)
  it('never sends an uncertain text again, and a text that fails blocks no approval', async () => {
    await clear();
    const lost = await loads.confirmedRun([parcel()]);
    const [order] = lost.orders as [string];
    answer = { outcome: 'UNKNOWN' };
    await sweep();
    await deliver();
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    expect(await toldOf(order)).toMatchObject({ state: 'UNCERTAIN' });

    const refusedByProvider = await loads.confirmedRun([parcel()]);
    const [refusedOrder] = refusedByProvider.orders as [string];
    answer = { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    await sweep();
    await deliver();
    expect(await toldOf(refusedOrder)).toMatchObject({ state: 'FAILED', reason: 'REJECTED' });
    const shown = await staffReads(officer, refusedByProvider.run.id);
    const approved = await act(
      approver,
      `/delivery-runs/${refusedByProvider.run.id}/approve-load`,
      { review_token: shown.run.review_token ?? '' },
      { 'If-Match': shown.etag },
    );
    expect(approved.status, approved.text).toBe(200);
    // The failed text reversed nothing: the load stands approved, and its parcels are still the draft's own.
    expect(
      await routes.rows(
        `select state from delivery_run_approval where delivery_run_id = $1 order by approved_at desc limit 1`,
        [refusedByProvider.run.id],
      ),
    ).toEqual([{ state: 'APPROVED' }]);

    // An attempt cut short after its place was reserved: what became of it is unknown, and it is not sent again.
    answer = undefined;
    const [cut] = (await loads.releasedRun([parcel()])).orders as [string];
    await sweep();
    await deliver();
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update notification set state = 'LEASED', sent_at = null, outcome_class = null, provider_message_ref = null, next_receipt_check_at = null,
                                 lease_owner = 'gone', lease_expires_at = now() - interval '1 second'
          where id in (select m.id from recipient_notice n join outbox e on e.correlation_id = n.id::text join notification m on m.outbox_id = e.id where n.order_id = $1)`,
        [cut],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    sent = [];
    await deliver();
    expect(await textsOf(cut)).toEqual([]);
    expect(await toldOf(cut)).toMatchObject({ state: 'UNCERTAIN' });
  });

  // Break caught: an individual sender's parcel texted to the sender instead of its recipient.
  it('goes to the recipient of an individual sender’s parcel, and to nobody else', async () => {
    await clear();
    const individual = await insertAdHocSender(routes.admin, { phone: '+233240900888' });
    const [order] = (await doorstepOrders(routes, vendor, days, [parcel()], {
      adHocSenderId: individual.id,
    })) as [string];
    await arrangedDeliveryRun(routes.admin, { orders: [order], date: days.today });
    await sweep();
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    // The sender is told of their pickup, never of the delivery: the morning text goes to the recipient alone.
    expect(
      sent
        .filter(
          (each) => each.destination === '+233240900888' && each.text.includes('plans to deliver'),
        )
        .map((each) => each.text),
    ).toEqual([]);
    expect((await messagesOf(order)).map((message) => message.audience)).toEqual(['RECIPIENT']);
  });

  /** The day's other failed decisions, written directly (their parcels are not made): as many as the lane once remembered at most, a hundred, and the test then fails one more. */
  const seedMisses = async (count: number): Promise<void> => {
    await routes.admin.query(
      `begin; set local session_replication_role = replica;
       insert into recipient_notice_miss (order_id, service_date) select gen_random_uuid(), '${days.today}'::date from generate_series(1, ${String(Math.trunc(count))});
       commit`,
    );
  };

  // Break caught (F2 of the Batch 8 review): a failed decision forgotten because a retry only met the parcel's lock, so that a parcel no check had decided read as one still waiting (DUE, and not in Needs Ops).
  it('keeps a failed decision as a miss through a retry that met the parcel’s lock, until a check decides it once', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '00:00');
    const ready = await loads.confirmedRun([parcel(), parcel()]);
    const [failing, decided] = ready.orders as [string, string];

    // One decision fails: a miss. The other parcel is decided at once.
    const stop = await refusing(failing);
    try {
      await sweep();
    } finally {
      await stop();
    }
    expect(await toldOf(failing)).toMatchObject({ state: 'MISSED' });
    expect(await toldOf(decided)).toMatchObject({ state: 'QUEUED' });

    // A retry that only meets the parcel's lock decides nothing about it: the miss stands, and nothing is written or sent for it.
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from "order" where id = $1 for update', [failing]);
      await sweep();
      expect(await toldOf(failing)).toMatchObject({ state: 'MISSED' });
      expect(await noticesOf(failing)).toEqual([]);
      await holder.query('rollback');
    } finally {
      await holder.end();
    }
    expect(await toldOf(failing)).toMatchObject({ state: 'MISSED' });

    // The retry that decides it makes the one notice and the one text, and the miss no longer stands.
    await sweep();
    await sweep();
    await deliver();
    for (const order of [failing, decided]) {
      expect(await noticesOf(order)).toHaveLength(1);
      expect(await textsOf(order)).toHaveLength(1);
      expect(await toldOf(order)).toMatchObject({ state: 'ACCEPTED' });
    }
    expect(
      (
        await routes.admin.query(
          'select resolved_at is not null as ended from recipient_notice_miss where order_id = $1',
          [failing],
        )
      ).rows,
    ).toEqual([{ ended: true }]);

    // After the receipt nothing more is decided or sent.
    const received = await recorded(approver, await approvedLoad(ready, approver, officer));
    expect(received.status, received.text).toBe(200);
    await sweep();
    await deliver();
    for (const order of [failing, decided]) {
      expect(await noticesOf(order)).toHaveLength(1);
      expect(await textsOf(order)).toHaveLength(1);
    }
  });

  // Break caught (F2 of the Batch 8 review): the day's failures were remembered up to a hundred and no further, so that the hundred-and-first parcel a check failed to decide read as one still waiting.
  it('keeps a failed decision as a miss past the hundredth of the day, and ends it where a check finds the parcel not eligible', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '00:00');
    const ready = await loads.confirmedRun([parcel()]);
    const [order] = ready.orders as [string];

    // The boundary is seeded directly (their parcels are not made): a hundred others failed today, and one more decision fails.
    await seedMisses(100);
    const stop = await refusing(order);
    try {
      await sweep();
    } finally {
      await stop();
    }
    expect(await toldOf(order)).toMatchObject({ state: 'MISSED' });
    expect(
      (
        await routes.admin.query(
          'select count(*)::int as n from recipient_notice_miss where resolved_at is null and service_date = $1',
          [days.today],
        )
      ).rows,
    ).toEqual([{ n: 101 }]);

    // A check that finds the parcel not eligible has decided it (a justified end to its eligibility): the failure no longer stands, the others' do, and the parcel reads for what it is.
    await hold(order);
    await sweep();
    expect(await toldOf(order)).toMatchObject({ state: 'BLOCKED', reason: 'HELD' });
    expect(
      (
        await routes.admin.query(
          'select count(*)::int as n from recipient_notice_miss where resolved_at is null and service_date = $1',
          [days.today],
        )
      ).rows,
    ).toEqual([{ n: 100 }]);
    // The hold is let go (its guard keeps it from a delete: the fixture steps round it).
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query('delete from parcel_hold where order_id = $1', [order]);
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    expect(await toldOf(order)).toMatchObject({ state: 'DUE' });
  });

  // Break caught: a parcel waiting for the day's next check told as missed (Needs Ops for nothing), a decision that failed hidden in the wait, or a text for a load already received.
  it('waits for the next check, misses only a failed decision or a load received without a text, and sends nothing after the receipt', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '23:59');
    const ready = await loads.releasedRun([parcel(), parcel()]);
    const [waiting, failing] = ready.orders as [string, string];
    expect(await toldOf(waiting)).toMatchObject({ state: 'NOT_DUE' });
    await setting('delivery_morning_sms_time', '00:00');
    expect(await toldOf(waiting)).toMatchObject({ state: 'DUE' });

    const allow = await refusing(failing);
    try {
      await sweep();
    } finally {
      await allow();
    }
    expect(await toldOf(waiting)).toMatchObject({ state: 'QUEUED' });
    expect(await toldOf(failing)).toMatchObject({ state: 'MISSED' });
    await sweep();
    expect(await toldOf(failing)).toMatchObject({ state: 'QUEUED' });
    await deliver();

    // A late addition whose load is received before the next check: missed, and nothing is sent after.
    const late = await loads.confirmedRun([parcel()]);
    const [lateOrder] = late.orders as [string];
    expect(await toldOf(lateOrder)).toMatchObject({ state: 'DUE' });
    const taken = await recorded(approver, await approvedLoad(late, approver, officer));
    expect(taken.status, taken.text).toBe(200);
    expect(await toldOf(lateOrder)).toMatchObject({ state: 'MISSED' });
    await sweep();
    expect(await noticesOf(lateOrder)).toEqual([]);

    // A text decided before the receipt and not yet sent goes nowhere after it.
    const queued = await loads.confirmedRun([parcel()]);
    const [queuedOrder] = queued.orders as [string];
    await sweep();
    const received = await recorded(approver, await approvedLoad(queued, approver, officer));
    expect(received.status, received.text).toBe(200);
    await deliver();
    expect(await textsOf(queuedOrder)).toEqual([]);
    expect(await toldOf(queuedOrder)).toMatchObject({ state: 'SUPPRESSED', reason: 'OVERTAKEN' });
  });
});

describe('the optional heads-up (X82; AC-SLICE-002-73)', () => {
  /** The next Friday after today: the corridor's batch day. */
  const friday = (): string => {
    const day = new Date(`${days.today}T00:00:00Z`);
    do day.setUTCDate(day.getUTCDate() + 1);
    while (day.getUTCDay() !== 5);
    return day.toISOString().slice(0, 10);
  };
  /** A day after today that is neither Friday nor Sunday: a corridor's off day, agreed at its premium. */
  const offDay = (): string => {
    const day = new Date(`${days.today}T00:00:00Z`);
    do day.setUTCDate(day.getUTCDate() + 1);
    while (day.getUTCDay() === 5 || day.getUTCDay() === 0);
    return day.toISOString().slice(0, 10);
  };
  const headsOf = async (order: string) =>
    (await noticesOf(order)).filter((notice) => notice.kind === 'HEADS_UP');
  const spoken = (date: string): string =>
    new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    })
      .format(new Date(`${date}T00:00:00Z`))
      .replace(',', '');

  // Break caught: a zone without a value judged enabled, a disabled one texted, a second heads-up, or a daily area's later date taken for a batch day.
  it('goes once, to a received parcel of an enabled corridor zone promised for a later batch day, with the commitment’s date', async () => {
    await clear();
    if (kasoa === undefined || accra === undefined) throw new Error('the seed has both zones');
    const [unset] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    await sweep();
    expect(await headsOf(unset)).toEqual([]);

    await setting('heads_up_sms_zone', false, kasoa.code);
    await sweep();
    expect(await headsOf(unset)).toEqual([]);

    await setting('heads_up_sms_zone', true, kasoa.code);
    await setting('heads_up_sms_zone', true, accra.code);
    await setting('heads_up_sms_enabled', false);
    await sweep();
    expect(await headsOf(unset)).toEqual([]);
    await setting('heads_up_sms_enabled', true);

    const [premium, daily] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: offDay(), premium: true }),
      parcel({ zone: accra, date: offDay() }),
    ])) as [string, string];
    await sweep();
    await sweep();
    await deliver();
    expect(await headsOf(unset)).toHaveLength(1);
    expect(await textsOf(unset)).toEqual([
      `Melarc Logistics has received your parcel ${await codeOf(unset)} for ${kasoa.name}. Delivery is scheduled for ${spoken(friday())}.`,
    ]);
    expect((await textsOf(premium))[0]).toContain(`scheduled for ${spoken(offDay())}.`);
    expect(await headsOf(daily)).toEqual([]);

    // A revised date sends no second one.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `update delivery_commitment set committed_date = committed_date + 7 where order_id = $1`,
        [unset],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await sweep();
    expect(await headsOf(unset)).toHaveLength(1);
    // The morning text does not depend on the switch or the zones.
    await setting('heads_up_sms_enabled', false);
    const [today] = (await loads.releasedRun([parcel({ zone: kasoa })])).orders as [string];
    await sweep();
    expect((await noticesOf(today)).map((notice) => notice.kind)).toEqual(['DELIVERY_MORNING']);
    await setting('heads_up_sms_enabled', true);
  });

  /** A zone or a hub setting as it was never set. */
  const forget = async (key: string, scope = ''): Promise<void> => {
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(
        `delete from hub_setting where hub_id = $1 and setting_key = $2 and scope_ref = $3`,
        [HUB_A, key, scope],
      );
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
  };
  /** Both switches on, and a corridor parcel promised for the next batch day whose heads-up is decided. */
  const decidedHeadsUp = async (): Promise<string> => {
    await clear();
    if (kasoa === undefined) throw new Error('the seed has the zone');
    await setting('heads_up_sms_enabled', true);
    await setting('heads_up_sms_zone', true, kasoa.code);
    const [order] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    await sweep();
    expect(await headsOf(order)).toHaveLength(1);
    return order;
  };

  // Break caught: a second heads-up text for one that was accepted, or a second decision, after the provider's answer was lost.
  it('goes once while both switches are on, and an uncertain send is never repeated', async () => {
    const order = await decidedHeadsUp();
    answer = { outcome: 'UNKNOWN' };
    await deliver();
    await sweep();
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    expect(await headsOf(order)).toHaveLength(1);
  });

  // Break caught: a queued heads-up that outlives its switch, turned off, left unset or made unusable between its decision and its send.
  it.each([
    ['the hub’s switch is turned off', () => setting('heads_up_sms_enabled', false)],
    ['the hub’s switch is not a yes or no', () => setting('heads_up_sms_enabled', 'true')],
    ['the zone is turned off', () => setting('heads_up_sms_zone', false, kasoa?.code ?? '')],
    ['the zone’s value is gone', () => forget('heads_up_sms_zone', kasoa?.code ?? '')],
  ])('sends nothing when %s after the decision, and says why', async (_, change) => {
    const order = await decidedHeadsUp();
    await change();
    await deliver();
    expect(await textsOf(order)).toEqual([]);
    expect(await messagesOf(order)).toEqual([
      { state: 'SUPPRESSED', reason: 'KILL_SWITCH', outcome: null, audience: 'RECIPIENT' },
    ]);
  });

  // Break caught: a zone nobody has answered for told as one management turned off, or the other way round.
  it('tells a zone left unset, with a parcel waiting, apart from one turned off', async () => {
    await clear();
    if (kasoa === undefined) throw new Error('the seed has the zone');
    const [zone] = await routes.rows<{ id: string }>(
      `select id from service_zone where hub_id = $1 and code = $2`,
      [HUB_A, kasoa.code],
    );
    await setting('heads_up_sms_enabled', true);
    await forget('heads_up_sms_zone', kasoa.code);
    const [waiting] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    expect((await sweep()).unsetZones).toContain(zone?.id);
    await setting('heads_up_sms_zone', false, kasoa.code);
    expect((await sweep()).unsetZones).not.toContain(zone?.id);
    expect(await headsOf(waiting)).toEqual([]);
  });

  // Break caught: a corridor's days that are not a list of the seven days read as a batch day.
  it('decides nothing for a corridor whose days are not a list of days', async () => {
    await clear();
    if (kasoa === undefined) throw new Error('the seed has the zone');
    await setting('heads_up_sms_enabled', true);
    await setting('heads_up_sms_zone', true, kasoa.code);
    const [order] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    const [kept] = await routes.rows<{ value: Record<string, unknown> }>(
      `select value from hub_setting where hub_id = $1 and setting_key = 'service_area_base_fee' and scope_ref = $2
        order by effective_from desc, version desc limit 1`,
      [HUB_A, kasoa.serviceArea],
    );
    await setting(
      'service_area_base_fee',
      { ...kept?.value, days: ['FRI', 'Friday'] },
      kasoa.serviceArea,
    );
    try {
      await sweep();
      expect(await headsOf(order)).toEqual([]);
    } finally {
      await setting('service_area_base_fee', kept?.value, kasoa.serviceArea);
    }
  });

  // Break caught: parcels that cannot be told keeping the ones behind them waiting, every one looked at by each check, a place moved though its check failed, or a parcel texted twice.
  it('looks at a page at a time, reaches the parcels behind blocked ones, and moves its place only when its check commits', async () => {
    await clear();
    if (kasoa === undefined) throw new Error('the seed has the zone');
    await setting('heads_up_sms_enabled', true);
    await setting('heads_up_sms_zone', true, kasoa.code);
    const run = await loads.releasedRun([parcel(), parcel(), parcel(), parcel()]);
    const [first, second, third, later] = [...run.orders].sort() as [
      string,
      string,
      string,
      string,
    ];
    for (const blocked of [first, second, third]) await hold(blocked);
    const [batch] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    const narrow = new DeliveryDayEnd({
      database: work.service,
      clock: new SystemClock(),
      noticeBatchSize: 2,
    });
    const until = async (done: () => Promise<boolean>): Promise<void> => {
      for (let check = 0; check < 60; check += 1) {
        if (await done()) return;
        await narrow.runRecipientNotices();
      }
      throw new Error('not reached in sixty checks');
    };
    const places = () =>
      routes.rows(
        `select morning_after_order_id, heads_up_after_order_id from recipient_notice_clock`,
      );

    expect((await narrow.runRecipientNotices()).more).toBe(true);
    expect(await noticesOf(later)).toEqual([]);
    const kept = await places();
    const cut = new DeliveryDayEnd({
      database: {
        transactionWithContext: (context, decide) =>
          work.service.transactionWithContext(context, async (tx) => {
            await decide(tx);
            throw new Error('cut');
          }),
      },
      clock: new SystemClock(),
      noticeBatchSize: 2,
    });
    await expect(cut.runRecipientNotices()).rejects.toThrow('cut');
    expect(await places()).toEqual(kept);

    await until(
      async () => (await noticesOf(later)).length === 1 && (await headsOf(batch)).length === 1,
    );
    for (let check = 0; check < 8; check += 1) await narrow.runRecipientNotices();
    expect(await noticesOf(later)).toHaveLength(1);
    expect(await headsOf(batch)).toHaveLength(1);
    // A parcel let go is decided by a later check.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query('delete from parcel_hold where order_id = $1', [first]);
    } finally {
      await routes.admin.query('reset session_replication_role');
    }
    await until(async () => (await noticesOf(first)).length === 1);
    // A check of the usual size ends the cycle, so that the cases after this one start at the beginning (the arrangement's order ids are random, not in the order they were made).
    await sweep();
    expect(await places()).toEqual([
      { morning_after_order_id: null, heads_up_after_order_id: null },
    ]);
  });

  // Break caught: a real provider asked for a heads-up whose legal basis is not cleared, however its words are approved.
  it('is held back from a real provider until its legal basis is cleared', async () => {
    await clear();
    if (kasoa === undefined) throw new Error('the seed has the zone');
    await setting('heads_up_sms_zone', true, kasoa.code);
    const [order] = (await doorstepOrders(routes, vendor, days, [
      parcel({ zone: kasoa, date: friday() }),
    ])) as [string];
    await sweep();
    await deliver(true);
    expect(await textsOf(order)).toEqual([]);
    expect(await messagesOf(order)).toEqual([
      { state: 'SUPPRESSED', reason: 'LEGAL_BASIS_PENDING', outcome: null, audience: 'RECIPIENT' },
    ]);
  });
});

describe('the early send is offered only where it can go (Batch 14, item 05; AC-SLICE-002-48)', () => {
  // This describe asks its own sessions: the file's officer has used much of the minute's budget of a session (120 requests).
  let desk: Actor;
  beforeAll(async () => {
    desk = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  });
  interface Told {
    readonly state: string;
    readonly reason?: string;
    readonly may_send_now: boolean;
  }
  const noticeOf = async (order: string): Promise<Told | undefined> => {
    const response = await desk.client.get(`${API}/orders/${order}/confirmation`);
    expect(response.status, response.text).toBe(200);
    return (response.json() as { morning_notice?: Told }).morning_notice;
  };
  const askedBy = (order: string) => act(desk, `/orders/${order}/pre-delivery-sms`, {});
  const ruleOfAsk = (response: { json(): unknown }): string | undefined =>
    (response.json() as { details?: { rule?: string } }).details?.rule;

  // Break caught: the early send offered for a parcel whose text is for a later day because it reads "not due" as a parcel of today before the hub's time does; or the send judged from the hub's time of day, so that today
  // before the hour could not be sent early. The offer is the server's decision, taken by the function the send asks. DEDUPLICATION: the schedule that comes after the officer's text sends nothing more.
  // AC-SLICE-002-48: clause: an officer may send the morning text earlier than its time, which replaces the scheduled send; it goes once, and a text of another day is not sent.
  it('offers it today before the hub’s time, sends it once on the officer’s ask, and sends nothing more when the schedule comes', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '23:59');
    try {
      const [order] = (await loads.releasedRun([parcel()])).orders as [string];
      expect(await noticeOf(order)).toMatchObject({ state: 'NOT_DUE', may_send_now: true });
      const asked = await askedBy(order);
      expect(asked.status, asked.text).toBe(200);
      expect(asked.json()).toMatchObject({ state: 'QUEUED', may_send_now: false });
      expect(await noticeOf(order)).toMatchObject({ state: 'QUEUED', may_send_now: false });
      await deliver();
      expect(await textsOf(order)).toHaveLength(1);
      // The hub's time comes: the check finds the parcel decided and sends nothing more.
      await setting('delivery_morning_sms_time', '00:00');
      await sweep();
      await deliver();
      expect(await textsOf(order)).toHaveLength(1);
      expect(await noticesOf(order)).toHaveLength(1);
      // Asked again, the same one text: nothing is offered and nothing is written twice.
      expect((await noticeOf(order))?.may_send_now).toBe(false);
      expect((await askedBy(order)).status).toBe(200);
      expect(await noticesOf(order)).toHaveLength(1);
    } finally {
      await setting('delivery_morning_sms_time', '00:00');
    }
  });

  it('offers it today where the hub has set no time, as nothing holds the parcel back', async () => {
    await clear();
    await setting('delivery_morning_sms_time', 'no time of day');
    try {
      const [order] = (await loads.releasedRun([parcel()])).orders as [string];
      expect(await noticeOf(order)).toMatchObject({ state: 'NOT_CONFIGURED', may_send_now: true });
    } finally {
      await setting('delivery_morning_sms_time', '00:00');
    }
  });

  // Break caught (Batch 14, 05): the offer for a draft of a later day. It reads not due, as a parcel of today before the hub's time does, but the send is judged for today and refused: nothing is offered and nothing is written.
  it('does not offer it for a draft of a later day, which reads not due, and refuses the send for it', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '23:59');
    try {
      const later = await doorstepOrders(routes, vendor, days, [parcel({ date: days.day })]);
      await arrangedDeliveryRun(routes.admin, { orders: later, date: days.day });
      const [order] = later as [string];
      expect(await noticeOf(order)).toMatchObject({ state: 'NOT_DUE', may_send_now: false });
      const refused = await askedBy(order);
      expect(refused.status, refused.text).toBe(409);
      expect(ruleOfAsk(refused)).toBe('not_promised_today');
      expect(await noticesOf(order)).toEqual([]);
    } finally {
      await setting('delivery_morning_sms_time', '00:00');
    }
  });

  // Break caught: an offer that went stale kept after the parcel moved to another day: the page offers what it was told, and the server judges again at the command.
  it('refuses at the send what was offered when the parcel has since moved to another day, and tells no text for the day the parcel has left', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '23:59');
    try {
      const [order] = (await loads.releasedRun([parcel()])).orders as [string];
      expect(await noticeOf(order)).toMatchObject({ state: 'NOT_DUE', may_send_now: true });
      // The promise moves to a later day (a fixture: the guards of the commitment are off for it).
      await routes.admin.query('set session_replication_role = replica');
      try {
        await routes.admin.query(
          `update delivery_commitment set committed_date = $2::date where order_id = $1 and superseded_at is null`,
          [order, days.day],
        );
      } finally {
        await routes.admin.query('reset session_replication_role');
      }
      const refused = await askedBy(order);
      expect(refused.status, refused.text).toBe(409);
      expect(ruleOfAsk(refused)).toBe('not_promised_today');
      expect(await noticesOf(order)).toEqual([]);
      expect(await noticeOf(order)).toBeUndefined();
    } finally {
      await setting('delivery_morning_sms_time', '00:00');
    }
  });

  const missesOf = (order: string) =>
    routes.rows<{ ended: boolean }>(
      'select resolved_at is not null as ended from recipient_notice_miss where order_id = $1',
      [order],
    );

  // Break caught (Batch 14's repairs, E): a failed decision left a miss that the offer takes as decided (told as missed, no early send) while the command wrote a notice anyway, so that the offer, the command and the lane's
  // retry told three stories, and the old miss stood open for good beside a text that had gone. The lane's retry is the rule: a miss stands until a later check decides the parcel, and it ends once.
  // AC-SLICE-002-48: clause: an officer may send the morning text earlier than its time, which replaces the scheduled send; it goes once, and a text of another day is not sent.
  it('refuses the early send for a parcel whose decision failed, as the offer says, and leaves it to the next check, which decides it once', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '00:00');
    const [order] = (await loads.releasedRun([parcel()])).orders as [string];
    expect(await noticeOf(order)).toMatchObject({ state: 'DUE', may_send_now: true });
    // One pre-send decision fails, as a defect would: a miss, told as missed and not offered.
    const allow = await refusing(order);
    try {
      await sweep();
    } finally {
      await allow();
    }
    expect(await noticeOf(order)).toMatchObject({ state: 'MISSED', may_send_now: false });
    expect(await missesOf(order)).toEqual([{ ended: false }]);
    // The officer's request, with the page's earlier offer in hand, is refused for the reason the offer is not made: nothing is written and nothing is sent.
    const refused = await askedBy(order);
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOfAsk(refused)).toBe('text_missed');
    expect(await noticesOf(order)).toEqual([]);
    await deliver();
    expect(await textsOf(order)).toEqual([]);
    expect(await missesOf(order)).toEqual([{ ended: false }]);
    // The next check decides it: the one notice and the one text, and the miss ends, once.
    await sweep();
    await deliver();
    expect(await noticesOf(order)).toHaveLength(1);
    expect(await textsOf(order)).toHaveLength(1);
    expect(await missesOf(order)).toEqual([{ ended: true }]);
    expect(await noticeOf(order)).toMatchObject({ state: 'ACCEPTED', may_send_now: false });
    // Asked again, and checked again: nothing more is decided or sent.
    expect((await askedBy(order)).status).toBe(200);
    await sweep();
    await deliver();
    expect(await noticesOf(order)).toHaveLength(1);
    expect(await textsOf(order)).toHaveLength(1);
  });

  // The parcel that is held back is told as held back whether or not a decision failed before: the rule the officer reads is the one the record shows.
  it('tells a held parcel whose decision failed the reason it is held, not that the check failed', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '00:00');
    const [order] = (await loads.releasedRun([parcel()])).orders as [string];
    const allow = await refusing(order);
    try {
      await sweep();
    } finally {
      await allow();
    }
    await hold(order);
    expect(await noticeOf(order)).toMatchObject({
      state: 'BLOCKED',
      reason: 'HELD',
      may_send_now: false,
    });
    const refused = await askedBy(order);
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOfAsk(refused)).toBe('held');
  });

  // Break caught (Batch 14's repairs, E): a text whose outcome is not known, after a failed decision was retried, sent again by the officer's ask or by a later check.
  it('never sends an uncertain text again after a failed decision was retried, whoever asks', async () => {
    await clear();
    await setting('delivery_morning_sms_time', '00:00');
    const [order] = (await loads.releasedRun([parcel()])).orders as [string];
    const allow = await refusing(order);
    try {
      await sweep();
    } finally {
      await allow();
    }
    answer = { outcome: 'UNKNOWN' };
    await sweep();
    await deliver();
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    expect(await noticeOf(order)).toMatchObject({ state: 'UNCERTAIN', may_send_now: false });
    const asked = await askedBy(order);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.json()).toMatchObject({ state: 'UNCERTAIN', may_send_now: false });
    // Nothing the provider does next, and nothing a later check or ask does, sends it again.
    answer = undefined;
    await sweep();
    await deliver();
    expect((await askedBy(order)).status).toBe(200);
    await deliver();
    expect(await textsOf(order)).toHaveLength(1);
    expect(await noticesOf(order)).toHaveLength(1);
    expect(await messagesOf(order)).toHaveLength(1);
  });

  // Break caught: an offer for a text that is held back, decided or not known, which the send would refuse or replace.
  it('does not offer it for a held parcel, for a text waiting to go or for one whose outcome is not known', async () => {
    await clear();
    const ready = await loads.releasedRun([parcel(), parcel(), parcel()]);
    const [heldOne, queued, uncertain] = ready.orders as [string, string, string];
    await hold(heldOne);
    expect(await noticeOf(heldOne)).toMatchObject({
      state: 'BLOCKED',
      reason: 'HELD',
      may_send_now: false,
    });
    expect((await askedBy(queued)).status).toBe(200);
    expect(await noticeOf(queued)).toMatchObject({ state: 'QUEUED', may_send_now: false });
    // An attempt of the lane whose answer was lost: unknown, never sent again, never offered.
    answer = { outcome: 'UNKNOWN' };
    await sweep();
    await deliver();
    await deliver();
    expect(await noticeOf(uncertain)).toMatchObject({ state: 'UNCERTAIN', may_send_now: false });
    expect(await noticeOf(queued)).toMatchObject({ may_send_now: false });
  });
});
