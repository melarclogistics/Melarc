import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { builtBefore, type Built } from './support/history-before.js';
import { insertManifest, insertStop, manifestRow, stopRow } from './support/manifests.js';
import { ARRANGER, insertPickupRequest, pickupRequestRow } from './support/pickups.js';
import { insertRider, riderRow } from './support/riders.js';
import { HUB_A } from './support/rls-fixture.js';
import { insertVendor, vendorRow } from './support/vendors.js';

/**
 * The upgrade to migration 0178 (Stage 5 of the plan to close SLICE-001, 1a; D-CL4 and D-CL13): who closed a run and when a run was cancelled, given to the runs a database held before
 * they were stored. A fresh test database holds no such run, so this builds the database the way a persistent one was before the migration (the history through 0176, applied by the
 * real runner), writes the runs as the application had left them, and takes it through the upgrade. Each claim:
 *
 * - **A completed run that collected something was closed by its custody holder** (here its assigned rider, as no custody handover moved it), and **one that collected nothing by the
 *   system**: the rule the completion follows, read from the run's own stops.
 * - **A cancelled run is given the moment of its cancellation's event** in the ledger, and **one with no event keeps none**: nothing is invented.
 * - **A run in neither state is left as it was.**
 * - **What stays is the guard as it is meant to stay**: a cancellation without its moment is refused, a completed run is frozen again, and no policy made for the backfill is left.
 */
const UPGRADE_FROM = 178;

let built: Built;
const runs = {
  collected: randomUUID(),
  nothing: randomUUID(),
  cancelledWithEvent: randomUUID(),
  cancelledWithout: randomUUID(),
  inProgress: randomUUID(),
  draft: randomUUID(),
};
let rider = '';
const CANCELLED_AT = '2026-11-03T12:34:56.789Z';

async function completedRun(id: string, assignedRiderId: string): Promise<void> {
  // The columns of the run as migration 0176 left them: who closed it was not stored.
  await built.admin.query(
    `insert into pickup_manifest (id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, started_at, completed_at, created_by)
     values ($1, $2, $3, '2026-11-03', 'COMPLETED', $4, '2026-11-02T10:00:00Z', '2026-11-02T11:00:00Z', '2026-11-03T08:00:00Z', '2026-11-03T17:00:00Z', $5)`,
    [id, manifestRow(HUB_A).code, HUB_A, assignedRiderId, ARRANGER],
  );
}

beforeAll(async () => {
  built = await builtBefore(UPGRADE_FROM);
  const { admin } = built;
  const vendor = await insertVendor(admin, vendorRow({ hubId: HUB_A }));
  const request = async (): Promise<string> =>
    (
      await insertPickupRequest(
        admin,
        pickupRequestRow(vendor.organizationId, HUB_A, { state: 'CONFIRMED' }),
      )
    ).id;
  rider = (await insertRider(admin, riderRow({ hubId: HUB_A }))).id;

  await completedRun(runs.collected, rider);
  await insertStop(
    admin,
    stopRow({ id: runs.collected, hubId: HUB_A }, await request(), 1, { state: 'COLLECTED' }),
  );
  await insertStop(
    admin,
    stopRow({ id: runs.collected, hubId: HUB_A }, await request(), 2, { state: 'FAILED' }),
  );

  await completedRun(runs.nothing, rider);
  await insertStop(
    admin,
    stopRow({ id: runs.nothing, hubId: HUB_A }, await request(), 1, { state: 'FAILED' }),
  );
  await insertStop(
    admin,
    stopRow({ id: runs.nothing, hubId: HUB_A }, await request(), 2, { state: 'SKIPPED' }),
  );

  await insertManifest(
    admin,
    manifestRow(HUB_A, { id: runs.cancelledWithEvent, state: 'CANCELLED' }),
  );
  await admin.query(
    `insert into audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, object_type, object_id, correlation_id, responsible_hub_id, previous_state,
                              resulting_state, related_ids, detail, outcome, enhanced, serialisation_version)
     values (gen_random_uuid(), 'pickup.manifest.cancelled', $1, 'STAFF', gen_random_uuid(), 'OPS_PORTAL', 'PickupManifest', $2, 'run-custody-facts-upgrade', $3, 'DRAFT',
             'CANCELLED', '{}'::jsonb, '{}'::jsonb, 'SUCCEEDED', false, 1)`,
    [CANCELLED_AT, runs.cancelledWithEvent, HUB_A],
  );
  await insertManifest(
    admin,
    manifestRow(HUB_A, { id: runs.cancelledWithout, state: 'CANCELLED' }),
  );
  await insertManifest(
    admin,
    manifestRow(HUB_A, { id: runs.inProgress, state: 'IN_PROGRESS', assignedRiderId: rider }),
  );
  await insertManifest(admin, manifestRow(HUB_A, { id: runs.draft }));

  await runMigrations({ url: built.target.urlFor(MIGRATION_ROLE), folder: MIGRATIONS_FOLDER });
}, 240_000);

