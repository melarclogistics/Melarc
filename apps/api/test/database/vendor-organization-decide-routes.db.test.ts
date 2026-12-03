import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { locateContract } from '../../src/platform/contract/locate-contract.js';
import { ErrorCode, statusOf } from '../../src/platform/http/error-codes.js';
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
 * `decideVendorOrganization` (SLICE-008 Milestone A, S8.11: `AC-VENDOR-03` to `-07`, `-13`, `-14`, `AC-VSUSP-16`) against the real application and a real PostgreSQL: the checker's act.
 * Approval chooses the setup channel among those registered, moves the application to `ACTIVE` and issues **exactly one** `VENDOR_CREDENTIAL_SETUP` grant whose message goes to the
 * registered address of the chosen kind and never to one of the request, with the account identifier beside the link, in the one transaction that records the decision; rejection
 * needs a reason, issues nothing and is final. **The three people are tested, not two** (Ops Staff, a Senior Ops maker, a Platform Admin maker), with the other Senior Ops, the other
 * hub's Senior Ops, a stale version and two officers deciding at once; the allowance is never touched.
 */
const PATH = '/api/v1/vendor-organizations';
const EMAIL = 'owner@asante.example';
const PHONE = '+233201234567';
const status = (code: ErrorCode): number => statusOf(code);

let routes: VendorRoutes;
let ops: Actor;
let seniorA: Actor;
let seniorA2: Actor;
let seniorB: Actor;
let admin: Actor;
let finance: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorA2 = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  admin = await routes.platformAdmin();
  finance = await routes.actor(BUNDLE_IDS.finance, null);
});

afterAll(async () => {
  await routes.stop();
});

interface Application {
  readonly id: string;
  readonly vendor_account_id: string;
  readonly operational_status: string;
  readonly created_by: string;
  readonly decided_by: string | null;
  readonly decided_by_name: string | null;
  readonly decided_at: string | null;
  readonly decision_reason: string | null;
  readonly delivery_channel: string | null;
  readonly has_recovery_phone: boolean;
  readonly has_recovery_email: boolean;
}

const made = async (
  maker: Actor,
  overrides: Record<string, unknown> = {},
): Promise<Application> => {
  const response = await maker.client.post(
    PATH,
    {
      responsible_hub_id: HUB_A,
      legal_name: `Asante ${randomUUID().slice(0, 8)} Ltd`,
      contact_phone: '+233241234567',
      recovery_email: EMAIL,
      recovery_phone: PHONE,
      ...overrides,
    },
    { origin: OPS, headers: { 'idempotency-key': randomUUID() } },
  );
  expect(response.status).toBe(200);
  return response.json() as Application;
};

const etagOf = async (reader: Actor, id: string): Promise<string> => {
  const response = await reader.client.get(`${PATH}/${id}`);
  expect(response.status).toBe(200);
  const etag = response.header('etag');
  if (etag === null) throw new Error('the read carries no ETag');
  return etag;
};

const decide = async (
  decider: Actor,
  id: string,
  body: unknown,
  etag?: string,
): Promise<TestResponse> =>
  decider.client.post(`${PATH}/${id}/decision`, body, {
    origin: OPS,
    headers: { 'if-match': etag ?? (await etagOf(decider, id)) },
  });

const approve = (decider: Actor, id: string, channel: 'EMAIL' | 'PHONE' = 'EMAIL', etag?: string) =>
  decide(decider, id, { approved: true, delivery_channel: channel }, etag);
const reject = (decider: Actor, id: string, reason = 'Not a registered business', etag?: string) =>
  decide(decider, id, { approved: false, reason }, etag);

const count = async (text: string, values: unknown[] = []): Promise<number> =>
  Number((await routes.rows<{ n: string }>(text, values))[0]?.n ?? 0);
const grantsOf = (
  application: Application,
): Promise<{ id: string; state: string; issued_by: string; purpose: string }[]> =>
  routes.rows(
    `select id, state, issued_by, purpose from setup_grant where principal_type = 'VENDOR' and principal_id = $1`,
    [application.vendor_account_id],
  );
const jobsOf = (
  application: Application,
): Promise<{ id: string; state: string; kind: string; destination_kind: string | null }[]> =>
  routes.rows(
    `select id, state, kind, null::text as destination_kind from credential_delivery_job where principal_type = 'VENDOR' and principal_id = $1`,
    [application.vendor_account_id],
  );
