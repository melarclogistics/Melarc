import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { renderExposition } from '../../src/platform/metrics/exposition.js';
import { parsePermissionCatalogue } from '../../src/test-support/seed-documents.js';
import { TestClient, type TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  approveUrl,
  bundleOf,
  bundleUrl,
  changesUrl,
  decideNow,
  historyOf,
  itemsOf,
  propose,
  proposed,
  storedChanges,
} from './support/bundle-change.js';
import { arrangedFixedSession } from './support/http-sessions.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import { insertRider, insertRiderDevice, riderRow } from './support/riders.js';
import { HUB_A, HUB_B, outcomeOf, versionOf, type Actor } from './support/staff-routes.js';

/**
 * The negative access of Milestone D (SLICE-009, S9.32; `AC-STAFFADM-16` to `-24`) through the real application and a real PostgreSQL: **who may do what** to a staff member's bundle, who may read the history of it, and what the three operations leave in the five places a
 * secret could be found. Milestones A to C each have the same file (`rider-onboarding-negative-access`, `rider-standing-negative-access`, `staff-standing-negative-access`); this is the fourth, so that the five surfaces are held for every act of the slice.
 *
 * - **The table of who may do what is this test's own**, derived from the permission catalogue of `contracts/permissions.md` (the holders' letters of `permission.bundle.assign`, `permission.bundle.approve` and `staff.read`) and from the reach of each caller's grant, and never from
 *   the policy under test: a proposal, a decision and a read of the history are each accepted only for the holders of the key whose grant reaches the person's hub, and are otherwise `PERMISSION_DENIED` (not a holder) or `HUB_SCOPE_VIOLATION` (a holder of another hub).
 * - **The other surfaces**: a Vendor's session and a Rider's are refused all three operations, told nothing of whether the identity exists, and nothing is written.
 * - **Five surfaces, one planted secret each**: a staff member with a credential and a recovery link outstanding has a change proposed, approved and refused, with a note on each; the answers, the history, the audit events, the delivery queue, the application's log and the metrics hold
 *   neither the password, the hash of it, the recovery link nor the work email, and **the notes appear in the audit events and nowhere else** (the finder is shown to see: the audit event of each act carries its note).
 */
const VENDOR_ORIGIN = 'https://vendor.melarc.example';
const PERMISSIONS = readFileSync(
  resolve(import.meta.dirname, '../../../../contracts/permissions.md'),
  'utf8',
).replaceAll('\r', '');
const CATALOGUE = new Map(
  parsePermissionCatalogue(PERMISSIONS).map((row) => [row.key, row.holders]),
);

let routes: RecoveryRoutes;
let reader: Actor;
let maker: Actor;
let vendorClient: TestClient;
let riderClient: TestClient;

interface Caller {
  readonly name: string;
  /** The catalogue's letter for the bundle the caller holds (the test's own mapping), or none. */
  readonly letter: string | null;
  /** Whether the caller's grant reaches the hub of the people. */
  readonly reaches: boolean;
  readonly actor: Actor;
}
const callers: Caller[] = [];

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  reader = await routes.actor(BUNDLE_IDS.platformAdmin, null);
  maker = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  const make = async (
    name: string,
    bundle: string,
    hub: string | null,
    letter: string | null,
    reaches: boolean,
  ): Promise<void> => {
    callers.push({ name, letter, reaches, actor: await routes.actor(bundle, hub) });
  };
  await make('Ops Staff of the hub', BUNDLE_IDS.opsStaff, HUB_A, 'A', true);
  await make('Senior Ops of the hub', BUNDLE_IDS.seniorOps, HUB_A, 'S', true);
  await make('a Platform Admin', BUNDLE_IDS.platformAdmin, null, 'P', true);
  await make('Senior Ops of another hub', BUNDLE_IDS.seniorOps, HUB_B, 'S', false);
  await make('Ops Staff of another hub', BUNDLE_IDS.opsStaff, HUB_B, 'A', false);
  await make('a Finance user', BUNDLE_IDS.finance, HUB_A, null, true);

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
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/** An Ops Staff member of the first hub, who has not signed in (a change of bundle does not need a session of the person's). */
const arranged = async (): Promise<string> =>
  (await routes.staffMember({ primaryHubId: HUB_A, roleBundleId: BUNDLE_IDS.opsStaff })).row.id;

