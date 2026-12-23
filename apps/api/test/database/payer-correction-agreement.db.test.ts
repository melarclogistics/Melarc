import { randomUUID } from 'node:crypto';
import { statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { operationalCode } from '../../src/platform/records/operational-code.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { startConsentWorld, type ConsentWorld } from './support/consent-routes.js';
import { API, HUB_A, HUB_B, OPS, type Actor } from './support/staff-routes.js';

/**
 * SLICE-002, the review of PR #158 (23 December 2026), finding 1: **a change of who pays raises a payer's share only with that payer's agreement**, by the correction route as by the repricing one (the owner's decisions 1
 * and 7 of 22 December 2026). A correction leaves the price as it is and moves the fee between the sender (the Vendor) and the recipient: GH₵35 from the Vendor to Ama is a rise of Ama's share, GH₵35 from Ama to the
 * Vendor a rise of the Vendor's, and until now the maker's note and the checker's approval were all that either needed.
 *
 * Each case is the real request, the real read and the real decision over a real PostgreSQL, with sessions of its own for each case. A row no route makes here is built by hand and said to be.
 */
/**
 * The answers the Ops Portal's tests of the changes of who pays are made of (`apps/ops-web/test/fixtures/orders/correction-*.json`) **as the real application sent them**, so that the portal's judge and its page are tried on what
 * the API says and never on what a contract could be read to say: a correction that waits for the recipient's agreement, the answer of the record of it, a correction that waits for the Vendor's consent, and the two decisions
 * with what each rested on. It asserts what each holds always. **It writes only when it is asked to:** with `MELARC_CAPTURE_CORRECTION_FIXTURES=<an existing directory>` the last test writes them there, all of them or none, as
 * two-space JSON with a trailing newline; without the variable it writes nothing. A fixture is never written by hand: this is how it is made.
 */
const CAPTURE_TO = process.env.MELARC_CAPTURE_CORRECTION_FIXTURES;
const FIXTURES = [
  'correction-read-needs-agreement',
  'correction-recorded',
  'correction-decided-evidenced',
  'correction-read-needs-consent',
  'correction-decided-consented',
] as const;
const kept = new Map<string, unknown>();
const keep = (name: (typeof FIXTURES)[number], response: { json: () => unknown }): void => {
  kept.set(name, response.json());
};

let world: ConsentWorld;
let officer: Actor;
let senior: Actor;

beforeAll(async () => {
  world = await startConsentWorld();
}, 300_000);

// Sessions of their own for each case: the limiter counts a session's requests (120 a minute).
beforeEach(async () => {
  officer = await world.routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  senior = await world.routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
});

afterAll(async () => {
  await world.stop();
});

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  world.routes.rows<T>(text, values);

type Intent = 'RECIPIENT_PAYS' | 'SENDER_PAYS_FULL' | 'SPLIT';
interface Proposal {
  readonly payer_intent: Intent;
  readonly split_basis?: 'FIXED_AMOUNT';
  readonly split_sender_amount?: { readonly amount_minor: number; readonly currency: 'GHS' };
}
interface Correction {
  readonly id: string;
  readonly state: string;
  readonly order_id: string;
}

/**
 * The code the application gives an order (`ACC-OR-…`) for the orders whose answers are kept as fixtures. The arrangement that makes these orders writes a code of its own (`ORD-D…`), which the Ops Portal's judge of an
 * order's code refuses, and the portal is tried on what the application sends: everything else of the answers is the application's. CONSTRUCTED, and said to be: the same row the itemization would have written.
 */
async function withTheApplicationsCode(order: string): Promise<string> {
  await world.routes.admin.query('set session_replication_role = replica');
  try {
    await world.routes.admin.query('update "order" set code = $2 where id = $1', [
      order,
      operationalCode('ACC', 'OR'),
    ]);
  } finally {
    await world.routes.admin.query('reset session_replication_role');
  }
  return order;
}

/** A parcel whose price (GH₵35) is shared as the intent says, on a released run of today. */
async function parcelPaidBy(intent: Intent, splitSenderMinor?: number): Promise<string> {
  const ready = await world.releasedRun([
    world.parcel({ intent, ...(splitSenderMinor === undefined ? {} : { splitSenderMinor }) }),
  ]);
  const [order] = ready.orders as [string];
  return order;
}

const ORDER = (order: string): string => `${API}/orders/${order}`;
const CORRECTION = (id: string): string => `${API}/payer-corrections/${id}`;

/** The maker asks to change who pays, on the version of the order they read, with a reason in words. */
async function asks(
  order: string,
  proposed: Proposal,
  note = 'The sender and the recipient agreed on the phone',
): Promise<TestResponse> {
  const read = await officer.client.get(ORDER(order));
  expect(read.status, read.text).toBe(200);
  return officer.client.post(
    `${ORDER(order)}/payer-correction`,
    { proposed, note },
    {
      origin: OPS,
      headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
    },
  );
}

interface DecisionOptions {
  readonly decision?: 'APPROVE' | 'REJECT';
  readonly by?: Actor;
  readonly etag?: string;
  readonly key?: string;
  readonly vendorConsent?: { readonly channel: string; readonly given_by: string };
  readonly note?: string;
}
/** The checker's decision, on the correction's own `ETag` as it stands unless one is given. */
async function decides(id: string, more: DecisionOptions = {}): Promise<TestResponse> {
  const by = more.by ?? senior;
  const read = await by.client.get(CORRECTION(id));
  expect(read.status, read.text).toBe(200);
  return by.client.post(
    `${CORRECTION(id)}/decision`,
    {
      decision: more.decision ?? 'APPROVE',
      ...(more.note === undefined ? {} : { note: more.note }),
      ...(more.vendorConsent === undefined ? {} : { vendor_consent: more.vendorConsent }),
    },
    {
      origin: OPS,
      headers: {
        'If-Match': more.etag ?? read.header('etag') ?? '',
        'Idempotency-Key': more.key ?? randomUUID(),
      },
    },
  );
}

interface RecordOptions {
  readonly by?: Actor;
  readonly channel?: string;
  readonly amountMinor?: number;
  readonly etag?: string;
  readonly key?: string;
}
/** An officer records what the recipient agreed to pay, as received, on the correction's own `ETag` as the recorder reads it unless one is given. */
async function records(id: string, more: RecordOptions = {}): Promise<TestResponse> {
  const by = more.by ?? officer;
  const read = await by.client.get(CORRECTION(id));
  expect(read.status, read.text).toBe(200);
  const shown = read.json() as { proposed_allocation: { recipient_minor: number } };
  return by.client.post(
    `${CORRECTION(id)}/recipient-agreement`,
    {
      channel: more.channel ?? 'PHONE_CALL',
      recipient_amount: {
        amount_minor: more.amountMinor ?? shown.proposed_allocation.recipient_minor,
        currency: 'GHS',
      },
    },
    {
      origin: OPS,
      headers: {
        'If-Match': more.etag ?? read.header('etag') ?? '',
        'Idempotency-Key': more.key ?? randomUUID(),
      },
    },
  );
}

interface Evidence {
  readonly recipient_agreement: null | {
    readonly source: string;
    readonly agreed_by: string;
    readonly amount_due: { readonly amount_minor: number };
    readonly channel?: string;
    readonly recorded_by: string | null;
  };
  readonly vendor_consent: null | {
    readonly channel: string;
    readonly given_by: string;
    readonly recorded_by: string | null;
  };
}
interface Facts {
  readonly recipient_agreement: {
    readonly state: string;
    readonly amount_due?: { readonly amount_minor: number };
    readonly recorded?: { readonly channel: string; readonly recorded_by: string };
  };
  readonly vendor_consent: string;
}
interface Detailed extends Correction {
  readonly decision_facts?: Facts;
  readonly decision_evidence?: Evidence;
}

const ruleOf = (response: TestResponse): string | undefined => {
  const body = response.json() as { details?: { rule?: string; violations?: { rule: string }[] } };
  return body.details?.rule ?? body.details?.violations?.[0]?.rule;
};

/** What the order holds of who pays and where it stands, as the database has it. */
const orderOf = async (order: string) =>
  (
    await rows<{
      payer_allocation: { sender_minor: number; recipient_minor: number };
      commercial_state: string;
      fulfilment_state: string;
    }>(`select payer_allocation, commercial_state, fulfilment_state from "order" where id = $1`, [
      order,
    ])
  )[0];

/** The notices a correction wrote in its transaction: one envelope for each payer whose own portion moved. */
const envelopesOf = async (correction: string): Promise<string[]> =>
  (
    await rows<{ event_type: string }>(
      `select event_type from outbox where payload ->> 'correction' = $1 order by event_type`,
      [correction],
    )
  ).map((row) => row.event_type);

describe('a correction that raises a payer’s share with nothing but a note and a checker (the gap the review found)', () => {
  // Break caught (the review of PR #158, finding 1): the Vendor's whole GH₵35 moved to Ama by a generic reason and a checker's approval, with nothing from Ama.
  it('does not move the whole fee from the Vendor to the recipient on a note and an approval', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    expect((await orderOf(order))?.payer_allocation).toMatchObject({
      sender_minor: 3500,
      recipient_minor: 0,
    });
    const asked = await asks(order, { payer_intent: 'RECIPIENT_PAYS' });
    expect(asked.status, asked.text).toBe(201);
    const correction = asked.json() as Correction;
    const decided = await decides(correction.id);
    expect(decided.status, decided.text).toBe(409);
    expect(ruleOf(decided)).toBe('recipient_agreement_required');
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
    });
    expect(await envelopesOf(correction.id)).toEqual([]);
  });

  // Break caught: the whole GH₵35 moved to the Vendor, the reverse of the above, on the same two things.
  it('does not move the whole fee from the recipient to the Vendor on a note and an approval', async () => {
    const order = await parcelPaidBy('RECIPIENT_PAYS');
    expect((await orderOf(order))?.payer_allocation).toMatchObject({
      sender_minor: 0,
      recipient_minor: 3500,
    });
    const asked = await asks(order, { payer_intent: 'SENDER_PAYS_FULL' });
    expect(asked.status, asked.text).toBe(201);
    const correction = asked.json() as Correction;
    const decided = await decides(correction.id);
    expect(decided.status, decided.text).toBe(409);
    expect(ruleOf(decided)).toBe('vendor_consent_required');
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 0, recipient_minor: 3500 },
    });
    expect(await envelopesOf(correction.id)).toEqual([]);
  });
});

