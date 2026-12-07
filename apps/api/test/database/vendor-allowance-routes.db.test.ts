import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { seedHubConfiguration } from './support/seeded.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The account allowance of a vendor (SLICE-008 Milestone C, S8.18; the Product Owner's decision of 30 November 2026, **D-08-10 option (b), D-12 retained**) against the real application and a real
 * PostgreSQL: `getVendorAllowance`, `enableVendorAllowance`, `disableVendorAllowance`. A Platform Admin records the decision with a reason in both directions, on the version read; Senior Ops, Ops Staff and
 * Finance cannot move it; **it records a decision and changes no order**: the acts touch the allowance row, the organisation they read and the audit trail, and no order, price or obligation (the statements the
 * login sent are read, and the eligibility still says every vendor pays before dispatch).
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';
const ELIGIBILITY = (id: string) => `/api/v1/vendors/${id}/operational-eligibility`;

let routes: VendorRoutes;
let admin: Actor;
let senior: Actor;
let ops: Actor;
let finance: Actor;
let vendor: ArrangedVendor;

interface Allowance {
  readonly id: string;
  readonly vendor_organization_id: string;
  readonly state: 'ENABLED' | 'DISABLED_PREPAYMENT_ONLY';
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly reason: string | null;
  readonly version: string;
}

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  admin = await routes.platformAdmin();
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  finance = await routes.actor(BUNDLE_IDS.finance, null);
  vendor = await routes.vendor();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

const read = (actor: Actor, id: string = vendor.row.organizationId): Promise<TestResponse> =>
  actor.client.get(`${ORGANISATIONS}/${id}/allowance`);
const allowanceOf = async (actor: Actor, id: string = vendor.row.organizationId) => {
  const response = await read(actor, id);
  expect(response.status).toBe(200);
  return response.json() as Allowance;
};
const act = (
  actor: Actor,
  direction: 'enable' | 'disable',
  body: unknown,
  version: string | undefined,
  id: string = vendor.row.organizationId,
): Promise<TestResponse> =>
  actor.client.post(`${ORGANISATIONS}/${id}/allowance/${direction}`, body, {
    origin: OPS,
    ...(version === undefined ? {} : { headers: { 'If-Match': version } }),
  });

const eventsOf = (code: string, organisation: string) =>
  routes.rows<{ before_after: unknown; note: string | null; enhanced: boolean }>(
    `select before_after, note, enhanced from audit_event where event_code = $1 and vendor_organization_id = $2`,
    [code, organisation],
  );

/** Puts the allowance back to where a vendor starts, for the next test. */
async function reset(id: string = vendor.row.organizationId): Promise<void> {
  await routes.admin.query(
    `update vendor_account_allowance set state = 'DISABLED_PREPAYMENT_ONLY', decided_by = null, decided_at = null, reason = null where vendor_organization_id = $1`,
    [id],
  );
}

describe('reading where the allowance stands', () => {
  it('gives a Platform Admin and Finance the state and a version, which is the ETag too', async () => {
    const response = await read(admin);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const body = response.json() as Allowance;
    expect(body).toMatchObject({
      vendor_organization_id: vendor.row.organizationId,
      state: 'DISABLED_PREPAYMENT_ONLY',
      decided_by: null,
      decided_at: null,
      reason: null,
    });
    expect(response.header('etag')).toBe(body.version);
    expect((await read(finance)).status).toBe(200);
  });

  it('refuses a reader of one hub: the allowance is a global control, and says nothing of credit', async () => {
    for (const actor of [senior, ops]) {
      expect(outcomeOf(await read(actor))).toEqual([403, 'PERMISSION_DENIED']);
    }
    expect(JSON.stringify(await allowanceOf(admin))).not.toMatch(/credit|limit|exposure/i);
  });

  it('is NOT_FOUND for an organisation that does not exist', async () => {
    expect(outcomeOf(await read(admin, randomUUID()))).toEqual([404, 'NOT_FOUND']);
  });
});

