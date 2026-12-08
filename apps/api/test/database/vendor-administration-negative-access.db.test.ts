import { randomBytes, randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fileContractSource } from '../../src/platform/contract/contract-source.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { renderExposition } from '../../src/platform/metrics/exposition.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { IMPLEMENTED_OPERATIONS } from '../../src/tools/contract/implemented-scope.js';
import { BUNDLE_IDS, GRANTS } from '../../src/tools/seed/bundles.js';
import { insertVendorLocation } from './support/pickups.js';
import { seedHubConfiguration } from './support/seeded.js';
import { OPS, outcomeOf, type Actor } from './support/staff-routes.js';
import {
  HUB_A,
  HUB_B,
  SECRET,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * S8.29, negative access at the five surfaces for vendor administration (engineering-standards.md section 3.1; the master specification section 37.6; the security matrix, families C, L and U: `GBT-C10`, `GBT-L10` to
 * `GBT-L15`, `GBT-L17`, `GBT-U3`, `GBT-U5`; `AC-VSUSP-18`, `AC-VSUSP-19`, `AC-VLOC-09`; the owner's decisions D-08-07 and D-08-11). The rest of the access matrix of the slice is the sweep of every operation read from the contract
 * (`negative-access-sweep.db.test.ts`: no session, the wrong principal, the existence rule, and a vendor that forges a scope at the database), which these operations joined when they were built; **what is here is what that sweep
 * cannot say**:
 *
 * - **Query**: the three control records (the suspension and its held items, the security hold, the allowance) at the database, under the contexts that could reach them: a vendor, its own and another's, with the scope it
 *   forges; a hub's Senior Ops through the vendor master and through the key of the worklist; the Platform Admin.
 * - **API**: a vendor with an open security hold signs in and reads nothing of it, in any read a vendor may make; a suspended vendor is told what a wrong secret is told (D-08-07: the vendor reads nothing of its own suspension).
 * - **The sinks of the work** (the ledger, the outbox and the messages, the registry the private metrics endpoint serves and the log of the API): **the setup grant of an approval, the recovery channel the application was
 *   made with, and the vendor's secret are in none of them**, and the free words an officer typed to give a reason are in neither the metrics nor the log. **A sweep that cannot fail proves nothing**: the finder is shown to see,
 *   by planting each into each kind of sink and finding it there.
 *
 * What is not a surface of this slice, said here so that it is not read as covered: there is no export (no operation produces one) and no file an operation serves of a vendor's record. The notice of an escalation, which
 * reaches the vendor's contact and the recipient, is held by `vendor-held-items-escalation-routes.db.test.ts` (the addresses are in no row, no log and no message the lane keeps).
 */

const ORGANISATIONS = '/api/v1/vendor-organizations';
const HOLDS = '/api/v1/vendor-suspension-holds';
const API_PREFIX = '/api/v1';

let routes: VendorRoutes;
let admin: Actor;
let seniorA: Actor;
let seniorB: Actor;
let opsA: Actor;
let finance: Actor;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  admin = await routes.platformAdmin();
  seniorA = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  opsA = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  finance = await routes.actor(BUNDLE_IDS.finance, null);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const versionOf = async (id: string): Promise<string> => {
  const read = await admin.client.get(`${ORGANISATIONS}/${id}`);
  expect(read.status, read.text).toBe(200);
  return read.header('etag') ?? '';
};
const post = (
  actor: Actor,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<TestResponse> => actor.client.post(url, body, { origin: OPS, headers });
const suspend = async (vendor: ArrangedVendor, reason: string): Promise<TestResponse> =>
  post(
    admin,
    `${ORGANISATIONS}/${vendor.row.organizationId}/suspension`,
    { grounds: 'NON_PAYMENT_OVERDUE', reason },
    { 'If-Match': await versionOf(vendor.row.organizationId) },
  );
const openHold = (vendor: ArrangedVendor, reason: string): Promise<TestResponse> =>
  post(
    admin,
    `${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`,
    { reason },
    { 'Idempotency-Key': randomUUID() },
  );

/**
 * An order as the receiving flow leaves it, arranged past the flow's guards for the one statement (the replica role switches the triggers and the keys of the administrator's own session off, and is put back): the
 * suspension reads an order's state, its hub and its vendor and nothing of how it was made.
 */
async function arrangeOrder(vendor: ArrangedVendor, hub: string): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(`set session_replication_role = replica`);
  try {
    await routes.admin.query(
      `insert into "order" (id, code, pickup_intake_id, responsible_hub_id, fulfilment_state, commercial_state, commercial_mode, recipient, origin_zone_snapshot,
          destination_zone_snapshot, destination_zone_resolution, derived_delivery_date, size_class, size_class_selected_by, is_high_value, lane, price_components_snapshot,
          initial_commitment_id, created_by, vendor_organization_id, locked_price_minor, locked_at, payer_allocation)
       values ($1, $2, $3, $4, 'AWAITING_RECIPIENT_CONFIRMATION', null, null, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'SERVER_RESOLVED', '2026-12-01', 'SMALL', $5, false, 'DOORSTEP', '{}'::jsonb, $6, $5, $7,
          null, null, null)`,
      [
        id,
        `ORD-${id.slice(0, 6).toUpperCase()}`,
        randomUUID(),
        hub,
        randomUUID(),
        randomUUID(),
        vendor.row.organizationId,
      ],
    );
  } finally {
    await routes.admin.query(`set session_replication_role = origin`);
  }
  return id;
}

/**
 * Twelve random letters, to make the words of a reason this file types unique from run to run. **Never a random identifier**: the screening of a note refuses a telephone number in any form a person
 * in Ghana writes one, digits in groups included (`src/platform/audit/phone-in-text.ts`), and about one identifier in two hundred holds one (`...-4c00-9593-0884...` reads as 0095930884), so a
 * reason that carried an identifier was now and then refused with nothing wrong (#120's first CI run, 8 December 2026: 963 of 200,000 such reasons hold a number, and none made of letters can).
 */
const letters = (): string =>
  Array.from(randomBytes(12), (byte) => String.fromCharCode(97 + (byte % 26))).join('');

/** A vendor's context, with the key of the operation it is in (none: the context of a request that holds no key). */
const vendorContext = (vendor: ArrangedVendor, authorizationKey?: string): SecurityContext => ({
  principalType: 'VENDOR',
  principalId: vendor.row.accountId,
  sessionId: randomUUID(),
  surface: 'VENDOR_PWA',
  vendorOrganizationId: vendor.row.organizationId,
  ...(authorizationKey === undefined ? {} : { authorizationKey }),
  correlationId: 'negative-access-vendor-administration',
});
const staffContext = (
  actor: Actor,
  authorizationKey: string,
  hubs: readonly string[] | 'ALL',
): SecurityContext => ({
  principalType: 'STAFF',
  principalId: actor.identity.id,
  surface: 'OPS_PORTAL',
  authorizationKey,
  hubScopeMode: hubs === 'ALL' ? 'ALL' : 'SET',
  authorizedHubIds: hubs === 'ALL' ? [HUB_A, HUB_B] : hubs,
  correlationId: 'negative-access-vendor-administration',
});
/** What a vendor that has forged the scope of an all-hub reader of vendors would present at the database. */
const FORGED = `select set_config('melarc.authorization_key', 'vendor.read', true), set_config('melarc.hub_scope_mode', 'ALL', true), set_config('melarc.authorized_hub_ids', '${HUB_A},${HUB_B}', true)`;

/** How many rows of a table a context reads, which is what its policies leave of it. */
const rowsRead = (
  context: SecurityContext,
  table: string,
  where = 'true',
  forge?: string,
): Promise<number> =>
  routes.built.service.transactionWithContext(context, async (tx) => {
    if (forge !== undefined) await tx.execute(sql.raw(forge));
    const result = await tx.execute(
      sql.raw(`select count(*)::int as n from ${table} where ${where}`),
    );
    return (result.rows[0] as { n: number }).n;
  });

const CONTROL_RECORDS = [
  'security_risk_hold',
  'vendor_suspension',
  'vendor_suspension_hold',
] as const;

describe('the control records at the database (query surface; GBT-C10, GBT-L10 to GBT-L14, GBT-L17)', () => {
  let held: ArrangedVendor;
  let suspended: ArrangedVendor;
  let inHubB: ArrangedVendor;

  beforeAll(async () => {
    held = await routes.vendor();
    suspended = await routes.vendor();
    inHubB = await routes.vendor({ hubId: HUB_B });
    for (const vendor of [held, suspended, inHubB]) {
      await insertVendorLocation(routes.admin, vendor.row.organizationId);
    }
    expect((await openHold(held, 'A concern the subject is not told')).status).toBe(201);
    await arrangeOrder(suspended, HUB_A);
    expect((await suspend(suspended, 'Six weeks unpaid')).status).toBe(200);
    await arrangeOrder(inHubB, HUB_B);
    expect((await suspend(inHubB, 'Six weeks unpaid')).status).toBe(200);
  }, 120_000);

  // Break caught: a policy whose Vendor branch reads a record about the vendor itself (telling the subject is the failure mode), or falls through to the staff branch under a forged scope; a vendor that reads another's.
  it('reads no hold and no suspension of its own or of another vendor, whatever scope it forges, and no other vendor’s organisation, location or allowance (GBT-C10, GBT-L10)', async () => {
    // The control: the records are there, for the reader who may read them.
    const reader = staffContext(admin, 'vendor.read', 'ALL');
    for (const table of CONTROL_RECORDS) {
      expect(
        await rowsRead(reader, table),
        `${table} as the Platform Admin reads it`,
      ).toBeGreaterThan(0);
    }

    for (const forge of [undefined, FORGED]) {
      const how = forge === undefined ? 'as it is' : 'with a forged scope';
      for (const vendor of [held, suspended]) {
        for (const table of CONTROL_RECORDS) {
          expect(
            await rowsRead(vendorContext(vendor), table, 'true', forge),
            `${table} ${how}`,
          ).toBe(0);
        }
      }
      // Another vendor's records of the kinds a vendor reads of itself: none of them, with the key of the operation held and without it. Its own location is read only with the key (the policy asks for one), which is the
      // control that the zero for another's is the vendor's own boundary and not a missing key.
      const mine = vendorContext(held);
      const managing = vendorContext(held, 'vendor.pickup_location.manage');
      for (const table of [
        'vendor_organization',
        'vendor_pickup_location',
        'vendor_account_allowance',
      ]) {
        const column = table === 'vendor_organization' ? 'id' : 'vendor_organization_id';
        for (const context of [mine, managing]) {
          expect(
            await rowsRead(context, table, `${column} = '${suspended.row.organizationId}'`, forge),
            `another vendor's ${table} ${how}`,
          ).toBe(0);
          expect(
            await rowsRead(context, table, `${column} = '${inHubB.row.organizationId}'`, forge),
            `another hub's vendor's ${table} ${how}`,
          ).toBe(0);
        }
      }
      expect(
        await rowsRead(
          managing,
          'vendor_pickup_location',
          `vendor_organization_id = '${held.row.organizationId}'`,
          forge,
        ),
        `its own location ${how}`,
      ).toBe(1);
    }
  });

  // Break caught: a hub's Senior Ops that reaches a control record through the vendor master (the organisation they do read), or the all-hub reader's records through the key of the worklist.
  it('keeps the three control records from a hub’s Senior Ops, who reads the vendor master and the items their own hub answers for and nothing else (GBT-L11, GBT-L12, GBT-L13, GBT-L17)', async () => {
    const throughTheMaster = staffContext(seniorA, 'vendor.read', [HUB_A]);
    // The master is read (the premise of the row), and not one control record through it.
    expect(await rowsRead(throughTheMaster, 'vendor_organization')).toBeGreaterThan(0);
    for (const table of [...CONTROL_RECORDS, 'vendor_account_allowance']) {
      expect(await rowsRead(throughTheMaster, table), `${table} through the master`).toBe(0);
    }

    // The worklist's key reads the held items of its own hub: the hub's own, and not another's.
    const worklistA = staffContext(seniorA, 'vendor.held_parcel.decide', [HUB_A]);
    expect(
      await rowsRead(worklistA, 'vendor_suspension_hold', `responsible_hub_id = '${HUB_A}'`),
    ).toBeGreaterThan(0);
    expect(
      await rowsRead(worklistA, 'vendor_suspension_hold', `responsible_hub_id = '${HUB_B}'`),
    ).toBe(0);
    const worklistB = staffContext(seniorB, 'vendor.held_parcel.decide', [HUB_B]);
    expect(
      await rowsRead(worklistB, 'vendor_suspension_hold', `responsible_hub_id = '${HUB_B}'`),
    ).toBeGreaterThan(0);
    expect(
      await rowsRead(worklistB, 'vendor_suspension_hold', `responsible_hub_id = '${HUB_A}'`),
    ).toBe(0);
    // And the worklist's key reaches no other control record, and not the suspension itself (its reason and its maker are the all-hub reader's).
    for (const table of ['security_risk_hold', 'vendor_suspension', 'vendor_account_allowance']) {
      expect(await rowsRead(worklistA, table), `${table} through the worklist`).toBe(0);
    }
  });

  // Break caught: an all-hub reader that cannot read the records the others are kept from (a control that would make every refusal above "nothing was arranged").
  it('lets the Platform Admin, who holds vendor.read at every hub, read all three and the allowance (GBT-L14)', async () => {
    const reader = staffContext(admin, 'vendor.read', 'ALL');
    for (const table of [...CONTROL_RECORDS, 'vendor_account_allowance', 'vendor_organization']) {
      expect(await rowsRead(reader, table), table).toBeGreaterThan(0);
    }
    // Finance reads the allowance and the holds as it reads vendors, at every hub, and writes none (the policies' insert and update arms name other keys).
    expect(
      await rowsRead(staffContext(finance, 'vendor.read', 'ALL'), 'vendor_account_allowance'),
    ).toBeGreaterThan(0);
  });
});

describe('the operational answer a hub’s officer is given, and what a vendor is told (API surface; GBT-C10, GBT-L15)', () => {
  const LEAKY =
    /security[ _-]?(risk[ _-]?)?hold|risk[ _-]?hold|open_reason|opened_by|cleared_by|clear_reason|suspension|suspended|grounds/i;

  /** The operations a vendor may read: a `GET` with no body, on the browser session, that its fixed bundle holds the key of (or that is a `self` operation), at the vendor's own organisation where one names it. */
  function readsOfAVendor(organizationId: string): string[] {
    const contract = fileContractSource.load();
    const implemented = new Set<string>(IMPLEMENTED_OPERATIONS);
    const vendorKeys = new Set(
      GRANTS.filter((grant) => grant.bundleId === BUNDLE_IDS.vendor).map(
        (grant) => grant.permissionKey,
      ),
    );
    const found: string[] = [];
    for (const [path, item] of Object.entries(
      contract.paths as Record<string, Record<string, unknown>>,
    )) {
      const get = item.get as
        { operationId?: unknown; 'x-permission'?: unknown; security?: unknown } | undefined;
      if (typeof get?.operationId !== 'string' || !implemented.has(get.operationId)) continue;
      const security = Array.isArray(get.security)
        ? get.security
        : (contract.security as unknown[]);
      const schemes = new Set(
        (Array.isArray(security) ? security : []).flatMap((requirement: unknown) =>
          typeof requirement === 'object' && requirement !== null ? Object.keys(requirement) : [],
        ),
      );
      const permission = String(get['x-permission']);
      if (!schemes.has('browserSession')) continue;
      if (permission !== 'self' && !vendorKeys.has(permission)) continue;
      found.push(`${API_PREFIX}${path.replaceAll(/\{\w+\}/g, organizationId)}`);
    }
    return found.toSorted();
  }

  // Break caught: a read of the vendor's own that carries its hold (a field, a flag, the reason an officer typed, a refusal that says why): telling the subject is the failure mode.
  it('lets a vendor with an open security hold sign in and read what it may, and not one of its reads says there is a hold or why (GBT-C10; AC-VSUSP-18, -19)', async () => {
    const vendor = await routes.vendor();
    const reason = `A concern the vendor is not told ${letters()}`;
    expect((await openHold(vendor, reason)).status).toBe(201);
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );

    const paths = readsOfAVendor(vendor.row.organizationId);
    // The control: the sweep reads something (the session at least) and reads the reads a vendor has.
    expect(paths).toContain(`${API_PREFIX}/auth/session`);
    expect(paths.length).toBeGreaterThan(1);
    const answers: Record<string, string> = {};
    for (const path of paths) {
      const answer = await browser.get(path);
      answers[path] = `${String(answer.status)} ${answer.text}`;
    }
    expect(answers[`${API_PREFIX}/auth/session`]).toMatch(/^200 /);
    for (const [path, text] of Object.entries(answers)) {
      expect(text, path).not.toContain(reason);
      expect(LEAKY.exec(text)?.[0], path).toBeUndefined();
    }
    // The hold's own routes and the officer's reads are refused it, as for a record that does not exist.
    for (const path of [
      `${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`,
      `${ORGANISATIONS}/${vendor.row.organizationId}`,
      HOLDS,
    ]) {
      const refused = await browser.get(path);
      expect(refused.status, path).toBe(403);
      expect(refused.text, path).not.toContain(reason);
    }
  });

  // Break caught: a sign-in that tells a suspended vendor it is suspended (the reason, the grounds, a different refusal), so that the vendor reads its own suspension (D-08-07).
  it('tells a suspended vendor, at its next sign-in, exactly what a wrong secret is told (D-08-07)', async () => {
    const vendor = await routes.vendor();
    expect((await suspend(vendor, `Six weeks unpaid ${letters()}`)).status).toBe(200);
    const shape = (answer: TestResponse): unknown => {
      const strip = (value: unknown): unknown =>
        Array.isArray(value)
          ? value.map(strip)
          : typeof value === 'object' && value !== null
            ? Object.fromEntries(
                Object.entries(value)
                  .filter(([key]) => !/request/i.test(key))
                  .map(([key, inner]) => [key, strip(inner)]),
              )
            : value;
      return [answer.status, strip(answer.json())];
    };
    const wrong = await routes.signIn(
      routes.browser(vendor.device.credential.token),
      vendor.row.accountIdentifier,
      'not the secret at all',
    );
    const rightButSuspended = await routes.signIn(
      routes.browser(vendor.device.credential.token),
      vendor.row.accountIdentifier,
      vendor.secret,
    );

    expect(wrong.status).toBe(422);
    expect(shape(rightButSuspended)).toEqual(shape(wrong));
    expect(rightButSuspended.text).not.toMatch(LEAKY);
  });

  // Break caught: an officer's read of a vendor that tells the officer of a hub more than the operational yes or no, so that the hold reaches the staff who may not read it (a refusal that says why, a field that names it).
  it('gives a hub’s Ops officer the operational yes or no of a vendor with an open hold and nothing that names why (GBT-L15)', async () => {
    const vendor = await routes.vendor();
    const reason = `A concern the officer is not told ${letters()}`;
    expect((await openHold(vendor, reason)).status).toBe(201);

    const answer = await opsA.client.get(
      `${API_PREFIX}/vendors/${vendor.row.organizationId}/operational-eligibility`,
    );

    expect(outcomeOf(answer)).toEqual([200, undefined]);
    expect(answer.json()).toMatchObject({
      mayCreatePickup: false,
      mayConfirmVendorPaidOrder: false,
    });
    expect(answer.text).not.toContain(reason);
    expect(LEAKY.exec(answer.text)?.[0]).toBeUndefined();
    // The Senior Ops of that hub is refused the hold itself, and a vendor of another hub is not theirs to read.
    expect(
      outcomeOf(
        await seniorA.client.get(`${ORGANISATIONS}/${vendor.row.organizationId}/security-holds`),
      ),
    ).toEqual([403, 'PERMISSION_DENIED']);
  });
});

/** Where a text holds one of the names, as the evidence: the sink, and which. */
export function leaksOf(
  sinks: Readonly<Record<string, string>>,
  forbidden: Readonly<Record<string, string>>,
): string[] {
  return Object.entries(sinks).flatMap(([sink, text]) =>
    Object.entries(forbidden).flatMap(([name, value]) =>
      text.includes(value) ? [`${sink}: ${name}`] : [],
    ),
  );
}

describe('the grant, the recovery channel, the secret and the words of a reason reach no sink (GBT-U3, GBT-U5)', () => {
  const tag = randomUUID().slice(0, 8);
  const RECOVERY_EMAIL = `recovery.${tag}@sink.example`;
  const RECOVERY_PHONE = `+23320${String(Math.floor(1_000_000 + Math.random() * 8_999_999))}`;

  // Break caught: the token of a setup grant, an address typed once for the recovery of an account, a vendor's secret or the words of a reason in a read, the ledger, the outbox, a message, a metric or a line of the log.
  it('keeps the setup grant of an approval, the recovery channel and the secret out of every read, the ledger, the outbox, the messages, the metrics and the log, and the reasons out of the metrics and the log', async () => {
    const reads: Record<string, string> = {};
    const take = (label: string, answer: TestResponse): TestResponse => {
      reads[label] = `${String(answer.status)} ${answer.text}`;
      return answer;
    };
    const reasons: Record<string, string> = {};
    const why = (name: string): string => {
      reasons[name] = `Because of ${name} ${letters()}`;
      return reasons[name] ?? '';
    };

    // The application, its approval, the grant it issues, and the link that grant is sent as.
    const made = take(
      'creation',
      await post(
        opsA,
        ORGANISATIONS,
        {
          responsible_hub_id: HUB_A,
          legal_name: `Sink ${tag} Ltd`,
          contact_phone: '+233241234567',
          recovery_email: RECOVERY_EMAIL,
          recovery_phone: RECOVERY_PHONE,
        },
        { 'idempotency-key': randomUUID() },
      ),
    );
    expect(made.status, made.text).toBe(200);
    const application = made.json() as { id: string; vendor_account_id: string };
    take('the application', await seniorA.client.get(`${ORGANISATIONS}/${application.id}`));
    take(
      'the approval',
      await post(
        seniorA,
        `${ORGANISATIONS}/${application.id}/decision`,
        { approved: true, delivery_channel: 'EMAIL' },
        { 'if-match': await versionOf(application.id) },
      ),
    );
    const [grant] = await routes.rows<{ id: string }>(
      `select id from setup_grant where principal_type = 'VENDOR' and principal_id = $1`,
      [application.vendor_account_id],
    );
    const message = await routes.deliveredFor(routes.admin, grant?.id ?? '');
    expect(message?.token, 'the grant was issued and the message queued').toBeTruthy();
    take(
      'the application, approved',
      await seniorA.client.get(`${ORGANISATIONS}/${application.id}`),
    );
    take('the vendors', await admin.client.get(`${API_PREFIX}/ops/vendors`));
    take('the applications', await admin.client.get(ORGANISATIONS));

    // The allowance in both directions, a suspension that is lifted and made again and ends the relationship, and a security hold that is opened and cleared: each with a reason of words.
    const allowance = `${ORGANISATIONS}/${application.id}/allowance`;
    take(
      'the allowance enabled',
      await post(
        admin,
        `${allowance}/enable`,
        { reason: why('enabling') },
        {
          'If-Match': (await admin.client.get(allowance)).header('etag') ?? '',
        },
      ),
    );
    take(
      'the allowance disabled',
      await post(
        admin,
        `${allowance}/disable`,
        { reason: why('disabling') },
        {
          'If-Match': (await admin.client.get(allowance)).header('etag') ?? '',
        },
      ),
    );
    const vendor = await routes.vendor();
    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const id = vendor.row.organizationId;
    take('the suspension', await suspend(vendor, why('suspending')));
    take(
      'the lift',
      await post(
        admin,
        `${ORGANISATIONS}/${id}/suspension/lift`,
        { reason: why('lifting') },
        {
          'If-Match': await versionOf(id),
        },
      ),
    );
    take('the second suspension', await suspend(vendor, why('suspending again')));
    take(
      'the termination',
      await post(
        admin,
        `${ORGANISATIONS}/${id}/termination`,
        { reason: why('terminating') },
        {
          'If-Match': await versionOf(id),
        },
      ),
    );
    const other = await routes.vendor();
    const hold = take('the hold opened', await openHold(other, why('holding')));
    expect(hold.status).toBe(201);
    take(
      'the hold cleared',
      await post(
        admin,
        `/api/v1/security-holds/${(hold.json() as { id: string }).id}/clear`,
        { reason: why('clearing') },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    take(
      'the holds',
      await admin.client.get(`${ORGANISATIONS}/${other.row.organizationId}/security-holds`),
    );
    take('the worklist', await seniorA.client.get(HOLDS));

    // What the work left, in each place: the ledger, the outbox and the messages, the jobs and the grants stored, the metrics and the log.
    const textOf = async (query: string): Promise<string> =>
      (await routes.rows<{ text: string | null }>(query)).map((row) => row.text ?? '').join('\n');
    const sinks: Record<string, string> = {
      ...reads,
      'the audit ledger': await textOf(
        `select string_agg(to_jsonb(a)::text, chr(10)) as text from audit_event a`,
      ),
      'the outbox': await textOf(
        `select string_agg(to_jsonb(o)::text, chr(10)) as text from outbox o`,
      ),
      'the messages': await textOf(
        `select string_agg(to_jsonb(n)::text, chr(10)) as text from notification n`,
      ),
      'the delivery jobs': await textOf(
        `select string_agg(to_jsonb(j)::text, chr(10)) as text from credential_delivery_job j`,
      ),
      'the grants': await textOf(
        `select string_agg(to_jsonb(g)::text, chr(10)) as text from setup_grant g`,
      ),
      'the metrics': renderExposition(routes.metrics.snapshot(), []),
      'the log of the API': routes.kit.app.logs.text(),
    };
    // The control: something was read in each place, so that "nothing found" is not "nothing read".
    expect(reads.creation).toMatch(/^200 /);
    expect(reads['the approval']).toMatch(/^200 /);
    expect(sinks['the audit ledger']?.length).toBeGreaterThan(0);
    expect(sinks['the grants']?.length).toBeGreaterThan(0);
    expect(sinks['the metrics']?.length).toBeGreaterThan(0);
    expect(sinks['the log of the API']?.length).toBeGreaterThan(0);

    const forbidden: Record<string, string> = {
      'the setup token': message?.token ?? 'x',
      'the setup link': message?.link ?? 'x',
      'the recovery email': RECOVERY_EMAIL,
      'the recovery phone': RECOVERY_PHONE,
      'the vendor’s secret': SECRET,
    };
    expect(leaksOf(sinks, forbidden)).toEqual([]);
    // The words of a reason are the ledger's and the officers' own reads'; they are in no metric and no line of the log.
    const telemetry = {
      'the metrics': sinks['the metrics'] ?? '',
      'the log of the API': sinks['the log of the API'] ?? '',
    };
    expect(Object.keys(reasons)).toHaveLength(8);
    expect(leaksOf(telemetry, reasons)).toEqual([]);
    // And the control for that: the words are where they belong, the ledger's note of the act.
    expect(sinks['the audit ledger']).toContain(reasons.suspending ?? 'x');
  }, 300_000);

  // The finder is live: each name planted into each kind of sink is found there, and only there; a clean text finds none.
  it('sees a token, an address, a secret or a reason planted into a read, the ledger, a message, a metric or a line of the log, and sees nothing in a clean text', () => {
    const forbidden = { 'the setup token': 'tok-12345', 'the recovery email': 'rec@x.example' };
    for (const [sink, planted] of [
      ['a read', '{"link":"https://portal.example/#token=tok-12345"}'],
      ['an event of the ledger', '{"detail":{"address":"rec@x.example"}}'],
      ['a message', '{"destination":"rec@x.example"}'],
      ['a metric', 'setup_grants_total{token="tok-12345"} 1'],
      ['a line of the log', 'queued to rec@x.example'],
    ] as const) {
      const expected = Object.entries(forbidden)
        .filter(([, value]) => planted.includes(value))
        .map(([name]) => `${sink}: ${name}`);
      expect(expected.length, sink).toBeGreaterThan(0);
      expect(leaksOf({ [sink]: planted }, forbidden), sink).toEqual(expected);
    }
    expect(leaksOf({ clean: 'the officer approved the application' }, forbidden)).toEqual([]);
  });
});
