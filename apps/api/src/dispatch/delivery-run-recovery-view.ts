import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';

/**
 * What the recovery of a load adds to a run's read (openapi.yaml `DeliveryLoadDiscrepancy`, `DeliveryRunRecall`; SLICE-002, task D2 part 2). The tables are read through
 * row-level security: **staff read the reports and the recall of the hubs of their grant; a rider reads the reports it made and nothing of a recall**, and neither is told
 * the incident of a hold (the hold is the hub's).
 */

export interface DiscrepancyView {
  readonly id: string;
  readonly kind: string;
  readonly order_id: string | null;
  readonly parcel_reference: string | null;
  readonly note: string | null;
  readonly evidence_ids: readonly string[];
  readonly state: string;
  /** The approval the rider reviewed (a report before the receipt) and the receipt it holds (after it): the load the report is about, never "the latest". */
  readonly approval_id: string | null;
  readonly receipt_id: string | null;
  readonly reported_at: string;
  readonly resolution: string | null;
  readonly resolved_at: string | null;
  /** Ops's words on the closing: staff's, never the rider's. */
  readonly resolution_note: string | null;
  readonly identified_order_id: string | null;
  /** What an identified unexpected parcel waits for (its return to be verified, or its addition); the report stays open until it is done. */
  readonly pending_action: string | null;
  /** The reference of the verification that closed the report: staff's. */
  readonly verification_reference: string | null;
}

/** The reports a run's read carries in one answer: the open ones first, the oldest of them first, then the closed ones, the newest first. */
export const DISCREPANCY_LIMIT = 50;

interface DiscrepancyRow {
  readonly id: string;
  readonly kind: string;
  readonly order_id: string | null;
  readonly parcel_reference: string | null;
  readonly note: string | null;
  readonly evidence_ids: string[] | null;
  readonly state: string;
  readonly approval_id: string | null;
  readonly receipt_id: string | null;
  readonly reported_at: string | Date;
  readonly reported_at_text: string;
  readonly resolution: string | null;
  readonly resolved_at: string | Date | null;
  readonly resolution_note: string | null;
  readonly identified_order_id: string | null;
  readonly pending_action: string | null;
  readonly verification_reference: string | null;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/** Where the next answer of a run's reports continues: in the open ones (after this report) or in the closed ones (after this one). */
interface DiscrepancyCursor {
  readonly phase: 'OPEN' | 'CLOSED';
  readonly at: string | null;
  readonly id: string | null;
}

const encodeCursor = (cursor: DiscrepancyCursor): string =>
  Buffer.from(JSON.stringify([cursor.phase, cursor.at, cursor.id]), 'utf8').toString('base64url');

/** A token the server gave, or a refusal at its place (`undefined` is the start). */
function decodeCursor(token: string | undefined): DiscrepancyCursor {
  if (token === undefined) return { phase: 'OPEN', at: null, id: null };
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 3) {
      const [phase, at, id] = parsed as [unknown, unknown, unknown];
      const placed =
        at === null
          ? id === null
          : typeof at === 'string' && typeof id === 'string' && !Number.isNaN(Date.parse(at));
      if ((phase === 'OPEN' || phase === 'CLOSED') && placed) {
        return { phase, at: at as string | null, id: id as string | null };
      }
    }
  } catch {
    // falls through to the refusal
  }
  throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer: '/discrepancies_page_token', rule: 'format' }],
  });
}

export interface DiscrepancyPage {
  readonly items: readonly DiscrepancyView[];
  /** Every open report of the run, whatever this answer carries (the caller reads it, the rider its own). */
  readonly open_count: number;
  readonly next_page_token: string | null;
}

const COLUMNS = sql`id, kind, order_id, parcel_reference, note, evidence_ids, state, approval_id, receipt_id, reported_at, reported_at::text as reported_at_text,
  resolution, resolved_at, resolution_note, identified_order_id, pending_action, verification_reference`;

