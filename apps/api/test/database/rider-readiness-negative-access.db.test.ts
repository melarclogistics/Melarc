import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  contentTypesOf,
  expectRefused,
  refusalOf,
  refusedToEveryoneElse,
  renewed,
  retriedBy,
  revoked,
  riderCaller as riding,
  riderEffectsOf,
  sent,
  signedInVendor,
  staffCaller as staff,
  type Caller,
} from './support/negative-access.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, type Actor } from './support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 6 of 9): **the day's readiness refuses whoever may not record it, read it or clear a bike**, at the five surfaces of `standards/engineering-standards.md` section 3.1 and for the rows
 * of `standards/security-test-matrix.md` they are held to (`GBT-GS14` for the readiness list, `GBT-I3`, `GBT-I4` and `GBT-I6` for the writes' retries, `GBT-F4` for the substitution of a rider's bike). The four operations are
 * `recordRiderReadiness`, `listRiderReadiness`, `reportMotorcycleIssue` and `clearMotorcycleForService`. For each, **a valid control succeeds** and **each principal that must be refused is refused with its own status and
 * code and leaves nothing behind** (no day written, no bike taken or changed, no report, no clearance, no event, no envelope, no stored answer): an officer of another hub, a staff member holding neither key (Finance), a
 * session that lost the key or was revoked, a Vendor, the rider itself (for the acts that are not its own) and another rider. The rules of the readiness themselves (one bike for a rider and one rider for a bike, the
 * manual check, the day) are `rider-readiness`'s.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/rider-readiness-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendorBrowser: TestClient;
let officer: Actor;
let officerB: Actor;
let finance: Actor;

const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendorBrowser = await signedInVendor(routes, await routes.vendor());
  officer = await anOfficer();
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/** A write of the staff or of a rider: the body, the headers it carries and the origin its surface sends. */
const write = (
  who: Caller,
  method: 'post' | 'put',
  path: string,
  body: Record<string, unknown> | undefined,
  headers: Record<string, string>,
) => sent(who, method, `${API}${path}`, body, headers);

