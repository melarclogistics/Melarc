import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import {
  addDays,
  bundleThatRevises,
  nextWeekday,
  setRescheduleWindow,
  weekdayOf,
} from './support/commitment-fixtures.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { loadArrangements } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B5 and the Batch 5 correction (R2 section 2.3; X66): several promises revised at once, each on its own; and a day that changes the price, moved only through the controlled terms change:
 * both price versions kept, the recipient's agreement to a new charge of its own and the sender's consent to a portion that grows recorded first.
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let reviser: Actor;
let parcel: ReturnType<typeof loadArrangements>['parcel'];

const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (CORRIDOR === undefined) throw new Error('The seed has a Kasoa corridor zone');

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, 'load street', 'AREA')`,
    [randomUUID(), HUB_A, CORRIDOR.id],
  );
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  reviser = await routes.actor(await bundleThatRevises(routes), HUB_A);
  ({ parcel } = loadArrangements(routes, vendor, days, officer));
  await setRescheduleWindow(routes, 30);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  routes.rows<T>(text, values);
const orders = (facts: readonly DoorstepFacts[]): Promise<readonly string[]> =>
  doorstepOrders(routes, vendor, days, facts);
const etagOfPromise = async (order: string): Promise<string> =>
  (await reviser.client.get(`${API}/orders/${order}/delivery-commitments`)).header('etag') ?? '';
const promised = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ d: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as d from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.d;
const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};
interface Result {
  readonly order_id: string;
  readonly status: string;
  readonly code?: string;
  readonly rule?: string;
  readonly next_action?: string;
}

describe('revising several promises at once', () => {
  // Break caught: one refused parcel holding back the others, a refusal that names no parcel, a retry revising twice, a parcel listed twice.
  it('judges and commits each parcel on its own and says what to do with each refusal', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const [good, stale, priced] = await orders([
      parcel({ date: days.day }),
      parcel({ date: days.day }),
      parcel({ zone: CORRIDOR, date: friday }),
    ]);
    if (good === undefined || stale === undefined || priced === undefined) {
      throw new Error('orders');
    }
    const target = operatingAfter(friday, 1);
    const body = {
      committed_date: target,
      change_reason_code: 'CUSTOMER_DEFERRED',
      requested_by_party: 'RECIPIENT',
      items: [
        { order_id: good, if_match: await etagOfPromise(good) },
        { order_id: stale, if_match: '"old"' },
        { order_id: priced, if_match: await etagOfPromise(priced) },
      ],
    };
    const key = randomUUID();
    const send = (): Promise<TestResponse> =>
      reviser.client.post(`${API}/delivery-commitment-revisions`, body, {
        origin: OPS,
        headers: { 'Idempotency-Key': key },
      });
    const done = await send();
    expect(done.status, done.text).toBe(200);
    const results = (done.json() as { results: Result[] }).results;
    expect(
      results.map((each) => [each.order_id, each.status, each.rule, each.next_action]),
    ).toEqual([
      [good, 'REVISED', undefined, undefined],
      [stale, 'REFUSED', 'etag_mismatch', 'READ_IT_AGAIN'],
      [priced, 'REFUSED', 'price_would_change', 'REQUEST_REPRICING'],
    ]);
    expect(await promised(good)).toBe(target);
    expect(await promised(stale)).toBe(days.day);
    expect(await promised(priced)).toBe(friday);
    const again = await send();
    expect(again.status, again.text).toBe(200);
    expect((again.json() as { results: Result[] }).results[0]?.status).toBe('REVISED');
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [good]),
    ).toHaveLength(2);
    // Break caught: a key used again for another request revising the new parcels as if it were the first.
    const other = await reviser.client.post(
      `${API}/delivery-commitment-revisions`,
      { ...body, committed_date: operatingAfter(friday, 2) },
      { origin: OPS, headers: { 'Idempotency-Key': key } },
    );
    expect(other.status, other.text).toBe(409);
    expect(other.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' });
    const twice = await reviser.client.post(
      `${API}/delivery-commitment-revisions`,
      { ...body, items: [body.items[0], body.items[0]] },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(twice.status, twice.text).toBe(400);
  });
});

describe('a day that changes the price', () => {
  const request = (order: string, day: string): Promise<TestResponse> =>
    officer.client.get(`${API}/orders/${order}`).then((read) =>
      officer.client.post(
        `${API}/orders/${order}/terms-change`,
        {
          committed_date: day,
          change_reason_code: 'CUSTOMER_DEFERRED',
          requested_by_party: 'RECIPIENT',
          note: 'The recipient asked for another day of the week',
        },
        {
          origin: OPS,
          headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
        },
      ),
    );
  const approve = async (
    change: { id: string; reviewed_terms: string },
    more: Record<string, unknown> = {},
  ): Promise<TestResponse> => {
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    return senior.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: change.reviewed_terms, ...more },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
  };
  interface Change {
    readonly id: string;
    readonly reviewed_terms: string;
    readonly new_committed_date: string | null;
    readonly proposed: { readonly price_delta: { readonly amount_minor: number } };
  }
  const details = (response: TestResponse): { rule?: string } =>
    (response.json() as { details?: { rule?: string } }).details ?? {};

  // Break caught (X66): a premium applied without the recipient who pays it having agreed, a price version lost, the day not moving with the price.
  it('adds the premium only once the recipient who pays it has agreed, keeps both prices and moves the day', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [order] = await orders([parcel({ zone: CORRIDOR, date: friday })]);
    if (order === undefined) throw new Error('an order');
    const asked = await request(order, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change;
    expect(change.new_committed_date).toBe(monday);
    expect(change.proposed.price_delta.amount_minor).toBeGreaterThan(0);
    const refused = await approve(change);
    expect(refused.status, refused.text).toBe(409);
    expect(details(refused).rule).toBe('recipient_agreement_required');
    expect(await promised(order)).toBe(friday);
    // The recipient agrees to the new charge on a call (the day is not routine: its price would change).
    const due =
      (
        await rows<{ amount: string }>(
          `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
          [change.id],
        )
      )[0]?.amount ?? '0';
    const version = (
      await rows<{ id: string }>(
        `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      )
    )[0]?.id;
    const called = await officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      {
        contact_version: version,
        outcome: 'reschedule',
        requested_date: monday,
        agreement: { agreed_by: 'RECIPIENT', amount_due_minor: Number(due) },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    const approved = await approve(change);
    expect(approved.status, approved.text).toBe(200);
    expect(await promised(order)).toBe(monday);
    expect(
      await rows(
        `select 1 from order_terms_change where id = $1 and state = 'APPROVED' and (proposed_terms ->> 'price_delta_minor')::integer > 0 and previous_terms is not null`,
        [change.id],
      ),
    ).toHaveLength(1);
    expect(
      (
        await rows<{ state: string }>(
          `select state from recipient_confirmation where order_id = $1`,
          [order],
        )
      )[0]?.state,
    ).toBe('AWAITING_ATTEMPT');
  });

  // Break caught: a sender's portion raised without its consent, a consent asked where the portion falls.
  it('asks the sender’s consent before its portion grows, and none where the day goes back to the batch day', async () => {
    const friday = nextWeekday(days.today, 5, 2);
    const monday = nextWeekday(friday, 1);
    const [dear, cheaper] = await orders([
      parcel({ zone: CORRIDOR, date: friday, intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: monday, premium: true }),
    ]);
    if (dear === undefined || cheaper === undefined) throw new Error('orders');
    const asked = await request(dear, monday);
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as Change;
    const unconsented = await approve(change);
    expect(unconsented.status, unconsented.text).toBe(409);
    expect(details(unconsented).rule).toBe('vendor_consent_required');
    const consented = await approve(change, {
      vendor_consent: { channel: 'PHONE', given_by: 'The shop owner' },
    });
    expect(consented.status, consented.text).toBe(200);
    expect(await promised(dear)).toBe(monday);
    const back = await request(cheaper, nextWeekday(monday, 5));
    expect(back.status, back.text).toBe(201);
    const lower = back.json() as Change;
    expect(lower.proposed.price_delta.amount_minor).toBeLessThan(0);
    const approved = await approve(lower);
    expect(approved.status, approved.text).toBe(200);
  });
});
