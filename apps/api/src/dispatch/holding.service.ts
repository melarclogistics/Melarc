import { sql, type SQL } from 'drizzle-orm';

import { maskPhoneNumbers } from '../platform/audit/phone-in-text.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  authorizationForKey,
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import { guardReasonIn, guardRuleIn } from '../platform/database/database-failures.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { committedOutcome } from '../platform/metrics/committed-outcome.js';
import { normalisePhone } from '../platform/lookup/normalise-phone.js';
import {
  staffNoticesOf,
  vendorNoticeOf,
  type NoticeRow,
  type PortalAccess,
} from './contact-exception-view.js';
import {
  beginCommand,
  completeCommand,
  dayOf,
  invalid,
  notFound,
  refusalOfPlan,
  screenedText,
} from './delivery-run-commands.js';
import { countHoldAct, type HoldOperation } from './dispatch-signals.js';
import {
  extensionOffer,
  type CallerStanding,
  type ExtensionFacts,
  type ExtensionOffer,
} from './holding-extension-offer.js';
import type { HELD_CUSTODY, HELD_CATEGORIES, VENDOR_RESPONSE_TYPES } from './holding-schemas.js';
import type {
  CONTACT_INSTRUCTION_KINDS,
  CONTACT_INSTRUCTION_SOURCES,
  ESCALATION_REASONS,
  HOLD_FOLLOW_UP_PURPOSES,
  VENDOR_HOLD_INSTRUCTION_TYPES,
} from './recipient-hold.schema.js';

type HeldCategory = (typeof HELD_CATEGORIES)[number];

/** What `melarc.order_contact_exception` answers, before the views of its notices. */
interface ExceptionRead {
  readonly order_id: string;
  readonly vendor_organization_id: string | null;
  readonly hold: unknown;
  readonly instructions: unknown;
  readonly hold_instructions: unknown;
  readonly notices: readonly NoticeRow[];
}

export interface HeldParcel {
  readonly order_id: string;
  readonly order_code: string;
  readonly hub_id: string;
  readonly recipient_name: string;
  readonly category: HeldCategory;
  readonly confirmation_state: string;
  readonly fulfilment_state: string;
  readonly held_since: string | null;
  readonly age_days: number | null;
  readonly failed_days: number;
  readonly contact_owner: 'RIDER' | 'OPS' | null;
  readonly committed_date: string | null;
  readonly last_reason: string | null;
  readonly follow_up: {
    readonly purpose: string;
    readonly follow_up_date: string | null;
    readonly note: string;
  } | null;
  readonly extension_expires_on: string | null;
  /** The last day a new delivery day may be agreed for under a granted extension, inclusive, in Accra. */
  readonly extension_date_limit: string | null;
  /** The day this hold goes before Senior Ops: the running extension's expiry, else the review day. */
  readonly review_on: string | null;
  /** Whether this caller may grant the parcel's one extension now, and what it would change (`holding-extension-offer.ts`): the server's decision, never a date's presence. */
  readonly extension_offer: ExtensionOffer;
  /** The issue that holds the parcel, shown beside the senior queue too. */
  readonly issue: 'REFUSAL' | 'FEE_DISPUTED' | 'ORDER_DENIED' | null;
  readonly senior_review: { readonly reason_code: string; readonly opened_at: string } | null;
  readonly next_step: string;
  readonly custody: (typeof HELD_CUSTODY)[number];
  /** The sender's latest instruction of this hold. */
  readonly instruction: {
    readonly source: string;
    readonly type: string;
    readonly recorded_at: string;
  } | null;
}

export interface HeldParcelList {
  readonly items: readonly HeldParcel[];
  readonly next_page_token: string | null;
}

export interface Command<Body> {
  readonly body: Body;
  readonly idempotencyKey: string;
  readonly fingerprint: string;
}

export interface FollowUpBody {
  readonly purpose: (typeof HOLD_FOLLOW_UP_PURPOSES)[number];
  readonly follow_up_date?: string;
  readonly note: string;
}
export interface EscalationBody {
  readonly reason_code: (typeof ESCALATION_REASONS)[number];
  readonly note: string;
}
export interface ExtensionBody {
  readonly reason: string;
  readonly vendor_agreement: string;
}
export interface ReinstatementBody {
  readonly party: 'RECIPIENT' | 'VENDOR';
  readonly note: string;
}
export interface AssistanceBody {
  readonly response_type: (typeof VENDOR_RESPONSE_TYPES)[number];
  readonly contact_number?: string;
  readonly contact_name?: string;
  readonly note?: string;
}
export interface HoldInstructionBody {
  readonly instruction_type: (typeof VENDOR_HOLD_INSTRUCTION_TYPES)[number];
  readonly note?: string;
}
export interface ContactInstructionBody {
  readonly source: (typeof CONTACT_INSTRUCTION_SOURCES)[number];
  readonly kind: (typeof CONTACT_INSTRUCTION_KINDS)[number];
  readonly contact_number?: string;
  readonly contact_name?: string;
  readonly note?: string;
  readonly from_name: string;
  readonly from_role?: string;
}

