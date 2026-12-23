import { randomUUID } from 'node:crypto';

import { expect } from 'vitest';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { SERVICE_ZONES } from '../../../src/tools/seed/hub-configuration.js';
import type { TestResponse } from '../../../src/test-support/test-client.js';
import { addDays, setRescheduleWindow, weekdayOf } from './commitment-fixtures.js';
import { moveTheCorridorsFlatFeeToSunday } from './corridor-days.js';
import { dayEndsAt2359, loadArrangements, type Ready } from './load-approvals.js';
import { manifestDays, type ManifestDays } from './manifest-days.js';
import { seedHubConfiguration } from './seeded.js';
import { API, HUB_A, OPS, type Actor } from './staff-routes.js';
import { startVendorRoutes, type ArrangedVendor, type VendorRoutes } from './vendor-routes.js';
import { APPROVE_CORRECTION, recordsCorrectionAgreementIfNeeded } from './terms-agreement.js';

/**
 * The world and the routes the consent cases of SLICE-002 walk (Batch 14's repairs): a real application over a real PostgreSQL with the seeded hub, three place aliases (a home zone, another Accra zone and the Kasoa
 * corridor), an officer, a senior officer and the arrangements of a released draft. **Each test file that starts one has sessions of its own**: the limiter counts a session's requests (120 a minute), and a file that
 * shares an officer with another runs out of them.
 */
export const KASOA_PLACE = 'Kasoa Junction, filling station';
export const HARBOUR_PLACE = 'Harbour Depot, gate two';

const [HOME_ZONE, OTHER_ZONE] = SERVICE_ZONES.filter((zone) => zone.serviceArea === 'ACCRA_TEMA');
const CORRIDOR = SERVICE_ZONES.find((zone) => zone.serviceArea === 'KASOA_CORRIDOR');
if (HOME_ZONE === undefined || OTHER_ZONE === undefined || CORRIDOR === undefined) {
  throw new Error('The seed has two Accra zones and a Kasoa corridor zone');
}
// Narrowed here, once: a function declaration below does not see the narrowing of the constants above.
const ZONES = { home: HOME_ZONE, other: OTHER_ZONE, corridor: CORRIDOR } as const;

/** What an order holds of money, promise and place, and the stops of it still on a draft: a refusal must leave all of it as it was. */
export interface Standing {
  readonly recipient: string;
  readonly sender: string;
  readonly day: string;
  readonly address: string;
  readonly on_draft: string;
}

export interface ConsentWorld {
  readonly routes: VendorRoutes;
  readonly vendor: ArrangedVendor;
  readonly days: ManifestDays;
  readonly officer: Actor;
  readonly senior: Actor;
  readonly parcel: ReturnType<typeof loadArrangements>['parcel'];
  readonly releasedRun: ReturnType<typeof loadArrangements>['releasedRun'];
  /** The routes of a new officer and a new senior officer, with sessions of their own: the limiter counts a session's requests, so a test that makes many asks for these. */
  readonly freshKit: () => Promise<ReturnType<typeof consentKit>>;
  readonly stop: () => Promise<void>;
}

/** Starts the world: the seeded hub configuration, the three aliases, the days, a vendor, an officer and a senior officer, and a reschedule window of 14 days. */
export async function startConsentWorld(): Promise<ConsentWorld> {
  const routes = await startVendorRoutes();
  await seedHubConfiguration(routes.database);
  for (const [alias, zone] of [
    ['office tower', ZONES.home],
    ['harbour depot', ZONES.other],
    ['kasoa junction', ZONES.corridor],
  ] as const) {
    await routes.admin.query(
      `insert into service_zone_alias (id, hub_id, zone_id, alias, kind) values ($1, $2, $3, $4, 'AREA')`,
      [randomUUID(), HUB_A, zone.id, alias],
    );
  }
  // The corridor is the dearer place on every day the hub serves, Friday's batch day included (decision 5 of 22 December 2026): a case that asks for an agreement to a dearer price means the same on any day of the week.
  await moveTheCorridorsFlatFeeToSunday(routes.admin);
  const days = await manifestDays(routes.admin);
  const vendor = await routes.vendor();
  const officer = await routes.actor(BUNDLE_IDS.opsStaff, HUB_A);
  const senior = await routes.actor(BUNDLE_IDS.seniorOps, HUB_A);
  const { parcel, releasedRun } = loadArrangements(routes, vendor, days, officer);
  await dayEndsAt2359(routes);
  await setRescheduleWindow(routes, 14);
  return {
    routes,
    vendor,
    days,
    officer,
    senior,
    parcel,
    releasedRun,
    freshKit: async () =>
      consentKit({
        routes,
        officer: await routes.actor(BUNDLE_IDS.opsStaff, HUB_A),
        senior: await routes.actor(BUNDLE_IDS.seniorOps, HUB_A),
      }),
    stop: () => routes.stop(),
  };
}

