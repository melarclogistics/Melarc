import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverErrorIn } from '../../src/platform/database/database-failures.js';
import type { SecurityContext } from '../../src/platform/database/transaction-context.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { liftProviderCeiling } from './support/provider-ceiling.js';
import { arrangedDeliveryRun, comingDay } from './support/delivery-runs.js';
import { handOver } from './support/handed-over.js';
import { manifestDays, type ManifestDays } from './support/manifest-days.js';
import { arrangedRider, type ArrangedRider } from './support/runs.js';
import { seedHubConfiguration } from './support/seeded.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';
import {
  startVendorRoutes,
  type ArrangedVendor,
  type VendorRoutes,
} from './support/vendor-routes.js';

/**
 * SLICE-002, task B1 (`listRecipientConfirmations`, `getRecipientConfirmation`, `recordConfirmationAttempt`; migrations 0194 and 0195): the recipient's
 * call before dispatch through the real application, on orders made as the hub makes them (a photo intake handed over, checked in, itemized and
 * closed, so that the close wrote each doorstep order's confirmation). A run is arranged by the administrator, because the acts that build and
 * assign one are Milestone C's (`createDeliveryRun`, `assignDeliveryRider`); the call under test is always the route.
 *
 * Criteria: `AC-SLICE-002-02` (every attempt a record), `-03` (only `confirmed` advances the order), `-21` (a reason exactly where the call failed),
 * the first half of `-23` (a reschedule is a reached recipient, held for Ops), the API half of `-25` (the rider's first call from a draft assigned to
 * it) and the first half of `-06` (the landmark reaches the stop the order is on); the Product Owner's choice of 7 December 2026, option B (an
 * address correction is kept, as a location-change request).
 */
let routes: VendorRoutes;
let days: ManifestDays;
let vendor: ArrangedVendor;
let ops: Actor;
let opsOfB: Actor;
let rider: ArrangedRider;
let otherRider: ArrangedRider;

