// Runs alone: it ends the connection of a transaction while its COMMIT is in flight, as a network that fails at that moment would, and ending a connection of the server is something a test that runs beside others may not do.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../../src/platform/auth/clock/system.clock.adapter.js';
import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  type IdentityAccessRemovalAct,
} from '../../../src/platform/auth/identity-administration/identity-administration-vocabulary.js';
import type { Hasher } from '../../../src/platform/auth/ports/hasher.port.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../../src/platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../../../src/platform/metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../../src/platform/metrics/exposition.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { bundleOf, decideNow, proposed, storedChanges } from '../support/bundle-change.js';
import { SESSION_URL as RIDER_SESSION_URL } from '../support/rider-sign-in.js';
import {
  act as riderAct,
  etagOf as riderEtag,
  hasherOf,
  liveSessionsOf as liveRiderSessions,
  signedIn as signedInRider,
  storedOf as storedRider,
} from '../support/rider-standing.js';
import {
  HUB_A,
  outcomeOf,
  startStaffRoutes,
  versionOf,
  type Actor,
  type StaffRoutes,
} from '../support/staff-routes.js';
import {
  act as staffAct,
  liveSessionsOf as liveStaffSessions,
  reasonOnly,
  SESSION_URL as STAFF_SESSION_URL,
  storedOf as storedStaff,
  suspension,
} from '../support/staff-standing.js';

/**
 * **An act that ends access whose commit's outcome is not known** (the review of 6 December 2026, finding 7; OBSERVABILITY_AND_RECOVERY.md sections 3 and 4.3f), rehearsed on a real PostgreSQL and on the readings the API's registry writes. A constraint trigger that is deferred to
 * the commit **terminates its own backend**, so the connection ends while COMMIT is in flight: the server never completes the commit, **and the client cannot know that**, which is what `CommitOutcomeUnknownError` is. For each of the six acts that end access:
 *
 * - the failure is counted **once, under its act, as `UNKNOWN`**, and **not** as a rollback (the series the rollback rule reads does not move), because the application cannot say that the person kept the access;
 * - the rule of an unknown outcome fires as SEV-2, and the rule of a rollback does not (the page says "may have succeeded", never "kept the access");
 * - the runbook's step is possible: the person is read first (here the commit was never completed, so the access is still there), the act is made again and commits whole, and the counter does not rise again.
 *
 * A failure the server confirms as a rollback is counted `ROLLED_BACK` and rehearsed beside the others (`identity-administration-alerts.db.test.ts`); the two are told apart here and there.
 */
const MINUTE = 60_000;
const clock = new SystemClock();

const registry = new BoundedMetrics({ policy: 'throw', clock });
const reading = (minutes: number): Scrape => ({
  at: minutes * MINUTE,
  instance: 'api-1',
  samples: parseExposition(renderExposition(registry.snapshot(), [])),
});
const ids = (history: readonly Scrape[]): string[] =>
  firingAlerts(history)
    .map((rule) => rule.id)
    .toSorted();
const severities = (history: readonly Scrape[]): string[] =>
  firingAlerts(history).map((rule) => rule.severity);
const series = (act: string, outcome: string): string =>
  `identity_access_removals_failed_total{act="${act}",outcome="${outcome}"}`;
const grown = (before: Scrape, after: Scrape, name: string): number =>
  (after.samples.get(name) ?? 0) - (before.samples.get(name) ?? 0);

let routes: StaffRoutes;
let hasher: Hasher;
let seniorA: Actor;
let seniorA2: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes({ metrics: registry });
  hasher = hasherOf(routes);
}, 180_000);

