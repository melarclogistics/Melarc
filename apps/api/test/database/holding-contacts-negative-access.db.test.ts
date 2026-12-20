import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import {
  effectsOf,
  refusalOf,
  renewed,
  revoked,
  signedInVendor,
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
 * SLICE-002, Batch 12, Part D1 (family 2 of 4): **the holding area and the contacts of a parcel refuse whoever may not work them**, at the five surfaces of `standards/engineering-standards.md` section 3.1 and for
 * the rows of `standards/security-test-matrix.md` they are held to (`GBT-GS14` for the held list, `GBT-I1` to `GBT-I6` for the writes' retries). The nine operations are `listHeldParcels`, `recordHoldFollowUp`,
 * `escalateRecipientConfirmation`, `decideHoldExtension`, `reinstateRefusedConfirmation`, `addOrderContact`, `listOrderContacts`, `endOrderContact` and `confirmOrderContact`. For each, **a valid control succeeds**
 * and **each principal that must be refused is refused with its own status and code and leaves nothing behind** (no row of any table the acts write, no event, no envelope, no text, no stored answer, no move of
 * the record's state): an officer of another hub, a staff member holding neither key, a session that lost the key or was revoked, a Vendor (the sender of the parcel included), a rider that holds the call, and a
 * rider that does not. Whether the holding area's own rules hold (the days, the senior queue, the one extension, the notices) is the behaviour files' (`holding-*`), not this file's.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/holding-contacts-negative-access.db.test.ts`
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let vendorBrowser: TestClient;
let officer: Actor;
let senior: Actor;
let officerB: Actor;
let seniorB: Actor;
let finance: Actor;
let holder: ArrangedRider;
let stranger: ArrangedRider;

let chain = '';
let refusal = '';
let contactsOrder = '';
let replayOrder = '';
let spare = '';

interface Caller {
  readonly client: TestClient;
  readonly origin: string | null;
}
const staff = (actor: Actor): Caller => ({ client: actor.client, origin: OPS });
const riding = (rider: ArrangedRider): Caller => ({ client: rider.client, origin: null });
const sending = (client: TestClient): Caller => ({ client, origin: VENDOR });
const anOfficer = (): Promise<Actor> => routes.actor(BUNDLE_IDS.opsStaff, HUB_A);

const NO_ANSWER = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;
const DECLINED = {
  outcome: 'unreachable',
  reason_code: 'RECIPIENT_DECLINED',
  note: 'Says she no longer wants it',
} as const;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  vendorBrowser = await signedInVendor(routes, vendor);
  officer = await anOfficer();
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  officerB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  seniorB = await routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
  finance = await routes.actor(BUNDLE_IDS.finance, HUB_A);
  holder = await arrangedRider(routes.kit, routes.admin, HUB_A);
  stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
  const parcels = ['chain', 'refusal', 'contacts', 'replay', 'spare'].map((name, index) => ({
    name: `Holding ${name}`,
    phone: `+23324082${String(1000 + index)}`,
    address: `${String(index + 1)} Holding Refusal Street`,
    date: days.day,
  }));
  const made = await doorstepOrders(routes, vendor, days, parcels);
  [chain = '', refusal = '', contactsOrder = '', replayOrder = '', spare = ''] = made;
  await arrangedDeliveryRun(routes.admin, {
    orders: made,
    date: days.day,
    rider: holder.id,
    released: true,
  });
  const [other = ''] = await doorstepOrders(routes, vendor, days, [
    { name: 'Holding other', phone: '+233240829001', address: '9 Other Street', date: days.day },
  ]);
  await arrangedDeliveryRun(routes.admin, {
    orders: [other],
    date: days.day,
    rider: stranger.id,
    released: true,
  });
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const post = (
  who: Caller,
  path: string,
  body: Record<string, unknown> = {},
  key: string = randomUUID(),
): Promise<TestResponse> =>
  who.client.post(`${API}${path}`, body, {
    ...(who.origin === null ? {} : { origin: who.origin }),
    headers: { 'Idempotency-Key': key },
  });

const callOf = async (
  who: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<TestResponse> =>
  post(who, `/orders/${order}/confirmation/attempts`, {
    contact_version: await versionOf(routes, order),
    ...body,
  });

/** One refusal asked of one principal: the answer is the refusal named, and the application holds exactly what it held before. */
async function refused(
  label: string,
  order: string,
  ask: () => Promise<TestResponse>,
  expected: [number, string],
): Promise<void> {
  const before = await effectsOf(routes, order);
  expect(refusalOf(await ask()), label).toEqual(expected);
  expect(await effectsOf(routes, order), `${label} wrote nothing`).toEqual(before);
}

/**
 * The principals every write of the holding area refuses, in the order of the layers that refuse them: the session that is gone (the guard), a key the session does not hold (authorization), a Vendor
 * (the surface and the key), another hub (the scope of the record: told as an absent record), and a rider that holds the call (an act of Ops's, told so).
 */
async function refusedToEveryoneElse(
  order: string,
  ask: (who: Caller) => Promise<TestResponse>,
  options: {
    /** Whether the act is Ops's alone, and what a rider that holds the key is refused with: the surface gate for the acts whose route the Rider app does not reach, the act's own refusal for the one it does. */
    readonly riderRefusal?: 'PERMISSION_DENIED' | 'INSUFFICIENT_AUTHORITY';
    readonly senior?: boolean;
  },
): Promise<void> {
  const ended = await anOfficer();
  await revoked(routes, ended.sessionId);
  await refused('a revoked session', order, () => ask(staff(ended)), [401, 'SESSION_INVALID']);
  const narrowed = await renewed(routes, await anOfficer(), {
    without: 'dispatch.recipient_confirmation.work',
  });
  await refused('a session that lost the key', order, () => ask(staff(narrowed)), [
    403,
    'PERMISSION_DENIED',
  ]);
  await refused('Finance, with neither key', order, () => ask(staff(finance)), [
    403,
    'PERMISSION_DENIED',
  ]);
  await refused('the Vendor that sent the parcel', order, () => ask(sending(vendorBrowser)), [
    403,
    'PERMISSION_DENIED',
  ]);
  await refused(
    'an officer of another hub',
    order,
    () => ask(staff(options.senior === true ? seniorB : officerB)),
    [404, 'NOT_FOUND'],
  );
  if (options.riderRefusal !== undefined) {
    await refused('the rider that holds the call', order, () => ask(riding(holder)), [
      403,
      options.riderRefusal,
    ]);
    await refused('a rider that does not', order, () => ask(riding(stranger)), [
      403,
      options.riderRefusal,
    ]);
  } else {
    await refused('a rider that does not hold the call', order, () => ask(riding(stranger)), [
      404,
      'NOT_FOUND',
    ]);
  }
}

describe('the held list (API and query surfaces; lists; GBT-GS14)', () => {
  // Break caught: a list that gives another hub's parcels, a refusal where the hub is not the session's (which says which hubs exist), a rider or a Vendor served a list that is the staff's alone.
  it('lists the hub’s parcels for its officers and refuses everyone else; a hub outside the grant and a hub that does not exist are the same empty page (GBT-GS14)', async () => {
    expect((await callOf(staff(officer), chain, NO_ANSWER)).status).toBe(201);
    const listed = async (who: Actor, query = ''): Promise<{ items: { order_id: string }[] }> => {
      const answer = await who.client.get(`${API}/held-parcels?page_size=100${query}`);
      expect(answer.status, answer.text).toBe(200);
      return answer.json() as { items: { order_id: string }[] };
    };
    expect((await listed(officer)).items.map((item) => item.order_id)).toContain(chain);
    expect((await listed(officerB)).items.map((item) => item.order_id)).not.toContain(chain);
    expect(
      (await listed(officer, `&hub_id=${HUB_A}`)).items.map((item) => item.order_id),
    ).toContain(chain);
    const outside = await listed(officer, `&hub_id=${HUB_B}`);
    const nowhere = await listed(officer, `&hub_id=${randomUUID()}`);
    expect(outside).toEqual(nowhere);
    expect(outside.items).toEqual([]);
    const admin = await routes.platformAdmin();
    expect((await listed(admin, `&hub_id=${HUB_A}`)).items.map((item) => item.order_id)).toContain(
      chain,
    );
    expect((await listed(admin, `&hub_id=${randomUUID()}`)).items).toEqual([]);
    // No statement of its own against the hold's tables for a hub outside the grant: the time of a walk would tell whether the hub exists.
    const touching = (statements: readonly string[]): string[] =>
      statements.filter((statement) => statement.includes('list_held_parcels'));
    const own = await routes.kit.trace(() =>
      officer.client.get(`${API}/held-parcels?hub_id=${HUB_A}`),
    );
    expect(
      touching(own.statements).length,
      'the finder sees the read of the hub’s own parcels',
    ).toBeGreaterThan(0);
    const foreign = await routes.kit.trace(() =>
      officer.client.get(`${API}/held-parcels?hub_id=${HUB_B}`),
    );
    expect(touching(foreign.statements)).toEqual([]);

    for (const [label, who, expected] of [
      ['Finance', finance.client, [403, 'PERMISSION_DENIED']],
      ['a Vendor', vendorBrowser, [403, 'PERMISSION_DENIED']],
      ['a rider (the list is the browser’s alone)', holder.client, [401, 'SESSION_INVALID']],
    ] as const) {
      expect(refusalOf(await who.get(`${API}/held-parcels`)), label).toEqual(expected);
    }
    const ended = await anOfficer();
    await revoked(routes, ended.sessionId);
    expect(refusalOf(await ended.client.get(`${API}/held-parcels`))).toEqual([
      401,
      'SESSION_INVALID',
    ]);
  });
});

describe('the follow-up, the escalation and the one extension (API surface; effects)', () => {
  // Break caught: a note of follow-up laid on a parcel by a principal that must be refused, or a refusal that left a row, an event or a notice.
  it('records a follow-up for Ops of the hub alone, and writes nothing for anyone else', async () => {
    const asked = (who: Caller) =>
      post(who, `/orders/${chain}/hold-follow-up`, {
        purpose: 'DISPATCH_REVIEW',
        note: 'Home in the evening',
      });
    await refusedToEveryoneElse(chain, asked, { riderRefusal: 'PERMISSION_DENIED' });
    const before = await effectsOf(routes, chain);
    const made = await asked(staff(officer));
    expect(made.status, made.text).toBe(201);
    const after = await effectsOf(routes, chain);
    expect(after.recipient_hold_follow_up).toBe(Number(before.recipient_hold_follow_up) + 1);
  });

  // Break caught: an escalation to the senior queue made by a rider, an officer of another hub or a session without the key, or one that wrote a row where it refused.
  it('escalates for Ops of the hub alone, and the one extension is Senior Ops’s of the hub alone', async () => {
    const escalate = (who: Caller) =>
      post(who, `/orders/${chain}/confirmation/escalate`, {
        reason_code: 'RECIPIENT_NO_DATE',
        note: 'Will not say when',
      });
    await refusedToEveryoneElse(chain, escalate, { riderRefusal: 'INSUFFICIENT_AUTHORITY' });
    expect((await escalate(staff(officer))).status).toBe(200);

    const extend = (who: Caller) =>
      post(who, `/orders/${chain}/hold-extension`, {
        reason: 'Travelling',
        vendor_agreement: 'The shop agreed on the telephone',
      });
    await refusedToEveryoneElse(chain, extend, { riderRefusal: 'PERMISSION_DENIED', senior: true });
    // An officer holds the key and not the tier: refused for what it is, and the same refusal as the rider's.
    await refused('an officer of the hub (not Senior Ops)', chain, () => extend(staff(officer)), [
      403,
      'INSUFFICIENT_AUTHORITY',
    ]);
    await refused('a Senior Ops of another hub', chain, () => extend(staff(seniorB)), [
      404,
      'NOT_FOUND',
    ]);
    const before = await effectsOf(routes, chain);
    const granted = await extend(staff(senior));
    expect(granted.status, granted.text).toBe(201);
    expect((await effectsOf(routes, chain)).recipient_hold_extension).toBe(
      Number(before.recipient_hold_extension) + 1,
    );
  });

  // Break caught: a refusal lifted by a principal that must be refused, or a refusal that was refused and wrote the lift's row.
  it('lifts a refusal for Ops of the hub alone, and writes nothing for anyone else', async () => {
    expect((await callOf(riding(holder), refusal, DECLINED)).status).toBe(201);
    const reinstate = (who: Caller) =>
      post(who, `/orders/${refusal}/confirmation/reinstate`, {
        party: 'VENDOR',
        note: 'The shop says to deliver',
      });
    await refusedToEveryoneElse(refusal, reinstate, { riderRefusal: 'PERMISSION_DENIED' });
    const before = await effectsOf(routes, refusal);
    const lifted = await reinstate(staff(officer));
    expect(lifted.status, lifted.text).toBe(200);
    expect(lifted.json()).toMatchObject({ reinstated: false, vendor_recorded: true });
    expect((await effectsOf(routes, refusal)).recipient_refusal_reinstatement).toBe(
      Number(before.recipient_refusal_reinstatement) + 1,
    );
  });
});

describe('the contacts of a parcel (API surface; effects)', () => {
  const LINE = {
    purpose: 'ALTERNATIVE_LINE',
    phone: '024 555 0102',
    name: 'The shop next door',
    source: 'RECIPIENT',
  };
  let contact = '';

  // Break caught: a number added to a parcel by a principal that must be refused (another hub, no key, a Vendor, a rider that does not hold the call), or a refusal that wrote a contact, an event or a notice.
  it('adds a contact for Ops of the hub and the rider holding the call, and refuses every other principal with nothing written', async () => {
    const add = (who: Caller) => post(who, `/orders/${contactsOrder}/contacts`, LINE);
    await refusedToEveryoneElse(contactsOrder, add, {});
    const before = await effectsOf(routes, contactsOrder);
    const made = await add(staff(officer));
    expect(made.status, made.text).toBe(201);
    contact = (made.json() as { contact: { id: string } }).contact.id;
    expect((await effectsOf(routes, contactsOrder)).order_contact).toBe(
      Number(before.order_contact) + 1,
    );
  });

  // Break caught: the contacts of a parcel read by a principal that does not hold it (another hub, a Vendor, a rider of another run).
  it('lists the contacts to Ops of the hub and the rider holding the call, and to nobody else', async () => {
    const listOf = (who: Caller) => who.client.get(`${API}/orders/${contactsOrder}/contacts`);
    expect((await listOf(staff(officer))).status).toBe(200);
    expect((await listOf(riding(holder))).status).toBe(200);
    expect(refusalOf(await listOf(staff(officerB)))).toEqual([404, 'NOT_FOUND']);
    expect(refusalOf(await listOf(staff(finance)))).toEqual([403, 'PERMISSION_DENIED']);
    expect(refusalOf(await listOf(sending(vendorBrowser)))).toEqual([403, 'PERMISSION_DENIED']);
    const nowhere = await listOf(riding(stranger));
    expect(refusalOf(nowhere)).toEqual([404, 'NOT_FOUND']);
    const strip = (text: string): string => text.replace(/"request_id":"[^"]+"/, '');
    expect(strip(nowhere.text)).toEqual(
      strip(
        (
          await listOf(riding(stranger)).then(() =>
            riding(stranger).client.get(`${API}/orders/${randomUUID()}/contacts`),
          )
        ).text,
      ),
    );
  });

  // Break caught: a contact confirmed or ended by a principal that must be refused, or a refusal that moved the contact.
  it('confirms a contact for Ops of the hub and the rider holding the call, ends it for Ops alone, and writes nothing for anyone else', async () => {
    const confirm = (who: Caller) =>
      post(who, `/orders/${contactsOrder}/contacts/${contact}/confirm`);
    const end = (who: Caller) => post(who, `/orders/${contactsOrder}/contacts/${contact}/end`);
    for (const ask of [confirm, end]) {
      await refused('another hub’s officer', contactsOrder, () => ask(staff(officerB)), [
        404,
        'NOT_FOUND',
      ]);
      await refused('Finance', contactsOrder, () => ask(staff(finance)), [
        403,
        'PERMISSION_DENIED',
      ]);
      await refused('a Vendor', contactsOrder, () => ask(sending(vendorBrowser)), [
        403,
        'PERMISSION_DENIED',
      ]);
    }
    await refused(
      'a rider that does not hold the call',
      contactsOrder,
      () => confirm(riding(stranger)),
      [404, 'NOT_FOUND'],
    );
    await refused('a rider (an act of Ops’s)', contactsOrder, () => end(riding(holder)), [
      403,
      'PERMISSION_DENIED',
    ]);
    expect((await confirm(riding(holder))).status).toBe(200);
    expect((await confirm(staff(officer))).status).toBe(200);
    const done = await end(staff(officer));
    expect(done.status, done.text).toBe(200);
    expect(done.json()).toMatchObject({ id: contact, state: 'ENDED' });
  });
});

describe('a retry of a write of the holding area (cached responses; GBT-I1 to GBT-I6)', () => {
  // Break caught (`GBT-I1`, `GBT-I3`, `GBT-I4`, `GBT-I5`, `GBT-I6`): a stored answer told to the same officer under a session that no longer reaches the hub or no longer holds the key, a changed body accepted under the key, one principal given another's answer, or another operation of the same principal refused for sharing the text.
  it('is the first answer to the principal that made it, a conflict for another body, and never an answer to a session that lost the hub or the key', async () => {
    const body = { purpose: 'FOLLOW_UP', follow_up_date: days.day, note: 'Ring after six' };
    const path = `/orders/${replayOrder}/hold-follow-up`;
    expect((await callOf(staff(officer), replayOrder, NO_ANSWER)).status).toBe(201);
    const maker = await anOfficer();
    const key = randomUUID();
    const first = await post(staff(maker), path, body, key);
    expect(first.status, first.text).toBe(201);
    const stored = await effectsOf(routes, replayOrder);
    // I3 and I4.
    const again = await post(staff(maker), path, body, key);
    expect([again.status, again.text]).toEqual([201, first.text]);
    expect(
      refusalOf(await post(staff(maker), path, { ...body, note: 'Another word' }, key)),
    ).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await effectsOf(routes, replayOrder)).toEqual(stored);
    // I1 and I6: another principal with the same text executes on its own.
    const other = await post(staff(senior), path, body, key);
    expect(other.status, other.text).toBe(201);
    expect(other.text).not.toEqual(first.text);
    // I5: the same officer, the same text, another operation (an instruction on the same parcel): no collision.
    const another = await post(
      staff(maker),
      `/orders/${replayOrder}/contact-instructions`,
      { source: 'TELEPHONE', kind: 'CLARIFICATION', note: 'She is at work', from_name: 'Ama' },
      key,
    );
    expect(another.status, another.text).toBe(201);
    // The same officer after the hub moved, and after the key was lost.
    const moved = await post(staff(await renewed(routes, maker, { hub: HUB_B })), path, body, key);
    expect(refusalOf(moved), moved.text).toEqual([404, 'NOT_FOUND']);
    expect(moved.text).not.toContain(first.text.slice(0, 30));
    const loser = await anOfficer();
    const lostKey = randomUUID();
    expect((await post(staff(loser), path, body, lostKey)).status).toBe(201);
    const lost = await post(
      staff(await renewed(routes, loser, { without: 'dispatch.recipient_confirmation.work' })),
      path,
      body,
      lostKey,
    );
    expect(refusalOf(lost)).toEqual([403, 'PERMISSION_DENIED']);
  });
});

describe('every other write of the family, retried (cached responses; GBT-I3, GBT-I6)', () => {
  // Break caught: a stored answer of a write that is told to the same officer under a session that no longer reaches the parcel's hub: the first answer names the parcel, what was recorded and its dates.
  it.each([
    [
      'escalateRecipientConfirmation',
      () => `/orders/${spare}/confirmation/escalate`,
      () => spare,
      { reason_code: 'RECIPIENT_NO_DATE', note: 'Will not say when' },
      200,
    ],
    [
      'recordContactInstruction',
      () => `/orders/${replayOrder}/contact-instructions`,
      () => replayOrder,
      { source: 'TELEPHONE', kind: 'CLARIFICATION', note: 'She is at work', from_name: 'Ama' },
      201,
    ],
    [
      'addOrderContact',
      () => `/orders/${replayOrder}/contacts`,
      () => replayOrder,
      {
        purpose: 'ALTERNATIVE_LINE',
        phone: '024 555 0103',
        name: 'The shop next door',
        source: 'RECIPIENT',
      },
      201,
    ],
    [
      'decideHoldExtension',
      () => `/orders/${spare}/hold-extension`,
      () => spare,
      { reason: 'Travelling', vendor_agreement: 'The shop agreed on the telephone' },
      201,
    ],
    [
      'reinstateRefusedConfirmation',
      () => `/orders/${refusal}/confirmation/reinstate`,
      () => refusal,
      { party: 'RECIPIENT', note: 'Called back and wants it now' },
      200,
    ],
  ] as const)(
    '%s: the first answer to the principal that made it, and what an absent parcel is told to a session that lost the hub',
    async (_name, path, order, body, status) => {
      // The parcel is called once and escalated by the first of its two rows; the extension is granted on it by the second.
      if (_name === 'escalateRecipientConfirmation')
        expect((await callOf(staff(officer), spare, NO_ANSWER)).status).toBe(201);
      // The one extension is Senior Ops's: its maker is a Senior Ops of the hub, every other write's an officer.
      const maker =
        _name === 'decideHoldExtension'
          ? await routes.actor(BUNDLE_IDS.seniorOps, HUB_A)
          : await anOfficer();
      const key = randomUUID();
      const first = await post(staff(maker), path(), body, key);
      expect(first.status, first.text).toBe(status);
      const stored = await effectsOf(routes, order());
      const again = await post(staff(maker), path(), body, key);
      expect([again.status, again.text]).toEqual([status, first.text]);
      expect(await effectsOf(routes, order())).toEqual(stored);
      const moved = await post(
        staff(await renewed(routes, maker, { hub: HUB_B })),
        path(),
        body,
        key,
      );
      expect(refusalOf(moved), moved.text).toEqual([404, 'NOT_FOUND']);
      expect(moved.text).not.toContain(order());
    },
  );
});
