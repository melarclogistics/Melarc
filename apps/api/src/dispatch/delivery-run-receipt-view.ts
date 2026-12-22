import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { locationOf, type CardLocation, type DeliveryCardView } from './delivery-card.js';

/**
 * What the receipt of a load adds to a run's read (openapi.yaml `DeliveryRunReceipt`, `DeliveryRunApprovedLoad`, `DeliveryStop.original`;
 * SLICE-002, task D2; R4 §4.2, §4.2.1). The tables are read through row-level security: **staff read the receipts of the hubs of their grant, and
 * the amounts expected with them; a rider reads the receipt of the run it holds and nothing of the amounts** (the payer split holds the delivery fee,
 * which a rider is never told).
 */

export interface ReceiptExpectationView {
  readonly order_id: string;
  readonly expected_minor: number;
  readonly conditional: boolean;
  readonly state: string;
}

export interface ReceiptView {
  readonly id: string;
  readonly approval_id: string;
  readonly state: string;
  readonly method: string;
  readonly recorded_by_type: string;
  /** Who recorded it: the rider itself, or the officer. A rider is not told which officer. */
  readonly recorded_by: string | null;
  /**
   * The officer's name, for the rider the receipt was made for (R4 §4.2.1 decision 3: the rider sees who recorded the load for it, with the count, the time and the method): the name and nothing
   * else of the identity. Null for a receipt the rider recorded itself, and for staff, who read the identity itself.
   */
  readonly recorded_by_display: string | null;
  readonly confirmation_method: string | null;
  readonly assisted_reason: string | null;
  readonly received_at: string;
  readonly parcel_count: number;
  readonly recalled_at: string | null;
  /** Staff only: the amounts the rider is to collect at the door, one for each parcel whose recipient owes one. Expectations, never cash. */
  readonly expectations?: readonly ReceiptExpectationView[];
}

export interface RunReceipts {
  readonly receipt: ReceiptView | null;
  readonly receipt_history: readonly ReceiptView[];
}

/** The earlier receipts a run's read carries, newest first. */
export const RECEIPT_HISTORY_LIMIT = 20;

