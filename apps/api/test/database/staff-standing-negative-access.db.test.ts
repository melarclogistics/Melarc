import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { renderExposition } from '../../src/platform/metrics/exposition.js';
import { parsePermissionCatalogue } from '../../src/test-support/seed-documents.js';
import { TestClient, type TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedFixedSession } from './support/http-sessions.js';
import { insertRider, insertRiderDevice, riderRow } from './support/riders.js';
import { startRecoveryRoutes, type RecoveryRoutes } from './support/recovery-routes.js';
import {
  STAFF,
  act,
  actNow,
  reasonOnly,
  suspension,
  type StaffAct,
} from './support/staff-standing.js';
import { HUB_A, HUB_B, outcomeOf, versionOf, type Actor } from './support/staff-routes.js';

/**
 * The negative access of Milestone C (SLICE-009, S9.25; `AC-STAFFADM-14`) through the real application and a real PostgreSQL: **who may do what** to a staff member's standing, and what the acts leave in the five places a secret could be found.
 *
 * - **The table of who may do what is this test's own**, derived from the permission catalogue of `contracts/permissions.md` (the holders' letters of the three keys) and from the reach of each caller's grant, and never from the policy under test: each act is
 *   accepted only for the holders of its key whose grant reaches the person's hub, and is otherwise `PERMISSION_DENIED` (not a holder) or `HUB_SCOPE_VIOLATION` (a holder of another hub).
 * - **The other surfaces**: a Vendor's session and a Rider's are refused every act, told nothing of whether the identity exists, and nothing is written.
 * - **Five surfaces, one planted secret each**: a staff member with a credential is suspended, reactivated and offboarded, with a recovery link outstanding; its answers, the audit events, the delivery queue, the application's log and the metrics hold neither the password,
 *   the hash of it, the recovery link nor the work email (the record itself, which an officer who reads staff may see, names it).
 */
const VENDOR_ORIGIN = 'http://127.0.0.1:5174';
const PERMISSIONS = readFileSync(
  resolve(import.meta.dirname, '../../../../contracts/permissions.md'),
  'utf8',
).replaceAll('\r', '');
const CATALOGUE = new Map(
  parsePermissionCatalogue(PERMISSIONS).map((row) => [row.key, row.holders]),
);

/** The act, its key and the status a person must be in for the act to start from (what an officer would have to arrange first). */
const ACTS: readonly {
  readonly which: StaffAct;
  readonly key: string;
  readonly from: string;
  readonly body: unknown;
}[] = [
  { which: 'suspend', key: 'staff.suspension.create', from: 'ACTIVE', body: suspension() },
  { which: 'reactivate', key: 'staff.suspension.lift', from: 'SUSPENDED', body: reasonOnly() },
  { which: 'offboard', key: 'staff.identity.offboard', from: 'ACTIVE', body: reasonOnly() },
];

let routes: RecoveryRoutes;
let reader: Actor;
let vendorClient: TestClient;
let riderClient: TestClient;

interface Caller {
  readonly name: string;
  /** The catalogue's letter for the bundle the caller holds (the test's own mapping), or none. */
  readonly letter: string | null;
  /** Whether the caller's grant reaches the hub of the people. */
  readonly reaches: boolean;
  readonly actor: () => Actor;
}
const callers: Caller[] = [];