// A session of its own for each test: the authenticated limiter counts the requests of one session in a minute.
beforeEach(async () => {
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorA2 = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

/** The audit event each act writes last: its transaction is the one whose commit is ended. */
const EVENT: Record<IdentityAccessRemovalAct, string> = {
  RIDER_AVAILABILITY: 'staff.rider.availability_set',
  RIDER_SUSPENSION: 'staff.rider.suspended',
  RIDER_OFFBOARDING: 'staff.rider.offboarded',
  STAFF_SUSPENSION: 'staff.identity.suspended',
  STAFF_OFFBOARDING: 'staff.identity.offboarded',
  BUNDLE_DECISION: 'permission.bundle.assigned',
};

/** Ends the connection of the transaction that writes the event of the given code while its COMMIT is in flight (a constraint trigger deferred to the commit terminates its own backend). */
async function killedAtCommit<T>(code: string, work: () => Promise<T>): Promise<T> {
  await routes.admin.query(`
    create or replace function test_kill_at_commit() returns trigger language plpgsql as $$
    begin
      perform pg_terminate_backend(pg_backend_pid());
      return null;
    end $$`);
  await routes.admin.query(
    `create constraint trigger test_kill_at_commit after insert on audit_event deferrable initially deferred
       for each row when (new.event_code = '${code}') execute function test_kill_at_commit()`,
  );
  try {
    return await work();
  } finally {
    await routes.admin.query(`drop trigger test_kill_at_commit on audit_event`);
    await routes.admin.query(`drop function test_kill_at_commit()`);
  }
}

interface Arranged {
  /** The act as the officer sends it now, on the version they read now. */
  readonly run: () => Promise<TestResponse>;
  /** What the person still holds when the act did not commit: the status they were to lose, and their session, which still works. */
  readonly keeps: () => Promise<void>;
  /** What the act did when it committed. */
  readonly ended: () => Promise<void>;
}

async function riderArrangement(
  which: 'availability' | 'suspend' | 'offboard',
  status: string,
): Promise<Arranged> {
  const rider = await signedInRider(routes, hasher);
  const id = rider.subject.rider.id;
  const body =
    which === 'availability'
      ? { status: 'INACTIVE' }
      : which === 'suspend'
        ? suspension()
        : reasonOnly();
  return {
    run: async () => riderAct(seniorA, id, which, body, await riderEtag(seniorA, id)),
    keeps: async () => {
      expect((await storedRider(routes, id))?.status).toBe('ACTIVE');
      expect(await liveRiderSessions(routes, id)).toEqual([rider.sessionId]);
      expect((await rider.client.get(RIDER_SESSION_URL)).status).toBe(200);
    },
    ended: async () => {
      expect((await storedRider(routes, id))?.status).toBe(status);
      expect(await liveRiderSessions(routes, id)).toEqual([]);
      expect(outcomeOf(await rider.client.get(RIDER_SESSION_URL))).toEqual([
        401,
        'SESSION_INVALID',
      ]);
    },
  };
}

async function staffArrangement(which: 'suspend' | 'offboard', status: string): Promise<Arranged> {
  const target = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  const id = target.identity.id;
  const body = which === 'suspend' ? suspension() : reasonOnly();
  return {
    run: async () => staffAct(admin, id, which, body, await versionOf(admin, id)),
    keeps: async () => {
      expect((await storedStaff(routes, id))?.status).toBe('ACTIVE');
      expect(await liveStaffSessions(routes, id)).toEqual([target.sessionId]);
      expect((await target.client.get(STAFF_SESSION_URL)).status).toBe(200);
    },
    ended: async () => {
      expect((await storedStaff(routes, id))?.status).toBe(status);
      expect(await liveStaffSessions(routes, id)).toEqual([]);
      expect(outcomeOf(await target.client.get(STAFF_SESSION_URL))).toEqual([
        401,
        'SESSION_INVALID',
      ]);
    },
  };
}

const ARRANGE: Record<IdentityAccessRemovalAct, () => Promise<Arranged>> = {
  RIDER_AVAILABILITY: () => riderArrangement('availability', 'INACTIVE'),
  RIDER_SUSPENSION: () => riderArrangement('suspend', 'SUSPENDED'),
  RIDER_OFFBOARDING: () => riderArrangement('offboard', 'OFFBOARDED'),
  STAFF_SUSPENSION: () => staffArrangement('suspend', 'SUSPENDED'),
  STAFF_OFFBOARDING: () => staffArrangement('offboard', 'OFFBOARDED'),
  BUNDLE_DECISION: async () => {
    const target = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    const id = target.identity.id;
    const change = await proposed(seniorA, id, BUNDLE_IDS.finance);
    return {
      run: async () => decideNow(seniorA2, id, change.id, true),
      keeps: async () => {
        expect(await bundleOf(routes, id)).toBe(BUNDLE_IDS.opsStaff);
        expect((await storedChanges(routes, id))[0]).toMatchObject({
          id: change.id,
          state: 'PROPOSED',
        });
        expect(await liveStaffSessions(routes, id)).toEqual([target.sessionId]);
        expect((await target.client.get(STAFF_SESSION_URL)).status).toBe(200);
      },
      ended: async () => {
        expect(await bundleOf(routes, id)).toBe(BUNDLE_IDS.finance);
        expect(await liveStaffSessions(routes, id)).toEqual([]);
        expect(outcomeOf(await target.client.get(STAFF_SESSION_URL))).toEqual([
          401,
          'SESSION_INVALID',
        ]);
      },
    };
  },
};

describe('an act that ends access whose commit was in flight when the connection ended (the review of 6 December 2026, finding 7)', () => {
  // Break caught: a commit whose outcome is not known counted as a rollback, so that the page says the person kept an access they may already have lost; a rollback counted as unknown; the one alert that fires for the other; and a repeat that is not made once the person has been read.
  it.each(IDENTITY_ACCESS_REMOVAL_ACTS)(
    'counts the failure of %s as an outcome that is not known, fires its own rule as SEV-2 and not the rule of a rollback, and the repeat commits',
    async (act) => {
      const arranged = await ARRANGE[act]();
      const start = reading(0);
      const readings: Scrape[] = [start];

      const failed = await killedAtCommit(EVENT[act], () => arranged.run());

      // The officer is told the platform failed; nothing is claimed of the person.
      expect(failed.status).toBeGreaterThanOrEqual(500);
      const failure = reading(2);
      readings.push(failure);
      for (const each of IDENTITY_ACCESS_REMOVAL_ACTS) {
        expect(grown(start, failure, series(each, 'UNKNOWN')), `${each} unknown`).toBe(
          each === act ? 1 : 0,
        );
        // It is no rollback: the series the rollback rule reads did not move.
        expect(grown(start, failure, series(each, 'ROLLED_BACK')), `${each} rolled back`).toBe(0);
      }
      expect(ids(readings)).toEqual(['identity_access_removal_outcome_unknown']);
      expect(severities(readings)).toEqual(['SEV-2']);

      // The runbook: the person is read first. Here the server never completed the commit, so the access is still there (it might equally have been taken: the count could not say), and the act is made again and commits.
      await arranged.keeps();
      expect((await arranged.run()).status).toBe(200);
      await arranged.ended();
      readings.push(reading(4));
      expect(grown(readings[1] ?? start, readings[2] ?? start, series(act, 'UNKNOWN'))).toBe(0);
      expect(ids([...readings, reading(60)])).toEqual([]);
    },
    180_000,
  );
});
