import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  contentTypesOf,
  expectRefused,
  formsOfNumber,
  promiseEffectsOf,
  refusalOf,
  refusedToEveryoneElse,
  renewed,
  retriedBy,
  revoked,
  riderCaller as riding,
  sent,
  signedInVendor,
  sinksText,
  staffCaller as staff,
  vendorCaller as sending,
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
 * SLICE-002, Batch 12, Part D1 (family 8 of 9): **the promise of a parcel and the requests for a different place refuse whoever may not read or change them**, at the five surfaces of
 * `standards/engineering-standards.md` section 3.1 and for the rows of `standards/security-test-matrix.md` they are held to (`GBT-I3`, `GBT-I4` and `GBT-I6` for the retries of the writes, `GBT-H1` and `GBT-H2` for the envelope of a revision). The five operations are
 * `listDeliveryCommitments`, `reviseDeliveryCommitment`, `reviseDeliveryCommitments`, `listDeliveryLocationChanges` and `decideDeliveryLocationChange`. For each, **a valid control succeeds** and **each principal
 * that must be refused is refused with its own status and code and leaves nothing behind** (no commitment, no request decided, no call, no new version of the facts, no event, no envelope, no stored answer, no
 * move of the confirmation's state): an officer of another hub, a staff member holding neither key (Finance), a session that lost the key or was revoked, a Vendor (the sender of the parcel included, and another
 * Vendor), the rider that holds the call, a rider that does not and the rider the run was taken from. What the promise and the places themselves are held to is `delivery-commitment-revision`'s and
 * `location-change-history`'s.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/delivery-promise-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let otherVendor: ArrangedVendor;
let vendorBrowser: TestClient;
let otherVendorBrowser: TestClient;
let officer: Actor;
let officerB: Actor;
let finance: Actor;
let holder: ArrangedRider;
let stranger: ArrangedRider;
let former: ArrangedRider;

/** The parcels: one a rider holds the call of, one the rider it was taken from held, and one for each act that changes something (each changes its own order's list). */
let held = '';
let taken = '';
let revisions: string[] = [];
let bulks: string[] = [];
let places: string[] = [];

const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  otherVendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  otherVendorBrowser = await signedInVendor(routes, otherVendor);
  officer = await anOfficer();
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  former = await arrangedRider(routes.kit, routes.admin, HUB_A);
  await setRescheduleWindow(routes, 30);
  const made = await doorstepOrders(
    routes,
    vendor,
    days,
    Array.from({ length: 10 }, (_unused, index) => ({
      name: `Promise ${String(index)}`,
      phone: `+23324085${String(1000 + index)}`,
      address: `${String(index + 1)} Promise Refusal Street`,
      date: days.day,
    })),
  );
  [held = '', taken = ''] = made;
  revisions = made.slice(2, 5);
  bulks = made.slice(5, 7);
  places = made.slice(7, 9);
  await arrangedDeliveryRun(routes.admin, {
    orders: [held],
    date: days.day,
    rider: holder.id,
    released: true,
  });
  // The strangers' own work, so that it is "a rider of another run" and not a rider with nothing.
  await arrangedDeliveryRun(routes.admin, {
    orders: [made[9] ?? ''],
    date: days.day,
    rider: stranger.id,
    released: true,
  });
  // The rider the run was taken from: it held `taken` until the run was given to another rider.
  const second = await arrangedDeliveryRun(routes.admin, {
    orders: [taken],
    date: days.day,
    rider: former.id,
    released: true,
  });
  await routes.admin.query(`update delivery_run set assigned_rider_id = $2 where id = $1`, [
    second.id,
    stranger.id,
  ]);
}, 400_000);

afterAll(async () => {
  await routes.stop();
});

/** An operating day some days after the first (never a Sunday): a day the promise may be moved to, inside the window of the hub. */
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

const DELIVERY = (order: string): string => `${API}/orders/${order}/delivery-commitments`;
const REVISION = (order: string): string => `${API}/orders/${order}/delivery-commitment`;
const PLACES = (order: string): string => `${API}/orders/${order}/delivery-location-change`;

const toDay = (date: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  committed_date: date,
  change_reason_code: 'CUSTOMER_DEFERRED',
  requested_by_party: 'RECIPIENT',
  ...more,
});

