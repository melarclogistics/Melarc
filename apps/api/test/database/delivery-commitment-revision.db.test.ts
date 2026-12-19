import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  asApplication,
  doorstepOrders,
  staffContext,
  type DoorstepFacts,
} from './support/doorstep-orders.js';
import { loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  addDays,
  bundleThatRevises,
  nextWeekday,
  setRescheduleWindow,
  weekdayOf,
} from './support/commitment-fixtures.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  VENDOR,
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';
import { unsetHubSetting } from './support/unset-setting.js';

/**
 * SLICE-002, task B5 (D-02-17, D-02-19, D-02-41; R2 section 2.2; X66): an officer's revision of an order's promise and the read of its history, through the real routes over a real PostgreSQL. The
 * original promise is never changed, a reason and the party that asked are the revision's own, **a date that would change the price is never revised here**, the window of days from the original date is
 * the owner's setting (unset: nothing is inside it). The seeded bundles hold both keys since migration 0223: officers revise and read, the rider and the Vendor of the order only read.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let reviser: Actor;
let officer: Actor;
let outsider: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let doorstep: (facts: readonly DoorstepFacts[]) => Promise<readonly string[]>;

const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (CORRIDOR === undefined) throw new Error('The seed has a Kasoa corridor zone');

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  outsider = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  ({ parcel } = loadArrangements(routes, vendor, days, officer));
  doorstep = (facts) => doorstepOrders(routes, vendor, days, facts);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Commitment {
  readonly id: string;
  readonly sequence: number;
  readonly default_date: string;
  readonly committed_date: string;
  readonly change_reason_code: string | null;
  readonly requested_by_party: string | null;
  readonly approved_by_staff_id: string | null;
  readonly superseded_at: string | null;
}
interface Revised {
  readonly commitment: Commitment;
  readonly previous_committed_date: string;
  readonly original_committed_date: string;
  readonly confirmation_reset: boolean;
}
const problem = (
  response: TestResponse,
): { code: string; details?: { rule?: string; violations?: { rule: string }[] } } =>
  response.json() as never;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

const read = (caller: Pick<Actor, 'client'>, order: string): Promise<TestResponse> =>
  caller.client.get(`${API}/orders/${order}/delivery-commitments`);
const itemsOf = (response: TestResponse): Commitment[] =>
  (response.json() as { items: Commitment[] }).items;
const revise = (
  caller: Pick<Actor, 'client'>,
  order: string,
  body: Record<string, unknown>,
  etag: string | undefined,
  key: string = randomUUID(),
): Promise<TestResponse> =>
  caller.client.post(`${API}/orders/${order}/delivery-commitment`, body, {
    origin: OPS,
    headers: { 'Idempotency-Key': key, ...(etag === undefined ? {} : { 'If-Match': etag }) },
  });
const etagOf = (response: TestResponse): string => String(response.header('etag'));

/** An officer's revision to a day, for the recipient's own request. */
const toDay = (date: string, more: Record<string, unknown> = {}) => ({
  committed_date: date,
  change_reason_code: 'CUSTOMER_DEFERRED',
  requested_by_party: 'RECIPIENT',
  ...more,
});

/** A day of the week the order's service days include, a few days after the original: an operating day, never a Sunday. */
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

