import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskPhoneNumbers } from '../../src/platform/audit/phone-in-text.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { numberShapedPaths } from './support/number-shaped.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, Batch 12, finding E (the independent review of Batch 11): **an answer that was stored before the staff projection existed is told to staff in the staff form, whenever it was stored.** A command
 * under an `Idempotency-Key` stores its answer and a retry is given it back; an answer stored by an earlier build holds the recipient's number to dial in the cards and in what was written on the parcel of a run,
 * and the whole words of a request for another place. Whether a staff session can be given such an answer by a retry is the question, and the answer is yes unless the replay applies the projection too.
 *
 * Each case runs the real command once (the first answer), puts the **old form** where the stored answer is (the stored row of the key, with the guards put aside: the full card, the number on the label, the whole
 * words, as the earlier build wrote them), and sends the same request under the same key. The data is synthetic: every number is a number of zeros, and no name is a person's. What a replay must do:
 *
 * - answer the recorded outcome with the status it had (and the body the first answer had in the staff form);
 * - run nothing a second time (no new event, no new record, no change of the run or the request);
 * - apply the staff form at the moment of the replay: no number to dial, no number-shaped word, the hint where the number was;
 * - leave the stored row as it was, whatever its form.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/staff-answers-replay.db.test.ts`
 */
const RUNS = `${API}/delivery-runs`;
const CANCELLATION = 'FIXTURE_REPLAY_CANCEL';
const REMOVAL = 'FIXTURE_REPLAY_REMOVAL';

/** The synthetic parcels: each text carries a number of its own, so that a path found names the field it came from. */
interface Parcel extends DoorstepFacts {
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly landmark: string;
}
const PARCELS: readonly Parcel[] = [
  {
    name: 'Ama Mensah (call 024 400 0201)',
    phone: '+233244000211',
    address: 'Plot 7 Replay Street, call 024 400 0202 at the gate',
    landmark: 'Opposite the shop, ask for +233 24 400 0203',
  },
  {
    name: 'Kofi Boateng (0244000204)',
    phone: '+233244000212',
    address: '9 Replay Road, call 0244000205 first',
    landmark: 'By the red gate, 024-400-0206',
  },
  {
    name: 'Esi Owusu (call 024 400 0207)',
    phone: '+233244000213',
    address: '3 Replay Lane, call 0244000208',
    landmark: 'Near the clinic, 024-400-0209',
  },
  // The parcel of a run of its own (the answer already in the staff form).
  {
    name: 'Yaw Darko',
    phone: '+233244000214',
    address: '5 Replay Close, call 0244000210',
    landmark: 'Beside the depot, 024-400-0211',
  },
  // The two parcels of the run that is cancelled.
  {
    name: 'Abena Addo (call 024 400 0212)',
    phone: '+233244000215',
    address: '11 Replay Court, call 0244000213',
    landmark: 'Under the mango tree, 024-400-0214',
  },
  {
    name: 'Kwame Asare (0244000215)',
    phone: '+233244000216',
    address: '2 Replay Hill, call 0244000216 at the gate',
    landmark: 'Behind the kiosk, +233 24 400 0217',
  },
  // The parcel of the request for another place: not on a run.
  {
    name: 'Efua Quartey',
    phone: '+233244000217',
    address: '8 Replay Park',
    landmark: 'Next to the school',
  },
  // The four parcels of the runs the commands are made on, one after another.
  {
    name: 'Nana Agyei (call 024 400 0218)',
    phone: '+233244000218',
    address: '1 Command Road, call 0244000219',
    landmark: 'By the bridge, 024-400-0220',
  },
  {
    name: 'Adwoa Frimpong (0244000221)',
    phone: '+233244000222',
    address: '2 Command Road, call 0244000223 first',
    landmark: 'Under the sign, +233 24 400 0224',
  },
  {
    name: 'Kojo Antwi (call 024 400 0225)',
    phone: '+233244000226',
    address: '3 Command Road, call 0244000227',
    landmark: 'Past the tree, 024-400-0228',
  },
  {
    name: 'Akua Sarpong (0244000229)',
    phone: '+233244000230',
    address: '4 Command Road, call 0244000231 at the door',
    landmark: 'Left of the kiosk, +233 24 400 0232',
  },
];
/** The number the officer corrects the third parcel's number to: the label keeps the first, the card shows this one. */
const CORRECTED_PHONE = '+233244000299';

let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let officer: Actor;
let orders: readonly string[] = [];

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  await routes.admin.query(
    `insert into reason_code (code, domain, label, attribution, requires_note) values
       ($1, 'DELIVERY_RUN_CANCELLATION', 'Fixture cancellation', 'MELARC', false),
       ($2, 'DELIVERY_STOP_REMOVAL', 'Fixture removal', 'MELARC', false)`,
    [CANCELLATION, REMOVAL],
  );
  orders = await doorstepOrders(routes, vendor, days, PARCELS);
  // The officer corrects the third parcel's number, so that the label (what was written on the parcel) and the card differ in the number.
  const order = orders[2] ?? '';
  const etag = (await officer.client.get(`${API}/orders/${order}`)).header('etag') ?? '';
  const corrected = await officer.client.post(
    `${API}/orders/${order}/recipient-correction`,
    { note: 'The recipient gave the number again', recipient: { phone: CORRECTED_PHONE } },
    { origin: OPS, headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() } },
  );
  expect(corrected.status, corrected.text).toBe(200);
}, 300_000);

afterAll(async () => {
  await routes.stop();
});

interface Stop {
  readonly id: string;
  readonly order_id: string;
  readonly state: string;
  readonly card?: Record<string, unknown> & { readonly destination: Record<string, unknown> };
  readonly original?: Record<string, unknown> & { readonly destination: Record<string, unknown> };
  readonly differences?: readonly string[];
}
interface Run {
  readonly id: string;
  readonly stops: readonly Stop[];
}
/** The answer a run command stores (`PlannedRun`): the run and its `ETag`. */
interface Stored {
  readonly run: Run;
  readonly etag: string;
}

const factsOf = (order: string): { parcel: Parcel; cardPhone: string; labelPhone: string } => {
  const at = orders.indexOf(order);
  const parcel = PARCELS[at];
  if (parcel === undefined) throw new Error(`no parcel for the order ${order}`);
  return { parcel, labelPhone: parcel.phone, cardPhone: at === 2 ? CORRECTED_PHONE : parcel.phone };
};

/** A stop as the earlier build stored it: the card whole (the number to dial, the words as written) and what was written on the parcel beside it, with its number. */
function inTheOldForm(stop: Stop): Stop {
  if (stop.card === undefined || stop.original === undefined) return stop;
  const { parcel, cardPhone, labelPhone } = factsOf(stop.order_id);
  const { recipient_phone_hint: hint, ...card } = stop.card;
  // The stop is in the staff form before it is aged: the hint stands where the number goes back.
  expect(hint).toBeDefined();
  const place = { ...card.destination, address: parcel.address, landmark: parcel.landmark };
  return {
    ...stop,
    card: { ...card, recipient_name: parcel.name, recipient_phone: cardPhone, destination: place },
    original: {
      recipient_name: parcel.name,
      recipient_phone: labelPhone,
      destination: {
        ...stop.original.destination,
        address: parcel.address,
        landmark: parcel.landmark,
      },
    },
  };
}

interface StoredRow {
  readonly id: string;
  readonly status: number;
  readonly body: string;
  readonly completed_at: string;
}

/** The stored row of a command under a key, byte for byte. */
async function recordOf(operation: string, key: string): Promise<StoredRow> {
  const rows = await routes.rows<{
    id: string;
    response_status: number;
    body: string;
    completed_at: string;
  }>(
    `select id, response_status, encode(response_body, 'hex') as body, completed_at::text as completed_at
       from idempotency_record where operation_id = $1 and idempotency_key = $2`,
    [operation, key],
  );
  const row = rows[0];
  if (row === undefined) throw new Error(`no stored answer of ${operation}`);
  return {
    id: row.id,
    status: row.response_status,
    body: row.body,
    completed_at: row.completed_at,
  };
}

/** Puts a stored answer in another form, with the guards of the table put aside (a stored answer is never rewritten by an operation). */
async function storeAs(record: StoredRow, answer: unknown): Promise<StoredRow> {
  await routes.admin.query('begin');
  try {
    await routes.admin.query('set local session_replication_role = replica');
    await routes.admin.query(`update idempotency_record set response_body = $2 where id = $1`, [
      record.id,
      Buffer.from(JSON.stringify(answer), 'utf8'),
    ]);
    await routes.admin.query('commit');
  } catch (error) {
    await routes.admin.query('rollback');
    throw error;
  }
  return { ...record, body: Buffer.from(JSON.stringify(answer), 'utf8').toString('hex') };
}

const parsed = (hex: string): unknown => JSON.parse(Buffer.from(hex, 'hex').toString('utf8'));

/** What a command leaves behind, counted: a replay must change none of it. */
async function leftBehind(): Promise<Record<string, number>> {
  const [row] = await routes.rows<Record<string, number>>(
    `select (select count(*) from audit_event)::int as events,
            (select count(*) from idempotency_record)::int as records,
            (select count(*) from delivery_run)::int as runs,
            (select count(*) from delivery_stop)::int as stops,
            (select coalesce(sum(version), 0) from delivery_run)::int as run_versions,
            (select count(*) from location_change_request where decision is not null)::int as decided`,
  );
  if (row === undefined) throw new Error('the counts gave no row');
  return row;
}

const dialable = (): string[] => [
  ...PARCELS.map((parcel) => parcel.phone.replace('+233', '')),
  CORRECTED_PHONE.replace('+233', ''),
];

/** The staff form of a run, in an answer: the hint in place of the number, the original with no number, no number-shaped word. */
function expectStaffForm(response: TestResponse, label: string): void {
  const body = response.json() as Run;
  // A stop that is only history (taken off while its parcel is on another stop) has no card; every stop that has one has the staff form.
  const carded = body.stops.filter((stop) => stop.card !== undefined);
  expect(carded.length, label).toBeGreaterThan(0);
  for (const stop of body.stops) {
    if (stop.card !== undefined) {
      expect(stop.card, label).not.toHaveProperty('recipient_phone');
      expect(stop.card.recipient_phone_hint, label).toMatch(/^\+233\*{6}\d{3}$/);
    }
    if (stop.original !== undefined) {
      expect(Object.keys(stop.original).toSorted(), label).toEqual([
        'destination',
        'recipient_name',
      ]);
    }
  }
  expect([...numberShapedPaths(body)], label).toEqual([]);
  for (const digits of dialable()) expect(response.text, label).not.toContain(digits);
}

async function openedRun(parcels: readonly number[]): Promise<{
  readonly key: string;
  readonly request: { order_ids: string[]; service_date: string };
  readonly first: TestResponse;
}> {
  const key = randomUUID();
  const request = {
    order_ids: parcels.map((at) => orders[at] ?? ''),
    service_date: days.day,
  };
  const first = await officer.client.post(RUNS, request, {
    origin: OPS,
    headers: { 'Idempotency-Key': key },
  });
  expect(first.status, first.text).toBe(201);
  return { key, request, first };
}

describe('a replay of a command that answers a run', () => {
  // Break caught: an answer stored before the staff form existed given back to an officer as it was stored: the number to dial, the whole words of the card and of the label.
  it('tells an officer the staff form of an answer stored in the old form, and runs nothing again (createDeliveryRun)', async () => {
    const { key, request, first } = await openedRun([0, 1, 2]);
    expectStaffForm(first, 'the first answer');
    // The corrected number is a difference of the third parcel; the staff form still says so, with no number.
    const third = (first.json() as Run).stops.find((stop) => stop.order_id === orders[2]);
    expect(third?.differences).toEqual(['RECIPIENT_PHONE']);

    const recorded = await recordOf('createDeliveryRun', key);
    const stored = parsed(recorded.body) as Stored;
    const old = await storeAs(recorded, {
      ...stored,
      run: { ...stored.run, stops: stored.run.stops.map(inTheOldForm) },
    });
    // The arranged answer is the old form: the number to dial and the whole words are in it, so that the replay below is a proof.
    const arranged = Buffer.from(old.body, 'hex').toString('utf8');
    for (const parcel of PARCELS.slice(0, 3)) expect(arranged).toContain(parcel.phone);
    expect(arranged).toContain(CORRECTED_PHONE);
    expect(arranged).toContain(PARCELS[0]?.address);
    expect(arranged).not.toContain('recipient_phone_hint');
    const before = await leftBehind();

    const replay = await officer.client.post(RUNS, request, {
      origin: OPS,
      headers: { 'Idempotency-Key': key },
    });

    expect(replay.status, replay.text).toBe(first.status);
    expectStaffForm(replay, 'the replay');
    // The recorded outcome in the staff form: the run, the stops, the `ETag` and every other member are the first answer's.
    expect(replay.json()).toEqual(first.json());
    expect(await leftBehind()).toEqual(before);
    expect(await recordOf('createDeliveryRun', key)).toEqual(old);
  });

  // Break caught: a replay that applies the staff form to an answer that is already in it and changes it (a hint made of a hint), or one that is not given the same again.
  it('gives the same answer again when the stored one is already in the staff form (createDeliveryRun)', async () => {
    const { key, request, first } = await openedRun([3]);
    const recorded = await recordOf('createDeliveryRun', key);
    expectStaffForm(first, 'the first answer');
    const replay = await officer.client.post(RUNS, request, {
      origin: OPS,
      headers: { 'Idempotency-Key': key },
    });
    expect(replay.status, replay.text).toBe(first.status);
    expect(replay.json()).toEqual(first.json());
    expect(await recordOf('createDeliveryRun', key)).toEqual(recorded);
  });

  // Break caught: the other door a run command is answered through (the edits' one): a cancelled run replayed with the cards of the old form.
  it('tells the same of the answer of a change of a run stored in the old form, and cancels the run once (cancelDeliveryRun)', async () => {
    const { first: made } = await openedRun([4, 5]);
    const run = made.json() as Run;
    const etag = made.header('etag') ?? '';
    const key = randomUUID();
    const body = { reason_code: CANCELLATION };
    const send = (): Promise<TestResponse> =>
      officer.client.post(`${RUNS}/${run.id}/cancel`, body, {
        origin: OPS,
        headers: { 'If-Match': etag, 'Idempotency-Key': key },
      });
    const first = await send();
    expect(first.status, first.text).toBe(200);
    expectStaffForm(first, 'the first answer');
    expect((first.json() as Run & { state: string }).state).toBe('CANCELLED');

    const recorded = await recordOf('cancelDeliveryRun', key);
    const stored = parsed(recorded.body) as Stored;
    const old = await storeAs(recorded, {
      ...stored,
      run: { ...stored.run, stops: stored.run.stops.map(inTheOldForm) },
    });
    expect(Buffer.from(old.body, 'hex').toString('utf8')).toContain(PARCELS[4]?.phone);
    const before = await leftBehind();

    const replay = await send();

    // A second cancel of a cancelled run would be refused: the replay is the recorded 200.
    expect(replay.status, replay.text).toBe(first.status);
    expectStaffForm(replay, 'the replay');
    expect(replay.json()).toEqual(first.json());
    expect(await leftBehind()).toEqual(before);
    expect(await recordOf('cancelDeliveryRun', key)).toEqual(old);
  });
});

describe('a replay of the decision of a request for another place', () => {
  // Break caught: the decision stored before the staff form existed (the whole words of the request) given back to an officer as it was stored.
  it('tells an officer the words masked, as the first answer told them, and decides once', async () => {
    const order = orders[6] ?? '';
    const whole = {
      original: {
        address: 'Plot 7 Replay Street, call 024 400 0301 at the gate',
        landmark: 'Opposite the shop, ask for +233 24 400 0302',
      },
      requested: {
        address: 'Office Tower, call 024 400 0303 at reception',
        landmark: 'Fourth floor, 0244 000 304',
      },
      note: 'Call 024 400 0305 at the gate',
    };
    const request = randomUUID();
    await routes.admin.query(
      `insert into location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note)
       values ($1, $2, $3, $4::jsonb, $5::jsonb, 'RECIPIENT', 'OPS', $6, $7)`,
      [
        request,
        order,
        HUB_A,
        JSON.stringify(whole.original),
        JSON.stringify(whole.requested),
        randomUUID(),
        whole.note,
      ],
    );
    const listed = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    expect(listed.status, listed.text).toBe(200);
    const key = randomUUID();
    const send = (): Promise<TestResponse> =>
      officer.client.put(
        `${API}/orders/${order}/delivery-location-change`,
        { request_id: request, decision: 'DECLINE', note: 'Not on the route today' },
        {
          origin: OPS,
          headers: { 'If-Match': listed.header('etag') ?? '', 'Idempotency-Key': key },
        },
      );
    const first = await send();
    expect(first.status, first.text).toBe(200);
    const told = first.json() as {
      confirmation_state: string | null;
      request: Record<string, unknown>;
    };
    // The first answer is the staff form: the words masked.
    expect(told.request).toMatchObject({
      original: { address: maskPhoneNumbers(whole.original.address) },
      note: maskPhoneNumbers(whole.note),
      decision: 'DECLINED',
    });
    expect([...numberShapedPaths(told)]).toEqual([]);

    const recorded = await recordOf('decideDeliveryLocationChange', key);
    const stored = parsed(recorded.body) as { request: Record<string, unknown> };
    const old = await storeAs(recorded, {
      ...stored,
      request: { ...stored.request, ...whole },
    });
    const arranged = Buffer.from(old.body, 'hex').toString('utf8');
    expect(arranged).toContain('024 400 0301');
    expect(arranged).toContain('024 400 0305');
    const before = await leftBehind();

    const replay = await send();

    expect(replay.status, replay.text).toBe(first.status);
    expect(replay.json()).toEqual(first.json());
    expect([...numberShapedPaths(replay.json())]).toEqual([]);
    expect(replay.text).not.toContain('0301');
    expect(replay.text).not.toContain('0305');
    expect(await leftBehind()).toEqual(before);
    expect(await recordOf('decideDeliveryLocationChange', key)).toEqual(old);
    // The request is decided once, and the words that are stored are the whole words.
    const rows = await routes.rows<{ decision: string; note: string; address: string }>(
      `select decision, note, requested_location ->> 'address' as address from location_change_request where id = $1`,
      [request],
    );
    expect(rows).toEqual([
      { decision: 'DECLINED', note: whole.note, address: whole.requested.address },
    ]);
  });
});

describe('every staff command that answers a run', () => {
  // Break caught: the answer of one command built beside the read that tells staff the staff form (or a command added that answers a run some other way), so that the card is given to staff whole by that command alone.
  it('answers it in the staff form (create, set the order, add, transfer, remove, cancel, reopen)', async () => {
    const [a, b, c, d] = [7, 8, 9, 10] as const;
    const made = (await openedRun([a, b])).first;
    expectStaffForm(made, 'createDeliveryRun');
    let run = made.json() as Run;
    let etag = made.header('etag') ?? '';
    const send = async (
      method: 'post' | 'put',
      path: string,
      body: unknown,
      ifMatch: string,
      label: string,
    ): Promise<TestResponse> => {
      const response = await officer.client[method](`${RUNS}/${path}`, body, {
        origin: OPS,
        headers: { 'If-Match': ifMatch, 'Idempotency-Key': randomUUID() },
      });
      expect(response.status, `${label}: ${response.text}`).toBe(200);
      expectStaffForm(response, label);
      return response;
    };
    const stopOf = (order: number): Stop => {
      const found = run.stops.find(
        (stop) => stop.order_id === orders[order] && stop.state === 'PENDING',
      );
      if (found === undefined) throw new Error(`no pending stop for the parcel ${String(order)}`);
      return found;
    };

    const reordered = await send(
      'put',
      `${run.id}/stops`,
      { ordered_stop_ids: run.stops.map((stop) => stop.id).reverse() },
      etag,
      'setDeliveryStopOrder',
    );
    etag = reordered.header('etag') ?? '';
    const added = await send(
      'post',
      `${run.id}/add-stops`,
      { order_ids: [orders[c]] },
      etag,
      'addDeliveryStops',
    );
    run = added.json() as Run;
    etag = added.header('etag') ?? '';

    const target = await openedRun([d]);
    const targetRun = target.first.json() as Run;
    const transferred = await send(
      'post',
      `${run.id}/transfer-stops`,
      {
        stop_ids: [stopOf(c).id],
        target_run_id: targetRun.id,
        target_etag: target.first.header('etag') ?? '',
      },
      etag,
      'transferDeliveryStops',
    );
    run = transferred.json() as Run;
    etag = transferred.header('etag') ?? '';
    await send(
      'post',
      `${run.id}/remove-stop`,
      { stop_ids: [stopOf(b).id], reason_code: REMOVAL },
      etag,
      'removeDeliveryStop',
    );

    const targetEtag = (await officer.client.get(`${RUNS}/${targetRun.id}`)).header('etag') ?? '';
    const cancelled = await send(
      'post',
      `${targetRun.id}/cancel`,
      { reason_code: CANCELLATION },
      targetEtag,
      'cancelDeliveryRun',
    );
    await send(
      'post',
      `${targetRun.id}/reopen`,
      { note: 'The rider is back' },
      cancelled.header('etag') ?? '',
      'reopenDeliveryRun',
    );
  });
});
