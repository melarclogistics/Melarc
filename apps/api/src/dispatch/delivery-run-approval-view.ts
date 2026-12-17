import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { blockerViewOf, type BlockerView, type LoadViolationRow } from './load-approval.js';

/**
 * The approval of a run's load as staff read it (openapi.yaml `DeliveryRunApproval`, `DeliveryRunBlocker`; SLICE-002, task D1): the latest approval
 * with the parcels it judged, the earlier ones, and what blocks a draft now. Row-level security reads the approval by hub; the blockers come from
 * the same judgement an approval is refused by (`melarc.delivery_run_blockers`).
 */

export interface ApprovalSummaryView {
  readonly id: string;
  readonly state: string;
  readonly approved_at: string;
  readonly approved_by: string;
  readonly ended_at: string | null;
  readonly ended_cause: string | null;
}

export interface ApprovedParcelView {
  readonly order_id: string;
  readonly stop_id: string;
  readonly clearance: string;
  readonly committed_date: string;
  readonly amount_due_minor: number;
  readonly kept_reason: string | null;
  readonly kept_paths: readonly string[] | null;
  readonly evidence_attempt_ids: readonly string[];
}

export interface ApprovalView extends ApprovalSummaryView {
  /** The day of the approval has ended (the audit's M2): derived on the read, the stored state is the earlier writer's until another act ends it. */
  readonly expired: boolean;
  readonly rider_id: string;
  readonly replaces: string | null;
  readonly end_note: string | null;
  readonly parcels: readonly ApprovedParcelView[];
}

export interface RunApprovals {
  readonly approval: ApprovalView | null;
  readonly approval_history: readonly ApprovalSummaryView[];
}

/** The earlier approvals a run's read carries, newest first. */
export const APPROVAL_HISTORY_LIMIT = 20;

interface ApprovalRow {
  readonly id: string;
  readonly state: string;
  readonly approved_at: string | Date;
  readonly approved_by: string;
  readonly rider_id: string;
  readonly replaces_id: string | null;
  readonly ended_at: string | Date | null;
  readonly ended_cause: string | null;
  readonly end_note: string | null;
  readonly expired: boolean;
}

interface ParcelRow {
  readonly order_id: string;
  readonly stop_id: string;
  readonly clearance: string;
  readonly committed_date: string;
  readonly recipient_minor: string | number;
  readonly kept_reason: string | null;
  readonly kept_paths: readonly string[] | null;
  readonly evidence_attempt_ids: readonly string[];
}

const instant = (value: string | Date): string =>
  (value instanceof Date ? value : new Date(value)).toISOString();

const summaryOf = (row: ApprovalRow): ApprovalSummaryView => ({
  id: row.id,
  state: row.state,
  approved_at: instant(row.approved_at),
  approved_by: row.approved_by,
  ended_at: row.ended_at === null ? null : instant(row.ended_at),
  ended_cause: row.ended_cause,
});

/** The latest approval of a run by its id and state: what the run's `ETag` holds of it. */
export async function latestApprovalOf(
  handle: TransactionHandle,
  runId: string,
): Promise<{ readonly id: string; readonly state: string } | null> {
  const found = await transactionOf(handle).execute(sql`
    select a.id, a.state from delivery_run_approval as a
     where a.delivery_run_id = ${runId}::uuid
     order by a.approved_at desc, a.id desc
     limit 1`);
  return (found.rows[0] as unknown as { id: string; state: string } | undefined) ?? null;
}

export async function approvalsOf(handle: TransactionHandle, runId: string): Promise<RunApprovals> {
  const tx = transactionOf(handle);
  const found = await tx.execute(sql`
    select a.id, a.state, a.approved_at, a.approved_by, a.rider_id, a.replaces_id, a.ended_at, a.ended_cause, a.end_note,
           (a.state = 'APPROVED' and melarc.approval_is_expired(a.responsible_hub_id, a.service_date, a.approved_at)) as expired
      from delivery_run_approval as a
     where a.delivery_run_id = ${runId}::uuid
     order by a.approved_at desc, a.id desc
     limit ${APPROVAL_HISTORY_LIMIT + 1}`);
  const [latest, ...earlier] = found.rows as unknown as ApprovalRow[];
  if (latest === undefined) return { approval: null, approval_history: [] };
  const parcels = await tx.execute(sql`
    select p.order_id, p.stop_id, p.clearance, p.committed_date::text as committed_date, p.recipient_minor, p.kept_reason,
           to_json(p.kept_paths) as kept_paths, to_json(p.evidence_attempt_ids) as evidence_attempt_ids
      from delivery_run_approval_parcel as p
      join delivery_stop as s on s.id = p.stop_id
     where p.approval_id = ${latest.id}::uuid
     order by s.sequence, p.order_id`);
  return {
    approval: {
      ...summaryOf(latest),
      expired: latest.expired,
      rider_id: latest.rider_id,
      replaces: latest.replaces_id,
      end_note: latest.end_note,
      parcels: (parcels.rows as unknown as ParcelRow[]).map((row) => ({
        order_id: row.order_id,
        stop_id: row.stop_id,
        clearance: row.clearance,
        committed_date: row.committed_date,
        amount_due_minor: Number(row.recipient_minor),
        kept_reason: row.kept_reason,
        kept_paths: row.kept_paths,
        evidence_attempt_ids: row.evidence_attempt_ids,
      })),
    },
    approval_history: earlier.map(summaryOf),
  };
}

/** What blocks the draft now, parcel by parcel; nothing for a run that is not a draft. */
export async function blockersOf(
  handle: TransactionHandle,
  runId: string,
): Promise<readonly BlockerView[]> {
  const found = await transactionOf(handle).execute(sql`
    select stop_id, order_id, code, rule, to_json(carry_paths) as carry_paths from melarc.delivery_run_blockers(${runId}::uuid)`);
  return (found.rows as unknown as LoadViolationRow[]).map(blockerViewOf);
}

/** The digest of the facts an approval of the draft would judge (`melarc.delivery_run_review`): what the officer is shown and asks the approval with. */
export async function reviewTokenOf(
  handle: TransactionHandle,
  runId: string,
): Promise<string | null> {
  const found = await transactionOf(handle).execute(
    sql`select melarc.delivery_run_review(${runId}::uuid) as token`,
  );
  return (found.rows[0] as { token: string | null } | undefined)?.token ?? null;
}
