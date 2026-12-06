import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestClient, type TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedFixedSession } from './support/http-sessions.js';
import { insertRider, insertRiderDevice, riderRow } from './support/riders.js';
import { API, HUB_A, HUB_B, OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * The negative access and the races of Milestone A (SLICE-009, S9.11; `AC-RIDER-13`, and the second approver of `AC-RIDER-08`) through the real application and a real PostgreSQL. A rider's record and the two acts that make and
 * settle it are for the staff who hold the keys, at the hubs of their grants:
 *
 * - **The other surfaces**: a Vendor's session and a Rider's are refused every operation of the milestone (the creation, the decision, the roster and the record), a refusal that does not tell whether the rider named exists, and writes nothing.
 * - **The other hub**: a Senior Ops of another hub is `HUB_SCOPE_VIOLATION` on the decision and on the record, and is shown no application for a rider it does not reach.
 * - **No leak**: no audit event and no line of the application's log carries a rider's phone number, a PIN or a key, whatever the act.
 * - **The two approvers**: two officers who decide the same pending rider at once (one approves, one rejects) are made one at a time: one wins, the other is a conflict, nothing deadlocks, and the table holds one decision and the audit one event.
 */
const RIDERS = `${API}/ops/riders`;
const VENDOR_ORIGIN = 'http://127.0.0.1:5174';

let routes: VendorRoutes;
let ops: Actor;
let senior: Actor;
let otherSenior: Actor;
let seniorB: Actor;
let vendorClient: TestClient;
let riderClient: TestClient;

beforeAll(async () => {
  routes = await startVendorRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  otherSenior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);

  // A Vendor's session, as the vendor's own browser holds it (its device credential and its session).
  const vendor = await routes.vendor();
  const vendorSession = await arrangedFixedSession(routes.kit, routes.admin, 'VENDOR', {
    principalId: vendor.row.accountId,
    registeredDeviceId: vendor.device.id,
  });
  vendorClient = new TestClient({ baseUrl: routes.kit.app.baseUrl, origin: VENDOR_ORIGIN });
  vendorClient.seed('melarc_vendor_device', vendor.device.credential.token);
  vendorClient.seed('melarc_session', vendorSession.token);

  // A Rider's session: a rider with a handset, and the bearer credential of its session.
  const rider = await insertRider(routes.admin, riderRow({ hubId: HUB_A }));
  const device = await insertRiderDevice(routes.admin, rider.id);
  const riderSession = await arrangedFixedSession(routes.kit, routes.admin, 'RIDER', {
    principalId: rider.id,
    registeredDeviceId: device.id,
  });
  riderClient = new TestClient({ baseUrl: routes.kit.app.baseUrl }).bearer(riderSession.token);
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const phone = (): string => `+23329${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

async function pendingBy(
  maker: Actor,
  hub: string = HUB_A,
): Promise<{ id: string; phone: string }> {
  const number = phone();
  const response = await maker.client.post(
    RIDERS,
    { full_name: 'Kofi Boateng', phone: number, primary_hub_id: hub },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(outcomeOf(response)).toEqual([200, undefined]);
  return { id: (response.json() as { rider: { id: string } }).rider.id, phone: number };
}

const count = async (table: string): Promise<number> =>
  Number((await routes.rows<{ n: string }>(`select count(*) as n from ${table}`))[0]?.n ?? 0);

/** What an answer is made of, without the request's own identifiers: the status, the code and the shape of the body. */
const comparable = (response: TestResponse): unknown => ({
  status: response.status,
  body: JSON.parse(
    JSON.stringify(response.json()).replaceAll(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      'ID',
    ),
  ) as unknown,
});

describe('the other surfaces (AC-RIDER-13)', () => {
  const surfaces = [
    ['a Vendor', (): TestClient => vendorClient, VENDOR_ORIGIN],
    ['a Rider', (): TestClient => riderClient, null],
  ] as const;

  it.each(surfaces)(
    '%s is refused the creation and makes no rider',
    async (_name, client, origin) => {
      const before = await count('rider_identity');
      const response = await client().post(
        RIDERS,
        { full_name: 'Kofi Boateng', phone: phone(), primary_hub_id: HUB_A },
        { origin, headers: { 'idempotency-key': randomUUID() } },
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await count('rider_identity')).toBe(before);
    },
  );

  // Break caught: a refusal that differs for a rider that exists and one that does not, which would let a Vendor or a Rider enumerate riders by trying identifiers (errors-and-enums.md section 4).
  it.each(surfaces)(
    '%s is refused the decision, the record and the roster, and told nothing of whether the rider exists',
    async (_name, client, origin) => {
      const made = await pendingBy(ops);
      const missing = randomUUID();
      for (const act of [
        (id: string) =>
          client().post(
            `${RIDERS}/${id}/approve`,
            { approved: true },
            { origin, headers: { 'if-match': '"x"' } },
          ),
        (id: string) => client().get(`${RIDERS}/${id}`),
      ]) {
        const real = await act(made.id);
        const absent = await act(missing);
        expect(real.status).toBeGreaterThanOrEqual(400);
        expect(real.status).toBeLessThan(500);
        expect(comparable(real)).toEqual(comparable(absent));
      }
      const roster = await client().get(RIDERS);
      expect(roster.status).toBeGreaterThanOrEqual(400);
      expect(roster.status).toBeLessThan(500);
      expect(
        (
          await routes.rows<{ status: string }>(`select status from rider_identity where id = $1`, [
            made.id,
          ])
        )[0]?.status,
      ).toBe('PENDING_APPROVAL');
    },
  );
});

describe('the other hub (AC-RIDER-13)', () => {
  it('is HUB_SCOPE_VIOLATION for a Senior Ops of another hub, on the decision and on the record, and shows it no application', async () => {
    const made = await pendingBy(ops);
    const read = await senior.client.get(`${RIDERS}/${made.id}`);
    expect(read.status).toBe(200);
    expect(outcomeOf(await seniorB.client.get(`${RIDERS}/${made.id}`))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(
      outcomeOf(
        await seniorB.client.post(
          `${RIDERS}/${made.id}/approve`,
          { approved: true },
          { origin: OPS, headers: { 'if-match': read.header('etag') ?? '' } },
        ),
      ),
    ).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(
      (
        await routes.rows<{ status: string }>(`select status from rider_identity where id = $1`, [
          made.id,
        ])
      )[0]?.status,
    ).toBe('PENDING_APPROVAL');
    // The roster of the other hub lists no rider of this one.
    const roster = await seniorB.client.get(
      `${RIDERS}?status=PENDING_APPROVAL&q=${encodeURIComponent(made.phone)}`,
    );
    expect(roster.status).toBe(200);
    expect((roster.json() as { items: unknown[] }).items).toEqual([]);
  });
});

describe('no leak of a number, a PIN or a key (AC-RIDER-13)', () => {
  it('writes no phone number into any audit event or any line of the application’s log, whatever the act', async () => {
    const made = await pendingBy(ops);
    const read = await senior.client.get(`${RIDERS}/${made.id}`);
    await senior.client.post(
      `${RIDERS}/${made.id}/approve`,
      { approved: true },
      { origin: OPS, headers: { 'if-match': read.header('etag') ?? '' } },
    );
    const rejected = await pendingBy(ops);
    const second = await senior.client.get(`${RIDERS}/${rejected.id}`);
    await senior.client.post(
      `${RIDERS}/${rejected.id}/approve`,
      {
        approved: false,
        reason_code: 'RIDER_DETAILS_INCORRECT',
        note: 'The photograph does not match.',
      },
      { origin: OPS, headers: { 'if-match': second.header('etag') ?? '' } },
    );
    // A refused creation is no leak either: the number the caller sent is not echoed into the log.
    const refused = phone();
    await routes.admin.query(
      `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Walk-in', $2, $2, $3)`,
      [randomUUID(), refused, randomUUID()],
    );
    expect(
      outcomeOf(
        await ops.client.post(
          RIDERS,
          { full_name: 'Kofi Boateng', phone: refused, primary_hub_id: HUB_A },
          { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
        ),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);

    const events =
      (
        await routes.rows<{ t: string }>(
          `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a`,
        )
      )[0]?.t ?? '';
    const log = routes.kit.app.logs.text();
    for (const number of [made.phone, rejected.phone, refused]) {
      expect(events, 'the audit events').not.toContain(number);
      expect(log, 'the log of the application').not.toContain(number);
    }
    // Nor a PIN or a key: a rider that has only been made and decided has neither, and nothing of either is written.
    expect(events).not.toMatch(/pin_hash|public_key|"pin"/i);
  });
});

