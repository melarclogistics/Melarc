import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * The correction of a vendor's business contact (SLICE-008, D-08-15 (4); the Product Owner's decision of 6 December 2026 and his approval of the design on 9 December 2026) against the real
 * application and a real PostgreSQL. A hub's Senior Ops, or a Platform Admin for any hub, corrects the phone and the e-mail of a vendor that is `ACTIVE` or `SUSPENDED` (where its notices go
 * and where a booking takes its default pickup phone from), on the version they read and with a reason; at least one contact stays, and nothing else of the vendor moves: not its standing, not
 * its decision, not the recovery channel of its sign-in. The audit says which fields changed and holds neither number.
 */
const ORGANISATIONS = '/api/v1/vendor-organizations';
const NEW_PHONE = '+233201234567';
const NEW_EMAIL = 'accounts@fresh-vendor.example';
const REASON = 'The vendor gave a new number by telephone';

let routes: VendorRoutes;
let seniorA: Actor;
let seniorB: Actor;
let ops: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  admin = await routes.platformAdmin();
}, 180_000);

afterAll(async () => {
  await routes.stop();
});

/** The version of an organisation as an officer reads it: the `ETag` of `getVendorOrganization`. */
const versionOf = async (actor: Actor, id: string): Promise<string> => {
  const read = await actor.client.get(`${ORGANISATIONS}/${id}`);
  expect(read.status).toBe(200);
  return read.header('etag') ?? '';
};

const patch = (
  actor: Actor,
  id: string,
  body: unknown,
  version: string | undefined,
): Promise<TestResponse> =>
  actor.client.patch(`${ORGANISATIONS}/${id}/contact`, body, {
    origin: OPS,
    ...(version === undefined ? {} : { headers: { 'If-Match': version } }),
  });

/** The correction as an officer sends it: on the version they have just read. */
const correct = async (
  actor: Actor,
  vendor: ArrangedVendor,
  body: unknown = { contact_phone: NEW_PHONE, contact_email: NEW_EMAIL, reason: REASON },
): Promise<TestResponse> =>
  patch(actor, vendor.row.organizationId, body, await versionOf(admin, vendor.row.organizationId));

interface ContactRow {
  readonly contact_phone: string | null;
  readonly contact_email: string | null;
  readonly operational_status: string;
  readonly legal_name: string;
  readonly decided_by: string | null;
}
const contactOf = async (vendor: ArrangedVendor): Promise<ContactRow | undefined> =>
  (
    await routes.rows<ContactRow>(
      `select contact_phone, contact_email, operational_status, legal_name, decided_by from vendor_organization where id = $1`,
      [vendor.row.organizationId],
    )
  )[0];

const eventsOf = (vendor: ArrangedVendor) =>
  routes.rows<{
    enhanced: boolean;
    note: string | null;
    detail: Record<string, unknown> | null;
    actor_id: string | null;
    event_text: string;
  }>(
    `select enhanced, note, detail, actor_id, audit_event::text as event_text from audit_event
      where event_code = 'vendor.organization.contact_corrected' and vendor_organization_id = $1`,
    [vendor.row.organizationId],
  );

