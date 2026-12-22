import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * SLICE-002, task C4: the check-in of the day, the shared motorcycle and its reports (openapi.yaml `recordRiderReadiness`, `listRiderReadiness`,
 * `reportMotorcycleIssue`, `clearMotorcycleForService`; the owner's rounds R3 §3.2 and R4 §4.4.1). One live allocation for a bike and one for a
 * rider; a change of bike is a substitution only an authorised officer makes; a reported bike is blocked at once and only Senior Ops clears it.
 */
let routes: VendorRoutes;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let outsider: Actor;
let finance: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  outsider = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, null);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const aRider = (): Promise<ArrangedRider> => arrangedRider(routes.kit, routes.admin, HUB_A);

interface Readiness {
  readonly rider_id: string;
  readonly status: string | null;
  readonly motorcycle: {
    readonly registration: string;
    readonly serviceable: boolean | null;
    readonly blocked: boolean;
  } | null;
  readonly ready: boolean;
  readonly failures: readonly string[];
}
interface Report {
  readonly id: string;
  readonly registration: string;
  readonly cleared_at: string | null;
  readonly etag?: string;
}

const code = (response: TestResponse): [number, string | undefined] => [
  response.status,
  (response.json() as { code?: string }).code,
];
const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

const READINESS = (riderId: string): string => `${API}/riders/${riderId}/readiness`;
const REPORTS = `${API}/motorcycle-reports`;

const staffCheckIn = (
  actor: Actor,
  riderId: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
) =>
  actor.client.put(
    READINESS(riderId),
    { service_date: days.today, status: 'CHECKED_IN', ...body },
    { origin: OPS, headers: { 'Idempotency-Key': key } },
  );
const riderCheckIn = (
  rider: ArrangedRider,
  body: Record<string, unknown>,
  riderId: string = rider.id,
) =>
  rider.client.put(
    READINESS(riderId),
    { service_date: days.today, status: 'CHECKED_IN', ...body },
    { headers: { 'Idempotency-Key': randomUUID() } },
  );

let plate = 1000;
const nextPlate = (): string => `GR-${String((plate += 1))}-26`;
const normal = (registration: string): string => registration.replace(/[^A-Z0-9]/g, '');

const liveBikes = async (riderId: string) =>
  routes.rows<{ registration: string }>(
    `select registration from motorcycle_allocation where rider_id = $1 and released_at is null`,
    [riderId],
  );

const readinessOf = async (riderId: string): Promise<Readiness> => {
  const response = await officer.client.get(
    `${API}/rider-readiness?service_date=${days.today}&page_size=100`,
  );
  expect(response.status, response.text).toBe(200);
  const found = (response.json() as { items: Readiness[] }).items.find(
    (item) => item.rider_id === riderId,
  );
  if (found === undefined) throw new Error('the rider is not listed');
  return found;
};

