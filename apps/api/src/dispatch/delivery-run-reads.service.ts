import { sql, type SQL } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { auditForeignHubs } from './delivery-run-audit.js';
import { DELIVERY_RUN_STATES } from './delivery-run.schema.js';
import {
  cardsOf,
  readDeliveryRun,
  readRiderDraftRun,
  RUN_COLUMNS,
  runSummaryOf,
  visitSubjectOf,
  type DeliveryRunRow,
  type DeliveryRunView,
} from './delivery-run-view.js';
import { blockersOf, reviewTokenOf } from './delivery-run-approval-view.js';
import type { DeliveryCardView } from './delivery-card.js';
import { maskedCardOf, type MaskedDeliveryCardView } from './recipient-queue.js';
import { rankedPoolOf, type RankedPoolRow } from './ready-pool-reader.js';
import { decodePoolToken, pageOfPool, visitsOf, type Priority, type Visit } from './ready-pool.js';
import { revisionsOf } from './delivery-run-revision.js';
import type { RouteSuggestionPort } from './route-suggestion.port.js';

const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReadyPoolFilter {
  readonly serviceDate?: string;
  readonly hubId?: string;
  readonly zoneId?: string;
  readonly locality?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

export interface DeliveryRunListFilter {
  readonly hubId?: string;
  readonly state?: string;
  readonly serviceDate?: string;
  readonly unassigned?: string;
  readonly pageSize?: number;
  readonly pageToken?: string;
}

/** openapi.yaml `ReadyPoolOrder`. */
export interface ReadyPoolOrderView {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly commercial_state: string;
  readonly confirmation_state: string;
  /** The card as staff are given it (the pool is staff's alone): the number as a hint, and no number in any words. */
  readonly card: MaskedDeliveryCardView;
  readonly zone: {
    readonly id: string;
    readonly name: string;
    readonly service_area: string | null;
    readonly locality: string | null;
  };
  readonly visit_key: string;
  readonly visit_size: number;
  readonly priority: Priority;
  readonly suggested_position?: number;
  /** Opaque: what a planner reviews of this order as this read saw it (`melarc.order_planning_revision`), to be sent back in `reviewed` when the order is saved on a run. */
  readonly revision: string;
}

export interface ReadyPoolPage {
  readonly items: readonly ReadyPoolOrderView[];
  readonly next_page_token: string | null;
}

export interface DeliveryRunPage {
  readonly items: readonly DeliveryRunView[];
  readonly next_page_token: string | null;
}

export interface DeliveryRunReadsOptions {
  readonly runner: Pick<OperationRunner, 'read'>;
  readonly audit: AuditWriter;
  readonly suggestions: RouteSuggestionPort;
}

const invalid = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer, rule }],
  });

const notFound = (): ApiException => ApiException.of(ErrorCode.NotFound, 'Not found');

function pageSizeOf(size: number | undefined): number {
  const asked = size ?? DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(asked) || asked < 1 || asked > MAX_PAGE_SIZE) {
    throw invalid('/page_size', 'range');
  }
  return asked;
}

/** A parcel of the pool with its card. */
interface PoolEntry {
  readonly row: RankedPoolRow;
  readonly card: DeliveryCardView;
}

/** What one page of the pool is made of, decided from the day's whole pool before any port is asked for a suggestion (a pure judgement). */
interface PoolSelection {
  readonly visits: ReadonlyMap<string, Visit>;
  readonly chosen: readonly PoolEntry[];
  readonly page: { readonly items: readonly PoolEntry[]; readonly next: string | null };
}

function selectPoolPage(
  rows: readonly RankedPoolRow[],
  cards: ReadonlyMap<string, DeliveryCardView>,
  filter: ReadyPoolFilter,
  after: ReturnType<typeof decodePoolToken>,
  size: number,
): PoolSelection {
  const items = rows.flatMap((row) => {
    const card = cards.get(row.order_id);
    // Every parcel of the pool has its card: one without is a fault that is seen, never an item made up.
    if (card === undefined) throw new Error(`No card for the pool order ${row.order_id}`);
    return [{ row, card }];
  });
  // The visits are of the whole day's pool, before any filter: a zone or a locality never splits one.
  const visits = visitsOf(
    items.map(({ row, card }) => visitSubjectOf(row.responsible_hub_id, card)),
  );
  const locality = filter.locality?.trim().toLowerCase();
  const chosen = items.filter(
    ({ row }) =>
      (filter.zoneId === undefined || row.zone_id === filter.zoneId.toLowerCase()) &&
      (locality === undefined || row.locality?.trim().toLowerCase() === locality),
  );
  const page = pageOfPool(
    chosen.map(({ row, card }) => ({
      level: row.priority.level,
      createdAt: row.created_at,
      id: row.order_id,
      row,
      card,
    })),
    after,
    size,
  );
  return { visits, chosen, page };
}

