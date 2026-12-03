import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  SECRET,
  startVendorRoutes,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * `createVendorOrganization` (SLICE-008 Milestone A, S8.9: `AC-VENDOR-01` and `-02`) against the real application and a real PostgreSQL: the maker's act. It makes the application
 * in `PENDING_SENIOR_OPS_REVIEW` with its account, its credential (the recovery channel, **no secret, no delivery channel**) and its allowance in one transaction, issues no grant,
 * sends nothing and returns no address; it refuses a hub outside the grant, a request that lacks a business contact or a setup-link channel (naming both members of the pair), a
 * value of the wrong shape and a field that could carry a secret, before anything is written; and it is safe to retry.
 */
const PATH = '/api/v1/vendor-organizations';
const ALPHABET = /^[2-9A-HJKMNP-Z]{8}$/;
const RECOVERY_EMAIL = 'owner@asante.example';
const RECOVERY_PHONE = '+233201234567';

let routes: VendorRoutes;
let ops: Actor;
let senior: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

interface Application {
  readonly id: string;
  readonly responsible_hub_id: string;
  readonly vendor_account_id: string;
  readonly legal_name: string;
  readonly trading_name: string | null;
  readonly contact_phone: string | null;
  readonly contact_email: string | null;
  readonly operational_status: string;
  readonly created_by: string;
  readonly created_by_name: string | null;
  readonly decided_by: string | null;
  readonly decided_by_name: string | null;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly has_recovery_phone: boolean;
  readonly has_recovery_email: boolean;
  readonly delivery_channel: string | null;
}

const request = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  responsible_hub_id: HUB_A,
  legal_name: 'Asante Fabrics Ltd',
  trading_name: 'Asante',
  contact_phone: '+233241234567',
  recovery_email: RECOVERY_EMAIL,
  recovery_phone: RECOVERY_PHONE,
  ...overrides,
});
const without = (...keys: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(request()).filter(([key]) => !keys.includes(key)));

const create = (actor: Actor, body: unknown, key: string = randomUUID()): Promise<TestResponse> =>
  actor.client.post(PATH, body, { origin: OPS, headers: { 'idempotency-key': key } });

const applicationOf = (response: TestResponse): Application => response.json() as Application;
const count = async (table: string): Promise<number> =>
  Number((await routes.rows<{ n: string }>(`select count(*) as n from ${table}`))[0]?.n ?? 0);

