import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { collectedRun } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangeRun, arrangedRider, type ArrangedRider, type ArrangedRun } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, codeOf, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-001, Stage 5, 1c: **an officer closes a run in the hub's name** (`recordHubHandover`, `hub.handover.record`; the Product Owner's decisions D-CL2 of 5 and 8 December 2026,
 * closing OB-S1-48 and OB-S1-59). Against a real PostgreSQL and the real application, each claim:
 *
 * - **A run the hub holds, that collected something**: Senior Ops hands it over in the hub's name, one intake for each collected request, the office's declaration, naming the officer as
 *   its declarant and the rider who gave the parcels to the hub as the one who handed them over; the run is completed with the officer as its closer and the reason it gave; one enhanced
 *   event and the completion are written, and neither carries a count.
 * - **A run whose custody took parcels and that collected nothing**: the system no longer completes it as empty (it waits, in progress), and the officer closes it with what became of them.
 * - **What is refused**, each as the contract says: Ops Staff (no key), another hub, a run whose parcels a rider holds, a body of the wrong case, a reason that is not one, a stale token, a
 *   handover still pending, a run the system is to complete; and a retry replays.
 */
const MANIFEST = (id: string) => `${API}/pickup-manifests/${id}`;
const OPEN = (id: string) => `${MANIFEST(id)}/custody-handover`;
const ACCEPT = (id: string) => `${OPEN(id)}/accept`;
const RECORD = (id: string) => `${MANIFEST(id)}/hub-handover/record`;
const STOP = (id: string) => `${API}/pickup-stops/${id}`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let ops: Actor;
let senior: Actor;
let seniorB: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

// The authenticated API allows 120 calls a minute to a session: each test has officers of its own.
beforeEach(async () => {
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
});

const outcome = (response: TestResponse): [number, string | undefined] => [
  response.status,
  codeOf(response),
];
const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;
const violationsOf = (response: TestResponse): unknown =>
  (response.json() as { details?: { violations?: unknown } }).details?.violations;

const etagOf = async (actor: Actor, id: string): Promise<string> =>
  (await actor.client.get(MANIFEST(id))).header('etag') ?? '';

/** The officer's close, on the run's token as it reads it now unless the test gives another, and on a key of its own unless the test gives one. */
async function record(
  actor: Actor,
  runId: string,
  body: Record<string, unknown>,
  over: { etag?: string; key?: string } = {},
): Promise<TestResponse> {
  const etag = over.etag ?? (await etagOf(actor, runId));
  return actor.client.post(RECORD(runId), body, {
    origin: OPS,
    headers: { 'If-Match': etag, 'Idempotency-Key': over.key ?? randomUUID() },
  });
}

