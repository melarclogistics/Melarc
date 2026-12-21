import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedFixedSession } from './support/http-sessions.js';
import { backendPidOf, waitForBlockedBackend, waitUntilBlockedBy } from './support/lock-wait.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertManifest, insertStop, manifestRow, stopRow } from './support/manifests.js';
import { insertPickupRequest, pickupRequestRow } from './support/pickups.js';
import { insertRider, insertRiderDevice, riderRow } from './support/riders.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, codeOf, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task C3 (`AC-SLICE-002-30`, `-31`; walk row X7): **a draft pickup manifest gains and loses requests**. A request is added as `createPickupManifest` judges one, committed to the manifest's rider in the
 * same transaction; a stop taken off is skipped as `STOP_REMOVED` and never deleted, its claim released and its commitment ended. Drafts only, under the manifest's `ETag`.
 */
const LIST = `${API}/pickup-manifests`;
const ONE = (id: string) => `${LIST}/${id}`;
const ADD = (id: string) => `${ONE(id)}/add-stops`;
const REMOVE = (id: string) => `${ONE(id)}/remove-stop`;
const CARRY = 'FIXTURE_CARRY_STOPS';
const CUSTOMER = 'FIXTURE_CUSTOMER_CANCEL_STOPS';

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
/** Two officers of the hub: the requests of one principal are counted, and these tests make many. */
let officer: Actor;
let second: Actor;
let foreign: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  second = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  foreign = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note, active)
     values ($1, 'PICKUP_CARRYOVER', 'Fixture carried', 'EXTERNAL', false, true)`,
    [CARRY],
  );
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note, active)
     values ($1, 'PICKUP_CANCELLATION', 'Fixture customer cancellation', 'CUSTOMER', false, true)`,
    [CUSTOMER],
  );
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Stop {
  readonly id: string;
  readonly pickup_request_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly skipped: { reason_code: string; note?: string } | null;
  readonly pickup_summary?: unknown;
}
interface Manifest {
  readonly id: string;
  readonly state: string;
  readonly stops: Stop[];
}
interface Made {
  readonly manifest: Manifest;
  readonly etag: string;
  readonly requests: string[];
}
const manifestOf = (response: TestResponse): Manifest => response.json() as Manifest;
const violationsOf = (response: TestResponse): { pointer: string; rule: string }[] =>
  (response.json() as { details?: { violations?: { pointer: string; rule: string }[] } }).details
    ?.violations ?? [];
const outcome = (response: TestResponse) => [response.status, codeOf(response)];

/** Requests of the vendor's at the hub, confirmed for the manifests' day unless said otherwise. */
const confirmed = async (serviceDate = days.day, hub = HUB_A): Promise<string> =>
  (
    await insertPickupRequest(
      routes.admin,
      pickupRequestRow(vendor.row.organizationId, hub, { state: 'CONFIRMED', serviceDate }),
    )
  ).id;
const many = async (count: number): Promise<string[]> => {
  const ids: string[] = [];
  for (let at = 0; at < count; at += 1) ids.push(await confirmed());
  return ids;
};

