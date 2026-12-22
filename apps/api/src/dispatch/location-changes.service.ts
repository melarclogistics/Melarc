import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import { maskPhoneNumbers } from '../platform/audit/phone-in-text.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import type { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import { routeOf } from '../pricing/order-pricing.js';
import {
  beginCommand,
  completeCommand,
  dayOf,
  invalid,
  notFound,
  refusalOfPlan,
  screenedText,
} from './delivery-run-commands.js';
import type { LOCATION_DECISIONS } from './location-change-schemas.js';

const DECIDE = 'decideDeliveryLocationChange';
const ETAG_DOMAIN = 'melarc.location-change-etag.v1';

export interface LocationDecisionBody {
  readonly request_id: string;
  readonly decision: (typeof LOCATION_DECISIONS)[number];
  readonly note?: string;
}

export interface LocationChangeView {
  readonly id: string;
  readonly requested_by: string;
  readonly recorded_by_type: string;
  readonly recorded_at: string;
  readonly original: Readonly<Record<string, unknown>>;
  readonly requested: Readonly<Record<string, unknown>>;
  readonly note: string | null;
  readonly attempt_id: string | null;
  readonly agreement: {
    readonly agreed_by: string;
    readonly route_workable: boolean | null;
    readonly service_date: string;
    readonly applied: boolean;
  } | null;
  readonly decision: string | null;
  readonly decided_at: string | null;
  readonly decided_by_type: string | null;
  readonly decision_note: string | null;
}

/** What an officer does next where the recipient's correction cannot take a requested place (each rule is the database's). */
export const NEXT_ACTION_OF_BLOCKER: Readonly<Record<string, string>> = {
  needs_terms_change: 'REQUEST_TERMS_CHANGE',
  order_progressed: 'SETTLE_THE_PAYMENT_FIRST',
  order_dispatched: 'HANDLE_AT_NEXT_STOP',
  held: 'RESOLVE_THE_HOLD',
  correction_open: 'DECIDE_THE_OPEN_CHANGE',
  order_not_confirmed: 'AMEND_THE_ORDER',
  lane_not_supported: 'NONE',
};

export interface LocationChangesOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly configuration: Pick<ConfigurationReader, 'forHub'>;
}

interface Row {
  readonly out_id: string;
  readonly out_requested_by: string;
  readonly out_recorded_by_type: string;
  readonly out_recorded_at: string | Date;
  readonly out_original: Record<string, unknown> | string;
  readonly out_requested: Record<string, unknown> | string;
  readonly out_note: string | null;
  readonly out_decision: string | null;
  readonly out_decided_at: string | Date | null;
  readonly out_decided_by_type: string | null;
  readonly out_decision_note: string | null;
  readonly out_attempt: string | null;
  readonly out_agreed_by: string | null;
  readonly out_route_workable: boolean | null;
  readonly out_service_date: string | Date | null;
  readonly out_agreement_applied: boolean | null;
  readonly out_hub: string;
}

/**
 * An officer's words (Batch 11, the review of Batch 10, finding 08): a telephone number typed into a place or a note of a request is masked to its last three digits, by the rule the staff lists of the dispatch
 * family already apply to a person's words (`maskPhoneNumbers`). **It is a projection of the answer and nothing else**: what is stored, the zone a requested place resolves to, a decision's own reading of the request
 * and the `ETag` (the identifiers and decisions of the requests) are made of the whole words, and the rider that holds the call is given the words it was told. A place keeps every member and each member its type: only
 * its `address` and `landmark` are words.
 */
const maskedPlace = (place: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(place).map(([member, value]) => [
      member,
      (member === 'address' || member === 'landmark') && typeof value === 'string'
        ? maskPhoneNumbers(value)
        : value,
    ]),
  );
const maskedForStaff = (view: LocationChangeView): LocationChangeView => ({
  ...view,
  original: maskedPlace(view.original),
  requested: maskedPlace(view.requested),
  note: view.note === null ? null : maskPhoneNumbers(view.note),
  decision_note: view.decision_note === null ? null : maskPhoneNumbers(view.decision_note),
});

/** The answer of a decision (openapi.yaml `decideDeliveryLocationChange`). */
export interface LocationDecisionAnswer {
  readonly confirmation_state: string | null;
  readonly request: LocationChangeView;
}

/**
 * The answer of a decision as an officer is told it, **whether it is a first answer or a stored one given back to a retry**: the request shown as the list shows it to an officer (only an officer decides). An answer an
 * earlier build stored holds the whole words, so the retry's door applies this too (Batch 12, finding E). Idempotent: the words of an answer already masked are masked again to the same.
 */
const toldToOfficer = (answer: LocationDecisionAnswer): LocationDecisionAnswer => ({
  ...answer,
  request: maskedForStaff(answer.request),
});

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();
const place = (value: Record<string, unknown> | string): Record<string, unknown> =>
  typeof value === 'string' ? (JSON.parse(value) as Record<string, unknown>) : value;

/**
 * The requests of a different place for a parcel (openapi.yaml `listDeliveryLocationChanges`, `decideDeliveryLocationChange`; SLICE-002, task B5 and the Batch 5 correction). **The database judges and
 * writes** (migration 0221): the decision by the recipient's correction where that can take the place, else the next authorised action (the terms change, whose approval of exactly the requested
 * place honours what was agreed). Nothing moves a destination outside those controls, and the delivery code's destination never moves.
 */
export class LocationChanges {
  readonly #options: LocationChangesOptions;

