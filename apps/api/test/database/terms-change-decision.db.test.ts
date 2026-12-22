import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { addDays, setRescheduleWindow, windowProbes } from './support/commitment-fixtures.js';
import {
  KASOA_PLACE,
  startConsentWorld,
  type ConsentWorld,
  type consentKit,
} from './support/consent-routes.js';
import { asApplication, rowsOf, staffContext } from './support/doorstep-orders.js';
import { API, HUB_A, HUB_B, OPS } from './support/staff-routes.js';

/**
 * SLICE-002, Batch 14's repairs, part C: **the checker is given one decision: its evidence, its reason and its next step.** What the detail read of a change that waits for a decision tells of the recipient's agreement is asked
 * of the same check the approval makes (`melarc.change_consent_blocker`, over `melarc.consenting_agreement`), and the evidence it shows is the row that check found, never another row of the order. Where no agreement stands it
 * says why, in the order of what is most true now. A fact it tells that moves between the read and the decision makes the decision stale (the `ETag` covers them), so the officer reviews again.
 *
 * Each case is the real call, the real decision and the real read over a real PostgreSQL, with sessions of its own for each case. **A row that no route makes is built by hand and said to be:** the routes refuse a second call on
 * a parcel already held for Ops, so a later row of another speaker, a refusal of the price on such a parcel and an older grant are CONSTRUCTED.
 */
let world: ConsentWorld;
let kit: ReturnType<typeof consentKit>;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

beforeEach(async () => {
  kit = await world.freshKit();
});

afterAll(async () => {
  await world.stop();
});

const oneRun = () => world.releasedRun([world.parcel()]);

interface Facts {
  readonly original_promise: string | null;
  readonly last_new_day: string | null;
  readonly last_new_day_unknown?: string;
  readonly draft: { code: string; service_date: string; state: string } | null;
  readonly recipient_agreement: {
    state: string;
    agreed_by?: string;
    amount_due?: { amount_minor: number; currency: string };
    service_date?: string;
  };
}
/** The detail read of a change as the senior officer has it: the body, and the `ETag` a decision is made on. */
async function readChange(id: string) {
  const shown = await kit.senior.client.get(`${API}/order-terms-changes/${id}`);
  expect(shown.status, shown.text).toBe(200);
  return {
    etag: shown.header('etag') ?? '',
    body: shown.json() as { state: string; decision_facts?: Facts },
  };
}
const agreementOf = async (id: string) =>
  (await readChange(id)).body.decision_facts?.recipient_agreement;