const tagOf = async (who: Caller, path: string): Promise<string> => {
  const answer = await who.client.get(path);
  expect(answer.status, answer.text).toBe(200);
  return answer.header('etag') ?? '';
};

/** The states a Vendor's, a rider's and an officer's request of one order's list are told, in the order of the principals. */
const strip = (text: string): string => text.replace(/"request_id":"[^"]+"/, '');

describe('the promise of a parcel: the read (listDeliveryCommitments; API and query surfaces; staff-only fields)', () => {
  // Break caught: a promise read by an officer of another hub, by a Vendor that does not own the parcel, by a rider that does not hold it or no longer holds it (told apart from a parcel that is not there), by Finance, or a session that lost the key.
  it('gives the promise to the officers of its hub, the Vendor that owns the parcel and the rider that holds it, and to no one else', async () => {
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'delivery.read' });
    const before = await promiseEffectsOf(routes, held);
    for (const [label, who, expected] of [
      ['a revoked session', ended.client, [401, 'SESSION_INVALID']],
      ['a session that lost the key', narrowed.client, [403, 'PERMISSION_DENIED']],
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['an officer of another hub', officerB.client, [404, 'NOT_FOUND']],
      ['another Vendor', otherVendorBrowser, [404, 'NOT_FOUND']],
      ['a rider of another run', stranger.client, [404, 'NOT_FOUND']],
      ['the rider the run was taken from', former.client, [404, 'NOT_FOUND']],
    ] as const) {
      expect(refusalOf(await who.get(DELIVERY(held))), label).toEqual(expected);
    }
    // A parcel that is not there is told as a parcel that is not one's own, to the letter.
    const absent = await stranger.client.get(DELIVERY(randomUUID()));
    expect(strip((await stranger.client.get(DELIVERY(held))).text)).toEqual(strip(absent.text));
    expect(refusalOf(await officer.client.get(DELIVERY(randomUUID())))).toEqual([404, 'NOT_FOUND']);
    expect(await promiseEffectsOf(routes, held), 'a read writes nothing').toEqual(before);
    for (const [label, who] of [
      ['an officer of the hub', officer.client],
      ['the Vendor that owns the parcel', vendorBrowser],
      ['the rider that holds the call', holder.client],
    ] as const) {
      const answer = await who.get(DELIVERY(held));
      expect(answer.status, `${label}: ${answer.text.slice(0, 160)}`).toBe(200);
      expect((answer.json() as { items: unknown[] }).items).toHaveLength(1);
    }
  });

  // Break caught: the officer who approved a revision told to a Vendor or a rider (an officer's business), or a page of a list that has none.
  it('names the officer who approved a revision to the officers alone, and gives a page token no more pages', async () => {
    const [order = ''] = revisions;
    const reader = await anOfficer();
    const first = await tagOf(staff(reader), DELIVERY(order));
    const done = await sent(
      staff(reader),
      'post',
      REVISION(order),
      toDay(operatingAfter(days.day, 2)),
      {
        'If-Match': first,
        'Idempotency-Key': randomUUID(),
      },
    );
    expect(done.status, done.text).toBe(201);
    const listed = async (who: TestClient): Promise<{ approved_by_staff_id: string | null }[]> => {
      const answer = await who.get(DELIVERY(order));
      expect(answer.status, answer.text).toBe(200);
      return (answer.json() as { items: { approved_by_staff_id: string | null }[] }).items;
    };
    expect((await listed(reader.client)).at(-1)?.approved_by_staff_id).toBe(reader.identity.id);
    expect((await listed(vendorBrowser)).every((item) => item.approved_by_staff_id === null)).toBe(
      true,
    );
    expect(
      (await listed(vendorBrowser)).length,
      'the Vendor reads the history of its own parcel',
    ).toBe(2);
    expect(refusalOf(await reader.client.get(`${DELIVERY(order)}?page_token=x`))).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
  });
});