export const operatingAfter = (date: string, from: number): string => {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) === 7) candidate = addDays(candidate, 1);
  return candidate;
};

/** What the tests read of a parcel's confirmation record. */
export interface RecordRead {
  readonly state: string;
  readonly contact_version: string;
  readonly delivery_day?: { readonly call_required: boolean; readonly confirmed_by_rider: boolean };
}

/** A decision body's optional parts: the Vendor's consent, a note, and the key and `ETag` to send it with. */
export interface DecisionOptions {
  readonly key?: string;
  readonly etag?: string;
  readonly note?: string;
  readonly vendorConsent?: { readonly channel: string; readonly given_by: string };
}

/**
 * What an officer says when recording the recipient's agreement to a dearer change (`recordOrderTermsAgreement`, contract 5.208.0): who records it (the officer unless another), how it was received, the amount
 * (the change's own proposal for the recipient unless another is given), and the key and `ETag` to send it with. `extra` is added to the body as given, to prove what the route refuses.
 */
export interface AgreementOptions {
  readonly by?: Actor;
  readonly channel?: 'PHONE_CALL' | 'WHATSAPP';
  readonly amount?: number;
  readonly etag?: string;
  readonly key?: string;
  readonly extra?: Record<string, unknown>;
}

/** What the detail read of a change tells of the recipient's agreement (`decision_facts.recipient_agreement`). */
export interface AgreementFacts {
  readonly state: string;
  readonly agreed_by?: string;
  readonly amount_due?: { readonly amount_minor: number; readonly currency: string };
  readonly service_date?: string;
  readonly recorded?: {
    readonly channel: string;
    readonly recorded_by: string;
    readonly recorded_by_name: string | null;
    readonly recorded_at: string;
  };
}

