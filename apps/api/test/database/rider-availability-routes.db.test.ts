import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { insertRider, riderRow } from './support/riders.js';
import { SESSION_URL } from './support/rider-sign-in.js';
import {
  act,
  actNow,
  detailOf,
  etagOf,
  eventsOf,
  everythingAbout,
  hasherOf,
  liveSessionsOf,
  sessionsOf,
  signInAgain,
  signedIn,
  storedOf,
} from './support/rider-standing.js';
import {
  HUB_A,
  HUB_B,
  codeOf,
  outcomeOf,
  startStaffRoutes,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * `setRiderAvailability` (SLICE-009 Milestone B, S9.15: `AC-RIDER-14` for the two unavailable statuses, `-15`, `-16`, `-17`) against the real application and a real PostgreSQL, with a rider who has **really signed in** (the API handset test
 * kit: see `support/rider-standing.ts`). The claims: availability moves among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE` and nowhere else, by Ops Staff and Senior Ops at their hub and a Platform Admin at every hub, on the version read; **a
 * move out of `ACTIVE` ends the rider's live session in the same transaction and a move back restores none** (D-09-05); the handset and the PIN are kept; the rider cannot sign in while unavailable; and nothing is written for a refusal.
 */
let routes: StaffRoutes;
let hasher: Hasher;
let ops: Actor;
let senior: Actor;
let opsB: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes();
  hasher = hasherOf(routes);
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

// The authenticated API allows a bounded number of calls a minute to a session, and each test here makes many: each has officers of its own.
beforeAll(async () => {
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  admin = await routes.platformAdmin();
});

describe('a move out of ACTIVE ends the rider’s session and a move back restores none (AC-RIDER-14, -15)', () => {
  // Break caught: a move that leaves the session standing (a rider made unavailable who goes on working), ends it with another reason, ends it in another transaction than the status, or touches the handset or the PIN.
  it('ends the live session as ADMIN_REVOKED in the same act, keeps the handset and the PIN, and writes one enhanced event', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    const before = await storedOf(routes, id);
    const response = await actNow(ops, id, 'availability', {
      status: 'TEMPORARILY_UNAVAILABLE',
      note: 'On leave this week',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const answered = detailOf(response);
    expect(answered.rider).toMatchObject({
      id,
      status: 'TEMPORARILY_UNAVAILABLE',
      has_active_device: true,
      pin_established: true,
    });
    expect(answered.standing).toEqual({ holds_run_in_progress: false, suspension_grounds: null });
    expect(response.header('etag')).toBe(await etagOf(ops, id));
    expect(await sessionsOf(routes, id)).toEqual([
      expect.objectContaining({ id: rider.sessionId, termination_reason: 'ADMIN_REVOKED' }),
    ]);
    // There is no interval in which the old credential works: the very next call is refused.
    const next = await rider.client.get(SESSION_URL);
    expect([next.status, codeOf(next)]).toEqual([401, 'SESSION_INVALID']);
    // The handset and the PIN are kept: availability is not a credential act.
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'TEMPORARILY_UNAVAILABLE',
      credential_generation: before?.credential_generation,
      pin_hash: before?.pin_hash,
    });
    expect(answered.devices).toEqual([expect.objectContaining({ status: 'ACTIVE' })]);

    const events = await eventsOf(routes, id, 'staff.rider.availability_set');
    expect(events).toEqual([
      expect.objectContaining({
        event_code: 'staff.rider.availability_set',
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: ops.identity.id,
        object_type: 'RiderIdentity',
        object_id: id,
        responsible_hub_id: HUB_A,
        previous_state: 'ACTIVE',
        resulting_state: 'TEMPORARILY_UNAVAILABLE',
        note: 'On leave this week',
        before_after: { status: { before: 'ACTIVE', after: 'TEMPORARILY_UNAVAILABLE' } },
        related_ids: { ended_session_ids: [rider.sessionId] },
        detail: { holds_run_in_progress: false },
      }),
    ]);
    const terminated = await eventsOf(routes, id, 'auth.session.terminated');
    expect(terminated).toEqual([
      expect.objectContaining({
        object_id: rider.sessionId,
        reason_code: 'ADMIN_REVOKED',
        enhanced: false,
      }),
    ]);
  });

  // Break caught: a move back to ACTIVE that restores or issues a session (the rider signs in afresh), or that cannot be made because the rider is unavailable.
  it('restores no session when the rider is made active again: the rider signs in afresh, on the same handset', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    expect((await actNow(ops, id, 'availability', { status: 'INACTIVE' })).status).toBe(200);
    const back = await actNow(ops, id, 'availability', { status: 'ACTIVE' });

    expect(outcomeOf(back)).toEqual([200, undefined]);
    expect(detailOf(back).rider.status).toBe('ACTIVE');
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    const events = await eventsOf(routes, id, 'staff.rider.availability_set');
    expect(events.map((event) => [event.previous_state, event.resulting_state])).toEqual([
      ['ACTIVE', 'INACTIVE'],
      ['INACTIVE', 'ACTIVE'],
    ]);
    // The rider's next shift starts with a sign-in, on the handset it is bound to.
    const again = await signInAgain(routes, rider.subject);
    expect(again.response.status).toBe(200);
    const sessions = await sessionsOf(routes, id);
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((row) => row.terminated_at === null)).toHaveLength(1);
  });

  // Break caught: a session event written for a move that had none to end (a move between the two unavailable statuses).
  it('has no session to end between the two unavailable statuses, and writes no session event for it', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    expect((await actNow(ops, id, 'availability', { status: 'INACTIVE' })).status).toBe(200);
    const terminatedBefore = (await eventsOf(routes, id, 'auth.session.terminated')).length;

    const move = await actNow(ops, id, 'availability', { status: 'TEMPORARILY_UNAVAILABLE' });

    expect(outcomeOf(move)).toEqual([200, undefined]);
    expect((await eventsOf(routes, id, 'auth.session.terminated')).length).toBe(terminatedBefore);
    const events = await eventsOf(routes, id, 'staff.rider.availability_set');
    expect(events.at(-1)?.related_ids).toEqual({ ended_session_ids: [] });
  });

  // Break caught: an unavailable rider who can still sign in, or who is told why (the refusal is the answer to any wrong credential, and counts nothing).
  it.each(['INACTIVE', 'TEMPORARILY_UNAVAILABLE'] as const)(
    'cannot sign in while %s: the answer is that of a wrong credential, and nothing is counted',
    async (status) => {
      const rider = await signedIn(routes, hasher);
      const id = rider.subject.rider.id;
      await actNow(ops, id, 'availability', { status });
      const refused = await signInAgain(routes, rider.subject);
      const reference = await signInAgain(routes, {
        ...rider.subject,
        pin: '000000',
      });
      expect([refused.response.status, codeOf(refused.response)]).toEqual([
        422,
        'INVALID_CREDENTIALS',
      ]);
      expect([reference.response.status, codeOf(reference.response)]).toEqual([
        422,
        'INVALID_CREDENTIALS',
      ]);
      expect(await liveSessionsOf(routes, id)).toEqual([]);
      expect(
        (
          await routes.rows<{ failed_attempt_count: number }>(
            `select failed_attempt_count from rider_identity where id = $1`,
            [id],
          )
        )[0]?.failed_attempt_count,
      ).toBe(0);
    },
  );
});

describe('who may set availability, and where (AC-RIDER-15)', () => {
  // Break caught: Ops Staff, Senior Ops and a Platform Admin not all able to set it at their hub, or an officer of another hub able to.
  it('is accepted for Ops Staff and Senior Ops of the rider’s hub and a Platform Admin at any hub, and refused to an officer of another hub', async () => {
    for (const [actor, hub] of [
      [ops, HUB_A],
      [senior, HUB_A],
      [admin, HUB_A],
      [admin, HUB_B],
    ] as const) {
      const rider = (await insertRider(routes.admin, riderRow({ hubId: hub }))).id;
      expect(
        outcomeOf(await actNow(actor, rider, 'availability', { status: 'INACTIVE' })),
        `${actor.identity.fullName} at ${hub}`,
      ).toEqual([200, undefined]);
    }
    const other = (await insertRider(routes.admin, riderRow({ hubId: HUB_A }))).id;
    // The officer of the other hub reads nothing of the rider, so its version is the one a reader of the hub took.
    const etag = await etagOf(ops, other);
    const refused = await act(opsB, other, 'availability', { status: 'INACTIVE' }, etag);
    expect(outcomeOf(refused)).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await storedOf(routes, other))?.status).toBe('ACTIVE');
  });
});

describe('availability moves only among the three, and writes nothing for a refusal (AC-RIDER-16)', () => {
  // Break caught: a status outside the three accepted (a settable SUSPENDED would be a suspension with no grounds and no reason), or judged after the record is read.
  it.each(['SUSPENDED', 'OFFBOARDED', 'PENDING_APPROVAL', 'REJECTED', 'ASLEEP', ''])(
    'refuses the status %j with VALIDATION_FAILED, before the record is read',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow())).id;
      // A stale version, to show the body is judged first: a version check would have answered STATE_CONFLICT.
      const refused = await act(ops, rider, 'availability', { status }, '"stale"');
      expect(outcomeOf(refused)).toEqual([400, 'VALIDATION_FAILED']);
      expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
    },
  );

  // Break caught: a rider in a status that is not one of the three given an availability (a suspended rider made available lifts a suspension no one lifted; a pending or rejected one is made able to work).
  it.each(['PENDING_APPROVAL', 'REJECTED', 'SUSPENDED', 'OFFBOARDED'])(
    'refuses a rider that is %s with STATE_CONFLICT, writes nothing and touches no session',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      const sessionsBefore = await sessionsOf(routes, rider);
      const refused = await actNow(ops, rider, 'availability', { status: 'ACTIVE' });
      expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
      expect((await storedOf(routes, rider))?.status).toBe(status);
      expect(await sessionsOf(routes, rider)).toEqual(sessionsBefore);
      expect(await eventsOf(routes, rider, 'staff.rider.availability_set')).toEqual([]);
    },
  );

  // Break caught: a move to the status the rider already holds recorded as an act (it changes nothing and would end a session for no reason).
  it('refuses the status the rider already holds with STATE_CONFLICT', async () => {
    const rider = await signedIn(routes, hasher);
    const refused = await actNow(ops, rider.subject.rider.id, 'availability', { status: 'ACTIVE' });
    expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
    expect(await liveSessionsOf(routes, rider.subject.rider.id)).toEqual([rider.sessionId]);
  });

  // Break caught: a missing or stale version accepted (last write wins), which would let an officer act on a record they did not read.
  it('takes the version read: a stale one is STATE_CONFLICT and a missing one VALIDATION_FAILED', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(ops, rider);
    expect((await act(ops, rider, 'availability', { status: 'INACTIVE' }, etag)).status).toBe(200);
    const stale = await act(ops, rider, 'availability', { status: 'ACTIVE' }, etag);
    expect(outcomeOf(stale)).toEqual([409, 'STATE_CONFLICT']);
    const missing = await act(ops, rider, 'availability', { status: 'ACTIVE' }, undefined);
    expect(outcomeOf(missing)).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, rider))?.status).toBe('INACTIVE');
  });

  // Break caught: a note the audit would refuse reaching the act (an error after the act has begun), or a field that must not exist accepted.
  it('refuses a note the audit would refuse, and a body with a field it must not have', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(ops, rider);
    const withMail = await act(
      ops,
      rider,
      'availability',
      { status: 'INACTIVE', note: 'Call me on someone@example.com' },
      etag,
    );
    expect(outcomeOf(withMail)).toEqual([400, 'VALIDATION_FAILED']);
    const withReason = await act(
      ops,
      rider,
      'availability',
      { status: 'INACTIVE', reason: 'not a field of this act' },
      etag,
    );
    expect(outcomeOf(withReason)).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
  });
});

describe('the audit of availability (AC-RIDER-27 in part)', () => {
  // Break caught: a number, a PIN, a key or a credential reaching the audit of an act that moves a rider.
  it('records no phone, PIN, key or token', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    await actNow(ops, id, 'availability', { status: 'INACTIVE', note: 'Away from the hub' });
    const everything = await everythingAbout(routes, id);
    expect(everything).not.toContain(rider.subject.rider.phone);
    expect(everything).not.toContain(rider.subject.pin);
    expect(everything).not.toContain(rider.token);
    const stored = await storedOf(routes, id);
    expect(everything).not.toContain(stored?.pin_hash ?? randomUUID());
  });
});