describe('who may revise or read a promise', () => {
  // Break caught: a key that is not checked, a rider that reads a parcel it does not hold or revises any, the officer of another hub, an order that is not there.
  it('is closed to a staff member who does not hold the key, to a rider that does not hold the parcel and to another hub, and is told nothing of an order that is not there', async () => {
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    expect((await read(outsider, order)).status).toBe(403);
    expect((await revise(outsider, order, toDay(days.nextDay), '"x"')).status).toBe(403);
    const rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
    expect((await read(rider, order)).status).toBe(404);
    expect((await revise(rider, order, toDay(days.nextDay), '"x"')).status).toBe(403);
    // The seeded Operations Staff bundle reads it (migration 0223).
    expect((await read(officer, order)).status).toBe(200);
    const elsewhere = await routes.actor(await bundleThatRevises(routes), HUB_B);
    expect((await read(elsewhere, order)).status).toBe(404);
    expect((await read(reviser, randomUUID())).status).toBe(404);
    // The database judges the caller again whatever route reached it: another key is refused, and so is a hub the caller does not hold.
    const revision = `select * from melarc.revise_delivery_commitment('${order}', '${operatingAfter(days.day, 2)}', 'CUSTOMER_DEFERRED', 'RECIPIENT', '${randomUUID()}')`;
    expect(await asApplication(routes, staffContext('dispatch.read'), revision)).toMatchObject({
      code: '42501',
    });
    expect(
      await asApplication(
        routes,
        staffContext('delivery.commitment.revise', undefined, [HUB_B]),
        revision,
      ),
    ).toMatchObject({ code: '23514', hint: 'rule=no_order' });
    const found = await read(reviser, order);
    expect(found.status, found.text).toBe(200);
    expect(itemsOf(found)).toHaveLength(1);
    expect((found.json() as { next_page_token: unknown }).next_page_token).toBeNull();
    expect(
      (await reviser.client.get(`${API}/orders/${order}/delivery-commitments?page_token=x`)).status,
    ).toBe(400);
  });
});