export function consentKit(world: Pick<ConsentWorld, 'routes' | 'officer' | 'senior'>) {
  const { routes, officer, senior } = world;
  const rows = <T extends object>(text: string, values: unknown[] = []) =>
    routes.rows<T>(text, values);

  const record = async (order: string): Promise<RecordRead> => {
    const response = await officer.client.get(`${API}/orders/${order}/confirmation`);
    expect(response.status, response.text).toBe(200);
    return response.json() as RecordRead;
  };
  /** A call recorded through the route, about the facts as they stand. */
  const call = async (
    caller: Pick<Actor, 'client'>,
    order: string,
    body: Record<string, unknown>,
  ): Promise<TestResponse> =>
    caller.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: (await record(order)).contact_version, ...body },
      { headers: { 'Idempotency-Key': randomUUID() } },
    );
  /** A call recorded by the officer (staff), about the facts as they stand: the staff's own door, with the origin of the Ops Portal. */
  const officerCall = async (order: string, body: Record<string, unknown>): Promise<TestResponse> =>
    officer.client.post(
      `${API}/orders/${order}/confirmation/attempts`,
      { contact_version: (await record(order)).contact_version, ...body },
      { origin: OPS, headers: { 'Idempotency-Key': randomUUID() } },
    );
  const attemptsOf = async (order: string): Promise<number> =>
    (await rows(`select 1 from recipient_contact_attempt where order_id = $1`, [order])).length;
  const requestsOf = (order: string) =>
    rows<{ decision: string | null }>(
      `select decision from location_change_request where order_id = $1 order by recorded_at`,
      [order],
    );
  /** The recipient agreed to the corridor place (workable on the route), with whatever more the case says. */
  const toKasoa = (more: Record<string, unknown> = {}, address: string = KASOA_PLACE) => ({
    outcome: 'address_correction',
    corrected_address: { address },
    agreement: { agreed_by: 'RECIPIENT', route_workable: true, ...more },
  });

  /** A change of the order's place asked by an officer, on the version of the order the officer read. */
  const asks = async (order: string, location: { address: string; landmark?: string }) => {
    const read = await officer.client.get(`${API}/orders/${order}`);
    const asked = await officer.client.post(
      `${API}/orders/${order}/terms-change`,
      { location, note: 'The recipient asked on the call' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    return asked.json() as { id: string; reviewed_terms: string };
  };
  /** The senior officer's decision of a change, on the change's own `ETag` as it stands unless one is given. */
  const decides = async (
    change: { id: string; reviewed_terms: string },
    decision: 'APPROVE' | 'REJECT',
    more: DecisionOptions = {},
  ): Promise<TestResponse> => {
    const shown = await senior.client.get(`${API}/order-terms-changes/${change.id}`);
    return senior.client.post(
      `${API}/order-terms-changes/${change.id}/decision`,
      {
        decision,
        reviewed_terms: change.reviewed_terms,
        ...(decision === 'REJECT' ? { note: more.note ?? 'Later' } : {}),
        ...(more.vendorConsent === undefined ? {} : { vendor_consent: more.vendorConsent }),
      },
      {
        origin: OPS,
        headers: {
          'If-Match': more.etag ?? shown.header('etag') ?? '',
          'Idempotency-Key': more.key ?? randomUUID(),
        },
      },
    );
  };
  /** An officer's record of the recipient's agreement to a change, on the change's own `ETag` as the recorder reads it unless one is given. */
  const agrees = async (
    change: { id: string },
    more: AgreementOptions = {},
  ): Promise<TestResponse> => {
    const by = more.by ?? officer;
    const shown = await by.client.get(`${API}/order-terms-changes/${change.id}`);
    return by.client.post(
      `${API}/order-terms-changes/${change.id}/recipient-agreement`,
      {
        channel: more.channel ?? 'PHONE_CALL',
        recipient_amount: {
          amount_minor: more.amount ?? (await changeOf(change.id))?.recipient_to ?? 0,
          currency: 'GHS',
        },
        ...more.extra,
      },
      {
        origin: OPS,
        headers: {
          'If-Match': more.etag ?? shown.header('etag') ?? '',
          'Idempotency-Key': more.key ?? randomUUID(),
        },
      },
    );
  };
  /** What the detail read of a change tells of the recipient's agreement, as the senior officer (or another reader) reads it. */
  const factsOf = async (
    change: { id: string },
    reader: Pick<Actor, 'client'> = senior,
  ): Promise<AgreementFacts | undefined> => {
    const shown = await reader.client.get(`${API}/order-terms-changes/${change.id}`);
    expect(shown.status, shown.text).toBe(200);
    return (shown.json() as { decision_facts?: { recipient_agreement: AgreementFacts } })
      .decision_facts?.recipient_agreement;
  };
  /** The notices a change wrote in its transaction (one envelope for each payer whose own portion moved). */
  const envelopesOf = async (change: string): Promise<number> =>
    (
      await rows<{ n: number }>(
        `select count(*)::int as n from outbox where payload ->> 'terms_change' = $1`,
        [change],
      )
    )[0]?.n ?? -1;
  /** What the officers recorded of the recipient's agreement for an order, as the database holds it. */
  const evidenceOf = (order: string) =>
    rows<{
      agreed_by: string;
      channel: string;
      recipient_amount_minor: string;
      recorded_by: string;
      change_id: string;
      base_version_id: string;
    }>(
      `select agreed_by, channel, recipient_amount_minor::text, recorded_by, change_id, base_version_id from order_terms_agreement where order_id = $1 order by recorded_at`,
      [order],
    );
  /** A change of the order's place asked and decided, answering the decision. */
  const terms = async (order: string, address: string, decision: 'APPROVE' | 'REJECT') => {
    const requested = await asks(order, { address });
    return { requested, decided: await decides(requested, decision) };
  };
  /** Ops's answer to the recipient's request for a place (accept, or decline with its reason). */
  const answerRequest = async (order: string, decision: 'ACCEPT' | 'DECLINE'): Promise<void> => {
    const list = await officer.client.get(`${API}/orders/${order}/delivery-location-change`);
    const [asked] = (list.json() as { items: { id: string }[] }).items;
    const decided = await officer.client.put(
      `${API}/orders/${order}/delivery-location-change`,
      { request_id: asked?.id, decision, ...(decision === 'DECLINE' ? { note: 'Not today' } : {}) },
      {
        origin: OPS,
        headers: { 'If-Match': list.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
  };

  const standing = async (order: string): Promise<Standing | undefined> =>
    (
      await rows<Standing>(
        `select o.payer_allocation ->> 'recipient_minor' as recipient, o.payer_allocation ->> 'sender_minor' as sender,
                to_char(c.committed_date, 'YYYY-MM-DD') as day, o.recipient -> 'location' ->> 'address' as address,
                (select count(*) from delivery_stop s where s.order_id = o.id and s.released_at is null)::text as on_draft
           from "order" o join delivery_commitment c on c.order_id = o.id and c.superseded_at is null where o.id = $1`,
        [order],
      )
    )[0];
  /** What the recipient would pay at the corridor, learned from a change that is asked and rejected (a rejection writes nothing to the order). */
  const priceOfKasoa = async (order: string): Promise<number> => {
    const priced = await terms(order, KASOA_PLACE, 'REJECT');
    expect(priced.decided.status, priced.decided.text).toBe(200);
    return Number(
      (
        await rows<{ amount: string }>(
          `select proposed_terms #>> '{payer_allocation,recipient_minor}' as amount from order_terms_change where id = $1`,
          [priced.requested.id],
        )
      )[0]?.amount,
    );
  };
  /** The payer arrangement of an order corrected through the existing step: an officer asks on the order's `ETag`, a senior officer approves. Returns the correction's identifier. */
  const correctPayer = async (
    order: string,
    proposed: Record<string, unknown>,
  ): Promise<string> => {
    const read = await officer.client.get(`${API}/orders/${order}`);
    const asked = await officer.client.post(
      `${API}/orders/${order}/payer-correction`,
      { proposed, note: 'The vendor will fund the first part of the price' },
      {
        origin: OPS,
        headers: { 'If-Match': read.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(asked.status, asked.text).toBe(201);
    const { id } = asked.json() as { id: string };
    // The correction raises a payer's share, so the officer who asked records the recipient's agreement where it is the recipient's, and the Vendor's consent is named where it is the Vendor's (contract 5.209.0).
    await recordsCorrectionAgreementIfNeeded(officer, id);
    const shown = await senior.client.get(`${API}/payer-corrections/${id}`);
    const decided = await senior.client.post(
      `${API}/payer-corrections/${id}/decision`,
      APPROVE_CORRECTION,
      {
        origin: OPS,
        headers: { 'If-Match': shown.header('etag') ?? '', 'Idempotency-Key': randomUUID() },
      },
    );
    expect(decided.status, decided.text).toBe(200);
    return id;
  };
  /** The order's fulfilment state, and its agreements with the version each was applied to. */
  const fulfilmentOf = async (order: string): Promise<string | undefined> =>
    (
      await rows<{ s: string }>(`select fulfilment_state as s from "order" where id = $1`, [order])
    )[0]?.s;
  const agreementsOf = (order: string) =>
    rows<{ applied: string | null; newest: string }>(
      `select g.applied_version_id as applied,
              (select v.id from recipient_contact_version v where v.order_id = g.order_id order by v.generation desc limit 1) as newest
         from recipient_agreement g where g.order_id = $1 order by g.recorded_at`,
      [order],
    );
  /** What a change stores of the portions it moves, and what became of it. */
  const changeOf = async (id: string) =>
    (
      await rows<{
        state: string;
        sender_from: number;
        sender_to: number;
        recipient_from: number;
        recipient_to: number;
      }>(
        `select state, (previous_terms #>> '{payer_allocation,sender_minor}')::int as sender_from, (proposed_terms #>> '{payer_allocation,sender_minor}')::int as sender_to,
                (previous_terms #>> '{payer_allocation,recipient_minor}')::int as recipient_from, (proposed_terms #>> '{payer_allocation,recipient_minor}')::int as recipient_to
           from order_terms_change where id = $1`,
        [id],
      )
    )[0];

  const ruleOf = (response: TestResponse): string | undefined =>
    (response.json() as { details?: { rule?: string } }).details?.rule;
  const refusedFor = (decided: TestResponse, rule: string): void => {
    expect(decided.status, decided.text).toBe(409);
    expect(ruleOf(decided), decided.text).toBe(rule);
  };
  const refusedForWantOfAgreement = (decided: TestResponse): void => {
    refusedFor(decided, 'recipient_agreement_required');
  };

  return {
    officer,
    senior,
    rows,
    record,
    call,
    officerCall,
    attemptsOf,
    requestsOf,
    toKasoa,
    asks,
    decides,
    agrees,
    factsOf,
    envelopesOf,
    evidenceOf,
    terms,
    answerRequest,
    standing,
    priceOfKasoa,
    correctPayer,
    fulfilmentOf,
    agreementsOf,
    changeOf,
    ruleOf,
    refusedFor,
    refusedForWantOfAgreement,
  };
}

export type { Ready };