afterAll(async () => {
  await built.done();
});

const factsOf = async (id: string) =>
  (
    await built.admin.query<{
      closed_by_type: string | null;
      closed_by_rider_id: string | null;
      cancelled_at: Date | null;
    }>(
      `select closed_by_type, closed_by_rider_id, cancelled_at from pickup_manifest where id = $1`,
      [id],
    )
  ).rows[0];

const refusalOf = async (text: string, values: unknown[]): Promise<string> => {
  try {
    await built.admin.query(text, values);
    return 'accepted';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe('the upgrade to migration 0178: who closed a run, and when a run was cancelled', () => {
  // Break caught: a run that collected given to the system, or one that collected nothing given to a rider; the rider who closed it not the one who held its parcels.
  it('gives a completed run that collected its custody holder, and one that collected nothing the system', async () => {
    expect(await factsOf(runs.collected)).toEqual({
      closed_by_type: 'RIDER',
      closed_by_rider_id: rider,
      cancelled_at: null,
    });
    expect(await factsOf(runs.nothing)).toEqual({
      closed_by_type: 'SYSTEM',
      closed_by_rider_id: null,
      cancelled_at: null,
    });
  });

  // Break caught: a moment invented for a cancellation the ledger does not hold, or the ledger's moment not taken.
  it('gives a cancelled run the moment of its cancellation’s event, and none to one with no event', async () => {
    expect((await factsOf(runs.cancelledWithEvent))?.cancelled_at?.toISOString()).toBe(
      CANCELLED_AT,
    );
    expect((await factsOf(runs.cancelledWithout))?.cancelled_at).toBeNull();
  });

  // Break caught: the backfill reaching a run that was neither completed nor cancelled.
  it('leaves a run in progress and a draft as they were', async () => {
    for (const id of [runs.inProgress, runs.draft]) {
      expect(await factsOf(id)).toEqual({
        closed_by_type: null,
        closed_by_rider_id: null,
        cancelled_at: null,
      });
    }
  });

  // Break caught: the backfill's guard left in place (a frozen run that can still be given facts), a cancellation accepted without its moment, or a policy of the backfill left
  // behind for a seed context to use.
  it('leaves the guard as it stays and no policy of the backfill', async () => {
    expect(
      await refusalOf(`update pickup_manifest set state = 'CANCELLED' where id = $1`, [runs.draft]),
    ).toMatch(/cancelled with the moment of its cancellation/);
    expect(
      await refusalOf(
        `update pickup_manifest set closed_by_type = 'SYSTEM', closed_by_rider_id = null where id = $1`,
        [runs.collected],
      ),
    ).toMatch(/frozen/);
    const left = await built.admin.query(
      `select policyname from pg_policies where policyname like '%custody_facts_backfill%'`,
    );
    expect(left.rows).toEqual([]);
  });
});
