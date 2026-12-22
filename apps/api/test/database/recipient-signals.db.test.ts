import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseExposition } from '../../src/platform/metrics/alert-rules.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { loadArrangements, type Ready } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { effectsOf, formsOfNumber } from './support/negative-access.js';
import type { ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part E (item 1): **what the recipient's call and the holding area's writes count**, driven through the real routes on a real PostgreSQL and read from the registry the application counts in. For each:
 * **one call written is one count, by who made it** (the rider that holds it, or Ops) **and by what it recorded; a retry under its key, a call refused and a call that rolled back count nothing; a call about facts that had
 * moved is kept, told `409`, and counted as `superseded`; and what the registry serves holds no number, name or identifier.** The series are `recipient_calls_total` and `delivery_hold_acts_total`
 * (OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g).
 *
 * **A closed day (decision 5 of 22 December 2026):** its runs are fixtures dated today and no case makes a run through the planning route, so **every case runs on every day, a Sunday included** (shown on 22 December 2026 by reading today as a closed day: nothing failed and nothing is deferred).
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/recipient-signals.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let senior: Actor;
let finance: Actor;
let officerB: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let ready: Ready;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
  // Six parcels of today on one released draft: the rider holds the call of each, and Ops may call them too.
  ready = await releasedRun(Array.from({ length: 6 }, () => parcel({ intent: 'RECIPIENT_PAYS' })));
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const order = (place: number): string => ready.orders[place] ?? '';

// ---- what the registry says ---------------------------------------------------------------------------------------

/** The series of the acts of this file that are not zero, as the exposition writes them. */
const series = (): Map<string, number> =>
  new Map(
    [...parseExposition(renderExposition(routes.metrics.snapshot(), [])).entries()].filter(
      ([name, value]) => /^(recipient_calls_|delivery_hold_acts_)/.test(name) && value !== 0,
    ),
  );

/** What the series moved by while `act` ran: only the series that moved, by how much. */
async function counting<T>(
  act: () => Promise<T>,
): Promise<{ readonly result: T; readonly counted: Record<string, number> }> {
  const before = series();
  const result = await act();
  const counted: Record<string, number> = {};
  for (const [name, value] of series()) {
    const moved = value - (before.get(name) ?? 0);
    if (moved !== 0) counted[name] = moved;
  }
  return { result, counted };
}

const call = (actor: string, outcome: string) =>
  `recipient_calls_total{actor="${actor}",outcome="${outcome}"}`;
const act = (name: string) => `delivery_hold_acts_total{act="${name}"}`;

// ---- the requests -------------------------------------------------------------------------------------------------

interface Caller {
  readonly client: Actor['client'];
  readonly origin: string | null;
}
const byOps = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
const byRider = (rider: ArrangedRider): Caller => ({ client: rider.client, origin: null });

/** An answer as told again: the request's own identifier is the one thing that differs. */
const told = (response: TestResponse): [number, string] => [
  response.status,
  response.text.replace(/"request_id":"[^"]+"/, ''),
];

const post = (
  who: Caller,
  path: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> =>
  who.client.post(`${API}${path}`, body, {
    ...(who.origin === null ? {} : { origin: who.origin }),
    headers: { 'Idempotency-Key': key },
  });

const versionOf = async (parcelId: string): Promise<string> =>
  (
    (await officer.client.get(`${API}/orders/${parcelId}/confirmation`)).json() as {
      contact_version: string;
    }
  ).contact_version;

/** A call about a parcel as it stands (or about the version given), under a key. */
async function callOn(
  who: Caller,
  parcelId: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
  version?: string,
): Promise<TestResponse> {
  return post(
    who,
    `/orders/${parcelId}/confirmation/attempts`,
    { contact_version: version ?? (await versionOf(parcelId)), ...body },
    key,
  );
}

const problem = (response: TestResponse): { code: string; details?: { rule?: string } } =>
  response.json() as { code: string; details?: { rule?: string } };

/** A call nobody answered: the parcel awaits its call again, which is what the holding area follows up, escalates and extends. */
const NO_ANSWER = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;

describe('the recipient’s call (recipient_calls_total)', () => {
  // Break caught: a call counted under the wrong actor or outcome, not counted, counted twice, or counted again for a retry under its key or for a request changed under it.
  it('counts a call once, by who made it and what it recorded, and a retry under its key and a changed request count nothing', async () => {
    const key = randomUUID();
    const version = await versionOf(order(0));
    const first = await counting(() =>
      callOn(byRider(ready.rider), order(0), { outcome: 'confirmed' }, key, version),
    );
    expect(first.result.status, first.result.text).toBe(201);
    expect(first.counted).toEqual({ [call('RIDER', 'confirmed')]: 1 });
    const stored = await effectsOf(routes, order(0));
    const again = await counting(() =>
      callOn(byRider(ready.rider), order(0), { outcome: 'confirmed' }, key, version),
    );
    expect(told(again.result)).toEqual(told(first.result));
    expect(again.counted, 'a retry under its key counts nothing').toEqual({});
    const changed = await counting(() =>
      callOn(
        byRider(ready.rider),
        order(0),
        { outcome: 'unreachable', reason_code: 'NO_ANSWER' },
        key,
        version,
      ),
    );
    expect(problem(changed.result).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(changed.counted, 'a changed request under the key counts nothing').toEqual({});
    expect(await effectsOf(routes, order(0)), 'neither wrote anything').toEqual(stored);

    // Ops calls too: the same record, counted as Ops's.
    const ops = await counting(() =>
      callOn(byOps(officer), order(1), { outcome: 'unreachable', reason_code: 'NO_ANSWER' }),
    );
    expect(ops.result.status, ops.result.text).toBe(201);
    expect(ops.counted).toEqual({ [call('OPS', 'unreachable')]: 1 });
  });

  // Break caught: a call about facts that had moved counted as the outcome it asked for (a confirmation that confirmed nothing), counted again for its retry, or not counted at all.
  it('counts a call about facts that had moved as superseded, once, and its retry counts nothing', async () => {
    const stale = await versionOf(order(2));
    const parcelFacts = await officer.client.get(`${API}/orders/${order(2)}`);
    const corrected = await officer.client.post(
      `${API}/orders/${order(2)}/recipient-correction`,
      { note: 'The recipient gave it again', recipient: { phone: '024 555 0199' } },
      {
        origin: OPS,
        headers: {
          'If-Match': parcelFacts.header('etag') ?? '',
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const key = randomUUID();
    const first = await counting(() =>
      callOn(byOps(officer), order(2), { outcome: 'confirmed' }, key, stale),
    );
    expect([first.result.status, problem(first.result).details?.rule]).toEqual([
      409,
      'contact_superseded',
    ]);
    expect(first.counted).toEqual({ [call('OPS', 'superseded')]: 1 });
    const again = await counting(() =>
      callOn(byOps(officer), order(2), { outcome: 'confirmed' }, key, stale),
    );
    expect(told(again.result)).toEqual(told(first.result));
    expect(again.counted, 'the stored refusal told again counts nothing').toEqual({});
  });

  // Break caught: a call refused (no key, another hub, no permission, a body the API does not take) counted as a call made.
  it('counts nothing for a call that was refused', async () => {
    const before = await effectsOf(routes, order(3));
    const noKey = await counting(() =>
      byOps(finance).client.post(
        `${API}/orders/${order(3)}/confirmation/attempts`,
        { contact_version: randomUUID(), outcome: 'confirmed' },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      ),
    );
    expect(noKey.result.status).toBe(403);
    expect(noKey.counted).toEqual({});
    const otherHub = await counting(() =>
      callOn(byOps(officerB), order(3), { outcome: 'confirmed' }),
    );
    expect([404, 403]).toContain(otherHub.result.status);
    expect(otherHub.counted).toEqual({});
    const invalid = await counting(() =>
      callOn(byOps(officer), order(3), { outcome: 'a_result_nobody_made' }),
    );
    expect(invalid.result.status).toBe(400);
    expect(invalid.counted).toEqual({});
    expect(await effectsOf(routes, order(3)), 'and wrote nothing').toEqual(before);
  });

  // Break caught: a call whose transaction rolled back (its event could not be written) counted, or the call that is made afterwards not counted.
  it('counts nothing for a call that rolled back, and one count when it is made again', async () => {
    const before = await effectsOf(routes, order(4));
    const broken = await routes.kit.admin.breakWrites('audit_event');
    const failed = await counting(() =>
      callOn(byRider(ready.rider), order(4), { outcome: 'confirmed' }),
    );
    await broken.mend();
    expect(failed.result.status, failed.result.text).toBeGreaterThanOrEqual(500);
    expect(failed.counted, 'a rolled-back call counts nothing').toEqual({});
    expect(await effectsOf(routes, order(4)), 'and left nothing').toEqual(before);
    const made = await counting(() =>
      callOn(byRider(ready.rider), order(4), { outcome: 'confirmed' }),
    );
    expect(made.result.status, made.result.text).toBe(201);
    expect(made.counted).toEqual({ [call('RIDER', 'confirmed')]: 1 });
  });
});

describe('the holding area’s writes (delivery_hold_acts_total)', () => {
  // Break caught: a write of the holding area counted under another act, not counted, counted twice, or counted again for a retry told the stored answer; an escalation by a session without the standing counted.
  it('counts a follow-up, an escalation and an extension once each, and a retry under the key, and an act refused, count nothing', async () => {
    const parcelId = order(5);
    // The parcel is held first, by a call nobody answered.
    const held = await callOn(byOps(officer), parcelId, NO_ANSWER);
    expect(held.status, held.text).toBe(201);
    const followUp = { purpose: 'DISPATCH_REVIEW', note: 'Home in the evening' };
    const key = randomUUID();
    const first = await counting(() =>
      post(byOps(officer), `/orders/${parcelId}/hold-follow-up`, followUp, key),
    );
    expect(first.result.status, first.result.text).toBe(201);
    expect(first.counted).toEqual({ [act('FOLLOW_UP')]: 1 });
    const again = await counting(() =>
      post(byOps(officer), `/orders/${parcelId}/hold-follow-up`, followUp, key),
    );
    expect(told(again.result)).toEqual(told(first.result));
    expect(again.counted, 'a retry under its key counts nothing').toEqual({});

    const escalation = { reason_code: 'RECIPIENT_NO_DATE', note: 'Will not say when' };
    const escalated = await counting(() =>
      post(byOps(officer), `/orders/${parcelId}/confirmation/escalate`, escalation),
    );
    expect(escalated.result.status, escalated.result.text).toBe(200);
    expect(escalated.counted).toEqual({ [act('ESCALATION')]: 1 });
    // A rider cannot escalate: refused, and no act was made.
    const byTheRider = await counting(() =>
      post(byRider(ready.rider), `/orders/${parcelId}/confirmation/escalate`, escalation),
    );
    expect(byTheRider.result.status).toBeGreaterThanOrEqual(400);
    expect(byTheRider.counted).toEqual({});

    const extension = {
      reason: 'Travelling',
      vendor_agreement: 'The shop agreed on the telephone',
    };
    const notSenior = await counting(() =>
      post(byOps(officer), `/orders/${parcelId}/hold-extension`, extension),
    );
    expect([notSenior.result.status, problem(notSenior.result).code]).toEqual([
      403,
      'INSUFFICIENT_AUTHORITY',
    ]);
    expect(notSenior.counted, 'an officer without the standing made no extension').toEqual({});
    const extended = await counting(() =>
      post(byOps(senior), `/orders/${parcelId}/hold-extension`, extension),
    );
    expect(extended.result.status, extended.result.text).toBe(201);
    expect(extended.counted).toEqual({ [act('EXTENSION')]: 1 });
  });

  // Break caught: a write whose transaction rolled back counted as made.
  it('counts nothing for a write that rolled back', async () => {
    const parcelId = order(3);
    const held = await callOn(byOps(officer), parcelId, NO_ANSWER);
    expect(held.status, held.text).toBe(201);
    const before = await effectsOf(routes, parcelId);
    const broken = await routes.kit.admin.breakWrites('audit_event');
    const failed = await counting(() =>
      post(byOps(officer), `/orders/${parcelId}/hold-follow-up`, {
        purpose: 'DISPATCH_REVIEW',
        note: 'Will be rolled back',
      }),
    );
    await broken.mend();
    expect(failed.result.status, failed.result.text).toBeGreaterThanOrEqual(500);
    expect(failed.counted).toEqual({});
    expect(await effectsOf(routes, parcelId)).toEqual(before);
  });
});

describe('what the registry serves of these acts', () => {
  // Break caught: a label that identifies a parcel, a number or a person, which the exposition would write for anyone who can read the private endpoint.
  it('holds no number, name or identifier in anything it serves, after every act of this file', async () => {
    const exposition = renderExposition(routes.metrics.snapshot(), []);
    expect(
      exposition.split('\n').filter((line) => /^(recipient_calls_|delivery_hold_acts_)/.test(line))
        .length,
    ).toBeGreaterThan(10);
    expect(exposition).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
    expect(exposition).not.toMatch(/\d{9,}/);
    const numbers = await routes.rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where recipient ->> 'phone' is not null`,
    );
    expect(numbers.length).toBeGreaterThan(0);
    for (const { phone } of numbers) {
      for (const form of formsOfNumber(phone)) expect(exposition).not.toContain(form);
    }
    for (const text of ['Home in the evening', 'Will not say when', 'Travelling', 'Load ']) {
      expect(exposition).not.toContain(text);
    }
  });
});