let receiverNumber = 7100;
/** A receiver the recipient named for this parcel (the recipient's own word, kept with the parcel). */
async function namesReceiver(order: string): Promise<string> {
  receiverNumber += 1;
  const named = await kit.officer.client.post(
    `${API}/orders/${order}/contacts`,
    {
      purpose: 'DESIGNATED_RECEIVER',
      phone: `024666${String(receiverNumber)}`,
      name: 'Kofi Owusu',
      source: 'RECIPIENT',
    },
    { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
  );
  expect(named.status, named.text).toBe(201);
  const [row] = await kit.rows<{ id: string }>(
    `select id from order_contact where order_id = $1 and purpose = 'DESIGNATED_RECEIVER' and state = 'ACTIVE'`,
    [order],
  );
  return row?.id ?? '';
}
/** CONSTRUCTED rows are written with the triggers of their tables out of the way, in a transaction of their own that is rolled back if it fails (a failed one must not poison the connection of the cases that follow). */
async function constructed(run: () => Promise<unknown>): Promise<void> {
  await world.routes.admin.query('begin');
  try {
    await world.routes.admin.query('set local session_replication_role = replica');
    await run();
    await world.routes.admin.query('commit');
  } catch (error) {
    await world.routes.admin.query('rollback');
    throw error;
  }
}
/** CONSTRUCTED: a second call of the order, copied from its first (without its request) with what the case says, because no route records a call on a parcel already held for Ops. */
async function constructAttempt(order: string, over: Record<string, unknown>): Promise<string> {
  const id = randomUUID();
  await constructed(() =>
    world.routes.admin.query(
      `insert into recipient_contact_attempt
         select (jsonb_populate_record(null::recipient_contact_attempt, to_jsonb(a) || $2::jsonb)).*
           from (select * from recipient_contact_attempt where order_id = $1 order by performed_at limit 1) a`,
      [
        order,
        JSON.stringify({
          id,
          performed_at: new Date(Date.now() + 60_000).toISOString(),
          location_change_request_id: null,
          ...over,
        }),
      ],
    ),
  );
  return id;
}
/** CONSTRUCTED: an agreement of the order copied from its first, for another attempt, with what the case says. */
async function constructAgreement(
  order: string,
  attempt: string,
  over: Record<string, unknown>,
): Promise<void> {
  await constructed(() =>
    world.routes.admin.query(
      `insert into recipient_agreement
         select (jsonb_populate_record(null::recipient_agreement, to_jsonb(g) || $2::jsonb)).*
           from (select * from recipient_agreement where order_id = $1 order by recorded_at limit 1) g`,
      [
        order,
        JSON.stringify({
          id: randomUUID(),
          attempt_id: attempt,
          recorded_at: new Date(Date.now() + 61_000).toISOString(),
          ...over,
        }),
      ],
    ),
  );
}

describe('the evidence the checker is shown is the agreement that stands', () => {
  // Break caught (Batch 14's repairs, C; a CONSTRUCTED later row): the facts took the speaker, the amount and the day of the latest agreement of the order not yet used, a row the approval does not use: the checker was told
  // the receiver's word beside "given". The evidence is read from the row the approval finds.
  it('reads the speaker, the amount and the day from the agreement that stands, never from a later row of another speaker', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    const receiver = await namesReceiver(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const day = (await kit.standing(order))?.day;
    const later = await constructAttempt(order, {
      note: 'constructed later call',
      outcome: 'SUCCESSFUL',
      pre_dispatch_outcome: 'confirmed',
      reason_snapshot: null,
    });
    await constructAgreement(order, later, {
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: receiver,
      recipient_amount_minor: null,
    });
    const change = await kit.asks(order, { address: KASOA_PLACE });
    expect(await agreementOf(change.id)).toEqual({
      state: 'GIVEN',
      agreed_by: 'RECIPIENT',
      amount_due: { amount_minor: due, currency: 'GHS' },
      service_date: day,
    });
    const approved = await kit.decides(change, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
  });
});

describe('the reason, when no agreement stands', () => {
  // Break caught (Batch 14's repairs, C): a place once declined overrode a later agreement that stands: the checker was told DECLINED beside an approval the database would accept.
  it('does not let a decline of the place override a later, fresh agreement at the same place', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    await kit.answerRequest(order, 'DECLINE');
    // Ops declined the place the recipient asked for, and nothing waits now.
    expect(await agreementOf(change.id)).toEqual({ state: 'DECLINED' });
    // The recipient is called again at the same place and agrees to this amount.
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const day = (await kit.standing(order))?.day;
    expect(await agreementOf(change.id)).toEqual({
      state: 'GIVEN',
      agreed_by: 'RECIPIENT',
      amount_due: { amount_minor: due, currency: 'GHS' },
      service_date: day,
    });
    const approved = await kit.decides(change, 'APPROVE');
    expect(approved.status, approved.text).toBe(200);
  });

  // A receiver the recipient named proposed the place: the checker is told who spoke and for which day, and never an amount nobody was recorded as quoting.
  it('tells a receiver’s proposal as the receiver’s, with no amount that was not recorded', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const receiver = await namesReceiver(order);
    const called = await kit.call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: KASOA_PLACE },
      agreement: {
        agreed_by: 'DESIGNATED_RECEIVER',
        receiver_contact_id: receiver,
        route_workable: true,
      },
    });
    expect(called.status, called.text).toBe(201);
    const day = (await kit.standing(order))?.day;
    const change = await kit.asks(order, { address: KASOA_PLACE });
    expect(await agreementOf(change.id)).toEqual({
      state: 'SPOKEN_BY_RECEIVER',
      agreed_by: 'DESIGNATED_RECEIVER',
      service_date: day,
    });
    kit.refusedForWantOfAgreement(await kit.decides(change, 'APPROVE'));
  });

  // No evidence at all for this change: a call asked for the place and recorded no agreement.
  it('tells no evidence as missing', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const called = await kit.call(ready.rider, order, {
      outcome: 'address_correction',
      corrected_address: { address: KASOA_PLACE },
    });
    expect(called.status, called.text).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    expect(await agreementOf(change.id)).toEqual({ state: 'MISSING' });
  });

  // CONSTRUCTED (the routes refuse a refusal call on a parcel held for Ops): the recipient disputed the price after asking for the place. The reason is the recipient's, not "no evidence".
  it('tells a price the recipient refused as refused, and not as missing', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    expect(await agreementOf(change.id)).toEqual({ state: 'MISSING' });
    await constructAttempt(order, {
      outcome: 'UNSUCCESSFUL',
      pre_dispatch_outcome: 'unreachable',
      reason_snapshot: {
        reason_code: 'FEE_DISPUTED',
        label: 'Fee disputed',
        attribution: 'RECIPIENT',
      },
      location_change_request_id: null,
    });
    expect(await agreementOf(change.id)).toEqual({ state: 'PRICE_REFUSED' });
  });
});