describe('a correction that raises a payer’s share is approved on that payer’s own agreement', () => {
  // Break caught: the recipient's agreement is the maker's note, or no record can be made: the checker is left to refuse every such correction, or to approve it on nothing.
  it('moves the whole fee from the Vendor to the recipient once the officer who received the recipient’s agreement has recorded it, and keeps what the approval rested on', async () => {
    const order = await withTheApplicationsCode(await parcelPaidBy('SENDER_PAYS_FULL'));
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;

    // What the checker is told before anything is recorded: the recipient's share rises and nothing stands for it.
    const waitingRead = await senior.client.get(CORRECTION(correction.id));
    keep('correction-read-needs-agreement', waitingRead);
    const waiting = waitingRead.json() as Detailed;
    expect(waiting.decision_facts).toEqual({
      recipient_agreement: { state: 'MISSING' },
      vendor_consent: 'NOT_NEEDED',
    });
    expect(waiting.decision_evidence).toBeUndefined();

    const recorded = await records(correction.id, { channel: 'PHONE_CALL' });
    expect(recorded.status, recorded.text).toBe(201);
    keep('correction-recorded', recorded);
    const told = recorded.json() as Detailed;
    expect(told.state).toBe('REQUESTED');
    expect(told.decision_facts?.recipient_agreement).toMatchObject({
      state: 'GIVEN',
      amount_due: { amount_minor: 3500 },
      recorded: { channel: 'PHONE_CALL', recorded_by: officer.identity.id },
    });
    // It is financial consent only: nothing of the delivery moved, and the order is as it was.
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
    });
    const events = await rows<{
      detail: { channel?: string; payer?: string };
      actor_id: string;
      enhanced: boolean;
    }>(
      `select detail, actor_id::text, enhanced from audit_event where event_code = 'pricing.correction.agreement_recorded' and object_id = $1`,
      [order],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      detail: { channel: 'PHONE_CALL', payer: 'RECIPIENT' },
      actor_id: officer.identity.id,
      enhanced: true,
    });

    const decided = await decides(correction.id);
    expect(decided.status, decided.text).toBe(200);
    keep('correction-decided-evidenced', decided);
    const done = decided.json() as Detailed;
    expect(done.state).toBe('APPROVED');
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 0, recipient_minor: 3500 },
    });
    // One notice for each payer whose own share moved.
    expect(await envelopesOf(correction.id)).toEqual([
      'order.payer.recipient_changed',
      'order.payer.sender_changed',
    ]);
    // What the approval rested on is kept as it stood, told to staff who read the decided correction, with no facts left to decide on.
    expect(done.decision_facts).toBeUndefined();
    expect(done.decision_evidence).toMatchObject({
      recipient_agreement: {
        source: 'RECORDED',
        agreed_by: 'RECIPIENT',
        amount_due: { amount_minor: 3500 },
        channel: 'PHONE_CALL',
        recorded_by: officer.identity.id,
      },
      vendor_consent: null,
    });
    const reread = (await senior.client.get(CORRECTION(correction.id))).json() as Detailed;
    expect(reread.decision_evidence).toEqual(done.decision_evidence);
  });

  // Break caught: the Vendor's consent is not asked for a correction that makes the Vendor pay, or is asked and not kept.
  it('moves the whole fee from the recipient to the Vendor once the Vendor’s consent is named at the decision, and keeps who gave it and over which channel', async () => {
    const order = await withTheApplicationsCode(await parcelPaidBy('RECIPIENT_PAYS'));
    const correction = (
      await asks(order, { payer_intent: 'SENDER_PAYS_FULL' })
    ).json() as Correction;
    const waitingRead = await senior.client.get(CORRECTION(correction.id));
    keep('correction-read-needs-consent', waitingRead);
    const waiting = waitingRead.json() as Detailed;
    expect(waiting.decision_facts).toEqual({
      recipient_agreement: { state: 'NOT_NEEDED' },
      vendor_consent: 'REQUIRED',
    });
    // The recipient's share falls: no agreement of theirs is asked, so none can be recorded.
    const needless = await records(correction.id, { amountMinor: 0 });
    expect(needless.status, needless.text).toBe(409);
    expect(ruleOf(needless)).toBe('agreement_not_needed');
    // A consent that names no one is no consent.
    const blank = await decides(correction.id, {
      vendorConsent: { channel: 'PHONE', given_by: '' },
    });
    expect(blank.status, blank.text).toBe(400);
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 0, recipient_minor: 3500 },
    });
    const decided = await decides(correction.id, {
      vendorConsent: { channel: 'WHATSAPP', given_by: 'Kwame, who runs the shop' },
    });
    expect(decided.status, decided.text).toBe(200);
    keep('correction-decided-consented', decided);
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
    });
    expect(await envelopesOf(correction.id)).toEqual([
      'order.payer.recipient_changed',
      'order.payer.sender_changed',
    ]);
    expect((decided.json() as Detailed).decision_evidence).toMatchObject({
      recipient_agreement: null,
      vendor_consent: {
        channel: 'WHATSAPP',
        given_by: 'Kwame, who runs the shop',
        recorded_by: senior.identity.id,
      },
    });
  });

  // Break caught: a partial transfer judged by the total (which does not move) and not by what each payer pays, or an agreement for an amount the approval does not give.
  it('asks the recipient’s agreement for a partial transfer, for exactly the amount the approval gives them, and asks the Vendor nothing for a share that falls', async () => {
    // The Vendor pays GH₵20 of the GH₵35 and the recipient GH₵15; the correction leaves the Vendor GH₵5 and the recipient GH₵30.
    const order = await parcelPaidBy('SPLIT', 2000);
    const correction = (
      await asks(order, {
        payer_intent: 'SPLIT',
        split_basis: 'FIXED_AMOUNT',
        split_sender_amount: { amount_minor: 500, currency: 'GHS' },
      })
    ).json() as Correction;
    const refused = await decides(correction.id);
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('recipient_agreement_required');
    // The amounts the recipient does not pay after it are not what was agreed to.
    for (const wrong of [1500, 3500, 0]) {
      const answer = await records(correction.id, { amountMinor: wrong });
      expect(answer.status, answer.text).toBe(400);
      expect(ruleOf(answer)).toBe('amount');
    }
    expect((await decides(correction.id)).status).toBe(409);
    const recorded = await records(correction.id, { amountMinor: 3000, channel: 'WHATSAPP' });
    expect(recorded.status, recorded.text).toBe(201);
    const decided = await decides(correction.id);
    expect(decided.status, decided.text).toBe(200);
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 500, recipient_minor: 3000 },
    });
    expect((decided.json() as Detailed).decision_evidence).toMatchObject({
      recipient_agreement: { channel: 'WHATSAPP', amount_due: { amount_minor: 3000 } },
      vendor_consent: null,
    });
    // Only the recipient's own portion rose and the Vendor's fell: each is told their own new amount, and the Vendor was asked for nothing.
    expect(await envelopesOf(correction.id)).toEqual([
      'order.payer.recipient_changed',
      'order.payer.sender_changed',
    ]);
  });

  // Break caught: an approval that asks for evidence of a correction that moves no one's share (a record asked of every correction), or one that keeps evidence nobody needed.
  it('asks nothing of a correction that leaves each payer’s share as it is, and writes no notice', async () => {
    const order = await parcelPaidBy('SPLIT', 2000);
    const correction = (
      await asks(order, {
        payer_intent: 'SPLIT',
        split_basis: 'FIXED_AMOUNT',
        split_sender_amount: { amount_minor: 2000, currency: 'GHS' },
      })
    ).json() as Correction;
    const waiting = (await senior.client.get(CORRECTION(correction.id))).json() as Detailed;
    expect(waiting.decision_facts).toEqual({
      recipient_agreement: { state: 'NOT_NEEDED' },
      vendor_consent: 'NOT_NEEDED',
    });
    const decided = await decides(correction.id, {
      vendorConsent: { channel: 'PHONE', given_by: 'Nobody needed this' },
    });
    expect(decided.status, decided.text).toBe(200);
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 2000, recipient_minor: 1500 },
    });
    expect(await envelopesOf(correction.id)).toEqual([]);
    // A consent nobody needed is not kept as if it were evidence: the approval rested on nothing.
    expect((decided.json() as Detailed).decision_evidence).toEqual({
      recipient_agreement: null,
      vendor_consent: null,
    });
    expect(
      (
        await rows<{ vendor_consent: unknown }>(
          `select vendor_consent from payer_correction where id = $1`,
          [correction.id],
        )
      )[0]?.vendor_consent,
    ).toBeNull();
  });

  // Break caught: declining a correction that cannot be approved needs the evidence, or leaves a trace of one.
  it('lets the checker decline a correction that nothing agrees to, and changes nothing', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    const before = await orderOf(order);
    const declined = await decides(correction.id, {
      decision: 'REJECT',
      note: 'Ama has not agreed',
    });
    expect(declined.status, declined.text).toBe(200);
    expect((declined.json() as Detailed).state).toBe('REJECTED');
    expect((declined.json() as Detailed).decision_evidence).toBeUndefined();
    expect(await orderOf(order)).toEqual(before);
    expect(await envelopesOf(correction.id)).toEqual([]);
  });
});