describe('revising a promise', () => {
  // Break caught: a row updated in place, an original that changes, the version not asked for, a retry that appends twice, a reason that is not the party's, no event.
  it('appends a later row, keeps the original, answers the new version, takes a retry once and names the party that asked', async () => {
    // A hub with no window set: nothing is inside it, and the promise stays as it is.
    await unsetHubSetting(routes.admin, HUB_A, 'delivery_reschedule_window_days');
    const [early] = await doorstep([parcel({ date: days.day })]);
    if (early === undefined) throw new Error('an order');
    const unset = await revise(
      reviser,
      early,
      toDay(operatingAfter(days.day, 2)),
      etagOf(await read(reviser, early)),
    );
    expect(unset.status, unset.text).toBe(409);
    expect(ruleOf(unset)).toBe('window_unset');
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [early]),
    ).toHaveLength(1);
    await setRescheduleWindow(routes, 30);
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const first = await read(reviser, order);
    expect(first.status, first.text).toBe(200);
    const original = itemsOf(first)[0];
    if (original === undefined) throw new Error('a first promise');
    const target = operatingAfter(days.day, 3);
    const key = randomUUID();
    const done = await revise(reviser, order, toDay(target), etagOf(first), key);
    expect(done.status, done.text).toBe(201);
    const body = done.json() as Revised;
    expect(body).toMatchObject({
      previous_committed_date: days.day,
      original_committed_date: days.day,
      confirmation_reset: false,
    });
    expect(body.commitment).toMatchObject({
      sequence: 2,
      committed_date: target,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      superseded_at: null,
    });
    expect(body.commitment.approved_by_staff_id).not.toBeNull();
    expect(etagOf(done)).not.toBe(etagOf(first));
    // The original is intact and superseded; the default date is carried unchanged.
    const history = itemsOf(await read(reviser, order));
    expect(history.map((each) => [each.sequence, each.committed_date])).toEqual([
      [1, days.day],
      [2, target],
    ]);
    expect(history[0]).toMatchObject({ id: original.id, default_date: original.default_date });
    expect(history[0]?.superseded_at).not.toBeNull();
    expect(history[1]?.default_date).toBe(original.default_date);
    // The same key again is the same answer and no third row.
    const again = await revise(reviser, order, toDay(target), etagOf(first), key);
    expect(again.status, again.text).toBe(201);
    expect((again.json() as Revised).commitment.id).toBe(body.commitment.id);
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
    ).toHaveLength(2);
    // The event names the act and the dates, and no more.
    const events = await rows<{ detail: Record<string, unknown> }>(
      `select detail from audit_event where event_code = 'dispatch.commitment.revised' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toMatchObject({
      trigger: 'OPS',
      sequence: 2,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      previous_committed_date: days.day,
      committed_date: target,
      original_committed_date: days.day,
    });
  });

  // Break caught (Batch 11, finding 04 of the review of Batch 10): a retry of a revision that a later one has since superseded failing on its old version, answering with the promise now in force as if it were its own
  // or acting a second time (a third row, a second event, a second notice, a second version of the facts).
  it('answers a retry after another officer’s later revision with what the first request did, now superseded, and acts no second time', async () => {
    await setRescheduleWindow(routes, 30);
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const original = days.day;
    const second = operatingAfter(days.day, 2);
    const third = operatingAfter(days.day, 4);
    const opened = await read(reviser, order);
    expect(opened.status, opened.text).toBe(200);
    const key = randomUUID();
    // Officer A moves the day, on the version it read and under its key.
    const first = await revise(reviser, order, toDay(second), etagOf(opened), key);
    expect(first.status, first.text).toBe(201);
    const firstBody = first.json() as Revised;
    expect(firstBody.commitment).toMatchObject({
      sequence: 2,
      committed_date: second,
      superseded_at: null,
    });
    // Officer B, another person, moves it again from the version A left.
    const seen = await read(officer, order);
    const later = await revise(officer, order, toDay(third), etagOf(seen));
    expect(later.status, later.text).toBe(201);
    const laterBody = later.json() as Revised;
    expect(laterBody.commitment).toMatchObject({
      sequence: 3,
      committed_date: third,
      superseded_at: null,
    });
    expect(laterBody).toMatchObject({
      previous_committed_date: second,
      original_committed_date: original,
    });

    const trace = async () => ({
      promises: (await rows(`select 1 from delivery_commitment where order_id = $1`, [order]))
        .length,
      orderVersion: (
        await rows<{ version: number }>(`select version from "order" where id = $1`, [order])
      )[0]?.version,
      contactVersions: (
        await rows(`select 1 from recipient_contact_version where order_id = $1`, [order])
      ).length,
      events: (
        await rows(
          `select 1 from audit_event where to_jsonb(audit_event)::text like '%' || $1 || '%'`,
          [order],
        )
      ).length,
      revisions: (
        await rows(
          `select 1 from audit_event where event_code = 'dispatch.commitment.revised' and object_id = $1`,
          [order],
        )
      ).length,
      outbox: (
        await rows(`select 1 from outbox where to_jsonb(outbox)::text like '%' || $1 || '%'`, [
          order,
        ])
      ).length,
      notices: (await rows(`select 1 from vendor_contact_notice where order_id = $1`, [order]))
        .length,
    });
    const before = await trace();
    expect(before.promises).toBe(3);
    expect(before.revisions).toBe(2);

    // A's answer was lost: A asks again, with the same key, body and version as the first time.
    const retried = await revise(reviser, order, toDay(second), etagOf(opened), key);
    // The answer is the first one's status and the first revision as the promise reads now: superseded by B's, its dates as they were.
    expect(retried.status, retried.text).toBe(first.status);
    const answer = retried.json() as Revised;
    expect(answer.commitment).toMatchObject({
      id: firstBody.commitment.id,
      sequence: 2,
      committed_date: second,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
    });
    expect(answer.commitment.superseded_at).not.toBeNull();
    expect(answer).toMatchObject({
      previous_committed_date: original,
      original_committed_date: original,
      confirmation_reset: firstBody.confirmation_reset,
    });
    // The version it carries is the one in force (B's), the one a client goes on from.
    expect(etagOf(retried)).toBe(etagOf(later));

    // No second act: B's is the promise in force, the history is the three rows, and nothing was written for the retry.
    const history = itemsOf(await read(reviser, order));
    expect(
      history.map((each) => [each.sequence, each.committed_date, each.superseded_at === null]),
    ).toEqual([
      [1, original, false],
      [2, second, false],
      [3, third, true],
    ]);
    expect(await trace()).toEqual(before);
  });

  // Break caught: a stale version accepted, no version asked for, a promise revised by two officers at once.
  it('asks for the version it read, and one of two revisions of the same version wins', async () => {
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const first = await read(reviser, order);
    const none = await revise(reviser, order, toDay(operatingAfter(days.day, 2)), undefined);
    expect(none.status, none.text).toBe(400);
    const stale = await revise(reviser, order, toDay(operatingAfter(days.day, 2)), '"stale"');
    expect(stale.status, stale.text).toBe(409);
    expect(ruleOf(stale)).toBe('etag_mismatch');
    const [one, two] = await Promise.all([
      revise(reviser, order, toDay(operatingAfter(days.day, 2)), etagOf(first)),
      revise(reviser, order, toDay(operatingAfter(days.day, 4)), etagOf(first)),
    ]);
    expect([one.status, two.status].toSorted()).toEqual([201, 409]);
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
    ).toHaveLength(2);
  });

  // Break caught: a revision with no reason, a reason of another party, a date outside the calendar, the day already promised, a day that has passed.
  it('refuses a revision with no reason, a reason of another party and a date the calendar does not serve', async () => {
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const etag = etagOf(await read(reviser, order));
    const noReason = await revise(
      reviser,
      order,
      { committed_date: operatingAfter(days.day, 2), requested_by_party: 'RECIPIENT' },
      etag,
    );
    expect(noReason.status, noReason.text).toBe(422);
    expect(problem(noReason).code).toBe('COMMITMENT_REASON_REQUIRED');
    const wrongParty = await revise(
      reviser,
      order,
      toDay(operatingAfter(days.day, 2), { requested_by_party: 'SENDER' }),
      etag,
    );
    expect(wrongParty.status, wrongParty.text).toBe(400);
    expect(ruleOf(wrongParty)).toBe('reason_party');
    const system = await revise(
      reviser,
      order,
      toDay(operatingAfter(days.day, 2), { requested_by_party: 'SYSTEM' }),
      etag,
    );
    expect(system.status, system.text).toBe(400);
    const sunday = await revise(reviser, order, toDay(days.sunday), etag);
    expect(sunday.status, sunday.text).toBe(422);
    expect(problem(sunday).code).toBe('SERVICE_DATE_NOT_PERMITTED');
    expect(ruleOf(sunday)).toBe('not_an_operating_day');
    const past = await revise(reviser, order, toDay(days.past), etag);
    expect(past.status, past.text).toBe(422);
    expect(ruleOf(past)).toBe('past');
    const same = await revise(reviser, order, toDay(days.day), etag);
    expect(same.status, same.text).toBe(409);
    expect(ruleOf(same)).toBe('no_change');
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
    ).toHaveLength(1);
  });

  // Break caught: a date that adds or removes the corridor's off-day fee revised by hand, a premium day carried to a premium day refused.
  it('never revises to a day that changes the price, and carries a premium to another premium day', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const wednesday = nextWeekday(friday, 3);
    const [onBatch, onPremium] = await doorstep([
      parcel({ zone: CORRIDOR, date: friday }),
      parcel({ zone: CORRIDOR, date: monday, premium: true }),
    ]);
    if (onBatch === undefined || onPremium === undefined) throw new Error('orders');
    // A corridor parcel promised on its batch day does not move to a day that carries the off-day fee.
    const toOffDay = await revise(
      reviser,
      onBatch,
      toDay(monday),
      etagOf(await read(reviser, onBatch)),
    );
    expect(toOffDay.status, toOffDay.text).toBe(409);
    expect(ruleOf(toOffDay)).toBe('price_would_change');
    // A premium parcel does not move to the batch day (the fee would go), and it does move to another premium day (the fee is the same).
    const etag = etagOf(await read(reviser, onPremium));
    const toBatch = await revise(reviser, onPremium, toDay(addDays(friday, 7)), etag);
    expect(toBatch.status, toBatch.text).toBe(409);
    expect(ruleOf(toBatch)).toBe('price_would_change');
    const toAnother = await revise(reviser, onPremium, toDay(wednesday), etag);
    expect(toAnother.status, toAnother.text).toBe(201);
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [onBatch]),
    ).toHaveLength(1);
  });

  // Break caught: a window that is not asked, a window that restarts with each revision, a window nobody has set taken as open.
  it('judges the window from the original date: unset it admits nothing, and a later revision never restarts it', async () => {
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    await setRescheduleWindow(routes, 4);
    const step = operatingAfter(days.day, 2);
    const moved = await revise(reviser, order, toDay(step), etagOf(await read(reviser, order)));
    expect(moved.status, moved.text).toBe(201);
    // Four days from the ORIGINAL day, not from the day it was moved to.
    const beyond = await revise(
      reviser,
      order,
      toDay(operatingAfter(days.day, 5)),
      etagOf(await read(reviser, order)),
    );
    expect(beyond.status, beyond.text).toBe(409);
    expect(ruleOf(beyond)).toBe('beyond_window');
    await setRescheduleWindow(routes, 30);
  });

  // Break caught: a promise revised after the parcel left the draft stage, and a confirmed call that survives a changed day.
  it('is closed once the parcel is past dispatch, and a confirmed call is reset by a changed day', async () => {
    await setRescheduleWindow(routes, 30);
    const [past, confirmed] = await doorstep([
      parcel({ date: days.day }),
      parcel({ date: days.day }),
    ]);
    if (past === undefined || confirmed === undefined) throw new Error('orders');
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(`update "order" set fulfilment_state = 'ASSIGNED' where id = $1`, [
        past,
      ]);
    } finally {
      await routes.admin.query('set session_replication_role = origin');
    }
    const gone = await revise(
      reviser,
      past,
      toDay(operatingAfter(days.day, 2)),
      etagOf(await read(reviser, past)),
    );
    expect(gone.status, gone.text).toBe(409);
    expect(ruleOf(gone)).toBe('not_before_dispatch');
    // A call that was confirmed for the day it was made about is no longer about it.
    const version = (
      await rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [confirmed],
      )
    )[0]?.id;
    const called = await officer.client.post(
      `${API}/orders/${confirmed}/confirmation/attempts`,
      { contact_version: version, outcome: 'confirmed' },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    expect(
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [confirmed],
        )
      )[0]?.state,
    ).toBe('CONFIRMED');
    const done = await revise(
      reviser,
      confirmed,
      toDay(operatingAfter(days.day, 2)),
      etagOf(await read(reviser, confirmed)),
    );
    expect(done.status, done.text).toBe(201);
    expect((done.json() as Revised).confirmation_reset).toBe(true);
    expect(
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [confirmed],
        )
      )[0]?.state,
    ).toBe('AWAITING_ATTEMPT');
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'dispatch.confirmation.reset' and object_id = $1`,
        [confirmed],
      ),
    ).toHaveLength(1);
  });
});

