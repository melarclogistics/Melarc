import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestResponse } from '../../src/test-support/test-client.js';
import { TestClient } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  approveUrl,
  bundleEventsOf,
  bundleNamed,
  bundleOf,
  bundleUrl,
  changeOf,
  changesUrl,
  decide,
  decideNow,
  historyOf,
  itemsOf,
  openChangeOf,
  ROLE_CHANGE,
  STAFF,
  propose,
  proposeNow,
  proposed,
  storedChanges,
  withAuthenticator,
  withUnprovenAuthenticator,
} from './support/bundle-change.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import { arrangedFixedSession } from './support/http-sessions.js';
import { HUB_A, HUB_B, codeOf, outcomeOf, versionOf } from './support/staff-routes.js';
import { insertRider, insertRiderDevice, riderRow } from './support/riders.js';
import {
  SESSION_URL,
  liveSessionsOf,
  moreSessions,
  sessionsOf,
  signInAgain,
  signedInStaff,
  suspension,
  actNow,
} from './support/staff-standing.js';

/**
 * `proposeBundleChange`, `approveBundleChange` and `listStaffBundleChanges` (SLICE-009 Milestone D, S9.28: `AC-STAFFADM-16` to `-24`; the Product Owner's decision D-09-09) against the real application and a real PostgreSQL, with staff who have **really signed in** over HTTP. The claims: a proposal changes nothing and takes its origin from
 * the record; one change is open for a person; the checker decides **the exact proposal and the exact version they reviewed** and the browser names no bundle; the proposer does not decide unless the grant is at tier P; a privileged bundle on either side needs a Platform Admin; **an approval changes the bundle, ends every session of
 * the person with `AUTHORITY_CHANGED` and writes the audit events in one transaction, and a retry cannot apply it twice**; a refusal changes nothing and stays on the record; the history names both bundles and both officers; **nobody changes their own account** (D-09-21, decided 6 December 2026: refused); a hub's officer reaches only their hubs; and a Vendor, a
 * Rider and Ops Staff reach nothing.
 */
let routes: RecoveryRoutes;
let vendorClient: TestClient;
let riderClient: TestClient;

const VENDOR_ORIGIN = 'https://vendor.melarc.example';

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  const vendor = await routes.vendor();
  const vendorSession = await arrangedFixedSession(routes.kit, routes.admin, 'VENDOR', {
    principalId: vendor.row.accountId,
    registeredDeviceId: vendor.device.id,
  });
  vendorClient = new TestClient({ baseUrl: routes.kit.app.baseUrl, origin: VENDOR_ORIGIN });
  vendorClient.seed('melarc_vendor_device', vendor.device.credential.token);
  vendorClient.seed('melarc_session', vendorSession.token);
  const rider = await insertRider(routes.admin, riderRow({ hubId: HUB_A }));
  const device = await insertRiderDevice(routes.admin, rider.id);
  const riderSession = await arrangedFixedSession(routes.kit, routes.admin, 'RIDER', {
    principalId: rider.id,
    registeredDeviceId: device.id,
  });
  riderClient = new TestClient({ baseUrl: routes.kit.app.baseUrl }).bearer(riderSession.token);
}, 120_000);

afterAll(async () => {
  await routes.stop();
});

const ruleOf = (response: TestResponse): string | undefined =>
  (response.json() as { details?: { rule?: string } }).details?.rule;

/** A fresh team for a case (each officer has a session of their own, so that no case shares a rate limit or a state with another). */
async function team() {
  return {
    senior: await routes.actor(BUNDLE_IDS.seniorOps, HUB_A),
    other: await routes.actor(BUNDLE_IDS.seniorOps, HUB_A),
    admin: await routes.actor(BUNDLE_IDS.platformAdmin, null),
    ops: await routes.actor(BUNDLE_IDS.opsStaff, HUB_A),
  };
}

/** An Ops Staff member of the first hub with a password the application verifies and a session of its own. */
async function person(options: { readonly bundle?: string; readonly hub?: string | null } = {}) {
  const staff = await routes.staffMember({
    primaryHubId: options.hub === undefined ? HUB_A : options.hub,
    roleBundleId: options.bundle ?? BUNDLE_IDS.opsStaff,
  });
  const signed = await signedInStaff(routes, staff);
  return { staff, id: staff.row.id, signed };
}

/** A staff member of the first hub who has not signed in (a privileged bundle needs a second step a case does not take). */
async function quietPerson(bundle: string) {
  const staff = await routes.staffMember({ primaryHubId: HUB_A, roleBundleId: bundle });
  return { staff, id: staff.row.id };
}

const nothingWritten = async (id: string): Promise<void> => {
  expect(await storedChanges(routes, id)).toEqual([]);
};