export interface HoldingOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  /** Counts the writes that were made, after they have committed (`dispatch-signals.ts`). Absent in a test of the act alone. */
  readonly metrics?: Metrics;
}

interface HeldRow {
  readonly order_id: string;
  readonly order_code: string;
  readonly hub_id: string;
  readonly recipient_name: string;
  readonly category: HeldCategory;
  readonly confirmation_state: string;
  readonly fulfilment_state: string;
  readonly held_since: string | Date | null;
  readonly failed_days: number;
  readonly contact_owner: 'RIDER' | 'OPS' | null;
  readonly committed_date: string | Date | null;
  readonly last_reason: string | null;
  readonly follow_up_purpose: string | null;
  readonly follow_up_date: string | Date | null;
  readonly follow_up_note: string | null;
  readonly extension_expires_on: string | Date | null;
  readonly extension_date_limit: string | Date | null;
  readonly review_on: string | Date | null;
  readonly issue: HeldParcel['issue'];
  readonly senior_reason: string | null;
  readonly senior_opened_at: string | Date | null;
  readonly next_step: string;
  readonly custody: (typeof HELD_CUSTODY)[number];
  readonly instruction_type: string | null;
  readonly instruction_source: string | null;
  readonly instruction_at: string | Date | null;
  readonly sort_text: string;
  readonly age_days: number | null;
}

const PAGE = 25;
/** The key that works the holding area: the one `decideHoldExtension` and the other acts of an officer are under, and whose grant gives Senior Ops' standing. */
const WORK_KEY = 'dispatch.recipient_confirmation.work';
const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();
const day = (value: string | Date | null): string | null => (value === null ? null : dayOf(value));

/** The database's judgement of the one extension for each order of a page (`melarc.hold_extension_offers`, the judgement the writer asks too), by order; an order it did not judge has none. */
async function extensionFactsOf(
  handle: TransactionHandle,
  ids: readonly string[],
): Promise<ReadonlyMap<string, ExtensionFacts>> {
  const facts = new Map<string, ExtensionFacts>();
  if (ids.length === 0) return facts;
  const result = await transactionOf(handle).execute(
    sql`select o.order_id, o.blocked_by, o.review_on_if_granted, o.window_limit, o.limit_if_granted
          from melarc.hold_extension_offers(${`{${ids.join(',')}}`}::uuid[]) as o`,
  );
  for (const row of result.rows as unknown as {
    readonly order_id: string;
    readonly blocked_by: string | null;
    readonly review_on_if_granted: string | Date | null;
    readonly window_limit: string | Date | null;
    readonly limit_if_granted: string | Date | null;
  }[]) {
    facts.set(row.order_id, {
      blocked_by: row.blocked_by,
      review_on_if_granted: day(row.review_on_if_granted),
      window_limit: day(row.window_limit),
      limit_if_granted: day(row.limit_if_granted),
    });
  }
  return facts;
}
const staffOnly = (authorized: AuthorizedRequest): string => {
  if (authorized.session.principalType !== 'STAFF') {
    throw ApiException.of(ErrorCode.InsufficientAuthority, 'This act is Ops’s');
  }
  return authorized.session.principalId.toLowerCase();
};
const vendorOnly = (authorized: AuthorizedRequest): string => {
  if (authorized.session.principalType !== 'VENDOR') {
    throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
  }
  return authorized.session.principalId.toLowerCase();
};
const orderOf = (id: string): string => {
  if (!isUuid(id)) throw notFound();
  return id.toLowerCase();
};
const phoneOf = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  const phone = normalisePhone(value);
  if (phone === undefined) throw invalid('body', '/contact_number', 'number');
  return phone;
};
const text = (value: string | undefined, pointer: string): string | null =>
  screenedText(value, pointer) ?? null;

