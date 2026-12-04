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
import { insertVendor, vendorRow } from './support/vendors.js';

/**
 * `listVendorOrganizations` and `getVendorOrganization` (SLICE-008 Milestone A, S8.10: `AC-VENDOR-05`, readable through `vendor.read`) against the real application and a real PostgreSQL.
 * The application is read **from the server**, so that a second officer in a new session finds the same record, its maker and the version a decision takes; at the caller's scope
 * (a hub's staff see their hubs, an all-hub grant sees every hub; a record of another hub is told as `getVendorAccount` tells it); oldest first, in pages; a rejected record stays
 * readable with its reason; and **no address, no secret and no link is in any answer**. The account reads say the organisation's standing apart from the account's own.
 */
const PATH = '/api/v1/vendor-organizations';
const ETAG = /^"[A-Za-z0-9_-]{43}"$/;
const RECOVERY_EMAIL = 'owner@asante.example';
const RECOVERY_PHONE = '+233201234567';

let routes: VendorRoutes;
let opsA: Actor;
let seniorA: Actor;
let seniorB: Actor;
let admin: Actor;
let finance: Actor;
let appA1: Application;
let appA2: Application;
let appB: Application;

interface Application {
  readonly id: string;
  readonly responsible_hub_id: string;
  readonly vendor_account_id: string;
  readonly legal_name: string;
  readonly trading_name: string | null;
  readonly contact_phone: string | null;
  readonly operational_status: string;
  readonly created_by: string;
  readonly created_by_name: string | null;
  readonly created_at: string;
  readonly decided_by: string | null;
  readonly decided_by_name: string | null;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly has_recovery_phone: boolean;
  readonly has_recovery_email: boolean;
  readonly delivery_channel: string | null;
}

const body = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  responsible_hub_id: HUB_A,
  legal_name: 'Asante Fabrics Ltd',
  trading_name: 'Asante',
  contact_phone: '+233241234567',
  recovery_email: RECOVERY_EMAIL,
  recovery_phone: RECOVERY_PHONE,
  ...overrides,
});

const create = async (
  actor: Actor,
  overrides: Record<string, unknown> = {},
): Promise<Application> => {
  const response = await actor.client.post(PATH, body(overrides), {
    origin: OPS,
    headers: { 'idempotency-key': randomUUID() },
  });
  expect(response.status).toBe(200);
  return response.json() as Application;
};

beforeAll(async () => {
  routes = await startVendorRoutes();
  opsA = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
  finance = await routes.actor(BUNDLE_IDS.finance, null);
  appA1 = await create(opsA, { legal_name: 'Alpha Traders Ltd', trading_name: 'Alpha' });
  appA2 = await create(seniorA, { legal_name: 'Beta Textiles Ltd', trading_name: undefined });
  appB = await create(admin, { responsible_hub_id: HUB_B, legal_name: 'Gamma Goods Ltd' });
});

afterAll(async () => {
  await routes.stop();
});

const read = (actor: Actor, id: string): Promise<TestResponse> => actor.client.get(`${PATH}/${id}`);
const list = (actor: Actor, query = ''): Promise<TestResponse> =>
  actor.client.get(`${PATH}${query}`);
const page = (response: TestResponse): { items: Application[]; next_page_token: string | null } =>
  response.json() as { items: Application[]; next_page_token: string | null };
const accountIdentifierOf = async (application: Application): Promise<string> =>
  (
    await routes.rows<{ account_identifier: string }>(
      `select account_identifier from vendor_account where id = $1`,
      [application.vendor_account_id],
    )
  )[0]?.account_identifier ?? '';

