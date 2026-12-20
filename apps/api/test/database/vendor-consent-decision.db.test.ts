import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BUNDLE_IDS } from '../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../src/test-support/test-client.js';
import { nextWeekday, setRescheduleWindow } from './support/commitment-fixtures.js';
import { doorstepOrders, type DoorstepFacts } from './support/doorstep-orders.js';
import { arrangedDeliveryRun } from './support/delivery-runs.js';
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
 * SLICE-002, Batch 12, finding D of the independent review of Batch 11: **the server's rules behind the checker's Vendor-consent entry**, proved on the real application and database before the portal draws the entry. A day
 * that changes the price is a change of the order's terms (`requestOrderTermsChange`, `decideOrderTermsChange`); when it RAISES the sender's own portion the decision needs the sender's consent (`vendor_consent`: a
 * channel and who gave it) and when it raises the recipient's it needs the recipient's recorded agreement (rules `vendor_consent_required` and `recipient_agreement_required`, migration 0222's
 * `melarc.change_consent_blocker`, held by the change's guard for every writer). What the rules do, as the database does them:
 *
 * - the consent is **the checker's act of recording what the sender said**: it is stored on the change with its channel, who gave it, the checker that recorded it and when (`order_terms_change.vendor_consent`), once; the
 *   answer of the decision does not carry it back;
 * - a consent is judged **only where the sender's portion grows** (a lower or an unchanged portion needs none); a consent sent with an approval that needs none is **recorded as sent**, and one sent with a rejection is
 *   **not recorded** (a rejection writes nothing but the record);
 * - the recipient's agreement is the recipient's own, recorded by a call: **the checker cannot give it**, whatever consent it holds;
 * - a decision that is refused (terms not reviewed, terms moved, a stale version, the checker's own request) **records nothing**, so a consent given for earlier terms is never carried to later ones;
 * - the maker is not the checker unless a Platform Admin, whose exception waives that rule alone and never the consent; and the effect of an approval is on its own order: its promise moves, the load's approval that carried it
 *   ended with the request, and the stops of the other parcels of the run stand.
 *
 * `pnpm --filter @melarc/api exec vitest run --project database test/database/vendor-consent-decision.db.test.ts`
 */
let routes: VendorRoutes;
let vendor: ArrangedVendor;
let days: ManifestDays;
let officer: Actor;
let senior: Actor;
let admin: Actor;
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
  admin = await routes.platformAdmin();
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

interface Change {
  readonly id: string;
  readonly state: string;
  readonly reviewed_terms: string;
  readonly new_committed_date: string | null;
  readonly proposed: { readonly price_delta: { readonly amount_minor: number } };
}
interface Consent {
  readonly channel: string;
  readonly given_by: string;
  readonly recorded_by: string;
  readonly recorded_at: string;
}
const details = (response: TestResponse): { rule?: string } =>
  (response.json() as { details?: { rule?: string } }).details ?? {};
const refusal = (response: TestResponse): [number, string | undefined, string | undefined] => [
  response.status,
  (response.json() as { code?: string }).code,
  details(response).rule,
];

/** A day for an order promised for a batch day that is a premium day of the corridor (a Monday): the price rises. */
const friday = (): string => nextWeekday(days.today, 5, 2);
const monday = (): string => nextWeekday(friday(), 1);

/** The officer's request for another day of an order, on the version read. */
async function asks(order: string, day: string, who: Actor = officer): Promise<Change> {
  const read = await who.client.get(`${API}/orders/${order}`);
  const asked = await who.client.post(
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
  );
  expect(asked.status, asked.text).toBe(201);
  return asked.json() as Change;
}

interface Decision {
  readonly decision?: 'APPROVE' | 'REJECT';
  readonly body?: Record<string, unknown>;
  readonly key?: string;
  readonly etag?: string;
  readonly by?: Actor;
}
/** The checker's decision, on the change's own `ETag` unless another is given. */
async function decides(change: Change, more: Decision = {}): Promise<TestResponse> {
  const by = more.by ?? senior;
  const shown = await by.client.get(`${API}/order-terms-changes/${change.id}`);
  return by.client.post(
    `${API}/order-terms-changes/${change.id}/decision`,
    { decision: more.decision ?? 'APPROVE', reviewed_terms: change.reviewed_terms, ...more.body },
    {
      origin: OPS,
      headers: {
        'If-Match': more.etag ?? shown.header('etag') ?? '',
        'Idempotency-Key': more.key ?? randomUUID(),
      },
    },
  );
}

const PHONE = { channel: 'PHONE', given_by: 'The shop owner' } as const;

const stored = async (change: Change) =>
  (
    await rows<{ state: string; consent: Consent | null }>(
      `select state, vendor_consent as consent from order_terms_change where id = $1`,
      [change.id],
    )
  )[0];
const promised = async (order: string): Promise<string | undefined> =>
  (
    await rows<{ d: string }>(
      `select to_char(committed_date, 'YYYY-MM-DD') as d from delivery_commitment where order_id = $1 and superseded_at is null`,
      [order],
    )
  )[0]?.d;
/** The sender's and the recipient's portions before and after, as the change stored them. */
const portionsOf = async (change: Change) =>
  (
    await rows<{ sender: number; sender_to: number; recipient: number; recipient_to: number }>(
      `select (previous_terms #>> '{payer_allocation,sender_minor}')::int as sender, (proposed_terms #>> '{payer_allocation,sender_minor}')::int as sender_to,
              (previous_terms #>> '{payer_allocation,recipient_minor}')::int as recipient, (proposed_terms #>> '{payer_allocation,recipient_minor}')::int as recipient_to
         from order_terms_change where id = $1`,
      [change.id],
    )
  )[0];
const approvals = async (order: string): Promise<number> =>
  (
    await rows(
      `select 1 from audit_event where object_id = $1 and event_code = 'pricing.reprice.approved'`,
      [order],
    )
  ).length;

describe('a day that raises the sender’s portion', () => {
  // Break caught: an approval that raises what the sender owes without the sender's word, a consent that is not of the channels and the person the contract names, or a consent that is not recorded with who gave it and who recorded it.
  it('is approved only with the sender’s consent, which is recorded once with its channel, who gave it and who recorded it', async () => {
    const [order = ''] = await orders([
      parcel({ zone: CORRIDOR, date: friday(), intent: 'SENDER_PAYS_FULL' }),
    ]);
    const change = await asks(order, monday());
    const portions = await portionsOf(change);
    expect(portions?.sender_to).toBeGreaterThan(portions?.sender ?? Number.MAX_SAFE_INTEGER);

    // None, a channel the contract does not name, a person given as blank: nothing is approved and nothing is recorded.
    const none = await decides(change);
    expect(refusal(none)).toEqual([409, 'STATE_CONFLICT', 'vendor_consent_required']);
    const wrongChannel = await decides(change, {
      body: { vendor_consent: { channel: 'EMAIL', given_by: 'The shop owner' } },
    });
    expect(wrongChannel.status, wrongChannel.text).toBe(400);
    const blank = await decides(change, {
      body: { vendor_consent: { channel: 'PHONE', given_by: '   ' } },
    });
    expect(refusal(blank)).toEqual([409, 'STATE_CONFLICT', 'vendor_consent_required']);
    expect(await stored(change)).toEqual({ state: 'REQUESTED', consent: null });
    expect(await promised(order)).toBe(friday());
    expect(await approvals(order)).toBe(0);

    // With the consent: approved, the day moves, and the consent is on the change as given and as recorded.
    const key = randomUUID();
    const etag =
      (await senior.client.get(`${API}/order-terms-changes/${change.id}`)).header('etag') ?? '';
    const approved = await decides(change, { body: { vendor_consent: PHONE }, key, etag });
    expect(approved.status, approved.text).toBe(200);
    // The answer does not carry the consent back: it is the change's own record, read from the database.
    expect(approved.json()).not.toHaveProperty('vendor_consent');
    expect(await promised(order)).toBe(monday());
    const kept = await stored(change);
    expect(kept?.state).toBe('APPROVED');
    expect(kept?.consent).toMatchObject({
      channel: 'PHONE',
      given_by: 'The shop owner',
      recorded_by: senior.identity.id,
    });
    expect(Number.isNaN(Date.parse(kept?.consent?.recorded_at ?? ''))).toBe(false);

    // A retry under the same key is answered as it was, once: the same answer, one approval, one consent record, one move of the day.
    const retried = await decides(change, { body: { vendor_consent: PHONE }, key, etag });
    expect(retried.status, retried.text).toBe(200);
    expect(retried.json()).toEqual(approved.json());
    expect(await stored(change)).toEqual(kept);
    expect(await approvals(order)).toBe(1);
    expect(
      await rows(`select 1 from delivery_commitment where order_id = $1`, [order]),
    ).toHaveLength(2);
  });

  // Break caught: a consent asked where the sender's portion does not grow, a consent recorded for a rejection, or a consent that was sent for a change that needed none refused.
  it('needs none where the portion falls or stays, records one that was sent with an approval, and never records one sent with a rejection', async () => {
    // The sender's portion falls: a premium day back to the batch day.
    const [dear, other, rejected, kept] = await orders([
      parcel({ zone: CORRIDOR, date: monday(), premium: true, intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: monday(), premium: true, intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: monday(), premium: true, intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: friday(), intent: 'RECIPIENT_PAYS' }),
    ]);
    if (dear === undefined || other === undefined || rejected === undefined || kept === undefined) {
      throw new Error('orders');
    }
    const lower = await asks(dear, nextWeekday(monday(), 5));
    const lowered = await portionsOf(lower);
    expect(lowered?.sender_to).toBeLessThan(lowered?.sender ?? 0);
    const withoutIt = await decides(lower);
    expect(withoutIt.status, withoutIt.text).toBe(200);
    expect((await stored(lower))?.consent).toBeNull();

    // A consent that was sent with an approval that needed none is recorded as sent (it is not refused and not ignored).
    const lowerToo = await asks(other, nextWeekday(monday(), 5));
    const sent = await decides(lowerToo, { body: { vendor_consent: PHONE } });
    expect(sent.status, sent.text).toBe(200);
    expect((await stored(lowerToo))?.consent).toMatchObject(PHONE);

    // A consent sent with a rejection is never recorded: a rejection writes nothing but the record of it.
    const third = await asks(rejected, nextWeekday(monday(), 5));
    const declined = await decides(third, { decision: 'REJECT', body: { vendor_consent: PHONE } });
    expect(declined.status, declined.text).toBe(200);
    expect(await stored(third)).toEqual({ state: 'REJECTED', consent: null });
    expect(await promised(rejected)).toBe(monday());

    // The sender's portion stays (the recipient pays the premium): no consent is asked, and the recipient's agreement is what the approval waits for (below).
    const stays = await asks(kept, monday());
    const same = await portionsOf(stays);
    expect(same?.sender_to).toBe(same?.sender);
    expect(same?.recipient_to).toBeGreaterThan(same?.recipient ?? Number.MAX_SAFE_INTEGER);
    expect(refusal(await decides(stays, { body: { vendor_consent: PHONE } }))).toEqual([
      409,
      'STATE_CONFLICT',
      'recipient_agreement_required',
    ]);
  });
});

describe('a day that raises the recipient’s portion', () => {
  // Break caught: a recipient charged more for a day that the checker, and not the recipient, agreed to.
  it('waits for the recipient’s own recorded agreement, which no consent of the sender and no decision of the checker stands for', async () => {
    const [order = ''] = await orders([
      parcel({ zone: CORRIDOR, date: friday(), intent: 'RECIPIENT_PAYS' }),
    ]);
    const change = await asks(order, monday());
    const refused = await decides(change, { body: { vendor_consent: PHONE } });
    expect(refusal(refused)).toEqual([409, 'STATE_CONFLICT', 'recipient_agreement_required']);
    expect(await stored(change)).toEqual({ state: 'REQUESTED', consent: null });
    expect(await promised(order)).toBe(friday());

    // The recipient agrees to the new amount for that day, on a call.
    const due = (await portionsOf(change))?.recipient_to ?? 0;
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
        requested_date: monday(),
        agreement: { agreed_by: 'RECIPIENT', amount_due_minor: due },
      },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
    expect(called.status, called.text).toBe(201);
    const approved = await decides(change);
    expect(approved.status, approved.text).toBe(200);
    expect(await promised(order)).toBe(monday());
    // The sender's portion did not move, so no consent was asked and none was recorded.
    expect((await stored(change))?.consent).toBeNull();
  });
});

describe('a decision that is refused records nothing', () => {
  const raiseKasoaRates = async (): Promise<() => Promise<void>> => {
    await routes.admin.query('begin');
    await routes.admin.query('set local session_replication_role = replica');
    const made = await routes.admin.query<{ id: string }>(
      `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
       select gen_random_uuid(), s.hub_id, s.setting_key, s.scope_ref, s.version + 1, jsonb_set(s.value, '{amount_minor}', ((s.value ->> 'amount_minor')::int + 500)::text::jsonb), s.unit, clock_timestamp() - interval '1 second', s.created_by
         from hub_setting as s
        where s.hub_id = $1 and s.scope_ref = 'KASOA_CORRIDOR' and s.value ? 'amount_minor'
          and s.version = (select max(v.version) from hub_setting as v where v.hub_id = s.hub_id and v.setting_key = s.setting_key and v.scope_ref = s.scope_ref)
       returning id`,
      [HUB_A],
    );
    await routes.admin.query('commit');
    const ids = made.rows.map((row) => row.id);
    expect(ids.length).toBeGreaterThan(0);
    return async () => {
      await routes.admin.query('begin');
      await routes.admin.query('set local session_replication_role = replica');
      await routes.admin.query('delete from hub_setting where id = any($1::uuid[])', [ids]);
      await routes.admin.query('commit');
    };
  };

  // Break caught: a consent kept from a decision that was refused and carried to the next one, which would approve a rise the sender never agreed to at the price then reviewed.
  it('never carries a consent given for earlier terms to later ones: the terms not reviewed, a version that moved and rates that moved', async () => {
    const [order = ''] = await orders([
      parcel({ zone: CORRIDOR, date: friday(), intent: 'SENDER_PAYS_FULL' }),
    ]);
    const change = await asks(order, monday());
    const withConsent = { vendor_consent: PHONE };

    // Terms that are not the ones of the change; a version of the change that is not the one read.
    const notReviewed = await decides(change, {
      body: { ...withConsent, reviewed_terms: 'f'.repeat(64) },
    });
    expect(refusal(notReviewed)).toEqual([409, 'STATE_CONFLICT', 'terms_not_reviewed']);
    const stale = await decides(change, { body: withConsent, etag: '"not-the-version-read"' });
    expect(refusal(stale)).toEqual([409, 'STATE_CONFLICT', 'stale']);
    expect(await stored(change)).toEqual({ state: 'REQUESTED', consent: null });

    // Rates that moved after the request: the proposal is no longer what the rules give, and the consent given for it is not kept.
    const restore = await raiseKasoaRates();
    try {
      const moved = await decides(change, { body: withConsent });
      expect(refusal(moved)).toEqual([409, 'STATE_CONFLICT', 'terms_changed']);
      expect(await stored(change)).toEqual({ state: 'REQUESTED', consent: null });
    } finally {
      await restore();
    }

    // The terms are as they were again, and the consent that was refused is not there to approve them: it is asked for again.
    expect(refusal(await decides(change))).toEqual([
      409,
      'STATE_CONFLICT',
      'vendor_consent_required',
    ]);
    expect(await promised(order)).toBe(friday());
    const approved = await decides(change, { body: withConsent });
    expect(approved.status, approved.text).toBe(200);
    expect((await stored(change))?.consent).toMatchObject(PHONE);
  });
});

describe('who decides', () => {
  // Break caught: a checker that approves the rise it asked for itself, or a Platform Admin whose exception waives the sender's consent as well.
  it('refuses a checker its own request, and lets a Platform Admin decide its own as the exception it is, which waives the maker-checker rule and not the consent', async () => {
    const [mine = '', theirs = ''] = await orders([
      parcel({ zone: CORRIDOR, date: friday(), intent: 'SENDER_PAYS_FULL' }),
      parcel({ zone: CORRIDOR, date: friday(), intent: 'SENDER_PAYS_FULL' }),
    ]);
    // A senior officer asks and decides the same change: refused whatever consent is given, and nothing is recorded.
    const own = await asks(mine, monday(), senior);
    expect(refusal(await decides(own, { body: { vendor_consent: PHONE } }))).toEqual([
      422,
      'SELF_APPROVAL_FORBIDDEN',
      undefined,
    ]);
    expect(await stored(own)).toEqual({ state: 'REQUESTED', consent: null });
    expect(await promised(mine)).toBe(friday());

    // The Platform Admin asks and decides its own: the consent is still asked for, and then the decision is the exception.
    const exception = await asks(theirs, monday(), admin);
    expect(refusal(await decides(exception, { by: admin }))).toEqual([
      409,
      'STATE_CONFLICT',
      'vendor_consent_required',
    ]);
    const done = await decides(exception, { by: admin, body: { vendor_consent: PHONE } });
    expect(done.status, done.text).toBe(200);
    expect((await stored(exception))?.consent).toMatchObject({
      ...PHONE,
      recorded_by: admin.identity.id,
    });
    const events = await rows<{ detail: { platform_admin_exception?: boolean } }>(
      `select detail from audit_event where object_id = $1 and event_code = 'pricing.reprice.approved'`,
      [theirs],
    );
    expect(events.map((event) => event.detail.platform_admin_exception)).toEqual([true]);
  });
});

/**
 * What an approval does, and to which order. **A day that raises the sender's portion cannot stand on an approved load**: an order that owes the vendor is not commercially cleared (and a change of terms is refused for an
 * order that has been paid for or reserved), so no route plans it and no load approval carries it; the effect of a day that moves a promise off a run whose load is approved is
 * `delivery-reschedule-release.db.test.ts`'s (a premium day back to the batch day), where the request ends the approval and the approval of the change takes that parcel alone off the draft. What this file holds is the
 * database's rule for the parcel that owes the vendor: the draft is arranged by the test (the product plans no such parcel), and the approval — refused without the consent, made with it — moves the promise of its own
 * order, takes that stop alone off the draft with the system's reason, and leaves every other stop, promise and change as it was.
 */
describe('what an approval of the day does, and to which order', () => {
  const stopsOf = (order: string) =>
    rows<{ state: string; released: boolean; reason: string | null }>(
      `select state, released_at is not null as released, skip_snapshot ->> 'reason_code' as reason from delivery_stop where order_id = $1 order by created_at, id`,
      [order],
    );
  const commitmentsOf = (order: string) =>
    rows<{ sequence: number; day: string }>(
      `select sequence, to_char(committed_date, 'YYYY-MM-DD') as day from delivery_commitment where order_id = $1 order by sequence`,
      [order],
    );
  const changesOf = (order: string) =>
    rows(`select 1 from order_terms_change where order_id = $1`, [order]);

  // Break caught: a refused approval that leaves a half move, the parcel left on the draft of the old day or taken off with the rest, or another parcel of the run, or another order of the vendor, touched.
  it('moves the promise of its own order only once the consent is given, takes that stop alone off the draft, and leaves every other stop, promise and change as it was', async () => {
    const [moved = '', beside = '', alike = ''] = await orders([
      parcel({ zone: CORRIDOR, intent: 'SENDER_PAYS_FULL' }),
      parcel(),
      parcel({ zone: CORRIDOR, intent: 'SENDER_PAYS_FULL' }),
    ]);
    const draft = await arrangedDeliveryRun(routes.admin, {
      orders: [moved, beside],
      date: days.today,
    });
    const target = nextWeekday(days.today, 1, 1);
    const change = await asks(moved, target);
    const raised = await portionsOf(change);
    expect(raised?.sender_to).toBeGreaterThan(raised?.sender ?? Number.MAX_SAFE_INTEGER);

    // Without the consent nothing moves: the stops stand, the promises are as they were.
    expect(refusal(await decides(change))).toEqual([
      409,
      'STATE_CONFLICT',
      'vendor_consent_required',
    ]);
    for (const order of [moved, beside]) {
      expect(await stopsOf(order)).toMatchObject([{ state: 'PENDING', released: false }]);
      expect(await commitmentsOf(order)).toEqual([{ sequence: 1, day: days.today }]);
    }

    // With it the promise of that order is the new day and its stop is off the draft with the system's reason; the other stop of the run, the promises of the other orders and their changes are as they were.
    const done = await decides(change, { body: { vendor_consent: PHONE } });
    expect(done.status, done.text).toBe(200);
    expect(await commitmentsOf(moved)).toEqual([
      { sequence: 1, day: days.today },
      { sequence: 2, day: target },
    ]);
    expect(await stopsOf(moved)).toEqual([
      { state: 'SKIPPED', released: true, reason: 'RESCHEDULED' },
    ]);
    expect(await stopsOf(beside)).toMatchObject([{ state: 'PENDING', released: false }]);
    expect(await commitmentsOf(beside)).toEqual([{ sequence: 1, day: days.today }]);
    expect(await commitmentsOf(alike)).toEqual([{ sequence: 1, day: days.today }]);
    expect(await changesOf(alike)).toHaveLength(0);
    expect(await changesOf(beside)).toHaveLength(0);
    expect(await approvals(moved)).toBe(1);
    expect(await approvals(alike)).toBe(0);
    expect(
      await rows(`select 1 from delivery_stop where delivery_run_id = $1 and released_at is null`, [
        draft.id,
      ]),
    ).toHaveLength(1);
  });
});