/** The database's verdict as the contract answers it: the standing, a setting, or what every run command answers. */
function refusalOfHold(error: unknown): unknown {
  const rule = guardRuleIn(error);
  switch (guardReasonIn(error)) {
    case 'INSUFFICIENT_AUTHORITY':
      return new ApiException(
        ErrorCode.InsufficientAuthority,
        statusOf(ErrorCode.InsufficientAuthority),
        'This act is Senior Ops’s',
        rule === undefined ? undefined : { rule },
      );
    case 'SETTING_MISSING':
      return new ApiException(
        ErrorCode.SettingMissing,
        statusOf(ErrorCode.SettingMissing),
        'A number of the holding area is not set for this hub',
        rule === undefined ? undefined : { rule },
      );
    case 'STATE_CONFLICT':
      return new ApiException(
        ErrorCode.StateConflict,
        statusOf(ErrorCode.StateConflict),
        'The parcel does not allow this now',
        rule === undefined ? undefined : { rule },
      );
    default:
      return refusalOfPlan(error, [], '/');
  }
}

/**
 * The holding area, the senior queue and a sender's side of a held parcel (SLICE-002, tasks B9, B2 and B3; migrations 0226 and 0227). **The database judges and writes**, each function judging its caller first; this
 * authorises, takes a retry under its key, screens what a person wrote and records the act. Nothing here changes a recipient's number or place, a price or custody: a sender's word is kept for an officer to
 * apply by the existing act.
 */
export class HoldingArea {
  readonly #options: HoldingOptions;

