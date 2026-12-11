import { sql, type SQL } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import {
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { guardReasonIn, guardRuleIn } from '../platform/database/database-failures.js';
import { createScopeProbe } from '../platform/database/scope-probe.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { deliveryCardOf, type DeliveryCardRow, type DeliveryCardView } from './delivery-card.js';
import { PRE_DISPATCH_OUTCOMES } from './recipient-contact-attempt.schema.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';

const OPERATION = 'recordConfirmationAttempt';
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;
/** The states a list may be asked for: `MAX_ATTEMPTS_REACHED` is not offered, because no transition enters it (state-machines.md section 11). */
const LISTED_STATES = RECIPIENT_CONFIRMATION_STATES.filter(
  (state) => state !== 'MAX_ATTEMPTS_REACHED',
);

export interface RecipientConfirmationsOptions {
  readonly runner: Pick<OperationRunner, 'read' | 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
}

export interface RecipientConfirmationListFilter {
  readonly states?: readonly string[];
  readonly deliveryRunId?: string;
  readonly escalated?: string;
  readonly hubId?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

/** openapi.yaml `ConfirmationAttempt`, as the contract has validated it. */
export interface ConfirmationAttemptBody {
  readonly outcome: string;
  readonly reason_code?: string;
  readonly refined_location_note?: string;
  readonly corrected_address?: Readonly<Record<string, unknown>>;
  readonly note?: string;
}

/** One attempt of `RecipientConfirmation.confirmation_attempts`. */
export interface ConfirmationAttemptView {
  readonly attempted_at: string;
  readonly actor_id: string;
  readonly performed_by_actor_type: 'RIDER' | 'OPS';
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly reason_label: string | null;
  readonly note?: string;
}

/** openapi.yaml `RecipientConfirmation`. */
export interface RecipientConfirmationView {
  readonly order_id: string;
  readonly state: string;
  readonly confirmation_attempts: readonly ConfirmationAttemptView[];
  readonly refined_location_note: string | null;
  readonly escalated_at: string | null;
}

/** openapi.yaml `RecipientConfirmationItem`. */
export interface RecipientConfirmationItemView {
  readonly order_id: string;
  readonly state: string;
  readonly escalated_at: string | null;
  readonly last_outcome: string | null;
  readonly last_attempted_at: string | null;
  readonly last_attempted_by: 'RIDER' | 'OPS' | null;
  readonly last_reason_code: string | null;
  readonly last_reason_label: string | null;
  readonly delivery_run_id: string | null;
  readonly delivery_stop_id: string | null;
  readonly card: DeliveryCardView;
}

export interface RecipientConfirmationPage {
  readonly items: readonly RecipientConfirmationItemView[];
  readonly next_page_token: string | null;
}

interface ConfirmationRow {
  readonly id: string;
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly state: string;
  readonly refined_location_note: string | null;
  readonly escalated_at: string | Date | null;
  readonly created_at_text: string;
}

interface AttemptRow {
  readonly order_id: string;
  readonly performed_at: string | Date;
  readonly performed_by: string;
  readonly performed_by_actor_type: 'RIDER' | 'OPS';
  readonly pre_dispatch_outcome: string;
  readonly reason_snapshot: { readonly reason_code?: string; readonly label?: string } | null;
  readonly note: string | null;
}

/** A row of `melarc.record_recipient_call` (migration 0177). */
interface CallRow {
  readonly attempt_id: string;
  readonly previous_state: string;
  readonly confirmation_state: string;
  readonly order_state: string;
  readonly request_id: string | null;
  readonly actor_type: 'RIDER' | 'OPS';
  readonly reason_label: string | null;
  readonly hub_id: string;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

const CONFIRMATION_COLUMNS = sql`c.id, c.order_id, c.responsible_hub_id, c.state, c.refined_location_note, c.escalated_at, c.created_at::text as created_at_text`;

function invalid(
  location: 'query' | 'body' | 'header',
  pointer: string,
  rule: string,
): ApiException {
  return new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });
}

const notFound = (): ApiException => ApiException.of(ErrorCode.NotFound, 'Not found');

/** The order's hub, read through the probe policy of migration 0112, for a staff member's miss: another hub's order is told as such. */
const orderProbe = createScopeProbe({ order: { schema: 'public', table: 'order' } });

function attemptViewOf(row: AttemptRow): ConfirmationAttemptView {
  const reason = row.reason_snapshot;
  return {
    attempted_at: instant(row.performed_at),
    actor_id: row.performed_by,
    performed_by_actor_type: row.performed_by_actor_type,
    outcome: row.pre_dispatch_outcome,
    reason_code: reason?.reason_code ?? null,
    reason_label: reason?.label ?? null,
    ...(row.note === null ? {} : { note: row.note }),
  };
}

/** What the caller said, judged before anything is read: the rules the database holds too, told as the contract names them. */
function judgedBody(body: ConfirmationAttemptBody): void {
  if (!(PRE_DISPATCH_OUTCOMES as readonly string[]).includes(body.outcome)) {
    throw invalid('body', '/outcome', 'enum');
  }
  const reason = body.reason_code?.trim() ?? '';
  if (body.outcome === 'unreachable' && reason === '') {
    throw ApiException.of(
      ErrorCode.ReasonRequired,
      'A call that did not reach the recipient says why',
      {
        rule: 'reason_required',
      },
    );
  }
  if (body.outcome !== 'unreachable' && body.reason_code !== undefined) {
    throw invalid('body', '/reason_code', 'reason_not_carried');
  }
  if (body.outcome === 'address_correction' && body.corrected_address === undefined) {
    throw invalid('body', '/corrected_address', 'corrected_address_required');
  }
  if (body.outcome !== 'address_correction' && body.corrected_address !== undefined) {
    throw invalid('body', '/corrected_address', 'corrected_address_not_carried');
  }
  for (const [pointer, text] of [
    ['/note', body.note],
    ['/refined_location_note', body.refined_location_note],
  ] as const) {
    if (text !== undefined && text.trim() !== '') {
      const rule = noteRefusal(text);
      if (rule !== undefined) throw invalid('body', pointer, rule);
    }
  }
}

/** A call the database refused, told as the contract names it. Nothing more is asked of the database: the statement failed inside the act's transaction, which is aborted. */
function refusalOfCall(error: unknown): unknown {
  const reason = guardReasonIn(error);
  const rule = guardRuleIn(error);
  const details = rule === undefined ? undefined : { rule };
  switch (reason) {
    case 'NOT_FOUND':
      return notFound();
    case 'STATE_CONFLICT':
      return ApiException.of(ErrorCode.StateConflict, 'The call cannot be recorded now', details);
    case 'REASON_REQUIRED':
      return ApiException.of(ErrorCode.ReasonRequired, 'A reason is required', details);
    case 'REASON_NOT_VALID_FOR_CHECKPOINT':
    case 'REASON_NOT_ACTIVE':
      // The function read the catalogue first; the attempt's guard repeats it at the write, so a reason retired between the two is told as the same one.
      return ApiException.of(
        ErrorCode.ReasonNotValidForCheckpoint,
        'That reason is not one of a call before dispatch',
        { rule: 'reason_checkpoint' },
      );
    case 'VALIDATION_FAILED':
      return invalid(
        'body',
        rule === 'corrected_address_required' || rule === 'corrected_address_not_carried'
          ? '/corrected_address'
          : rule === 'reason_not_carried'
            ? '/reason_code'
            : '/outcome',
        rule ?? 'invalid',
      );
    default:
      return error;
  }
}

/**
 * `listRecipientConfirmations`, `getRecipientConfirmation` and `recordConfirmationAttempt` (SLICE-002, task B1; openapi.yaml; state-machines.md
 * section 11; feature recipient-confirmation, `AC-SLICE-002-02`, `-03`, `-21`, `-23`, `-25`; the Product Owner's rulings of 6 and 7 December 2026).
 *
 * - **One record, whoever calls** (state-machines.md 11.2): the reads are filters of the same confirmations, and the call writes the same record
 *   for the rider and for Ops. **The scope is row-level security** (migration 0172): staff read the confirmations of the hubs of the grant under a
 *   key of the dispatch domain; a rider those of the orders on the stops of a run assigned to it, a draft included (`melarc.rider_holds_call`),
 *   while the run itself stays unreadable to it until it is dispatched, so the run and the stop are named to a rider only then.
 * - **The call card** (`DeliveryCard`) is the database's reader's (`melarc.delivery_cards`), read live from the order: never the price.
 * - **The call** is one act of the database (`melarc.record_recipient_call`), which judges the caller, writes the attempt, the record, the landmark
 *   on the order's stop and the location-change request of an address correction, and clears the order for dispatch where the call confirmed it
 *   and it is commercially cleared. **A retry is not a second call**: the `Idempotency-Key` replays the answer, and the same key for another
 *   order or body is `IDEMPOTENCY_KEY_CONFLICT`. Every call writes `dispatch.confirmation.attempted`, and a confirmation also
 *   `dispatch.confirmation.confirmed`, on the order, with no number dialled in either (the ledger keeps no destination: the number is on the
 *   attempt). **The Vendor's notice is B3's**: nothing here tells the Vendor.
 * - **An authorised staff read outside the actor's own hub is audited, without contents** (`auth.hub_boundary.crossed`), as the other reads are.
 */
export class RecipientConfirmationsService {
  readonly #options: RecipientConfirmationsOptions;

  constructor(options: RecipientConfirmationsOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: RecipientConfirmationListFilter,
  ): Promise<RecipientConfirmationPage> {
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw invalid('query', '/page_size', 'range');
    }
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined) {
      throw invalid('query', '/page_token', 'format');
    }
    const states = filter.states ?? [];
    for (const state of states) {
      if (!(LISTED_STATES as readonly string[]).includes(state)) {
        throw invalid('query', '/state', 'enum');
      }
    }
    if (filter.deliveryRunId !== undefined && !isUuid(filter.deliveryRunId)) {
      throw invalid('query', '/delivery_run_id', 'format');
    }
    if (
      filter.escalated !== undefined &&
      filter.escalated !== 'true' &&
      filter.escalated !== 'false'
    ) {
      throw invalid('query', '/escalated', 'type');
    }
    if (filter.hubId !== undefined && !isUuid(filter.hubId)) {
      throw invalid('query', '/hub_id', 'format');
    }
    // A hub the staff session's grant does not reach is an empty page and no statement (task A1, AC-HUBF-05), as on every work list.
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null };
    }
    const criteria: SQL[] = [sql`true`];
    if (states.length > 0) {
      criteria.push(sql`c.state = any(${`{${states.join(',')}}`}::text[])`);
    }
    if (filter.escalated !== undefined) {
      criteria.push(
        filter.escalated === 'true' ? sql`c.escalated_at is not null` : sql`c.escalated_at is null`,
      );
    }
    if (filter.hubId !== undefined) {
      criteria.push(sql`c.responsible_hub_id = ${filter.hubId}::uuid`);
    }
    if (filter.deliveryRunId !== undefined) {
      criteria.push(sql`exists (select 1 from delivery_stop as s
                                 where s.order_id = c.order_id and s.released_at is null
                                   and s.delivery_run_id = ${filter.deliveryRunId}::uuid)`);
    }
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const found = await tx.execute(sql`
          select ${CONFIRMATION_COLUMNS} from recipient_confirmation as c
           where ${sql.join(criteria, sql` and `)}
             and (${afterMoment}::timestamptz is null or (c.created_at, c.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
           order by c.created_at, c.id
           limit ${size + 1}`);
        const read = found.rows as unknown as ConfirmationRow[];
        const page = read.slice(0, size);
        await this.#auditForeignHubs(handle, authorized, page, 'listRecipientConfirmations');
        const items = await this.#itemsOf(handle, page);
        const last = page.at(-1);
        return {
          items,
          next_page_token:
            read.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.created_at_text, id: last.id })
              : null,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async get(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
  ): Promise<RecipientConfirmationView> {
    // The contract has judged the path's id a UUID before this runs; anything else matches no record.
    if (!isUuid(orderId)) throw notFound();
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const view = await this.#confirmationOf(handle, orderId);
        if (view === undefined) {
          if (authorized.session.principalType === 'STAFF') {
            const hub = await orderProbe(tx, 'order', orderId);
            if (hub !== undefined && !scopeIncludesHub(authorized.scope, hub)) {
              throw ApiException.of(ErrorCode.HubScopeViolation, 'The record is outside your hubs');
            }
          }
          throw notFound();
        }
        await this.#auditForeignHubs(
          handle,
          authorized,
          [{ order_id: orderId, responsible_hub_id: view.hub }],
          undefined,
        );
        return view.confirmation;
      },
      ONE_SNAPSHOT,
    );
  }

  async record(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    request: {
      readonly body: ConfirmationAttemptBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<RecipientConfirmationView> {
    const { runner, audit, idempotency } = this.#options;
    const principalType = authorized.session.principalType;
    if (principalType !== 'STAFF' && principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (!isUuid(orderId)) throw notFound();
    const { body } = request;
    judgedBody(body);

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType,
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as RecipientConfirmationView;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW') {
        // A record that began and did not complete is a stranded one (OB-100): the command is not run again, and nothing is invented.
        throw new Error('An idempotency record of this command is stranded');
      }

      const blank = (text: string | undefined): string | null =>
        text === undefined || text.trim() === '' ? null : text;
      let call: CallRow;
      try {
        const made = await tx.execute(sql`
          select * from melarc.record_recipient_call(
            ${orderId}::uuid, ${body.outcome}, ${body.reason_code ?? null}, ${blank(body.note)},
            ${blank(body.refined_location_note)},
            ${body.corrected_address === undefined ? null : JSON.stringify(body.corrected_address)}::jsonb)`);
        const row = made.rows[0] as unknown as CallRow | undefined;
        if (row === undefined) throw new Error('A recipient call answered nothing');
        call = row;
      } catch (error) {
        throw refusalOfCall(error);
      }

      const reason =
        body.outcome === 'unreachable' &&
        body.reason_code !== undefined &&
        call.reason_label !== null
          ? { code: body.reason_code, label: call.reason_label }
          : undefined;
      await audit.write(handle, {
        code: 'dispatch.confirmation.attempted',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'Order', id: orderId },
        responsibleHubId: call.hub_id,
        previousState: call.previous_state,
        resultingState: call.confirmation_state,
        ...(reason === undefined ? {} : { reason }),
        relatedIds: {
          recipient_contact_attempt_id: call.attempt_id,
          ...(call.request_id === null ? {} : { location_change_request_id: call.request_id }),
        },
        detail: {
          checkpoint: 'PRE_DISPATCH',
          performed_by_actor_type: call.actor_type,
          outcome: body.outcome,
        },
      });
      if (call.confirmation_state === 'CONFIRMED') {
        await audit.write(handle, {
          code: 'dispatch.confirmation.confirmed',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'Order', id: orderId },
          responsibleHubId: call.hub_id,
          previousState: call.previous_state,
          resultingState: 'CONFIRMED',
          relatedIds: { recipient_contact_attempt_id: call.attempt_id },
          detail: {
            performed_by_actor_type: call.actor_type,
            cleared_for_dispatch: call.order_state === 'READY_FOR_DISPATCH',
          },
        });
      }

      const after = await this.#confirmationOf(handle, orderId);
      // The caller wrote this record a moment ago, under the policies it reads by.
      if (after === undefined) throw new Error('A recorded call cannot be read back');
      await idempotency.complete(handle, scope, {
        status: 201,
        body: new TextEncoder().encode(JSON.stringify(after.confirmation)),
      });
      return after.confirmation;
    });
  }

  /** One record with every attempt, as the caller reads it, and its hub; undefined where the caller reads none. */
  async #confirmationOf(
    handle: TransactionHandle,
    orderId: string,
  ): Promise<
    { readonly confirmation: RecipientConfirmationView; readonly hub: string } | undefined
  > {
    const tx = transactionOf(handle);
    const found = await tx.execute(sql`
      select ${CONFIRMATION_COLUMNS} from recipient_confirmation as c where c.order_id = ${orderId}::uuid`);
    const row = found.rows[0] as unknown as ConfirmationRow | undefined;
    if (row === undefined) return undefined;
    const attempts = await tx.execute(sql`
      select a.order_id, a.performed_at, a.performed_by, a.performed_by_actor_type, a.pre_dispatch_outcome, a.reason_snapshot, a.note
        from recipient_contact_attempt as a
       where a.order_id = ${orderId}::uuid and a.checkpoint = 'PRE_DISPATCH'
       order by a.performed_at, a.id`);
    return {
      hub: row.responsible_hub_id,
      confirmation: {
        order_id: row.order_id,
        state: row.state,
        confirmation_attempts: (attempts.rows as unknown as AttemptRow[]).map(attemptViewOf),
        refined_location_note: row.refined_location_note,
        escalated_at: row.escalated_at === null ? null : instant(row.escalated_at),
      },
    };
  }

  /** The items of a page: the last call of each, its stop where the caller may see the run, and its card. */
  async #itemsOf(
    handle: TransactionHandle,
    page: readonly ConfirmationRow[],
  ): Promise<RecipientConfirmationItemView[]> {
    if (page.length === 0) return [];
    const tx = transactionOf(handle);
    const ids = `{${page.map((row) => row.order_id).join(',')}}`;
    const lastCalls = await tx.execute(sql`
      select distinct on (a.order_id) a.order_id, a.performed_at, a.performed_by, a.performed_by_actor_type, a.pre_dispatch_outcome,
             a.reason_snapshot, a.note
        from recipient_contact_attempt as a
       where a.order_id = any(${ids}::uuid[]) and a.checkpoint = 'PRE_DISPATCH'
       order by a.order_id, a.performed_at desc, a.id desc`);
    const lastOf = new Map(
      (lastCalls.rows as unknown as AttemptRow[]).map((row) => [row.order_id, row] as const),
    );
    // A rider reads the stop only once its run is dispatched (migration 0172): while it is a draft, the rider sees the call and not the run.
    const stops = await tx.execute(sql`
      select s.order_id, s.id, s.delivery_run_id from delivery_stop as s
       where s.order_id = any(${ids}::uuid[]) and s.released_at is null`);
    const stopOf = new Map(
      (stops.rows as unknown as { order_id: string; id: string; delivery_run_id: string }[]).map(
        (row) => [row.order_id, row] as const,
      ),
    );
    const cards = await tx.execute(sql`
      select order_id, order_code, sender_name, recipient_name, recipient_phone, destination, refined_location_note, zone_name,
             committed_date::text as committed_date, payer_intent, recipient_minor::text as recipient_minor, size_class, is_high_value,
             is_serialized_goods, parcel_photo_evidence_id
        from melarc.delivery_cards(${ids}::uuid[])`);
    const cardOf = new Map(
      (cards.rows as unknown as DeliveryCardRow[]).map((row) => [row.order_id, row] as const),
    );
    return page.map((row) => {
      const card = cardOf.get(row.order_id);
      // The reader answers for every confirmation the caller reads, under the same policy: one missing is a fault, never a card made up.
      if (card === undefined) throw new Error(`No delivery card for the order ${row.order_id}`);
      const last = lastOf.get(row.order_id);
      const stop = stopOf.get(row.order_id);
      return {
        order_id: row.order_id,
        state: row.state,
        escalated_at: row.escalated_at === null ? null : instant(row.escalated_at),
        last_outcome: last?.pre_dispatch_outcome ?? null,
        last_attempted_at: last === undefined ? null : instant(last.performed_at),
        last_attempted_by: last?.performed_by_actor_type ?? null,
        last_reason_code: last?.reason_snapshot?.reason_code ?? null,
        last_reason_label: last?.reason_snapshot?.label ?? null,
        delivery_run_id: stop?.delivery_run_id ?? null,
        delivery_stop_id: stop?.id ?? null,
        card: deliveryCardOf(card),
      };
    });
  }

  /** One `auth.hub_boundary.crossed` for each hub of the rows read that is not the staff actor's own (a rider's reads cross no hub). */
  async #auditForeignHubs(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    rows: readonly { readonly order_id: string; readonly responsible_hub_id: string }[],
    listOperation: string | undefined,
  ): Promise<void> {
    if (authorized.session.principalType !== 'STAFF' || rows.length === 0) return;
    const own = await transactionOf(handle).execute(
      sql`select primary_hub_id from staff_identity where id = ${authorized.session.principalId}::uuid`,
    );
    const baseline =
      (own.rows[0] as { primary_hub_id: string | null } | undefined)?.primary_hub_id ?? null;
    if (listOperation === undefined) {
      const row = rows[0];
      if (row !== undefined && row.responsible_hub_id !== baseline) {
        await this.#options.audit.write(handle, {
          code: 'auth.hub_boundary.crossed',
          enhanced: true,
          outcome: 'SUCCEEDED',
          object: { type: 'Order', id: row.order_id },
          responsibleHubId: row.responsible_hub_id,
        });
      }
      return;
    }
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
        relatedIds: { operation_id: listOperation },
      });
    }
  }
}
