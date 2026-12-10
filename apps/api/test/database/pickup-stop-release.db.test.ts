import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { insertManifest, insertStop, manifestRow, stopRow } from './support/manifests.js';
import { grant, newBundle } from './support/policy-fixtures.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangeRun, type ArrangedRun } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, codeOf, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * AC-SLICE-001-108, `returnPickupStopToPool` (`pickup.stop.skip`; D-CL5, OB-S1-22; the Product Owner's decision of 5 December 2026; state-machines.md section 5). Against a real PostgreSQL and the
 * real application, each claim:
 *
 * - **The release is the explicit act the skip never was**: the stop's claim on its request is released, once and never undone, the request keeps its state, its promise and its attempt number, its
 *   rider commitment ends with the claim, and it can be claimed by another run; one event, nobody told.
 * - **Only for a stop skipped because the run was cut short**, at any time after the skip, a closed run included; a stop skipped for another reason, a stop not skipped, a claim released already and a
 *   request cancelled meanwhile are refused with their rule, and nothing is written.
 * - **It is Ops's act under the key of the skip and nobody else's**: a rider, a vendor, a caller without the key and an officer of another hub are refused.
 * - **The database holds the rules for every writer**: another reason, another column, a mark lowered with no release, a request changed beside its mark.
 */
const STOP = (id: string) => `${API}/pickup-stops/${id}`;
const SKIP = (id: string) => `${STOP(id)}/skip`;
const RELEASE = (id: string) => `${STOP(id)}/return-to-pool`;

let routes: VendorRoutes;
let days: ManifestDays;
let vendorA: ArrangedVendor;
let browser: TestClient;
let ops: Actor;
let opsB: Actor;
let noKey: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  // The skips that arrange these tests queue a text each; the ceiling of the operations that cause one is proven elsewhere.
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendorA = await routes.vendor();
  browser = routes.browser(vendorA.device.credential.token);
  expect((await routes.signIn(browser, vendorA.row.accountIdentifier, vendorA.secret)).status).toBe(
    200,
  );
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  noKey = await routes.actor(
    await newBundle(routes.admin, [grant('pickup.read', 'own', 'any', 'A')]),
    HUB_A,
  );
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

interface Stop {
  readonly id: string;
  readonly state: string;
  readonly claim_released?: boolean;
  readonly skipped: { reason_code: string } | null;
}
const outcome = (response: TestResponse): [number, string | undefined] => [
  response.status,
  codeOf(response),
];
const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

const run = (over: Partial<Parameters<typeof arrangeRun>[2]> = {}): Promise<ArrangedRun> =>
  arrangeRun(routes.kit, routes.admin, {
    vendorOrganizationId: vendorA.row.organizationId,
    serviceDate: days.today,
    state: 'IN_PROGRESS',
    ...over,
  });

const stopAt = (arranged: ArrangedRun, at = 0): ArrangedRun['stops'][number] => {
  const stop = arranged.stops[at];
  if (stop === undefined) throw new Error('stop');
  return stop;
};

const tokenOf = async (actor: Actor, stopId: string): Promise<string> =>
  (await actor.client.get(STOP(stopId))).header('etag') ?? '';

async function skip(actor: Actor, stopId: string, reason = 'RUN_CUT_SHORT'): Promise<TestResponse> {
  return actor.client.post(
    SKIP(stopId),
    { reason_code: reason },
    {
      origin: OPS,
      headers: { 'If-Match': await tokenOf(actor, stopId), 'Idempotency-Key': randomUUID() },
    },
  );
}

async function release(
  actor: Actor,
  stopId: string,
  body: unknown = { note: 'The rider broke down at midday' },
  over: { etag?: string | null; key?: string | null } = {},
): Promise<TestResponse> {
  const etag = over.etag === undefined ? await tokenOf(actor, stopId) : over.etag;
  return actor.client.post(RELEASE(stopId), body, {
    origin: OPS,
    headers: {
      ...(etag === null ? {} : { 'If-Match': etag }),
      ...(over.key === null ? {} : { 'Idempotency-Key': over.key ?? randomUUID() }),
    },
  });
}