  constructor(options: LocationChangesOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
  ): Promise<{
    readonly body: { readonly items: readonly LocationChangeView[] };
    readonly etag: string;
  }> {
    const kind = authorized.session.principalType;
    if (kind !== 'STAFF' && kind !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId)) throw notFound();
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const read = await this.#read(handle, orderId.toLowerCase(), kind === 'RIDER');
      // An officer reads the words masked; the rider that holds the call reads them as they were told to it. The `ETag` is the same for both.
      return {
        body: { items: kind === 'RIDER' ? read.items : read.items.map(maskedForStaff) },
        etag: read.etag,
      };
    });
  }

  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    request: {
      readonly body: LocationDecisionBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<LocationDecisionAnswer> {
    const { runner, audit, idempotency, configuration } = this.#options;
    // A rider holds the call's key and not the standing: it records what was asked and agreed, and an officer decides.
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.InsufficientAuthority, 'A change of place is decided by Ops');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (request.ifMatch === undefined || request.ifMatch.trim() === '') {
      throw invalid('header', 'If-Match', 'required');
    }
    if (!isUuid(orderId)) throw notFound();
    const order = orderId.toLowerCase();
    const { body } = request;
    const note = screenedText(body.note, '/note') ?? null;
    // The zone the requested place resolves to, resolved by the server before the act.
    const asked = await runner.mutate(authorized, correlationId, (handle) =>
      this.#read(handle, order, false),
    );
    const wanted = asked.items.find((each) => each.id === body.request_id.toLowerCase());
    if (wanted === undefined) throw notFound();
    const config = await configuration.forHub(asked.hub);
    const route = routeOf(config, {
      address: typeof wanted.requested.address === 'string' ? wanted.requested.address : '',
      ...(typeof wanted.requested.landmark === 'string'
        ? { landmark: wanted.requested.landmark }
        : {}),
    });
    const zone = route.kind === 'RESOLVED' ? route.zone.id : null;
    return runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: 'STAFF',
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: DECIDE,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<LocationDecisionAnswer>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) return toldToOfficer(replay);
      const current = await this.#read(handle, order, false);
      if (request.ifMatch !== current.etag) {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'The requests have changed: read them again',
          {
            rule: 'etag_mismatch',
          },
        );
      }
      let decided:
        { out_state: string | null; out_blocker: string | null; out_hub: string } | undefined;
      try {
        const result = await transactionOf(handle).execute(sql`
          select out_state, out_blocker, out_hub from melarc.decide_location_change(
            ${order}::uuid, ${body.request_id.toLowerCase()}::uuid, ${body.decision}, ${note}, ${zone}::uuid)`);
        decided = result.rows[0] as unknown as typeof decided;
      } catch (error) {
        throw refusalOfPlan(error, [], '/request_id');
      }
      if (decided === undefined) throw new Error('The decision gave no answer');
      if (decided.out_blocker !== null) {
        throw ApiException.of(ErrorCode.StateConflict, 'The place cannot be applied here', {
          rule: decided.out_blocker,
          next_action: NEXT_ACTION_OF_BLOCKER[decided.out_blocker] ?? 'NONE',
        });
      }
      const after = await this.#read(handle, order, false);
      const written = after.items.find((each) => each.id === body.request_id.toLowerCase());
      if (written === undefined) throw new Error('A decided request cannot be read back');
      await audit.write(handle, {
        code:
          body.decision === 'ACCEPT'
            ? 'dispatch.location_change.applied'
            : 'dispatch.location_change.declined',
        enhanced: false,
        outcome: 'SUCCEEDED',
        ...(note === null ? {} : { note }),
        object: { type: 'Order', id: order },
        responsibleHubId: decided.out_hub,
        relatedIds: { location_change_request_id: written.id },
        detail: { decision: body.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED' },
      });
      // The answer shows the request as the list shows it to an officer (only an officer decides); the zone was resolved from the stored words above.
      const answer = toldToOfficer({ confirmation_state: decided.out_state, request: written });
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }

  async #read(
    handle: TransactionHandle,
    orderId: string,
    forRider: boolean,
  ): Promise<{
    readonly items: readonly LocationChangeView[];
    readonly etag: string;
    readonly hub: string;
  }> {
    let rows: Row[];
    try {
      const result = await transactionOf(handle).execute(
        sql`select * from melarc.list_location_changes(${orderId}::uuid)`,
      );
      rows = result.rows as unknown as Row[];
    } catch (error) {
      throw refusalOfPlan(error, [], '/order');
    }
    const items = rows.map((row): LocationChangeView => ({
      id: row.out_id,
      requested_by: row.out_requested_by,
      recorded_by_type: row.out_recorded_by_type,
      recorded_at: instant(row.out_recorded_at),
      original: place(row.out_original),
      requested: place(row.out_requested),
      note: row.out_note,
      attempt_id: row.out_attempt,
      agreement:
        row.out_agreed_by === null || row.out_service_date === null
          ? null
          : {
              agreed_by: row.out_agreed_by,
              route_workable: row.out_route_workable,
              service_date: dayOf(row.out_service_date),
              applied: row.out_agreement_applied === true,
            },
      decision: row.out_decision,
      decided_at: row.out_decided_at === null ? null : instant(row.out_decided_at),
      decided_by_type: row.out_decided_by_type,
      // An officer's words about a decision are an officer's business: the rider is not told them.
      decision_note: forRider ? null : row.out_decision_note,
    }));
    const digest = createHash('sha256')
      .update(JSON.stringify([ETAG_DOMAIN, orderId, items.map((item) => [item.id, item.decision])]))
      .digest('hex');
    return { items, etag: `"${digest}"`, hub: rows[0]?.out_hub ?? '' };
  }
}