describe('the creation of a vendor (AC-VENDOR-01, -02)', () => {
  it('makes the application, its account, its credential and its allowance, and nothing else', async () => {
    const before = {
      grants: await count('setup_grant'),
      jobs: await count('credential_delivery_job'),
    };
    const response = await create(ops, request());
    expect(outcomeOf(response)).toEqual([200, undefined]);
    const made = applicationOf(response);
    expect(made).toMatchObject({
      responsible_hub_id: HUB_A,
      legal_name: 'Asante Fabrics Ltd',
      trading_name: 'Asante',
      contact_phone: '+233241234567',
      contact_email: null,
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
      created_by: ops.identity.id,
      created_by_name: ops.identity.fullName,
      decided_by: null,
      decided_by_name: null,
      decided_at: null,
      decision_reason: null,
      has_recovery_phone: true,
      has_recovery_email: true,
      delivery_channel: null,
    });
    // The answer is the application and says no address: neither recovery value is in it.
    expect(response.text).not.toContain(RECOVERY_EMAIL);
    expect(response.text).not.toContain(RECOVERY_PHONE);

    const [account] = await routes.rows<{ account_identifier: string; status: string }>(
      `select account_identifier, status from vendor_account where id = $1 and vendor_organization_id = $2`,
      [made.vendor_account_id, made.id],
    );
    expect(account?.status).toBe('ACTIVE');
    expect(account?.account_identifier).toMatch(ALPHABET);
    const [credential] = await routes.rows(
      `select secret_hash, credential_established_at, credential_generation::int as generation, failed_attempt_count, locked_until, delivery_channel, recovery_phone, recovery_email
         from vendor_credential where vendor_account_id = $1`,
      [made.vendor_account_id],
    );
    expect(credential).toEqual({
      secret_hash: null,
      credential_established_at: null,
      generation: 0,
      failed_attempt_count: 0,
      locked_until: null,
      delivery_channel: null,
      recovery_phone: RECOVERY_PHONE,
      recovery_email: RECOVERY_EMAIL,
    });
    expect(
      await routes.rows(
        `select state, decided_by, decided_at, reason from vendor_account_allowance where vendor_organization_id = $1`,
        [made.id],
      ),
    ).toEqual([
      { state: 'DISABLED_PREPAYMENT_ONLY', decided_by: null, decided_at: null, reason: null },
    ]);
    // No setup grant and no message: nothing reaches the vendor before an approver approves.
    expect(await count('setup_grant')).toBe(before.grants);
    expect(await count('credential_delivery_job')).toBe(before.jobs);
    expect(
      await routes.rows(`select 1 from setup_grant where principal_id = $1`, [
        made.vendor_account_id,
      ]),
    ).toEqual([]);
  });

  it('records the maker, once, with the facts of the act and no address', async () => {
    const made = applicationOf(await create(senior, request()));
    const events = await routes.rows<{
      event_code: string;
      actor_id: string;
      responsible_hub_id: string;
      vendor_organization_id: string;
      resulting_state: string;
      outcome: string;
      enhanced: boolean;
      related_ids: unknown;
      detail: unknown;
    }>(
      `select event_code, actor_id, responsible_hub_id, vendor_organization_id, resulting_state, outcome, enhanced, related_ids, detail
         from audit_event where object_id = $1 order by occurred_at`,
      [made.id],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_code: 'vendor.organization.created',
      actor_id: senior.identity.id,
      responsible_hub_id: HUB_A,
      vendor_organization_id: made.id,
      resulting_state: 'PENDING_SENIOR_OPS_REVIEW',
      outcome: 'SUCCEEDED',
      enhanced: false,
    });
    const text = JSON.stringify(events);
    expect(text).not.toContain(RECOVERY_EMAIL);
    expect(text).not.toContain(RECOVERY_PHONE);
    expect(text).not.toContain('+233241234567');
  });

  it('lets a Senior Ops and a Platform Admin make a vendor, a Platform Admin in any hub', async () => {
    expect(outcomeOf(await create(senior, request()))[0]).toBe(200);
    expect(outcomeOf(await create(admin, request({ responsible_hub_id: HUB_B })))[0]).toBe(200);
    expect(outcomeOf(await create(admin, request({ responsible_hub_id: HUB_A })))[0]).toBe(200);
  });

  it('accepts a business email with a setup-link phone alone, and a trading name that is left out', async () => {
    const response = await create(ops, {
      responsible_hub_id: HUB_A,
      legal_name: 'Kofi Traders',
      contact_email: 'kofi@traders.example',
      recovery_phone: RECOVERY_PHONE,
    });
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(applicationOf(response)).toMatchObject({
      trading_name: null,
      contact_phone: null,
      contact_email: 'kofi@traders.example',
      has_recovery_phone: true,
      has_recovery_email: false,
    });
  });

  // Break caught: two applications made with one identifier, or an identifier outside the alphabet.
  it('draws a different identifier for each account, from the alphabet of the standard', async () => {
    const identifiers = new Set<string>();
    for (let index = 0; index < 6; index += 1) {
      const made = applicationOf(await create(ops, request()));
      const [account] = await routes.rows<{ account_identifier: string }>(
        `select account_identifier from vendor_account where id = $1`,
        [made.vendor_account_id],
      );
      identifiers.add(account?.account_identifier ?? '');
    }
    expect(identifiers.size).toBe(6);
    for (const identifier of identifiers) expect(identifier).toMatch(ALPHABET);
  });
});

