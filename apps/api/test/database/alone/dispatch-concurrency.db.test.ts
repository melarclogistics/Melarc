// Runs alone: two requests meet at one lock a third connection holds, the application's lock timeout (two seconds by default, lengthened here) must not be spent by the load of other files, and the server's count of deadlocks is read for the whole database.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../../src/platform/auth/clock/system.clock.adapter.js';
import type { TextMessageSender } from '../../../src/platform/auth/ports/text-message-sender.port.js';
import { WORKER_RUNTIME_ROLE } from '../../../src/platform/database/technical-roles.js';
import { DeliveryDayEnd } from '../../../src/platform/delivery/day-end/delivery-day-end.js';
import {
  createLanePolicy,
  OPEN_SETTINGS,
} from '../../../src/platform/notifications/lane-policy.js';
import { NotificationLane } from '../../../src/platform/notifications/notification-lane.js';
import { NotificationStore } from '../../../src/platform/notifications/notification-store.js';
import {
  templateOf,
  wordingDigest,
  type Template,
} from '../../../src/platform/notifications/templates.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import {
  answerOf,
  deadlocksOf,
  holdAfterInsert,
  holdKey,
  isDeadlock,
  lockRow,
  meetAt,
  settledDeadlocks,
  type Act,
} from '../support/dispatch-races.js';
import { arrangedDeliveryRun } from '../support/delivery-runs.js';
import { arrangedRider } from '../support/runs.js';
import { addDays, setRescheduleWindow, weekdayOf } from '../support/commitment-fixtures.js';
import { doorstepOrders } from '../support/doorstep-orders.js';
import { bundleThatApproves, dayEndsAt2359, loadArrangements } from '../support/load-approvals.js';
import {
  acknowledged,
  acknowledges,
  approvedLoad,
  recalls,
  riderReads,
  staffReads,
  starts,
  type Approved,
  type RunFacts,
} from '../support/load-receipts.js';
import { manifestDays, type ManifestDays } from '../support/manifest-days.js';
import { seedHubConfiguration } from '../support/seeded.js';
import { API, HUB_A, OPS, type Actor } from '../support/staff-routes.js';
import { holdingArea, noAnswer, post as holdingPost } from '../support/holding-area.js';
import { buildService, type BuiltService } from '../support/service.js';
import { clientFor } from '../support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from '../support/vendor-routes.js';
import { APPROVE_CORRECTION } from '../support/terms-agreement.js';

/**
 * SLICE-002, Batch 12, Part D2 of E7 (the owner's 20 December 2026 assignment; acceptance record section 3, "The races, pair by pair"; `AC-SLICE-002-11`, `-16`, `-28`, `-29`, `-36`, `-48`, `-51`, `-53`, `-54`, `-59`, `-61`, `-63`, `-65`, `-66`, `-71`): the races of the
 * run's side, **each pair on two real connections of the application behind a lock a third connection holds** (`support/dispatch-races.ts`), the first of the two seen waiting before the second is sent, both
 * seen waiting at once (two server processes, each in its own transaction) before the lock is let go, and **each order the pair can arrive in made to happen**, not left to the machine. What each pair must show:
 * exactly one winner where the outcomes exclude each other, the answer the loser is told (status, code and rule), the state the database holds afterwards, one audit event for each accepted act and none for
 * the refused, no second record, the retry of the winner answered as it was and the amounts of cash the receipt expects; and, for the whole file, that **the server broke no deadlock** (its own count, read once
 * the backends have flushed it, and no answer of any race a `5xx`). The pairs whose races are already proved in another file, with their orders, are listed with the file and the title (`HELD_ELSEWHERE`), and the
 * file that lists them fails when a title is gone.
 *
 * **Fixture-only authority.** `dispatch.run.dispatch` is granted to no real bundle: the approvers here hold a fixture copy of Operations Staff's grants and that key, as the receipt, recall and start tests do.
 * **A closed day (decision 5 of 22 December 2026):** the runs of these races are fixtures dated today and no case makes a run through the planning route (which the hub refuses on a day it does not work), so **every case runs on every day, a Sunday included**: with today read as a closed day, on 22 December 2026, all 61 cases still passed and none was deferred.
 */
const RUNS = `${API}/delivery-runs`;
const REMOVAL = 'FIXTURE_RACE_REMOVAL';
const CANCELLATION = 'FIXTURE_RACE_CANCELLATION';
/** The reason a planner gives when it leaves a parcel of the pool behind: the races of the drafts plan a few of the parcels of a day by hand. */
const BY_HAND = 'The race plans these parcels by hand';

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let colleague: Actor;
/** The role bundle whose officers may approve a load: the approver and the colleague hold it, in sessions of each case's own. */
let approvingBundle = '';
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let deadlocksAtStart = 0;
let work: BuiltService;
let dayEnd: DeliveryDayEnd;
let area: ReturnType<typeof holdingArea>;

beforeAll(async () => {
  routes = await startVendorRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approvingBundle = await bundleThatApproves(routes);
  approver = await routes.actor(approvingBundle, HUB_A);
  colleague = await routes.actor(approvingBundle, HUB_A);
  ({ parcel, confirmedRun, releasedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 30);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false)`,
    [REMOVAL, CANCELLATION],
  );
  work = buildService(routes.database, { poolMax: 4, login: WORKER_RUNTIME_ROLE });
  dayEnd = new DeliveryDayEnd({ database: work.service, clock: new SystemClock() });
  area = holdingArea({ routes, officer, lane: dayEnd });
  deadlocksAtStart = await deadlocksOf(routes.database);
}, 300_000);

afterAll(async () => {
  await work.close();
  await routes.stop();
});

/**
 * Sessions of their own for each case. The limiter counts a session's requests (120 a minute), and the cases of this file ask a great many of one officer's: on a runner that is quick the second half of the file falls
 * inside one minute, and the answer under test is then a `429` (hosted run 51144334164: the correction of a race ended before it was seen waiting for a lock, and the arrangements of five cases were refused). A session is a
 * row and its token, with no sign-in, so a case that makes its own costs next to nothing.
 */
beforeEach(async () => {
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approver = await routes.actor(approvingBundle, HUB_A);
  colleague = await routes.actor(approvingBundle, HUB_A);
  ({ parcel, confirmedRun, releasedRun } = loadArrangements(routes, vendor, days, officer));
  area = holdingArea({ routes, officer, lane: dayEnd });
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const count = async (text: string, values: unknown[] = []): Promise<number> =>
  Number((await rows<{ n: string }>(text, values))[0]?.n ?? 0);

/** The events of one code about one object, with who did it. */
const eventsOf = (code: string, objectId: string) =>
  rows<{ actor_id: string | null; actor_type: string; detail: Record<string, unknown> | null }>(
    `select actor_id, actor_type, detail from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, objectId],
  );
const approvalsOf = (runId: string) =>
  rows<{ id: string; state: string; ended_cause: string | null; approved_by: string }>(
    `select id, state, ended_cause, approved_by from delivery_run_approval where delivery_run_id = $1 order by approved_at, id`,
    [runId],
  );
const receiptsOf = (runId: string) =>
  rows<{
    id: string;
    state: string;
    method: string;
    recorded_by_type: string;
    recorded_by: string;
  }>(
    `select id, state, method, recorded_by_type, recorded_by from delivery_run_receipt where delivery_run_id = $1 order by received_at, id`,
    [runId],
  );
const runOf = async (runId: string) =>
  (
    await rows<{ state: string; version: string; dispatched_at: string | null }>(
      `select state, version::text, dispatched_at::text from delivery_run where id = $1`,
      [runId],
    )
  )[0];
const orderStates = async (orders: readonly string[]): Promise<string[]> =>
  (
    await rows<{ fulfilment_state: string }>(
      `select fulfilment_state from "order" where id = any($1::uuid[]) order by id`,
      [[...orders].toSorted()],
    )
  ).map((row) => row.fulfilment_state);

