import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { excusePhotos, parcelPhotosOf } from './support/evidence-photo.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangeRun, arrangedRider, type ArrangedRider, type ArrangedRun } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, codeOf, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * D-CL22 (the Product Owner's decision of 6 December 2026, OB-S1-126; pickup-collection.md section 5.5; migration `0198`; contract 5.161.0): **the assigned rider may release a mistaken staged
 * parcel photo before the count is made.** A rider with five parcels who staged six photos, because one parcel was photographed twice, could until now only be put right by Ops letting the stop
 * through without photos, and then none of the five correct photos was linked to the count. Against a real PostgreSQL and the real application, with the photos made by the real operations of the
 * evidence store.
 *
 * - **The release** is an append-only record of the photo, the rider and the moment (the database's, never given); the staged row and the evidence record are not changed or removed, and the
 *   released photo stays evidence of the stop that no count attached (AC-SLICE-001-106 holds). One rider operation, `releaseParcelPhotos`, under the key of the count: a batch of one to 500
 *   photos the rider staged for this stop, once for a photo and never undone (a photo released again is a no-op, and a released photo staged again is a no-op that leaves it released).
 * - **The count leaves a released photo out**: the number it judges and the photos it attaches are the staged photos that are not released, with the ones it names; a released photo named is
 *   `duplicate` (it is staged), and no writer can attach one.
 * - **The stop and the run are judged as the staging judges them**, and the count closes the set: after the count's record, for a stop Ops let through without photos, for a stop not arrived at
 *   or worked, for a run not started or over, the release is refused with the answers of the staging.
 * - **The database holds it for every writer** (`melarc.collection_parcel_photo_release_guard`): never changed or removed, only a photo that is staged, for a stop that may still be counted, the
 *   stop, the hub, the rider and the moment derived, and only the rider's own to read and write.
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendorA: ArrangedVendor;
let ops: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendorA = await routes.vendor();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const STOP = (id: string) => `${API}/pickup-stops/${id}`;
const COLLECT = (id: string) => `${STOP(id)}/collect`;
const STAGE = (id: string) => `${STOP(id)}/parcel-photos`;
const RELEASE = (id: string) => `${STOP(id)}/parcel-photos/release`;
const EXCEPTION = (id: string) => `${STOP(id)}/parcel-photo-exception`;
const CONFIRM = 'pickup.collection.confirm';
const SHORT = { collected_count: 2, variance_reason_code: 'SOME_PARCELS_NOT_READY' } as const;

const outcome = (response: TestResponse): [number, string | undefined] => [
  response.status,
  codeOf(response),
];
const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;
const violationsOf = (response: TestResponse): { in: string; pointer: string; rule: string }[] =>
  (
    response.json() as {
      details?: { violations?: { in: string; pointer: string; rule: string }[] };
    }
  ).details?.violations ?? [];

/** A run in progress with two stops the rider has arrived at; each declares three packages (or as many as `packages` says). */
const run = (packages?: readonly number[]): Promise<ArrangedRun> =>
  arrangeRun(routes.kit, routes.admin, {
    vendorOrganizationId: vendorA.row.organizationId,
    serviceDate: days.today,
    state: 'IN_PROGRESS',
    stops: 2,
    stopStates: ['ARRIVED', 'ARRIVED'],
    ...(packages === undefined ? {} : { packages }),
  });
const stopAt = (arranged: ArrangedRun, index = 0): ArrangedRun['stops'][number] => {
  const stop = arranged.stops[index];
  if (stop === undefined) throw new Error('stop');
  return stop;
};
const at = (list: readonly string[], index: number): string => {
  const value = list[index];
  if (value === undefined) throw new Error('photo');
  return value;
};

/** One batch of `stageParcelPhotos`, as the rider sends it. */
const stage = (
  rider: ArrangedRider,
  stopId: string,
  ids: readonly unknown[],
  key: string = randomUUID(),
): Promise<TestResponse> =>
  rider.client.post(
    STAGE(stopId),
    { parcel_photo_ids: ids },
    { headers: { 'Idempotency-Key': key } },
  );

/** One batch of `releaseParcelPhotos`, as the rider sends it. */
const release = (
  rider: ArrangedRider,
  stopId: string,
  ids: readonly unknown[],
  key: string = randomUUID(),
): Promise<TestResponse> =>
  rider.client.post(
    RELEASE(stopId),
    { parcel_photo_ids: ids },
    { headers: { 'Idempotency-Key': key } },
  );

/** The photos of a stop, made and staged: `count` stored parcel photos of the rider, put aside in one batch. */
async function stagedPhotos(
  arranged: ArrangedRun,
  stopId: string,
  count: number,
): Promise<string[]> {
  const photos = await parcelPhotosOf(routes, arranged.rider, stopId, count);
  const staged = await stage(arranged.rider, stopId, photos);
  expect(staged.status, staged.text).toBe(200);
  return photos;
}

/** The count of a stop, as the rider makes it, with whatever the test names. */
async function collect(
  rider: ArrangedRider,
  stopId: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> {
  const etag = (await rider.client.get(STOP(stopId))).header('etag') ?? '';
  return rider.client.post(COLLECT(stopId), body, {
    headers: { 'If-Match': etag, 'Idempotency-Key': key },
  });
}

const authorise = (stopId: string): Promise<TestResponse> =>
  ops.client.post(
    EXCEPTION(stopId),
    { note: 'The camera does not work' },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );

interface StagedRow {
  evidence_id: string;
  pickup_stop_id: string;
  responsible_hub_id: string;
  staged_by_rider: string;
  staged_at: Date;
}
interface ReleasedRow {
  evidence_id: string;
  pickup_stop_id: string;
  responsible_hub_id: string;
  released_by_rider: string;
  released_at: Date;
}
const stagedOf = (stopId: string) =>
  routes.rows<StagedRow>(
    `select evidence_id, pickup_stop_id, responsible_hub_id, staged_by_rider, staged_at
       from collection_parcel_photo_staged where pickup_stop_id = $1 order by evidence_id`,
    [stopId],
  );
const releasedOf = (stopId: string) =>
  routes.rows<ReleasedRow>(
    `select evidence_id, pickup_stop_id, responsible_hub_id, released_by_rider, released_at
       from collection_parcel_photo_release where pickup_stop_id = $1 order by evidence_id`,
    [stopId],
  );
const releasedIdsOf = async (stopId: string): Promise<string[]> =>
  (await releasedOf(stopId)).map((row) => row.evidence_id);
const sorted = (ids: readonly string[]): string[] => [...ids].toSorted();

const recordsOf = (stopId: string) =>
  routes.rows<{ id: string; collected_count: number; variance: string }>(
    `select id, collected_count, variance from collection_record where pickup_stop_id = $1`,
    [stopId],
  );
const linkedIdsOf = async (stopId: string): Promise<string[]> =>
  (
    await routes.rows<{ evidence_id: string }>(
      `select evidence_id from collection_parcel_photo where pickup_stop_id = $1 order by evidence_id`,
      [stopId],
    )
  ).map((row) => row.evidence_id);
const evidenceStatesOf = (ids: readonly string[]) =>
  routes.rows<{ id: string; state: string }>(
    `select id, state from evidence where id = any($1::uuid[]) order by id`,
    [ids],
  );

/** What the database refused, as the guards state it: the SQLSTATE, the reason (DETAIL) and the rule (HINT); `null` when nothing was refused. */
interface Refusal {
  readonly code: string | undefined;
  readonly detail: string | undefined;
  readonly hint: string | undefined;
}
async function refusedAs(work: () => Promise<unknown>): Promise<Refusal | null> {
  try {
    await work();
    return null;
  } catch (error) {
    const server = serverErrorIn(error);
    return { code: server?.code, detail: server?.detail, hint: server?.hint };
  }
}

const riderContext = (riderId: string, key: string = CONFIRM): SecurityContext => ({
  principalType: 'RIDER',
  principalId: riderId,
  sessionId: randomUUID(),
  surface: 'RIDER_ANDROID',
  riderId,
  authorizationKey: key,
  hubScopeMode: 'SET',
  authorizedHubIds: [],
  correlationId: 'released-parcel-photos',
});
const staffContext = (key: string): SecurityContext => ({
  principalType: 'STAFF',
  principalId: randomUUID(),
  sessionId: randomUUID(),
  surface: 'OPS_PORTAL',
  authorizationKey: key,
  hubScopeMode: 'ALL',
  authorizedHubIds: [],
  correlationId: 'released-parcel-photos',
});
const vendorContext = (key: string): SecurityContext => ({
  principalType: 'VENDOR',
  principalId: vendorA.row.accountId,
  sessionId: randomUUID(),
  surface: 'VENDOR_PWA',
  authorizationKey: key,
  vendorOrganizationId: vendorA.row.organizationId,
  hubScopeMode: 'SET',
  authorizedHubIds: [],
  correlationId: 'released-parcel-photos',
});

/** The rows a statement returns as a context (the runtime login, which row-level security applies to), or the refusal the database gave it. */
async function asContext(
  context: SecurityContext,
  text: string,
): Promise<{ readonly rows: unknown[] } | { readonly refusal: Refusal }> {
  try {
    const rows = await routes.built.service.transactionWithContext(
      context,
      async (tx) => (await tx.execute(sql.raw(text))).rows,
    );
    return { rows };
  } catch (error) {
    const server = serverErrorIn(error);
    return { refusal: { code: server?.code, detail: server?.detail, hint: server?.hint } };
  }
}

// AC-SLICE-001-105: the rider takes back a photo it staged by mistake, and the count leaves it out.
describe('releaseParcelPhotos: the rider takes back a photo it staged by mistake', () => {
  // Break caught: a release that removes the staged row or changes it, touches the evidence, makes a count, a link or an event, answers a list or a wrong number, takes the stop, the hub, the
  // rider or the moment from the writer, or does not record who released it and when.
  it('releases a staged photo: the answer says how many are staged now, the staged row and the evidence are as they were, and the release records the photo, the rider and the moment', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    const stagedBefore = await stagedOf(stop.id);

    const sentAt = Date.now();
    const response = await release(arranged.rider, stop.id, [at(photos, 2)]);
    const answeredAt = Date.now();

    expect(response.status, response.text).toBe(200);
    expect(response.json()).toEqual({ pickup_stop_id: stop.id, staged_count: 2 });
    // The staged row is not changed or removed, and the photo is still evidence of the stop that nothing attached.
    expect(await stagedOf(stop.id)).toEqual(stagedBefore);
    expect((await evidenceStatesOf(photos)).map((row) => row.state)).toEqual([
      'STORED',
      'STORED',
      'STORED',
    ]);
    // The record: the photo, the stop, its hub, the rider, and the database's own moment.
    const [row, ...others] = await releasedOf(stop.id);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      evidence_id: at(photos, 2),
      pickup_stop_id: stop.id,
      responsible_hub_id: HUB_A,
      released_by_rider: arranged.rider.id,
    });
    expect(row?.released_at.getTime()).toBeGreaterThanOrEqual(sentAt - 2000);
    expect(row?.released_at.getTime()).toBeLessThanOrEqual(answeredAt + 2000);
    // Releasing is no count: no record, no link.
    expect(await recordsOf(stop.id)).toEqual([]);
    expect(await linkedIdsOf(stop.id)).toEqual([]);
  });

  // Break caught: the count that still reads six photos (the release not subtracted), the release that is not enough to put the count right, or a count that attaches the released photo.
  it('puts a count right: five parcels and six staged photos, because one parcel was photographed twice, are counted by the five that are not released', async () => {
    const arranged = await run([5, 3]);
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 6);
    const twice = at(photos, 5);

    // The rider is stuck without the release: six are staged and five are counted.
    const stuck = await collect(arranged.rider, stop.id, { collected_count: 5 });
    expect(outcome(stuck)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(stuck)).toEqual([
      { in: 'body', pointer: '/parcel_photo_ids', rule: 'parcel_photo_count' },
    ]);
    expect(await recordsOf(stop.id)).toEqual([]);

    expect((await release(arranged.rider, stop.id, [twice])).json()).toEqual({
      pickup_stop_id: stop.id,
      staged_count: 5,
    });
    const counted = await collect(arranged.rider, stop.id, { collected_count: 5 });
    expect(counted.status, counted.text).toBe(200);
    const body = counted.json() as { parcel_photo_count?: number; parcel_photo_ids?: string[] };
    expect(body.parcel_photo_count).toBe(5);
    expect(body.parcel_photo_ids ?? []).toEqual([]);

    // The five are attached, the sixth is not: it stays a stored photo of the stop and a staged and released row.
    expect(await linkedIdsOf(stop.id)).toEqual(sorted(photos.slice(0, 5)));
    expect((await evidenceStatesOf([twice])).map((row) => row.state)).toEqual(['STORED']);
    expect(await releasedIdsOf(stop.id)).toEqual([twice]);
    expect(await stagedOf(stop.id)).toHaveLength(6);
  });

  // Break caught: a count that reads the released photo as staged (so that it needs it), or that does not leave it out when it takes the staged photos together with the ones it names.
  it('counts the staged photos that are not released together with the ones it names, and a stop whose every staged photo was released names all of its own', async () => {
    const arranged = await run();
    const first = stopAt(arranged);
    const staged = await stagedPhotos(arranged, first.id, 3);
    const [named] = await parcelPhotosOf(routes, arranged.rider, first.id, 1);
    expect((await release(arranged.rider, first.id, [at(staged, 0)])).status).toBe(200);
    // Two staged and one named make the three the booking declares.
    const mixed = await collect(arranged.rider, first.id, {
      collected_count: 3,
      parcel_photo_ids: [named],
    });
    expect(mixed.status, mixed.text).toBe(200);
    expect((mixed.json() as { parcel_photo_count?: number }).parcel_photo_count).toBe(3);
    expect(await linkedIdsOf(first.id)).toEqual(
      sorted([at(staged, 1), at(staged, 2), named ?? '']),
    );

    const second = stopAt(arranged, 1);
    const wasted = await stagedPhotos(arranged, second.id, 2);
    expect((await release(arranged.rider, second.id, wasted)).json()).toEqual({
      pickup_stop_id: second.id,
      staged_count: 0,
    });
    const own = await parcelPhotosOf(routes, arranged.rider, second.id, 2);
    const counted = await collect(arranged.rider, second.id, { ...SHORT, parcel_photo_ids: own });
    expect(counted.status, counted.text).toBe(200);
    expect((counted.json() as { parcel_photo_count?: number }).parcel_photo_count).toBe(2);
    expect(await linkedIdsOf(second.id)).toEqual(sorted(own));
    expect(await releasedIdsOf(second.id)).toEqual(sorted(wasted));
  });

  // Break caught: a photo that is released and then named by the count, or that the count still wants (the released photo counted as staged), and a refusal that leaves a record.
  it('refuses a count that names a photo the rider released, and a count that still wants it, and records nothing', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    expect((await release(arranged.rider, stop.id, [at(photos, 2)])).status).toBe(200);

    // It is staged, so naming it is naming a photo twice.
    const named = await collect(arranged.rider, stop.id, {
      collected_count: 3,
      parcel_photo_ids: [at(photos, 2)],
    });
    expect(outcome(named)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(named)).toEqual([
      { in: 'body', pointer: '/parcel_photo_ids', rule: 'duplicate' },
    ]);
    // The count of three needs three photos, and two are staged and not released.
    const wanted = await collect(arranged.rider, stop.id, { collected_count: 3 });
    expect(outcome(wanted)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(wanted)).toEqual([
      { in: 'body', pointer: '/parcel_photo_ids', rule: 'parcel_photo_count' },
    ]);
    expect(await recordsOf(stop.id)).toEqual([]);
    expect(await linkedIdsOf(stop.id)).toEqual([]);
    // The two that remain make the short count of two.
    const short = await collect(arranged.rider, stop.id, SHORT);
    expect(short.status, short.text).toBe(200);
    expect(await linkedIdsOf(stop.id)).toEqual(sorted(photos.slice(0, 2)));
  });

  // Break caught: a second release that is an error, a second row or a changed row (the moment), a released photo that is staged again as a new row or that is counted again, and a count of the
  // set that includes the photo again.
  it('is a no-op to release a photo again, and to stage a released photo again: it stays released, and the rows are never changed', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    expect((await release(arranged.rider, stop.id, [at(photos, 2)])).status).toBe(200);
    const before = await releasedOf(stop.id);
    const stagedBefore = await stagedOf(stop.id);

    const again = await release(arranged.rider, stop.id, [at(photos, 2)], randomUUID());
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual({ pickup_stop_id: stop.id, staged_count: 2 });
    const overlapping = await release(arranged.rider, stop.id, [at(photos, 1), at(photos, 2)]);
    expect(overlapping.json()).toEqual({ pickup_stop_id: stop.id, staged_count: 1 });
    expect(await releasedOf(stop.id)).toHaveLength(2);
    // The first release is as it was made: the moment included.
    for (const row of before) expect(await releasedOf(stop.id)).toContainEqual(row);

    // Staging a released photo again changes nothing and leaves it released; a new photo staged beside it is counted.
    const restaged = await stage(arranged.rider, stop.id, [at(photos, 2)]);
    expect(restaged.status, restaged.text).toBe(200);
    expect(restaged.json()).toEqual({ pickup_stop_id: stop.id, staged_count: 1 });
    expect(await stagedOf(stop.id)).toEqual(stagedBefore);
    const [fresh] = await parcelPhotosOf(routes, arranged.rider, stop.id, 1);
    expect((await stage(arranged.rider, stop.id, [fresh])).json()).toEqual({
      pickup_stop_id: stop.id,
      staged_count: 2,
    });
  });

  // Break caught: a replay that releases again (and answers the count as it is now), or another body under the same key accepted, or an operation that needs no key.
  it('replays the stored answer under the same key, another batch under that key is a conflict, and a key is needed', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    const key = randomUUID();

    const first = await release(arranged.rider, stop.id, [at(photos, 0)], key);
    expect(first.json()).toEqual({ pickup_stop_id: stop.id, staged_count: 2 });
    expect((await release(arranged.rider, stop.id, [at(photos, 1)])).json()).toMatchObject({
      staged_count: 1,
    });

    // The answer of the first call as it was, not the count as it is now.
    const replayed = await release(arranged.rider, stop.id, [at(photos, 0)], key);
    expect(replayed.status, replayed.text).toBe(200);
    expect(replayed.json()).toEqual(first.json());
    expect(outcome(await release(arranged.rider, stop.id, [at(photos, 2)], key))).toEqual([
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    ]);
    expect(await releasedOf(stop.id)).toHaveLength(2);

    const none = await arranged.rider.client.post(RELEASE(stop.id), {
      parcel_photo_ids: [at(photos, 2)],
    });
    expect(outcome(none)).toEqual([400, 'VALIDATION_FAILED']);
    expect(
      outcome(await release(arranged.rider, stop.id, [at(photos, 2)], 'k'.repeat(129))),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(await releasedOf(stop.id)).toHaveLength(2);
  });

  // Break caught: a batch of 501, none, an id twice or an id that is not one let through, or a refusal that releases the part of the batch it could read.
  it.each([
    ['501 identifiers', () => Array.from({ length: 501 }, () => randomUUID())],
    ['no identifier', () => []],
    ['a text that is not an identifier', () => [randomUUID(), 'not-a-uuid']],
    ['a number', () => [randomUUID(), 7]],
  ] as const)('refuses %s, with VALIDATION_FAILED, and releases nothing', async (_what, ids) => {
    const arranged = await run();
    const stop = stopAt(arranged);
    await stagedPhotos(arranged, stop.id, 1);
    const response = await release(arranged.rider, stop.id, ids());
    expect(outcome(response)).toEqual([400, 'VALIDATION_FAILED']);
    expect(await releasedOf(stop.id)).toEqual([]);
  });

  it('refuses an identifier named twice in a batch, with the rule duplicate, and a body that is not the schema’s, and releases nothing', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const [a, b] = await stagedPhotos(arranged, stop.id, 2);
    const response = await release(arranged.rider, stop.id, [a, b, a]);
    expect(outcome(response)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(response)).toEqual([
      { in: 'body', pointer: '/parcel_photo_ids', rule: 'duplicate' },
    ]);
    for (const body of [{}, { parcel_photo_ids: a }, { parcel_photo_ids: [a], extra: 1 }]) {
      const refused = await arranged.rider.client.post(RELEASE(stop.id), body, {
        headers: { 'Idempotency-Key': randomUUID() },
      });
      expect(outcome(refused), JSON.stringify(body)).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(await releasedOf(stop.id)).toEqual([]);
  });
});