describe('what is refused before anything is written', () => {
  const refused = async (
    actor: Actor,
    body: unknown,
  ): Promise<[number, string | undefined, number]> => {
    const before = await count('vendor_organization');
    const response = await create(actor, body);
    return [...outcomeOf(response), (await count('vendor_organization')) - before] as [
      number,
      string | undefined,
      number,
    ];
  };
  const places = async (body: unknown): Promise<string[]> => {
    const response = await create(ops, body);
    const details = (
      response.json() as { details?: { violations?: { pointer: string; rule: string }[] } }
    ).details;
    return (details?.violations ?? []).map((each) => `${each.pointer}:${each.rule}`).toSorted();
  };

  // Break caught: the database's own check answering (a 500) for a request with no business contact, and a refusal that does not say what is missing.
  it('refuses a request with no business contact, and names both members of the pair', async () => {
    expect(await refused(ops, without('contact_phone'))).toEqual([400, 'VALIDATION_FAILED', 0]);
    expect(await places(without('contact_phone'))).toEqual([
      '/contact_email:required',
      '/contact_phone:required',
    ]);
  });

  it('refuses a request with no setup-link channel, and names both members of the pair', async () => {
    const body = without('recovery_email', 'recovery_phone');
    expect(await refused(ops, body)).toEqual([400, 'VALIDATION_FAILED', 0]);
    expect(await places(body)).toEqual(['/recovery_email:required', '/recovery_phone:required']);
  });

  it('refuses a request with neither, naming all four members, and with both rules apart', async () => {
    const body = { responsible_hub_id: HUB_A, legal_name: 'Asante Fabrics Ltd' };
    expect(await refused(ops, body)).toEqual([400, 'VALIDATION_FAILED', 0]);
    expect(await places(body)).toEqual([
      '/contact_email:required',
      '/contact_phone:required',
      '/recovery_email:required',
      '/recovery_phone:required',
    ]);
  });

  // Break caught: a number or an address the setup link could never reach reaching the table, which would hold the application pending for ever.
  it.each([
    ['recovery_phone', '0201234567'],
    ['recovery_phone', '+23312'],
    ['recovery_email', 'no-at-sign'],
    ['recovery_email', 'two words@asante.example'],
    ['contact_phone', '024 123 4567'],
    ['contact_email', '@asante.example'],
  ])('refuses %s of %j, naming it', async (field, value) => {
    const body = request({ [field]: value });
    expect(await refused(ops, body)).toEqual([400, 'VALIDATION_FAILED', 0]);
    expect((await places(body)).some((place) => place.startsWith(`/${field}:`))).toBe(true);
  });

  it('refuses a blank name and one with a control character, naming it', async () => {
    expect(await refused(ops, request({ legal_name: '   ' }))).toEqual([
      400,
      'VALIDATION_FAILED',
      0,
    ]);
    expect(await refused(ops, request({ legal_name: 'Asante\nFabrics' }))).toEqual([
      400,
      'VALIDATION_FAILED',
      0,
    ]);
    expect(await places(request({ legal_name: 'Asante\u0000Fabrics' }))).toContain(
      '/legal_name:format',
    );
    expect(
      await refused(ops, request({ trading_name: String.fromCodePoint(0x202e) + 'evil' })),
    ).toEqual([400, 'VALIDATION_FAILED', 0]);
  });

  // Break caught (MSC-DEC-265): a request with a member that carries a secret, a status or a chosen channel being accepted and ignored.
  it('has no member for a secret, a password, a status or a delivery channel, and refuses one', async () => {
    for (const field of [
      'secret',
      'password',
      'operational_status',
      'status',
      'delivery_channel',
      'created_by',
    ]) {
      expect(await refused(ops, request({ [field]: 'x' }))).toEqual([400, 'VALIDATION_FAILED', 0]);
    }
  });

  // Break caught: a vendor placed in a hub the officer does not act in, or the all-hub grant of a Platform Admin being ignored.
  it('refuses a hub outside the grant of the officer: HUB_SCOPE_VIOLATION', async () => {
    expect(await refused(ops, request({ responsible_hub_id: HUB_B }))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
      0,
    ]);
    expect(await refused(senior, request({ responsible_hub_id: HUB_B }))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
      0,
    ]);
  });

  it('refuses a hub that does not exist for an all-hub grant, as a request that is not valid', async () => {
    expect(await refused(admin, request({ responsible_hub_id: randomUUID() }))).toEqual([
      400,
      'VALIDATION_FAILED',
      0,
    ]);
  });

  // Break caught: the validation of the hub's scope coming after a write, or a refusal that tells an officer of a hub they may not know.
  it('judges the shape before the hub: a request that is not valid for a hub outside the grant is not valid', async () => {
    expect(
      await refused(ops, request({ responsible_hub_id: HUB_B, recovery_phone: '0201234567' })),
    ).toEqual([400, 'VALIDATION_FAILED', 0]);
  });
});

