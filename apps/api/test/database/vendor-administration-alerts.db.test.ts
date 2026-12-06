import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import type { DeliveryProvider } from '../../src/platform/auth/ports/delivery-provider.port.js';
import type { DeliveryOutcome } from '../../src/platform/auth/ports/delivery-queue.port.js';
import {
  VENDOR_DECISION_ACTS,
  type VendorDecisionAct,
} from '../../src/platform/auth/vendor/vendor-vocabulary.js';
import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import { PostgresDeliveryQueue } from '../../src/platform/delivery/postgres.delivery-queue.adapter.js';
import { DeliveryWorker } from '../../src/platform/delivery/worker/delivery-worker.js';
import { redemptionReaderOver } from '../../src/platform/delivery/worker/redemption-record-reader.js';
import { SetupGrantRedemptionReader } from '../../src/platform/delivery/worker/setup-grant-redemption-reader.js';
import { createServiceLogger } from '../../src/platform/logging/create-logger.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../src/platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../../src/platform/metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import { CaptureTextMessageSender } from '../../src/platform/notifications/capture.text-message-sender.adapter.js';
import { createLanePolicy, OPEN_SETTINGS } from '../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../src/platform/notifications/notification-store.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { insertPickupRequest, pickupRequestRow } from './support/pickups.js';
import { seedHubConfiguration } from './support/seeded.js';
import { buildService, type BuiltService } from './support/service.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The alerts of vendor administration, rehearsed on real readings (SLICE-008, S8.30; OBSERVABILITY_AND_RECOVERY.md section 3, the *Vendor administration* row, and section 4.3e). The acts are made through the real application
 * on a real PostgreSQL, and each reading is the exposition the registry that counted them writes (what the private metrics endpoint serves), stamped with the moment it would have been scraped: a rehearsal does not wait a
 * quarter of an hour. The rules are those of `alert-rules.ts`, and what they say is read from `firingAlerts`.
 *
 * - **A decision refused as stale**: each of the seven acts, by its own name, and the alert at the fifth refusal and not before; a refusal by a rule of the act is not counted.
 * - **A suspension that held nothing**, against one that held an item, and a refused suspension counted as neither.
 * - **An escalation refused for want of its notice**, by each of the three rules the database names, with the item still held and nobody told.
 * - **An email recorded and not delivered**, on the worker's registry: a real text provider with no email service holds an email back as `CHANNEL_NOT_AVAILABLE`, and is given the approved texts (the words of the
 *   notices were approved on 6 December 2026, D-08-04); only the first is this alert. That no other reason a message is held back pages as this alert is the rule's own test (`alert-rules.test.ts`).
 * - **A setup link never delivered after an approval**, which is the *Credential delivery* alert and no alert of this row: the approval stands, the delivery job fails on a real worker whose provider refuses, and the link is re-issued
 *   as the runbook says.
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';
const HOLDS = '/api/v1/vendor-suspension-holds';
const OPS_VENDORS = '/api/v1/ops/vendors';
const EMAIL = 'owner@asante.example';
const PHONE = '+233201234567';
const ADDRESS = 'office@vendor.example.test';
const REASON = 'A reason that no notice may carry: suspected fraud, found at the hub';
const SUSPENSION = { grounds: 'SUSPECTED_FRAUD_OR_ABUSE', reason: 'Six weeks unpaid' };
const MINUTE = 60_000;
const clock = new SystemClock();
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

let routes: VendorRoutes;
let ops: Actor;
let seniorA: Actor;
let seniorA2: Actor;
let admin: Actor;
let admin2: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
}, 180_000);

