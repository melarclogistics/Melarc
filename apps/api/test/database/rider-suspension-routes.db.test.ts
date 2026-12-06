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
  RIDERS,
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
 * `suspendRider` and `reactivateRider` (SLICE-009 Milestone B, S9.16: `AC-RIDER-14` for a suspension, `-18`, `-20`) against the real application and a real PostgreSQL, with a rider who has **really signed in** (the API handset test kit: see
 * `support/rider-standing.ts`). The claims: a suspension cites one of **four grounds** and a reason, both judged before the record is read, by Senior Ops at the rider's hub or a Platform Admin; it ends the rider's session as `SUSPENDED`, keeps the
 * handset and the PIN and the rider cannot sign in; the lift is the suspension's own authority, needs a reason, **restores no session**, and lets the rider sign in afresh on the handset it is bound to. A rider that holds a run in progress is
 * suspended all the same, which `rider-standing-run.db.test.ts` proves on a real run.
 */
const GROUNDS = [
  'SAFETY_VIOLATION',
  'POLICY_OR_CONDUCT_VIOLATION',
  'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
  'SECURITY_BREACH',
] as const;

let routes: StaffRoutes;
let hasher: Hasher;
let ops: Actor;
let senior: Actor;
let seniorB: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes();
  hasher = hasherOf(routes);
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const suspension = (grounds = 'SAFETY_VIOLATION', reason = 'Reported by two vendors') => ({
  grounds,
  reason,
});

