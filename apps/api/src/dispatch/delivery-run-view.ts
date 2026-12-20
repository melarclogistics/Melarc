import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import {
  deliveryCardOf,
  planningCardOf,
  type DeliveryCardRow,
  type DeliveryCardView,
  type DeliveryPlanningCardView,
} from './delivery-card.js';
import { approvalsOf, latestApprovalOf, type RunApprovals } from './delivery-run-approval-view.js';
import {
  discrepanciesOf,
  recallOf,
  recoveryFactsOf,
  type DiscrepancyView,
  type RecallView,
} from './delivery-run-recovery-view.js';
import {
  approvedLoadOf,
  originalsOf,
  receiptsOf,
  type ApprovedLoadView,
  type ReceiptView,
  type RunReceipts,
  type MaskedStopOriginalView,
  type StopOriginalView,
  type CardDifference,
} from './delivery-run-receipt-view.js';
import type { BlockerView } from './load-approval.js';
import { visitsOf, type VisitSubject } from './ready-pool.js';
import {
  maskedCardOf,
  maskedOriginalOf,
  maskNumbers,
  type MaskedDeliveryCardView,
} from './recipient-queue.js';

/**
 * A delivery run as it is read (openapi.yaml `DeliveryRun` and `DeliveryStop`; SLICE-002, task C1), and its `ETag`. Row-level security decides
 * what the caller reads: staff the runs of the hubs of the grant, a rider the dispatched runs assigned to it. **The staff alone are told the
 * counts, the possible collection and the rider's pickups** (R6.1): they are computed here, by the server, and never by a screen.
 */

export interface DeliveryRunRow {
  readonly id: string;
  readonly code: string;
  readonly responsible_hub_id: string;
  readonly service_date: string;
  readonly state: string;
  readonly assigned_rider_id: string | null;
  readonly assigned_at: string | Date | null;
  readonly dispatched_at: string | Date | null;
  readonly started_at: string | Date | null;
  readonly released_for_confirmation_at: string | Date | null;
  readonly cancelled_at: string | Date | null;
  readonly cancellation_reason_code: string | null;
  readonly version: number;
  readonly created_at_text: string;
}

export interface DeliveryStopRow {
  readonly id: string;
  readonly delivery_run_id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly refined_location_note: string | null;
  readonly skip_reason_code: string | null;
  /** Added to the run after it was released for calls. */
  readonly new_since_release: boolean;
  /** The state of the parcel's call, where the caller reads it. */
  readonly confirmation_state: string | null;
}

export const RUN_COLUMNS = sql`r.id, r.code, r.responsible_hub_id, r.service_date::text as service_date, r.state, r.assigned_rider_id,
  r.assigned_at, r.dispatched_at, r.started_at, r.released_for_confirmation_at, r.cancelled_at,
  r.cancellation_snapshot ->> 'reason_code' as cancellation_reason_code, r.version, r.created_at::text as created_at_text`;

export interface DeliveryStopView {
  readonly id: string;
  readonly order_id: string;
  readonly sequence: number;
  readonly state: string;
  readonly refined_location_note: string | null;
  readonly skip_reason_code: string | null;
  readonly visit_key?: string;
  readonly new_since_release?: boolean;
  readonly confirmation_state?: string | null;
  /** The rider is given the full card; **staff are given the masked one** (the number as a hint, and no number in any words): `staffStopOf`. */
  readonly card?: DeliveryCardView | MaskedDeliveryCardView;
  /** A rider's unreleased draft: the card without the number. */
  readonly planning?: DeliveryPlanningCardView;
  /** The recipient's details as written on the parcel, beside the card's (task D2; R4 §4.2 Q1, Q2), with what differs marked. The rider is given the number; staff are not (`staffStopOf`). */
  readonly original?: StopOriginalView | MaskedStopOriginalView;
  readonly differences?: readonly CardDifference[];
  /** How many of the run's parcels go to this recipient's visit, this one included (a stop taken off is none). */
  readonly recipient_parcel_count?: number;
}