const stored = async (application: Application) =>
  (
    await routes.rows<{
      operational_status: string;
      decided_by: string | null;
      decision_reason: string | null;
    }>(
      `select operational_status, decided_by, decision_reason from vendor_organization where id = $1`,
      [application.id],
    )
  )[0];
const channelOf = async (application: Application): Promise<string | null> =>
  (
    await routes.rows<{ delivery_channel: string | null }>(
      `select delivery_channel from vendor_credential where vendor_account_id = $1`,
      [application.vendor_account_id],
    )
  )[0]?.delivery_channel ?? null;

describe('the approval (AC-VENDOR-03, -04, -05, -06, -07)', () => {
  // Break caught: an approval that records the decision and sends nothing, sends twice, sends to an address no one registered, or leaves a second officer's reopened page showing another record.
  it('is made by a second officer in a new session on the version they read: the decision, the channel, one grant, one queued message and the event, together', async () => {
    const application = await made(ops);
    const second = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const response = await approve(second, application.id, 'EMAIL');
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      id: application.id,
      operational_status: 'ACTIVE',
      decided_by: second.identity.id,
      decided_by_name: second.identity.fullName,
      delivery_channel: 'EMAIL',
      has_recovery_email: true,
      has_recovery_phone: true,
    });
    expect((response.json() as Application).decided_at).not.toBeNull();
    expect(await stored(application)).toMatchObject({
      operational_status: 'ACTIVE',
      decided_by: second.identity.id,
    });
    expect(await channelOf(application)).toBe('EMAIL');

    const grants = await grantsOf(application);
    expect(grants).toEqual([
      expect.objectContaining({
        purpose: 'VENDOR_CREDENTIAL_SETUP',
        state: 'PENDING',
        issued_by: second.identity.id,
      }),
    ]);
    const jobs = await jobsOf(application);
    expect(jobs).toEqual([expect.objectContaining({ kind: 'SETUP_GRANT', state: 'QUEUED' })]);

    // The message is the registered address of the chosen kind and no other, with the account identifier beside the link.
    const message = await routes.deliveredFor(routes.admin, grants[0]?.id ?? '');
    const [account] = await routes.rows<{ account_identifier: string }>(
      `select account_identifier from vendor_account where id = $1`,
      [application.vendor_account_id],
    );
    expect(message).toMatchObject({
      destination: EMAIL,
      accountIdentifier: account?.account_identifier,
    });
    expect(message?.link).toContain('#token=');
    // The answer never carries the link, the token, the address or the identifier.
    for (const forbidden of [
      message?.token ?? 'x',
      EMAIL,
      PHONE,
      account?.account_identifier ?? 'x',
    ]) {
      expect(response.text).not.toContain(forbidden);
    }
  });

  it('sends the link to the phone when the approver chooses the phone, and to nothing else', async () => {
    const application = await made(ops);
    expect((await approve(seniorA, application.id, 'PHONE')).status).toBe(200);
    expect(await channelOf(application)).toBe('PHONE');
    const [grant] = await grantsOf(application);
    expect(await routes.deliveredFor(routes.admin, grant?.id ?? '')).toMatchObject({
      destination: PHONE,
    });
    expect(
      await routes.rows<{ channel: string }>(
        `select payload_envelope_version as channel from credential_delivery_job where redemption_record_id = $1`,
        [grant?.id],
      ),
    ).toHaveLength(1);
  });

  // Break caught (the approver chooses): a kind the vendor never registered being accepted, queued to nothing, or leaving a half-made decision.
  it('refuses a kind the vendor never registered, and writes nothing: the application stays pending, no grant, no job, no event', async () => {
    const application = await made(ops, { recovery_phone: undefined });
    const events = await count(`select count(*) as n from audit_event where object_id = $1`, [
      application.id,
    ]);
    const refused = await approve(seniorA, application.id, 'PHONE');
    expect(outcomeOf(refused)).toEqual([
      status(ErrorCode.CredentialDeliveryFailed),
      'CREDENTIAL_DELIVERY_FAILED',
    ]);
    expect(await stored(application)).toMatchObject({
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
      decided_by: null,
    });
    expect(await channelOf(application)).toBeNull();
    expect(await grantsOf(application)).toEqual([]);
    expect(await jobsOf(application)).toEqual([]);
    expect(
      await count(`select count(*) as n from audit_event where object_id = $1`, [application.id]),
    ).toBe(events);
    // The approver may decide again, and choose again.
    expect((await approve(seniorA, application.id, 'EMAIL')).status).toBe(200);
  });

  // Break caught (AC-VENDOR-07): an approval that extends credit, or writes an allowance event, or changes the allowance row.
  it('leaves the allowance DISABLED_PREPAYMENT_ONLY and emits no allowance event', async () => {
    const application = await made(ops);
    await approve(seniorA, application.id);
    expect(
      await routes.rows(
        `select state, decided_by, reason from vendor_account_allowance where vendor_organization_id = $1`,
        [application.id],
      ),
    ).toEqual([{ state: 'DISABLED_PREPAYMENT_ONLY', decided_by: null, reason: null }]);
    expect(
      await count(
        `select count(*) as n from audit_event where object_id = $1 and event_code like 'vendor.allowance.%'`,
        [application.id],
      ),
    ).toBe(0);
  });

  // Break caught: the event that makes the maker-checker rule checkable afterwards not naming both actors, being ordinary, or carrying the token.
  it('records one enhanced event naming both actors and the grant, and never the token or an address', async () => {
    const application = await made(ops);
    await approve(seniorA, application.id);
    const events = await routes.rows<{
      event_code: string;
      enhanced: boolean;
      actor_id: string;
      related_ids: Record<string, unknown>;
      detail: Record<string, unknown>;
      resulting_state: string;
    }>(
      `select event_code, enhanced, actor_id, related_ids, detail, resulting_state from audit_event where object_id = $1 and event_code = 'vendor.organization.approved'`,
      [application.id],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      enhanced: true,
      actor_id: seniorA.identity.id,
      resulting_state: 'ACTIVE',
    });
    expect(events[0]?.related_ids).toMatchObject({
      created_by: ops.identity.id,
      decided_by: seniorA.identity.id,
    });
    expect(events[0]?.related_ids).toHaveProperty('setup_grant_id');
    expect(events[0]?.detail).toMatchObject({ decider_is_maker: false, delivery_channel: 'EMAIL' });
    const [grant] = await grantsOf(application);
    const message = await routes.deliveredFor(routes.admin, grant?.id ?? '');
    const text = JSON.stringify(events);
    for (const forbidden of [message?.token ?? 'x', EMAIL, PHONE])
      expect(text).not.toContain(forbidden);
  });

  // Break caught: a provider called on the response path or while the transaction is open, so that its trouble reaches back into the decision. The act only queues: the message
  // is a durable job a separate worker sends, and a provider's later failure is that job's outcome (the worker's tests), never this act's.
  it('queues the message and sends nothing on the response path: the job is untouched, with no attempt and no acceptance', async () => {
    const application = await made(ops);
    expect((await approve(seniorA, application.id)).status).toBe(200);
    const [job] = await routes.rows<{
      state: string;
      attempt_count: number;
      accepted_at: string | null;
      lease_owner: string | null;
    }>(
      `select state, attempt_count, accepted_at, lease_owner from credential_delivery_job where principal_type = 'VENDOR' and principal_id = $1`,
      [application.vendor_account_id],
    );
    expect(job).toEqual({
      state: 'QUEUED',
      attempt_count: 0,
      accepted_at: null,
      lease_owner: null,
    });
    expect((await stored(application))?.operational_status).toBe('ACTIVE');
  });

  it('has no member for an address, a status or a secret, and refuses one', async () => {
    const application = await made(ops);
    for (const extra of [
      { delivery_destination: 'x@y.example' },
      { operational_status: 'ACTIVE' },
      { secret: 'x' },
      { decided_by: randomUUID() },
    ]) {
      const response = await decide(seniorA, application.id, {
        approved: true,
        delivery_channel: 'EMAIL',
        ...extra,
      });
      expect(outcomeOf(response)).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect((await stored(application))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
  });

  it('requires the channel on an approval, one of the two kinds', async () => {
    const application = await made(ops);
    const etag = await etagOf(seniorA, application.id);
    for (const body of [
      { approved: true },
      { approved: true, delivery_channel: 'SMS' },
      { approved: true, delivery_channel: null },
    ]) {
      expect(outcomeOf(await decide(seniorA, application.id, body, etag))).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
  });
});

describe('the rejection (AC-VENDOR-14, AC-VSUSP-16)', () => {
  it('is final: the terminal REJECTED with its reason, and no grant, no message, no channel', async () => {
    const application = await made(ops);
    const response = await reject(seniorA, application.id, 'Not a registered business');
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      operational_status: 'REJECTED',
      decision_reason: 'Not a registered business',
      decided_by: seniorA.identity.id,
      delivery_channel: null,
    });
    expect(await grantsOf(application)).toEqual([]);
    expect(await jobsOf(application)).toEqual([]);
    expect(await channelOf(application)).toBeNull();
    expect(
      await count(`select count(*) as n from recovery_request where principal_id = $1`, [
        application.vendor_account_id,
      ]),
    ).toBe(0);
    const events = await routes.rows<{ enhanced: boolean; note: string | null }>(
      `select enhanced, note from audit_event where object_id = $1 and event_code = 'vendor.organization.rejected'`,
      [application.id],
    );
    expect(events).toEqual([{ enhanced: true, note: 'Not a registered business' }]);
    // The record stays queryable, with its reason, and nothing decides it again.
    expect(
      await routes.rows(`select 1 from vendor_organization where id = $1`, [application.id]),
    ).toHaveLength(1);
    expect(outcomeOf(await reject(seniorA, application.id))).toEqual([409, 'STATE_CONFLICT']);
    expect(outcomeOf(await approve(seniorA, application.id))).toEqual([409, 'STATE_CONFLICT']);
  });

  // Break caught (state-machines.md section 24): a rejection that records the decision and leaves the account's outstanding setup grants, recovery requests and delivery jobs live. None exists before an approval in the ordinary
  // course, so they are arranged here as the administrator with the table guards off (the guards hold that none can be written), and the rejection must end them in its own transaction: a rejection that is refused ends nothing.
  it('ends every outstanding setup grant and recovery request of the account and cancels their messages, together with the rejection and not otherwise', async () => {
    const application = await made(ops);
    const account = application.vendor_account_id;
    const grant = randomUUID();
    const request = randomUUID();
    const tables = ['setup_grant', 'recovery_request'];
    for (const table of tables)
      await routes.admin.query(`alter table ${table} disable trigger user`);
    try {
      await routes.admin.query(
        `insert into setup_grant (id, principal_type, principal_id, purpose, token_hash, issued_at, expires_at, state)
         values ($1, 'VENDOR', $2, 'VENDOR_CREDENTIAL_SETUP', sha256(gen_random_uuid()::text::bytea), clock_timestamp(), clock_timestamp() + interval '30 minutes', 'PENDING')`,
        [grant, account],
      );
      await routes.admin.query(
        `insert into recovery_request (id, principal_type, principal_id, channel, token_hash, issued_at, expires_at, state)
         values ($1, 'VENDOR', $2, 'EMAIL', sha256(gen_random_uuid()::text::bytea), clock_timestamp(), clock_timestamp() + interval '30 minutes', 'PENDING')`,
        [request, account],
      );
    } finally {
      for (const table of tables)
        await routes.admin.query(`alter table ${table} enable trigger user`);
    }
    for (const [kind, type, record] of [
      ['SETUP_GRANT', 'SETUP_GRANT', grant],
      ['RECOVERY_LINK', 'RECOVERY_REQUEST', request],
    ] as const) {
      await routes.admin.query(
        `insert into credential_delivery_job (id, kind, redemption_record_type, redemption_record_id, principal_type, principal_id, channel, state,
                                              next_attempt_at, expires_at, provider_dedupe_id, payload_ciphertext, payload_nonce, payload_key_version, payload_envelope_version)
         values (gen_random_uuid(), $1, $2, $3, 'VENDOR', $4, 'EMAIL', 'QUEUED', clock_timestamp(), clock_timestamp() + interval '30 minutes',
                 'dedupe-' || gen_random_uuid()::text, '\x01'::bytea, '\x02'::bytea, 1, 1)`,
        [kind, type, record, account],
      );
    }
    const standing = async () => ({
      grants: await routes.rows<{ state: string }>(
        `select state from setup_grant where principal_id = $1`,
        [account],
      ),
      requests: await routes.rows<{ state: string }>(
        `select state from recovery_request where principal_id = $1`,
        [account],
      ),
      jobs: await routes.rows<{ state: string; erased: boolean }>(
        `select state, payload_ciphertext is null as erased from credential_delivery_job where principal_id = $1 order by kind`,
        [account],
      ),
    });
    expect(await standing()).toEqual({
      grants: [{ state: 'PENDING' }],
      requests: [{ state: 'PENDING' }],
      jobs: [
        { state: 'QUEUED', erased: false },
        { state: 'QUEUED', erased: false },
      ],
    });

    // A rejection that is refused (a version that moved) ends nothing.
    expect(outcomeOf(await reject(seniorA, application.id, 'x', '"stale"'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect((await standing()).grants).toEqual([{ state: 'PENDING' }]);
    expect((await standing()).requests).toEqual([{ state: 'PENDING' }]);

    // The rejection that is made ends all of it, with the decision.
    expect(outcomeOf(await reject(seniorA, application.id, 'Not a registered business'))).toEqual([
      200,
      undefined,
    ]);
    expect((await stored(application))?.operational_status).toBe('REJECTED');
    expect(await standing()).toEqual({
      grants: [{ state: 'SUPERSEDED' }],
      requests: [{ state: 'SUPERSEDED' }],
      jobs: [
        { state: 'CANCELLED', erased: true },
        { state: 'CANCELLED', erased: true },
      ],
    });
  });

  // Break caught: the reason being checked after the record is read, so that a refusal tells an officer about a record before it tells them what is missing.
  it('needs its reason before the record is read: REASON_REQUIRED, even on a stale version', async () => {
    const application = await made(ops);
    const stale = '"' + 'A'.repeat(43) + '"';
    for (const body of [
      { approved: false },
      { approved: false, reason: '' },
      { approved: false, reason: '   ' },
    ]) {
      expect(outcomeOf(await decide(seniorA, application.id, body, stale))).toEqual([
        status(ErrorCode.ReasonRequired),
        'REASON_REQUIRED',
      ]);
    }
    // (A record that is not there is told by the guard, before the service is asked: NOT_FOUND.)
    expect(outcomeOf(await decide(seniorA, randomUUID(), { approved: false }, stale))[1]).toBe(
      'NOT_FOUND',
    );
    expect((await stored(application))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
  });

  it('refuses a reason the audit would refuse, naming it, before anything is written', async () => {
    const application = await made(ops);
    for (const reason of [
      'wrong number +233201234567',
      'see owner@asante.example',
      'two\nlines',
      'x'.repeat(1001),
    ]) {
      expect(outcomeOf(await reject(seniorA, application.id, reason))).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
    expect((await stored(application))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
  });

  it('is not undone by any operation: the contract names none that returns an application to review, and a request cannot carry a status', () => {
    const contract = parse(readFileSync(locateContract(import.meta.dirname), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string }>>;
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const operations = Object.entries(contract.paths)
      .filter(([path]) => path.startsWith('/vendor-organizations'))
      .flatMap(([, item]) => Object.values(item).map((operation) => operation.operationId ?? ''));
    expect(
      operations.filter((id) => /reopen|resubmit|review|restore|revive|undo/i.test(id)),
    ).toEqual([]);
    for (const schema of ['VendorOrganizationDecision', 'VendorOrganizationCreate']) {
      expect(Object.keys(contract.components.schemas[schema]?.properties ?? {})).not.toContain(
        'operational_status',
      );
    }
  });
});

describe('the version, and two officers deciding at once', () => {
  // Break caught: a decision made on a record that is not the one that was read.
  it('refuses a version that is no longer the record’s, and a decision on an application already decided', async () => {
    const application = await made(ops);
    const read = await etagOf(seniorA, application.id);
    expect((await approve(seniorA2, application.id, 'EMAIL')).status).toBe(200);
    expect(outcomeOf(await approve(seniorA, application.id, 'EMAIL', read))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await reject(seniorA, application.id, 'late', read))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    // A version read after the decision is the right version of a record that is no longer pending.
    expect(outcomeOf(await reject(seniorA, application.id, 'late'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(await grantsOf(application)).toHaveLength(1);
    expect(await jobsOf(application)).toHaveLength(1);
  });

  it('refuses a missing version and one that is not a version', async () => {
    const application = await made(ops);
    const bare = await seniorA.client.post(
      `${PATH}/${application.id}/decision`,
      { approved: false, reason: 'x' },
      { origin: OPS },
    );
    expect(outcomeOf(bare)).toEqual([400, 'VALIDATION_FAILED']);
    expect(outcomeOf(await reject(seniorA, application.id, 'x', 'W/"weak"'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    expect(outcomeOf(await reject(seniorA, application.id, 'x', 'not-an-etag'))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
  });

  // Break caught: two approvers each issuing a grant, or each winning.
  it('lets one of two officers deciding together win, and the other is told it changed: one grant, one message', async () => {
    const application = await made(ops);
    const etag = await etagOf(seniorA, application.id);
    const [first, second] = await Promise.all([
      approve(seniorA, application.id, 'EMAIL', etag),
      approve(seniorA2, application.id, 'EMAIL', etag),
    ]);
    expect([first.status, second.status].toSorted()).toEqual([200, 409]);
    expect([first, second].map((answer) => outcomeOf(answer)[1]).toSorted()).toEqual(
      [undefined, 'STATE_CONFLICT'].toSorted(),
    );
    expect(await grantsOf(application)).toHaveLength(1);
    expect(await jobsOf(application)).toHaveLength(1);
    expect(
      await count(
        `select count(*) as n from audit_event where object_id = $1 and event_code = 'vendor.organization.approved'`,
        [application.id],
      ),
    ).toBe(1);
  });

  it('lets a rejection and an approval decide together with one winner, and a rejection that wins leaves no grant', async () => {
    const application = await made(ops);
    const etag = await etagOf(seniorA, application.id);
    const answers = await Promise.all([
      approve(seniorA, application.id, 'EMAIL', etag),
      reject(seniorA2, application.id, 'duplicate', etag),
    ]);
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 409]);
    const final = (await stored(application))?.operational_status;
    expect(['ACTIVE', 'REJECTED']).toContain(final);
    expect(await grantsOf(application)).toHaveLength(final === 'ACTIVE' ? 1 : 0);
  });
});

describe('who may decide, and the three people (AC-VENDOR-03)', () => {
  // Break caught: Ops Staff, who hold no approval, deciding what they made, or being told the wrong refusal.
  it('refuses Ops Staff, who make applications and decide none: PERMISSION_DENIED, on their own and on another’s', async () => {
    const own = await made(ops);
    const other = await made(seniorA);
    for (const application of [own, other]) {
      const etag = await etagOf(ops, application.id);
      expect(outcomeOf(await approve(ops, application.id, 'EMAIL', etag))).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
      expect(outcomeOf(await reject(ops, application.id, 'x', etag))).toEqual([
        403,
        'PERMISSION_DENIED',
      ]);
      expect((await stored(application))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
    }
  });

  // Break caught: a Senior Ops maker approving their own application, which the rule that the checker is not the maker exists to stop.
  it('refuses a Senior Ops maker deciding their own application: SELF_APPROVAL_FORBIDDEN, and accepts another Senior Ops of the hub', async () => {
    const application = await made(seniorA);
    const etag = await etagOf(seniorA, application.id);
    expect(outcomeOf(await approve(seniorA, application.id, 'EMAIL', etag))).toEqual([
      status(ErrorCode.SelfApprovalForbidden),
      'SELF_APPROVAL_FORBIDDEN',
    ]);
    expect(outcomeOf(await reject(seniorA, application.id, 'mine', etag))[1]).toBe(
      'SELF_APPROVAL_FORBIDDEN',
    );
    expect(await stored(application)).toMatchObject({
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
      decided_by: null,
    });
    expect(await grantsOf(application)).toEqual([]);
    expect((await approve(seniorA2, application.id, 'EMAIL')).status).toBe(200);
    expect(await stored(application)).toMatchObject({
      operational_status: 'ACTIVE',
      decided_by: seniorA2.identity.id,
    });
  });

  // Break caught: the exception for the highest authority being a bypass of more than the same-actor rule, or not being recorded.
  it('accepts a Platform Admin on an application it made, with both actors recorded, and lifts that rule and nothing else', async () => {
    const application = await made(admin);
    const response = await approve(admin, application.id, 'EMAIL');
    expect(outcomeOf(response)).toEqual([200, undefined]);
    expect(response.json()).toMatchObject({
      created_by: admin.identity.id,
      decided_by: admin.identity.id,
      operational_status: 'ACTIVE',
    });
    const [event] = await routes.rows<{
      detail: Record<string, unknown>;
      related_ids: Record<string, unknown>;
    }>(
      `select detail, related_ids from audit_event where object_id = $1 and event_code = 'vendor.organization.approved'`,
      [application.id],
    );
    expect(event?.detail).toMatchObject({ decider_is_maker: true });
    expect(event?.related_ids).toMatchObject({
      created_by: admin.identity.id,
      decided_by: admin.identity.id,
    });
    expect(await grantsOf(application)).toHaveLength(1);

    // The exception lifts the same-actor rule only: a kind that was never registered is refused for it as for everyone, and a rejection still needs its reason.
    const onlyEmail = await made(admin, { recovery_phone: undefined });
    expect(outcomeOf(await approve(admin, onlyEmail.id, 'PHONE'))[1]).toBe(
      'CREDENTIAL_DELIVERY_FAILED',
    );
    expect(outcomeOf(await decide(admin, onlyEmail.id, { approved: false }))[1]).toBe(
      'REASON_REQUIRED',
    );
    expect((await stored(onlyEmail))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
  });

  it('lets a Senior Ops decide what a Platform Admin made, and a Platform Admin decide what another made, in any hub', async () => {
    const byAdmin = await made(admin);
    expect((await approve(seniorA, byAdmin.id, 'EMAIL')).status).toBe(200);
    const inB = await made(admin, { responsible_hub_id: HUB_B });
    expect((await approve(admin, inB.id, 'EMAIL')).status).toBe(200);
    const byOps = await made(ops);
    expect((await reject(admin, byOps.id, 'duplicate')).status).toBe(200);
  });

  // Break caught: a Senior Ops deciding in a hub that is not theirs, or being told whether an application exists in a hub they may not know.
  // AC-VENDOR-13: the approval is own-hub, and the decision of another hub's application is PERMISSION_DENIED (the correction batch of 29 November 2026). The authorized staff read keeps the informative HUB_SCOPE_VIOLATION.
  it('refuses a Senior Ops of another hub: PERMISSION_DENIED, and an application that does not exist: NOT_FOUND', async () => {
    const application = await made(ops);
    const etag = await etagOf(seniorA, application.id);
    expect(outcomeOf(await approve(seniorB, application.id, 'EMAIL', etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect(outcomeOf(await reject(seniorB, application.id, 'x', etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    expect((await seniorB.client.get(`${PATH}/${application.id}`)).status).toBe(403);
    expect(outcomeOf(await seniorB.client.get(`${PATH}/${application.id}`))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    expect(outcomeOf(await approve(seniorA, randomUUID(), 'EMAIL', etag))).toEqual([
      404,
      'NOT_FOUND',
    ]);
    expect(await stored(application)).toMatchObject({
      operational_status: 'PENDING_SENIOR_OPS_REVIEW',
    });
    expect(await grantsOf(application)).toEqual([]);
    const inB = await made(admin, { responsible_hub_id: HUB_B });
    expect(
      outcomeOf(await approve(seniorA, inB.id, 'EMAIL', await etagOf(seniorB, inB.id))),
    ).toEqual([403, 'PERMISSION_DENIED']);
  });

  it('is not for a caller with no session, a reader without the approval, a vendor, or a request without the token', async () => {
    const application = await made(ops);
    const etag = await etagOf(seniorA, application.id);
    const body = { approved: true, delivery_channel: 'EMAIL' };
    const anonymous = await routes.browser().post(`${PATH}/${application.id}/decision`, body, {
      origin: OPS,
      headers: { 'if-match': etag },
    });
    expect(anonymous.status).toBe(401);
    expect(outcomeOf(await decide(finance, application.id, body, etag))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    const arranged = await routes.vendor();
    const browser = routes.browser(arranged.device.credential.token);
    expect((await routes.signIn(browser, arranged.row.accountIdentifier, SECRET)).status).toBe(200);
    const asVendor = await browser.post(`${PATH}/${application.id}/decision`, body, {
      origin: OPS,
      headers: { 'if-match': etag },
    });
    expect([401, 403]).toContain(asVendor.status);
    const bare = routes.kit.client.fork();
    const noToken = await bare.post(`${PATH}/${application.id}/decision`, body, {
      origin: OPS,
      headers: { 'if-match': etag, cookie: `melarc_session=${seniorA.token}` },
      csrf: 'omit',
    });
    expect(outcomeOf(noToken)).toEqual([403, 'CSRF_VALIDATION_FAILED']);
    expect((await stored(application))?.operational_status).toBe('PENDING_SENIOR_OPS_REVIEW');
  });
});
