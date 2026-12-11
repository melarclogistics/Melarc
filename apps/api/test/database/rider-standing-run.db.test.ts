import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { collectedRun } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { SESSION_URL } from './support/rider-sign-in.js';
import { actNow, detailOf, eventsOf } from './support/rider-standing.js';
import { variantBundle } from './support/staff-standing.js';
import { arrangeRun, arrangedRider, type ArrangedRun } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, codeOf, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * Responsibility for a run (SLICE-009 Milestone B, D-09-06, worded as accountability by the review of 6 December 2026, finding 4; `AC-RIDER-19`; state-machines.md sections 4.1 and 27) on a real pickup run, against the real application and a real PostgreSQL: **a standing act refuses nothing that records what Melarc physically holds**.
 * A rider with a run in progress is suspended or offboarded like any other; the answer, the record and the event **say** that the rider is responsible for a run in progress and that is all they do (**never that goods are held**: a run just started, with no stop worked, is the rider's to answer for as one with parcels collected is; whether parcels were collected is read from the collection records, and the first describe block below runs the run of no parcel, the last the run with parcels collected); the run, its stops and its custody are exactly as they were; and
 * custody moves **only** by the existing run custody handover, which Ops opens and a replacement rider accepts, after which the first rider is responsible for nothing and the receiver is responsible for the run. The run is arranged as the administrator (`support/runs.ts`: the day of
 * a run in progress cannot be made through its routes on every day of the week) and every act under test is the real route.
 */
const MANIFEST = (id: string) => `${API}/pickup-manifests/${id}`;
const OPEN = (id: string) => `${MANIFEST(id)}/custody-handover`;
const ACCEPT = (id: string) => `${OPEN(id)}/accept`;
const RIDER = (id: string) => `${API}/ops/riders/${id}`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let ops: Actor;
let senior: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const run = (): Promise<ArrangedRun> =>
  arrangeRun(routes.kit, routes.admin, {
    vendorOrganizationId: vendor.row.organizationId,
    serviceDate: days.today,
    state: 'IN_PROGRESS',
  });

/** The facts of a run the standing acts must leave exactly as they were. */
async function factsOf(manifestId: string): Promise<unknown> {
  const manifest = (
    await routes.rows(`select * from pickup_manifest where id = $1`, [manifestId])
  )[0];
  const stops = await routes.rows(
    `select * from pickup_stop where pickup_manifest_id = $1 order by sequence`,
    [manifestId],
  );
  const holder = (
    await routes.rows<{ holder: string | null }>(`select melarc.run_custody_holder($1) as holder`, [
      manifestId,
    ])
  )[0]?.holder;
  const handovers = await routes.rows(
    `select id from run_custody_handover where manifest_id = $1`,
    [manifestId],
  );
  return { manifest, stops, holder, handovers };
}

const holdsRun = async (reader: Actor, riderId: string): Promise<boolean> =>
  detailOf(await reader.client.get(RIDER(riderId))).standing.holds_run_in_progress;

const manifestEtag = async (actor: Actor, id: string): Promise<string> =>
  (await actor.client.get(MANIFEST(id))).header('etag') ?? '';

describe('a standing act on a rider who is responsible for a run in progress, with no stop worked (AC-RIDER-19)', () => {
  // Break caught: a suspension refused because the rider is responsible for a run (the run would be stranded with a rider no one can act on), a run, a stop or a custody that moved because of it, or an answer and a record that do not say the rider is responsible for a run.
  it('suspends the rider all the same, says that it holds a run, and moves nothing of the run', async () => {
    const arranged = await run();
    const id = arranged.rider.id;
    const before = await factsOf(arranged.manifest.id);
    expect(await holdsRun(senior, id)).toBe(true);

    const response = await actNow(senior, id, 'suspend', {
      grounds: 'SAFETY_VIOLATION',
      reason: 'Reported riding without a helmet',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const answered = detailOf(response);
    expect(answered.rider.status).toBe('SUSPENDED');
    // The record names the run to an officer who reads runs (the next tests prove who is told, and of which runs).
    expect(answered.standing).toEqual({
      holds_run_in_progress: true,
      suspension_grounds: 'SAFETY_VIOLATION',
      runs: [
        {
          id: arranged.manifest.id,
          state: 'IN_PROGRESS',
          service_date: days.today,
          assigned_to_rider: true,
        },
      ],
    });
    expect(await holdsRun(ops, id)).toBe(true);
    expect((await eventsOf(routes, id, 'staff.rider.suspended'))[0]?.detail).toMatchObject({
      holds_run_in_progress: true,
    });
    // The run is exactly as it was: nothing moved, no handover opened, no replacement assigned, nobody told.
    expect(await factsOf(arranged.manifest.id)).toEqual(before);
    // The rider's own session ended with the act: the rider cannot work the run on the road.
    const next = await arranged.rider.client.get(SESSION_URL);
    expect([next.status, codeOf(next)]).toEqual([401, 'SESSION_INVALID']);
  });

  // Break caught: an offboarding refused or deferred for a run in progress, or one that takes the run back by itself.
  it('offboards the rider all the same, and the run is still the rider’s to be handed on', async () => {
    const arranged = await run();
    const id = arranged.rider.id;
    const before = await factsOf(arranged.manifest.id);

    const response = await actNow(senior, id, 'offboard', {
      reason: 'Dismissed after a security finding',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(detailOf(response).standing.holds_run_in_progress).toBe(true);
    expect(detailOf(response).rider.status).toBe('OFFBOARDED');
    expect((await eventsOf(routes, id, 'staff.rider.offboarded'))[0]?.detail).toMatchObject({
      holds_run_in_progress: true,
    });
    expect(await factsOf(arranged.manifest.id)).toEqual(before);
  });

  // Break caught: an availability move refused for a run in progress (a rider who is ill on the road must be made unavailable), or one that moves the run.
  it('makes the rider unavailable all the same', async () => {
    const arranged = await run();
    const id = arranged.rider.id;
    const before = await factsOf(arranged.manifest.id);
    const response = await actNow(ops, id, 'availability', {
      status: 'TEMPORARILY_UNAVAILABLE',
      note: 'Taken ill on the road',
    });
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(detailOf(response).standing.holds_run_in_progress).toBe(true);
    expect(await factsOf(arranged.manifest.id)).toEqual(before);
  });

  // Break caught: custody that moves by anything but the existing handover (an act that assigns a replacement, a status that opens one), a handover that cannot be opened on the run of a suspended rider, or a first rider still told it holds a run that has been handed on.
  it('moves custody only by the handover Ops opens and a replacement accepts, after which the first rider is responsible for nothing', async () => {
    const arranged = await run();
    const first = arranged.rider.id;
    const replacement = await arrangedRider(routes.kit, routes.admin);
    expect(
      (
        await actNow(senior, first, 'suspend', {
          grounds: 'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
          reason: 'Missed three runs',
        })
      ).status,
    ).toBe(200);
    expect(await holdsRun(senior, first)).toBe(true);
    expect(await holdsRun(senior, replacement.id)).toBe(false);

    // Ops opens the handover (the existing act): custody is still the suspended rider's until the receiver accepts.
    const opened = await ops.client.post(
      OPEN(arranged.manifest.id),
      {
        to_rider_id: replacement.id,
        note: 'The rider was suspended on the road; the run goes to a colleague',
      },
      { origin: OPS, headers: { 'If-Match': await manifestEtag(ops, arranged.manifest.id) } },
    );
    expect(opened.status, JSON.stringify(opened.json())).toBeLessThan(300);
    expect(await holdsRun(senior, first)).toBe(true);
    expect(await holdsRun(senior, replacement.id)).toBe(false);

    // The replacement accepts (the existing act): custody moves, and only now.
    const accepted: TestResponse = await replacement.client.post(
      ACCEPT(arranged.manifest.id),
      // No stop of this run was worked, so no parcel was collected and the receiver takes none: a count of four here would be a custody record that no collection explains (the case of parcels collected is the last describe block of this file).
      { parcel_count_taken: 0 },
      { headers: { 'If-Match': opened.header('etag') ?? '', 'Idempotency-Key': randomUUID() } },
    );
    expect(accepted.status, JSON.stringify(accepted.json())).toBeLessThan(300);
    expect(await holdsRun(senior, first)).toBe(false);
    expect(await holdsRun(senior, replacement.id)).toBe(true);
    // The suspended rider is still suspended: the handover changed no standing.
    expect(
      (
        await routes.rows<{ status: string }>(`select status from rider_identity where id = $1`, [
          first,
        ])
      )[0]?.status,
    ).toBe('SUSPENDED');
  });

  // Break caught: a version that moves when a run starts or ends (the fact is derived and no part of it), which would make an officer's stale token of a rider who merely began a shift.
  it('does not move the version of the record when the rider’s holding of a run changes', async () => {
    const arranged = await run();
    const id = arranged.rider.id;
    const before = (await senior.client.get(RIDER(id))).header('etag');
    expect(await holdsRun(senior, id)).toBe(true);
    // The run ends (completed by the administrator, past the machine that completes one, as the closing of its last stop would): no row of the rider moves.
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(
        `update pickup_manifest set state = 'COMPLETED', completed_at = now(), closed_by_type = 'SYSTEM' where id = $1`,
        [arranged.manifest.id],
      );
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    expect(await holdsRun(senior, id)).toBe(false);
    expect((await senior.client.get(RIDER(id))).header('etag')).toBe(before);
  });
});

/** The runs the record of a rider names to a reader, in the form the reader is shown them. */
const runsOf = async (reader: Actor, riderId: string) =>
  detailOf(await reader.client.get(RIDER(riderId))).standing.runs;

describe('the runs a rider’s standing leaves for Ops to resolve (AC-RIDER-19)', () => {
  const dispatched = (): Promise<ArrangedRun> =>
    arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'DISPATCHED',
    });

  // Break caught: a run that was dispatched to a rider who then became unable to start it, and that the record of the rider says nothing of (the officer is left to find it among every run of the hub), or one named for a rider who is active and can start it.
  it('names the dispatched run that a rider who is not active cannot start, and names none for a rider who is', async () => {
    const arranged = await dispatched();
    const id = arranged.rider.id;
    // Active: the run is the rider's to start, and there is nothing to resolve.
    expect(await runsOf(senior, id)).toBeUndefined();

    expect(
      outcomeOf(await actNow(ops, id, 'availability', { status: 'TEMPORARILY_UNAVAILABLE' })),
    ).toEqual([200, undefined]);
    const expected = [
      {
        id: arranged.manifest.id,
        state: 'DISPATCHED',
        service_date: days.today,
        assigned_to_rider: true,
      },
    ];
    expect(await runsOf(senior, id)).toEqual(expected);
    // Ops Staff reads the run too (the key of the runs is `pickup.read`, and it is the reader's own).
    expect(await runsOf(ops, id)).toEqual(expected);

    // Back to active: nothing is left to resolve.
    expect(outcomeOf(await actNow(ops, id, 'availability', { status: 'ACTIVE' }))).toEqual([
      200,
      undefined,
    ]);
    expect(await runsOf(senior, id)).toBeUndefined();
  });

  // Break caught: the run named for a suspended or an offboarded rider only (a rider made inactive left out), or a status that moved the run.
  it.each([
    ['made inactive', 'ops', 'availability', { status: 'INACTIVE' }],
    ['suspended', 'senior', 'suspend', { grounds: 'SAFETY_VIOLATION', reason: 'Reported twice' }],
    ['offboarded', 'senior', 'offboard', { reason: 'Left the company' }],
  ] as const)(
    'names the dispatched run of a rider who is %s, and the act moves nothing of the run',
    async (_name, who, which, body) => {
      const arranged = await dispatched();
      const id = arranged.rider.id;
      const before = await factsOf(arranged.manifest.id);
      expect(outcomeOf(await actNow(who === 'ops' ? ops : senior, id, which, body))).toEqual([
        200,
        undefined,
      ]);
      expect(await runsOf(senior, id)).toEqual([
        expect.objectContaining({ id: arranged.manifest.id, state: 'DISPATCHED' }),
      ]);
      // The run is still the rider's, still dispatched, with its stops: nothing was cancelled, handed over or given to another rider.
      expect(await factsOf(arranged.manifest.id)).toEqual(before);
    },
  );

  // Break caught: a run in progress named without its holder's kind (an officer who cannot tell the run the rider is assigned from one handed to them), or a rider who has handed the run on named for them.
  it('names the run a rider is responsible for, whether assigned to them or handed to them, and not the run they handed on', async () => {
    const arranged = await run();
    const first = arranged.rider.id;
    const replacement = await arrangedRider(routes.kit, routes.admin);
    expect(await runsOf(senior, first)).toEqual([
      {
        id: arranged.manifest.id,
        state: 'IN_PROGRESS',
        service_date: days.today,
        assigned_to_rider: true,
      },
    ]);
    expect(await runsOf(senior, replacement.id)).toBeUndefined();

    const opened = await ops.client.post(
      OPEN(arranged.manifest.id),
      { to_rider_id: replacement.id, note: 'The rider was unwell; the run goes to a colleague' },
      { origin: OPS, headers: { 'If-Match': await manifestEtag(ops, arranged.manifest.id) } },
    );
    expect(opened.status, JSON.stringify(opened.json())).toBeLessThan(300);
    const accepted = await replacement.client.post(
      ACCEPT(arranged.manifest.id),
      // No stop of this run was worked, so no parcel was collected and the receiver takes none: a count of four here would be a custody record that no collection explains (the case of parcels collected is the last describe block of this file).
      { parcel_count_taken: 0 },
      { headers: { 'If-Match': opened.header('etag') ?? '', 'Idempotency-Key': randomUUID() } },
    );
    expect(accepted.status, JSON.stringify(accepted.json())).toBeLessThan(300);

    // The run is the replacement's to answer for now, and it is not assigned to them: the record says which.
    expect(await runsOf(senior, first)).toBeUndefined();
    expect(await runsOf(senior, replacement.id)).toEqual([
      {
        id: arranged.manifest.id,
        state: 'IN_PROGRESS',
        service_date: days.today,
        assigned_to_rider: false,
      },
    ]);
  });

  // Break caught: the runs named to a reader whose key does not reach them, or whose hubs do not include the run's: the record of a rider is read by officers who read the rider and not the runs of the hub, and a run is named only to one who may read it, on the server.
  it('names no run to a reader who does not hold the read of runs, nor to one whose hubs do not include the run’s, and still says that the rider holds a run in progress', async () => {
    const arranged = await run();
    const id = arranged.rider.id;
    // A Platform Admin's role without the read of runs: it reads and stands riders and cannot read a run.
    const withoutRuns = await routes.actor(
      await variantBundle(routes.admin, { without: 'pickup.read' }),
      null,
    );
    const detail = detailOf(await withoutRuns.client.get(RIDER(id)));
    expect(detail.standing.holds_run_in_progress).toBe(true);
    expect(detail.standing.runs).toBeUndefined();

    // The run of another hub, held by a rider of this one (arranged as the administrator): the officer of this hub reads the rider and not that hub's runs.
    const elsewhere = await run();
    await routes.admin.query('begin');
    try {
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query(`update pickup_manifest set responsible_hub_id = $2 where id = $1`, [
        elsewhere.manifest.id,
        HUB_B,
      ]);
      await routes.admin.query('commit');
    } catch (error) {
      await routes.admin.query('rollback');
      throw error;
    }
    const seen = detailOf(await senior.client.get(RIDER(elsewhere.rider.id)));
    expect(seen.standing.holds_run_in_progress).toBe(true);
    expect(seen.standing.runs).toBeUndefined();
  });
});

describe('an unavailable rider is given no work (AC-RIDER-17)', () => {
  const draft = (): Promise<ArrangedRun> =>
    arrangeRun(routes.kit, routes.admin, {
      vendorOrganizationId: vendor.row.organizationId,
      serviceDate: days.today,
      state: 'DRAFT',
    });

  // Break caught: a rider made unavailable (or suspended) by the acts of this milestone who can still be sent a run it was assigned or be assigned another: the two refusals judge the rider as it is now (`ACTIVE` and of the hub), so each act must
  // reach them, and the answer is the one the assignment and the dispatch already give.
  it.each([
    ['made inactive', 'availability', { status: 'INACTIVE' }],
    ['made temporarily unavailable', 'availability', { status: 'TEMPORARILY_UNAVAILABLE' }],
    ['suspended', 'suspend', { grounds: 'SAFETY_VIOLATION', reason: 'Reported by two vendors' }],
  ] as const)(
    'a rider %s cannot be sent the run it was assigned, nor be assigned another',
    async (_name, which, body) => {
      const assigned = await draft();
      const another = await draft();
      const actor = which === 'availability' ? ops : senior;
      expect(outcomeOf(await actNow(actor, assigned.rider.id, which, body))).toEqual([
        200,
        undefined,
      ]);

      // The run is sent to its rider only while the rider is active: the dispatch refuses it.
      const sent = await ops.client.post(`${MANIFEST(assigned.manifest.id)}/dispatch`, undefined, {
        origin: OPS,
        headers: { 'If-Match': await manifestEtag(ops, assigned.manifest.id) },
      });
      expect(outcomeOf(sent)).toEqual([422, 'RIDER_UNAVAILABLE']);

      // Another draft run is not given to it.
      const given = await ops.client.post(
        `${MANIFEST(another.manifest.id)}/assign-rider`,
        { rider_id: assigned.rider.id },
        { origin: OPS, headers: { 'If-Match': await manifestEtag(ops, another.manifest.id) } },
      );
      expect(outcomeOf(given)).toEqual([422, 'RIDER_UNAVAILABLE']);
      expect(
        (
          await routes.rows<{ state: string }>(`select state from pickup_manifest where id = $1`, [
            assigned.manifest.id,
          ])
        )[0]?.state,
      ).toBe('DRAFT');
    },
  );
});

describe('a rider who is responsible for a run with parcels collected (AC-RIDER-19; the review of 6 December 2026, finding 4)', () => {
  /** What the rider collected at each stop, in the order of the stops: the collection records, which are where any claim that parcels were collected comes from. */
  const collectionOf = (manifestId: string) =>
    routes.rows<{ declared_count: number; collected_count: number }>(
      `select r.declared_count, r.collected_count
         from collection_record r join pickup_stop s on s.id = r.pickup_stop_id
        where s.pickup_manifest_id = $1 order by s.sequence`,
      [manifestId],
    );
  /** The custody handovers of the run, as the table holds them: the count a receiver declared is the receiver's own record and no collection record. */
  const handoversOf = (manifestId: string) =>
    routes.rows<{
      state: string;
      from_rider_id: string;
      to_rider_id: string;
      parcel_count_taken: number | null;
    }>(
      `select state, from_rider_id, to_rider_id, parcel_count_taken from run_custody_handover where manifest_id = $1 order by id`,
      [manifestId],
    );
  const openHandover = async (arranged: ArrangedRun, receiver: string): Promise<TestResponse> => {
    const opened = await ops.client.post(
      OPEN(arranged.manifest.id),
      {
        to_rider_id: receiver,
        note: 'The rider was suspended on the road; the run goes to a colleague',
      },
      { origin: OPS, headers: { 'If-Match': await manifestEtag(ops, arranged.manifest.id) } },
    );
    expect(opened.status, JSON.stringify(opened.json())).toBeLessThan(300);
    return opened;
  };
  const accept = (
    arranged: ArrangedRun,
    receiver: { client: Actor['client'] },
    opened: TestResponse,
    count: number,
  ): Promise<TestResponse> =>
    receiver.client.post(
      ACCEPT(arranged.manifest.id),
      { parcel_count_taken: count },
      { headers: { 'If-Match': opened.header('etag') ?? '', 'Idempotency-Key': randomUUID() } },
    );

  // Break caught: a standing read that claims more than the record behind it (parcels, goods or counts of the rider's own), a suspension refused because the run holds parcels, a handover that moves responsibility when it is opened and not when it is accepted, and a handover that touches
  // the collection records the rider made.
  it('is suspended all the same and named responsible for the run and nothing more, and a handover accepted with a count moves responsibility only on acceptance, leaving every collection record as the rider made it', async () => {
    const { run: arranged } = await collectedRun(routes, vendor, days, { collected: [3, 2] });
    const first = arranged.rider.id;
    const replacement = await arrangedRider(routes.kit, routes.admin);
    // The claim that parcels are held needs a record, and there are two: the two stops were counted at three and at two.
    const records = await collectionOf(arranged.manifest.id);
    expect(records).toEqual([
      { declared_count: 3, collected_count: 3 },
      { declared_count: 3, collected_count: 2 },
    ]);

    const suspended = await actNow(senior, first, 'suspend', {
      grounds: 'SAFETY_VIOLATION',
      reason: 'Reported riding without a helmet',
    });
    expect(outcomeOf(suspended)).toEqual([200, undefined]);
    const standing = detailOf(suspended).standing;
    // What the read says of the run is who is responsible for it, in the words of its state and its day: no count, no parcel, no goods.
    expect(Object.keys(standing).toSorted()).toEqual([
      'holds_run_in_progress',
      'runs',
      'suspension_grounds',
    ]);
    expect(standing.runs).toEqual([
      {
        id: arranged.manifest.id,
        state: 'IN_PROGRESS',
        service_date: days.today,
        assigned_to_rider: true,
      },
    ]);
    expect(Object.keys(standing.runs?.[0] ?? {}).toSorted()).toEqual([
      'assigned_to_rider',
      'id',
      'service_date',
      'state',
    ]);
    expect(await holdsRun(senior, first)).toBe(true);
    expect(await holdsRun(senior, replacement.id)).toBe(false);

    // Opening the handover moves nothing: the suspended rider is still the one to answer for the run, and the receiver is not.
    const opened = await openHandover(arranged, replacement.id);
    expect(await holdsRun(senior, first)).toBe(true);
    expect(await holdsRun(senior, replacement.id)).toBe(false);
    expect((await handoversOf(arranged.manifest.id)).map((row) => row.state)).toEqual(['PENDING']);

    // The receiver accepts, declaring the parcels taken: **only now** the receiver is responsible, and the first rider is not.
    const accepted = await accept(arranged, replacement, opened, 5);
    expect(accepted.status, JSON.stringify(accepted.json())).toBeLessThan(300);
    expect(await holdsRun(senior, first)).toBe(false);
    expect(await holdsRun(senior, replacement.id)).toBe(true);
    expect(await runsOf(senior, first)).toBeUndefined();
    expect(await runsOf(senior, replacement.id)).toEqual([
      {
        id: arranged.manifest.id,
        state: 'IN_PROGRESS',
        service_date: days.today,
        assigned_to_rider: false,
      },
    ]);
    // The count is the receiver's declaration, in the handover's own row; the collection records are exactly what the rider made.
    expect(await handoversOf(arranged.manifest.id)).toEqual([
      {
        state: 'COMPLETED',
        from_rider_id: first,
        to_rider_id: replacement.id,
        parcel_count_taken: 5,
      },
    ]);
    expect(await collectionOf(arranged.manifest.id)).toEqual(records);
  });

  // Break caught: a custody count taken for a collection (a receiver's declaration that rewrites what was collected, or a collection that is taken from the receiver's count), which would make two different facts one.
  it('keeps the count the receiver declares apart from what was collected: a different count is the receiver’s own record and changes no collection record', async () => {
    const { run: arranged } = await collectedRun(routes, vendor, days, { collected: [3, 2] });
    const replacement = await arrangedRider(routes.kit, routes.admin);
    const records = await collectionOf(arranged.manifest.id);
    expect(
      (
        await actNow(senior, arranged.rider.id, 'suspend', {
          grounds: 'SAFETY_VIOLATION',
          reason: 'Reported twice',
        })
      ).status,
    ).toBe(200);
    const opened = await openHandover(arranged, replacement.id);

    // The receiver counts four of the five the rider collected: the application does not reconcile the two (a count is a custody record of the receiver's own).
    const accepted = await accept(arranged, replacement, opened, 4);
    expect(accepted.status, JSON.stringify(accepted.json())).toBeLessThan(300);
    expect((await handoversOf(arranged.manifest.id))[0]?.parcel_count_taken).toBe(4);
    expect(await collectionOf(arranged.manifest.id)).toEqual(records);
    expect(
      (
        await routes.rows<{ n: string }>(
          `select sum(collected_count)::text as n from collection_record r join pickup_stop s on s.id = r.pickup_stop_id where s.pickup_manifest_id = $1`,
          [arranged.manifest.id],
        )
      )[0]?.n,
    ).toBe('5');
  });

  // Break caught: a run with no stop worked told as one that holds parcels (the case the browser journey walks), or refused its handover for having none: the run is the rider's to answer for, and the receiver takes none.
  it('names a run with no stop worked as the rider’s all the same, and its handover is accepted with a count of none', async () => {
    const arranged = await run();
    const replacement = await arrangedRider(routes.kit, routes.admin);
    expect(await collectionOf(arranged.manifest.id)).toEqual([]);
    expect(await holdsRun(senior, arranged.rider.id)).toBe(true);
    const opened = await openHandover(arranged, replacement.id);
    const accepted = await accept(arranged, replacement, opened, 0);
    expect(accepted.status, JSON.stringify(accepted.json())).toBeLessThan(300);
    expect((await handoversOf(arranged.manifest.id))[0]).toMatchObject({
      state: 'COMPLETED',
      parcel_count_taken: 0,
    });
    expect(await holdsRun(senior, replacement.id)).toBe(true);
    expect(await holdsRun(senior, arranged.rider.id)).toBe(false);
    expect(await collectionOf(arranged.manifest.id)).toEqual([]);
  });
});