export interface RiderPickups {
  readonly stop_count: number;
  readonly declared_package_count: number;
}

export interface DeliveryRunView {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly service_date: string;
  readonly responsible_hub_id: string;
  readonly assigned_rider_id: string | null;
  readonly courier_provider_id: null;
  readonly assigned_at: string | null;
  readonly dispatched_at: string | null;
  readonly started_at: string | null;
  readonly released_for_confirmation_at: string | null;
  readonly cancelled_at: string | null;
  /** The reason of the catalogue a cancelled run was cancelled for; null on any other run. */
  readonly cancellation_reason_code: string | null;
  readonly parcel_count?: number;
  readonly visit_count?: number;
  readonly possible_collection_minor?: number;
  readonly rider_pickups?: RiderPickups | null;
  readonly stops?: readonly DeliveryStopView[];
  /** Staff only (task D1): the latest approval of the load, the earlier ones and, in the run’s own read, what blocks it. */
  readonly approval?: RunApprovals['approval'];
  readonly approval_history?: RunApprovals['approval_history'];
  readonly blockers?: readonly BlockerView[];
  /** Staff only (task D1, the audit's H5): the digest of the facts an approval of this draft would judge, which the approval is asked with. */
  readonly review_token?: string | null;
  /** The latest receipt of the load and the earlier ones (task D2): staff with the amounts expected, a rider without them. */
  readonly receipt?: RunReceipts['receipt'];
  readonly receipt_history?: RunReceipts['receipt_history'];
  /** The answer of a receipt's request only: the receipt the request named (the latest, an earlier one or one beyond the history), whatever the run's latest is. */
  readonly requested_receipt?: ReceiptView;
  /** A rider's draft whose load Ops approved: what the acknowledgement names and is asked with (task D2). */
  readonly approved_load?: ApprovedLoadView | null;
  /** A rider's read: what the recipients of the parcels not taken off owe at the door in all, never a fee (the staff's is `possible_collection_minor`). */
  readonly amount_due_total_minor?: number;
  /** The reports against the load (task D2 part 2): staff the run's, a rider its own; the open ones first, the oldest first. */
  readonly discrepancies?: readonly DiscrepancyView[];
  /** Every open report of the run the caller reads, whatever `discrepancies` carries, and where the rest of the reports continue (`discrepancies_page_token`). */
  readonly discrepancies_open_count?: number;
  readonly discrepancies_next_page_token?: string | null;
  /** Staff only: the latest recall of the run's load, parcel by parcel, or none. */
  readonly recall?: RecallView | null;
}

export interface ReadRun {
  readonly row: DeliveryRunRow;
  readonly view: DeliveryRunView;
  readonly etag: string;
}

/**
 * **A stop as staff are told it** (Batch 12, finding E, the staged plan P2 of delivery/planning/SLICE-002-STAFF-PAYLOAD-REVIEW.md): the card in the staff form (the number as a hint, no number in any of its words), what was
 * written on the parcel with no number of the recipient's (the stop's `differences` still says where the number differs) and the stop's own note with any number in it masked (the note a call took, which the card carries
 * too; one written before the notes were screened can hold a number). The rider that holds the run is given all of it whole: it calls the recipient and delivers.
 * **Idempotent**: a stop already in the staff form is given the same again, so that the one function serves a first answer and an answer an earlier build stored. The `ETag` is made of the stored note, never of this.
 */
export function staffStopOf(stop: DeliveryStopView): DeliveryStopView {
  return {
    ...stop,
    refined_location_note:
      stop.refined_location_note === null ? null : maskNumbers(stop.refined_location_note),
    ...(stop.card === undefined ? {} : { card: maskedCardOf(stop.card) }),
    ...(stop.original === undefined ? {} : { original: maskedOriginalOf(stop.original) }),
  };
}

