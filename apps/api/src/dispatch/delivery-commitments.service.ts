import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import { auditReconciliation } from '../platform/audit/audit-reconciliation.js';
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
import {
  beginCommand,
  completeCommand,
  dayOf,
  invalid,
  notFound,
  refusalOfPlan,
} from './delivery-run-commands.js';
import type {
  COMMITMENT_REVISION_REASONS,
  COMMITMENT_REVISION_PARTIES,
} from './delivery-commitment-schemas.js';

const REVISE = 'reviseDeliveryCommitment';
const REVISE_MANY = 'reviseDeliveryCommitments';

/** The next authorised act where a promise cannot be revised to a day (each rule is the database's), so that a refusal never stops at a word like `price_would_change`. */
export const NEXT_ACTION_OF_RULE: Readonly<Record<string, string>> = {
  price_would_change: 'REQUEST_REPRICING',
  window_unset: 'SET_THE_WINDOW',
  window_invalid: 'SET_THE_WINDOW',
  beyond_window: 'VENDOR_AGREEMENT_AND_SENIOR_EXTENSION',
  not_before_dispatch: 'HANDLE_AT_NEXT_STOP',
  run_not_draft: 'HANDLE_AT_NEXT_STOP',
  held: 'RESOLVE_THE_HOLD',
  held_through: 'CHOOSE_A_LATER_DAY',
  service_days_unknown: 'SET_THE_SERVICE_DAYS',
  stop_moved: 'READ_IT_AGAIN',
  etag_mismatch: 'READ_IT_AGAIN',
  not_an_operating_day: 'CHOOSE_A_SERVICE_DAY',
  past: 'CHOOSE_A_LATER_DAY',
};

const withNextAction = (error: unknown): unknown => {
  if (!(error instanceof ApiException)) return error;
  const rule = error.details?.rule;
  const next = typeof rule === 'string' ? NEXT_ACTION_OF_RULE[rule] : undefined;
  return next === undefined
    ? error
    : new ApiException(
        error.code,
        error.getStatus(),
        error.message,
        { ...error.details, next_action: next },
        error.headers,
      );
};

export interface BulkRevisionBody {
  readonly committed_date: string;
  readonly change_reason_code?: DeliveryCommitmentRevisionBody['change_reason_code'];
  readonly requested_by_party: DeliveryCommitmentRevisionBody['requested_by_party'];
  readonly items: readonly { readonly order_id: string; readonly if_match: string }[];
}

export interface BulkRevisionResult {
  readonly order_id: string;
  readonly status: 'REVISED' | 'REFUSED';
  readonly confirmation_reset?: boolean;
  readonly etag?: string;
  readonly code?: string;
  readonly rule?: string;
  readonly next_action?: string;
}
const ETAG_DOMAIN = 'melarc.delivery-commitment-etag.v1';

export interface DeliveryCommitmentRevisionBody {
  readonly committed_date: string;
  readonly change_reason_code?: (typeof COMMITMENT_REVISION_REASONS)[number];
  readonly requested_by_party: (typeof COMMITMENT_REVISION_PARTIES)[number];
}

export interface DeliveryCommitmentView {
  readonly id: string;
  readonly sequence: number;
  readonly default_date: string;
  readonly requested_date: string | null;
  readonly committed_date: string;
  readonly change_reason_code: string | null;
  readonly requested_by_party: string | null;
  readonly approved_by_staff_id: string | null;
  readonly created_at: string;
  readonly superseded_at: string | null;
}

export interface DeliveryCommitmentList {
  readonly items: readonly DeliveryCommitmentView[];
  readonly next_page_token: null;
}

export interface DeliveryCommitmentRevised {
  readonly commitment: DeliveryCommitmentView;
  readonly previous_committed_date: string;
  readonly original_committed_date: string;
  readonly confirmation_reset: boolean;
}

export interface DeliveryCommitmentsOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
}

