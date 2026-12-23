import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import {
  HARBOUR_PLACE,
  KASOA_PLACE,
  startConsentWorld,
  type ConsentWorld,
  type consentKit,
} from './support/consent-routes.js';
import { API, HUB_A, HUB_B, OPS } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';

/**
 * SLICE-002, the owner's decisions 1 and 7 of 22 December 2026 (contract 5.208.0, migration `0264`): **an officer who received the recipient's agreement to a dearer change records it**
 * (`recordOrderTermsAgreement`, `pricing.reprice.request`), and the approval of the change takes it as the agreement of the recipient for exactly that change. What the record is, what it is not and who may make it,
 * each on the real route over a real PostgreSQL with sessions of this file alone (`consent-declined-request.db.test.ts` holds the approvals: recipient-only, Vendor-only, both, the GH₵35 parcel upgraded to GH₵80,
 * a replay, a refusal and a declined request):
 *
 * - **Financial consent only**: no call, no attempt, no agreement of a call and no confirmation of the delivery; the channel is told as it was; who recorded it and when are the session's and the database's.
 * - **For one change and its exact terms**: another amount, a route that keeps the price, a decided change and a second record for the same facts are refused; a version of the recipient's facts that moved makes
 *   the record stand for nothing, and another is then made; another change does not inherit it.
 * - **Separation of duties**: the officer who decides a change is not the one who recorded the agreement it rests on, unless a Platform Admin; the maker may record what they were told.
 * - **Held for every writer and kept for staff**: an officer of another hub, or a caller without the key, records nothing; the event of the record carries no number, name or address.
 */
let world: ConsentWorld;
let kit: ReturnType<typeof consentKit>;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

// Sessions of their own for each case: the limiter counts a session's requests (120 a minute), and these cases make many.
beforeEach(async () => {
  kit = await world.freshKit();
});

afterAll(async () => {
  await world.stop();
});

const oneRun = () => world.releasedRun([world.parcel()]);
const RECORD = (change: string): string =>
  `${API}/order-terms-changes/${change}/recipient-agreement`;

/** A change that raises the recipient's share: the corridor is dearer than the home zone, and nothing is agreed. */
async function dearerChange() {
  const ready = await oneRun();
  const [order] = ready.orders as [string];
  const requested = await kit.asks(order, { address: KASOA_PLACE });
  const proposed = await kit.changeOf(requested.id);
  expect(Number(proposed?.recipient_to)).toBeGreaterThan(Number(proposed?.recipient_from));
  return { ready, order, requested, share: Number(proposed?.recipient_to) };
}
const bodyOf = (channel: string, amount: number) => ({
  channel,
  recipient_amount: { amount_minor: amount, currency: 'GHS' },
});