describe('the check-in of the day and the bike of the pool', () => {
  // Break caught: a check-in that leaves no bike, a registration kept as typed, or a rider ready without the manual check.
  it('records the rider’s own check-in and takes the bike it names, ready once checked', async () => {
    const rider = await aRider();
    const spare = nextPlate();
    const unchecked = await riderCheckIn(rider, { motorcycle_registration: spare });
    expect(unchecked.status, unchecked.text).toBe(200);
    expect(unchecked.json()).toMatchObject({
      rider_id: rider.id,
      motorcycle: { registration: normal(spare), serviceable: null, blocked: false },
      ready: false,
      failures: ['motorcycle_not_checked'],
    });
    const checked = await riderCheckIn(rider, { motorcycle_serviceable: true });
    expect(checked.json()).toMatchObject({ ready: true, failures: [] });
    expect(await liveBikes(rider.id)).toEqual([{ registration: normal(spare) }]);
  });

  // Break caught: the verdict missing a failure, or a rider with nothing reported ready.
  it('names every failure of a rider with no check-in and no bike', async () => {
    const rider = await aRider();
    expect((await readinessOf(rider.id)).failures).toEqual(['not_checked_in', 'no_motorcycle']);
  });

  // Break caught: one bike held by two riders, a race between two riders for one spare, or a bike kept overnight given out again.
  // AC-SLICE-002-53: clause: one motorcycle serves one rider, across days.
  it('gives one bike to one rider, across the day too', async () => {
    const [first, second, third] = [await aRider(), await aRider(), await aRider()];
    const spare = nextPlate();
    const raced = await Promise.all([
      riderCheckIn(first, { motorcycle_registration: spare }),
      riderCheckIn(second, { motorcycle_registration: spare }),
    ]);
    expect(raced.map((response) => response.status).toSorted()).toEqual([200, 409]);
    const kept = nextPlate();
    await routes.admin.query(
      `insert into motorcycle_allocation (id, registration, rider_id, responsible_hub_id, allocated_on, allocated_by_actor_type, allocated_by)
       values ($1, $2, $3, $4, $5::date - 1, 'RIDER', $3)`,
      [randomUUID(), normal(kept), third.id, HUB_A, days.today],
    );
    const fourth = await aRider();
    const overnight = await staffCheckIn(officer, fourth.id, { motorcycle_registration: kept });
    expect(code(overnight)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(overnight)).toBe('motorcycle_held');
  });

  // Break caught: a change of bike made by the rider or by an officer without the key, or slipped past as a return and a new issue.
  // AC-SLICE-002-53: clause: a substitution is an officer’s act.
  it('takes a change of bike only from an officer who may substitute, and never from the rider', async () => {
    const rider = await aRider();
    const [first, second] = [nextPlate(), nextPlate()];
    expect((await riderCheckIn(rider, { motorcycle_registration: first })).status).toBe(200);
    const byRider = await riderCheckIn(rider, { motorcycle_registration: second });
    expect(code(byRider)).toEqual([403, 'PERMISSION_DENIED']);
    const byOfficer = await staffCheckIn(officer, rider.id, { motorcycle_registration: second });
    expect(code(byOfficer)).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    const riderReturns = await riderCheckIn(rider, { motorcycle_registration: null });
    expect(code(riderReturns)).toEqual([403, 'PERMISSION_DENIED']);
    // Returned by an officer and another issued the same day is still a substitution.
    expect((await staffCheckIn(officer, rider.id, { motorcycle_registration: null })).status).toBe(
      200,
    );
    expect(
      code(await staffCheckIn(officer, rider.id, { motorcycle_registration: second })),
    ).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    const substituted = await staffCheckIn(senior, rider.id, {
      motorcycle_registration: second,
      motorcycle_serviceable: true,
    });
    expect(substituted.status, substituted.text).toBe(200);
    expect(substituted.json()).toMatchObject({
      ready: true,
      motorcycle: { registration: normal(second) },
    });
    const history = await routes.rows<{ registration: string; release_reason: string | null }>(
      `select registration, release_reason from motorcycle_allocation where rider_id = $1 order by allocated_at`,
      [rider.id],
    );
    expect(history).toEqual([
      { registration: normal(first), release_reason: 'RETURNED' },
      { registration: normal(second), release_reason: null },
    ]);
  });

  // Break caught: another rider's record written by a rider, another hub's rider reached, or a check-in of another day.
  it('keeps a rider to its own record, the officer to its hubs and the day to today', async () => {
    const [rider, other] = [await aRider(), await aRider()];
    expect(code(await riderCheckIn(rider, {}, other.id))).toEqual([404, 'NOT_FOUND']);
    expect(code(await staffCheckIn(outsider, rider.id, {}))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await staffCheckIn(finance, rider.id, {})).status).toBe(403);
    const tomorrow = await staffCheckIn(officer, rider.id, { service_date: days.nextDay });
    expect(code(tomorrow)).toEqual([422, 'SERVICE_DATE_NOT_PERMITTED']);
  });
});

