import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { IMPLEMENTED_OPERATIONS } from '../../src/tools/contract/implemented-scope.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { staffContext } from './support/doorstep-orders.js';
import {
  bundleThatApproves,
  dayEndsAt2359,
  loadArrangements,
  type Ready,
} from './support/load-approvals.js';
import {
  acknowledged,
  approvedLoad,
  loadOf,
  riderReads,
  staffReads,
  type Approved,
} from './support/load-receipts.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  contentTypesOf,
  expectRefused,
  formsOfNumber,
  refusalOf,
  refusedToEveryoneElse,
  retriedBy,
  riderCaller as riding,
  runEffectsOf,
  sent,
  signedInVendor,
  sinksText,
  staffCaller as staff,
  vendorCaller as sending,
  revoked,
  type Caller,
} from './support/negative-access.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 7 of 9): **the approval of a load, its receipt, the reports against it, its recall and the rider's start refuse whoever may not make them**, at the five surfaces of
 * `standards/engineering-standards.md` section 3.1 and for the rows of `standards/security-test-matrix.md` they are held to (`GBT-D4`, `GBT-D5`, `GBT-D7` at the database, `GBT-I3`, `GBT-I4` and `GBT-I6` for the retries). The
 * operations are `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval`, `acknowledgeDeliveryRunLoad`, `recordDeliveryRunLoadReceipt`, `reportLoadDiscrepancy`, `resolveLoadDiscrepancy`, `recallDeliveryRunLoad` and
 * `startDeliveryRun` (`dispatchDeliveryRun` is withdrawn: no route serves it). **`dispatch.run.dispatch` is granted to no bundle**, so the officer that holds it here is a fixture bundle. For each operation, **a valid
 * control succeeds** and **each principal that must be refused is refused with its own status and code and leaves nothing behind** (no approval, attempt, receipt, report, recall or cash expectation, no event, no
 * envelope, no stored answer, no move of the run's state, version, rider or stops, no move of the parcels it carries): an officer of another hub that holds the key, an officer of the hub that does not, Finance, a
 * session that lost the key or was revoked, a Vendor, the rider that holds the run, a rider that does not and the rider the run was taken from. The rules of the load themselves are the files' of the load
 * (`delivery-run-approval`, `-receipt`, `-recovery`, `-recall`, `-start`); this file holds who is let in, what a refusal leaves, and what a retry is told.
 *
 * **A closed day (decision 5 of 22 December 2026):** its runs are fixtures dated today and no case makes a run through the planning route, so **every case runs on every day, a Sunday included** (shown on 22 December 2026 by reading today as a closed day: nothing failed and nothing is deferred).
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-load-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let vendorBrowser: TestClient;
let officer: Actor;
let senior: Actor;
let approver: Actor;
let approverB: Actor;
let finance: Actor;
let stranger: ArrangedRider;
let approverBundle: string;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let checkedIn: ReturnType<typeof loadArrangements>['checkedIn'];
let confirmedRun: ReturnType<typeof loadArrangements>['confirmedRun'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const RUNS = `${API}/delivery-runs`;
const recipientPays = { intent: 'RECIPIENT_PAYS' } as const;
const someApprover = (): Promise<Actor> => routes.actor(approverBundle, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  approverBundle = await bundleThatApproves(routes);
  approver = await someApprover();
  approverB = await routes.actor(approverBundle, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  ({ parcel, checkedIn, confirmedRun, releasedRun } = loadArrangements(
    routes,
    vendor,
    days,
    officer,
  ));
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await dayEndsAt2359(routes);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

/** A confirmed run of today, whose rider is a rider that was not the first: the first is **the rider the run was taken from** (the run was given to the second before anything was approved). */
interface Prepared {
  readonly ready: Ready;
  readonly former: ArrangedRider;
}
async function prepared(count = 1): Promise<Prepared> {
  const first = await confirmedRun(Array.from({ length: count }, () => parcel(recipientPays)));
  const next = await checkedIn();
  await routes.admin.query(
    `update delivery_run set assigned_rider_id = $2, assigned_at = now() where id = $1`,
    [first.run.id, next.rider.id],
  );
  return {
    ready: { ...first, rider: next.rider, registration: next.registration },
    former: first.rider,
  };
}

const approve = (
  who: Caller,
  id: string,
  token: string,
  etag: string,
  key: string = randomUUID(),
  more: Record<string, unknown> = {},
) =>
  sent(
    who,
    'post',
    `${RUNS}/${id}/approve-load`,
    { review_token: token, ...more },
    {
      'If-Match': etag,
      'Idempotency-Key': key,
    },
  );

const withdraw = (
  who: Caller,
  id: string,
  etag: string,
  key: string = randomUUID(),
  reason = 'The list is to be redone',
) =>
  sent(
    who,
    'post',
    `${RUNS}/${id}/withdraw-approval`,
    { reason },
    {
      'If-Match': etag,
      'Idempotency-Key': key,
    },
  );

const record = (
  who: Caller,
  id: string,
  approved: Approved,
  etag: string,
  key: string = randomUUID(),
  method: 'PHONE_CALL' | 'IN_PERSON' = 'PHONE_CALL',
) =>
  sent(
    who,
    'post',
    `${RUNS}/${id}/record-receipt`,
    {
      approval_id: approved.approval,
      review_token: approved.token,
      confirmation_method: method,
      reason: 'CONNECTIVITY_LOSS',
    },
    { 'If-Match': etag, 'Idempotency-Key': key },
  );

const acknowledge = (who: Caller, id: string, approved: Approved, etag: string) =>
  sent(
    who,
    'post',
    `${RUNS}/${id}/acknowledge-load`,
    { approval_id: approved.approval, review_token: approved.token },
    { 'If-Match': etag },
  );

const start = (who: Caller, id: string, etag: string) =>
  sent(who, 'post', `${RUNS}/${id}/start`, undefined, { 'If-Match': etag });

const reportOf = (
  who: Caller,
  id: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
) => sent(who, 'post', `${RUNS}/${id}/load-discrepancies`, body, { 'Idempotency-Key': key });

const resolve = (
  who: Caller,
  id: string,
  report: string,
  key: string = randomUUID(),
  incident = 'INC-NA-1',
) =>
  sent(
    who,
    'post',
    `${RUNS}/${id}/load-discrepancies/${report}/resolve`,
    { resolution: 'REMOVED_AND_HELD', incident_reference: incident },
    { 'Idempotency-Key': key },
  );

const recall = (who: Caller, id: string, etag: string, body: Record<string, unknown> = {}) =>
  sent(who, 'post', `${RUNS}/${id}/recall-load`, body, { 'If-Match': etag });

/** What every write of the staff that holds the dispatch key refuses: with the run counted before and after, and a run that does not exist told as such. */
async function refusedOnALoad(
  run: Prepared,
  ask: (who: Caller, id: string) => Promise<TestResponse>,
): Promise<void> {
  const effects = () => runEffectsOf(routes, run.ready.run.id);
  await refusedToEveryoneElse(routes, {
    capable: someApprover,
    key: 'dispatch.run.dispatch',
    effects,
    ask: (who) => ask(who, run.ready.run.id),
    finance,
    vendor: vendorBrowser,
    // The guard tells a run of another hub from one that does not exist, to a staff member alone: an approver of another hub is told `HUB_SCOPE_VIOLATION`.
    foreign: [approverB, 403, 'HUB_SCOPE_VIOLATION'],
    // The routes of the officer serve the Ops portal alone: a rider is refused by the surface, whatever it holds, before the assignment is looked at.
    riders: [
      ['the rider that holds the run', run.ready.rider, 403, 'PERMISSION_DENIED'],
      ['a rider of another run', stranger, 403, 'PERMISSION_DENIED'],
      ['the rider the run was taken from', run.former, 403, 'PERMISSION_DENIED'],
    ],
    // An officer of the hub holds every other key of the planning and not this one: no bundle holds it until the owner gives it.
    others: [
      ['an officer of the hub without the dispatch key', staff(officer), 403, 'PERMISSION_DENIED'],
    ],
  });
  await expectRefused(
    'a run that does not exist',
    effects,
    () => ask(staff(approver), randomUUID()),
    [404, 'NOT_FOUND'],
  );
}

/** What every act of the rider refuses: the officer and the rest by the surface, a rider that does not hold the run (or no longer holds it, or a run that is not there) by the operation, all alike. */
async function refusedOnARidersAct(
  run: Prepared,
  ask: (who: Caller, id: string) => Promise<TestResponse>,
): Promise<void> {
  const effects = () => runEffectsOf(routes, run.ready.run.id);
  const ended = await someApprover();
  await revoked(routes, ended.sessionId);
  for (const [label, who, expected] of [
    ['a revoked session', staff(ended), [401, 'SESSION_INVALID']],
    [
      'an officer of the hub (the route is the Rider app’s)',
      staff(approver),
      [403, 'PERMISSION_DENIED'],
    ],
    ['Finance', staff(finance), [403, 'PERMISSION_DENIED']],
    ['the Vendor that sent the parcels', sending(vendorBrowser), [403, 'PERMISSION_DENIED']],
    ['a rider of another run', riding(stranger), [422, 'NOT_ASSIGNED_RIDER']],
    ['the rider the run was taken from', riding(run.former), [422, 'NOT_ASSIGNED_RIDER']],
  ] as const) {
    await expectRefused(label, effects, () => ask(who, run.ready.run.id), expected);
  }
  await expectRefused(
    'a run that does not exist',
    effects,
    () => ask(riding(run.ready.rider), randomUUID()),
    [422, 'NOT_ASSIGNED_RIDER'],
  );
  // A run that is not the rider's and a run that is not there are told the same, to the letter.
  const strip = (text: string): string => text.replace(/"request_id":"[^"]+"/, '');
  expect(strip((await ask(riding(stranger), run.ready.run.id)).text)).toEqual(
    strip((await ask(riding(stranger), randomUUID())).text),
  );
}

describe('the approval of a load (approveDeliveryRunLoad, withdrawDeliveryRunApproval; API and cached-response surfaces; GBT-I3, GBT-I4, GBT-I6)', () => {
  // Break caught: a load approved by a principal that must be refused (another hub's approver, an officer without the key, Finance, a Vendor, a rider of any run), or a refusal that wrote an approval, an attempt or an event.
  it('is approved by the officers that hold the dispatch key of the hub alone, and every other principal is refused with nothing written', async () => {
    const run = await prepared();
    const id = run.ready.run.id;
    const shown = await staffReads(senior, id);
    const token = shown.run.review_token ?? '';
    expect(token).not.toBe('');
    await refusedOnALoad(run, (who, run_) => approve(who, run_, token, shown.etag));
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): a stored answer of an approval (the run, its blockers and its token) told to a session that lost the hub or the key, a changed body accepted under the key, or the approval written twice.
  it('is the first answer to the officer that approved, and never an answer to a session that lost the hub or the key', async () => {
    const run = await prepared();
    const id = run.ready.run.id;
    const shown = await staffReads(senior, id);
    const token = shown.run.review_token ?? '';
    const before = await runEffectsOf(routes, id);
    await retriedBy(routes, {
      capable: someApprover,
      key: 'dispatch.run.dispatch',
      effects: () => runEffectsOf(routes, id),
      ask: (who, key, changed) =>
        approve(who, id, token, shown.etag, key, changed ? { kept: [] } : {}),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
    const after = await runEffectsOf(routes, id);
    expect(after.delivery_run_approval, 'one approval, whatever the retries').toBe(
      Number(before.delivery_run_approval) + 1,
    );
    expect(after['all outbox'], 'nobody is told anything by an approval').toBe(
      before['all outbox'],
    );
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught: a refused approval whose record is lost (the attempt and the event of the refusal are written where the rule says so, and nothing else), or one that moved the run or approved a load that cannot be.
  it('keeps the record of an approval the load refused, and nothing else of it', async () => {
    // A released draft whose parcels nobody has called yet: its load cannot be approved, and the refusal is written (the attempt and the event) before it is answered.
    const ready = await releasedRun([parcel(recipientPays)]);
    const id = ready.run.id;
    const shown = await staffReads(senior, id);
    const before = await runEffectsOf(routes, id);
    const refused = await approve(
      staff(await someApprover()),
      id,
      shown.run.review_token ?? '',
      shown.etag,
    );
    expect([409, 422]).toContain(refused.status);
    const after = await runEffectsOf(routes, id);
    expect(after.delivery_run_approval_attempt).toBe(
      Number(before.delivery_run_approval_attempt) + 1,
    );
    expect(after.audit_event, 'the refusal is recorded (dispatch.run.rollback)').toBeGreaterThan(
      Number(before.audit_event),
    );
    expect(after.delivery_run_approval, 'no approval').toBe(before.delivery_run_approval);
    expect(after.state, 'the run did not move').toBe(before.state);
    expect(after['all outbox']).toBe(before['all outbox']);
  });

  // Break caught: an approval withdrawn by a principal that must be refused, or a refusal that ended the approval, moved the run or wrote an event; or the stored withdrawal told to a session that lost the hub or the key.
  it('is withdrawn by the officers that hold the dispatch key of the hub alone, and the withdrawal is the first answer to the officer that made it', async () => {
    const run = await prepared();
    const id = run.ready.run.id;
    const approved = await approvedLoad(run.ready, approver, senior);
    const etag = (await staffReads(senior, id)).etag;
    await refusedOnALoad(run, (who, run_) => withdraw(who, run_, etag));
    const before = await runEffectsOf(routes, id);
    await retriedBy(routes, {
      capable: someApprover,
      key: 'dispatch.run.dispatch',
      effects: () => runEffectsOf(routes, id),
      ask: (who, key, changed) =>
        withdraw(who, id, etag, key, changed ? 'Another word' : 'The list is to be redone'),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
    const after = await runEffectsOf(routes, id);
    expect(after.state, 'the withdrawal moved the run’s token').not.toBe(before.state);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(approved.approval).not.toBe('');
  });
});

describe('the receipt of a load (acknowledgeDeliveryRunLoad, recordDeliveryRunLoadReceipt; API and cached-response surfaces; GBT-D7, GBT-I3, GBT-I4, GBT-I6)', () => {
  // Break caught: a load received by a principal that must be refused (a staff member on the rider's route, a rider that does not hold the run or no longer holds it, a Vendor), or a refusal that dispatched the run, wrote a receipt or a cash expectation, or moved a parcel.
  it('is received by the rider that holds the run alone, and every other principal is refused with nothing written', async () => {
    const run = await prepared(2);
    const approved = await approvedLoad(run.ready, approver, senior);
    const etag = (await riderReads(run.ready.rider, run.ready.run.id)).etag;
    await refusedOnARidersAct(run, (who, id) => acknowledge(who, id, approved, etag));
    const before = await runEffectsOf(routes, run.ready.run.id);
    const done = await acknowledged(run.ready.rider, approved);
    expect(done.status, done.text).toBe(200);
    const after = await runEffectsOf(routes, run.ready.run.id);
    expect(after.delivery_run_receipt).toBe(Number(before.delivery_run_receipt) + 1);
    // One expectation of cash for each parcel whose recipient owes an amount, in the run's own table (`GBT-D7`: a rider reads none of them, the rider's own included).
    expect(after.rider_cash_custody).toBe(Number(before.rider_cash_custody) + 2);
    expect(after.state, 'the run is dispatched, the parcels assigned').not.toBe(before.state);
    expect(after['all outbox'], 'nobody is told anything by the receipt').toBe(
      before['all outbox'],
    );
    expect(after['all notification']).toBe(before['all notification']);
    // A receipt that stands for the approval is answered to the rider that holds the run, whatever token it brings, and never to the rider the run was taken from.
    const standing = await runEffectsOf(routes, run.ready.run.id);
    const again = await acknowledge(riding(run.ready.rider), run.ready.run.id, approved, '"stale"');
    expect(again.status, again.text).toBe(200);
    await expectRefused(
      'the rider the run was taken from, after the receipt stands',
      () => runEffectsOf(routes, run.ready.run.id),
      () => acknowledge(riding(run.former), run.ready.run.id, approved, '"stale"'),
      [422, 'NOT_ASSIGNED_RIDER'],
    );
    expect(await runEffectsOf(routes, run.ready.run.id), 'a repeat writes nothing').toEqual(
      standing,
    );
  });

  // Break caught: a receipt recorded by a principal that must be refused (another hub's approver, an officer without the key, a rider on the officer's route), or one that moved the run, wrote a receipt or an expectation; the stored answer of a receipt told to a session that lost the hub or the key.
  it('is recorded by the officers that hold the dispatch key of the hub alone, and the record is the first answer to the officer that made it', async () => {
    const run = await prepared(2);
    const id = run.ready.run.id;
    const approved = await approvedLoad(run.ready, approver, senior);
    const etag = (await staffReads(senior, id)).etag;
    await refusedOnALoad(run, (who, run_) => record(who, run_, approved, etag));
    const before = await runEffectsOf(routes, id);
    await retriedBy(routes, {
      capable: someApprover,
      key: 'dispatch.run.dispatch',
      effects: () => runEffectsOf(routes, id),
      ask: (who, key, changed) =>
        record(who, id, approved, etag, key, changed ? 'IN_PERSON' : 'PHONE_CALL'),
      status: 200,
      // A receipt that already stands for the approval named is answered before the `ETag` is compared, by design: a session that lost the hub is still refused, as a fresh key would be.
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
    const after = await runEffectsOf(routes, id);
    expect(after.delivery_run_receipt, 'one receipt, whatever the retries').toBe(
      Number(before.delivery_run_receipt) + 1,
    );
    expect(after.rider_cash_custody).toBe(Number(before.rider_cash_custody) + 2);
    expect(after['all outbox']).toBe(before['all outbox']);
  });

  // Break caught (`GBT-D7`): the cash expected of a rider read by a rider (its own or a colleague's), a Vendor or an officer of another hub: the table is read by the officers of the hub under the keys of the dispatch domain alone.
  it('shows the cash expected of a parcel to the officers of the hub alone, and to no rider and no Vendor (GBT-D7)', async () => {
    const run = await prepared(1);
    const approved = await approvedLoad(run.ready, approver, senior);
    expect((await acknowledged(run.ready.rider, approved)).status).toBe(200);
    const ids = (
      await routes.rows<{ id: string }>(
        `select id from rider_cash_custody where delivery_run_id = $1`,
        [run.ready.run.id],
      )
    ).map((row) => row.id);
    expect(ids).toHaveLength(1);
    const read = (context: SecurityContext): Promise<string[]> =>
      routes.built.service.transactionWithContext(context, async (tx) => {
        const found = await tx.execute(
          sql`select id from rider_cash_custody where id = any(${`{${ids.join(',')}}`}::uuid[])`,
        );
        return (found.rows as { id: string }[]).map((row) => row.id);
      });
    const rider = (who: ArrangedRider, key: string): SecurityContext => ({
      principalType: 'RIDER',
      principalId: who.id,
      riderId: who.id,
      sessionId: randomUUID(),
      surface: 'RIDER_ANDROID',
      authorizationKey: key,
      correlationId: 'delivery-load-negative-access',
    });
    expect(await read(staffContext('dispatch.read', randomUUID(), [HUB_A]))).toEqual(ids);
    expect(
      await read(staffContext('dispatch.read', randomUUID(), [HUB_B])),
      'an officer of another hub',
    ).toEqual([]);
    for (const key of [
      'dispatch.read',
      'dispatch.run.execute',
      'dispatch.recipient_confirmation.work',
    ]) {
      expect(
        await read(rider(run.ready.rider, key)),
        `the rider that holds the run (${key})`,
      ).toEqual([]);
      expect(await read(rider(stranger, key)), `a colleague (${key})`).toEqual([]);
    }
    expect(
      await read({
        principalType: 'VENDOR',
        principalId: vendor.row.accountId,
        sessionId: randomUUID(),
        surface: 'VENDOR_PWA',
        vendorOrganizationId: vendor.row.organizationId,
        authorizationKey: 'dispatch.read',
        correlationId: 'delivery-load-negative-access',
      }),
      'a Vendor',
    ).toEqual([]);
  });
});

describe('the reports against a load, their resolution, the recall and the start (reportLoadDiscrepancy, resolveLoadDiscrepancy, recallDeliveryRunLoad, startDeliveryRun; GBT-D4, GBT-D5, GBT-I3, GBT-I4, GBT-I6)', () => {
  /** A load received by its rider, ready for the reports, the recall and the start. */
  async function received(count = 1): Promise<Prepared & { readonly approved: Approved }> {
    const run = await prepared(count);
    const approved = await approvedLoad(run.ready, approver, senior);
    expect((await acknowledged(run.ready.rider, approved)).status).toBe(200);
    return { ...run, approved };
  }

  // Break caught: a report filed by a principal that must be refused (a staff member on the rider's route, a rider that does not hold the run or no longer holds it, a Vendor), or a refusal that wrote a report or an event.
  it('is filed by the rider that holds the run alone, and every other principal is refused with nothing written', async () => {
    const run = await received();
    const body = { kind: 'OTHER', note: 'The seal on the bag was broken' };
    const named = { ...(await loadOf(run.ready.rider, run.ready.run.id)), ...body };
    await refusedOnARidersAct(run, (who, id) => reportOf(who, id, named));
    const before = await runEffectsOf(routes, run.ready.run.id);
    const filed = await reportOf(riding(run.ready.rider), run.ready.run.id, named);
    expect(filed.status, filed.text).toBe(201);
    const after = await runEffectsOf(routes, run.ready.run.id);
    expect(after.delivery_load_discrepancy).toBe(Number(before.delivery_load_discrepancy) + 1);
    expect(after['all outbox']).toBe(before['all outbox']);
    // The rider's own retry is the first answer, another request under the key is a conflict, and the rider is told nothing of the officer's side of the report.
    const key = randomUUID();
    const first = await reportOf(
      riding(run.ready.rider),
      run.ready.run.id,
      { ...named, note: 'Another' },
      key,
    );
    expect(first.status, first.text).toBe(201);
    const again = await reportOf(
      riding(run.ready.rider),
      run.ready.run.id,
      { ...named, note: 'Another' },
      key,
    );
    expect([again.status, again.text]).toEqual([201, first.text]);
    expect(
      refusalOf(await reportOf(riding(run.ready.rider), run.ready.run.id, named, key)),
    ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    // A colleague under the same text of key is not told the rider's answer (`GBT-I6`).
    const theirs = await reportOf(
      riding(stranger),
      run.ready.run.id,
      { ...named, note: 'Another' },
      key,
    );
    expect(refusalOf(theirs)).toEqual([422, 'NOT_ASSIGNED_RIDER']);
    expect(theirs.text).not.toBe(first.text);
  });

  // Break caught: a report resolved by a principal that must be refused, or a refusal that closed it, moved the load or wrote an event; the stored resolution told to a session that lost the hub or the key.
  it('is resolved by the officers that hold the dispatch key of the hub alone, and the resolution is the first answer to the officer that made it', async () => {
    // A parcel the rider cannot find in the load it was shown: the report is filed against the approved load, and its resolution takes the parcel off and holds it.
    const run = await prepared(2);
    const id = run.ready.run.id;
    const approved = await approvedLoad(run.ready, approver, senior);
    const filed = await reportOf(riding(run.ready.rider), id, {
      approval_id: approved.approval,
      kind: 'MISSING',
      order_id: run.ready.orders[1],
    });
    expect(filed.status, filed.text).toBe(201);
    const report = (
      await routes.rows<{ id: string }>(
        `select id from delivery_load_discrepancy where delivery_run_id = $1`,
        [id],
      )
    )[0]?.id;
    expect(report).toBeDefined();
    await refusedOnALoad(run, (who, run_) => resolve(who, run_, report ?? ''));
    const before = await runEffectsOf(routes, id);
    await retriedBy(routes, {
      capable: someApprover,
      key: 'dispatch.run.dispatch',
      effects: () => runEffectsOf(routes, id),
      ask: (who, key, changed) =>
        resolve(who, id, report ?? '', key, changed ? 'INC-NA-2' : 'INC-NA-1'),
      status: 200,
      hub: [403, 'HUB_SCOPE_VIOLATION'],
    });
    const after = await runEffectsOf(routes, id);
    expect(after.state, 'the resolution closed the report and took the parcel off').not.toBe(
      before.state,
    );
    expect(after['all outbox'], 'nobody is told anything by a resolution').toBe(
      before['all outbox'],
    );
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught: a load recalled by a principal that must be refused, or a refusal that opened the recall, freed a parcel or wrote an event.
  it('is recalled by the officers that hold the dispatch key of the hub alone, and every other principal is refused with nothing written', async () => {
    const run = await received(2);
    const id = run.ready.run.id;
    const etag = (await staffReads(senior, id)).etag;
    await refusedOnALoad(run, (who, run_) => recall(who, run_, etag));
    const before = await runEffectsOf(routes, id);
    const opened = await recall(staff(await someApprover()), id, etag);
    expect(opened.status, opened.text).toBe(200);
    const after = await runEffectsOf(routes, id);
    expect(after.delivery_run_recall).toBe(Number(before.delivery_run_recall) + 1);
    expect(after['all outbox'], 'nobody is told anything by a recall').toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught: a run started by a principal that must be refused (a staff member on the rider's route, a rider that does not hold the run or no longer holds it, a Vendor), or a refusal that started it, moved a stop or wrote an event.
  it('is started by the rider that holds the run alone, and every other principal is refused with nothing written', async () => {
    const run = await received();
    const id = run.ready.run.id;
    const etag = (await riderReads(run.ready.rider, id)).etag;
    await refusedOnARidersAct(run, (who, run_) => start(who, run_, etag));
    const before = await runEffectsOf(routes, id);
    const done = await start(riding(run.ready.rider), id, etag);
    expect(done.status, done.text).toBe(200);
    const after = await runEffectsOf(routes, id);
    expect(after.state, 'the run is on the road').not.toBe(before.state);
    expect(after['all outbox'], 'nobody is told anything by the start').toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-D4`, `GBT-D5`): a rider that reads a colleague's run or a stop of it, or a rider of the same hub told the difference between a run that is a colleague's and one that is not there.
  it('shows a rider its own received run and no colleague’s, whatever the colleague holds (GBT-D4, GBT-D5)', async () => {
    const run = await received();
    const other = await received();
    const asked = async (who: ArrangedRider, id: string): Promise<[number, string | undefined]> =>
      refusalOf(await who.client.get(`${RUNS}/${id}`));
    expect((await run.ready.rider.client.get(`${RUNS}/${run.ready.run.id}`)).status).toBe(200);
    expect(await asked(run.ready.rider, other.ready.run.id)).toEqual([404, 'NOT_FOUND']);
    expect(await asked(other.ready.rider, run.ready.run.id)).toEqual([404, 'NOT_FOUND']);
    expect(await asked(run.former, run.ready.run.id)).toEqual([404, 'NOT_FOUND']);
    const list = (await run.ready.rider.client.get(`${RUNS}?page_size=100`)).json() as {
      items: { id: string }[];
    };
    expect(list.items.map((item) => item.id)).toEqual([run.ready.run.id]);
  });
});

describe('free text on the load’s side: a telephone number is refused and written nowhere (standards section 3.1; the sinks)', () => {
  const NUMBER = '+233244123456';
  const TEXT = `Call ${NUMBER} after six`;

  // Break caught: a number typed into the reason of a withdrawal, the note of a rider's report or the note of a resolution that is kept (in the audit's note, a label or an envelope), or a refusal that wrote something of the act first.
  it('refuses a number typed into the reason of a withdrawal and the note of a report, and leaves it in no sink', async () => {
    const run = await prepared(2);
    const id = run.ready.run.id;
    const approved = await approvedLoad(run.ready, approver, senior);
    const etag = (await staffReads(senior, id)).etag;
    const maker = staff(await someApprover());
    const before = await sinksText(routes);
    const effects = () => runEffectsOf(routes, id);
    await expectRefused(
      'the reason of a withdrawal',
      effects,
      () => withdraw(maker, id, etag, randomUUID(), TEXT),
      [400, 'VALIDATION_FAILED'],
    );
    await expectRefused(
      'the note of a report',
      effects,
      () =>
        reportOf(riding(run.ready.rider), id, {
          approval_id: approved.approval,
          kind: 'OTHER',
          note: TEXT,
        }),
      [400, 'VALIDATION_FAILED'],
    );
    const after = await sinksText(routes);
    for (const form of formsOfNumber(NUMBER)) {
      expect(after.split(form).length, `${form} in a sink`).toBe(before.split(form).length);
    }
  });
});

describe('the dispatch that is not built (dispatchDeliveryRun)', () => {
  // Break caught: an operation of the plan that the owner withdrew answering as built (a success stub), or one a screen asks: no route serves it, and the one door of a run to the road is the rider's start.
  it('is in no implemented scope, answers as a route that does not exist, and changes nothing', async () => {
    expect(IMPLEMENTED_OPERATIONS).not.toContain('dispatchDeliveryRun');
    const run = await prepared();
    const id = run.ready.run.id;
    const before = await runEffectsOf(routes, id);
    const asked = await sent(
      staff(approver),
      'post',
      `${RUNS}/${id}/dispatch`,
      {},
      {
        'If-Match': (await staffReads(senior, id)).etag,
        'Idempotency-Key': randomUUID(),
      },
    );
    expect(refusalOf(asked), asked.text).toEqual([404, 'NOT_FOUND']);
    expect(await runEffectsOf(routes, id), 'nothing moved').toEqual(before);
  });
});

describe('the surfaces the load does not have: export and file (standards section 3.1)', () => {
  // Break caught: an operation of the family that starts to produce an export or to serve or take a file, which would need its negative-access test at that surface and has none.
  it('answers and takes application/json alone, so that no operation of it is an export or a file', () => {
    const OPERATIONS = [
      'approveDeliveryRunLoad',
      'withdrawDeliveryRunApproval',
      'acknowledgeDeliveryRunLoad',
      'recordDeliveryRunLoadReceipt',
      'reportLoadDiscrepancy',
      'resolveLoadDiscrepancy',
      'recallDeliveryRunLoad',
      'startDeliveryRun',
    ];
    expect(contentTypesOf(OPERATIONS)).toEqual(
      Object.fromEntries(OPERATIONS.map((id) => [id, ['application/json']])),
    );
  });
});