describe('what the record is', () => {
  // Break caught: the record made a call (an attempt, an agreement of a call, a claim, a state of the delivery's confirmation) or the officer's channel changed on the way: the record is the officer's own, told as it was.
  // AC-SLICE-002-46: clause: Ops records the amount and the agreement through the order-terms change, never as a call, and never as the delivery's confirmation.
  it('records the agreement as the officer received it, by the officer the session names and at the database’s time, and makes no call', async () => {
    const { order, requested, share } = await dearerChange();
    const before = Date.now();
    const recorded = await kit.agrees(requested, { channel: 'WHATSAPP' });
    expect(recorded.status, recorded.text).toBe(201);
    const [one] = await kit.evidenceOf(order);
    expect(one).toMatchObject({
      agreed_by: 'RECIPIENT',
      channel: 'WHATSAPP',
      recipient_amount_minor: String(share),
      recorded_by: kit.officer.identity.id,
      change_id: requested.id,
    });
    // The time is the database's, and the version is the one in force.
    const [row] = await kit.rows<{ at: Date; terms_digest: string; version: string }>(
      `select recorded_at as at, terms_digest, base_version_id::text as version from order_terms_agreement where change_id = $1`,
      [requested.id],
    );
    expect(row?.at.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(row?.terms_digest).toBe(requested.reviewed_terms);
    expect(row?.version).toBe((await kit.record(order)).contact_version);
    // A financial consent is no call and no confirmation: nothing of the delivery moved.
    expect(await kit.attemptsOf(order)).toBe(0);
    expect(await kit.agreementsOf(order)).toEqual([]);
    expect((await kit.record(order)).state).toBe('AWAITING_ATTEMPT');
    // The answer is the change as it now stands, with the facts and their `ETag`, and tells who recorded it and how.
    const answered = recorded.json() as {
      id: string;
      state: string;
      decision_facts: { recipient_agreement: { recorded: { recorded_by_name: string | null } } };
    };
    expect(answered).toMatchObject({ id: requested.id, state: 'REQUESTED' });
    expect(answered.decision_facts.recipient_agreement.recorded.recorded_by_name).toBe(
      kit.officer.identity.fullName,
    );
    expect(recorded.header('etag')).toBeTruthy();
  });

  // Break caught: a record written with no event (a financial act with no trace), or an event that carries a number, a name or an address.
  it('writes one event for it, with the channel and the amounts and nothing of the recipient', async () => {
    const { order, requested, share } = await dearerChange();
    expect((await kit.agrees(requested, { channel: 'PHONE_CALL' })).status).toBe(201);
    const events = await kit.rows<{
      actor_id: string;
      enhanced: boolean;
      detail: Record<string, unknown>;
      before_after: Record<string, unknown>;
      related_ids: Record<string, unknown>;
    }>(
      `select actor_id::text, enhanced, detail, before_after, related_ids from audit_event where event_code = 'pricing.reprice.agreement_recorded' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event?.actor_id).toBe(kit.officer.identity.id);
    expect(event?.enhanced).toBe(true);
    expect(event?.detail).toEqual({ payer: 'RECIPIENT', channel: 'PHONE_CALL' });
    expect(event?.before_after).toMatchObject({
      agreement_recorded: { before: false, after: true },
      recipient_minor: { after: share },
    });
    expect(event?.related_ids).toEqual({ order_terms_change_id: requested.id });
    expect(JSON.stringify(event)).not.toMatch(/\+233|\b0\d{9}\b|Kasoa/);
  });

  // Break caught: the officer's own name, a time or an officer sent in the request and believed (the record is of whoever the body said, at the time it said), or a member the contract does not name.
  it.each([
    ['an officer named in the request', { recorded_by: randomUUID() }],
    ['a time named in the request', { recorded_at: '2020-01-01T00:00:00Z' }],
    ['the payer named in the request', { agreed_by: 'DESIGNATED_RECEIVER' }],
    ['a screenshot', { attachment: 'screenshot.png' }],
  ])('refuses a request that names %s and records nothing', async (_name, extra) => {
    const { order, requested } = await dearerChange();
    const refused = await kit.agrees(requested, { extra });
    expect(refused.status, refused.text).toBe(400);
    expect(await kit.evidenceOf(order)).toEqual([]);
  });

  it.each(['SMS', 'EMAIL', 'phone_call', ''])(
    'refuses the channel %j: only a phone call or WhatsApp, each as it was',
    async (channel) => {
      const { order, requested } = await dearerChange();
      const refused = await kit.agrees(requested, { extra: { channel } });
      expect(refused.status, refused.text).toBe(400);
      expect(await kit.evidenceOf(order)).toEqual([]);
    },
  );
});

describe('for one change and its exact terms', () => {
  // Break caught: an agreement to another amount (the whole price, a round figure, zero or a negative number) taken as the agreement to the share the change proposes.
  it.each([
    ['the whole price', (share: number) => share + 3500],
    ['one pesewa less', (share: number) => share - 1],
    ['nothing', () => 0],
    ['a negative amount', () => -4500],
  ])('refuses %s as the recipient’s agreement and records nothing', async (_name, amountOf) => {
    const { order, requested, share } = await dearerChange();
    const refused = await kit.agrees(requested, { amount: amountOf(share) });
    expect(refused.status, refused.text).toBe(400);
    expect(await kit.evidenceOf(order)).toEqual([]);
  });

  // Break caught: a route that keeps the price (no share moves) taking an agreement nobody asked for, so that "agreed" is on the record of a change that needed none.
  it('refuses a change that keeps the price: no share rises, so no agreement is asked', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const route = await kit.asks(order, { address: HARBOUR_PLACE });
    expect((await kit.changeOf(route.id))?.recipient_to).toBe(
      (await kit.changeOf(route.id))?.recipient_from,
    );
    const refused = await kit.agrees(route, { amount: 1 });
    expect(refused.status, refused.text).toBe(409);
    expect(kit.ruleOf(refused)).toBe('agreement_not_needed');
    expect(await kit.evidenceOf(order)).toEqual([]);
  });

  // Break caught: an agreement taken for a change already decided (a record made after the fact, which would read as consent that was there before).
  it('refuses a change that is decided', async () => {
    const { order, requested } = await dearerChange();
    const rejected = await kit.decides(requested, 'REJECT');
    expect(rejected.status, rejected.text).toBe(200);
    const refused = await kit.agrees(requested);
    expect(refused.status, refused.text).toBe(409);
    expect(kit.ruleOf(refused)).toBe('already_decided');
    expect(await kit.evidenceOf(order)).toEqual([]);
  });

  // Break caught: a record made on a read the officer no longer holds (the facts moved since), a second record for the same facts, and a replay with another body under the same key.
  it('is made on the version read, once for the facts in force, and a key is for one request', async () => {
    const { order, requested } = await dearerChange();
    const before = await kit.senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    const old = before.header('etag') ?? '';
    const key = randomUUID();
    expect((await kit.agrees(requested, { key })).status).toBe(201);
    // The record moved the facts, so the read the officer held is stale: for another officer's record and for the checker's decision alike.
    const late = await kit.agrees(requested, { etag: old });
    expect(late.status, late.text).toBe(409);
    expect(kit.ruleOf(late)).toBe('stale');
    kit.refusedFor(await kit.decides(requested, 'APPROVE', { etag: old }), 'stale');
    // A second record for the same facts, on the version read now.
    const again = await kit.agrees(requested);
    expect(again.status, again.text).toBe(409);
    expect(kit.ruleOf(again)).toBe('agreement_recorded');
    // The same key with another channel is another request: refused, and nothing changed.
    const other = await kit.agrees(requested, { key, channel: 'WHATSAPP' });
    expect(other.status, other.text).toBeGreaterThanOrEqual(400);
    expect(await kit.evidenceOf(order)).toHaveLength(1);
  });

  // Break caught (a later material change needs review): a record that stands after the facts it was made about moved, so that an agreement to the old facts approves the new ones. Another record is then made, and the
  // approval takes the one for the facts in force.
  it('stands for nothing once the recipient’s facts have moved, and another record is then made for the same change', async () => {
    const { order, requested } = await dearerChange();
    expect((await kit.agrees(requested, { channel: 'WHATSAPP' })).status).toBe(201);
    expect((await kit.factsOf(requested))?.state).toBe('GIVEN');
    // The facts of the order move a version (an arrangement of the database's own writers makes the same row): the first record was about the version before.
    await world.routes.admin.query('set session_replication_role = replica');
    try {
      await world.routes.admin.query(
        `insert into recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
         select gen_random_uuid(), order_id, responsible_hub_id, generation + 1, official_phone, destination, committed_date, 'COMMITMENT_REVISION'
           from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      );
    } finally {
      await world.routes.admin.query('reset session_replication_role');
    }
    expect((await kit.factsOf(requested))?.state, 'the agreement of the earlier facts').toBe(
      'MISSING',
    );
    kit.refusedForWantOfAgreement(await kit.decides(requested, 'APPROVE'));
    // The record for the facts now in force: a second row for the same change, never a changed one.
    const renewed = await kit.agrees(requested, { channel: 'PHONE_CALL' });
    expect(renewed.status, renewed.text).toBe(201);
    const rows = await kit.evidenceOf(order);
    expect(rows.map((row) => row.channel)).toEqual(['WHATSAPP', 'PHONE_CALL']);
    expect(new Set(rows.map((row) => row.base_version_id)).size).toBe(2);
    expect((await kit.factsOf(requested))?.state).toBe('GIVEN');
  });

  // Break caught (the review of PR #158, finding 4, the inverse of the case above): a record made on a read taken before the version of the recipient's facts moved. The digest the change's `ETag` covers held the facts a
  // checker decides on but not the version of the recipient's facts in force, and the record takes whichever version is in force when it is made, so the officer's agreement was recorded about facts they were never shown.
  // CONSTRUCTED, and said to be: a revision of the promise writes the same row (the database's own writers), and no route that makes it also leaves the change and the order as the officer read them.
  it('is refused on a read taken before the recipient’s facts moved, and taken on a fresh read', async () => {
    const { order, requested } = await dearerChange();
    const old =
      (await kit.officer.client.get(`${API}/order-terms-changes/${requested.id}`)).header('etag') ??
      '';
    await world.routes.admin.query('set session_replication_role = replica');
    try {
      await world.routes.admin.query(
        `insert into recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
         select gen_random_uuid(), order_id, responsible_hub_id, generation + 1, official_phone, destination, committed_date, 'COMMITMENT_REVISION'
           from recipient_contact_version where order_id = $1 order by generation desc limit 1`,
        [order],
      );
    } finally {
      await world.routes.admin.query('reset session_replication_role');
    }
    const stale = await kit.agrees(requested, { etag: old });
    expect(stale.status, stale.text).toBe(409);
    expect(kit.ruleOf(stale)).toBe('stale');
    expect(await kit.evidenceOf(order)).toHaveLength(0);
    // The decision asked on the same read is stale too.
    kit.refusedFor(await kit.decides(requested, 'APPROVE', { etag: old }), 'stale');
    // On a read made now, the same record is taken: legitimate evidence is not turned away.
    const fresh = await kit.agrees(requested);
    expect(fresh.status, fresh.text).toBe(201);
    expect(await kit.evidenceOf(order)).toHaveLength(1);
  });

  // Break caught: an agreement recorded for one change standing for a second one asked afterwards for the same place (a rejected change asked again would be approved on a consent nobody gave to it).
  it('is not inherited by another change, even for the same place and the same amount', async () => {
    const { order, requested } = await dearerChange();
    expect((await kit.agrees(requested)).status).toBe(201);
    expect((await kit.decides(requested, 'REJECT')).status).toBe(200);
    const asked = await kit.asks(order, { address: KASOA_PLACE });
    expect(asked.id).not.toBe(requested.id);
    expect(await kit.factsOf(asked)).toEqual({ state: 'MISSING' });
    kit.refusedForWantOfAgreement(await kit.decides(asked, 'APPROVE'));
  });
});