describe('a reported motorcycle', () => {
  const report = (caller: Actor | ArrangedRider, registration: string) =>
    caller.client.post(
      REPORTS,
      {
        motorcycle_registration: registration,
        reference: 'ACC-INC-1',
        description: 'The rear brake does not hold',
      },
      {
        ...('identity' in caller ? { origin: OPS } : {}),
        headers: { 'Idempotency-Key': randomUUID() },
      },
    );
  const clear = (caller: Actor, id: string, etag: string) =>
    caller.client.post(
      `${REPORTS}/${id}/clear`,
      { reason: 'Brake replaced and road tested' },
      { origin: OPS, headers: { 'If-Match': etag } },
    );

  // Break caught: a report that does not block at once, a substitute that clears it, or a clearance by anyone but Senior Ops.
  // AC-SLICE-002-53: clause: a reported motorcycle is blocked at once and cleared only by Senior Ops.
  // AC-SLICE-002-20: clause: a reported motorcycle is blocked at once (the manual report).
  it('blocks the bike at once, is not cleared by a substitute, and only by Senior Ops', async () => {
    const rider = await aRider();
    const [bike, spare] = [nextPlate(), nextPlate()];
    await riderCheckIn(rider, { motorcycle_registration: bike, motorcycle_serviceable: true });
    expect(code(await report(await aRider(), bike))).toEqual([404, 'NOT_FOUND']);
    const reported = await report(rider, bike);
    expect(reported.status, reported.text).toBe(201);
    const made = reported.json() as Report;
    const etag = reported.header('etag') ?? '';
    expect(made).toMatchObject({ registration: normal(bike), cleared_at: null });
    expect((await readinessOf(rider.id)).failures).toEqual(['motorcycle_reported']);
    // Another rider cannot take the blocked bike, held or not.
    const elsewhere = await staffCheckIn(senior, (await aRider()).id, {
      motorcycle_registration: bike,
    });
    expect(code(elsewhere)).toEqual([422, 'NO_SERVICEABLE_MOTORCYCLE']);
    // A spare for the rider clears nothing.
    expect(
      (
        await staffCheckIn(senior, rider.id, {
          motorcycle_registration: spare,
          motorcycle_serviceable: true,
        })
      ).json(),
    ).toMatchObject({ ready: true });
    const listed = await officer.client.get(
      `${API}/rider-readiness?service_date=${days.today}&page_size=100`,
    );
    const open = (listed.json() as { open_reports: Report[] }).open_reports.find(
      (r) => r.id === made.id,
    );
    expect(open?.etag).toBe(etag);
    expect((await clear(officer, made.id, etag)).status).toBe(403);
    expect(code(await clear(senior, made.id, '"stale"'))).toEqual([409, 'STATE_CONFLICT']);
    const cleared = await clear(senior, made.id, etag);
    expect(cleared.status, cleared.text).toBe(200);
    expect((cleared.json() as Report).cleared_at).not.toBeNull();
    expect(code(await clear(senior, made.id, cleared.header('etag') ?? ''))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
  });

  // Break caught: the trail of readiness and reports lost, or a rider's event written in another name.
  it('keeps the trail of the check-in, the report and the clearance', async () => {
    const rider = await aRider();
    const bike = nextPlate();
    await riderCheckIn(rider, { motorcycle_registration: bike });
    const reported = await report(rider, bike);
    const made = reported.json() as Report;
    await clear(senior, made.id, reported.header('etag') ?? '');
    const events = await routes.rows<{ event_code: string; actor_type: string }>(
      `select event_code, actor_type from audit_event where object_id = any($1::uuid[]) order by recorded_at, id`,
      [[rider.id, made.id]],
    );
    expect(events).toEqual([
      { event_code: 'dispatch.readiness.recorded', actor_type: 'RIDER' },
      { event_code: 'dispatch.motorcycle.reported', actor_type: 'RIDER' },
      { event_code: 'dispatch.motorcycle.cleared', actor_type: 'STAFF' },
    ]);
  });
});