describe('the Vendor of the order', () => {
  // Break caught: a Vendor refused its own history, told which officer approved a change, shown another sender's parcel, or able to revise.
  it('reads its own history without who approved a change, never another Vendor’s, and never revises', async () => {
    await setRescheduleWindow(routes, 30);
    const [order] = await doorstep([parcel({ date: days.day })]);
    if (order === undefined) throw new Error('an order');
    const revised = await revise(
      reviser,
      order,
      toDay(operatingAfter(days.day, 2)),
      etagOf(await read(reviser, order)),
    );
    expect(revised.status, revised.text).toBe(201);
    expect(itemsOf(await read(reviser, order))[1]?.approved_by_staff_id).not.toBeNull();

    const browser = routes.browser(vendor.device.credential.token);
    expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
      200,
    );
    const seen = await read({ client: browser }, order);
    expect(seen.status, seen.text).toBe(200);
    expect(itemsOf(seen).map((item) => item.approved_by_staff_id)).toEqual([null, null]);
    expect(itemsOf(seen).map((item) => item.committed_date)).toEqual([
      days.day,
      operatingAfter(days.day, 2),
    ]);
    const tried = await browser.post(
      `${API}/orders/${order}/delivery-commitment`,
      toDay(operatingAfter(days.day, 3)),
      { origin: VENDOR, headers: { 'Idempotency-Key': randomUUID(), 'If-Match': etagOf(seen) } },
    );
    expect(tried.status, tried.text).toBe(403);

    const other = await routes.vendor();
    const stranger = routes.browser(other.device.credential.token);
    expect((await routes.signIn(stranger, other.row.accountIdentifier, other.secret)).status).toBe(
      200,
    );
    expect((await read({ client: stranger }, order)).status).toBe(404);
  });
});