/** The statement of a refusal built by hand: a call copied from the order's first (without its request), written with the triggers of its table out of the way. */
const REFUSAL_STATEMENT = `insert into recipient_contact_attempt
         select (jsonb_populate_record(null::recipient_contact_attempt, to_jsonb(a) || $2::jsonb)).*
           from (select * from recipient_contact_attempt where order_id = $1 order by performed_at limit 1) a`;
const refusalValues = (order: string, reason: 'RECIPIENT_DECLINED' | 'FEE_DISPUTED'): unknown[] => [
  order,
  JSON.stringify({
    id: randomUUID(),
    performed_at: new Date(Date.now() + 60_000).toISOString(),
    location_change_request_id: null,
    outcome: 'UNSUCCESSFUL',
    pre_dispatch_outcome: 'unreachable',
    reason_snapshot: {
      reason_code: reason,
      label: 'Said so on the call',
      attribution: 'RECIPIENT',
    },
  }),
];
/**
 * CONSTRUCTED: the routes refuse a call on a parcel already held for Ops, and the agreement a call carries leaves its parcel held for Ops, so a later refusal of the price on such a parcel is built by hand, in a
 * transaction of its own that is rolled back if it fails (`terms-change-decision.db.test.ts` builds its own the same way).
 */
async function constructRefusal(
  order: string,
  reason: 'RECIPIENT_DECLINED' | 'FEE_DISPUTED',
): Promise<void> {
  await world.routes.admin.query('begin');
  try {
    await world.routes.admin.query('set local session_replication_role = replica');
    await world.routes.admin.query(REFUSAL_STATEMENT, refusalValues(order, reason));
    await world.routes.admin.query('commit');
  } catch (error) {
    await world.routes.admin.query('rollback');
    throw error;
  }
}