interface Problem {
  readonly code?: string;
  readonly details?: { rule?: string; violations?: { rule: string; code: string }[] };
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
/** The rule a refusal names, whether it is a plain one or the first of a list of violations. */
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

/** An approved load of parcels the recipient pays for (35.00 each), as the rider and the officer read it before a race begins. */
async function approvedRunOf(parcels: number): Promise<Approved> {
  const ready = await confirmedRun(
    Array.from({ length: parcels }, () => parcel({ intent: 'RECIPIENT_PAYS' })),
  );
  return approvedLoad(ready, approver, senior);
}

/** Every answer of a race is the application's own: a `5xx` is a failure the race caused (a deadlock reaches the caller as one). */
function noServerError(answers: Readonly<Record<string, TestResponse>>): void {
  for (const [name, answer] of Object.entries(answers)) {
    expect(answer.status, `${name}: ${answer.text.slice(0, 300)}`).toBeLessThan(500);
  }
}

describe('two officers approve one run on one ETag', () => {
  /** The run as two officers read it, then both ask to approve it on that `ETag` and that digest, the one named first reaching the run first. */
  async function raced(first: 'one' | 'other', sameOfficer = false) {
    const ready = await confirmedRun([
      parcel({ intent: 'RECIPIENT_PAYS' }),
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    const shown = await staffReads(senior, ready.run.id);
    const token = shown.run.review_token ?? '';
    const ask =
      (who: Actor, key: string): (() => Promise<TestResponse>) =>
      () =>
        who.client.post(
          `${RUNS}/${ready.run.id}/approve-load`,
          { review_token: token },
          { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': key } },
        );
    const keys = { one: randomUUID(), other: randomUUID() };
    const who = { one: approver, other: sameOfficer ? approver : colleague };
    if (sameOfficer) keys.other = keys.one;
    const acts: Record<'one' | 'other', Act<TestResponse>> = {
      one: { name: 'one', send: ask(who.one, keys.one) },
      other: { name: 'other', send: ask(who.other, keys.other) },
    };
    const queue = first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one];
    const done = await meetAt(routes.database, lockRow('delivery_run', ready.run.id), queue);
    noServerError(done.answers);
    return { ready, shown, keys, who, ask, ...done };
  }

  for (const first of ['one', 'other'] as const) {
    // Break caught: two approvals of the same read that both stand (two live approvals, two events), or a loser told anything but that the run has moved.
    // AC-SLICE-002-61: clause: two officers approving at once leave one live approval.
    it(`leaves one live approval and tells the other officer the run has moved, whichever of the two reached it first (${first} first)`, async () => {
      const { ready, answers, meeting, keys, who, ask } = await raced(first);
      const [winner, loser] =
        first === 'one' ? (['one', 'other'] as const) : (['other', 'one'] as const);
      expect(meeting.sent).toEqual([winner, loser]);
      expect(answers[winner]?.status, answers[winner]?.text).toBe(200);
      expect(answers[loser]?.status, answers[loser]?.text).toBe(409);
      expect(problem(answerOf(answers, loser)).code).toBe('STATE_CONFLICT');
      expect(ruleOf(answerOf(answers, loser))).toBe('etag_mismatch');
      // One approval, the winner's, and nothing of the loser: no second record, no event, no refusal's mark.
      const approvals = await approvalsOf(ready.run.id);
      expect(approvals.map((each) => each.state)).toEqual(['APPROVED']);
      expect(approvals[0]?.approved_by).toBe(who[winner].identity.id);
      const made = await eventsOf('dispatch.run.approved', ready.run.id);
      expect(made.map((each) => each.actor_id)).toEqual([who[winner].identity.id]);
      expect(await eventsOf('dispatch.run.rollback', ready.run.id)).toHaveLength(0);
      expect(
        await count(
          `select count(*) as n from delivery_run_approval_attempt where delivery_run_id = $1`,
          [ready.run.id],
        ),
      ).toBe(0);
      // The loser's request was taken back whole: no stored answer, so its key is still unused.
      expect(
        await count(
          `select count(*) as n from idempotency_record where principal_id = $1 and operation_id = 'approveDeliveryRunLoad' and idempotency_key = $2`,
          [who[loser].identity.id, keys[loser]],
        ),
      ).toBe(0);
      // The winner, told again under its key, is told what it was told, and nothing is made twice.
      const again = await ask(who[winner], keys[winner])();
      expect([again.status, again.text]).toEqual([200, answers[winner]?.text]);
      expect(await approvalsOf(ready.run.id)).toHaveLength(1);
      expect(await eventsOf('dispatch.run.approved', ready.run.id)).toHaveLength(1);
    });
  }

  // Break caught: a request that is repeated while its first is still in flight and makes a second approval, or one told the run has moved, or an event for each.
  // A request repeated while the first is in flight is told the first answer and makes one approval (no criterion states it; the contract does).
  it('answers the repeat of one request, sent while the first is in flight, with what the first answered, and makes one approval', async () => {
    const { ready, answers, meeting, keys } = await raced('one', true);
    expect(answers.one?.status, answers.one?.text).toBe(200);
    expect([answers.other?.status, answers.other?.text]).toEqual([200, answers.one?.text]);
    // The repeat waited for the first, not for the lock the holder held: the key of the first is what it met.
    expect(meeting.blockedBy.other).toContain(meeting.pids.one);
    expect(await approvalsOf(ready.run.id)).toHaveLength(1);
    expect(await eventsOf('dispatch.run.approved', ready.run.id)).toHaveLength(1);
    expect(
      await count(
        `select count(*) as n from idempotency_record where operation_id = 'approveDeliveryRunLoad' and idempotency_key = $1`,
        [keys.one],
      ),
    ).toBe(1);
  });
});

/** A day the hub works, at least two days on from today (a promise is revised to it). */
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

describe('the receipt of an approved load against each change that ends its approval', () => {
  /**
   * What each change is, how it is asked, and what each order of the pair must leave. `meets` is the lock the change and the receipt first share: the run for what is done to the run, the parcel for what is
   * done to a parcel. `cause` is how the approval ends when the change comes first; `after` is what the change is told once the load is received (the stale read it carried, and the rule a fresh read meets).
   */
  interface Change {
    readonly title: string;
    readonly meets: 'run' | 'order';
    readonly asks: (approved: Approved) => Promise<() => Promise<TestResponse>>;
    readonly cause: string;
    readonly status: number;
    readonly stale: string;
    readonly fresh: string;
    /** What the change leaves of itself, read from the database: a value that differs from `before` exactly when the change was made. */
    readonly mark: (approved: Approved) => Promise<string>;
  }

  const lostOf = (approved: Approved): string => approved.ready.orders[1] ?? '';
  const orderEtag = async (order: string): Promise<string> =>
    (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
  const post = (who: Actor, path: string, body: unknown, etag: string): Promise<TestResponse> =>
    who.client.post(path, body, {
      origin: OPS,
      headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() },
    });

  const changes: readonly Change[] = [
    {
      title: 'the taking off of a stop',
      meets: 'run',
      asks: async (approved) => {
        const { run } = approved.ready;
        const etag = (await staffReads(senior, run.id)).etag;
        return () =>
          post(
            officer,
            `${RUNS}/${run.id}/remove-stop`,
            { stop_ids: [run.stops[1]], reason_code: REMOVAL },
            etag,
          );
      },
      cause: 'STOPS_CHANGED',
      status: 200,
      stale: 'etag_mismatch',
      fresh: 'not_draft',
      mark: async (approved) =>
        String(
          await count(
            `select count(*) as n from delivery_stop where delivery_run_id = $1 and state = 'PENDING' and released_at is null`,
            [approved.ready.run.id],
          ),
        ),
    },
    {
      title: 'a call that disputes the fee',
      meets: 'order',
      asks: async (approved) => {
        const order = lostOf(approved);
        const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
        const version = (record.json() as { contact_version: string }).contact_version;
        return () =>
          approved.ready.rider.client.post(
            `${API}/orders/${order}/confirmation/attempts`,
            {
              contact_version: version,
              outcome: 'unreachable',
              reason_code: 'FEE_DISPUTED',
              note: 'Says the shop pays',
            },
            { headers: { 'Idempotency-Key': randomUUID() } },
          );
      },
      cause: 'CALL_RECORDED',
      status: 201,
      stale: 'checkpoint_closed',
      fresh: 'checkpoint_closed',
      mark: async (approved) =>
        String(
          await count(`select count(*) as n from recipient_contact_attempt where order_id = $1`, [
            lostOf(approved),
          ]),
        ),
    },
    {
      title: 'a correction of the recipient’s number',
      meets: 'order',
      asks: async (approved) => {
        const order = lostOf(approved);
        const etag = await orderEtag(order);
        return () =>
          post(
            officer,
            `${API}/orders/${order}/recipient-correction`,
            { note: 'The recipient gave another number', recipient: { phone: '+233240788899' } },
            etag,
          );
      },
      cause: 'CONTACT_CHANGED',
      status: 200,
      stale: 'stale',
      fresh: 'order_dispatched',
      mark: async (approved) =>
        (
          await rows<{ phone: string }>(
            `select recipient ->> 'phone' as phone from "order" where id = $1`,
            [lostOf(approved)],
          )
        )[0]?.phone ?? '',
    },
    {
      title: 'a revision of the parcel’s day (the confirmation reset)',
      meets: 'order',
      asks: async (approved) => {
        const order = lostOf(approved);
        const promise = await officer.client.get(`${API}/orders/${order}/delivery-commitments`);
        const target = operatingAfter(days.today, 2);
        return () =>
          post(
            officer,
            `${API}/orders/${order}/delivery-commitment`,
            {
              committed_date: target,
              change_reason_code: 'CUSTOMER_DEFERRED',
              requested_by_party: 'RECIPIENT',
            },
            promise.header('etag') ?? '',
          );
      },
      cause: 'STOPS_CHANGED',
      status: 201,
      stale: 'not_before_dispatch',
      fresh: 'not_before_dispatch',
      mark: async (approved) =>
        String(
          await count(`select count(*) as n from delivery_commitment where order_id = $1`, [
            lostOf(approved),
          ]),
        ),
    },
    {
      title: 'a change of who pays',
      meets: 'order',
      asks: async (approved) => {
        const order = lostOf(approved);
        const etag = await orderEtag(order);
        return () =>
          post(
            officer,
            `${API}/orders/${order}/payer-correction`,
            { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed with the sender' },
            etag,
          );
      },
      cause: 'CHANGE_REQUESTED',
      status: 201,
      stale: 'stale',
      fresh: 'order_dispatched',
      mark: async (approved) =>
        String(
          await count(`select count(*) as n from payer_correction where order_id = $1`, [
            lostOf(approved),
          ]),
        ),
    },
  ];

  for (const change of changes) {
    for (const first of ['change', 'receipt'] as const) {
      // Break caught: a receipt that lands on a load the change has since made untrue (a load nobody approved is in the rider's hands), or a change that lands on a load already received (the rider holds a load that is no longer the list).
      // AC-SLICE-002-59, -61: clause: a superseded approval cannot be received; if an invalidating change commits first the stale load is refused, and if the receipt commits first the post-receipt rules apply.
      it(`${change.title} and the receipt of the load: ${first === 'change' ? 'the change reaching the run first ends the approval and the receipt is refused' : 'the receipt reaching the run first is kept and the change is refused'}`, async () => {
        const approved = await approvedRunOf(2);
        const { ready } = approved;
        const run = ready.run.id;
        const riderEtag = (await riderReads(ready.rider, run)).etag;
        const before = await change.mark(approved);
        const ask = await change.asks(approved);
        const receive = (): Promise<TestResponse> =>
          ready.rider.client.post(
            `${RUNS}/${run}/acknowledge-load`,
            { approval_id: approved.approval, review_token: approved.token },
            { headers: { 'If-Match': riderEtag } },
          );
        const acts: Record<'change' | 'receipt', Act<TestResponse>> = {
          change: { name: 'change', send: ask },
          receipt: { name: 'receipt', send: receive },
        };
        const hold =
          change.meets === 'run'
            ? lockRow('delivery_run', run)
            : lockRow('"order"', lostOf(approved));
        const { answers, meeting } = await meetAt(
          routes.database,
          hold,
          first === 'change' ? [acts.change, acts.receipt] : [acts.receipt, acts.change],
        );
        noServerError(answers);
        expect(meeting.sent[0]).toBe(first);
        const refused = answerOf(answers, first === 'change' ? 'receipt' : 'change');
        const made = answerOf(answers, first === 'change' ? 'change' : 'receipt');
        expect(made.status, made.text).toBe(first === 'change' ? change.status : 200);
        expect(refused.status, refused.text).toBe(409);
        expect(problem(refused).code).toBe('STATE_CONFLICT');
        const approvals = await approvalsOf(run);
        const dispatched = await eventsOf('dispatch.run.dispatched', run);
        const withdrawn = await eventsOf('dispatch.run.approval_withdrawn', run);
        const custody = await rows<{ state: string; expected_minor: string }>(
          `select state, expected_minor::text from rider_cash_custody where delivery_run_id = $1 order by order_id`,
          [run],
        );
        if (first === 'change') {
          // The approval was ended by the change, once, and nothing of the receipt stands.
          expect(ruleOf(refused)).toMatch(/^(etag_mismatch|approval_not_live)$/);
          expect(approvals.map((each) => [each.state, each.ended_cause])).toEqual([
            ['WITHDRAWN', change.cause],
          ]);
          expect(withdrawn).toHaveLength(1);
          expect(dispatched).toHaveLength(0);
          expect(await receiptsOf(run)).toHaveLength(0);
          expect(custody).toEqual([]);
          expect((await runOf(run))?.state).toBe('DRAFT');
          expect(await change.mark(approved)).not.toBe(before);
          // Asked again on the run as it now stands, the receipt is told the approval is no longer the live one.
          const fresh = await ready.rider.client.post(
            `${RUNS}/${run}/acknowledge-load`,
            { approval_id: approved.approval, review_token: approved.token },
            { headers: { 'If-Match': (await riderReads(ready.rider, run)).etag } },
          );
          expect(fresh.status, fresh.text).toBe(409);
          expect(ruleOf(fresh)).toBe('approval_not_live');
          expect(await receiptsOf(run)).toHaveLength(0);
        } else {
          // The load was received once, with one expectation of cash for each parcel the recipient owes, and the change was refused whole.
          expect(ruleOf(refused)).toBe(change.stale);
          expect(approvals.map((each) => [each.state, each.ended_cause])).toEqual([
            ['RECEIVED', 'RECEIVED'],
          ]);
          expect(withdrawn).toHaveLength(0);
          expect(dispatched).toHaveLength(1);
          const receipts = await receiptsOf(run);
          expect(receipts.map((each) => [each.state, each.method, each.recorded_by])).toEqual([
            ['ACTIVE', 'RIDER', ready.rider.id],
          ]);
          expect(custody).toEqual([
            { state: 'EXPECTED', expected_minor: '3500' },
            { state: 'EXPECTED', expected_minor: '3500' },
          ]);
          expect((await runOf(run))?.state).toBe('DISPATCHED');
          expect(await orderStates(ready.orders)).toEqual(['ASSIGNED', 'ASSIGNED']);
          expect(await change.mark(approved)).toBe(before);
          // Asked again on a fresh read of what it changes, the change is told the rule of a load that is already received.
          const again = await (await change.asks(approved))();
          expect(again.status, again.text).toBe(409);
          expect(ruleOf(again)).toBe(change.fresh);
          expect(await change.mark(approved)).toBe(before);
        }
        expect(await eventsOf('dispatch.run.dispatched', run)).toHaveLength(
          first === 'change' ? 0 : 1,
        );
      });
    }
  }
});

describe('the rider’s acknowledgement and Ops’s assisted receipt of one approval', () => {
  /** The same approval received by the rider and recorded by an officer on its word, the one named first reaching the run first. */
  async function raced(first: 'rider' | 'officer') {
    const approved = await approvedRunOf(2);
    const { ready } = approved;
    const run = ready.run.id;
    const riderEtag = (await riderReads(ready.rider, run)).etag;
    const staffEtag = (await staffReads(approver, run)).etag;
    const acts: Record<'rider' | 'officer', Act<TestResponse>> = {
      rider: {
        name: 'rider',
        send: () =>
          ready.rider.client.post(
            `${RUNS}/${run}/acknowledge-load`,
            { approval_id: approved.approval, review_token: approved.token },
            { headers: { 'If-Match': riderEtag } },
          ),
      },
      officer: {
        name: 'officer',
        send: () =>
          approver.client.post(
            `${RUNS}/${run}/record-receipt`,
            {
              approval_id: approved.approval,
              review_token: approved.token,
              confirmation_method: 'PHONE_CALL',
              reason: 'CONNECTIVITY_LOSS',
            },
            { origin: OPS, headers: { 'If-Match': staffEtag, 'Idempotency-Key': randomUUID() } },
          ),
      },
    };
    const done = await meetAt(
      routes.database,
      lockRow('delivery_run', run),
      first === 'rider' ? [acts.rider, acts.officer] : [acts.officer, acts.rider],
    );
    noServerError(done.answers);
    return { approved, ...done };
  }

  for (const first of ['rider', 'officer'] as const) {
    // Break caught: two requests for one approval that both receive (two receipts, two expectations of cash, two dispatches), or that leave two recorders or a receipt that hides who made it.
    // AC-SLICE-002-61, -63: clause: one live approval, one effective receipt, one dispatch, one expectation per parcel; the actual recorder stays visible; no proxy start.
    it(`makes one receipt, kept in the name of whoever reached the run first, and tells the other the same receipt (${first} first)`, async () => {
      const { approved, answers, meeting } = await raced(first);
      const { ready } = approved;
      const run = ready.run.id;
      const loser = first === 'rider' ? 'officer' : 'rider';
      expect(meeting.sent).toEqual([first, loser]);
      expect(answers[first]?.status, answers[first]?.text).toBe(200);
      expect(answers[loser]?.status, answers[loser]?.text).toBe(200);
      const told = (['rider', 'officer'] as const).map(
        (who) =>
          (
            answers[who]?.json() as {
              receipt: { id: string; method: string; recorded_by_type: string };
            }
          ).receipt,
      );
      const receipts = await receiptsOf(run);
      expect(receipts).toHaveLength(1);
      const [actual] = receipts;
      const method = first === 'rider' ? 'RIDER' : 'OPS_ASSISTED';
      expect(actual).toMatchObject({
        state: 'ACTIVE',
        method,
        recorded_by_type: first === 'rider' ? 'RIDER' : 'STAFF',
        recorded_by: first === 'rider' ? ready.rider.id : approver.identity.id,
      });
      // Both are told the one receipt, with its real recorder: the loser's answer is the stored one, not a second act.
      expect(told.map((each) => each.id)).toEqual([actual?.id, actual?.id]);
      expect(told.map((each) => each.method)).toEqual([method, method]);
      // One approval consumed once, one dispatch, one expectation of cash for each parcel the recipient owes, no proxy start.
      expect((await approvalsOf(run)).map((each) => [each.state, each.ended_cause])).toEqual([
        ['RECEIVED', 'RECEIVED'],
      ]);
      const dispatched = await eventsOf('dispatch.run.dispatched', run);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.detail).toMatchObject({ method });
      expect(await eventsOf('dispatch.run.rollback', run)).toHaveLength(0);
      expect(
        await rows(
          `select state, expected_minor::text from rider_cash_custody where delivery_run_id = $1 order by order_id`,
          [run],
        ),
      ).toEqual([
        { state: 'EXPECTED', expected_minor: '3500' },
        { state: 'EXPECTED', expected_minor: '3500' },
      ]);
      expect((await runOf(run))?.state).toBe('DISPATCHED');
      expect(await orderStates(ready.orders)).toEqual(['ASSIGNED', 'ASSIGNED']);
      expect(
        await rows(`select 1 from delivery_run where id = $1 and started_at is not null`, [run]),
      ).toHaveLength(0);
      // The rider told again is told the same receipt, and nothing is made twice.
      const again = await acknowledges(
        ready.rider,
        run,
        { approval_id: approved.approval, review_token: approved.token },
        (await riderReads(ready.rider, run)).etag,
      );
      expect(again.status, again.text).toBe(200);
      expect((again.json() as RunFacts).receipt?.id).toBe(actual?.id);
      expect(await receiptsOf(run)).toHaveLength(1);
      expect(await eventsOf('dispatch.run.dispatched', run)).toHaveLength(1);
    });
  }
});

describe('the rider’s start against the loss of its readiness', () => {
  /** What a rider can lose between the receipt and the departure: the officer marks it unavailable for the day, or its motorcycle is reported. */
  interface Loss {
    readonly title: string;
    readonly lose: (approved: Approved) => () => Promise<TestResponse>;
    readonly done: number;
  }
  const losses: readonly Loss[] = [
    {
      title: 'an officer marks the rider unavailable for the day',
      lose:
        ({ ready }) =>
        () =>
          senior.client.put(
            `${API}/riders/${ready.rider.id}/readiness`,
            { service_date: days.today, status: 'NOT_AVAILABLE' },
            { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
          ),
      done: 200,
    },
    {
      title: 'the rider’s motorcycle is reported',
      lose:
        ({ ready }) =>
        () =>
          ready.rider.client.post(
            `${API}/motorcycle-reports`,
            {
              motorcycle_registration: ready.registration,
              reference: `RACE-${randomUUID().slice(0, 6)}`,
              description: 'A flat tyre',
            },
            { headers: { 'Idempotency-Key': randomUUID() } },
          ),
      done: 201,
    },
  ];

  /** The rider's own lock, the one the approval, the receipt, the start and every writer of the rider's readiness meet at. */
  const holdRider =
    (rider: string) =>
    async (holder: import('pg').Client): Promise<void> => {
      await holder.query(
        `select pg_advisory_xact_lock(hashtextextended('melarc.delivery_approval.rider:' || $1::text, 0))`,
        [rider],
      );
    };

  for (const loss of losses) {
    for (const first of ['loss', 'start'] as const) {
      // Break caught: a run that departs although its rider lost its readiness (a parcel out for delivery with no motorcycle), or a loss that is refused or forgotten because a start was in flight.
      // AC-SLICE-002-16, -66: clause: the fourth checkpoint judges the rider again at the moment of the start; a departure is on a ready rider only.
      it(`${loss.title} and the start of its run: ${first === 'loss' ? 'the loss reaching the rider first refuses the start and leaves the load recallable' : 'the start reaching the rider first departs, and the loss is recorded after it'}`, async () => {
        const approved = await approvedRunOf(2);
        const { ready } = approved;
        const run = ready.run.id;
        const received = await acknowledged(ready.rider, approved);
        expect(received.status, received.text).toBe(200);
        const etag = (await riderReads(ready.rider, run)).etag;
        const acts: Record<'loss' | 'start', Act<TestResponse>> = {
          loss: { name: 'loss', send: loss.lose(approved) },
          start: { name: 'start', send: () => starts(ready.rider, run, etag) },
        };
        const { answers, meeting } = await meetAt(
          routes.database,
          holdRider(ready.rider.id),
          first === 'loss' ? [acts.loss, acts.start] : [acts.start, acts.loss],
        );
        noServerError(answers);
        expect(meeting.sent[0]).toBe(first);
        expect(answers.loss?.status, answers.loss?.text).toBe(loss.done);
        const departed = await rows(
          `select 1 from delivery_run_receipt_parcel p join delivery_run_receipt r on r.id = p.receipt_id where r.delivery_run_id = $1 and p.departed_at is not null`,
          [run],
        );
        const custody = () =>
          rows<{ state: string; expected_minor: string }>(
            `select state, expected_minor::text from rider_cash_custody where delivery_run_id = $1 order by order_id`,
            [run],
          );
        if (first === 'loss') {
          expect(answers.start?.status, answers.start?.text).toBe(422);
          expect(ruleOf(answerOf(answers, 'start'))).toBe('rider_not_ready');
          expect(['RIDER_UNAVAILABLE', 'NO_SERVICEABLE_MOTORCYCLE']).toContain(
            problem(answerOf(answers, 'start')).code,
          );
          // Nothing departed: the run is received and not started, its parcels are assigned, the rider's cash is still expected once for each parcel.
          expect(departed).toHaveLength(0);
          expect((await runOf(run))?.state).toBe('DISPATCHED');
          expect(await orderStates(ready.orders)).toEqual(['ASSIGNED', 'ASSIGNED']);
          expect(await eventsOf('dispatch.run.started', run)).toHaveLength(0);
          expect(await custody()).toEqual([
            { state: 'EXPECTED', expected_minor: '3500' },
            { state: 'EXPECTED', expected_minor: '3500' },
          ]);
          // The custody is not stranded: an officer recalls the load, and the parcels come back to the hub and the pool.
          const verified = ready.orders.map((order) => ({
            order_id: order,
            reference: `BIN-${order.slice(0, 6)}`,
          }));
          const recalled = await recalls(
            approver,
            run,
            { verified },
            (await staffReads(approver, run)).etag,
          );
          expect(recalled.status, recalled.text).toBe(200);
          expect((await runOf(run))?.state).toBe('DRAFT');
          expect((await receiptsOf(run)).map((each) => each.state)).toEqual(['RECALLED']);
          expect(await orderStates(ready.orders)).toEqual([
            'READY_FOR_DISPATCH',
            'READY_FOR_DISPATCH',
          ]);
        } else {
          expect(answers.start?.status, answers.start?.text).toBe(200);
          // The departure was judged on the rider as it stood and holds: both parcels are out, the run is in progress, and the loss that followed leaves them so.
          expect(departed).toHaveLength(2);
          expect((await runOf(run))?.state).toBe('IN_PROGRESS');
          expect(await orderStates(ready.orders)).toEqual(['OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY']);
          expect(await eventsOf('dispatch.run.started', run)).toHaveLength(1);
          expect((await custody()).map((each) => each.state)).toEqual(['EXPECTED', 'EXPECTED']);
        }
      });
    }
  }
});

/** A draft of the first operating day on from today, as the officer reads it when it is made: its stops and the version the next change is asked on. */
interface Draft {
  readonly id: string;
  readonly etag: string;
  readonly stops: readonly { readonly id: string; readonly order_id: string }[];
}

/** Orders that can be put on a draft of `days.day`, one for each parcel, made together. */
const plannableOrders = (count: number): Promise<string[]> =>
  doorstepOrders(
    routes,
    vendor,
    days,
    Array.from({ length: count }, () => parcel({ date: days.day, intent: 'RECIPIENT_PAYS' })),
  );

async function draftOf(orderIds: readonly string[]): Promise<Draft> {
  const made = await officer.client.post(
    RUNS,
    { order_ids: orderIds, service_date: days.day, priority_reason: BY_HAND },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(made.status, made.text).toBe(201);
  const run = made.json() as { id: string; stops: { id: string; order_id: string }[] };
  return { id: run.id, etag: made.header('etag') ?? '', stops: run.stops };
}

/** What the run holds now and the version a change would be asked on. */
const liveClaims = (orderIds: readonly string[]) =>
  rows<{ order_id: string; delivery_run_id: string }>(
    `select order_id, delivery_run_id from delivery_stop where order_id = any($1::uuid[]) and released_at is null order by order_id`,
    [[...orderIds].toSorted()],
  );
const etagNow = async (runId: string): Promise<string> => (await staffReads(senior, runId)).etag;

describe('one order added to two runs at once', () => {
  /** The order is asked for by two officers, for two drafts (an addition each) or for an addition and a new run, the one named first reaching the order first. */
  async function raced(
    kind: 'two additions' | 'an addition and a creation',
    first: 'one' | 'other',
  ) {
    const [wanted, theirs, others] = (await plannableOrders(3)) as [string, string, string];
    const one = await draftOf([theirs]);
    const two = await draftOf([others]);
    const add = (who: Actor, into: Draft) => () =>
      who.client.post(
        `${RUNS}/${into.id}/add-stops`,
        { order_ids: [wanted], priority_reason: BY_HAND },
        { origin: OPS, headers: { 'If-Match': into.etag, 'Idempotency-Key': randomUUID() } },
      );
    const create = (who: Actor) => () =>
      who.client.post(
        RUNS,
        { order_ids: [wanted], service_date: days.day, priority_reason: BY_HAND },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
    const acts: Record<'one' | 'other', Act<TestResponse>> = {
      one: { name: 'one', send: add(officer, one) },
      other: {
        name: 'other',
        send: kind === 'two additions' ? add(colleague, two) : create(colleague),
      },
    };
    const runsBefore = await count(`select count(*) as n from delivery_run`);
    const done = await meetAt(
      routes.database,
      lockRow('"order"', wanted),
      first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one],
    );
    noServerError(done.answers);
    return { wanted, one, two, runsBefore, ...done };
  }

  for (const kind of ['two additions', 'an addition and a creation'] as const) {
    for (const first of ['one', 'other'] as const) {
      // Break caught: one order claimed by two runs (a parcel on two riders' lists), or an order given to neither (lost), or the loser's run changed although its request was refused.
      // AC-SLICE-002-11, -51: clause: the first saved assignment reserves the parcel; a parcel is on one run at a time.
      it(`gives the order to the run that reached it first and tells the other officer it is already on a run, leaving its run as it was (${kind}, ${first} first)`, async () => {
        const { wanted, one, two, runsBefore, answers, meeting } = await raced(kind, first);
        const loser = first === 'one' ? 'other' : 'one';
        expect(meeting.sent).toEqual([first, loser]);
        const won = answerOf(answers, first);
        const lost = answerOf(answers, loser);
        expect(won.status, won.text).toBe(
          first === 'other' && kind === 'an addition and a creation' ? 201 : 200,
        );
        expect(lost.status, lost.text).toBe(409);
        expect(problem(lost).code).toBe('STATE_CONFLICT');
        expect(
          (problem(lost).details?.violations ?? []).map((each) => each.rule),
          lost.text,
        ).toContain('already_on_a_run');
        // One live claim of the parcel, on the winner's run, and the history of the other run is what it was: no stop, no event, no new version.
        const claims = await liveClaims([wanted]);
        expect(claims).toHaveLength(1);
        const winnerRun =
          kind === 'an addition and a creation' && first === 'other'
            ? (won.json() as { id: string }).id
            : first === 'one'
              ? one.id
              : two.id;
        expect(claims[0]?.delivery_run_id).toBe(winnerRun);
        // One event for the one act that was accepted: the addition on the run that took the order, or the creation of the run that was made for it.
        const additionWon = kind === 'two additions' || first === 'one';
        expect(await eventsOf('dispatch.run.stops_added', winnerRun)).toHaveLength(
          additionWon ? 1 : 0,
        );
        expect(await eventsOf('dispatch.run.created', winnerRun)).toHaveLength(1);
        if (kind === 'two additions') {
          const losingRun = first === 'one' ? two : one;
          expect(await eventsOf('dispatch.run.stops_added', losingRun.id)).toHaveLength(0);
          expect(await etagNow(losingRun.id)).toBe(losingRun.etag);
          expect(await liveClaims(losingRun.stops.map((stop) => stop.order_id))).toHaveLength(1);
        } else {
          expect(await count(`select count(*) as n from delivery_run`)).toBe(
            runsBefore + (first === 'other' ? 1 : 0),
          );
        }
      });
    }
  }
});

describe('a transfer between two drafts and the cancellation of either', () => {
  /**
   * Two drafts of two parcels each, and the one that is told to `cancelled` is the one with the lower identifier: both requests ask for that run's lock first (a transfer takes
   * its two runs in identifier order), so that they meet at it and the order they were sent in is the order they get it.
   */
  async function raced(which: 'source' | 'destination', first: 'transfer' | 'cancel') {
    const orders = await plannableOrders(4);
    const made = [await draftOf(orders.slice(0, 2)), await draftOf(orders.slice(2))];
    const [lower, higher] = made.toSorted((left, right) => left.id.localeCompare(right.id)) as [
      Draft,
      Draft,
    ];
    const [source, destination] = which === 'source' ? [lower, higher] : [higher, lower];
    const cancelled = which === 'source' ? source : destination;
    const moving = source.stops[1];
    const asks = {
      transfer: () =>
        officer.client.post(
          `${RUNS}/${source.id}/transfer-stops`,
          { stop_ids: [moving?.id], target_run_id: destination.id, target_etag: destination.etag },
          { origin: OPS, headers: { 'If-Match': source.etag, 'Idempotency-Key': randomUUID() } },
        ),
      cancel: () =>
        colleague.client.post(
          `${RUNS}/${cancelled.id}/cancel`,
          { reason_code: CANCELLATION },
          { origin: OPS, headers: { 'If-Match': cancelled.etag, 'Idempotency-Key': randomUUID() } },
        ),
    };
    const done = await meetAt(
      routes.database,
      lockRow('delivery_run', lower.id),
      first === 'transfer'
        ? [
            { name: 'transfer', send: asks.transfer },
            { name: 'cancel', send: asks.cancel },
          ]
        : [
            { name: 'cancel', send: asks.cancel },
            { name: 'transfer', send: asks.transfer },
          ],
    );
    noServerError(done.answers);
    return { orders, source, destination, cancelled, moving, asks, ...done };
  }

  for (const which of ['source', 'destination'] as const) {
    for (const first of ['transfer', 'cancel'] as const) {
      // Break caught: a parcel moved onto a run that is cancelled in the same moment (a claim on a cancelled run, or a parcel nobody holds), or a parcel left on both runs, or a cancellation that loses the parcel it released.
      // AC-SLICE-002-54, -28: clause: a transfer is one act that leaves both drafts as they were if any part fails; a cancelled draft releases its parcels; a transfer racing the cancellation of either run leaves one valid claim for each parcel and a consistent history of stops.
      it(
        first === 'transfer'
          ? 'the transfer reaching the lock first moves the stop and the cancellation of the ' +
              which +
              ' run is told the run has moved'
          : 'the cancellation of the ' +
              which +
              ' run reaching the lock first holds and the transfer is refused with nothing moved',
        async () => {
          const { orders, source, destination, cancelled, moving, asks, answers, meeting } =
            await raced(which, first);
          expect(meeting.sent[0]).toBe(first);
          const moved = answerOf(answers, 'transfer');
          const stopped = answerOf(answers, 'cancel');
          const claims = await liveClaims(orders);
          const stopsOf = (runId: string) =>
            rows<{ order_id: string; state: string; skip: string | null; live: boolean }>(
              `select order_id, state, skip_snapshot ->> 'reason_code' as skip, released_at is null as live from delivery_stop where delivery_run_id = $1 order by sequence, id`,
              [runId],
            );
          if (first === 'transfer') {
            expect(moved.status, moved.text).toBe(200);
            expect(stopped.status, stopped.text).toBe(409);
            expect(problem(stopped).code).toBe('STATE_CONFLICT');
            expect(ruleOf(stopped)).toBe('etag_mismatch');
            // The parcel moved is on the destination once, and left the source as a removal; every parcel has one claim and no run is cancelled.
            expect(claims).toHaveLength(4);
            expect(claims.find((each) => each.order_id === moving?.order_id)?.delivery_run_id).toBe(
              destination.id,
            );
            expect(
              (await stopsOf(source.id)).filter((stop) => stop.order_id === moving?.order_id),
            ).toEqual([
              { order_id: moving?.order_id, state: 'SKIPPED', skip: 'STOP_REMOVED', live: false },
            ]);
            expect((await runOf(source.id))?.state).toBe('DRAFT');
            expect((await runOf(destination.id))?.state).toBe('DRAFT');
            expect(await eventsOf('dispatch.run.stops_transferred', source.id)).toHaveLength(1);
            expect(await eventsOf('dispatch.run.cancelled', cancelled.id)).toHaveLength(0);
            // Asked again on the run as it now stands, the cancellation is made, and the parcel that moved stays where it went.
            const again = await colleague.client.post(
              `${RUNS}/${cancelled.id}/cancel`,
              { reason_code: CANCELLATION },
              {
                origin: OPS,
                headers: {
                  'If-Match': await etagNow(cancelled.id),
                  'Idempotency-Key': randomUUID(),
                },
              },
            );
            expect(again.status, again.text).toBe(200);
            expect((await runOf(cancelled.id))?.state).toBe('CANCELLED');
            const after = await liveClaims(orders);
            const keep = which === 'source' ? destination.id : source.id;
            expect(after.every((each) => each.delivery_run_id === keep)).toBe(true);
            if (which === 'source') {
              expect(after.map((each) => each.order_id)).toContain(moving?.order_id);
            }
          } else {
            expect(stopped.status, stopped.text).toBe(200);
            expect(moved.status, moved.text).toBe(409);
            expect(problem(moved).code).toBe('STATE_CONFLICT');
            expect(ruleOf(moved)).toBe(
              which === 'source' ? 'etag_mismatch' : 'target_etag_mismatch',
            );
            // The cancelled run released its parcels and holds none; the other run keeps its own; nothing moved and nothing was lost.
            expect((await runOf(cancelled.id))?.state).toBe('CANCELLED');
            const other = which === 'source' ? destination : source;
            expect(claims.every((each) => each.delivery_run_id === other.id)).toBe(true);
            expect(claims).toHaveLength(2);
            expect(
              (await stopsOf(source.id)).filter((stop) => stop.order_id === moving?.order_id),
            ).toEqual([
              {
                order_id: moving?.order_id,
                state: which === 'source' ? 'SKIPPED' : 'PENDING',
                skip: which === 'source' ? 'RUN_CANCELLED' : null,
                live: which === 'source' ? false : true,
              },
            ]);
            expect(await eventsOf('dispatch.run.stops_transferred', source.id)).toHaveLength(0);
            expect(await eventsOf('dispatch.run.cancelled', cancelled.id)).toHaveLength(1);
            // The transfer, asked again on what the runs now are, is refused for the run that no longer takes it.
            const again = await asks.transfer();
            expect(again.status, again.text).toBe(409);
          }
        },
      );
    }
  }
});

describe('a call about a parcel and the transfer of its stop to another draft', () => {
  /**
   * Batch 13, F8 of the second audit. The call reads the run its parcel is on and then asks for that run's lock (migration 0247); the transfer holds it. The two meet at the lock of the run the parcel
   * is LEAVING, the transfer sent first, so that the call waits for a run its parcel is no longer on when it gets it. **The call judges the parcel again once the run and the order are held** (it reads the
   * stop it finds then), so it is recorded about the run the parcel is on now and nothing stale is written. The run that is locked and the run that is written are two runs here, which is what this proves is safe.
   */
  it('records a call that waited for the run its parcel left against the run the parcel is on, once, and leaves the claim, the approvals and the audit as the transfer made them', async () => {
    const orders = await plannableOrders(4);
    const made = [await draftOf(orders.slice(0, 2)), await draftOf(orders.slice(2))];
    const [source, destination] = made.toSorted((left, right) =>
      left.id.localeCompare(right.id),
    ) as [Draft, Draft];
    const moving = source.stops[1];
    const parcelId = moving?.order_id ?? '';
    const version = (
      (await officer.client.get(`${API}/orders/${parcelId}/confirmation`)).json() as {
        contact_version: string;
      }
    ).contact_version;
    const callKey = randomUUID();
    const sendCall = () =>
      officer.client.post(
        `${API}/orders/${parcelId}/confirmation/attempts`,
        { contact_version: version, ...noAnswer },
        { origin: OPS, headers: { 'Idempotency-Key': callKey } },
      );
    const deadlocksBefore = await settledDeadlocks(routes.database);
    const done = await meetAt(routes.database, lockRow('delivery_run', source.id), [
      {
        name: 'transfer',
        send: () =>
          officer.client.post(
            `${RUNS}/${source.id}/transfer-stops`,
            {
              stop_ids: [moving?.id],
              target_run_id: destination.id,
              target_etag: destination.etag,
            },
            { origin: OPS, headers: { 'If-Match': source.etag, 'Idempotency-Key': randomUUID() } },
          ),
      },
      { name: 'call', send: sendCall },
    ]);
    noServerError(done.answers);
    // Both were in flight together, the transfer first at the lock the call then waited for: two server processes, neither the holder's.
    expect(done.meeting.sent).toEqual(['transfer', 'call']);
    expect(new Set(Object.values(done.meeting.pids)).size).toBe(2);
    const moved = answerOf(done.answers, 'transfer');
    const called = answerOf(done.answers, 'call');
    expect(moved.status, moved.text).toBe(200);
    expect(called.status, called.text).toBe(201);
    // MEMBERSHIP: the parcel is on the destination alone, and left the source as a removal; every other parcel stands where it was.
    const claims = await liveClaims(orders);
    expect(claims).toHaveLength(4);
    expect(claims.find((claim) => claim.order_id === parcelId)?.delivery_run_id).toBe(
      destination.id,
    );
    expect(
      (
        await rows<{ live: boolean; skip: string | null }>(
          `select released_at is null as live, skip_snapshot ->> 'reason_code' as skip from delivery_stop where delivery_run_id = $1 and order_id = $2`,
          [source.id, parcelId],
        )
      ).map((stop) => [stop.live, stop.skip]),
    ).toEqual([[false, 'STOP_REMOVED']]);
    // THE CALL is one attempt, about the run the parcel is on now and not the run it left, and one event; the transfer wrote its own once.
    expect(
      await rows(`select delivery_run_id from recipient_contact_attempt where order_id = $1`, [
        parcelId,
      ]),
    ).toEqual([{ delivery_run_id: destination.id }]);
    expect(await eventsOf('dispatch.confirmation.attempted', parcelId)).toHaveLength(1);
    expect(await eventsOf('dispatch.run.stops_transferred', source.id)).toHaveLength(1);
    // APPROVAL and OUTCOME: nothing was approved, received or started by either, both drafts stand, and the call changed the parcel's confirmation and nothing of its run.
    for (const run of [source, destination]) {
      expect(await approvalsOf(run.id)).toEqual([]);
      expect((await runOf(run.id))?.state).toBe('DRAFT');
    }
    // REPLAY: the same call under its key is the same answer, nothing added, and no deadlock was made by any of it.
    const again = await sendCall();
    expect(again.status, again.text).toBe(201);
    expect(again.json()).toEqual(called.json());
    expect(
      await count(`select count(*) as n from recipient_contact_attempt where order_id = $1`, [
        parcelId,
      ]),
    ).toBe(1);
    expect(await eventsOf('dispatch.confirmation.attempted', parcelId)).toHaveLength(1);
    expect(await settledDeadlocks(routes.database)).toBe(deadlocksBefore);
  });
});

describe('two opposite transfers between the same two drafts', () => {
  /** Each officer moves one parcel of its draft to the other draft, on the versions it read; both take the two runs in identifier order, so they meet at the lower one and the first to reach it goes. */
  async function raced(first: 'one' | 'other') {
    const orders = await plannableOrders(4);
    const left = await draftOf(orders.slice(0, 2));
    const right = await draftOf(orders.slice(2));
    const [lower] = [left.id, right.id].toSorted();
    const move = (who: Actor, from: Draft, to: Draft, stop: string | undefined) => () =>
      who.client.post(
        `${RUNS}/${from.id}/transfer-stops`,
        { stop_ids: [stop], target_run_id: to.id, target_etag: to.etag },
        { origin: OPS, headers: { 'If-Match': from.etag, 'Idempotency-Key': randomUUID() } },
      );
    const acts: Record<'one' | 'other', Act<TestResponse>> = {
      one: { name: 'one', send: move(officer, left, right, left.stops[1]?.id) },
      other: { name: 'other', send: move(colleague, right, left, right.stops[1]?.id) },
    };
    const done = await meetAt(
      routes.database,
      lockRow('delivery_run', lower ?? ''),
      first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one],
    );
    noServerError(done.answers);
    return { orders, left, right, ...done };
  }

  for (const first of ['one', 'other'] as const) {
    // Break caught: two opposite transfers that both stand (a parcel on both runs, or on neither), that deadlock on the two runs, or a loser that is told anything but that its runs have moved.
    // AC-SLICE-002-54: clause: a transfer is one act; opposite transfers leave one valid active claim for each parcel and a consistent history of stops.
    it(`moves the stop of the officer who reached the lower run first, refuses the other on its stale read, and loses and duplicates no parcel (${first} first)`, async () => {
      const { orders, left, right, answers, meeting } = await raced(first);
      const loser = first === 'one' ? 'other' : 'one';
      expect(meeting.sent).toEqual([first, loser]);
      expect(answerOf(answers, first).status, answerOf(answers, first).text).toBe(200);
      expect(answerOf(answers, loser).status, answerOf(answers, loser).text).toBe(409);
      expect(ruleOf(answerOf(answers, loser))).toBe('etag_mismatch');
      const moving = { one: left.stops[1], other: right.stops[1] };
      const [source, target] = first === 'one' ? [left, right] : [right, left];
      // Every parcel has one live claim; the winner's parcel is on the run it was sent to and the loser's is where it was.
      const claims = await liveClaims(orders);
      expect(claims).toHaveLength(4);
      expect(
        claims.find((each) => each.order_id === moving[first]?.order_id)?.delivery_run_id,
      ).toBe(target.id);
      expect(
        claims.find((each) => each.order_id === moving[loser]?.order_id)?.delivery_run_id,
      ).toBe(target.id === left.id ? left.id : right.id);
      expect(await eventsOf('dispatch.run.stops_transferred', source.id)).toHaveLength(1);
      expect(await eventsOf('dispatch.run.stops_transferred', target.id)).toHaveLength(0);
      // Asked again on the runs as they now stand, the other transfer is made, and each parcel has crossed once.
      const [again, back] = loser === 'one' ? [left, right] : [right, left];
      const retried = await (loser === 'one' ? officer : colleague).client.post(
        `${RUNS}/${again.id}/transfer-stops`,
        {
          stop_ids: [moving[loser]?.id],
          target_run_id: back.id,
          target_etag: await etagNow(back.id),
        },
        {
          origin: OPS,
          headers: { 'If-Match': await etagNow(again.id), 'Idempotency-Key': randomUUID() },
        },
      );
      expect(retried.status, retried.text).toBe(200);
      const after = await liveClaims(orders);
      expect(after).toHaveLength(4);
      expect(await eventsOf('dispatch.run.stops_transferred', again.id)).toHaveLength(1);
    });
  }
});

describe('two officers on one ETag of a draft', () => {
  for (const first of ['one', 'other'] as const) {
    // Break caught: two changes asked on one read that both stand (a second officer's change written over the first's), or a loser told anything but that the run has moved, or its key spent.
    // A change of a run is made on the version the officer read and a second change on the same version is refused (the contract's If-Match; no criterion states it).
    it(`makes the first change and tells the second officer the run has moved, whichever reached the run first (${first} first)`, async () => {
      const orders = await plannableOrders(3);
      const draft = await draftOf(orders);
      const keys = { one: randomUUID(), other: randomUUID() };
      const take = (who: Actor, stop: string | undefined, key: string) => () =>
        who.client.post(
          `${RUNS}/${draft.id}/remove-stop`,
          { stop_ids: [stop], reason_code: REMOVAL },
          { origin: OPS, headers: { 'If-Match': draft.etag, 'Idempotency-Key': key } },
        );
      const acts: Record<'one' | 'other', Act<TestResponse>> = {
        one: { name: 'one', send: take(officer, draft.stops[0]?.id, keys.one) },
        other: { name: 'other', send: take(colleague, draft.stops[1]?.id, keys.other) },
      };
      const { answers, meeting } = await meetAt(
        routes.database,
        lockRow('delivery_run', draft.id),
        first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one],
      );
      noServerError(answers);
      const loser = first === 'one' ? 'other' : 'one';
      expect(meeting.sent).toEqual([first, loser]);
      expect(answers[first]?.status, answers[first]?.text).toBe(200);
      expect(answers[loser]?.status, answers[loser]?.text).toBe(409);
      expect(ruleOf(answerOf(answers, loser))).toBe('etag_mismatch');
      // The one stop taken off is the winner's; the other officer's stop stands, with the third; one event; the loser's key is unused.
      const taken = first === 'one' ? draft.stops[0] : draft.stops[1];
      expect(
        await rows<{ order_id: string }>(
          `select order_id from delivery_stop where delivery_run_id = $1 and state = 'SKIPPED'`,
          [draft.id],
        ),
      ).toEqual([{ order_id: taken?.order_id }]);
      expect(await eventsOf('dispatch.run.stop_removed', draft.id)).toHaveLength(1);
      expect(
        await count(
          `select count(*) as n from idempotency_record where operation_id = 'removeDeliveryStop' and idempotency_key = $1`,
          [keys[loser]],
        ),
      ).toBe(0);
      // Asked again on the run as it now stands, the other officer's change is made: the refusal was of the read and not of the change.
      const fresh = await (first === 'one' ? colleague : officer).client.post(
        `${RUNS}/${draft.id}/remove-stop`,
        {
          stop_ids: [first === 'one' ? draft.stops[1]?.id : draft.stops[0]?.id],
          reason_code: REMOVAL,
        },
        {
          origin: OPS,
          headers: { 'If-Match': await etagNow(draft.id), 'Idempotency-Key': randomUUID() },
        },
      );
      expect(fresh.status, fresh.text).toBe(200);
      expect(await eventsOf('dispatch.run.stop_removed', draft.id)).toHaveLength(2);
    });
  }
});

describe('two officers allocating one spare motorcycle', () => {
  let nextPlate = 7100;
  /** Two riders of the hub, each with work of its own, and the two officers who check them in with the same bike, the one named first reaching the bike first. */
  async function raced(first: 'one' | 'other') {
    nextPlate += 1;
    const spare = `GW-${String(nextPlate)}-26`;
    const riders = [
      await arrangedRider(routes.kit, routes.admin, HUB_A),
      await arrangedRider(routes.kit, routes.admin, HUB_A),
    ] as const;
    const [mine, theirs] = await plannableOrders(2);
    const work = [
      await arrangedDeliveryRun(routes.admin, {
        orders: [mine ?? ''],
        date: days.day,
        rider: riders[0].id,
      }),
      await arrangedDeliveryRun(routes.admin, {
        orders: [theirs ?? ''],
        date: days.day,
        rider: riders[1].id,
      }),
    ] as const;
    const key = `melarc.test.spare.${randomUUID()}`;
    const checkIn = (who: Actor, rider: { id: string }) => () =>
      who.client.put(
        `${API}/riders/${rider.id}/readiness`,
        {
          service_date: days.today,
          status: 'CHECKED_IN',
          motorcycle_registration: spare,
          motorcycle_serviceable: true,
        },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
    const acts: Record<'one' | 'other', Act<TestResponse>> = {
      one: { name: 'one', send: checkIn(officer, riders[0]) },
      other: { name: 'other', send: checkIn(colleague, riders[1]) },
    };
    const firstRider = first === 'one' ? riders[0] : riders[1];
    const release = await holdAfterInsert(
      routes.admin,
      'motorcycle_allocation',
      `new.rider_id = '${firstRider.id}'`,
      key,
    );
    try {
      const done = await meetAt(
        routes.database,
        holdKey(key),
        first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one],
      );
      noServerError(done.answers);
      // The register keeps a bike in capitals without its punctuation.
      return { spare: spare.replace(/[^A-Z0-9]/g, ''), riders, work, ...done };
    } finally {
      await release();
    }
  }

  for (const first of ['one', 'other'] as const) {
    // Break caught: one bike allocated to two riders (two riders on one motorcycle at once), or the loser's rider told it holds the bike, or its work lost with a false replacement.
    // AC-SLICE-002-53: clause: one motorcycle serves one rider; a second officer allocating the same spare is refused and the other rider's work stays visible.
    it(`allocates the spare to the rider of the officer who reached it first and tells the other officer the bike is held, with no false replacement (${first} first)`, async () => {
      const { spare, riders, work, answers, meeting } = await raced(first);
      const loser = first === 'one' ? 'other' : 'one';
      expect(meeting.sent).toEqual([first, loser]);
      // The loser met the winner's uncommitted allocation: it waited for the first request and not for the holder's lock.
      expect(meeting.blockedBy[loser]).toContain(meeting.pids[first]);
      const winnerRider = first === 'one' ? riders[0] : riders[1];
      const loserRider = first === 'one' ? riders[1] : riders[0];
      const loserWork = first === 'one' ? work[1] : work[0];
      expect(answers[first]?.status, answers[first]?.text).toBe(200);
      expect(answers[loser]?.status, answers[loser]?.text).toBe(409);
      expect(problem(answerOf(answers, loser)).code).toBe('STATE_CONFLICT');
      expect(ruleOf(answerOf(answers, loser))).toBe('motorcycle_held');
      // One live allocation of the bike, the winner's, and nothing of the loser's request: no allocation, no readiness record, no event.
      expect(
        await rows<{ rider_id: string }>(
          `select rider_id from motorcycle_allocation where registration = $1 and released_at is null`,
          [spare],
        ),
      ).toEqual([{ rider_id: winnerRider.id }]);
      expect(
        await count(`select count(*) as n from motorcycle_allocation where rider_id = $1`, [
          loserRider.id,
        ]),
      ).toBe(0);
      expect(
        await count(`select count(*) as n from rider_day_readiness where rider_id = $1`, [
          loserRider.id,
        ]),
      ).toBe(0);
      expect(await eventsOf('dispatch.readiness.recorded', winnerRider.id)).toHaveLength(1);
      expect(await eventsOf('dispatch.readiness.recorded', loserRider.id)).toHaveLength(0);
      // No false replacement: no allocation of the day was given back or substituted, and the loser's rider still holds its run and reads it.
      expect(
        await count(
          `select count(*) as n from motorcycle_allocation where registration = $1 and release_reason is not null`,
          [spare],
        ),
      ).toBe(0);
      expect(
        (await runOf(loserWork.id)) !== undefined &&
          (
            await rows<{ assigned_rider_id: string }>(
              `select assigned_rider_id from delivery_run where id = $1`,
              [loserWork.id],
            )
          )[0]?.assigned_rider_id === loserRider.id,
      ).toBe(true);
      // The loser, checked in again with a bike of its own, is ready: it was refused the bike and nothing else.
      const own = await colleague.client.put(
        `${API}/riders/${loserRider.id}/readiness`,
        {
          service_date: days.today,
          status: 'CHECKED_IN',
          motorcycle_registration: `GW-${String(nextPlate + 500)}-26`,
          motorcycle_serviceable: true,
        },
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
      expect(own.status, own.text).toBe(200);
    });
  }
});

/** A hub setting as the owner would set it: a new version, in force from now. */
const setting = async (key: string, value: unknown): Promise<void> => {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select gen_random_uuid(), $1, $2, '', coalesce(max(h.version), 0) + 1, $3::jsonb, 'test', clock_timestamp(), $4
       from hub_setting as h where h.hub_id = $1 and h.setting_key = $2 and h.scope_ref = ''`,
    [HUB_A, key, JSON.stringify(value), randomUUID()],
  );
};

describe('an early send of the morning text against the scheduler’s own', () => {
  let sent: { destination: string; text: string }[] = [];
  const approvedForTest = (kind: string, version: number): Template | undefined => {
    const found = templateOf(kind, version);
    return found === undefined
      ? undefined
      : {
          ...found,
          approvedBy: 'Test fixture',
          approvedOn: '2026-01-01',
          approvedDigest: wordingDigest(found),
        };
  };
  const sender: TextMessageSender = {
    send: (message) => {
      sent.push({ destination: message.destination, text: message.text });
      return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: randomUUID() });
    },
    status: () => Promise.resolve({ state: 'PENDING' }),
  };
  /** The lane that sends the texts, over a sender of the test's: the capture of what would have gone. */
  const deliver = async (): Promise<void> => {
    await new NotificationLane({
      store: new NotificationStore({
        database: work.service,
        clock: new SystemClock(),
        workerId: `texts-${randomUUID()}`,
      }),
      sender,
      policy: createLanePolicy({ realProvider: false, settings: OPEN_SETTINGS }),
      logger: work.logs.logger,
      leaseMs: 30_000,
      firstReceiptCheckMs: 3_600_000,
      receiptHoldMs: 60_000,
      random: () => 0.5,
      templates: approvedForTest,
      batch: { envelopes: 200, sends: 200, receipts: 0 },
    }).runOnce(new AbortController().signal);
  };

  afterAll(async () => {
    await setting('delivery_morning_sms_time', '23:59');
  });

  async function raced(first: 'early' | 'scheduler') {
    // The run is arranged while no text is due; the hub's time then comes, and the officer and the scheduler ask for the one parcel's text together.
    await setting('delivery_morning_sms_time', '23:59');
    const ready = await releasedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
    const [order] = ready.orders as [string];
    await deliver();
    sent = [];
    await setting('delivery_morning_sms_time', '00:00');
    const key = `melarc.test.morning.${randomUUID()}`;
    const release = await holdAfterInsert(
      routes.admin,
      'recipient_notice',
      `new.order_id = '${order}'`,
      key,
    );
    const early: Act<unknown> = {
      name: 'early',
      send: () =>
        officer.client.post(
          `${API}/orders/${order}/pre-delivery-sms`,
          {},
          { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
        ),
    };
    const scheduler: Act<unknown> = { name: 'scheduler', send: () => dayEnd.runRecipientNotices() };
    let overtaken: Awaited<ReturnType<DeliveryDayEnd['runRecipientNotices']>> | undefined;
    try {
      // The scheduler takes a parcel another transaction holds with SKIP LOCKED and never waits for it: when the officer's send is first, the scheduler runs to its end while that send is held
      // (the officer's send is seen waiting, in its transaction, before and after); when the scheduler is first, the officer's send waits for the scheduler's notice.
      const done =
        first === 'early'
          ? await meetAt(routes.database, holdKey(key), [early], {
              whileWaiting: async () => {
                overtaken = await dayEnd.runRecipientNotices();
              },
            })
          : await meetAt(routes.database, holdKey(key), [scheduler, early]);
      return { order, overtaken, ...done };
    } finally {
      await release();
    }
  }

  for (const first of ['early', 'scheduler'] as const) {
    // Break caught: the officer's early send and the scheduler's both writing the text (two notices, two envelopes, two messages to one recipient), or one of them refused for the other's, or an event for the one that wrote nothing.
    // AC-SLICE-002-48: clause: Ops may send the morning text earlier, which replaces the scheduled send; an early send followed (or overtaken) by the scheduler leaves one text for the parcel and the day.
    it(`leaves one notice and one text for the parcel and the day, in the name of whoever reached the parcel first (${first} first)`, async () => {
      const { order, overtaken, answers, meeting } = await raced(first);
      const early = answers.early as TestResponse;
      expect(early.status, early.text).toBe(200);
      if (first === 'early') {
        // The scheduler ran to its end beside the officer's send and left the parcel it held to it.
        expect(meeting.sent).toEqual(['early']);
        expect(overtaken).toMatchObject({ busy: false, failed: 0 });
      } else {
        // The officer's send met the scheduler's uncommitted notice: it waited for the scheduler's request, and not for the holder's lock.
        expect(meeting.sent).toEqual(['scheduler', 'early']);
        expect(meeting.blockedBy.early).toContain(meeting.pids.scheduler);
        expect(answers.scheduler).toMatchObject({ busy: false, failed: 0 });
      }
      const notices = await rows<{ id: string; kind: string; decided_by_type: string }>(
        `select id, kind, decided_by_type from recipient_notice where order_id = $1`,
        [order],
      );
      expect(notices.map((each) => [each.kind, each.decided_by_type])).toEqual([
        ['DELIVERY_MORNING', first === 'early' ? 'STAFF' : 'SYSTEM'],
      ]);
      // One envelope for the notice, and one event for the one act that wrote it: the officer's own, or the system's.
      expect(
        await count(`select count(*) as n from outbox where correlation_id = $1`, [notices[0]?.id]),
      ).toBe(1);
      const requested = await eventsOf('delivery.pre_delivery_sms.requested', order);
      expect(requested.map((each) => each.actor_type)).toEqual([
        first === 'early' ? 'STAFF' : 'SYSTEM',
      ]);
      // The next check of the scheduler and a second send by the officer write nothing more; the text goes once, to the recipient, with the amount they owe.
      const again = await dayEnd.runRecipientNotices();
      expect(again.failed).toBe(0);
      const repeated = await officer.client.post(
        `${API}/orders/${order}/pre-delivery-sms`,
        {},
        { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
      );
      expect(repeated.status, repeated.text).toBe(200);
      await deliver();
      await deliver();
      const phone = (
        await rows<{ phone: string }>(
          `select recipient ->> 'phone' as phone from "order" where id = $1`,
          [order],
        )
      )[0]?.phone;
      const texts = sent.filter((each) => each.destination === phone);
      expect(texts).toHaveLength(1);
      expect(texts[0]?.text).toContain('GHS 35.00');
      expect(
        await count(`select count(*) as n from recipient_notice where order_id = $1`, [order]),
      ).toBe(1);
      expect(await eventsOf('delivery.pre_delivery_sms.requested', order)).toHaveLength(1);
    });
  }
});

describe('two officers applying one instruction of a sender', () => {
  const number = (n: number): string => `+23324000${String(5000 + n)}`;
  let counter = 0;
  async function raced(first: 'one' | 'other') {
    counter += 1;
    const ready = await releasedRun([parcel({ intent: 'RECIPIENT_PAYS' })]);
    const [order] = ready.orders as [string];
    const called = await area.call(officer, order, noAnswer);
    expect(called.status, called.text).toBe(201);
    const helper = number(counter);
    const recorded = await holdingPost(officer, `/orders/${order}/contact-instructions`, {
      source: 'WHATSAPP',
      kind: 'DIRECTIONS_HELPER',
      contact_number: helper,
      from_name: 'Ama, the shop',
    });
    expect(recorded.status, recorded.text).toBe(201);
    const instruction = (recorded.json() as { instruction_id: string }).instruction_id;
    const keys = { one: randomUUID(), other: randomUUID() };
    const apply = (who: Actor, key: string) => () =>
      who.client.post(
        `${API}/orders/${order}/contacts`,
        {
          purpose: 'DIRECTIONS_HELPER',
          phone: helper,
          source: 'VENDOR',
          instruction_id: instruction,
        },
        { origin: OPS, headers: { 'Idempotency-Key': key } },
      );
    const acts: Record<'one' | 'other', Act<TestResponse>> = {
      one: { name: 'one', send: apply(officer, keys.one) },
      other: { name: 'other', send: apply(colleague, keys.other) },
    };
    const done = await meetAt(
      routes.database,
      lockRow('"order"', order),
      first === 'one' ? [acts.one, acts.other] : [acts.other, acts.one],
    );
    noServerError(done.answers);
    return { order, instruction, keys, ...done };
  }

  for (const first of ['one', 'other'] as const) {
    // Break caught: an instruction applied twice (two contacts kept, two events, the second officer told it was done), or the loser's contact kept after its refusal.
    // AC-SLICE-002-71: clause: an instruction is applied once, and only while it is current; two officers applying one instruction apply it once.
    it(`applies the instruction once, for the officer who reached the parcel first, and refuses the other with nothing kept (${first} first)`, async () => {
      const { order, instruction, keys, answers, meeting } = await raced(first);
      const loser = first === 'one' ? 'other' : 'one';
      const who = { one: officer, other: colleague };
      expect(meeting.sent).toEqual([first, loser]);
      expect(answers[first]?.status, answers[first]?.text).toBe(201);
      expect(answers[loser]?.status, answers[loser]?.text).toBe(409);
      expect(problem(answerOf(answers, loser)).code).toBe('STATE_CONFLICT');
      expect(ruleOf(answerOf(answers, loser))).toBe('instruction_applied');
      const contacts = await rows<{ id: string; purpose: string }>(
        `select id, purpose from order_contact where order_id = $1`,
        [order],
      );
      expect(contacts.map((each) => each.purpose)).toEqual(['DIRECTIONS_HELPER']);
      const [applied] = await rows<{ applied_by: string; applied_record_id: string }>(
        `select applied_by, applied_record_id from contact_instruction where id = $1`,
        [instruction],
      );
      expect(applied).toEqual({
        applied_by: who[first].identity.id,
        applied_record_id: contacts[0]?.id,
      });
      const added = await eventsOf('dispatch.contact.added', order);
      expect(added.map((each) => each.actor_id)).toEqual([who[first].identity.id]);
      // The refused officer's act was taken back whole: its key is unused, and asked again it is told the same.
      expect(
        await count(`select count(*) as n from idempotency_record where idempotency_key = $1`, [
          keys[loser],
        ]),
      ).toBe(0);
      const retried = await who[loser].client.post(
        `${API}/orders/${order}/contacts`,
        {
          purpose: 'DIRECTIONS_HELPER',
          phone: number(counter),
          source: 'VENDOR',
          instruction_id: instruction,
        },
        { origin: OPS, headers: { 'Idempotency-Key': keys[loser] } },
      );
      expect(retried.status, retried.text).toBe(409);
      expect(await eventsOf('dispatch.contact.added', order)).toHaveLength(1);
    });
  }
});

describe('a call and a correction of the same parcel, over an approved load', () => {
  const NEW_NUMBER = '+233240788899';
  async function raced(first: 'call' | 'correction') {
    const approved = await approvedRunOf(2);
    const { ready } = approved;
    const order = ready.orders[1] ?? '';
    const record = await officer.client.get(`${API}/orders/${order}/confirmation`);
    const version = (record.json() as { contact_version: string }).contact_version;
    const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const call: Act<TestResponse> = {
      name: 'call',
      send: () =>
        ready.rider.client.post(
          `${API}/orders/${order}/confirmation/attempts`,
          {
            contact_version: version,
            outcome: 'unreachable',
            reason_code: 'FEE_DISPUTED',
            note: 'Says the shop pays',
          },
          { headers: { 'Idempotency-Key': randomUUID() } },
        ),
    };
    const correction: Act<TestResponse> = {
      name: 'correction',
      send: () =>
        officer.client.post(
          `${API}/orders/${order}/recipient-correction`,
          { note: 'The recipient gave another number', recipient: { phone: NEW_NUMBER } },
          { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
        ),
    };
    const done = await meetAt(
      routes.database,
      lockRow('"order"', order),
      first === 'call' ? [call, correction] : [correction, call],
    );
    noServerError(done.answers);
    return { approved, order, version, ...done };
  }

  for (const first of ['call', 'correction'] as const) {
    // Break caught: a call about the old number counted as the evidence of the new one (or one that vanishes from the history), a confirmation left standing for a number that has changed, or an approval left live over a parcel whose facts moved.
    // AC-SLICE-002-36, -59: clause: only current evidence counts; a superseded call stays in the history; the state is reconciled and the approval of the load ends.
    it(`keeps the history and counts only the current facts, and ends the approval once (${first} first)`, async () => {
      const { approved, order, version, answers, meeting } = await raced(first);
      const run = approved.ready.run.id;
      const second = first === 'call' ? 'correction' : 'call';
      expect(meeting.sent).toEqual([first, second]);
      const attempts = await rows<{
        superseded: boolean;
        contact_version_id: string;
        outcome: string;
      }>(
        `select superseded, contact_version_id, pre_dispatch_outcome as outcome from recipient_contact_attempt where order_id = $1 order by performed_at, id`,
        [order],
      );
      const versions = await count(
        `select count(*) as n from recipient_contact_version where order_id = $1`,
        [order],
      );
      const phone = (
        await rows<{ phone: string }>(
          `select recipient ->> 'phone' as phone from "order" where id = $1`,
          [order],
        )
      )[0]?.phone;
      const state = (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state;
      const withdrawn = await eventsOf('dispatch.run.approval_withdrawn', run);
      if (first === 'call') {
        // The dispute stands as made about the facts that were true; the correction, asked on the version read before it, is told the parcel has moved and changes nothing.
        expect(answers.call?.status, answers.call?.text).toBe(201);
        expect(answers.correction?.status, answers.correction?.text).toBe(409);
        expect(ruleOf(answerOf(answers, 'correction'))).toBe('stale');
        expect(attempts.map((each) => [each.outcome, each.superseded])).toEqual([
          ['confirmed', false],
          ['unreachable', false],
        ]);
        expect(versions).toBe(1);
        expect(phone).not.toBe(NEW_NUMBER);
        expect((await approvalsOf(run)).map((each) => [each.state, each.ended_cause])).toEqual([
          ['WITHDRAWN', 'CALL_RECORDED'],
        ]);
      } else {
        // The correction is the current evidence: a new version of the parcel's facts, the confirmation reset, the approval ended by it; the call about the old facts is kept as history and counts for nothing.
        expect(answers.correction?.status, answers.correction?.text).toBe(200);
        expect(answers.call?.status, answers.call?.text).toBe(409);
        expect(ruleOf(answerOf(answers, 'call'))).toBe('contact_superseded');
        expect(attempts.map((each) => [each.outcome, each.superseded])).toEqual([
          ['confirmed', false],
          ['unreachable', true],
        ]);
        expect(attempts[1]?.contact_version_id).toBe(version);
        expect(versions).toBe(2);
        expect(phone).toBe(NEW_NUMBER);
        expect(state).toBe('AWAITING_ATTEMPT');
        expect((await approvalsOf(run)).map((each) => [each.state, each.ended_cause])).toEqual([
          ['WITHDRAWN', 'CONTACT_CHANGED'],
        ]);
      }
      // The approval ended once, by the one act that changed what it judged, and nothing of the load was received.
      expect(withdrawn).toHaveLength(1);
      expect(await receiptsOf(run)).toHaveLength(0);
      expect((await runOf(run))?.state).toBe('DRAFT');
    });
  }
});

describe('a call about a parcel and the approval of its run', () => {
  /** The rider's call that the fee is disputed, and an officer's approval of the load as it was read, the one named first reaching the parcel first. */
  async function raced(first: 'call' | 'approval') {
    const ready = await confirmedRun([
      parcel({ intent: 'RECIPIENT_PAYS' }),
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    const order = ready.orders[1] ?? '';
    const shown = await staffReads(senior, ready.run.id);
    const version = (
      (await officer.client.get(`${API}/orders/${order}/confirmation`)).json() as {
        contact_version: string;
      }
    ).contact_version;
    const call: Act<TestResponse> = {
      name: 'call',
      send: () =>
        ready.rider.client.post(
          `${API}/orders/${order}/confirmation/attempts`,
          {
            contact_version: version,
            outcome: 'unreachable',
            reason_code: 'FEE_DISPUTED',
            note: 'Says the shop pays',
          },
          { headers: { 'Idempotency-Key': randomUUID() } },
        ),
    };
    const approval: Act<TestResponse> = {
      name: 'approval',
      send: () =>
        approver.client.post(
          `${RUNS}/${ready.run.id}/approve-load`,
          { review_token: shown.run.review_token },
          { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
        ),
    };
    const done = await meetAt(
      routes.database,
      lockRow('"order"', order),
      first === 'call' ? [call, approval] : [approval, call],
    );
    noServerError(done.answers);
    return { ready, order, ...done };
  }

  for (const first of ['call', 'approval'] as const) {
    // Break caught: an approval that stands over a parcel whose fee is disputed (a held parcel in an approved load), a dispute that is lost because an approval was in flight, or a deadlock between the call's lock on the parcel and the approval's on the run.
    // AC-SLICE-002-29, -59: clause: a call that puts the delivery in doubt ends any approval of the load and holds the parcel; a load is approved on the facts it judged.
    it(`leaves a disputed parcel held and no live approval over it, whichever of the two reached the parcel first (${first} first)`, async () => {
      const { ready, order, answers, meeting } = await raced(first);
      const run = ready.run.id;
      expect(meeting.sent[0]).toBe(first);
      expect(answers.call?.status, answers.call?.text).toBe(201);
      const attempts = await rows<{ outcome: string; superseded: boolean }>(
        `select pre_dispatch_outcome as outcome, superseded from recipient_contact_attempt where order_id = $1 order by performed_at, id`,
        [order],
      );
      // The dispute stands once, as made, and the parcel is held for Ops: it is not confirmed, and no live approval carries it.
      expect(attempts.map((each) => [each.outcome, each.superseded])).toEqual([
        ['confirmed', false],
        ['unreachable', false],
      ]);
      expect((await orderStates([order]))[0]).toBe('AWAITING_RECIPIENT_CONFIRMATION');
      expect(
        await count(
          `select count(*) as n from delivery_run_approval where delivery_run_id = $1 and state = 'APPROVED'`,
          [run],
        ),
      ).toBe(0);
      if (first === 'call') {
        // The approval, asked on the run as it was read, is refused and nothing of it is kept.
        const refused = answerOf(answers, 'approval');
        expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
        expect(refused.status, refused.text).toBeLessThan(500);
        expect(await approvalsOf(run)).toEqual([]);
        expect(await eventsOf('dispatch.run.approved', run)).toHaveLength(0);
      } else {
        // The approval was made, and the call that followed ended it, once, by the call.
        expect(answers.approval?.status, answers.approval?.text).toBe(200);
        expect((await approvalsOf(run)).map((each) => [each.state, each.ended_cause])).toEqual([
          ['WITHDRAWN', 'CALL_RECORDED'],
        ]);
        expect(await eventsOf('dispatch.run.approved', run)).toHaveLength(1);
        expect(await eventsOf('dispatch.run.approval_withdrawn', run)).toHaveLength(1);
      }
    });
  }
});

describe('a change of who pays and the approval of the load', () => {
  /** The approval asked on what the officers read, and a payer's correction asked on the order as it was read, the one named first reaching the parcel first. */
  async function raced(first: 'approval' | 'change') {
    const ready = await confirmedRun([
      parcel({ intent: 'RECIPIENT_PAYS' }),
      parcel({ intent: 'RECIPIENT_PAYS' }),
    ]);
    const order = ready.orders[1] ?? '';
    const shown = await staffReads(senior, ready.run.id);
    const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
    const approval: Act<TestResponse> = {
      name: 'approval',
      send: () =>
        approver.client.post(
          `${RUNS}/${ready.run.id}/approve-load`,
          { review_token: shown.run.review_token },
          { origin: OPS, headers: { 'If-Match': shown.etag, 'Idempotency-Key': randomUUID() } },
        ),
    };
    const change: Act<TestResponse> = {
      name: 'change',
      send: () =>
        officer.client.post(
          `${API}/orders/${order}/payer-correction`,
          { proposed: { payer_intent: 'SENDER_PAYS_FULL' }, note: 'Agreed with the sender' },
          { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
        ),
    };
    const done = await meetAt(
      routes.database,
      lockRow('"order"', order),
      first === 'approval' ? [approval, change] : [change, approval],
    );
    noServerError(done.answers);
    return { ready, order, ...done };
  }

  for (const first of ['approval', 'change'] as const) {
    // Break caught: an approval that stands over an amount that is about to change (a rider acknowledging 70.00 of cash for a parcel whose payer moved), or a change asked and forgotten because the approval was in flight, or a refusal that leaves a trace.
    // AC-SLICE-002-59, -65: clause: an amount that changes with the same membership withdraws the approval, and a payer change waiting for its decision refuses a new one; the amount recorded at the receipt is the amount now due.
    it(`leaves no live approval over a payer change that is waiting, and the amount of cash expected after it is decided is the amount now due (${first} first)`, async () => {
      const { ready, order, answers, meeting } = await raced(first);
      const run = ready.run.id;
      expect(meeting.sent[0]).toBe(first);
      const changed = answerOf(answers, 'change');
      const approved = answerOf(answers, 'approval');
      expect(changed.status, changed.text).toBe(201);
      expect(
        await count(`select count(*) as n from payer_correction where order_id = $1`, [order]),
      ).toBe(1);
      const approvals = await approvalsOf(run);
      if (first === 'approval') {
        // The approval was made first, and the change that followed ended it: the amount it judged is no longer a load anyone can receive.
        expect(approved.status, approved.text).toBe(200);
        expect(approvals.map((each) => [each.state, each.ended_cause])).toEqual([
          ['WITHDRAWN', 'CHANGE_REQUESTED'],
        ]);
        expect(await eventsOf('dispatch.run.approved', run)).toHaveLength(1);
        expect(await eventsOf('dispatch.run.approval_withdrawn', run)).toHaveLength(1);
      } else {
        // The change was first: the approval, asked on the facts as they were, is refused, and nothing of it is kept.
        expect(approved.status, approved.text).toBeGreaterThanOrEqual(400);
        expect(approved.status, approved.text).toBeLessThan(500);
        expect(approvals).toEqual([]);
        expect(await eventsOf('dispatch.run.approved', run)).toHaveLength(0);
      }
      // Asked again on the run as it now stands, an approval is refused while the change waits.
      const waiting = await staffReads(senior, run);
      const refused = await approver.client.post(
        `${RUNS}/${run}/approve-load`,
        { review_token: waiting.run.review_token },
        { origin: OPS, headers: { 'If-Match': waiting.etag, 'Idempotency-Key': randomUUID() } },
      );
      expect(refused.status, refused.text).toBe(409);
      expect(
        (problem(refused).details?.violations ?? []).map((each) => each.rule),
        refused.text,
      ).toContain('payer_change_pending');
      // The change decided, the amount due is the sender's: a new approval carries nothing owed for that parcel, and the receipt expects cash for the other parcel alone.
      const correction = (changed.json() as { id: string }).id;
      const decided = await senior.client.post(
        `${API}/payer-corrections/${correction}/decision`,
        APPROVE_CORRECTION,
        {
          origin: OPS,
          headers: {
            'If-Match':
              (await senior.client.get(`${API}/payer-corrections/${correction}`)).header('etag') ??
              '',
            'Idempotency-Key': randomUUID(),
          },
        },
      );
      expect(decided.status, decided.text).toBe(200);
      // The parcel is the sender's to pay for now and is not cleared to go: the approval of the load as it stands is refused for it, whatever it judged before.
      const stale = await staffReads(senior, run);
      const blocked = await approver.client.post(
        `${RUNS}/${run}/approve-load`,
        { review_token: stale.run.review_token },
        { origin: OPS, headers: { 'If-Match': stale.etag, 'Idempotency-Key': randomUUID() } },
      );
      expect(blocked.status, blocked.text).toBe(422);
      expect(problem(blocked).code).toBe('ORDER_NOT_COMMERCIALLY_CLEARED');
      // Taken off the run, the rest is approved and received, and the cash expected is the 35.00 of the parcel that stayed: nothing for the one whose payer moved.
      const taken = await officer.client.post(
        `${RUNS}/${run}/remove-stop`,
        { stop_ids: [ready.run.stops[1]], reason_code: REMOVAL },
        { origin: OPS, headers: { 'If-Match': stale.etag, 'Idempotency-Key': randomUUID() } },
      );
      expect(taken.status, taken.text).toBe(200);
      const fresh = await approvedLoad(ready, approver, senior);
      expect(
        await rows(
          `select order_id, recipient_minor::text from delivery_run_approval_parcel where approval_id = $1`,
          [fresh.approval],
        ),
      ).toEqual([{ order_id: ready.orders[0], recipient_minor: '3500' }]);
      const received = await acknowledged(ready.rider, fresh);
      expect(received.status, received.text).toBe(200);
      expect(
        await rows(
          `select order_id, state, expected_minor::text from rider_cash_custody where delivery_run_id = $1 order by order_id`,
          [run],
        ),
      ).toEqual([{ order_id: ready.orders[0], state: 'EXPECTED', expected_minor: '3500' }]);
      expect(await eventsOf('dispatch.run.dispatched', run)).toHaveLength(1);
    });
  }
});

/**
 * The pairs of the table of Part D2 whose races stand in another file, in the order of that table, each by the file and the title of the test that makes it; **this file reads each file and fails when a title is no
 * longer there**, so that the list of races of the slice cannot lose one without being told. A pair proved in two places is listed in both. (An approved load received against a withdrawal, a cancellation, an
 * addition and a report, the start against the recall, the opposite transfers, the callback and the cancellation and the approval at once, the revision of a parcel's day against the approval, the receipt and the
 * day-end lane, and a call against a correction before any approval are proved there with both orders; what these files do not read, the server's count of deadlocks, this file reads for the races it makes.)
 */
const HELD_ELSEWHERE: readonly { pair: string; file: string; titles: readonly string[] }[] = [
  {
    pair: 'a receipt against a withdrawal of the approval, an addition of a stop and a report of the load (each order)',
    file: 'alone/delivery-run-repair-races.db.test.ts',
    titles: [
      'an addition or a withdrawal and the receipt of the same load (X39, X43)',
      'reached the run first, and the receipt is refused',
      'a report and the receipt of the same load (A1)',
      'ends the approval when the report reached the run first, and the receipt is refused',
    ],
  },
  {
    pair: 'a receipt against the cancellation of the run (each order)',
    file: 'alone/delivery-run-repair-races.db.test.ts',
    titles: [
      'cancels the run when the cancellation reached it first, and refuses the receipt with nothing recorded',
      'keeps the receipt when it reached the run first, and refuses the cancellation: a received load is recalled',
    ],
  },
  {
    pair: 'a start against a recall (each order, and four rounds at the same moment)',
    file: 'alone/delivery-run-start-race.db.test.ts',
    titles: [
      'lets the start through when it reached the run first, and refuses the recall with nothing restored',
      'lets the recall through when it reached the run first, and refuses the start with nothing sent',
      'lets one of them win and leaves no order half moved, whichever the machine lets through first',
    ],
  },
  {
    pair: 'two opposite transfers (one wins on the ETags; the lock order is shown, so that they cannot deadlock)',
    file: 'delivery-run-edits.db.test.ts',
    titles: [
      'lets one of two opposite transfers through and refuses the other',
      'locks both runs in one order, so opposite transfers never deadlock',
    ],
  },
  {
    pair: 'a callback, a cancellation and an approval at once (three at the lock, four orders)',
    file: 'delivery-run-approval.db.test.ts',
    titles: ['keeps the run coherent when they arrive as %s, %s, %s'],
  },
  {
    pair: 'a revision of the parcel’s day (the reset) against an approval, a receipt and the day-end lane',
    file: 'alone/delivery-commitment-races.db.test.ts',
    titles: [
      'never leave a live approval of a parcel whose day is not the run’s, whichever commits first',
      'never both succeed, whichever commits first',
      'never lose a day an officer was told was agreed, whichever commits first',
    ],
  },
  {
    pair: 'a call against a correction, before any approval (both orders, with the held function seen)',
    file: 'recipient-contact-versions.db.test.ts',
    titles: [
      'waits for a correction that is committing, then keeps the call as superseded',
      'waits for a call that is committing, then resets what it confirmed',
    ],
  },
  {
    pair: 'a payer change against an approval and a receipt (a proposal and an approval, and the receipt in both commit orders)',
    file: 'delivery-run-receipt.db.test.ts',
    titles: [
      'never leaves a receipt beside a payer proposal asked for the same parcel, in either commit order',
      'lets exactly one of a receipt and a payer proposal through when both wait for the same parcel',
    ],
  },
  {
    pair: 'the rider’s acknowledgement against an Ops-assisted receipt (three rounds at the same moment)',
    file: 'delivery-run-receipt.db.test.ts',
    titles: [
      'leaves one receipt, one recorder and one expectation when the rider and an officer ask at once, whoever wins',
    ],
  },
  {
    pair: 'two officers claiming one order for two new runs (the order held; the rule that already held is told)',
    file: 'visit-revision.db.test.ts',
    titles: [
      'lets one of two officers take an order and tells the other by the rule that already held',
    ],
  },
  {
    pair: 'two officers on one version of a promise (one of the two revisions wins)',
    file: 'delivery-commitment-revision.db.test.ts',
    titles: ['asks for the version it read, and one of two revisions of the same version wins'],
  },
  {
    pair: 'two approvals at the same moment (statuses and one live approval)',
    file: 'delivery-run-approval.db.test.ts',
    titles: ['lets one of two approvals win'],
  },
  {
    pair: 'two riders for one spare motorcycle (statuses)',
    file: 'rider-readiness.db.test.ts',
    titles: ['gives one bike to one rider, across the day too'],
  },
  {
    pair: 'two officers applying one instruction (statuses and one contact)',
    file: 'holding-repairs.db.test.ts',
    titles: ['is applied once when two officers apply it at the same moment'],
  },
  {
    pair: 'an early send of the morning text and the sweep (statuses, one notice)',
    file: 'pre-delivery-sms.db.test.ts',
    titles: [
      'is replaced, never doubled, by an officer’s early send, and a parcel off every run is not sent',
    ],
  },
];

describe('the races held in other files are still there', () => {
  for (const { pair, file, titles } of HELD_ELSEWHERE) {
    it(`finds the tests of ${pair}`, () => {
      const text = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');
      for (const title of titles) {
        expect(text.includes(title), `${file} no longer holds a test titled "${title}"`).toBe(true);
      }
    });
  }
});

describe('the server’s own count of deadlocks', () => {
  // Break caught: a race of this file that ended in a deadlock the server broke (a caller told a 500 whose cause was the lock order of two acts), however the answers were read.
  it('did not move while the races of this file ran', async () => {
    const now = await settledDeadlocks(routes.database);
    expect(now, 'deadlocks the server broke in this database').toBe(deadlocksAtStart);
  }, 120_000);
});

describe('the instruments see', () => {
  // Break caught: a deadlock verdict read from a counter that never moves, a barrier that passes when a request never met the lock, or two requests that waited in one connection. Last in the file, so that the deadlock it makes on purpose is counted against no race above.
  it('counts a deadlock the server breaks and recognises its error, and a barrier that sees two requests wait in two connections fails the request that does not wait', async () => {
    const first = clientFor(routes.database.urlFor('postgres'));
    const second = clientFor(routes.database.urlFor('postgres'));
    await first.connect();
    await second.connect();
    try {
      await first.query(`create table instrument_rows (id int primary key, n int)`);
      await first.query(`insert into instrument_rows values (1, 0), (2, 0)`);
      // The barrier: two requests of the test's own, each on a connection of its own, wait behind the holder's row and are seen waiting before it is let go.
      const waiting = async (): Promise<number> => {
        const client = clientFor(routes.database.urlFor('postgres'));
        await client.connect();
        try {
          await client.query(`update instrument_rows set n = n + 1 where id = 1`);
          return 1;
        } finally {
          await client.end();
        }
      };
      const met = await meetAt(
        routes.database,
        async (holder) => {
          await holder.query(`select 1 from instrument_rows where id = 1 for update`);
        },
        [
          { name: 'first', send: waiting },
          { name: 'second', send: waiting },
        ],
      );
      expect(new Set(Object.values(met.meeting.pids)).size).toBe(2);
      expect(met.meeting.blockedBy.first).toContain(met.meeting.holderPid);
      expect(Object.values(met.meeting.inFlight).every((each) => each.inTransaction)).toBe(true);
      // A request that never meets the lock is a failed test and not a race that was won: this one reads another row.
      await expect(
        meetAt(
          routes.database,
          async (holder) => {
            await holder.query(`select 1 from instrument_rows where id = 1 for update`);
          },
          [
            {
              name: 'elsewhere',
              send: async () => {
                await first.query(`select 1 from instrument_rows where id = 2`);
                return 0;
              },
            },
          ],
        ),
      ).rejects.toThrow(/ended before it was seen waiting for a lock/);
      // The deadlock counter moves when the server breaks a deadlock, and the error is the one the helper recognises.
      const before = await deadlocksOf(routes.database);
      await first.query('begin');
      await second.query('begin');
      await first.query(`update instrument_rows set n = 1 where id = 1`);
      await second.query(`update instrument_rows set n = 1 where id = 2`);
      const crossing = await Promise.allSettled([
        first.query(`update instrument_rows set n = 2 where id = 2`),
        second.query(`update instrument_rows set n = 2 where id = 1`),
      ]);
      await first.query('rollback');
      await second.query('rollback');
      const broken = crossing.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(broken).toHaveLength(1);
      expect(isDeadlock(broken[0]?.reason)).toBe(true);
      let after = before;
      const deadline = Date.now() + 15_000;
      while (after === before && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        after = await deadlocksOf(routes.database);
      }
      expect(after - before).toBe(1);
    } finally {
      await first.end();
      await second.end();
    }
  }, 120_000);
});