async function draftOf(count = 2): Promise<Made> {
  const requests = await many(count);
  const made = await officer.client.post(
    LIST,
    { pickup_request_ids: requests, service_date: days.day },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(made.status, made.text).toBe(201);
  return { manifest: manifestOf(made), etag: made.header('etag') ?? '', requests };
}

const fresh = async (id: string): Promise<string> =>
  (await officer.client.get(ONE(id))).header('etag') ?? '';

const add = (
  actor: Actor,
  id: string,
  etag: string,
  requests: readonly string[],
  more: Record<string, unknown> = {},
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(
    ADD(id),
    { pickup_request_ids: requests, ...more },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
  );

const remove = (
  actor: Actor,
  id: string,
  etag: string,
  stopId: string,
  note = 'The shop asked for another day',
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(
    REMOVE(id),
    { stop_id: stopId, note },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
  );

/** A rider of the hub assigned to the manifest through the route. */
async function assigned(
  made: Made,
): Promise<{ riderId: string; client: TestClient; etag: string }> {
  const row = await insertRider(routes.admin, riderRow({ hubId: HUB_A }));
  const device = await insertRiderDevice(routes.admin, row.id);
  const session = await arrangedFixedSession(routes.kit, routes.admin, 'RIDER', {
    principalId: row.id,
    registeredDeviceId: device.id,
  });
  const done = await officer.client.post(
    `${ONE(made.manifest.id)}/assign-rider`,
    { rider_id: row.id },
    { origin: OPS, headers: { 'If-Match': made.etag } },
  );
  expect(done.status, done.text).toBe(200);
  return {
    riderId: row.id,
    client: routes.kit.client.fork().bearer(session.token),
    etag: done.header('etag') ?? '',
  };
}

const committed = async (requests: readonly string[]): Promise<boolean[]> => {
  const rows = await routes.rows<{ id: string; rider_assigned: boolean }>(
    `select id, rider_assigned from pickup_request where id = any($1::uuid[])`,
    [requests],
  );
  const by = new Map(rows.map((row) => [row.id, row.rider_assigned] as const));
  return requests.map((id) => by.get(id) === true);
};

const claims = (requests: readonly string[]) =>
  routes.rows<{ pickup_request_id: string; pickup_manifest_id: string }>(
    `select pickup_request_id, pickup_manifest_id from pickup_stop where released_at is null and pickup_request_id = any($1::uuid[])`,
    [requests],
  );

const eventsOf = (code: string, objectId: string) =>
  routes.rows<{
    note: string | null;
    reason_code: string | null;
    related_ids: Record<string, unknown> | null;
    detail: Record<string, unknown>;
  }>(
    `select note, reason_code, related_ids, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

describe('addPickupStops (AC-SLICE-002-30)', () => {
  // Break caught: requests added anywhere but after the last stop, in another order, without their commitment on a draft with a rider (or with one on a draft without), or unrecorded.
  it('adds after the last stop in the order listed, commits each to the manifest’s rider, and records the act once', async () => {
    const open = await draftOf(2);
    const extra = await many(2);
    const added = await add(officer, open.manifest.id, open.etag, extra);
    expect(added.status, added.text).toBe(200);
    expect(added.header('etag')).not.toBe(open.etag);
    const stops = manifestOf(added).stops;
    expect(stops.map((stop) => stop.pickup_request_id)).toEqual([...open.requests, ...extra]);
    expect(stops.map((stop) => stop.sequence)).toEqual([1, 2, 3, 4]);
    expect(await committed(extra)).toEqual([false, false]);
    expect(await eventsOf('pickup.manifest.stops_added', open.manifest.id)).toEqual([
      {
        note: null,
        reason_code: null,
        related_ids: { pickup_request_ids: extra },
        detail: { added_count: 2, carried_over: 0, requests_marked: 0 },
      },
    ]);
    // Read again, the manifest is what the act answered, under its token.
    const read = await officer.client.get(ONE(open.manifest.id));
    expect(read.json()).toEqual(added.json());
    expect(read.header('etag')).toBe(added.header('etag'));

    const run = await draftOf(1);
    const rider = await assigned(run);
    const more = await many(2);
    const withRider = await add(officer, run.manifest.id, rider.etag, more);
    expect(withRider.status, withRider.text).toBe(200);
    expect(await committed([...run.requests, ...more])).toEqual([true, true, true]);
    expect(
      (await eventsOf('pickup.manifest.stops_added', run.manifest.id))[0]?.detail,
    ).toMatchObject({
      requests_marked: 2,
    });
  });

  // Break caught: an overdue request carried over silently, or a reason not kept on its stop.
  it('carries an overdue request only with its reason', async () => {
    const open = await draftOf(1);
    const late = await confirmed(days.today);
    const without = await add(officer, open.manifest.id, open.etag, [late]);
    expect(outcome(without)).toEqual([422, 'REASON_REQUIRED']);
    expect(violationsOf(without)).toMatchObject([{ pointer: '/pickup_request_ids/0' }]);
    expect(await claims([late])).toEqual([]);
    const carried = await add(officer, open.manifest.id, open.etag, [late], {
      carryover: [{ pickup_request_id: late, reason_code: CARRY }],
    });
    expect(carried.status, carried.text).toBe(200);
    expect(
      await routes.rows<{ carryover_snapshot: { reason_code: string } | null }>(
        `select carryover_snapshot from pickup_stop where pickup_request_id = $1`,
        [late],
      ),
    ).toMatchObject([{ carryover_snapshot: { reason_code: CARRY } }]);
    expect(
      (await eventsOf('pickup.manifest.stops_added', open.manifest.id))[0]?.detail,
    ).toMatchObject({
      carried_over: 1,
    });
  });

  // Break caught: part of a refused list added, refusals not told at their places, a claim not judged, or another hub's request taken.
  it('refuses a list with a bad request whole, each at its place, and takes no request of another hub', async () => {
    const open = await draftOf(1);
    const good = await confirmed();
    const pending = (
      await insertPickupRequest(
        routes.admin,
        pickupRequestRow(vendor.row.organizationId, HUB_A, { serviceDate: days.day }),
      )
    ).id;
    const elsewhere = await confirmed(days.day, HUB_B);
    const invalid = await add(officer, open.manifest.id, open.etag, [
      good,
      pending,
      good,
      elsewhere,
      randomUUID(),
    ]);
    expect(outcome(invalid)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(invalid)).toEqual([
      { in: 'body', pointer: '/pickup_request_ids/1', rule: 'not_confirmed' },
      { in: 'body', pointer: '/pickup_request_ids/2', rule: 'duplicate' },
      { in: 'body', pointer: '/pickup_request_ids/3', rule: 'not_available' },
      { in: 'body', pointer: '/pickup_request_ids/4', rule: 'not_available' },
    ]);
    const other = await draftOf(1);
    const claimed = await add(officer, open.manifest.id, open.etag, [
      good,
      other.requests[0] ?? '',
    ]);
    expect(outcome(claimed)).toEqual([422, 'ALREADY_MANIFESTED']);
    expect(violationsOf(claimed)).toMatchObject([{ pointer: '/pickup_request_ids/1' }]);
    expect(await claims([good])).toEqual([]);
    expect(await eventsOf('pickup.manifest.stops_added', open.manifest.id)).toEqual([]);
    // A request already on this manifest is one already manifested.
    const again = await add(officer, open.manifest.id, open.etag, [open.requests[0] ?? '']);
    expect(outcome(again)).toEqual([422, 'ALREADY_MANIFESTED']);
  });

  // Break caught: a manifest holding more than 64 requests, or a stop taken off still counted against it.
  it('holds at most 64 requests', async () => {
    const full = await draftOf(63);
    const [one, two] = (await many(2)) as [string, string];
    const over = await add(officer, full.manifest.id, full.etag, [one, two]);
    expect(outcome(over)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(over)).toEqual([
      { in: 'body', pointer: '/pickup_request_ids', rule: 'capacity' },
    ]);
    const filled = await add(officer, full.manifest.id, full.etag, [one]);
    expect(filled.status, filled.text).toBe(200);
    const after = filled.header('etag') ?? '';
    expect(outcome(await add(officer, full.manifest.id, after, [two]))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    const freed = await remove(
      officer,
      full.manifest.id,
      after,
      manifestOf(filled).stops[0]?.id ?? '',
    );
    expect(freed.status, freed.text).toBe(200);
    const last = await add(officer, full.manifest.id, freed.header('etag') ?? '', [two]);
    expect(last.status, last.text).toBe(200);
  });

  /**
   * Batch 13, C1 of the second audit: **a draft counts its claims and never its rows.** A stop taken off is kept as history (nothing is deleted), so a draft that holds its 64 and had one taken off answers 65 stops,
   * and one that had 33 taken off answers more than 64 while it holds 32. The limit is on the claims a draft holds (`claim_released !== true`); the answers are whole and valid. With
   * `MELARC_CAPTURE_MANIFEST_FIXTURES=<an existing directory>` the answers are written there as the real bodies the Ops Portal's judge is tested with, never written by hand.
   */
  const CAPTURE_TO = process.env.MELARC_CAPTURE_MANIFEST_FIXTURES;
  const capture = (name: string, response: TestResponse): void => {
    if (CAPTURE_TO === undefined) return;
    writeFileSync(
      join(CAPTURE_TO, `${name}.json`),
      `${JSON.stringify(response.json(), null, 2)}\n`,
    );
  };
  const heldOf = (manifest: Manifest): number =>
    manifest.stops.filter((stop) => (stop as { claim_released?: boolean }).claim_released !== true)
      .length;
  const takenOffOf = (manifest: Manifest): number =>
    manifest.stops.filter((stop) => stop.skipped?.reason_code === 'STOP_REMOVED').length;

  // Break caught (Batch 13, C1): a draft of 64 claims refused or misread once a stop was taken off and another put on, or its next edit refused for the rows it keeps as history.
  it('keeps 64 claims and one stop taken off, as 65 rows, and takes its next legal edit', async () => {
    const full = await draftOf(64);
    const [first] = full.manifest.stops;
    const freed = await remove(
      officer,
      full.manifest.id,
      full.etag,
      first?.id ?? '',
      'Taken off to make room',
    );
    expect(freed.status, freed.text).toBe(200);
    const [replacement, another] = (await many(2)) as [string, string];
    const refilled = await add(officer, full.manifest.id, freed.header('etag') ?? '', [
      replacement,
    ]);
    expect(refilled.status, refilled.text).toBe(200);
    // Read again, as the page does after an act: the answer is the whole draft, its history included.
    const reloaded = await officer.client.get(ONE(full.manifest.id));
    expect(reloaded.status, reloaded.text).toBe(200);
    const draft = manifestOf(reloaded);
    expect(draft.stops).toHaveLength(65);
    expect(heldOf(draft)).toBe(64);
    expect(takenOffOf(draft)).toBe(1);
    capture('draft-64-held-1-taken-off', reloaded);
    // A 65th claim is refused, whatever the rows.
    const over = await add(officer, full.manifest.id, reloaded.header('etag') ?? '', [another]);
    expect(outcome(over)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(over)).toEqual([
      { in: 'body', pointer: '/pickup_request_ids', rule: 'capacity' },
    ]);
    // The next legal edit is taken: another stop off, which frees a claim, and the one refused is now put on.
    const second = draft.stops.find(
      (stop) =>
        stop.state === 'PENDING' && (stop as { claim_released?: boolean }).claim_released !== true,
    );
    const next = await remove(
      officer,
      full.manifest.id,
      reloaded.header('etag') ?? '',
      second?.id ?? '',
    );
    expect(next.status, next.text).toBe(200);
    const again = await add(officer, full.manifest.id, next.header('etag') ?? '', [another]);
    expect(again.status, again.text).toBe(200);
    expect(heldOf(manifestOf(again))).toBe(64);
    expect(manifestOf(again).stops).toHaveLength(66);
  });

  // Break caught (Batch 13, C1): a draft with more rows than claims (33 taken off, 32 held) refused as full or unreadable, or room for the rest of its 64 counted from its rows.
  it('keeps 32 claims and 33 stops taken off, as 65 rows, and still has room for 32 more claims and no more', async () => {
    const start = await draftOf(33);
    let etag = start.etag;
    for (const stop of start.manifest.stops) {
      const gone = await remove(officer, start.manifest.id, etag, stop.id, 'Taken off one by one');
      expect(gone.status, gone.text).toBe(200);
      etag = gone.header('etag') ?? '';
    }
    const thirtyTwo = await many(32);
    const added = await add(officer, start.manifest.id, etag, thirtyTwo);
    expect(added.status, added.text).toBe(200);
    const reloaded = await officer.client.get(ONE(start.manifest.id));
    const draft = manifestOf(reloaded);
    expect(draft.stops).toHaveLength(65);
    expect(heldOf(draft)).toBe(32);
    expect(takenOffOf(draft)).toBe(33);
    capture('draft-32-held-33-taken-off', reloaded);
    // Room for 32 more, counted from the claims: 64 held among 97 rows.
    const rest = await add(
      officer,
      start.manifest.id,
      reloaded.header('etag') ?? '',
      await many(32),
    );
    expect(rest.status, rest.text).toBe(200);
    expect(manifestOf(rest).stops).toHaveLength(97);
    expect(heldOf(manifestOf(rest))).toBe(64);
    // And no 65th claim.
    const [one] = (await many(1)) as [string];
    const over = await add(officer, start.manifest.id, rest.header('etag') ?? '', [one]);
    expect(violationsOf(over)).toEqual([
      { in: 'body', pointer: '/pickup_request_ids', rule: 'capacity' },
    ]);
  });

  // Break caught: one request claimed by two drafts.
  it('gives a request to one of two drafts that ask for it at once', async () => {
    const [left, right] = [await draftOf(1), await draftOf(1)];
    const wanted = await confirmed();
    const answers = await Promise.all([
      add(officer, left.manifest.id, left.etag, [wanted]),
      add(second, right.manifest.id, right.etag, [wanted]),
    ]);
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 422]);
    expect(await claims([wanted])).toHaveLength(1);
  });
});

describe('removePickupStop (AC-SLICE-002-31)', () => {
  // Break caught: a stop deleted, a claim kept, a commitment left on a pool request, the note lost, or the act unrecorded.
  it('skips the stop as STOP_REMOVED, returns its request to the pool without its commitment, and keeps it in history', async () => {
    const run = await draftOf(3);
    const rider = await assigned(run);
    const [, taken] = run.manifest.stops as [Stop, Stop];
    const removed = await remove(officer, run.manifest.id, rider.etag, taken.id);
    expect(removed.status, removed.text).toBe(200);
    const stops = manifestOf(removed).stops;
    expect(stops).toHaveLength(3);
    expect(stops[1]).toMatchObject({
      id: taken.id,
      state: 'SKIPPED',
      sequence: 2,
      skipped: { reason_code: 'STOP_REMOVED', note: 'The shop asked for another day' },
    });
    expect(await claims([taken.pickup_request_id])).toEqual([]);
    expect(await committed(run.requests)).toEqual([true, false, true]);
    expect(await eventsOf('pickup.manifest.stop_removed', run.manifest.id)).toEqual([
      {
        note: 'The shop asked for another day',
        reason_code: null,
        related_ids: { stop_id: taken.id, pickup_request_id: taken.pickup_request_id },
        detail: { commitment_ended: true },
      },
    ]);
    expect(await eventsOf('pickup.stop.skipped', taken.id)).toEqual([
      {
        note: null,
        reason_code: 'STOP_REMOVED',
        related_ids: {
          pickup_request_id: taken.pickup_request_id,
          pickup_manifest_id: run.manifest.id,
        },
        detail: { cause: 'STOP_REMOVAL' },
      },
    ]);
    // Back in the pool: another draft takes it.
    const next = await draftOf(1);
    expect(
      (await add(officer, next.manifest.id, next.etag, [taken.pickup_request_id])).status,
    ).toBe(200);
  });

  // Break caught: a blank note accepted, a stale token or a resolved stop acted on, or a stop of another manifest taken.
  it('refuses a blank note, a stale token, a stop that is not pending and a stop of another manifest', async () => {
    const run = await draftOf(2);
    const [first, secondStop] = run.manifest.stops as [Stop, Stop];
    expect(outcome(await remove(officer, run.manifest.id, run.etag, first.id, '   '))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
    expect(outcome(await remove(officer, run.manifest.id, '"stale"', first.id))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    const other = await draftOf(1);
    for (const stopId of [other.manifest.stops[0]?.id ?? '', randomUUID()]) {
      const wrong = await remove(officer, run.manifest.id, run.etag, stopId);
      expect(outcome(wrong)).toEqual([400, 'VALIDATION_FAILED']);
      expect(violationsOf(wrong)).toEqual([
        { in: 'body', pointer: '/stop_id', rule: 'not_on_manifest' },
      ]);
    }
    const done = await remove(officer, run.manifest.id, run.etag, secondStop.id);
    expect(done.status, done.text).toBe(200);
    expect(
      outcome(await remove(officer, run.manifest.id, done.header('etag') ?? '', secondStop.id)),
    ).toEqual([409, 'STATE_CONFLICT']);
  });

  // Break caught: a retry that acts twice, or a reused key accepted for another body.
  it('answers a retry as it answered and refuses the key for another body', async () => {
    const run = await draftOf(2);
    const extra = await confirmed();
    const key = randomUUID();
    const first = await add(officer, run.manifest.id, run.etag, [extra], {}, key);
    const retried = await add(officer, run.manifest.id, run.etag, [extra], {}, key);
    expect([retried.status, retried.json(), retried.header('etag')]).toEqual([
      200,
      first.json(),
      first.header('etag'),
    ]);
    expect(await eventsOf('pickup.manifest.stops_added', run.manifest.id)).toHaveLength(1);
    const reused = await add(officer, run.manifest.id, run.etag, [await confirmed()], {}, key);
    expect(outcome(reused)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    const stop = manifestOf(first).stops[0]?.id ?? '';
    const token = first.header('etag') ?? '';
    const removeKey = randomUUID();
    const once = await remove(officer, run.manifest.id, token, stop, 'Twice asked', removeKey);
    const twice = await remove(officer, run.manifest.id, token, stop, 'Twice asked', removeKey);
    expect([twice.status, twice.json()]).toEqual([200, once.json()]);
    expect(await eventsOf('pickup.manifest.stop_removed', run.manifest.id)).toHaveLength(1);
  });

  // Break caught: a cancellation and a removal of one request both taking effect, a charge judged on what was read before the other committed, a commitment or a claim changed twice, a cancelled request back
  // in the pool, or a rider reading a run that is no longer its own.
  it.each(['cancellation', 'removal'] as const)(
    'takes the first of a cancellation and a removal of one request, each through its own route: the %s',
    async (first) => {
      const run = await draftOf(2);
      const rider = await assigned(run);
      const [stop] = run.manifest.stops as [Stop];
      const request = stop.pickup_request_id;
      const REQUEST = `${API}/pickup-requests/${request}`;
      const etagNow = async (): Promise<string> =>
        (await second.client.get(REQUEST)).header('etag') ?? '';
      const cancel = (etag: string, body: Record<string, unknown>, key: string = randomUUID()) =>
        second.client.post(
          `${REQUEST}/cancel`,
          { reason_code: CUSTOMER, ...body },
          { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': key } },
        );
      const charged = { apply_charge: true, charge_reason_code: CUSTOMER };
      const seen = await etagNow();
      const cancelKey = randomUUID();
      const removeKey = randomUUID();
      const acts = {
        cancellation: () => cancel(seen, charged, cancelKey),
        removal: () =>
          remove(officer, run.manifest.id, rider.etag, stop.id, 'Asked off the day', removeKey),
      };
      const other = first === 'cancellation' ? 'removal' : 'cancellation';
      // The request is held, the first act is seen waiting for it and then the second waiting behind the first: the database gives it to them in that order.
      const answers = {} as Record<'cancellation' | 'removal', TestResponse>;
      const holder = clientFor(routes.database.urlFor('postgres'));
      await holder.connect();
      try {
        await holder.query('begin');
        await holder.query('select id from pickup_request where id = $1 for update', [request]);
        const held = await backendPidOf(holder);
        const winning = acts[first]();
        const winner = await waitForBlockedBackend(routes.admin, held, `the ${first}`, winning);
        const losing = acts[other]();
        await waitUntilBlockedBy(routes.admin, winner, `the ${other}`, losing);
        await holder.query('commit');
        answers[first] = await winning;
        answers[other] = await losing;
      } finally {
        await holder.end();
      }

      const skipped = async () => {
        const read = manifestOf(await officer.client.get(ONE(run.manifest.id)));
        return read.stops.find((each) => each.id === stop.id)?.skipped?.reason_code;
      };
      const stored = async () =>
        (
          await routes.rows<{ state: string; outcome: string | null; amount: string | null }>(
            `select state, cancellation_charge_outcome as outcome, cancellation_charge_snapshot ->> 'amount_minor' as amount from pickup_request where id = $1`,
            [request],
          )
        )[0];
      if (first === 'cancellation') {
        // The cancellation saw the rider's commitment: its charge is decided and applied; the removal finds the stop resolved.
        expect(answers.cancellation.status, answers.cancellation.text).toBe(200);
        expect(outcome(answers.removal)).toEqual([409, 'STATE_CONFLICT']);
        expect((await cancel(seen, charged, cancelKey)).json()).toEqual(
          answers.cancellation.json(),
        );
        expect(
          outcome(
            await remove(
              officer,
              run.manifest.id,
              rider.etag,
              stop.id,
              'Asked off the day',
              removeKey,
            ),
          ),
        ).toEqual([409, 'STATE_CONFLICT']);
        expect(await stored()).toEqual({ state: 'CANCELLED', outcome: 'APPLIED', amount: '2000' });
        expect(await committed([request])).toEqual([true]);
        expect(await claims([request])).toHaveLength(1);
        expect(await skipped()).toBe('REQUEST_CANCELLED');
        expect(await eventsOf('pickup.manifest.stop_removed', run.manifest.id)).toEqual([]);
      } else {
        // The removal ended the commitment first: the cancellation read before it is stale, a charge is no longer asked or taken, and none is made.
        expect(answers.removal.status, answers.removal.text).toBe(200);
        expect(outcome(answers.cancellation)).toEqual([409, 'STATE_CONFLICT']);
        const refused = await cancel(await etagNow(), charged);
        expect(outcome(refused)).toEqual([400, 'VALIDATION_FAILED']);
        expect(violationsOf(refused)).toMatchObject([{ pointer: '/apply_charge' }]);
        const done = await cancel(await etagNow(), {});
        expect(done.status, done.text).toBe(200);
        const again = await remove(
          officer,
          run.manifest.id,
          rider.etag,
          stop.id,
          'Asked off the day',
          removeKey,
        );
        expect([again.status, again.json()]).toEqual([200, answers.removal.json()]);
        expect(await stored()).toEqual({ state: 'CANCELLED', outcome: null, amount: null });
        expect(await committed([request])).toEqual([false]);
        expect(await claims([request])).toEqual([]);
        expect(await skipped()).toBe('STOP_REMOVED');
        expect(await eventsOf('pickup.manifest.stop_removed', run.manifest.id)).toHaveLength(1);
      }
      // One skip of the stop and one cancellation, whatever was asked again; a cancelled request never returns to the pool.
      expect(await eventsOf('pickup.stop.skipped', stop.id)).toHaveLength(1);
      expect(
        (await eventsOf('pickup.request.cancelled', request)).length +
          (await eventsOf('pickup.request.cancelled_chargeable', request)).length,
      ).toBe(1);
      const elsewhere = await draftOf(1);
      const returned = await add(officer, elsewhere.manifest.id, elsewhere.etag, [request]);
      expect(violationsOf(returned)).toMatchObject([{ rule: 'not_confirmed' }]);

      // No draft change tells the rider anything. Given to another rider and sent, the run is that rider's to read, as it stands now, and no longer the first one's.
      expect(
        await routes.rows(`select 1 from outbox where aggregate_id = $1`, [run.manifest.id]),
      ).toEqual([]);
      const successor = await assigned({ ...run, etag: await fresh(run.manifest.id) });
      const sent = await officer.client.post(`${ONE(run.manifest.id)}/dispatch`, undefined, {
        origin: OPS,
        headers: { 'If-Match': successor.etag },
      });
      expect(sent.status, sent.text).toBe(200);
      const read = await successor.client.get(ONE(run.manifest.id));
      expect(read.status, read.text).toBe(200);
      expect(manifestOf(read).stops.map((each) => [each.id, each.state])).toEqual(
        manifestOf(sent).stops.map((each) => [each.id, each.state]),
      );
      expect(manifestOf(read).stops.find((each) => each.id === stop.id)?.state).toBe('SKIPPED');
      expect((await rider.client.get(ONE(run.manifest.id))).status).toBe(404);
    },
  );
});

describe('the database holds the rules of a draft for every writer (migration 0234)', () => {
  const planner: SecurityContext = {
    principalType: 'STAFF',
    principalId: randomUUID(),
    sessionId: randomUUID(),
    surface: 'OPS_PORTAL',
    authorizationKey: 'pickup.manifest.create',
    hubScopeMode: 'SET',
    authorizedHubIds: [HUB_A],
    correlationId: 'pickup-manifest-stops',
  };
  /** The refusal of a statement run as the application under the planning key, its transaction rolled back. */
  const refusalOf = async (text: string): Promise<{ code?: string; message?: string }> => {
    try {
      await routes.built.service.transactionWithContext(planner, async (tx) => {
        await tx.execute(sql.raw(text));
      });
    } catch (error) {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      return { code: cause?.code, message: cause?.message };
    }
    return {};
  };

  // Break caught: a writer that skips the service putting a stop on a dispatched run, taking one off it as STOP_REMOVED, or committing a request no draft with a rider holds.
  it('refuses a stop onto or off a dispatched manifest and a commitment that no draft with a rider gives', async () => {
    const rider = await insertRider(routes.admin, riderRow({ hubId: HUB_A }));
    const sent = await insertManifest(
      routes.admin,
      manifestRow(HUB_A, { serviceDate: days.day, state: 'DISPATCHED', assignedRiderId: rider.id }),
    );
    const stop = await insertStop(routes.admin, stopRow(sent, await confirmed(), 1));
    const added = await confirmed();
    expect(
      await refusalOf(
        `insert into pickup_stop (id, pickup_manifest_id, pickup_request_id, responsible_hub_id, sequence)
         values ('${randomUUID()}', '${sent.id}', '${added}', '${HUB_A}', 2)`,
      ),
    ).toMatchObject({ code: '42501' });
    const removal = await refusalOf(
      `update pickup_stop set state = 'SKIPPED', resolved_at = now(), released_at = now(),
              skip_snapshot = '{"reason_code":"STOP_REMOVED","label":"Stop removed","skipped_at":"2026-12-17T09:00:00Z"}'
        where id = '${stop.id}'`,
    );
    expect(removal.code).toBe('23514');
    expect(removal.message).toContain('draft manifest alone');
    const committedByNone = await refusalOf(
      `update pickup_request set rider_assigned = true where id = '${added}'`,
    );
    expect(committedByNone.code).toBe('23514');
    expect(committedByNone.message).toContain('never gives it');
  });
});

describe('drafts of the officer’s hubs alone (AC-SLICE-002-30, -31)', () => {
  // Break caught: a manifest edited by another hub's officer, after its day, or after its dispatch; or a rider shown the note or a summary of a stop taken off.
  it('refuses another hub’s officer, a past day and a dispatched manifest, and shows the rider the edited run', async () => {
    const run = await draftOf(2);
    const extra = await confirmed();
    expect(outcome(await add(foreign, run.manifest.id, run.etag, [extra]))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(
      outcome(await remove(foreign, run.manifest.id, run.etag, run.manifest.stops[0]?.id ?? '')),
    ).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await add(officer, randomUUID(), run.etag, [extra])).status).toBe(404);

    const past = await insertManifest(routes.admin, manifestRow(HUB_A, { serviceDate: days.past }));
    const old = await insertStop(routes.admin, stopRow(past, await confirmed(days.past), 1));
    const pastToken = await fresh(past.id);
    expect(outcome(await add(officer, past.id, pastToken, [extra]))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    // Taking a stop off a day that has passed is how its request is planned again.
    expect((await remove(officer, past.id, pastToken, old.id)).status).toBe(200);

    const rider = await assigned(run);
    const added = await add(officer, run.manifest.id, rider.etag, [extra]);
    const removed = await remove(
      officer,
      run.manifest.id,
      added.header('etag') ?? '',
      run.manifest.stops[0]?.id ?? '',
    );
    const sent = await officer.client.post(`${ONE(run.manifest.id)}/dispatch`, undefined, {
      origin: OPS,
      headers: { 'If-Match': removed.header('etag') ?? '' },
    });
    expect(sent.status, sent.text).toBe(200);
    const token = sent.header('etag') ?? '';
    expect(outcome(await add(officer, run.manifest.id, token, [await confirmed()]))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(
      outcome(await remove(officer, run.manifest.id, token, manifestOf(sent).stops[1]?.id ?? '')),
    ).toEqual([409, 'STATE_CONFLICT']);

    const seen = await rider.client.get(ONE(run.manifest.id));
    expect(seen.status, seen.text).toBe(200);
    const stops = manifestOf(seen).stops;
    expect(stops.map((each) => [each.pickup_request_id, each.state])).toEqual([
      [run.requests[0], 'SKIPPED'],
      [run.requests[1], 'PENDING'],
      [extra, 'PENDING'],
    ]);
    expect(stops[0]?.skipped).not.toHaveProperty('note');
    expect(stops[0]?.pickup_summary ?? null).toBeNull();
    expect(stops[2]?.pickup_summary).toBeTruthy();
  });
});
