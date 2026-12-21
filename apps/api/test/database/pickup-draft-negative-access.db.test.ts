import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  contentTypesOf,
  expectRefused,
  manifestEffectsOf,
  refusedToEveryoneElse,
  retriedBy,
  sent,
  signedInVendor,
  staffCaller as staff,
  type Caller,
  type Effects,
} from './support/negative-access.js';
import { insertPickupRequest, pickupRequestRow } from './support/pickups.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 9 of 9): **a draft pickup manifest gains and loses requests for the officers of its hub alone**, at the five surfaces of `standards/engineering-standards.md` section 3.1 and for the rows of
 * `standards/security-test-matrix.md` they are held to (`GBT-I3`, `GBT-I4` and `GBT-I6` for the retries). The two operations are `addPickupStops` and `removePickupStop` (task C3; `AC-SLICE-002-30`, `-31`). For each, **a valid control
 * succeeds** and **each principal that must be refused is refused with its own status and code and leaves nothing behind** (no stop, no claim, no commitment of a request to the rider, no event, no envelope, no stored
 * answer, no move of the manifest's state, version or stops): an officer of another hub, a staff member holding neither key (Finance), a session that lost the key or was revoked, a Vendor (the sender of the requests
 * included), the rider that holds the manifest, a rider that does not and the rider the manifest was taken from. The rules of the edits themselves (the order, the carry-over, a stop that is resolved, a dispatched run)
 * are `pickup-manifest-stops`'s.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/pickup-draft-negative-access.db.test.ts`
 */
const LIST = `${API}/pickup-manifests`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let vendorBrowser: TestClient;
let officer: Actor;
let officerB: Actor;
let finance: Actor;
let holder: ArrangedRider;
let stranger: ArrangedRider;
let former: ArrangedRider;

