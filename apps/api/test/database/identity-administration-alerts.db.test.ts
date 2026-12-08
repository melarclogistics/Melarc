import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SystemClock } from '../../src/platform/auth/clock/system.clock.adapter.js';
import { normaliseNewCredential } from '../../src/platform/auth/credentials/credential-rule.js';
import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_DECISION_ACTS,
  type IdentityAccessRemovalAct,
  type IdentityDecisionAct,
} from '../../src/platform/auth/identity-administration/identity-administration-vocabulary.js';
import type { Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import {
  firingAlerts,
  parseExposition,
  type Scrape,
} from '../../src/platform/metrics/alert-rules.js';
import { BoundedMetrics } from '../../src/platform/metrics/bounded.metrics.adapter.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  bundleOf,
  decide,
  decideNow,
  propose,
  proposed,
  storedChanges,
} from './support/bundle-change.js';
import { activateFactor, factorRow, insertFactor } from './support/credentials.js';
import { insertStaff, staffRow, type StaffRow } from './support/identities.js';
import { deviceKey, insertRider, riderRow } from './support/riders.js';
import {
  attempt,
  enrolledRider,
  SESSION_URL as RIDER_SESSION_URL,
} from './support/rider-sign-in.js';
import {
  act as riderAct,
  etagOf as riderEtag,
  hasherOf,
  liveSessionsOf as liveRiderSessions,
  RIDERS,
  signedIn as signedInRider,
  storedOf as storedRider,
  subjectOf,
} from './support/rider-standing.js';
import {
  consumedChallenge,
  act as staffAct,
  actNow as staffActNow,
  eventsOf as staffEvents,
  liveSessionsOf as liveStaffSessions,
  reasonOnly,
  SESSION_URL as STAFF_SESSION_URL,
  storedOf as storedStaff,
  suspension,
} from './support/staff-standing.js';
import {
  API,
  HUB_A,
  OPS,
  codeOf,
  outcomeOf,
  startStaffRoutes,
  versionOf,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * The alerts of identity administration, rehearsed on real readings (SLICE-009, S9.33; OBSERVABILITY_AND_RECOVERY.md section 3, the *Identity administration* row, and section 4.3f). The acts are made through the real application on a
 * real PostgreSQL, and each reading is the exposition the registry that counted them writes (what the private metrics endpoint serves), stamped with the moment it would have been scraped: a rehearsal does not wait a quarter of an hour.
 * The rules are those of `alert-rules.ts`, and what they say is read from `firingAlerts`.
 *
 * - **A decision refused as stale**: each of the ten acts, by its own name, and the alert at the fifth refusal and not before; a refusal by a rule of the act (an act on oneself, the maker-checker rule, the authority the target needs) is not counted.
 * - **A bootstrap administrator's retirement refused for want of successors**: by each of the five rules the database-backed facts name, with the administrator still active and nothing written; a refusal by another rule, and a retirement that
 *   succeeds, count nothing.
 * - **An act that ends access and failed**: each of the six, made to fail by an audit event the database refuses (the transaction rolls back), counted once, with the person keeping the access (status, sessions) and SEV-2 firing; a refusal (`4xx`)
 *   of the same act, and an act that ends no access, count nothing as a failure; the repeat commits.
 * - **A sign-in refused for the person's standing**, by principal and standing, answered exactly as a wrong credential is, with no alert however many.
 */
const MINUTE = 60_000;
const clock = new SystemClock();

// ---- the readings ---------------------------------------------------------------------------------------------------------

/** One reading of a registry, as its process's private endpoint would serve it, stamped with the moment it is read. */
const reading = (registry: BoundedMetrics, minutes: number): Scrape => ({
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

/** How much a series grew between two readings. */
const grown = (before: Scrape | undefined, after: Scrape | undefined, series: string): number =>
  (after?.samples.get(series) ?? 0) - (before?.samples.get(series) ?? 0);

const conflicts = (act: string) => `identity_decision_conflicts_total{act="${act}"}`;
const successors = (rule: string) => `staff_offboarding_refused_total{rule="${rule}"}`;
const removals = (act: string, outcome = 'ROLLED_BACK') =>
  `identity_access_removals_failed_total{act="${act}",outcome="${outcome}"}`;
const standing = (principal: string, status: string) =>
  `identity_sign_in_refused_for_standing_total{principal="${principal}",standing="${status}"}`;

/** What every series of a family grew by between two readings, by the label of the one that moved (a zero for the rest). */
const growthOf = (
  before: Scrape,
  after: Scrape,
  acts: readonly string[],
  series: (act: string) => string,
): Record<string, number> =>
  Object.fromEntries(acts.map((act) => [act, grown(before, after, series(act))]));

const only = (acts: readonly string[], moved: string): Record<string, number> =>
  Object.fromEntries(acts.map((act) => [act, act === moved ? 1 : 0]));

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

/** Refuses the audit event of the given code, as the database would refuse a write it cannot commit: the transaction of the act that writes it rolls back whole. */
async function refusingEvent<T>(
  routes: StaffRoutes,
  code: string,
  work: () => Promise<T>,
): Promise<T> {
  await routes.admin.query(`
    create or replace function test_refuse_event() returns trigger language plpgsql as $$
    begin
      if new.event_code = tg_argv[0] then raise exception 'the test refuses this event' using errcode = 'P0001'; end if;
      return new;
    end $$`);
  await routes.admin.query(
    `create trigger test_refuse_event before insert on audit_event for each row execute function test_refuse_event('${code}')`,
  );
  try {
    return await work();
  } finally {
    await routes.admin.query(`drop trigger test_refuse_event on audit_event`);
    await routes.admin.query(`drop function test_refuse_event()`);
  }
}

// ---- on the application with its officers ---------------------------------------------------------------------------------

describe('identity administration on the readings of the API', () => {
  const registry = new BoundedMetrics({ policy: 'throw', clock });
  const api = (minutes: number): Scrape => reading(registry, minutes);
  let routes: StaffRoutes;
  let hasher: Hasher;
  let seniorA: Actor;
  let seniorA2: Actor;
  let admin: Actor;
  let admin2: Actor;

  beforeAll(async () => {
    routes = await startStaffRoutes({ metrics: registry });
    hasher = hasherOf(routes);
  }, 180_000);

  // A session of its own for each test: the authenticated limiter counts the requests of one session in a minute, and these tests make many.
  beforeEach(async () => {
    seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    seniorA2 = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    admin = await routes.platformAdmin();
    admin2 = await routes.platformAdmin();
  });

  afterAll(async () => {
    await routes.stop();
  });

  // ---- the arrangements ---------------------------------------------------------------------------------------------------

  /** An Ops Staff member of the first hub who holds a live session the real issue protocol made. */
  const staffTarget = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  const riderOf = async (status = 'ACTIVE'): Promise<string> =>
    (await insertRider(routes.admin, riderRow({ hubId: HUB_A, status }))).id;
  const bodyOf = (which: 'availability' | 'suspend' | 'reactivate' | 'offboard'): unknown =>
    which === 'availability'
      ? { status: 'INACTIVE' }
      : which === 'suspend'
        ? suspension()
        : reasonOnly();

  const riderDecide = (
    actor: Actor,
    id: string,
    body: unknown,
    ifMatch: string | undefined,
  ): Promise<TestResponse> =>
    actor.client.post(`${RIDERS}/${id}/approve`, body, {
      origin: OPS,
      headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
    });

  /** A pending rider made by `maker`, through the operation, as a person would. */
  async function pendingBy(maker: Actor): Promise<string> {
    const made = await maker.client.post(
      RIDERS,
      {
        full_name: 'Kofi Boateng',
        phone: `+23326${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`,
        primary_hub_id: HUB_A,
      },
      { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
    );
    expect(outcomeOf(made)).toEqual([200, undefined]);
    return (made.json() as { rider: { id: string } }).rider.id;
  }

  /** The identifiers a test made, so that the exposition can be searched for any of them. */
  const seen: string[] = [];

  /**
   * Each act refused as stale: **the second officer's act, on the version the first one read, when the record has moved by then** (or the proposal has been decided). Each returns the refusal, and notes the identifiers it made.
   */
  const STALE: Record<IdentityDecisionAct, () => Promise<TestResponse>> = {
    RIDER_DECISION: async () => {
      const id = await riderOf('PENDING_APPROVAL');
      seen.push(id);
      const read = await riderEtag(seniorA, id);
      expect(outcomeOf(await riderDecide(seniorA, id, { approved: true }, read))).toEqual([
        200,
        undefined,
      ]);
      return riderDecide(seniorA2, id, { approved: true }, read);
    },
    RIDER_AVAILABILITY: async () => {
      const id = await riderOf();
      seen.push(id);
      const read = await riderEtag(seniorA, id);
      expect(
        (await riderAct(seniorA, id, 'availability', { status: 'INACTIVE' }, read)).status,
      ).toBe(200);
      return riderAct(seniorA2, id, 'availability', { status: 'TEMPORARILY_UNAVAILABLE' }, read);
    },
    RIDER_SUSPENSION: async () => {
      const id = await riderOf();
      seen.push(id);
      const read = await riderEtag(seniorA, id);
      expect((await riderAct(seniorA, id, 'suspend', suspension(), read)).status).toBe(200);
      return riderAct(seniorA2, id, 'suspend', suspension(), read);
    },
    RIDER_REACTIVATION: async () => {
      const id = await riderOf('SUSPENDED');
      seen.push(id);
      const read = await riderEtag(seniorA, id);
      expect((await riderAct(seniorA, id, 'reactivate', reasonOnly(), read)).status).toBe(200);
      return riderAct(seniorA2, id, 'reactivate', reasonOnly(), read);
    },
    RIDER_OFFBOARDING: async () => {
      const id = await riderOf();
      seen.push(id);
      const read = await riderEtag(seniorA, id);
      expect((await riderAct(seniorA, id, 'offboard', reasonOnly(), read)).status).toBe(200);
      return riderAct(seniorA2, id, 'offboard', reasonOnly(), read);
    },
    STAFF_SUSPENSION: async () => {
      const target = await staffTarget();
      seen.push(target.identity.id, target.identity.workEmail);
      const read = await versionOf(admin, target.identity.id);
      expect(
        (await staffAct(admin, target.identity.id, 'suspend', suspension(), read)).status,
      ).toBe(200);
      return staffAct(admin2, target.identity.id, 'suspend', suspension(), read);
    },
    STAFF_REACTIVATION: async () => {
      const row = await insertStaff(
        routes.admin,
        staffRow({ primaryHubId: HUB_A, status: 'SUSPENDED' }),
      );
      seen.push(row.id, row.workEmail);
      const read = await versionOf(admin, row.id);
      expect((await staffAct(admin, row.id, 'reactivate', reasonOnly(), read)).status).toBe(200);
      return staffAct(admin2, row.id, 'reactivate', reasonOnly(), read);
    },
    STAFF_OFFBOARDING: async () => {
      const target = await staffTarget();
      seen.push(target.identity.id);
      const read = await versionOf(admin, target.identity.id);
      expect(
        (await staffAct(admin, target.identity.id, 'offboard', reasonOnly(), read)).status,
      ).toBe(200);
      return staffAct(admin2, target.identity.id, 'offboard', reasonOnly(), read);
    },
    BUNDLE_PROPOSAL: async () => {
      // The person's version moved after the proposer read it (any write to the record: here a rename past the application).
      const target = await staffTarget();
      seen.push(target.identity.id);
      const read = await versionOf(seniorA, target.identity.id);
      await routes.admin.query(
        `update staff_identity set full_name = 'Renamed Person' where id = $1`,
        [target.identity.id],
      );
      return propose(
        seniorA,
        target.identity.id,
        { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' },
        read,
      );
    },
    BUNDLE_DECISION: async () => {
      // The proposal the checker meant to approve was rejected by another officer first: it is no longer the person's open one.
      const target = await staffTarget();
      seen.push(target.identity.id);
      const change = await proposed(seniorA, target.identity.id, BUNDLE_IDS.finance);
      expect((await decideNow(seniorA2, target.identity.id, change.id, false)).status).toBe(200);
      return decideNow(admin, target.identity.id, change.id, true);
    },
  };

  // ---- a decision refused as stale ----------------------------------------------------------------------------------------

  describe('decisions refused as stale (the first rule of the Identity administration row)', () => {
    // Break caught: a stale decision on an act that nothing counts, counted under another act, or counted twice; a count made on the wrong counter; and a refusal that is not the one the contract gives (`STATE_CONFLICT`, with no rule).
    it.each(IDENTITY_DECISION_ACTS)(
      'counts the act %s once under its own name and no other, and is no failure to end access',
      async (act) => {
        const before = api(0);

        const refused = await STALE[act]();

        expect([outcomeOf(refused), ruleOf(refused)]).toEqual([[409, 'STATE_CONFLICT'], undefined]);
        const after = api(2);
        expect(growthOf(before, after, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
          only(IDENTITY_DECISION_ACTS, act),
        );
        expect(growthOf(before, after, IDENTITY_ACCESS_REMOVAL_ACTS, removals)).toEqual(
          Object.fromEntries(IDENTITY_ACCESS_REMOVAL_ACTS.map((each) => [each, 0])),
        );
      },
      120_000,
    );

    // Break caught: an alert at four, or none at five; one that pages for two officers who acted at once; the counts of the ten acts not added together; and an identifier, a name or an address in what the endpoint serves.
    it('fires at the fifth refusal and not before, counted across the ten acts, and the counters carry no identifier', async () => {
      const readings: Scrape[] = [api(0)];
      expect(ids(readings)).toEqual([]);

      for (const [index, act] of IDENTITY_DECISION_ACTS.entries()) {
        expect(outcomeOf(await STALE[act]()), act).toEqual([409, 'STATE_CONFLICT']);
        readings.push(api((index + 1) * 2));
        // Four are an old screen or two officers who acted at once; the fifth is a rate of them.
        expect(ids(readings).includes('identity_decisions_conflicting'), `after ${act}`).toBe(
          index + 1 >= 5,
        );
      }
      expect(ids(readings)).toEqual(['identity_decisions_conflicting']);
      expect(severities(readings)).toEqual(['SEV-3']);
      // The finding ends with its window: a later reading with no more refusals is quiet.
      expect(ids([...readings, api(60)])).toEqual([]);

      const served = renderExposition(registry.snapshot(), []);
      for (const identifier of [
        admin.identity.id,
        seniorA.identity.id,
        admin.identity.workEmail,
        admin.identity.fullName,
        ...seen,
      ]) {
        expect(identifier).not.toBe('');
        expect(served, identifier).not.toContain(identifier);
      }
    }, 240_000);

    // Break caught: a refusal by a rule of the act (an act on oneself, the maker-checker rule, the authority the target needs, a change on one's own account) counted as a screen that shows an old record.
    it('counts no refusal made by a rule of the act', async () => {
      const before = api(0);
      const adminVersion = await versionOf(admin, admin.identity.id);
      const hubAdmin = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
      const pending = await pendingBy(seniorA);
      const change = await proposed(seniorA, (await staffTarget()).identity.id, BUNDLE_IDS.finance);

      const refusals: [string, TestResponse, [number, string], string | undefined][] = [
        [
          'a Platform Admin suspending themself',
          await staffAct(admin, admin.identity.id, 'suspend', suspension(), adminVersion),
          [409, 'STATE_CONFLICT'],
          'act_on_oneself',
        ],
        [
          // A Platform Admin placed at the Senior Ops' hub, so that the person is seen and the authority is what is refused.
          'a Senior Ops suspending a Platform Admin',
          await staffAct(
            seniorA,
            hubAdmin.identity.id,
            'suspend',
            suspension(),
            await versionOf(admin, hubAdmin.identity.id),
          ),
          [403, 'INSUFFICIENT_AUTHORITY'],
          undefined,
        ],
        [
          'a maker approving the rider they made',
          await riderDecide(
            seniorA,
            pending,
            { approved: true },
            await riderEtag(seniorA, pending),
          ),
          [422, 'SELF_APPROVAL_FORBIDDEN'],
          undefined,
        ],
        [
          'a Platform Admin proposing a change on their own account',
          await propose(
            admin,
            admin.identity.id,
            { to_role_bundle_id: BUNDLE_IDS.seniorOps, reason_code: 'ROLE_CHANGE' },
            adminVersion,
          ),
          [409, 'STATE_CONFLICT'],
          'act_on_oneself',
        ],
        [
          'a proposer deciding the change they proposed',
          await decide(
            seniorA,
            change.staff_identity_id,
            { bundle_change_id: change.id, approved: true },
            await versionOf(seniorA, change.staff_identity_id),
          ),
          [422, 'SELF_APPROVAL_FORBIDDEN'],
          undefined,
        ],
      ];
      for (const [name, response, outcome, rule] of refusals) {
        expect([name, outcomeOf(response), ruleOf(response)]).toEqual([name, outcome, rule]);
      }

      const after = api(2);
      expect(growthOf(before, after, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
        Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [act, 0])),
      );
      expect(ids([before, after])).toEqual([]);
    }, 120_000);

    // Break caught: a stale refusal whose cause is the state and not the version (a person no longer active, a record already as the act would leave it, a proposal already open, a version of a decision that moved) escaping the count, and a
    // malformed version, which the contract answers as a stale one.
    it('counts a state the act no longer finds (a person no longer active, a record already as the act leaves it, a proposal already open), a version that moved and a version that is not a version', async () => {
      const before = api(0);

      // The same act asked of a record that is already as the act would leave it, **on the version read now**: the state and not the version is what is stale.
      const active = await riderOf();
      expect(
        outcomeOf(
          await riderAct(
            seniorA,
            active,
            'reactivate',
            reasonOnly(),
            await riderEtag(seniorA, active),
          ),
        ),
      ).toEqual([409, 'STATE_CONFLICT']);
      const gone = await riderOf('OFFBOARDED');
      expect(
        outcomeOf(
          await riderAct(seniorA, gone, 'offboard', reasonOnly(), await riderEtag(seniorA, gone)),
        ),
      ).toEqual([409, 'STATE_CONFLICT']);
      const working = await staffTarget();
      expect(
        outcomeOf(await staffActNow(admin, working.identity.id, 'reactivate', reasonOnly())),
      ).toEqual([409, 'STATE_CONFLICT']);
      const left = await insertStaff(
        routes.admin,
        staffRow({ primaryHubId: HUB_A, status: 'OFFBOARDED' }),
      );
      expect(outcomeOf(await staffActNow(admin, left.id, 'offboard', reasonOnly()))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);

      // A decision on a bundle change: the person's version moved after the checker read it, and the person was suspended after the proposal was made.
      const reviewed = await staffTarget();
      const change = await proposed(seniorA, reviewed.identity.id, BUNDLE_IDS.finance);
      const checked = await versionOf(seniorA2, reviewed.identity.id);
      await routes.admin.query(
        `update staff_identity set full_name = 'Renamed Person' where id = $1`,
        [reviewed.identity.id],
      );
      expect(
        outcomeOf(
          await decide(
            seniorA2,
            reviewed.identity.id,
            { bundle_change_id: change.id, approved: false },
            checked,
          ),
        ),
      ).toEqual([409, 'STATE_CONFLICT']);
      const suspended = await staffTarget();
      const open = await proposed(seniorA, suspended.identity.id, BUNDLE_IDS.finance);
      expect(
        (await staffActNow(admin, suspended.identity.id, 'suspend', suspension())).status,
      ).toBe(200);
      expect(outcomeOf(await decideNow(seniorA2, suspended.identity.id, open.id, true))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);

      // A person suspended by another officer: the second suspension is refused on the version it read AND on the state, and is counted for the act.
      const target = await staffTarget();
      expect((await staffActNow(admin, target.identity.id, 'suspend', suspension())).status).toBe(
        200,
      );
      expect(
        outcomeOf(await staffActNow(admin2, target.identity.id, 'suspend', suspension())),
      ).toEqual([409, 'STATE_CONFLICT']);

      // Two officers propose for one person on the same version: the proposal does not move the person, so the second finds one open.
      const person = await staffTarget();
      const read = await versionOf(seniorA, person.identity.id);
      const body = { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' };
      expect((await propose(seniorA, person.identity.id, body, read)).status).toBe(200);
      expect(outcomeOf(await propose(seniorA2, person.identity.id, body, read))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);

      // A version that is not a version is stale in the contract's words.
      expect(
        outcomeOf(await riderAct(seniorA, await riderOf(), 'suspend', suspension(), '"stale"')),
      ).toEqual([409, 'STATE_CONFLICT']);

      const after = api(2);
      expect(growthOf(before, after, IDENTITY_DECISION_ACTS, conflicts)).toEqual({
        ...Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [act, 0])),
        STAFF_SUSPENSION: 1,
        BUNDLE_PROPOSAL: 1,
        RIDER_SUSPENSION: 1,
        RIDER_REACTIVATION: 1,
        RIDER_OFFBOARDING: 1,
        STAFF_REACTIVATION: 1,
        STAFF_OFFBOARDING: 1,
        BUNDLE_DECISION: 2,
      });
    }, 120_000);
  });

  // ---- an act that ends access and failed ---------------------------------------------------------------------------------

  describe('an act that ends access and failed, on the readings of the API (the third rule, SEV-2)', () => {
    /** The audit event each act writes last, which the database is made to refuse: the act then fails after it has done everything else, so that all of it must roll back. */
    const REFUSED_EVENT: Record<IdentityAccessRemovalAct, string> = {
      RIDER_AVAILABILITY: 'staff.rider.availability_set',
      RIDER_SUSPENSION: 'staff.rider.suspended',
      RIDER_OFFBOARDING: 'staff.rider.offboarded',
      STAFF_SUSPENSION: 'staff.identity.suspended',
      STAFF_OFFBOARDING: 'staff.identity.offboarded',
      BUNDLE_DECISION: 'permission.bundle.assigned',
    };

    interface Arranged {
      /** The act as the officer sends it now, on the version they read now. */
      readonly run: () => Promise<TestResponse>;
      /** What the person still holds after a failed act: the status they were to lose, and every session. */
      readonly keeps: () => Promise<void>;
      /** What the act did when it committed. */
      readonly ended: () => Promise<void>;
    }

    const arrange: Record<IdentityAccessRemovalAct, () => Promise<Arranged>> = {
      RIDER_AVAILABILITY: () => riderArrangement('availability', 'INACTIVE'),
      RIDER_SUSPENSION: () => riderArrangement('suspend', 'SUSPENDED'),
      RIDER_OFFBOARDING: () => riderArrangement('offboard', 'OFFBOARDED'),
      STAFF_SUSPENSION: () => staffArrangement('suspend', 'SUSPENDED'),
      STAFF_OFFBOARDING: () => staffArrangement('offboard', 'OFFBOARDED'),
      BUNDLE_DECISION: async () => {
        const target = await staffTarget();
        const id = target.identity.id;
        const change = await proposed(seniorA, id, BUNDLE_IDS.finance);
        return {
          run: async () =>
            decide(
              seniorA2,
              id,
              { bundle_change_id: change.id, approved: true },
              await versionOf(seniorA2, id),
            ),
          keeps: async () => {
            expect(await bundleOf(routes, id)).toBe(BUNDLE_IDS.opsStaff);
            expect((await storedChanges(routes, id))[0]).toMatchObject({
              id: change.id,
              state: 'PROPOSED',
              approved_by: null,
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

    async function riderArrangement(
      which: 'availability' | 'suspend' | 'offboard',
      status: string,
    ): Promise<Arranged> {
      const rider = await signedInRider(routes, hasher);
      const id = rider.subject.rider.id;
      return {
        run: async () => riderAct(seniorA, id, which, bodyOf(which), await riderEtag(seniorA, id)),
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

    async function staffArrangement(
      which: 'suspend' | 'offboard',
      status: string,
    ): Promise<Arranged> {
      const target = await staffTarget();
      const id = target.identity.id;
      return {
        run: async () => staffAct(admin, id, which, bodyOf(which), await versionOf(admin, id)),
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

    // Break caught: an act that fails and is counted nowhere (or twice, or under another act), a person who loses the access in spite of the failure, an alert that does not fire or fires as a warning, a failure counted as a decision refused as stale, and a refusal
    // by a rule of the same act (a stale version) counted as a failure.
    it.each(IDENTITY_ACCESS_REMOVAL_ACTS)(
      'counts the failure of %s once, leaves the person their access, fires as SEV-2, and counts nothing for the refusal of the repeat',
      async (act) => {
        const arranged = await arrange[act]();
        const start = api(0);
        const readings: Scrape[] = [start];

        const failed = await refusingEvent(routes, REFUSED_EVENT[act], () => arranged.run());

        // The officer is told the platform failed, the act rolled back whole, and the person keeps what the act was to take.
        expect(failed.status).toBeGreaterThanOrEqual(500);
        const failure = api(2);
        readings.push(failure);
        expect(growthOf(start, failure, IDENTITY_ACCESS_REMOVAL_ACTS, removals)).toEqual(
          only(IDENTITY_ACCESS_REMOVAL_ACTS, act),
        );
        // It is not a decision refused as stale.
        expect(growthOf(start, failure, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
          Object.fromEntries(IDENTITY_DECISION_ACTS.map((each) => [each, 0])),
        );
        await arranged.keeps();
        expect(ids(readings)).toEqual(['identity_access_removal_failed']);
        expect(severities(readings)).toEqual(['SEV-2']);

        // The runbook's step: the act is made again, and commits whole.
        expect((await arranged.run()).status).toBe(200);
        await arranged.ended();
        readings.push(api(4));
        expect(grown(readings[1], readings[2], removals(act))).toBe(0);

        // The act again is refused by the state it now finds (a stale decision): a refusal of the act is no failure of it.
        expect(outcomeOf(await arranged.run())).toEqual([409, 'STATE_CONFLICT']);
        readings.push(api(6));
        expect(grown(readings[2], readings[3], removals(act))).toBe(0);
        expect(grown(readings[2], readings[3], conflicts(act))).toBe(1);

        // The finding is over with its window, and nothing is left firing.
        expect(ids([...readings, api(60)])).toEqual([]);
      },
      180_000,
    );

    // The commit whose outcome is not known is rehearsed in `alone/access-removal-outcome-unknown.db.test.ts`: ending the connection of a transaction is something a test that runs beside others may not do to the server.

    // Break caught: an act that does not end access (a rider made ACTIVE again, a reactivation, a bundle change rejected) counted as one that was to end it, which would page for a failure that left nobody with access they should have lost.
    it('counts no failure of an act that ends no access in the call', async () => {
      const before = api(0);

      const back = await riderOf('INACTIVE');
      const lifted = await riderOf('SUSPENDED');
      const staffLifted = await insertStaff(
        routes.admin,
        staffRow({ primaryHubId: HUB_A, status: 'SUSPENDED' }),
      );
      const target = await staffTarget();
      const change = await proposed(seniorA, target.identity.id, BUNDLE_IDS.finance);

      const outcomes = [
        await refusingEvent(routes, 'staff.rider.availability_set', async () =>
          riderAct(
            seniorA,
            back,
            'availability',
            { status: 'ACTIVE' },
            await riderEtag(seniorA, back),
          ),
        ),
        await refusingEvent(routes, 'staff.rider.reactivated', async () =>
          riderAct(seniorA, lifted, 'reactivate', reasonOnly(), await riderEtag(seniorA, lifted)),
        ),
        await refusingEvent(routes, 'staff.identity.reactivated', async () =>
          staffAct(
            admin,
            staffLifted.id,
            'reactivate',
            reasonOnly(),
            await versionOf(admin, staffLifted.id),
          ),
        ),
        await refusingEvent(routes, 'permission.bundle.change_refused', async () =>
          decide(
            seniorA2,
            target.identity.id,
            { bundle_change_id: change.id, approved: false },
            await versionOf(seniorA2, target.identity.id),
          ),
        ),
      ];

      for (const response of outcomes) expect(response.status).toBeGreaterThanOrEqual(500);
      const after = api(2);
      expect(growthOf(before, after, IDENTITY_ACCESS_REMOVAL_ACTS, removals)).toEqual(
        Object.fromEntries(IDENTITY_ACCESS_REMOVAL_ACTS.map((act) => [act, 0])),
      );
      expect(ids([before, after])).toEqual([]);
      // Nothing moved: each stays as it was.
      expect((await storedRider(routes, back))?.status).toBe('INACTIVE');
      expect((await storedRider(routes, lifted))?.status).toBe('SUSPENDED');
      expect((await storedStaff(routes, staffLifted.id))?.status).toBe('SUSPENDED');
      expect((await storedChanges(routes, target.identity.id))[0]?.state).toBe('PROPOSED');
    }, 120_000);
  });

  // ---- a sign-in refused for the person's standing ------------------------------------------------------------------------

  describe('a sign-in refused for the person’s standing, on the readings of the API (the counter with no alert)', () => {
    const PASSWORD = 'a long staff password';
    const SIGN_IN = `${API}/auth/staff/sign-in`;
    let hashed: string;

    beforeAll(async () => {
      const checked = normaliseNewCredential(PASSWORD);
      if (!checked.ok) throw new Error('the arranged password is not one a staff member could set');
      hashed = await hasher.hash('STAFF_PASSWORD', checked.credential);
    });

    const staffRowOf = (overrides: Partial<StaffRow> = {}): Promise<StaffRow> =>
      insertStaff(
        routes.admin,
        staffRow({ primaryHubId: HUB_A, credentialHash: hashed, ...overrides }),
      );
    const staffSignIn = (email: string, password = PASSWORD): Promise<TestResponse> =>
      routes.kit.client.fork().post(SIGN_IN, { email, password }, { origin: OPS });
    /** The answer as a caller sees it: nothing in it may say which refusal it was. */
    const answerOf = (response: TestResponse) => ({
      status: response.status,
      code: codeOf(response),
      message: (response.json() as { message?: string }).message,
      keys: Object.keys(response.json() as object).toSorted(),
      cookies: response.setCookies.length,
    });

    // Break caught: a standing counted under another, a principal under the other, or not counted; an answer that tells a standing from a wrong credential (a status, a code, a message, a cookie); a count made for a person who is ACTIVE (a wrong
    // password, no credential yet, an unknown address); and an alert on a counter that is the rule working.
    it('counts a staff member by the standing that refused them, answers as a wrong credential is answered, and counts no person who is active', async () => {
      const before = api(0);
      const wrong = await staffRowOf();
      const reference = answerOf(await staffSignIn(wrong.workEmail, 'not the right password'));
      expect(reference).toMatchObject({ status: 422, code: 'INVALID_CREDENTIALS', cookies: 0 });
      expect(reference.keys).toEqual(['code', 'message', 'request_id']);
      // The same answer for an address nobody holds.
      expect(answerOf(await staffSignIn('nobody@example.test'))).toEqual(reference);

      const readings: Scrape[] = [before];
      for (const [status, overrides] of [
        ['PENDING_APPROVAL', { approvedBy: null }],
        ['REJECTED', {}],
        ['SUSPENDED', {}],
        ['OFFBOARDED', {}],
      ] as const) {
        const person = await staffRowOf({ status, ...overrides });
        const refused = await staffSignIn(person.workEmail);
        expect(answerOf(refused), status).toEqual(reference);
        // The password is not looked at: a wrong one counts the same standing.
        expect(
          answerOf(await staffSignIn(person.workEmail, 'not the right password')),
          status,
        ).toEqual(reference);
        readings.push(api(readings.length * 2));
        // A rejected profile is no candidate of the sign-in at all (its lookup leaves it out, as it leaves the address free for another profile): it is answered as an address nobody holds, and no standing is counted.
        const expected = status === 'REJECTED' ? 0 : 2;
        expect(grown(readings.at(-2), readings.at(-1), standing('STAFF', status)), status).toBe(
          expected,
        );
      }

      // Persons who are ACTIVE, and are refused or admitted for a reason that is not a standing: nothing is counted for them.
      const countedBefore = api(20);
      const noCredential = await staffRowOf({
        credentialHash: null,
        credentialEstablishedAt: null,
      });
      expect(answerOf(await staffSignIn(noCredential.workEmail))).toEqual(reference);
      expect(answerOf(await staffSignIn(wrong.workEmail, 'still not the right one'))).toEqual(
        reference,
      );
      expect((await staffSignIn((await staffRowOf()).workEmail)).status).toBe(200);
      const countedAfter = api(22);
      for (const status of ['PENDING_APPROVAL', 'REJECTED', 'SUSPENDED', 'OFFBOARDED']) {
        expect(grown(countedBefore, countedAfter, standing('STAFF', status)), status).toBe(0);
      }
      // However many, no alert: the refusal is the rule working and the volume is a person's.
      expect(ids([...readings, countedAfter])).toEqual([]);
    }, 180_000);

    // Break caught: a rider's standing counted where the signature was not valid (a handset that is not the rider's), a standing under another, an answer that tells a standing from a wrong PIN, a count for a rider who is ACTIVE, and an alert.
    it('counts a rider by the standing that refused them after a valid signature, answers as a wrong PIN is answered, and counts nobody else', async () => {
      const readings: Scrape[] = [api(0)];
      const reference = await enrolledRider(routes, hasher);
      const wrongPin = answerOf(
        (await attempt(routes, { ...subjectOf(reference), pin: '000000' })).response,
      );
      expect(wrongPin).toMatchObject({ status: 422, code: 'INVALID_CREDENTIALS' });

      // A rider who holds a handset and a standing that forbids the sign-in: the three the product leaves a handset to, and the one a rider offboarded before the handset was revoked with them still holds.
      for (const status of ['INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED', 'OFFBOARDED']) {
        const subject = await enrolledRider(routes, hasher, { status });
        const refused = (await attempt(routes, subjectOf(subject))).response;
        expect(answerOf(refused), status).toEqual(wrongPin);
        // The PIN is not looked at: a wrong one counts the same standing.
        expect(
          answerOf((await attempt(routes, { ...subjectOf(subject), pin: '000000' })).response),
          status,
        ).toEqual(wrongPin);
        readings.push(api(readings.length * 2));
        expect(grown(readings.at(-2), readings.at(-1), standing('RIDER', status)), status).toBe(2);
      }

      // Not a standing, or not reached: a bad signature of a suspended rider (the handset is not the rider's), an unknown number, a wrong PIN of a rider who is active, a rider with no PIN to prove.
      const countedBefore = api(30);
      const suspended = await enrolledRider(routes, hasher, { status: 'SUSPENDED' });
      await attempt(routes, { ...subjectOf(suspended), key: deviceKey().privateKey });
      await attempt(routes, { phone: '+233200000000', pin: '739204', key: deviceKey().privateKey });
      await attempt(routes, { ...subjectOf(reference), pin: '000000' });
      const noPin = await enrolledRider(routes, hasher, { device: null });
      await attempt(routes, { phone: noPin.rider.phone, pin: noPin.pin });
      const countedAfter = api(32);
      for (const status of ['INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED', 'OFFBOARDED']) {
        expect(grown(countedBefore, countedAfter, standing('RIDER', status)), status).toBe(0);
      }
      expect(ids([...readings, countedAfter])).toEqual([]);
    }, 180_000);

    // Break caught: the standing of a rider the product's own offboarding left with no handset counted as though the handset had signed (it has none to sign), or a standing counted for a rider whose handset never proved itself.
    it('counts nothing for a rider the product offboarded, whose handset ended with them', async () => {
      const rider = await signedInRider(routes, hasher);
      expect(
        (
          await riderAct(
            seniorA,
            rider.subject.rider.id,
            'offboard',
            reasonOnly(),
            await riderEtag(seniorA, rider.subject.rider.id),
          )
        ).status,
      ).toBe(200);
      const before = api(0);

      await attempt(routes, subjectOf(rider.subject));

      const after = api(2);
      for (const status of ['INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED', 'OFFBOARDED']) {
        expect(grown(before, after, standing('RIDER', status)), status).toBe(0);
      }
    }, 120_000);
  });
});

// ---- a bootstrap administrator's retirement refused for want of successors ---------------------------------------------------

describe('a bootstrap administrator’s retirement refused for want of successors, on the readings of the API (the second rule)', () => {
  const registry = new BoundedMetrics({ policy: 'throw', clock });
  const api = (minutes: number): Scrape => reading(registry, minutes);
  let routes: StaffRoutes;
  let boot1: Actor;
  let boot2: Actor;
  const RULES = [
    'bootstrap_successor_not_approved',
    'bootstrap_successor_no_credential',
    'bootstrap_successor_no_active_factor',
    'bootstrap_successor_not_ready',
    'bootstrap_successor_no_sign_in',
    'OTHER',
  ] as const;

  // The kit holds no other Platform Admin than the two bootstrap identities while a case runs: the candidates a case arranges leave the Platform Admin's bundle when it ends, so that every case is judged on its own.
  beforeAll(async () => {
    routes = await startStaffRoutes({ metrics: registry });
    boot1 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
    boot2 = await routes.actor(BUNDLE_IDS.platformAdmin, null, { origin: 'BOOTSTRAP' });
    // The one who retires the other signs in with an authenticator: another administrator who can sign in (the last-administrator rule, 7 December 2026), so the refusals are the succession's.
    const factor = await insertFactor(routes.admin, factorRow(boot2.identity.id));
    await activateFactor(routes.admin, factor.id);
  }, 180_000);

  afterAll(async () => {
    await routes.stop();
  });

  const made: string[] = [];
  afterEach(async () => {
    const arranged = made.splice(0);
    if (arranged.length === 0) return;
    await routes.admin.query(
      `update staff_identity set role_bundle_id = $2 where id = any($1::uuid[])`,
      [arranged, BUNDLE_IDS.opsStaff],
    );
  });

  /** A Platform Admin arranged to meet each of the five conditions but the ones the case leaves out (the condition of each count is the one before it too). */
  async function candidate(
    options: { credential?: boolean; factor?: boolean; status?: string; signedIn?: boolean } = {},
  ): Promise<string> {
    const credential = options.credential ?? true;
    const row = await insertStaff(
      routes.admin,
      staffRow({
        status: options.status ?? 'ACTIVE',
        primaryHubId: null,
        roleBundleId: BUNDLE_IDS.platformAdmin,
        ...(credential ? {} : { credentialHash: null, credentialEstablishedAt: null }),
      }),
    );
    made.push(row.id);
    if (options.factor ?? true) {
      const factor = await insertFactor(routes.admin, factorRow(row.id));
      await activateFactor(routes.admin, factor.id);
    }
    // A completed password-and-code sign-in on the credential and the authenticator held now: a consumed challenge issued after the factor.
    if ((options.signedIn ?? true) && credential) await consumedChallenge(routes.admin, row.id);
    return row.id;
  }

  const retire = (actor: Actor, target: Actor): Promise<TestResponse> =>
    staffActNow(
      actor,
      target.identity.id,
      'offboard',
      reasonOnly('Retired against its successors'),
    );

  /** What a refused retirement must leave exactly as it was. */
  async function expectUntouched(target: Actor, sessions: readonly string[]): Promise<void> {
    expect((await storedStaff(routes, target.identity.id))?.status).toBe('ACTIVE');
    expect(await liveStaffSessions(routes, target.identity.id)).toEqual(sessions);
    expect(
      await staffEvents(
        routes,
        target.identity.id,
        'auth.bootstrap.succeeded',
        'staff.identity.offboarded',
      ),
    ).toEqual([]);
  }

  const REFUSALS: readonly (readonly [string, () => Promise<unknown>, string])[] = [
    ['no candidate at all', () => Promise.resolve(), 'bootstrap_successor_not_approved'],
    [
      'a candidate with no established credential',
      async () => {
        await candidate();
        await candidate({ credential: false });
      },
      'bootstrap_successor_no_credential',
    ],
    [
      'a candidate with no active second factor',
      async () => {
        await candidate();
        await candidate({ factor: false });
      },
      'bootstrap_successor_no_active_factor',
    ],
    [
      'a candidate that is not authentication-ready (suspended)',
      async () => {
        await candidate();
        await candidate({ status: 'SUSPENDED' });
      },
      'bootstrap_successor_not_ready',
    ],
    [
      'a candidate that never signed in through the second factor',
      async () => {
        await candidate();
        await candidate({ signedIn: false });
      },
      'bootstrap_successor_no_sign_in',
    ],
  ];

  // Break caught: a refusal counted under another rule or not at all, counted twice, counted as a decision refused as stale (it carries a rule), an alert that does not fire or fires at another severity; and a retirement that writes before it refuses.
  it.each(REFUSALS)(
    'counts a retirement refused with %s under its own rule and no other, fires as SEV-3, and writes nothing',
    async (_name, arrange, rule) => {
      await arrange();
      const sessions = await liveStaffSessions(routes, boot1.identity.id);
      const start = api(0);
      const readings: Scrape[] = [start];

      const refused = await retire(boot2, boot1);

      expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
        409,
        'STATE_CONFLICT',
        rule,
      ]);
      const refusal = api(2);
      readings.push(refusal);
      expect(growthOf(start, refusal, RULES, successors)).toEqual(only(RULES, rule));
      expect(growthOf(start, refusal, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
        Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [act, 0])),
      );
      expect(ids(readings)).toEqual(['staff_offboarding_refused_for_successors']);
      expect(severities(readings)).toEqual(['SEV-3']);
      await expectUntouched(boot1, sessions);
      // The finding ends with its window.
      expect(ids([...readings, api(60)])).toEqual([]);
    },
    120_000,
  );

  // Break caught: a refusal by another rule of the same act (an act on oneself) counted as a missing successor, and a retirement that succeeds counted as a refusal.
  it('counts no retirement refused by another rule, and none that succeeds, and the alert ends with its window', async () => {
    const before = api(0);

    // An act on oneself is judged before the succession and is no missing successor.
    const oneself = await retire(boot1, boot1);
    expect([oneself.status, ruleOf(oneself)]).toEqual([409, 'act_on_oneself']);
    expect(growthOf(before, api(2), RULES, successors)).toEqual(
      Object.fromEntries(RULES.map((rule) => [rule, 0])),
    );

    // With two proven successors the retirement succeeds, and counts nothing.
    await candidate();
    await candidate();
    const retired = await retire(boot2, boot1);
    expect(outcomeOf(retired)).toEqual([200, undefined]);
    const after = api(4);
    expect(growthOf(before, after, RULES, successors)).toEqual(
      Object.fromEntries(RULES.map((rule) => [rule, 0])),
    );
    expect(growthOf(before, after, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
      Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [act, 0])),
    );
    expect(ids([before, after])).toEqual([]);
  }, 120_000);

  // This file's last test of the kit, because it moves every Platform Admin of the database but one out of `ACTIVE`, past the application.
  it('counts no refusal of the last active Platform Admin (a rule of the act), as a stale decision or a missing successor', async () => {
    const stale = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const target = await routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const version = await versionOf(stale, target.identity.id);
    await routes.admin.query(
      `update staff_identity set status = 'SUSPENDED'
        where status = 'ACTIVE' and id <> $1
          and exists (select 1 from role_bundle_grant g where g.bundle_id = staff_identity.role_bundle_id and g.permission_key = 'staff.mfa.reset' and g.tier = 'P')`,
      [target.identity.id],
    );
    const before = api(0);

    const refused = await staffAct(stale, target.identity.id, 'suspend', suspension(), version);

    expect([refused.status, codeOf(refused), ruleOf(refused)]).toEqual([
      409,
      'STATE_CONFLICT',
      'last_platform_admin',
    ]);
    const after = api(2);
    expect(growthOf(before, after, IDENTITY_DECISION_ACTS, conflicts)).toEqual(
      Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [act, 0])),
    );
    expect(growthOf(before, after, RULES, successors)).toEqual(
      Object.fromEntries(RULES.map((rule) => [rule, 0])),
    );
    expect((await storedStaff(routes, target.identity.id))?.status).toBe('ACTIVE');
    expect(ids([before, after])).toEqual([]);
  }, 120_000);
});
