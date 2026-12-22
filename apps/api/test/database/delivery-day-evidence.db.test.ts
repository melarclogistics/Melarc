import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deferWhileTheHubIsClosed } from '../../src/test-support/hub-day.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { asApplication, doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, the repair pass over B4 and B6 (the audit of 15 December 2026, findings H1, H2, H3 and M3): a dispute stays until it is resolved,
 * whatever a later call or a corrected number says; a dispute reported after the rider confirmed is recorded, ends the approval and holds the
 * parcel; a path to carry a parcel needs the evidence in its order and the rider's own duty. Real orders promised today, the real routes, the
 * real database. The removal reasons are fixtures (D-02-42) and **the resolution of a dispute is written by the test**: no operation writes it
 * until the holding area is built (task B9), so what lifts a hold here is a fixture and proves only the reading.
 */
const REMOVAL = 'FIXTURE_EVIDENCE_REMOVAL';
const FAILED_CONTACT = 'FIXTURE_EVIDENCE_UNREACHED';

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let approver: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let orders: (parcels: readonly DoorstepFacts[]) => Promise<string[]>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  approver = await routes.actor(await bundleThatApproves(routes), HUB_A);
  await dayEndsAt2359(routes);
  ({ parcel, releasedRun, confirmedRun } = loadArrangements(routes, vendor, days, officer));
  orders = (parcels) => doorstepOrders(routes, vendor, days, parcels);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_contact_attempt) values
       ($1, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false),
       ($2, 'DELIVERY_STOP_REMOVAL', 'Fixture not reached', 'CUSTOMER', true)`,
    [REMOVAL, FAILED_CONTACT],
  );
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Attempt {
  readonly attempt_id: string;
  readonly restoration: string | null;
}
interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly Attempt[];
  readonly delivery_day: {
    readonly call_required: boolean;
    readonly confirmed_by_rider: boolean;
    readonly confirmed_by_ops: boolean;
    readonly carry_paths: string[];
    readonly carry_holds: string[];
    readonly qualifying_attempt_ids: string[];
  };
}
interface Problem {
  readonly code: string;
  readonly details?: { rule?: string; violations?: { rule: string; code: string }[] };
}
interface Run {
  readonly stops?: { id: string; order_id: string; state: string }[];
  readonly approval: { id: string; state: string; ended_cause: string | null } | null;
  readonly review_token?: string | null;
  readonly blockers?: { rule: string; order_id: string | null; next_action: string }[];
}
const problem = (response: TestResponse): Problem => response.json() as Problem;
const rules = (response: TestResponse): string[] =>
  (problem(response).details?.violations ?? []).map((violation) => violation.rule).toSorted();

type Caller = Actor | ArrangedRider;
const isStaff = (caller: Caller): boolean => 'sessionId' in caller;

const confirmed = { outcome: 'confirmed' };
const unreachable = (reason: string, note?: string) => ({
  outcome: 'unreachable',
  reason_code: reason,
  ...(note === undefined ? {} : { note }),
});

async function record_(caller: Caller, order: string): Promise<Record_> {
  const response = await caller.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
}

async function call(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  version?: string,
): Promise<TestResponse> {
  const contactVersion = version ?? (await record_(officer, order)).contact_version;
  return caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: contactVersion, ...body },
    { ...(isStaff(caller) ? { origin: OPS } : {}), headers: { 'Idempotency-Key': randomUUID() } },
  );
}
async function called(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<Record_> {
  const response = await call(caller, order, body);
  expect(response.status, response.text).toBe(201);
  return response.json() as Record_;
}

const orderState = async (order: string): Promise<string> =>
  String(
    (
      await routes.rows<{ fulfilment_state: string }>(
        `select fulfilment_state from "order" where id = $1`,
        [order],
      )
    )[0]?.fulfilment_state,
  );

/** Moves the moment of a recorded attempt, with the triggers off: the database alone sets it. */
async function movedTo(attemptId: string, moment: string): Promise<void> {
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `update recipient_contact_attempt set performed_at = $2::timestamptz where id = $1`,
      [attemptId, moment],
    );
  } finally {
    await routes.admin.query(`reset session_replication_role`);
  }
}
const at = (time: string): string => `${days.today}T${time}Z`;

/** The officer corrects what the recipient gave: a new version of the facts a call is about. */
async function corrected(order: string, recipient: Record<string, unknown>): Promise<void> {
  const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
  const response = await officer.client.post(
    `${API}/orders/${order}/recipient-correction`,
    { note: 'The recipient gave it again', recipient },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
  expect(response.status, response.text).toBe(200);
}

async function readRun(actor: Actor, runId: string): Promise<{ run: Run; etag: string }> {
  const response = await actor.client.get(`${API}/delivery-runs/${runId}`);
  expect(response.status, response.text).toBe(200);
  return { run: response.json() as Run, etag: response.header('etag') ?? '' };
}

const act = async (
  actor: Actor,
  runId: string,
  path: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  actor.client.post(`${API}/delivery-runs/${runId}/${path}`, body, {
    origin: OPS,
    headers: { 'If-Match': (await readRun(actor, runId)).etag, 'Idempotency-Key': randomUUID() },
  });

/** An approval as its officer asks it: with the token of the facts they were shown, where the run gives one. */
async function approve(runId: string, body: Record<string, unknown> = {}): Promise<TestResponse> {
  const { run } = await readRun(officer, runId);
  return act(approver, runId, 'approve-load', {
    ...(run.review_token === undefined || run.review_token === null
      ? {}
      : { review_token: run.review_token }),
    ...body,
  });
}
const approvalOf = async (runId: string) => (await readRun(approver, runId)).run.approval;

const pooled = async (ids: readonly string[]): Promise<string[]> => {
  const found: string[] = [];
  let token = '';
  do {
    const response = await officer.client.get(
      `${API}/ready-pool?service_date=${days.today}&page_size=100${token}`,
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

/** What an authorised resolution writes (no operation does yet: task B9), so that the reading of it is proved. */
async function resolved(attemptId: string, order: string): Promise<void> {
  await routes.admin.query(
    `insert into recipient_dispute_resolution (attempt_id, order_id, responsible_hub_id, resolved_by, note)
     values ($1, $2, $3, $4, 'The vendor and the recipient agreed (fixture)')`,
    [attemptId, order, HUB_A, randomUUID()],
  );
}

describe('a dispute stays until it is resolved (H1)', () => {
  // Break caught: a fee dispute erased by the next ordinary confirmation, so that the parcel is carried or planned over a fee nobody settled.
  it('is not settled by a later confirmation, in the record, the pool, a new run or the approval', async () => {
    // The calendar first (decision 5 of 22 December 2026): this case needs a day the hub works, and is deferred before it arranges anything on a day it does not.
    deferWhileTheHubIsClosed(days.today);
    const ready = await releasedRun([parcel(), parcel()]);
    const [a, b] = ready.orders as [string, string];
    await called(ready.rider, a, unreachable('FEE_DISPUTED'));
    const agreed = await called(ready.rider, a, confirmed);
    expect(agreed.state).toBe('CONFIRMED');
    expect(agreed.delivery_day.carry_holds).toEqual(['FEE_DISPUTED']);
    expect(agreed.delivery_day.carry_paths).toEqual([]);
    await called(ready.rider, b, confirmed);
    const refused = await approve(ready.run.id);
    expect(refused.status, refused.text).toBe(422);
    expect(problem(refused).code).toBe('DISPATCH_NOT_CLEARED');
    expect(rules(refused)).toEqual(['held_for_ops']);
    // Not on a run, the parcel an officer confirmed after the dispute is in no pool and takes no new run.
    const [loose] = await orders([parcel()]);
    await called(officer, loose ?? '', unreachable('FEE_DISPUTED'));
    expect((await called(officer, loose ?? '', confirmed)).state).toBe('CONFIRMED');
    expect(await orderState(loose ?? '')).toBe('READY_FOR_DISPATCH');
    expect(await pooled([loose ?? ''])).toEqual([]);
    const opened = await officer.client.post(
      `${API}/delivery-runs`,
      { order_ids: [loose], service_date: days.today },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(opened.status, opened.text).toBe(400);
    expect(rules(opened)).toContain('held');
  });

  // Break caught: a corrected number that makes a denied order look as if nobody had been reached, so that two fresh misses carry it.
  it('survives a corrected number and two fresh unanswered calls', async () => {
    const ready = await releasedRun([parcel()]);
    const [a] = ready.orders as [string];
    await called(ready.rider, a, unreachable('ORDER_DENIED'));
    await corrected(a, { phone: '+233240688881' });
    await called(officer, a, unreachable('NO_ANSWER'));
    const both = await called(ready.rider, a, unreachable('NOT_REACHABLE'));
    const [first, second] = both.confirmation_attempts
      .slice(-2)
      .map((attempt) => attempt.attempt_id);
    await movedTo(first ?? '', at('00:00:00'));
    await movedTo(second ?? '', at('00:15:00'));
    const held = (await record_(officer, a)).delivery_day;
    expect(held.carry_paths).toEqual([]);
    expect(held.carry_holds).toEqual(['ORDER_DENIED']);
  });

  // Break caught: a resolution that is never read, or one that lifts the hold of another dispute.
  it('is lifted by its own recorded resolution and by nothing else', async () => {
    const ready = await releasedRun([parcel()]);
    const [a] = ready.orders as [string];
    const first = await called(ready.rider, a, unreachable('FEE_DISPUTED'));
    const second = await called(officer, a, unreachable('ORDER_DENIED'));
    expect((await record_(officer, a)).delivery_day.carry_holds).toEqual([
      'FEE_DISPUTED',
      'ORDER_DENIED',
    ]);
    await resolved(first.confirmation_attempts[0]?.attempt_id ?? '', a);
    expect((await record_(officer, a)).delivery_day.carry_holds).toEqual(['ORDER_DENIED']);
    await resolved(second.confirmation_attempts[1]?.attempt_id ?? '', a);
    expect((await record_(officer, a)).delivery_day.carry_holds).toEqual([]);
  });
});

describe('a dispute reported after the rider confirmed (H2)', () => {
  // Break caught: an approval left standing over a fee the recipient now disputes, or a withdrawal that clears it, or a duplicate call allowed.
  it('is recorded, ends the approval, holds the parcel and survives a removal and a new addition', async () => {
    const ready: Ready = await confirmedRun([parcel(), parcel()]);
    const [a, b] = ready.orders as [string, string];
    const [stopA] = ready.run.stops as [string, string];
    expect((await approve(ready.run.id)).status).toBe(200);
    const disputed = await call(ready.rider, a, unreachable('FEE_DISPUTED'));
    expect(disputed.status, disputed.text).toBe(201);
    const approval = await approvalOf(ready.run.id);
    expect(approval).toMatchObject({ state: 'WITHDRAWN', ended_cause: 'CALL_RECORDED' });
    expect((await record_(officer, a)).state).toBe('ATTEMPTED_NO_ANSWER');
    expect(await orderState(a)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    const again = await approve(ready.run.id);
    expect(rules(again)).toEqual(['held_for_ops']);
    // The routine calls stay closed: a second confirmation and an ordinary miss are refused, however often they are sent.
    for (const body of [confirmed, unreachable('NO_ANSWER')]) {
      const refused = await call(ready.rider, b, body);
      expect(refused.status, refused.text).toBe(409);
      expect(problem(refused).details?.rule).toBe('already_confirmed');
    }
    // Taking the parcel off lets the rest be approved, and bringing it back is refused: removing and re-adding clears nothing.
    const removed = await act(officer, ready.run.id, 'remove-stop', {
      stop_ids: [stopA],
      reason_code: REMOVAL,
    });
    expect(removed.status, removed.text).toBe(200);
    const readded = await act(officer, ready.run.id, 'add-stops', { order_ids: [a] });
    expect(readded.status, readded.text).toBe(400);
    expect(rules(readded)).toContain('held');
    expect((await approve(ready.run.id)).status).toBe(200);
    expect(await approvalOf(ready.run.id)).toMatchObject({ state: 'APPROVED' });
  });

  // Break caught: a refusal that cannot be recorded once the rider confirmed, so that an approved load keeps a parcel its recipient refused.
  it('records a refusal too, which holds for its own reinstatement', async () => {
    const ready = await confirmedRun([parcel()]);
    const [a] = ready.orders as [string];
    expect((await approve(ready.run.id)).status).toBe(200);
    const declined = await call(
      ready.rider,
      a,
      unreachable('RECIPIENT_DECLINED', 'Changed their mind'),
    );
    expect(declined.status, declined.text).toBe(201);
    expect((await record_(officer, a)).state).toBe('REFUSED');
    expect(await approvalOf(ready.run.id)).toMatchObject({
      state: 'WITHDRAWN',
      ended_cause: 'CALL_RECORDED',
    });
    expect(await orderState(a)).toBe('AWAITING_RECIPIENT_CONFIRMATION');
  });
});

describe('the paths for a parcel nobody confirmed (H3)', () => {
  // Break caught: an Ops confirmation made AFTER the rider’s miss taken as the advance arrangement the rule asks for.
  it('needs the officer’s confirmation before the rider’s miss', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [early, late] = ready.orders as [string, string];
    // The rider fails first and an officer reaches the recipient afterwards: the rider can simply call again, so nothing may be carried.
    await called(ready.rider, late, unreachable('NO_ANSWER'));
    const afterward = await called(officer, late, confirmed);
    expect(afterward.delivery_day.carry_paths).toEqual([]);
    expect(afterward.delivery_day.qualifying_attempt_ids).toEqual([]);
    // An officer's earlier confirmation and the rider's miss on the day: the recorded path, with exactly those two attempts.
    const ops = await called(officer, early, confirmed);
    const miss = await called(ready.rider, early, unreachable('WENT_TO_VOICEMAIL'));
    expect(miss.delivery_day.carry_paths).toEqual(['REACHED_BY_OPS']);
    expect(miss.delivery_day.qualifying_attempt_ids.toSorted()).toEqual(
      [
        ops.confirmation_attempts[0]?.attempt_id,
        miss.confirmation_attempts[1]?.attempt_id,
      ].toSorted(),
    );
  });

  // Break caught: an advance confirmation of an earlier day, or about former facts, refused or counted wrongly.
  it('keeps an advance confirmation of an earlier day and ignores one about former facts', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [advance, former] = ready.orders as [string, string];
    const ops = await called(officer, advance, confirmed);
    await movedTo(ops.confirmation_attempts[0]?.attempt_id ?? '', `${days.past}T09:00:00Z`);
    const miss = await called(ready.rider, advance, unreachable('NO_ANSWER'));
    expect(miss.delivery_day.carry_paths).toEqual(['REACHED_BY_OPS']);
    const first = await called(officer, former, confirmed);
    await called(ready.rider, former, unreachable('NO_ANSWER'));
    expect((await record_(officer, former)).delivery_day.carry_paths).toEqual(['REACHED_BY_OPS']);
    await corrected(former, { phone: '+233240688882' });
    const after = (await record_(officer, former)).delivery_day;
    expect(after.carry_paths).toEqual([]);
    expect(first.confirmation_attempts).toHaveLength(1);
  });

  // Break caught: a third party’s answer taken to an officer’s call alone, with no attempt of the rider’s on the day.
  it('takes a third party’s offer only from the rider’s own call on the day', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [officers, riders] = ready.orders as [string, string];
    const byOps = await called(
      officer,
      officers,
      unreachable('THIRD_PARTY_ANSWERED', 'The neighbour offered to receive it'),
    );
    expect(byOps.delivery_day.carry_paths).toEqual([]);
    expect(byOps.delivery_day.qualifying_attempt_ids).toEqual([]);
    const byRider = await called(
      ready.rider,
      riders,
      unreachable('THIRD_PARTY_ANSWERED', 'The neighbour offered to receive it'),
    );
    expect(byRider.delivery_day.carry_paths).toEqual(['THIRD_PARTY_ANSWERED']);
    expect(byRider.delivery_day.qualifying_attempt_ids).toEqual([
      byRider.confirmation_attempts[0]?.attempt_id,
    ]);
    // A call of the rider’s on another day counts for nothing.
    await movedTo(byRider.confirmation_attempts[0]?.attempt_id ?? '', `${days.past}T09:00:00Z`);
    expect((await record_(officer, riders)).delivery_day.carry_paths).toEqual([]);
  });

  // Break caught: a call Melarc could not make, a switched-off phone or an Ops takeover taken as the rider’s unsuccessful attempt.
  it('counts no call Melarc could not make, holds a switched-off phone and takes a takeover for the officer’s', async () => {
    const ready = await releasedRun([parcel(), parcel(), parcel()]);
    const [melarc, off, takeover] = ready.orders as [string, string, string];
    await called(officer, melarc, confirmed);
    const missed = await called(
      ready.rider,
      melarc,
      unreachable('CONTACT_NOT_POSSIBLE_MELARC', 'The handset failed'),
    );
    expect(missed.delivery_day.carry_paths).toEqual([]);
    await called(officer, off, confirmed);
    const switched = await called(ready.rider, off, unreachable('PHONE_SWITCHED_OFF'));
    expect(switched.delivery_day.carry_paths).toEqual([]);
    expect(switched.delivery_day.carry_holds).toEqual(['PHONE_SWITCHED_OFF']);
    // An officer who took the rider's call over is the officer: two of their misses, however far apart, are no rider's.
    const claim = await officer.client.post(
      `${API}/orders/${takeover}/confirmation/claim`,
      { takeover: true },
      { origin: OPS },
    );
    expect(claim.status, claim.text).toBe(200);
    const one = await called(officer, takeover, unreachable('NO_ANSWER'));
    const two = await called(officer, takeover, unreachable('NOT_REACHABLE'));
    await movedTo(one.confirmation_attempts[0]?.attempt_id ?? '', at('08:00:00'));
    await movedTo(two.confirmation_attempts[1]?.attempt_id ?? '', at('09:00:00'));
    expect((await record_(officer, takeover)).delivery_day.carry_paths).toEqual([]);
  });

  // Break caught: a path that overrides a wrong number or an open dispute, so that a parcel with a hold is carried.
  it('lets no path override a wrong number or an open dispute', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [wrong, disputed] = ready.orders as [string, string];
    await called(officer, wrong, confirmed);
    const number = await called(ready.rider, wrong, unreachable('NUMBER_INCORRECT'));
    expect(number.delivery_day.carry_paths).toEqual([]);
    expect(number.delivery_day.carry_holds).toEqual(['NUMBER_INCORRECT']);
    await called(officer, disputed, confirmed);
    await called(ready.rider, disputed, unreachable('NO_ANSWER'));
    expect((await record_(officer, disputed)).delivery_day.carry_paths).toEqual(['REACHED_BY_OPS']);
    const after = await called(officer, disputed, unreachable('FEE_DISPUTED'));
    expect(after.delivery_day.carry_paths).toEqual([]);
    expect(after.delivery_day.carry_holds).toEqual(['FEE_DISPUTED']);
  });
});

describe('an attempt is dated when it is recorded, not when its transaction began (M3)', () => {
  const riderContextOf = (who: ArrangedRider): SecurityContext => ({
    principalType: 'RIDER',
    principalId: who.id,
    riderId: who.id,
    sessionId: randomUUID(),
    surface: 'RIDER_ANDROID',
    authorizationKey: 'dispatch.recipient_confirmation.work',
    hubScopeMode: 'SET',
    authorizedHubIds: [HUB_A],
    correlationId: 'delivery-day-evidence',
  });

  async function waitingOnLocks(count: number): Promise<void> {
    const probe = clientFor(routes.database.urlFor('postgres'));
    await probe.connect();
    try {
      const deadline = performance.now() + 15_000;
      for (;;) {
        const waiting = await probe.query<{ n: string }>(
          `select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (Number(waiting.rows[0]?.n) >= count || performance.now() > deadline) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await probe.end();
    }
  }

  // Break caught: a call that began first but saved second dated at its start, so that the latest-attempt guard refuses a valid call or the gap
  // between two attempts is read short.
  it('lets the call that began first and saved second be the latest, dated after the one that saved before it', async () => {
    const ready = await releasedRun([parcel()]);
    const [a] = ready.orders as [string];
    await called(ready.rider, a, unreachable('NO_ANSWER'));
    const stop = ready.run.stops[0] ?? '';
    const removal = await act(officer, ready.run.id, 'remove-stop', {
      stop_ids: [stop],
      reason_code: FAILED_CONTACT,
    });
    expect(removal.status, removal.text).toBe(200);
    const version = (await record_(officer, a)).contact_version;
    const holder = clientFor(routes.database.urlFor('postgres'));
    await holder.connect();
    try {
      // The run is held, so that the rider's callback (which locks the run first) waits there while it is the first to have begun.
      await holder.query('begin');
      await holder.query('select 1 from delivery_run where id = $1 for update', [ready.run.id]);
      const callback = asApplication(
        routes,
        riderContextOf(ready.rider),
        `select attempt_id, restoration from melarc.record_recipient_call('${a}', 'confirmed', null, null, null, null::jsonb, '${version}', null, null, null, null, null)`,
      );
      await waitingOnLocks(1);
      // An officer's valid miss on the same facts begins later and saves first.
      const miss = await call(officer, a, unreachable('NOT_REACHABLE'), version);
      expect(miss.status, miss.text).toBe(201);
      const clock = await routes.rows<{ now: string }>(`select clock_timestamp()::text as now`);
      const released = clock[0]?.now ?? '';
      await holder.query('commit');
      const [saved] = (await callback) as [{ attempt_id: string; restoration: string }];
      expect(saved.restoration).toBe('RESTORED');
      const attempts = await routes.rows<{ id: string; actor: string; recorded_after: boolean }>(
        `select id, performed_by_actor_type as actor, performed_at >= $2::timestamptz as recorded_after
           from recipient_contact_attempt where order_id = $1 order by performed_at, id`,
        [a, released],
      );
      expect(attempts.map((attempt) => attempt.actor)).toEqual(['RIDER', 'OPS', 'RIDER']);
      expect(attempts.at(-1)?.id).toBe(saved.attempt_id);
      // The callback was dated when it was saved, after the lock it waited for was given up.
      expect(attempts.at(-1)?.recorded_after).toBe(true);
    } finally {
      await holder.end();
    }
    expect((await record_(officer, a)).state).toBe('CONFIRMED');
  });
});
