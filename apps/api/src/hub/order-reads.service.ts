import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import {
  authorizationForKey,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { primaryHubOfStaff } from '../platform/lookup/primary-hub.js';
import { loadOrder, orderViewOf, type OrderView } from './order-view.js';

/** The parts of a recipient that a correction names, as the record keeps them and as the audit event names them (`recipient.name`, `recipient.phone` and `recipient.address`): never a value, which holds a person's details. */
const RECIPIENT_PARTS = [
  ['name', 'recipient.name'],
  ['phone', 'recipient.phone'],
  ['location', 'recipient.address'],
] as const;

const objectOf = (value: unknown): Record<string, unknown> => {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
};

/**
 * What an amendment record says changed, in names only. An amendment before the price froze names the members of the order (`recipient`, `size_class`, ...); **the correction of a confirmed order's recipient names the
 * parts of the recipient that were corrected** (Run G2, Part 1, item 3), so that the history says that it was the name, the phone or the address and not that "the recipient" changed.
 */
function changedOf(row: { kind: string; before: unknown; after: unknown }): string[] {
  const after = objectOf(row.after);
  if (row.kind !== 'RECIPIENT_CORRECTION') return Object.keys(after).toSorted();
  const was = objectOf(objectOf(row.before).recipient);
  const became = objectOf(after.recipient);
  return RECIPIENT_PARTS.filter(
    ([part]) => JSON.stringify(was[part]) !== JSON.stringify(became[part]),
  )
    .map(([, name]) => name)
    .toSorted();
}

export interface OrderReadsOptions {
  readonly runner: Pick<OperationRunner, 'read'>;
  readonly audit: AuditWriter;
}

/**
 * What a vendor is shown of an order, **by allowlist** (37.6; the contract's `getOrder`: the locked price and never its inputs): a member added to the staff's view is not a vendor's until it is named here. The
 * recipient, the serial or IMEI, the officer who judged the size, the carrier's cost, **the components of the price** (they name the margin and the carrier's cost), the zones, the hub and the date override stay
 * with the staff.
 */
const SHOWN_TO_A_VENDOR = [
  'id',
  'code',
  'pickup_intake_id',
  'intake_parcel_id',
  'intake_parcel_state',
  'commercial_state',
  'fulfilment_state',
  'size_class',
  'lane',
  'commercial_mode',
  'is_high_value',
  'locked_price',
  'payer_allocation',
  'derived_delivery_date',
  'requested_delivery_date',
  'service_level',
  'delivery_attempt_count',
] as const;

/** The order a vendor reads: the members named above and no other. */
export type VendorOrderView = Partial<Pick<OrderView, (typeof SHOWN_TO_A_VENDOR)[number]>>;

/** An order as one session reads it, and the `ETag` of what that session was shown. */
/** What the staff of the order's hub read besides the order: how it was corrected before it froze, and whether its arrival was reversed. */
export interface OrderHistory {
  readonly amendments: readonly {
    readonly id: string;
    readonly amended_by: string;
    readonly amended_at: string;
    readonly note: string;
    readonly changed: readonly string[];
    /** What the record is of (D-S7-1): an amendment before the price froze, or the correction of the recipient of a confirmed order. */
    readonly kind: 'AMENDMENT' | 'RECIPIENT_CORRECTION';
  }[];
  readonly reversal: {
    readonly id: string;
    readonly reversed_by: string;
    readonly reversed_at: string;
    readonly note: string;
  } | null;
  /** The position of the records after the ones shown, or null when every record is (Run H, item 6): `getOrder` shows the first page of the history and `listOrderAmendments` the rest. */
  readonly amendments_next_page_token: string | null;
  /** How many records the history has in all, so that a screen says how many are not shown. */
  readonly amendments_total: number;
}

/** One amendment record of an order, by name and never by value. */
export type AmendmentView = OrderHistory['amendments'][number];

/**
 * **A page of an order's history** (Run H, item 6): the records in the order they were made, the position after the last in the order of the list (the moment the database wrote it and the id, so that a record made
 * between two reads is never between two pages). `total` is the number of records the order has.
 */
export interface AmendmentPage {
  readonly items: readonly AmendmentView[];
  readonly next_page_token: string | null;
}

/** The position of a page of the approved changes of an order: the sequence of the oldest change already read, opaque to a client. */
const adjustmentTokenOf = (sequence: number): string =>
  Buffer.from(JSON.stringify({ before: sequence })).toString('base64url');

/** The sequence a page token names, or undefined for a token that is not one this read gave. */
function adjustmentPositionOf(token: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    const before = (parsed as { before?: unknown } | null)?.before;
    return typeof before === 'number' && Number.isSafeInteger(before) && before >= 1
      ? before
      : undefined;
  } catch {
    return undefined;
  }
}

