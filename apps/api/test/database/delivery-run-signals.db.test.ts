import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseExposition } from '../../src/platform/metrics/alert-rules.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  seniorBundleThatApproves,
} from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  recalls,
  recorded,
  reports,
  resolves,
  staffReads,
  type Approved,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { formsOfNumber, runEffectsOf } from './support/negative-access.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part E (items 1 and 2): **what the approval, the receipt, the reports against a load and the recall of a delivery run count**, driven through the real routes on a real PostgreSQL and read from
 * the registry the application counts in (the exposition its private endpoint would serve). For each metric: **one committed act is one count; a retry under its key, a receipt that already stands, a repeat that records
 * nothing and an act that rolled back count nothing; a refusal is counted once, in its own counter, by its checks; and what the registry serves holds no identifier, number or name.** The series are
 * `delivery_run_approvals_total`, `delivery_run_approval_refusals_total`, `delivery_run_receipts_total`, `delivery_run_assisted_receipts_total`, `delivery_run_recalls_total`,
 * `delivery_load_discrepancies_reported_total` and `delivery_load_discrepancies_resolved_total` (OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g). **`dispatch.run.dispatch` is granted to no bundle**, so the
 * officers that hold it here are fixture bundles, as in the files of the load.
 *
 * **A closed day (decision 5 of 22 December 2026):** its runs are fixtures dated today and no case makes a run through the planning route, so **every case runs on every day, a Sunday included** (shown on 22 December 2026 by reading today as a closed day: nothing failed and nothing is deferred).
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-run-signals.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let senior: Actor;
let approver: Actor;
let seniorApprover: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const RUNS = `${API}/delivery-runs`;
const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  seniorApprover = await routes.actor(await seniorBundleThatApproves(routes), HUB_A);
  ({ parcel, confirmedRun, releasedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

// ---- what the registry says ---------------------------------------------------------------------------------------

/** The series of the acts of this file that are not zero, as the exposition writes them: name, then labels in alphabetical order. */
const series = (): Map<string, number> =>
  new Map(
    [...parseExposition(renderExposition(routes.metrics.snapshot(), [])).entries()].filter(
      ([name, value]) => /^(delivery_(run|load|hold)_|recipient_calls_)/.test(name) && value !== 0,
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

const APPROVED = 'delivery_run_approvals_total{result="APPROVED"}';
const REFUSED = 'delivery_run_approvals_total{result="REFUSED"}';
const WITHDRAWN = 'delivery_run_approvals_total{result="WITHDRAWN"}';
const check = (name: string) => `delivery_run_approval_refusals_total{check="${name}"}`;
const received = (method: string, result: string) =>
  `delivery_run_receipts_total{method="${method}",result="${result}"}`;
const ASSISTED =
  'delivery_run_assisted_receipts_total{confirmation="PHONE_CALL",reason="CONNECTIVITY_LOSS"}';
const recall = (event: string) => `delivery_run_recalls_total{event="${event}"}`;
const reported = (kind: string, stage: string) =>
  `delivery_load_discrepancies_reported_total{kind="${kind}",stage="${stage}"}`;
const resolvedAs = (resolution: string) =>
  `delivery_load_discrepancies_resolved_total{resolution="${resolution}"}`;

// ---- the arrangements ---------------------------------------------------------------------------------------------

interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string; code: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
/** An answer as told again: the request's own identifier is the one thing that differs. */
const told = (response: TestResponse): [number, string] => [
  response.status,
  response.text.replace(/"request_id":"[^"]+"/, ''),
];

/** A confirmed run of today with `count` parcels, approved by the approver and read by the senior. */
async function approved(count = 1): Promise<Approved> {
  const ready = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  return approvedLoad(ready, approver, senior);
}

/** A load whose receipt the rider made: the approval, the receipt, the run dispatched. */
async function receivedLoad(count = 1): Promise<Approved> {
  const load = await approved(count);
  const done = await acknowledged(load.ready.rider, load);
  expect(done.status, done.text).toBe(200);
  return load;
}

/** One request of the approval, with the officer's own read of the run for the `If-Match` and the token unless they are given. */
async function approveRoute(
  runId: string,
  options: { key?: string; etag?: string; token?: string; more?: Record<string, unknown> } = {},
): Promise<TestResponse> {
  const shown = await staffReads(approver, runId);
  return approver.client.post(
    `${RUNS}/${runId}/approve-load`,
    { review_token: options.token ?? shown.run.review_token ?? '', ...options.more },
    {
      origin: OPS,
      headers: {
        'If-Match': options.etag ?? shown.etag,
        'Idempotency-Key': options.key ?? randomUUID(),
      },
    },
  );
}

/** Statements that change a fact the approval judged without the triggers that would end it (the way the receipt files change one beneath an approval). */
async function silently(statements: readonly { text: string; values: unknown[] }[]): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    for (const statement of statements) await routes.admin.query(statement.text, statement.values);
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

describe('the approval of a load (delivery_run_approvals_total, delivery_run_approval_refusals_total)', () => {
  // Break caught: an approval that is not counted, counted twice, or counted again for a retry under its key; a changed request under the key counted; a withdrawal counted as an approval, or twice.
  it('counts an approval once, and a retry under its key and a changed request under it count nothing; a withdrawal is its own count', async () => {
    const ready = await confirmedRun([parcel(recipientPays)]);
    const key = randomUUID();
    const first = await counting(() => approveRoute(ready.run.id, { key }));
    expect(first.result.status, first.result.text).toBe(200);
    expect(first.counted).toEqual({ [APPROVED]: 1 });
    const stored = await runEffectsOf(routes, ready.run.id);
    const again = await counting(() =>
      approveRoute(ready.run.id, { key, etag: first.result.header('etag') ?? '' }),
    );
    expect([again.result.status, again.result.text]).toEqual([200, first.result.text]);
    expect(again.counted, 'a retry under its key counts nothing').toEqual({});
    const changed = await counting(() =>
      approveRoute(ready.run.id, {
        key,
        more: { kept: [] },
        etag: first.result.header('etag') ?? '',
      }),
    );
    expect(problem(changed.result).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(changed.counted, 'a changed request under the key counts nothing').toEqual({});
    expect(await runEffectsOf(routes, ready.run.id), 'neither wrote anything').toEqual(stored);

    const shown = await staffReads(approver, ready.run.id);
    const withdrawKey = randomUUID();
    const withdraw = () =>
      approver.client.post(
        `${RUNS}/${ready.run.id}/withdraw-approval`,
        { reason: 'The list is to be redone' },
        { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': withdrawKey } },
      );
    const withdrawn = await counting(withdraw);
    expect(withdrawn.result.status, withdrawn.result.text).toBe(200);
    expect(withdrawn.counted).toEqual({ [WITHDRAWN]: 1 });
    const repeated = await counting(withdraw);
    expect(repeated.result.status).toBe(200);
    expect(repeated.counted, 'a withdrawal told again counts nothing').toEqual({});
  });

  // Break caught: a refusal counted by its parcels (ten parcels, ten checks), counted under another check, counted again for its stored replay, or an act that was not a refusal counted as one.
  it('counts a refusal once, by each check it names once, and counts neither the replay of it, a stale request nor a new refusal as the same', async () => {
    // Two parcels nobody has called: one check (`call`), however many parcels fail it.
    const ready = await releasedRun([parcel(recipientPays), parcel(recipientPays)]);
    const key = randomUUID();
    const refused = await counting(() => approveRoute(ready.run.id, { key }));
    expect(problem(refused.result).code, refused.result.text).toBe('DISPATCH_NOT_CLEARED');
    expect(
      new Set(problem(refused.result).details?.violations?.map((violation) => violation.rule)),
      'the officer is told the rule of each parcel',
    ).toEqual(new Set(['not_called']));
    expect(refused.counted).toEqual({ [REFUSED]: 1, [check('call')]: 1 });
    // The refusal is committed with its attempt: one attempt row, and a replay under the key is told it again and counts nothing.
    const attempts = async () =>
      (
        await routes.rows<{ count: number }>(
          `select count(*)::int as count from delivery_run_approval_attempt where delivery_run_id = $1`,
          [ready.run.id],
        )
      )[0]?.count;
    expect(await attempts()).toBe(1);
    const replay = await counting(() => approveRoute(ready.run.id, { key }));
    expect(told(replay.result)).toEqual(told(refused.result));
    expect(replay.counted, 'the stored refusal told again counts nothing').toEqual({});
    expect(await attempts()).toBe(1);
    // A new attempt (a new key) is a refusal of its own.
    const another = await counting(() => approveRoute(ready.run.id));
    expect(another.counted).toEqual({ [REFUSED]: 1, [check('call')]: 1 });
    expect(await attempts()).toBe(2);
    // A request that is stale is refused before anything is judged and rolled back: it counts nothing, and writes no attempt.
    const stale = await counting(() => approveRoute(ready.run.id, { etag: '"not-the-etag"' }));
    expect(problem(stale.result).details?.rule).toBe('etag_mismatch');
    expect(stale.counted, 'a request refused before the judgement counts nothing').toEqual({});
    expect(await attempts()).toBe(2);
  });

  // Break caught: an approval that rolled back (its event could not be written) counted as made, or one that did not count when it was made afterwards: the count follows the commit.
  it('counts nothing for an approval whose transaction rolled back, and one count when it is made again', async () => {
    const ready = await confirmedRun([parcel(recipientPays)]);
    const before = await runEffectsOf(routes, ready.run.id);
    const broken = await routes.kit.admin.breakWrites('audit_event');
    const failed = await counting(() => approveRoute(ready.run.id));
    await broken.mend();
    expect(failed.result.status, failed.result.text).toBeGreaterThanOrEqual(500);
    expect(failed.counted, 'a rolled-back approval counts nothing').toEqual({});
    expect(await runEffectsOf(routes, ready.run.id), 'and left nothing').toEqual(before);
    const made = await counting(() => approveRoute(ready.run.id));
    expect(made.result.status, made.result.text).toBe(200);
    expect(made.counted).toEqual({ [APPROVED]: 1 });
  });
});

describe('the receipt of a load (delivery_run_receipts_total, delivery_run_assisted_receipts_total)', () => {
  // Break caught: a receipt counted twice, or at all for a repeat; the rider's and the officer's receipt of one approval both counted (one receipt stands); a receipt not counted under who made it.
  it('counts the rider’s receipt once and an acknowledgement or an assisted record of the same approval, answered with the receipt that stands, counts nothing', async () => {
    const load = await approved();
    const first = await counting(() => acknowledged(load.ready.rider, load));
    expect(first.result.status, first.result.text).toBe(200);
    expect(first.counted).toEqual({ [received('RIDER', 'RECEIVED')]: 1 });
    const stored = await runEffectsOf(routes, load.ready.run.id);
    const again = await counting(() => acknowledged(load.ready.rider, load));
    expect(again.result.status, again.result.text).toBe(200);
    expect(again.counted, 'the receipt that stands, answered again, counts nothing').toEqual({});
    // The officer's record of the same approval, under a key of its own: answered with the rider's receipt, and no assisted receipt was made.
    const assisted = await counting(() => recorded(approver, load));
    expect(assisted.result.status, assisted.result.text).toBe(200);
    expect(assisted.counted, 'a receipt another made first is not the officer’s').toEqual({});
    // Neither wrote a receipt, an event or a parcel's state: the officer's key is stored with its answer, and that is all the second one added.
    const { 'all idempotency_record': kept, ...rest } = await runEffectsOf(
      routes,
      load.ready.run.id,
    );
    const { 'all idempotency_record': before, ...unchanged } = stored;
    expect(rest).toEqual(unchanged);
    expect(Number(kept)).toBe(Number(before) + 1);
  });

  // Break caught: an assisted receipt not told by its reason and confirmation, counted as the rider's, counted again for the retry of its request, or counted for the rider's acknowledgement that follows.
  it('counts an assisted receipt once, by who made it and why, and a retry under its key and the rider’s later acknowledgement count nothing', async () => {
    const load = await approved();
    const key = randomUUID();
    const first = await counting(() => recorded(approver, load, {}, { key }));
    expect(first.result.status, first.result.text).toBe(200);
    expect(first.counted).toEqual({
      [received('OPS_ASSISTED', 'RECEIVED')]: 1,
      [ASSISTED]: 1,
    });
    const again = await counting(() =>
      recorded(approver, load, {}, { key, etag: first.result.header('etag') ?? '' }),
    );
    expect([again.result.status, again.result.text]).toEqual([200, first.result.text]);
    expect(again.counted, 'a retry under its key counts nothing').toEqual({});
    const rider = await counting(() => acknowledged(load.ready.rider, load));
    expect(rider.result.status, rider.result.text).toBe(200);
    expect(
      rider.counted,
      'the rider’s acknowledgement of a receipt that stands counts nothing',
    ).toEqual({});
  });

  // Break caught: a refused receipt not counted, counted as a receipt made, counted by the officer's retry again, or a later attempt on the ended approval counted as the same refusal.
  it('counts a receipt refused once, by who asked, and counts neither the retry of an officer’s refusal nor an attempt on an approval that is already ended', async () => {
    const byRider = await approved();
    await silently([
      {
        text: `update "order" set payer_allocation = jsonb_set(payer_allocation, '{recipient_minor}', to_jsonb((payer_allocation ->> 'recipient_minor')::int + 50)) where id = $1`,
        values: [byRider.ready.orders[0]],
      },
    ]);
    const refused = await counting(() => acknowledged(byRider.ready.rider, byRider));
    expect(refused.result.status, refused.result.text).toBe(409);
    expect(refused.counted).toEqual({ [received('RIDER', 'REFUSED')]: 1 });
    // The approval is ended (the refusal is committed): a second attempt is refused by the guard, rolled back, and counted as no refusal of the judgement.
    const later = await counting(() => acknowledged(byRider.ready.rider, byRider));
    expect(problem(later.result).details?.rule).toBe('approval_not_live');
    expect(later.counted).toEqual({});

    const byOfficer = await approved(2);
    await silently([
      {
        text: `insert into parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by)
               select gen_random_uuid(), o.id, o.responsible_hub_id, 'MISSING', 'STAFF', $2::uuid, 'INC-FIXTURE-1', $2::uuid from "order" as o where o.id = $1`,
        values: [byOfficer.ready.orders[0], approver.identity.id],
      },
    ]);
    const shown = await staffReads(senior, byOfficer.ready.run.id);
    const key = randomUUID();
    const asked = () =>
      recorded(approver, { ...byOfficer, token: shown.run.review_token ?? '' }, {}, { key });
    const officerRefused = await counting(asked);
    expect(problem(officerRefused.result).details?.violations?.map((each) => each.rule)).toContain(
      'parcel_held',
    );
    expect(officerRefused.counted).toEqual({ [received('OPS_ASSISTED', 'REFUSED')]: 1 });
    const retried = await counting(asked);
    expect(retried.result.status).toBe(officerRefused.result.status);
    expect(retried.counted, 'the stored refusal told again counts nothing').toEqual({});
  });
});

describe('the reports against a load and the recall (delivery_load_discrepancies_*, delivery_run_recalls_total)', () => {
  // Break caught: a report counted by the wrong kind or stage, a retry of it counted, or a resolution not counted by the resolution given, or counted again for its retry.
  it('counts a report by what it found and when, and its resolution once by the resolution; a retry of either counts nothing', async () => {
    const load = await approved(2);
    const order = load.ready.orders[0] ?? '';
    const key = randomUUID();
    // The body names the load it is about, as a retry of the report sends it: the approval a report ends is no longer the rider's load to name by itself.
    const body = { approval_id: load.approval, kind: 'MISSING', order_id: order };
    const report = () => reports(load.ready.rider, load.ready.run.id, body, key);
    const first = await counting(report);
    expect(first.result.status, first.result.text).toBe(201);
    expect(first.counted).toEqual({ [reported('MISSING', 'BEFORE_RECEIPT')]: 1 });
    const again = await counting(report);
    expect(again.result.status, again.result.text).toBe(201);
    expect(again.counted, 'a retry of the report counts nothing').toEqual({});
    const open = (await staffReads(senior, load.ready.run.id)).run.discrepancies ?? [];
    const found = open.find((each) => each.state === 'OPEN');
    expect(found, 'the report is open').toBeDefined();
    const resolveKey = randomUUID();
    const resolve = () =>
      resolves(
        approver,
        load.ready.run.id,
        found?.id ?? '',
        { resolution: 'REMOVED_AND_HELD', incident_reference: 'INC-SIGNAL-1' },
        resolveKey,
      );
    const resolved = await counting(resolve);
    expect(resolved.result.status, resolved.result.text).toBe(200);
    expect(resolved.counted).toEqual({ [resolvedAs('REMOVED_AND_HELD')]: 1 });
    const repeated = await counting(resolve);
    expect(repeated.result.status).toBe(200);
    expect(repeated.counted, 'a retry of the resolution counts nothing').toEqual({});

    // After the receipt a report is a dispute of it: the same kind, the other stage.
    const received_ = await receivedLoad(2);
    const after = await counting(() =>
      reports(received_.ready.rider, received_.ready.run.id, {
        kind: 'MISSING',
        order_id: received_.ready.orders[0] ?? '',
      }),
    );
    expect(after.result.status, after.result.text).toBe(201);
    expect(after.counted).toEqual({ [reported('MISSING', 'AFTER_RECEIPT')]: 1 });
  });

  // Break caught: a call to the recall counted as a recall each time, a repeat that records nothing counted, a parcel held as not recovered or a gap for Senior Ops not counted, or the completion counted twice.
  it('counts what a call to the recall did, once, and a repeat that records nothing counts nothing', async () => {
    const load = await receivedLoad(2);
    const [one, two] = load.ready.orders;
    const first = await counting(() =>
      recalls(approver, load.ready.run.id, {
        verified: [{ order_id: one ?? '', reference: 'VER-1' }],
      }),
    );
    expect(first.result.status, first.result.text).toBe(200);
    expect(first.counted, 'the recall is opened by the first parcel verified back').toEqual({
      [recall('OPENED')]: 1,
    });
    const repeat = await counting(() =>
      recalls(approver, load.ready.run.id, {
        verified: [{ order_id: one ?? '', reference: 'VER-1' }],
      }),
    );
    expect(repeat.result.status, repeat.result.text).toBe(200);
    expect(repeat.counted, 'a repeat of what stands records nothing and counts nothing').toEqual(
      {},
    );
    const last = await counting(() =>
      recalls(approver, load.ready.run.id, {
        verified: [{ order_id: two ?? '', reference: 'VER-2' }],
      }),
    );
    expect(last.result.status, last.result.text).toBe(200);
    expect(last.counted, 'the last parcel completes it').toEqual({ [recall('COMPLETED')]: 1 });

    // A Senior Ops holds the parcel as not recovered and records the gap: opened, held, escalated and completed by one call.
    const lost = await receivedLoad(1);
    const gap = await counting(() =>
      recalls(seniorApprover, lost.ready.run.id, {
        held: [{ order_id: lost.ready.orders[0] ?? '', incident_reference: 'INC-SIGNAL-2' }],
        escalate: true,
      }),
    );
    expect(gap.result.status, gap.result.text).toBe(200);
    expect(gap.counted).toEqual({
      [recall('OPENED')]: 1,
      [recall('HELD_AS_NOT_RECOVERED')]: 1,
      [recall('ESCALATED')]: 1,
      [recall('COMPLETED')]: 1,
    });
  });
});

describe('what the registry serves of these acts', () => {
  // Break caught: a label that identifies a run, a parcel, a person or a number (a count by an identifier), which the exposition would write for anyone who can read the private endpoint.
  it('holds no identifier, number, name or note in anything it serves, after every act of this file', async () => {
    const exposition = renderExposition(routes.metrics.snapshot(), []);
    const lines = exposition
      .split('\n')
      .filter((line) => /^(delivery_|recipient_calls_)/.test(line));
    expect(lines.length).toBeGreaterThan(100);
    expect(exposition).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/);
    expect(exposition).not.toMatch(/\d{9,}/);
    expect(exposition).not.toContain('@');
    const pickups = await routes.rows<{ phone: string }>(
      `select recipient ->> 'phone' as phone from "order" where recipient ->> 'phone' is not null`,
    );
    expect(pickups.length).toBeGreaterThan(0);
    for (const { phone } of pickups) {
      for (const form of formsOfNumber(phone)) expect(exposition).not.toContain(form);
    }
    for (const name of ['Load ', 'INC-SIGNAL', 'VER-1', 'Fixture']) {
      expect(exposition).not.toContain(name);
    }
  });
});