describe('the evidence of a correction is held for every writer and for every retry', () => {
  // Break caught: a retry of an approval wrote a second notice, or a second approval, or told another answer.
  it('answers a retry of the approval as the first, with one approval and one notice for each payer whose share moved', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    expect((await records(correction.id)).status).toBe(201);
    const key = randomUUID();
    const first = await decides(correction.id, { key });
    expect(first.status, first.text).toBe(200);
    const again = await decides(correction.id, { key, etag: first.header('etag') ?? '' });
    expect(again.status, again.text).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(await envelopesOf(correction.id)).toEqual([
      'order.payer.recipient_changed',
      'order.payer.sender_changed',
    ]);
    expect(
      await rows(
        `select 1 from audit_event where event_code = 'pricing.correction.approved' and object_id = $1`,
        [order],
      ),
    ).toHaveLength(1);
    // A second record under the same key is the first (one record stands), and a record after the decision is refused.
    const late = await records(correction.id);
    expect(late.status, late.text).toBe(409);
    expect(ruleOf(late)).toBe('already_decided');
  });

  // Break caught: the checker records the agreement they approve on, or a record is made twice for one correction.
  it('does not let the officer who decides be the officer who recorded, unless a Platform Admin, and records one agreement for a correction', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    // The senior officer records it themselves (a senior officer holds the maker's key too), and then may not decide on it.
    const recorded = await records(correction.id, { by: senior });
    expect(recorded.status, recorded.text).toBe(201);
    const again = await records(correction.id, { by: officer });
    expect(again.status, again.text).toBe(409);
    expect(ruleOf(again)).toBe('agreement_recorded');
    const refused = await decides(correction.id, { by: senior });
    expect(refused.status, refused.text).toBe(422);
    expect((refused.json() as { code: string }).code).toBe('SELF_APPROVAL_FORBIDDEN');
    expect(ruleOf(refused)).toBe('agreement_self_recorded');
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
    });
    expect(await envelopesOf(correction.id)).toEqual([]);
  });

  // Break caught: the exception of a Platform Admin is lost (an admin who records and decides is refused), or it reaches any officer.
  it('lets a Platform Admin decide on the agreement they recorded themselves', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    const admin = await world.routes.actor(BUNDLE_IDS.platformAdmin, HUB_A);
    const recorded = await records(correction.id, { by: admin });
    expect(recorded.status, recorded.text).toBe(201);
    const decided = await decides(correction.id, { by: admin });
    expect(decided.status, decided.text).toBe(200);
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 0, recipient_minor: 3500 },
    });
    expect((decided.json() as Detailed).decision_evidence).toMatchObject({
      recipient_agreement: { recorded_by: admin.identity.id },
    });
  });
});