describe('suspendRider (AC-RIDER-14, -18)', () => {
  // Break caught: a suspension that leaves the session standing, ends it with another reason, drops the handset or the PIN (a reactivation would then need an enrolment), or records the grounds nowhere an auditor can filter on.
  it('suspends with one of the four grounds and a reason: the session ends as SUSPENDED, the handset and the PIN stay, and one enhanced event carries the grounds and the reason', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    const before = await storedOf(routes, id);

    const response = await actNow(
      senior,
      id,
      'suspend',
      suspension('SECURITY_BREACH', 'Shared a credential'),
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const answered = detailOf(response);
    expect(answered.rider).toMatchObject({
      id,
      status: 'SUSPENDED',
      has_active_device: true,
      pin_established: true,
    });
    expect(answered.standing).toEqual({
      holds_run_in_progress: false,
      suspension_grounds: 'SECURITY_BREACH',
    });
    expect(response.header('etag')).toBe(await etagOf(senior, id));
    expect(await sessionsOf(routes, id)).toEqual([
      expect.objectContaining({ id: rider.sessionId, termination_reason: 'SUSPENDED' }),
    ]);
    const next = await rider.client.get(SESSION_URL);
    expect([next.status, codeOf(next)]).toEqual([401, 'SESSION_INVALID']);
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'SUSPENDED',
      suspension_grounds: 'SECURITY_BREACH',
      credential_generation: before?.credential_generation,
      pin_hash: before?.pin_hash,
    });
    expect(answered.devices).toEqual([expect.objectContaining({ status: 'ACTIVE' })]);

    expect(await eventsOf(routes, id, 'staff.rider.suspended')).toEqual([
      expect.objectContaining({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: senior.identity.id,
        object_type: 'RiderIdentity',
        responsible_hub_id: HUB_A,
        previous_state: 'ACTIVE',
        resulting_state: 'SUSPENDED',
        note: 'Shared a credential',
        before_after: {
          status: { before: 'ACTIVE', after: 'SUSPENDED' },
          suspension_grounds: { before: null, after: 'SECURITY_BREACH' },
        },
        related_ids: { ended_session_ids: [rider.sessionId] },
        detail: { grounds: 'SECURITY_BREACH', holds_run_in_progress: false },
      }),
    ]);
    expect(await eventsOf(routes, id, 'auth.session.terminated')).toEqual([
      expect.objectContaining({ object_id: rider.sessionId, reason_code: 'SUSPENDED' }),
    ]);
  });

  // Break caught: a rider that is suspended and can still sign in, or that is told it is suspended (the refusal is the answer to any wrong credential, and counts nothing).
  it('cannot sign in while suspended: the answer is that of a wrong credential and nothing is counted', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    await actNow(senior, id, 'suspend', suspension());
    const refused = await signInAgain(routes, rider.subject);
    expect([refused.response.status, codeOf(refused.response)]).toEqual([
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
  });

  // Break caught: a ground the closed set does not hold accepted, or one of the four refused.
  it.each(GROUNDS)('accepts the ground %s', async (grounds) => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const response = await actNow(senior, rider, 'suspend', suspension(grounds));
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(detailOf(response).standing.suspension_grounds).toBe(grounds);
  });

  // Break caught: a fifth ground by interpretation, a grounds field that is free text or missing, or a body with a field it must not have; and each judged only after the record has been read.
  it.each([
    ['a ground outside the four', { grounds: 'LATE_DELIVERIES', reason: 'Late' }],
    ['no ground', { reason: 'Late' }],
    ['an empty ground', { grounds: '', reason: 'Late' }],
    ['a field it must not have', { ...suspension(), status: 'OFFBOARDED' }],
  ])('refuses %s with VALIDATION_FAILED, before the record is read', async (_name, body) => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    // A stale version, to show the body is judged first: a version check would have answered STATE_CONFLICT.
    const refused = await act(senior, rider, 'suspend', body, '"stale"');
    expect(outcomeOf(refused)).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
  });

  // Break caught: a suspension without its reason, or one judged after the record is read.
  it.each(['', '   '])(
    'refuses the reason %j with REASON_REQUIRED, before the record is read',
    async (reason) => {
      const rider = (await insertRider(routes.admin, riderRow())).id;
      const refused = await act(
        senior,
        rider,
        'suspend',
        suspension('SAFETY_VIOLATION', reason),
        '"stale"',
      );
      expect(outcomeOf(refused)).toEqual([422, 'REASON_REQUIRED']);
      expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
      expect(await eventsOf(routes, rider, 'staff.rider.suspended')).toEqual([]);
    },
  );

  // Break caught: a reason the audit would refuse (a number, an address) reaching the act, which would fail after it had begun.
  it('refuses a reason the audit would refuse', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const refused = await actNow(
      senior,
      rider,
      'suspend',
      suspension('SAFETY_VIOLATION', 'Call +233241234567 about it'),
    );
    expect(outcomeOf(refused)).toEqual([400, 'VALIDATION_FAILED']);
    expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
  });

  // Break caught: Ops Staff suspending a person (it is a hub's Senior Ops's and a Platform Admin's decision), an officer of another hub suspending a rider it cannot see, or a Platform Admin unable to suspend at any hub.
  it('is Senior Ops’s at the rider’s hub and a Platform Admin’s at any hub, and no one else’s', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(senior, rider);
    expect(outcomeOf(await act(ops, rider, 'suspend', suspension(), etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await act(seniorB, rider, 'suspend', suspension(), etag))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
    expect(outcomeOf(await act(senior, rider, 'suspend', suspension(), etag))).toEqual([
      200,
      undefined,
    ]);
    for (const hub of [HUB_A, HUB_B]) {
      const other = (await insertRider(routes.admin, riderRow({ hubId: hub }))).id;
      expect(outcomeOf(await actNow(admin, other, 'suspend', suspension()))).toEqual([
        200,
        undefined,
      ]);
    }
  });

  // Break caught: a pair the machine does not allow written (a suspended rider suspended again over its grounds, a pending or rejected one made suspended, an offboarded one brought back), or a session touched for a refusal.
  it.each(['SUSPENDED', 'OFFBOARDED', 'PENDING_APPROVAL', 'REJECTED'])(
    'refuses to suspend a rider that is %s with STATE_CONFLICT, writes nothing and touches no session',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      const before = await storedOf(routes, rider);
      const sessions = await sessionsOf(routes, rider);
      const refused = await actNow(senior, rider, 'suspend', suspension('SECURITY_BREACH'));
      expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
      expect(await storedOf(routes, rider)).toEqual(before);
      expect(await sessionsOf(routes, rider)).toEqual(sessions);
      expect(await eventsOf(routes, rider, 'staff.rider.suspended')).toEqual([]);
    },
  );

  // Break caught: an INACTIVE or TEMPORARILY_UNAVAILABLE rider that cannot be suspended (it is a status the machine allows the suspension from).
  it.each(['INACTIVE', 'TEMPORARILY_UNAVAILABLE'])(
    'suspends a rider that is %s',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      expect(outcomeOf(await actNow(senior, rider, 'suspend', suspension()))).toEqual([
        200,
        undefined,
      ]);
      expect((await storedOf(routes, rider))?.status).toBe('SUSPENDED');
    },
  );

  // Break caught: a stale version accepted, so that an officer suspends on a record they did not read.
  it('takes the version read: a stale one is STATE_CONFLICT and a missing one VALIDATION_FAILED', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(senior, rider);
    await actNow(ops, rider, 'availability', { status: 'INACTIVE' });
    expect(outcomeOf(await act(senior, rider, 'suspend', suspension(), etag))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await act(senior, rider, 'suspend', suspension(), undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await storedOf(routes, rider))?.status).toBe('INACTIVE');
  });
});