describe('the day’s readiness (recordRiderReadiness, listRiderReadiness, reportMotorcycleIssue, clearMotorcycleForService; API and cached-response surfaces; lists; GBT-GS14, GBT-F4, GBT-I3, GBT-I4, GBT-I6)', () => {
  let bike = 8000;
  const plate = (): string => `GN-${String((bike += 1))}-26`;
  const aRider = (): Promise<ArrangedRider> => arrangedRider(routes.kit, routes.admin, HUB_A);
  const check = (
    who: Caller,
    rider: string,
    body: Record<string, unknown> = {},
    key: string = randomUUID(),
  ) =>
    write(
      who,
      'put',
      `/riders/${rider}/readiness`,
      { service_date: days.today, status: 'CHECKED_IN', ...body },
      { 'Idempotency-Key': key },
    );
  const seniorOfTheHub = (): Promise<Actor> => routes.actor(BUNDLE_IDS.seniorOps, HUB_A);

  // Break caught: a check-in written by a principal that must be refused (another hub's officer, no key, a Vendor, a rider for another rider), a refusal that wrote a day, took a bike or wrote an event, or a change of bike by a rider or by an officer who may not substitute.
  it('records the day for the rider itself and for the officers of its hub, and every other principal is refused with nothing written', async () => {
    const mine = await aRider();
    const other = await aRider();
    const effects = () => riderEffectsOf(routes, mine.id);
    await refusedToEveryoneElse(routes, {
      capable: anOfficer,
      key: 'dispatch.readiness.record',
      effects,
      ask: (who) => check(who, mine.id),
      finance,
      vendor: vendorBrowser,
      foreign: [officerB, 403, 'HUB_SCOPE_VIOLATION'],
      // A rider writes its own record and no other, and is told a record that is not its own as one that does not exist.
      riders: [['another rider', other, 404, 'NOT_FOUND']],
    });
    await expectRefused(
      'a rider that does not exist',
      effects,
      () => check(staff(officer), randomUUID()),
      [404, 'NOT_FOUND'],
    );
    const written = await effects();
    const own = await check(riding(mine), mine.id, { motorcycle_registration: plate() });
    expect(own.status, own.text).toBe(200);
    const kept = await check(staff(officer), mine.id, { motorcycle_serviceable: true });
    expect(kept.status, kept.text).toBe(200);
    // The substitution of a rider's bike (`GBT-F4`) is a Senior's act: the rider and an officer who may not substitute are refused, and nothing moves.
    const second = plate();
    await expectRefused(
      'a rider changing its own bike',
      effects,
      () => check(riding(mine), mine.id, { motorcycle_registration: second }),
      [403, 'PERMISSION_DENIED'],
    );
    await expectRefused(
      'an officer who may not substitute',
      effects,
      () => check(staff(officer), mine.id, { motorcycle_registration: second }),
      [403, 'INSUFFICIENT_AUTHORITY'],
    );
    const swapped = await check(staff(await seniorOfTheHub()), mine.id, {
      motorcycle_registration: second,
      motorcycle_serviceable: true,
    });
    expect(swapped.status, swapped.text).toBe(200);
    const done = await effects();
    expect(done.state).toContain(second.replace(/[^A-Z0-9]/g, ''));
    // Nobody is told anything by a check-in or a substitution.
    expect(done['all outbox']).toBe(written['all outbox']);
    expect(done['all notification']).toBe(written['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a check-in told to the same officer under a session that lost the hub or the key.
  it('is the first answer to the officer that recorded the day, and never an answer to a session that lost the hub or the key', async () => {
    const mine = await aRider();
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'dispatch.readiness.record',
      effects: () => riderEffectsOf(routes, mine.id),
      ask: (who, key, changed) => check(who, mine.id, changed ? { note: 'Another word' } : {}, key),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
  });

  // Break caught: a list that gives another hub's riders, a hub outside the grant that is asked of the database, a list served to a Vendor, a staff member without the key or a rider.
  it('lists the hub’s riders for its officers alone, and a hub outside the grant and a hub that does not exist are one empty page (GBT-GS14)', async () => {
    const mine = await aRider();
    expect((await check(staff(officer), mine.id)).status).toBe(200);
    const listed = async (who: Caller, query = ''): Promise<string[]> => {
      const answer = await who.client.get(
        `${API}/rider-readiness?service_date=${days.today}&page_size=100${query}`,
      );
      expect(answer.status, answer.text).toBe(200);
      return (answer.json() as { items: { rider_id: string }[] }).items.map(
        (item) => item.rider_id,
      );
    };
    expect(await listed(staff(officer))).toContain(mine.id);
    expect(await listed(staff(officerB))).not.toContain(mine.id);
    const outside = await officer.client.get(
      `${API}/rider-readiness?service_date=${days.today}&hub_id=${HUB_B}`,
    );
    const nowhere = await officer.client.get(
      `${API}/rider-readiness?service_date=${days.today}&hub_id=${randomUUID()}`,
    );
    expect(outside.status, outside.text).toBe(200);
    expect(outside.json()).toEqual(nowhere.json());
    expect(outside.json()).toEqual({ items: [], next_page_token: null, open_reports: [] });
    const touching = (statements: readonly string[]): string[] =>
      statements.filter((statement) => statement.includes('rider_day_readiness'));
    const seen = await routes.kit.trace(() =>
      officer.client.get(`${API}/rider-readiness?service_date=${days.today}&hub_id=${HUB_A}`),
    );
    expect(
      touching(seen.statements).length,
      'the finder sees the read of the hub’s own riders',
    ).toBeGreaterThan(0);
    const foreign = await routes.kit.trace(() =>
      officer.client.get(`${API}/rider-readiness?service_date=${days.today}&hub_id=${HUB_B}`),
    );
    expect(touching(foreign.statements)).toEqual([]);
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    for (const [label, who, expected] of [
      ['a revoked session', ended.client, [401, 'SESSION_INVALID']],
      ['a session that lost the key', narrowed.client, [403, 'PERMISSION_DENIED']],
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', vendorBrowser, [403, 'PERMISSION_DENIED']],
      ['a rider (the list is the portal’s alone)', mine.client, [401, 'SESSION_INVALID']],
    ] as const) {
      expect(
        refusalOf(await who.get(`${API}/rider-readiness?service_date=${days.today}`)),
        label,
      ).toEqual(expected);
    }
  });

  const report = (
    who: Caller,
    registration: string,
    key: string = randomUUID(),
    more: Record<string, unknown> = {},
  ) =>
    write(
      who,
      'post',
      '/motorcycle-reports',
      {
        motorcycle_registration: registration,
        reference: 'ACC-INC-1',
        description: 'The rear brake does not hold',
        // A staff member names the hub the report is of; a rider's is its own.
        ...(who.origin === null ? {} : { hub_id: HUB_A }),
        ...more,
      },
      { 'Idempotency-Key': key },
    );

  // Break caught: a report of a bike by a principal that must be refused (another hub's officer, no key, a Vendor, a rider that does not hold the bike), or a refusal that blocked a bike or wrote a report.
  it('takes the report of a bike from the rider that holds it and the officers of its hub, and every other principal is refused with nothing written', async () => {
    const holding = await aRider();
    const other = await aRider();
    const registration = plate();
    expect(
      (await check(riding(holding), holding.id, { motorcycle_registration: registration })).status,
    ).toBe(200);
    const effects = () => riderEffectsOf(routes, holding.id);
    await refusedToEveryoneElse(routes, {
      capable: anOfficer,
      key: 'dispatch.readiness.record',
      effects,
      ask: (who) => report(who, registration),
      finance,
      vendor: vendorBrowser,
      foreign: [officerB, 403, 'HUB_SCOPE_VIOLATION'],
      riders: [['a rider that does not hold the bike', other, 404, 'NOT_FOUND']],
    });
    const before = await effects();
    const made = await report(riding(holding), registration);
    expect(made.status, made.text).toBe(201);
    const after = await effects();
    expect(after.state, 'the bike is reported').not.toBe(before.state);
    expect(after['all outbox'], 'nobody is told anything by a report').toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a report told to the same officer under a session that lost the hub or the key.
  it('is the first answer to the officer that reported the bike, and never an answer to a session that lost the hub or the key', async () => {
    const holding = await aRider();
    const registration = plate();
    expect(
      (await check(riding(holding), holding.id, { motorcycle_registration: registration })).status,
    ).toBe(200);
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'dispatch.readiness.record',
      effects: () => riderEffectsOf(routes, holding.id),
      ask: (who, key, changed) =>
        report(who, registration, key, changed ? { description: 'Another word' } : {}),
      status: 201,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
  });

  // Break caught: a bike cleared by an officer who may not clear (the key is Senior Ops's), by the officer of another hub, a rider, a Vendor or Finance; or a refusal that cleared it or wrote an event.
  it('clears a bike for Senior Ops of its hub alone, and every other principal is refused with nothing written', async () => {
    const holding = await aRider();
    const registration = plate();
    expect(
      (await check(riding(holding), holding.id, { motorcycle_registration: registration })).status,
    ).toBe(200);
    const made = await report(riding(holding), registration);
    expect(made.status, made.text).toBe(201);
    const id = (made.json() as { id: string }).id;
    const etag = made.header('etag') ?? '';
    const clear = (who: Caller, reportId: string = id) =>
      write(
        who,
        'post',
        `/motorcycle-reports/${reportId}/clear`,
        { reason: 'Brake replaced and road tested' },
        {
          'If-Match': etag,
        },
      );
    const effects = () => riderEffectsOf(routes, holding.id);
    await refusedToEveryoneElse(routes, {
      capable: seniorOfTheHub,
      key: 'dispatch.motorcycle.clear',
      effects,
      ask: (who) => clear(who),
      finance,
      vendor: vendorBrowser,
      foreign: [await routes.actor(BUNDLE_IDS.seniorOps, HUB_B), 403, 'HUB_SCOPE_VIOLATION'],
      riders: [['the rider that holds the bike', holding, 403, 'PERMISSION_DENIED']],
      others: [['an officer who may not clear', staff(officer), 403, 'PERMISSION_DENIED']],
    });
    const clearing = await seniorOfTheHub();
    await expectRefused(
      'a report that does not exist',
      effects,
      () => clear(staff(clearing), randomUUID()),
      [404, 'NOT_FOUND'],
    );
    const before = await effects();
    const cleared = await clear(staff(clearing));
    expect(cleared.status, cleared.text).toBe(200);
    const after = await effects();
    expect(after.state).not.toBe(before.state);
    expect(after['all outbox'], 'nobody is told anything by a clearance').toBe(
      before['all outbox'],
    );
    expect(after['all notification']).toBe(before['all notification']);
  });
});

describe('the surfaces the readiness does not have: export and file (standards section 3.1)', () => {
  const OPERATIONS = [
    'recordRiderReadiness',
    'listRiderReadiness',
    'reportMotorcycleIssue',
    'clearMotorcycleForService',
  ];

  // Break caught: an operation of the family that starts to produce an export or to serve or take a file, which would need its negative-access test at that surface and has none.
  it('answers and takes application/json alone, so that no operation of it is an export or a file', () => {
    expect(contentTypesOf(OPERATIONS)).toEqual(
      Object.fromEntries(OPERATIONS.map((id) => [id, ['application/json']])),
    );
  });
});