describe('a record and a decision that meet', () => {
  // Break caught: the record and the decision taking the correction and the order in two orders (a deadlock the server breaks after a second, answered as a 500), or an approval that wins over a record that did not
  // commit before it, so that a share rises on nobody's agreement.
  it('never deadlock and never approve a correction before the agreement it rests on is committed', async () => {
    for (let round = 0; round < 3; round += 1) {
      const order = await parcelPaidBy('SENDER_PAYS_FULL');
      const correction = (
        await asks(order, { payer_intent: 'RECIPIENT_PAYS' })
      ).json() as Correction;
      // Both read before either writes, as two officers would, and then meet.
      const read = await officer.client.get(CORRECTION(correction.id));
      const etag = read.header('etag') ?? '';
      const [recorded, decided] = await Promise.all([
        records(correction.id, { etag }),
        decides(correction.id, { etag }),
      ]);
      expect(recorded.status, recorded.text).toBeLessThan(500);
      expect(decided.status, decided.text).toBeLessThan(500);
      const stored = await rows(`select 1 from order_terms_agreement where correction_id = $1`, [
        correction.id,
      ]);
      if (decided.status === 200) {
        // An approval stands only on an agreement that was committed before it: the record is one of the two answers of the same read, so the approval cannot have won without it.
        expect(stored, 'the approval rests on a record').toHaveLength(1);
        expect(await orderOf(order)).toMatchObject({
          payer_allocation: { sender_minor: 0, recipient_minor: 3500 },
        });
      } else {
        expect(await orderOf(order)).toMatchObject({
          payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
        });
      }
      // One agreement stands, whatever the order they met in.
      expect(stored.length).toBeLessThanOrEqual(1);
    }
  });
});