interface ReceiptRow {
  readonly id: string;
  readonly approval_id: string;
  readonly state: string;
  readonly method: string;
  readonly recorded_by_type: string;
  readonly recorded_by: string;
  readonly confirmation_method: string | null;
  readonly assisted_reason: string | null;
  readonly received_at: string | Date;
  readonly parcel_count: number;
  readonly recalled_at: string | Date | null;
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

const RECEIPT_COLUMNS = sql`id, approval_id, state, method, recorded_by_type, recorded_by, confirmation_method, assisted_reason, received_at, parcel_count, recalled_at`;

/** The views of receipts, as the caller reads them: the officer's name for a rider whose load an officer received, the amounts expected (the `expectations_of` receipt) for staff. */
async function viewsOf(
  handle: TransactionHandle,
  rows: readonly ReceiptRow[],
  forStaff: boolean,
  withExpectations: string | undefined,
): Promise<{
  readonly views: readonly ReceiptView[];
  readonly expectations?: readonly ReceiptExpectationView[];
}> {
  const tx = transactionOf(handle);
  const shown = new Map<string, string | null>();
  const byOfficer = rows.filter((row) => row.recorded_by_type === 'STAFF').map((row) => row.id);
  if (!forStaff && byOfficer.length > 0) {
    const read = await tx.execute(sql`
      select t.id, melarc.receipt_recorder_display(t.id) as shown
        from unnest(${`{${byOfficer.join(',')}}`}::uuid[]) as t(id)`);
    for (const row of read.rows as unknown as { id: string; shown: string | null }[]) {
      shown.set(row.id, row.shown);
    }
  }
  const views = rows.map((row): ReceiptView => ({
    id: row.id,
    approval_id: row.approval_id,
    state: row.state,
    method: row.method,
    recorded_by_type: row.recorded_by_type,
    recorded_by: forStaff || row.recorded_by_type === 'RIDER' ? row.recorded_by : null,
    recorded_by_display: shown.get(row.id) ?? null,
    confirmation_method: row.confirmation_method,
    assisted_reason: row.assisted_reason,
    received_at: instant(row.received_at),
    parcel_count: row.parcel_count,
    recalled_at: row.recalled_at === null ? null : instant(row.recalled_at),
  }));
  if (!forStaff || withExpectations === undefined) return { views };
  const read = await tx.execute(sql`
    select order_id, expected_minor, conditional, state
      from rider_cash_custody
     where receipt_id = ${withExpectations}::uuid
     order by order_id`);
  return { views, expectations: read.rows as unknown as ReceiptExpectationView[] };
}

/**
 * The latest receipt of a run, and the earlier ones (a recalled load's, and a run reused after it). Newest first; none for a run that was never
 * received.
 */
export async function receiptsOf(
  handle: TransactionHandle,
  runId: string,
  forStaff: boolean,
): Promise<RunReceipts> {
  const found = await transactionOf(handle).execute(sql`
    select ${RECEIPT_COLUMNS}
      from delivery_run_receipt
     where delivery_run_id = ${runId}::uuid
     order by received_at desc, id desc
     limit ${RECEIPT_HISTORY_LIMIT + 1}`);
  const rows = found.rows as unknown as ReceiptRow[];
  const latest = rows[0];
  if (latest === undefined) return { receipt: null, receipt_history: [] };
  const { views, expectations } = await viewsOf(handle, rows, forStaff, latest.id);
  const [first, ...history] = views;
  if (first === undefined) return { receipt: null, receipt_history: [] };
  return {
    receipt: { ...first, ...(expectations === undefined ? {} : { expectations }) },
    receipt_history: history,
  };
}

/**
 * One receipt of a run by its identity, wherever it stands in the run's history (the latest, one of the earlier ones, or one beyond the twenty a read carries): the answer to a request that
 * names a receipt says which it is about, so that a rider or an officer is never left to guess it from `receipt` and `receipt_history`. Nothing when the caller reads none.
 */
export async function receiptOf(
  handle: TransactionHandle,
  runId: string,
  receiptId: string,
  forStaff: boolean,
): Promise<ReceiptView | undefined> {
  const found = await transactionOf(handle).execute(sql`
    select ${RECEIPT_COLUMNS}
      from delivery_run_receipt
     where delivery_run_id = ${runId}::uuid and id = ${receiptId}::uuid`);
  const rows = found.rows as unknown as ReceiptRow[];
  if (rows.length === 0) return undefined;
  const { views, expectations } = await viewsOf(handle, rows, forStaff, receiptId);
  const view = views[0];
  return view === undefined
    ? undefined
    : { ...view, ...(expectations === undefined ? {} : { expectations }) };
}

/** The load Ops approved for the rider's draft: what the acknowledgement names (`approval_id`) and is asked with (`review_token`). */
export interface ApprovedLoadView {
  readonly approval_id: string;
  readonly approved_at: string;
  readonly parcel_count: number;
  readonly review_token: string;
}

interface ApprovedLoadRow {
  readonly approval_id: string;
  readonly approved_at: string | Date;
  readonly parcel_count: number;
  readonly review_token: string;
}

/** The live approval of a draft the rider holds, or none (`melarc.rider_load_approval` judges the caller and the run). */
export async function approvedLoadOf(
  handle: TransactionHandle,
  runId: string,
): Promise<ApprovedLoadView | null> {
  const read = await transactionOf(handle).execute(
    sql`select approval_id, approved_at, parcel_count, review_token from melarc.rider_load_approval(${runId}::uuid)`,
  );
  const row = read.rows[0] as unknown as ApprovedLoadRow | undefined;
  if (row === undefined) return null;
  return {
    approval_id: row.approval_id,
    approved_at: instant(row.approved_at),
    parcel_count: row.parcel_count,
    review_token: row.review_token,
  };
}

/** The recipient's details as written on the parcel (openapi.yaml `DeliveryStop.original`). */
export interface StopOriginalView {
  readonly recipient_name: string;
  readonly recipient_phone: string;
  readonly destination: CardLocation;
}

/**
 * The same as staff are given it (openapi.yaml `MaskedDeliveryStopOriginal`, 5.193.0): the name and the place as written on the parcel, with any number typed into the words masked, and **no number of the
 * recipient's** (the stop's `differences` says where the number differs). The rider is given `StopOriginalView`.
 */
export interface MaskedStopOriginalView {
  readonly recipient_name: string;
  readonly destination: CardLocation;
}

export const CARD_DIFFERENCES = ['RECIPIENT_NAME', 'RECIPIENT_PHONE', 'DESTINATION'] as const;
export type CardDifference = (typeof CARD_DIFFERENCES)[number];

export interface StopOriginals {
  readonly original: StopOriginalView;
  /** What the card says now that the parcel does not: marked for the rider to see. Empty where the parcel and the card agree. */
  readonly differences: readonly CardDifference[];
}

interface OriginalRow {
  readonly order_id: string;
  readonly original_name: string | null;
  readonly original_phone: string | null;
  readonly original_location: Readonly<Record<string, unknown>> | null;
}

/** A place as one comparable text: the members of the contract's `Location`, in a fixed order. */
const placeKey = (place: CardLocation): string =>
  JSON.stringify(Object.entries(place).toSorted(([a], [b]) => a.localeCompare(b)));

/** What the card says now that the parcel does not (R4 §4.2 Q1, Q2): one list of members decides, so that a member the card does not show is no difference. */
export function differencesOf(
  original: StopOriginalView,
  card: Pick<DeliveryCardView, 'recipient_name' | 'recipient_phone' | 'destination'>,
): CardDifference[] {
  const differences: CardDifference[] = [];
  if (original.recipient_name !== card.recipient_name) differences.push('RECIPIENT_NAME');
  if (original.recipient_phone !== card.recipient_phone) differences.push('RECIPIENT_PHONE');
  if (placeKey(original.destination) !== placeKey(card.destination))
    differences.push('DESTINATION');
  return differences;
}

/**
 * What was written on each parcel beside what its card says now (R4 §4.2 Q1, Q2), for the orders whose card the caller reads
 * (`melarc.delivery_card_originals` judges which). **One list of members decides both**: the original is held to the same shape as the card's own
 * place, so that a member the card does not show is no difference.
 */
export async function originalsOf(
  handle: TransactionHandle,
  cards: ReadonlyMap<string, DeliveryCardView>,
): Promise<ReadonlyMap<string, StopOriginals>> {
  if (cards.size === 0) return new Map();
  const read = await transactionOf(handle).execute(
    sql`select order_id, original_name, original_phone, original_location
          from melarc.delivery_card_originals(${`{${[...cards.keys()].join(',')}}`}::uuid[])`,
  );
  const answer = new Map<string, StopOriginals>();
  for (const row of read.rows as unknown as OriginalRow[]) {
    const card = cards.get(row.order_id);
    if (card === undefined || row.original_name === null || row.original_phone === null) continue;
    const original: StopOriginalView = {
      recipient_name: row.original_name,
      recipient_phone: row.original_phone,
      destination: locationOf(row.order_id, row.original_location),
    };
    answer.set(row.order_id, { original, differences: differencesOf(original, card) });
  }
  return answer;
}
