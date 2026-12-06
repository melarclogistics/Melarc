import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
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
 * `approveRiderIdentity` (SLICE-009 Milestone A, S9.7: `AC-RIDER-05`, `-06`, `-08`, `-10`, `-11`, `-12`) against the real application and a real PostgreSQL: the checker's act. It approves or rejects a pending rider of the caller's
 * hubs once, on the version the caller read, and records both actors; a rejection carries a reason of its own domain and releases the number; the maker cannot decide the rider they made unless the grant that authorizes the
 * decision is at tier P; and it issues nothing (no PIN, grant, message, session or handset). The record of the application, with a decider named *decided by* whatever the outcome, is the approver's alone. The words were approved on 6 December 2026 (D-09-17).
 */
const PATH = `${API}/ops/riders`;
const REJECTION_REASON = 'RIDER_DETAILS_INCORRECT';

let routes: StaffRoutes;
let ops: Actor;
let senior: Actor;
let otherSenior: Actor;
let admin: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  otherSenior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  admin = await routes.platformAdmin();
});

afterAll(async () => {
  await routes.stop();
});

const phone = (): string => `+23326${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

interface Detail {
  readonly rider: {
    readonly id: string;
    readonly status: string;
    readonly phone: string;
    readonly primary_hub_id: string;
  };
  readonly devices: readonly unknown[];
  readonly application?: {
    readonly outcome: string;
    readonly made_by: string;
    readonly made_by_name: string | null;
    readonly decided_by: string | null;
    readonly decided_by_name: string | null;
    readonly decided_at: string | null;
    readonly rejection_reason_code: string | null;
  };
}
const detailOf = (response: TestResponse): Detail => response.json() as Detail;

/** A pending rider made by `maker` (through the operation, as a person would), in `hub`. */
async function pendingBy(
  maker: Actor,
  hub: string = HUB_A,
): Promise<{ id: string; phone: string }> {
  const number = phone();
  const response = await maker.client.post(
    PATH,
    { full_name: 'Kofi Boateng', phone: number, primary_hub_id: hub },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(outcomeOf(response)).toEqual([200, undefined]);
  return { id: detailOf(response).rider.id, phone: number };
}

const etagOf = async (reader: Actor, id: string): Promise<string> => {
  const response = await reader.client.get(`${PATH}/${id}`);
  expect(response.status).toBe(200);
  const etag = response.header('etag');
  if (etag === null) throw new Error('the read carries no ETag');
  return etag;
};

const decide = (
  actor: Actor,
  id: string,
  body: unknown,
  ifMatch: string | undefined,
): Promise<TestResponse> =>
  actor.client.post(`${PATH}/${id}/approve`, body, {
    origin: OPS,
    headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
  });
const approve = async (
  actor: Actor,
  id: string,
  body: unknown = { approved: true },
): Promise<TestResponse> => decide(actor, id, body, await etagOf(actor, id));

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
      phone: string;
    }>(
      `select status, created_by, approved_by, decided_at, decision_reason_code, pin_hash, phone from rider_identity where id = $1`,
      [id],
    )
  )[0];

describe('the approval of a rider (AC-RIDER-05, -08)', () => {
  it('makes the pending rider ACTIVE, records both actors, and issues nothing', async () => {
    const made = await pendingBy(ops);
    const before = {
      grants: await count('setup_grant'),
      jobs: await count('credential_delivery_job'),
      devices: await count('registered_device'),
      sessions: await count('session'),
    };
    const response = await approve(senior, made.id);
    expect(outcomeOf(response)).toEqual([200, undefined]);
    const decided = detailOf(response);
    expect(decided.rider).toMatchObject({ id: made.id, status: 'ACTIVE', phone: made.phone });
    expect(response.header('etag')).toBe(await etagOf(senior, made.id));
    expect(decided.application).toEqual({
      outcome: 'APPROVED',
      made_by: ops.identity.id,
      made_by_name: ops.identity.fullName,
      made_at: expect.any(String) as string,
      decided_by: senior.identity.id,
      decided_by_name: senior.identity.fullName,
      decided_at: expect.any(String) as string,
      rejection_reason_code: null,
    });
    expect(await stored(made.id)).toMatchObject({
      status: 'ACTIVE',
      created_by: ops.identity.id,
      approved_by: senior.identity.id,
      decision_reason_code: null,
      pin_hash: null,
    });
    // Approved is not able to sign in: nothing is issued, so the handset, the PIN and the session are still to come.
    expect({
      grants: await count('setup_grant'),
      jobs: await count('credential_delivery_job'),
      devices: await count('registered_device'),
      sessions: await count('session'),
    }).toEqual(before);
    expect(decided.rider).toMatchObject({ status: 'ACTIVE' });
    expect(
      (decided as unknown as { rider: { pin_established: boolean; has_active_device: boolean } })
        .rider,
    ).toMatchObject({
      pin_established: false,
      has_active_device: false,
    });
  });

  it('records one enhanced event naming the rider, both actors and the states, and no number', async () => {
    const made = await pendingBy(ops);
    const response = await approve(senior, made.id, {
      approved: true,
      note: 'Checked the licence in person.',
    });
    expect(outcomeOf(response)).toEqual([200, undefined]);
    const events = await routes.rows<{
      event_code: string;
      enhanced: boolean;
      actor_id: string;
      object_type: string;
      responsible_hub_id: string;
      previous_state: string;
      resulting_state: string;
      note: string | null;
      related_ids: Record<string, string>;
      before_after: Record<string, { before: unknown; after: unknown }>;
    }>(
      `select event_code, enhanced, actor_id, object_type, responsible_hub_id, previous_state, resulting_state, note, related_ids, before_after
         from audit_event where object_id = $1 and event_code = 'staff.rider.approved'`,
      [made.id],
    );
    expect(events).toEqual([
      {
        event_code: 'staff.rider.approved',
        enhanced: true,
        actor_id: senior.identity.id,
        object_type: 'RiderIdentity',
        responsible_hub_id: HUB_A,
        previous_state: 'PENDING_APPROVAL',
        resulting_state: 'ACTIVE',
        note: 'Checked the licence in person.',
        related_ids: { created_by: ops.identity.id, approved_by: senior.identity.id },
        before_after: {
          status: { before: 'PENDING_APPROVAL', after: 'ACTIVE' },
          approved_by: { before: null, after: senior.identity.id },
        },
      },
    ]);
    const everything =
      (
        await routes.rows<{ t: string }>(
          `select coalesce(string_agg(a::text, ' '), '') as t from audit_event a where a.object_id = $1`,
          [made.id],
        )
      )[0]?.t ?? '';
    expect(everything).not.toContain(made.phone);
  });

  it('lists the approved rider in the roster under ACTIVE and no longer under the status awaiting approval', async () => {
    const made = await pendingBy(ops);
    await approve(senior, made.id);
    // The search names the rider by its number, so that the page holds it however many riders the database has by now.
    const idsOf = async (status: string): Promise<string[]> =>
      (
        (
          await ops.client.get(
            `${PATH}?status=${status}&hub_id=${HUB_A}&q=${encodeURIComponent(made.phone)}`,
          )
        ).json() as { items: { id: string }[] }
      ).items.map((item) => item.id);
    expect(await idsOf('ACTIVE')).toContain(made.id);
    expect(await idsOf('PENDING_APPROVAL')).not.toContain(made.id);
  });
});

describe('the rejection of a rider (AC-RIDER-06)', () => {
  it('makes the pending rider REJECTED with its reason, keeps the record readable by its identifier and releases the number', async () => {
    const made = await pendingBy(ops);
    const response = await approve(senior, made.id, {
      approved: false,
      reason_code: REJECTION_REASON,
      note: 'The photograph does not match.',
    });
    expect(outcomeOf(response)).toEqual([200, undefined]);
    const decided = detailOf(response);
    expect(decided.rider.status).toBe('REJECTED');
    // The label a screen draws is *decided by*, whatever the outcome: the outcome says what the decision was and a rejection never reads as an approval.
    expect(decided.application).toMatchObject({
      outcome: 'REJECTED',
      decided_by: senior.identity.id,
      decided_by_name: senior.identity.fullName,
      rejection_reason_code: REJECTION_REASON,
    });
    expect(await stored(made.id)).toMatchObject({
      status: 'REJECTED',
      approved_by: senior.identity.id,
      decision_reason_code: REJECTION_REASON,
    });
    const read = await senior.client.get(`${PATH}/${made.id}`);
    expect(read.status).toBe(200);
    expect(detailOf(read).rider.status).toBe('REJECTED');
    // Its number is released: a new rider may hold it, and the two rows hold it side by side.
    const again = await ops.client.post(
      PATH,
      { full_name: 'Kofi Boateng', phone: made.phone, primary_hub_id: HUB_A },
      { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
    );
    expect(outcomeOf(again)).toEqual([200, undefined]);
    expect(detailOf(again).rider.id).not.toBe(made.id);

    const events = await routes.rows<{
      event_code: string;
      reason_code: string | null;
      enhanced: boolean;
    }>(
      `select event_code, reason_code, enhanced from audit_event where object_id = $1 and event_code = 'staff.rider.rejected'`,
      [made.id],
    );
    expect(events).toEqual([
      { event_code: 'staff.rider.rejected', reason_code: REJECTION_REASON, enhanced: true },
    ]);
  });

  // Break caught: a rejection with no reason, a reason of another domain (the staff pair is narrower than its operation) and a code that does not exist.
  it('needs a reason of its own domain: none is REASON_REQUIRED, another domain’s or an unknown code is REASON_NOT_ACTIVE', async () => {
    const made = await pendingBy(ops);
    const etag = await etagOf(senior, made.id);
    expect(outcomeOf(await decide(senior, made.id, { approved: false }, etag))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
    expect(
      outcomeOf(
        await decide(
          senior,
          made.id,
          { approved: false, reason_code: 'STAFF_DETAILS_INCORRECT' },
          etag,
        ),
      ),
    ).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect(
      outcomeOf(
        await decide(senior, made.id, { approved: false, reason_code: 'NO_SUCH_REASON' }, etag),
      ),
    ).toEqual([422, 'REASON_NOT_ACTIVE']);
    expect((await stored(made.id))?.status).toBe('PENDING_APPROVAL');
  });
});

describe('the maker and the checker (AC-RIDER-10, -11)', () => {
  // Break caught: 30.8's exclusion lifted for a role by name, or never applied: the maker deciding the rider they made.
  it('refuses the maker below tier P deciding the rider they made, and the approval of someone else stands', async () => {
    const made = await pendingBy(senior);
    expect(outcomeOf(await approve(senior, made.id))).toEqual([422, 'SELF_APPROVAL_FORBIDDEN']);
    expect(
      outcomeOf(await approve(senior, made.id, { approved: false, reason_code: REJECTION_REASON })),
    ).toEqual([422, 'SELF_APPROVAL_FORBIDDEN']);
    expect((await stored(made.id))?.status).toBe('PENDING_APPROVAL');
    expect(outcomeOf(await approve(otherSenior, made.id))).toEqual([200, undefined]);
  });

  it('lets a Platform Admin decide the rider they made, and records the one actor as both', async () => {
    const made = await pendingBy(admin, HUB_B);
    const response = await approve(admin, made.id);
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(detailOf(response).application).toMatchObject({
      made_by: admin.identity.id,
      decided_by: admin.identity.id,
    });
    expect(await stored(made.id)).toMatchObject({
      created_by: admin.identity.id,
      approved_by: admin.identity.id,
    });
  });

  // Break caught: the order of refusal: the maker is last, so a request refused for another reason is refused for that reason first.
  it('judges the maker last: a stale version or a missing reason is refused as such before the maker is', async () => {
    const made = await pendingBy(senior);
    expect(outcomeOf(await decide(senior, made.id, { approved: true }, '"stale"'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await approve(senior, made.id, { approved: false }))).toEqual([
      422,
      'REASON_REQUIRED',
    ]);
  });
});

describe('who may decide, and where (AC-RIDER-12)', () => {
  it('is refused to a caller that does not hold the key', async () => {
    const made = await pendingBy(ops);
    const etag = await etagOf(senior, made.id);
    expect(outcomeOf(await decide(ops, made.id, { approved: true }, etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect((await stored(made.id))?.status).toBe('PENDING_APPROVAL');
  });

  it('is HUB_SCOPE_VIOLATION for a rider of a hub outside the grant and NOT_FOUND for one that does not exist, and the all-hub grant reaches every hub', async () => {
    const elsewhere = await pendingBy(admin, HUB_B);
    expect(outcomeOf(await decide(senior, elsewhere.id, { approved: true }, '"x"'))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcomeOf(await decide(senior, randomUUID(), { approved: true }, '"x"'))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect((await stored(elsewhere.id))?.status).toBe('PENDING_APPROVAL');
    const other = await routes.actor(BUNDLE_IDS.platformAdmin, null);
    expect(outcomeOf(await approve(other, elsewhere.id))).toEqual([200, undefined]);
  });
});

describe('the version and the state (AC-RIDER-08)', () => {
  it('needs the version the caller read: a missing header is refused by the contract and a stale one is STATE_CONFLICT, and nothing is written', async () => {
    const made = await pendingBy(ops);
    expect(outcomeOf(await decide(senior, made.id, { approved: true }, undefined))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(
      outcomeOf(
        await decide(
          senior,
          made.id,
          { approved: true },
          '"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"',
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect((await stored(made.id))?.status).toBe('PENDING_APPROVAL');
  });

  // Break caught: a decision made twice, or one that overwrites another's: a rider is decided once.
  it('decides a rider once: a second approval or rejection of the same rider is STATE_CONFLICT', async () => {
    const made = await pendingBy(ops);
    const etag = await etagOf(senior, made.id);
    expect(outcomeOf(await decide(senior, made.id, { approved: true }, etag))).toEqual([
      200,
      undefined,
    ]);
    expect(
      outcomeOf(
        await decide(
          otherSenior,
          made.id,
          { approved: false, reason_code: REJECTION_REASON },
          etag,
        ),
      ),
    ).toEqual([409, 'STATE_CONFLICT']);
    expect(outcomeOf(await approve(otherSenior, made.id))).toEqual([409, 'STATE_CONFLICT']);
    expect((await stored(made.id))?.status).toBe('ACTIVE');
  });

  // Break caught: an ETag that depends on who reads: a reader who may not see the application would hold a version no decision takes.
  it('gives every reader the same version of the record, the application being the digest’s whether or not the reader may see it', async () => {
    const made = await pendingBy(ops);
    expect(await etagOf(ops, made.id)).toBe(await etagOf(senior, made.id));
    expect((await ops.client.get(`${PATH}/${made.id}`)).json()).not.toHaveProperty('application');
    expect((await senior.client.get(`${PATH}/${made.id}`)).json()).toHaveProperty('application');
    const before = await etagOf(ops, made.id);
    await approve(senior, made.id);
    expect(await etagOf(ops, made.id)).not.toBe(before);
  });
});

describe('what a decision may carry (AC-RIDER-08)', () => {
  it.each([
    ['no decision', {}],
    ['a decision that is not a boolean', { approved: 'yes' }],
    ['a status', { approved: true, status: 'ACTIVE' }],
    ['an approver', { approved: true, approved_by: randomUUID() }],
    ['a hub', { approved: true, primary_hub_id: HUB_B }],
    ['a note that is too long', { approved: true, note: 'x'.repeat(1001) }],
    ['a note with a control character', { approved: true, note: 'a\u0007b' }],
  ])('refuses %s as VALIDATION_FAILED, and decides nothing', async (_name, body) => {
    const made = await pendingBy(ops);
    expect(outcomeOf(await approve(senior, made.id, body))).toEqual([400, 'VALIDATION_FAILED']);
    expect((await stored(made.id))?.status).toBe('PENDING_APPROVAL');
  });
});