/** One approved change of where an order goes, as the contract's `OrderTermsAdjustment` says it. */
export interface TermsAdjustmentView {
  readonly id: string;
  readonly kind: string;
  readonly sequence: number;
  readonly price_delta: { readonly amount_minor: number; readonly currency: 'GHS' };
  readonly decided_at: string;
}

/** A page of the approved changes of an order's terms, newest first (`listOrderTermsAdjustments`). */
export interface TermsAdjustmentPage {
  readonly items: readonly TermsAdjustmentView[];
  readonly next_page_token: string | null;
}

export interface ReadOrder {
  readonly order: ((OrderView & OrderHistory) | VendorOrderView) & {
    readonly terms_in_force?: Record<string, unknown>;
  };
  readonly etag: string;
}

/** The vendor-facing summary of a closed intake (`IntakeSummary`): the orders of the parcels that arrived, each with what a vendor may know of it, and nothing else. */
export interface IntakeSummaryView {
  readonly intake_id: string;
  readonly pickup_request_id: string;
  readonly closed_at: string;
  /** 1 for an intake that was closed once; each reopen and new close makes the next (D-CL9, migration `0191`): the summary a vendor reads is the corrected one, and says which. */
  readonly version: number;
  readonly orders: readonly {
    readonly id: string;
    readonly code: string;
    readonly recipient_name: string;
    readonly service_area: string;
    readonly size_class?: string;
    readonly locked_price?: { readonly amount_minor: number; readonly currency: 'GHS' };
    /** Who pays what of the locked price (D-S7-10): shown where the price is, and left out where it is not. */
    readonly payer_allocation?: { readonly sender_minor: number; readonly recipient_minor: number };
    readonly commercial_state: string;
  }[];
}

const DOMAIN = 'melarc.order-etag.v1';
const ORDER_ETAG = /^"[A-Za-z0-9_-]{43}"$/;

/**
 * The `ETag` of an order as a session reads it (S1.38; `getOrder` is the read that returns the order's `ETag`, which a payer correction takes back): an opaque strong validator, the digest of what the read
 * returned and of the order's durable `version`, which the database moves for any change to the row. A vendor's `ETag` is the digest of the vendor's own shape, so it never says anything the vendor is not shown.
 */
export function orderEtagOf(shown: object, version: number): string {
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new RangeError('A record version is a non-negative safe integer');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([DOMAIN, version, shown]), 'utf8')
    .digest('base64url');
  return `"${digest}"`;
}

/** Whether the header is exactly the current ETag of the order. Missing, weak, a list, unquoted, another form and different all answer `false`. */
export function orderEtagMatches(header: string | undefined, current: string): boolean {
  return typeof header === 'string' && ORDER_ETAG.test(header) && header === current;
}

/** The order a vendor reads. */
export function vendorOrderViewOf(view: OrderView): VendorOrderView {
  const shown = new Set<string>(SHOWN_TO_A_VENDOR);
  const picked: VendorOrderView = Object.fromEntries(
    Object.entries(view).filter(([member]) => shown.has(member)),
  );
  return picked;
}

/** The only members of a destination's zone a vendor is told: where the parcel goes in the public sense (the service area and the zone as named), never the alias or an officer's authorization note. */
const VENDOR_ROUTE_MEMBERS = [
  'scope',
  'zone_id',
  'zone_code',
  'zone_name',
  'service_area',
] as const;
export function publicRouteOf(snapshot: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    VENDOR_ROUTE_MEMBERS.filter((member) => snapshot[member] !== undefined).map((member) => [
      member,
      snapshot[member],
    ]),
  );
}

