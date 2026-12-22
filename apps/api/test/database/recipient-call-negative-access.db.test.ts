import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fileContractSource } from '../../src/platform/contract/contract-source.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { IMPLEMENTED_OPERATIONS } from '../../src/tools/contract/implemented-scope.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  effectsOf,
  movedToHub,
  refusalOf,
  renewed,
  formsOfNumber,
  revoked,
  signedInVendor,
  sinksText,
  versionOf,
} from './support/negative-access.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  VENDOR,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, Part D1 (family 1 of 4): **the recipient's call and its queue refuse whoever may not make or read them**, at the five surfaces of `standards/engineering-standards.md` section 3.1 and
 * for the rows of `standards/security-test-matrix.md` they are held to (`GBT-GS14` for the queue's lists, `GBT-I1` to `GBT-I6` for the call's retries). The four operations are `listRecipientConfirmations`,
 * `getRecipientConfirmation`, `recordConfirmationAttempt` and `claimRecipientCall`. For each, **a valid control succeeds** (so that a refusal is not the accident of a broken arrangement) and **each principal
 * that must be refused is refused with its own status and code and leaves nothing behind**: no row of any table the call writes, no audit event, no envelope, no notification, no stored answer, no move of
 * the record's state or version. The principals are the repository's own: an officer of the hub, an officer of another hub, a staff member holding neither key (Finance), a staff member whose new session
 * lost the key or whose session was revoked, a Vendor, the rider holding the call, a rider of another run and the rider the run was taken from.
 *
 * What the sweeps (`negative-access-sweep`) and the family's earlier files already hold is not repeated: the caller with no session, the principal types the operation does not serve and the existence rule
 * for a Vendor and a Rider; a rider holding or not holding a call stage by stage (`rider-confirmation-reads`); the rider's own draft and a rider taken off it (`recipient-calls`).
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/recipient-call-negative-access.db.test.ts`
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

/** The parcels, each on a draft released to its rider's calls (or in the other hub). */
let read = '';
let called = '';
let claimed = '';
let replayed = '';
let taken = '';
let elsewhere = '';
let stale = '';
let corrected = '';

const CONFIRMATION = (order: string): string => `${API}/orders/${order}/confirmation`;
const LIST = `${API}/recipient-confirmations`;
const NO_ANSWER = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;

interface Caller {
  readonly client: TestClient;
  /** What a browser sends: the Ops portal's origin for staff, the Vendor's for a Vendor, none for a rider. */
  readonly origin: string | null;
}
const staff = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
/** An officer of the first hub of its own: `renewed` changes the identity it is given, so each narrowing starts from a bundle that was not narrowed before. */
const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
const riding = (rider: ArrangedRider): Caller => ({ client: rider.client, origin: null });
const sending = (client: TestClient): Caller => ({ client, origin: VENDOR });

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  otherVendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  otherVendorBrowser = await signedInVendor(routes, otherVendor);
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  former = await arrangedRider(routes.kit, routes.admin, HUB_A);
  const parcels = [
    'read',
    'called',
    'claimed',
    'replayed',
    'taken',
    'elsewhere',
    'stale',
    'corrected',
  ].map((name, index) => ({
    name: `Negative ${name}`,
    phone: `+23324081${String(1000 + index)}`,
    address: `${String(index + 1)} Refusal Street`,
    date: days.day,
  }));
  [
    read = '',
    called = '',
    claimed = '',
    replayed = '',
    taken = '',
    elsewhere = '',
    stale = '',
    corrected = '',
  ] = await doorstepOrders(routes, vendor, days, parcels);
  await arrangedDeliveryRun(routes.admin, {
    orders: [read, called, claimed, replayed, stale, corrected],
    date: days.day,
    rider: holder.id,
    released: true,
  });
  // The strangers' own work: the rider that is told nothing of the first run holds a draft of its own, so that it is "a rider of another run" and not a rider with nothing.
  const [spare = ''] = await doorstepOrders(routes, vendor, days, [
    { name: 'Negative spare', phone: '+233240819001', address: '9 Refusal Street', date: days.day },
  ]);
  await arrangedDeliveryRun(routes.admin, {
    orders: [spare],
    date: days.day,
    rider: stranger.id,
    released: true,
  });
  // The rider the run was taken from: it held `taken` until the run was given to the other rider.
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
  await movedToHub(routes, elsewhere);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const readOf = (who: Caller, order: string): Promise<TestResponse> =>
  who.client.get(CONFIRMATION(order));

const callOf = async (
  who: Caller,
  order: string,
  key: string = randomUUID(),
  body?: Record<string, unknown>,
): Promise<TestResponse> =>
  who.client.post(
    `${CONFIRMATION(order)}/attempts`,
    body ?? { contact_version: await versionOf(routes, order), ...NO_ANSWER },
    { ...(who.origin === null ? {} : { origin: who.origin }), headers: { 'Idempotency-Key': key } },
  );

const claimOf = (who: Caller, order: string): Promise<TestResponse> =>
  who.client.post(
    `${CONFIRMATION(order)}/claim`,
    {},
    who.origin === null ? {} : { origin: who.origin },
  );

const listOf = (who: Caller, query = ''): Promise<TestResponse> =>
  who.client.get(`${LIST}?page_size=100${query === '' ? '' : `&${query}`}`);

interface Page {
  readonly items: { readonly order_id: string; readonly queue?: unknown }[];
  readonly counts_by_view?: Record<string, number>;
  readonly read_at?: string;
}
const pageOf = (response: TestResponse): Page => {
  expect(response.status, response.text).toBe(200);
  return response.json() as Page;
};

/** One refusal asked of one principal: the answer is the refusal named, and the application holds exactly what it held before. */
async function refused(
  label: string,
  order: string,
  ask: () => Promise<TestResponse>,
  expected: [number, string],
): Promise<void> {
  const before = await effectsOf(routes, order);
  const answer = await ask();
  expect(refusalOf(answer), label).toEqual(expected);
  expect(await effectsOf(routes, order), `${label} wrote nothing`).toEqual(before);
}

describe('getRecipientConfirmation (API surface; GBT-GS4, GBT-GS6)', () => {
  // Break caught: a record read by a principal that must be refused (a hub outside the grant told as a 404, so that it says nothing of the record or told the record itself; a key checked by role; a rider
  // that does not hold the call reading it; a Vendor reading the call of its own parcel), or a refusal that writes something.
  it('is read by the officer of the hub and the rider holding the call, and refused to every other principal with nothing written', async () => {
    const asked = (who: Caller) => readOf(who, read);
    await refused('another hub’s officer', read, () => asked(staff(officerB)), [
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    await refused('Finance, with neither key', read, () => asked(staff(finance)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('the Vendor that sent the parcel', read, () => asked(sending(vendorBrowser)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('another Vendor', read, () => asked(sending(otherVendorBrowser)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('a rider of another run', read, () => asked(riding(stranger)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('the rider the run was taken from', taken, () => readOf(riding(former), taken), [
      404,
      'NOT_FOUND',
    ]);
    // A record that does not exist is told as the rider's refusal is: nothing separates a parcel that is not yours from one that is not there.
    const nowhere = await readOf(riding(stranger), randomUUID());
    expect(refusalOf(nowhere)).toEqual([404, 'NOT_FOUND']);
    expect(nowhere.text.replace(/"request_id":"[^"]+"/, '')).toEqual(
      (await readOf(riding(stranger), read)).text.replace(/"request_id":"[^"]+"/, ''),
    );
    // The same officer under a new session that lost `dispatch.read`, and a session an administrator ended.
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    await refused('a session without dispatch.read', read, () => asked(staff(narrowed)), [
      403,
      'PERMISSION_DENIED',
    ]);
    const ended = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', read, () => asked(staff(ended)), [401, 'SESSION_INVALID']);

    // The valid controls: the officer of the hub, and the rider that holds the call.
    const own = await asked(staff(officer));
    expect(own.status, own.text).toBe(200);
    expect(own.json()).toMatchObject({ order_id: read, state: 'AWAITING_ATTEMPT' });
    expect((await asked(riding(holder))).status).toBe(200);
  });

  // Break caught: the other hub's order refused to the hub it belongs to, or its own officer told it is outside its hubs.
  it('tells the officer of the other hub its own parcel, and refuses the first hub’s officer that one with the same refusal', async () => {
    expect((await readOf(staff(officerB), elsewhere)).status).toBe(200);
    expect(refusalOf(await readOf(staff(officer), elsewhere))).toEqual([
      403,
      'HUB_SCOPE_VIOLATION',
    ]);
    // A grant of both hubs reads either, and the read across the hub is audited without contents (a Platform Admin holds every hub).
    const admin = await routes.platformAdmin();
    const before = await routes.rows<{ count: number }>(
      `select count(*)::int as count from audit_event where actor_id = $1 and event_code = 'auth.hub_boundary.crossed'`,
      [admin.identity.id],
    );
    expect((await readOf(staff(admin), elsewhere)).status).toBe(200);
    const after = await routes.rows<{ count: number }>(
      `select count(*)::int as count from audit_event where actor_id = $1 and event_code = 'auth.hub_boundary.crossed'`,
      [admin.identity.id],
    );
    expect(after[0]?.count).toBe((before[0]?.count ?? 0) + 1);
  });
});

describe('listRecipientConfirmations (API and query surfaces; lists, counts; GBT-GS14)', () => {
  // Break caught: a list that gives another hub's calls, another rider's calls, a count that includes a parcel the reader may not see, or a refusal where the list is empty.
  it('lists the calls of the principal and no other, and refuses the principals that may not read it', async () => {
    const mine = pageOf(await listOf(staff(officer), 'view=ALL'));
    for (const order of [read, called, claimed, replayed, taken]) {
      expect(mine.items.map((item) => item.order_id)).toContain(order);
    }
    expect(mine.items.map((item) => item.order_id)).not.toContain(elsewhere);
    expect(typeof mine.counts_by_view?.all).toBe('number');

    const theirs = pageOf(await listOf(staff(officerB), 'view=ALL'));
    expect(theirs.items.map((item) => item.order_id)).toEqual([elsewhere]);
    expect(theirs.counts_by_view?.all).toBe(1);

    // A rider reads the calls it holds: the first the run's six, the second the two it holds (its own and the one taken from the first), the third none.
    const holding = pageOf(await listOf(riding(holder)));
    expect(holding.items.map((item) => item.order_id).toSorted()).toEqual(
      [read, called, claimed, replayed, stale, corrected].toSorted(),
    );
    const other = pageOf(await listOf(riding(stranger)));
    expect(other.items.map((item) => item.order_id)).toContain(taken);
    for (const order of [read, called, claimed, replayed, stale, corrected, elsewhere]) {
      expect(other.items.map((item) => item.order_id)).not.toContain(order);
    }
    expect(pageOf(await listOf(riding(former))).items).toEqual([]);

    expect(refusalOf(await listOf(staff(finance)))).toEqual([403, 'PERMISSION_DENIED']);
    expect(refusalOf(await listOf(sending(vendorBrowser)))).toEqual([403, 'PERMISSION_DENIED']);
    const narrowed = await renewed(routes, await anOfficer(), { without: 'dispatch.read' });
    expect(refusalOf(await listOf(staff(narrowed), 'view=ALL'))).toEqual([
      403,
      'PERMISSION_DENIED',
    ]);
    const ended = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    await revoked(routes, ended.sessionId);
    expect(refusalOf(await listOf(staff(ended)))).toEqual([401, 'SESSION_INVALID']);
  });

  // Break caught: the staff's own narrowing (`view`, a search by a number shared with another parcel, a hub) offered to a rider, which would let it read the hub's queue.
  it('refuses a rider the staff’s views, the search by a shared number and a hub, and shows it none of the staff’s fields', async () => {
    for (const query of ['view=ALL', `same_number_as=${read}`]) {
      const answer = await listOf(riding(holder), query);
      expect(refusalOf(answer), query).toEqual([400, 'VALIDATION_FAILED']);
      expect(answer.text).not.toContain(read);
    }
    const asRider = pageOf(await listOf(riding(holder)));
    const asOfficer = pageOf(await listOf(staff(officer), 'view=ALL'));
    expect(asRider.counts_by_view).toBeUndefined();
    expect(asRider.read_at).toBeUndefined();
    expect(asRider.items.every((item) => item.queue === undefined)).toBe(true);
    expect(asOfficer.items.every((item) => item.queue !== undefined)).toBe(true);
  });

  // Break caught (`GBT-GS14`): a hub outside the grant that answers anything but the empty page and a count of 0 (a refusal tells which hubs exist; a record or a count of the other hub is a leak), the identifier
  // of no hub answered another way than a hub that exists, or a read of a hub the session may not reach that still walks the other hub's rows.
  it('answers a hub outside the grant and a hub that does not exist alike, with the empty page and counts of 0 and no statement of its own (GBT-GS14)', async () => {
    const nowhere = randomUUID();
    const shape = (response: TestResponse): unknown => {
      const page: Record<string, unknown> = { ...pageOf(response) };
      delete page.read_at;
      return page;
    };
    const outside = await listOf(staff(officer), `view=ALL&hub_id=${HUB_B}`);
    const none = await listOf(staff(officer), `view=ALL&hub_id=${nowhere}`);
    expect(shape(outside)).toEqual(shape(none));
    expect(pageOf(outside).items).toEqual([]);
    expect(Object.values(pageOf(outside).counts_by_view ?? { all: -1 })).toEqual(
      Object.values(pageOf(outside).counts_by_view ?? { all: -1 }).map(() => 0),
    );
    // A hub the grant reaches narrows the read to that hub; a Platform Admin, whose grants are of every hub, reads the second hub's calls.
    expect(
      pageOf(await listOf(staff(officer), `view=ALL&hub_id=${HUB_A}`)).items.map(
        (item) => item.order_id,
      ),
    ).toContain(read);
    const admin = await routes.platformAdmin();
    expect(
      pageOf(await listOf(staff(admin), `view=ALL&hub_id=${HUB_B}`)).items.map(
        (item) => item.order_id,
      ),
    ).toEqual([elsewhere]);
    expect(pageOf(await listOf(staff(admin), `view=ALL&hub_id=${nowhere}`)).items).toEqual([]);
    // Nor does the time tell: a hub outside the grant is answered with no statement against the tables.
    const touching = (statements: readonly string[]): string[] =>
      statements.filter((statement) => statement.includes('recipient_queue_facts'));
    const own = await routes.kit.trace(() => listOf(staff(officer), `view=ALL&hub_id=${HUB_A}`));
    expect(
      touching(own.statements).length,
      'the finder sees the read of the hub’s own calls',
    ).toBeGreaterThan(0);
    const foreign = await routes.kit.trace(() =>
      listOf(staff(officer), `view=ALL&hub_id=${HUB_B}`),
    );
    expect(touching(foreign.statements)).toEqual([]);
  });
});

describe('recordConfirmationAttempt (API surface; effects; GBT-I1 to GBT-I6)', () => {
  // Break caught: a call recorded for a principal that must be refused (another hub, no key, a Vendor, a rider that does not hold the call or no longer does, a session that is gone), or a refusal that left
  // an attempt, an event, a notice, a stored answer or a move of the record behind; or a call that the officer of the hub could not make.
  it('is made by the officer of the hub and the rider holding the call, and refused to every other principal with nothing written', async () => {
    const asked = (who: Caller) => callOf(who, called);
    await refused('another hub’s officer', called, () => asked(staff(officerB)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('Finance, with neither key', called, () => asked(staff(finance)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('the Vendor that sent the parcel', called, () => asked(sending(vendorBrowser)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('a rider of another run', called, () => asked(riding(stranger)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('the rider the run was taken from', taken, () => callOf(riding(former), taken), [
      404,
      'NOT_FOUND',
    ]);
    const narrowed = await renewed(routes, await anOfficer(), {
      without: 'dispatch.recipient_confirmation.work',
    });
    await refused('a session without the key of the call', called, () => asked(staff(narrowed)), [
      403,
      'PERMISSION_DENIED',
    ]);
    const ended = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', called, () => asked(staff(ended)), [401, 'SESSION_INVALID']);

    const before = await effectsOf(routes, called);
    const made = await asked(staff(officer));
    expect(made.status, made.text).toBe(201);
    const after = await effectsOf(routes, called);
    expect(after.recipient_contact_attempt).toBe(Number(before.recipient_contact_attempt) + 1);
    expect(after.audit_event).toBe(Number(before.audit_event) + 1);
    // The rider that holds the call makes one as well (the control for the rider).
    expect((await callOf(riding(holder), claimed)).status).toBe(201);
  });

  // Break caught (`GBT-I1`, `GBT-I2`, `GBT-I3`, `GBT-I4`, `GBT-I5`, `GBT-I6`): a key that is one namespace for every caller, a retry that does not return the first answer, a changed body accepted under the key, a key that
  // meets another operation's, or a stored answer told to a principal that is not the one it was stored for.
  it('keeps a key to its principal, its operation and its request: a retry is the first answer, and no principal is told another’s (GBT-I1 to GBT-I6)', async () => {
    const key = randomUUID();
    const body = { contact_version: await versionOf(routes, replayed), ...NO_ANSWER };
    const first = await callOf(staff(officer), replayed, key, body);
    expect(first.status, first.text).toBe(201);
    const attempts = (await effectsOf(routes, replayed)).recipient_contact_attempt;
    // I3: the same principal, operation, key and body replays the first answer and writes nothing more.
    const again = await callOf(staff(officer), replayed, key, body);
    expect([again.status, again.text]).toEqual([201, first.text]);
    expect((await effectsOf(routes, replayed)).recipient_contact_attempt).toBe(attempts);
    // I4: the same key with another body is a conflict, and writes nothing.
    const changed = await callOf(staff(officer), replayed, key, { ...body, note: 'Another word' });
    expect(refusalOf(changed)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect((await effectsOf(routes, replayed)).recipient_contact_attempt).toBe(attempts);
    // I5: the same officer, the same text, another operation: no collision (the contact is added under the key that made the call), and a call on another parcel under it is a conflict of its own, never a replay.
    const added = await staff(officer).client.post(
      `${API}/orders/${read}/contacts`,
      {
        purpose: 'ALTERNATIVE_LINE',
        phone: '024 555 0108',
        name: 'The shop next door',
        source: 'RECIPIENT',
      },
      { origin: OPS, headers: { 'Idempotency-Key': key } },
    );
    expect(added.status, added.text).toBe(201);
    const elsewhereCall = await callOf(staff(officer), called, key);
    expect(refusalOf(elsewhereCall)).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(elsewhereCall.text).not.toContain(replayed);
    // I1 and I6: another principal with the same text executes on its own (a principal of another type, a rider, is refused by what it holds, never given the first answer).
    const asRider = await callOf(riding(stranger), replayed, key, body);
    expect(refusalOf(asRider)).toEqual([404, 'NOT_FOUND']);
    expect(asRider.text).not.toContain(first.text.slice(0, 40));
    const asVendor = await callOf(sending(vendorBrowser), replayed, key, body);
    expect(refusalOf(asVendor)).toEqual([403, 'PERMISSION_DENIED']);
    // I2: a rider that holds the call and a staff member using the same text do not collide.
    const sameText = randomUUID();
    expect((await callOf(staff(officer), claimed, sameText)).status).toBe(201);
    expect((await callOf(riding(holder), read, sameText)).status).toBe(201);
  });

  // Break caught: a stored answer that is told to the same officer under a session that has lost the key or the hub (a retry judged on the key it was first made with, or on nothing).
  it('does not tell a stored answer to the same officer under a session that lost the key or the hub', async () => {
    const body = { contact_version: await versionOf(routes, replayed), ...NO_ANSWER };
    const mover = await anOfficer();
    const movedKey = randomUUID();
    const first = await callOf(staff(mover), replayed, movedKey, body);
    expect(first.status, first.text).toBe(201);
    const outside = await callOf(
      staff(await renewed(routes, mover, { hub: HUB_B })),
      replayed,
      movedKey,
      body,
    );
    expect(refusalOf(outside), outside.text).toEqual([404, 'NOT_FOUND']);
    expect(outside.text).not.toContain('confirmation_attempts');

    const loser = await anOfficer();
    const lostKey = randomUUID();
    expect((await callOf(staff(loser), replayed, lostKey, body)).status).toBe(201);
    const lost = await callOf(
      staff(await renewed(routes, loser, { without: 'dispatch.recipient_confirmation.work' })),
      replayed,
      lostKey,
      body,
    );
    expect(refusalOf(lost)).toEqual([403, 'PERMISSION_DENIED']);
    expect(lost.text).not.toContain('confirmation_attempts');
  });
});

describe('a call that corrects the place (corrections; API surface; effects)', () => {
  const CORRECTION = {
    outcome: 'address_correction',
    corrected_address: { address: '4 Ridge Road', landmark: 'Opposite the school' },
    note: 'Will be at the office',
  };
  const destinationOf = async (order: string): Promise<unknown> =>
    (
      await routes.rows<{ location: unknown }>(
        `select recipient -> 'location' as location from "order" where id = $1`,
        [order],
      )
    )[0]?.location;

  // Break caught: a request for another place written for a principal that must be refused (another hub, no key, a Vendor, a rider that does not hold the call, a session that is gone), a refusal that left the request,
  // the event or a move of the record behind, or a correction that moves the destination itself (Ops decides it).
  it('writes the request for another place for the officer of the hub and the rider holding the call alone, and moves no destination', async () => {
    const ask = async (who: Caller): Promise<TestResponse> =>
      callOf(who, corrected, randomUUID(), {
        contact_version: await versionOf(routes, corrected),
        ...CORRECTION,
      });
    const destination = await destinationOf(corrected);
    await refused('another hub’s officer', corrected, () => ask(staff(officerB)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('Finance', corrected, () => ask(staff(finance)), [403, 'PERMISSION_DENIED']);
    await refused('the Vendor that sent the parcel', corrected, () => ask(sending(vendorBrowser)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('a rider of another run', corrected, () => ask(riding(stranger)), [
      404,
      'NOT_FOUND',
    ]);
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', corrected, () => ask(staff(ended)), [
      401,
      'SESSION_INVALID',
    ]);
    const before = await effectsOf(routes, corrected);
    const made = await ask(staff(officer));
    expect(made.status, made.text).toBe(201);
    expect(made.json()).toMatchObject({ state: 'DETAILS_CORRECTION_REQUIRED' });
    const after = await effectsOf(routes, corrected);
    expect(after.location_change_request).toBe(Number(before.location_change_request) + 1);
    expect(await destinationOf(corrected)).toEqual(destination);
  });
});

describe('claimRecipientCall (API surface)', () => {
  // Break caught: a marker of a call laid by a principal that must be refused (another hub, no key, a Vendor, a rider that does not hold the call), a refusal that writes a marker or an event, or a marker that
  // the holder of the call cannot lay.
  it('is laid by the officer of the hub and the rider holding the call, and refused to every other principal with nothing written', async () => {
    const asked = (who: Caller) => claimOf(who, claimed);
    await refused('another hub’s officer', claimed, () => asked(staff(officerB)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('Finance, with neither key', claimed, () => asked(staff(finance)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('the Vendor that sent the parcel', claimed, () => asked(sending(vendorBrowser)), [
      403,
      'PERMISSION_DENIED',
    ]);
    await refused('a rider of another run', claimed, () => asked(riding(stranger)), [
      404,
      'NOT_FOUND',
    ]);
    await refused('the rider the run was taken from', taken, () => claimOf(riding(former), taken), [
      404,
      'NOT_FOUND',
    ]);
    const narrowed = await renewed(routes, await anOfficer(), {
      without: 'dispatch.recipient_confirmation.work',
    });
    await refused('a session without the key of the call', claimed, () => asked(staff(narrowed)), [
      403,
      'PERMISSION_DENIED',
    ]);
    const ended = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
    await revoked(routes, ended.sessionId);
    await refused('a revoked session', claimed, () => asked(staff(ended)), [
      401,
      'SESSION_INVALID',
    ]);

    const before = await effectsOf(routes, claimed);
    const laid = await asked(riding(holder));
    expect(laid.status, laid.text).toBe(200);
    expect((await effectsOf(routes, claimed)).recipient_call_claim).toBe(
      Number(before.recipient_call_claim) + 1,
    );
  });

  // Break caught: the staff's identity of whoever is calling told to a rider, or a staff member's marker not told to the officer who reads it.
  it('tells an officer who is calling and a rider only that someone is, and shows a rider none of the staff’s other fields', async () => {
    expect((await claimOf(staff(officer), read)).status).toBe(200);
    const seenByRider = (await readOf(riding(holder), read)).json() as Record<string, unknown>;
    const seenByOfficer = (await readOf(staff(officer), read)).json() as Record<string, unknown>;
    expect(seenByRider.current_caller).toMatchObject({ actor_type: 'OPS', mine: false });
    expect(seenByRider.current_caller).not.toHaveProperty('actor_id');
    expect(seenByOfficer.current_caller).toMatchObject({ actor_id: officer.identity.id });
    for (const field of ['morning_notice', 'replacement_unreached', 'held_for_arrangement']) {
      expect(seenByRider, field).not.toHaveProperty(field);
    }
    expect(seenByOfficer).toHaveProperty('morning_notice');
  });
});

describe('a retry judged on what the principal reaches now, and a search for a number (cached responses; search; the notification and log surfaces)', () => {
  // Break caught: the stored refusal of a call about former facts told to the officer's session that no longer reaches the hub (it names the parcel, and that a call was made about it: an oracle for a parcel of
  // another hub), where a stored success is already withheld (the record of the call is read first).
  it('answers the retry of a refused call as it was refused to the session that made it, and as an absent parcel to a session that no longer reaches the hub', async () => {
    const former = await versionOf(routes, stale);
    const etag = (await officer.client.get(`${API}/orders/${stale}`)).header('etag') ?? '';
    const corrected = await officer.client.post(
      `${API}/orders/${stale}/recipient-correction`,
      { note: 'The recipient gave it again', recipient: { phone: '+233240819777' } },
      { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
    );
    expect(corrected.status, corrected.text).toBe(200);
    const key = randomUUID();
    const body = { contact_version: former, outcome: 'confirmed' };
    const caller = await anOfficer();
    const first = await callOf(staff(caller), stale, key, body);
    expect(refusalOf(first)).toEqual([409, 'STATE_CONFLICT']);
    expect(refusalOf(await callOf(staff(caller), stale, key, body))).toEqual([
      409,
      'STATE_CONFLICT',
    ]);
    const outside = await callOf(
      staff(await renewed(routes, caller, { hub: HUB_B })),
      stale,
      key,
      body,
    );
    expect(refusalOf(outside), outside.text).toEqual([404, 'NOT_FOUND']);
    expect(outside.text).not.toContain('contact_superseded');
  });

  // Break caught: a search that finds a parcel of another hub, that answers the number whole, or that leaves the number it was asked about in the log, the metrics' labels, an audit event, an envelope or a text.
  it('finds a parcel by the number typed in full for the hub that holds it alone, answers it masked, and leaves it in no sink', async () => {
    const mine = '+233240811000';
    const theirs = '+233240811005';
    expect(formsOfNumber('+233240811000').some((form) => 'x +233240811000 y'.includes(form))).toBe(
      true,
    );
    const before = await sinksText(routes);
    const lookup = (who: Actor, text: string) =>
      who.client.post(`${API}/ops/lookup`, { q: text }, { origin: OPS });
    const found = await lookup(officer, mine);
    expect(found.status, found.text).toBe(200);
    expect(found.text).toContain(read);
    expect(found.text).not.toContain(mine.slice(1));
    const wrongHub = await lookup(officerB, mine);
    expect(wrongHub.status, wrongHub.text).toBe(200);
    expect(wrongHub.text).not.toContain(read);
    expect((await lookup(officerB, theirs)).text).toContain(elsewhere);
    expect((await lookup(officer, theirs)).text).not.toContain(elsewhere);
    const noKey = await lookup(finance, mine);
    expect(noKey.text).not.toContain(read);
    const after = await sinksText(routes);
    for (const form of [...formsOfNumber(mine), ...formsOfNumber(theirs)]) {
      expect(after.split(form).length, `${form} in a sink`).toBe(before.split(form).length);
    }
  });
});

describe('the surfaces the recipient’s side does not have: export and file (standards section 3.1)', () => {
  /** The 18 operations of the recipient's side, from `listRecipientConfirmations` to `getOrderContactException`. */
  const OPERATIONS = [
    'listRecipientConfirmations',
    'getRecipientConfirmation',
    'recordConfirmationAttempt',
    'claimRecipientCall',
    'sendPreDeliverySms',
    'addOrderContact',
    'listOrderContacts',
    'endOrderContact',
    'confirmOrderContact',
    'listHeldParcels',
    'recordHoldFollowUp',
    'escalateRecipientConfirmation',
    'decideHoldExtension',
    'reinstateRefusedConfirmation',
    'submitVendorContactAssistance',
    'recordVendorHoldInstruction',
    'recordContactInstruction',
    'getOrderContactException',
  ];

  // Break caught: an operation of the family that starts to produce an export or to serve or take a file (a CSV, a PDF, an image, a multipart body), which would need its negative-access test at that surface and
  // has none. The claim "the family has no export and no file" is this test, read from the contract.
  it('answers and takes application/json alone, so that no operation of it is an export or a file', () => {
    const contract = fileContractSource.load() as unknown as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
      components: {
        responses?: Record<string, { content?: Record<string, unknown> }>;
        requestBodies?: Record<string, { content?: Record<string, unknown> }>;
      };
    };
    expect(OPERATIONS.every((id) => IMPLEMENTED_OPERATIONS.includes(id))).toBe(true);
    const contentOf = (
      node: unknown,
      shared: Record<string, { content?: Record<string, unknown> }> | undefined,
    ): string[] => {
      const body = node as { $ref?: string; content?: Record<string, unknown> };
      const resolved = body.$ref === undefined ? body : shared?.[body.$ref.split('/').pop() ?? ''];
      return Object.keys(resolved?.content ?? {});
    };
    const found = new Map<string, Set<string>>();
    for (const item of Object.values(contract.paths)) {
      for (const operation of Object.values(item)) {
        const id = operation.operationId;
        if (typeof id !== 'string' || !OPERATIONS.includes(id)) continue;
        const types = new Set<string>();
        for (const response of Object.values(
          (operation.responses ?? {}) as Record<string, unknown>,
        )) {
          for (const type of contentOf(response, contract.components.responses)) types.add(type);
        }
        if (operation.requestBody !== undefined) {
          for (const type of contentOf(operation.requestBody, contract.components.requestBodies))
            types.add(type);
        }
        found.set(id, types);
      }
    }
    expect([...found.keys()].toSorted()).toEqual([...OPERATIONS].toSorted());
    for (const [id, types] of found) expect([...types], id).toEqual(['application/json']);
  });
});