describe('the last day a new day can be agreed', () => {
  const judged = async (order: string, day: string): Promise<string | null> =>
    (
      await kit.rows<{ verdict: string | null }>(
        `select melarc.reschedule_judgement($1, $2::date) as verdict`,
        [order, day],
      )
    )[0]?.verdict ?? null;

  // CONSTRUCTED: a grant made before its limit was kept (no limit, no word on the relief), which the judgement of a new day derives from the window in force when it was approved. The facts derive the same last day, and
  // the judgement flips at it. Told as the hub having set no window, the checker would have been given a day the judgement does not hold to.
  it('derives the limit of a grant older than its limit as the judgement does, so that the day it tells is the day the judgement flips', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const [first] = await kit.rows<{ day: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as day from delivery_commitment where order_id = $1 and sequence = 1`,
      [order],
    );
    const original = first?.day ?? '';
    await constructed(() =>
      world.routes.admin.query(
        `insert into recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval, date_relief, delivery_date_limit)
       select o.id, o.responsible_hub_id, 'constructed older grant', 'AGREED', $2, now(), $3::date, $3::date + 7, false, null, null from "order" o where o.id = $1`,
        [order, randomUUID(), original],
      ),
    );
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    const told = (await readChange(change.id)).body.decision_facts;
    // The window of the world is 14 days; the grant added the 7 days it was granted for.
    expect(told?.last_new_day).toBe(addDays(original, 21));
    expect(told?.last_new_day_unknown).toBeUndefined();
    const { within, beyond } = windowProbes(told?.last_new_day ?? '');
    expect(await judged(order, within), 'at the last day').toBeNull();
    expect(await judged(order, beyond), 'after it').toBe('beyond_window');
  });

  // The reason a last day cannot be told is told as it is: the hub's window is not a number is not the hub having set none.
  it('says why no last day can be told: the hub set no window, or one that is not a usable number', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    await world.routes.admin.query(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       values ($1, $2, 'delivery_reschedule_window_days', '', (select coalesce(max(version), 0) + 1 from hub_setting where hub_id = $2 and setting_key = 'delivery_reschedule_window_days' and scope_ref = ''), '"soon"'::jsonb, 'days', now(), $3)`,
      [randomUUID(), HUB_A, randomUUID()],
    );
    try {
      const told = (await readChange(change.id)).body.decision_facts;
      expect(told?.last_new_day).toBeNull();
      expect(told?.last_new_day_unknown).toBe('WINDOW_INVALID');
    } finally {
      await setRescheduleWindow(world.routes, 14);
    }
  });
});