// AC-SLICE-001-106: only the rider's own staged photo of this stop is released, and the refusal is one answer.
describe('releaseParcelPhotos: only a photo the rider staged for this stop is released, and the refusal is one answer', () => {
  type Bad = (arranged: ArrangedRun, stopId: string) => Promise<string>;
  const cases: readonly (readonly [string, Bad])[] = [
    [
      'a stored photo that was never staged',
      async (arranged, stopId) => at(await parcelPhotosOf(routes, arranged.rider, stopId, 1), 0),
    ],
    [
      "another stop's staged photo",
      async (arranged) => at(await stagedPhotos(arranged, stopAt(arranged, 1).id, 1), 0),
    ],
    [
      "another rider's staged photo",
      async () => {
        const other = await run();
        return at(await stagedPhotos(other, stopAt(other).id, 1), 0);
      },
    ],
    ['a record that does not exist', () => Promise.resolve(randomUUID())],
  ];

  // Break caught: a photo that is not the rider's staged one released (so that a count could be changed by it), a refusal that releases the good photos of the batch, or an answer that tells a
  // rider about a record that is not its own (each refusal is the one EVIDENCE_NOT_STORED).
  it.each(cases)(
    'refuses a batch with %s, with the one answer EVIDENCE_NOT_STORED, and releases none of it',
    async (_name, bad) => {
      const arranged = await run();
      const stop = stopAt(arranged);
      const good = await stagedPhotos(arranged, stop.id, 2);
      const unusable = await bad(arranged, stop.id);

      const response = await release(arranged.rider, stop.id, [...good, unusable]);

      expect(outcome(response)).toEqual([422, 'EVIDENCE_NOT_STORED']);
      expect(await releasedOf(stop.id)).toEqual([]);
      // The good photos are still the rider's to release.
      expect((await release(arranged.rider, stop.id, good)).json()).toEqual({
        pickup_stop_id: stop.id,
        staged_count: 0,
      });
    },
  );
});