describe('whose agreement it is', () => {
  // Break caught (the review of PR #158, finding 1: "never infer Ama's acceptance from Kofi's instruction"): the table that holds the recipient's agreement taking a receiver's word, so that what Kofi said stands for what Ama pays.
  // CONSTRUCTED, and said to be: no route makes such a row, and the triggers are set aside so that the table's own constraint is what is tried.
  it('has no place for a receiver’s word: the record is the recipient’s alone, whoever the officer says it came from', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    await world.routes.admin.query('set session_replication_role = replica');
    try {
      await expect(
        world.routes.admin.query(
          `insert into order_terms_agreement (id, order_id, responsible_hub_id, correction_id, agreed_by, channel, recipient_amount_minor, terms_digest, recorded_by)
           select gen_random_uuid(), o.id, o.responsible_hub_id, $2, 'DESIGNATED_RECEIVER', 'PHONE_CALL', 3500, 'x', gen_random_uuid() from "order" o where o.id = $1`,
          [order, correction.id],
        ),
      ).rejects.toThrow(/order_terms_agreement_payer_closed/);
    } finally {
      await world.routes.admin.query('reset session_replication_role');
    }
    // And nothing the officer's route takes says who spoke: the body names a channel and an amount and no speaker, so the record is never a receiver's.
    const refused = await officer.client.post(
      `${CORRECTION(correction.id)}/recipient-agreement`,
      {
        channel: 'PHONE_CALL',
        recipient_amount: { amount_minor: 3500, currency: 'GHS' },
        agreed_by: 'DESIGNATED_RECEIVER',
      },
      {
        origin: OPS,
        headers: {
          'If-Match': (await officer.client.get(CORRECTION(correction.id))).header('etag') ?? '',
          'Idempotency-Key': randomUUID(),
        },
      },
    );
    expect(refused.status, refused.text).toBe(400);
    expect(
      await rows(`select 1 from order_terms_agreement where correction_id = $1`, [correction.id]),
    ).toHaveLength(0);
  });
});