describe('correcting a vendor’s business contact (D-08-15 (4))', () => {
  // Break caught: a correction that is not written, written for another vendor, or whose answer is not the record as it now is.
  it('lets a hub’s Senior Ops correct the phone and the e-mail of an active vendor of its hub, on its version', async () => {
    const vendor = await routes.vendor();
    const before = await versionOf(admin, vendor.row.organizationId);

    const response = await correct(seniorA, vendor);

    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      id: vendor.row.organizationId,
      contact_phone: NEW_PHONE,
      contact_email: NEW_EMAIL,
      operational_status: 'ACTIVE',
    });
    // The version moves with the contact: the next read gives another.
    expect(await versionOf(admin, vendor.row.organizationId)).not.toBe(before);
    expect(await contactOf(vendor)).toMatchObject({
      contact_phone: NEW_PHONE,
      contact_email: NEW_EMAIL,
      operational_status: 'ACTIVE',
    });
  });

  // Break caught: the audit holding a number (the event would copy a contact into a place that is read by more people than the record), or the act unrecorded, or its tier
  // raised to the enhanced one (it is an ordinary correction), or the reason lost.
  it('records one ordinary event that says who and which fields, with the reason, and holds neither number', async () => {
    const vendor = await routes.vendor();

    expect(outcomeOf(await correct(seniorA, vendor))[0]).toBe(200);

    const events = await eventsOf(vendor);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: false,
      note: REASON,
      detail: { fields_changed: 'contact_email,contact_phone' },
      actor_id: seniorA.identity.id,
    });
    expect(events[0]?.event_text).not.toContain(NEW_PHONE);
    expect(events[0]?.event_text).not.toContain(NEW_EMAIL);
  });

  // Break caught: the hubs of a Platform Admin narrowed to its own, or a suspended vendor (whose notices are the ones that matter: an escalation is made for it) left out.
  it('lets a Platform Admin correct the vendor of any hub, and a vendor that is suspended', async () => {
    const other = await routes.vendor({ hubId: HUB_B });
    const suspended = await routes.vendor({
      organizationStatus: 'SUSPENDED',
      accountStatus: 'SUSPENDED',
    });

    expect(outcomeOf(await correct(admin, other))).toEqual([200, undefined]);
    expect(outcomeOf(await correct(seniorA, suspended))).toEqual([200, undefined]);
    expect(await contactOf(other)).toMatchObject({ contact_phone: NEW_PHONE });
    expect(await contactOf(suspended)).toMatchObject({
      contact_phone: NEW_PHONE,
      operational_status: 'SUSPENDED',
    });
  });

  // Break caught: a Senior Ops who corrects a vendor of another hub, an officer without the key (Ops Staff made the vendor and the approver reviewed its contact: they do not hold
  // it) who corrects any, or an organisation that does not exist told as anything but absent.
  it('refuses a Senior Ops of another hub and an Ops Staff officer, and an organisation that does not exist is not found; nothing changes', async () => {
    const vendor = await routes.vendor();
    const original = await contactOf(vendor);

    expect(outcomeOf(await correct(seniorB, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(outcomeOf(await correct(ops, vendor))).toEqual([403, 'PERMISSION_DENIED']);
    expect(
      outcomeOf(
        await patch(admin, randomUUID(), { contact_phone: NEW_PHONE, reason: REASON }, '"x"'),
      ),
    ).toEqual([404, 'NOT_FOUND']);

    expect(await contactOf(vendor)).toEqual(original);
    expect(await eventsOf(vendor)).toEqual([]);
  });

  // Break caught: a correction of an application that waits (the approver judges it as written: an unreviewed change would undo that), of a rejected vendor or a terminated one.
  it('is a conflict for an application that waits, a rejected vendor and a terminated one', async () => {
    for (const status of ['PENDING_SENIOR_OPS_REVIEW', 'REJECTED', 'TERMINATED']) {
      const vendor = await routes.vendor({ organizationStatus: status });
      const original = await contactOf(vendor);

      expect(outcomeOf(await correct(seniorA, vendor)), status).toEqual([409, 'STATE_CONFLICT']);

      expect(await contactOf(vendor), status).toEqual(original);
      expect(await eventsOf(vendor), status).toEqual([]);
    }
  });

  // Break caught: a correction applied to a record that moved since the officer read it (another officer's correction overwritten), or one with no version at all (the contract's
  // `If-Match` is required: a request without it is not a request).
  it('takes the version the officer read: a stale one is a conflict, and none is not a request', async () => {
    const vendor = await routes.vendor();
    const stale = await versionOf(admin, vendor.row.organizationId);
    expect(
      outcomeOf(await correct(admin, vendor, { contact_phone: NEW_PHONE, reason: REASON }))[0],
    ).toBe(200);

    expect(
      outcomeOf(
        await patch(
          seniorA,
          vendor.row.organizationId,
          { contact_email: NEW_EMAIL, reason: REASON },
          stale,
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(
      outcomeOf(
        await patch(
          seniorA,
          vendor.row.organizationId,
          { contact_email: NEW_EMAIL, reason: REASON },
          undefined,
        ),
      ),
    ).toEqual([400, 'VALIDATION_FAILED']);
    expect((await contactOf(vendor))?.contact_email).toBe('contact@example.test');
  });

  // Break caught: a reason that is missing, blank or only spaces accepted (the correction would have no account of why a contact moved).
  it('needs a reason: a blank one is REASON_REQUIRED and a missing one is not a request', async () => {
    const vendor = await routes.vendor();

    for (const reason of ['', '   ']) {
      expect(
        outcomeOf(await correct(seniorA, vendor, { contact_phone: NEW_PHONE, reason }))[1],
        JSON.stringify(reason),
      ).toBe('REASON_REQUIRED');
    }
    expect(outcomeOf(await correct(seniorA, vendor, { contact_phone: NEW_PHONE }))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect((await contactOf(vendor))?.contact_phone).toBeNull();
    expect(await eventsOf(vendor)).toEqual([]);
  });

  // Break caught: a request that names no change, that changes nothing, that leaves the vendor with no contact, that gives a shape the creation refuses, or that carries a property
  // of another field (its name, its standing, its recovery channel).
  it.each([
    ['names no contact', { reason: REASON }],
    ['names the contact it already has', { contact_email: 'contact@example.test', reason: REASON }],
    ['removes the only contact', { contact_email: null, reason: REASON }],
    ['gives a phone that is not international', { contact_phone: '0201234567', reason: REASON }],
    ['gives an address that is not one', { contact_email: 'not-an-address', reason: REASON }],
    ['carries a name', { contact_phone: NEW_PHONE, legal_name: 'Another Ltd', reason: REASON }],
    [
      'carries the recovery channel',
      { contact_phone: NEW_PHONE, recovery_email: 'x@y.example', reason: REASON },
    ],
  ] as const)('refuses a correction that %s, and changes nothing', async (_what, body) => {
    const vendor = await routes.vendor();
    const original = await contactOf(vendor);

    expect(outcomeOf(await correct(seniorA, vendor, body))).toEqual([400, 'VALIDATION_FAILED']);

    expect(await contactOf(vendor)).toEqual(original);
    expect(await eventsOf(vendor)).toEqual([]);
  });

  // Break caught: a null that is not a removal (the other contact lost with it), or a removal that leaves the vendor with none.
  it('removes one contact when the other stays, and keeps the one not named', async () => {
    const vendor = await routes.vendor();
    expect(
      outcomeOf(await correct(seniorA, vendor, { contact_phone: NEW_PHONE, reason: REASON }))[0],
    ).toBe(200);

    const removal = await correct(seniorA, vendor, { contact_email: null, reason: REASON });

    expect(outcomeOf(removal)).toEqual([200, undefined]);
    expect(await contactOf(vendor)).toMatchObject({
      contact_phone: NEW_PHONE,
      contact_email: null,
    });
    // Each correction names what it changed: the first set the phone, the second removed the e-mail.
    expect(
      (await eventsOf(vendor)).map((event) => event.detail?.fields_changed).toSorted(),
    ).toEqual(['contact_email', 'contact_phone']);
  });

  // Break caught: a correction that moves more than the contact: the name, the decision, the standing, or the recovery channel of the vendor's sign-in (a different decision,
  // `vendor.credential.recover`, the Platform Admin's alone).
  it('moves nothing but the business contact', async () => {
    const vendor = await routes.vendor();
    const credential = () =>
      routes.rows(
        `select recovery_email, recovery_phone, delivery_channel from vendor_credential where vendor_account_id = $1`,
        [vendor.row.accountId],
      );
    const account = () =>
      routes.rows(`select status from vendor_account where id = $1`, [vendor.row.accountId]);
    const before = {
      organisation: await contactOf(vendor),
      credential: await credential(),
      account: await account(),
    };

    expect(outcomeOf(await correct(seniorA, vendor))[0]).toBe(200);

    const after = await contactOf(vendor);
    expect({ ...after, contact_phone: null, contact_email: null }).toEqual({
      ...before.organisation,
      contact_phone: null,
      contact_email: null,
    });
    expect(await credential()).toEqual(before.credential);
    expect(await account()).toEqual(before.account);
  });
});
