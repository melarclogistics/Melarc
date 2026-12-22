import { randomUUID } from 'node:crypto';

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WORKER_RUNTIME_ROLE } from '../../src/platform/database/technical-roles.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  effectsOf,
  refusalOf,
  renewed,
  revoked,
  signedInVendor,
} from './support/negative-access.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { clientFor, sqlState } from './support/test-database.js';
import { startVendorRoutes, VENDOR, type VendorRoutes } from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 4 of 4): **the recipient's texts of the delivery morning: the officer's early send, the lane's acts and the worker's capability**, at the five surfaces of
 * `standards/engineering-standards.md` section 3.1 and for the rows of `standards/security-test-matrix.md` they are held to (`GBT-H1`, `GBT-H2` for the envelope of a text, `GBT-I1` to `GBT-I6` for the send's retry,
 * `GBT-Y5` and `GBT-Y8` for the worker). The one operation is `sendPreDeliverySms` (`requestMorningNotice` of the brief does not exist: the morning text and the heads-up are acts of the day-end lane, which no
 * request starts, and the notification lane sends them). **A valid control succeeds and each principal that must be refused is refused with its own status and code and leaves nothing behind**; the worker's login and
 * the two capabilities that touch these texts hold **no privilege on any table of the recipient's side**, so that nothing a lane does can read or write what an act of Ops, a rider or a Vendor could not.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/pre-delivery-sms-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendorBrowser: TestClient;
let officer: Actor;
let officerB: Actor;
let finance: Actor;
let holder: ArrangedRider;
let onRun = '';
let replayed = '';

interface Caller {
  readonly client: TestClient;
  readonly origin: string | null;
}
const staff = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  const vendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  officer = await anOfficer();
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  const made = await doorstepOrders(
    routes,
    vendor,
    days,
    ['on a run', 'replayed'].map((name, index) => ({
      name: `Text ${name}`,
      phone: `+23324084${String(3000 + index)}`,
      address: `${String(index + 1)} Morning Refusal Street`,
      date: days.today,
    })),
  );
  [onRun = '', replayed = ''] = made;
  await arrangedDeliveryRun(routes.admin, {
    orders: made,
    date: days.today,
    rider: holder.id,
    released: true,
  });
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const early = (
  who: Caller,
  order: string,
  key: string = randomUUID(),
  body: Record<string, unknown> = {},
): Promise<TestResponse> =>
  who.client.post(`${API}/orders/${order}/pre-delivery-sms`, body, {
    ...(who.origin === null ? {} : { origin: who.origin }),
    headers: { 'Idempotency-Key': key },
  });

async function refused(
  label: string,
  order: string,
  ask: () => Promise<TestResponse>,
  expected: [number, string],
): Promise<void> {
  const before = await effectsOf(routes, order);
  expect(refusalOf(await ask()), label).toEqual(expected);
  expect(await effectsOf(routes, order), `${label} wrote nothing`).toEqual(before);
}