/**
 * The answer of a staff command as a staff session is told it **whenever it was stored**: where it holds a run, each stop in the staff form (`staffStopOf`); any other answer is returned as it is. A first answer is
 * made in the staff form by the read that gives it (`readDeliveryRun`); an answer an earlier build stored holds the full card and the number on the label, and a retry gives the stored answer back, so the door a retry
 * comes through (`beginCommand`) applies this to it. It leaves the stored answer, the status and the `ETag` as they were.
 */
export function staffAnswerOf<T>(answer: T): T {
  const run = (answer as { readonly run?: Partial<DeliveryRunView> | null } | null | undefined)
    ?.run;
  if (typeof run !== 'object' || run === null || !Array.isArray(run.stops)) return answer;
  return {
    ...(answer as object),
    run: { ...run, stops: run.stops.map((stop: DeliveryStopView) => staffStopOf(stop)) },
  } as T;
}

const instant = (value: string | Date | null): string | null =>
  value === null ? null : (value instanceof Date ? value : new Date(value)).toISOString();

/** The fields of the run that every reader is given, without its stops. */
export function runSummaryOf(row: DeliveryRunRow): DeliveryRunView {
  return {
    id: row.id,
    code: row.code,
    state: row.state,
    service_date: row.service_date,
    responsible_hub_id: row.responsible_hub_id,
    assigned_rider_id: row.assigned_rider_id,
    courier_provider_id: null,
    assigned_at: instant(row.assigned_at),
    dispatched_at: instant(row.dispatched_at),
    started_at: instant(row.started_at),
    released_for_confirmation_at: instant(row.released_for_confirmation_at),
    cancelled_at: instant(row.cancelled_at),
    cancellation_reason_code: row.cancellation_reason_code,
  };
}

const ETAG_DOMAIN = 'melarc.delivery-run-etag.v1';

/**
 * The `ETag` of a run: an opaque strong validator of its row, its stops (each with its order, place, state, landmark and reason) and, for staff,
 * its latest approval and that approval’s state, so that approving or ending one is a change of the run. **The cards are left out**: they are read
 * live from the orders, and a change of an order is judged where it matters (the approval), not by refusing an edit of the run.
 */
export function deliveryRunEtagOf(
  row: DeliveryRunRow,
  stops: readonly DeliveryStopRow[],
  approval: { readonly id: string; readonly state: string } | null = null,
  recovery: readonly unknown[] | null = null,
): string {
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        ETAG_DOMAIN,
        row.version,
        Object.values(runSummaryOf(row)),
        stops.map((stop) => [
          stop.id,
          stop.order_id,
          stop.sequence,
          stop.state,
          stop.refined_location_note,
          stop.skip_reason_code,
        ]),
        approval === null ? null : [approval.id, approval.state],
        // The receipt and the recall (task D2): a run that was never received is at the `ETag` it always had.
        ...(recovery === null ? [] : [recovery]),
      ]),
      'utf8',
    )
    .digest('base64url');
  return `"${digest}"`;
}

/** The cards of the orders the caller reads (`melarc.delivery_cards`), by order id. */
export async function cardsOf(
  handle: TransactionHandle,
  orderIds: readonly string[],
): Promise<ReadonlyMap<string, DeliveryCardView>> {
  if (orderIds.length === 0) return new Map();
  const read = await transactionOf(handle).execute(
    sql`select *, committed_date::text as committed_date from melarc.delivery_cards(${`{${orderIds.join(',')}}`}::uuid[])`,
  );
  return new Map(
    (read.rows as unknown as DeliveryCardRow[]).map((row) => [row.order_id, deliveryCardOf(row)]),
  );
}

export const visitSubjectOf = (hubId: string, card: DeliveryCardView): VisitSubject => ({
  order_id: card.order_id,
  responsible_hub_id: hubId,
  recipient_name: card.recipient_name,
  recipient_phone: card.recipient_phone,
  zone_name: card.zone_name,
  address: card.destination.address,
  landmark: typeof card.destination.landmark === 'string' ? card.destination.landmark : null,
});