// AC-SLICE-001-106: the stop, the run and the count close the release as they close the staging.
describe('releaseParcelPhotos: the stop, the run and the count close the release', () => {
  // Break caught: a release accepted for a stop that is not the rider's, one that does not exist (told apart from the first), or by a caller that is not a rider.
  it('is the assigned rider’s: another rider and a stop that does not exist are one answer, and an officer and a caller with no session never reach it', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const [a] = await stagedPhotos(arranged, stop.id, 1);
    const other = await arrangedRider(routes.kit, routes.admin);

    expect(outcome(await release(other, stop.id, [a]))).toEqual([422, 'NOT_ASSIGNED_RIDER']);
    expect(outcome(await release(arranged.rider, randomUUID(), [a]))).toEqual([
      422,
      'NOT_ASSIGNED_RIDER',
    ]);
    const asOps = await ops.client.post(
      RELEASE(stop.id),
      { parcel_photo_ids: [a] },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(asOps.status).toBeGreaterThanOrEqual(401);
    const anonymous = await routes.kit.client.post(
      RELEASE(stop.id),
      { parcel_photo_ids: [a] },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(anonymous.status).toBe(401);
    expect(await releasedOf(stop.id)).toEqual([]);
  });

  // Break caught: a release accepted for a stop not yet arrived at or already worked, for a run not started or over, each told apart as the staging tells them.
  it('refuses a stop not arrived at, a stop already worked, a run not started and a run that is over, with the answers of the staging', async () => {
    // The stop and the run are judged before the photos, so the identifiers need not be photos of anything.
    const decoy = [randomUUID()];
    const early = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendorA.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 2,
      stopStates: ['PENDING', 'SKIPPED'],
    });
    const notArrived = await release(early.rider, stopAt(early).id, decoy);
    expect(outcome(notArrived)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(notArrived)).toBe('stop_not_arrived');
    const worked = await release(early.rider, stopAt(early, 1).id, decoy);
    expect(outcome(worked)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(worked)).toBe('stop_resolved');

    const dispatched = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendorA.row.organizationId,
      serviceDate: days.today,
      state: 'DISPATCHED',
      stops: 1,
      stopStates: ['PENDING'],
    });
    expect(outcome(await release(dispatched.rider, stopAt(dispatched).id, decoy))).toEqual([
      422,
      'MANIFEST_NOT_STARTED',
    ]);

    const over = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendorA.row.organizationId,
      serviceDate: days.today,
      state: 'COMPLETED',
      stops: 1,
      stopStates: ['ARRIVED'],
    });
    const finished = await release(over.rider, stopAt(over).id, decoy);
    expect(outcome(finished)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(finished)).toBe('run_not_in_progress');

    for (const each of [early, dispatched, over]) {
      for (const stop of each.stops) expect(await releasedOf(stop.id)).toEqual([]);
    }
  });

  // Break caught: a release for a stop Ops let through without photos, whose staged set is attached to nothing.
  it('refuses a release for a stop Ops let through without photos, with the rule parcel_photo_exception, and releases nothing', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 2);
    expect((await authorise(stop.id)).status).toBe(200);

    const response = await release(arranged.rider, stop.id, photos);

    expect(outcome(response)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(response)).toBe('parcel_photo_exception');
    expect(await releasedOf(stop.id)).toEqual([]);
  });

  // Break caught: a photo taken back after the count, so that the staged set and the photos the count attached disagree; a refusal that changes the set.
  it('refuses a release once the stop has its count, with the rule collection_recorded, and the photos are as the count left them', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    expect((await collect(arranged.rider, stop.id, { collected_count: 3 })).status).toBe(200);
    const linked = await linkedIdsOf(stop.id);
    expect(linked).toEqual(sorted(photos));

    const response = await release(arranged.rider, stop.id, [at(photos, 0)]);

    expect(outcome(response)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(response)).toBe('collection_recorded');
    expect(await releasedOf(stop.id)).toEqual([]);
    expect(await linkedIdsOf(stop.id)).toEqual(linked);
  });
});