/** A run in progress of two stops whose first stop Ops has skipped with the reason given. */
async function skippedRun(reason = 'RUN_CUT_SHORT'): Promise<{
  arranged: ArrangedRun;
  stop: ArrangedRun['stops'][number];
}> {
  const arranged = await run({ stops: 2 });
  const stop = stopAt(arranged);
  const skipped = await skip(ops, stop.id, reason);
  expect(skipped.status, skipped.text).toBe(200);
  return { arranged, stop };
}

const stopRows = (id: string) =>
  routes.rows<{
    state: string;
    released_at: Date | null;
    skip_snapshot: Record<string, unknown> | null;
    version: number;
  }>(`select state, released_at, skip_snapshot, version from pickup_stop where id = $1`, [id]);
const requestRow = (id: string) =>
  routes.rows<{ state: string; attempt_number: number; rider_assigned: boolean }>(
    `select state, attempt_number, rider_assigned from pickup_request where id = $1`,
    [id],
  );
const releaseEvents = (stopId: string) =>
  routes.rows<{
    actor_id: string | null;
    previous_state: string | null;
    resulting_state: string | null;
    note: string | null;
    related_ids: Record<string, string> | null;
    detail: Record<string, unknown> | null;
    enhanced: boolean;
    outcome: string;
  }>(
    `select actor_id, previous_state, resulting_state, note, related_ids, detail, enhanced, outcome
       from audit_event where event_code = 'pickup.stop.released' and object_id = $1 order by recorded_at, id`,
    [stopId],
  );
const envelopeCount = async (requestId: string): Promise<number> =>
  Number(
    (
      await routes.rows<{ n: string }>(
        `select count(*)::text as n from outbox where aggregate_id = $1`,
        [requestId],
      )
    )[0]?.n,
  );