/**
 * Whether Ops took the stop off its draft (a removal, the draft's cancellation, or the resolution of a report against its load): the reasons of the system, never a rider's own skip at
 * the door. A parcel not recovered is the rider's to recover and is not among them.
 */
export const isTakenOff = (stop: Pick<DeliveryStopRow, 'state' | 'skip_reason_code'>): boolean =>
  stop.state === 'SKIPPED' &&
  (stop.skip_reason_code === 'STOP_REMOVED' ||
    stop.skip_reason_code === 'RUN_CANCELLED' ||
    stop.skip_reason_code === 'LOAD_DISCREPANCY' ||
    // Its promise moved to another day, so it left the draft of this one (the system, in the change's own transaction).
    stop.skip_reason_code === 'RESCHEDULED');

/**
 * Whether a stop is off its rider's load for good or under an incident: taken off (above), or **a parcel not recovered or under an open report** (the claim is kept by the hub and the rider
 * is shown neither card nor call state of it). Never a rider's own skip at the door.
 */
export const isOffTheRidersLoad = (
  stop: Pick<DeliveryStopRow, 'state' | 'skip_reason_code'>,
): boolean =>
  isTakenOff(stop) ||
  (stop.state === 'SKIPPED' &&
    (stop.skip_reason_code === 'NOT_RECOVERED' || stop.skip_reason_code === 'UNDER_REPORT'));

/**
 * The stops that carry the card of their order. The cards are read by order, and **an order can have more than one stop on a run** (taken off and added again): a stop that is only history
 * (taken off, or its run's cancellation) never takes the card the order's live stop has. A rider's stop off its load (`isOffTheRidersLoad`) has none at all; for staff, an order whose every stop is
 * history keeps its card on each, as it always did.
 */
export function cardCarriers(
  stops: readonly Pick<DeliveryStopRow, 'id' | 'order_id' | 'state' | 'skip_reason_code'>[],
  forStaff: boolean,
): ReadonlySet<string> {
  const carriers = new Set<string>();
  const byOrder = new Map<string, typeof stops>();
  for (const stop of stops)
    byOrder.set(stop.order_id, [...(byOrder.get(stop.order_id) ?? []), stop]);
  for (const own of byOrder.values()) {
    const current = own.filter((stop) => !isOffTheRidersLoad(stop));
    if (current.length > 0) {
      for (const stop of current) carriers.add(stop.id);
    } else if (forStaff) {
      for (const stop of own) carriers.add(stop.id);
    }
  }
  return carriers;
}

/** What the recipients of the stops not taken off owe at the door in all, from the cards the reader was given. */
export const amountDueTotalOf = (stops: readonly DeliveryStopView[]): number =>
  stops
    .filter((stop) => stop.state !== 'SKIPPED')
    .reduce((sum, stop) => sum + ((stop.card ?? stop.planning)?.amount_due_minor ?? 0), 0);

/**
 * How many parcels of the run go to each recipient's visit, by order: the stops not taken off that share a visit with it (R4 §4.2 Q1, the count for one
 * recipient). A stop taken off has none, and a parcel with no card (so no visit) is its own.
 */