describe('a refusal or a dispute of the price said after the agreement ends it', () => {
  const said = (reason: 'RECIPIENT_DECLINED' | 'FEE_DISPUTED') => ({
    outcome: 'unreachable',
    reason_code: reason,
    note: 'Said so on the call',
  });

  // Break caught (the security review of 22 December 2026): an agreement recorded and then taken back (the recipient refused, or disputed the price, on a later call) approving the change as if the recipient still
  // agreed. Another record, made after, stands.
  it.each([
    ['a refusal', 'RECIPIENT_DECLINED'],
    ['a dispute of the price', 'FEE_DISPUTED'],
  ] as const)(
    'ends the officer’s record: %s said since is told as such, and another record then stands',
    async (_name, reason) => {
      const { ready, order, requested } = await dearerChange();
      expect((await kit.agrees(requested)).status).toBe(201);
      expect((await kit.factsOf(requested))?.state).toBe('GIVEN');
      const call = await kit.call(ready.rider, order, said(reason));
      expect(call.status, call.text).toBe(201);
      expect((await kit.factsOf(requested))?.state, 'what the record said before the refusal').toBe(
        'PRICE_REFUSED',
      );
      const before = await kit.standing(order);
      kit.refusedForWantOfAgreement(await kit.decides(requested, 'APPROVE'));
      expect(await kit.standing(order)).toEqual(before);
      // The recipient agrees again, to the officer: the new record stands (it is later than the refusal), and the first stays as it was written.
      expect((await kit.agrees(requested, { channel: 'WHATSAPP' })).status).toBe(201);
      expect((await kit.factsOf(requested))?.recorded?.channel).toBe('WHATSAPP');
      expect(await kit.evidenceOf(order)).toHaveLength(2);
    },
  );

  // Break caught: the agreement a call carried standing after the recipient refused on a later call (the sibling of the record). CONSTRUCTED: no route records that later call on a parcel held for Ops.
  it('ends the agreement a call carried, the same way', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect(
      (await kit.call(ready.rider, order, kit.toKasoa({ amount_due_minor: due }))).status,
    ).toBe(201);
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    expect((await kit.factsOf(requested))?.state).toBe('GIVEN');
    // The route that would record it refuses (the parcel is held for Ops): the later call is built by hand.
    expect((await kit.call(ready.rider, order, said('RECIPIENT_DECLINED'))).status).toBe(409);
    await constructRefusal(order, 'RECIPIENT_DECLINED');
    expect((await kit.factsOf(requested))?.state).toBe('PRICE_REFUSED');
    kit.refusedForWantOfAgreement(await kit.decides(requested, 'APPROVE'));
  });
});