describe('enabling and disabling (AC-VENDOR-08, -09, -10)', () => {
  it('lets a Platform Admin enable with a reason, on the version read, and records who, when, why and the state either side', async () => {
    await reset();
    const before = await allowanceOf(admin);

    const response = await act(
      admin,
      'enable',
      { reason: 'Checked the business in person' },
      before.version,
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const after = response.json() as Allowance;
    expect(after).toMatchObject({
      state: 'ENABLED',
      decided_by: admin.identity.id,
      reason: 'Checked the business in person',
    });
    expect(after.decided_at).not.toBeNull();
    expect(after.version).not.toBe(before.version);
    expect(response.header('etag')).toBe(after.version);
    expect(await allowanceOf(admin)).toEqual(after);
    const events = await eventsOf('vendor.allowance.enabled', vendor.row.organizationId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: true,
      note: 'Checked the business in person',
      before_after: { state: { before: 'DISABLED_PREPAYMENT_ONLY', after: 'ENABLED' } },
    });
    expect(JSON.stringify(events[0])).not.toMatch(/amount|limit|credit/i);
  });

  it('lets a Platform Admin disable it again with a reason, and the event says the state either side', async () => {
    const enabled = await allowanceOf(admin);
    expect(enabled.state).toBe('ENABLED');

    const response = await act(admin, 'disable', { reason: 'Back to prepayment' }, enabled.version);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      state: 'DISABLED_PREPAYMENT_ONLY',
      decided_by: admin.identity.id,
      reason: 'Back to prepayment',
    });
    const [event] = await eventsOf('vendor.allowance.disabled', vendor.row.organizationId);
    expect(event).toMatchObject({
      before_after: { state: { before: 'ENABLED', after: 'DISABLED_PREPAYMENT_ONLY' } },
      note: 'Back to prepayment',
    });
  });

  it('is for a Platform Admin alone, in both directions: Senior Ops, Ops Staff and Finance are refused and nothing moves', async () => {
    await reset();
    const before = await allowanceOf(admin);
    for (const actor of [senior, ops, finance]) {
      for (const direction of ['enable', 'disable'] as const) {
        expect(
          outcomeOf(await act(actor, direction, { reason: 'Because' }, before.version)),
        ).toEqual([403, 'PERMISSION_DENIED']);
      }
    }
    expect(await allowanceOf(admin)).toEqual(before);
  });

  it('needs a reason in both directions, and says so before it reads anything', async () => {
    await reset();
    const before = await allowanceOf(admin);
    for (const reason of ['', '   ']) {
      for (const direction of ['enable', 'disable'] as const) {
        expect(outcomeOf(await act(admin, direction, { reason }, before.version))[1]).toBe(
          'REASON_REQUIRED',
        );
      }
    }
    expect((await act(admin, 'enable', {}, before.version)).status).toBe(400);
    expect(await allowanceOf(admin)).toEqual(before);
  });

  it('is made on the version read: a stale one and a malformed one are STATE_CONFLICT, and none at all is not a valid request', async () => {
    await reset();
    const before = await allowanceOf(admin);
    const moved = await act(admin, 'enable', { reason: 'First' }, before.version);
    expect(moved.status).toBe(200);
    for (const version of [before.version, 'W/"x"', 'nonsense']) {
      expect(outcomeOf(await act(admin, 'disable', { reason: 'Again' }, version))).toEqual([
        409,
        'STATE_CONFLICT',
      ]);
    }
    // A call with no version at all is not a valid request: the header is required.
    expect(outcomeOf(await act(admin, 'disable', { reason: 'Again' }, undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
  });

  it('refuses a call that would change nothing, in both directions', async () => {
    await reset();
    const before = await allowanceOf(admin);
    expect(
      outcomeOf(await act(admin, 'disable', { reason: 'Already so' }, before.version)),
    ).toEqual([409, 'STATE_CONFLICT']);
    const enabled = (
      await act(admin, 'enable', { reason: 'On' }, before.version)
    ).json() as Allowance;
    expect(outcomeOf(await act(admin, 'enable', { reason: 'Again' }, enabled.version))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
  });

  it('turns the allowance on for an approved vendor only, and answers NOT_FOUND for one that does not exist', async () => {
    for (const status of ['PENDING_SENIOR_OPS_REVIEW', 'REJECTED', 'SUSPENDED', 'TERMINATED']) {
      const inactive = await routes.vendor({ organizationStatus: status });
      const allowance = await allowanceOf(admin, inactive.row.organizationId);
      expect(
        outcomeOf(
          await act(
            admin,
            'enable',
            { reason: 'Not yet' },
            allowance.version,
            inactive.row.organizationId,
          ),
        ),
      ).toEqual([409, 'STATE_CONFLICT']);
      expect((await allowanceOf(admin, inactive.row.organizationId)).state).toBe(
        'DISABLED_PREPAYMENT_ONLY',
      );
    }
    expect(
      outcomeOf(await act(admin, 'enable', { reason: 'Nobody' }, '"x"', randomUUID())),
    ).toEqual([404, 'NOT_FOUND']);
  });

  /** A vendor at the standing given whose allowance was turned on before it got there (a suspension or a termination does not move the allowance). */
  async function enabledAt(status: string): Promise<{ id: string; enabled: Allowance }> {
    const arranged = await routes.vendor({ organizationStatus: status });
    const id = arranged.row.organizationId;
    await routes.admin.query(
      `update vendor_account_allowance set state = 'ENABLED', decided_by = $2, decided_at = now(), reason = 'On before the standing changed' where vendor_organization_id = $1`,
      [id, admin.identity.id],
    );
    const enabled = await allowanceOf(admin, id);
    expect(enabled.state).toBe('ENABLED');
    return { id, enabled };
  }

  // D-08-03, the Product Owner's correction of 6 December 2026 (state-machines section 25). Break caught: an allowance that nobody can turn off for as long as the vendor is suspended, and one turned on for a
  // suspended vendor.
  it('lets a Platform Admin turn the allowance off while the vendor is suspended, and not on again until the suspension is lifted', async () => {
    const { id, enabled } = await enabledAt('SUSPENDED');

    const response = await act(
      admin,
      'disable',
      { reason: 'Off while suspended' },
      enabled.version,
      id,
    );

    expect(outcomeOf(response)).toEqual([200, undefined]);
    const after = response.json() as Allowance;
    expect(after).toMatchObject({
      state: 'DISABLED_PREPAYMENT_ONLY',
      decided_by: admin.identity.id,
      reason: 'Off while suspended',
    });
    const [event] = await eventsOf('vendor.allowance.disabled', id);
    expect(event).toMatchObject({
      enhanced: true,
      note: 'Off while suspended',
      before_after: { state: { before: 'ENABLED', after: 'DISABLED_PREPAYMENT_ONLY' } },
    });
    expect(
      outcomeOf(await act(admin, 'enable', { reason: 'On again' }, after.version, id)),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect((await allowanceOf(admin, id)).state).toBe('DISABLED_PREPAYMENT_ONLY');
  });

  // Break caught: the correction widened past what was decided, to a terminated vendor.
  it('refuses to turn off the allowance of a terminated vendor, and leaves it as it was', async () => {
    const { id, enabled } = await enabledAt('TERMINATED');

    expect(outcomeOf(await act(admin, 'disable', { reason: 'Off' }, enabled.version, id))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(await allowanceOf(admin, id)).toEqual(enabled);
  });
});

describe('it records a decision and changes no order (D-08-10 option (b), D-12 retained)', () => {
  it('touches the allowance, the organisation it reads and the audit trail, and nothing of an order, a price or an obligation', async () => {
    await reset();
    const before = await allowanceOf(admin);

    const traced = await routes.kit.trace(() =>
      act(admin, 'enable', { reason: 'Only a decision' }, before.version),
    );

    expect(traced.result.status).toBe(200);
    const tables = new Set(
      traced.statements.flatMap((statement) =>
        [...statement.matchAll(/\b(?:from|join|update|into)\s+"?([a-z_]+)"?/gi)].map((match) =>
          (match[1] ?? '').toLowerCase(),
        ),
      ),
    );
    // What the act reads and writes is the allowance, its organisation and the audit trail (and the platform's own bookkeeping of the request); nothing that holds an order, a price, a payment or an obligation.
    expect(tables.has('vendor_account_allowance')).toBe(true);
    expect(tables.has('audit_event')).toBe(true);
    const ofMoney = [...tables].filter((table) =>
      /order|payer|payment|price|pricing|intake|statement|obligation|manifest|pickup|delivery|commercial/.test(
        table,
      ),
    );
    expect(ofMoney).toEqual([]);
    expect(tables.has('order')).toBe(false);
  });

  it('still says every vendor pays before dispatch, enabled or not (the eligibility reports what the gate does)', async () => {
    await reset();
    const before = await allowanceOf(admin);
    expect((await act(admin, 'enable', { reason: 'On' }, before.version)).status).toBe(200);

    const enabled = (await admin.client.get(ELIGIBILITY(vendor.row.organizationId))).json() as {
      requiresPrepayment: boolean;
    };
    expect(enabled.requiresPrepayment).toBe(true);
  });
});
