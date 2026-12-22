import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from './support/load-approvals.js';
import { pastToday } from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair pass over C1 and C2 (the audit of 15 December 2026, findings H4 and M1): a run cancelled with parcels approved for
 * conditional carry holds those parcels to a later day, however fresh their confirmation, and keeps every other parcel available (R3 §3.7·5,
 * `AC-SLICE-002-28`; X6, X44); the staff's reorder of a run that holds history takes the pending stops alone. Real orders, the real routes, the
 * real database. The reasons are fixtures of the catalogues whose words the Product Owner has not given (D-02-42).
 */
const REMOVAL = 'FIXTURE_RECOVERY_REMOVAL';
const CANCELLATION = 'FIXTURE_RECOVERY_CANCEL';
const RUNS = `${API}/delivery-runs`;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let called: ReturnType<typeof loadArrangements>['called'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
  ({ parcel, releasedRun, confirmedRun, called } = loadArrangements(routes, vendor, days, officer));
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [REMOVAL, CANCELLATION],
  );
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Run {
  readonly id: string;
  readonly state: string;
  readonly stops: readonly { id: string; order_id: string; state: string; sequence: number }[];
  readonly approval: { id: string; state: string; ended_cause: string | null } | null;
  readonly review_token?: string | null;
  readonly not_restored?: readonly { order_id: string; rules: string[] }[];
}
interface Problem {
  readonly code: string;
  readonly details?: { violations?: { pointer: string; rule: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const rules = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((violation) => violation.rule).toSorted();

async function readRun(actor: Actor, id: string): Promise<{ run: Run; etag: string }> {
  const response = await actor.client.get(`${RUNS}/${id}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}
const act = async (
  actor: Actor,
  id: string,
  path: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  actor.client.post(`${RUNS}/${id}/${path}`, body, {
    origin: OPS,
    headers: { 'If-Match': (await readRun(actor, id)).etag, 'Idempotency-Key': randomUUID() },
  });

/**
 * A cancellation as Ops makes it: **a load awaiting its receipt is cancelled only when the hub has accounted for each of its parcels** (R3 §3.7, decision 6), so the request names every pending
 * parcel with the reference of the count (a run with no live approval takes none of it into account).
 */
async function cancelRun(id: string): Promise<TestResponse> {
  const { run } = await readRun(officer, id);
  return act(officer, id, 'cancel', {
    reason_code: CANCELLATION,
    accounted_for: run.stops
      .filter((stop) => stop.state === 'PENDING')
      .map((stop) => ({
        order_id: stop.order_id,
        reference: `COUNT-${stop.order_id.slice(0, 8)}`,
      })),
  });
}

/** An approval as its officer asks it: with the token of the facts they were shown, where the run gives one. */
async function approve(id: string, body: Record<string, unknown> = {}): Promise<TestResponse> {
  const { run } = await readRun(officer, id);
  return act(approver, id, 'approve-load', {
    ...(run.review_token === undefined || run.review_token === null
      ? {}
      : { review_token: run.review_token }),
    ...body,
  });
}

/** A parcel nobody reached twice, fifteen minutes apart: the one Ops may carry with a reason. */
async function unreachedTwice(rider: Parameters<typeof called>[0], order: string): Promise<void> {
  await called(rider, order, { outcome: 'unreachable', reason_code: 'NO_ANSWER' });
  const both = await called(officer, order, {
    outcome: 'unreachable',
    reason_code: 'NOT_REACHABLE',
  });
  const [first, second] = both.confirmation_attempts.map((attempt) => attempt.attempt_id);
  // Both of today whatever the time of day, the gap between them.
  await pastToday(routes.admin, first ?? '', second ?? '');
}

const pooled = async (ids: readonly string[], date: string = days.today): Promise<string[]> => {
  const found: string[] = [];
  let token = '';
  do {
    const response = await officer.client.get(
      `${API}/ready-pool?service_date=${date}&page_size=100${token}`,
    );
    expect(response.status, response.text).toBe(200);
    const page = response.json() as {
      items: { order_id: string }[];
      next_page_token: string | null;
    };
    found.push(...page.items.map((item) => item.order_id));
    token = page.next_page_token === null ? '' : `&page_token=${page.next_page_token}`;
  } while (token !== '');
  return ids.filter((id) => found.includes(id));
};

const opened = (orderIds: readonly string[], date: string = days.today): Promise<TestResponse> =>
  officer.client.post(
    RUNS,
    { order_ids: orderIds, service_date: date },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );

const restrictions = async (order: string) =>
  routes.rows<{ held_through: string; source_run_id: string }>(
    `select held_through::text, source_run_id from delivery_carry_restriction where order_id = $1`,
    [order],
  );

async function movedCommitment(order: string, date: string): Promise<void> {
  await routes.admin.query('set session_replication_role = replica');
  try {
    await routes.admin.query(
      'update delivery_commitment set committed_date = $2 where order_id = $1 and superseded_at is null',
      [order, date],
    );
  } finally {
    await routes.admin.query('reset session_replication_role');
  }
}

describe('a cancelled run holds the parcels it carried to a later day (H4)', () => {
  // Break caught: a carried parcel that a fresh same-day confirmation puts back in the pool, in a new run, in the reopened one or in an approval, an
  // ordinary parcel held with it, a parcel carried by an approval that had already ended escaping the hold, or a promise rewritten.
  // AC-SLICE-002-57: clause: cancelling a run holds the parcels its approval carried conditionally to the next eligible day.
  it('holds the carried parcel through the day and keeps the ordinary ones available, even when the approval had ended', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [ordinary, conditional, restorable] = ready.orders as [string, string, string];
    const [, conditionalStop] = ready.run.stops as [string, string, string];
    await called(ready.rider, ordinary, { outcome: 'confirmed' });
    await called(ready.rider, restorable, { outcome: 'confirmed' });
    await unreachedTwice(ready.rider, conditional);
    const approved = await approve(ready.run.id, {
      kept: [{ stop_id: conditionalStop, reason: 'The rider will try again on the way' }],
    });
    expect(approved.status, approved.text).toBe(200);
    // The approval ends before the cancellation: a withdrawal by the officer.
    const withdrawn = await act(approver, ready.run.id, 'withdraw-approval', {
      reason: 'The load is being rearranged',
    });
    expect(withdrawn.status, withdrawn.text).toBe(200);
    const cancelled = await cancelRun(ready.run.id);
    expect(cancelled.status, cancelled.text).toBe(200);
    expect(await restrictions(ordinary)).toEqual([]);
    expect(await restrictions(restorable)).toEqual([]);
    expect(await restrictions(conditional)).toEqual([
      { held_through: days.today, source_run_id: ready.run.id },
    ]);
    // No promise is moved by it.
    const promise = async (order: string) =>
      (
        await routes.rows<{ committed_date: string; sequence: number }>(
          `select committed_date::text, sequence from delivery_commitment where order_id = $1 and superseded_at is null`,
          [order],
        )
      )[0];
    expect(await promise(conditional)).toEqual({ committed_date: days.today, sequence: 1 });
    // A fresh confirmation the same day: the parcel is cleared again, and still takes no run of the day.
    await called(officer, conditional, { outcome: 'confirmed' });
    expect(await pooled([ordinary, conditional, restorable])).toEqual([ordinary, restorable]);
    const again = await opened([conditional]);
    expect(again.status, again.text).toBe(400);
    expect(rules(again)).toEqual(['held_to_next_day']);
    const other = await opened([ordinary]);
    expect(other.status, other.text).toBe(201);
    const added = await act(officer, (other.json() as Run).id, 'add-stops', {
      order_ids: [conditional],
    });
    expect(added.status, added.text).toBe(400);
    expect(rules(added)).toEqual(['held_to_next_day']);
    // The original run, reopened, takes the eligible work back once and not what is on another draft or what it carried; its history stays.
    const reopened = await act(officer, ready.run.id, 'reopen', { note: 'The afternoon needs it' });
    expect(reopened.status, reopened.text).toBe(200);
    const body = reopened.json() as Run;
    expect(body.not_restored?.map((each) => each.order_id).toSorted()).toEqual(
      [ordinary, conditional].toSorted(),
    );
    expect(body.not_restored?.find((each) => each.order_id === conditional)?.rules).toContain(
      'held_to_next_day',
    );
    expect(body.not_restored?.find((each) => each.order_id === ordinary)?.rules).toContain(
      'already_on_a_run',
    );
    expect(
      body.stops.filter((stop) => stop.state === 'PENDING').map((stop) => stop.order_id),
    ).toEqual([restorable]);
    expect(body.stops.filter((stop) => stop.state === 'SKIPPED')).toHaveLength(3);
    expect(body.approval).toMatchObject({ state: 'WITHDRAWN' });
    // A writer outside the routes that puts the carried parcel on a draft is refused at the approval too.
    const strict = await releasedRun([parcel()]);
    await routes.admin.query(
      `insert into delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence) values ($1, $2, $3, $4, 2)`,
      [randomUUID(), strict.run.id, conditional, HUB_A],
    );
    expect(rules(await approve(strict.run.id))).toContain('held_to_next_day');
    expect((await cancelRun(strict.run.id)).status).toBe(200);
    // A later day its promise names takes the parcel again: the promise is moved by the fixture, as the task that re-promises it will.
    await movedCommitment(conditional, days.day);
    expect(await pooled([conditional], days.day)).toEqual([conditional]);
    const later = await opened([conditional], days.day);
    expect(later.status, later.text).toBe(201);
    expect((await promise(conditional))?.committed_date).toBe(days.day);
  });

  // Break caught: a parcel taken off the run before the cancellation held by the run it left, or a repeated cancellation writing twice.
  it('holds only what the cancelled run still carried, once, whatever the number of cancellations', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [first, second] = ready.orders as [string, string];
    const [firstStop, secondStop] = ready.run.stops as [string, string];
    await unreachedTwice(ready.rider, first);
    await unreachedTwice(ready.rider, second);
    const approved = await approve(ready.run.id, {
      kept: [
        { stop_id: firstStop, reason: 'Reviewed with the rider' },
        { stop_id: secondStop, reason: 'Reviewed with the rider' },
      ],
    });
    expect(approved.status, approved.text).toBe(200);
    // The first parcel leaves the run before the cancellation: the run no longer carries it, and its holder, not this run, decides about it.
    const off = await act(officer, ready.run.id, 'remove-stop', {
      stop_ids: [firstStop],
      reason_code: REMOVAL,
    });
    expect(off.status, off.text).toBe(200);
    expect((await cancelRun(ready.run.id)).status).toBe(200);
    expect(await restrictions(first)).toEqual([]);
    expect((await restrictions(second)).length).toBe(1);
    // Reopened, the run takes the carried parcel back for no one; cancelled again, it holds the same parcel once, not twice.
    const reopened = await act(officer, ready.run.id, 'reopen', { note: 'The day is not over' });
    expect(reopened.status, reopened.text).toBe(200);
    expect((reopened.json() as Run).not_restored?.map((each) => each.order_id)).toEqual([second]);
    expect((await cancelRun(ready.run.id)).status).toBe(200);
    expect((await restrictions(second)).length).toBe(1);
  });

  // Break caught (close-out of 15 December 2026): the latest approval of ANY kind judged instead of the latest that carried the parcel, so that an
  // approval for conditional travel, the rider's later callback and a normal approval leave the cancelled run's parcel free to enter the same day;
  // a parcel the run no longer held held by it; a repeat writing twice; a promise rewritten.
  it('holds a parcel an earlier approval carried though its rider then confirmed it and a later approval cleared it', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [carried, ordinary, moved] = ready.orders as [string, string, string];
    const [carriedStop, , movedStop] = ready.run.stops as [string, string, string];
    await called(ready.rider, ordinary, { outcome: 'confirmed' });
    await unreachedTwice(ready.rider, carried);
    await unreachedTwice(ready.rider, moved);
    const first = await approve(ready.run.id, {
      kept: [
        { stop_id: carriedStop, reason: 'The rider will try again on the way' },
        { stop_id: movedStop, reason: 'The rider will try again on the way' },
      ],
    });
    expect(first.status, first.text).toBe(200);
    const firstApproval = (first.json() as Run).approval?.id ?? '';
    // The recipients call back: the rider's confirmations end the first approval, and a normal approval of the revised load follows.
    await called(ready.rider, carried, { outcome: 'confirmed' });
    await called(ready.rider, moved, { outcome: 'confirmed' });
    expect((await readRun(officer, ready.run.id)).run.approval).toMatchObject({
      id: firstApproval,
      state: 'WITHDRAWN',
      ended_cause: 'CALL_RECORDED',
    });
    const second = await approve(ready.run.id);
    expect(second.status, second.text).toBe(200);
    // One parcel is then given to another draft, which keeps its own say; the load is approved normally once more.
    const target = await arrangedDeliveryRun(routes.admin, { orders: [], date: days.today });
    const gone = await act(officer, ready.run.id, 'transfer-stops', {
      stop_ids: [movedStop],
      target_run_id: target.id,
      target_etag: (await readRun(officer, target.id)).etag,
    });
    expect(gone.status, gone.text).toBe(200);
    expect((await approve(ready.run.id)).status).toBe(200);
    const cancelled = await cancelRun(ready.run.id);
    expect(cancelled.status, cancelled.text).toBe(200);
    // The parcel the first approval carried is held to a later day, by that approval; the others are not held by this run.
    expect(await restrictions(carried)).toEqual([
      { held_through: days.today, source_run_id: ready.run.id },
    ]);
    expect(
      await routes.rows<{ source_approval_id: string }>(
        `select source_approval_id from delivery_carry_restriction where order_id = $1`,
        [carried],
      ),
    ).toEqual([{ source_approval_id: firstApproval }]);
    expect(await restrictions(ordinary)).toEqual([]);
    expect(await restrictions(moved)).toEqual([]);
    expect(await pooled([carried, ordinary, moved])).toEqual([ordinary]);
    const again = await opened([carried]);
    expect(again.status, again.text).toBe(400);
    expect(rules(again)).toEqual(['held_to_next_day']);
    const other = await opened([ordinary]);
    expect(other.status, other.text).toBe(201);
    const added = await act(officer, (other.json() as Run).id, 'add-stops', {
      order_ids: [carried],
    });
    expect(added.status, added.text).toBe(400);
    expect(rules(added)).toEqual(['held_to_next_day']);
    // The same-day reopening gives back what the day may still take: the parcel that was never carried is on the draft just made, the carried one
    // is held and the one on the other draft stays there.
    const reopened = await act(officer, ready.run.id, 'reopen', { note: 'The day is not over' });
    expect(reopened.status, reopened.text).toBe(200);
    const body = reopened.json() as Run;
    expect(body.not_restored?.find((each) => each.order_id === carried)?.rules).toContain(
      'held_to_next_day',
    );
    expect(
      body.stops.filter((stop) => stop.state === 'PENDING').map((stop) => stop.order_id),
    ).toEqual([]);
    // Cancelled again, the run writes the hold once, with the same source; no promise has moved.
    expect((await cancelRun(ready.run.id)).status).toBe(200);
    expect((await restrictions(carried)).length).toBe(1);
    expect(
      await routes.rows<{ source_approval_id: string }>(
        `select source_approval_id from delivery_carry_restriction where order_id = $1`,
        [carried],
      ),
    ).toEqual([{ source_approval_id: firstApproval }]);
    expect(
      await routes.rows<{ committed_date: string }>(
        `select committed_date::text from delivery_commitment where order_id = $1 and superseded_at is null`,
        [carried],
      ),
    ).toEqual([{ committed_date: days.today }]);
  });

  // Break caught: a parcel that was confirmed by its rider (not carried) held after a cancellation, or the hold written for a draft nobody approved.
  it('holds nothing of a run that was never approved, or whose parcels the rider confirmed', async () => {
    const approvedRun = await confirmedRun([parcel()]);
    expect((await approve(approvedRun.run.id)).status).toBe(200);
    expect((await cancelRun(approvedRun.run.id)).status).toBe(200);
    expect(await restrictions(approvedRun.orders[0] ?? '')).toEqual([]);
    const plain = await releasedRun([parcel()]);
    expect((await cancelRun(plain.run.id)).status).toBe(200);
    expect(await restrictions(plain.orders[0] ?? '')).toEqual([]);
  });
});

describe('the staff’s reorder of a run that holds history (M1)', () => {
  // Break caught: a run of sixty-four parcels that history makes impossible to reorder, a history stop moved, or a foreign stop taken.
  it('takes the pending stops alone, keeps the history where it was and refuses a repeated or foreign stop', async () => {
    const made = await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: 65 }, () => parcel()),
    );
    const run = await arrangedDeliveryRun(routes.admin, {
      orders: made.slice(0, 64),
      date: days.today,
    });
    const [gone] = run.stops as [string];
    const removed = await act(officer, run.id, 'remove-stop', {
      stop_ids: [gone],
      reason_code: REMOVAL,
    });
    expect(removed.status, removed.text).toBe(200);
    const added = await act(officer, run.id, 'add-stops', { order_ids: [made[64] ?? ''] });
    expect(added.status, added.text).toBe(200);
    const now = (await readRun(officer, run.id)).run;
    expect(now.stops).toHaveLength(65);
    const pending = now.stops.filter((stop) => stop.state === 'PENDING');
    expect(pending).toHaveLength(64);
    const history = now.stops.find((stop) => stop.id === gone);
    // The 65th live parcel is refused: sixty-four is the ceiling of what a run holds, history aside.
    const [extra] = await doorstepOrders(routes, vendor, days, [parcel()]);
    const full = await act(officer, run.id, 'add-stops', { order_ids: [extra ?? ''] });
    expect(full.status, full.text).toBe(400);
    const reordered = async (ids: readonly string[]): Promise<TestResponse> => {
      const etag = (await readRun(officer, run.id)).etag;
      return officer.client.put(
        `${RUNS}/${run.id}/stops`,
        { ordered_stop_ids: ids },
        { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
      );
    };
    const reversed = pending.map((stop) => stop.id).toReversed();
    const done = await reordered(reversed);
    expect(done.status, done.text).toBe(200);
    const after = (done.json() as Run).stops;
    expect(after.find((stop) => stop.id === gone)).toMatchObject({
      state: 'SKIPPED',
      sequence: history?.sequence,
    });
    expect(
      after
        .filter((stop) => stop.state === 'PENDING')
        .toSorted((a, b) => a.sequence - b.sequence)
        .map((stop) => stop.id),
    ).toEqual(reversed);
    // A stop twice, a stop of another run, a skipped stop in the list: each refused, and nothing moves.
    const repeated = await reordered([
      reversed[0] ?? '',
      ...reversed.slice(1, 63),
      reversed[0] ?? '',
    ]);
    expect(repeated.status, repeated.text).toBe(400);
    expect(rules(repeated)).toContain('duplicate');
    const stranger = await reordered([...reversed.slice(0, 63), randomUUID()]);
    expect(stranger.status, stranger.text).toBe(400);
    expect(rules(stranger)).toContain('not_on_run');
    const withHistory = await reordered([gone, ...reversed.slice(0, 63)]);
    expect(withHistory.status, withHistory.text).toBe(400);
    const partial = await reordered(reversed.slice(0, 63));
    expect(partial.status, partial.text).toBe(400);
    expect(rules(partial)).toContain('incomplete');
  }, 300_000);

  // Break caught: a run reopened with every stop restored that holds more stops than its list may name (33 and 33 are 66).
  it('orders a reopened run whose history and new stops are more than sixty-four', async () => {
    const made = await doorstepOrders(
      routes,
      vendor,
      days,
      Array.from({ length: 33 }, () => parcel()),
    );
    const run = await arrangedDeliveryRun(routes.admin, { orders: made, date: days.today });
    expect((await cancelRun(run.id)).status).toBe(200);
    const reopened = await act(officer, run.id, 'reopen', { note: 'The day is not over' });
    expect(reopened.status, reopened.text).toBe(200);
    const now = (await readRun(officer, run.id)).run;
    expect(now.stops).toHaveLength(66);
    const pending = now.stops.filter((stop) => stop.state === 'PENDING').map((stop) => stop.id);
    expect(pending).toHaveLength(33);
    const put = async (ids: readonly string[]): Promise<TestResponse> =>
      officer.client.put(
        `${RUNS}/${run.id}/stops`,
        { ordered_stop_ids: ids },
        {
          origin: OPS,
          headers: {
            'If-Match': (await readRun(officer, run.id)).etag,
            'Idempotency-Key': randomUUID(),
          },
        },
      );
    expect((await put(pending.toReversed())).status).toBe(200);
    // The whole of it, history included, is more than a list may hold: it was never possible to name it.
    expect((await put(now.stops.map((stop) => stop.id))).status).toBe(400);
  }, 300_000);

  // Break caught: the full list that has always been valid refused once the pending-only one is allowed, or a history stop moved by either.
  it('still takes the full list while the run holds history and its stops are within sixty-four', async () => {
    const made = await doorstepOrders(routes, vendor, days, [parcel(), parcel(), parcel()]);
    const run = await arrangedDeliveryRun(routes.admin, { orders: made, date: days.today });
    const [one, two, three] = run.stops as [string, string, string];
    expect(
      (await act(officer, run.id, 'remove-stop', { stop_ids: [two], reason_code: REMOVAL })).status,
    ).toBe(200);
    const put = async (ids: readonly string[]): Promise<TestResponse> =>
      officer.client.put(
        `${RUNS}/${run.id}/stops`,
        { ordered_stop_ids: ids },
        {
          origin: OPS,
          headers: {
            'If-Match': (await readRun(officer, run.id)).etag,
            'Idempotency-Key': randomUUID(),
          },
        },
      );
    // The history at its own place, the pending stops exchanged.
    const full = await put([three, two, one]);
    expect(full.status, full.text).toBe(200);
    const misplaced = await put([two, three, one]);
    expect(misplaced.status, misplaced.text).toBe(400);
    expect(rules(misplaced)).toContain('resolved_stop_moved');
    // The pending stops alone, exchanged again; the history has not moved.
    const pendingOnly = await put([one, three]);
    expect(pendingOnly.status, pendingOnly.text).toBe(200);
    const final = (await readRun(officer, run.id)).run.stops;
    expect(
      final.toSorted((a, b) => a.sequence - b.sequence).map((stop) => [stop.id, stop.sequence]),
    ).toEqual([
      [one, 1],
      [two, 2],
      [three, 3],
    ]);
  });
});

export type { DoorstepFacts };