const isoOf = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/**
 * The reads of the orders and of the closed intake (S1.38; features/hub/itemization.md sections 5.1 and 5.2; `AC-SLICE-001-46` and `-56`):
 *
 * - **`getOrder`** (`pricing.read`): the order with the state of its parcel and the `ETag` of what the session was shown. Staff see the whole order in the hubs of their grant (a hub that is not the caller's own is
 *   audited as every staff read is); a vendor reads only its own orders and never the recipient, the serial or IMEI, the officer who judged the size or the carrier's cost; **another vendor's order, and an order of
 *   another hub, is one that does not exist**. The authoritative price is the `locked_price` and the booking's estimate is a different thing, kept apart (`AC-SLICE-001-56`).
 * - **`getIntakeSummary`** (`pickup.read`): the vendor-facing intake-completed and order summary, from one function of the database that reads the closed intake and its orders and returns what a vendor may know;
 *   no blind count, declaration, discrepancy, evidence or adjudication is in what it reads or returns, so no code path can leak one. An intake that is not closed, that another vendor owns or that is in another
 *   hub is one that does not exist. **A price is shown to the owning vendor, and to staff only where their own `pricing.read` grant also reaches the intake's hub** (the Product Owner's decision of 22 November 2026,
 *   OB-S1-155): the staff's operational summary needs `pickup.read` and the money needs the grant of the money, so an officer who holds the first and not the second (or holds it for another hub) is given no
 *   `locked_price` at all. The amount is left out on the server, never shown as zero: a zero is a price that is zero.
 */
export class HubOrderReads {
  readonly #options: OrderReadsOptions;

  constructor(options: OrderReadsOptions) {
    this.#options = options;
  }