// A session of its own for each test: the authenticated limiter counts the requests of one session in a minute, and these tests make many.
beforeEach(async () => {
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorA2 = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
  admin2 = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

// ---- the readings ---------------------------------------------------------------------------------------------------------

/** One reading of a registry, as its process's private endpoint would serve it, stamped with the moment it is read. */
const reading = (registry: BoundedMetrics, minutes: number, instance: string): Scrape => ({
  at: minutes * MINUTE,
  instance,
  samples: parseExposition(renderExposition(registry.snapshot(), [])),
});
const api = (minutes: number): Scrape => reading(routes.metrics, minutes, 'api-1');

const ids = (history: readonly Scrape[]): string[] =>
  firingAlerts(history)
    .map((rule) => rule.id)
    .toSorted();

/** How much a series grew between two readings. */
const grown = (before: Scrape | undefined, after: Scrape | undefined, series: string): number =>
  (after?.samples.get(series) ?? 0) - (before?.samples.get(series) ?? 0);

const conflicts = (act: string) => `vendor_decision_conflicts_total{act="${act}"}`;
const suspensions = (result: string) => `vendor_suspensions_total{result="${result}"}`;
const refusals = (rule: string) => `vendor_escalations_refused_total{rule="${rule}"}`;
const suppressed = (reason: string) => `notification_suppressed_total{reason="${reason}"}`;

// ---- the arrangements -----------------------------------------------------------------------------------------------------

interface Item {
  readonly id: string;
  readonly order_id: string;
  readonly state: string;
  readonly version: string;
}

interface Arrangement {
  /** The order's state (`fulfilment_state`). */
  readonly state?: string;
  /** The recipient's number as the order holds it; null is an order whose recipient has none. */
  readonly recipientPhone?: string | null;
}

/** A confirmed request of the vendor, its intake and an order, as the hub would have made them: the order is what a suspension holds, and the request is what an escalation's notices are about. */
async function arrangeOrder(
  vendor: ArrangedVendor,
  arrangement: Arrangement = {},
): Promise<{ readonly order: string; readonly request: string; readonly code: string }> {
  const request = await insertPickupRequest(
    routes.admin,
    pickupRequestRow(vendor.row.organizationId, HUB_A, { state: 'CONFIRMED' }),
  );
  const intake = randomUUID();
  const order = randomUUID();
  const code = `ORD-${order.slice(0, 6).toUpperCase()}`;
  const phone = arrangement.recipientPhone === undefined ? PHONE : arrangement.recipientPhone;
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into pickup_intake (id, code, responsible_hub_id, pickup_request_id, pickup_manifest_id, handed_over_by, declaration_captured_at, rider_declared_count, prefilled_count)
       values ($1, $2, $3, $4, $5, $6, now(), 0, 0)`,
      [
        intake,
        `HUB-IN-${intake.slice(0, 6).toUpperCase()}`,
        HUB_A,
        request.id,
        randomUUID(),
        randomUUID(),
      ],
    );
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, delivery_attempt_count, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id)
       values ($1, $2, $3, $4, $5, 0, $6::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $7, false, 'DOORSTEP', '{}'::jsonb, $8, $7, $9)`,
      [
        order,
        code,
        intake,
        HUB_A,
        arrangement.state ?? 'READY_FOR_DISPATCH',
        JSON.stringify(phone === null ? { name: 'Kofi Mensah' } : { name: 'Kofi Mensah', phone }),
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return { order, request: request.id, code };
}

/** The vendor's business contact as the organisation holds it. */
async function setContact(
  vendor: ArrangedVendor,
  phone: string | null,
  email: string | null,
): Promise<void> {
  await routes.admin.query(
    `update vendor_organization set contact_phone = $2, contact_email = $3 where id = $1`,
    [vendor.row.organizationId, phone, email],
  );
}

/** The version of an organisation as an officer reads it: the `ETag` of `getVendorOrganization`. */
const version = async (id: string): Promise<string> =>
  (await admin.client.get(`${ORGANISATIONS}/${id}`)).header('etag') ?? '';

const post = (
  actor: Actor,
  path: string,
  body: unknown,
  versionHeader: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(path, body, {
    origin: OPS,
    ...(versionHeader === undefined ? {} : { headers: { 'If-Match': versionHeader } }),
  });

/** The vendor, suspended by a Platform Admin: one hold for each order of it that is not over. */
async function suspendVendor(vendor: ArrangedVendor): Promise<void> {
  const response = await post(
    admin,
    `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
    SUSPENSION,
    await version(vendor.row.organizationId),
  );
  expect(response.status).toBe(200);
}

const itemFor = async (actor: Actor, order: string): Promise<Item> => {
  const response = await actor.client.get(`${HOLDS}?page_size=100&state=HELD`);
  expect(response.status).toBe(200);
  const found = (response.json() as { items: Item[] }).items.find(
    (item) => item.order_id === order,
  );
  if (found === undefined) throw new Error('The item is not in the worklist');
  return found;
};

const decideItem = (
  actor: Actor,
  item: Item,
  body: unknown = { outcome: 'CONTINUE_HOLD', reason: 'Keep it while they settle' },
): Promise<TestResponse> => post(actor, `${HOLDS}/${item.id}/disposition`, body, item.version);

const escalate = (actor: Actor, item: Item): Promise<TestResponse> =>
  post(actor, `${HOLDS}/${item.id}/escalate`, { reason: REASON }, item.version);

/** An item as it stands in the table, for a test of what an escalation did not change. */
const holdRow = async (hold: string): Promise<Record<string, unknown>> =>
  (await routes.rows(`select * from vendor_suspension_hold where id = $1`, [hold]))[0] ?? {};

/** The envelopes written for an item's escalation, and the notices written for a request: what nobody was told is read from these. */
const envelopesOf = (hold: string): Promise<{ event_type: string }[]> =>
  routes.rows<{ event_type: string }>(
    `select event_type from outbox where payload ->> 'hold' = $1 order by event_type`,
    [hold],
  );
const noticesOf = (request: string) =>
  routes.rows<{ channel: string; state: string; suppression_reason: string | null }>(
    `select channel, state, suppression_reason from notification where subject_id = $1 order by message_kind`,
    [request],
  );

interface Application {
  readonly id: string;
  readonly vendor_account_id: string;
}

const made = async (maker: Actor): Promise<Application> => {
  const response = await maker.client.post(
    ORGANISATIONS,
    {
      responsible_hub_id: HUB_A,
      legal_name: `Asante ${randomUUID().slice(0, 8)} Ltd`,
      contact_phone: '+233241234567',
      recovery_email: EMAIL,
      recovery_phone: PHONE,
    },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(response.status).toBe(200);
  return response.json() as Application;
};

const decideApplication = (
  decider: Actor,
  id: string,
  approved: boolean,
  etag: string,
): Promise<TestResponse> =>
  decider.client.post(
    `${ORGANISATIONS}/${id}/decision`,
    approved
      ? { approved: true, delivery_channel: 'EMAIL' }
      : { approved: false, reason: 'Not a registered business' },
    { origin: OPS, headers: { 'if-match': etag } },
  );

// ---- a decision refused as stale ------------------------------------------------------------------------------------------

describe('decisions refused as stale, on the readings of the API (the first rule of the Vendor administration row)', () => {
  // Break caught: a stale decision on an act that nothing counts, counted under another act, or counted twice; an alert at four, or none at five; and a refusal by a rule of the act (an item still held, a return that is not
  // available) counted as a screen that shows an old record.
  it('counts each of the seven acts by its own name, fires at the fifth refusal and not before, and counts no refusal made by a rule of the act', async () => {
    const readings: Scrape[] = [api(0)];
    expect(ids(readings)).toEqual([]);

    // A vendor with three orders, suspended: the items the last two acts, and the two refusals by a rule, are made on.
    const held = await routes.vendor();
    await setContact(held, PHONE, null);
    const orders = [await arrangeOrder(held), await arrangeOrder(held), await arrangeOrder(held)];
    await suspendVendor(held);
    const [first, second, third] = [
      await itemFor(seniorA, orders[0]?.order ?? ''),
      await itemFor(seniorA, orders[1]?.order ?? ''),
      await itemFor(seniorA, orders[2]?.order ?? ''),
    ] as [Item, Item, Item];

    /** The second officer's act, on the version the first one read: the record has moved by then. */
    const acts: [VendorDecisionAct, () => Promise<TestResponse>][] = [
      [
        'APPLICATION',
        async () => {
          const application = await made(ops);
          const read = (await seniorA.client.get(`${ORGANISATIONS}/${application.id}`)).header(
            'etag',
          );
          expect((await decideApplication(seniorA, application.id, false, read ?? '')).status).toBe(
            200,
          );
          return decideApplication(seniorA2, application.id, true, read ?? '');
        },
      ],
      [
        'ALLOWANCE',
        async () => {
          const vendor = await routes.vendor();
          const path = `${ORGANISATIONS}/${vendor.row.organizationId}/allowance`;
          const read = (await admin.client.get(path)).header('etag') ?? '';
          expect(
            (await post(admin, `${path}/enable`, { reason: 'A trusted account' }, read)).status,
          ).toBe(200);
          return post(admin2, `${path}/disable`, { reason: 'Changed my mind' }, read);
        },
      ],
      [
        'SUSPENSION',
        async () => {
          const vendor = await routes.vendor();
          await arrangeOrder(vendor);
          const path = `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`;
          const read = await version(vendor.row.organizationId);
          expect((await post(admin, path, SUSPENSION, read)).status).toBe(200);
          return post(admin2, path, SUSPENSION, read);
        },
      ],
      [
        'REACTIVATION',
        async () => {
          const vendor = await routes.vendor();
          await arrangeOrder(vendor);
          await suspendVendor(vendor);
          const path = `${ORGANISATIONS}/${vendor.row.organizationId}/suspension/lift`;
          const read = await version(vendor.row.organizationId);
          expect((await post(admin, path, { reason: 'They paid' }, read)).status).toBe(200);
          return post(admin2, path, { reason: 'They paid' }, read);
        },
      ],
      [
        'TERMINATION',
        async () => {
          // An active vendor is not in the state a termination needs: the officer's screen showed it suspended.
          const vendor = await routes.vendor();
          return post(
            admin,
            `${ORGANISATIONS}/${vendor.row.organizationId}/termination`,
            { reason: 'The relationship has ended' },
            await version(vendor.row.organizationId),
          );
        },
      ],
      [
        'HELD_ITEM',
        async () => {
          expect((await decideItem(seniorA, first)).status).toBe(200);
          return decideItem(seniorA, first);
        },
      ],
      [
        'ESCALATION',
        async () => {
          expect((await escalate(admin, second)).status).toBe(200);
          return escalate(admin2, second);
        },
      ],
    ];

    for (const [index, [act, refused]] of acts.entries()) {
      const response = await refused();

      expect(outcomeOf(response), act).toEqual([409, 'STATE_CONFLICT']);
      readings.push(api((index + 1) * 2));
      expect(grown(readings[0], readings.at(-1), conflicts(act)), act).toBe(1);
      // Four are an old screen or two officers who acted at once; the fifth is a rate of them.
      expect(ids(readings).includes('vendor_decisions_conflicting'), `after ${act}`).toBe(
        index + 1 >= 5,
      );
    }
    expect(ids(readings)).toEqual(['vendor_decisions_conflicting']);

    // Refused by a rule of the act, and answered STATE_CONFLICT as the contract says: nothing counts them.
    const refusedByRule = [
      await post(
        admin,
        `${ORGANISATIONS}/${held.row.organizationId}/termination`,
        { reason: 'The relationship has ended' },
        await version(held.row.organizationId),
      ),
      await decideItem(seniorA, third, { outcome: 'RETURN_TO_VENDOR', reason: 'Send it back' }),
    ];
    for (const response of refusedByRule) {
      expect(outcomeOf(response)).toEqual([409, 'STATE_CONFLICT']);
    }
    const last = api(16);
    for (const act of VENDOR_DECISION_ACTS) {
      expect(grown(readings[0], last, conflicts(act)), act).toBe(1);
    }

    // The counters carry no identifier: nothing of the vendor, the items or the officers is in what the endpoint serves.
    const served = renderExposition(routes.metrics.snapshot(), []);
    for (const identifier of [
      held.row.organizationId,
      held.row.accountId,
      held.row.legalName,
      first.id,
      second.id,
      third.id,
      orders[0]?.order ?? '',
      admin.identity.id,
      seniorA.identity.id,
    ]) {
      expect(identifier).not.toBe('');
      expect(served, identifier).not.toContain(identifier);
    }
  }, 180_000);

  // Break caught: a malformed version, which the contract answers as a stale one, escaping the count.
  it('counts a version that is not a version as a stale one', async () => {
    const vendor = await routes.vendor();
    const before = api(0);

    const response = await post(
      admin,
      `${ORGANISATIONS}/${vendor.row.organizationId}/allowance/enable`,
      { reason: 'A trusted account' },
      'nonsense',
    );

    expect(outcomeOf(response)).toEqual([409, 'STATE_CONFLICT']);
    expect(grown(before, api(2), conflicts('ALLOWANCE'))).toBe(1);
  });
});

// ---- a suspension that held nothing ---------------------------------------------------------------------------------------

describe('a suspension that held nothing, on the readings of the API (the second rule)', () => {
  // Break caught: the ordinary suspension of a vendor with an order paging; a vendor with no order in flight suspended and nobody looking; a refused suspension counted as one; the alert still firing after its window.
  it('counts a suspension by what it held, fires for one that held nothing, counts none that was refused, and stops with the window', async () => {
    const readings: Scrape[] = [api(0)];

    const withOrder = await routes.vendor();
    await arrangeOrder(withOrder);
    await suspendVendor(withOrder);
    readings.push(api(2));
    expect(grown(readings[0], readings[1], suspensions('HELD_ITEMS'))).toBe(1);
    expect(grown(readings[0], readings[1], suspensions('HELD_NOTHING'))).toBe(0);
    expect(ids(readings)).toEqual([]);

    // The vendor's only order is over: there is nothing to hold, and the suspension stands.
    const orderIsOver = await routes.vendor();
    await arrangeOrder(orderIsOver, { state: 'RETURNED_TO_VENDOR' });
    await suspendVendor(orderIsOver);
    readings.push(api(4));
    expect(grown(readings[1], readings[2], suspensions('HELD_ITEMS'))).toBe(0);
    expect(grown(readings[1], readings[2], suspensions('HELD_NOTHING'))).toBe(1);
    expect(ids(readings)).toEqual(['vendor_suspension_held_nothing']);

    // A suspension that is refused is counted as neither.
    const refused = await post(
      admin,
      `${ORGANISATIONS}/${withOrder.row.organizationId}/suspension`,
      SUSPENSION,
      await version(withOrder.row.organizationId),
    );
    expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
    readings.push(api(6));
    expect(grown(readings[2], readings[3], suspensions('HELD_ITEMS'))).toBe(0);
    expect(grown(readings[2], readings[3], suspensions('HELD_NOTHING'))).toBe(0);

    // The count was made once, and a later reading with none after it ends the finding.
    expect(ids([...readings, api(40)])).toEqual([]);
  }, 120_000);
});

// ---- an escalation refused for want of its notice -------------------------------------------------------------------------

describe('an escalation refused for want of its notice, on the readings of the API (the third rule)', () => {
  // Break caught: a refusal that is counted under the wrong rule or not at all; an item that is moved, or a person told, when the escalation was refused; an escalation that succeeds counted as a refusal; an alert that never ends.
  it('counts the refusal by the rule the database named, with the item still held and nobody told, and fires; one that succeeds counts nothing', async () => {
    const readings: Scrape[] = [api(0)];
    const refuse = async (
      rule: string,
      arrange: () => Promise<{ item: Item; request: string }>,
      before: () => Promise<void> = () => Promise.resolve(),
      after: () => Promise<void> = () => Promise.resolve(),
    ): Promise<void> => {
      const { item, request } = await arrange();
      const rowBefore = await holdRow(item.id);
      await before();
      try {
        expect(outcomeOf(await escalate(admin, item)), rule).toEqual([422, 'NOTIFICATION_FAILED']);
      } finally {
        await after();
      }
      readings.push(api(readings.length * 2));
      expect(grown(readings.at(-2), readings.at(-1), refusals(rule)), rule).toBe(1);
      // Nothing was changed and nobody was told.
      expect(await holdRow(item.id), rule).toEqual(rowBefore);
      expect(await envelopesOf(item.id), rule).toEqual([]);
      expect(await noticesOf(request), rule).toEqual([]);
    };

    // The vendor has no business contact a notice can go to (a local number, an address with no domain).
    await refuse('vendor_no_contact', async () => {
      const vendor = await routes.vendor();
      await setContact(vendor, '0200000000', 'no-domain');
      const { order, request } = await arrangeOrder(vendor);
      await suspendVendor(vendor);
      return { item: await itemFor(seniorA, order), request };
    });
    expect(ids(readings)).toEqual(['vendor_escalation_refused_for_notice']);

    // The recipient must be told, because a delivery attempt had begun, and has no number a text can go to.
    await refuse('recipient_no_number', async () => {
      const vendor = await routes.vendor();
      await setContact(vendor, PHONE, null);
      const { order, request } = await arrangeOrder(vendor, {
        state: 'OUT_FOR_DELIVERY',
        recipientPhone: null,
      });
      await suspendVendor(vendor);
      return { item: await itemFor(seniorA, order), request };
    });

    // The outbox refuses the notice: the whole escalation is refused with it.
    await refuse(
      'notice_not_recorded',
      async () => {
        const vendor = await routes.vendor();
        await setContact(vendor, PHONE, null);
        const { order, request } = await arrangeOrder(vendor);
        await suspendVendor(vendor);
        return { item: await itemFor(seniorA, order), request };
      },
      async () => {
        await routes.admin.query(
          `create function public.refuse_escalation_envelope() returns trigger language plpgsql as $$ begin raise exception 'refused for the test'; end $$`,
        );
        await routes.admin.query(
          `create trigger refuse_escalation_envelope before insert on outbox for each row when (new.event_type like 'vendor.held_parcel.escalated_%') execute function public.refuse_escalation_envelope()`,
        );
      },
      async () => {
        await routes.admin.query(`drop trigger refuse_escalation_envelope on outbox`);
        await routes.admin.query(`drop function public.refuse_escalation_envelope()`);
      },
    );

    // An escalation that succeeds is no refusal.
    const vendor = await routes.vendor();
    await setContact(vendor, PHONE, null);
    const { order } = await arrangeOrder(vendor);
    await suspendVendor(vendor);
    expect((await escalate(admin, await itemFor(seniorA, order))).status).toBe(200);
    readings.push(api(readings.length * 2));
    for (const rule of [
      'vendor_no_contact',
      'recipient_no_number',
      'notice_not_recorded',
      'OTHER',
    ]) {
      expect(grown(readings.at(-2), readings.at(-1), refusals(rule)), rule).toBe(0);
    }
    expect(grown(readings[0], readings.at(-1), suspensions('HELD_NOTHING'))).toBe(0);
    expect(ids(readings)).toEqual(['vendor_escalation_refused_for_notice']);

    // The last refusal was minutes ago and none came after it: the finding ends with its window.
    expect(ids([...readings, api(60)])).toEqual([]);
  }, 180_000);
});

// ---- an email recorded and not delivered ----------------------------------------------------------------------------------

describe('an email recorded and not delivered, on the readings of the worker (the fourth rule)', () => {
  let worker: BuiltService;

  beforeAll(() => {
    worker = buildService(routes.database, { poolMax: 3, login: WORKER_RUNTIME_ROLE });
  });

  afterAll(async () => {
    await worker.close();
  });

  /**
   * One tick of the notification lane of the delivery worker over the same database, as the worker composes it (`delivery-worker-runtime.ts`): its own login, a sender that reaches nobody, and the policy it makes: a
   * real text provider is given approved words only and, with no email service, cannot carry an email. The lane counts into the registry given, as the worker's own does.
   */
  async function tick(realProvider: boolean, metrics: BoundedMetrics): Promise<void> {
    const lane = new NotificationLane({
      store: new NotificationStore({
        database: worker.service,
        clock,
        workerId: 'alerts-lane-test',
      }),
      sender: new CaptureTextMessageSender({
        sink: { record: () => Promise.resolve() },
        clock,
      }),
      emailAvailable: !realProvider,
      policy: createLanePolicy({ realProvider, settings: OPEN_SETTINGS }),
      logger: worker.logs.logger,
      metrics,
      leaseMs: 30_000,
      firstReceiptCheckMs: 0,
      receiptHoldMs: 60_000,
      random: () => 0.5,
      batch: { envelopes: 200, sends: 200, receipts: 0 },
    });
    await lane.runOnce(new AbortController().signal);
  }

  /** A vendor with the contact given and an order of it, suspended and escalated by a Platform Admin: the envelopes of its notices are written and wait for the lane. */
  async function escalated(contact: {
    readonly phone: string | null;
    readonly email: string | null;
  }): Promise<{ request: string }> {
    const vendor = await routes.vendor();
    await setContact(vendor, contact.phone, contact.email);
    const { order, request } = await arrangeOrder(vendor);
    await suspendVendor(vendor);
    expect((await escalate(admin, await itemFor(seniorA, order))).status).toBe(200);
    return { request };
  }

  // Break caught: a text a real provider is given paging as an undelivered email; and the email that no service can carry going unsaid.
  it('fires for the notice of an escalation to a vendor that registered no phone, and not for the text a real provider is given', async () => {
    // What the tests above left waiting is relayed and sent first (a sender that reaches nobody), so that each reading below is of this test's notices.
    await tick(false, new BoundedMetrics({ policy: 'throw', clock }));
    const lane = new BoundedMetrics({ policy: 'throw', clock });
    const readings: Scrape[] = [reading(lane, 0, 'worker-1')];

    const texted = await escalated({ phone: PHONE, email: null });
    await tick(true, lane);
    readings.push(reading(lane, 2, 'worker-1'));
    expect(grown(readings[0], readings[1], suppressed('CHANNEL_NOT_AVAILABLE'))).toBe(0);
    expect(await noticesOf(texted.request)).toMatchObject([{ channel: 'SMS', state: 'SENT' }]);
    expect(ids(readings)).toEqual([]);

    const mailed = await escalated({ phone: null, email: ADDRESS });
    await tick(true, lane);
    readings.push(reading(lane, 4, 'worker-1'));
    expect(grown(readings[1], readings[2], suppressed('CHANNEL_NOT_AVAILABLE'))).toBe(1);
    // The vendor was not told: the notice is recorded, and the message log shows it held back with its reason.
    expect(await noticesOf(mailed.request)).toMatchObject([
      { channel: 'EMAIL', state: 'SUPPRESSED', suppression_reason: 'CHANNEL_NOT_AVAILABLE' },
    ]);
    expect(ids(readings)).toEqual(['vendor_notice_email_not_delivered']);

    // The text the provider was given was sent, and the text-message rules say nothing of it: the finding is this row's alone.
    expect(ids([...readings, reading(lane, 40, 'worker-1')])).toEqual([]);
  }, 120_000);
});

// ---- a setup link never delivered after an approval -----------------------------------------------------------------------

describe('a setup link never delivered after an approval, on the readings of the worker and the API (the Credential delivery row, and no rule of this one)', () => {
  let work: BuiltService;

  beforeAll(() => {
    work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  });

  afterAll(async () => {
    await work.close();
  });

  /** A provider that refuses every message: one the channel cannot take. */
  const refusing: DeliveryProvider = {
    send: () => Promise.resolve<DeliveryOutcome>({ outcome: 'REJECTED', outcomeClass: 'REJECTED' }),
    status: () => Promise.resolve(null),
  };

  const jobsOf = (application: Application): Promise<{ state: string; kind: string }[]> =>
    routes.rows(
      `select state, kind from credential_delivery_job where principal_type = 'VENDOR' and principal_id = $1 order by created_at`,
      [application.vendor_account_id],
    );

  // Break caught: an approval that fails, or is undone, because its message was not delivered; a failure counted nowhere an alert reads, or paged twice; a runbook step that does not work (the re-issue).
  it('is the delivery job’s outcome and never the approval’s: the Credential delivery alert fires alone, the approval stands, and the setup link is re-issued', async () => {
    const application = await made(ops);
    const approved = await decideApplication(
      seniorA,
      application.id,
      true,
      (await seniorA.client.get(`${ORGANISATIONS}/${application.id}`)).header('etag') ?? '',
    );
    expect(approved.status).toBe(200);
    expect(await jobsOf(application)).toEqual([{ state: 'QUEUED', kind: 'SETUP_GRANT' }]);

    // A real worker over the real queue, whose provider refuses the message.
    const registry = new BoundedMetrics({ policy: 'throw', clock });
    const history: Scrape[] = [api(0), reading(registry, 0, 'worker-1')];
    const worker = new DeliveryWorker({
      queue: new PostgresDeliveryQueue({
        cipher: routes.deliveryCipher,
        clock,
        work: work.service,
        random: () => 0.5,
      }),
      providers: { EMAIL: refusing, SMS: refusing },
      providerTimeoutMs: { EMAIL: 2_000, SMS: 2_000 },
      redemption: redemptionReaderOver({
        SETUP_GRANT: new SetupGrantRedemptionReader({ database: work.service, clock }),
      }),
      clock,
      logger: createServiceLogger({
        service: 'melarc-delivery-worker',
        level: 'error',
        appEnv: 'local',
        destination: { write: () => undefined },
      }),
      metrics: registry,
      workerId: 'vendor-setup-link-rehearsal',
      concurrency: 1,
      pollIntervalMs: 100,
      leaseMs: 30_000,
      jobBudgetMs: 25_000,
    });
    worker.start();
    try {
      const deadline = Date.now() + 15_000;
      while ((await jobsOf(application))[0]?.state !== 'FAILED') {
        if (Date.now() > deadline) throw new Error('the refused message did not fail in time');
        await sleep(100);
      }
    } finally {
      await worker.stop(1_000);
    }
    history.push(api(2), reading(registry, 2, 'worker-1'));

    // The failure is the job's, counted where the credential alerts read it, and it is not paged twice.
    expect(
      grown(history[1], history[3], 'credential_delivery_jobs_failed_total{outcome="REJECTED"}'),
    ).toBe(1);
    expect(ids(history)).toEqual(['credential_delivery_terminal_failure']);

    // The approval stands: the organisation is active, the application decided, and the vendor's account has no secret to be recovered.
    const [organisation] = await routes.rows<{ operational_status: string; decided_by: string }>(
      `select operational_status, decided_by from vendor_organization where id = $1`,
      [application.id],
    );
    expect(organisation).toMatchObject({ operational_status: 'ACTIVE' });
    expect(organisation?.decided_by).not.toBeNull();

    // The runbook: restore the channel, then re-issue the setup link. A new grant is issued, the old one is superseded, and a new message is queued.
    const account = application.vendor_account_id;
    const read = (await admin.client.get(`${OPS_VENDORS}/${account}`)).header('etag') ?? '';
    const reissued = await post(
      seniorA,
      `${OPS_VENDORS}/${account}/credential/setup/reissue`,
      { reason_code: 'CREDENTIAL_SETUP_LINK_UNUSABLE' },
      read,
    );
    expect(outcomeOf(reissued)).toEqual([200, undefined]);
    expect(reissued.json()).toMatchObject({ state: 'PENDING', purpose: 'VENDOR_CREDENTIAL_SETUP' });
    expect((await jobsOf(application)).map((job) => job.state)).toEqual(['FAILED', 'QUEUED']);
  }, 120_000);
});