describe('a retry (Idempotency-Key)', () => {
  // Break caught: a lost answer sent again making a second vendor.
  it('answers the first answer again, and makes one vendor however many times it is sent', async () => {
    const key = randomUUID();
    const before = await count('vendor_organization');
    const first = await create(ops, request(), key);
    const second = await create(ops, request(), key);
    const third = await create(ops, request(), key);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(third.json()).toEqual(first.json());
    expect((await count('vendor_organization')) - before).toBe(1);
    expect(
      await routes.rows(
        `select 1 from audit_event where object_id = $1 and event_code = 'vendor.organization.created'`,
        [applicationOf(first).id],
      ),
    ).toHaveLength(1);
  });

  it('refuses the key of another request: IDEMPOTENCY_KEY_CONFLICT, and writes nothing', async () => {
    const key = randomUUID();
    await create(ops, request(), key);
    const before = await count('vendor_organization');
    const other = await create(ops, request({ legal_name: 'Another Ltd' }), key);
    expect(outcomeOf(other)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await count('vendor_organization')).toBe(before);
  });

  it('is keyed by the officer: another officer with the same key makes another vendor', async () => {
    const key = randomUUID();
    const mine = applicationOf(await create(ops, request(), key));
    const theirs = applicationOf(await create(senior, request(), key));
    expect(theirs.id).not.toBe(mine.id);
  });

  it('refuses a request with no key, or one the store would refuse, as a request that is not valid', async () => {
    const before = await count('vendor_organization');
    const none = await ops.client.post(PATH, request(), { origin: OPS });
    expect(outcomeOf(none)).toEqual([400, 'VALIDATION_FAILED']);
    expect(await create(ops, request(), 'x'.repeat(200))).toMatchObject({ status: 400 });
    expect(await count('vendor_organization')).toBe(before);
  });
});

describe('who may make a vendor (the five surfaces)', () => {
  // Break caught: each surface that should refuse answering something else, or the database being written before the refusal.
  it('refuses a caller with no session', async () => {
    const response = await routes.browser().post(PATH, request(), {
      headers: { 'idempotency-key': randomUUID() },
      origin: 'http://127.0.0.1:5173',
    });
    expect(response.status).toBe(401);
  });

  it('refuses a staff session that holds the key to read vendors and not to make one', async () => {
    const finance = await routes.actor(BUNDLE_IDS.finance, null);
    const before = await count('vendor_organization');
    expect(outcomeOf(await create(finance, request()))).toEqual([403, 'PERMISSION_DENIED']);
    expect(await count('vendor_organization')).toBe(before);
  });

  it('refuses a vendor session, which holds no key of this surface', async () => {
    const arranged = await routes.vendor();
    const browser = routes.browser(arranged.device.credential.token);
    const signedIn = await routes.signIn(browser, arranged.row.accountIdentifier, SECRET);
    expect(signedIn.status).toBe(200);
    const before = await count('vendor_organization');
    const response = await browser.post(PATH, request(), {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect([401, 403]).toContain(response.status);
    expect(await count('vendor_organization')).toBe(before);
  });

  it('refuses a request without the synchronizer token', async () => {
    const before = await count('vendor_organization');
    // A client that presents the session and no token: the wrapper of an actor would add its own.
    const bare = routes.kit.client.fork();
    const response = await bare.post(PATH, request(), {
      origin: OPS,
      headers: { 'idempotency-key': randomUUID(), cookie: `melarc_session=${ops.token}` },
      csrf: 'omit',
    });
    expect(outcomeOf(response)).toEqual([403, 'CSRF_VALIDATION_FAILED']);
    expect(await count('vendor_organization')).toBe(before);
  });
});