/** What a refusal of a caller is, by the table of who may do what: not a holder, a holder of another hub, or accepted. */
const expectedFor = (caller: Caller, holders: readonly string[]): [number, string | undefined] => {
  const isHolder = caller.letter !== null && holders.includes(caller.letter);
  return !isHolder
    ? [403, 'PERMISSION_DENIED']
    : !caller.reaches
      ? [403, 'HUB_SCOPE_VIOLATION']
      : [200, undefined];
};

describe('who may do what to a staff member’s bundle (AC-STAFFADM-24, -23, -19)', () => {
  it('is derived from the catalogue: each of the three keys has the holders the document names', () => {
    expect(CATALOGUE.get('permission.bundle.assign')).toEqual(['S', 'P']);
    expect(CATALOGUE.get('permission.bundle.approve')).toEqual(['S', 'P']);
    expect(CATALOGUE.get('staff.read')).toEqual(['S', 'P']);
  });

  // Break caught: a proposal accepted for a bundle the catalogue does not name as a holder (Ops Staff, Finance), refused to one it does, an officer of another hub accepted, or the two refusals confused; and a refusal that writes a change.
  it('proposeBundleChange: accepted only for a holder of the key whose grant reaches the hub', async () => {
    const holders = CATALOGUE.get('permission.bundle.assign') ?? [];
    expect(holders.length).toBeGreaterThan(0);
    for (const caller of callers) {
      const id = await arranged();
      const response = await propose(
        caller.actor,
        id,
        { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' },
        await versionOf(reader, id),
      );
      const expected = expectedFor(caller, holders);
      expect(outcomeOf(response), `${caller.name} proposing`).toEqual(expected);
      expect((await storedChanges(routes, id)).length, `${caller.name} wrote`).toBe(
        expected[0] === 200 ? 1 : 0,
      );
    }
  });

  // Break caught: a decision accepted for a bundle the catalogue does not name (Ops Staff, Finance), refused to a holder, an officer of another hub accepted, the two refusals confused, or a refusal that changes the bundle or the change.
  it('approveBundleChange: accepted only for a holder of the key whose grant reaches the hub', async () => {
    const holders = CATALOGUE.get('permission.bundle.approve') ?? [];
    expect(holders.length).toBeGreaterThan(0);
    for (const caller of callers) {
      const id = await arranged();
      const change = await proposed(maker, id, BUNDLE_IDS.finance, reader);
      const response = await decideNow(caller.actor, id, change.id, true, { reader });
      const expected = expectedFor(caller, holders);
      expect(outcomeOf(response), `${caller.name} deciding`).toEqual(expected);
      const stored = await storedChanges(routes, id);
      expect(
        stored.map((each) => each.state),
        `${caller.name} left`,
      ).toEqual(expected[0] === 200 ? ['APPROVED'] : ['PROPOSED']);
      expect(await bundleOf(routes, id), `${caller.name} moved the bundle`).toBe(
        expected[0] === 200 ? BUNDLE_IDS.finance : BUNDLE_IDS.opsStaff,
      );
    }
  });

  // Break caught: a history read by a caller who does not hold `staff.read` (Ops Staff, Finance), or by an officer of another hub, or one that confuses the two refusals.
  it('listStaffBundleChanges: read only by a holder of staff.read whose grant reaches the hub', async () => {
    const holders = CATALOGUE.get('staff.read') ?? [];
    expect(holders.length).toBeGreaterThan(0);
    const id = await arranged();
    const change = await proposed(maker, id, BUNDLE_IDS.finance, reader);
    for (const caller of callers) {
      const response = await historyOf(caller.actor, id);
      const expected = expectedFor(caller, holders);
      expect(outcomeOf(response), `${caller.name} reading`).toEqual(expected);
      if (expected[0] === 200)
        expect(itemsOf(response).map((each) => each.id)).toEqual([change.id]);
    }
  });
});

/** What an answer is made of, without the request's own identifiers: the status, the code and the shape of the body. */
const comparable = (response: TestResponse): unknown => ({
  status: response.status,
  body: JSON.parse(
    JSON.stringify(response.json()).replaceAll(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      'ID',
    ),
  ) as unknown,
});

describe('the other surfaces (AC-STAFFADM-24, -23)', () => {
  const surfaces = [
    ['a Vendor', (): TestClient => vendorClient, VENDOR_ORIGIN],
    ['a Rider', (): TestClient => riderClient, null],
  ] as const;

  // Break caught: a Vendor or a Rider that can propose, decide or read the history of a staff member's bundle, or a refusal that tells an identity that exists from one that does not (they could then enumerate staff by trying identifiers); or a change written.
  it.each(surfaces)(
    '%s is refused all three operations, told nothing of whether the identity exists, and writes nothing',
    async (_name, client, origin) => {
      const id = await arranged();
      const change = await proposed(maker, id, BUNDLE_IDS.finance, reader);
      const calls: readonly [string, (target: string) => Promise<TestResponse>][] = [
        [
          'proposeBundleChange',
          (target) =>
            client().post(
              bundleUrl(target),
              { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE' },
              { origin, headers: { 'if-match': '"x"' } },
            ),
        ],
        [
          'approveBundleChange',
          (target) =>
            client().post(
              approveUrl(target),
              { bundle_change_id: change.id, approved: true },
              { origin, headers: { 'if-match': '"x"' } },
            ),
        ],
        ['listStaffBundleChanges', (target) => client().get(changesUrl(target))],
      ];
      for (const [operation, send] of calls) {
        const real = await send(id);
        const absent = await send(randomUUID());
        expect(real.status, operation).toBeGreaterThanOrEqual(400);
        expect(real.status, operation).toBeLessThan(500);
        expect(comparable(real), operation).toEqual(comparable(absent));
      }
      // Nothing was written: the one proposal is as the officer made it and the bundle is the one in force.
      expect((await storedChanges(routes, id)).map((each) => each.state)).toEqual(['PROPOSED']);
      expect(await bundleOf(routes, id)).toBe(BUNDLE_IDS.opsStaff);
    },
  );
});

describe('nothing secret appears at the five surfaces (AC-STAFFADM-16, -19, -21, GBT-U3, GBT-U5)', () => {
  const NOTE_PROPOSED = 'Moving to the reconciliation desk, agreed 4f1a-NOTE-A';
  const NOTE_APPROVED = 'Checked with the hub lead 9c2b-NOTE-B';
  const NOTE_REFUSED = 'Not needed on the rota this month 7d3e-NOTE-C';

  // Break caught: a password, its hash, a recovery link or an address reaching an answer, the history, an audit event, the delivery queue, the application's log or the metrics, from any of the three operations; a note reaching anywhere but the audit event of its act (the history carries none); or a
  // message queued for the person by them (nothing is sent to the person by these acts).
  it('leaves a planted password, its hash and a recovery link in none of the five, keeps each note in the audit event of its act and nowhere else, and queues no message', async () => {
    const staff = await routes.staffMember({
      primaryHubId: HUB_A,
      roleBundleId: BUNDLE_IDS.opsStaff,
    });
    const id = staff.row.id;
    expect((await routes.requestRecovery('STAFF', staff.row.workEmail)).status).toBe(202);
    const request = (await routes.requestsOf(id)).at(-1);
    const link = await routes.deliveredFor(routes.admin, request?.id ?? '');
    expect(link?.token).toBeDefined();
    const queuedBefore = Number(
      (await routes.rows<{ n: string }>(`select count(*) as n from credential_delivery_job`))[0]
        ?.n ?? 0,
    );

    const checker = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    const answers: string[] = [];
    // A change proposed with a note and approved with another.
    const first = await propose(
      maker,
      id,
      { to_role_bundle_id: BUNDLE_IDS.finance, reason_code: 'ROLE_CHANGE', note: NOTE_PROPOSED },
      await versionOf(reader, id),
    );
    expect(outcomeOf(first)).toEqual([200, undefined]);
    answers.push(first.text);
    const approved = await decideNow(checker, id, (first.json() as { id: string }).id, true, {
      note: NOTE_APPROVED,
      reader,
    });
    expect(outcomeOf(approved)).toEqual([200, undefined]);
    answers.push(approved.text);
    // Another proposed with no note and refused with one.
    const second = await propose(
      maker,
      id,
      { to_role_bundle_id: BUNDLE_IDS.opsStaff, reason_code: 'ASSIGNMENT_CORRECTION' },
      await versionOf(reader, id),
    );
    expect(outcomeOf(second)).toEqual([200, undefined]);
    answers.push(second.text);
    const refused = await decideNow(checker, id, (second.json() as { id: string }).id, false, {
      note: NOTE_REFUSED,
      reader,
    });
    expect(outcomeOf(refused)).toEqual([200, undefined]);
    answers.push(refused.text);
    // The history, read by the officers who may read it.
    for (const officer of [reader, maker]) answers.push((await historyOf(officer, id)).text);

    const events =
      (
        await routes.rows<{ t: string }>(
          `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a`,
        )
      )[0]?.t ?? '';
    const log = routes.kit.app.logs.text();
    const metrics = renderExposition(routes.metrics.snapshot(), []);
    const queue =
      (
        await routes.rows<{ t: string }>(
          `select coalesce(string_agg(j::text, ' '), '') as t from credential_delivery_job j`,
        )
      )[0]?.t ?? '';

    const secrets = [
      ['the password', staff.password],
      ['the hash of the password', staff.row.credentialHash ?? ''],
      ['the recovery link', link?.token ?? ''],
    ] as const;
    for (const [name, secret] of secrets) {
      expect(secret, name).not.toBe('');
      for (const [surface, text] of [
        ['the answers', answers.join(' ')],
        ['the audit events', events],
        ['the log', log],
        ['the metrics', metrics],
        ['the queue', queue],
      ] as const) {
        expect(text, `${name} in ${surface}`).not.toContain(secret);
      }
    }
    // The work email is the record's to show; it is in no audit event, no log line, no metric and no queued job.
    for (const [surface, text] of [
      ['the audit events', events],
      ['the log', log],
      ['the metrics', metrics],
      ['the queue', queue],
    ] as const) {
      expect(text, `the work email in ${surface}`).not.toContain(staff.row.workEmail);
    }

    // The finder sees: each note is in the audit event of its act, and in nothing else (the answers and the history carry no note).
    for (const note of [NOTE_PROPOSED, NOTE_APPROVED, NOTE_REFUSED]) {
      expect(events, `${note} in the audit events`).toContain(note);
      for (const [surface, text] of [
        ['the answers and the history', answers.join(' ')],
        ['the log', log],
        ['the metrics', metrics],
        ['the queue', queue],
      ] as const) {
        expect(text, `${note} in ${surface}`).not.toContain(note);
      }
    }

    // Nothing is sent to the person by these acts: no message is queued.
    expect(
      Number(
        (await routes.rows<{ n: string }>(`select count(*) as n from credential_delivery_job`))[0]
          ?.n ?? 0,
      ),
    ).toBe(queuedBefore);
  });
});