describe('a fact that moved between the read and the decision makes the decision stale', () => {
  // The decision is made on the ETag of the read, which covers the facts the checker saw. Each case moves one of them after the read: the evidence, the last day, the draft and a hold.
  async function readThen(
    move: (order: string, ready: Awaited<ReturnType<typeof oneRun>>) => Promise<void>,
  ) {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const change = await kit.asks(order, { address: KASOA_PLACE });
    const read = await readChange(change.id);
    expect(read.body.decision_facts?.recipient_agreement.state).toBe('GIVEN');
    await move(order, ready);
    return { change, read, order };
  }

  it('is stale when the request that carried the evidence was declined after the read', async () => {
    const { change, read, order } = await readThen((order) => kit.answerRequest(order, 'DECLINE'));
    const stale = await kit.decides(change, 'APPROVE', { etag: read.etag });
    kit.refusedFor(stale, 'stale');
    expect((await kit.changeOf(change.id))?.state).toBe('REQUESTED');
    // Read again, the facts are what they now are, and the decision is judged by its own rules.
    kit.refusedForWantOfAgreement(await kit.decides(change, 'APPROVE'));
    expect(await kit.requestsOf(order)).toEqual([{ decision: 'DECLINED' }]);
  });

  it('is stale when the day-window limit moved after the read', async () => {
    const { change, read } = await readThen(() => setRescheduleWindow(world.routes, 20));
    try {
      kit.refusedFor(await kit.decides(change, 'APPROVE', { etag: read.etag }), 'stale');
    } finally {
      await setRescheduleWindow(world.routes, 14);
    }
  });

  it('is stale when the draft that holds the parcel moved after the read', async () => {
    const { change, read } = await readThen(async (order) => {
      // CONSTRUCTED: the stop is released from its draft, as an officer taking the parcel off does.
      await constructed(() =>
        world.routes.admin.query(
          `update delivery_stop set released_at = now() where order_id = $1 and released_at is null`,
          [order],
        ),
      );
    });
    kit.refusedFor(await kit.decides(change, 'APPROVE', { etag: read.etag }), 'stale');
  });

  it('is stale when the parcel became held after the read', async () => {
    const { change, read } = await readThen(async (order) => {
      // CONSTRUCTED: the recipient disputed the fee (the routes refuse a call on a parcel held for Ops).
      await constructAttempt(order, {
        outcome: 'UNSUCCESSFUL',
        pre_dispatch_outcome: 'unreachable',
        reason_snapshot: {
          reason_code: 'FEE_DISPUTED',
          label: 'Fee disputed',
          attribution: 'RECIPIENT',
        },
        location_change_request_id: null,
      });
    });
    kit.refusedFor(await kit.decides(change, 'APPROVE', { etag: read.etag }), 'stale');
  });

  it('is not stale when nothing the checker saw moved: the same read decides', async () => {
    const { change, read } = await readThen(() => Promise.resolve());
    const approved = await kit.decides(change, 'APPROVE', { etag: read.etag });
    expect(approved.status, approved.text).toBe(200);
  });
});

describe('the facts are the change’s own, for the officer’s hubs and the keys of its kind', () => {
  async function aChange() {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    return kit.asks(order, { address: KASOA_PLACE });
  }
  const factsAs = async (key: string, hubs: readonly string[], change: string) =>
    rowsOf(
      await asApplication(
        world.routes,
        staffContext(key, randomUUID(), hubs),
        `select out_agreement from melarc.terms_change_decision_facts('${change}'::uuid)`,
      ),
    );

  // The helper holds the scope itself (the audit found no check of the hub in it): a key that reaches the change's hub is told its facts, and one that reaches another hub only is told nothing.
  it('tells the facts to a key that reaches the change’s hub and nothing to one that reaches another hub', async () => {
    const change = await aChange();
    expect(await factsAs('pricing.correction.create', [HUB_A], change.id)).toHaveLength(1);
    expect(await factsAs('pricing.correction.create', [HUB_B], change.id)).toEqual([]);
    expect(await factsAs('pricing.reprice.approve', [HUB_B, HUB_A], change.id)).toHaveLength(1);
  });

  // A repricing is told to the keys of repricing and to the detail read, and not to the key of a route that keeps the price.
  it('tells a repricing to the keys of repricing, and not to the maker or the checker of a route that keeps the price', async () => {
    const change = await aChange();
    expect(await factsAs('pricing.reprice.request', [HUB_A], change.id)).toHaveLength(1);
    expect(await factsAs('pricing.reprice.approve', [HUB_A], change.id)).toHaveLength(1);
    expect(await factsAs('hub.intake.itemize', [HUB_A], change.id)).toEqual([]);
    expect(await factsAs('pricing.correction.approve', [HUB_A], change.id)).toEqual([]);
  });

  // The route: an officer of another hub, and a reader who holds no reprice key, are told nothing of the change.
  it('refuses the detail read to an officer of another hub', async () => {
    const change = await aChange();
    const foreign = await world.routes.actor(BUNDLE_IDS.seniorOps, HUB_B);
    const shown = await foreign.client.get(`${API}/order-terms-changes/${change.id}`);
    expect([403, 404]).toContain(shown.status);
    expect(shown.text).not.toContain('decision_facts');
  });
});