/**
 * The reports against a run's load that the caller reads: staff all of the run's, a rider its own. **Every open report can be reached**: the open ones come first (the one that has waited longest
 * first) and the answer continues from where it stopped (`discrepancies_page_token`), so an old open report is never behind newer closed ones and more than fifty open ones are all found.
 */
export async function discrepanciesOf(
  handle: TransactionHandle,
  runId: string,
  forStaff: boolean,
  token?: string,
): Promise<DiscrepancyPage> {
  const tx = transactionOf(handle);
  const cursor = decodeCursor(token);
  const rowsOf = async (query: ReturnType<typeof sql>): Promise<DiscrepancyRow[]> =>
    (await tx.execute(query)).rows as unknown as DiscrepancyRow[];
  let open: DiscrepancyRow[] = [];
  if (cursor.phase === 'OPEN') {
    open = await rowsOf(sql`
      select ${COLUMNS} from delivery_load_discrepancy
       where delivery_run_id = ${runId}::uuid and state = 'OPEN'
         and (${cursor.at}::timestamptz is null or (reported_at, id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid))
       order by reported_at asc, id asc
       limit ${DISCREPANCY_LIMIT + 1}`);
  }
  const shown = open.slice(0, DISCREPANCY_LIMIT);
  let more = open.length > DISCREPANCY_LIMIT;
  let closed: DiscrepancyRow[] = [];
  if (!more) {
    const room = DISCREPANCY_LIMIT - shown.length;
    const after = cursor.phase === 'CLOSED' ? cursor : { at: null, id: null };
    const found = await rowsOf(sql`
      select ${COLUMNS} from delivery_load_discrepancy
       where delivery_run_id = ${runId}::uuid and state <> 'OPEN'
         and (${after.at}::timestamptz is null or (reported_at, id) < (${after.at}::timestamptz, ${after.id}::uuid))
       order by reported_at desc, id desc
       limit ${room + 1}`);
    more = found.length > room;
    closed = found.slice(0, room);
  }
  const counted = await tx.execute(sql`
    select count(*)::int as open_count from delivery_load_discrepancy where delivery_run_id = ${runId}::uuid and state = 'OPEN'`);
  const last = closed.at(-1) ?? shown.at(-1);
  const phase = closed.length > 0 ? 'CLOSED' : 'OPEN';
  const items = [...shown, ...closed].map((row): DiscrepancyView => ({
    id: row.id,
    kind: row.kind,
    order_id: row.order_id,
    parcel_reference: row.parcel_reference,
    note: row.note,
    evidence_ids: row.evidence_ids ?? [],
    state: row.state,
    approval_id: row.approval_id,
    receipt_id: row.receipt_id,
    reported_at: instant(row.reported_at),
    resolution: row.resolution,
    resolved_at: row.resolved_at === null ? null : instant(row.resolved_at),
    resolution_note: forStaff ? row.resolution_note : null,
    // What Ops identified an unexpected parcel as is Ops's: the order is some other run's, and a rider is never told another rider's assignment.
    identified_order_id: forStaff ? row.identified_order_id : null,
    pending_action: forStaff ? row.pending_action : null,
    verification_reference: forStaff ? row.verification_reference : null,
  }));
  return {
    items,
    open_count: (counted.rows[0] as { open_count: number }).open_count,
    next_page_token:
      more && last !== undefined
        ? encodeCursor({ phase, at: last.reported_at_text, id: last.id })
        : null,
  };
}

export interface RecallParcelView {
  readonly order_id: string;
  /** `PENDING` while the hub has neither verified the parcel back nor a Senior Ops held it. */
  readonly outcome: 'PENDING' | 'VERIFIED' | 'HELD';
  readonly reference: string | null;
  readonly recorded_by: string | null;
  readonly recorded_at: string | null;
}

export interface RecallView {
  readonly id: string;
  readonly receipt_id: string;
  readonly state: string;
  readonly opened_by: string;
  readonly opened_at: string;
  readonly escalated_at: string | null;
  readonly completed_at: string | null;
  readonly parcels: readonly RecallParcelView[];
}