describe('the record of an application (getVendorOrganization)', () => {
  // Break caught (AC-VENDOR-05): an application that can be read only by the officer who made it, in the browser that made it, or whose version the page cannot take.
  it('is read by a second officer in a new session: the same application, its maker, and the version a decision takes', async () => {
    const second = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const first = await read(seniorA, appA1.id);
    const again = await read(second, appA1.id);
    expect(outcomeOf(first)).toEqual([200, undefined]);
    expect(outcomeOf(again)).toEqual([200, undefined]);
    expect(first.json()).toEqual(appA1);
    expect(again.json()).toEqual(appA1);
    expect(first.header('etag')).toMatch(ETAG);
    expect(again.header('etag')).toBe(first.header('etag'));
    expect(first.json()).toMatchObject({
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
      created_by: opsA.identity.id,
      created_by_name: opsA.identity.fullName,
      decided_by: null,
      decided_by_name: null,
      has_recovery_phone: true,
      has_recovery_email: true,
      delivery_channel: null,
    });
  });

  // Break caught: a version that does not move when the application does, so that a decision is made on a record that is no longer the one that was read.
  it('moves its version when the application moves, and names the decider', async () => {
    const application = await create(opsA, { legal_name: 'Moving Ltd' });
    const before = (await read(seniorA, application.id)).header('etag');
    await routes.admin.query(
      `update vendor_credential set delivery_channel = 'EMAIL' where vendor_account_id = $1`,
      [application.vendor_account_id],
    );
    await routes.admin.query(
      `update vendor_organization set operational_status = 'ACTIVE', decided_by = $2, decided_at = now() where id = $1`,
      [application.id, seniorA.identity.id],
    );
    const after = await read(opsA, application.id);
    expect(after.header('etag')).toMatch(ETAG);
    expect(after.header('etag')).not.toBe(before);
    expect(after.json()).toMatchObject({
      operational_status: 'ACTIVE',
      decided_by: seniorA.identity.id,
      decided_by_name: seniorA.identity.fullName,
      delivery_channel: 'EMAIL',
    });
    expect((after.json() as Application).decided_at).not.toBeNull();
  });

  it('keeps the version for a sign-in and a rehash: nothing of the credential is in it', async () => {
    const before = await read(seniorA, appA2.id);
    await routes.admin.query(
      `update vendor_credential set failed_attempt_count = 3, locked_until = now() + interval '5 minutes' where vendor_account_id = $1`,
      [appA2.vendor_account_id],
    );
    const after = await read(seniorA, appA2.id);
    expect(after.header('etag')).toBe(before.header('etag'));
  });

  // Break caught: a rejected application disappearing from view, or its reason with it.
  it('stays readable when it was rejected, with its reason and its decider', async () => {
    const rejected = await insertVendor(
      routes.admin,
      vendorRow({ organizationStatus: 'REJECTED', hubId: HUB_A }),
    );
    const answer = await read(seniorA, rejected.organizationId);
    expect(outcomeOf(answer)).toEqual([200, undefined]);
    expect(answer.json()).toMatchObject({
      operational_status: 'REJECTED',
      decision_reason: 'Fixture rejection',
      decided_by_name: null,
    });
  });

  // Break caught: a record of another hub read by a hub's officer, or told as a record that does not exist, or the all-hub grants unable to read it.
  it('refuses a record of another hub as HUB_SCOPE_VIOLATION and one that does not exist as NOT_FOUND', async () => {
    expect(outcomeOf(await read(seniorA, appB.id))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(outcomeOf(await read(opsA, appB.id))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(outcomeOf(await read(seniorB, appA1.id))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect(outcomeOf(await read(seniorA, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect((await read(seniorB, appB.id)).status).toBe(200);
    expect((await read(admin, appB.id)).status).toBe(200);
    expect((await read(finance, appA1.id)).status).toBe(200);
    expect((await read(finance, appB.id)).status).toBe(200);
  });

  // Break caught: a reader without the key, or a vendor, being told anything of an application.
  it('is not for a caller with no session or a vendor’s', async () => {
    const anonymous = await routes.browser().get(`${PATH}/${appA1.id}`, { origin: OPS });
    expect(anonymous.status).toBe(401);
    const arranged = await routes.vendor();
    const browser = routes.browser(arranged.device.credential.token);
    expect((await routes.signIn(browser, arranged.row.accountIdentifier, SECRET)).status).toBe(200);
    const asVendor = await browser.get(`${PATH}/${appA1.id}`);
    expect([401, 403]).toContain(asVendor.status);
    const listed = await browser.get(PATH);
    expect([401, 403]).toContain(listed.status);
  });

  // Break caught: the read growing a field that carries an address, a secret, a token or a link.
  it('carries no recovery address, no secret and no link, whoever reads it', async () => {
    const identifier = await accountIdentifierOf(appA1);
    for (const reader of [opsA, seniorA, admin, finance]) {
      const text = (await read(reader, appA1.id)).text;
      for (const forbidden of [RECOVERY_EMAIL, RECOVERY_PHONE, 'secret_hash', 'token', 'http']) {
        expect(text, forbidden).not.toContain(forbidden);
      }
      // The identifier the vendor types is the account's to show, not the organisation's.
      expect(text).not.toContain(identifier);
    }
  });

  // Break caught (audit.md sections 5.4 and 6): a read across hubs that leaves no trace.
  it('records, without contents, that an officer with no hub of their own read another hub’s record', async () => {
    const application = await create(opsA, { legal_name: 'Boundary Ltd' });
    await read(admin, application.id);
    const events = await routes.rows<{ actor_id: string; detail: unknown }>(
      `select actor_id, detail from audit_event where event_code = 'auth.hub_boundary.crossed' and object_id = $1`,
      [application.id],
    );
    expect(events.map((event) => event.actor_id)).toEqual([admin.identity.id]);
    expect(JSON.stringify(events)).not.toContain(RECOVERY_EMAIL);
  });
});

describe('the queue of applications (listVendorOrganizations)', () => {
  it('lists the applications of the hubs of the grant, oldest first, and no other', async () => {
    const own = page(await list(seniorA));
    const ids = own.items.map((item) => item.id);
    expect(ids).toContain(appA1.id);
    expect(ids).toContain(appA2.id);
    expect(ids).not.toContain(appB.id);
    expect(own.items.every((item) => item.responsible_hub_id === HUB_A)).toBe(true);
    const moments = own.items.map((item) => item.created_at);
    expect(moments).toEqual(moments.toSorted());
    expect(ids.indexOf(appA1.id)).toBeLessThan(ids.indexOf(appA2.id));
    const everything = page(await list(admin)).items.map((item) => item.id);
    for (const application of [appA1, appA2, appB]) expect(everything).toContain(application.id);
    expect(page(await list(finance)).items.map((item) => item.id)).toContain(appB.id);
    expect(page(await list(seniorB)).items.map((item) => item.id)).not.toContain(appA1.id);
  });

  it('is the approver’s queue by its status filter, and finds a decided one under another', async () => {
    const waiting = page(await list(seniorA, '?operational_status=PENDING_SENIOR_OPS_REVIEW'));
    expect(waiting.items.map((item) => item.id)).toContain(appA1.id);
    expect(
      waiting.items.every((item) => item.operational_status === 'PENDING_SENIOR_OPS_REVIEW'),
    ).toBe(true);
    const approved = page(await list(seniorA, '?operational_status=ACTIVE'));
    expect(approved.items.map((item) => item.id)).not.toContain(appA1.id);
    const rejected = page(await list(seniorA, '?operational_status=REJECTED'));
    expect(rejected.items.every((item) => item.operational_status === 'REJECTED')).toBe(true);
  });

  // Break caught: a hub filter that widens, or that tells an officer whether another hub exists.
  it('narrows by hub and never widens, and a hub outside the grant is an empty page', async () => {
    expect(page(await list(admin, `?hub_id=${HUB_B}`)).items.map((item) => item.id)).toEqual([
      appB.id,
    ]);
    expect(page(await list(seniorA, `?hub_id=${HUB_B}`))).toEqual({
      items: [],
      next_page_token: null,
    });
    expect(page(await list(seniorA, `?hub_id=${randomUUID()}`))).toEqual({
      items: [],
      next_page_token: null,
    });
    expect(outcomeOf(await list(seniorA, '?hub_id=not-a-uuid'))[0]).toBe(400);
  });

  it('finds an application by its name, its trading name or its account identifier, as text', async () => {
    const byName = page(await list(seniorA, '?q=beta%20textiles')).items.map((item) => item.id);
    expect(byName).toEqual([appA2.id]);
    const byTrading = page(await list(seniorA, '?q=alpha')).items.map((item) => item.id);
    expect(byTrading).toContain(appA1.id);
    const identifier = await accountIdentifierOf(appA2);
    expect(
      page(await list(seniorA, `?q=${identifier.toLowerCase()}`)).items.map((item) => item.id),
    ).toEqual([appA2.id]);
    // A pattern is text: `%` and `_` mean themselves.
    expect(page(await list(seniorA, '?q=%25')).items).toEqual([]);
    expect(page(await list(seniorA, '?q=A_pha')).items).toEqual([]);
  });

  it('pages by an opaque position without a repeat or a gap, and refuses a size or a token that is not one', async () => {
    const seen: string[] = [];
    let token: string | null = null;
    let pages = 0;
    do {
      const answer: ReturnType<typeof page> = page(
        await list(
          admin,
          `?page_size=2${token === null ? '' : `&page_token=${encodeURIComponent(token)}`}`,
        ),
      );
      expect(answer.items.length).toBeLessThanOrEqual(2);
      seen.push(...answer.items.map((item) => item.id));
      token = answer.next_page_token;
      pages += 1;
    } while (token !== null && pages < 20);
    expect(new Set(seen).size).toBe(seen.length);
    const all = page(await list(admin, '?page_size=100')).items.map((item) => item.id);
    expect(seen).toEqual(all);
    expect(outcomeOf(await list(admin, '?page_size=0'))[0]).toBe(400);
    expect(outcomeOf(await list(admin, '?page_size=101'))[0]).toBe(400);
    expect(outcomeOf(await list(admin, '?page_token=garbage'))).toEqual([400, 'VALIDATION_FAILED']);
    expect(outcomeOf(await list(admin, '?operational_status=APPROVED'))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
  });

  it('carries no recovery address, no secret and no link, and each item is the record the read answers', async () => {
    const answer = await list(seniorA);
    for (const forbidden of [RECOVERY_EMAIL, RECOVERY_PHONE, 'secret_hash', 'http']) {
      expect(answer.text, forbidden).not.toContain(forbidden);
    }
    const first = page(answer).items.find((item) => item.id === appA1.id);
    expect(first).toEqual((await read(seniorA, appA1.id)).json());
  });

  it('is for the staff who read vendors alone', async () => {
    expect((await routes.browser().get(PATH, { origin: OPS })).status).toBe(401);
  });
});

describe('the account reads say the organisation’s standing apart from the account’s own (the additive field)', () => {
  // Break caught (the two standings): an account that waits for approval read as a vendor that may book.
  it('says Awaiting approval for an account that is ACTIVE while its application waits', async () => {
    const accounts = (
      await admin.client.get(
        `/api/v1/ops/vendors?q=${(await accountIdentifierOf(appA1)).toLowerCase()}`,
      )
    ).json() as { items: { id: string; status: string; operational_status: string }[] };
    expect(accounts.items).toHaveLength(1);
    expect(accounts.items[0]).toMatchObject({
      id: appA1.vendor_account_id,
      status: 'ACTIVE',
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    });
    const one = (
      await admin.client.get(`/api/v1/ops/vendors/${appA1.vendor_account_id}`)
    ).json() as {
      account: { status: string; operational_status: string };
    };
    expect(one.account).toMatchObject({
      status: 'ACTIVE',
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    });
  });

  it('moves the account’s version when its organisation is decided, so that a re-issue read before the decision is stale', async () => {
    const application = await create(opsA, { legal_name: 'Version Ltd' });
    const url = `/api/v1/ops/vendors/${application.vendor_account_id}`;
    const before = (await admin.client.get(url)).header('etag');
    await routes.admin.query(
      `update vendor_credential set delivery_channel = 'EMAIL' where vendor_account_id = $1`,
      [application.vendor_account_id],
    );
    await routes.admin.query(
      `update vendor_organization set operational_status = 'ACTIVE', decided_by = $2, decided_at = now() where id = $1`,
      [application.id, seniorA.identity.id],
    );
    const after = await admin.client.get(url);
    expect(after.header('etag')).not.toBe(before);
    expect(after.json()).toMatchObject({ account: { operational_status: 'ACTIVE' } });
  });
});