describe('returnPickupStopToPool: the act (AC-SLICE-001-108)', () => {
  // Break caught: a release that writes more or less than the claim and the mark (the state or the attempt of the request moved, the stop changed, no event, a message sent), that leaves the request
  // claimed so that no other run can take it, or that answers with a stop that does not say so.
  it('releases the claim, ends the rider commitment, keeps the request as it was, and tells nobody', async () => {
    const { arranged, stop } = await skippedRun();
    const requestBefore = (await requestRow(stop.requestId))[0];
    expect(requestBefore).toMatchObject({ state: 'CONFIRMED', rider_assigned: true });
    const before = (await stopRows(stop.id))[0];
    expect(before?.released_at).toBeNull();
    // Before the release the stop holds its request: another run cannot claim it.
    const claim = async (): Promise<string | undefined> => {
      const other = await insertManifest(
        routes.admin,
        manifestRow(HUB_A, { serviceDate: days.today }),
      );
      try {
        await insertStop(routes.admin, stopRow(other, stop.requestId, 1));
        return undefined;
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect(await claim()).toMatch(/duplicate key|unique/i);
    const readBefore = (await ops.client.get(STOP(stop.id))).json() as Stop;
    expect(readBefore.claim_released).toBe(false);
    const envelopesBefore = await envelopeCount(stop.requestId);

    const response = await release(ops, stop.id, { note: '  The rider broke down at midday  ' });
    expect(response.status, response.text).toBe(200);
    const body = response.json() as Stop;
    expect(body).toMatchObject({ id: stop.id, state: 'SKIPPED', claim_released: true });
    expect(response.header('etag')).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(response.header('etag')).toBe(await tokenOf(ops, stop.id));

    // The stop keeps its state and its skip, and has its release; the request keeps its state, its promise and its attempt, and is committed to no rider.
    const after = (await stopRows(stop.id))[0];
    expect(after).toMatchObject({ state: 'SKIPPED' });
    expect(after?.released_at).toBeInstanceOf(Date);
    expect(after?.skip_snapshot).toEqual(before?.skip_snapshot);
    expect((await requestRow(stop.requestId))[0]).toEqual({
      state: 'CONFIRMED',
      attempt_number: requestBefore?.attempt_number,
      rider_assigned: false,
    });
    // The other stop of the run is untouched.
    expect((await stopRows(stopAt(arranged, 1).id))[0]).toMatchObject({
      state: 'PENDING',
      released_at: null,
    });
    // One event, with the officer, the note as written and the facts of the act; nothing was queued.
    const events = await releaseEvents(stop.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_id: ops.identity.id,
      previous_state: 'SKIPPED',
      resulting_state: 'SKIPPED',
      note: 'The rider broke down at midday',
      enhanced: false,
      outcome: 'SUCCEEDED',
      related_ids: { pickup_request_id: stop.requestId, pickup_manifest_id: arranged.manifest.id },
      detail: { cause: 'RETURN_TO_POOL', rider_commitment_ended: true },
    });
    expect(await envelopeCount(stop.requestId)).toBe(envelopesBefore);
    // The request is free for another run: a stop of another manifest can claim it now.
    expect(await claim()).toBeUndefined();
  }, 300_000);

  // Break caught: a retry that releases twice or answers anything but the first answer; a key reused for another stop.
  it('answers a retry with the first answer, and writes nothing twice', async () => {
    const { stop } = await skippedRun();
    const key = randomUUID();
    const etag = await tokenOf(ops, stop.id);
    const first = await release(ops, stop.id, { note: 'Run cut short' }, { key, etag });
    expect(first.status, first.text).toBe(200);
    const again = await release(ops, stop.id, { note: 'Run cut short' }, { key, etag });
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await releaseEvents(stop.id)).toHaveLength(1);
    const other = await skippedRun();
    expect(
      outcome(await release(ops, other.stop.id, { note: 'Run cut short' }, { key, etag })),
    ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  }, 300_000);

  // Break caught: a release limited to a run in progress, so that a run that closed (the usual case: every stop was skipped and the system completed it) leaves its requests claimed for ever.
  it('is allowed after the run has closed', async () => {
    const arranged = await run({ stops: 2 });
    const first = stopAt(arranged, 0);
    const second = stopAt(arranged, 1);
    expect((await skip(ops, first.id)).status).toBe(200);
    expect((await skip(ops, second.id)).status).toBe(200);
    const manifest = await routes.rows<{ state: string }>(
      `select state from pickup_manifest where id = $1`,
      [arranged.manifest.id],
    );
    expect(manifest[0]?.state).toBe('COMPLETED');
    const done = await release(ops, first.id, { note: 'The run was cut short; back to the pool' });
    expect(done.status, done.text).toBe(200);
    expect((await requestRow(first.requestId))[0]).toMatchObject({
      state: 'CONFIRMED',
      rider_assigned: false,
    });
    // The second stop's request is still held: each release is its own.
    expect((await stopRows(second.id))[0]?.released_at).toBeNull();
    expect((await requestRow(second.requestId))[0]?.rider_assigned).toBe(true);
  }, 300_000);

  // Break caught: a staff-only member sent to a rider, who is told nothing of the office's work on a stop.
  it('says nothing of the claim to the rider who reads the stop', async () => {
    const { arranged, stop } = await skippedRun();
    const seen = (await arranged.rider.client.get(STOP(stop.id))).json() as Stop;
    expect(seen.state).toBe('SKIPPED');
    expect(seen).not.toHaveProperty('claim_released');
  }, 300_000);
});

describe('returnPickupStopToPool: what is refused', () => {
  // Break caught: a release of a stop that is still to be worked, of a stop skipped for another reason (those requests are rescheduled by replacement or cancelled), of a stop whose claim is gone,
  // of a request that was cancelled meanwhile, or on a stale token; and any refusal that writes something.
  it('refuses a stop not skipped, another reason, a claim released already, a cancelled request and a stale token, and writes nothing', async () => {
    // Not skipped.
    const pending = await run({ stops: 1 });
    const open = stopAt(pending);
    expect(outcome(await release(ops, open.id))).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(await release(ops, open.id))).toBe('not_skipped');
    // Skipped for another reason.
    const other = await skippedRun('VENDOR_REQUESTED_SKIP');
    const refused = await release(ops, other.stop.id);
    expect(outcome(refused)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(refused)).toBe('not_run_cut_short');
    expect((await stopRows(other.stop.id))[0]?.released_at).toBeNull();
    expect((await requestRow(other.stop.requestId))[0]?.rider_assigned).toBe(true);
    // Released already (a second release; and the cancellation of the run releases every claim it holds).
    const twice = await skippedRun();
    expect((await release(ops, twice.stop.id)).status).toBe(200);
    const second = await release(ops, twice.stop.id);
    expect(outcome(second)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(second)).toBe('already_released');
    expect(await releaseEvents(twice.stop.id)).toHaveLength(1);
    // The request was cancelled meanwhile: a cancelled request does not return to the pool.
    const cancelled = await skippedRun();
    await routes.admin.query(
      `update pickup_request set state = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancelled_by_actor_type = 'OPS' where id = $1`,
      [cancelled.stop.requestId, ops.identity.id],
    );
    const gone = await release(ops, cancelled.stop.id);
    expect(outcome(gone)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(gone)).toBe('request_not_confirmed');
    expect((await stopRows(cancelled.stop.id))[0]?.released_at).toBeNull();
    // A token that is not the stop's now.
    const stale = await skippedRun();
    const refusedStale = await release(ops, stale.stop.id, undefined, { etag: '"x"' });
    expect(outcome(refusedStale)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(refusedStale)).toBe('stale');
    expect(await releaseEvents(stale.stop.id)).toEqual([]);
  }, 300_000);

  // Break caught: a release with no note, with a note the ledger cannot keep, or with no key or no token.
  it('asks for the note in words, the version read and a key', async () => {
    const { stop } = await skippedRun();
    expect(outcome(await release(ops, stop.id, { note: '   ' }))).toEqual([422, 'REASON_REQUIRED']);
    expect((await release(ops, stop.id, {})).status).toBe(400);
    expect((await release(ops, stop.id, { note: 'x', extra: 1 })).status).toBe(400);
    expect((await release(ops, stop.id, undefined, { key: null })).status).toBe(400);
    expect((await release(ops, stop.id, undefined, { etag: null })).status).toBeGreaterThanOrEqual(
      400,
    );
    expect((await stopRows(stop.id))[0]?.released_at).toBeNull();
    expect(await releaseEvents(stop.id)).toEqual([]);
  }, 300_000);

  // Break caught: the act open to a rider (the assigned one reads the stop), a vendor, a caller without the key, or an officer of another hub.
  it('is Ops’s act under the key of the skip: a rider, a vendor, a caller without the key and another hub are refused', async () => {
    const { arranged, stop } = await skippedRun();
    const body = { note: 'The run was cut short' };
    const token = await tokenOf(ops, stop.id);
    const headers = { 'If-Match': token, 'Idempotency-Key': randomUUID() };
    expect(outcome(await arranged.rider.client.post(RELEASE(stop.id), body, { headers }))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcome(await browser.post(RELEASE(stop.id), body, { headers }))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcome(await release(noKey, stop.id, body, { etag: token }))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcome(await release(opsB, stop.id, body, { etag: token }))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect((await stopRows(stop.id))[0]?.released_at).toBeNull();
    expect(await releaseEvents(stop.id)).toEqual([]);
  }, 300_000);
});

describe('returnPickupStopToPool: held by the database for every writer', () => {
  /** A statement as the key of the skip would send it, in a transaction that is rolled back whatever it answers. */
  async function asSkipKey(
    statements: readonly { text: string; values: unknown[] }[],
    key = 'pickup.stop.skip',
  ): Promise<string> {
    await routes.admin.query('begin');
    try {
      await routes.admin.query(
        `select set_config('melarc.principal_type', 'STAFF', true), set_config('melarc.authorization_key', $1, true), set_config('melarc.principal_id', $2, true)`,
        [key, ops.identity.id],
      );
      let last = 'allowed';
      for (const statement of statements) {
        await routes.admin.query(statement.text, statement.values);
        last = 'allowed';
      }
      return last;
    } catch (error) {
      return (error as Error).message;
    } finally {
      await routes.admin.query('rollback');
    }
  }

  // Break caught: a release of the claim of a stop skipped for another reason, of one that is not skipped, with another column written beside it, or cleared again; the rules of the act held by the service alone.
  it('refuses another reason, another column, a cleared release and a stop not skipped, whoever writes', async () => {
    const other = await skippedRun('VENDOR_REQUESTED_SKIP');
    const forOther = await asSkipKey([
      { text: `update pickup_stop set released_at = now() where id = $1`, values: [other.stop.id] },
    ]);
    expect(forOther).toMatch(/only from a stop that was skipped because the run was cut short/);
    const cut = await skippedRun();
    expect(
      await asSkipKey([
        {
          text: `update pickup_stop set released_at = now(), sequence = sequence + 5 where id = $1`,
          values: [cut.stop.id],
        },
      ]),
    ).toMatch(/resolved pickup stop is frozen but for the release of its claim/);
    const pending = await run({ stops: 1 });
    expect(
      await asSkipKey([
        {
          text: `update pickup_stop set released_at = now() where id = $1`,
          values: [stopAt(pending).id],
        },
      ]),
    ).toMatch(/skip of a stop moves it to SKIPPED/);
    // Under another key the release is not this act's: the cancellation of a request writes the skip of a stop and nothing else.
    expect(
      await asSkipKey(
        [
          {
            text: `update pickup_stop set released_at = now() where id = $1`,
            values: [cut.stop.id],
          },
        ],
        'pickup.request.cancel',
      ),
    ).toMatch(/writes the state, the moment and the reason/);
    // Released, it stays released: never changed or cleared, by anyone.
    expect((await release(ops, cut.stop.id)).status).toBe(200);
    expect(
      await asSkipKey([
        { text: `update pickup_stop set released_at = null where id = $1`, values: [cut.stop.id] },
      ]),
    ).toMatch(/never changed or cleared/);
    // The moment is the database's, whatever the writer gave.
    const timed = await skippedRun();
    await routes.admin.query('begin');
    try {
      await routes.admin.query(
        `select set_config('melarc.principal_type', 'STAFF', true), set_config('melarc.authorization_key', 'pickup.stop.skip', true), set_config('melarc.principal_id', $1, true)`,
        [ops.identity.id],
      );
      await routes.admin.query(
        `update pickup_stop set released_at = '2001-01-01T00:00:00Z' where id = $1`,
        [timed.stop.id],
      );
      const kept = await routes.admin.query<{ year: number }>(
        `select extract(year from released_at)::int as year from pickup_stop where id = $1`,
        [timed.stop.id],
      );
      expect(kept.rows[0]?.year).toBeGreaterThan(2020);
    } finally {
      await routes.admin.query('rollback');
    }
  }, 300_000);

  // Break caught: the mark of a rider lowered with no release (a request that stays claimed but looks free), by a statement that also writes something else of the request, or on a request of
  // a stop skipped for another reason.
  it('lowers the mark only after the release, only the mark, and only for a stop skipped because the run was cut short', async () => {
    const cut = await skippedRun();
    const lower = (requestId: string) => ({
      text: `update pickup_request set rider_assigned = false where id = $1`,
      values: [requestId],
    });
    // The claim still holds the request: the mark stays.
    expect(await asSkipKey([lower(cut.stop.requestId)])).toMatch(
      /only when the claim of its stop skipped because the run was cut short has been released/,
    );
    // Released (in the same transaction), the mark may go, and nothing else of the request may go with it.
    const released = {
      text: `update pickup_stop set released_at = now() where id = $1`,
      values: [cut.stop.id],
    };
    expect(await asSkipKey([released, lower(cut.stop.requestId)])).toBe('allowed');
    expect(
      await asSkipKey([
        released,
        {
          text: `update pickup_request set rider_assigned = false, estimate_snapshot = '{}'::jsonb where id = $1`,
          values: [cut.stop.requestId],
        },
      ]),
    ).toMatch(/unmarks it as having a rider and changes nothing else/);
    // The mark is raised by no one under this key.
    expect(
      await asSkipKey([
        released,
        lower(cut.stop.requestId),
        {
          text: `update pickup_request set rider_assigned = true where id = $1`,
          values: [cut.stop.requestId],
        },
      ]),
    ).toMatch(/takes the mark of a rider from it and never gives it/);
    // A stop skipped for another reason: its claim is released by the cancellation of the run alone, never by this act, so the mark stays.
    const other = await skippedRun('VENDOR_REQUESTED_SKIP');
    expect(await asSkipKey([lower(other.stop.requestId)])).toMatch(
      /only when the claim of its stop skipped because the run was cut short has been released/,
    );
    // The request of the release is untouched by any refusal above.
    expect((await requestRow(cut.stop.requestId))[0]?.rider_assigned).toBe(true);
  }, 300_000);
});