  constructor(options: HoldingOptions) {
    this.#options = options;
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    query: {
      readonly hubId: string | undefined;
      readonly category: string | undefined;
      readonly pageSize: number | undefined;
      readonly pageToken: string | undefined;
    },
  ): Promise<HeldParcelList> {
    staffOnly(authorized);
    const size = query.pageSize ?? PAGE;
    const cursor = query.pageToken === undefined ? undefined : decodePageToken(query.pageToken);
    if (query.pageToken !== undefined && cursor === undefined) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_token', rule: 'format' }],
      });
    }
    // A hub the grant does not reach is the empty page before any statement (`GBT-GS14`, task A1): a hub that holds many parcels and a hub that does not exist take the same short time.
    if (query.hubId !== undefined && hubOutsideStaffGrant(authorized, query.hubId)) {
      return { items: [], next_page_token: null };
    }
    // The caller's own standing for the one extension, as the write judges it: the key that works the area and the senior tier of that grant, at each parcel's hub.
    const working = authorizationForKey(authorized, WORK_KEY);
    const standingAt = (hub: string): CallerStanding => ({
      works: working !== undefined && scopeIncludesHub(working.scope, hub),
      senior: working !== undefined && meetsTier(working.grant?.tier ?? null, 'S'),
    });
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const result = await transactionOf(handle).execute(sql`
        select p.*, p.sort_at::text as sort_text,
               ((now() at time zone 'Africa/Accra')::date - (p.held_since at time zone 'Africa/Accra')::date) as age_days
          from melarc.list_held_parcels(${query.hubId ?? null}::uuid, ${query.category ?? null}, ${size + 1}, ${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid) as p`);
      const rows = result.rows as unknown as HeldRow[];
      const page = rows.slice(0, size);
      const last = page.at(-1);
      const offers = await extensionFactsOf(
        handle,
        page.map((row) => row.order_id),
      );
      return {
        items: page.map((row) => ({
          order_id: row.order_id,
          order_code: row.order_code,
          hub_id: row.hub_id,
          // A list shows no number, however it was typed into a name or a note (the record is the authorised detail).
          recipient_name: maskPhoneNumbers(row.recipient_name),
          category: row.category,
          confirmation_state: row.confirmation_state,
          fulfilment_state: row.fulfilment_state,
          held_since: row.held_since === null ? null : instant(row.held_since),
          age_days: row.age_days,
          failed_days: row.failed_days,
          contact_owner: row.contact_owner,
          committed_date: day(row.committed_date),
          last_reason: row.last_reason,
          follow_up:
            row.follow_up_purpose === null
              ? null
              : {
                  purpose: row.follow_up_purpose,
                  follow_up_date: day(row.follow_up_date),
                  note: maskPhoneNumbers(row.follow_up_note ?? ''),
                },
          extension_expires_on: day(row.extension_expires_on),
          extension_date_limit: day(row.extension_date_limit),
          review_on: day(row.review_on),
          extension_offer: extensionOffer(offers.get(row.order_id), standingAt(row.hub_id)),
          issue: row.issue,
          senior_review:
            row.senior_reason === null || row.senior_opened_at === null
              ? null
              : { reason_code: row.senior_reason, opened_at: instant(row.senior_opened_at) },
          next_step: row.next_step,
          custody: row.custody,
          instruction:
            row.instruction_type === null ||
            row.instruction_source === null ||
            row.instruction_at === null
              ? null
              : {
                  source: row.instruction_source,
                  type: row.instruction_type,
                  recorded_at: instant(row.instruction_at),
                },
        })),
        next_page_token:
          rows.length > size && last !== undefined
            ? encodePageToken({ createdAt: last.sort_text, id: last.order_id })
            : null,
      };
    });
  }

  followUp(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<FollowUpBody>,
  ) {
    staffOnly(authorized);
    const order = orderOf(orderId);
    const { body } = command;
    const note = text(body.note, '/note');
    if (note === null) throw invalid('body', '/note', 'required');
    return this.#command(
      authorized,
      correlationId,
      'recordHoldFollowUp',
      command,
      201,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select melarc.record_hold_follow_up(${order}::uuid, ${body.purpose}, ${body.follow_up_date ?? null}::date, ${note}) as id`,
        );
        const id = String((result[0] as { id: unknown }).id);
        await this.#options.audit.write(handle, {
          code: 'dispatch.hold.follow_up_set',
          enhanced: false,
          outcome: 'SUCCEEDED',
          note,
          object: { type: 'Order', id: order },
          responsibleHubId: await this.#hubOf(handle, order),
          detail: { purpose: body.purpose, follow_up_date: body.follow_up_date ?? null },
        });
        return {
          id,
          order_id: order,
          purpose: body.purpose,
          follow_up_date: body.follow_up_date ?? null,
        };
      },
      undefined,
      order,
    );
  }

  escalate(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<EscalationBody>,
  ) {
    staffOnly(authorized);
    const order = orderOf(orderId);
    const { body } = command;
    const note = text(body.note, '/note');
    if (note === null) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'An escalation says why, in words');
    }
    return this.#command(
      authorized,
      correlationId,
      'escalateRecipientConfirmation',
      command,
      200,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select melarc.escalate_recipient_confirmation(${order}::uuid, ${body.reason_code}, ${note}) as hub`,
        );
        const hub = String((result[0] as { hub: unknown }).hub);
        await this.#options.audit.write(handle, {
          code: 'dispatch.confirmation.escalated',
          enhanced: false,
          outcome: 'SUCCEEDED',
          note,
          object: { type: 'Order', id: order },
          responsibleHubId: hub,
          resultingState: 'ESCALATED',
          detail: { reason_code: body.reason_code },
        });
        return { order_id: order, state: 'ESCALATED' as const, reason_code: body.reason_code };
      },
      undefined,
      order,
    );
  }

  extend(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<ExtensionBody>,
  ) {
    staffOnly(authorized);
    // Senior Ops' standing is the grant's tier; an Ops Staff member holds the key and not the standing.
    const senior = meetsTier(authorized.grant?.tier ?? null, 'S');
    if (!senior) {
      throw ApiException.of(ErrorCode.InsufficientAuthority, 'An extension is Senior Ops’s');
    }
    const order = orderOf(orderId);
    const reason = text(command.body.reason, '/reason');
    const agreement = text(command.body.vendor_agreement, '/vendor_agreement');
    if (reason === null || agreement === null) {
      throw ApiException.of(
        ErrorCode.ReasonRequired,
        'An extension records the reason and the Vendor’s agreement',
      );
    }
    return this.#command(
      authorized,
      correlationId,
      'decideHoldExtension',
      command,
      201,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select out_hub, out_expires_on, out_original_deadline, out_late, out_date_limit from melarc.decide_hold_extension(${order}::uuid, ${reason}, ${agreement}, ${senior})`,
        );
        const made = result[0] as {
          out_hub: string;
          out_expires_on: string | Date;
          out_original_deadline: string | Date;
          out_late: boolean;
          out_date_limit: string | Date | null;
        };
        // The review moves to the extended day; the last day a new delivery day may be agreed for, where that part was still open.
        const answer = {
          order_id: order,
          expires_on: dayOf(made.out_expires_on),
          original_deadline: dayOf(made.out_original_deadline),
          late_approval: made.out_late,
          delivery_date_limit: day(made.out_date_limit),
        };
        await this.#options.audit.write(handle, {
          code: 'dispatch.hold.extended',
          enhanced: false,
          outcome: 'SUCCEEDED',
          note: `${reason} | Vendor agreement: ${agreement}`,
          object: { type: 'Order', id: order },
          responsibleHubId: made.out_hub,
          detail: {
            expires_on: answer.expires_on,
            original_deadline: answer.original_deadline,
            late_approval: answer.late_approval,
            delivery_date_limit: answer.delivery_date_limit,
          },
        });
        return answer;
      },
      undefined,
      order,
    );
  }

  reinstate(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<ReinstatementBody>,
  ) {
    staffOnly(authorized);
    const order = orderOf(orderId);
    const note = text(command.body.note, '/note');
    if (note === null) throw invalid('body', '/note', 'required');
    return this.#command(
      authorized,
      correlationId,
      'reinstateRefusedConfirmation',
      command,
      200,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select out_hub, out_reinstated, out_recipient_recorded, out_vendor_recorded from melarc.reinstate_refused_confirmation(${order}::uuid, ${command.body.party}, ${note})`,
        );
        const made = result[0] as {
          out_hub: string;
          out_reinstated: boolean;
          out_recipient_recorded: boolean;
          out_vendor_recorded: boolean;
        };
        await this.#options.audit.write(handle, {
          code: 'dispatch.confirmation.reinstated',
          enhanced: false,
          outcome: 'SUCCEEDED',
          note,
          object: { type: 'Order', id: order },
          responsibleHubId: made.out_hub,
          ...(made.out_reinstated ? { resultingState: 'AWAITING_ATTEMPT' } : {}),
          detail: { recorded: command.body.party, reinstated: made.out_reinstated },
        });
        return {
          order_id: order,
          reinstated: made.out_reinstated,
          recipient_recorded: made.out_recipient_recorded,
          vendor_recorded: made.out_vendor_recorded,
        };
      },
      undefined,
      order,
    );
  }

  assist(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<AssistanceBody>,
  ) {
    const vendor = vendorOnly(authorized);
    const order = orderOf(orderId);
    const { body } = command;
    const kind = body.response_type;
    const phone = phoneOf(body.contact_number);
    const name = text(body.contact_name, '/contact_name');
    const note = text(body.note, '/note');
    return this.#command(
      authorized,
      correlationId,
      'submitVendorContactAssistance',
      command,
      202,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select melarc.record_contact_instruction(${order}::uuid, 'PORTAL', ${kind}, ${phone}, ${name}, ${note}, null, null) as id`,
        );
        return { instruction_id: String((result[0] as { id: unknown }).id) };
      },
      { type: 'VENDOR', id: vendor },
    );
  }

  holdInstruction(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<HoldInstructionBody>,
  ) {
    const vendor = vendorOnly(authorized);
    const order = orderOf(orderId);
    const note = text(command.body.note, '/note');
    return this.#command(
      authorized,
      correlationId,
      'recordVendorHoldInstruction',
      command,
      201,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select melarc.record_vendor_hold_instruction(${order}::uuid, ${command.body.instruction_type}, ${note}) as id`,
        );
        return { instruction_id: String((result[0] as { id: unknown }).id) };
      },
      { type: 'VENDOR', id: vendor },
    );
  }

  contactInstruction(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
    command: Command<ContactInstructionBody>,
  ) {
    staffOnly(authorized);
    const order = orderOf(orderId);
    const { body } = command;
    const phone = phoneOf(body.contact_number);
    const name = text(body.contact_name, '/contact_name');
    const note = text(body.note, '/note');
    const from = text(body.from_name, '/from_name');
    const role = text(body.from_role, '/from_role');
    return this.#command(
      authorized,
      correlationId,
      'recordContactInstruction',
      command,
      201,
      async (handle) => {
        const result = await this.#execute(
          handle,
          sql`select melarc.record_contact_instruction(${order}::uuid, ${body.source}, ${body.kind}, ${phone}, ${name}, ${note}, ${from}, ${role}) as id`,
        );
        return { instruction_id: String((result[0] as { id: unknown }).id) };
      },
      undefined,
      order,
    );
  }

  async contactException(
    authorized: AuthorizedRequest,
    correlationId: string,
    orderId: string,
  ): Promise<unknown> {
    const kind = authorized.session.principalType;
    if (kind !== 'STAFF' && kind !== 'VENDOR') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const order = orderOf(orderId);
    const answer = await this.#options.runner.read(authorized, correlationId, async (handle) => {
      const result = await this.#execute(
        handle,
        sql`select melarc.order_contact_exception(${order}::uuid) as answer`,
      );
      return (result[0] as { answer: ExceptionRead }).answer;
    });
    const { vendor_organization_id: vendor, notices, ...read } = answer;
    if (kind === 'VENDOR')
      return { ...read, notices: notices.map((notice) => vendorNoticeOf(notice)) };
    const portal = notices.some((notice) => notice.channels.includes('PORTAL'));
    const access =
      typeof vendor === 'string' && portal
        ? await this.#portalAccess(authorized, correlationId, vendor)
        : undefined;
    return { ...read, notices: staffNoticesOf(notices, access) };
  }

  /**
   * Whether the Vendor's portal can be read (X119), under the officer's own key for Vendor records and within its hubs: what the officer may not see is unknown, and never guessed.
   */
  async #portalAccess(
    authorized: AuthorizedRequest,
    correlationId: string,
    vendorOrganizationId: string,
  ): Promise<PortalAccess> {
    const forVendors = authorizationForKey(authorized, 'vendor.read');
    if (forVendors === undefined) return 'UNKNOWN';
    return this.#options.runner.read(forVendors, correlationId, async (handle) => {
      const organisation = await transactionOf(handle).execute(
        sql`select responsible_hub_id from vendor_organization where id = ${vendorOrganizationId}::uuid`,
      );
      const hub = (organisation.rows[0] as { responsible_hub_id: string } | undefined)
        ?.responsible_hub_id;
      if (hub === undefined || !scopeIncludesHub(forVendors.scope, hub)) return 'UNKNOWN';
      const accounts = await transactionOf(handle).execute(
        sql`select count(*)::int as total, count(*) filter (where status = 'ACTIVE')::int as active from vendor_account where vendor_organization_id = ${vendorOrganizationId}::uuid`,
      );
      const found = accounts.rows[0] as { total: number; active: number };
      if (found.total === 0) return 'NO_ACCOUNT';
      return found.active > 0 ? 'AVAILABLE' : 'SUSPENDED';
    });
  }

  async #execute(handle: TransactionHandle, statement: SQL): Promise<readonly unknown[]> {
    try {
      const result = await transactionOf(handle).execute(statement);
      return result.rows;
    } catch (error) {
      throw refusalOfHold(error);
    }
  }

  async #hubOf(handle: TransactionHandle, order: string): Promise<string> {
    const found = await transactionOf(handle).execute(
      sql`select responsible_hub_id from recipient_confirmation where order_id = ${order}::uuid`,
    );
    const hub = (found.rows[0] as { responsible_hub_id: string } | undefined)?.responsible_hub_id;
    if (hub === undefined) throw notFound();
    return hub;
  }

  /**
   * One command under its `Idempotency-Key`: a retry is told what the first was told, and another request under the key is refused. **A write that was made is counted once, after the commit** (`delivery_hold_acts_total`):
   * a retry told the stored answer, an act refused and one that rolled back count nothing.
   */
  async #command<Body, Answer>(
    authorized: AuthorizedRequest,
    correlationId: string,
    operationId: HoldOperation,
    command: Command<Body>,
    status: number,
    act: (handle: TransactionHandle) => Promise<Answer>,
    principal: { readonly type: 'STAFF' | 'VENDOR'; readonly id: string } = {
      type: 'STAFF',
      id: authorized.session.principalId.toLowerCase(),
    },
    /** The order a staff command is about: a retry is told its stored answer only to a session that reaches it now. */
    reaches?: string,
  ): Promise<Answer> {
    if (!isIdempotencyKey(command.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const { runner, idempotency } = this.#options;
    const made = committedOutcome<true>();
    const answer = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const scope = {
        principalType: principal.type,
        principalId: principal.id,
        operationId,
        key: command.idempotencyKey,
      } as const;
      const replay = await beginCommand<Answer>(idempotency, handle, scope, command.fingerprint);
      if (replay !== undefined) {
        // A stored answer is told only to a session that reaches the order now (the record is read under the caller's own scope): the same officer under a session that has lost the hub is told what a parcel that is not there is told.
        if (reaches !== undefined) await this.#hubOf(handle, reaches);
        return replay;
      }
      const answer = await act(handle);
      await completeCommand(idempotency, handle, scope, status, answer);
      made.made(true);
      return answer;
    });
    if (made.committed() === true) countHoldAct(this.#options.metrics, operationId);
    return answer;
  }
}