describe('sendPreDeliverySms (API and notification surfaces; GBT-H1, GBT-H2, GBT-I1 to GBT-I6)', () => {
  // Break caught: a text started by a principal that must be refused (another hub, a staff member without the key, a rider, a Vendor, a session that is gone), a refusal that left a notice, an envelope, a notification
  // or a stored answer behind, or a send that the officer of the hub could not make.
  it('is sent by Ops of the hub alone, the envelope carries the parcel’s own hub and vendor, and nothing is written for anyone else (GBT-H1)', async () => {
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', onRun, () => early(staff(ended), onRun), [
      401,
      'SESSION_INVALID',
    ]);
    const narrowed = await renewed(routes, await anOfficer(), {
      without: 'dispatch.recipient_confirmation.work',
    });
    await refused('a session that lost the key', onRun, () => early(staff(narrowed), onRun), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('Finance', onRun, () => early(staff(finance), onRun), [403, 'PERMISSION_DENIED']);
    await refused(
      'the Vendor that sent the parcel',
      onRun,
      () => early({ client: vendorBrowser, origin: VENDOR }, onRun),
      [403, 'PERMISSION_DENIED'],
    );
    await refused(
      'a rider that holds the call (the act is the portal’s)',
      onRun,
      () => early({ client: holder.client, origin: null }, onRun),
      [403, 'PERMISSION_DENIED'],
    );
    await refused('an officer of another hub', onRun, () => early(staff(officerB), onRun), [
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    const nowhere = await early(staff(officerB), randomUUID());
    expect(refusalOf(nowhere)).toEqual([404, 'NOT_FOUND']);

    const before = await effectsOf(routes, onRun);
    const sent = await early(staff(officer), onRun);
    expect(sent.status, sent.text).toBe(200);
    const after = await effectsOf(routes, onRun);
    expect(after.recipient_notice).toBe(Number(before.recipient_notice) + 1);
    expect(after['all outbox']).toBe(Number(before['all outbox']) + 1);
    // H1: the envelope is the act's own, with the authority of the parcel it is about, and no number or name in it.
    const [envelope] = await routes.rows<{
      responsible_hub_id: string;
      vendor_organization_id: string | null;
      operation_id: string;
      payload: string;
    }>(
      `select e.responsible_hub_id, e.vendor_organization_id, e.operation_id, e.payload::text as payload
         from outbox e join recipient_notice n on e.correlation_id = n.id::text where n.order_id = $1`,
      [onRun],
    );
    const [parcel] = await routes.rows<{
      responsible_hub_id: string;
      vendor_organization_id: string;
    }>(`select responsible_hub_id, vendor_organization_id from "order" where id = $1`, [onRun]);
    expect(envelope?.responsible_hub_id).toBe(parcel?.responsible_hub_id);
    expect(envelope?.vendor_organization_id).toBe(parcel?.vendor_organization_id);
    expect(envelope?.payload).not.toMatch(/\+?233\d{9}|\b0\d{9}\b/);
  });

  // Break caught (`GBT-H2`): a body that names the hub or the vendor of the envelope and is believed. The operation takes no body: what a client sends in one is ignored, and the envelope is the parcel's own.
  it('takes no scope for the envelope from the client (GBT-H2)', async () => {
    const sent = await early(staff(await anOfficer()), replayed, randomUUID(), {
      responsible_hub_id: HUB_B,
      vendor_organization_id: randomUUID(),
    });
    expect(sent.status, sent.text).toBe(200);
    const envelopes = await routes.rows<{
      responsible_hub_id: string;
      vendor_organization_id: string | null;
    }>(
      `select e.responsible_hub_id, e.vendor_organization_id from outbox e join recipient_notice n on e.correlation_id = n.id::text where n.order_id = $1`,
      [replayed],
    );
    const [parcel] = await routes.rows<{
      responsible_hub_id: string;
      vendor_organization_id: string;
    }>(`select responsible_hub_id, vendor_organization_id from "order" where id = $1`, [replayed]);
    expect(envelopes.length).toBeGreaterThan(0);
    for (const envelope of envelopes) {
      expect(envelope.responsible_hub_id).toBe(parcel?.responsible_hub_id);
      expect(envelope.responsible_hub_id).not.toBe(HUB_B);
      expect(envelope.vendor_organization_id).toBe(parcel?.vendor_organization_id);
    }
  });

  // Break caught (`GBT-I1`, `GBT-I3`, `GBT-I4`, `GBT-I6`): a retry that sends a second text, a key shared by two officers, a changed request accepted under the key, or a stored answer told to a session that no longer
  // reaches the hub.
  it('is the first answer to the officer that sent it, one text however often it is asked, and no answer to a session that lost the hub (GBT-I1 to GBT-I6)', async () => {
    const maker = await anOfficer();
    const key = randomUUID();
    const first = await early(staff(maker), replayed, key);
    expect(first.status, first.text).toBe(200);
    const stored = await effectsOf(routes, replayed);
    const again = await early(staff(maker), replayed, key);
    expect([again.status, again.text]).toEqual([200, first.text]);
    expect(await effectsOf(routes, replayed)).toEqual(stored);
    // I4: the same key for another request (the same officer, another parcel) is a conflict, and writes nothing.
    expect(refusalOf(await early(staff(maker), onRun, key))).toEqual([
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ]);
    expect(await effectsOf(routes, replayed)).toEqual(stored);
    // I1 and I6: another officer, with the same text, makes its own request (the parcel's text was sent, so it is replaced and never doubled) and is told nothing of the first officer's answer.
    const other = await early(staff(await anOfficer()), replayed, key);
    expect(other.status, other.text).toBe(200);
    const moved = await early(staff(await renewed(routes, maker, { hub: HUB_B })), replayed, key);
    expect(refusalOf(moved), moved.text).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(moved.text).not.toContain(first.text.slice(1, 40));
  });
});

describe('the worker’s capability (GBT-Y5, GBT-Y8)', () => {
  /** The tables of the recipient's side: what the acts above write about an order. */
  const FAMILY = [
    'recipient_confirmation',
    'recipient_contact_attempt',
    'recipient_contact_version',
    'recipient_call_claim',
    'recipient_agreement',
    'location_change_request',
    'recipient_hold_follow_up',
    'recipient_escalation',
    'recipient_hold_extension',
    'recipient_hold_clock',
    'recipient_refusal_reinstatement',
    'vendor_hold_instruction',
    'contact_instruction',
    'vendor_contact_notice',
    'recipient_notice',
    'recipient_notice_clock',
    'recipient_notice_miss',
    'order_contact',
    'order_contact_confirmation',
  ] as const;
  const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;
  const NOTIFICATION_ROLE = 'melarc_worker_cap_notification';
  const DAY_END_ROLE = 'melarc_worker_cap_delivery_day_end';

  // Break caught (`GBT-Y8`, the half that says no other table): a grant of a capability on a table the registry does not name for it. The registry (data-scope-registry.md section 5.1) names for `worker:notification`
  // the reads Order, DeliveryRun, DeliveryStop, RiderIdentity, Notification, Outbox, PickupRequest, AdHocSender, PickupManifest and CollectionHandshake and the writes Notification and Outbox, and for
  // `worker:delivery_day_end` the `EXECUTE` of one function and no privilege on any table: neither names a table of the recipient's side, so the lanes reach it only through the envelope and the functions.
  it.each([
    [WORKER_RUNTIME_ROLE, 'the base worker identity'],
    [NOTIFICATION_ROLE, 'the notification capability'],
    [DAY_END_ROLE, 'the day-end capability'],
  ])('%s (%s) holds no privilege on any table of the recipient’s side (GBT-Y8)', async (role) => {
    const held: string[] = [];
    for (const table of FAMILY) {
      for (const privilege of PRIVILEGES) {
        const [row] = await routes.rows<{ held: boolean }>(
          `select has_table_privilege($1, $2, $3) as held`,
          [role, `public.${table}`, privilege],
        );
        if (row?.held === true) held.push(`${privilege} on ${table}`);
      }
    }
    expect(held).toEqual([]);
  });

  // Break caught (`GBT-Y5`): the worker's base identity reading or writing a protected table of the recipient's side, with a context set by hand or none; or taking a capability by asking.
  it('refuses the worker’s login every read and write of those tables, with a context set by hand or none, and refuses it a capability it was not given (GBT-Y5)', async () => {
    const client: pg.Client = clientFor(routes.database.urlFor(WORKER_RUNTIME_ROLE));
    await client.connect();
    try {
      const refusals: Record<string, string | undefined> = {};
      for (const table of [
        'recipient_notice',
        'vendor_contact_notice',
        'order_contact',
        'contact_instruction',
        'recipient_confirmation',
      ]) {
        refusals[`select ${table}`] = await sqlState(client, `select * from ${table}`);
        refusals[`insert ${table}`] = await sqlState(client, `insert into ${table} default values`);
      }
      await client.query("select set_config('melarc.principal_type', 'SYSTEM', false)");
      await client.query("select set_config('melarc.task_capability', 'notification', false)");
      refusals['select recipient_notice with a context'] = await sqlState(
        client,
        'select * from recipient_notice',
      );
      refusals['select order_contact with a context'] = await sqlState(
        client,
        'select * from order_contact',
      );
      expect(Object.values(refusals).every((state) => state === '42501')).toBe(true);
      expect(await sqlState(client, `set role ${DAY_END_ROLE}`)).toBe('42501');
    } finally {
      await client.end();
    }
  });
});
