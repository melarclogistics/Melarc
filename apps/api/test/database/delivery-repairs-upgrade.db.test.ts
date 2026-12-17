import { randomUUID } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../../src/tools/database/run-migrations.js';
import { MIGRATION_ROLE } from '../../src/tools/database/safety.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { asApplication, doorstepOrders, rowsOf } from './support/doorstep-orders.js';
import { historyBefore } from './support/history-before.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { HUB_A } from './support/staff-routes.js';
import { createTestDatabase } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair pass (migration `0211`), on a database as it was before it: the history to `0210` applied by the real runner, a disputed call,
 * a live marker of a call and a standing approval written by the platform as it was, then the runner. What a persistent database holds must survive
 * the upgrade and be read by the new rules: the dispute held until a recorded resolution, the marker able to end with a replaced rider, the approval
 * untouched, and a second run of the runner changing nothing. (A clean install is every other database test.)
 */
/** The first migration this database is upgraded with, and how many the history holds: every one from it on is applied by the one run of the runner. */
const FIRST_APPLIED_HERE = 211;
const COMMITTED = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith('.sql')).length;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let rider: ArrangedRider;
let order: string;
let runId: string;
let claimId: string;
let approvalId: string;

const riderContext = (who: ArrangedRider): SecurityContext => ({
  principalType: 'RIDER',
  principalId: who.id,
  riderId: who.id,
  sessionId: randomUUID(),
  surface: 'RIDER_ANDROID',
  authorizationKey: 'dispatch.recipient_confirmation.work',
  hubScopeMode: 'SET',
  authorizedHubIds: [HUB_A],
  correlationId: 'repairs-upgrade',
});

beforeAll(async () => {
  // The application as it is now, on a database migrated to before 0211.
  const database = await createTestDatabase({ migrate: false });
  const older = historyBefore(FIRST_APPLIED_HERE);
  try {
    await runMigrations({ url: database.urlFor(MIGRATION_ROLE), folder: older });
  } finally {
    rmSync(older, { recursive: true, force: true });
  }
  routes = await startVendorRoutes({ database });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  [order] = (await doorstepOrders(routes, vendor, days, [
    { name: 'Upgrade One', phone: '+233240700001', address: '1 Upgrade Road', date: days.today },
  ])) as [string];
  const run = await arrangedDeliveryRun(routes.admin, {
    orders: [order],
    date: days.today,
    rider: rider.id,
    released: true,
  });
  runId = run.id;
  // The rider's call that disputes the fee, as migration 0208 took it.
  const [version] = await routes.rows<{ id: string }>(
    `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
    [order],
  );
  rowsOf(
    await asApplication(
      routes,
      riderContext(rider),
      `select * from melarc.record_recipient_call('${order}', 'unreachable', 'FEE_DISPUTED', null, null, null::jsonb, '${version?.id ?? ''}', null, null, null, null, null)`,
    ),
  );
  // A live marker of a call and a standing approval, as the platform as it was holds them.
  claimId = randomUUID();
  await routes.admin.query(
    `insert into recipient_call_claim (id, order_id, responsible_hub_id, claimed_by_actor_type, claimed_by, claimed_at, expires_at)
     values ($1, $2, $3, 'RIDER', $4, now(), now() + interval '10 minutes')`,
    [claimId, order, HUB_A, rider.id],
  );
  approvalId = randomUUID();
  await routes.admin.query(
    `insert into delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by)
     values ($1, $2, $3, $4, $5, $6)`,
    [approvalId, runId, HUB_A, rider.id, days.today, randomUUID()],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

describe('the repair pass on a database that held the platform as it was', () => {
  // Break caught: a migration that fails on what a persistent database holds, that loses a row of it, or that leaves a dispute of before it unheld.
  it('keeps what the database held, holds the dispute until it is resolved and changes nothing when run again', async () => {
    const before = await routes
      .rows<{ n: string }>(`select count(*) as n from melarc.open_disputes(array[$1]::uuid[])`, [
        order,
      ])
      .catch(() => null);
    expect(before).toBeNull();
    const first = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    // Everything the history holds from 0211 on (the repair pass, its close-out and what the slice has built since): the history up to 0210 was applied by the real runner.
    expect(first.applied).toBe(COMMITTED - FIRST_APPLIED_HERE);
    // The dispute of before is held now, and a recorded resolution lifts it.
    const [held] = await routes.rows<{ reasons: string[]; attempt_ids: string[] }>(
      `select reasons, attempt_ids from melarc.open_disputes(array[$1]::uuid[])`,
      [order],
    );
    expect(held?.reasons).toEqual(['FEE_DISPUTED']);
    expect(held?.attempt_ids).toHaveLength(1);
    await routes.admin.query(
      `insert into recipient_dispute_resolution (attempt_id, order_id, responsible_hub_id, resolved_by, note)
       values ($1, $2, $3, $4, 'The vendor and the recipient agreed (fixture)')`,
      [held?.attempt_ids[0], order, HUB_A, randomUUID()],
    );
    expect(
      await routes.rows(`select * from melarc.open_disputes(array[$1]::uuid[])`, [order]),
    ).toEqual([]);
    // The marker of a call keeps its row and may end with the replacement of its rider; the approval stands.
    await routes.admin.query(`update delivery_run set assigned_rider_id = $2 where id = $1`, [
      runId,
      (await arrangedRider(routes.kit, routes.admin, HUB_A)).id,
    ]);
    const [claim] = await routes.rows<{ ended_reason: string | null }>(
      `select ended_reason from recipient_call_claim where id = $1`,
      [claimId],
    );
    expect(claim?.ended_reason).toBe('REASSIGNED');
    const [approval] = await routes.rows<{ state: string; ended_cause: string | null }>(
      `select state, ended_cause from delivery_run_approval where id = $1`,
      [approvalId],
    );
    // The replacement of the rider ends the standing approval, as the writers of a judged fact do.
    expect(approval).toEqual({ state: 'WITHDRAWN', ended_cause: 'RIDER_CHANGED' });
    // Run again, the runner finds nothing to do.
    const second = await runMigrations({ url: routes.database.urlFor(MIGRATION_ROLE) });
    expect(second.applied).toBe(0);
  });
});
