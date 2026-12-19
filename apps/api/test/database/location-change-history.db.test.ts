import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskPhoneNumbers } from '../../src/platform/audit/phone-in-text.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { manifestDays } from './support/manifest-days.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import { startVendorRoutes, type VendorRoutes } from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 11, finding 06 (the API half): **the requests of a parcel are listed whole**, as `listDeliveryLocationChanges` promises ("every request, newest first"). Migration 0221 cut the list at fifty
 * rows; so a request beyond the fiftieth was left out of the page, its change left the `ETag` where it was (the `ETag` is made of the requests it lists) and, if it was the only one still waiting, no officer could
 * decide it (`NOT_FOUND`: the decision looks the request up in that same list). Migration 0243 takes the cap off and changes nothing else.
 *
 * The requests are the table's own rows, written here as the database writes the ones a call makes (one statement for each, so that each is stamped at its own moment by the table's insert guard, the later
 * the newer) because sixty real calls would make the proof slow and prove nothing more about the list; the route that reads and the route that decides are the application's, over the real database.
 */
let routes: VendorRoutes;
let officer: Actor;
let orders: [string, string, string, string, string];

/** The zone the orders are made for, and the word of an alias that holds a number (so that a place written with it can only be placed by the whole words). */
const ZONE = SERVICE_ZONES.find((zone) => zone.serviceArea === 'ACCRA_TEMA');
if (ZONE === undefined) throw new Error('The seed has an Accra & Tema zone');
const NUMBERED_ALIAS = 'warehouse depot 0244000777';

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  const days = await manifestDays(routes.admin);
  const vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  await routes.admin.query(
    `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
    [randomUUID(), HUB_A, ZONE.id, NUMBERED_ALIAS],
  );
  // Five orders of one closed intake: each test has an order of its own, because a decision changes the order's list.
  orders = (await doorstepOrders(routes, vendor, days, [
    { name: 'History One', phone: '+233240700001' },
    { name: 'History Two', phone: '+233240700002' },
    { name: 'History Three', phone: '+233240700003' },
    { name: 'History Four', phone: '+233240700004' },
    { name: 'History Five', phone: '+233240700005' },
  ])) as typeof orders;
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Item {
  readonly id: string;
  readonly decision: string | null;
  readonly decision_note: string | null;
}

/** `count` requests of an order, oldest first: each is one insert, so that the table's guard stamps each one's moment and a later insert is a newer request. */
async function asked(order: string, count: number, first = 1): Promise<string[]> {
  const ids: string[] = [];
  for (let n = first; n < first + count; n += 1) {
    const id = randomUUID();
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7)`,
      [
        id,
        order,
        HUB_A,
        JSON.stringify({ address: '12 Madina Estate' }),
        JSON.stringify({ address: `${String(n)} Harbour Street` }),
        randomUUID(),
        `Asked on call ${String(n)}`,
      ],
    );
    ids.push(id);
  }
  return ids;
}

/** The request at a place of a list that is known to be that long. */
const at = (ids: readonly string[], index: number): string => {
  const id = ids[index];
  if (id === undefined) throw new Error(`no request at ${String(index)}`);
  return id;
};

/** A request settled by a change of the order that made exactly its place the one in force (a decision the database writes once). */
const settled = (where: string, values: unknown[]) =>
  routes.admin.query(
    `update location_change_request set decision = 'APPLIED_BY_CHANGE', decided_at = clock_timestamp(), decided_by_type = 'SYSTEM' where ${where}`,
    values,
  );

const decisionOf = async (id: string): Promise<string | null | undefined> =>
  (
    await routes.rows<{ decision: string | null }>(
      `select decision from location_change_request where id = $1`,
      [id],
    )
  )[0]?.decision;

async function read(order: string): Promise<{ items: Item[]; etag: string }> {
  const response = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
  expect(response.status, response.text).toBe(200);
  return {
    items: (response.json() as { items: Item[] }).items,
    etag: response.header('etag') ?? '',
  };
}

const decide = (
  order: string,
  body: { request_id: string; decision: 'ACCEPT' | 'DECLINE'; note?: string },
  etag: string,
) =>
  officer.client.put(`${API}/orders/${order}/delivery-location-change`, body, {
    origin: OPS,
    headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() },
  });