interface RecallRow {
  readonly id: string;
  readonly receipt_id: string;
  readonly state: string;
  readonly opened_by: string;
  readonly opened_at: string | Date;
  readonly escalated_at: string | Date | null;
  readonly completed_at: string | Date | null;
}

interface RecallParcelRow {
  readonly order_id: string;
  readonly outcome: string | null;
  readonly reference: string | null;
  readonly recorded_by: string | null;
  readonly recorded_at: string | Date | null;
}

/** The latest recall of a run with every parcel of its receipt and what became of it (staff only); none for a run that was never recalled. */
export async function recallOf(
  handle: TransactionHandle,
  runId: string,
): Promise<RecallView | null> {
  const tx = transactionOf(handle);
  const found = await tx.execute(sql`
    select id, receipt_id, state, opened_by, opened_at, escalated_at, completed_at
      from delivery_run_recall
     where delivery_run_id = ${runId}::uuid
     order by opened_at desc, id desc
     limit 1`);
  const recall = found.rows[0] as unknown as RecallRow | undefined;
  if (recall === undefined) return null;
  const parcels = await tx.execute(sql`
    select p.order_id, x.outcome, x.reference, x.recorded_by, x.recorded_at
      from delivery_run_receipt_parcel as p
      left join delivery_run_recall_parcel as x on x.recall_id = ${recall.id}::uuid and x.order_id = p.order_id
      left join delivery_stop as s on s.id = p.stop_id
     where p.receipt_id = ${recall.receipt_id}::uuid
     order by s.sequence, p.order_id`);
  return {
    id: recall.id,
    receipt_id: recall.receipt_id,
    state: recall.state,
    opened_by: recall.opened_by,
    opened_at: instant(recall.opened_at),
    escalated_at: recall.escalated_at === null ? null : instant(recall.escalated_at),
    completed_at: recall.completed_at === null ? null : instant(recall.completed_at),
    parcels: (parcels.rows as unknown as RecallParcelRow[]).map((row) => ({
      order_id: row.order_id,
      outcome: (row.outcome ?? 'PENDING') as RecallParcelView['outcome'],
      reference: row.reference,
      recorded_by: row.recorded_by,
      recorded_at: row.recorded_at === null ? null : instant(row.recorded_at),
    })),
  };
}

/**
 * What the run's `ETag` holds of its receipt and recall, so that a change of either is a change of the run: the latest receipt and its state, the open recall and how many of
 * its parcels have a verdict. Null for a run with no receipt, whose `ETag` is then what it always was.
 */
export async function recoveryFactsOf(
  handle: TransactionHandle,
  runId: string,
): Promise<readonly unknown[] | null> {
  const read = await transactionOf(handle).execute(sql`
    select r.id as receipt_id, r.state as receipt_state,
           c.id as recall_id, c.state as recall_state, c.escalated_at is not null as escalated,
           (select count(*)::int from delivery_run_recall_parcel as x where x.recall_id = c.id) as settled,
           (select count(*)::int from delivery_load_discrepancy as d where d.delivery_run_id = r.delivery_run_id and d.state = 'OPEN') as open_reports
      from delivery_run_receipt as r
      left join delivery_run_recall as c on c.receipt_id = r.id
     where r.delivery_run_id = ${runId}::uuid
     order by r.received_at desc, r.id desc
     limit 1`);
  const row = read.rows[0] as
    | {
        receipt_id: string;
        receipt_state: string;
        recall_id: string | null;
        recall_state: string | null;
        escalated: boolean | null;
        settled: number | null;
        open_reports: number;
      }
    | undefined;
  if (row === undefined) return null;
  return [
    row.receipt_id,
    row.receipt_state,
    row.recall_id,
    row.recall_state,
    row.escalated,
    row.settled,
    row.open_reports,
  ];
}