beforeAll(async () => {
  routes = await startRecoveryRoutes();
  reader = await routes.actor(BUNDLE_IDS.platformAdmin, null);
  const make = async (
    name: string,
    bundle: string,
    hub: string | null,
    letter: string | null,
    reaches: boolean,
  ): Promise<void> => {
    const actor = await routes.actor(bundle, hub);
    callers.push({ name, letter, reaches, actor: () => actor });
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

const arranged = async (status: string): Promise<string> =>
  (await routes.staffMember({ primaryHubId: HUB_A, status })).row.id;
const statusOf = async (id: string): Promise<string | undefined> =>
  (
    await routes.rows<{ status: string }>(`select status from staff_identity where id = $1`, [id])
  )[0]?.status;

describe('who may do what to a staff member’s standing (AC-STAFFADM-14)', () => {
  it('is derived from the catalogue: each of the three keys has the holders the document names', () => {
    expect(CATALOGUE.get('staff.suspension.create')).toEqual(['S', 'P']);
    expect(CATALOGUE.get('staff.suspension.lift')).toEqual(['S', 'P']);
    expect(CATALOGUE.get('staff.identity.offboard')).toEqual(['S', 'P']);
  });

  // Break caught: an act accepted for a bundle the catalogue does not name as a holder (Ops Staff suspending or offboarding, Finance anything), refused to one it does, an officer of another hub accepted, or the two refusals confused (a holder of another hub is told it
  // cannot act on the hub, a non-holder that its account cannot do this).
  it.each(ACTS)(
    '$which ($key): accepted only for a holder whose grant reaches the hub',
    async ({ which, key, from, body }) => {
      const holders = CATALOGUE.get(key) ?? [];
      expect(holders.length).toBeGreaterThan(0);
      for (const caller of callers) {
        const id = await arranged(from);
        const version = await versionOf(reader, id);
        const response = await act(caller.actor(), id, which, body, version);
        const isHolder = caller.letter !== null && holders.includes(caller.letter);
        const expected: [number, string | undefined] = !isHolder
          ? [403, 'PERMISSION_DENIED']
          : !caller.reaches
            ? [403, 'HUB_SCOPE_VIOLATION']
            : [200, undefined];
        expect(outcomeOf(response), `${caller.name} on ${which}`).toEqual(expected);
        if (expected[0] !== 200)
          expect(await statusOf(id), `${caller.name} on ${which} wrote`).toBe(from);
      }
    },
  );
});

describe('the other surfaces (AC-STAFFADM-14)', () => {
  const surfaces = [
    ['a Vendor', (): TestClient => vendorClient, VENDOR_ORIGIN],
    ['a Rider', (): TestClient => riderClient, null],
  ] as const;

  // Break caught: a Vendor or a Rider that can suspend or offboard a staff member, or a refusal that tells an identity that exists from one that does not (they could then enumerate staff by trying identifiers).
  it.each(surfaces)(
    '%s is refused every act, told nothing of whether the identity exists, and writes nothing',
    async (_name, client, origin) => {
      for (const { which, body, from } of ACTS) {
        const id = await arranged(from);
        const send = (target: string) =>
          client().post(`${STAFF}/${target}/${which}`, body, {
            origin,
            headers: { 'if-match': '"x"' },
          });
        const real = await send(id);
        const absent = await send(randomUUID());
        expect(real.status, which).toBeGreaterThanOrEqual(400);
        expect(real.status, which).toBeLessThan(500);
        expect(comparable(real), which).toEqual(comparable(absent));
        expect(await statusOf(id), `${which} wrote`).toBe(from);
      }
    },
  );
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

describe('nothing secret appears at the five surfaces (AC-STAFFADM-14, GBT-U3, GBT-U5)', () => {
  // Break caught: a password, its hash, a recovery link or an address reaching an audit event, the delivery queue, the application's log or the metrics, from any of the acts; or a message queued for the person by them (nothing is sent to the person by these acts: the
  // messages that were outstanding are cancelled).
  it('leaves a planted password, its hash and a recovery link in none of the five, and queues no new message', async () => {
    const senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const staff = await routes.staffMember({ primaryHubId: HUB_A });
    const id = staff.row.id;
    expect((await routes.requestRecovery('STAFF', staff.row.workEmail)).status).toBe(202);
    const request = (await routes.requestsOf(id)).at(-1);
    const link = await routes.deliveredFor(routes.admin, request?.id ?? '');
    expect(link?.token).toBeDefined();
    const queuedBefore = Number(
      (await routes.rows<{ n: string }>(`select count(*) as n from credential_delivery_job`))[0]
        ?.n ?? 0,
    );

    const answers: string[] = [];
    for (const [which, body] of [
      ['suspend', suspension('SECURITY_BREACH', 'Shared a credential')],
      ['reactivate', reasonOnly('Reviewed')],
      ['offboard', reasonOnly('Left the company')],
    ] as const) {
      const response = await actNow(senior, id, which, body);
      expect(outcomeOf(response), which).toEqual([200, undefined]);
      answers.push(response.text);
    }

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
    // The work email is the record's to show (the answer names it); it is in no audit event, no log line, no metric and no queued job.
    for (const [surface, text] of [
      ['the audit events', events],
      ['the log', log],
      ['the metrics', metrics],
      ['the queue', queue],
    ] as const) {
      expect(text, `the work email in ${surface}`).not.toContain(staff.row.workEmail);
    }
    // Nothing is sent to the person by these acts: no message is queued, and the one that was outstanding is cancelled.
    expect(
      Number(
        (await routes.rows<{ n: string }>(`select count(*) as n from credential_delivery_job`))[0]
          ?.n ?? 0,
      ),
    ).toBe(queuedBefore);
    expect(
      await routes.rows(
        `select 1 from credential_delivery_job where principal_id = $1 and state in ('QUEUED', 'LEASED', 'RETRYABLE')`,
        [id],
      ),
    ).toEqual([]);
    expect(await statusOf(id)).toBe('OFFBOARDED');
  });
});