/** The parcels of the run go to the hub: Ops opens a custody handover to the hub and accepts it, with the count taken given. */
async function custodyToTheHub(runId: string, count: number): Promise<void> {
  const opened = await ops.client.post(
    OPEN(runId),
    { to_hub_id: HUB_A, note: 'The rider broke down; the parcels came to the hub' },
    { origin: OPS, headers: { 'If-Match': await etagOf(ops, runId) } },
  );
  expect(opened.status).toBe(200);
  const accepted = await ops.client.post(
    ACCEPT(runId),
    { parcel_count_taken: count },
    {
      origin: OPS,
      headers: { 'If-Match': opened.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
  expect(accepted.status).toBe(200);
}

/** The parcels of the run go to another rider, who accepts them with the count taken given. */
async function custodyToARider(runId: string, rider: ArrangedRider, count: number): Promise<void> {
  const opened = await ops.client.post(
    OPEN(runId),
    { to_rider_id: rider.id, note: 'The rider broke down at the roadside' },
    { origin: OPS, headers: { 'If-Match': await etagOf(ops, runId) } },
  );
  expect(opened.status).toBe(200);
  const accepted = await rider.client.post(
    ACCEPT(runId),
    { parcel_count_taken: count },
    { headers: { 'If-Match': opened.header('etag') ?? '', 'Idempotency-Key': randomUUID() } },
  );
  expect(accepted.status).toBe(200);
}

async function skipAsOps(stopId: string): Promise<void> {
  const etag = (await ops.client.get(STOP(stopId))).header('etag') ?? '';
  const skipped = await ops.client.post(
    `${STOP(stopId)}/skip`,
    { reason_code: 'RUN_CUT_SHORT' },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
  expect(skipped.status).toBe(200);
}

const runRow = (id: string) =>
  routes
    .rows<{
      state: string;
      closed_by_type: string | null;
      closed_by_staff_id: string | null;
      close_reason_snapshot: Record<string, unknown> | null;
      close_outcome: string | null;
      close_note: string | null;
    }>(
      `select state, closed_by_type, closed_by_staff_id, close_reason_snapshot, close_outcome, close_note from pickup_manifest where id = $1`,
      [id],
    )
    .then((rows) => rows[0]);
const intakeRows = (manifestId: string) =>
  routes.rows<{
    id: string;
    pickup_request_id: string;
    handed_over_by: string;
    declared_by_staff_id: string | null;
    rider_declared_count: number;
    prefilled_count: number;
    state: string;
  }>(
    `select id, pickup_request_id, handed_over_by, declared_by_staff_id, rider_declared_count, prefilled_count, state
       from pickup_intake where pickup_manifest_id = $1 order by id`,
    [manifestId],
  );
const events = (code: string, objectId: string) =>
  routes.rows<{
    actor_type: string;
    actor_id: string | null;
    enhanced: boolean;
    reason_code: string | null;
    note: string | null;
    related_ids: Record<string, unknown> | null;
    before_after: Record<string, unknown> | null;
    detail: Record<string, unknown> | null;
  }>(
    `select actor_type, actor_id, enhanced, reason_code, note, related_ids, before_after, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );

/** A run whose every stop was collected (one stop each count given), its parcels then taken to the hub. */
async function hubHeldRun(counts: readonly number[] = [3, 2]): Promise<ArrangedRun> {
  const { run } = await collectedRun(routes, vendor, days, { collected: counts });
  await custodyToTheHub(
    run.manifest.id,
    counts.reduce((sum, each) => sum + each, 0),
  );
  return run;
}

const rowsOf = (run: ArrangedRun, counts: readonly number[]) =>
  run.stops.map((stop, at) => ({
    pickup_request_id: stop.requestId,
    declared_count: counts[at] ?? 0,
  }));

describe('recordHubHandover: a run the hub holds is handed over in the hub’s name (AC-SLICE-001-67)', () => {
  // Break caught: a run the hub holds left with no one who may close it (OB-S1-48); an intake that names no rider, or the officer as the one who handed the parcels over; the office's
  // declaration not kept apart from what the form was pre-filled with; the run closed by anyone but the officer, or without the reason; an event that carries a count.
  it('opens one intake for each collected request, the office’s declaration, and closes the run with the officer and the reason', async () => {
    const run = await hubHeldRun([3, 2]);
    const answer = await record(senior, run.manifest.id, {
      reason_code: 'RIDER_VEHICLE_BREAKDOWN',
      note: 'The motorcycle broke down at Osu; the parcels came in by van',
      rows: rowsOf(run, [3, 1]),
    });

    expect(outcome(answer)).toEqual([201, undefined]);
    const intakes = answer.json() as { id: string; pickup_request_id: string }[];
    expect(intakes.map((intake) => intake.pickup_request_id)).toEqual(
      run.stops.map((stop) => stop.requestId),
    );
    expect(JSON.stringify(intakes)).not.toMatch(/declared_count|prefilled/);

    const stored = await intakeRows(run.manifest.id);
    expect(stored).toHaveLength(2);
    for (const intake of stored) {
      expect(intake).toMatchObject({
        handed_over_by: run.rider.id,
        declared_by_staff_id: senior.identity.id,
        state: 'AWAITING_COUNT',
      });
    }
    // The office declared one parcel where the door count was two: the declaration and the pre-fill are kept apart.
    const second = stored.find((each) => each.pickup_request_id === run.stops[1]?.requestId);
    expect(second).toMatchObject({ rider_declared_count: 1, prefilled_count: 2 });

    expect(await runRow(run.manifest.id)).toEqual({
      state: 'COMPLETED',
      closed_by_type: 'OFFICER',
      closed_by_staff_id: senior.identity.id,
      close_reason_snapshot: {
        reason_code: 'RIDER_VEHICLE_BREAKDOWN',
        label: 'Rider vehicle breakdown',
        attribution: 'MELARC',
      },
      close_outcome: null,
      close_note: 'The motorcycle broke down at Osu; the parcels came in by van',
    });
    const read = (await senior.client.get(MANIFEST(run.manifest.id))).json() as {
      closed_by?: unknown;
    };
    expect(read.closed_by).toEqual({
      kind: 'OFFICER',
      staff_id: senior.identity.id,
      reason_code: 'RIDER_VEHICLE_BREAKDOWN',
    });

    const recorded = await events('hub.handover.recorded', run.manifest.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      actor_type: 'STAFF',
      actor_id: senior.identity.id,
      enhanced: true,
      reason_code: 'RIDER_VEHICLE_BREAKDOWN',
      note: 'The motorcycle broke down at Osu; the parcels came in by van',
      related_ids: {
        pickup_manifest_id: run.manifest.id,
        intake_ids: stored.map((intake) => intake.id).toSorted(),
      },
      detail: { intakes_opened: 2 },
    });
    // The change it records is the run's (audit.md section 6), and no count.
    expect(recorded[0]?.before_after).toEqual({
      state: { before: 'IN_PROGRESS', after: 'COMPLETED' },
      closed_by: { before: null, after: 'OFFICER' },
    });
    expect(JSON.stringify(recorded)).not.toMatch(/declared_count|prefilled|"3"|"1"/);
    const completed = await events('pickup.manifest.completed', run.manifest.id);
    expect(completed.at(-1)).toMatchObject({
      actor_id: senior.identity.id,
      related_ids: { staff_id: senior.identity.id },
      detail: { completed_by: 'OFFICER', cause: 'OFFICE_CLOSE' },
    });
  });

  // Break caught: a retry that closes twice or opens a second set, or a key reused for another body that is answered as the first.
  it('replays a retry with the same key, and refuses the key for another body', async () => {
    const run = await hubHeldRun([3]);
    const key = randomUUID();
    const etag = await etagOf(senior, run.manifest.id);
    const body = { reason_code: 'RIDER_UNREACHABLE', rows: rowsOf(run, [3]) };
    const first = await record(senior, run.manifest.id, body, { etag, key });
    const again = await record(senior, run.manifest.id, body, { etag, key });
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(await intakeRows(run.manifest.id)).toHaveLength(1);
    const other = await record(
      senior,
      run.manifest.id,
      { ...body, reason_code: 'RIDER_UNWELL_OR_INJURED' },
      { etag, key },
    );
    expect(outcome(other)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  });
});

describe('recordHubHandover: what is refused (AC-SLICE-001-67)', () => {
  // Break caught: the act open to Ops Staff (the key is Senior Ops's and the Platform Admin's), or to the Senior Ops of another hub.
  it('is PERMISSION_DENIED for Ops Staff and HUB_SCOPE_VIOLATION for the Senior Ops of another hub', async () => {
    const run = await hubHeldRun([3]);
    const body = { reason_code: 'RIDER_UNREACHABLE', rows: rowsOf(run, [3]) };
    expect(outcome(await record(ops, run.manifest.id, body))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcome(await record(seniorB, run.manifest.id, body, { etag: '"x"' }))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');
  });

  // Break caught: the office closing a run whose parcels a rider still holds (the rider hands them over), or a run with a stop still to be worked.
  it('refuses a run whose parcels a rider holds, and a run with a stop still to be worked', async () => {
    const { run } = await collectedRun(routes, vendor, days, { collected: [3] });
    const held = await record(senior, run.manifest.id, {
      reason_code: 'RIDER_UNREACHABLE',
      rows: rowsOf(run, [3]),
    });
    expect(outcome(held)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(held)).toBe('rider_holds_parcels');

    const working = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 2,
    });
    await custodyToTheHub(working.manifest.id, 1);
    const open = await record(senior, working.manifest.id, {
      reason_code: 'RIDER_UNREACHABLE',
      outcome: 'NO_PARCELS',
    });
    expect(outcome(open)).toEqual([422, 'STOPS_UNRESOLVED']);
  });

  // Break caught: a body of the other case taken (an outcome on a run that collected something), rows that are not the collected requests, a reason that is not one, a stale token.
  it('refuses an outcome on a run that collected something, rows that are not the collected requests, a missing or unknown reason, and a stale token', async () => {
    const run = await hubHeldRun([3, 2]);
    const rows = rowsOf(run, [3, 2]);
    const withOutcome = await record(senior, run.manifest.id, {
      reason_code: 'RIDER_UNREACHABLE',
      rows,
      outcome: 'NO_PARCELS',
    });
    expect(outcome(withOutcome)).toEqual([400, 'VALIDATION_FAILED']);
    expect(violationsOf(withOutcome)).toEqual([
      { in: 'body', pointer: '/outcome', rule: 'something_collected' },
    ]);
    const missing = await record(senior, run.manifest.id, {
      reason_code: 'RIDER_UNREACHABLE',
      rows: rows.slice(0, 1),
    });
    expect(outcome(missing)).toEqual([400, 'VALIDATION_FAILED']);
    expect(JSON.stringify(violationsOf(missing))).toContain('"rule":"missing"');
    expect(outcome(await record(senior, run.manifest.id, { rows }))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcome(await record(senior, run.manifest.id, { reason_code: 'NOT_A_REASON', rows })),
    ).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect(
      outcome(
        await record(senior, run.manifest.id, {
          reason_code: 'RUN_CLOSED_FOR_ANOTHER_REASON',
          rows,
        }),
      ),
    ).toEqual([422, 'REASON_REQUIRED']);
    expect(
      outcome(
        await record(
          senior,
          run.manifest.id,
          { reason_code: 'RIDER_UNREACHABLE', rows },
          { etag: '"stale"' },
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');
    expect(await intakeRows(run.manifest.id)).toHaveLength(0);
  });
});

describe('a run whose custody took parcels and that collected nothing waits for the officer (AC-SLICE-001-78, OB-S1-59)', () => {
  // Break caught: the system completing as empty a run whose custody was taken with parcels (the journey of 3 November 2026: a count of three, then every stop skipped, the run closed
  // as one that collected nothing); the officer's close of it without what became of the parcels, or with rows; the close of a run the system is to complete.
  it('is left in progress by the system, and closed by the officer with what became of the parcels', async () => {
    const run = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 2,
    });
    const second = await arrangedRider(routes.kit, routes.admin);
    await custodyToARider(run.manifest.id, second, 3);
    for (const stop of run.stops) await skipAsOps(stop.id);
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');
    expect(await events('pickup.manifest.completed', run.manifest.id)).toEqual([]);

    const noOutcome = await record(senior, run.manifest.id, { reason_code: 'CUSTODY_COUNT_WRONG' });
    expect(violationsOf(noOutcome)).toEqual([
      { in: 'body', pointer: '/outcome', rule: 'required' },
    ]);
    const withRows = await record(senior, run.manifest.id, {
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'NO_PARCELS',
      rows: rowsOf(run, [1, 1]),
    });
    expect(violationsOf(withRows)).toEqual([
      { in: 'body', pointer: '/rows', rule: 'nothing_collected' },
    ]);

    const closed = await record(senior, run.manifest.id, {
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'PARCELS_MISSING',
    });
    expect(outcome(closed)).toEqual([201, undefined]);
    expect(closed.json()).toEqual([]);
    expect(await runRow(run.manifest.id)).toMatchObject({
      state: 'COMPLETED',
      closed_by_type: 'OFFICER',
      closed_by_staff_id: senior.identity.id,
      close_outcome: 'PARCELS_MISSING',
    });
    const recorded = (await events('hub.handover.recorded', run.manifest.id))[0];
    expect(recorded).toMatchObject({
      related_ids: { pickup_manifest_id: run.manifest.id, intake_ids: [] },
      detail: { intakes_opened: 0, outcome: 'PARCELS_MISSING' },
    });
    expect(recorded?.before_after).toEqual({
      state: { before: 'IN_PROGRESS', after: 'COMPLETED' },
      closed_by: { before: null, after: 'OFFICER' },
      close_outcome: { before: null, after: 'PARCELS_MISSING' },
    });
    const read = (await senior.client.get(MANIFEST(run.manifest.id))).json() as {
      closed_by?: unknown;
    };
    expect(read.closed_by).toEqual({
      kind: 'OFFICER',
      staff_id: senior.identity.id,
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'PARCELS_MISSING',
    });
  });

  // Break caught: a rider who received the run from another receiver, and took none, completing it as empty in its acceptance because its own reading of the custody table shows it only
  // the handovers it is a party to, and not the earlier one that took parcels ("whichever party took it", D-CL2): the database must answer that fact as one, whoever asks.
  it('waits however far down the chain the parcels were taken: a later receiver that takes none does not complete it', async () => {
    const run = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 1,
    });
    const second = await arrangedRider(routes.kit, routes.admin);
    const third = await arrangedRider(routes.kit, routes.admin);
    await custodyToARider(run.manifest.id, second, 3);
    await skipAsOps(run.stops[0]?.id ?? '');
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');

    // The second rider hands the run on, and the third, who is no party to the first handover, takes none.
    await custodyToARider(run.manifest.id, third, 0);
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');
    expect(await events('pickup.manifest.completed', run.manifest.id)).toEqual([]);

    const closed = await record(senior, run.manifest.id, {
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'PARCELS_MISSING',
    });
    expect(outcome(closed)).toEqual([201, undefined]);
    expect((await runRow(run.manifest.id))?.state).toBe('COMPLETED');
  });

  // Break caught: the office closing a run that collected nothing and whose custody took no parcels, which the system completes (a run left in progress here as the administrator can).
  it('refuses a run that collected nothing and whose custody took no parcels', async () => {
    const run = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 1,
      stopStates: ['SKIPPED'],
    });
    const nothing = await record(senior, run.manifest.id, {
      reason_code: 'CUSTODY_COUNT_WRONG',
      outcome: 'NO_PARCELS',
    });
    expect(outcome(nothing)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(nothing)).toBe('nothing_to_close');
  });
});

describe('getHubHandoverForm: what the officer’s close is pre-filled with', () => {
  const crossings = (actorId: string, runId: string) =>
    routes.rows<{ object_type: string; responsible_hub_id: string }>(
      `select object_type, responsible_hub_id from audit_event
        where event_code = 'auth.hub_boundary.crossed' and actor_id = $1 and object_id = $2`,
      [actorId, runId],
    );

  // Break caught: a form pre-filled with what the run did not collect (a declared count, a custody count, a stop not collected), a row missing or doubled, or rows in an order the
  // next read would not repeat; and a read that writes, or tells its reader nothing of a crossing.
  it('names each collected request with the count its collection recorded, in the order of the requests, and writes nothing for a reader of the run’s own hub', async () => {
    const run = await hubHeldRun([3, 2]);
    const read = await senior.client.get(RECORD(run.manifest.id));
    expect(outcome(read)).toEqual([200, undefined]);
    const expected = run.stops
      .map((stop, at) => ({ pickup_request_id: stop.requestId, collected_count: [3, 2][at] }))
      .toSorted((left, right) => (left.pickup_request_id < right.pickup_request_id ? -1 : 1));
    expect(read.json()).toEqual({ rows: expected });
    // The custody count (five taken to the hub) is a record of custody and pre-fills nothing.
    expect(JSON.stringify(read.json())).not.toMatch(/"collected_count":5/);
    expect(await crossings(senior.identity.id, run.manifest.id)).toEqual([]);
    expect(await intakeRows(run.manifest.id)).toEqual([]);
    expect((await runRow(run.manifest.id))?.state).toBe('IN_PROGRESS');
  });

  // Break caught: a run that collected nothing given rows to declare.
  it('has no rows for a run that collected nothing', async () => {
    const run = await arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'IN_PROGRESS',
      stops: 2,
      stopStates: ['SKIPPED', 'FAILED'],
    });
    expect((await senior.client.get(RECORD(run.manifest.id))).json()).toEqual({ rows: [] });
  });

  // Break caught: the form read by a holder of no such key, at another hub, or for a run that does not exist as one that does; a reader of every hub not recorded crossing into it.
  it('is refused to Ops Staff and another hub, tells a missing run apart, and records a reader of every hub crossing into the run’s', async () => {
    const run = await hubHeldRun([1]);
    expect(outcome(await ops.client.get(RECORD(run.manifest.id)))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcome(await seniorB.client.get(RECORD(run.manifest.id)))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcome(await senior.client.get(RECORD(randomUUID())))).toEqual([404, 'NOT_FOUND']);
    expect(outcome(await senior.client.get(RECORD('not-a-uuid')))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);

    const admin = await routes.platformAdmin();
    expect(outcome(await admin.client.get(RECORD(run.manifest.id)))).toEqual([200, undefined]);
    expect(await crossings(admin.identity.id, run.manifest.id)).toEqual([
      { object_type: 'PickupManifest', responsible_hub_id: HUB_A },
    ]);
  });
});