// AC-SLICE-001-106: the database holds the release for every writer.
describe('the database holds the release for every writer (migration 0198)', () => {
  const insertRelease = (evidenceId: string) =>
    routes.admin.query(`insert into collection_parcel_photo_release (evidence_id) values ($1)`, [
      evidenceId,
    ]);

  // Break caught: a release that a writer can change (to move it to another stop or rider, or to take it back) or remove (to un-release a photo), whoever writes.
  it('keeps a release as it was made: never changed and never removed', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 2);
    expect((await release(arranged.rider, stop.id, [at(photos, 0)])).status).toBe(200);
    const before = await releasedOf(stop.id);

    expect(
      await refusedAs(() =>
        routes.admin.query(
          `update collection_parcel_photo_release set released_at = now() where evidence_id = $1`,
          [at(photos, 0)],
        ),
      ),
    ).toMatchObject({ code: '23514' });
    expect(
      await refusedAs(() =>
        routes.admin.query(
          `update collection_parcel_photo_release set pickup_stop_id = $2 where evidence_id = $1`,
          [at(photos, 0), stopAt(arranged, 1).id],
        ),
      ),
    ).toMatchObject({ code: '23514' });
    expect(
      await refusedAs(() =>
        routes.admin.query(`delete from collection_parcel_photo_release where evidence_id = $1`, [
          at(photos, 0),
        ]),
      ),
    ).toMatchObject({ code: '23514' });
    expect(await releasedOf(stop.id)).toEqual(before);
  });

  // Break caught: the stop, the hub, the rider and the moment of a row taken from the writer, and a stop the writer names that is not the photo's.
  it('derives the stop, the hub, the rider and the moment of a row from the staged photo, whatever the writer names', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const other = stopAt(arranged, 1);
    const photos = await stagedPhotos(arranged, stop.id, 1);
    const stranger = await arrangedRider(routes.kit, routes.admin);

    await routes.admin.query(
      `insert into collection_parcel_photo_release (evidence_id, pickup_stop_id, responsible_hub_id, released_by_rider, released_at)
       values ($1, $2, $3, $4, '2020-01-01T00:00:00Z')`,
      [at(photos, 0), other.id, '00000000-0000-4000-8000-000000000001', stranger.id],
    );

    const [row] = await releasedOf(stop.id);
    expect(row).toMatchObject({
      evidence_id: at(photos, 0),
      pickup_stop_id: stop.id,
      responsible_hub_id: HUB_A,
      released_by_rider: arranged.rider.id,
    });
    expect(row?.released_at.getUTCFullYear()).toBeGreaterThanOrEqual(2026);
    expect(await releasedOf(other.id)).toEqual([]);
  });

  // Break caught: a release of a photo that is not staged (a stored one, one that does not exist), whoever writes: the table's key to the staged photos and the guard's reason.
  it('refuses a photo that is not staged, with the reason EVIDENCE_NOT_STORED', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const [unstaged] = await parcelPhotosOf(routes, arranged.rider, stop.id, 1);

    for (const [name, id] of [
      ['stored and never staged', unstaged],
      ['not there', randomUUID()],
    ] as const) {
      expect(await refusedAs(() => insertRelease(id ?? '')), name).toEqual({
        code: '23514',
        detail: 'reason=EVIDENCE_NOT_STORED',
        hint: undefined,
      });
    }
    expect(await releasedOf(stop.id)).toEqual([]);
  });

  // Break caught: a release for a stop whose count is made, that Ops let through without photos, or whose run is no longer in progress, whoever writes (the service's refusal held by the
  // application alone).
  it('refuses a row for a stop that has its count, for a stop Ops let through without photos and for a run that is over, with the reason and the rule', async () => {
    const counted = await run();
    const countedStop = stopAt(counted);
    const photos = await stagedPhotos(counted, countedStop.id, 3);
    expect((await collect(counted.rider, countedStop.id, { collected_count: 3 })).status).toBe(200);
    expect(await refusedAs(() => insertRelease(at(photos, 0)))).toEqual({
      code: '23514',
      detail: 'reason=STATE_CONFLICT',
      hint: 'rule=collection_recorded',
    });

    const excused = await run();
    const excusedStop = stopAt(excused);
    const mine = await stagedPhotos(excused, excusedStop.id, 1);
    await excusePhotos(routes, excusedStop.id);
    expect(await refusedAs(() => insertRelease(at(mine, 0)))).toEqual({
      code: '23514',
      detail: 'reason=STATE_CONFLICT',
      hint: 'rule=parcel_photo_exception',
    });

    const over = await run();
    const overStop = stopAt(over);
    const last = await stagedPhotos(over, overStop.id, 1);
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `update pickup_manifest set state = 'COMPLETED', completed_at = now(), closed_by_type = 'SYSTEM' where id = $1`,
        [over.manifest.id],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback').catch(() => undefined);
      throw error;
    }
    expect(await refusedAs(() => insertRelease(at(last, 0)))).toEqual({
      code: '23514',
      detail: 'reason=STATE_CONFLICT',
      hint: 'rule=stop_not_arrived',
    });
    for (const stop of [countedStop, excusedStop, overStop]) {
      expect(await releasedOf(stop.id)).toEqual([]);
    }
  });

  // Break caught: a released photo that a writer attaches to a count (the link guard of migration 0108 judged only that the photo was staged), so that the count holds a photo the rider took back.
  it('refuses to attach a released photo to a count, whoever writes, with the reason EVIDENCE_NOT_STORED', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const photos = await stagedPhotos(arranged, stop.id, 3);
    expect((await release(arranged.rider, stop.id, [at(photos, 2)])).status).toBe(200);
    const counted = await collect(arranged.rider, stop.id, SHORT);
    expect(counted.status, counted.text).toBe(200);
    const [record] = await recordsOf(stop.id);
    // A photo of the stop that was never staged: the guard lets the link be made and the count's own deferred check refuses it at the end (no reason of the guard).
    const [control] = await parcelPhotosOf(routes, arranged.rider, stop.id, 1);
    const link = (id: string) =>
      routes.admin.query(
        `insert into collection_parcel_photo (evidence_id, collection_record_id) values ($1, $2)`,
        [id, record?.id],
      );

    expect(await refusedAs(() => link(at(photos, 2)))).toEqual({
      code: '23514',
      detail: 'reason=EVIDENCE_NOT_STORED',
      hint: undefined,
    });
    expect(await refusedAs(() => link(control ?? ''))).toMatchObject({
      code: '23514',
      detail: undefined,
    });
    expect(await linkedIdsOf(stop.id)).toEqual(sorted(photos.slice(0, 2)));
  });

  // Break caught: a release row another rider (or staff, or a vendor) can read, a key other than the count's that reads or writes it, a column other than the photo's that the rider can name, or a
  // rider's right to change or remove what it released.
  it('shows a release to the rider that made it under the key of the count, to nobody else, and lets the rider name nothing but the photo', async () => {
    const arranged = await run();
    const stop = stopAt(arranged);
    const [first, second] = await stagedPhotos(arranged, stop.id, 2);
    if (first === undefined || second === undefined) throw new Error('photos');
    expect((await release(arranged.rider, stop.id, [first])).status).toBe(200);
    const stranger = await arrangedRider(routes.kit, routes.admin);
    const read = `select evidence_id from collection_parcel_photo_release where pickup_stop_id = '${stop.id}'`;

    expect(await asContext(riderContext(arranged.rider.id), read)).toEqual({
      rows: [{ evidence_id: first }],
    });
    // The rows are there for the rider, and for nobody else.
    for (const [who, context] of [
      ['the rider under another key', riderContext(arranged.rider.id, 'pickup.run.execute')],
      ['another rider under the same key', riderContext(stranger.id)],
      ['staff under the key of the count', staffContext(CONFIRM)],
      ['staff under a read key', staffContext('pickup.read')],
      ['a vendor', vendorContext(CONFIRM)],
    ] as const) {
      expect(await asContext(context, read), who).toEqual({ rows: [] });
    }

    // The rider releases the photo and names nothing else: the other columns are the guard's.
    const named = await asContext(
      riderContext(arranged.rider.id),
      `insert into collection_parcel_photo_release (evidence_id, released_by_rider) values ('${second}', '${stranger.id}')`,
    );
    expect('refusal' in named && named.refusal.code).toBe('42501');
    // Nobody else writes one, and the rider changes and removes none.
    for (const [who, context] of [
      ['staff', staffContext(CONFIRM)],
      ['a vendor', vendorContext(CONFIRM)],
      ['another rider', riderContext(stranger.id)],
      ['the rider under another key', riderContext(arranged.rider.id, 'pickup.run.execute')],
    ] as const) {
      const written = await asContext(
        context,
        `insert into collection_parcel_photo_release (evidence_id) values ('${second}')`,
      );
      expect(
        'refusal' in written && ['23514', '42501'].includes(written.refusal.code ?? ''),
        who,
      ).toBe(true);
    }
    for (const statement of [
      `update collection_parcel_photo_release set released_at = now() where evidence_id = '${first}'`,
      `delete from collection_parcel_photo_release where evidence_id = '${first}'`,
    ]) {
      const changed = await asContext(riderContext(arranged.rider.id), statement);
      expect('refusal' in changed && changed.refusal.code, statement).toBe('42501');
    }
    expect(await releasedIdsOf(stop.id)).toEqual([first]);

    // And the rider's own insert, which is what the operation does, works.
    const own = await asContext(
      riderContext(arranged.rider.id),
      `insert into collection_parcel_photo_release (evidence_id) values ('${second}') returning pickup_stop_id, released_by_rider`,
    );
    expect('rows' in own && own.rows).toEqual([
      { pickup_stop_id: stop.id, released_by_rider: arranged.rider.id },
    ]);
  });
});
