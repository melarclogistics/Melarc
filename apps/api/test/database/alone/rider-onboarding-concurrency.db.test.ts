// Runs alone: it orders a request by the row lock it waits for and reads the server's count of deadlocks, and what it judges is what the server did while a decision waited.
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { backendPidOf, waitUntilBlockedBy } from '../support/lock-wait.js';
import { eventsOf, RIDERS, storedOf } from '../support/rider-standing.js';
import {
  HUB_A,
  OPS,
  outcomeOf,
  startStaffRoutes,
  versionOf,
  type Actor,
  type StaffRoutes,
} from '../support/staff-routes.js';
import { act as staffAct, liveSessionsOf, suspension } from '../support/staff-standing.js';
import { clientFor } from '../support/test-database.js';

/**
 * The decision of a rider's application against the end of the deciding officer's session (SLICE-009 Milestone A, S9.7 and the review of 6 December 2026, finding 2; `AC-RIDER-05`, `-06`; SECURITY_DESIGN.md section 13.10a). `OperationRunner.mutate` judges the officer's
 * session once, under the shared policy locks, and the decision then waits for the rider's own row lock: **an officer whom another officer suspends while their decision waits has no session when the lock is let go**. The decision asks the session again after that lock and before it
 * reads the application or decides, so that the answer is the one for the moment the decision is made (`401 SESSION_INVALID`, and nothing written), for an approval and for a rejection alike. The order is made, not hoped for: the rider's lock is held on a connection of its
 * own, the decision is started and seen waiting for it, the officer's session is ended **in full** (the other officer's suspension commits) and only then is the lock let go.
 */
const REJECTION_REASON = 'RIDER_DETAILS_INCORRECT';
const phone = (): string => `+23326${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

let routes: StaffRoutes;
let admin: Actor;
let deadlocksBefore = 0;

const deadlocks = async (): Promise<number> =>
  Number(
    (
      await routes.admin.query<{ n: string }>(
        `select deadlocks::text as n from pg_stat_database where datname = current_database()`,
      )
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  routes = await startStaffRoutes({
    env: {
      DATABASE_LOCK_TIMEOUT_MS: '20000',
      DATABASE_STATEMENT_TIMEOUT_MS: '25000',
      DATABASE_TRANSACTION_TIMEOUT_MS: '30000',
    },
  });
  admin = await routes.platformAdmin();
  deadlocksBefore = await deadlocks();
}, 180_000);

afterAll(async () => {
  expect(await deadlocks()).toBe(deadlocksBefore);
  await routes.stop();
});

/** A pending rider, made through the operation by an Ops Staff member of the first hub, as a person would. */
async function pending(): Promise<string> {
  const maker = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  const response = await maker.client.post(
    RIDERS,
    { full_name: 'Kofi Boateng', phone: phone(), primary_hub_id: HUB_A },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(outcomeOf(response)).toEqual([200, undefined]);
  return (response.json() as { rider: { id: string } }).rider.id;
}

async function riderVersion(reader: Actor, id: string): Promise<string> {
  const response = await reader.client.get(`${RIDERS}/${id}`);
  expect(response.status).toBe(200);
  const etag = response.header('etag');
  if (etag === null) throw new Error('the read carries no ETag');
  return etag;
}

const decide = (
  officer: Actor,
  id: string,
  body: unknown,
  ifMatch: string,
): Promise<TestResponse> =>
  officer.client.post(`${RIDERS}/${id}/approve`, body, {
    origin: OPS,
    headers: { 'if-match': ifMatch },
  });

/**
 * The decision, queued behind the rider's row lock; `meanwhile` is what happens while it waits (it is awaited in full before the lock is let go); the decision's answer.
 */
async function decidedWhileWaiting(
  officer: Actor,
  id: string,
  body: unknown,
  meanwhile: () => Promise<void>,
): Promise<TestResponse> {
  const version = await riderVersion(officer, id);
  const holder = clientFor(routes.database.urlFor('postgres'));
  await holder.connect();
  try {
    await holder.query('begin');
    await holder.query(`select id from rider_identity where id = $1 for no key update`, [id]);
    const pid = await backendPidOf(holder);
    const decided = decide(officer, id, body, version);
    await waitUntilBlockedBy(routes.admin, pid, 'the decision', decided);
    await meanwhile();
    await holder.query('commit');
    return await decided;
  } finally {
    await holder.query('rollback').catch(() => undefined);
    await holder.end();
  }
}

const DECISIONS = [
  ['an approval', { approved: true }, 'staff.rider.approved'],
  ['a rejection', { approved: false, reason_code: REJECTION_REASON }, 'staff.rider.rejected'],
] as const;

describe('an officer whose session ends while a decision of theirs waits for the rider (finding 2 of the review of 6 December 2026)', () => {
  // Break caught: the officer's session judged once, before the wait for the rider's lock, so that an officer another officer suspends while the decision waits goes on to approve or reject the application on the authority of a session that had ended.
  it.each(DECISIONS)(
    '%s of an officer who is suspended first: refused as the session it is, the application still pending and no decision recorded',
    async (_name, body, event) => {
      const id = await pending();
      const officer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const before = await riderVersion(officer, id);
      const decided = await decidedWhileWaiting(officer, id, body, async () => {
        const suspended = await staffAct(
          admin,
          officer.identity.id,
          'suspend',
          suspension(),
          await versionOf(admin, officer.identity.id),
        );
        expect(outcomeOf(suspended)).toEqual([200, undefined]);
      });
      expect(outcomeOf(decided)).toEqual([401, 'SESSION_INVALID']);
      // The application is as it was: pending, nobody named as the decider, the same version, and no event of a decision.
      expect(await storedOf(routes, id)).toMatchObject({ status: 'PENDING_APPROVAL' });
      expect(
        await routes.rows(
          `select approved_by, decided_at, decision_reason_code from rider_identity where id = $1`,
          [id],
        ),
      ).toEqual([{ approved_by: null, decided_at: null, decision_reason_code: null }]);
      expect(await eventsOf(routes, id, event)).toEqual([]);
      expect(await liveSessionsOf(routes, officer.identity.id)).toEqual([]);
      // Another officer, whose session stands, still finds the application on the version it had.
      const other = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      expect(await riderVersion(other, id)).toBe(before);
    },
  );

  // Break caught: a check that refuses every decision that waited, so that the wait itself, and not the end of the officer's session, is what it answers.
  it.each(DECISIONS)(
    '%s of an officer whose session stands after the wait: accepted once, with its event',
    async (_name, body, event) => {
      const id = await pending();
      const officer = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
      const decided = await decidedWhileWaiting(officer, id, body, () => Promise.resolve());
      expect(outcomeOf(decided)).toEqual([200, undefined]);
      expect((await storedOf(routes, id))?.status).toBe(body.approved ? 'ACTIVE' : 'REJECTED');
      expect((await eventsOf(routes, id, event)).map((row) => row.event_code)).toEqual([event]);
      expect(await liveSessionsOf(routes, officer.identity.id)).toEqual([officer.sessionId]);
    },
  );
});
