import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { addDays, setRescheduleWindow, weekdayOf } from './support/commitment-fixtures.js';
import { dayEndsAt2359, loadArrangements, type Ready } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 14, item 02 of the close-out repairs and **the owner's decision 2 of 22 December 2026: who spoke, and what a receiver may settle.** A designated receiver the recipient named earlier may direct a change of place (AC-SLICE-002-47)
 * **and may give a routine new day exactly as the recipient may** (the same ordinary rule, no second call to the recipient and no approval of Ops; the promise is revised once, its history kept, and the speaker is the receiver's on the record),
 * and nothing that is the recipient's alone: not an amount (`consent-exact-change.db.test.ts`), not a day the rule does not accept (it goes to Ops as it always did), not the official number. Each case is the real call and the real routes over a
 * real PostgreSQL, with the sessions of its own (the limiter counts a session's requests).
 */
/**
 * With `MELARC_CAPTURE_CONFIRMATION_FIXTURES=<an existing directory>` the real record of a receiver's day is written there (the portal's tests are built from it); without it nothing is written. The numbers in it are
 * the fixtures' own.
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_CONFIRMATION_FIXTURES;

let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];
let releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];

const [HOME_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (HOME_ZONE === undefined) throw new Error('The seed has an Accra zone');

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'office tower', 'AREA')`,
    [randomUUID(), HUB_A, HOME_ZONE.id],
  );
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  ({ parcel, releasedRun } = loadArrangements(routes, vendor, days, officer));
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);

interface Record_ {
  readonly state: string;
  readonly contact_version: string;
  readonly confirmation_attempts: readonly Record<string, unknown>[];
}
const record = async (order: string, reader: Pick<Actor, 'client'> = officer): Promise<Record_> => {
  const response = await reader.client.get(`${API}/orders/${order}/confirmation`);
  expect(response.status, response.text).toBe(200);
  return response.json() as Record_;
};
const call = async (
  caller: Pick<Actor, 'client'>,
  order: string,
  body: Record<string, unknown>,
  options: { staff?: boolean } = {},
): Promise<TestResponse> =>
  caller.client.post(
    `${API}/orders/${order}/confirmation/attempts`,
    { contact_version: (await record(order)).contact_version, ...body },
    {
      ...(options.staff === true ? { origin: OPS } : {}),
      headers: { 'Idempotency-Key': randomUUID() },
    },
  );
const attemptsOf = async (order: string): Promise<number> =>
  (await rows(`select 1 from recipient_contact_attempt where order_id = $1`, [order])).length;
const oneRun = (): Promise<Ready> => releasedRun([parcel(), parcel()]);
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};
const orderOf = async (order: string) =>
  (
    await rows<{ address: string; phone: string; day: string }>(
      `select o.recipient -> 'location' ->> 'address' as address, o.recipient ->> 'phone' as phone, to_char(c.committed_date, 'YYYY-MM-DD') as day
         from "order" o join delivery_commitment c on c.order_id = o.id and c.superseded_at is null where o.id = $1`,
      [order],
    )
  )[0];
/** Every state of the parcel's promise, oldest first, with who the revision says asked for it. */
const promisesOf = (order: string) =>
  rows<{ sequence: number; day: string; reason: string | null; party: string | null }>(
    `select sequence, to_char(committed_date, 'YYYY-MM-DD') as day, change_reason_code as reason, requested_by_party as party
       from delivery_commitment where order_id = $1 order by sequence`,
    [order],
  );
const stopOf = (order: string) =>
  rows<{ released: boolean; reason: string | null }>(
    `select released_at is not null as released, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1`,
    [order],
  );
const requestsOf = (order: string) =>
  rows<{ requested_by: string; decision: string | null }>(
    `select requested_by, decision from location_change_request where order_id = $1 order by recorded_at`,
    [order],
  );
const agreementsOf = (order: string) =>
  rows<{
    agreed_by: string;
    receiver_contact_id: string | null;
    route_workable: boolean | null;
    amount: string | null;
    applied: boolean;
    day: string;
  }>(
    `select agreed_by, receiver_contact_id, route_workable, recipient_amount_minor::text as amount, applied_version_id is not null as applied,
            to_char(service_date, 'YYYY-MM-DD') as day
       from recipient_agreement where order_id = $1 order by recorded_at`,
    [order],
  );

const OFFICE = { address: 'Office Tower, fourth floor' };
let receiverNumber = 6200;
/** Kofi, a receiver the recipient named for this parcel: a designated receiver is the recipient's own word, kept with the parcel. */
async function namesKofi(order: string): Promise<string> {
  receiverNumber += 1;
  const named = await officer.client.post(
    `${API}/orders/${order}/contacts`,
    {
      purpose: 'DESIGNATED_RECEIVER',
      phone: `024555${String(receiverNumber)}`,
      name: 'Kofi Owusu',
      source: 'RECIPIENT',
    },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(named.status, named.text).toBe(201);
  const [kofi] = await rows<{ id: string }>(
    `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER' and state = 'ACTIVE'`,
    [order],
  );
  return kofi?.id ?? '';
}
const bySpeaker = (kofi: string, more: Record<string, unknown> = {}) => ({
  agreed_by: 'DESIGNATED_RECEIVER',
  receiver_contact_id: kofi,
  ...more,
});

describe('a designated receiver the recipient named: the place it directs, and nothing more', () => {
  // The route to the place has not been judged yet (the officer did not tick it): the receiver's word is kept as the receiver's, the request waits, nothing is applied and nobody is told it was accepted. When Ops
  // accepts exactly that place the call that was made confirms it, and nobody is rung again: the receiver's pending request and its acceptance, in one conversation.
  // AC-SLICE-002-47: clause: a recipient-designated receiver asks for another destination before dispatch: Ops is shown who asked and what was recorded, the original destination is kept, and the official number is unchanged.
  it('keeps who spoke while the route is still to be judged, applies nothing, and is honoured when Ops accepts exactly that place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const kofi = await namesKofi(order);
    const before = await orderOf(order);
    const asked = await call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: OFFICE,
      agreement: bySpeaker(kofi),
    });
    expect(asked.status, asked.text).toBe(201);
    // Pending: the place is not applied, the parcel is held for Ops, the request is the recipient's party's and waits.
    expect(await orderOf(order)).toEqual(before);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    expect(await requestsOf(order)).toEqual([{ requested_by: 'RECIPIENT', decision: null }]);
    expect(await agreementsOf(order)).toEqual([
      {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
        route_workable: null,
        amount: null,
        applied: false,
        day: before?.day,
      },
    ]);
    // What an officer reads of the request: the receiver agreed, the route is not said, and the agreement is not applied.
    const read = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    expect(read.status, read.text).toBe(200);
    const [shown] = (
      read.json() as {
        items: {
          requested_by: string;
          decision: string | null;
          agreement: { agreed_by: string; route_workable: boolean | null; applied: boolean };
        }[];
      }
    ).items;
    expect(shown).toMatchObject({
      requested_by: 'RECIPIENT',
      decision: null,
      agreement: { agreed_by: 'DESIGNATED_RECEIVER', route_workable: null, applied: false },
    });
    // Ops accepts exactly that place: the receiver's word is honoured by this one call.
    const decided = await officer.client.put(
      `${API}/orders/${order}/delivery-location-change`,
      {
        request_id: (read.json() as { items: { id: string }[] }).items[0]?.id,
        decision: 'ACCEPT',
      },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
    expect((await record(order)).state).toBe('CONFIRMED');
    expect(await attemptsOf(order)).toBe(1);
    expect(await orderOf(order)).toMatchObject({ address: OFFICE.address, phone: before?.phone });
    expect((await agreementsOf(order))[0]).toMatchObject({
      agreed_by: 'DESIGNATED_RECEIVER',
      applied: true,
    });
  });

  // Break caught (the owner's decision 2 of 22 December 2026): a receiver's routine day held for Ops (a second call to the recipient, an officer's approval) where the recipient's own is applied by rule; the promise of the receiver's
  // day not revised exactly as the recipient's is (the original kept, CUSTOMER_DEFERRED, the party the recipient's); the draft not left; the speaker lost (a receiver told as the recipient) or the recipient rung again for nothing.
  // AC-SLICE-002-45 and -47: clause: a routine reschedule asked for on the call is applied by rule inside 14 days of the original date at the same price, whoever the recipient named speaks it.
  it('takes a routine new day from a receiver the recipient named as it takes the recipient’s own: the promise is revised once, the original kept, and the speaker is the receiver’s on the record', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const kofi = await namesKofi(order);
    const tomorrow = operatingAfter(days.today, 1);
    const before = await orderOf(order);
    const asked = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_date: tomorrow,
      agreement: bySpeaker(kofi),
    });
    expect(asked.status, asked.text).toBe(201);
    // The promise is revised by the ordinary rule, as the recipient's own day is: the original promise and its history are kept, and the order's party asked.
    expect(await orderOf(order)).toEqual({ ...before, day: tomorrow });
    expect(await promisesOf(order)).toEqual([
      expect.objectContaining({ sequence: 1, day: days.today }),
      expect.objectContaining({
        sequence: 2,
        day: tomorrow,
        reason: 'CUSTOMER_DEFERRED',
        party: 'RECIPIENT',
      }),
    ]);
    // The parcel left today's draft with the day, nothing waits for Ops, and the next call is the new day's own confirmation (a day that moves is never confirmed by today's call).
    expect(await stopOf(order)).toEqual([{ released: true, reason: 'RESCHEDULED' }]);
    expect(await requestsOf(order)).toEqual([]);
    expect((await record(order)).state).toBe('AWAITING_ATTEMPT');
    // Who spoke is the receiver, with its contact, and the agreement is the receiver's: kept as the day the receiver gave, never applied as the recipient's word and never carrying an amount.
    expect(await agreementsOf(order)).toEqual([
      {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
        route_workable: null,
        amount: null,
        applied: false,
        day: tomorrow,
      },
    ]);
    // The next officer reads who gave the day from the record itself.
    expect((await record(order)).confirmation_attempts).toEqual([
      expect.objectContaining({
        outcome: 'reschedule',
        requested_date: tomorrow,
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
      }),
    ]);
    // The rider that asked for the day reads the parcel no longer once it has left the draft it held, with its day: there is nothing of who spoke for it to read.
    expect((await ready.rider.client.get(`${API}/orders/${order}/confirmation`)).status).toBe(404);
    // The official recipient, the number and the day of the draft the parcel left are as the recipient's own routine day leaves them: nothing of the recipient's authority moved.
    expect((await orderOf(order))?.phone).toBe(before?.phone);
  });

  // Break caught (Batch 14, 02, kept by the owner's decision 2): a day the rule does not accept (here a day beyond the window of the hub) applied because a receiver gave it, or lost; it goes to Ops as it always did,
  // kept as the receiver's, with nothing moved. A receiver may give a ROUTINE day: it does not make a day routine.
  it('holds a day the ordinary rule does not accept for Ops, kept as the receiver’s, and moves nothing', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const kofi = await namesKofi(order);
    const beyond = operatingAfter(days.today, 20);
    const before = await orderOf(order);
    const asked = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_date: beyond,
      agreement: bySpeaker(kofi),
    });
    expect(asked.status, asked.text).toBe(201);
    expect(await orderOf(order)).toEqual(before);
    expect(await promisesOf(order)).toEqual([
      expect.objectContaining({ sequence: 1, day: days.today }),
    ]);
    expect(await stopOf(order)).toEqual([{ released: false, reason: null }]);
    expect((await record(order)).state).toBe('DETAILS_CORRECTION_REQUIRED');
    // What the receiver asked for is kept as asked, for the day it names, as the receiver's and not applied.
    expect(await agreementsOf(order)).toEqual([
      {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
        route_workable: null,
        amount: null,
        applied: false,
        day: beyond,
      },
    ]);
    expect(
      await rows(
        `select 1 from recipient_contact_attempt where order_id = $1 and requested_date = $2 and pre_dispatch_outcome = 'reschedule'`,
        [order, beyond],
      ),
    ).toHaveLength(1);
    // The next officer reads who asked for the day, which day and the promise that stands, from the record itself, with no query.
    expect((await record(order)).confirmation_attempts).toEqual([
      expect.objectContaining({
        outcome: 'reschedule',
        requested_date: beyond,
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: kofi,
      }),
    ]);
    if (CAPTURE_TO !== undefined) {
      const real = await officer.client.get(`${API}/orders/${order}/confirmation`);
      writeFileSync(
        join(CAPTURE_TO, 'record-receiver-day.json'),
        `${JSON.stringify(real.json(), null, 2)}\n`,
      );
    }
    // The rider is told none of it: who agreed on an officer's call is staff's to read.
    const [seenByRider] = (await record(order, ready.rider)).confirmation_attempts;
    expect(seenByRider).toMatchObject({ outcome: 'reschedule', requested_date: beyond });
    expect(seenByRider).not.toHaveProperty('agreed_by');
    expect(seenByRider).not.toHaveProperty('receiver_contact_id');
  });

  // Break caught (the owner's decision 2): a day given by a receiver that is not the parcel's, or that the recipient has ended, or by no one named (an answerer, a helper, an alternative number), treated as the recipient's own
  // routine day: designation, an active contact and the parcel are checked, and a different parcel with the same number grants nothing.
  it('takes no day from a receiver that has ended, from another parcel’s receiver with the same number or from a contact nobody named', async () => {
    const ready = await oneRun(2);
    const [order, other] = ready.orders as [string, string];
    const tomorrow = operatingAfter(days.today, 1);
    const kofi = await namesKofi(order);
    // The same number, named for the other parcel: a person's number is no designation of a parcel it was not named for.
    const kofiNumber = (
      await rows<{ phone: string }>(`select phone_e164 as phone from order_contact where id = $1`, [
        kofi,
      ])
    )[0]?.phone;
    const named = await officer.client.post(
      `${API}/orders/${other}/contacts`,
      {
        purpose: 'DESIGNATED_RECEIVER',
        phone: kofiNumber?.replace('+233', '0'),
        name: 'Kofi Owusu',
        source: 'RECIPIENT',
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(named.status, named.text).toBe(201);
    const [otherKofi] = await rows<{ id: string }>(
      `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER' and state = 'ACTIVE'`,
      [other],
    );
    for (const refused of [otherKofi?.id ?? '', randomUUID()]) {
      const tried = await call(ready.rider, order, {
        outcome: 'reschedule',
        requested_date: tomorrow,
        agreement: bySpeaker(refused),
      });
      expect(tried.status, tried.text).toBeGreaterThanOrEqual(400);
      expect(tried.status, tried.text).toBeLessThan(500);
    }
    // The recipient ends Kofi: a receiver that stands no longer gives nothing, and the day stays where it was.
    const ended = await officer.client.post(
      `${API}/orders/${order}/contacts/${kofi}/end`,
      {},
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(ended.status, ended.text).toBe(200);
    const late = await call(ready.rider, order, {
      outcome: 'reschedule',
      requested_date: tomorrow,
      agreement: bySpeaker(kofi),
    });
    expect(late.status, late.text).toBeGreaterThanOrEqual(400);
    expect(late.status, late.text).toBeLessThan(500);
    expect(await promisesOf(order)).toEqual([
      expect.objectContaining({ sequence: 1, day: days.today }),
    ]);
    expect(await attemptsOf(order)).toBe(0);
    expect(await attemptsOf(other)).toBe(0);
  });

  // The day the recipient set on a call of her own stands when the receiver then directs the place: the receiver's call names no day, so it asks for none, and the promise, its revision and who asked for it are as they were.
  // AC-SLICE-002-47: clause: a place agreed by a designated receiver is applied by rule and confirmed by that one call, and the promise of another day the recipient set is not moved by it.
  it('keeps the day the recipient set when a receiver then directs the place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const kofi = await namesKofi(order);
    const tomorrow = operatingAfter(days.today, 1);
    // The recipient herself moves the day: a routine request, by rule, as the party RECIPIENT.
    const own = await call(ready.rider, order, { outcome: 'reschedule', requested_date: tomorrow });
    expect(own.status, own.text).toBe(201);
    // A call that stated nobody carries nobody: unknown history stays unknown, and is never told as the recipient's own word.
    const [stated] = (await record(order)).confirmation_attempts;
    expect(stated).toMatchObject({ outcome: 'reschedule', requested_date: tomorrow });
    expect(stated).not.toHaveProperty('agreed_by');
    expect(stated).not.toHaveProperty('receiver_contact_id');
    expect(await promisesOf(order)).toEqual([
      expect.objectContaining({ sequence: 1, day: days.today }),
      expect.objectContaining({
        sequence: 2,
        day: tomorrow,
        reason: 'CUSTOMER_DEFERRED',
        party: 'RECIPIENT',
      }),
    ]);
    // The receiver then directs a place that works on the route, and says nothing of the day (the parcel has left today's draft with its day: an officer takes the call).
    const directed = await call(
      officer,
      order,
      {
        outcome: 'address_correction',
        corrected_address: OFFICE,
        agreement: bySpeaker(kofi, { route_workable: true }),
      },
      { staff: true },
    );
    expect(directed.status, directed.text).toBe(201);
    expect(await orderOf(order)).toMatchObject({ address: OFFICE.address, day: tomorrow });
    expect(await promisesOf(order)).toEqual([
      expect.objectContaining({ sequence: 1, day: days.today }),
      expect.objectContaining({ sequence: 2, day: tomorrow, party: 'RECIPIENT' }),
    ]);
  });

  // An unidentified person who answered agrees to nothing: a call that did not reach the recipient carries no agreement, and a receiver is only one the recipient named, active, of this parcel (the contact of another
  // parcel, an ended one and a helper are the cases of place-agreement.db.test.ts).
  it('takes nothing from a third party who answered: no agreement is carried by a call that did not reach the recipient', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const kofi = await namesKofi(order);
    const before = await orderOf(order);
    const tried = await call(ready.rider, order, {
      outcome: 'unreachable',
      reason_code: 'THIRD_PARTY_ANSWERED',
      note: 'Somebody else answered and said the recipient is away',
      agreement: bySpeaker(kofi, { route_workable: true }),
    });
    expect(tried.status, tried.text).toBe(400);
    expect(
      (tried.json() as { details?: { violations?: { rule: string }[] } }).details?.violations?.[0]
        ?.rule,
    ).toBe('agreement_not_carried');
    expect(await attemptsOf(order)).toBe(0);
    expect(await agreementsOf(order)).toEqual([]);
    expect(await orderOf(order)).toEqual(before);
    // The same words as the third party's own call are the missed call they are, and agree to nothing.
    const missed = await call(ready.rider, order, {
      outcome: 'unreachable',
      reason_code: 'THIRD_PARTY_ANSWERED',
      note: 'Somebody else answered and said the recipient is away',
    });
    expect(missed.status, missed.text).toBe(201);
    expect(await agreementsOf(order)).toEqual([]);
    expect(await orderOf(order)).toEqual(before);
  });
});