describe('who is told the grounds of a suspension in force (the review of 5 December 2026)', () => {
  // Break caught: the grounds told to a reader the owner has not decided they belong to, or left out for one who is meant to have them. The audience is whoever reads the record of a rider at its hub (`dispatch.read`: Ops Staff, Senior Ops and Platform Admin, each within their hubs), through the read and the answers of the acts; the roster
  // carries none; a reader of another hub and a reader who does not read riders are told nothing. The audit event keeps them too, in the restricted history.
  it('are told to every reader of the record at the rider’s hub, and to nobody else; the roster carries none', async () => {
    const rider = await insertRider(routes.admin, riderRow({ status: 'ACTIVE', hubId: HUB_A }));
    expect(
      outcomeOf(
        await actNow(
          senior,
          rider.id,
          'suspend',
          suspension('SECURITY_BREACH', 'Shared a credential'),
        ),
      ),
    ).toEqual([200, undefined]);

    for (const [name, reader] of [
      ['Ops Staff', ops],
      ['Senior Ops', senior],
      ['Platform Admin', admin],
    ] as const) {
      const read = await reader.client.get(`${RIDERS}/${rider.id}`);
      expect([name, read.status, detailOf(read).standing.suspension_grounds]).toEqual([
        name,
        200,
        'SECURITY_BREACH',
      ]);
    }
    const elsewhere = await seniorB.client.get(`${RIDERS}/${rider.id}`);
    expect([elsewhere.status, codeOf(elsewhere)]).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    const finance = await routes.actor(BUNDLE_IDS.finance, null);
    const refused = await finance.client.get(`${RIDERS}/${rider.id}`);
    expect([refused.status, codeOf(refused)]).toEqual([403, 'PERMISSION_DENIED']);
    expect(JSON.stringify((await ops.client.get(RIDERS)).json())).not.toContain('SECURITY_BREACH');
  });
});

