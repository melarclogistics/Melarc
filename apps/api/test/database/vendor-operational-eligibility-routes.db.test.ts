import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestClient } from '../../src/test-support/test-client.js';
import { HASHER, type Hasher } from '../../src/platform/auth/ports/hasher.port.js';
import { attempt, enrolledRider } from './support/rider-sign-in.js';
import { seedHubConfiguration } from './support/seeded.js';
import type { StaffRoutes } from './support/staff-routes.js';
import { outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The derived eligibility of a vendor (SLICE-008 Milestone C, S8.17: `AC-VENDOR-11`, `AC-VENDOR-12`) against the real application and a real PostgreSQL: `GET /vendors/{id}/operational-eligibility`, read by
 * staff under `vendor.read` at their hubs. **It reports what the commercial gate does, never what the allowance's flag says**: an enabled allowance, an overdue standing and a vendor made by Milestone A all
 * answer `requiresPrepayment` true while no credit can be reserved; only an `ACTIVE` organisation may book; the answer carries no member that tells which condition holds; an officer of another hub is
 * refused as a read of another hub's record is; and the allowance row stays unreadable to an officer of one hub, who reaches its state only through the one definer function.
 */
const ELIGIBILITY = (id: string) => `/api/v1/vendors/${id}/operational-eligibility`;

let routes: VendorRoutes;
let opsA: Actor;
let opsB: Actor;
let admin: Actor;
let vendor: ArrangedVendor;
let vendorBrowser: TestClient;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  vendor = await routes.vendor();
  vendorBrowser = routes.browser(vendor.device.credential.token);
  expect(
    (await routes.signIn(vendorBrowser, vendor.row.accountIdentifier, vendor.secret)).status,
  ).toBe(200);
  opsA = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  opsB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  admin = await routes.platformAdmin();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const eligibilityOf = (actor: Actor, id: string = vendor.row.organizationId) =>
  actor.client.get(ELIGIBILITY(id));

describe('what the answer says (AC-VENDOR-12)', () => {
  it('lets an active vendor with a disabled allowance book, and says it pays before dispatch', async () => {
    const response = await eligibilityOf(opsA);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const body = response.json() as Record<string, unknown>;
    expect(body.vendorOrganizationId).toBe(vendor.row.organizationId);
    expect([body.mayCreatePickup, body.requiresPrepayment]).toEqual([true, true]);
    expect(Number.isNaN(Date.parse(String(body.effectiveAt)))).toBe(false);
  });

  it('carries no member that tells which condition holds, and no hold, holder or ground', async () => {
    const body = (await eligibilityOf(opsA)).json() as Record<string, unknown>;

    expect(Object.keys(body).sort()).toEqual([
      'effectiveAt',
      'mayConfirmVendorPaidOrder',
      'mayCreatePickup',
      'requiresPrepayment',
      'vendorOrganizationId',
    ]);
    expect(JSON.stringify(body)).not.toMatch(/allowance|overdue|suspend|hold|ENABLED|DISABLED/i);
  });

  it('still says prepayment when the allowance is enabled, because no order can use credit yet (the flag is not the gate)', async () => {
    await routes.admin.query(
      `update vendor_account_allowance set state = 'ENABLED', decided_by = $2, decided_at = now(), reason = 'arranged' where vendor_organization_id = $1`,
      [vendor.row.organizationId, randomUUID()],
    );
    try {
      const body = (await eligibilityOf(opsA)).json() as Record<string, unknown>;
      expect([body.mayCreatePickup, body.requiresPrepayment]).toEqual([true, true]);
    } finally {
      await routes.admin.query(
        `update vendor_account_allowance set state = 'DISABLED_PREPAYMENT_ONLY', decided_by = null, decided_at = null, reason = null where vendor_organization_id = $1`,
        [vendor.row.organizationId],
      );
    }
  });

  it('does not take OVERDUE for suspension: an overdue vendor may still book', async () => {
    await routes.admin.query(
      `insert into vendor_financial_standing (vendor_organization_id, financial_status) values ($1, 'OVERDUE')
       on conflict (vendor_organization_id) do update set financial_status = 'OVERDUE'`,
      [vendor.row.organizationId],
    );
    try {
      const body = (await eligibilityOf(opsA)).json() as Record<string, unknown>;
      expect([body.mayCreatePickup, body.requiresPrepayment]).toEqual([true, true]);
    } finally {
      await routes.admin.query(
        `update vendor_financial_standing set financial_status = 'GOOD' where vendor_organization_id = $1`,
        [vendor.row.organizationId],
      );
    }
  });

  it('does not let an organisation that is not active book', async () => {
    for (const status of [
      'PENDING_SENIOR_OPS_REVIEW',
      'REJECTED',
      'SUSPENDED',
      'TERMINATED',
    ] as const) {
      const inactive = await routes.vendor({ organizationStatus: status });
      const body = (await eligibilityOf(opsA, inactive.row.organizationId)).json() as Record<
        string,
        unknown
      >;
      expect([status, body.mayCreatePickup, body.requiresPrepayment]).toEqual([
        status,
        false,
        true,
      ]);
    }
  });
});

describe('who may read it, and where', () => {
  it('answers a Platform Admin of all hubs, and an officer of the vendor’s own hub', async () => {
    expect((await eligibilityOf(admin)).status).toBe(200);
    expect((await eligibilityOf(opsA)).status).toBe(200);
  });

  it('refuses an officer of another hub as a read of another hub’s record is refused', async () => {
    expect(outcomeOf(await eligibilityOf(opsB))).toEqual([403, 'HUB_SCOPE_VIOLATION']);
  });

  it('answers NOT_FOUND for an organisation that does not exist', async () => {
    expect(outcomeOf(await eligibilityOf(admin, randomUUID()))).toEqual([404, 'NOT_FOUND']);
  });

  // The contract no longer offers this read to a rider (5.127.0): a real rider session, made by the real sign-in protocol, is refused, and the browser session that holds the key still gets its answer.
  it('refuses a real rider session, and still answers the authorised browser session', async () => {
    const hasher = routes.kit.app.app.get<Hasher>(HASHER, { strict: false });
    const rider = await enrolledRider(routes as unknown as StaffRoutes, hasher);
    const signedIn = await attempt(
      routes as unknown as StaffRoutes,
      { phone: rider.rider.phone, pin: rider.pin, key: rider.device?.key.privateKey },
      { client_root_signal: 'NOT_DETECTED' },
    );
    expect(signedIn.response.status).toBe(200);
    const { access_token: token } = signedIn.response.json() as { access_token: string };

    const refused = await routes.kit.client
      .bearer(token)
      .get(ELIGIBILITY(vendor.row.organizationId));

    expect(refused.status).toBe(401);
    expect(JSON.stringify(refused.json())).not.toContain(vendor.row.organizationId);
    expect((await eligibilityOf(opsA)).status).toBe(200);
  });

  it('refuses a vendor’s own session: it holds no key that reads vendors', async () => {
    const response = await vendorBrowser.get(ELIGIBILITY(vendor.row.organizationId));
    expect(response.status).toBe(403);
  });
});

describe('the allowance row stays unreadable to one hub’s officer (data scope, section 4.3)', () => {
  const asStaff = (key: string, hubs: readonly string[] | 'ALL'): SecurityContext => ({
    principalType: 'STAFF',
    principalId: randomUUID(),
    sessionId: randomUUID(),
    surface: 'OPS_PORTAL',
    authorizationKey: key,
    hubScopeMode: hubs === 'ALL' ? 'ALL' : 'SET',
    authorizedHubIds: hubs === 'ALL' ? [] : [...hubs],
    correlationId: 'vendor-eligibility',
  });

  const run = async (context: SecurityContext, text: string) => {
    try {
      const rows = await routes.built.service.transactionWithContext(
        context,
        async (tx) => (await tx.execute(sql.raw(text))).rows,
      );
      return { rows } as const;
    } catch (error) {
      return { code: serverErrorIn(error)?.code ?? 'other' } as const;
    }
  };

  const ORGANISATION = (): string => vendor.row.organizationId;

  it('shows a hub officer no row of the allowance, and the one function gives only its state', async () => {
    const hubOfficer = asStaff('vendor.read', [HUB_A]);

    const direct = await run(hubOfficer, `select state from vendor_account_allowance`);
    expect(direct).toEqual({ rows: [] });

    const state = await run(
      hubOfficer,
      `select melarc.vendor_allowance_state_for_eligibility('${ORGANISATION()}'::uuid) as state`,
    );
    expect(state).toEqual({ rows: [{ state: 'DISABLED_PREPAYMENT_ONLY' }] });
  });

  it('gives an officer of another hub nothing for this vendor', async () => {
    const other = await run(
      asStaff('vendor.read', [HUB_B]),
      `select melarc.vendor_allowance_state_for_eligibility('${ORGANISATION()}'::uuid) as state`,
    );
    expect(other).toEqual({ rows: [{ state: null }] });
  });

  it('refuses the function to any key but the one that reads vendors, and to a vendor', async () => {
    const text = `select melarc.vendor_allowance_state_for_eligibility('${ORGANISATION()}'::uuid) as state`;
    expect(await run(asStaff('pickup.read', [HUB_A]), text)).toEqual({ code: '42501' });
    expect(
      await run(
        {
          principalType: 'VENDOR',
          principalId: randomUUID(),
          sessionId: randomUUID(),
          surface: 'VENDOR_PWA',
          authorizationKey: 'vendor.read',
          hubScopeMode: 'SET',
          authorizedHubIds: [HUB_A],
          vendorOrganizationId: ORGANISATION(),
          correlationId: 'vendor-eligibility',
        },
        text,
      ),
    ).toEqual({ code: '42501' });
  });
});