describe('the two approvers (AC-RIDER-08)', () => {
  // Every pair of the two decisions two officers can meet on one pending rider (S9.32 added the pairs of one kind to the first).
  const PAIRS = [
    ['an approval and a rejection', true, false],
    ['two approvals', true, true],
    ['two rejections', false, false],
  ] as const;
  const decision = (approves: boolean): unknown =>
    approves ? { approved: true } : { approved: false, reason_code: 'RIDER_DETAILS_INCORRECT' };

  // Break caught: a decision made twice, or a deadlock between two officers who decide the same rider at once: the rider's lock makes them one at a time.
  it.each(PAIRS)(
    '%s: makes one of two officers deciding one pending rider at once the winner, and the other a conflict, with no deadlock',
    async (_name, firstApproves, secondApproves) => {
      const made = await pendingBy(ops);
      const read = await senior.client.get(`${RIDERS}/${made.id}`);
      const etag = read.header('etag') ?? '';
      const [first, second] = await Promise.all([
        senior.client.post(`${RIDERS}/${made.id}/approve`, decision(firstApproves), {
          origin: OPS,
          headers: { 'if-match': etag },
        }),
        otherSenior.client.post(`${RIDERS}/${made.id}/approve`, decision(secondApproves), {
          origin: OPS,
          headers: { 'if-match': etag },
        }),
      ]);
      const outcomes = [outcomeOf(first), outcomeOf(second)].map((outcome) => outcome.join(' '));
      // Exactly one winner and one conflict, and nothing is an error of the server (a deadlock would be a 500).
      expect(outcomes.filter((outcome) => outcome.startsWith('200')).length).toBe(1);
      expect(outcomes.filter((outcome) => outcome === '409 STATE_CONFLICT').length).toBe(1);
      const firstWon = outcomeOf(first)[0] === 200;
      const approves = firstWon ? firstApproves : secondApproves;
      const stored = (
        await routes.rows<{ status: string; approved_by: string }>(
          `select status, approved_by from rider_identity where id = $1`,
          [made.id],
        )
      )[0];
      expect(stored?.status).toBe(approves ? 'ACTIVE' : 'REJECTED');
      const winner = firstWon ? senior : otherSenior;
      expect(stored?.approved_by).toBe(winner.identity.id);
      const events = await routes.rows<{ event_code: string }>(
        `select event_code from audit_event where object_id = $1 and event_code in ('staff.rider.approved', 'staff.rider.rejected')`,
        [made.id],
      );
      expect(events).toHaveLength(1);
      expect(events[0]?.event_code).toBe(
        approves ? 'staff.rider.approved' : 'staff.rider.rejected',
      );
    },
  );
});
