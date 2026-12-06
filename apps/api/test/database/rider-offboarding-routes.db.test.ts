import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { insertRider, riderRow } from './support/riders.js';
import { SESSION_URL } from './support/rider-sign-in.js';
import {
  RIDERS,
  actNow,
  act,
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
  OPS,
  codeOf,
  outcomeOf,
  startStaffRoutes,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * `offboardRider` (SLICE-009 Milestone B, S9.17: `AC-RIDER-21`, `-22`) against the real application and a real PostgreSQL, with a rider who has **really signed in** (the API handset test kit: see `support/rider-standing.ts`). The claims: an
 * offboarding is reasoned, immediate, terminal and **not maker-checker**; **in the same act** every live session ends as `OFFBOARDED`, the `ACTIVE` device ends `REVOKED` and every pending enrolment grant `SUPERSEDED`; nothing is deleted; a later
 * binding is refused and a sign-in is answered as a wrong credential.
 */
const REGISTER = (id: string) => `${RIDERS}/${id}/device/register`;
const REREGISTER = (id: string) => `${RIDERS}/${id}/device/reregister`;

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

const reason = (text = 'Left the company') => ({ reason: text });

const devicesOf = (riderId: string) =>
  routes.rows<{ id: string; status: string; ended_at: Date | null }>(
    `select id::text, status, ended_at from registered_device where rider_identity_id = $1 order by registered_at, id`,
    [riderId],
  );
const grantsOf = (riderId: string) =>
  routes.rows<{ id: string; purpose: string; state: string }>(
    `select id::text, purpose, state from setup_grant where principal_type = 'RIDER' and principal_id = $1 order by issued_at, id`,
    [riderId],
  );

describe('offboardRider (AC-RIDER-21)', () => {
  // Break caught: an offboarding that waits for a second person (it is not maker-checker), that is not at once, that leaves the status short of terminal, that records no reason, or that deletes a thing.
  it('makes the rider OFFBOARDED at once with no second approver, deletes nothing, and writes one enhanced event with the reason', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    const before = await storedOf(routes, id);

    const response = await actNow(
      senior,
      id,
      'offboard',
      reason('Resigned and returned the uniform'),
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const answered = detailOf(response);
    expect(answered.rider).toMatchObject({ id, status: 'OFFBOARDED' });
    expect(answered.standing).toEqual({ holds_run_in_progress: false, suspension_grounds: null });
    expect(response.header('etag')).toBe(await etagOf(senior, id));
    // Nothing is deleted: the record is read by its identifier, with its device and its PIN history.
    expect(await storedOf(routes, id)).toMatchObject({
      status: 'OFFBOARDED',
      credential_generation: before?.credential_generation,
      pin_hash: before?.pin_hash,
    });
    expect((await devicesOf(id)).length).toBe(1);
    expect(await eventsOf(routes, id, 'staff.rider.offboarded')).toEqual([
      expect.objectContaining({
        enhanced: true,
        outcome: 'SUCCEEDED',
        actor_id: senior.identity.id,
        object_type: 'RiderIdentity',
        responsible_hub_id: HUB_A,
        previous_state: 'ACTIVE',
        resulting_state: 'OFFBOARDED',
        note: 'Resigned and returned the uniform',
        before_after: { status: { before: 'ACTIVE', after: 'OFFBOARDED' } },
        detail: { holds_run_in_progress: false },
      }),
    ]);
    // The roster still lists it, as offboarded.
    const listed = await senior.client.get(
      `${RIDERS}?status=OFFBOARDED&hub_id=${HUB_A}&q=${encodeURIComponent(rider.subject.rider.phone)}`,
    );
    expect(listed.status).toBe(200);
    expect((listed.json() as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([
      id,
    ]);
  });

  // Break caught: a status the offboarding cannot start from (it starts from every approved status that is not already over), or one it starts from that it refuses.
  it.each(['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED'])(
    'offboards a rider that is %s',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      const response = await actNow(senior, rider, 'offboard', reason());
      expect(outcomeOf(response)).toEqual([200, undefined]);
      expect(await storedOf(routes, rider)).toMatchObject({
        status: 'OFFBOARDED',
        suspension_grounds: null,
      });
      const events = await eventsOf(routes, rider, 'staff.rider.offboarded');
      expect(events[0]?.previous_state).toBe(status);
    },
  );

  // Break caught: the grounds of a suspension left on an offboarded rider (they leave the record with the suspension), or lost from the audit.
  it('takes the grounds of a suspension off the record and keeps them in the event of the offboarding', async () => {
    const rider = (
      await insertRider(
        routes.admin,
        riderRow({ status: 'SUSPENDED', suspensionGrounds: 'SAFETY_VIOLATION' }),
      )
    ).id;
    expect(outcomeOf(await actNow(senior, rider, 'offboard', reason()))).toEqual([200, undefined]);
    expect((await storedOf(routes, rider))?.suspension_grounds).toBeNull();
    const events = await eventsOf(routes, rider, 'staff.rider.offboarded');
    expect(events[0]?.before_after).toEqual({
      status: { before: 'SUSPENDED', after: 'OFFBOARDED' },
      suspension_grounds: { before: 'SAFETY_VIOLATION', after: null },
    });
  });

  // Break caught: an offboarding without its reason, or judged after the record is read.
  it.each(['', '   '])(
    'refuses the reason %j with REASON_REQUIRED, before the record is read',
    async (text) => {
      const rider = (await insertRider(routes.admin, riderRow())).id;
      const refused = await act(senior, rider, 'offboard', reason(text), '"stale"');
      expect(outcomeOf(refused)).toEqual([422, 'REASON_REQUIRED']);
      expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
    },
  );

  // Break caught: Ops Staff able to offboard (it is a hub's Senior Ops's and a Platform Admin's decision), an officer of another hub able to, or a Platform Admin unable to at any hub.
  it('is Senior Ops’s at the rider’s hub and a Platform Admin’s at any hub, and no one else’s', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(senior, rider);
    expect(outcomeOf(await act(ops, rider, 'offboard', reason(), etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await act(seniorB, rider, 'offboard', reason(), etag))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect((await storedOf(routes, rider))?.status).toBe('ACTIVE');
    for (const hub of [HUB_A, HUB_B]) {
      const other = (await insertRider(routes.admin, riderRow({ hubId: hub }))).id;
      expect(outcomeOf(await actNow(admin, other, 'offboard', reason()))).toEqual([200, undefined]);
    }
  });

  // Break caught: a pair the machine does not allow written (a pending or rejected rider offboarded, an offboarded one offboarded again), or an event for a refusal.
  it.each(['PENDING_APPROVAL', 'REJECTED', 'OFFBOARDED'])(
    'refuses to offboard a rider that is %s with STATE_CONFLICT and writes nothing',
    async (status) => {
      const rider = (await insertRider(routes.admin, riderRow({ status }))).id;
      const before = await storedOf(routes, rider);
      expect(outcomeOf(await actNow(senior, rider, 'offboard', reason()))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);
      expect(await storedOf(routes, rider)).toEqual(before);
      expect(await eventsOf(routes, rider, 'staff.rider.offboarded')).toEqual([]);
    },
  );

  // Break caught: a stale version accepted.
  it('takes the version read', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const etag = await etagOf(senior, rider);
    await actNow(ops, rider, 'availability', { status: 'INACTIVE' });
    expect(outcomeOf(await act(senior, rider, 'offboard', reason(), etag))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await act(senior, rider, 'offboard', reason(), undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await storedOf(routes, rider))?.status).toBe('INACTIVE');
  });
});

describe('what an offboarding ends, in the same act (AC-RIDER-22)', () => {
  // Break caught: a live session left behind (an offboarded rider who goes on working), a device left bound, a pending grant left usable, or any of them ended with another reason or in another transaction.
  it('ends the session as OFFBOARDED, the ACTIVE device as REVOKED and a pending re-registration grant as SUPERSEDED, keeping every record', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    // A handset replacement in progress: the officer has issued the code that binds the rider's new handset, and it is waiting to be scanned.
    const reregistered = await senior.client.post(
      REREGISTER(id),
      {
        reason_code: 'RIDER_HANDSET_CHANGED',
        verification_note: 'Checked the rider’s staff card and face in person at the hub',
      },
      { origin: OPS, headers: { 'if-match': await etagOf(senior, id) } },
    );
    expect(outcomeOf(reregistered)).toEqual([200, undefined]);
    expect((await grantsOf(id)).map((grant) => [grant.purpose, grant.state])).toEqual([
      ['RIDER_DEVICE_REREGISTRATION', 'PENDING'],
    ]);

    const response = await actNow(senior, id, 'offboard', reason());

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(await sessionsOf(routes, id)).toEqual([
      expect.objectContaining({ id: rider.sessionId, termination_reason: 'OFFBOARDED' }),
    ]);
    const next = await rider.client.get(SESSION_URL);
    expect([next.status, codeOf(next)]).toEqual([401, 'SESSION_INVALID']);
    const devices = await devicesOf(id);
    expect(devices.map((device) => device.status)).toEqual(['REVOKED']);
    expect(devices[0]?.ended_at).not.toBeNull();
    expect((await grantsOf(id)).map((grant) => grant.state)).toEqual(['SUPERSEDED']);

    expect(await eventsOf(routes, id, 'auth.device.revoked')).toEqual([
      expect.objectContaining({
        enhanced: true,
        actor_id: senior.identity.id,
        previous_state: 'ACTIVE',
        resulting_state: 'REVOKED',
        detail: expect.objectContaining({ cause: 'OFFBOARDED' }) as unknown,
      }),
    ]);
    expect(await eventsOf(routes, id, 'auth.setup_grant.superseded')).toEqual([
      expect.objectContaining({ previous_state: 'PENDING', resulting_state: 'SUPERSEDED' }),
    ]);
    expect(await eventsOf(routes, id, 'auth.session.terminated')).toEqual([
      expect.objectContaining({ object_id: rider.sessionId, reason_code: 'OFFBOARDED' }),
    ]);
    const offboarded = (await eventsOf(routes, id, 'staff.rider.offboarded'))[0];
    expect(offboarded?.related_ids).toMatchObject({
      ended_session_ids: [rider.sessionId],
      revoked_device_id: devices[0]?.id,
    });
  });

  // Break caught: the enrolment code of a first registration left usable after the rider is offboarded (the replay of the request that issued it would show it again).
  it('supersedes a first-registration grant and makes the replay of the request that issued it a conflict, with no secret', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    const key = randomUUID();
    const issued = await senior.client.post(REGISTER(rider), undefined, {
      origin: OPS,
      headers: { 'idempotency-key': key },
    });
    expect(outcomeOf(issued)).toEqual([200, undefined]);
    const uri = (issued.json() as { enrolment_uri: string }).enrolment_uri;
    expect((await grantsOf(rider)).map((grant) => grant.state)).toEqual(['PENDING']);

    expect(outcomeOf(await actNow(senior, rider, 'offboard', reason()))).toEqual([200, undefined]);

    expect((await grantsOf(rider)).map((grant) => [grant.purpose, grant.state])).toEqual([
      ['RIDER_DEVICE_ENROLMENT', 'SUPERSEDED'],
    ]);
    const replay = await senior.client.post(REGISTER(rider), undefined, {
      origin: OPS,
      headers: { 'idempotency-key': key },
    });
    expect(replay.status).toBe(409);
    expect(replay.text).not.toContain(uri);
    expect(await everythingAbout(routes, rider)).not.toContain(uri);
  });

  // Break caught: a binding that can be started for an offboarded rider (an enrolment code for a person who has left), or a sign-in that can succeed. The binding ended in the act, so the sign-in is answered as for any rider with no ACTIVE device
  // (rider-authentication.md section 5.3: the right PIN is DEVICE_NOT_ENROLLED and a wrong one DEVICE_PROOF_INVALID, nothing counted), and never issues a session.
  it('refuses a later registration and re-registration, and a sign-in is answered as for a rider with no active device and never succeeds', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    expect(outcomeOf(await actNow(senior, id, 'offboard', reason()))).toEqual([200, undefined]);
    const registered = await senior.client.post(REGISTER(id), undefined, {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(outcomeOf(registered)).toEqual([409, 'STATE_CONFLICT']);
    const reregistered = await senior.client.post(
      REREGISTER(id),
      {
        reason_code: 'RIDER_HANDSET_CHANGED',
        verification_note: 'Checked the rider’s staff card and face in person at the hub',
      },
      { origin: OPS, headers: { 'if-match': await etagOf(senior, id) } },
    );
    expect(outcomeOf(reregistered)).toEqual([409, 'STATE_CONFLICT']);
    const refused = await signInAgain(routes, rider.subject);
    expect([refused.response.status, codeOf(refused.response)]).toEqual([
      422,
      'DEVICE_NOT_ENROLLED',
    ]);
    const wrongPin = await signInAgain(routes, { ...rider.subject, pin: '000000' });
    expect([wrongPin.response.status, codeOf(wrongPin.response)]).toEqual([
      422,
      'DEVICE_PROOF_INVALID',
    ]);
    expect(await liveSessionsOf(routes, id)).toEqual([]);
    expect(await grantsOf(id)).toEqual([]);
  });

  // Break caught: an offboarding that writes the audit of a device or a grant the rider never had (events for nothing), or that fails for a rider that was never bound.
  it('offboards a rider that was never bound without a device or grant event', async () => {
    const rider = (await insertRider(routes.admin, riderRow())).id;
    expect(outcomeOf(await actNow(senior, rider, 'offboard', reason()))).toEqual([200, undefined]);
    expect(
      await eventsOf(
        routes,
        rider,
        'auth.device.revoked',
        'auth.setup_grant.superseded',
        'auth.session.terminated',
      ),
    ).toEqual([]);
    const offboarded = (await eventsOf(routes, rider, 'staff.rider.offboarded'))[0];
    expect(offboarded?.related_ids).toEqual({
      ended_session_ids: [],
      revoked_device_id: null,
      superseded_grant_ids: [],
    });
  });

  // Break caught: a number, a PIN, a key, a token or an enrolment code reaching the audit of an act that ends a binding.
  it('records no phone, PIN, key or token', async () => {
    const rider = await signedIn(routes, hasher);
    const id = rider.subject.rider.id;
    await actNow(senior, id, 'offboard', reason());
    const everything = await everythingAbout(routes, id);
    expect(everything).not.toContain(rider.subject.rider.phone);
    expect(everything).not.toContain(rider.subject.pin);
    expect(everything).not.toContain(rider.token);
    expect(everything).not.toContain(rider.subject.device?.key.publicKey ?? randomUUID());
    expect(everything).not.toContain((await storedOf(routes, id))?.pin_hash ?? randomUUID());
  });
});