describe('proposeBundleChange (AC-STAFFADM-16, -17, -22, -24)', () => {
  // Break caught: a proposal that changes the bundle, the version or a session, that takes its origin from the request, that keeps the note anywhere but the audit event, or that writes no maker-side event.
  it('is recorded against the bundle in force, changes nothing of the person, ends nothing and writes one ordinary event', async () => {
    const { senior } = await team();
    const target = await person();
    const before = await versionOf(senior, target.id);

    const response = await proposeNow(senior, target.id, BUNDLE_IDS.finance, {
      note: 'Moving to the reconciliation desk',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const change = changeOf(response);
    expect(change).toMatchObject({
      staff_identity_id: target.id,
      from_role_bundle_id: BUNDLE_IDS.opsStaff,
      from_role_bundle_name: 'Ops Staff',
      to_role_bundle_id: BUNDLE_IDS.finance,
      to_role_bundle_name: 'Finance/Reconciliation',
      state: 'PROPOSED',
      proposed_by: senior.identity.id,
      approved_by: null,
      approved_by_name: null,
      reason_code: 'ROLE_CHANGE',
      reason_label: 'Role change',
      decided_at: null,
    });
    expect(Object.keys(change).toSorted()).toEqual(
      [
        'approved_by',
        'approved_by_name',
        'decided_at',
        'from_role_bundle_id',
        'from_role_bundle_name',
        'id',
        'proposed_at',
        'proposed_by',
        'proposed_by_name',
        'reason_code',
        'reason_label',
        'staff_identity_id',
        'state',
        'to_role_bundle_id',
        'to_role_bundle_name',
      ].toSorted(),
    );
    expect(response.text).not.toContain('reconciliation desk');
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect(await versionOf(senior, target.id)).toBe(before);
    expect((await target.signed.client.get(SESSION_URL)).status).toBe(200);
    expect(await liveSessionsOf(routes, target.id)).toEqual([target.signed.sessionId]);

    const events = await bundleEventsOf(routes, target.id, 'permission.bundle.assign_requested');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: false,
      outcome: 'SUCCEEDED',
      object_type: 'BundleChange',
      object_id: change.id,
      actor_id: senior.identity.id,
      resulting_state: 'PROPOSED',
      reason_code: 'ROLE_CHANGE',
      note: 'Moving to the reconciliation desk',
    });
  });

  // Break caught: a proposal with a stale or missing version, with an origin bundle or any field it must not carry, or a second while one is open; and a proposal that writes before it refuses.
  it('takes its version from the record, has no origin, and is refused while another is open, writing nothing', async () => {
    const { senior } = await team();
    const target = await person();
    const body = { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' };
    const version = await versionOf(senior, target.id);

    expect(outcomeOf(await propose(senior, target.id, body, undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcomeOf(
        await propose(
          senior,
          target.id,
          { ...body, from_role_bundle_id: BUNDLE_IDS.opsStaff },
          version,
        ),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(
      outcomeOf(await propose(senior, target.id, { ...body, status: 'ACTIVE' }, version)),
    ).toEqual([400, 'VALIDATION_FAILED']);
    await routes.admin.query(`update staff_identity set full_name = 'Renamed' where id = $1`, [
      target.id,
    ]);
    expect(outcomeOf(await propose(senior, target.id, body, version))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    await nothingWritten(target.id);

    expect(outcomeOf(await proposeNow(senior, target.id, BUNDLE_IDS.finance))).toEqual([
      200,
      undefined,
    ]);
    const second = await proposeNow(senior, target.id, BUNDLE_IDS.seniorOps);
    expect(outcomeOf(second)).toEqual([409, 'STATE_CONFLICT']);
    expect(await storedChanges(routes, target.id)).toHaveLength(1);
  });

  // Break caught: a reason that is missing, unknown or of another domain accepted, or one the validator would refuse written.
  it('needs a reason code of its domain and writes nothing for another', async () => {
    const { senior } = await team();
    const target = await person();
    const attempt = async (reason: unknown) =>
      outcomeOf(
        await propose(
          senior,
          target.id,
          { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: reason },
          await versionOf(senior, target.id),
        ),
      );
    expect(await attempt('')).toEqual([422, 'REASON_REQUIRED']);
    expect(await attempt('   ')).toEqual([422, 'REASON_REQUIRED']);
    expect(await attempt('NO_SUCH_REASON')).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect(await attempt('SESSION_SECURITY_CONCERN')).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect(await attempt('role_change')).toEqual([422, 'REASON_NOT_ACTIVE']);
    await nothingWritten(target.id);
    for (const code of ['ROLE_CHANGE', 'ASSIGNMENT_CORRECTION', 'ACCESS_REDUCTION']) {
      const other = await person();
      expect(
        outcomeOf(await proposeNow(senior, other.id, BUNDLE_IDS.finance, { reason: code })),
        code,
      ).toEqual([200, undefined]);
    }
  });

  // Break caught: a note that is not a note (a line with a number or an address, a control character, too long) written to the audit, and a note that appears in the answer.
  it('screens the note as every administrative note is, and keeps it on the event alone', async () => {
    const { senior } = await team();
    const target = await person();
    for (const note of ['Call me on 0244123456', 'two\nlines', 'x'.repeat(1001)]) {
      const refused = await proposeNow(senior, target.id, BUNDLE_IDS.finance, { note });
      expect(outcomeOf(refused), note.slice(0, 12)).toEqual([400, 'VALIDATION_FAILED']);
    }
    await nothingWritten(target.id);
  });

  // Break caught: a fixed Rider or Vendor bundle, a bundle that does not exist or the one already in force accepted; and a person who is not active proposed for.
  it('names an assignable bundle for an active person, and is refused for any other', async () => {
    const { senior } = await team();
    const target = await person();
    for (const bundle of [BUNDLE_IDS.rider, BUNDLE_IDS.vendor, randomUUID(), BUNDLE_IDS.opsStaff]) {
      expect(outcomeOf(await proposeNow(senior, target.id, bundle)), bundle).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
    await nothingWritten(target.id);
    for (const status of ['SUSPENDED', 'PENDING_APPROVAL', 'REJECTED', 'OFFBOARDED']) {
      const other = await routes.staffMember({
        primaryHubId: HUB_A,
        status,
        ...(status === 'PENDING_APPROVAL'
          ? { credentialHash: null, credentialEstablishedAt: null, approvedBy: null }
          : {}),
      });
      const response = await propose(
        senior,
        other.row.id,
        { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' },
        await versionOf(senior, other.row.id),
      );
      expect(outcomeOf(response), status).toEqual([409, 'STATE_CONFLICT']);
      await nothingWritten(other.row.id);
    }
  });

  // Break caught: a proposal for a person of another hub, for one that does not exist, or by a holder of no key (Ops Staff hold neither key and no staff.read).
  it('reaches the people of the proposer’s hubs and is refused to anyone who does not hold the key', async () => {
    const { senior, admin, ops } = await team();
    const seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
    const target = await person();
    const body = { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' };
    const version = await versionOf(senior, target.id);

    expect(outcomeOf(await propose(seniorB, target.id, body, version))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcomeOf(await propose(senior, randomUUID(), body, version))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(outcomeOf(await propose(ops, target.id, body, version))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    await nothingWritten(target.id);

    // A person with no hub is shown to an all-hub scope alone: to a hub's officer the proposal is answered as the read of that person is (the guard's own answer).
    const hubless = await person({ hub: null });
    const reading = await senior.client.get(`${STAFF}/${hubless.id}`);
    expect(reading.status).not.toBe(200);
    const refused = await propose(senior, hubless.id, body, version);
    expect(outcomeOf(refused)).toEqual(outcomeOf(reading));
    expect(outcomeOf(await proposeNow(admin, hubless.id, BUNDLE_IDS.finance))).toEqual([
      200,
      undefined,
    ]);
  });

  // Break caught (D-09-21, decided 6 December 2026): an officer who proposes a change of their own account, in any spelling of their identifier, a Platform Admin included.
  it('is never made on the proposer’s own account, whatever spelling of the identifier the address carries', async () => {
    const { senior, admin } = await team();
    for (const officer of [senior, admin]) {
      const id = officer.identity.id;
      const version = await versionOf(officer, id);
      const body = { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' };
      for (const spelled of [id.toLowerCase(), id.toUpperCase()]) {
        const refused = await propose(officer, spelled, body, version);
        expect([outcomeOf(refused), ruleOf(refused)]).toEqual([
          [409, 'STATE_CONFLICT'],
          'act_on_oneself',
        ]);
      }
      await nothingWritten(id);
    }
  });

  // Break caught: a holder of the proposing key who cannot read the version it takes (the gap of Gate PD-3R2), or a bundle that holds the key and not the read.
  it('is held only by bundles that also hold staff.read, so every holder can read the version it needs', async () => {
    const holders = await routes.rows<{ bundle_id: string; name: string }>(
      `select g.bundle_id::text, b.name from role_bundle_grant g join role_bundle b on b.id = g.bundle_id
        where g.permission_key = 'permission.bundle.assign' and g.bundle_id = any($1::uuid[]) order by b.name`,
      [Object.values(BUNDLE_IDS)],
    );
    expect(holders.map((row) => row.bundle_id).toSorted()).toEqual(
      [BUNDLE_IDS.seniorOps, BUNDLE_IDS.platformAdmin].toSorted(),
    );
    for (const holder of holders) {
      const reads = await routes.rows<{ n: string }>(
        `select count(*)::text as n from role_bundle_grant where bundle_id = $1::uuid and permission_key = 'staff.read'`,
        [holder.bundle_id],
      );
      expect(reads[0]?.n, holder.name).toBe('1');
    }
    const { senior, admin } = await team();
    const target = await person();
    for (const reader of [senior, admin]) {
      const read = await reader.client.get(bundleUrl(target.id).replace('/bundle', ''));
      expect(read.status).toBe(200);
      expect(read.header('etag')).not.toBeNull();
    }
  });
});

describe('approveBundleChange (AC-STAFFADM-18, -19, -20, -21)', () => {
  // Break caught: the proposer who decides their own change below tier P, a second Senior Ops who cannot, Ops Staff who can, or a Platform Admin who cannot decide what they proposed (and the two actors recorded apart).
  it('is another officer’s, a Platform Admin’s own proposal excepted, and Ops Staff’s never', async () => {
    const { senior, other, admin, ops } = await team();
    const target = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);

    const self = await decideNow(senior, target.id, change.id, true);
    expect(outcomeOf(self)).toEqual([422, 'SELF_APPROVAL_FORBIDDEN']);
    const selfRefusal = await decideNow(senior, target.id, change.id, false);
    expect(outcomeOf(selfRefusal)).toEqual([422, 'SELF_APPROVAL_FORBIDDEN']);
    expect(
      outcomeOf(
        await decide(
          ops,
          target.id,
          { bundle_change_id: change.id, approved: true },
          await versionOf(senior, target.id),
        ),
      ),
    ).toEqual([403, 'PERMISSION_DENIED']);
    expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);

    expect(
      outcomeOf(await decideNow(other, target.id, change.id, true, { reader: other })),
    ).toEqual([200, undefined]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);

    const chiefsTarget = await person();
    const chiefsChange = await proposed(admin, chiefsTarget.id, BUNDLE_IDS.finance);
    const decided = await decideNow(admin, chiefsTarget.id, chiefsChange.id, true);
    expect(outcomeOf(decided)).toEqual([200, undefined]);
    expect(changeOf(decided)).toMatchObject({
      state: 'APPROVED',
      proposed_by: admin.identity.id,
      approved_by: admin.identity.id,
    });
    expect(await bundleOf(routes, chiefsTarget.id)).toBe(BUNDLE_IDS.finance);
  });

  // Break caught: an approval that leaves a session standing, ends it with another reason, ends one of another person, leaves the old session working, issues the new session from the old bundle, or writes no enhanced event naming both bundles.
  it('changes the bundle and ends every session of the person with AUTHORITY_CHANGED, in one act that names both bundles', async () => {
    const { senior, other } = await team();
    const target = await person();
    const second = await signedInStaff(routes, target.staff);
    const bystander = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const before = await versionOf(other, target.id);

    const response = await decideNow(other, target.id, change.id, true, {
      note: 'Agreed with the hub manager',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(changeOf(response)).toMatchObject({
      id: change.id,
      state: 'APPROVED',
      from_role_bundle_name: 'Ops Staff',
      to_role_bundle_name: 'Finance/Reconciliation',
      proposed_by: senior.identity.id,
      approved_by: other.identity.id,
    });
    expect(changeOf(response).decided_at).not.toBeNull();
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
    expect(await versionOf(other, target.id)).not.toBe(before);

    const rows = await sessionsOf(routes, target.id);
    expect(rows.map((row) => row.termination_reason)).toEqual([
      'AUTHORITY_CHANGED',
      'AUTHORITY_CHANGED',
    ]);
    expect(await liveSessionsOf(routes, target.id)).toEqual([]);
    for (const old of [target.signed, second]) {
      const next = await old.client.get(SESSION_URL);
      expect(outcomeOf(next)).toEqual([401, 'SESSION_INVALID']);
    }
    expect((await bystander.signed.client.get(SESSION_URL)).status).toBe(200);

    // A fresh sign-in is issued from the new bundle's snapshot.
    expect((await signInAgain(routes, target.staff)).status).toBe(200);
    const fresh = await routes.rows<{ bundle_id: string }>(
      `select bundle_id::text from session where principal_id = $1 and terminated_at is null`,
      [target.id],
    );
    expect(fresh.map((row) => row.bundle_id)).toEqual([BUNDLE_IDS.finance]);

    const assigned = await bundleEventsOf(routes, target.id, 'permission.bundle.assigned');
    expect(assigned).toHaveLength(1);
    expect(assigned[0]).toMatchObject({
      enhanced: true,
      outcome: 'SUCCEEDED',
      object_type: 'BundleChange',
      object_id: change.id,
      actor_id: other.identity.id,
      previous_state: 'PROPOSED',
      resulting_state: 'APPROVED',
      note: 'Agreed with the hub manager',
      before_after: { role_bundle: { before: 'Ops Staff', after: 'Finance/Reconciliation' } },
      related_ids: {
        staff_identity_id: target.id,
        proposed_by: senior.identity.id,
        approved_by: other.identity.id,
      },
    });
    const ended = await bundleEventsOf(routes, target.id, 'auth.session.authority_revoked');
    expect(ended).toHaveLength(2);
    for (const event of ended) {
      expect(event).toMatchObject({
        enhanced: true,
        object_type: 'Session',
        related_ids: { principal_id: target.id, bundle_change_id: change.id },
      });
    }
  });

  // Break caught: a change of bundle that touches the person's trusted browsers, credential or factor (the specifications name none), or that ends sessions of a person who held none.
  it('ends the sessions and nothing else of the person: the credential and the factor stay', async () => {
    const { senior, other } = await team();
    const target = await person();
    const before = await routes.rows<{ credential_generation: string; credential_hash: string }>(
      `select credential_generation::text, encode(sha256(credential_hash::bytea), 'hex') as credential_hash from staff_identity where id = $1`,
      [target.id],
    );
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    expect(outcomeOf(await decideNow(other, target.id, change.id, true))).toEqual([200, undefined]);
    const after = await routes.rows<{ credential_generation: string; credential_hash: string }>(
      `select credential_generation::text, encode(sha256(credential_hash::bytea), 'hex') as credential_hash from staff_identity where id = $1`,
      [target.id],
    );
    expect(after).toEqual(before);
  });

  // Break caught: a Senior Ops who decides a change to or from a privileged bundle (for an approval or a refusal), a Platform Admin who cannot, and a privilege read from a name.
  it('needs a Platform Admin where either bundle is privileged: the flag is the bundle’s and never its name', async () => {
    const { senior, other, admin } = await team();

    const intoPrivileged = await person();
    // A role that needs an authenticator is given only to a person who holds one (finding 1 of the review of 6 December 2026): the tier is what this test judges.
    await withAuthenticator(routes, intoPrivileged.id);
    const up = await proposed(senior, intoPrivileged.id, BUNDLE_IDS.seniorOps);
    for (const approved of [true, false]) {
      expect(
        outcomeOf(await decideNow(other, intoPrivileged.id, up.id, approved)),
        String(approved),
      ).toEqual([403, 'INSUFFICIENT_AUTHORITY']);
    }
    expect(await bundleOf(routes, intoPrivileged.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, intoPrivileged.id))[0]?.state).toBe('PROPOSED');
    expect(outcomeOf(await decideNow(admin, intoPrivileged.id, up.id, true))).toEqual([
      200,
      undefined,
    ]);

    const outOfPrivileged = await quietPerson(BUNDLE_IDS.seniorOps);
    const down = await proposed(senior, outOfPrivileged.id, BUNDLE_IDS.opsStaff);
    expect(outcomeOf(await decideNow(other, outOfPrivileged.id, down.id, true))).toEqual([
      403,
      'INSUFFICIENT_AUTHORITY',
    ]);
    expect(outcomeOf(await decideNow(admin, outOfPrivileged.id, down.id, true))).toEqual([
      200,
      undefined,
    ]);
    expect(await bundleOf(routes, outOfPrivileged.id)).toBe(BUNDLE_IDS.opsStaff);

    // A bundle called "Senior Ops" that is not privileged needs no Platform Admin, and one called "Reports" that is privileged does.
    const plainButCalledSenior = await bundleNamed(routes, 'Senior Ops', false);
    const privilegedButHarmless = await bundleNamed(routes, 'Reports', true);
    const named = await person();
    const toPlain = await proposed(senior, named.id, plainButCalledSenior);
    expect(outcomeOf(await decideNow(other, named.id, toPlain.id, true))).toEqual([200, undefined]);
    const quiet = await person();
    await withAuthenticator(routes, quiet.id);
    const toHarmless = await proposed(senior, quiet.id, privilegedButHarmless);
    expect(outcomeOf(await decideNow(other, quiet.id, toHarmless.id, true))).toEqual([
      403,
      'INSUFFICIENT_AUTHORITY',
    ]);
    expect(outcomeOf(await decideNow(admin, quiet.id, toHarmless.id, true))).toEqual([
      200,
      undefined,
    ]);
  });

  // Break caught: a refusal that changes the bundle or a session, that leaves no record with both actors, or that keeps a later proposal from being made.
  it('refuses a proposal without changing the bundle or a session, keeps the record with both actors and lets another be proposed', async () => {
    const { senior, other } = await team();
    const target = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);

    const response = await decideNow(other, target.id, change.id, false, {
      note: 'Not this quarter',
    });

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(changeOf(response)).toMatchObject({
      id: change.id,
      state: 'REJECTED',
      proposed_by: senior.identity.id,
      approved_by: other.identity.id,
    });
    expect(changeOf(response).decided_at).not.toBeNull();
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect(await liveSessionsOf(routes, target.id)).toEqual([target.signed.sessionId]);
    expect((await target.signed.client.get(SESSION_URL)).status).toBe(200);
    const refused = await bundleEventsOf(routes, target.id, 'permission.bundle.change_refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({
      enhanced: true,
      object_id: change.id,
      actor_id: other.identity.id,
      previous_state: 'PROPOSED',
      resulting_state: 'REJECTED',
      note: 'Not this quarter',
      related_ids: {
        staff_identity_id: target.id,
        proposed_by: senior.identity.id,
        approved_by: other.identity.id,
      },
    });
    expect(
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      ),
    ).toEqual([]);

    expect(outcomeOf(await proposeNow(senior, target.id, BUNDLE_IDS.finance))).toEqual([
      200,
      undefined,
    ]);
    const history = itemsOf(await historyOf(senior, target.id));
    expect(history.map((each) => each.state)).toEqual(['PROPOSED', 'REJECTED']);
  });
});

describe('the exact proposal and the exact version (D-09-09 (e))', () => {
  // Break caught: a decision on a stale version, on a proposal that has been decided or replaced, or on one that does not exist; and a decision that names a bundle (the browser's replacement).
  it('refuses a stale version, a proposal that is no longer the open one and a bundle named by the browser, changing nothing', async () => {
    const { senior, other, admin } = await team();
    const target = await person();
    // A role that needs an authenticator is given only to a person who holds one (finding 1 of the review of 6 December 2026): the replaced proposal below is into one.
    await withAuthenticator(routes, target.id);
    const first = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const staleVersion = await versionOf(other, target.id);

    // The proposal is replaced: the first is refused and another is made.
    expect(outcomeOf(await decideNow(other, target.id, first.id, false))).toEqual([200, undefined]);
    const second = await proposed(senior, target.id, BUNDLE_IDS.seniorOps);
    expect(outcomeOf(await decideNow(admin, target.id, first.id, true))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]).toMatchObject({
      id: second.id,
      state: 'PROPOSED',
    });

    // A proposal that does not exist is the same refusal, and tells nothing.
    expect(outcomeOf(await decideNow(admin, target.id, randomUUID(), true))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);

    // The version moved since the checker read it.
    await routes.admin.query(
      `update staff_identity set full_name = 'Renamed Person' where id = $1`,
      [target.id],
    );
    expect(
      outcomeOf(
        await decide(
          admin,
          target.id,
          { bundle_change_id: second.id, approved: true },
          staleVersion,
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(
      outcomeOf(
        await decide(admin, target.id, { bundle_change_id: second.id, approved: true }, undefined),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);

    // The browser names no bundle, and no field it must not.
    const version = await versionOf(admin, target.id);
    for (const extra of [
      { to_role_bundle_id: BUNDLE_IDS.platformAdmin },
      { role_bundle_id: BUNDLE_IDS.platformAdmin },
      { from_role_bundle_id: BUNDLE_IDS.opsStaff },
    ]) {
      const refused = await decide(
        admin,
        target.id,
        { bundle_change_id: second.id, approved: true, ...extra },
        version,
      );
      expect(outcomeOf(refused), JSON.stringify(extra)).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect(outcomeOf(await decide(admin, target.id, { approved: true }, version))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcomeOf(await decide(admin, target.id, { bundle_change_id: second.id }, version)),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
  });

  // Break caught: an identifier compared as text (the contract accepts a UUID in either case, and the database reads the two as one): a bundle named in capitals refused or taken for another, a proposal named in capitals taken for none, or a person named in capitals judged another account.
  it('takes every identifier in either case: the bundle proposed, the proposal decided and the person', async () => {
    const { senior, other } = await team();
    const target = await person();
    const body = {
      to_role_bundle_id: BUNDLE_IDS.finance.toUpperCase(),
      reason_code: 'ROLE_CHANGE',
    };
    const made = await propose(
      senior,
      target.id.toUpperCase(),
      body,
      await versionOf(senior, target.id),
    );
    expect(outcomeOf(made)).toEqual([200, undefined]);
    const change = changeOf(made);
    expect(change.to_role_bundle_id).toBe(BUNDLE_IDS.finance);

    const decided = await decide(
      other,
      target.id.toUpperCase(),
      { bundle_change_id: change.id.toUpperCase(), approved: true },
      await versionOf(other, target.id),
    );
    expect(outcomeOf(decided)).toEqual([200, undefined]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
  });

  // Break caught: a retry that applies the change twice, ends sessions twice or writes the enhanced event twice; and an old session that goes on using the former permissions.
  it('is applied once: a retry is refused and ends and writes nothing more, and an old session is ended for good', async () => {
    const { senior, other } = await team();
    const target = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const version = await versionOf(other, target.id);
    const body = { bundle_change_id: change.id, approved: true };

    expect(outcomeOf(await decide(other, target.id, body, version))).toEqual([200, undefined]);
    const events = (
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      )
    ).length;
    const moved = await versionOf(other, target.id);

    // The same call again, on the same version, and on the new one.
    expect(outcomeOf(await decide(other, target.id, body, version))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await decide(other, target.id, body, moved))).toEqual([409, 'STATE_CONFLICT']);
    expect(
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      ),
    ).toHaveLength(events);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
    expect(await versionOf(other, target.id)).toBe(moved);
    expect(
      (await storedChanges(routes, target.id)).filter((row) => row.state === 'APPROVED'),
    ).toHaveLength(1);
    expect(outcomeOf(await target.signed.client.get(SESSION_URL))).toEqual([
      401,
      'SESSION_INVALID',
    ]);
  });

  // Break caught: a person who has been suspended since the checker read them, whose proposal is decided all the same.
  it('refuses a decision on a person who is no longer active', async () => {
    const { senior, other, admin } = await team();
    const target = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const version = await versionOf(other, target.id);
    expect(outcomeOf(await actNow(admin, target.id, 'suspend', suspension()))).toEqual([
      200,
      undefined,
    ]);
    expect(
      outcomeOf(
        await decide(other, target.id, { bundle_change_id: change.id, approved: true }, version),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    const fresh = await versionOf(other, target.id);
    expect(
      outcomeOf(
        await decide(other, target.id, { bundle_change_id: change.id, approved: true }, fresh),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
  });
});

describe('nobody changes their own account (D-09-21, decided 6 December 2026: refused)', () => {
  // Break caught: a decision on a change whose person is the deciding officer (a Platform Admin included), for either decision, in any spelling of their identifier.
  it('refuses a decision on one’s own change and leaves it open, the account and its sessions as they were', async () => {
    const { senior, admin } = await team();
    const other = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    // A change on the Platform Admin's own account is made by another officer (a direct write: the operation refuses to make it for oneself).
    const change = await routes.admin.query<{ id: string }>(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
       values ($1, $2, $3, $4, 'ROLE_CHANGE') returning id::text`,
      [admin.identity.id, BUNDLE_IDS.platformAdmin, BUNDLE_IDS.seniorOps, other.identity.id],
    );
    const changeId = change.rows[0]?.id ?? '';
    for (const approved of [true, false]) {
      for (const spelled of [admin.identity.id, admin.identity.id.toUpperCase()]) {
        const refused = await decide(
          admin,
          spelled,
          { bundle_change_id: changeId, approved },
          await versionOf(admin, admin.identity.id),
        );
        expect([outcomeOf(refused), ruleOf(refused)], `${String(approved)} ${spelled}`).toEqual([
          [409, 'STATE_CONFLICT'],
          'act_on_oneself',
        ]);
      }
    }
    expect((await storedChanges(routes, admin.identity.id))[0]?.state).toBe('PROPOSED');
    expect(await bundleOf(routes, admin.identity.id)).toBe(BUNDLE_IDS.platformAdmin);
    expect(await liveSessionsOf(routes, admin.identity.id)).toEqual([admin.sessionId]);
    expect(senior.identity.id).not.toBe(admin.identity.id);
  });
});

describe('the permission-review history (AC-STAFFADM-23)', () => {
  // Break caught: a history that leaves a change out, names no bundle or officer, shows a decider before a decision, carries a free text or a credential, or is not newest first.
  it('lists every proposal with its proposer, decider, both bundles by name, reason and moments, and no free text', async () => {
    const { senior, other, admin } = await team();
    const target = await person();
    const approved = await proposed(senior, target.id, BUNDLE_IDS.finance);
    expect(
      outcomeOf(
        await decideNow(other, target.id, approved.id, true, {
          note: 'A note that stays on the event',
        }),
      ),
    ).toEqual([200, undefined]);
    const refused = await proposed(senior, target.id, BUNDLE_IDS.opsStaff, other);
    expect(outcomeOf(await decideNow(other, target.id, refused.id, false))).toEqual([
      200,
      undefined,
    ]);
    const open = await proposed(admin, target.id, BUNDLE_IDS.opsStaff);

    const read = await historyOf(other, target.id);
    expect(outcomeOf(read)).toEqual([200, undefined]);
    const items = itemsOf(read);
    expect(items.map((each) => [each.id, each.state])).toEqual([
      [open.id, 'PROPOSED'],
      [refused.id, 'REJECTED'],
      [approved.id, 'APPROVED'],
    ]);
    expect(items[0]).toMatchObject({
      from_role_bundle_name: 'Finance/Reconciliation',
      to_role_bundle_name: 'Ops Staff',
      proposed_by: admin.identity.id,
      approved_by: null,
      approved_by_name: null,
      decided_at: null,
    });
    expect(items[2]).toMatchObject({
      from_role_bundle_name: 'Ops Staff',
      to_role_bundle_name: 'Finance/Reconciliation',
      proposed_by: senior.identity.id,
      proposed_by_name: senior.identity.fullName,
      approved_by: other.identity.id,
      approved_by_name: other.identity.fullName,
      reason_code: 'ROLE_CHANGE',
      reason_label: 'Role change',
    });
    for (const each of items) {
      expect(Date.parse(each.proposed_at)).not.toBeNaN();
      expect(Object.keys(each)).toHaveLength(15);
    }
    expect(read.text).not.toContain('A note that stays on the event');
    expect(read.text.toLowerCase()).not.toMatch(/password|credential|hash|token|secret/);
    // The history is read-only and never moves the person's version.
    expect(await versionOf(other, target.id)).toBe(await versionOf(admin, target.id));
  });

  // Break caught: a history of a person outside the reader's hubs, one read by Ops Staff, a Vendor or a Rider, or one that tells a person who does not exist from one outside the reader's hubs to an officer who may not know.
  it('is scoped to the reader’s hubs and refused to Ops Staff, a Vendor and a Rider', async () => {
    const { senior, ops, admin } = await team();
    const seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
    const target = await person();
    await proposed(senior, target.id, BUNDLE_IDS.finance);

    expect(outcomeOf(await historyOf(seniorB, target.id))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(outcomeOf(await historyOf(senior, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(outcomeOf(await historyOf(ops, target.id))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await vendorClient.get(changesUrl(target.id)))[1]).not.toBe(undefined);
    expect(outcomeOf(await riderClient.get(changesUrl(target.id)))[1]).not.toBe(undefined);
    expect(itemsOf(await historyOf(admin, target.id))).toHaveLength(1);

    const other = await person({ hub: HUB_B });
    const proposedElsewhere = await proposed(admin, other.id, BUNDLE_IDS.finance);
    expect(itemsOf(await historyOf(seniorB, other.id)).map((each) => each.id)).toEqual([
      proposedElsewhere.id,
    ]);
    expect(outcomeOf(await historyOf(senior, other.id))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
  });
});

describe('the decision across hubs and surfaces', () => {
  // Break caught: a decision on a person of another hub, a decision by Ops Staff, a Vendor or a Rider, or a refusal that tells an identity that exists from one that does not (to a Vendor or a Rider).
  it('reaches only the officer’s hubs, and is refused to Ops Staff, a Vendor and a Rider without telling who exists', async () => {
    const { senior, ops, admin } = await team();
    const seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
    const target = await person();
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const version = await versionOf(admin, target.id);
    const body = { bundle_change_id: change.id, approved: true };

    expect(outcomeOf(await decide(seniorB, target.id, body, version))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcomeOf(await decide(ops, target.id, body, version))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    for (const [name, client] of [
      ['a Vendor', vendorClient],
      ['a Rider', riderClient],
    ] as const) {
      const known = await client.post(approveUrl(target.id), body, {
        origin: client === vendorClient ? VENDOR_ORIGIN : undefined,
        headers: { 'if-match': version },
      });
      const unknown = await client.post(approveUrl(randomUUID()), body, {
        origin: client === vendorClient ? VENDOR_ORIGIN : undefined,
        headers: { 'if-match': version },
      });
      expect([name, known.status, codeOf(known)]).toEqual([name, unknown.status, codeOf(unknown)]);
      expect([401, 403]).toContain(known.status);
      const proposal = await client.post(
        bundleUrl(target.id),
        { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' },
        {
          origin: client === vendorClient ? VENDOR_ORIGIN : undefined,
          headers: { 'if-match': version },
        },
      );
      expect([401, 403], name).toContain(proposal.status);
    }
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]?.state).toBe('PROPOSED');
    expect(outcomeOf(await decide(admin, target.id, body, version))).toEqual([200, undefined]);
  });
});

describe('one transaction (atomicity)', () => {
  // Break caught: an approval that commits the decision, the bundle or the end of the sessions when the audit event cannot be written (the old assignment must stay in force and every session must stand).
  it('leaves the old assignment, the proposal and every session as they were when any part fails', async () => {
    const { senior, other } = await team();
    const target = await person();
    const second = await signedInStaff(routes, target.staff);
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);
    const version = await versionOf(other, target.id);

    await routes.admin.query(`
      create or replace function test_refuse_assigned_event() returns trigger language plpgsql as $$
      begin
        if new.event_code = 'permission.bundle.assigned' then raise exception 'the test refuses this event' using errcode = 'P0001'; end if;
        return new;
      end $$`);
    await routes.admin.query(
      `create trigger test_refuse_assigned before insert on audit_event for each row execute function test_refuse_assigned_event()`,
    );
    let failed: TestResponse;
    try {
      failed = await decide(
        other,
        target.id,
        { bundle_change_id: change.id, approved: true },
        version,
      );
    } finally {
      await routes.admin.query(`drop trigger test_refuse_assigned on audit_event`);
      await routes.admin.query(`drop function test_refuse_assigned_event()`);
    }

    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]).toMatchObject({
      id: change.id,
      state: 'PROPOSED',
      approved_by: null,
      decided_at: null,
    });
    expect((await liveSessionsOf(routes, target.id)).toSorted()).toEqual(
      [target.signed.sessionId, second.sessionId].toSorted(),
    );
    expect((await target.signed.client.get(SESSION_URL)).status).toBe(200);
    expect(
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      ),
    ).toEqual([]);
    expect(await versionOf(other, target.id)).toBe(version);

    // The same decision then commits whole.
    expect(
      outcomeOf(
        await decide(other, target.id, { bundle_change_id: change.id, approved: true }, version),
      ),
    ).toEqual([200, undefined]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.finance);
  });

  // Break caught: an approval that lists what it ended in an audit field (a person's sessions have no cap and the writer refuses a long list), so that a person with many sessions could not be changed and kept their access.
  it('changes a person who holds more sessions than one audit field can list, and records each session it ended', async () => {
    const { senior, other } = await team();
    const target = await person();
    await moreSessions(routes, target.id, 150);
    const change = await proposed(senior, target.id, BUNDLE_IDS.finance);

    const response = await decideNow(other, target.id, change.id, true);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(await liveSessionsOf(routes, target.id)).toEqual([]);
    const rows = await sessionsOf(routes, target.id);
    expect(rows.length).toBeGreaterThanOrEqual(151);
    expect(new Set(rows.map((row) => row.termination_reason))).toEqual(
      new Set(['AUTHORITY_CHANGED']),
    );
    const ended = await bundleEventsOf(routes, target.id, 'auth.session.authority_revoked');
    expect(ended).toHaveLength(rows.length);
    const assigned = await bundleEventsOf(routes, target.id, 'permission.bundle.assigned');
    expect(assigned[0]?.detail).toEqual({ ended_sessions: rows.length });
  }, 120_000);
});

describe('a role that needs an authenticator is given only to a person who holds one (review of 6 December 2026, finding 1)', () => {
  const PRIVILEGED = [
    ['Senior Ops', BUNDLE_IDS.seniorOps],
    ['Platform Admin', BUNDLE_IDS.platformAdmin],
  ] as const;

  // Break caught: a promotion of a person who set a password in an ordinary role into a role whose sign-in needs a second step they cannot take: the role is assigned, their sessions end, and the person can neither work nor enrol (initial setup needs a credential of generation zero, a reset needs a factor, a recovery
  // leaves the factor alone). The refusal is made at the proposal, before anything is written.
  it.each(PRIVILEGED)(
    'refuses a proposal into %s for a person with no authenticator, writing nothing and leaving the person at work',
    async (_name, bundle) => {
      const { senior } = await team();
      const target = await person();
      const sessions = await liveSessionsOf(routes, target.id);
      expect(sessions).toHaveLength(1);

      const answer = await proposeNow(senior, target.id, bundle);

      expect(outcomeOf(answer)).toEqual([409, 'STATE_CONFLICT']);
      expect(ruleOf(answer)).toBe('authenticator_required');
      await nothingWritten(target.id);
      expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
      expect(await liveSessionsOf(routes, target.id)).toEqual(sessions);
      expect((await target.signed.client.get(SESSION_URL)).status).toBe(200);
      expect(await bundleEventsOf(routes, target.id, 'permission.bundle.assign_requested')).toEqual(
        [],
      );
    },
  );

  // Break caught: a factor that was created and never proved (`PENDING`) taken for a proof.
  it('does not take a factor that was never proved for an authenticator', async () => {
    const { senior } = await team();
    const target = await person();
    await withUnprovenAuthenticator(routes, target.id);

    const answer = await proposeNow(senior, target.id, BUNDLE_IDS.seniorOps);

    expect(outcomeOf(answer)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(answer)).toBe('authenticator_required');
    await nothingWritten(target.id);
  });

  // Break caught: a rule that is asked of every proposal, so that a person with no authenticator could not be moved to a role that needs none, or one who holds a role that needs one could not be moved to another of the kind.
  it('asks for an authenticator where the role proposed needs one and nowhere else', async () => {
    const { senior } = await team();
    const ordinary = await person();
    expect(outcomeOf(await proposeNow(senior, ordinary.id, BUNDLE_IDS.finance))).toEqual([
      200,
      undefined,
    ]);

    const alreadyPrivileged = await quietPerson(BUNDLE_IDS.seniorOps);
    const lateral = await proposeNow(senior, alreadyPrivileged.id, BUNDLE_IDS.platformAdmin);
    expect(outcomeOf(lateral)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(lateral)).toBe('authenticator_required');
    const down = await proposeNow(senior, alreadyPrivileged.id, BUNDLE_IDS.opsStaff);
    expect(outcomeOf(down)).toEqual([200, undefined]);
  });

  // Break caught: a person who does hold an authenticator who cannot be promoted, or whose promotion leaves the old session working or issues the new one from the old bundle.
  it('promotes a person who holds an authenticator: the old session ends, the role is the new one and a fresh sign-in is issued from it', async () => {
    const { senior, admin } = await team();
    const target = await person();
    await withAuthenticator(routes, target.id);
    const change = await proposed(senior, target.id, BUNDLE_IDS.seniorOps);

    const decided = await decideNow(admin, target.id, change.id, true);

    expect(outcomeOf(decided)).toEqual([200, undefined]);
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.seniorOps);
    expect(await liveSessionsOf(routes, target.id)).toEqual([]);
    expect(outcomeOf(await target.signed.client.get(SESSION_URL))).toEqual([
      401,
      'SESSION_INVALID',
    ]);
    // The role needs a second step now: the password alone issues no session, and the factor the person holds is the one they prove it with.
    const again = await signInAgain(routes, target.staff);
    expect(again.status).toBe(202);
    expect(await liveSessionsOf(routes, target.id)).toEqual([]);
  });

  // Break caught: a decision that trusts the proposal's age: the authenticator the person held when the change was proposed is gone, and the approval still assigns the role and ends their sessions, so that the person is locked out. The decision judges the person as they are when it is made, before the role changes or a session ends; a refusal of the same proposal needs none.
  it('refuses a decision for a person who holds no authenticator when it is made, changing nothing, and still lets the proposal be refused', async () => {
    const { senior, admin } = await team();
    const target = await person();
    // A proposal made while an authenticator was held (arranged as the administrator, which the proposal itself would not allow now).
    await routes.admin.query(
      `insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
       values ($1, $2, $3, $4, $5)`,
      [target.id, BUNDLE_IDS.opsStaff, BUNDLE_IDS.seniorOps, senior.identity.id, ROLE_CHANGE],
    );
    const open = await openChangeOf(senior, target.id);
    const sessions = await liveSessionsOf(routes, target.id);

    const answer = await decideNow(admin, target.id, open.id, true);

    expect(outcomeOf(answer)).toEqual([409, 'STATE_CONFLICT']);
    expect(ruleOf(answer)).toBe('authenticator_required');
    expect(await bundleOf(routes, target.id)).toBe(BUNDLE_IDS.opsStaff);
    expect((await storedChanges(routes, target.id))[0]).toMatchObject({
      id: open.id,
      state: 'PROPOSED',
      approved_by: null,
    });
    expect(await liveSessionsOf(routes, target.id)).toEqual(sessions);
    expect((await target.signed.client.get(SESSION_URL)).status).toBe(200);
    expect(
      await bundleEventsOf(
        routes,
        target.id,
        'permission.bundle.assigned',
        'auth.session.authority_revoked',
      ),
    ).toEqual([]);

    expect(outcomeOf(await decideNow(admin, target.id, open.id, false))).toEqual([200, undefined]);
  });
});