describe('reactivateRider (AC-RIDER-20)', () => {
  const suspended = async (): Promise<Awaited<ReturnType<typeof signedIn>>> => {
    const rider = await signedIn(routes, hasher);
    const response = await actNow(
      senior,
      rider.subject.rider.id,
      'suspend',
      suspension('POLICY_OR_CONDUCT_VIOLATION', 'Conduct on a run'),
    );
    expect(response.status).toBe(200);
    return rider;
  };

  // Break caught: a reactivation with no reason, or judged after the record is read.
  it.each(['', '  '])(
    'refuses the reason %j with REASON_REQUIRED, before the record is read',
    async (reason) => {
      const rider = await suspended();
      const refused = await act(
        senior,
        rider.subject.rider.id,
        'reactivate',
        { reason },
        '"stale"',
      );
      expect(outcomeOf(refused)).toEqual([422, 'REASON_REQUIRED']);
      expect((await storedOf(routes, rider.subject.rider.id))?.status).toBe('SUSPENDED');
    },
  );

  // Break caught: a lift that restores or issues a session, that leaves the grounds on the record, that drops the handset, or that records neither actor nor reason (the event of the suspension keeps the grounds).
  it('makes the rider ACTIVE with the grounds gone, restores no session, and lets the rider sign in afresh on its handset', async () => {
    const rider = await suspended();
    const id = rider.subject.rider.id;
    const sessionsBefore = await sessionsOf(routes, id);

    const response = await actNow(senior, id, 'reactivate', {
      reason: 'Conduct reviewed with the rider',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const answered = detailOf(response);
    expect(answered.rider.status).toBe('ACTIVE');
    expect(answered.standing).toEqual({ holds_run_in_progress: false, suspension_grounds: null });
    expect(answered.devices).toEqual([expect.objectContaining({ status: 'ACTIVE' })]);
    expect(response.header('etag')).toBe(await etagOf(senior, id));
    expect(await sessionsOf(routes, id)).toEqual(sessionsBefore);
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'ACTIVE',
      suspension_grounds: null,
    });
    expect(await eventsOf(routes, id, 'staff.rider.reactivated')).toEqual([
      expect.objectContaining({
        enhanced: true,
        actor_id: senior.identity.id,
        previous_state: 'SUSPENDED',
        resulting_state: 'ACTIVE',
        note: 'Conduct reviewed with the rider',
        before_after: {
          status: { before: 'SUSPENDED', after: 'ACTIVE' },
          suspension_grounds: { before: 'POLICY_OR_CONDUCT_VIOLATION', after: null },
        },
      }),
    ]);
    // The event of the suspension keeps the grounds the record no longer has.
    expect((await eventsOf(routes, id, 'staff.rider.suspended'))[0]?.detail).toMatchObject({
      grounds: 'POLICY_OR_CONDUCT_VIOLATION',
    });
    const again = await signInAgain(routes, rider.subject);
    expect(again.response.status).toBe(200);
  });

  // Break caught: Ops Staff able to lift a suspension (it is the suspension's own authority), an officer of another hub able to, or a Platform Admin unable to.
  it('is the suspension’s own authority: Senior Ops of the hub and a Platform Admin, and not Ops Staff or another hub', async () => {
    const rider = await suspended();
    const id = rider.subject.rider.id;
    const etag = await etagOf(senior, id);
    expect(outcomeOf(await act(ops, id, 'reactivate', { reason: 'Back' }, etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await act(seniorB, id, 'reactivate', { reason: 'Back' }, etag))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect((await storedOf(routes, id))?.status).toBe('SUSPENDED');
    expect(
      outcomeOf(await act(admin, id, 'reactivate', { reason: 'Reviewed at head office' }, etag)),
    ).toEqual([200, undefined]);
  });

  // Break caught: a reactivation of a rider that is not suspended (it would be an availability move with no grounds), or on a stale version.
  it.each([
    'ACTIVE',
    'INACTIVE',
    'TEMPORARILY_UNAVAILABLE',
    'OFFBOARDED',
    'PENDING_APPROVAL',
    'REJECTED',
  ])(
    'refuses to reactivate a rider that is %s with STATE_CONFLICT and writes nothing',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      const before = await storedOf(routes, rider);
      const refused = await actNow(senior, rider, 'reactivate', { reason: 'Back' });
      expect(outcomeOf(refused)).toEqual([409, 'STATE_CONFLICT']);
      expect(await storedOf(routes, rider)).toEqual(before);
      expect(await eventsOf(routes, rider, 'staff.rider.reactivated')).toEqual([]);
    },
  );

  it('takes the version read: a stale one is STATE_CONFLICT', async () => {
    const rider = await suspended();
    const id = rider.subject.rider.id;
    const etag = await etagOf(senior, id);
    expect((await act(senior, id, 'reactivate', { reason: 'Back' }, etag)).status).toBe(200);
    expect(outcomeOf(await act(senior, id, 'suspend', suspension(), etag))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
  });
});

describe('what a suspension leaves in the audit (AC-RIDER-27 in part)', () => {
  // Break caught: a number, a PIN, a key or a credential reaching the audit of an act that suspends and lifts.
  it('records no phone, PIN, key or token', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    await actNow(senior, id, 'suspend', suspension());
    await actNow(senior, id, 'reactivate', { reason: 'Reviewed' });
    const everything = await everythingAbout(routes, id);
    expect(everything).not.toContain(rider.subject.rider.phone);
    expect(everything).not.toContain(rider.subject.pin);
    expect(everything).not.toContain(rider.token);
  });
});