describe('the facts an agreement is recorded and judged against are the facts in force', () => {
  /** The recipient's number corrected through the real route: a new version of the facts the recipient's agreement was about. */
  async function correctsTheNumber(order: string, phone: string): Promise<void> {
    const read = await officer.client.get(ORDER(order));
    const corrected = await officer.client.post(
      `${ORDER(order)}/recipient-correction`,
      { note: 'A new number', recipient: { phone } },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(corrected.status, corrected.text).toBe(200);
  }

  // Break caught (the review of PR #158, finding 4, by the correction route): an agreement recorded against facts the officer was never shown, because the version of the recipient's facts is no part of what the
  // correction's `ETag` covers, and the record takes whichever version is in force when it is made.
  it('refuses a record asked on a read made before the recipient’s facts moved, and takes it on a fresh read', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    const read = await officer.client.get(CORRECTION(correction.id));
    const staleTag = read.header('etag') ?? '';
    await correctsTheNumber(order, '+233240000713');
    // Nothing of the correction itself moved, and the officer is still told they read something that is no longer so.
    const stale = await records(correction.id, { etag: staleTag });
    expect(stale.status, stale.text).toBe(409);
    expect(ruleOf(stale)).toBe('stale');
    expect(
      await rows(`select 1 from order_terms_agreement where correction_id = $1`, [correction.id]),
    ).toHaveLength(0);
    // On a read made now, the same record is taken: legitimate evidence is not turned away.
    const fresh = await records(correction.id);
    expect(fresh.status, fresh.text).toBe(201);
  });

  // Break caught: an agreement that stands for facts that moved after it was given (the recipient's number is another's, or their place or day), approved on.
  it('takes an agreement for nothing once the recipient’s facts have moved, and asks for it again', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    expect((await records(correction.id)).status).toBe(201);
    await correctsTheNumber(order, '+233240000714');
    const told = (await senior.client.get(CORRECTION(correction.id))).json() as Detailed;
    expect(told.decision_facts?.recipient_agreement.state).toBe('MISSING');
    const refused = await decides(correction.id);
    expect(refused.status, refused.text).toBe(409);
    expect(ruleOf(refused)).toBe('recipient_agreement_required');
    expect(await orderOf(order)).toMatchObject({
      payer_allocation: { sender_minor: 3500, recipient_minor: 0 },
    });
    // Recorded again about the facts now in force, it stands.
    expect((await records(correction.id)).status).toBe(201);
    const decided = await decides(correction.id);
    expect(decided.status, decided.text).toBe(200);
  });

  // Break caught: a read of a decided or a waiting correction by another reader tells more than it should (the facts of a list, or of a decided one).
  it('tells the facts on the read of a correction that waits, and on no list and no decided correction', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    const listed = (
      await senior.client.get(`${API}/payer-corrections?order_id=${order}`)
    ).json() as {
      items: Detailed[];
    };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]?.decision_facts).toBeUndefined();
    expect(listed.items[0]?.decision_evidence).toBeUndefined();
    expect((await records(correction.id)).status).toBe(201);
    expect((await decides(correction.id)).status).toBe(200);
    const decided = (await senior.client.get(CORRECTION(correction.id))).json() as Detailed;
    expect(decided.decision_facts).toBeUndefined();
    expect(decided.decision_evidence?.recipient_agreement?.agreed_by).toBe('RECIPIENT');
  });
});