describe('the requests of a parcel are listed whole', () => {
  // Break caught: a cap on the history (the list stops at the fiftieth, newest first, and the oldest are not there to be seen).
  it('lists every request, newest first, the oldest of sixty among them', async () => {
    const order = orders[0];
    const ids = await asked(order, 60);
    const { items } = await read(order);
    expect(items).toHaveLength(60);
    expect(items.map((item) => item.id)).toEqual(ids.toReversed());
    // The fifty-first, and the sixtieth, are the ones the list of fifty left out.
    expect(items[50]?.id).toBe(ids[9]);
    expect(items[59]?.id).toBe(ids[0]);
  });

  // Break caught: a version that is made of the first fifty requests alone: a change to an older one moves nothing, and a decision made on the version before it is accepted.
  it('moves the version when a request beyond the fiftieth changes, so a decision made on the version before it is refused', async () => {
    const order = orders[1];
    const ids = await asked(order, 55);
    const before = await read(order);
    await settled('id = $1', [ids[0]]);
    const after = await read(order);
    expect(after.etag).not.toBe(before.etag);
    expect(after.items.at(-1)).toMatchObject({ id: ids[0], decision: 'APPLIED_BY_CHANGE' });

    const newest = at(ids, 54);
    const stale = await decide(
      order,
      { request_id: newest, decision: 'DECLINE', note: 'Not on the route today' },
      before.etag,
    );
    expect(stale.status, stale.text).toBe(409);
    expect((stale.json() as { details: { rule: string } }).details.rule).toBe('etag_mismatch');
    expect(await decisionOf(newest)).toBeNull();

    // On the version that holds the change it is decided.
    const current = await decide(
      order,
      { request_id: newest, decision: 'DECLINE', note: 'Not on the route today' },
      after.etag,
    );
    expect(current.status, current.text).toBe(200);
    expect(await decisionOf(newest)).toBe('DECLINED');
  });

  // Break caught: the one request still waiting is the oldest of the history, behind fifty that were decided: nothing to decide on the page, and its decision answered as no such request.
  it('can decide the only request still waiting when it is the oldest of fifty-five', async () => {
    const order = orders[2];
    const ids = await asked(order, 55);
    const oldest = at(ids, 0);
    await settled('order_id = $1 and id <> $2', [order, oldest]);
    const { items, etag } = await read(order);
    expect(items).toHaveLength(55);
    expect(items.filter((item) => item.decision === null).map((item) => item.id)).toEqual([oldest]);

    const declined = await decide(
      order,
      { request_id: oldest, decision: 'DECLINE', note: 'Not on the route today' },
      etag,
    );
    expect(declined.status, declined.text).toBe(200);
    expect((declined.json() as { request: Item }).request).toMatchObject({
      id: oldest,
      decision: 'DECLINED',
    });
    const after = await read(order);
    expect(after.items.filter((item) => item.decision === null)).toEqual([]);
    expect(after.etag).not.toBe(etag);
  });

  // Break caught: a request that arrives and leaves the version, or the newest waiting request, out of reach.
  it('moves the version when a request arrives, and the newest request waiting is decided on the version that holds it', async () => {
    const order = orders[3];
    const earlier = await asked(order, 52);
    const first = await read(order);
    expect(first.items).toHaveLength(52);
    expect(first.items[0]?.id).toBe(earlier.at(-1));

    const [arrived] = (await asked(order, 1, 53)) as [string];
    const second = await read(order);
    expect(second.etag).not.toBe(first.etag);
    expect(second.items).toHaveLength(53);
    expect(second.items[0]).toMatchObject({ id: arrived, decision: null });

    // A decision made before the arrival is refused, whatever it decides and whichever request it names.
    const stale = await decide(
      order,
      { request_id: arrived, decision: 'DECLINE', note: 'Not on the route today' },
      first.etag,
    );
    expect(stale.status, stale.text).toBe(409);
    expect(await decisionOf(arrived)).toBeNull();

    const decided = await decide(
      order,
      { request_id: arrived, decision: 'DECLINE', note: 'Not on the route today' },
      second.etag,
    );
    expect(decided.status, decided.text).toBe(200);
    expect((decided.json() as { request: Item }).request).toMatchObject({
      id: arrived,
      decision: 'DECLINED',
    });
    expect((await read(order)).items.filter((item) => item.decision === null)).toHaveLength(52);
  });
});

