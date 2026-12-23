import { sql } from 'drizzle-orm';

import {
  auditReconciliation,
  type ReconciliationRow,
} from '../platform/audit/audit-reconciliation.js';
import { requiredNote } from '../platform/audit/required-note.js';
import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  authorizationForKey,
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub, type HubScope } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import {
  guardReasonIn,
  guardRuleIn,
  serverErrorIn,
} from '../platform/database/database-failures.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { primaryHubOfStaff } from '../platform/lookup/primary-hub.js';
import type { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import type { HubConfiguration } from '../platform/settings/hub-configuration.js';
import {
  authorizedRouteOf,
  priceForRoute,
  routeOf,
  type DestinationSnapshot,
  type RouteResolution,
} from '../pricing/order-pricing.js';
import { decisionEvidenceOf, type DecisionEvidence } from './decision-evidence.js';
import { noteHubCrossing } from './hub-crossing.js';
import { noticesOf, type OrderTermsNotice } from './order-change-notices.js';
import { orderEtagMatches, orderEtagOf } from './order-reads.service.js';
import { loadOrder, orderViewOf } from './order-view.js';

/** The two kinds of a change of where a confirmed order goes (the contract's `OrderTermsChange.kind`). */
export type TermsChangeKind = 'ROUTE_ONLY' | 'REPRICE';

/** The key of the maker and of the checker of each kind (permissions.md section 7; the Product Owner's brief of 27 November 2026). */
export const MAKER_KEY = {
  ROUTE_ONLY: 'hub.intake.itemize',
  REPRICE: 'pricing.reprice.request',
} as const satisfies Record<TermsChangeKind, string>;
export const CHECKER_KEY = {
  ROUTE_ONLY: 'pricing.correction.approve',
  REPRICE: 'pricing.reprice.approve',
} as const satisfies Record<TermsChangeKind, string>;

export interface Money {
  readonly amount_minor: number;
  readonly currency: 'GHS';
}
export interface Allocation {
  readonly sender_minor: number;
  readonly recipient_minor: number;
}
export interface TermsLocation {
  readonly address: string;
  readonly landmark?: string;
}
export interface TermsView {
  readonly destination_zone_snapshot: Record<string, unknown>;
  readonly location: TermsLocation;
  readonly price: Money;
  readonly payer_allocation: Allocation;
  readonly commercial_state: 'NO_VENDOR_CHARGE' | 'PAYMENT_REQUIRED';
}

/** The change as the contract's `OrderTermsChange` says it: what is in force, what is proposed, in actual amounts, and what a checker must name to approve. */
export interface OrderTermsChangeView {
  readonly id: string;
  readonly order_id: string;
  readonly order_code: string;
  readonly kind: TermsChangeKind;
  readonly state: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  /** The day a change of the day moves the promise to; null for a change of the place. */
  readonly new_committed_date: string | null;
  readonly requested_by: string;
  readonly requested_by_name: string | null;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  readonly previous: TermsView;
  readonly proposed: TermsView & { readonly price_delta: Money };
  readonly reviewed_terms: string;
  readonly notice_required: boolean;
  readonly notices: readonly OrderTermsNotice[];
  readonly resulting_allocation: Allocation | null;
  readonly resulting_commercial_state: string | null;
  readonly sequence: number | null;
  readonly note: string;
  readonly decision_note: string | null;
  readonly created_at: string;
  readonly decided_at: string | null;
  /** What a checker decides on beside the change (Batch 14, item 06): told by the detail read of a change that waits for a decision, and by nothing else. */
  readonly decision_facts?: TermsDecisionFacts;
  /** What an approval of a repricing rested on, kept as it stood at the decision (contract 5.209.0; staff only): absent for a change decided before it was kept, for a rejection and for a route that keeps the price. */
  readonly decision_evidence?: DecisionEvidence;
}

/** The facts of one change's decision (`OrderTermsChange.decision_facts`, contract 5.201.0): a day, a draft and what the recipient agreed, never a number, a name or an address. */
export interface TermsDecisionFacts {
  readonly original_promise: string | null;
  readonly last_new_day: string | null;
  /** Why the last day could not be worked out (contract 5.202.0): present only where `last_new_day` is null. */
  readonly last_new_day_unknown?: 'WINDOW_UNSET' | 'WINDOW_INVALID' | 'NO_PROMISE';
  readonly draft: {
    readonly code: string;
    readonly service_date: string;
    readonly state: string;
  } | null;
  readonly recipient_agreement: {
    readonly state:
      'NOT_NEEDED' | 'GIVEN' | 'PRICE_REFUSED' | 'DECLINED' | 'SPOKEN_BY_RECEIVER' | 'MISSING';
    readonly agreed_by?: 'RECIPIENT' | 'DESIGNATED_RECEIVER';
    readonly amount_due?: Money;
    readonly service_date?: string;
    /** Present only where `GIVEN` rests on the agreement an officer recorded (contract 5.208.0): how it was received, who recorded it and when. Never for the agreement a call carries. */
    readonly recorded?: {
      readonly channel: TermsAgreementChannel;
      readonly recorded_by: string;
      readonly recorded_by_name: string | null;
      readonly recorded_at: string;
    };
  };
}

/** The channels an officer may record an agreement as received over (contract 5.208.0): a phone call and a message on WhatsApp, each as it was. */
export type TermsAgreementChannel = 'PHONE_CALL' | 'WHATSAPP';

/** What an officer says when recording the recipient's agreement (`OrderTermsAgreementRecord`). */
export interface TermsAgreementBody {
  readonly channel: TermsAgreementChannel;
  readonly recipient_amount: Money;
}

interface DecisionFactsRow {
  readonly out_original_promise: string | null;
  readonly out_last_new_day: string | null;
  readonly out_last_new_day_unknown: TermsDecisionFacts['last_new_day_unknown'] | null;
  readonly out_draft_code: string | null;
  readonly out_draft_day: string | null;
  readonly out_draft_state: string | null;
  readonly out_agreement: TermsDecisionFacts['recipient_agreement']['state'];
  readonly out_agreed_by: 'RECIPIENT' | 'DESIGNATED_RECEIVER' | null;
  readonly out_agreed_amount_minor: number | string | null;
  readonly out_agreed_day: string | null;
  readonly out_agreed_channel: TermsAgreementChannel | null;
  readonly out_recorded_by: string | null;
  readonly out_recorded_at: string | Date | null;
  /** The database's digest of what the facts tell and of whether the parcel is held: it goes into the `ETag`, and is never told. */
  readonly out_digest: string;
}

const decisionFactsOf = (
  row: DecisionFactsRow,
  names: ReadonlyMap<string, string>,
): TermsDecisionFacts => ({
  original_promise: row.out_original_promise,
  last_new_day: row.out_last_new_day,
  ...(row.out_last_new_day_unknown === null
    ? {}
    : { last_new_day_unknown: row.out_last_new_day_unknown }),
  draft:
    row.out_draft_code === null || row.out_draft_day === null || row.out_draft_state === null
      ? null
      : { code: row.out_draft_code, service_date: row.out_draft_day, state: row.out_draft_state },
  recipient_agreement: {
    state: row.out_agreement,
    ...(row.out_agreed_by === null ? {} : { agreed_by: row.out_agreed_by }),
    ...(row.out_agreed_amount_minor === null
      ? {}
      : { amount_due: money(Number(row.out_agreed_amount_minor)) }),
    ...(row.out_agreed_day === null ? {} : { service_date: row.out_agreed_day }),
    ...(row.out_agreed_channel === null ||
    row.out_recorded_by === null ||
    row.out_recorded_at === null
      ? {}
      : {
          recorded: {
            channel: row.out_agreed_channel,
            recorded_by: row.out_recorded_by,
            recorded_by_name: names.get(row.out_recorded_by) ?? null,
            recorded_at: isoOf(row.out_recorded_at),
          },
        }),
  },
});

export interface TermsChangeAnswer {
  readonly change: OrderTermsChangeView;
  readonly etag: string;
}

export interface TermsChangeListFilter {
  readonly state?: string;
  readonly kind?: string;
  readonly orderId?: string;
  readonly hubId?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

export interface TermsChangePage {
  readonly items: readonly OrderTermsChangeView[];
  readonly next_page_token: string | null;
}

export interface TermsChangeRequestBody {
  /** The place the order is to go to; absent where only the day changes (a premium day of a corridor, or back to its batch day). */
  readonly location?: { readonly address: string; readonly landmark?: string };
  readonly committed_date?: string;
  readonly change_reason_code?:
    'CUSTOMER_DEFERRED' | 'SENDER_SCHEDULED' | 'CORRIDOR_SCHEDULE' | 'MELARC_DELAY';
  readonly requested_by_party?: 'SENDER' | 'RECIPIENT' | 'MELARC';
  readonly note: string;
  /** The officer's choice of a zone where the server cannot place the address (D-CL63): the zone and why. */
  readonly destination_zone_authorization?: { readonly zone_id: string; readonly note: string };
}

/** The officer's choice of a zone, judged: the zone as the server keeps it (lower case) and the note as the ledger can keep it. */
interface ZoneChoice {
  readonly zoneId: string;
  readonly note: string;
}

export interface TermsChangeDecisionBody {
  readonly decision: 'APPROVE' | 'REJECT';
  readonly reviewed_terms?: string;
  readonly note?: string;
  /** The sender's consent to a portion that grows: how it was given and by whom (recorded with the officer who decides). */
  readonly vendor_consent?: { readonly channel: string; readonly given_by: string };
}

export interface OrderTermsChangesOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Pick<Clock, 'now'>;
  /** The hub's configuration at the database's moment, read in a transaction of its own under the `configuration` capability. */
  readonly configuration: Pick<ConfigurationReader, 'forHub'>;
}

interface ChangeRow {
  readonly id: string;
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly kind: TermsChangeKind;
  readonly state: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  readonly requested_by: string;
  readonly decided_by: string | null;
  readonly order_version: number | string;
  readonly proposed_location: unknown;
  readonly previous_terms: unknown;
  readonly proposed_terms: unknown;
  readonly terms_digest: string;
  readonly new_committed_date: string | null;
  readonly resulting_allocation: unknown;
  readonly resulting_commercial_state: string | null;
  readonly sequence: number | null;
  readonly note: string;
  readonly decision_note: string | null;
  readonly created_at: string | Date;
  readonly decided_at: string | Date | null;
  readonly version: number | string;
  readonly order_code: string;
  readonly position_text: string;
  /** What the approval rested on, as the guard kept it (migration 0266); null for a change decided before it was kept. */
  readonly decision_evidence?: unknown;
}

const jsonOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
const isoOf = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();
const money = (amountMinor: number): Money => ({ amount_minor: amountMinor, currency: 'GHS' });
/** A member of a snapshot as the text it is, or nothing: an audit fact is never made of an object. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const invalid = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });
const invalidQuery = (name: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer: `/${name}`, rule }],
  });
const conflict = (rule: string, message: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message, { rule });

const DETAIL_COLUMNS = sql.raw(
  `c.id, c.order_id, c.responsible_hub_id, c.kind, c.state, c.requested_by, c.decided_by, c.order_version, c.proposed_location, c.previous_terms, c.proposed_terms, c.terms_digest,
   c.resulting_allocation, c.resulting_commercial_state, c.sequence, c.note, c.decision_note, c.created_at, c.decided_at, c.version, c.decision_evidence, c.new_committed_date::text AS new_committed_date, c.created_at::text AS position_text, o.code AS order_code`,
);

const locationOf = (value: unknown): TermsLocation => {
  const given = (value ?? {}) as { address?: string; landmark?: string };
  return {
    address: given.address ?? '',
    ...(typeof given.landmark === 'string' ? { landmark: given.landmark } : {}),
  };
};
const allocationOf = (value: unknown): Allocation => {
  const given = value as { sender_minor: number; recipient_minor: number };
  return { sender_minor: given.sender_minor, recipient_minor: given.recipient_minor };
};

/** The change as its row says it: both sets of terms in actual amounts, the debit or credit between them, and whether an approval raises a notice (the price changes). */
export function termsChangeViewOf(
  row: ChangeRow,
  names: ReadonlyMap<string, string>,
  notices: ReadonlyMap<string, readonly OrderTermsNotice[]> = new Map(),
): OrderTermsChangeView {
  const previous = jsonOf(row.previous_terms) as {
    destination_zone_snapshot: Record<string, unknown>;
    location: unknown;
    price_total_minor: number;
    payer_allocation: unknown;
    commercial_state: 'NO_VENDOR_CHARGE' | 'PAYMENT_REQUIRED';
  };
  const proposed = jsonOf(row.proposed_terms) as {
    destination_zone_snapshot: Record<string, unknown>;
    price_total_minor: number;
    price_delta_minor: number;
    payer_allocation: unknown;
    commercial_state: 'NO_VENDOR_CHARGE' | 'PAYMENT_REQUIRED';
  };
  const evidence = decisionEvidenceOf(row.decision_evidence, names);
  return {
    id: row.id,
    order_id: row.order_id,
    order_code: row.order_code,
    kind: row.kind,
    state: row.state,
    new_committed_date: row.new_committed_date,
    requested_by: row.requested_by,
    requested_by_name: names.get(row.requested_by) ?? null,
    approved_by: row.decided_by,
    approved_by_name: row.decided_by === null ? null : (names.get(row.decided_by) ?? null),
    previous: {
      destination_zone_snapshot: previous.destination_zone_snapshot,
      location: locationOf(previous.location),
      price: money(previous.price_total_minor),
      payer_allocation: allocationOf(previous.payer_allocation),
      commercial_state: previous.commercial_state,
    },
    proposed: {
      destination_zone_snapshot: proposed.destination_zone_snapshot,
      location: locationOf(jsonOf(row.proposed_location)),
      price: money(proposed.price_total_minor),
      price_delta: money(proposed.price_delta_minor),
      payer_allocation: allocationOf(proposed.payer_allocation),
      commercial_state: proposed.commercial_state,
    },
    reviewed_terms: row.terms_digest,
    notice_required: proposed.price_delta_minor !== 0,
    notices: notices.get(row.id) ?? [],
    resulting_allocation:
      row.resulting_allocation === null || row.resulting_allocation === undefined
        ? null
        : allocationOf(jsonOf(row.resulting_allocation)),
    resulting_commercial_state: row.resulting_commercial_state,
    sequence: row.sequence,
    note: row.note,
    decision_note: row.decision_note,
    created_at: isoOf(row.created_at),
    decided_at: row.decided_at === null ? null : isoOf(row.decided_at),
    ...(evidence === null ? {} : { decision_evidence: evidence }),
  };
}

/**
 * The `ETag` of a change as it is read: the digest of its view **without the names of the officers** (a name is read beside it and is no part of what a decision is made on) and of its `version`, and, for a change that
 * waits for a decision, **of the facts it is decided on** (contract 5.202.0: the database's digest of the evidence of the recipient's agreement, the last day a new day can be agreed, the draft and whether the parcel is held), so
 * that a fact that moved between the read and the decision makes the decision stale and the officer reviews again.
 */
export const termsChangeEtagOf = (row: ChangeRow, factsDigest = ''): string =>
  orderEtagOf(
    factsDigest === ''
      ? termsChangeViewOf(row, new Map())
      : { ...termsChangeViewOf(row, new Map()), facts_digest: factsDigest },
    Number(row.version),
  );

/**
 * The hubs the keys of repricing of a session reach, taken from the scopes of **those grants** and never from the grant that opens the list or the detail (`pricing.correction.create` may be broader): every hub for
 * an all-hub scope, otherwise the union of the hubs of the sets, in lower case. A session with none reaches nothing.
 */
export function repriceReachOf(scopes: readonly HubScope[]): { all: boolean; hubs: string[] } {
  return {
    all: scopes.some((scope) => scope.hubScopeMode === 'ALL'),
    hubs: [
      ...new Set(
        scopes
          .filter((scope) => scope.hubScopeMode !== 'ALL')
          .flatMap((scope) => scope.authorizedHubIds ?? [])
          .map((hub) => hub.toLowerCase()),
      ),
    ],
  };
}

/** What phase A of a request worked out: the kind, the route and the price proposed, or the refusal that is to be told once the retry has been looked for. */
type RequestPlan =
  | {
      readonly kind: TermsChangeKind;
      readonly version: number;
      readonly zone: DestinationSnapshot;
      readonly components: unknown;
      /** For a change of the day alone: the place in force, which stays. */
      readonly location?: { readonly address: string; readonly landmark?: string };
      readonly deferred?: undefined;
    }
  | { readonly kind: TermsChangeKind; readonly deferred: ApiException };

/**
 * The change of where a confirmed order goes, and of what it costs (S1.39g; the Product Owner's brief of 27 November 2026; `requestOrderTermsChange`, `listOrderTermsChanges`, `getOrderTermsChange`,
 * `decideOrderTermsChange`):
 *
 * - **The server classifies, the database holds it.** The new address is placed in a zone of the hub by the server. Within the same service area the order keeps its price in force and the change is a route
 *   (`ROUTE_ONLY`: requested under `hub.intake.itemize`, decided under `pricing.correction.approve`); into another service area it is priced at the rates in force now and the change is controlled repricing (`REPRICE`:
 *   `pricing.reprice.request`, `pricing.reprice.approve`, MSC-DEC-207). A caller who lacks the key of the kind is `PERMISSION_DENIED` with nothing written; the act then runs in the context of the grant of that key,
 *   never a wider one (`authorizationForKey`).
 * - **The frozen price is never rewritten**: an approved change is a linked debit or credit (the row), the terms in force come from `melarc.order_terms_in_force`, and the order itself takes only its counter and, for a
 *   repricing, the portions and the commercial state the gate gives the new price (zero first).
 * - **The checker is not the maker** unless a Platform Admin, and **approves the terms they reviewed**: the digest of the read, bound by the database to the request, the version, the route, the payer and the price.
 * - **A price that changes raises a notice to the affected party in the transaction of the decision** (its wording held: a draft until approved); a route that keeps the price raises none.
 * - **A retry is looked for before anything is refused**: the plan of a request is made first and its refusals are told only after the idempotency record has been consulted.
 */
export class OrderTermsChanges {
  readonly #options: OrderTermsChangesOptions;

  constructor(options: OrderTermsChangesOptions) {
    this.#options = options;
  }

  async request(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    request: {
      readonly body: TermsChangeRequestBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<TermsChangeAnswer> {
    this.#requireStaff(authorized);
    this.#requireKey(request.idempotencyKey);
    if ((request.body as { note?: string }).note === undefined) throw invalid('/note', 'required');
    const note = requiredNote(request.body.note, '/note');
    const choice: ZoneChoice | undefined =
      request.body.destination_zone_authorization === undefined
        ? undefined
        : {
            zoneId: request.body.destination_zone_authorization.zone_id.toLowerCase(),
            note: requiredNote(
              request.body.destination_zone_authorization.note,
              '/destination_zone_authorization/note',
            ).trim(),
          };
    // A change of the place, or of the day that changes the price: one of the two.
    const day = request.body.committed_date;
    if (day === undefined && request.body.location === undefined)
      throw invalid('/location', 'required');
    if (day !== undefined && request.body.location !== undefined)
      throw invalid('/committed_date', 'one_change_at_a_time');
    if (
      day !== undefined &&
      (request.body.change_reason_code === undefined ||
        request.body.requested_by_party === undefined)
    ) {
      throw invalid('/change_reason_code', 'required');
    }
    let location: { readonly address: string; readonly landmark?: string } | null = null;
    if (request.body.location !== undefined) {
      const address = request.body.location.address.trim();
      if (address === '') throw invalid('/location/address', 'required');
      const landmark = request.body.location.landmark?.trim();
      location = { address, ...(landmark === undefined || landmark === '' ? {} : { landmark }) };
    }
    const maker = authorized.session.principalId.toLowerCase();

    // Phase A (a read, in the context of the route's own key): the order, its terms in force and what the address would give. Nothing is refused here: a refusal is told once a retry has been looked for.
    const found = await this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const held = await tx.execute(
        sql`select responsible_hub_id from "order" where id = ${orderId}::uuid`,
      );
      const hub = (held.rows[0] as { responsible_hub_id?: string } | undefined)?.responsible_hub_id;
      if (typeof hub !== 'string') throw ApiException.of(ErrorCode.NotFound, 'Not found');
      return hub.toLowerCase();
    });
    const config = await this.#options.configuration.forHub(found, undefined, true);
    const plan = await this.#options.runner.mutate(authorized, correlationId, (handle) =>
      this.#plan(handle, orderId, request.ifMatch, location, config, choice, day ?? null),
    );

    // Phase B: in the context of the grant of the key of the kind. A session that lacks it is refused after the retry has been looked for.
    const effective =
      plan.kind === 'ROUTE_ONLY'
        ? authorized
        : authorizationForKey(authorized, MAKER_KEY[plan.kind]);
    // A caller who no longer holds the key of the kind is refused before any stored answer is looked for: a replay carries the prices and the portions, which the key opens, and the write it replays is made once.
    if (effective === undefined) throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    return this.#options.runner.mutate(effective, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: maker,
        operationId: 'requestOrderTermsChange',
        key: request.idempotencyKey,
      } as const;
      const replay = await this.#begin(handle, scope, request.fingerprint);
      if (replay !== undefined) {
        // The stored answer carries prices, portions and the details of the change: it is shown only to a session whose key of the change's own kind reaches the order's hub now (the retry store belongs to the principal, across sessions, so a renewed session of narrower reach, or one that lost the key of repricing, is refused here).
        const grant = authorizationForKey(authorized, MAKER_KEY[replay.change.kind]);
        if (grant === undefined || !scopeIncludesHub(grant.scope, found)) {
          throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
        }
        return replay;
      }
      if (plan.deferred !== undefined) throw plan.deferred;
      // The rates, the zones and the aliases the proposal was made on are still the ones in force (the proposal is a price and a route, and it was calculated before this write took its lock).
      await this.#requireConfigurationCurrent(tx, found, config);
      const id = randomUUIDv7(this.#options.clock);
      try {
        await tx.execute(
          sql`select melarc.request_order_terms_change(${id}::uuid, ${orderId}::uuid, ${plan.version}::integer, ${plan.kind}::text, ${JSON.stringify(plan.location ?? location)}::jsonb, ${JSON.stringify(plan.zone)}::jsonb, ${JSON.stringify(plan.components)}::jsonb, ${note}::text, ${day ?? null}::date, ${day === undefined ? null : (request.body.change_reason_code ?? null)}::text, ${day === undefined ? null : (request.body.requested_by_party ?? null)}::text)`,
        );
      } catch (error) {
        throw this.#refusal(error) ?? error;
      }
      const answer = await this.#present(tx, id);
      await noteHubCrossing(this.#options.audit, handle, authorized, {
        id: orderId,
        responsible_hub_id: answer.hub,
      });
      await this.#options.audit.write(handle, {
        code: 'pricing.correction.requested',
        enhanced: false,
        outcome: 'SUCCEEDED',
        note,
        object: { type: 'Order', id: orderId },
        responsibleHubId: answer.hub,
        relatedIds: { order_terms_change_id: id },
        detail: {
          kind: plan.kind,
          price_delta_minor: answer.view.proposed.price_delta.amount_minor,
        },
      });
      await this.#complete(handle, scope, 201, answer.answer);
      return answer.answer;
    });
  }

  /** Phase A: the order as the officer read it, its terms in force, and what the address gives, or the refusal to be told. Reads only. */
  async #plan(
    handle: TransactionHandle,
    orderId: string,
    ifMatch: string | undefined,
    requested: { readonly address: string; readonly landmark?: string } | null,
    config: HubConfiguration,
    choice: ZoneChoice | undefined,
    newDay: string | null,
  ): Promise<RequestPlan> {
    const tx = transactionOf(handle);
    const row = await loadOrder(tx, orderId);
    if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    const version = Number(row.version);
    const defer = (kind: TermsChangeKind, error: ApiException): RequestPlan => ({
      kind,
      deferred: error,
    });
    if (!orderEtagMatches(ifMatch, orderEtagOf(orderViewOf(row), version))) {
      return defer('ROUTE_ONLY', conflict('stale', 'The order has changed since it was read'));
    }
    if (row.commercial_state === null || row.locked_price_minor === null) {
      return defer(
        'ROUTE_ONLY',
        conflict('order_not_frozen', 'Before its price is frozen an order is amended'),
      );
    }
    if (row.lane !== 'DOORSTEP') {
      return defer(
        'ROUTE_ONLY',
        conflict('lane_not_supported', 'Only an order delivered to the door goes to an address'),
      );
    }
    const terms = ((
      await tx.execute(
        sql`select melarc.order_terms_in_force(${orderId}::uuid) as terms, (select c.committed_date::text from delivery_commitment as c where c.order_id = ${orderId}::uuid order by c.sequence desc limit 1) as committed_date`,
      )
    ).rows[0] as { terms: unknown; committed_date: string | null } | undefined) ?? {
      terms: undefined,
      committed_date: null,
    };
    const inForce = jsonOf(terms.terms) as {
      destination_zone_snapshot: { zone_id?: string; service_area?: string };
      location: { address?: string; landmark?: string; map_link?: string };
      changes?: number;
    };
    // A new day at the same place: priced for that day in the zone the order goes to now; the database refuses one that keeps the price (that is a revision of the promise).
    if (newDay !== null) {
      const snapshot = inForce.destination_zone_snapshot as DestinationSnapshot;
      let repriced: ReturnType<typeof priceForRoute>;
      try {
        repriced = priceForRoute(config, {
          serviceArea: snapshot.service_area ?? '',
          committedDate: newDay,
          sizeClass: row.size_class as 'SMALL' | 'MEDIUM' | 'LARGE',
          declaredValueMinor: row.declared_value_minor ?? undefined,
        });
      } catch (error) {
        return defer(
          'REPRICE',
          conflict(
            'not_priced',
            error instanceof Error ? error.message : 'The order cannot be priced',
          ),
        );
      }
      const here = {
        address: inForce.location.address ?? '',
        ...(inForce.location.landmark === undefined ? {} : { landmark: inForce.location.landmark }),
      };
      return {
        kind: 'REPRICE',
        version,
        zone: snapshot,
        components: repriced.snapshot,
        location: here,
      };
    }
    const location = requested ?? { address: '' };
    // An order that was sent elsewhere before is read from where it goes now: the starting point of the next change is the last approved one, never the order as it was made.
    const moved = (inForce.changes ?? 0) > 0;
    const placed = routeOf(config, location);
    let route: RouteResolution = placed;
    if (choice !== undefined) {
      // An authorized selection is for an address the server cannot place or places in two zones (D-CL63, as when itemizing): where it places the address itself the selection is refused, and a
      // zone that is not an active zone of the hub is not one to choose.
      if (placed.kind === 'RESOLVED') {
        return defer('ROUTE_ONLY', invalid('/destination_zone_authorization', 'zone_resolved'));
      }
      route = authorizedRouteOf(config, choice);
      if (route.kind !== 'RESOLVED') {
        return defer(
          'ROUTE_ONLY',
          invalid('/destination_zone_authorization/zone_id', 'zone_not_available'),
        );
      }
    }
    if (route.kind !== 'RESOLVED') {
      return defer(
        'ROUTE_ONLY',
        new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
          violations: [
            {
              in: 'body',
              pointer: '/location/address',
              rule: route.kind === 'AMBIGUOUS' ? 'zone_ambiguous' : 'zone_unresolved',
            },
          ],
          // The zones an address matched with each other, for the officer to choose one and say why (as when itemizing, `details.candidates`).
          ...(route.kind === 'AMBIGUOUS'
            ? { candidates: route.zones.map((zone) => ({ zone_id: zone.id, name: zone.name })) }
            : {}),
        }),
      );
    }
    const sameArea = route.zone.serviceArea === inForce.destination_zone_snapshot.service_area;
    const sameZone = route.zone.id === inForce.destination_zone_snapshot.zone_id;
    // Before any change the recipient's own correction handles an address of the same zone (unless the order holds a pin); once the order was sent elsewhere that correction is refused, so a different street or
    // landmark of the zone it goes to now is a route (the price in force stays) and only the very same text is no change.
    const sameText =
      (inForce.location.address ?? '') === location.address &&
      (inForce.location.landmark ?? '') === (location.landmark ?? '');
    const holdsPin =
      inForce.location.map_link !== undefined ||
      (row.recipient.location as { latitude?: unknown }).latitude !== undefined;
    const samePlace = sameZone && (moved ? sameText : !holdsPin);
    if (samePlace) {
      return defer(
        'ROUTE_ONLY',
        conflict(
          'no_route_change',
          'The address is in the zone the order goes to: it is a correction of the recipient',
        ),
      );
    }
    if (sameArea) {
      // The price stays: the components of the price in force are the proposal's, as they were calculated. After an approved repricing those are the components of that change, never the ones the order was first priced with.
      const latest = (
        await tx.execute(
          sql`select c.proposed_terms -> 'price_components_snapshot' as components from order_terms_change as c where c.order_id = ${orderId}::uuid and c.state = 'APPROVED' order by c.sequence desc limit 1`,
        )
      ).rows[0] as { components?: unknown } | undefined;
      return {
        kind: 'ROUTE_ONLY',
        version,
        zone: route.snapshot,
        components:
          latest?.components === undefined || latest.components === null
            ? row.price_components_snapshot
            : jsonOf(latest.components),
      };
    }
    let priced: ReturnType<typeof priceForRoute>;
    try {
      priced = priceForRoute(config, {
        serviceArea: route.zone.serviceArea,
        committedDate: terms.committed_date ?? row.derived_delivery_date ?? '',
        sizeClass: row.size_class as 'SMALL' | 'MEDIUM' | 'LARGE',
        declaredValueMinor: row.declared_value_minor ?? undefined,
      });
    } catch (error) {
      return defer(
        'REPRICE',
        conflict(
          'not_priced',
          error instanceof Error ? error.message : 'The order cannot be priced',
        ),
      );
    }
    return { kind: 'REPRICE', version, zone: route.snapshot, components: priced.snapshot };
  }

  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    changeId: string,
    request: {
      readonly body: TermsChangeDecisionBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<TermsChangeAnswer> {
    this.#requireStaff(authorized);
    this.#requireKey(request.idempotencyKey);
    const decision: string = request.body.decision;
    if (decision !== 'APPROVE' && decision !== 'REJECT') throw invalid('/decision', 'enum');
    const reviewed = request.body.reviewed_terms;
    if (decision === 'APPROVE' && (reviewed === undefined || reviewed === '')) {
      throw invalid('/reviewed_terms', 'required');
    }
    const decisionNote =
      request.body.note === undefined || request.body.note.trim() === ''
        ? undefined
        : requiredNote(request.body.note, '/note');
    const checker = authorized.session.principalId.toLowerCase();

    // Phase A: which kind it is, which tells the key it is decided under. A kind the session holds no key for is refused after the retry has been looked for.
    const held = await this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      const found = await transactionOf(handle).execute(
        sql`select kind, responsible_hub_id from order_terms_change where id = ${changeId}::uuid`,
      );
      const row = found.rows[0] as
        { kind?: TermsChangeKind; responsible_hub_id?: string } | undefined;
      if (row?.kind === undefined || row.responsible_hub_id === undefined) {
        throw ApiException.of(ErrorCode.NotFound, 'Not found');
      }
      return { kind: row.kind, hub: row.responsible_hub_id.toLowerCase() };
    });
    const kind = held.kind;
    const effective =
      kind === 'ROUTE_ONLY' ? authorized : authorizationForKey(authorized, CHECKER_KEY[kind]);
    // A caller who does not hold the key of the kind is refused before any stored answer is looked for (a replay carries the prices and the portions).
    if (effective === undefined) throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    const platformAdmin = meetsTier(effective.grant?.tier ?? null, 'P');
    // The rates and zones as they are now, which the proposal is compared with before it is approved.
    const config = await this.#options.configuration.forHub(held.hub, undefined, true);
    return this.#options.runner.mutate(effective, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: checker,
        operationId: 'decideOrderTermsChange',
        key: request.idempotencyKey,
      } as const;
      const replay = await this.#begin(handle, scope, request.fingerprint);
      if (replay !== undefined) {
        // The key of the kind is held (above); the stored answer is shown only where that key reaches the change's hub now.
        if (!scopeIncludesHub(effective.scope, held.hub)) {
          throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
        }
        return replay;
      }

      const before = await this.#row(tx, changeId);
      if (before === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const beforeView = termsChangeViewOf(before, new Map());
      if (
        !orderEtagMatches(
          request.ifMatch,
          termsChangeEtagOf(before, await this.#factsDigestOf(tx, before)),
        )
      ) {
        throw conflict('stale', 'The change has changed since it was read');
      }
      if (before.state !== 'REQUESTED') {
        throw conflict('already_decided', 'The change is already decided');
      }
      // The checker is not the maker, unless a Platform Admin: told here by name, held by the database (which asks the decider's own bundle for tier P).
      if (before.requested_by.toLowerCase() === checker && !platformAdmin) {
        throw ApiException.of(
          ErrorCode.SelfApprovalForbidden,
          'The approver of a change is not its requester',
        );
      }
      // What the checker reviewed was calculated on the rates and zones of the day it was asked: an approval is made on the ones in force now, or the proposal is asked again.
      if (decision === 'APPROVE') await this.#requireTermsCurrent(tx, before, config);
      let followed: ReconciliationRow;
      try {
        const result = await tx.execute(
          sql`select * from melarc.decide_order_terms_change(${changeId}::uuid, ${decision}::text, ${Number(before.version)}::integer, ${reviewed ?? null}::text, ${decisionNote ?? null}::text, ${decision === 'APPROVE' ? (config.fingerprint ?? null) : null}::text, ${decision === 'APPROVE' && request.body.vendor_consent !== undefined ? JSON.stringify(request.body.vendor_consent) : null}::jsonb)`,
        );
        followed = result.rows[0] as unknown as ReconciliationRow;
      } catch (error) {
        throw this.#refusal(error) ?? error;
      }
      const related = { order_terms_change_id: changeId };
      const exception = before.requested_by.toLowerCase() === checker;
      if (decision === 'REJECT') {
        await this.#options.audit.write(handle, {
          code: 'pricing.correction.rejected',
          enhanced: false,
          outcome: 'SUCCEEDED',
          ...(decisionNote === undefined ? {} : { note: decisionNote }),
          object: { type: 'Order', id: before.order_id },
          responsibleHubId: before.responsible_hub_id,
          relatedIds: related,
          detail: { kind: before.kind },
        });
      } else {
        const proposed = beforeView.proposed;
        const previous = beforeView.previous;
        await this.#options.audit.write(handle, {
          code:
            before.kind === 'REPRICE' ? 'pricing.reprice.approved' : 'pricing.correction.approved',
          enhanced: true,
          outcome: 'SUCCEEDED',
          ...(decisionNote === undefined ? {} : { note: decisionNote }),
          object: { type: 'Order', id: before.order_id },
          responsibleHubId: before.responsible_hub_id,
          relatedIds: related,
          beforeAfter: {
            service_area: {
              before: textOf(previous.destination_zone_snapshot.service_area),
              after: textOf(proposed.destination_zone_snapshot.service_area),
            },
            zone_code: {
              before: textOf(previous.destination_zone_snapshot.zone_code),
              after: textOf(proposed.destination_zone_snapshot.zone_code),
            },
            price_minor: {
              before: previous.price.amount_minor,
              after: proposed.price.amount_minor,
            },
            sender_minor: {
              before: previous.payer_allocation.sender_minor,
              after: proposed.payer_allocation.sender_minor,
            },
            recipient_minor: {
              before: previous.payer_allocation.recipient_minor,
              after: proposed.payer_allocation.recipient_minor,
            },
          },
          detail: {
            kind: before.kind,
            resulting_commercial_state: proposed.commercial_state,
            platform_admin_exception: exception,
          },
        });
        await this.#options.audit.write(handle, {
          code: 'pricing.correction.applied',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'Order', id: before.order_id },
          responsibleHubId: before.responsible_hub_id,
          relatedIds: related,
          detail: {
            kind: before.kind,
            price_delta_minor: proposed.price_delta.amount_minor,
            commercial_state: proposed.commercial_state,
          },
        });
        // The recipient's call follows where the order now goes (SLICE-002, task B4).
        await auditReconciliation(
          this.#options.audit,
          handle,
          { id: before.order_id, hubId: before.responsible_hub_id },
          'TERMS_CHANGE',
          followed,
        );
      }
      const done = await this.#present(tx, changeId);
      await this.#complete(handle, scope, 200, done.answer);
      return done.answer;
    });
  }

  /**
   * `recordOrderTermsAgreement` (contract 5.208.0, the owner's decisions 1 and 7 of 22 December 2026): an authorised officer who received the recipient's agreement to a dearer change records it, as it was received.
   *
   * - **For a repricing that waits and raises the recipient's share, for exactly that share.** The change is judged first (a route that keeps the price asks for no agreement, a decided change takes none), then the amount,
   *   then the database's guard, which holds the same for every writer. The change's `ETag`, which covers the facts it is decided on, is the `If-Match`: the officer records it against what they were shown.
   * - **Financial consent only.** No call, no attempt and no confirmation of the delivery is made. The record is read by the approval (`melarc.agreement_standing`) and told to staff as
   *   `decision_facts.recipient_agreement.recorded`; the officer who decides the change is not the one who recorded it, unless a Platform Admin (the database holds that for every writer).
   * - **A retry under its key is answered as the first**, and nothing is written twice. The answer is the change as it now stands, with its facts.
   */
  async recordAgreement(
    authorized: AuthorizedRequest,
    correlationId: string,
    changeId: string,
    request: {
      readonly body: TermsAgreementBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<TermsChangeAnswer> {
    this.#requireStaff(authorized);
    this.#requireKey(request.idempotencyKey);
    const channel: string = request.body.channel;
    if (channel !== 'PHONE_CALL' && channel !== 'WHATSAPP') throw invalid('/channel', 'enum');
    const amount = request.body.recipient_amount;
    if (!Number.isSafeInteger(amount.amount_minor) || amount.amount_minor < 0) {
      throw invalid('/recipient_amount', 'amount');
    }
    const recorder = authorized.session.principalId.toLowerCase();
    return this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: recorder,
        operationId: 'recordOrderTermsAgreement',
        key: request.idempotencyKey,
      } as const;
      const replay = await this.#begin(handle, scope, request.fingerprint);
      if (replay !== undefined) return replay;

      // The change's lock and then the order's, before anything is read: a refusal that is being recorded, a decision or another record is waited for, and everything below reads what it committed, so that the officer's
      // `If-Match` is judged against the facts as they are and one agreement stands (the migration `0264` says why). A change that is not there, or not of the officer's hubs, is not found.
      const locked = (
        await tx.execute(sql`select melarc.lock_change_for_agreement(${changeId}::uuid) as locked`)
      ).rows[0] as { locked?: boolean } | undefined;
      if (locked?.locked !== true) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const before = await this.#row(tx, changeId);
      if (before === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // What can never take an agreement is told first, whatever version was read: a route that keeps the price changes no portion, and a decided change takes none.
      const needless = (): ApiException =>
        conflict(
          'agreement_not_needed',
          'This change raises nothing the recipient pays, so no agreement is asked',
        );
      if (before.kind !== 'REPRICE') throw needless();
      if (before.state !== 'REQUESTED') {
        throw conflict('already_decided', 'The change is already decided');
      }
      if (
        !orderEtagMatches(
          request.ifMatch,
          termsChangeEtagOf(before, await this.#factsDigestOf(tx, before)),
        )
      ) {
        throw conflict('stale', 'The change has changed since it was read');
      }
      const view = termsChangeViewOf(before, new Map());
      const proposedShare = view.proposed.payer_allocation.recipient_minor;
      if (proposedShare <= view.previous.payer_allocation.recipient_minor) throw needless();
      if (amount.amount_minor !== proposedShare) throw invalid('/recipient_amount', 'amount');
      try {
        await tx.execute(
          sql`select out_id from melarc.record_terms_agreement(${changeId}::uuid, ${channel}::text, ${amount.amount_minor}::bigint)`,
        );
      } catch (error) {
        throw this.#agreementRefusal(error) ?? error;
      }
      await this.#options.audit.write(handle, {
        code: 'pricing.reprice.agreement_recorded',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'Order', id: before.order_id },
        responsibleHubId: before.responsible_hub_id,
        relatedIds: { order_terms_change_id: changeId },
        beforeAfter: {
          agreement_recorded: { before: false, after: true },
          recipient_minor: {
            before: view.previous.payer_allocation.recipient_minor,
            after: amount.amount_minor,
          },
        },
        detail: { payer: 'RECIPIENT', channel },
      });
      const names = await this.#namesOf(tx, [before]);
      const notices = await this.#noticesOf(tx, [before]);
      const done = await this.#withFacts(
        tx,
        before,
        termsChangeViewOf(before, names, notices),
        names,
      );
      await this.#complete(handle, scope, 201, done);
      return done;
    });
  }

  /**
   * Whether the configuration a proposal was calculated on (`config`, read before the write took its lock) is still the one in force now: the digest of the versions in force at this moment, of the zones and
   * aliases and of the company rules (`melarc.hub_configuration_fingerprint`). Another digest is a configuration that moved, and the act is made again.
   */
  async #requireConfigurationCurrent(
    tx: ReturnType<typeof transactionOf>,
    hubId: string,
    config: HubConfiguration,
  ): Promise<void> {
    if (config.fingerprint === undefined) return;
    const now = (
      await tx.execute(
        sql`select melarc.hub_configuration_fingerprint(${hubId}::uuid, clock_timestamp()) as fingerprint`,
      )
    ).rows[0] as { fingerprint?: string } | undefined;
    if (now?.fingerprint !== config.fingerprint) {
      throw conflict(
        'configuration_moved',
        'The rates or the zones changed while this was being made: try again',
      );
    }
  }

  /**
   * An approval is made on the route and the price the rules give **now**, not on the ones of the day the change was asked: the address is placed again in the zones of the hub, and a repricing is calculated again
   * for the order's committed day, size and declared value. A zone that moved or a rate that changed is `terms_changed` and nothing is written; the officer asks again and the checker reviews the new terms.
   */
  async #requireTermsCurrent(
    tx: ReturnType<typeof transactionOf>,
    row: ChangeRow,
    config: HubConfiguration,
  ): Promise<void> {
    await this.#requireConfigurationCurrent(tx, row.responsible_hub_id, config);
    const moved = (): ApiException =>
      conflict(
        'terms_changed',
        'The rates or the zones changed since this was asked: ask again, so that the new terms are reviewed',
      );
    const proposed = jsonOf(row.proposed_terms) as {
      destination_zone_snapshot: {
        zone_id?: string;
        service_area?: string;
        authorization_note?: string;
      };
      price_components_snapshot: {
        total_minor: number;
        components: { kind: string; amount_minor: number }[];
      };
    };
    // A change of the day keeps the zone in force: only its price for the new day is judged again.
    const day = row.new_committed_date;
    const placedNow = routeOf(config, locationOf(jsonOf(row.proposed_location)));
    // An officer's choice of a zone (D-CL63: the snapshot holds the note of the authorized selection) is judged by the zone it names: it must still be an active zone of the hub, and the server must not
    // now place the address in another one. An address the server places is judged as before.
    const note = proposed.destination_zone_snapshot.authorization_note;
    const route =
      placedNow.kind !== 'RESOLVED' &&
      typeof note === 'string' &&
      typeof proposed.destination_zone_snapshot.zone_id === 'string'
        ? authorizedRouteOf(config, {
            zoneId: proposed.destination_zone_snapshot.zone_id,
            note,
          })
        : placedNow;
    if (
      day === null &&
      (route.kind !== 'RESOLVED' ||
        route.zone.id !== proposed.destination_zone_snapshot.zone_id ||
        route.zone.serviceArea !== proposed.destination_zone_snapshot.service_area)
    ) {
      throw moved();
    }
    if (row.kind !== 'REPRICE') return;
    const facts = (
      await tx.execute(
        sql`select o.size_class, o.declared_value_minor, o.derived_delivery_date::text as derived_delivery_date,
                   (select c.committed_date::text from delivery_commitment as c where c.order_id = o.id order by c.sequence desc limit 1) as committed_date
              from "order" as o where o.id = ${row.order_id}::uuid`,
      )
    ).rows[0] as
      | {
          size_class: string;
          declared_value_minor: number | null;
          derived_delivery_date: string | null;
          committed_date: string | null;
        }
      | undefined;
    if (facts === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
    let priced: ReturnType<typeof priceForRoute>;
    try {
      priced = priceForRoute(config, {
        serviceArea:
          day === null && route.kind === 'RESOLVED'
            ? route.zone.serviceArea
            : (proposed.destination_zone_snapshot.service_area ?? ''),
        committedDate: day ?? facts.committed_date ?? facts.derived_delivery_date ?? '',
        sizeClass: facts.size_class as 'SMALL' | 'MEDIUM' | 'LARGE',
        declaredValueMinor: facts.declared_value_minor ?? undefined,
      });
    } catch {
      throw moved();
    }
    const now = priced.snapshot;
    const asked = proposed.price_components_snapshot;
    const same =
      now.total_minor === asked.total_minor &&
      now.components.length === asked.components.length &&
      now.components.every(
        (component, index) =>
          component.kind === asked.components[index]?.kind &&
          component.amount_minor === asked.components[index].amount_minor,
      );
    if (!same) throw moved();
  }

  /** `listOrderTermsChanges`: the changes of the hubs of the grant, the checker's queue (`state=REQUESTED`, oldest first) of both kinds or a history. A kind the session holds no reprice key for is not listed. */
  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: TermsChangeListFilter,
  ): Promise<TermsChangePage> {
    this.#requireStaff(authorized);
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalidQuery('page_size', 'range');
    }
    const state = filter.state ?? 'REQUESTED';
    if (!['REQUESTED', 'APPROVED', 'REJECTED', 'all'].includes(state)) {
      throw invalidQuery('state', 'enum');
    }
    if (filter.kind !== undefined && !['ROUTE_ONLY', 'REPRICE'].includes(filter.kind)) {
      throw invalidQuery('kind', 'enum');
    }
    if (filter.orderId !== undefined && !isUuid(filter.orderId)) {
      throw invalidQuery('order_id', 'format');
    }
    if (filter.hubId !== undefined && !isUuid(filter.hubId)) throw invalidQuery('hub_id', 'format');
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined) {
      throw invalidQuery('page_token', 'format');
    }
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null };
    }
    // A repricing is shown only at the hubs the session's own key of repricing reaches, before the page is cut: the broader reach of the key that opens this list never lends it.
    const reach = this.#repriceReach(authorized);
    const reachesNothing = !reach.all && reach.hubs.length === 0;
    if (filter.kind === 'REPRICE' && reachesNothing) return { items: [], next_page_token: null };
    const repriceHubs =
      reach.hubs.length === 0
        ? sql`'{}'::uuid[]`
        : sql`array[${sql.join(
            reach.hubs.map((hub) => sql`${hub}::uuid`),
            sql`, `,
          )}]::uuid[]`;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const hubId = filter.hubId ?? null;
        const orderId = filter.orderId ?? null;
        const afterAt = after?.createdAt ?? null;
        const afterId = after?.id ?? null;
        const kind = filter.kind ?? null;
        const read = (
          await tx.execute(sql`
            select ${DETAIL_COLUMNS}
              from order_terms_change as c join "order" as o on o.id = c.order_id
             where (${state}::text = 'all' or c.state = ${state}::text)
               and (${kind}::text is null or c.kind = ${kind}::text)
               and (c.kind = 'ROUTE_ONLY' or ${reach.all}::boolean or c.responsible_hub_id = any(${repriceHubs}))
               and (${orderId}::uuid is null or c.order_id = ${orderId}::uuid)
               and (${hubId}::uuid is null or c.responsible_hub_id = ${hubId}::uuid)
               and (${afterAt}::timestamptz is null or (c.created_at, c.id) > (${afterAt}::timestamptz, ${afterId}::uuid))
             order by c.created_at, c.id
             limit ${size + 1}`)
        ).rows as unknown as ChangeRow[];
        const page = read.slice(0, size);
        await this.#noteForeignHubs(handle, authorized, page, 'listOrderTermsChanges');
        const names = await this.#namesOf(tx, page);
        const notices = await this.#noticesOf(tx, page);
        const last = page.at(-1);
        return {
          items: page.map((row) => termsChangeViewOf(row, names, notices)),
          next_page_token:
            read.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.position_text, id: last.id })
              : null,
        };
      },
      { isolation: 'REPEATABLE READ' },
    );
  }

  /** `getOrderTermsChange`: one change in full, with the `ETag` that `decideOrderTermsChange` takes as `If-Match` and the digest of the terms it names. */
  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    changeId: string,
  ): Promise<TermsChangeAnswer> {
    this.#requireStaff(authorized);
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const row = await this.#row(tx, changeId);
      if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      if (row.kind === 'REPRICE' && !this.#repriceReaches(authorized, row.responsible_hub_id)) {
        throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
      }
      await this.#noteForeignHubs(handle, authorized, [row], 'getOrderTermsChange');
      const names = await this.#namesOf(tx, [row]);
      const notices = await this.#noticesOf(tx, [row]);
      const view = termsChangeViewOf(row, names, notices);
      // The facts the checker decides on, beside the change that waits for a decision (the one detail read: a list asks no such thing for each row).
      return this.#withFacts(tx, row, view, names);
    });
  }

  /** The change with the facts it is decided on, and the `ETag` that covers them: what the detail read and the recording of an agreement both answer. */
  async #withFacts(
    tx: ReturnType<typeof transactionOf>,
    row: ChangeRow,
    view: OrderTermsChangeView,
    names: ReadonlyMap<string, string>,
  ): Promise<TermsChangeAnswer> {
    const facts =
      row.state === 'REQUESTED'
        ? ((
            await tx.execute(
              sql`select out_original_promise::text as out_original_promise, out_last_new_day::text as out_last_new_day, out_last_new_day_unknown, out_draft_code, out_draft_day::text as out_draft_day,
                         out_draft_state, out_agreement, out_agreed_by, out_agreed_amount_minor, out_agreed_day::text as out_agreed_day, out_agreed_channel, out_recorded_by, out_recorded_at, out_digest
                    from melarc.terms_change_decision_facts(${row.id}::uuid)`,
            )
          ).rows[0] as unknown as DecisionFactsRow | undefined)
        : undefined;
    return {
      change:
        facts === undefined ? view : { ...view, decision_facts: decisionFactsOf(facts, names) },
      etag: termsChangeEtagOf(row, facts === undefined ? '' : facts.out_digest),
    };
  }

  /** The hubs the session's own keys of repricing reach: every hub for an all-hub grant of either, otherwise the union of the hubs of the two grants. A route is shown by the key that opens the list. */
  #repriceReach(authorized: AuthorizedRequest): { all: boolean; hubs: string[] } {
    return repriceReachOf(
      [MAKER_KEY.REPRICE, CHECKER_KEY.REPRICE]
        .map((key) => authorizationForKey(authorized, key))
        .filter((grant) => grant !== undefined)
        .map((grant) => grant.scope),
    );
  }

  /** Whether a key of repricing of the session reaches the hub of a change (the one answer `scopeIncludesHub` gives for a scope). */
  #repriceReaches(authorized: AuthorizedRequest, hubId: string): boolean {
    return [MAKER_KEY.REPRICE, CHECKER_KEY.REPRICE].some((key) => {
      const grant = authorizationForKey(authorized, key);
      return grant !== undefined && scopeIncludesHub(grant.scope, hubId);
    });
  }

  async #row(tx: ReturnType<typeof transactionOf>, id: string): Promise<ChangeRow | undefined> {
    const found = await tx.execute(sql`
      select ${DETAIL_COLUMNS}
        from order_terms_change as c join "order" as o on o.id = c.order_id
       where c.id = ${id}::uuid`);
    return found.rows[0] as unknown as ChangeRow | undefined;
  }

  /** The answer of an act: the change in full and the `ETag` of the row as it now stands. */
  async #present(
    tx: ReturnType<typeof transactionOf>,
    id: string,
  ): Promise<{ answer: TermsChangeAnswer; view: OrderTermsChangeView; hub: string }> {
    const row = await this.#row(tx, id);
    if (row === undefined) throw new Error('A change that was made could not be read');
    const names = await this.#namesOf(tx, [row]);
    const notices = await this.#noticesOf(tx, [row]);
    const view = termsChangeViewOf(row, names, notices);
    return {
      answer: { change: view, etag: termsChangeEtagOf(row, await this.#factsDigestOf(tx, row)) },
      view,
      hub: row.responsible_hub_id,
    };
  }

  /** The digest of the facts a change that waits for a decision is decided on (the database's), which is part of its `ETag`; nothing for a change that is decided. */
  async #factsDigestOf(tx: ReturnType<typeof transactionOf>, row: ChangeRow): Promise<string> {
    if (row.state !== 'REQUESTED') return '';
    const found = await tx.execute(
      sql`select out_digest from melarc.terms_change_decision_facts(${row.id}::uuid)`,
    );
    return (found.rows[0] as { out_digest?: string } | undefined)?.out_digest ?? '';
  }

  async #namesOf(
    tx: ReturnType<typeof transactionOf>,
    rows: readonly ChangeRow[],
  ): Promise<Map<string, string>> {
    const book = new Map<string, string>();
    if (rows.length === 0) return book;
    const ids = rows.map((row) => sql`${row.id}::uuid`);
    const found = await tx.execute(
      sql`select staff_id, display_name from melarc.terms_change_names(array[${sql.join(ids, sql`, `)}]::uuid[])`,
    );
    for (const row of found.rows as unknown as { staff_id: string; display_name: string }[]) {
      book.set(row.staff_id, row.display_name);
    }
    return book;
  }

  /** What became of the notices of these changes (the shared reader: `melarc.order_change_notices`). */
  async #noticesOf(
    tx: ReturnType<typeof transactionOf>,
    rows: readonly ChangeRow[],
  ): Promise<Map<string, OrderTermsNotice[]>> {
    return noticesOf(
      tx,
      rows.map((row) => row.id),
    );
  }

  /** A read of a change in a hub that is not the actor's own is audited without contents, as every staff read is. */
  async #noteForeignHubs(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    rows: readonly ChangeRow[],
    operation: string,
  ): Promise<void> {
    const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
    const foreign = [
      ...new Set(rows.map((row) => row.responsible_hub_id).filter((hub) => hub !== baseline)),
    ].toSorted();
    for (const hubId of foreign) {
      await this.#options.audit.write(handle, {
        code: 'auth.hub_boundary.crossed',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'HUB', id: hubId },
        responsibleHubId: hubId,
        relatedIds: { operation_id: operation },
      });
    }
  }

  #requireStaff(authorized: AuthorizedRequest): void {
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
  }

  #requireKey(key: string): void {
    if (!isIdempotencyKey(key)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
  }

  async #begin(
    handle: TransactionHandle,
    scope: {
      readonly principalType: 'STAFF';
      readonly principalId: string;
      readonly operationId: string;
      readonly key: string;
    },
    fingerprint: string,
  ): Promise<TermsChangeAnswer | undefined> {
    const begun = await this.#options.idempotency.begin(handle, scope, fingerprint);
    if (begun.outcome === 'REPLAY') {
      return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as TermsChangeAnswer;
    }
    if (begun.outcome === 'CONFLICT') {
      throw ApiException.of(
        ErrorCode.IdempotencyKeyConflict,
        'That Idempotency-Key was used with a different request',
      );
    }
    if (begun.outcome !== 'NEW')
      throw new Error('An idempotency record of this command is stranded');
    return undefined;
  }

  async #complete(
    handle: TransactionHandle,
    scope: {
      readonly principalType: 'STAFF';
      readonly principalId: string;
      readonly operationId: string;
      readonly key: string;
    },
    status: number,
    answer: TermsChangeAnswer,
  ): Promise<void> {
    await this.#options.idempotency.complete(handle, scope, {
      status,
      body: new TextEncoder().encode(JSON.stringify(answer)),
    });
  }

  /** What the database refused of a recorded agreement, as the answer the contract names. */
  #agreementRefusal(error: unknown): ApiException | undefined {
    if (serverErrorIn(error)?.code === '42501') {
      return ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const rule = guardRuleIn(error);
    switch (guardReasonIn(error)) {
      case 'STATE_CONFLICT':
        return ApiException.of(
          ErrorCode.StateConflict,
          'The agreement cannot be recorded in this state',
          rule === undefined ? undefined : { rule },
        );
      case 'VALIDATION_FAILED':
        return invalid('/recipient_amount', rule ?? 'invalid');
      default:
        return undefined;
    }
  }

  /** What the database refused, as the answer the contract names. */
  #refusal(error: unknown): ApiException | undefined {
    if (serverErrorIn(error)?.code === '42501') {
      return ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const rule = guardRuleIn(error);
    switch (guardReasonIn(error)) {
      case 'STATE_CONFLICT':
        return ApiException.of(
          ErrorCode.StateConflict,
          'The change cannot be made in this state',
          rule === undefined ? undefined : { rule },
        );
      case 'SELF_APPROVAL_FORBIDDEN':
        return ApiException.of(
          ErrorCode.SelfApprovalForbidden,
          'The approver of a change is not its requester',
          rule === undefined ? undefined : { rule },
        );
      case 'NOTIFICATION_FAILED':
        return ApiException.of(
          ErrorCode.NotificationFailed,
          'A notice that this change needs cannot be written, so nothing was changed',
          rule === undefined ? undefined : { rule },
        );
      case 'VALIDATION_FAILED':
        return invalid('/location', rule ?? 'invalid');
      default:
        return undefined;
    }
  }
}