describe('who may record it', () => {
  // Break caught: an officer of another hub, or one whose bundle holds no key of the maker, recording the agreement to a correction of a hub they do not work in, .
  it('refuses an officer of another hub and a caller without the key, and records nothing', async () => {
    const order = await parcelPaidBy('SENDER_PAYS_FULL');
    const correction = (await asks(order, { payer_intent: 'RECIPIENT_PAYS' })).json() as Correction;
    const read = await officer.client.get(CORRECTION(correction.id));
    const etag = read.header('etag') ?? '';
    const body = {
      channel: 'PHONE_CALL',
      recipient_amount: { amount_minor: 3500, currency: 'GHS' },
    };
    const send = (actor: Pick<Actor, 'client'>) =>
      actor.client.post(`${CORRECTION(correction.id)}/recipient-agreement`, body, {
        origin: OPS,
        headers: { 'If-Match': etag, 'Idempotency-Key': randomUUID() },
      });
    const otherHub = await world.routes.actor(BUNDLE_IDS.opsStaff, HUB_B);
    const elsewhere = await send(otherHub);
    expect([403, 404], elsewhere.text).toContain(elsewhere.status);
    const finance = await world.routes.actor(BUNDLE_IDS.finance, HUB_A);
    const keyless = await send(finance);
    expect(keyless.status, keyless.text).toBe(403);
    expect(
      await rows(`select 1 from order_terms_agreement where correction_id = $1`, [correction.id]),
    ).toHaveLength(0);
    // The one who may, on the same read, records it.
    expect((await send(officer)).status).toBe(201);
  });
});

describe('the answers the Ops Portal is tried on', () => {
  // Break caught: a fixture written by hand, or written when nobody asked, or a half of them.
  it('keeps the real answers and writes them only when asked', () => {
    for (const name of FIXTURES) expect(kept.has(name), name).toBe(true);
    if (CAPTURE_TO === undefined || CAPTURE_TO.trim() === '') return;
    const directory = resolve(CAPTURE_TO);
    expect(statSync(directory).isDirectory(), directory).toBe(true);
    for (const name of FIXTURES) {
      writeFileSync(
        resolve(directory, `${name}.json`),
        `${JSON.stringify(kept.get(name), null, 2)}\n`,
      );
    }
  });
});