/**
 * Batch 11, finding 08 of the review of Batch 10 (the staff projection): **an officer reads the words of a request with a telephone number in them masked, and the decision still works on the whole words.** The
 * place asked for is written with a word that only the whole text can place (an alias of the hub that holds a number): the zone it resolves to, the place that is applied to the order and what is stored are
 * the whole words, the answer of the decision shows what the list shows an officer, and a retry is told the same.
 */
describe('the words an officer reads of a request', () => {
  interface Words {
    readonly id: string;
    readonly decision: string | null;
    readonly note: string | null;
    readonly requested: { readonly address: string; readonly landmark?: string };
  }
  const ASKED_ADDRESS = 'Warehouse Depot 0244000777, gate two';
  const ASKED_LANDMARK = 'Call 024 400 0778';
  const NOTE = 'Call 024 400 0779 at the gate';

  // Break caught (Batch 11, finding 08): the words masked where the decision places the requested address (the zone not found, so the place sent to the terms change), the stored words or the applied place masked, or the
  // answer of a decision and its retry showing the whole words to an officer.
  it('shows the words masked, decides on the whole words, applies the stored place and tells a retry the same answer', async () => {
    const order = orders[4];
    const id = randomUUID();
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7)`,
      [
        id,
        order,
        HUB_A,
        JSON.stringify({ address: '12 Madina Estate', landmark: 'Near the market' }),
        JSON.stringify({ address: ASKED_ADDRESS, landmark: ASKED_LANDMARK }),
        randomUUID(),
        NOTE,
      ],
    );
    const listed = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    expect(listed.status, listed.text).toBe(200);
    const [shown] = (listed.json() as { items: Words[] }).items;
    expect(shown).toMatchObject({
      id,
      decision: null,
      note: 'Call *******779 at the gate',
      requested: { address: 'Warehouse Depot *******777, gate two', landmark: 'Call *******778' },
    });
    // Nothing that is stored is masked.
    const stored = async () =>
      (
        await routes.rows<{ note: string; requested: { address: string; landmark: string } }>(
          `select note, requested_location as requested from location_change_request where id = $1`,
          [id],
        )
      )[0];
    expect(await stored()).toEqual({
      note: NOTE,
      requested: { address: ASKED_ADDRESS, landmark: ASKED_LANDMARK },
    });

    // The officer accepts it: the zone is found from the whole words (the masked ones place nowhere), so the place is applied by the recipient's own correction.
    const key = randomUUID();
    const send = () =>
      officer.client.put(
        `${API}/orders/${order}/delivery-location-change`,
        { request_id: id, decision: 'ACCEPT' },
        {
          origin: OPS,
          headers: { 'If-Match': listed.header('etag') ?? '', 'Idempotency-Key': key },
        },
      );
    const accepted = await send();
    expect(accepted.status, accepted.text).toBe(200);
    const answer = accepted.json() as { request: Words };
    expect(answer.request).toMatchObject({
      id,
      decision: 'ACCEPTED',
      note: 'Call *******779 at the gate',
      requested: { address: 'Warehouse Depot *******777, gate two', landmark: 'Call *******778' },
    });
    // The order goes to the place as it was written, and the request keeps its words.
    expect(
      (
        await routes.rows<{ address: string; landmark: string }>(
          `select recipient -> 'location' ->> 'address' as address, recipient -> 'location' ->> 'landmark' as landmark from "order" where id = $1`,
          [order],
        )
      )[0],
    ).toEqual({ address: ASKED_ADDRESS, landmark: ASKED_LANDMARK });
    expect(await stored()).toEqual({
      note: NOTE,
      requested: { address: ASKED_ADDRESS, landmark: ASKED_LANDMARK },
    });
    // A lost answer is asked again: the same answer, still masked.
    const again = await send();
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual(answer);
    expect(maskPhoneNumbers(ASKED_ADDRESS)).toBe('Warehouse Depot *******777, gate two');
  });
});