describe('recording waits for the call or the decision that holds the order', () => {
  /** Backends that are waiting for a lock the database's other sessions hold: how a test knows that an act has reached its wait, and never a sleep that hopes. */
  async function waitForWaiters(count: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { rows } = await world.routes.admin.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`no ${String(count)} act reached its wait for the order's lock`);
  }

  /** A session of its own that holds the order's lock, as an act that is being made holds it, until the test lets it go: whatever reaches the order meanwhile waits behind it, in the order it came. */
  async function holdingTheOrder(order: string) {
    const holder = clientFor(world.routes.database.urlFor('postgres'));
    await holder.connect();
    await holder.query('begin');
    await holder.query('select 1 from "order" where id = $1 for update', [order]);
    return {
      release: async () => holder.query('rollback'),
      end: async () => {
        await holder.query('rollback').catch(() => undefined);
        await holder.end();
      },
    };
  }

  // Break caught (the security review of 22 December 2026): the record's check and its insert made with no lock on the order, so that a refusal the recipient gave while the officer was recording was not seen: the officer's
  // agreement, read against facts from before the refusal, then stood after it. The record takes the change's lock and the order's, as the decision does, and reads the facts again once it holds them.
  it('is told the change is not current when a refusal was recorded while it waited, and records nothing', async () => {
    const { ready, order, requested } = await dearerChange();
    const read = await kit.senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    const etag = read.header('etag') ?? '';
    const held = await holdingTheOrder(order);
    try {
      // The recipient refuses the price on a call that is being recorded; the officer's record reaches the order after it.
      const refusing = kit.call(ready.rider, order, {
        outcome: 'unreachable',
        reason_code: 'RECIPIENT_DECLINED',
        note: 'Said so on the call',
      });
      await waitForWaiters(1);
      const recording = kit.agrees(requested, { etag });
      await waitForWaiters(2);
      await held.release();
      const [refused, answered] = await Promise.all([refusing, recording]);
      expect(refused.status, refused.text).toBe(201);
      expect(answered.status, answered.text).toBe(409);
      expect(kit.ruleOf(answered)).toBe('stale');
      expect(await kit.evidenceOf(order)).toHaveLength(0);
    } finally {
      await held.end();
    }
  });

  // Break caught: two officers recording the same agreement at once, each passing the check that none stands before either had inserted, so that two records stand (the table has no unique constraint: what stands is judged).
  it('records one agreement when two officers record it at once, and the other is told the change is not current', async () => {
    const { order, requested } = await dearerChange();
    const read = await kit.senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    const etag = read.header('etag') ?? '';
    const held = await holdingTheOrder(order);
    try {
      const first = kit.agrees(requested, { etag });
      const second = kit.agrees(requested, { etag, by: kit.senior });
      await waitForWaiters(2);
      await held.release();
      const answers = await Promise.all([first, second]);
      expect(answers.map((each) => each.status).toSorted()).toEqual([201, 409]);
      expect(await kit.evidenceOf(order)).toHaveLength(1);
    } finally {
      await held.end();
    }
  });
});