const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  officer = await anOfficer();
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  former = await arrangedRider(routes.kit, routes.admin, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/** A request of the Vendor's at the hub, confirmed for the manifests' day. */
const confirmed = async (): Promise<string> =>
  (
    await insertPickupRequest(
      routes.admin,
      pickupRequestRow(vendor.row.organizationId, HUB_A, {
        state: 'CONFIRMED',
        serviceDate: days.day,
      }),
    )
  ).id;
const many = async (count: number): Promise<string[]> => {
  const ids: string[] = [];
  for (let at = 0; at < count; at += 1) ids.push(await confirmed());
  return ids;
};

interface Draft {
  readonly id: string;
  readonly etag: string;
  readonly requests: readonly string[];
  readonly stops: readonly string[];
}

/** A draft manifest of confirmed requests, made through the route (`createPickupManifest`), then given to the riders in turn, so that the last holds it and each before is a rider it was taken from. */
async function drafted(count: number, ...riders: ArrangedRider[]): Promise<Draft> {
  const requests = await many(count);
  const made = await officer.client.post(
    LIST,
    { pickup_request_ids: requests, service_date: days.day },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(made.status, made.text).toBe(201);
  let etag = made.header('etag') ?? '';
  for (const rider of riders) {
    const given = await officer.client.post(
      `${LIST}/${(made.json() as { id: string }).id}/assign-rider`,
      { rider_id: rider.id },
      { origin: OPS, headers: { 'If-Match': etag } },
    );
    expect(given.status, given.text).toBe(200);
    etag = given.header('etag') ?? '';
  }
  return {
    id: (made.json() as { id: string }).id,
    etag,
    requests,
    stops: (made.json() as { stops: { id: string }[] }).stops.map((stop) => stop.id),
  };
}

const add = (
  who: Caller,
  id: string,
  etag: string,
  requests: readonly string[],
  key: string = randomUUID(),
): Promise<TestResponse> =>
  sent(
    who,
    'post',
    `${LIST}/${id}/add-stops`,
    { pickup_request_ids: requests },
    { 'If-Match': etag, 'Idempotency-Key': key },
  );

const remove = (
  who: Caller,
  id: string,
  etag: string,
  stop: string,
  key: string = randomUUID(),
  note = 'The shop asked for another day',
): Promise<TestResponse> =>
  sent(
    who,
    'post',
    `${LIST}/${id}/remove-stop`,
    { stop_id: stop, note },
    { 'If-Match': etag, 'Idempotency-Key': key },
  );

/** The manifest's effects, and whether each request named is committed to a rider (the commitment an addition makes and a removal ends). */
const effectsOf =
  (id: string, requests: () => readonly string[]) => async (): Promise<Effects> => ({
    ...(await manifestEffectsOf(routes, id)),
    committed:
      (
        await routes.rows<{ committed: string }>(
          `select coalesce(string_agg(rider_assigned::text, ',' order by id), '-') as committed from pickup_request where id = any($1::uuid[])`,
          [requests()],
        )
      )[0]?.committed ?? '-',
  });

/** Every principal a write on a draft manifest is refused to, with the manifest counted before and after, and a manifest that does not exist told as such. */
async function refusedOnAManifest(
  draft: Draft,
  candidates: readonly string[],
  ask: (who: Caller, id: string) => Promise<TestResponse>,
): Promise<void> {
  const effects = effectsOf(draft.id, () => [...draft.requests, ...candidates]);
  await refusedToEveryoneElse(routes, {
    capable: anOfficer,
    key: 'pickup.manifest.create',
    effects,
    ask: (who) => ask(who, draft.id),
    finance,
    vendor: vendorBrowser,
    // The guard tells a manifest of another hub from one that does not exist, to a staff member alone: `HUB_SCOPE_VIOLATION`.
    foreign: [officerB, 403, 'HUB_SCOPE_VIOLATION'],
    // The routes serve the Ops portal alone: a rider holding the manifest, a rider of another and the rider it was taken from are refused by the surface, before the assignment is looked at.
    riders: [
      ['the rider that holds the manifest', holder, 403, 'PERMISSION_DENIED'],
      ['a rider of another manifest', stranger, 403, 'PERMISSION_DENIED'],
      ['the rider the manifest was taken from', former, 403, 'PERMISSION_DENIED'],
    ],
  });
  await expectRefused(
    'a manifest that does not exist',
    effects,
    () => ask(staff(officer), randomUUID()),
    [404, 'NOT_FOUND'],
  );
}

describe('addPickupStops (API, query and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  // Break caught: a request put on a draft manifest by a principal that must be refused (another hub's officer, no key, a Vendor, a rider), or a refusal that wrote a stop, claimed the request, committed it to the rider or wrote an event.
  it('adds requests for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const run = await drafted(2, former, holder);
    const [extra = ''] = await many(1);
    await refusedOnAManifest(run, [extra], (who, id) => add(who, id, run.etag, [extra]));
    const effects = effectsOf(run.id, () => [...run.requests, extra]);
    const before = await effects();
    const done = await add(staff(officer), run.id, run.etag, [extra]);
    expect(done.status, done.text).toBe(200);
    const after = await effects();
    expect(after.state, 'the manifest moved').not.toBe(before.state);
    expect(after.pickup_stop).toBe(Number(before.pickup_stop) + 1);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    // The commitment of a request to the manifest's rider is the manifest's, and nobody is told anything by the addition.
    expect(after.committed, 'the request is the rider’s').not.toBe(before.committed);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of an addition (the manifest, its stops and what they carry) told to a session that lost the hub or the key, or another request accepted under the key.
  it('is the first answer to the officer that added the requests, and never an answer to a session that lost the hub or the key', async () => {
    const run = await drafted(1);
    const [x = '', y = ''] = await many(2);
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'pickup.manifest.create',
      effects: effectsOf(run.id, () => [...run.requests, x, y]),
      ask: (who, key, changed) => add(who, run.id, run.etag, [changed ? y : x], key),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
  });
});

describe('removePickupStop (API, query and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  // Break caught: a stop taken off a draft manifest by a principal that must be refused, or a refusal that skipped the stop, released its claim, ended the commitment or wrote an event.
  it('takes a stop off for the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const run = await drafted(2, former, holder);
    const stop = run.stops[0] ?? '';
    await refusedOnAManifest(run, [], (who, id) => remove(who, id, run.etag, stop));
    const effects = effectsOf(run.id, () => run.requests);
    const before = await effects();
    const done = await remove(staff(officer), run.id, run.etag, stop);
    expect(done.status, done.text).toBe(200);
    const after = await effects();
    expect(after.state, 'the manifest moved').not.toBe(before.state);
    // Nothing is deleted: the stop stays, skipped, and its request is no longer the rider's.
    expect(after.pickup_stop).toBe(before.pickup_stop);
    expect(after.committed).not.toBe(before.committed);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a removal told to a session that lost the hub or the key, or another stop accepted under the key.
  it('is the first answer to the officer that took the stop off, and never an answer to a session that lost the hub or the key', async () => {
    const run = await drafted(2);
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'pickup.manifest.create',
      effects: effectsOf(run.id, () => run.requests),
      ask: (who, key, changed) =>
        remove(who, run.id, run.etag, run.stops[changed ? 1 : 0] ?? '', key),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
  });
});

describe('the surfaces the pickup draft does not have: export and file (standards section 3.1)', () => {
  // Break caught: an operation of the family that starts to produce an export or to serve or take a file, which would need its negative-access test at that surface and has none.
  it('answers and takes application/json alone, so that neither operation is an export or a file', () => {
    expect(contentTypesOf(['addPickupStops', 'removePickupStop'])).toEqual({
      addPickupStops: ['application/json'],
      removePickupStop: ['application/json'],
    });
  });
});