/**
 * `listReadyPool`, `listDeliveryRuns` and `getDeliveryRun` (SLICE-002, task C1; openapi.yaml; features/dispatch/delivery-run-build.md; the plan's
 * §C1 items 1, 2 and 8).
 *
 * - **The scope is the database's**: staff read the runs of the hubs of the grant (row-level security), and the pool through a function that judges
 *   the key and the hubs; a rider reads a run only once it is dispatched and assigned to it (the draft's planning read is task C4's).
 * - **The pool is a view, not a promise**: eligibility is judged again when a parcel is taken. Its rank is a recommendation (ready-pool.ts), its visits
 *   derived at the moment of the reading.
 * - **A staff read outside the actor's own hub is audited, without contents**.
 */
export class DeliveryRunReads {
  readonly #options: DeliveryRunReadsOptions;

  constructor(options: DeliveryRunReadsOptions) {
    this.#options = options;
  }

  async pool(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: ReadyPoolFilter,
  ): Promise<ReadyPoolPage> {
    const size = pageSizeOf(filter.pageSize);
    const after = filter.pageToken === undefined ? undefined : decodePoolToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined)
      throw invalid('/page_token', 'format');
    const serviceDate = filter.serviceDate;
    if (serviceDate === undefined || !DATE.test(serviceDate))
      throw invalid('/service_date', 'required');
    if (filter.hubId !== undefined && !isUuid(filter.hubId)) throw invalid('/hub_id', 'format');
    if (filter.zoneId !== undefined && !isUuid(filter.zoneId)) throw invalid('/zone', 'format');
    // A hub the grant does not reach is an empty page and no statement, as on every work list.
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null };
    }
    const { selection, revisions } = await this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const ranked = await rankedPoolOf(handle, serviceDate, filter.hubId);
        await auditForeignHubs(
          this.#options.audit,
          handle,
          authorized,
          ranked.map((row) => row.responsible_hub_id),
          'listReadyPool',
        );
        const cards = await cardsOf(
          handle,
          ranked.map((row) => row.order_id),
        );
        const chosen = selectPoolPage(ranked, cards, filter, after, size);
        // The revision of each parcel of the page is asked in the snapshot that gave its card: what a planner reviews and the revision it sends back are of one moment (F1 of the review of Batch 11).
        return {
          selection: chosen,
          revisions: await revisionsOf(
            handle,
            chosen.page.items.map(({ row }) => row.order_id),
          ),
        };
      },
      ONE_SNAPSHOT,
    );
    return this.#poolPage(selection, revisions);
  }

  async #poolPage(
    selection: PoolSelection,
    revisions: ReadonlyMap<string, string | null>,
  ): Promise<ReadyPoolPage> {
    const { chosen, page, visits } = selection;
    const suggested = await this.#options.suggestions.suggest(
      chosen.map(({ row, card }) => ({ orderId: row.order_id, address: card.destination.address })),
    );
    return {
      items: page.items.map(({ row, card }) => {
        const visit = visits.get(row.order_id);
        const position = suggested?.get(row.order_id);
        const revision = revisions.get(row.order_id);
        // Every parcel of the page has its revision: one without is a fault that is seen, never an item made up.
        if (revision === undefined || revision === null) {
          throw new Error(`No revision for the pool order ${row.order_id}`);
        }
        return {
          order_id: row.order_id,
          responsible_hub_id: row.responsible_hub_id,
          commercial_state: row.commercial_state,
          confirmation_state: row.confirmation_state,
          // Only staff read the pool: the card is the staff form, the number as a hint and any number in its words masked (the visit, the zone and the suggestion above were made from the whole card).
          card: maskedCardOf(card),
          zone: {
            id: row.zone_id ?? '',
            name: card.zone_name,
            service_area: row.service_area,
            locality: row.locality,
          },
          visit_key: visit?.key ?? row.order_id,
          visit_size: visit?.size ?? 1,
          priority: row.priority,
          revision,
          ...(position === undefined ? {} : { suggested_position: position }),
        };
      }),
      next_page_token: page.next,
    };
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: DeliveryRunListFilter,
  ): Promise<DeliveryRunPage> {
    const size = pageSizeOf(filter.pageSize);
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined)
      throw invalid('/page_token', 'format');
    if (filter.hubId !== undefined && !isUuid(filter.hubId)) throw invalid('/hub_id', 'format');
    if (
      filter.state !== undefined &&
      !(DELIVERY_RUN_STATES as readonly string[]).includes(filter.state)
    ) {
      throw invalid('/state', 'enum');
    }
    if (filter.serviceDate !== undefined && !DATE.test(filter.serviceDate)) {
      throw invalid('/service_date', 'format');
    }
    if (
      filter.unassigned !== undefined &&
      filter.unassigned !== 'true' &&
      filter.unassigned !== 'false'
    ) {
      throw invalid('/unassigned', 'type');
    }
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null };
    }
    const criteria: SQL[] = [sql`true`];
    if (filter.hubId !== undefined)
      criteria.push(sql`r.responsible_hub_id = ${filter.hubId}::uuid`);
    if (filter.state !== undefined) criteria.push(sql`r.state = ${filter.state}`);
    if (filter.serviceDate !== undefined) {
      criteria.push(sql`r.service_date = ${filter.serviceDate}::date`);
    }
    if (filter.unassigned !== undefined) {
      criteria.push(
        filter.unassigned === 'true'
          ? sql`r.assigned_rider_id is null`
          : sql`r.assigned_rider_id is not null`,
      );
    }
    const afterMoment = after?.createdAt ?? null;
    const afterId = after?.id ?? null;
    const staff = authorized.session.principalType === 'STAFF';
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        // A rider's runs are those dispatched to it (its own policy) and the drafts assigned to it (the plan's reader): each once.
        const runs = staff
          ? sql`delivery_run`
          : sql`(select id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, started_at,
                         released_for_confirmation_at, cancelled_at, cancellation_snapshot, version, created_at from delivery_run
                  union all
                 select id, code, responsible_hub_id, service_date, state, assigned_rider_id, assigned_at, dispatched_at, started_at,
                         released_for_confirmation_at, null::timestamptz, null::jsonb, version, created_at from melarc.rider_draft_runs())`;
        const found = await transactionOf(handle).execute(sql`
          select ${RUN_COLUMNS},
                 (select count(*)::int from delivery_stop as s where s.delivery_run_id = r.id and s.state <> 'SKIPPED') as parcel_count
            from ${runs} as r
           where ${sql.join(criteria, sql` and `)}
             and (${afterMoment}::timestamptz is null or (r.created_at, r.id) > (${afterMoment}::timestamptz, ${afterId}::uuid))
           order by r.created_at, r.id
           limit ${size + 1}`);
        const read = found.rows as unknown as (DeliveryRunRow & { parcel_count: number })[];
        const page = read.slice(0, size);
        await auditForeignHubs(
          this.#options.audit,
          handle,
          authorized,
          page.map((row) => row.responsible_hub_id),
          'listDeliveryRuns',
        );
        const last = page.at(-1);
        return {
          items: page.map((row) => ({
            ...runSummaryOf(row),
            ...(staff ? { parcel_count: row.parcel_count } : {}),
          })),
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
    id: string,
    discrepanciesToken?: string,
  ): Promise<{ readonly run: DeliveryRunView; readonly etag: string }> {
    if (!isUuid(id)) throw notFound();
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle: TransactionHandle) => {
        const staff = authorized.session.principalType === 'STAFF';
        const read =
          (await readDeliveryRun(handle, id, staff, staff ? discrepanciesToken : undefined)) ??
          (staff ? undefined : await readRiderDraftRun(handle, id));
        if (read === undefined) throw notFound();
        await auditForeignHubs(
          this.#options.audit,
          handle,
          authorized,
          [read.row.responsible_hub_id],
          undefined,
          read.row.id,
        );
        // The blockers of a draft are Ops’s (task D1): what an approval would refuse, read without writing.
        const run = staff
          ? {
              ...read.view,
              blockers: await blockersOf(handle, read.row.id),
              review_token: await reviewTokenOf(handle, read.row.id),
            }
          : read.view;
        return { run, etag: read.etag };
      },
      ONE_SNAPSHOT,
    );
  }
}
