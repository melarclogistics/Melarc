import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { substituteChain } from '../../src/platform/auth/attestation/substitute.attestation-verifier.adapter.js';
import { parseEnrolmentUri } from '../../src/platform/auth/rider/enrolment-uri.js';
import { ScriptedVerifier } from './support/scripted-verifier.js';
import { deviceKey } from './support/riders.js';
import { PIN, attempt } from './support/rider-sign-in.js';
import {
  API,
  HUB_A,
  OPS,
  outcomeOf,
  startStaffRoutes,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * The reapplication of a rejected rider, through the real application and a real PostgreSQL, end to end (SLICE-009 Milestone A, S9.7; the Product Owner's review of 4 December 2026, finding 1): a rejected application releases its
 * number, so two rider rows hold it and one of them is rejected. The sequence the review asked to be proved whole: **reject, reapply with the same number, approve, bind a handset, enrol it and sign in as the new rider**, with the
 * rejected application still readable by its own identifier and never found by the number. Each act is an HTTP request as a person or a handset makes it; what the application did is read from a second connection.
 *
 * **The handset is the API's test kit**: the key pair is generated here, the enrolment and the sign-in are the native client's requests, and the key's attestation is the application's *substitute* verifier's verdict
 * (`substituteChain('VERIFIED')`, behind the recorder of `scripted-verifier.ts`), so this file proves how the API behaves for a verified handset. That the real attestation policy gives that verdict for a real device's evidence
 * is the JVM service's, against independently generated chains (`rider-device-enrolment-attested.db.test.ts`); no part of this sequence ran on an Android device.
 */
const RIDERS = `${API}/ops/riders`;
const ENROL = `${API}/auth/rider/device/enrol`;

const verifier = new ScriptedVerifier();
let routes: StaffRoutes;
let ops: Actor;
let senior: Actor;
let otherSenior: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes({ attestationVerifier: verifier });
  ops = await routes.opsStaff(HUB_A);
  senior = await routes.seniorOps(HUB_A);
  otherSenior = await routes.seniorOps(HUB_A);
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const apply = async (maker: Actor, number: string, fullName: string): Promise<string> => {
  const response = await maker.client.post(
    RIDERS,
    { full_name: fullName, phone: number, primary_hub_id: HUB_A },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(outcomeOf(response)).toEqual([200, undefined]);
  return (response.json() as { rider: { id: string } }).rider.id;
};

const decide = async (actor: Actor, id: string, body: Record<string, unknown>): Promise<void> => {
  const read = await actor.client.get(`${RIDERS}/${id}`);
  expect(read.status).toBe(200);
  const response = await actor.client.post(`${RIDERS}/${id}/approve`, body, {
    origin: OPS,
    headers: { 'if-match': read.header('etag') ?? '' },
  });
  expect(outcomeOf(response)).toEqual([200, undefined]);
};

describe('a rejected applicant applies again with the same number', () => {
  it('rejects, reapplies, approves, binds a handset, enrols and signs in as the new rider; the rejected application stays readable by its identifier', async () => {
    const number = `+23327${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

    // 1. The first application, and its rejection by another officer, with a reason.
    const rejectedId = await apply(ops, number, 'Kofi Boateng');
    await decide(senior, rejectedId, { approved: false, reason_code: 'RIDER_DETAILS_INCORRECT' });

    // 2. The same number, applied for again (the details corrected): a new rider, a new identifier, side by side with the rejected one.
    const riderId = await apply(ops, number, 'Kofi Boateng (corrected)');
    expect(riderId).not.toBe(rejectedId);
    const holders = await routes.rows<{ id: string; status: string }>(
      `select id, status from rider_identity where phone = $1 order by created_at, id`,
      [number],
    );
    // The rejected row is the first the table holds: a lookup of the number that took the first row would find it.
    expect(holders).toEqual([
      { id: rejectedId, status: 'REJECTED' },
      { id: riderId, status: 'PENDING_APPROVAL' },
    ]);

    // 2b. While pending, the new rider signs in as nobody: it has no handset and no PIN, so a sign-in is refused and no session is made (it grants nothing).
    const handset = deviceKey();
    const early = await attempt(routes, { phone: number, key: handset.privateKey, pin: PIN });
    expect(early.response.status).toBe(422);
    expect(
      (
        await routes.rows<{ n: string }>(
          `select count(*) as n from session where principal_id = $1`,
          [riderId],
        )
      )[0]?.n,
    ).toBe('0');

    // 3. Approved by an officer who is not its maker.
    await decide(otherSenior, riderId, { approved: true });
    expect(
      (
        await routes.rows<{ status: string }>(`select status from rider_identity where id = $1`, [
          riderId,
        ])
      )[0]?.status,
    ).toBe('ACTIVE');

    // 4. A handset is bound in person: the officer's screen holds the two halves of the QR code.
    const registered = await senior.client.post(`${RIDERS}/${riderId}/device/register`, undefined, {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(outcomeOf(registered)).toEqual([200, undefined]);
    const parsed = parseEnrolmentUri(
      (registered.json() as { enrolment_uri: string }).enrolment_uri,
    );
    if (parsed === null) throw new Error('the officer was not given a version-1 enrolment URI');

    // 5. The handset completes the binding: its public key, the PIN its rider chose and the attestation of the key, as the native client sends it.
    const enrolled = await routes.kit.client.fork().post(
      ENROL,
      {
        setup_token: parsed.token,
        public_key: handset.publicKey,
        pin: PIN,
        key_attestation: { certificate_chain: [...substituteChain('VERIFIED')] },
      },
      { origin: null },
    );
    expect(enrolled.status).toBe(200);
    expect(verifier.calls.length).toBeGreaterThan(0);

    // 6. The sign-in: the number finds the one rider that is not rejected, which verifies the handset's signature and the PIN. It is the NEW rider that is signed in.
    const signedIn = await attempt(routes, { phone: number, key: handset.privateKey, pin: PIN });
    expect(signedIn.response.status).toBe(200);
    const sessions = await routes.rows<{ principal_id: string }>(
      `select principal_id from session where principal_type = 'RIDER' and principal_id = any($1::uuid[])`,
      [[rejectedId, riderId]],
    );
    expect(sessions.map((session) => session.principal_id)).toEqual([riderId]);
    const devices = await routes.rows<{ rider_identity_id: string; status: string }>(
      `select rider_identity_id, status from registered_device where rider_identity_id = any($1::uuid[])`,
      [[rejectedId, riderId]],
    );
    expect(devices).toEqual([{ rider_identity_id: riderId, status: 'ACTIVE' }]);

    // 7. The rejected application is history, readable by its identifier: rejected, with who decided it, and it can be bound nothing.
    const history = await senior.client.get(`${RIDERS}/${rejectedId}`);
    expect(history.status).toBe(200);
    expect(history.json()).toMatchObject({
      rider: {
        id: rejectedId,
        status: 'REJECTED',
        pin_established: false,
        has_active_device: false,
      },
      application: {
        outcome: 'REJECTED',
        rejection_reason_code: 'RIDER_DETAILS_INCORRECT',
        decided_by: senior.identity.id,
      },
    });
    const bound = await senior.client.post(`${RIDERS}/${rejectedId}/device/register`, undefined, {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(bound.status).toBe(409);
    // A new application under the number is refused while the approved rider holds it.
    const again = await ops.client.post(
      RIDERS,
      { full_name: 'Someone Else', phone: number, primary_hub_id: HUB_A },
      { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
    );
    expect(outcomeOf(again)).toEqual([400, 'VALIDATION_FAILED']);
  });

  // Break caught: the lookup that takes whichever row the table returns, which signs the approved rider in as the rejected application, or refuses it, depending on the order the rows were written in.
  it('signs in the rider written first when the rejected application was written second', async () => {
    const number = `+23328${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    const riderId = await apply(ops, number, 'Ama Owusu');
    await decide(senior, riderId, { approved: true });
    // The rejected application, written second: the number is held by the approved rider, so it is arranged as the administrator (the operation would refuse it), the way a database that held it first would.
    await routes.admin.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at, decision_reason_code)
       values ($1, $2, 'Earlier Applicant', 'REJECTED', $3, $4, $5, now(), 'RIDER_DETAILS_INCORRECT')`,
      [randomUUID(), number, HUB_A, randomUUID(), randomUUID()],
    );
    const handset = deviceKey();
    const registered = await senior.client.post(`${RIDERS}/${riderId}/device/register`, undefined, {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID() },
    });
    const parsed = parseEnrolmentUri(
      (registered.json() as { enrolment_uri: string }).enrolment_uri,
    );
    if (parsed === null) throw new Error('no enrolment URI');
    const enrolled = await routes.kit.client.fork().post(
      ENROL,
      {
        setup_token: parsed.token,
        public_key: handset.publicKey,
        pin: PIN,
        key_attestation: { certificate_chain: [...substituteChain('VERIFIED')] },
      },
      { origin: null },
    );
    expect(enrolled.status).toBe(200);
    expect(
      (await attempt(routes, { phone: number, key: handset.privateKey, pin: PIN })).response.status,
    ).toBe(200);
  });
});