beforeAll(async () => {
  routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  await liftProviderCeiling(routes.admin);
  days = await manifestDays(routes.admin);
  vendor = await routes.vendor();
  ops = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  opsOfB = await routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
  rider = await arrangedRider(routes.kit, routes.admin, HUB_A);
  otherRider = await arrangedRider(routes.kit, routes.admin, HUB_A);
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Orders as the hub makes them.

const staff = (key: string, hubs: readonly string[] = [HUB_A]): SecurityContext => ({
  principalType: 'STAFF',
  principalId: randomUUID(),
  sessionId: randomUUID(),
  surface: 'OPS_PORTAL',
  authorizationKey: key,
  hubScopeMode: 'SET',
  authorizedHubIds: [...hubs],
  correlationId: 'recipient-calls',
});

/** The rows a statement returns as the application's login under a context, or the refusal's SQLSTATE, DETAIL and HINT. */
async function asApplication(
  context: SecurityContext,
  text: string,
): Promise<Record<string, unknown>[] | { code: string; detail?: string; hint?: string }> {
  try {
    return await routes.built.service.transactionWithContext(
      context,
      async (tx) => (await tx.execute(sql.raw(text))).rows,
    );
  } catch (error) {
    const server = serverErrorIn(error);
    return {
      code: server?.code ?? 'other',
      ...(server?.detail === undefined ? {} : { detail: server.detail }),
      ...(server?.hint === undefined ? {} : { hint: server.hint }),
    };
  }
}
const rowsOf = (
  result: Record<string, unknown>[] | { code: string; detail?: string; hint?: string },
): Record<string, unknown>[] => {
  if (!Array.isArray(result)) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result;
};

type Intent = 'RECIPIENT_PAYS' | 'SENDER_PAYS_FULL';

/** `count` doorstep orders of one closed photo intake, each paid as `intents` says (recipient-paid by default): every one has its confirmation. */
async function doorstepOrders(count: number, intents: readonly Intent[] = []): Promise<string[]> {
  const done = await handOver(routes, vendor, days, {
    collected: [count],
    declared: [count],
    photos: true,
  });
  const intake = done.intakes[0]?.id ?? '';
  const stopId = done.run.stops[0]?.id ?? '';
  await routes.admin.query(
    `update collection_record set handshake_channel = 'PORTAL', handshake_confirmed_at = $2 where pickup_stop_id = $1`,
    [stopId, new Date(Date.now() - 3 * 60 * 60 * 1000)],
  );
  rowsOf(
    await asApplication(
      staff('hub.intake.count'),
      `select * from melarc.finish_check_in('${intake}', true, ${String(count)})`,
    ),
  );
  const parcels = await routes.rows<{ id: string }>(
    `select id from intake_parcel where pickup_intake_id = $1 order by ordinal`,
    [intake],
  );
  const itemizer = staff('hub.intake.itemize');
  const orders: string[] = [];
  for (const [index, parcel] of parcels.entries()) {
    const facts = {
      order_id: randomUUID(),
      code: `ORD-B${randomUUID().slice(0, 6).toUpperCase()}`,
      initial_commitment_id: randomUUID(),
      parcel_id: parcel.id,
      recipient: {
        name: 'Ama Mensah',
        phone: '+233200000001',
        location: { address: '12 Madina Estate', landmark: 'Near the market' },
      },
      origin_zone_snapshot: { scope: 'SERVICE_AREA', zone_code: 'ORIGIN' },
      destination_zone_snapshot: {
        scope: 'SERVICE_AREA',
        zone_code: 'MADINA',
        zone_name: 'Madina',
        service_area: 'ACCRA_TEMA',
      },
      destination_zone_resolution: 'SERVER_RESOLVED',
      declared_value_minor: null,
      is_serialized_goods: false,
      serial_imei: null,
      requested_delivery_date: null,
      derived_delivery_date: '2026-11-03',
      size_class: 'SMALL',
      carrier_cost_minor: null,
      carrier_waybill_evidence_id: null,
      is_high_value: false,
      high_value_evidence_ids: [],
      lane: 'DOORSTEP',
      commercial_mode: null,
      payer_override: { payer_intent: intents[index] ?? 'RECIPIENT_PAYS' },
      price_components_snapshot: {
        total_minor: 3500,
        currency: 'GHS',
        components: [
          {
            kind: 'SERVICE_AREA_BASE_FEE',
            amount_minor: 3500,
            hub_id: HUB_A,
            setting_key: 'service_area_base_fee',
            scope_ref: 'ACCRA_TEMA',
            effective_version: 1,
          },
        ],
      },
      commitment: {
        default_date: '2026-11-03',
        requested_date: null,
        committed_date: '2026-11-03',
        window_start: '10:00',
        window_end: '16:00',
      },
    };
    const [made] = rowsOf(
      await asApplication(
        itemizer,
        `select order_id from melarc.itemize_order('${intake}', '${JSON.stringify(facts).replaceAll("'", "''")}'::jsonb)`,
      ),
    );
    orders.push(String(made?.order_id));
  }
  rowsOf(
    await asApplication(
      staff('hub.intake.close'),
      `select previous_state from melarc.close_intake('${intake}', null, null)`,
    ),
  );
  return orders;
}

/** One order, from `doorstepOrders`. */
async function oneOrder(intent: Intent = 'RECIPIENT_PAYS'): Promise<string> {
  const [order] = await doorstepOrders(1, [intent]);
  if (order === undefined) throw new Error('no order was made');
  return order;
}

/** A draft of the orders, released for calls where it has a rider (task C1's gate; C4 releases it through the API), or a dispatched run. */
async function runWith(
  orders: readonly string[],
  facts: { readonly rider?: string | null; readonly state?: 'DRAFT' | 'DISPATCHED' } = {},
): Promise<{ readonly id: string; readonly stops: readonly string[] }> {
  const rider = facts.rider ?? null;
  return arrangedDeliveryRun(routes.admin, {
    orders,
    rider,
    date: comingDay(),
    released: rider !== null,
    ...(facts.state === undefined ? {} : { state: facts.state }),
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The routes.

const CONFIRMATION = (order: string): string => `${API}/orders/${order}/confirmation`;
const ATTEMPTS = (order: string): string => `${CONFIRMATION(order)}/attempts`;
const LIST = `${API}/recipient-confirmations`;

type Caller = Actor | ArrangedRider;
const isStaff = (caller: Caller): caller is Actor => 'identity' in caller;

/**
 * The version the order's facts are at, which a call names (SLICE-002, task B4), read as the administrator: a test of who may call must not depend on
 * what the caller reads. An order with no confirmation has none, and its call is refused before any version is looked at.
 */
const versionNow = async (order: string): Promise<string> =>
  (
    await routes.rows<{ id: string }>(
      `select id from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
      [order],
    )
  )[0]?.id ?? randomUUID();

async function call(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
  key: string = randomUUID(),
): Promise<TestResponse> {
  return caller.client.post(
    ATTEMPTS(order),
    { contact_version: await versionNow(order), ...body },
    {
      headers: { 'Idempotency-Key': key },
      ...(isStaff(caller) ? { origin: OPS } : {}),
    },
  );
}

interface AttemptBody {
  readonly attempted_at: string;
  readonly actor_id: string;
  readonly performed_by_actor_type: string;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly reason_label: string | null;
  readonly note?: string;
}
interface ConfirmationBody {
  readonly order_id: string;
  readonly state: string;
  readonly confirmation_attempts: readonly AttemptBody[];
  readonly refined_location_note: string | null;
  readonly escalated_at: string | null;
}
interface ItemBody {
  readonly order_id: string;
  readonly state: string;
  readonly last_outcome: string | null;
  readonly last_attempted_by: string | null;
  readonly last_reason_code: string | null;
  readonly last_reason_label: string | null;
  readonly delivery_run_id: string | null;
  readonly delivery_stop_id: string | null;
  readonly card: Record<string, unknown>;
}
interface PageBody {
  readonly items: readonly ItemBody[];
  readonly next_page_token: string | null;
}

interface ErrorBody {
  readonly code: string;
  readonly details?: {
    readonly rule?: string;
    readonly violations?: readonly { readonly rule: string }[];
  };
}
const confirmationOf = (response: TestResponse): ConfirmationBody =>
  JSON.parse(response.text) as ConfirmationBody;
const pageOf = (response: TestResponse): PageBody => JSON.parse(response.text) as PageBody;
const errorOf = (response: TestResponse): ErrorBody => JSON.parse(response.text) as ErrorBody;

async function recorded(
  caller: Caller,
  order: string,
  body: Record<string, unknown>,
): Promise<ConfirmationBody> {
  const response = await call(caller, order, body);
  if (response.status !== 201) {
    throw new Error(`the call was refused: ${String(response.status)} ${response.text}`);
  }
  return confirmationOf(response);
}

const NO_ANSWER = { outcome: 'unreachable', reason_code: 'NO_ANSWER' } as const;

const orderState = async (
  order: string,
): Promise<{ fulfilment_state: string; commercial_state: string }> => {
  const [row] = await routes.rows<{ fulfilment_state: string; commercial_state: string }>(
    `select fulfilment_state, commercial_state from "order" where id = $1`,
    [order],
  );
  if (row === undefined) throw new Error('no such order');
  return row;
};
const attemptsOf = (order: string) =>
  routes.rows<{
    id: string;
    performed_by_actor_type: string;
    contact_number_used: string | null;
    location_change_request_id: string | null;
  }>(
    `select id, performed_by_actor_type, contact_number_used, location_change_request_id from recipient_contact_attempt where order_id = $1 order by performed_at, id`,
    [order],
  );
const events = (code: string, order: string) =>
  routes.rows<{
    object_type: string;
    responsible_hub_id: string | null;
    previous_state: string | null;
    resulting_state: string | null;
    reason_code: string | null;
    reason_label: string | null;
    related_ids: Record<string, string> | null;
    detail: Record<string, unknown> | null;
  }>(
    `select object_type, responsible_hub_id, previous_state, resulting_state, reason_code, reason_label, related_ids, detail
       from audit_event where event_code = $1 and object_id = $2 order by recorded_at, id`,
    [code, order],
  );

// ---------------------------------------------------------------------------------------------------------------------------------------------------

describe('a call is a record, and only a confirmed one advances the order (AC-SLICE-002-02, -03)', () => {
  // Break caught: an attempt kept as a count, a history that loses the failed call, or a confirmation that does not clear a commercially cleared order.
  it('keeps every attempt with its moment, actor, outcome and reason, and clears a recipient-paid order for dispatch when confirmed', async () => {
    const order = await oneOrder();
    const first = await recorded(ops, order, NO_ANSWER);
    expect(first).toMatchObject({ order_id: order, state: 'ATTEMPTED_NO_ANSWER' });
    expect((await orderState(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');

    const second = await recorded(ops, order, {
      outcome: 'confirmed',
      refined_location_note: 'The blue gate',
    });
    expect(second.state).toBe('CONFIRMED');
    expect(second.refined_location_note).toBe('The blue gate');
    expect(await orderState(order)).toEqual({
      fulfilment_state: 'READY_FOR_DISPATCH',
      commercial_state: 'NO_VENDOR_CHARGE',
    });

    const read = confirmationOf(await ops.client.get(CONFIRMATION(order)));
    expect(read.confirmation_attempts).toHaveLength(2);
    expect(read.confirmation_attempts.map((attempt) => attempt.outcome)).toEqual([
      'unreachable',
      'confirmed',
    ]);
    expect(read.confirmation_attempts[0]).toMatchObject({
      actor_id: ops.identity.id,
      performed_by_actor_type: 'OPS',
      reason_code: 'NO_ANSWER',
      reason_label: 'No answer',
    });
    expect(read.confirmation_attempts[1]).toMatchObject({ reason_code: null, reason_label: null });
    for (const attempt of read.confirmation_attempts) {
      expect(Number.isNaN(Date.parse(attempt.attempted_at))).toBe(false);
    }
    // The number dialled is on the attempt: the order's number at the moment of the call.
    expect((await attemptsOf(order)).map((row) => row.contact_number_used)).toEqual([
      '+233200000001',
      '+233200000001',
    ]);

    // One event for each call and one for the confirmation, on the order, with no number in the ledger.
    const attempted = await events('dispatch.confirmation.attempted', order);
    expect(attempted.map((event) => [event.previous_state, event.resulting_state])).toEqual([
      ['AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER'],
      ['ATTEMPTED_NO_ANSWER', 'CONFIRMED'],
    ]);
    expect(attempted[0]).toMatchObject({
      object_type: 'Order',
      responsible_hub_id: HUB_A,
      reason_code: 'NO_ANSWER',
      reason_label: 'No answer',
      detail: {
        checkpoint: 'PRE_DISPATCH',
        performed_by_actor_type: 'OPS',
        outcome: 'unreachable',
      },
    });
    const confirmed = await events('dispatch.confirmation.confirmed', order);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.detail).toMatchObject({ cleared_for_dispatch: true });
    expect(JSON.stringify([attempted, confirmed])).not.toContain('233200000001');
  });

  // Break caught: a sender-paid order cleared for dispatch by a call while its commercial gate is shut.
  it('confirms a sender-paid order without clearing it while its commercial gate is shut', async () => {
    const order = await oneOrder('SENDER_PAYS_FULL');
    const confirmed = await recorded(ops, order, { outcome: 'confirmed' });
    expect(confirmed.state).toBe('CONFIRMED');
    expect(await orderState(order)).toEqual({
      fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
      commercial_state: 'PAYMENT_REQUIRED',
    });
    expect((await events('dispatch.confirmation.confirmed', order))[0]?.detail).toMatchObject({
      cleared_for_dispatch: false,
    });
  });
});

describe('each reason routes the parcel as the Product Owner decided (7 December 2026; state-machines.md section 11)', () => {
  // Break caught: a reason that clears or travels where it must hold, RECIPIENT_DECLINED read as a no-answer, or the door-only reason accepted before dispatch.
  it('holds every failed call, refuses the door-only reason, and keeps a reschedule as a reached recipient', async () => {
    const orders = await doorstepOrders(9);
    const [noAnswer, number, off, unreachable, voicemail, melarc, declined, door, reschedule] =
      orders as [string, string, string, string, string, string, string, string, string];
    const cases: readonly [string, Record<string, unknown>, string][] = [
      [noAnswer, NO_ANSWER, 'ATTEMPTED_NO_ANSWER'],
      [number, { outcome: 'unreachable', reason_code: 'NUMBER_INCORRECT' }, 'ATTEMPTED_NO_ANSWER'],
      [off, { outcome: 'unreachable', reason_code: 'PHONE_SWITCHED_OFF' }, 'ATTEMPTED_NO_ANSWER'],
      [
        unreachable,
        { outcome: 'unreachable', reason_code: 'NOT_REACHABLE' },
        'ATTEMPTED_NO_ANSWER',
      ],
      [
        voicemail,
        { outcome: 'unreachable', reason_code: 'WENT_TO_VOICEMAIL' },
        'ATTEMPTED_NO_ANSWER',
      ],
      [
        melarc,
        {
          outcome: 'unreachable',
          reason_code: 'CONTACT_NOT_POSSIBLE_MELARC',
          note: 'The phone had no credit',
        },
        'ATTEMPTED_NO_ANSWER',
      ],
      [
        declined,
        { outcome: 'unreachable', reason_code: 'RECIPIENT_DECLINED', note: 'Does not want it' },
        'REFUSED',
      ],
      [
        reschedule,
        { outcome: 'reschedule', note: 'Asks for Friday' },
        'DETAILS_CORRECTION_REQUIRED',
      ],
    ];
    for (const [order, body, state] of cases) {
      const made = await recorded(ops, order, body);
      expect([body, made.state]).toEqual([body, state]);
      expect((await orderState(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    }
    // A reschedule reached the person: no reason is carried (AC-SLICE-002-23).
    const rescheduled = confirmationOf(await ops.client.get(CONFIRMATION(reschedule)));
    expect(rescheduled.confirmation_attempts[0]).toMatchObject({
      outcome: 'reschedule',
      reason_code: null,
      note: 'Asks for Friday',
    });
    // RECIPIENT_NOT_AT_LOCATION asserts presence at the door: never a reason before dispatch (AC-SLICE-002-21).
    const refused = await call(ops, door, {
      outcome: 'unreachable',
      reason_code: 'RECIPIENT_NOT_AT_LOCATION',
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused).code).toBe('REASON_NOT_VALID_FOR_CHECKPOINT');
    expect(await attemptsOf(door)).toEqual([]);
  });
});

describe('a reason exactly where the call failed (AC-SLICE-002-21), and what is refused', () => {
  // Break caught: a failed call written with no reason, a note a reason requires left out, a reason carried by a reached recipient, or a refused call that wrote something.
  it('refuses each malformed call and writes nothing for it', async () => {
    const order = await oneOrder();
    const expectRefused = async (
      body: Record<string, unknown>,
      status: number,
      code: string,
      rule?: string,
    ): Promise<void> => {
      const response = await call(ops, order, body);
      const answer = errorOf(response);
      expect([JSON.stringify(body), response.status, answer.code]).toEqual([
        JSON.stringify(body),
        status,
        code,
      ]);
      if (rule !== undefined) {
        expect(answer.details?.rule ?? answer.details?.violations?.[0]?.rule).toBe(rule);
      }
    };
    await expectRefused({ outcome: 'unreachable' }, 422, 'REASON_REQUIRED', 'reason_required');
    await expectRefused(
      { outcome: 'unreachable', reason_code: 'RECIPIENT_DECLINED' },
      422,
      'REASON_REQUIRED',
      'note_required',
    );
    await expectRefused(
      { outcome: 'unreachable', reason_code: 'NOT_A_REASON' },
      422,
      'REASON_NOT_VALID_FOR_CHECKPOINT',
    );
    await expectRefused(
      { outcome: 'confirmed', reason_code: 'NO_ANSWER' },
      400,
      'VALIDATION_FAILED',
      'reason_not_carried',
    );
    await expectRefused(
      { outcome: 'address_correction' },
      400,
      'VALIDATION_FAILED',
      'corrected_address_required',
    );
    await expectRefused(
      { outcome: 'confirmed', corrected_address: { address: 'Elsewhere' } },
      400,
      'VALIDATION_FAILED',
      'corrected_address_not_carried',
    );
    const badKey = await ops.client.post(
      ATTEMPTS(order),
      { outcome: 'confirmed' },
      {
        headers: { 'Idempotency-Key': 'k'.repeat(129) },
        origin: OPS,
      },
    );
    expect(badKey.status).toBe(400);
    expect(await attemptsOf(order)).toEqual([]);
    expect(await events('dispatch.confirmation.attempted', order)).toEqual([]);
    // And a confirmed outcome carries no reason and is accepted.
    expect((await recorded(ops, order, { outcome: 'confirmed' })).state).toBe('CONFIRMED');
  });

  // Break caught: a call made again on a confirmed record, on one that awaits Ops, or after the run left; or a ceiling on retries.
  it('calls again as often as it helps, and never on a record that is confirmed, awaits Ops, or whose run has left', async () => {
    const [retried, held, gone] = (await doorstepOrders(3)) as [string, string, string];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await recorded(ops, retried, NO_ANSWER)).state).toBe('ATTEMPTED_NO_ANSWER');
    }
    expect((await recorded(ops, retried, { outcome: 'confirmed' })).state).toBe('CONFIRMED');
    const again = await call(ops, retried, NO_ANSWER);
    expect([again.status, errorOf(again).details?.rule]).toEqual([409, 'already_confirmed']);

    // A place asked for and not yet decided awaits Ops. (A reschedule that names no day and no place does not: its callback is an officer's to record, `undated-hold-follow-up.db.test.ts`.)
    await recorded(ops, held, {
      outcome: 'address_correction',
      corrected_address: { address: '4 Ridge Road' },
    });
    const waiting = await call(ops, held, { outcome: 'confirmed' });
    expect([waiting.status, errorOf(waiting).details?.rule]).toEqual([409, 'awaits_ops']);

    const departed = await arrangedRider(routes.kit, routes.admin, HUB_A);
    await runWith([gone], { rider: departed.id, state: 'DISPATCHED' });
    const late = await call(ops, gone, { outcome: 'confirmed' });
    expect([late.status, errorOf(late).details?.rule]).toEqual([409, 'checkpoint_closed']);
    expect(await attemptsOf(gone)).toEqual([]);
  });

  // Break caught: a retry that records a second call, or a key reused for another call that is answered as the first.
  it('records a retried call once and refuses a key reused for another call', async () => {
    const order = await oneOrder();
    const key = randomUUID();
    const first = await call(ops, order, NO_ANSWER, key);
    const replay = await call(ops, order, NO_ANSWER, key);
    expect([first.status, replay.status]).toEqual([201, 201]);
    expect(replay.text).toBe(first.text);
    expect(await attemptsOf(order)).toHaveLength(1);
    expect(await events('dispatch.confirmation.attempted', order)).toHaveLength(1);
    const conflict = await call(ops, order, { outcome: 'confirmed' }, key);
    expect([conflict.status, errorOf(conflict).code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  });
});

describe('an address correction is kept from the day it is recorded (the Product Owner, 7 December 2026, option B)', () => {
  // Break caught: the place the recipient gave dropped, written over the order's destination, or kept without what the order was going to.
  it('writes a location-change request beside the attempt, holds the order for Ops, and moves no destination', async () => {
    const order = await oneOrder();
    const made = await recorded(ops, order, {
      outcome: 'address_correction',
      corrected_address: { address: '4 Ridge Road', landmark: 'Opposite the school' },
      note: 'Will be at the office',
    });
    expect(made.state).toBe('DETAILS_CORRECTION_REQUIRED');
    const [attempt] = await attemptsOf(order);
    expect(attempt?.location_change_request_id).toEqual(expect.any(String));
    const requests = await routes.rows<{
      order_id: string;
      responsible_hub_id: string;
      original_location: Record<string, unknown>;
      requested_location: Record<string, unknown>;
      requested_by: string;
      recorded_by_actor_type: string;
      recorded_by: string;
      note: string | null;
    }>(
      `select order_id, responsible_hub_id, original_location, requested_location, requested_by, recorded_by_actor_type, recorded_by, note
         from location_change_request where id = $1`,
      [attempt?.location_change_request_id],
    );
    expect(requests).toEqual([
      {
        order_id: order,
        responsible_hub_id: HUB_A,
        original_location: { address: '12 Madina Estate', landmark: 'Near the market' },
        requested_location: { address: '4 Ridge Road', landmark: 'Opposite the school' },
        requested_by: 'RECIPIENT',
        recorded_by_actor_type: 'OPS',
        recorded_by: ops.identity.id,
        note: 'Will be at the office',
      },
    ]);
    const [held] = await routes.rows<{ location: Record<string, unknown> }>(
      `select recipient -> 'location' as location from "order" where id = $1`,
      [order],
    );
    expect(held?.location).toEqual({ address: '12 Madina Estate', landmark: 'Near the market' });
    expect((await orderState(order)).fulfilment_state).toBe('AWAITING_RECIPIENT_CONFIRMATION');
    expect((await events('dispatch.confirmation.attempted', order))[0]?.related_ids).toMatchObject({
      location_change_request_id: attempt?.location_change_request_id,
    });
  });
});

describe('the rider makes the first call from the calls of a draft assigned to it (AC-SLICE-002-25, the API half)', () => {
  // Break caught: a rider shown another rider's calls, a draft run's identity, a card with the fee, an Ops confirmation shown as a call to make, or a
  // rider taken off the run who keeps its calls.
  it('lists the calls of its draft with their cards, records one, and loses them when taken off the run', async () => {
    const [mine, confirmedByOps, notMine] = (await doorstepOrders(3, [
      'RECIPIENT_PAYS',
      'SENDER_PAYS_FULL',
    ])) as [string, string, string];
    const draft = await runWith([mine, confirmedByOps], { rider: rider.id });
    await runWith([notMine], { rider: otherRider.id });
    await recorded(ops, confirmedByOps, { outcome: 'confirmed' });

    const page = pageOf(await rider.client.get(LIST));
    expect(page.items.map((item) => item.order_id).toSorted()).toEqual(
      [mine, confirmedByOps].toSorted(),
    );
    const byOrder = new Map(page.items.map((item) => [item.order_id, item] as const));
    expect(byOrder.get(mine)).toMatchObject({
      state: 'AWAITING_ATTEMPT',
      last_attempted_by: null,
      delivery_run_id: null,
      delivery_stop_id: null,
    });
    expect(byOrder.get(confirmedByOps)).toMatchObject({
      state: 'CONFIRMED',
      last_attempted_by: 'OPS',
    });
    const card = byOrder.get(mine)?.card ?? {};
    expect(card).toMatchObject({
      order_id: mine,
      recipient_name: 'Ama Mensah',
      recipient_phone: '+233200000001',
      destination: { address: '12 Madina Estate', landmark: 'Near the market' },
      zone_name: 'Madina',
      committed_date: '2026-11-03',
      payer: 'RECIPIENT',
      amount_due_minor: 3500,
      payment_state: 'DUE_AT_DOOR',
      size_class: 'SMALL',
      handling_flags: [],
    });
    // Whose parcel it is, and its photo: the vendor's name and the parcel's door photo, both read live from the order.
    expect(typeof card.sender_name).toBe('string');
    expect(typeof card.parcel_photo_evidence_id).toBe('string');
    expect(byOrder.get(confirmedByOps)?.card).toMatchObject({
      payer: 'SENDER',
      amount_due_minor: 0,
      payment_state: 'NOTHING_DUE',
    });
    expect(JSON.stringify(page)).not.toMatch(
      /locked_price|price_components|declared_value|carrier_cost|sender_minor/,
    );

    // The rider records the call on its own draft, and reads the record; another rider's order is not its to call.
    const own = await recorded(rider, mine, {
      outcome: 'confirmed',
      refined_location_note: 'Second floor',
    });
    expect(own.confirmation_attempts[0]).toMatchObject({
      actor_id: rider.id,
      performed_by_actor_type: 'RIDER',
    });
    expect(confirmationOf(await rider.client.get(CONFIRMATION(mine))).state).toBe('CONFIRMED');
    expect((await call(rider, notMine, NO_ANSWER)).status).toBe(404);
    expect((await rider.client.get(CONFIRMATION(notMine))).status).toBe(404);
    expect(await attemptsOf(notMine)).toEqual([]);
    // The landmark reached the stop the order is on (AC-SLICE-002-06, first half).
    const [stop] = await routes.rows<{ refined_location_note: string | null }>(
      `select refined_location_note from delivery_stop where id = $1`,
      [draft.stops[0]],
    );
    expect(stop?.refined_location_note).toBe('Second floor');

    // Taken off the run before dispatch, the rider reads none of its calls and records none.
    await routes.admin.query(`update delivery_run set assigned_rider_id = $2 where id = $1`, [
      draft.id,
      otherRider.id,
    ]);
    expect(pageOf(await rider.client.get(LIST)).items).toEqual([]);
    expect((await rider.client.get(CONFIRMATION(confirmedByOps))).status).toBe(404);
    expect((await call(rider, confirmedByOps, NO_ANSWER)).status).toBe(404);
  });
});

describe('hubs and lists (data-scope-registry.md RecipientConfirmation)', () => {
  // Break caught: an officer of another hub told a record exists as if absent, or able to call it; a list that leaks another hub's calls.
  it('tells another hub’s officer that the record is outside its hubs, and lists only the hubs of the grant', async () => {
    const order = await oneOrder();
    const outside = await opsOfB.client.get(CONFIRMATION(order));
    expect([outside.status, errorOf(outside).code]).toEqual([403, 'HUB_SCOPE_VIOLATION']);
    expect((await call(opsOfB, order, NO_ANSWER)).status).toBe(404);
    expect(await attemptsOf(order)).toEqual([]);
    expect((await ops.client.get(CONFIRMATION(randomUUID()))).status).toBe(404);

    const hubB = pageOf(await opsOfB.client.get(`${LIST}?view=ALL`));
    expect(hubB.items.map((item) => item.order_id)).not.toContain(order);
    const filtered = pageOf(
      await ops.client.get(
        `${LIST}?view=ALL&state=AWAITING_ATTEMPT&state=ATTEMPTED_NO_ANSWER&escalated=false&page_size=100`,
      ),
    );
    expect(
      filtered.items.every((item) =>
        ['AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER'].includes(item.state),
      ),
    ).toBe(true);
    expect(filtered.items.map((item) => item.order_id)).toContain(order);
    // A hub outside the grant is an empty page, never a refusal.
    expect(pageOf(await ops.client.get(`${LIST}?hub_id=${HUB_B}`)).items).toEqual([]);
    // A state that is not one of the list's is a validation failure naming the parameter.
    expect((await ops.client.get(`${LIST}?state=MAX_ATTEMPTS_REACHED`)).status).toBe(400);
  });

  // Break caught: pages that repeat or skip a confirmation.
  it('pages by the moment of the record, without repeating or skipping', async () => {
    const orders = await doorstepOrders(3);
    const seen: string[] = [];
    let token: string | null = null;
    do {
      const query: string =
        token === null ? '?view=ALL&page_size=2' : `?view=ALL&page_size=2&page_token=${token}`;
      const page: PageBody = pageOf(await ops.client.get(`${LIST}${query}`));
      seen.push(...page.items.map((item) => item.order_id));
      token = page.next_page_token;
    } while (token !== null);
    expect(new Set(seen).size).toBe(seen.length);
    for (const order of orders) expect(seen).toContain(order);
  });
});

describe('the call card is read for the calls the caller reads, and for no other (migration 0194, melarc.delivery_cards)', () => {
  // Break caught: a card reader that answers for any order it is given, which would show a rider or another hub's officer a recipient's number and address.
  it('answers staff for the hubs of the grant and a rider for the calls of its own runs, and nobody else', async () => {
    const [onDraft, elsewhere] = (await doorstepOrders(2)) as [string, string];
    const reader = await arrangedRider(routes.kit, routes.admin, HUB_A);
    await runWith([onDraft], { rider: reader.id });
    const cardsAs = async (context: SecurityContext): Promise<string[]> =>
      rowsOf(
        await asApplication(
          context,
          `select order_id from melarc.delivery_cards(array['${onDraft}', '${elsewhere}']::uuid[]) order by order_id`,
        ),
      ).map((row) => String(row.order_id));
    const riderContext = (id: string): SecurityContext => ({
      principalType: 'RIDER',
      principalId: id,
      sessionId: randomUUID(),
      surface: 'RIDER_ANDROID',
      riderId: id,
      authorizationKey: 'dispatch.read',
      hubScopeMode: 'SET',
      authorizedHubIds: [],
      correlationId: 'recipient-calls',
    });
    expect(await cardsAs(staff('dispatch.read'))).toEqual([onDraft, elsewhere].toSorted());
    expect(await cardsAs(staff('dispatch.read', [HUB_B]))).toEqual([]);
    expect(await cardsAs(riderContext(reader.id))).toEqual([onDraft]);
    expect(await cardsAs(riderContext(otherRider.id))).toEqual([]);
    // A key of another domain reads no confirmation, so no card.
    expect(await cardsAs(staff('hub.read'))).toEqual([]);
  });
});

describe('the database holds the call for every writer (migration 0194)', () => {
  // Break caught: a confirmation moved, or an order cleared for dispatch, by a statement that did not record the call; the call made under another key.
  it('refuses a move without its call, a clearance without its confirmation, and a call under another key', async () => {
    const order = await oneOrder();
    const asOwner = async (key: string, text: string): Promise<string> => {
      await routes.admin.query('begin');
      try {
        await routes.admin.query('set local role melarc_owner');
        for (const [name, value] of [
          ['melarc.principal_type', 'STAFF'],
          ['melarc.principal_id', ops.identity.id],
          ['melarc.authorization_key', key],
          ['melarc.hub_scope_mode', 'SET'],
          ['melarc.authorized_hub_ids', HUB_A],
        ] as const) {
          await routes.admin.query('select set_config($1, $2, true)', [name, value]);
        }
        await routes.admin.query(text);
        return 'ran';
      } catch (error) {
        const server = serverErrorIn(error);
        return `${server?.code ?? 'other'}:${server?.message ?? String(error)}`;
      } finally {
        await routes.admin.query('rollback');
      }
    };
    expect(
      await asOwner(
        'dispatch.recipient_confirmation.work',
        `update recipient_confirmation set state = 'CONFIRMED' where order_id = '${order}'`,
      ),
    ).toMatch(/^23514:a recipient confirmation moves only with the call that moves it/);
    const version = await versionNow(order);
    expect(
      await asOwner(
        'dispatch.recipient_confirmation.work',
        `select * from melarc.record_recipient_call('${order}', 'confirmed', null, null, null, null, '${version}', null, null, null, null, null)`,
      ),
    ).toBe('ran');
    expect(
      await asOwner(
        'dispatch.read',
        `select * from melarc.record_recipient_call('${order}', 'confirmed', null, null, null, null, '${version}', null, null, null, null, null)`,
      ),
    ).toMatch(/^42501:/);
    // The order's fulfilment moves only for a confirmed call: as the administrator, with nothing confirmed, it is refused.
    await expect(
      routes.admin.query(
        `update "order" set fulfilment_state = 'READY_FOR_DISPATCH' where id = $1`,
        [order],
      ),
    ).rejects.toThrow(/once its recipient has confirmed/);
    // Since task D2 (migration 0213) an order is assigned by the receipt of the load it is in, and the guard says so.
    await expect(
      routes.admin.query(`update "order" set fulfilment_state = 'ASSIGNED' where id = $1`, [order]),
    ).rejects.toThrow(/assigned by the receipt of the load it is in/);
    // The application's login writes none of the call's tables itself.
    for (const table of ['recipient_contact_attempt', 'location_change_request'] as const) {
      const [grant] = await routes.rows<{ insert: boolean }>(
        `select has_table_privilege('melarc_api_runtime', $1, 'INSERT') as insert`,
        [table],
      );
      expect([table, grant?.insert]).toEqual([table, false]);
    }
  });
});