interface CommitmentRow {
  readonly out_id: string;
  readonly out_sequence: number;
  readonly out_default_date: string | Date;
  readonly out_requested_date: string | Date | null;
  readonly out_committed_date: string | Date;
  readonly out_reason: string | null;
  readonly out_party: string | null;
  readonly out_approved_by: string | null;
  readonly out_created_at: string | Date;
  readonly out_superseded_at: string | Date | null;
  readonly out_hub: string;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** The version of an order's promise: opaque, new with every revision (the current row is the one that was never superseded). */
export const commitmentEtagOf = (currentId: string): string =>
  `"${createHash('sha256').update(`${ETAG_DOMAIN}:${currentId}`).digest('hex')}"`;

/**
 * The promise of an order (openapi.yaml `reviseDeliveryCommitment`, `listDeliveryCommitments`; SLICE-002, task B5; D-02-17, D-02-19, D-02-41; R2 section 2.2). **The database judges the date and writes the
 * revision** (migration 0219): the verdict is the rule a routine reschedule on a call is judged by, so an officer does by hand what the rule does and nothing wider; this authorises, takes the order's
 * version (`If-Match`) and the retry under its key, records the act and what it reset, and answers. **Nothing here moves a price or a place**: a date that changes the price goes through the order-terms
 * change. Ops Staff, Senior Ops and the Platform Admin hold the key (migration 0223).
 */
export class DeliveryCommitments {
  readonly #options: DeliveryCommitmentsOptions;