describe('separation of duties', () => {
  // Break caught (the owner's decision 7): a checker who records the agreement and then approves on it, which would let one officer make the acceptance and approve it.
  it('does not let the officer who recorded the agreement decide the change, unless a Platform Admin', async () => {
    const { order, requested } = await dearerChange();
    // The senior officer records what they were told: allowed (they hold the key that asks for a repricing)...
    expect((await kit.agrees(requested, { by: kit.senior })).status).toBe(201);
    // ...and may not decide a change that rests on it.
    const refused = await kit.decides(requested, 'APPROVE');
    expect(refused.status, refused.text).toBe(422);
    expect((refused.json() as { code: string }).code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(kit.ruleOf(refused)).toBe('agreement_self_recorded');
    expect((await kit.changeOf(requested.id))?.state).toBe('REQUESTED');
    expect(await kit.envelopesOf(requested.id)).toBe(0);
    // Another senior officer decides it.
    const another = await world.routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const shown = await another.client.get(`${API}/order-terms-changes/${requested.id}`);
    const approved = await another.client.post(
      `${API}/order-terms-changes/${requested.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: requested.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(approved.status, approved.text).toBe(200);
    expect((await kit.evidenceOf(order))[0]?.recorded_by).toBe(kit.senior.identity.id);
  });

  // Break caught (the security review of 22 December 2026): the officer who made the call that carries the agreement approving the change on it, while the officer who recorded the same agreement could not.
  it('does not let the officer who made the call that carries the agreement decide the change either', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const due = await kit.priceOfKasoa(order);
    expect((await kit.call(ready.rider, order, kit.toKasoa())).status).toBe(201);
    const requested = await kit.asks(order, { address: KASOA_PLACE });
    // The senior officer rings the recipient themselves (the follow-up call on a parcel held for Ops) and records what they agreed.
    const body = {
      contact_version: (await kit.record(order)).contact_version,
      ...kit.toKasoa({ amount_due_minor: due }),
    };
    const rang = await kit.senior.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      body,
      {
        origin: OPS,
        headers: { 'Idempotency-Key': randomUUID() },
      },
    );
    expect(rang.status, rang.text).toBe(201);
    expect((await kit.factsOf(requested))?.state).toBe('GIVEN');
    const refused = await kit.decides(requested, 'APPROVE');
    expect(refused.status, refused.text).toBe(422);
    expect(kit.ruleOf(refused)).toBe('agreement_self_recorded');
    expect((await kit.changeOf(requested.id))?.state).toBe('REQUESTED');
    // Another senior officer decides it.
    const another = await world.routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
    const shown = await another.client.get(`${API}/order-terms-changes/${requested.id}`);
    const approved = await another.client.post(
      `${API}/order-terms-changes/${requested.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: requested.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(approved.status, approved.text).toBe(200);
  });

  it('lets the maker record what they were told, and a Platform Admin who asked, recorded and decides stand as the exception it is', async () => {
    const ready = await oneRun();
    const [order] = ready.orders as [string];
    const admin = await world.routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const read = await admin.client.get(`${API}/orders/${order}`);
    const asked = await admin.client.post(
      `${API}/orders/${order}/terms-change`,
      { location: { address: KASOA_PLACE }, note: 'The recipient asked' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const change = asked.json() as { id: string; reviewed_terms: string };
    expect((await kit.agrees(change, { by: admin })).status).toBe(201);
    const shown = await admin.client.get(`${API}/order-terms-changes/${change.id}`);
    const approved = await admin.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      { decision: 'APPROVE', reviewed_terms: change.reviewed_terms },
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(approved.status, approved.text).toBe(200);
  });
});

describe('who may record it', () => {
  // Break caught: an officer of another hub, a rider or a caller with no key recording the recipient's agreement to a change of a hub they do not work in.
  it('refuses an officer of another hub and a rider, and records nothing', async () => {
    const { ready, order, requested, share } = await dearerChange();
    const foreign = await world.routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
    const shown = await kit.senior.client.get(`${API}/order-terms-changes/${requested.id}`);
    for (const caller of [foreign, ready.rider]) {
      const refused = await caller.client.post(RECORD(requested.id), bodyOf('PHONE_CALL', share), {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      });
      expect([401, 403, 404], refused.text).toContain(refused.status);
    }
    expect(await kit.evidenceOf(order)).toEqual([]);
  });
});