describe('revising a promise (reviseDeliveryCommitment, reviseDeliveryCommitments; API and cached-response surfaces; GBT-H1, GBT-H2, GBT-I3, GBT-I4, GBT-I6)', () => {
  const revise = (
    who: Caller,
    order: string,
    etag: string,
    key: string = randomUUID(),
    body: Record<string, unknown> = toDay(operatingAfter(days.day, 3)),
  ) => sent(who, 'post', REVISION(order), body, { 'If-Match': etag, 'Idempotency-Key': key });

  // Break caught: a promise moved by a principal that must be refused (another hub's officer, no key, a Vendor, a rider of any run), or a refusal that wrote a commitment, a version of the facts, an event or a stored answer.
  it('is moved by the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [, order = ''] = revisions;
    const etag = await tagOf(staff(officer), DELIVERY(order));
    const effects = () => promiseEffectsOf(routes, order);
    await refusedToEveryoneElse(routes, {
      capable: anOfficer,
      key: 'delivery.commitment.revise',
      effects,
      ask: (who) => revise(who, order, etag),
      finance,
      vendor: vendorBrowser,
      // The order of another hub is told as one that is not there: this operation's contract lists no `HUB_SCOPE_VIOLATION`.
      foreign: [officerB, 404, 'NOT_FOUND'],
      riders: [
        ['the rider that holds the call', holder, 403, 'PERMISSION_DENIED'],
        ['a rider of another run', stranger, 403, 'PERMISSION_DENIED'],
        ['the rider the run was taken from', former, 403, 'PERMISSION_DENIED'],
      ],
    });
    await expectRefused(
      'an order that does not exist',
      effects,
      () => revise(staff(officer), randomUUID(), etag),
      [404, 'NOT_FOUND'],
    );
    const before = await effects();
    const done = await revise(staff(officer), order, etag);
    expect(done.status, done.text).toBe(201);
    const after = await effects();
    expect(after.delivery_commitment).toBe(Number(before.delivery_commitment) + 1);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    // The revision tells the Vendor that its parcel changed, by one envelope whose authority is the parcel's, written in the act's own transaction and holding the notice's identifier and no number (`GBT-H1`).
    expect(after['all outbox'], 'one envelope, for the Vendor').toBe(
      Number(before['all outbox']) + 1,
    );
    expect(after['all notification']).toBe(before['all notification']);
    const [envelope] = await routes.rows<{
      event_type: string;
      responsible_hub_id: string;
      vendor_organization_id: string;
      payload: Record<string, unknown>;
    }>(
      `select event_type, responsible_hub_id, vendor_organization_id, payload from outbox order by id desc limit 1`,
    );
    expect(envelope).toMatchObject({
      event_type: 'order.contact.order_changed',
      responsible_hub_id: HUB_A,
      vendor_organization_id: vendor.row.organizationId,
    });
    expect(Object.keys(envelope?.payload ?? {})).toEqual(['notice']);
    // The scope of the envelope is the server's (`GBT-H2`): a body that names a hub or a Vendor is refused as a body, and reaches no envelope.
    const other = await anOfficer();
    for (const member of ['responsible_hub_id', 'vendor_organization_id']) {
      const refused = await revise(
        staff(other),
        order,
        await tagOf(staff(other), DELIVERY(order)),
        randomUUID(),
        {
          ...toDay(operatingAfter(days.day, 4)),
          [member]: HUB_B,
        },
      );
      expect(refusalOf(refused), member).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect((await effects())['all outbox'], 'a refused body wrote no envelope').toBe(
      after['all outbox'],
    );
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): a stored answer of a revision (the promise and its dates) told to the same officer under a session that no longer reaches the parcel, a changed body accepted under the key, or another principal given the first officer's answer.
  it('is the first answer to the officer that moved the promise, and never an answer to a session that lost the hub or the key', async () => {
    const [, , order = ''] = revisions;
    const etag = await tagOf(staff(officer), DELIVERY(order));
    const day = operatingAfter(days.day, 5);
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'delivery.commitment.revise',
      effects: () => promiseEffectsOf(routes, order),
      ask: (who, key, changed) =>
        revise(who, order, etag, key, toDay(changed ? operatingAfter(days.day, 6) : day)),
      status: 201,
      // An order of another hub is told as one that is not there, as a fresh key would be.
      hub: [404, 'NOT_FOUND'],
    });
  });

  // Break caught: one request that names several parcels refused or accepted as a whole where each is judged on its own; a foreign parcel told apart from one that is not there; a retry answered to a session that lost the hub.
  it('revises each parcel of a request on its own: an officer of another hub reaches none of them, the key of the whole request is claimed and nothing of any parcel is written', async () => {
    const [a = '', b = ''] = bulks;
    const body = (etags: readonly [string, string]) => ({
      committed_date: operatingAfter(days.day, 3),
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      items: [
        { order_id: a, if_match: etags[0] },
        { order_id: b, if_match: etags[1] },
      ],
    });
    const etags = [
      await tagOf(staff(officer), DELIVERY(a)),
      await tagOf(staff(officer), DELIVERY(b)),
    ] as const;
    const bulk = (who: Caller, key: string = randomUUID(), request = body([etags[0], etags[1]])) =>
      sent(who, 'post', `${API}/delivery-commitment-revisions`, request, {
        'Idempotency-Key': key,
      });
    const effects = async () => ({
      a: await promiseEffectsOf(routes, a),
      b: await promiseEffectsOf(routes, b),
    });
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), {
      without: 'delivery.commitment.revise',
    });
    const before = await effects();
    for (const [label, who, expected] of [
      ['a revoked session', staff(ended), [401, 'SESSION_INVALID']],
      ['a session that lost the key', staff(narrowed), [403, 'PERMISSION_DENIED']],
      ['Finance', staff(finance), [403, 'PERMISSION_DENIED']],
      ['the Vendor that sent the parcels', sending(vendorBrowser), [403, 'PERMISSION_DENIED']],
      ['the rider that holds the call', riding(holder), [403, 'PERMISSION_DENIED']],
      ['a rider of another run', riding(stranger), [403, 'PERMISSION_DENIED']],
    ] as const) {
      expect(refusalOf(await bulk(who)), label).toEqual(expected);
    }
    expect(await effects(), 'a refusal at the door wrote nothing').toEqual(before);
    // An officer of another hub holds the key and reaches no parcel of the first: each is refused on its own, as one that is not there, and none is touched.
    const elsewhere = await bulk(staff(officerB));
    expect(elsewhere.status, elsewhere.text).toBe(200);
    expect((elsewhere.json() as { results: unknown[] }).results).toEqual([
      expect.objectContaining({ order_id: a, status: 'REFUSED', code: 'NOT_FOUND' }),
      expect.objectContaining({ order_id: b, status: 'REFUSED', code: 'NOT_FOUND' }),
    ]);
    const after = await effects();
    expect(after.a.delivery_commitment).toBe(before.a.delivery_commitment);
    expect(after.b.delivery_commitment).toBe(before.b.delivery_commitment);
    expect(after.a.state).toBe(before.a.state);
    expect(after.b.state).toBe(before.b.state);

    // The officer of the hub moves both, and the same request again (the same key, the same words) is each parcel's own retry: nothing is revised twice.
    const maker = await anOfficer();
    const key = randomUUID();
    const first = await bulk(staff(maker), key);
    expect(first.status, first.text).toBe(200);
    expect(
      (first.json() as { results: { status: string }[] }).results.map((result) => result.status),
    ).toEqual(['REVISED', 'REVISED']);
    const done = await effects();
    expect(done.a.delivery_commitment).toBe(Number(before.a.delivery_commitment) + 1);
    expect(done.b.delivery_commitment).toBe(Number(before.b.delivery_commitment) + 1);
    const again = await bulk(staff(maker), key);
    expect(again.status, again.text).toBe(200);
    expect(await effects(), 'the retry revised nothing twice').toEqual(done);
    // Another request under the key is refused whole, before any parcel is touched.
    expect(
      refusalOf(
        await bulk(staff(maker), key, {
          ...body([etags[0], etags[1]]),
          requested_by_party: 'SENDER',
        }),
      ),
    ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await effects()).toEqual(done);
    // The same officer under a session that lost the hub is told, parcel by parcel, what a fresh key would be told: that it reaches none of them, and not what the first request did.
    const away = await renewed(routes, maker, { hub: HUB_B });
    const beforeMoved = await effects();
    const moved = await bulk(staff(away), key);
    expect(moved.status, moved.text).toBe(200);
    expect((moved.json() as { results: unknown[] }).results).toEqual([
      expect.objectContaining({ order_id: a, status: 'REFUSED', code: 'NOT_FOUND' }),
      expect.objectContaining({ order_id: b, status: 'REFUSED', code: 'NOT_FOUND' }),
    ]);
    expect(moved.text).not.toBe(first.text);
    expect(await effects(), 'the retry of a session that lost the hub wrote nothing').toEqual(
      beforeMoved,
    );
    // And under a session that lost the key, the guard refuses it.
    const lost = await renewed(routes, maker, { without: 'delivery.commitment.revise' });
    expect(refusalOf(await bulk(staff(lost), key))).toEqual([403, 'PERMISSION_DENIED']);
  });
});

