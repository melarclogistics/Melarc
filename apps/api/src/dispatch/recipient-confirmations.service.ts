import { sql, type SQL } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import {
  authorizationForKey,
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import { guardReasonIn, guardRuleIn } from '../platform/database/database-failures.js';
import { createScopeProbe } from '../platform/database/scope-probe.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { normalisePhone } from '../platform/lookup/normalise-phone.js';
import type { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import { routeOf } from '../pricing/order-pricing.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { committedOutcome } from '../platform/metrics/committed-outcome.js';
import type { CallActor, CallOutcome } from '../platform/metrics/delivery-signals-vocabulary.js';
import { callOutcomeOf, countCall } from './dispatch-signals.js';
import {
  senderMustBeTold,
  type JudgedNotice,
  type PortalAccess,
} from './contact-exception-view.js';
import { deliveryCardOf, type DeliveryCardRow, type DeliveryCardView } from './delivery-card.js';
import { beginCommand, completeCommand, dayOf, hubToday } from './delivery-run-commands.js';
import { PRE_DISPATCH_OUTCOMES } from './recipient-contact-attempt.schema.js';
import {
  countsOf,
  maskedCardOf,
  QUEUE_VIEWS,
  queueViewsOf,
  type MaskedDeliveryCardView,
  type QueueCounts,
  type QueueFacts,
  type QueueView,
} from './recipient-queue.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';

const OPERATION = 'recordConfirmationAttempt';
/** How long a claim of a call is shown (task B6): a technical time-out of an advisory marker that blocks nothing, not a business setting. */
export const RECIPIENT_CALL_CLAIM_SECONDS = 600;
/** The states in which a call may still be asked of the delivery day. */
const CALLABLE = ['AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED'];
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;
/** The states a list may be asked for: `MAX_ATTEMPTS_REACHED` is not offered, because no transition enters it (state-machines.md section 11). */
const LISTED_STATES = RECIPIENT_CONFIRMATION_STATES.filter(
  (state) => state !== 'MAX_ATTEMPTS_REACHED',
);

export interface RecipientConfirmationsOptions {
  readonly runner: Pick<OperationRunner, 'read' | 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  /** The hub\u2019s configuration, for the zone a requested address resolves to (the server\u2019s own, never the caller\u2019s). */
  readonly configuration: Pick<ConfigurationReader, 'forHub'>;
  /** Counts the calls that were written, after they have committed (`dispatch-signals.ts`). Absent in a test of the act alone. */
  readonly metrics?: Metrics;
}

export interface RecipientConfirmationListFilter {
  readonly states?: readonly string[];
  readonly deliveryRunId?: string;
  readonly escalated?: string;
  readonly hubId?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
  /** The queue's view (task B10): staff alone; `NEEDS_OPS` unless given (`ALL` where `sameNumberAs` is). */
  readonly view?: string;
  /** The parcels whose recipient's number is this order's (staff alone): a search cut at its bound, continued by the queue's pages. */
  readonly sameNumberAs?: string;
}

/** openapi.yaml `ConfirmationAttempt`, as the contract has validated it. */
export interface ConfirmationAttemptBody {
  /** The version of the facts the call was made about, as a read gave it (SLICE-002, task B4). */
  readonly contact_version: string;
  readonly outcome: string;
  readonly reason_code?: string;
  readonly refined_location_note?: string;
  readonly corrected_address?: Readonly<Record<string, unknown>>;
  readonly note?: string;
  /** The day a reschedule asked for (task B6). */
  readonly requested_date?: string;
  /** A time slot an older caller may still send: **always refused** (`time_slot_not_offered`), never taken (the Product Owner, 16 December 2026). */
  readonly requested_window?: unknown;
  /** The conversation this call was part of: several parcels of one visit (task B6). */
  readonly conversation_id?: string;
  /** What this call agreed (Batch 5: one conversation settles a change of place): who spoke, the receiver it names, whether the place is workable on the route and the amount told. Never a time. */
  readonly agreement?: {
    readonly agreed_by: 'RECIPIENT' | 'DESIGNATED_RECEIVER';
    readonly receiver_contact_id?: string;
    readonly receiver?: { readonly name: string; readonly phone: string };
    readonly route_workable?: boolean;
    readonly amount_due_minor?: number;
  };
  /**
   * **Who answered a call that agreed nothing** (the independent review of PR #158, finding 3; contract 5.210.0): a receiver the recipient named who answered a call recorded as *No arrangement agreed*. Staff-only
   * history, never an agreement: it moves no state, date, fee, notice or hold. Only with that outcome (a `reschedule` with no day, no place and no agreement).
   */
  readonly answered_by?: { readonly receiver_contact_id: string };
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
  /** Whether the call was about facts that had already changed when it was recorded: kept, and counting for nothing. */
  readonly superseded: boolean;
  readonly attempt_id: string;
  readonly delivery_run_id: string | null;
  readonly takeover: boolean;
  readonly requested_date: string | null;
  readonly requested_window: {
    readonly start: string;
    readonly end: string;
    readonly strict: boolean;
  } | null;
  /**
   * Who agreed on the call, as the call recorded it (the agreement's speaker; contract 5.204.0): **told to staff, and only when the call recorded one**. A call that stated nobody has none, and is never told as the
   * recipient's own word. A receiver is named by its contact.
   */
  readonly agreed_by?: 'RECIPIENT' | 'DESIGNATED_RECEIVER';
  readonly receiver_contact_id?: string;
  /**
   * The receiver who answered a call that agreed nothing (contract 5.210.0): **told to staff, and only where the call recorded one**. It is no agreement. A call that recorded nobody says nothing of who answered and
   * is never to be read as the recipient's.
   */
  readonly answered_by?: { readonly receiver_contact_id: string };
  /** For a callback after a removal: whether the parcel came back to its draft, or why not. */
  readonly restoration: string | null;
}

/** What the delivery day asks of a parcel's call (openapi.yaml `RecipientDeliveryDay`; R1 §1.1, §1.2). */
export interface DeliveryDayView {
  /** The committed date; null where the order holds no commitment (no act makes such an order). */
  readonly date: string | null;
  readonly call_required: boolean;
  readonly confirmed_by_rider: boolean;
  readonly confirmed_by_ops: boolean;
  readonly carry_paths: readonly string[];
  readonly carry_holds: readonly string[];
  readonly qualifying_attempt_ids: readonly string[];
}

/** Who is calling now (openapi.yaml `RecipientCurrentCaller`). */
export interface CurrentCallerView {
  readonly actor_type: 'RIDER' | 'OPS';
  readonly actor_id?: string;
  readonly mine: boolean;
  readonly claimed_at: string;
  readonly expires_at: string;
  readonly takeover: boolean;
}

/** openapi.yaml `RecipientCallClaim`. */
export interface CallClaimView {
  readonly order_ids: readonly string[];
  readonly actor_type: 'RIDER' | 'OPS';
  readonly claimed_at: string;
  readonly expires_at: string;
  readonly takeover: boolean;
}

/** openapi.yaml `RecipientConfirmation`. */
export interface RecipientConfirmationView {
  readonly order_id: string;
  readonly state: string;
  /** The version of the number, the destination and the date now in force: a call names it. */
  readonly contact_version: string;
  readonly confirmation_attempts: readonly ConfirmationAttemptView[];
  readonly refined_location_note: string | null;
  readonly escalated_at: string | null;
  readonly delivery_day: DeliveryDayView;
  readonly current_caller: CurrentCallerView | null;
  /** Told to staff, and only when so: the official number was replaced and no call has been answered on it. */
  readonly replacement_unreached?: true;
  /** Told to staff, and only when so: the record is held, the recipient was reached and asked for no day and no place, so nothing waits for Ops and an officer may record the callback (migration 0244). */
  readonly held_for_arrangement?: true;
  /** Told to staff where a change waits for the recipient's agreement on this held parcel (contract 5.203.0): the one follow-up call an officer may record. */
  readonly agreement_follow_up?: AgreementFollowUpView;
  /** Told to staff where a delivery-morning SMS is due for the promised day (SLICE-002, B8). */
  readonly morning_notice?: MorningNoticeView;
  /** The card with the number to dial (task B10): the record's, never a staff list's. */
  readonly card?: DeliveryCardView;
}

/** openapi.yaml `MorningNotice`: what became of the delivery-morning SMS of one day. */
export interface MorningNoticeView {
  readonly service_date: string;
  readonly state: string;
  readonly reason?: string;
  readonly at?: string;
  /** The server's own decision that an officer's early send would be accepted now (Batch 14, item 05): never the hub's time or the browser's clock. */
  readonly may_send_now: boolean;
}

/** What `melarc.read_morning_notice` and `melarc.request_morning_notice` answer. */
interface NoticeStateRow {
  readonly out_service_date: string;
  readonly out_state: string;
  readonly out_reason: string | null;
  readonly out_at: string | Date | null;
  readonly out_may_send: boolean;
}

const morningNoticeViewOf = (row: NoticeStateRow): MorningNoticeView => ({
  service_date: row.out_service_date,
  state: row.out_state,
  ...(row.out_reason === null ? {} : { reason: row.out_reason }),
  ...(row.out_at === null ? {} : { at: instant(row.out_at) }),
  may_send_now: row.out_may_send,
});

/** openapi.yaml `ConfirmationRecord.agreement_follow_up` (contract 5.203.0): the change that waits for the recipient's agreement on this held parcel, and the one call an officer may record for it. */
export interface AgreementFollowUpView {
  readonly terms_change_id: string;
  readonly place: { readonly address: string; readonly landmark?: string };
  readonly amount_due: { readonly amount_minor: number; readonly currency: 'GHS' };
  readonly service_date: string;
  readonly moves_day: boolean;
}

/** What `melarc.agreement_follow_up_of` answers. */
interface AgreementFollowUpRow {
  readonly out_change: string;
  readonly out_address: string;
  readonly out_landmark: string | null;
  readonly out_amount_minor: number | string;
  readonly out_service_date: string;
  readonly out_moves_day: boolean;
}

const agreementFollowUpOf = (row: AgreementFollowUpRow): AgreementFollowUpView => ({
  terms_change_id: row.out_change,
  place: {
    address: row.out_address,
    ...(row.out_landmark === null ? {} : { landmark: row.out_landmark }),
  },
  amount_due: { amount_minor: Number(row.out_amount_minor), currency: 'GHS' },
  service_date: row.out_service_date,
  moves_day: row.out_moves_day,
});

/** What a call answers: the record, or (to a rider whose own call moved the parcel off its draft) the state and version alone. */
export type RecipientConfirmationAnswer =
  | RecipientConfirmationView
  | Pick<RecipientConfirmationView, 'order_id' | 'state' | 'contact_version'>;

/** openapi.yaml `RecipientConfirmationItem`. */
export interface RecipientConfirmationItemView {
  readonly order_id: string;
  readonly state: string;
  readonly contact_version: string;
  readonly escalated_at: string | null;
  readonly last_outcome: string | null;
  readonly last_attempted_at: string | null;
  readonly last_attempted_by: 'RIDER' | 'OPS' | null;
  readonly last_reason_code: string | null;
  readonly last_reason_label: string | null;
  readonly delivery_run_id: string | null;
  readonly delivery_stop_id: string | null;
  /** The rider's card is the one it dials from; a staff list's is masked (task B10). */
  readonly card: DeliveryCardView | MaskedDeliveryCardView;
  readonly delivery_day: DeliveryDayView;
  readonly current_caller: CurrentCallerView | null;
  /** Told to staff: where the parcel stands in the queue. */
  readonly queue?: QueueEntryView;
}

/** openapi.yaml `QueueEntry`: what a staff queue says of one parcel beside its card. */
export interface QueueEntryView {
  readonly views: readonly QueueView[];
  /** Changes with the confirmation or the order: a client that holds an older one reads the record before it acts. */
  readonly record_version: string;
  readonly sender_follow_up: boolean;
  readonly category?: string;
  readonly contact_owner?: string;
  readonly next_step?: string;
  readonly custody?: string;
  readonly last_reason?: string;
  readonly disputed?: boolean;
  readonly run_state?: string;
  readonly released?: boolean;
  readonly rider?: { readonly id: string; readonly name: string };
  readonly morning_notice?: { readonly state: string; readonly reason?: string };
}

export interface RecipientConfirmationPage {
  readonly items: readonly RecipientConfirmationItemView[];
  readonly next_page_token: string | null;
  /** Told to staff: the distinct parcels of each view under the same filters, never summed. */
  readonly counts_by_view?: QueueCounts;
  readonly read_at?: string;
}

/** One row of `melarc.recipient_queue_facts`. */
interface QueueRow extends QueueFacts {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly created_key: string;
  readonly escalated: boolean;
  readonly record_version: number;
  readonly order_version: number;
  readonly rider_id: string | null;
  readonly next_step: string | null;
  readonly custody: string | null;
  readonly last_reason: string | null;
  readonly disputed: boolean;
  /** The current notices alone, each with its channels' latest deliveries (migration 0240): what the follow-up reads. */
  readonly notices: readonly JudgedNotice[];
  readonly portal_access: PortalAccess | null;
}

/** A staff queue's question, judged. */
interface QueueQuery {
  readonly view: QueueView;
  readonly states: readonly string[];
  readonly escalated: string | undefined;
  readonly hubId: string | undefined;
  readonly deliveryRunId: string | undefined;
  readonly sameNumberAs: string | undefined;
  readonly size: number;
  readonly after: { readonly createdAt: string; readonly id: string } | undefined;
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
  readonly superseded: boolean;
  readonly id: string;
  readonly delivery_run_id: string | null;
  readonly takeover: boolean;
  readonly requested_date: string | null;
  readonly window_start: string | null;
  readonly window_end: string | null;
  readonly window_strict: boolean | null;
  readonly restoration: string | null;
  /** The speaker of the agreement the call recorded: only the record read joins it. */
  readonly agreed_by?: 'RECIPIENT' | 'DESIGNATED_RECEIVER' | null;
  readonly receiver_contact_id?: string | null;
  /** The receiver who answered a call that agreed nothing (migration 0267): only the record read joins it. */
  readonly answered_by_contact_id?: string | null;
}

/** A row of `melarc.record_recipient_call` (migrations 0194, 0200 and 0208). */
interface CallRow {
  readonly attempt_id: string;
  readonly previous_state: string;
  readonly confirmation_state: string;
  readonly order_state: string;
  readonly request_id: string | null;
  readonly actor_type: 'RIDER' | 'OPS';
  readonly reason_label: string | null;
  readonly hub_id: string;
  readonly superseded: boolean;
  readonly delivery_run: string | null;
  readonly takeover: boolean;
  readonly restored_stop_id: string | null;
  readonly restoration: string | null;
  readonly order_returned: boolean;
  readonly rescheduled_to: string | Date | null;
  readonly place_applied: boolean;
}

interface CarryRow {
  readonly order_id: string;
  readonly paths: readonly string[] | null;
  readonly qualifying: readonly string[] | null;
  readonly holds: readonly string[] | null;
  readonly rider_confirmed: boolean;
  readonly ops_confirmed: boolean;
}

interface ClaimRow {
  readonly order_id: string;
  readonly claimed_by_actor_type: 'RIDER' | 'OPS';
  readonly claimed_by: string;
  readonly claimed_at: string | Date;
  readonly expires_at: string | Date;
  readonly takeover: boolean;
}

interface ClaimedRow {
  readonly order_ids: readonly string[];
  readonly actor_type: 'RIDER' | 'OPS';
  readonly claimed_at: string | Date;
  readonly expires_at: string | Date;
  readonly takeover: boolean;
  readonly taken_from_type: 'RIDER' | 'OPS' | null;
  readonly taken_from: string | null;
}

/** A refusal the act committed (a superseded call): kept as the answer it was, and told again. */
interface StoredRefusal {
  readonly refusal: { readonly code: ErrorCode; readonly message: string; readonly rule: string };
}

type Settled = RecipientConfirmationAnswer | StoredRefusal;

const SUPERSEDED: StoredRefusal = {
  refusal: {
    code: ErrorCode.StateConflict,
    message: 'What the call was about has changed: read the confirmation again',
    rule: 'contact_superseded',
  },
};

/** What a stored answer of this operation was: the record as it was answered, or the refusal it committed. */
function answerOfStored(body: Uint8Array): Settled {
  return JSON.parse(Buffer.from(body).toString('utf8')) as Settled;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** The record's columns, its state as it stands in effect (migration 0238): a refusal nobody has answered is `REFUSED`, whatever was recorded over it. */
const CONFIRMATION_COLUMNS = sql`c.id, c.order_id, c.responsible_hub_id, melarc.call_state_in_effect(c.order_id) as state, c.refined_location_note, c.escalated_at, c.created_at::text as created_at_text`;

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

function attemptViewOf(row: AttemptRow, staff: boolean): ConfirmationAttemptView {
  const reason = row.reason_snapshot;
  return {
    attempted_at: instant(row.performed_at),
    actor_id: row.performed_by,
    performed_by_actor_type: row.performed_by_actor_type,
    outcome: row.pre_dispatch_outcome,
    reason_code: reason?.reason_code ?? null,
    reason_label: reason?.label ?? null,
    ...(row.note === null ? {} : { note: row.note }),
    superseded: row.superseded,
    attempt_id: row.id,
    delivery_run_id: row.delivery_run_id,
    takeover: row.takeover,
    requested_date: row.requested_date,
    requested_window:
      row.window_start === null || row.window_end === null || row.window_strict === null
        ? null
        : { start: row.window_start, end: row.window_end, strict: row.window_strict },
    restoration: row.restoration,
    // Who agreed is staff's to read: a call that recorded nobody says nothing of it.
    ...(staff && row.agreed_by != null
      ? {
          agreed_by: row.agreed_by,
          ...(row.receiver_contact_id == null
            ? {}
            : { receiver_contact_id: row.receiver_contact_id }),
        }
      : {}),
    ...(staff && row.answered_by_contact_id != null
      ? { answered_by: { receiver_contact_id: row.answered_by_contact_id } }
      : {}),
  };
}

/** Every confirmation has its version from the moment it is made (migration 0200) and the earlier ones by 0201: none is a fault, never a value made up. */
function versionOrFault(version: string | undefined, orderId: string): string {
  if (version === undefined) throw new Error(`No contact version for the order ${orderId}`);
  return version;
}

/** What the caller said, judged before anything is read: the rules the database holds too, told as the contract names them. */
/** What the database is told was agreed: a receiver named on the call with its number in the form kept, never a time. */
function agreementOf(body: ConfirmationAttemptBody): Record<string, unknown> | null {
  const agreed = body.agreement;
  if (agreed === undefined) return null;
  let receiver: Record<string, unknown> | undefined;
  if (agreed.receiver !== undefined) {
    const phone = normalisePhone(agreed.receiver.phone);
    if (phone === undefined) throw invalid('body', '/agreement/receiver/phone', 'number');
    const name = agreed.receiver.name.trim();
    if (noteRefusal(name) !== undefined)
      throw invalid('body', '/agreement/receiver/name', 'content');
    receiver = { name, phone_e164: phone, phone_as_entered: agreed.receiver.phone.trim() };
  }
  return {
    agreed_by: agreed.agreed_by,
    ...(agreed.receiver_contact_id === undefined
      ? {}
      : { receiver_contact_id: agreed.receiver_contact_id.toLowerCase() }),
    ...(receiver === undefined ? {} : { receiver }),
    ...(agreed.route_workable === undefined ? {} : { route_workable: agreed.route_workable }),
    ...(agreed.amount_due_minor === undefined ? {} : { amount_due_minor: agreed.amount_due_minor }),
  };
}

function judgedBody(body: ConfirmationAttemptBody): void {
  if (!isUuid(body.contact_version)) throw invalid('body', '/contact_version', 'format');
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
  if (
    body.outcome !== 'address_correction' &&
    body.outcome !== 'reschedule' &&
    body.corrected_address !== undefined
  ) {
    throw invalid('body', '/corrected_address', 'corrected_address_not_carried');
  }
  const agreed = body.agreement;
  if (agreed !== undefined) {
    if (body.outcome === 'unreachable')
      throw invalid('body', '/agreement', 'agreement_not_carried');
    if (agreed.agreed_by === 'DESIGNATED_RECEIVER' && agreed.receiver_contact_id === undefined) {
      throw invalid('body', '/agreement/receiver_contact_id', 'required');
    }
    // A designated receiver directs a place and agrees to no amount (Batch 14, item 01): what the recipient pays is hers to agree to, on a call of her own.
    if (agreed.agreed_by === 'DESIGNATED_RECEIVER' && agreed.amount_due_minor !== undefined) {
      throw invalid('body', '/agreement/amount_due_minor', 'receiver_agrees_to_place_only');
    }
    if (
      agreed.receiver !== undefined &&
      (agreed.agreed_by !== 'RECIPIENT' || agreed.receiver_contact_id !== undefined)
    ) {
      throw invalid('body', '/agreement/receiver', 'receiver_named_by_recipient');
    }
  }
  // Who answered is for a call that agreed nothing: *No arrangement agreed* (a `reschedule` with no day, no place and no agreement), and no other (contract 5.210.0).
  if (body.answered_by !== undefined) {
    if (!isUuid(body.answered_by.receiver_contact_id)) {
      throw invalid('body', '/answered_by/receiver_contact_id', 'format');
    }
    if (
      body.outcome !== 'reschedule' ||
      body.requested_date !== undefined ||
      body.corrected_address !== undefined ||
      body.agreement !== undefined
    ) {
      throw invalid('body', '/answered_by', 'answered_by_only_where_no_arrangement');
    }
  }
  // Melarc offers no time slot: whatever an older caller sends as one is told so, so that it can never think a time was accepted.
  if (body.requested_window !== undefined) {
    throw invalid('body', '/requested_window', 'time_slot_not_offered');
  }
  if (body.outcome !== 'reschedule' && body.requested_date !== undefined) {
    throw invalid('body', '/requested_date', 'requested_not_carried');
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
/** A morning text asked for where it may not go: the database says which rule, and it is a state the officer cannot send over. */
function refusalOfMorningText(error: unknown): unknown {
  const rule = guardRuleIn(error);
  switch (guardReasonIn(error)) {
    case 'NOT_FOUND':
      return notFound();
    case 'STATE_CONFLICT':
      return ApiException.of(
        ErrorCode.StateConflict,
        'The morning text cannot be sent for this parcel now',
        rule === undefined ? undefined : { rule },
      );
    default:
      return error;
  }
}

/** The receiver named as the one who answered, refused by the database: the call is not one that agreed nothing, or the contact is not an active receiver of this parcel. */
function refusalOfSpeaker(error: unknown): unknown {
  if (guardReasonIn(error) === 'VALIDATION_FAILED') {
    return invalid(
      'body',
      guardRuleIn(error) === 'answered_by_not_asked'
        ? '/answered_by'
        : '/answered_by/receiver_contact_id',
      guardRuleIn(error) ?? 'invalid',
    );
  }
  return error;
}

function refusalOfCall(error: unknown): unknown {
  const reason = guardReasonIn(error);
  const rule = guardRuleIn(error);
  const details = rule === undefined ? undefined : { rule };
  switch (reason) {
    case 'NOT_FOUND':
      return notFound();
    case 'INSUFFICIENT_AUTHORITY':
      // A parcel in the senior queue is called by Senior Ops (SLICE-002, task B2).
      return ApiException.of(ErrorCode.InsufficientAuthority, 'That call is Senior Ops’s', details);
    case 'STATE_CONFLICT':
      return ApiException.of(
        ErrorCode.StateConflict,
        rule === 'claimed'
          ? 'Someone is calling this recipient'
          : 'The call cannot be recorded now',
        details,
      );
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
    // What the order's clearance can refuse: with the call holding the order's lock neither can happen (task B4), and each is told by name should a
    // change ever allow one (the two reasons B1 left unmapped).
    case 'ORDER_NOT_COMMERCIALLY_CLEARED':
      return ApiException.of(
        ErrorCode.OrderNotCommerciallyCleared,
        'The order is not commercially cleared',
      );
    case 'RECIPIENT_NOT_CONFIRMED':
      return ApiException.of(ErrorCode.DispatchNotCleared, 'The recipient has not confirmed');
    case 'VALIDATION_FAILED':
      return invalid(
        'body',
        rule === 'corrected_address_required' || rule === 'corrected_address_not_carried'
          ? '/corrected_address'
          : rule === 'requested_not_carried' || rule === 'requested_date_past'
            ? '/requested_date'
            : rule === 'time_slot_not_offered'
              ? '/requested_window'
              : rule === 'not_one_visit'
                ? '/conversation_id'
                : rule === 'takeover_by_ops_only'
                  ? '/takeover'
                  : rule === 'reason_not_carried'
                    ? '/reason_code'
                    : rule === 'contact_version_required' || rule === 'contact_version_unknown'
                      ? '/contact_version'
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
 * - **A call names the version of the facts it was made about** (`contact_version`, SLICE-002 task B4). A call about facts that have changed since
 *   is kept, marked superseded, and answered `409 STATE_CONFLICT` (`contact_superseded`) after its attempt is committed, the same again for a
 *   retry. **A stored answer is told only to a caller that still has this call**: a rider replaced since is answered `NOT_FOUND`.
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
    const staff = authorized.session.principalType === 'STAFF';
    if (filter.view !== undefined && !(QUEUE_VIEWS as readonly string[]).includes(filter.view)) {
      throw invalid('query', '/view', 'enum');
    }
    if (filter.view !== undefined && !staff) throw invalid('query', '/view', 'not_for_rider');
    if (filter.sameNumberAs !== undefined) {
      if (!staff) throw invalid('query', '/same_number_as', 'not_for_rider');
      if (!isUuid(filter.sameNumberAs)) throw invalid('query', '/same_number_as', 'format');
    }
    // A hub the staff session's grant does not reach is an empty page and no statement (task A1, AC-HUBF-05), as on every work list.
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return {
        items: [],
        next_page_token: null,
        counts_by_view: countsOf([]),
        read_at: new Date().toISOString(),
      };
    }
    if (staff) {
      return this.#staffQueue(authorized, correlationId, {
        // Every parcel of a number, unless a view is asked: the number's parcels are not only those that need Ops.
        view: (filter.view ??
          (filter.sameNumberAs === undefined ? 'NEEDS_OPS' : 'ALL')) as QueueView,
        states,
        escalated: filter.escalated,
        hubId: filter.hubId,
        deliveryRunId: filter.deliveryRunId,
        sameNumberAs: filter.sameNumberAs,
        size,
        after,
      });
    }
    const criteria: SQL[] = [sql`true`];
    if (states.length > 0) {
      criteria.push(
        sql`melarc.call_state_in_effect(c.order_id) = any(${`{${states.join(',')}}`}::text[])`,
      );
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
      // A rider's calls on one run, a released draft's included (migration 0246): the stops of a draft are not the rider's to read through the stop's own policy until the run is dispatched, so the question is the
      // database's (`melarc.rider_holds_call_on_run`: the rider holds the call and its live stop is on this run, assigned to it). The items still name no run and no stop until the run is dispatched (below).
      criteria.push(sql`melarc.rider_holds_call_on_run(c.order_id, ${filter.deliveryRunId}::uuid)`);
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
        const items = await this.#itemsOf(handle, authorized, page);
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

  /**
   * The staff queue (task B10; R6 section 6.2): the facts of every parcel before departure in the hubs asked, once; the views derived and counted from them; the page's cards, masked. All of it is read in
   * one snapshot, so a count, its list and each item agree.
   */
  async #staffQueue(
    authorized: AuthorizedRequest,
    correlationId: string,
    query: QueueQuery,
  ): Promise<RecipientConfirmationPage> {
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const clock = await tx.execute(sql`select clock_timestamp() as at`);
        const readAt = instant((clock.rows[0] as { at: string | Date }).at);
        const today = await hubToday(handle);
        const hubs = query.hubId === undefined ? null : `{${query.hubId}}`;
        const found = await tx.execute(sql`
          select order_id, responsible_hub_id, created_key, confirmation_state, escalated, committed_date::text as committed_date, record_version, order_version,
                 run_state, run_released, rider_id, held_category, contact_owner, next_step, custody, last_reason, disputed, carry_due, review_flagged,
                 instruction_pending, rider_confirmed, morning_state, morning_reason, notices, portal_access
            from melarc.recipient_queue_facts(${hubs}::uuid[], ${query.deliveryRunId ?? null}::uuid, ${query.sameNumberAs ?? null}::uuid)`);
        const rows = (found.rows as unknown as QueueRow[]).filter(
          (row) =>
            (query.states.length === 0 || query.states.includes(row.confirmation_state)) &&
            (query.escalated === undefined || row.escalated === (query.escalated === 'true')),
        );
        const calling = new Set<string>();
        if (rows.length > 0) {
          const claims = await tx.execute(sql`
            select order_id from recipient_call_claim
             where order_id = any(${`{${rows.map((row) => row.order_id).join(',')}}`}::uuid[]) and ended_at is null and expires_at > now() and claimed_by_actor_type = 'RIDER'`);
          for (const claim of claims.rows as unknown as { order_id: string }[])
            calling.add(claim.order_id);
        }
        // Whether a Vendor can open its portal is told only to a holder of its key, as the parcel's exception tells it: otherwise unknown.
        const vendors = authorizationForKey(authorized, 'vendor.read');
        const classified = rows.map((row) => {
          const access: PortalAccess | undefined =
            row.portal_access === null
              ? undefined
              : vendors !== undefined && scopeIncludesHub(vendors.scope, row.responsible_hub_id)
                ? row.portal_access
                : 'UNKNOWN';
          const senderFollowUp = senderMustBeTold(row.notices, access);
          const views = queueViewsOf(
            row,
            { senderFollowUp, riderCalling: calling.has(row.order_id) },
            today,
          );
          return { row, views, senderFollowUp };
        });
        const counts = countsOf(classified.map((each) => each.views));
        // The order of the list: the record's own, oldest first, stable across reads; the token is the last item's place.
        const inView = classified
          .filter((each) => each.views.includes(query.view))
          .sort((a, b) =>
            a.row.created_key === b.row.created_key
              ? a.row.order_id.localeCompare(b.row.order_id)
              : a.row.created_key.localeCompare(b.row.created_key),
          );
        const after = query.after;
        const rest =
          after === undefined
            ? inView
            : inView.filter(
                (each) =>
                  each.row.created_key > after.createdAt ||
                  (each.row.created_key === after.createdAt && each.row.order_id > after.id),
              );
        const page = rest.slice(0, query.size);
        const last = rest.length > query.size ? page.at(-1) : undefined;
        const items = await this.#queueItemsOf(handle, authorized, page);
        await this.#auditForeignHubs(
          handle,
          authorized,
          page.map((each) => each.row),
          'listRecipientConfirmations',
        );
        return {
          items,
          next_page_token:
            last === undefined
              ? null
              : encodePageToken({ createdAt: last.row.created_key, id: last.row.order_id }),
          counts_by_view: counts,
          read_at: readAt,
        };
      },
      ONE_SNAPSHOT,
    );
  }

  /** The page's items as every list builds them, with the card masked and the parcel's place in the queue. */
  async #queueItemsOf(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    page: readonly {
      readonly row: QueueRow;
      readonly views: readonly QueueView[];
      readonly senderFollowUp: boolean;
    }[],
  ): Promise<RecipientConfirmationItemView[]> {
    if (page.length === 0) return [];
    const tx = transactionOf(handle);
    const ids = `{${page.map((each) => each.row.order_id).join(',')}}`;
    const records = await tx.execute(sql`
      select ${CONFIRMATION_COLUMNS} from recipient_confirmation as c where c.order_id = any(${ids}::uuid[])`);
    const recordOf = new Map(
      (records.rows as unknown as ConfirmationRow[]).map((row) => [row.order_id, row] as const),
    );
    const items = await this.#itemsOf(
      handle,
      authorized,
      page.map((each) => {
        const record = recordOf.get(each.row.order_id);
        if (record === undefined) throw new Error(`No confirmation for ${each.row.order_id}`);
        return record;
      }),
    );
    const riderIds = [
      ...new Set(page.flatMap((each) => (each.row.rider_id === null ? [] : [each.row.rider_id]))),
    ];
    const riders = new Map<string, string>();
    if (riderIds.length > 0) {
      const named = await tx.execute(
        sql`select id, full_name from rider_identity where id = any(${`{${riderIds.join(',')}}`}::uuid[])`,
      );
      for (const rider of named.rows as unknown as { id: string; full_name: string }[])
        riders.set(rider.id, rider.full_name);
    }
    return items.map((item, index) => {
      const entry = page[index];
      if (entry === undefined) throw new Error('A page lost a parcel');
      const { row } = entry;
      const name = row.rider_id === null ? undefined : riders.get(row.rider_id);
      return {
        ...item,
        card: maskedCardOf(item.card),
        queue: {
          views: entry.views,
          record_version: `${String(row.record_version)}.${String(row.order_version)}`,
          sender_follow_up: entry.senderFollowUp,
          ...(row.held_category === null ? {} : { category: row.held_category }),
          ...(row.contact_owner === null ? {} : { contact_owner: row.contact_owner }),
          ...(row.next_step === null ? {} : { next_step: row.next_step }),
          ...(row.custody === null ? {} : { custody: row.custody }),
          ...(row.last_reason === null ? {} : { last_reason: row.last_reason }),
          ...(row.disputed ? { disputed: true } : {}),
          ...(row.run_state === null
            ? {}
            : { run_state: row.run_state, released: row.run_released === true }),
          ...(row.rider_id === null || name === undefined
            ? {}
            : { rider: { id: row.rider_id, name } }),
          ...(row.morning_state === null
            ? {}
            : {
                morning_notice: {
                  state: row.morning_state,
                  ...(row.morning_reason === null ? {} : { reason: row.morning_reason }),
                },
              }),
        },
      };
    });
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
        const view = await this.#confirmationOf(handle, authorized, orderId);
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
  ): Promise<RecipientConfirmationAnswer> {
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
    const agreement = agreementOf(body);
    // The zone of the place asked for, resolved by the server before the act: a change of place is applied by rule only within the zone the parcel goes to.
    const zone =
      body.corrected_address !== undefined && agreement !== null
        ? await this.#zoneOf(authorized, correlationId, orderId, body.corrected_address)
        : null;

    const made = committedOutcome<{ readonly actor: CallActor; readonly outcome: CallOutcome }>();
    const settled = await runner.mutate(
      authorized,
      correlationId,
      async (handle): Promise<Settled> => {
        made.begin();
        const tx = transactionOf(handle);
        const scope = {
          principalType,
          principalId: authorized.session.principalId.toLowerCase(),
          operationId: OPERATION,
          key: request.idempotencyKey,
        } as const;
        const begun = await idempotency.begin(handle, scope, request.fingerprint);
        if (begun.outcome === 'REPLAY') {
          const held = await tx.execute(
            sql`select 1 from recipient_confirmation where order_id = ${orderId}::uuid`,
          );
          const stored = answerOfStored(begun.response.body);
          // A rider whose own call moved the parcel off its draft was answered with the state alone: that answer is still its own on a retry. The record of a call, and the refusal of one (it names the parcel and
          // that a call was made about it), are told only to a caller that reaches the parcel now: a session of the same officer that has since lost the hub is told what it is told of a parcel that is not there.
          if (
            held.rows.length === 0 &&
            ('refusal' in stored || 'confirmation_attempts' in stored)
          ) {
            throw notFound();
          }
          return stored;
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
            ${body.corrected_address === undefined ? null : JSON.stringify(body.corrected_address)}::jsonb, ${body.contact_version}::uuid,
            ${body.requested_date ?? null}::date, null::time,
            null::time, null::boolean,
            ${body.conversation_id?.toLowerCase() ?? null}::uuid,
            ${agreement === null ? null : JSON.stringify(agreement)}::jsonb, ${zone}::uuid,
            ${authorized.session.principalType === 'STAFF' && meetsTier(authorized.grant?.tier ?? null, 'S')})`);
          const row = made.rows[0] as unknown as CallRow | undefined;
          if (row === undefined) throw new Error('A recipient call answered nothing');
          call = row;
        } catch (error) {
          throw refusalOfCall(error);
        }
        // Who answered a call that agreed nothing, kept beside it (finding 3): history for staff, never an agreement, and for a call that counts, not for one kept as history.
        if (body.answered_by !== undefined && !call.superseded) {
          try {
            await tx.execute(
              sql`select melarc.record_call_speaker(${call.attempt_id}::uuid, ${body.answered_by.receiver_contact_id.toLowerCase()}::uuid)`,
            );
          } catch (error) {
            throw refusalOfSpeaker(error);
          }
        }
        // The attempt is written (a superseded call is kept too): it is counted once the transaction has committed, never for a stored answer.
        const recorded = callOutcomeOf(body.outcome, call.superseded);
        if (recorded !== undefined) made.made({ actor: call.actor_type, outcome: recorded });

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
            ...(call.delivery_run === null ? {} : { delivery_run_id: call.delivery_run }),
            ...(body.conversation_id === undefined
              ? {}
              : { conversation_id: body.conversation_id.toLowerCase() }),
          },
          detail: {
            checkpoint: 'PRE_DISPATCH',
            performed_by_actor_type: call.actor_type,
            outcome: body.outcome,
            ...(call.superseded ? { superseded: true } : {}),
            ...(call.takeover ? { takeover: true } : {}),
            ...(call.order_returned ? { order_returned: true } : {}),
            ...(call.restoration === null ? {} : { restoration: call.restoration }),
          },
        });
        // The callback's restoration is the run's own event (task B6).
        if (call.restored_stop_id !== null && call.delivery_run !== null) {
          await audit.write(handle, {
            code: 'dispatch.run.stop_restored',
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'DeliveryRun', id: call.delivery_run },
            responsibleHubId: call.hub_id,
            relatedIds: {
              recipient_contact_attempt_id: call.attempt_id,
              order_id: orderId,
              delivery_stop_id: call.restored_stop_id,
            },
          });
        }
        // A reschedule the rule accepted moved the promise in this very transaction (task B5): the revision is its own event, and so is the reset it caused.
        if (call.rescheduled_to !== null) {
          const moved = dayOf(call.rescheduled_to);
          await audit.write(handle, {
            code: 'dispatch.commitment.revised',
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'Order', id: orderId },
            responsibleHubId: call.hub_id,
            relatedIds: { recipient_contact_attempt_id: call.attempt_id },
            detail: {
              trigger: 'CALL',
              change_reason_code: 'CUSTOMER_DEFERRED',
              requested_by_party: 'RECIPIENT',
              committed_date: moved,
              confirmation_reset: call.previous_state === 'CONFIRMED',
            },
          });
          // The reset the new day caused is its own event, tied to the call that asked for the day (a rider's context may write it only so).
          if (call.previous_state === 'CONFIRMED') {
            await audit.write(handle, {
              code: 'dispatch.confirmation.reset',
              enhanced: false,
              outcome: 'SUCCEEDED',
              object: { type: 'Order', id: orderId },
              responsibleHubId: call.hub_id,
              previousState: 'CONFIRMED',
              resultingState: 'AWAITING_ATTEMPT',
              relatedIds: { recipient_contact_attempt_id: call.attempt_id },
              detail: { cause: 'COMMITMENT_REVISION', order_returned: call.order_returned },
            });
          }
        }
        // The place the call agreed, applied by rule in this transaction (Batch 5).
        if (call.place_applied) {
          await audit.write(handle, {
            code: 'dispatch.location_change.applied',
            enhanced: false,
            outcome: 'SUCCEEDED',
            object: { type: 'Order', id: orderId },
            responsibleHubId: call.hub_id,
            relatedIds: {
              recipient_contact_attempt_id: call.attempt_id,
              ...(call.request_id === null ? {} : { location_change_request_id: call.request_id }),
            },
            detail: { decision: 'APPLIED_BY_RULE' },
          });
        }
        if (call.superseded) {
          await idempotency.complete(handle, scope, {
            status: 409,
            body: new TextEncoder().encode(JSON.stringify(SUPERSEDED)),
          });
          return SUPERSEDED;
        }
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

        const after = await this.#confirmationOf(handle, authorized, orderId);
        // The caller wrote this record a moment ago, under the policies it reads by, unless its own call moved the parcel off the draft it held (a rider and a routine
        // reschedule): then it is told the state and the version that follow, and nothing of a parcel it no longer holds.
        if (after === undefined && call.rescheduled_to === null) {
          throw new Error('A recorded call cannot be read back');
        }
        const answer =
          after?.confirmation ?? (await this.#recordAfterCall(handle, orderId, call.attempt_id));
        await idempotency.complete(handle, scope, {
          status: 201,
          body: new TextEncoder().encode(JSON.stringify(answer)),
        });
        return answer;
      },
    );
    const attempt = made.committed();
    if (attempt !== undefined) countCall(this.#options.metrics, attempt.actor, attempt.outcome);
    if ('refusal' in settled) {
      throw ApiException.of(settled.refusal.code, settled.refusal.message, {
        rule: settled.refusal.rule,
      });
    }
    return settled;
  }

  /**
   * `claimRecipientCall` (task B6): a short marker on every order of the visit the caller holds, so that two people do not ring one recipient. An
   * officer may take it over, which is audited. It blocks no call and confirms nothing.
   */
  /**
   * `sendPreDeliverySms` (SLICE-002, B8; R5 section 5.3 decision 2): an officer sends a parcel's delivery-morning SMS earlier than the hub's time. It is decided with the lane's own key, so the lane sends
   * nothing more, and judged as the lane judges it; where it may not go the refusal says why. The send is the notification lane's and is read back as the record shows it.
   */
  async sendPreDeliverySms(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: { readonly idempotencyKey: string; readonly fingerprint: string },
  ): Promise<MorningNoticeView> {
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId)) throw notFound();
    if (!isIdempotencyKey(command.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const { runner, idempotency, audit } = this.#options;
    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: authorized.session.principalId.toLowerCase(),
        operationId: 'sendPreDeliverySms',
        key: command.idempotencyKey,
      } as const;
      const replay = await beginCommand<MorningNoticeView>(
        idempotency,
        handle,
        scope,
        command.fingerprint,
      );
      // The hub is judged before a stored answer is told: a session that has since lost the hub is refused as it is for a fresh key.
      const hub = await orderProbe(tx, 'order', orderId);
      if (hub === undefined) throw notFound();
      if (!scopeIncludesHub(authorized.scope, hub)) {
        throw ApiException.of(ErrorCode.HubScopeViolation, 'The record is outside your hubs');
      }
      if (replay !== undefined) return replay;
      let row: (NoticeStateRow & { readonly out_written: boolean }) | undefined;
      try {
        const made = await tx.execute(
          sql`select out_written, out_service_date::text as out_service_date, out_state, out_reason, out_at, melarc.morning_text_may_go_now(${orderId}::uuid) as out_may_send from melarc.request_morning_notice(${orderId}::uuid)`,
        );
        row = made.rows[0] as unknown as typeof row;
      } catch (error) {
        throw refusalOfMorningText(error);
      }
      if (row === undefined) throw new Error('The morning text answered nothing');
      if (row.out_written) {
        await audit.write(handle, {
          code: 'delivery.pre_delivery_sms.requested',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'Order', id: orderId },
          responsibleHubId: hub,
          detail: { service_date: row.out_service_date },
        });
      }
      const answer = morningNoticeViewOf(row);
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }

  async claim(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    body: { readonly takeover?: boolean },
  ): Promise<CallClaimView> {
    const principalType = authorized.session.principalType;
    if (principalType !== 'STAFF' && principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(orderId)) throw notFound();
    return this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      let claimed: ClaimedRow;
      try {
        const made = await tx.execute(sql`
          select to_json(order_ids) as order_ids, actor_type, claimed_at, expires_at, takeover, taken_from_type, taken_from
            from melarc.claim_recipient_call(${orderId}::uuid, ${body.takeover ?? false}, ${RECIPIENT_CALL_CLAIM_SECONDS})`);
        claimed = made.rows[0] as unknown as ClaimedRow;
      } catch (error) {
        throw refusalOfCall(error);
      }
      if (claimed.takeover && body.takeover === true) {
        const held = await tx.execute(
          sql`select responsible_hub_id from recipient_confirmation where order_id = ${orderId}::uuid`,
        );
        const hubId = (held.rows[0] as { responsible_hub_id: string }).responsible_hub_id;
        await this.#options.audit.write(handle, {
          code: 'dispatch.confirmation.taken_over',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'Order', id: orderId },
          responsibleHubId: hubId,
          relatedIds: { order_ids: claimed.order_ids },
          ...(claimed.taken_from_type === null
            ? {}
            : { detail: { taken_from_actor_type: claimed.taken_from_type } }),
        });
      }
      return {
        order_ids: claimed.order_ids,
        actor_type: claimed.actor_type,
        claimed_at: instant(claimed.claimed_at),
        expires_at: instant(claimed.expires_at),
        takeover: claimed.takeover,
      };
    });
  }

  /** One record with every attempt, as the caller reads it, and its hub; undefined where the caller reads none. */
  /** The state and the version a call left behind, to the caller that made it and no longer reads the parcel: no number, no place, no card, no history. */
  async #recordAfterCall(
    handle: TransactionHandle,
    orderId: string,
    attemptId: string,
  ): Promise<RecipientConfirmationAnswer> {
    const found = await transactionOf(handle).execute(
      sql`select out_state, out_contact_version from melarc.call_record_after(${attemptId}::uuid)`,
    );
    const row = found.rows[0] as { out_state: string; out_contact_version: string } | undefined;
    if (row === undefined) throw new Error('A recorded call cannot be read back');
    return { order_id: orderId, state: row.out_state, contact_version: row.out_contact_version };
  }

  /** The zone the requested address resolves to in the parcel\u2019s hub, or none where it resolves to no single zone (then Ops decides). */
  async #zoneOf(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    location: Readonly<Record<string, unknown>>,
  ): Promise<string | null> {
    // A short transaction of its own (a state-changing request reads only through mutate): the configuration reader opens its own, so it cannot run inside the act.
    const hub = await this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      const found = await transactionOf(handle).execute(
        sql`select responsible_hub_id from recipient_confirmation where order_id = ${orderId}::uuid`,
      );
      return (found.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    });
    if (hub === undefined) return null;
    const config = await this.#options.configuration.forHub(hub);
    const route = routeOf(config, {
      address: typeof location.address === 'string' ? location.address : '',
      ...(typeof location.landmark === 'string' ? { landmark: location.landmark } : {}),
    });
    return route.kind === 'RESOLVED' ? route.zone.id : null;
  }

  async #confirmationOf(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    orderId: string,
  ): Promise<
    { readonly confirmation: RecipientConfirmationView; readonly hub: string } | undefined
  > {
    const tx = transactionOf(handle);
    const found = await tx.execute(sql`
      select ${CONFIRMATION_COLUMNS} from recipient_confirmation as c where c.order_id = ${orderId}::uuid`);
    const row = found.rows[0] as unknown as ConfirmationRow | undefined;
    if (row === undefined) return undefined;
    const version = (await this.#versionsOf(handle, [orderId])).get(orderId);
    const attempts = await tx.execute(sql`
      select a.order_id, a.performed_at, a.performed_by, a.performed_by_actor_type, a.pre_dispatch_outcome, a.reason_snapshot, a.note, a.superseded,
             a.id, a.delivery_run_id, a.takeover, a.requested_date::text as requested_date, to_char(a.requested_window_start, 'HH24:MI') as window_start,
             to_char(a.requested_window_end, 'HH24:MI') as window_end, a.window_strict, a.restoration,
             ag.agreed_by, ag.receiver_contact_id, sp.receiver_contact_id as answered_by_contact_id
        from recipient_contact_attempt as a
        left join recipient_agreement as ag on ag.attempt_id = a.id
        left join recipient_call_speaker as sp on sp.attempt_id = a.id
       where a.order_id = ${orderId}::uuid and a.checkpoint = 'PRE_DISPATCH'
       order by a.performed_at, a.id`);
    const card = await tx.execute(sql`
      select order_id, order_code, sender_name, recipient_name, recipient_phone, destination, refined_location_note, zone_name,
             committed_date::text as committed_date, payer_intent, recipient_minor::text as recipient_minor, size_class, is_high_value,
             is_serialized_goods, parcel_photo_evidence_id
        from melarc.delivery_cards(${`{${orderId}}`}::uuid[])`);
    // An order with no commitment (no act makes one) has no delivery day: the record is still read.
    const carded = card.rows[0] as unknown as DeliveryCardRow | undefined;
    const committed = carded?.committed_date ?? null;
    const day = await this.#dayFacts(handle, authorized, [
      { order_id: orderId, state: row.state, committed_date: committed },
    ]);
    const facts = day.get(orderId);
    if (facts === undefined) throw new Error(`No delivery-day facts for the order ${orderId}`);
    const unreached =
      authorized.session.principalType === 'STAFF' &&
      (
        (
          await tx.execute(
            sql`select melarc.official_number_unreached(${orderId}::uuid) as unreached`,
          )
        ).rows[0] as { unreached: boolean } | undefined
      )?.unreached === true;
    const noticed =
      authorized.session.principalType === 'STAFF'
        ? (
            await tx.execute(
              sql`select out_service_date::text as out_service_date, out_state, out_reason, out_at, melarc.morning_text_may_go_now(${orderId}::uuid) as out_may_send from melarc.read_morning_notice(${orderId}::uuid)`,
            )
          ).rows[0]
        : undefined;
    // Whether the record is held with nothing for Ops to decide (the last call asked for no day and no place, no request waits, no refusal stands): told to staff, who may record the callback (migration 0244).
    const arranging =
      authorized.session.principalType === 'STAFF' &&
      (
        (await tx.execute(sql`select melarc.undated_hold(${orderId}::uuid) as open`)).rows[0] as
          { open: boolean } | undefined
      )?.open === true;
    // The change that waits for the recipient's agreement on this held parcel, and the one call an officer may record for it (migration 0260): told to staff, and only when so.
    const following =
      authorized.session.principalType === 'STAFF'
        ? ((
            await tx.execute(
              sql`select out_change, out_address, out_landmark, out_amount_minor, out_service_date::text as out_service_date, out_moves_day from melarc.agreement_follow_up_of(${orderId}::uuid)`,
            )
          ).rows[0] as unknown as AgreementFollowUpRow | undefined)
        : undefined;
    return {
      hub: row.responsible_hub_id,
      confirmation: {
        order_id: row.order_id,
        state: row.state,
        contact_version: versionOrFault(version, row.order_id),
        confirmation_attempts: (attempts.rows as unknown as AttemptRow[]).map((each) =>
          attemptViewOf(each, authorized.session.principalType === 'STAFF'),
        ),
        refined_location_note: row.refined_location_note,
        escalated_at: row.escalated_at === null ? null : instant(row.escalated_at),
        ...facts,
        ...(unreached ? { replacement_unreached: true as const } : {}),
        ...(arranging ? { held_for_arrangement: true as const } : {}),
        ...(following === undefined ? {} : { agreement_follow_up: agreementFollowUpOf(following) }),
        ...(noticed === undefined
          ? {}
          : { morning_notice: morningNoticeViewOf(noticed as unknown as NoticeStateRow) }),
        // The number an officer dials, and the rider's own parcel: the record shows the whole card (the lists of staff do not).
        ...(carded === undefined ||
        carded.committed_date === null ||
        carded.recipient_phone === null
          ? {}
          : { card: deliveryCardOf(carded) }),
      },
    };
  }

  /** For each order: what its delivery day asks of the call, and who is calling now, as the caller may read them. */
  async #dayFacts(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    orders: readonly {
      readonly order_id: string;
      readonly state: string;
      readonly committed_date: string | null;
    }[],
  ): Promise<
    ReadonlyMap<
      string,
      { readonly delivery_day: DeliveryDayView; readonly current_caller: CurrentCallerView | null }
    >
  > {
    const tx = transactionOf(handle);
    const ids = `{${orders.map((order) => order.order_id).join(',')}}`;
    const today = await hubToday(handle);
    const carried = await tx.execute(sql`
      select order_id, to_json(paths) as paths, to_json(qualifying_attempt_ids) as qualifying, to_json(holds) as holds, rider_confirmed,
             ops_confirmed
        from melarc.carry_facts(${ids}::uuid[], ${today}::date)`);
    const carry = new Map(
      (carried.rows as unknown as CarryRow[]).map((row) => [row.order_id, row] as const),
    );
    const calling = await tx.execute(sql`
      select order_id, claimed_by_actor_type, claimed_by, claimed_at, expires_at, takeover from recipient_call_claim
       where order_id = any(${ids}::uuid[]) and ended_at is null and expires_at > now()`);
    const callerOf = new Map(
      (calling.rows as unknown as ClaimRow[]).map((row) => [row.order_id, row] as const),
    );
    const me = authorized.session.principalId.toLowerCase();
    const staff = authorized.session.principalType === 'STAFF';
    return new Map(
      orders.map((order) => {
        const facts = carry.get(order.order_id);
        const claim = callerOf.get(order.order_id);
        const confirmedByRider =
          order.committed_date === today && (facts?.rider_confirmed ?? false);
        // A refused parcel is carried on no path, as the load's facts judge it.
        const carried_today = order.committed_date === today && order.state !== 'REFUSED';
        return [
          order.order_id,
          {
            delivery_day: {
              date: order.committed_date,
              call_required:
                order.committed_date === today &&
                !confirmedByRider &&
                CALLABLE.includes(order.state),
              confirmed_by_rider: confirmedByRider,
              confirmed_by_ops: facts?.ops_confirmed ?? false,
              carry_paths: carried_today ? (facts?.paths ?? []) : [],
              carry_holds: facts?.holds ?? [],
              qualifying_attempt_ids: carried_today ? (facts?.qualifying ?? []) : [],
            },
            current_caller:
              claim === undefined
                ? null
                : {
                    actor_type: claim.claimed_by_actor_type,
                    ...(staff ? { actor_id: claim.claimed_by } : {}),
                    mine: claim.claimed_by === me,
                    claimed_at: instant(claim.claimed_at),
                    expires_at: instant(claim.expires_at),
                    takeover: claim.takeover,
                  },
          },
        ] as const;
      }),
    );
  }

  /** The version each order's facts are at, as the caller may read it (the number and the place it holds are the database's alone). */
  async #versionsOf(
    handle: TransactionHandle,
    orderIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const found = await transactionOf(handle).execute(sql`
      select distinct on (v.order_id) v.order_id, v.id from recipient_contact_version as v
       where v.order_id = any(${`{${orderIds.join(',')}}`}::uuid[])
       order by v.order_id, v.generation desc`);
    return new Map(
      (found.rows as unknown as { order_id: string; id: string }[]).map(
        (row) => [row.order_id, row.id] as const,
      ),
    );
  }

  /** The items of a page: the last call of each about the facts now in force, its stop where the caller may see the run, and its card. */
  async #itemsOf(
    handle: TransactionHandle,
    authorized: AuthorizedRequest,
    page: readonly ConfirmationRow[],
  ): Promise<RecipientConfirmationItemView[]> {
    if (page.length === 0) return [];
    const tx = transactionOf(handle);
    const ids = `{${page.map((row) => row.order_id).join(',')}}`;
    const versionOf = await this.#versionsOf(
      handle,
      page.map((row) => row.order_id),
    );
    // A call about former facts, superseded or made before a change, is history and no order's last call.
    const lastCalls = await tx.execute(sql`
      select distinct on (a.order_id) a.order_id, a.performed_at, a.performed_by, a.performed_by_actor_type, a.pre_dispatch_outcome,
             a.reason_snapshot, a.note, a.superseded
        from recipient_contact_attempt as a
       where a.order_id = any(${ids}::uuid[]) and a.checkpoint = 'PRE_DISPATCH' and not a.superseded
         and a.contact_version_id = any(${`{${[...versionOf.values()].join(',')}}`}::uuid[])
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
    const day = await this.#dayFacts(
      handle,
      authorized,
      page.map((row) => ({
        order_id: row.order_id,
        state: row.state,
        committed_date: cardOf.get(row.order_id)?.committed_date ?? null,
      })),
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
        contact_version: versionOrFault(versionOf.get(row.order_id), row.order_id),
        escalated_at: row.escalated_at === null ? null : instant(row.escalated_at),
        last_outcome: last?.pre_dispatch_outcome ?? null,
        last_attempted_at: last === undefined ? null : instant(last.performed_at),
        last_attempted_by: last?.performed_by_actor_type ?? null,
        last_reason_code: last?.reason_snapshot?.reason_code ?? null,
        last_reason_label: last?.reason_snapshot?.label ?? null,
        delivery_run_id: stop?.delivery_run_id ?? null,
        delivery_stop_id: stop?.id ?? null,
        card: deliveryCardOf(card),
        ...(day.get(row.order_id) as {
          delivery_day: DeliveryDayView;
          current_caller: CurrentCallerView | null;
        }),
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