  constructor(options: DeliveryCommitmentsOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    pageToken: string | undefined,
  ): Promise<{ readonly body: DeliveryCommitmentList; readonly etag: string }> {
    const kind = authorized.session.principalType;
    if (pageToken !== undefined) throw invalid('body', '/page_token', 'no_more_pages');
    if (!isUuid(orderId)) throw notFound();
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const listed = await this.#read(handle, orderId.toLowerCase(), kind !== 'STAFF');
      return { body: { items: listed.items, next_page_token: null }, etag: listed.etag };
    });
  }

  async revise(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    request: {
      readonly body: DeliveryCommitmentRevisionBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<{ readonly body: DeliveryCommitmentRevised; readonly etag: string }> {
    const { runner, audit, idempotency } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    // The reason is the first thing a revision is asked for: a body that names none says so by its own code (the contract does not require the property, so that this is the answer).
    if (request.body.change_reason_code === undefined) {
      throw ApiException.of(
        ErrorCode.CommitmentReasonRequired,
        'A revision names the reason it is made for',
      );
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (request.ifMatch === undefined || request.ifMatch.trim() === '') {
      throw invalid('header', 'If-Match', 'required');
    }
    if (!isUuid(orderId)) throw notFound();
    const { body } = request;
    const reason = request.body.change_reason_code;
    const order = orderId.toLowerCase();
    return runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: 'STAFF',
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: REVISE,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<{
        readonly commitment_id: string;
        readonly reset: boolean;
      }>(idempotency, handle, scope, request.fingerprint);
      const answered = async (commitmentId: string, reset: boolean) => {
        const listed = await this.#read(handle, order, false);
        const found = listed.items.find((each) => each.id === commitmentId);
        const before = listed.items.find((each) => each.sequence === (found?.sequence ?? 0) - 1);
        const first = listed.items.find((each) => each.sequence === 1);
        if (found === undefined || before === undefined || first === undefined) {
          throw new Error('A promise that was revised could not be read');
        }
        return {
          body: {
            commitment: found,
            previous_committed_date: before.committed_date,
            original_committed_date: first.committed_date,
            confirmation_reset: reset,
          },
          etag: listed.etag,
        };
      };
      // A retry is told what the first request was told, the promise as it is read now.
      if (replay !== undefined) return answered(replay.commitment_id, replay.reset);

      const read = await this.#read(handle, order, false);
      const current = read.items.find((each) => each.superseded_at === null);
      if (current === undefined) {
        throw ApiException.of(ErrorCode.StateConflict, 'The order holds no promise to revise', {
          rule: 'no_commitment',
        });
      }
      if (request.ifMatch !== read.etag) {
        throw ApiException.of(ErrorCode.StateConflict, 'The promise has changed: read it again', {
          rule: 'etag_mismatch',
          next_action: 'READ_IT_AGAIN',
        });
      }
      let written:
        | {
            out_commitment: string;
            out_sequence: number;
            out_reset: boolean;
            out_hub: string;
            out_returned: boolean;
            out_cleared: boolean;
          }
        | undefined;
      try {
        const result = await transactionOf(handle).execute(sql`
          select out_commitment, out_sequence, out_reset, out_hub, out_returned, out_cleared
            from melarc.revise_delivery_commitment(${order}::uuid, ${body.committed_date}::date, ${reason}, ${body.requested_by_party}, ${current.id}::uuid)`);
        written = result.rows[0] as unknown as typeof written;
      } catch (error) {
        throw withNextAction(refusalOfPlan(error, [], '/committed_date'));
      }
      if (written === undefined) throw new Error('The revision gave no answer');
      const answer = await answered(written.out_commitment, written.out_reset);
      await audit.write(handle, {
        code: 'dispatch.commitment.revised',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'Order', id: order },
        responsibleHubId: written.out_hub,
        relatedIds: { delivery_commitment_id: written.out_commitment },
        detail: {
          trigger: 'OPS',
          sequence: written.out_sequence,
          change_reason_code: reason,
          requested_by_party: body.requested_by_party,
          previous_committed_date: answer.body.previous_committed_date,
          committed_date: answer.body.commitment.committed_date,
          original_committed_date: answer.body.original_committed_date,
          confirmation_reset: written.out_reset,
        },
      });
      await auditReconciliation(
        audit,
        handle,
        { id: order, hubId: written.out_hub },
        'COMMITMENT_REVISION',
        {
          confirmation_reset: written.out_reset,
          order_returned: written.out_returned,
          order_cleared: written.out_cleared,
        },
      );
      await completeCommand(idempotency, handle, scope, 201, {
        commitment_id: written.out_commitment,
        reset: written.out_reset,
      });
      return answer;
    });
  }

  /**
   * `reviseDeliveryCommitments`: several parcels, one reason, **each judged on its own day, rules and version and committed on its own** by the single revision: a refusal names its parcel and leaves the
   * others done. A retry of the whole request is each item's retry: nothing is revised twice. **The key belongs to the whole request**: it is recorded first with the request's fingerprint, so that the same
   * key with another body is refused before any parcel is touched, and the same request again runs its items' retries (also after an interruption part way).
   */
  async reviseMany(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: BulkRevisionBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<{ readonly results: readonly BulkRevisionResult[] }> {
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const { body } = request;
    const orders = body.items.map((item) => item.order_id.toLowerCase());
    if (new Set(orders).size !== orders.length) throw invalid('body', '/items', 'duplicate_order');
    const { runner, idempotency } = this.#options;
    await runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: 'STAFF',
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: REVISE_MANY,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<unknown>(idempotency, handle, scope, request.fingerprint);
      if (replay === undefined) await completeCommand(idempotency, handle, scope, 200, {});
    });
    const results: BulkRevisionResult[] = [];
    for (const item of body.items) {
      const order = item.order_id.toLowerCase();
      const single = {
        committed_date: body.committed_date,
        ...(body.change_reason_code === undefined
          ? {}
          : { change_reason_code: body.change_reason_code }),
        requested_by_party: body.requested_by_party,
      };
      const digest = createHash('sha256')
        .update(JSON.stringify([order, single, item.if_match]))
        .digest('hex');
      try {
        const done = await this.revise(authorized, correlationId, order, {
          body: single,
          ifMatch: item.if_match,
          idempotencyKey: createHash('sha256')
            .update(`${request.idempotencyKey}:${order}`)
            .digest('hex'),
          fingerprint: digest,
        });
        results.push({
          order_id: order,
          status: 'REVISED',
          confirmation_reset: done.body.confirmation_reset,
          etag: done.etag,
        });
      } catch (error) {
        if (!(error instanceof ApiException)) throw error;
        const rule = error.details?.rule;
        const next = error.details?.next_action;
        results.push({
          order_id: order,
          status: 'REFUSED',
          code: error.code,
          ...(typeof rule === 'string' ? { rule } : {}),
          ...(typeof next === 'string' ? { next_action: next } : {}),
        });
      }
    }
    return { results };
  }

  async #read(
    handle: TransactionHandle,
    orderId: string,
    withoutApprover: boolean,
  ): Promise<{ readonly items: readonly DeliveryCommitmentView[]; readonly etag: string }> {
    let rows: CommitmentRow[];
    try {
      const result = await transactionOf(handle).execute(
        sql`select * from melarc.list_delivery_commitments(${orderId}::uuid)`,
      );
      rows = result.rows as unknown as CommitmentRow[];
    } catch (error) {
      throw refusalOfPlan(error, [], '/order');
    }
    const items = rows.map((row): DeliveryCommitmentView => ({
      id: row.out_id,
      sequence: row.out_sequence,
      default_date: dayOf(row.out_default_date),
      requested_date: row.out_requested_date === null ? null : dayOf(row.out_requested_date),
      committed_date: dayOf(row.out_committed_date),
      change_reason_code: row.out_reason,
      requested_by_party: row.out_party,
      // The officer who approved is an officer's business: neither a rider nor a Vendor is told who.
      approved_by_staff_id: withoutApprover ? null : row.out_approved_by,
      created_at: instant(row.out_created_at),
      superseded_at: row.out_superseded_at === null ? null : instant(row.out_superseded_at),
    }));
    // An order with no promise (it was made before promises were kept) has an empty history and a version of its own.
    const current = items.find((each) => each.superseded_at === null);
    return { items, etag: commitmentEtagOf(current?.id ?? 'none') };
  }
}