describe('the requests for a different place (listDeliveryLocationChanges, decideDeliveryLocationChange; API and cached-response surfaces; staff-only fields; GBT-I3, GBT-I4, GBT-I6)', () => {
  /** A request of a parcel's recipient for another place, written as the database writes the ones a call makes. */
  async function asked(order: string): Promise<string> {
    const id = randomUUID();
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7)`,
      [
        id,
        order,
        HUB_A,
        JSON.stringify({ address: '12 Madina Estate' }),
        JSON.stringify({ address: '5 Harbour Street' }),
        randomUUID(),
        'Asked on the call',
      ],
    );
    return id;
  }
  const decide = (
    who: Caller,
    order: string,
    request: string,
    etag: string,
    key: string = randomUUID(),
    note = 'Not on the route today',
  ) =>
    sent(
      who,
      'put',
      PLACES(order),
      { request_id: request, decision: 'DECLINE', note },
      { 'If-Match': etag, 'Idempotency-Key': key },
    );

  // Break caught: the requests for another place read by an officer of another hub, a Vendor (a Vendor reads none), a rider that does not hold the parcel or no longer holds it, Finance or a session that lost the key; the officer's words about a decision told to the rider.
  it('gives the requests to the officers of the hub and the rider that holds the call, and to no one else; an officer’s words about a decision are not the rider’s', async () => {
    // The parcel `held` is the one whose call the rider holds: the request of its recipient is the one read below.
    const kept = held;
    const heldRequest = await asked(kept);
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    const before = await promiseEffectsOf(routes, kept);
    for (const [label, who, expected] of [
      ['a revoked session', ended.client, [401, 'SESSION_INVALID']],
      ['a session that lost the key', narrowed.client, [403, 'PERMISSION_DENIED']],
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['the Vendor that owns the parcel', vendorBrowser, [403, 'PERMISSION_DENIED']],
      ['an officer of another hub', officerB.client, [404, 'NOT_FOUND']],
      ['a rider of another run', stranger.client, [404, 'NOT_FOUND']],
      ['the rider the run was taken from', former.client, [404, 'NOT_FOUND']],
    ] as const) {
      expect(refusalOf(await who.get(PLACES(kept))), label).toEqual(expected);
    }
    expect(
      strip((await stranger.client.get(PLACES(kept))).text),
      'a parcel that is not the rider’s is told as one that is not there',
    ).toEqual(strip((await stranger.client.get(PLACES(randomUUID()))).text));
    expect(await promiseEffectsOf(routes, kept), 'a read writes nothing').toEqual(before);
    for (const [label, who] of [
      ['an officer of the hub', officer.client],
      ['the rider that holds the call', holder.client],
    ] as const) {
      const answer = await who.get(PLACES(kept));
      expect(answer.status, `${label}: ${answer.text.slice(0, 160)}`).toBe(200);
      expect((answer.json() as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([
        heldRequest,
      ]);
    }
    // The officer decides and says why; the officer's words are an officer's business.
    const etag = await tagOf(staff(officer), PLACES(kept));
    const decided = await decide(staff(await anOfficer()), kept, heldRequest, etag);
    expect(decided.status, decided.text).toBe(200);
    const asOfficer = (await officer.client.get(PLACES(kept))).json() as {
      items: { decision_note: string | null }[];
    };
    const asRider = (await holder.client.get(PLACES(kept))).json() as {
      items: { decision_note: string | null }[];
    };
    expect(asOfficer.items[0]?.decision_note).toBe('Not on the route today');
    expect(asRider.items[0]?.decision_note).toBeNull();
  });

  // Break caught: a request decided by a principal that must be refused (another hub's officer, no key, a Vendor, a rider of any run), or a refusal that decided it, moved the confirmation, wrote an event or a stored answer.
  it('is decided by the officers of the hub alone, and every other principal is refused with nothing written', async () => {
    const [order = ''] = places;
    const request = await asked(order);
    const etag = await tagOf(staff(officer), PLACES(order));
    const effects = () => promiseEffectsOf(routes, order);
    await refusedToEveryoneElse(routes, {
      capable: anOfficer,
      key: 'dispatch.recipient_confirmation.work',
      effects,
      ask: (who) => decide(who, order, request, etag),
      finance,
      vendor: vendorBrowser,
      foreign: [officerB, 404, 'NOT_FOUND'],
      // A rider holds the call's key and not the standing: it records what was asked, and an officer decides (the operation's own refusal, the same for the rider that holds the call and for one that does not).
      riders: [
        ['the rider that holds the call', holder, 403, 'INSUFFICIENT_AUTHORITY'],
        ['a rider of another run', stranger, 403, 'INSUFFICIENT_AUTHORITY'],
        ['the rider the run was taken from', former, 403, 'INSUFFICIENT_AUTHORITY'],
      ],
    });
    await expectRefused(
      'an order that does not exist',
      effects,
      () => decide(staff(officer), randomUUID(), request, etag),
      [404, 'NOT_FOUND'],
    );
    const before = await effects();
    const done = await decide(staff(officer), order, request, etag);
    expect(done.status, done.text).toBe(200);
    const after = await effects();
    expect(after.state).not.toBe(before.state);
    expect(after['all idempotency_record']).toBe(Number(before['all idempotency_record']) + 1);
    expect(after['all outbox']).toBe(before['all outbox']);
    expect(after['all notification']).toBe(before['all notification']);
  });

  // Break caught (`GBT-I3`, `GBT-I4`, `GBT-I6`): the stored answer of a decision (the request and its decision note) told to the same officer under a session that no longer reaches the parcel, or a changed body accepted under the key.
  it('is the first answer to the officer that decided, and never an answer to a session that lost the hub or the key', async () => {
    const [, order = ''] = places;
    const request = await asked(order);
    const etag = await tagOf(staff(officer), PLACES(order));
    await retriedBy(routes, {
      capable: anOfficer,
      key: 'dispatch.recipient_confirmation.work',
      effects: () => promiseEffectsOf(routes, order),
      ask: (who, key, changed) =>
        decide(who, order, request, etag, key, changed ? 'Another word' : 'Not on the route today'),
      status: 200,
      hub: [404, 'NOT_FOUND'],
    });
  });
});

describe('free text on the places’ side: a telephone number is refused and written nowhere (standards section 3.1; the sinks)', () => {
  const NUMBER = '+233244123456';

  // Break caught: a number typed into the note of a decision (the officer's words are kept and read back), or a refusal that decided the request first.
  it('refuses a number typed into the note of a decision, and leaves it in no sink', async () => {
    const target = places[1] ?? '';
    const request = randomUUID();
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7)`,
      [
        request,
        target,
        HUB_A,
        JSON.stringify({ address: '12 Madina Estate' }),
        JSON.stringify({ address: '7 Harbour Street' }),
        randomUUID(),
        'Asked on the call',
      ],
    );
    const etag = await tagOf(staff(officer), PLACES(target));
    const maker = staff(await anOfficer());
    const before = await sinksText(routes);
    await expectRefused(
      'the note of a decision',
      () => promiseEffectsOf(routes, target),
      () =>
        sent(
          maker,
          'put',
          PLACES(target),
          { request_id: request, decision: 'DECLINE', note: `Call ${NUMBER} after six` },
          { 'If-Match': etag, 'Idempotency-Key': randomUUID() },
        ),
      [400, 'VALIDATION_FAILED'],
    );
    const after = await sinksText(routes);
    for (const form of formsOfNumber(NUMBER)) {
      expect(after.split(form).length, `${form} in a sink`).toBe(before.split(form).length);
    }
  });
});

describe('the surfaces the promise and the places do not have: export and file (standards section 3.1)', () => {
  // Break caught: an operation of the family that starts to produce an export or to serve or take a file, which would need its negative-access test at that surface and has none.
  it('answers and takes application/json alone, so that no operation of it is an export or a file', () => {
    const OPERATIONS = [
      'listDeliveryCommitments',
      'reviseDeliveryCommitment',
      'reviseDeliveryCommitments',
      'listDeliveryLocationChanges',
      'decideDeliveryLocationChange',
    ];
    expect(contentTypesOf(OPERATIONS)).toEqual(
      Object.fromEntries(OPERATIONS.map((id) => [id, ['application/json']])),
    );
  });
});