export function recipientParcelCounts(
  stops: readonly Pick<DeliveryStopRow, 'order_id' | 'state'>[],
  visits: ReadonlyMap<string, { readonly key: string }>,
): ReadonlyMap<string, number> {
  const perVisit = new Map<string, number>();
  for (const stop of stops) {
    const visit = visits.get(stop.order_id);
    if (visit === undefined || stop.state === 'SKIPPED') continue;
    perVisit.set(visit.key, (perVisit.get(visit.key) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  for (const stop of stops) {
    const visit = visits.get(stop.order_id);
    if (visit === undefined || stop.state === 'SKIPPED') continue;
    counts.set(stop.order_id, perVisit.get(visit.key) ?? 1);
  }
  return counts;
}

export async function stopRowsOf(
  handle: TransactionHandle,
  runId: string,
): Promise<readonly DeliveryStopRow[]> {
  const read = await transactionOf(handle).execute(sql`
    select s.id, s.delivery_run_id, s.order_id, s.sequence, s.state, s.refined_location_note, s.skip_snapshot ->> 'reason_code' as skip_reason_code,
           coalesce(s.created_at > r.released_for_confirmation_at, false) as new_since_release,
           (select melarc.call_state_in_effect(c.order_id) from recipient_confirmation as c where c.order_id = s.order_id) as confirmation_state
      from delivery_stop as s
      join delivery_run as r on r.id = s.delivery_run_id
     where s.delivery_run_id = ${runId}::uuid
     order by s.sequence, s.id`);
  return read.rows as unknown as DeliveryStopRow[];
}

/**
 * A run as staff change it, without the cards: its row and the `ETag` `readDeliveryRun` would give, for a check that judges the parcels itself
 * (the approval). Nothing when the caller reads none.
 */
export async function readRunHead(
  handle: TransactionHandle,
  runId: string,
): Promise<{ readonly row: DeliveryRunRow; readonly etag: string } | undefined> {
  const tx = transactionOf(handle);
  const found = await tx.execute(
    sql`select ${RUN_COLUMNS} from delivery_run as r where r.id = ${runId}::uuid`,
  );
  const row = found.rows[0] as unknown as DeliveryRunRow | undefined;
  if (row === undefined) return undefined;
  const stopRows = await stopRowsOf(handle, row.id);
  const latest = await latestApprovalOf(handle, row.id);
  return {
    row,
    etag: deliveryRunEtagOf(row, stopRows, latest, await recoveryFactsOf(handle, row.id)),
  };
}

/** The run with its stops and their cards, as a staff member or a rider is answered it, with its `ETag`; nothing when the caller reads none. */
export async function readDeliveryRun(
  handle: TransactionHandle,
  runId: string,
  forStaff: boolean,
  discrepanciesToken?: string,
): Promise<ReadRun | undefined> {
  const tx = transactionOf(handle);
  const found = await tx.execute(
    sql`select ${RUN_COLUMNS} from delivery_run as r where r.id = ${runId}::uuid`,
  );
  const row = found.rows[0] as unknown as DeliveryRunRow | undefined;
  if (row === undefined) return undefined;
  const stopRows = await stopRowsOf(handle, row.id);
  const cards = await cardsOf(
    handle,
    stopRows.map((stop) => stop.order_id),
  );
  const visits = visitsOf(
    [...cards.values()].map((card) => visitSubjectOf(row.responsible_hub_id, card)),
  );
  const originals = await originalsOf(handle, cards);
  const carriers = cardCarriers(stopRows, forStaff);
  const counts = recipientParcelCounts(
    stopRows.filter((stop) => carriers.has(stop.id)),
    visits,
  );
  const stops: DeliveryStopView[] = stopRows.map((stop) => {
    const carries = carriers.has(stop.id);
    const card = carries ? cards.get(stop.order_id) : undefined;
    const visit = carries ? visits.get(stop.order_id) : undefined;
    const original = carries ? originals.get(stop.order_id) : undefined;
    const count = carries ? counts.get(stop.order_id) : undefined;
    // A parcel Ops took off the draft, or one held under an incident, is none of its rider's to read: the database gives it no card, and no landmark or call state of it is told.
    const takenOff = !forStaff && isOffTheRidersLoad(stop);
    const seen: DeliveryStopView = {
      id: stop.id,
      order_id: stop.order_id,
      sequence: stop.sequence,
      state: stop.state,
      refined_location_note: takenOff ? null : stop.refined_location_note,
      skip_reason_code: stop.skip_reason_code,
      new_since_release: stop.new_since_release,
      confirmation_state: takenOff ? null : stop.confirmation_state,
      ...(visit === undefined ? {} : { visit_key: visit.key }),
      ...(card === undefined ? {} : { card }),
      ...(original === undefined
        ? {}
        : { original: original.original, differences: original.differences }),
      ...(count === undefined ? {} : { recipient_parcel_count: count }),
    };
    // The visits, the counts and the differences above were worked out from the whole card; staff are told the stop in the staff form (the rider that holds the run, whole).
    return forStaff ? staffStopOf(seen) : seen;
  });
  const approvals = forStaff ? await approvalsOf(handle, row.id) : undefined;
  const reports = await discrepanciesOf(handle, row.id, forStaff, discrepanciesToken);
  const view: DeliveryRunView = {
    ...runSummaryOf(row),
    ...(forStaff ? await staffFactsOf(handle, row, stops) : {}),
    stops,
    ...approvals,
    ...(await receiptsOf(handle, row.id, forStaff)),
    ...(forStaff ? {} : { amount_due_total_minor: amountDueTotalOf(stops) }),
    discrepancies: reports.items,
    discrepancies_open_count: reports.open_count,
    discrepancies_next_page_token: reports.next_page_token,
    ...(forStaff ? { recall: await recallOf(handle, row.id) } : {}),
  };
  return {
    row,
    view,
    etag: deliveryRunEtagOf(
      row,
      stopRows,
      approvals?.approval ?? null,
      await recoveryFactsOf(handle, row.id),
    ),
  };
}

/** What Ops is told of a run beside its stops (R6.1): its load, the collection it may make, and its rider's pickups of the day. */
async function staffFactsOf(
  handle: TransactionHandle,
  row: DeliveryRunRow,
  stops: readonly DeliveryStopView[],
): Promise<
  Pick<
    DeliveryRunView,
    'parcel_count' | 'visit_count' | 'possible_collection_minor' | 'rider_pickups'
  >
> {
  const loaded = stops.filter((stop) => stop.state !== 'SKIPPED');
  let pickups: RiderPickups | null = null;
  if (row.assigned_rider_id !== null) {
    const read = await transactionOf(handle).execute(sql`
      select stop_count, declared_package_count
        from melarc.rider_day_pickups(${row.responsible_hub_id}::uuid, ${row.assigned_rider_id}::uuid, ${row.service_date}::date)`);
    const counted = read.rows[0] as unknown as RiderPickups | undefined;
    pickups = {
      stop_count: counted?.stop_count ?? 0,
      declared_package_count: counted?.declared_package_count ?? 0,
    };
  }
  return {
    parcel_count: loaded.length,
    visit_count: new Set(loaded.map((stop) => stop.visit_key ?? stop.id)).size,
    possible_collection_minor: loaded.reduce(
      (sum, stop) => sum + (stop.card?.amount_due_minor ?? 0),
      0,
    ),
    rider_pickups: pickups,
  };
}

/** A row of `melarc.rider_draft_stops`: the stop, and what the rider plans with (no number until released, no card for a stop taken off). */
type RiderDraftStopRow = DeliveryStopRow &
  Omit<DeliveryCardRow, 'refined_location_note'> & {
    readonly visit_group: number | null;
  };

/**
 * A draft assigned to the rider, as the rider plans with it (task C4; R3 §3.1): through definer readers, because the rider's own read of a run never
 * shows a draft. A stop of a released run carries its card; before that it carries the card without the number; a stop taken off carries neither.
 */
export async function readRiderDraftRun(
  handle: TransactionHandle,
  runId: string,
): Promise<ReadRun | undefined> {
  const tx = transactionOf(handle);
  const found = await tx.execute(sql`
    select d.id, d.code, d.responsible_hub_id, d.service_date::text as service_date, d.state, d.assigned_rider_id, d.assigned_at, d.dispatched_at,
           d.started_at, d.released_for_confirmation_at, null::timestamptz as cancelled_at, null::text as cancellation_reason_code, d.version,
           d.created_at::text as created_at_text
      from melarc.rider_draft_runs() as d
     where d.id = ${runId}::uuid`);
  const row = found.rows[0] as unknown as DeliveryRunRow | undefined;
  if (row === undefined) return undefined;
  const read = await tx.execute(sql`
    select id, order_id, sequence, state, refined_location_note, skip_reason_code, new_since_release, confirmation_state, order_code, sender_name,
           recipient_name, recipient_phone, destination, zone_name, committed_date::text as committed_date, payer_intent, recipient_minor,
           size_class, is_high_value, is_serialized_goods, parcel_photo_evidence_id, visit_group
      from melarc.rider_draft_stops(${runId}::uuid)`);
  const rows = read.rows as unknown as RiderDraftStopRow[];
  const visitKeys = new Map<number, string>();
  for (const stop of rows.toSorted((a, b) => a.order_id.localeCompare(b.order_id))) {
    if (stop.visit_group !== null && !visitKeys.has(stop.visit_group)) {
      visitKeys.set(stop.visit_group, stop.order_id);
    }
  }
  // The stops of a released draft carry the full card the rider is given: kept by order, for what was written on the parcel and the count of a visit.
  const carded = new Map<string, DeliveryCardView>();
  const stopsAsSeen: DeliveryStopView[] = rows.map((stop) => {
    const visit = stop.visit_group === null ? undefined : visitKeys.get(stop.visit_group);
    const seen: DeliveryStopView = {
      id: stop.id,
      order_id: stop.order_id,
      sequence: stop.sequence,
      state: stop.state,
      refined_location_note: stop.refined_location_note,
      skip_reason_code: stop.skip_reason_code,
      new_since_release: stop.new_since_release,
      confirmation_state: stop.confirmation_state,
      ...(visit === undefined ? {} : { visit_key: visit }),
    };
    if (stop.recipient_name === null) return seen;
    if (stop.recipient_phone === null) return { ...seen, planning: planningCardOf(stop) };
    const card = deliveryCardOf(stop);
    carded.set(stop.order_id, card);
    return { ...seen, card };
  });
  // The parcels beside what was written on them, and the count for each recipient (task D2): of the stops that carry a full card, which is the released ones.
  const originals = await originalsOf(handle, carded);
  const perGroup = new Map<number, number>();
  for (const stop of rows) {
    if (stop.visit_group !== null && stop.state !== 'SKIPPED' && carded.has(stop.order_id)) {
      perGroup.set(stop.visit_group, (perGroup.get(stop.visit_group) ?? 0) + 1);
    }
  }
  const stops: DeliveryStopView[] = stopsAsSeen.map((stop, place) => {
    // The written-on-the-parcel details are read by the order; the stop that carries the card is the one that is told them (a stop taken off, or an old stop of an order added again, is not).
    const original = stop.card === undefined ? undefined : originals.get(stop.order_id);
    const group = rows[place]?.visit_group ?? null;
    const count = group === null || stop.card === undefined ? undefined : perGroup.get(group);
    return {
      ...stop,
      ...(original === undefined
        ? {}
        : { original: original.original, differences: original.differences }),
      ...(count === undefined ? {} : { recipient_parcel_count: count }),
    };
  });
  const approvedLoad = await approvedLoadOf(handle, runId);
  const reports = await discrepanciesOf(handle, runId, false);
  return {
    row,
    view: {
      ...runSummaryOf(row),
      stops,
      amount_due_total_minor: amountDueTotalOf(stops),
      discrepancies: reports.items,
      discrepancies_open_count: reports.open_count,
      discrepancies_next_page_token: reports.next_page_token,
      ...(approvedLoad === null ? {} : { approved_load: approvedLoad }),
    },
    etag: deliveryRunEtagOf(row, rows, null, await recoveryFactsOf(handle, runId)),
  };
}
