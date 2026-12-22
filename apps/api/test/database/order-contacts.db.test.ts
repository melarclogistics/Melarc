import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { asApplication, staffContext } from './support/doorstep-orders.js';
import { arrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B7 (D-02-47; R1 section 1.5, R2 section 2.4, R5 section 5.2; X68, X76): the contacts kept with a parcel, through the real routes over a real PostgreSQL. A contact is another way to reach
 * someone about the parcel and **redirects nothing**; its number is the caller's to dial and is in no event; it is reconfirmed each delivery day; the recipient alone designates a receiver; an officer ends it.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

interface Contact {
  readonly id: string;
  readonly purpose: string;
  readonly phone: string;
  readonly name: string | null;
  readonly source: string;
  readonly recorded_by_type: string;
  readonly state: string;
  readonly reconfirmed_for_date: boolean;
}
interface Created {
  readonly contact: Contact;
  readonly created: boolean;
  readonly reconfirmed_only: boolean;
}
const problem = (
  response: TestResponse,
): { code: string; details?: { rule?: string; violations?: { rule: string }[] } } =>
  response.json() as never;
const ruleOf = (response: TestResponse): string | undefined =>
  problem(response).details?.rule ?? problem(response).details?.violations?.[0]?.rule;

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

type Caller = Pick<Actor, 'client'>;
const add = (
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
  staff = true,
): Promise<TestResponse> =>
  caller.client.post(`${API}/orders/${order}/contacts`, body, {
    ...(staff ? { origin: OPS } : {}),
    headers: { 'Idempotency-Key': key },
  });
const list = (caller: Caller, order: string, query = ''): Promise<TestResponse> =>
  caller.client.get(`${API}/orders/${order}/contacts${query}`);
const contactsOf = (response: TestResponse): Contact[] =>
  (response.json() as { items: Contact[] }).items;

const LINE = {
  purpose: 'ALTERNATIVE_LINE',
  phone: '024 555 0101',
  name: 'The shop next door',
  source: 'RECIPIENT',
};

describe('adding a contact', () => {
  // Break caught: a number stored as typed (two forms of one number, a duplicate by spacing), a contact that moves the official number, the place, the call or the promise, or a number in an event.
  // AC-SLICE-002-38: clause: a contact is kept with the parcel and redirects nothing; the OTP that only the official number receives is SLICE-003’s.
  it('keeps the number in its canonical form beside the form it was given in, redirects nothing and leaves no number in the event', async () => {
    const ready = await releasedRun([parcel(), parcel()]);
    const [order, other] = ready.orders as [string, string];
    const before = {
      versions: await rows(`select 1 from recipient_contact_version where order_id = $1`, [order]),
      commitments: await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
      recipient: (
        await rows<{ recipient: unknown }>(`select recipient from "order" where id = $1`, [order])
      )[0]?.recipient,
      confirmation: (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state,
      outbox: (await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n,
    };
    const made = await add(officer, order, LINE);
    expect(made.status, made.text).toBe(201);
    const body = made.json() as Created;
    expect(body).toMatchObject({ created: true, reconfirmed_only: false });
    expect(body.contact).toMatchObject({
      purpose: 'ALTERNATIVE_LINE',
      phone: '+233245550101',
      name: 'The shop next door',
      source: 'RECIPIENT',
      recorded_by_type: 'STAFF',
      state: 'ACTIVE',
      reconfirmed_for_date: true,
    });
    const stored = await rows<{ phone_e164: string; phone_as_entered: string }>(
      `select phone_e164, phone_as_entered from order_contact where id = $1`,
      [body.contact.id],
    );
    expect(stored[0]).toEqual({ phone_e164: '+233245550101', phone_as_entered: '024 555 0101' });
    // Nothing the call, the delivery code or the promise stands on moved.
    expect(
      await rows(`select 1 from recipient_contact_version where order_id = $1`, [order]),
    ).toHaveLength(before.versions.length);
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
    ).toHaveLength(before.commitments.length);
    expect(
      (
        await rows<{ recipient: unknown }>(`select recipient from "order" where id = $1`, [order])
      )[0]?.recipient,
    ).toEqual(before.recipient);
    expect(
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state,
    ).toBe(before.confirmation);
    expect((await rows<{ n: string }>(`select count(*) as n from outbox`))[0]?.n).toBe(
      before.outbox,
    );
    // The event names the parcel and the contact and nothing of the number.
    const events = await rows<{ related_ids: unknown; detail: unknown; actor_type: string }>(
      `select related_ids, detail, actor_type from audit_event where event_code = 'dispatch.contact.added' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.actor_type).toBe('STAFF');
    expect(JSON.stringify(events[0])).not.toMatch(/5550101|\+233245|024 555/);
    expect(events[0]?.detail).toMatchObject({
      purpose: 'ALTERNATIVE_LINE',
      source: 'RECIPIENT',
      reconfirmed_only: false,
    });
    // A shared line is a contact of any number of parcels.
    const shared = await add(officer, other, LINE);
    expect(shared.status, shared.text).toBe(201);
    expect((shared.json() as Created).created).toBe(true);
  });

  // Break caught: a duplicate (one number, one purpose, twice), the recipient's own number a contact, a number a telephone cannot be reached on, a day that has passed, a retry that adds twice.
  it('takes the same number for the same purpose as the same contact, refuses the recipient’s own and a bad number, and is safe to retry', async () => {
    const ready = await releasedRun([parcel({ phone: '+233240799001' })]);
    const [order] = ready.orders as [string];
    const key = randomUUID();
    const first = await add(officer, order, LINE, key);
    const retried = await add(officer, order, LINE, key);
    expect([first.status, retried.status]).toEqual([201, 201]);
    expect((retried.json() as Created).contact.id).toBe((first.json() as Created).contact.id);
    expect((retried.json() as Created).created).toBe(true);
    expect(await rows(`select 1 from order_contact where order_id = $1`, [order])).toHaveLength(1);
    const conflict = await add(officer, order, { ...LINE, name: 'Another' }, key);
    expect(conflict.status, conflict.text).toBe(409);
    expect(problem(conflict).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    // The same number again, written another way: the contact that stands, confirmed for today (which it already was). A later day is never confirmed in advance.
    const again = await add(officer, order, { ...LINE, phone: '+233 24 555 0101' });
    expect(again.status, again.text).toBe(201);
    expect(again.json()).toMatchObject({ created: false, reconfirmed_only: true });
    const ahead = await add(officer, order, { ...LINE, delivery_date: days.day });
    expect(ahead.status, ahead.text).toBe(400);
    expect(ruleOf(ahead)).toBe('delivery_date');
    expect(await rows(`select 1 from order_contact where order_id = $1`, [order])).toHaveLength(1);
    // A contact of an earlier day is confirmed for today by name, its number not typed again; a retry changes nothing.
    const contact = (first.json() as Created).contact.id;
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(`delete from order_contact_confirmation where contact_id = $1`, [
        contact,
      ]);
    } finally {
      await routes.admin.query('set session_replication_role = origin');
    }
    const confirm = () =>
      officer.client.post(
        `${API}/orders/${order}/contacts/${contact}/confirm`,
        {},
        { origin: OPS },
      );
    const confirmed = await confirm();
    expect(confirmed.status, confirmed.text).toBe(200);
    expect(confirmed.json()).toMatchObject({
      id: contact,
      reconfirmed_for_date: true,
      source: 'RECIPIENT',
    });
    expect((await confirm()).status).toBe(200);
    expect(
      await rows(`select 1 from order_contact_confirmation where contact_id = $1`, [contact]),
    ).toHaveLength(1);
    const nothing = await add(officer, order, {
      ...LINE,
      phone: '024 555 0102',
    });
    expect(nothing.status, nothing.text).toBe(201);
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'dispatch.contact.added' and object_id = $1`,
        [order],
      ),
    ).toHaveLength(3);
    // Refusals.
    const own = await add(officer, order, { ...LINE, phone: '+233240799001' });
    expect(own.status, own.text).toBe(400);
    expect(ruleOf(own)).toBe('same_as_recipient');
    const bad = await add(officer, order, { ...LINE, phone: '12' });
    expect(bad.status, bad.text).toBe(400);
    expect(ruleOf(bad)).toBe('number');
    const past = await add(officer, order, {
      ...LINE,
      phone: '024 555 0102',
      delivery_date: days.past,
    });
    expect(past.status, past.text).toBe(400);
    expect(ruleOf(past)).toBe('delivery_date');
    const unknownPurpose = await add(officer, order, { ...LINE, purpose: 'SECOND_OPINION' });
    expect(unknownPurpose.status, unknownPurpose.text).toBe(400);
    // The database judges a number again whoever sends it (a caller that is not this service's route is refused the same).
    const direct = await asApplication(
      routes,
      staffContext('dispatch.recipient_confirmation.work'),
      `select * from melarc.add_order_contact('${randomUUID()}', '${order}', 'ALTERNATIVE_LINE', '12345', '12345', null, 'OPS', null)`,
    );
    expect(direct).toMatchObject({ code: '23514', hint: 'rule=number' });
    // A parcel that is no longer to be delivered takes no contact: no one would call it.
    await routes.admin.query('set session_replication_role = replica');
    try {
      await routes.admin.query(`update "order" set fulfilment_state = 'DELIVERED' where id = $1`, [
        order,
      ]);
    } finally {
      await routes.admin.query('set session_replication_role = origin');
    }
    const finished = await add(officer, order, { ...LINE, phone: '024 555 0103' });
    expect(finished.status, finished.text).toBe(409);
    expect(ruleOf(finished)).toBe('order_not_open');
  });

  // Break caught (X68, X76): a receiver named by anyone but the recipient, a rider that records a Vendor's word, or one that adds to a parcel whose call it does not hold; another hub's officer reaching the parcel.
  // AC-SLICE-002-38: clause: a receiver is designated by the recipient alone.
  it('lets the recipient alone designate a receiver, a rider record only what the recipient told it, and no one reach a parcel that is not theirs', async () => {
    const ready = await releasedRun([parcel()]);
    const [order] = ready.orders as [string];
    const byVendor = await add(officer, order, {
      purpose: 'DESIGNATED_RECEIVER',
      phone: '0245550111',
      source: 'VENDOR',
    });
    expect(byVendor.status, byVendor.text).toBe(400);
    expect(ruleOf(byVendor)).toBe('receiver_named_by_recipient');
    const bySender = await add(officer, order, {
      purpose: 'DESIGNATED_RECEIVER',
      phone: '0245550111',
      source: 'INDIVIDUAL_SENDER',
    });
    expect(ruleOf(bySender)).toBe('receiver_named_by_recipient');
    const named = await add(officer, order, {
      purpose: 'DESIGNATED_RECEIVER',
      phone: '0245550111',
      name: 'Ama, the neighbour',
      source: 'RECIPIENT',
    });
    expect(named.status, named.text).toBe(201);
    // The rider that holds the call records what the recipient told it, and nothing else.
    const riderLine = await add(
      ready.rider,
      order,
      { purpose: 'DIRECTIONS_HELPER', phone: '0245550112', source: 'RECIPIENT' },
      randomUUID(),
      false,
    );
    expect(riderLine.status, riderLine.text).toBe(201);
    expect((riderLine.json() as Created).contact.recorded_by_type).toBe('RIDER');
    const riderVendor = await add(
      ready.rider,
      order,
      { purpose: 'ALTERNATIVE_LINE', phone: '0245550113', source: 'VENDOR' },
      randomUUID(),
      false,
    );
    expect(riderVendor.status, riderVendor.text).toBe(400);
    expect(ruleOf(riderVendor)).toBe('rider_records_the_recipient');
    // The event of the rider's act is in the rider's name.
    expect(
      (
        await rows<{ actor_type: string }>(
          `select actor_type from audit_event where event_code = 'dispatch.contact.added' and object_id = $1 order by recorded_at`,
          [order],
        )
      ).map((row) => row.actor_type),
    ).toEqual(['STAFF', 'RIDER']);
    // A rider without the parcel's call is told the parcel is not there, and an officer of another hub the same.
    const stranger = await arrangedRider(routes.kit, routes.admin, HUB_A);
    const notMine = await add(
      stranger,
      order,
      { purpose: 'ALTERNATIVE_LINE', phone: '0245550114', source: 'RECIPIENT' },
      randomUUID(),
      false,
    );
    expect(notMine.status, notMine.text).toBe(404);
    const elsewhere = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
    const foreign = await add(elsewhere, order, {
      purpose: 'ALTERNATIVE_LINE',
      phone: '0245550115',
      source: 'RECIPIENT',
    });
    expect(foreign.status, foreign.text).toBeGreaterThanOrEqual(403);
    expect(foreign.status, foreign.text).toBeLessThanOrEqual(404);
    expect((await list(elsewhere, order)).status).toBeGreaterThanOrEqual(403);
    expect((await list(stranger, order)).status).toBe(404);
  });
});

describe('reading and ending contacts', () => {
  // Break caught: a rider offered a contact nobody reconfirmed for the day or one an officer ended, an officer shown less than the whole, a number told to a caller that does not hold the call.
  // AC-SLICE-002-38: clause: receiving arrangements are reconfirmed each delivery day.
  it('offers the rider only the active contacts reconfirmed for the day, shows the officer all, and lets an officer end one once', async () => {
    const ready = await releasedRun([parcel()]);
    const [order] = ready.orders as [string];
    const kept = await add(officer, order, LINE);
    const ended = await add(officer, order, {
      purpose: 'DIRECTIONS_HELPER',
      phone: '0245550121',
      source: 'OPS',
    });
    const keptId = (kept.json() as Created).contact.id;
    const endedId = (ended.json() as Created).contact.id;
    expect(
      contactsOf(await list(ready.rider, order))
        .map((each) => each.id)
        .toSorted(),
    ).toEqual([keptId, endedId].toSorted());
    // A day nobody reconfirmed: the rider is offered nothing, the officer is shown both, flagged.
    const tomorrow = days.day;
    expect(contactsOf(await list(ready.rider, order, `?delivery_date=${tomorrow}`))).toEqual([]);
    expect(
      contactsOf(await list(officer, order, `?delivery_date=${tomorrow}`)).map(
        (each) => each.reconfirmed_for_date,
      ),
    ).toEqual([false, false]);
    // The rider cannot end a contact; an officer ends it once, and it is offered to no rider afterwards.
    const byRider = await ready.rider.client.post(
      `${API}/orders/${order}/contacts/${endedId}/end`,
      undefined,
      { headers: {} },
    );
    expect(byRider.status, byRider.text).toBeGreaterThanOrEqual(403);
    const done = await officer.client.post(
      `${API}/orders/${order}/contacts/${endedId}/end`,
      undefined,
      { origin: OPS },
    );
    expect(done.status, done.text).toBe(200);
    expect(done.json()).toMatchObject({ id: endedId, state: 'ENDED' });
    const twice = await officer.client.post(
      `${API}/orders/${order}/contacts/${endedId}/end`,
      undefined,
      { origin: OPS },
    );
    expect(twice.status, twice.text).toBe(409);
    expect(ruleOf(twice)).toBe('already_ended');
    expect(contactsOf(await list(ready.rider, order)).map((each) => each.id)).toEqual([keptId]);
    expect(
      contactsOf(await list(officer, order))
        .map((each) => [each.id, each.state])
        .toSorted(),
    ).toEqual(
      [
        [keptId, 'ACTIVE'],
        [endedId, 'ENDED'],
      ].toSorted(),
    );
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'dispatch.contact.ended' and object_id = $1`,
        [order],
      ),
    ).toHaveLength(1);
    // The contact stays as it was written (nothing but its end is ever written), and the same number may be kept again, as a new contact.
    expect(
      await routes.admin
        .query(`update order_contact set phone_e164 = '+233245550999' where id = $1`, [endedId])
        .catch((error: unknown) => (error as Error).message),
    ).toMatch(/kept as it was written/);
    // An active contact's number is not rewritten either, and neither a contact nor a reconfirmation is ever removed.
    const refused = (text: string, values: unknown[]) =>
      routes.admin.query(text, values).then(
        () => 'written',
        (error: unknown) => (error as Error).message,
      );
    expect(
      await refused(`update order_contact set phone_e164 = '+233245550998' where id = $1`, [
        keptId,
      ]),
    ).toMatch(/kept as it was written/);
    expect(await refused(`update order_contact set name = 'x' where id = $1`, [endedId])).toMatch(
      /kept as it was written/,
    );
    expect(
      await refused(`update order_contact set ended_at = now() where id = $1`, [endedId]),
    ).toMatch(/kept as it was written/);
    // The end and a rewrite in one statement is not an end: only the end is written.
    expect(
      await refused(
        `update order_contact set state = 'ENDED', ended_at = now(), ended_by = gen_random_uuid(), phone_e164 = '+233245550997' where id = $1`,
        [keptId],
      ),
    ).toMatch(/kept as it was written/);
    expect(await refused(`delete from order_contact where id = $1`, [keptId])).toMatch(
      /never removed/,
    );
    expect(
      await refused(`delete from order_contact_confirmation where contact_id = $1`, [keptId]),
    ).toMatch(/never removed/);
    const again = await add(officer, order, {
      purpose: 'DIRECTIONS_HELPER',
      phone: '0245550121',
      source: 'OPS',
    });
    expect(again.status, again.text).toBe(201);
    expect((again.json() as Created).created).toBe(true);
    expect((again.json() as Created).contact.id).not.toBe(endedId);
    // A contact of another purpose is another contact even for the same number.
    const other = await add(officer, order, {
      purpose: 'ALTERNATIVE_LINE',
      phone: '0245550121',
      source: 'OPS',
    });
    expect((other.json() as Created).created).toBe(true);
  });
});
