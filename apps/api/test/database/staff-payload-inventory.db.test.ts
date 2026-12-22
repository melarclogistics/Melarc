import { randomUUID } from 'node:crypto';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskPhoneNumbers } from '../../src/platform/audit/phone-in-text.js';
import type { TestClient, TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { doorstepOrders } from './support/doorstep-orders.js';
import { loadArrangements, type Ready } from './support/load-approvals.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { numberShapedPaths } from './support/number-shaped.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 11, finding 08 of the independent review of Batch 10 (data minimisation and enough context to decide): **the inventory, by real JSON, of where a number-shaped text reaches each role in the
 * dispatch family of operations.** The real application runs over a disposable database with synthetic data whose free text (names, addresses, landmarks, a request's notes) embeds numbers, and every read of the
 * family is made by every role that can ask it (Ops Staff, Senior Ops, a Platform Admin, the rider that holds the run, the Vendor of the orders). Each answer is walked: **a JSON path (array positions folded
 * into `[]`) is listed when a string held there is changed by the rule the portal and the lists apply to a person's words (`maskPhoneNumbers`)**. An identifier or a digest is not a person's words and is not read.
 *
 * - **It always asserts.** `EXPECTED` is the table of what each role receives, by operation: a path that is not in it is exposure that grew, a path that is gone is exposure that was taken off, and the document
 *   `delivery/planning/SLICE-002-STAFF-PAYLOAD-REVIEW.md` says what each row is (a contracted dialable number kept, a text a staff projection does not need, a rider's or a caller's own).
 * - **It writes only when it is asked to.** With `MELARC_CAPTURE_STAFF_PAYLOADS=<a directory>` the last test writes every answer there (`<operation>.<role>.json`, two-space JSON with a trailing newline) and the
 *   table (`inventory.json`). The data is synthetic (numbers of zeros, names of nobody): nothing in a file is a person's.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/staff-payload-inventory.db.test.ts`
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_STAFF_PAYLOADS;

/** The synthetic data: each text carries a number of its own, so that a path found names the field it came from. */
const SYNTHETIC = {
  main: {
    name: 'Ama Mensah (call 024 400 0102)',
    phone: '+233244000101',
    address: 'Plot 7 Load Street, call 024 400 0103 at the gate',
    landmark: 'Opposite the shop, ask for +233 24 400 0104',
  },
  held: {
    name: 'Kofi Boateng (0244000110)',
    phone: '+233244000120',
    address: '9 Refused Road, call 0244000121 first',
    landmark: 'By the red gate, 024-400-0122',
  },
  due: {
    name: 'Yaw Darko (call 024 400 0140)',
    phone: '+233244000140',
    address: '3 Due Street, call 0244000141',
    landmark: 'Near the clinic, 024-400-0142',
  },
  pooled: {
    name: 'Esi Owusu (call 024 400 0111)',
    phone: '+233244000130',
    address: '12 Pool Road, call 0244000112',
    landmark: 'Behind the church, 024-400-0113',
  },
  helper: '0244000105',
  stopNote: 'Gate code, call 024 400 0150',
  correctedAddress: 'Office Tower, call 024 400 0106 at reception',
  correctedLandmark: 'Fourth floor, 0244 000 107',
  legacyNote: 'Call 024 400 0108 at the gate',
  legacyDecisionNote: 'Phone 0244000109 was wrong',
} as const;

const ROLES = ['OPS_STAFF', 'SENIOR_OPS', 'PLATFORM_ADMIN', 'RIDER', 'VENDOR'] as const;
type Role = (typeof ROLES)[number];

interface Cell {
  readonly status: number;
  readonly paths: readonly string[];
}

const found = (...paths: readonly string[]): Cell => ({ status: 200, paths: paths.toSorted() });
const NONE: Cell = found();
const refused = (status: number): Cell => ({ status, paths: [] });
const staff = (cell: Cell) => ({ OPS_STAFF: cell, SENIOR_OPS: cell, PLATFORM_ADMIN: cell });
const under = (prefix: string, paths: readonly string[]): string[] =>
  paths.map((path) => `${prefix}${path}`);

/** The card of a delivery: the three words that can hold a number, and the recipient's own number. */
const CARD = [
  'card.destination.address',
  'card.destination.landmark',
  'card.recipient_name',
  'card.recipient_phone',
] as const;
/** What was written on the parcel, as a run's stop keeps it beside its card. */
const ORIGINAL = [
  'original.destination.address',
  'original.destination.landmark',
  'original.recipient_name',
  'original.recipient_phone',
] as const;
/** The two places of a request and its call's note, as the rider that holds the call reads them (its own call's words; an officer's decision note is not told to it). */
const PLACES = [
  'items[].note',
  'items[].original.address',
  'items[].original.landmark',
  'items[].requested.address',
  'items[].requested.landmark',
] as const;

/**
 * What each role is given, by operation: the paths of the number-shaped strings of its answer, or the refusal that answered it (the table of `delivery/planning/SLICE-002-STAFF-PAYLOAD-REVIEW.md`).
 * A path that is added here is exposure that grew, and takes a decision of the owner: it is never made to pass.
 */
const EXPECTED: Record<string, Record<Role, Cell>> = {
  // A staff queue gives the words of a card masked and the number as a hint; a rider's own list is its own calls, with the number to dial.
  listRecipientConfirmations: {
    ...staff(NONE),
    RIDER: found(...under('items[].', CARD)),
    VENDOR: refused(403),
  },
  // The authorised record of a call: the one place a number is given to dial from, with the words as they were written.
  getRecipientConfirmation: {
    ...staff(found(...CARD)),
    RIDER: found(...CARD),
    VENDOR: refused(403),
  },
  // The pool is staff's alone, and its card is the masked form a staff queue has (Batch 12, finding E, P1): the words masked, the number as a hint, and no number to dial.
  listReadyPool: { ...staff(NONE), RIDER: refused(401), VENDOR: refused(403) },
  listDeliveryRuns: { ...staff(NONE), RIDER: NONE, VENDOR: refused(403) },
  // A run's stops: the rider that holds the run reads the card, what was written on the parcel and the note on the stop whole (it calls and it delivers; the stop's note is the card's); staff read the masked card, the original without the number and the note masked (Batch 12, finding E, P2).
  getDeliveryRun: {
    ...staff(NONE),
    RIDER: found(
      ...under('stops[].', [
        ...CARD,
        'card.refined_location_note',
        ...ORIGINAL,
        'refined_location_note',
      ]),
    ),
    VENDOR: refused(403),
  },
  listHeldParcels: { ...staff(NONE), RIDER: refused(401), VENDOR: refused(403) },
  getOrderContactException: { ...staff(NONE), RIDER: refused(401), VENDOR: NONE },
  // A contact's number is the contracted field of a line the rider may call.
  listOrderContacts: {
    ...staff(found('items[].phone')),
    RIDER: found('items[].phone'),
    VENDOR: refused(403),
  },
  // The history of the promises of a parcel: the rider that holds the call reads it (migration 0246; before it the read answered that rider `404` whatever the stage, see `rider-confirmation-reads.db.test.ts`), none of it is a number.
  listDeliveryCommitments: { ...staff(NONE), RIDER: NONE, VENDOR: NONE },
  // The requests of a place: an officer reads the words masked, and the rider that holds the call reads them as they were written.
  listDeliveryLocationChanges: { ...staff(NONE), RIDER: found(...PLACES), VENDOR: refused(403) },
  // The order's own record, to staff: its recipient is the order's; the Vendor reads the order without the recipient.
  getOrder: {
    ...staff(
      found(
        'recipient.location.address',
        'recipient.location.landmark',
        'recipient.name',
        'recipient.phone',
        'terms_in_force.location.address',
        'terms_in_force.location.landmark',
      ),
    ),
    RIDER: refused(401),
    VENDOR: NONE,
  },
  lookupRecords: { ...staff(NONE), RIDER: refused(401), VENDOR: refused(403) },
};

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let ready: Ready;
let mainOrder = '';
let heldOrder = '';
let dueOrder = '';
let pooledOrder = '';
let clients: Record<Role, TestClient>;
let browserOrigin: Record<Role, string | undefined>;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  // The fixture names its vendor `Vendor <the first eight characters of its id> Ltd` (and its rider the same way), which reads as a number when all eight are digits (about one id in forty): each is given a name of its own, so that
  // the inventory finds the same paths every time. The vendor is named before its orders are made, because the sender's name is read from it.
  await routes.admin.query(
    `update vendor_organization set legal_name = 'Fixture Vendor Ltd' where id = $1`,
    [vendor.row.organizationId],
  );
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  const senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  const admin = await routes.platformAdmin();
  const { parcel, releasedRun } = loadArrangements(routes, vendor, days, officer);
  // Three parcels of a released draft of today (the rider has not yet called one of them), and one in the pool.
  ready = await releasedRun([
    parcel({ ...SYNTHETIC.main }),
    parcel({ ...SYNTHETIC.held }),
    parcel({ ...SYNTHETIC.due }),
  ]);
  await routes.admin.query(`update rider_identity set full_name = 'Rider Fixture' where id = $1`, [
    ready.rider.id,
  ]);
  [mainOrder, heldOrder, dueOrder] = ready.orders as [string, string, string];
  // A note on a stop as an older writer left it (a call's notes are screened when they are written, so none written today holds a number): the rider reads it whole, an officer with the number masked.
  await routes.admin.query('begin');
  await routes.admin.query('set local session_replication_role = replica');
  await routes.admin.query(
    `update delivery_stop set refined_location_note = $3 where delivery_run_id = $1 and order_id = $2`,
    [ready.run.id, dueOrder, SYNTHETIC.stopNote],
  );
  await routes.admin.query('commit');
  [pooledOrder] = (await doorstepOrders(routes, vendor, days, [
    parcel({ ...SYNTHETIC.pooled }),
  ])) as [string];

  const versionOf = async (order: string): Promise<string> =>
    (
      (await officer.client.get(`${API}/orders/${order}/confirmation`)).json() as {
        contact_version: string;
      }
    ).contact_version;
  const riderCalls = async (order: string, body: Record<string, unknown>): Promise<void> => {
    const answer = await ready.rider.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: await versionOf(order), ...body },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(answer.status, answer.text).toBe(201);
  };
  // The rider's call that asks for another place (the request waits for Ops), and the rider's call that is refused (the parcel is held).
  await riderCalls(mainOrder, {
    outcome: 'address_correction',
    note: 'The recipient gave another place',
    corrected_address: {
      address: SYNTHETIC.correctedAddress,
      landmark: SYNTHETIC.correctedLandmark,
    },
  });
  await riderCalls(heldOrder, {
    outcome: 'unreachable',
    reason_code: 'RECIPIENT_DECLINED',
    note: 'The recipient will not take the parcel',
  });
  // A line that an officer adds for the rider to call.
  const line = await officer.client.post(
    `${API}/orders/${mainOrder}/contacts`,
    { purpose: 'DIRECTIONS_HELPER', phone: SYNTHETIC.helper, source: 'RECIPIENT' },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(line.status, line.text).toBe(201);
  // Two requests as an older writer left them: the words of a note that was not screened (a request waiting, and one an officer declined).
  for (const [note, decided] of [
    [SYNTHETIC.legacyNote, false],
    [SYNTHETIC.legacyDecisionNote, true],
  ] as const) {
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note,
                                            decision, decided_at, decided_by_type, decided_by, decision_note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7,
               $8, case when $9::boolean then clock_timestamp() end, case when $9::boolean then 'STAFF' end, case when $9::boolean then $6::uuid end, case when $9::boolean then $10 end)`,
      [
        randomUUID(),
        mainOrder,
        HUB_A,
        JSON.stringify({ address: SYNTHETIC.main.address, landmark: SYNTHETIC.main.landmark }),
        JSON.stringify({ address: 'Harbour Depot, gate two' }),
        randomUUID(),
        decided ? 'Asked on a call' : note,
        decided ? 'DECLINED' : null,
        decided,
        decided ? note : null,
      ],
    );
  }

  const browser = routes.browser(vendor.device.credential.token);
  expect((await routes.signIn(browser, vendor.row.accountIdentifier, vendor.secret)).status).toBe(
    200,
  );
  clients = {
    OPS_STAFF: officer.client,
    SENIOR_OPS: senior.client,
    PLATFORM_ADMIN: admin.client,
    RIDER: ready.rider.client,
    VENDOR: browser,
  };
  browserOrigin = {
    OPS_STAFF: OPS,
    SENIOR_OPS: OPS,
    PLATFORM_ADMIN: OPS,
    RIDER: undefined,
    VENDOR: undefined,
  };
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Probe {
  /** The operation of the contract. */
  readonly operation: string;
  readonly request: (role: Role) => {
    readonly method: 'GET' | 'POST';
    readonly url: string;
    readonly body?: unknown;
  };
}

const PROBES: readonly Probe[] = [
  {
    operation: 'listRecipientConfirmations',
    request: (role) => ({
      method: 'GET',
      // The rider asks for the calls it holds (no view, no run: the list of a rider is its own).
      url:
        role === 'RIDER'
          ? `${API}/recipient-confirmations?page_size=50`
          : `${API}/recipient-confirmations?view=ALL&page_size=50&delivery_run_id=${ready.run.id}`,
    }),
  },
  {
    operation: 'getRecipientConfirmation',
    request: () => ({ method: 'GET', url: `${API}/orders/${mainOrder}/confirmation` }),
  },
  {
    operation: 'listReadyPool',
    request: () => ({ method: 'GET', url: `${API}/ready-pool?service_date=${days.today}` }),
  },
  {
    operation: 'listDeliveryRuns',
    request: () => ({ method: 'GET', url: `${API}/delivery-runs` }),
  },
  {
    operation: 'getDeliveryRun',
    request: () => ({ method: 'GET', url: `${API}/delivery-runs/${ready.run.id}` }),
  },
  { operation: 'listHeldParcels', request: () => ({ method: 'GET', url: `${API}/held-parcels` }) },
  {
    operation: 'getOrderContactException',
    request: () => ({ method: 'GET', url: `${API}/orders/${heldOrder}/contact-exceptions` }),
  },
  {
    operation: 'listOrderContacts',
    request: () => ({ method: 'GET', url: `${API}/orders/${mainOrder}/contacts` }),
  },
  {
    operation: 'listDeliveryCommitments',
    request: () => ({ method: 'GET', url: `${API}/orders/${mainOrder}/delivery-commitments` }),
  },
  {
    operation: 'listDeliveryLocationChanges',
    request: () => ({ method: 'GET', url: `${API}/orders/${mainOrder}/delivery-location-change` }),
  },
  { operation: 'getOrder', request: () => ({ method: 'GET', url: `${API}/orders/${mainOrder}` }) },
  {
    operation: 'lookupRecords',
    request: () => ({
      method: 'POST',
      url: `${API}/ops/lookup`,
      body: { q: SYNTHETIC.main.phone.replace('+233', '0') },
    }),
  },
];

const answers = new Map<string, TestResponse>();
const table: Record<string, Partial<Record<Role, Cell>>> = {};

async function ask(operation: string, role: Role): Promise<Cell> {
  const probe = PROBES.find((each) => each.operation === operation);
  if (probe === undefined) throw new Error(`no probe for ${operation}`);
  const { method, url, body } = probe.request(role);
  const client = clients[role];
  const origin = browserOrigin[role];
  const response =
    method === 'GET'
      ? await client.get(url)
      : await client.post(url, body, { ...(origin === undefined ? {} : { origin }) });
  answers.set(`${operation}.${role}`, response);
  if (response.status !== 200) return { status: response.status, paths: [] };
  return {
    status: 200,
    paths: [...numberShapedPaths(response.json())].toSorted(),
  };
}

describe('the answers of the dispatch family, by operation and by role', () => {
  // Each operation is asked by every role, and what each role is given is read: the table of this file's `EXPECTED`.
  it.each(PROBES.map((probe) => probe.operation))('%s', async (operation) => {
    const found: Partial<Record<Role, Cell>> = {};
    for (const role of ROLES) found[role] = await ask(operation, role);
    table[operation] = found;
    expect(found).toEqual(EXPECTED[operation]);
  });
});

describe('what the minimisation of the staff projections keeps', () => {
  interface Change {
    readonly id: string;
    readonly note: string | null;
    readonly decision_note: string | null;
    readonly original: { readonly address: string; readonly landmark?: string };
    readonly requested: { readonly address: string; readonly landmark?: string };
  }
  const requestsAs = async (role: Role) => {
    const response = await clients[role].get(`${API}/orders/${mainOrder}/delivery-location-change`);
    expect(response.status, response.text).toBe(200);
    return {
      items: (response.json() as { items: Change[] }).items,
      etag: response.header('etag') ?? '',
    };
  };

  // Break caught (Batch 11, finding 08): a staff reader given the whole words of a request (an address, a landmark or a note with a number in it), the words changed in what is stored, or a version made of the masked
  // words (two requests with different stored words sharing one version, or a version that is not the rider's).
  it('gives an officer the words of the requests with a number masked to its last three digits, and keeps the stored words, the rider’s reading and the version whole', async () => {
    const staffRead = await requestsAs('OPS_STAFF');
    const riderRead = await requestsAs('RIDER');
    expect(staffRead.items).toHaveLength(3);
    expect(staffRead.items.map((item) => item.id)).toEqual(riderRead.items.map((item) => item.id));
    // The version is the requests' own and is the same for every reader: the projection is of the words and never of the version.
    expect(staffRead.etag).not.toBe('');
    expect(staffRead.etag).toBe(riderRead.etag);
    expect((await requestsAs('SENIOR_OPS')).etag).toBe(staffRead.etag);
    expect((await requestsAs('PLATFORM_ADMIN')).items).toEqual(staffRead.items);

    const stored = await routes.rows<{
      id: string;
      note: string | null;
      decision_note: string | null;
      original: { address: string; landmark?: string };
      requested: { address: string; landmark?: string };
    }>(
      `select id, note, decision_note, original_location as original, requested_location as requested from location_change_request where order_id = $1`,
      [mainOrder],
    );
    expect(stored).toHaveLength(3);
    const masked = (text: string | null | undefined): string | null | undefined =>
      typeof text === 'string' ? maskPhoneNumbers(text) : text;
    for (const item of staffRead.items) {
      const own = stored.find((row) => row.id === item.id);
      const rider = riderRead.items.find((row) => row.id === item.id);
      if (own === undefined || rider === undefined) throw new Error('a request is missing');
      // Whole in the database and to the rider that holds the call (but for an officer's decision note, which it is not told).
      expect(rider.original).toEqual(own.original);
      expect(rider.requested).toEqual(own.requested);
      expect(rider.note).toBe(own.note);
      expect(rider.decision_note).toBeNull();
      // Masked, member by member, to an officer; the place keeps its members and its types.
      expect(item.original).toEqual({
        address: masked(own.original.address),
        ...(own.original.landmark === undefined ? {} : { landmark: masked(own.original.landmark) }),
      });
      expect(item.requested).toEqual({
        address: masked(own.requested.address),
        ...(own.requested.landmark === undefined
          ? {}
          : { landmark: masked(own.requested.landmark) }),
      });
      expect(item.note).toBe(masked(own.note));
      expect(item.decision_note).toBe(masked(own.decision_note));
    }
    // The words as an officer reads them, written out.
    const byNote = (note: string) => staffRead.items.find((item) => item.note === note);
    expect(
      staffRead.items.find((item) => item.requested.address.startsWith('Office Tower'))?.requested,
    ).toEqual({
      address: 'Office Tower, call *******106 at reception',
      landmark: 'Fourth floor, *******107',
    });
    expect(byNote('Call *******108 at the gate')?.original).toEqual({
      address: 'Plot 7 Load Street, call *******103 at the gate',
      landmark: 'Opposite the shop, ask for *********104',
    });
    expect(staffRead.items.find((item) => item.decision_note !== null)?.decision_note).toBe(
      'Phone *******109 was wrong',
    );
  });

  // Break caught: a number masked where it is the thing to dial (the authorised record of a call, a run's card for the rider that holds it, a contact's line).
  it('still gives the number to dial where it is the work: the authorised record, the rider’s stops and a contact’s line', async () => {
    const record = async (role: Role): Promise<{ card: { recipient_phone: string } }> =>
      (await clients[role].get(`${API}/orders/${mainOrder}/confirmation`)).json() as never;
    for (const role of ['OPS_STAFF', 'SENIOR_OPS', 'PLATFORM_ADMIN', 'RIDER'] as const) {
      expect((await record(role)).card.recipient_phone).toBe(SYNTHETIC.main.phone);
    }
    const run = (await clients.RIDER.get(`${API}/delivery-runs/${ready.run.id}`)).json() as {
      stops: {
        order_id: string;
        card?: { recipient_phone: string; recipient_name: string };
        original?: { recipient_phone: string; recipient_name: string };
      }[];
    };
    expect(run.stops.find((stop) => stop.order_id === mainOrder)?.card).toMatchObject({
      recipient_phone: SYNTHETIC.main.phone,
      recipient_name: SYNTHETIC.main.name,
    });
    // The rider is told what was written on the parcel whole as well: it sees both (Batch 12, finding E: the rider's stop is not the staff's).
    expect(run.stops.find((stop) => stop.order_id === mainOrder)?.original).toMatchObject({
      recipient_phone: SYNTHETIC.main.phone,
      recipient_name: SYNTHETIC.main.name,
    });
    const contacts = (await clients.RIDER.get(`${API}/orders/${mainOrder}/contacts`)).json() as {
      items: { phone: string }[];
    };
    expect(contacts.items.map((item) => item.phone)).toEqual(['+233244000105']);
    // A staff queue still gives a hint of the number and never the number.
    const queue = (
      await clients.OPS_STAFF.get(`${API}/recipient-confirmations?view=ALL&page_size=50`)
    ).json() as { items: { order_id: string; card: Record<string, unknown> }[] };
    const card = queue.items.find((item) => item.order_id === mainOrder)?.card;
    expect(card).toMatchObject({ recipient_phone_hint: '+233******101' });
    expect(card).not.toHaveProperty('recipient_phone');
  });

  // Break caught (Batch 12, finding E, P1 and P2): a dialable number given to staff on a pool card, on a stop's card or in what was written on the parcel; a staff card whose words still hold a number; the hint lost; the
  // rider's own stop made masked; or the difference between the label and the card no longer told.
  it('gives staff the masked card of a pool parcel and of a stop, and what was written on the parcel with no number, while the rider’s stop keeps both whole', async () => {
    interface StaffCard {
      readonly recipient_name: string;
      readonly recipient_phone_hint?: string;
      readonly destination: { readonly address: string; readonly landmark?: string };
    }
    interface StaffStop {
      readonly order_id: string;
      readonly card?: StaffCard;
      readonly original?: Record<string, unknown>;
      readonly differences?: readonly string[];
      readonly refined_location_note?: string | null;
    }
    const dialable = [
      SYNTHETIC.main.phone,
      SYNTHETIC.held.phone,
      SYNTHETIC.due.phone,
      SYNTHETIC.pooled.phone,
    ];
    const riderRun = (
      (await clients.RIDER.get(`${API}/delivery-runs/${ready.run.id}`)).json() as {
        stops: StaffStop[];
      }
    ).stops;
    expect(riderRun.find((stop) => stop.order_id === dueOrder)?.refined_location_note).toBe(
      SYNTHETIC.stopNote,
    );
    for (const role of ['OPS_STAFF', 'SENIOR_OPS', 'PLATFORM_ADMIN'] as const) {
      const pool = await clients[role].get(`${API}/ready-pool?service_date=${days.today}`);
      expect(pool.status, pool.text).toBe(200);
      const pooled = (
        pool.json() as { items: { order_id: string; card: Record<string, unknown> }[] }
      ).items.find((item) => item.order_id === pooledOrder);
      expect(pooled?.card, role).toMatchObject({
        recipient_phone_hint: '+233******130',
        recipient_name: 'Esi Owusu (call *******111)',
        destination: {
          address: '12 Pool Road, call *******112',
          landmark: 'Behind the church, *******113',
        },
      });
      expect(pooled?.card, role).not.toHaveProperty('recipient_phone');

      const read = await clients[role].get(`${API}/delivery-runs/${ready.run.id}`);
      expect(read.status, read.text).toBe(200);
      const stops = (read.json() as { stops: StaffStop[] }).stops;
      expect(stops, role).toHaveLength(3);
      for (const stop of stops) {
        expect(stop.card, role).toBeDefined();
        expect(stop.card, role).not.toHaveProperty('recipient_phone');
        expect(stop.card?.recipient_phone_hint, role).toMatch(/^\+233\*{6}\d{3}$/);
        // What was written on the parcel: the name and the place, and no number (the stop's `differences` says where the number differs).
        expect(Object.keys(stop.original ?? {}).toSorted(), role).toEqual([
          'destination',
          'recipient_name',
        ]);
        // The same facts as the rider is told, without the number.
        expect(stop.differences, role).toEqual(
          riderRun.find((own) => own.order_id === stop.order_id)?.differences,
        );
      }
      // The note on a stop is the rider's whole and the officer's with the number masked.
      expect(stops.find((stop) => stop.order_id === dueOrder)?.refined_location_note, role).toBe(
        'Gate code, call *******150',
      );
      const main = stops.find((stop) => stop.order_id === mainOrder);
      expect(main?.card, role).toMatchObject({
        recipient_phone_hint: '+233******101',
        recipient_name: 'Ama Mensah (call *******102)',
        destination: {
          address: 'Plot 7 Load Street, call *******103 at the gate',
          landmark: 'Opposite the shop, ask for *********104',
        },
      });
      expect(main?.original, role).toEqual({
        recipient_name: 'Ama Mensah (call *******102)',
        destination: {
          address: 'Plot 7 Load Street, call *******103 at the gate',
          landmark: 'Opposite the shop, ask for *********104',
        },
      });
      // Not one dialable number of the data, in either answer.
      for (const text of [pool.text, read.text]) {
        for (const phone of dialable) expect(text, role).not.toContain(phone.replace('+233', ''));
      }
    }
  });
});

describe('the capture', () => {
  it('writes the answers and the table when it is asked to, and writes nothing otherwise', () => {
    expect(Object.keys(table).toSorted()).toEqual(
      PROBES.map((probe) => probe.operation).toSorted(),
    );
    if (CAPTURE_TO === undefined || CAPTURE_TO.trim() === '') return;
    const directory = resolve(CAPTURE_TO);
    mkdirSync(directory, { recursive: true });
    expect(statSync(directory).isDirectory(), `${directory} is not a directory`).toBe(true);
    for (const [key, response] of answers) {
      if (response.status !== 200) continue;
      writeFileSync(
        resolve(directory, `${key}.json`),
        `${JSON.stringify(response.json(), null, 2)}\n`,
      );
    }
    writeFileSync(resolve(directory, 'inventory.json'), `${JSON.stringify(table, null, 2)}\n`);
  });
});
