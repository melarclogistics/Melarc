import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { presenting } from './support/http-sessions.js';
import {
  API,
  HUB_A,
  HUB_B,
  OPS,
  outcomeOf,
  startStaffRoutes,
  type Actor,
  type StaffRoutes,
} from './support/staff-routes.js';

/**
 * `createRiderIdentity` (SLICE-009 Milestone A, S9.6: `AC-RIDER-01` to `-04`, `-07`, `-09`) against the real application and a real PostgreSQL: the maker's act. It makes a rider that is `PENDING_APPROVAL`, made by the
 * caller, with no PIN and no device, in a hub of the caller's grant, and grants it nothing; it takes only a name, a phone and a hub, so that no status, PIN, device or approver can be named; it refuses a number that is
 * malformed, in the fixtures' range or held by a rider that is not rejected or by an ad-hoc sender, without saying who holds it; it audits the maker; and it is safe to retry. The user-facing words were approved by the Product
 * Owner on 6 December 2026 (D-09-17).
 */
const PATH = `${API}/ops/riders`;

let routes: StaffRoutes;
let ops: Actor;
let senior: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

/** A number in no fixture's range, and no one's. */
const phone = (): string => `+23324${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

const body = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  full_name: 'Kofi Boateng',
  phone: phone(),
  primary_hub_id: HUB_A,
  ...overrides,
});

const create = (
  actor: Actor,
  payload: unknown,
  key: string = randomUUID(),
): Promise<TestResponse> =>
  actor.client.post(PATH, payload, { origin: OPS, headers: { 'idempotency-key': key } });

interface Detail {
  readonly rider: {
    readonly id: string;
    readonly full_name: string;
    readonly phone: string;
    readonly status: string;
    readonly primary_hub_id: string;
    readonly pin_established: boolean;
    readonly has_active_device: boolean;
  };
  readonly devices: readonly unknown[];
  readonly application?: {
    readonly outcome: string;
    readonly made_by: string;
    readonly made_by_name: string | null;
    readonly made_at: string;
    readonly decided_by: string | null;
    readonly decided_by_name: string | null;
    readonly decided_at: string | null;
    readonly rejection_reason_code: string | null;
  };
}
const detailOf = (response: TestResponse): Detail => response.json() as Detail;
const count = async (table: string): Promise<number> =>
  Number((await routes.rows<{ n: string }>(`select count(*) as n from ${table}`))[0]?.n ?? 0);
const stored = async (id: string) =>
  (
    await routes.rows<{
      status: string;
      created_by: string;
      approved_by: string | null;
      decided_at: Date | null;
      decision_reason_code: string | null;
      pin_hash: string | null;
      primary_hub_id: string;
      phone: string;
      full_name: string;
    }>(
      `select status, created_by, approved_by, decided_at, decision_reason_code, pin_hash, primary_hub_id, phone, full_name from rider_identity where id = $1`,
      [id],
    )
  )[0];

describe('the creation of a rider (AC-RIDER-01, -02)', () => {
  it('makes a pending rider made by the caller, with no PIN and no device, and answers its record with an ETag', async () => {
    const payload = body();
    const response = await create(ops, payload);
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.header('etag')).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    const made = detailOf(response);
    expect(made.rider).toEqual({
      id: expect.any(String) as string,
      full_name: 'Kofi Boateng',
      phone: payload.phone,
      status: 'PENDING_APPROVAL',
      primary_hub_id: HUB_A,
      pin_established: false,
      has_active_device: false,
    });
    expect(made.devices).toEqual([]);
    // Ops Staff holds the key that makes a rider and not the one that decides it: the application is the approver's to read.
    expect(made.application).toBeUndefined();
    expect(await stored(made.rider.id)).toMatchObject({
      status: 'PENDING_APPROVAL',
      created_by: ops.identity.id,
      approved_by: null,
      decided_at: null,
      decision_reason_code: null,
      pin_hash: null,
      primary_hub_id: HUB_A,
    });
  });

  // Break caught: the application withheld from the officer who is also the approver, or shown to the one who is not.
  it('shows the application to a creator that holds the approval at the rider’s hub, with the maker named and nothing decided', async () => {
    const response = await create(senior, body());
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(detailOf(response).application).toEqual({
      outcome: 'PENDING',
      made_by: senior.identity.id,
      made_by_name: senior.identity.fullName,
      made_at: expect.any(String) as string,
      decided_by: null,
      decided_by_name: null,
      decided_at: null,
      rejection_reason_code: null,
    });
  });

  it('grants nothing: no grant, no message, no device, no session, and no handset can be bound to it', async () => {
    const before = {
      grants: await count('setup_grant'),
      jobs: await count('credential_delivery_job'),
      devices: await count('registered_device'),
    };
    const made = detailOf(await create(ops, body()));
    expect({
      grants: await count('setup_grant'),
      jobs: await count('credential_delivery_job'),
      devices: await count('registered_device'),
    }).toEqual(before);
    // The officer who binds handsets is told the rider is not one to bind (a conflict), and nothing is issued.
    const registered = await senior.client.post(
      `${PATH}/${made.rider.id}/device/register`,
      undefined,
      {
        origin: OPS,
        headers: { 'idempotency-key': randomUUID() },
      },
    );
    expect(registered.status).toBe(409);
    expect(await count('setup_grant')).toBe(before.grants);
  });

  it('lists the new rider in the roster under the status awaiting approval, and reads it by its identifier', async () => {
    const made = detailOf(await create(ops, body()));
    const listed = await ops.client.get(`${PATH}?status=PENDING_APPROVAL&hub_id=${HUB_A}`);
    expect(listed.status).toBe(200);
    const items = (listed.json() as { items: { id: string; status: string }[] }).items;
    expect(items.find((item) => item.id === made.rider.id)).toMatchObject({
      status: 'PENDING_APPROVAL',
    });
    const read = await ops.client.get(`${PATH}/${made.rider.id}`);
    expect(read.status).toBe(200);
    expect(detailOf(read).rider.status).toBe('PENDING_APPROVAL');
  });
});

describe('who may create, and where (AC-RIDER-03)', () => {
  // Break caught: the key that makes a rider held by a role that must not: the finance officer holds no `staff.identity.create`.
  it('is refused to a caller that does not hold the key, and writes nothing', async () => {
    const finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
    const before = await count('rider_identity');
    expect(outcomeOf(await create(finance, body()))).toEqual([403, 'PERMISSION_DENIED']);
    expect(await count('rider_identity')).toBe(before);
  });

  it('places a rider only in a hub of the grant: another hub is HUB_SCOPE_VIOLATION, the all-hub grant reaches every hub', async () => {
    const before = await count('rider_identity');
    expect(outcomeOf(await create(ops, body({ primary_hub_id: HUB_B })))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(await count('rider_identity')).toBe(before);
    const elsewhere = await create(admin, body({ primary_hub_id: HUB_B }));
    expect(outcomeOf(elsewhere)).toEqual([200, undefined]);
    expect(detailOf(elsewhere).rider.primary_hub_id).toBe(HUB_B);
  });
});

describe('what a request may name (AC-RIDER-04)', () => {
  // Break caught: a settable status, PIN, device or approver: 30.8's independent approval bypassed by a rider created `ACTIVE`, or a maker the caller chose.
  it.each([
    ['a status', { status: 'ACTIVE' }],
    ['a PIN', { pin: '123456' }],
    ['a device', { device: 'key' }],
    ['a maker', { created_by: randomUUID() }],
    ['a checker', { approved_by: randomUUID() }],
    ['an identifier', { id: randomUUID() }],
  ])('refuses a request that names %s, before anything is written', async (_name, extra) => {
    const before = await count('rider_identity');
    expect(outcomeOf(await create(ops, body(extra)))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await count('rider_identity')).toBe(before);
  });

  it.each([
    ['no name', { full_name: undefined }],
    ['a blank name', { full_name: '   ' }],
    ['a name with a control character', { full_name: 'Kofi\u0007 Boateng' }],
    ['no phone', { phone: undefined }],
    ['a phone that is not E.164', { phone: '0241234567' }],
    ['a phone with spaces', { phone: '+233 24 123 4567' }],
    ['no hub', { primary_hub_id: undefined }],
    ['a hub that is not a UUID', { primary_hub_id: 'accra' }],
  ])('refuses %s as VALIDATION_FAILED, and writes nothing', async (_name, overrides) => {
    const before = await count('rider_identity');
    const payload = Object.fromEntries(
      Object.entries(body(overrides)).filter(([, value]) => value !== undefined),
    );
    expect(outcomeOf(await create(ops, payload))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await count('rider_identity')).toBe(before);
  });

  // Break caught: a number of the range the fixtures use, which no real person holds and the seed alone writes.
  it('refuses a number in the range the fixtures use, naming the phone', async () => {
    const response = await create(ops, body({ phone: '+99900000042' }));
    expect(outcomeOf(response)).toEqual([400, 'VALIDATION_FAILED']);
    expect(JSON.stringify(response.json())).toContain('/phone');
  });
});

describe('the phone of a rider (AC-RIDER-07, -09)', () => {
  const sender = async (number: string): Promise<void> => {
    await routes.admin.query(
      `insert into ad_hoc_sender (id, name, phone, phone_as_entered, created_by) values ($1, 'Walk-in', $2, $2, $3)`,
      [randomUUID(), number, randomUUID()],
    );
  };

  // Break caught: the rule held only in the booking: a rider created with a number a walk-in sender holds, or the refusal that tells a caller who holds a number.
  it('refuses a number an ad-hoc sender holds and one a rider that is not rejected holds, alike, naming only the field', async () => {
    const held = phone();
    await sender(held);
    const bySender = await create(ops, body({ phone: held }));
    expect(outcomeOf(bySender)).toEqual([400, 'VALIDATION_FAILED']);
    expect(JSON.stringify(bySender.json())).toContain('/phone');

    const first = detailOf(await create(ops, body()));
    const byRider = await create(senior, body({ phone: first.rider.phone }));
    expect(outcomeOf(byRider)).toEqual([400, 'VALIDATION_FAILED']);
    expect(JSON.stringify(byRider.json())).toContain('/phone');
    // The two refusals say the same, and neither says who holds the number or that a rider does.
    const shape = (response: TestResponse): unknown =>
      JSON.parse(JSON.stringify(response.json()).replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID'));
    expect(shape(bySender)).toEqual(shape(byRider));
    for (const text of [JSON.stringify(bySender.json()), JSON.stringify(byRider.json())]) {
      expect(text).not.toMatch(/sender|already a rider|held by/i);
      expect(text).not.toContain(first.rider.id);
    }
  });

  it('accepts a number only a rejected rider held', async () => {
    const number = phone();
    await routes.admin.query(
      `insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by, approved_by, decided_at, decision_reason_code)
       values ($1, $2, 'Rejected Applicant', 'REJECTED', $3, $4, $5, now(), 'RIDER_DETAILS_INCORRECT')`,
      [randomUUID(), number, HUB_A, randomUUID(), randomUUID()],
    );
    expect(outcomeOf(await create(ops, body({ phone: number })))).toEqual([200, undefined]);
  });
});

describe('the audit and the retry (AC-RIDER-02)', () => {
  it('records the maker on one ordinary event, and never the number', async () => {
    const payload = body();
    const made = detailOf(await create(ops, payload));
    const events = await routes.rows<{
      event_code: string;
      enhanced: boolean;
      actor_id: string;
      object_type: string;
      responsible_hub_id: string;
      resulting_state: string;
      related_ids: Record<string, unknown>;
    }>(
      `select event_code, enhanced, actor_id, object_type, responsible_hub_id, resulting_state, related_ids from audit_event where object_id = $1 order by recorded_at, id`,
      [made.rider.id],
    );
    expect(events).toEqual([
      {
        event_code: 'staff.rider.created',
        enhanced: false,
        actor_id: ops.identity.id,
        object_type: 'RiderIdentity',
        responsible_hub_id: HUB_A,
        resulting_state: 'PENDING_APPROVAL',
        related_ids: { created_by: ops.identity.id },
      },
    ]);
    const everything =
      (
        await routes.rows<{ t: string }>(
          `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a`,
        )
      )[0]?.t ?? '';
    expect(everything).not.toContain(String(payload.phone));
  });

  // Break caught: a retry that makes a second rider, or one that answers another body from the first one's record.
  it('makes one rider for one key, answers a retry with the same record, and refuses another body under the key', async () => {
    const key = randomUUID();
    const payload = body();
    const first = await create(ops, payload, key);
    const again = await create(ops, payload, key);
    expect(outcomeOf(first)).toEqual([200, undefined]);
    expect(outcomeOf(again)).toEqual([200, undefined]);
    expect(detailOf(again).rider.id).toBe(detailOf(first).rider.id);
    expect(again.header('etag')).toBe(first.header('etag'));
    const rows = await routes.rows(`select id from rider_identity where phone = $1`, [
      String(payload.phone),
    ]);
    expect(rows).toHaveLength(1);
    expect(outcomeOf(await create(ops, body(), key))).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  });

  it('needs an Idempotency-Key', async () => {
    const response = await ops.client.post(PATH, body(), { origin: OPS });
    expect(response.status).toBe(400);
  });

  // Break caught: a retry that is answered from the stored response whatever the caller may be shown now (the application is the checker's to read, and a retry is a read of the record as well as a creation).
  it('answers a retry from an officer whose authority is unchanged with the record and the application they were first shown', async () => {
    const key = randomUUID();
    const payload = body();
    const first = await create(senior, payload, key);
    const again = await create(senior, payload, key);
    expect(outcomeOf(first)).toEqual([200, undefined]);
    expect(outcomeOf(again)).toEqual([200, undefined]);
    expect(detailOf(first).application).toBeDefined();
    expect(again.json()).toEqual(first.json());
    expect(again.header('etag')).toBe(first.header('etag'));
  });

  // Break caught: a retry that discloses what the officer's authority no longer reaches. An officer who made a rider as a Senior Ops (who reads the application at their hub) and who now holds the maker's key and not the checker's is shown the record again, as a reader of it is shown it now:
  // without the application (who made it, who decided it, why a rejection was made). Nothing is made twice, and nothing is written.
  it('answers a retry from an officer who has since lost the approval at the rider’s hub without the application, and makes and writes nothing more', async () => {
    const maker = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const key = randomUUID();
    const payload = body();
    const first = await create(maker, payload, key);
    expect(outcomeOf(first)).toEqual([200, undefined]);
    expect(detailOf(first).application).toBeDefined();
    const created = async () => ({
      riders: await count('rider_identity'),
      events: Number(
        (
          await routes.rows<{ n: string }>(
            `select count(*) as n from audit_event where event_code = 'staff.rider.created' and object_id = $1`,
            [detailOf(first).rider.id],
          )
        )[0]?.n ?? 0,
      ),
    });
    const before = await created();

    // The same person, now holding the role that makes riders and does not decide them, signed in afresh: the key and the body are the ones of the first request.
    await routes.admin.query(`update staff_identity set role_bundle_id = $2 where id = $1`, [
      maker.identity.id,
      BUNDLE_IDS.opsStaff,
    ]);
    const issued = await routes.machinery.issuer.issue({
      principal: { type: 'STAFF', id: maker.identity.id },
      correlationId: 'retry-after-a-change-of-role',
      verifiedCredentialGeneration: Math.max(1, maker.identity.credentialGeneration),
    });
    const later = presenting(routes.kit, issued.token, issued.csrfToken ?? undefined);
    const retry = await later.post(PATH, payload, {
      origin: OPS,
      headers: { 'idempotency-key': key },
    });

    expect(outcomeOf(retry)).toEqual([200, undefined]);
    const shown = detailOf(retry);
    expect(shown.application).toBeUndefined();
    expect(shown.rider).toEqual(detailOf(first).rider);
    expect(shown.devices).toEqual(detailOf(first).devices);
    // What the officer is shown is what any reader at that hub without the approval is shown of the record, and not a word of the application in the text of the answer.
    expect(retry.text).not.toContain('made_by');
    expect(retry.text).not.toContain('decided_by');
    expect(retry.header('etag')).toBe(first.header('etag'));
    expect(await created()).toEqual(before);
  });
});