  async getOrder(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<ReadOrder> {
    const principal = authorized.session.principalType;
    if (principal !== 'STAFF' && principal !== 'VENDOR') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    // **One snapshot** (the review of 20 November 2026, finding 6): the order, its history and the hub's baseline are read in statements of one transaction, and at the default isolation each statement sees what
    // had committed when it began, so an amendment or a reversal that committed between them was shown as the history of an order that does not yet have it. At `REPEATABLE READ` they are one picture.
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const row = await loadOrder(tx, id);
        if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        // The version comes with the row, in one statement: a second read could see a correction that committed in between (old data with the new version).
        const version = Number(row.version);
        const view = orderViewOf(row);
        if (principal === 'STAFF') {
          const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
          if (row.responsible_hub_id !== baseline) {
            await this.#options.audit.write(handle, {
              code: 'auth.hub_boundary.crossed',
              enhanced: true,
              outcome: 'SUCCEEDED',
              object: { type: 'Order', id },
              responsibleHubId: row.responsible_hub_id,
            });
          }
          // The ETag is the digest of the order as the other acts recompute it, never of the history beside it.
          return {
            order: {
              ...view,
              ...(await this.#historyOf(tx, id)),
              ...(await this.#termsInForce(tx, id, row.locked_price_minor !== null, true)),
            },
            etag: orderEtagOf(view, version),
          };
        }
        // A vendor has no policy on the parcels (the hub's inside): the one thing of its parcel it is told is read through a function of the database that answers for the vendor's own order alone (D-S7-4: a
        // parcel that did not come is told as one that was not received, with no price and nothing to pay).
        const parcelState =
          row.intake_parcel_id === null ? null : await this.#parcelStateForVendor(tx, id);
        const shown = vendorOrderViewOf({ ...view, intake_parcel_state: parcelState });
        // The terms in force, where the vendor is shown a price at all (a parcel that was written off has none) and never the recipient's address.
        const terms = await this.#termsInForce(
          tx,
          id,
          shown.locked_price !== null && shown.locked_price !== undefined,
          false,
        );
        return { order: { ...shown, ...terms }, etag: orderEtagOf(shown, version) };
      },
      { isolation: 'REPEATABLE READ' },
    );
  }

  /**
   * The terms in force of a frozen order (`melarc.order_terms_in_force`, migration 0129; `Order.terms_in_force`, 5.123.0): the route, the address, the price and the approved debits and credits, from the one
   * calculation every authorized read and the commercial gate use. The locked price and the snapshots of the order stay as they were beside it. **Never the address for a vendor**: an order is read by its vendor
   * without the recipient.
   */
  async #termsInForce(
    tx: ReturnType<typeof transactionOf>,
    id: string,
    frozen: boolean,
    withAddress: boolean,
  ): Promise<{ terms_in_force?: Record<string, unknown> }> {
    if (!frozen) return {};
    const found = await tx.execute(sql`select melarc.order_terms_in_force(${id}::uuid) as terms`);
    const raw = (found.rows[0] as { terms?: unknown } | undefined)?.terms;
    if (raw === undefined || raw === null) return {};
    const terms = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
      destination_zone_snapshot: Record<string, unknown>;
      location: { address?: string; landmark?: string };
      price_total_minor: number;
      changes: number;
      adjustments: {
        id: string;
        kind: string;
        sequence: number;
        price_delta_minor: number;
        decided_at: string;
      }[];
    };
    return {
      terms_in_force: {
        // Staff see the snapshot as kept. A vendor is given its own explicit list: the route and the service area, never an officer's authorization note or the alias that decided the zone.
        destination_zone_snapshot: withAddress
          ? terms.destination_zone_snapshot
          : publicRouteOf(terms.destination_zone_snapshot),
        ...(withAddress
          ? {
              location: {
                address: terms.location.address ?? '',
                ...(terms.location.landmark === undefined
                  ? {}
                  : { landmark: terms.location.landmark }),
              },
            }
          : {}),
        price: { amount_minor: terms.price_total_minor, currency: 'GHS' },
        changes: terms.changes,
        // The window is the latest twenty-five: the rest is read, a page at a time, from `listOrderTermsAdjustments`, from the position this token names (the sequence of the oldest change shown).
        adjustments_next_page_token:
          terms.adjustments.length < terms.changes && terms.adjustments[0] !== undefined
            ? adjustmentTokenOf(terms.adjustments[0].sequence)
            : null,
        adjustments: terms.adjustments.map((each) => ({
          id: each.id,
          kind: each.kind,
          sequence: each.sequence,
          price_delta: { amount_minor: each.price_delta_minor, currency: 'GHS' },
          decided_at: new Date(each.decided_at).toISOString(),
        })),
      },
    };
  }

  /** The state of the parcel of the vendor's own order (`melarc.vendor_order_parcel_state`, migration 0122): null for an order that is not the vendor's, whatever it says. */
  async #parcelStateForVendor(
    tx: ReturnType<typeof transactionOf>,
    id: string,
  ): Promise<string | null> {
    const found = await tx.execute(
      sql`select melarc.vendor_order_parcel_state(${id}::uuid) as state`,
    );
    const state = (found.rows[0] as { state: string | null } | undefined)?.state;
    return state ?? null;
  }

  /**
   * How the order was corrected before it froze (the members that changed, never their values) and whether its arrival was reversed. **The first page of the history only** (Run H, item 6): the order reads the same
   * whatever its history's length, and the rest is `listOrderAmendments`.
   */
  async #historyOf(tx: ReturnType<typeof transactionOf>, id: string): Promise<OrderHistory> {
    const page = await this.#amendmentsPage(tx, id, MAX_PAGE_SIZE, undefined);
    const counted = await tx.execute(
      sql`select count(*)::int as total from order_amendment where order_id = ${id}::uuid`,
    );
    const total = Number((counted.rows[0] as { total: number | string }).total);
    const reversed = (
      await tx.execute(
        sql`select id, reversed_by, reversed_at, note from order_reversal where order_id = ${id}::uuid`,
      )
    ).rows[0] as
      { id: string; reversed_by: string; reversed_at: string | Date; note: string } | undefined;
    return {
      amendments: page.items,
      amendments_next_page_token: page.next_page_token,
      amendments_total: total,
      reversal:
        reversed === undefined
          ? null
          : {
              id: reversed.id,
              reversed_by: reversed.reversed_by,
              reversed_at: timestampOf(reversed.reversed_at).toISOString(),
              note: reversed.note,
            },
    };
  }

  /** A page of the records of an order's history, oldest first, after a position. The names of what changed, never the values. */
  async #amendmentsPage(
    tx: ReturnType<typeof transactionOf>,
    id: string,
    size: number,
    after: { readonly createdAt: string; readonly id: string } | undefined,
  ): Promise<AmendmentPage> {
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    const read = (
      await tx.execute(
        sql`select id, amended_by, amended_at, amended_at::text as position_text, note, before, after, kind
               from order_amendment
              where order_id = ${id}::uuid
                and (${afterMoment}::timestamptz is null or (amended_at, id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
              order by amended_at, id
              limit ${size + 1}`,
      )
    ).rows as unknown as {
      id: string;
      amended_by: string;
      amended_at: string | Date;
      position_text: string;
      note: string;
      before: unknown;
      after: unknown;
      kind: 'AMENDMENT' | 'RECIPIENT_CORRECTION';
    }[];
    const rows = read.slice(0, size);
    const last = rows.at(-1);
    return {
      items: rows.map((row) => ({
        id: row.id,
        amended_by: row.amended_by,
        amended_at: timestampOf(row.amended_at).toISOString(),
        note: row.note,
        kind: row.kind,
        changed: changedOf(row),
      })),
      next_page_token:
        read.length > size && last !== undefined
          ? encodePageToken({ createdAt: last.position_text, id: last.id })
          : null,
    };
  }

  /**
   * `listOrderAmendments` (`pricing.read`, the staff of the order's hub; Run H, item 6): every record of an order's history, a page at a time, in a stable order. A vendor is told nothing of it (the history
   * is the hub's: `getOrder` leaves it out of a vendor's read), and an order of another hub is one that does not exist.
   */
  async listAmendments(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    filter: { readonly pageSize?: number; readonly pageToken?: string },
  ): Promise<AmendmentPage> {
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_size', rule: 'range' }],
      });
    }
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_token', rule: 'format' }],
      });
    }
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const row = await loadOrder(tx, id);
        if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
        if (row.responsible_hub_id !== baseline) {
          await this.#options.audit.write(handle, {
            code: 'auth.hub_boundary.crossed',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'Order', id },
            responsibleHubId: row.responsible_hub_id,
            relatedIds: { operation_id: 'listOrderAmendments' },
          });
        }
        return this.#amendmentsPage(tx, id, size, after);
      },
      { isolation: 'REPEATABLE READ' },
    );
  }

  /**
   * `listOrderTermsAdjustments` (`pricing.read`, the staff of the order's hub and the vendor whose order it is; Run K): **every approved change of where an order goes, however many there are**, a page at a time, newest
   * first, by a position that is stable (the sequence of the change in its order, which no change shares and none moves). `getOrder` carries the latest twenty-five and the position of the rest. An order of another
   * hub, or another vendor's, is one that does not exist.
   */
  async listTermsAdjustments(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    filter: { readonly pageSize?: number; readonly pageToken?: string },
  ): Promise<TermsAdjustmentPage> {
    const principal = authorized.session.principalType;
    if (principal !== 'STAFF' && principal !== 'VENDOR') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_size', rule: 'range' }],
      });
    }
    const before =
      filter.pageToken === undefined ? undefined : adjustmentPositionOf(filter.pageToken);
    if (filter.pageToken !== undefined && before === undefined) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_token', rule: 'format' }],
      });
    }
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const tx = transactionOf(handle);
        const row = await loadOrder(tx, id);
        if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        if (principal === 'STAFF') {
          const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
          if (row.responsible_hub_id !== baseline) {
            await this.#options.audit.write(handle, {
              code: 'auth.hub_boundary.crossed',
              enhanced: true,
              outcome: 'SUCCEEDED',
              object: { type: 'Order', id },
              responsibleHubId: row.responsible_hub_id,
              relatedIds: { operation_id: 'listOrderTermsAdjustments' },
            });
          }
        }
        const read = (
          await tx.execute(
            sql`select id, kind, sequence, price_delta_minor, decided_at from melarc.order_terms_adjustments(${id}::uuid, ${before ?? null}::integer, ${size + 1}::integer)`,
          )
        ).rows as unknown as {
          id: string;
          kind: string;
          sequence: number;
          price_delta_minor: number;
          decided_at: string | Date;
        }[];
        const rows = read.slice(0, size);
        const last = rows.at(-1);
        return {
          items: rows.map((each) => ({
            id: each.id,
            kind: each.kind,
            sequence: each.sequence,
            price_delta: { amount_minor: each.price_delta_minor, currency: 'GHS' as const },
            decided_at: timestampOf(each.decided_at).toISOString(),
          })),
          next_page_token:
            read.length > size && last !== undefined ? adjustmentTokenOf(last.sequence) : null,
        };
      },
      { isolation: 'REPEATABLE READ' },
    );
  }

  async getSummary(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<IntakeSummaryView> {
    const principal = authorized.session.principalType;
    if (principal !== 'STAFF' && principal !== 'VENDOR') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const found = await transactionOf(handle).execute(
        sql`select intake_id, pickup_request_id, closed_at, version, orders from melarc.intake_summary(${id}::uuid)`,
      );
      const row = found.rows[0] as
        | {
            intake_id: string;
            pickup_request_id: string;
            closed_at: string | Date;
            version: number;
            orders: unknown;
          }
        | undefined;
      if (row === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // The money: the owning vendor sees its own orders' prices; staff see them where the grant of the money reaches the intake's hub, which is the grant's own scope and not the operation's.
      const showPrices =
        principal === 'VENDOR' || (await this.#staffMaySeePrices(handle, authorized, id));
      const orders = (typeof row.orders === 'string' ? JSON.parse(row.orders) : row.orders) as {
        id: string;
        code: string;
        recipient_name: string;
        service_area: string;
        size_class: string | null;
        locked_price_minor: number | null;
        price_in_force_minor: number | null;
        commercial_state: string | null;
        payer_allocation: { sender_minor: number; recipient_minor: number } | null;
      }[];
      return {
        intake_id: row.intake_id,
        pickup_request_id: row.pickup_request_id,
        closed_at: isoOf(row.closed_at),
        version: row.version,
        orders: orders.map((order) => ({
          id: order.id,
          code: order.code,
          recipient_name: order.recipient_name,
          service_area: order.service_area,
          ...(order.size_class === null ? {} : { size_class: order.size_class }),
          ...(order.locked_price_minor === null || !showPrices
            ? {}
            : {
                locked_price: { amount_minor: order.locked_price_minor, currency: 'GHS' as const },
                price_in_force: {
                  amount_minor: order.price_in_force_minor ?? order.locked_price_minor,
                  currency: 'GHS' as const,
                },
              }),
          ...(order.payer_allocation === null || !showPrices
            ? {}
            : {
                payer_allocation: {
                  sender_minor: order.payer_allocation.sender_minor,
                  recipient_minor: order.payer_allocation.recipient_minor,
                },
              }),
          commercial_state: order.commercial_state ?? 'PRICED',
        })),
      };
    });
  }

  /**
   * Whether this staff reader holds `pricing.read` for the hub of the intake (OB-S1-155): the grant of that key from the session's snapshot, and its scope (never the scope of `pickup.read`, which a wider grant of
   * another key does not widen). The intake is the one the summary was just read for, in the same transaction; its hub does not change.
   */
  async #staffMaySeePrices(
    handle: Parameters<typeof transactionOf>[0],
    authorized: AuthorizedRequest,
    intakeId: string,
  ): Promise<boolean> {
    const pricing = authorizationForKey(authorized, 'pricing.read');
    if (pricing === undefined) return false;
    const hub = (
      (
        await transactionOf(handle).execute(
          sql`select responsible_hub_id from pickup_intake where id = ${intakeId}::uuid`,
        )
      ).rows[0] as { responsible_hub_id?: string } | undefined
    )?.responsible_hub_id;
    return typeof hub === 'string' && scopeIncludesHub(pricing.scope, hub);
  }
}
