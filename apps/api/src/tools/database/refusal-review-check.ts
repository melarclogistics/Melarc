import { CliUsageError } from './cli.js';
import type { SqlClient } from './provisioning.js';

/**
 * Which parcels stand past a recipient's refusal that nobody answered (SLICE-002, the third review of Batch 6, 17 December 2026). Before migration `0230` an extension could return a refused parcel to
 * an ordinary call, which could confirm it and let it on to a load; `0230` and `0231` stop every further move but rewrite nothing, so a database that ran `0229` may hold such a parcel. This reads them.
 * **It says what is there and repairs nothing**: a parcel not yet departed is recalled or answered by both words in the application; one that departed is a case for review and is never reversed here.
 *
 * A refusal counts only while it stands: one a superseded call said, or one both words answered, is counted apart and listed nowhere. The command prints counts and, for each parcel, its order code and
 * identifier and its stage: no name, no number, no note.
 */
export const REFUSAL_REVIEW_USAGE =
  'usage: node dist/tools/db-refusal-review.js [database]   (default database: melarc_dev; it only reads)';

export interface RefusalReviewArguments {
  readonly database: string;
}

/** The database (default `melarc_dev`). There is no flag: the review changes nothing. */
export function parseRefusalReviewArguments(argv: readonly string[]): RefusalReviewArguments {
  const databases: string[] = [];
  for (const argument of argv) {
    if (argument.startsWith('-')) {
      throw new CliUsageError(`unknown option ${argument.slice(0, 40)}. ${REFUSAL_REVIEW_USAGE}`);
    }
    databases.push(argument);
  }
  if (databases.length > 1) {
    throw new CliUsageError(`one database at a time. ${REFUSAL_REVIEW_USAGE}`);
  }
  return { database: databases[0] ?? 'melarc_dev' };
}

/** How far a parcel past a standing refusal has got. */
export type RefusalStage =
  'AWAITING_A_CALL' | 'CONFIRMED_AT_THE_HUB' | 'RECEIVED_NOT_STARTED' | 'DEPARTED';

export interface RefusedParcel {
  readonly orderId: string;
  readonly orderCode: string;
  readonly stage: RefusalStage;
  /** A load still approved holds it. */
  readonly approved: boolean;
}

export interface RefusalReviewReport {
  readonly checkedAt: string;
  /** Whether the holding area's tables exist: before them no extension was possible. */
  readonly tables: boolean;
  /** Refusals left out of the list: said by a superseded call, and answered by both words. */
  readonly superseded: number;
  readonly answered: number;
  readonly parcels: readonly RefusedParcel[];
}

export const isClear = (report: RefusalReviewReport): boolean => report.parcels.length === 0;

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const numberOf = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const stageOf = (fulfilment: string): RefusalStage => {
  if (fulfilment === 'AWAITING_RECIPIENT_CONFIRMATION') return 'AWAITING_A_CALL';
  if (fulfilment === 'READY_FOR_DISPATCH') return 'CONFIRMED_AT_THE_HUB';
  if (fulfilment === 'ASSIGNED') return 'RECEIVED_NOT_STARTED';
  return 'DEPARTED';
};

const REFUSALS = `
  select a.order_id, a.superseded,
         exists (select 1 from public.recipient_refusal_reinstatement as r where r.attempt_id = a.id and r.reinstated_at is not null) as answered
    from public.recipient_contact_attempt as a
   where a.checkpoint = 'PRE_DISPATCH' and a.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'`;

/** Reads every refusal that stands on an order whose record does not hold it. Changes nothing. */
export async function checkRefusalReview(client: SqlClient): Promise<RefusalReviewReport> {
  const probe = await client.query(
    `select (to_regclass('public.recipient_refusal_reinstatement') is not null and to_regclass('public.recipient_contact_attempt') is not null) as tables,
            to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS "UTC"') as at`,
  );
  const found = probe.rows[0] ?? {};
  const checkedAt = textOf(found.at);
  if (found.tables !== true) {
    return { checkedAt, tables: false, superseded: 0, answered: 0, parcels: [] };
  }
  const counted = await client.query(
    `select count(*) filter (where superseded) as superseded, count(*) filter (where not superseded and answered) as answered from (${REFUSALS}) as refusals`,
  );
  const rows = await client.query(
    `with standing as (select distinct order_id from (${REFUSALS}) as refusals where not superseded and not answered)
     select o.id, o.code, o.fulfilment_state,
            exists (select 1 from public.delivery_run_approval_parcel as p join public.delivery_run_approval as v on v.id = p.approval_id
                     where p.order_id = o.id and v.state = 'APPROVED') as approved
       from standing as s
       join public."order" as o on o.id = s.order_id
       left join public.recipient_confirmation as c on c.order_id = o.id
      where not (o.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' and c.state in ('REFUSED', 'ESCALATED'))
      order by o.code, o.id`,
  );
  return {
    checkedAt,
    tables: true,
    superseded: numberOf(counted.rows[0]?.superseded),
    answered: numberOf(counted.rows[0]?.answered),
    parcels: rows.rows.map((row) => ({
      orderId: textOf(row.id),
      orderCode: textOf(row.code),
      stage: stageOf(textOf(row.fulfilment_state)),
      approved: row.approved === true,
    })),
  };
}

const WHAT_TO_DO: Record<RefusalStage, string> = {
  AWAITING_A_CALL: 'held: no call can confirm it; record both words or return it',
  CONFIRMED_AT_THE_HUB:
    'held off every load; record both words (it is then called again) or return it',
  RECEIVED_NOT_STARTED: 'the run cannot start; recall the load',
  DEPARTED: 'for review: it has left, and nothing here reverses that',
};

/** What the command prints: the counts, each parcel and what its stage allows. */
export function formatRefusalReviewReport(database: string, report: RefusalReviewReport): string {
  const lines = [`parcels past a standing refusal, in ${database}, checked ${report.checkedAt}`];
  if (!report.tables) {
    lines.push(
      '  no holding-area tables yet: no extension could have been granted',
      'result: clear',
    );
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    `  refusals left out: ${String(report.superseded)} of superseded calls, ${String(report.answered)} answered by both words`,
    `  parcels past a refusal that stands: ${String(report.parcels.length)}`,
  );
  for (const stage of Object.keys(WHAT_TO_DO) as RefusalStage[]) {
    const here = report.parcels.filter((each) => each.stage === stage);
    if (here.length === 0) continue;
    lines.push(`  ${stage}: ${String(here.length)} (${WHAT_TO_DO[stage]})`);
    for (const each of here) {
      lines.push(
        `    ${each.orderCode}  order ${each.orderId}${each.approved ? '  in an approved load' : ''}`,
      );
    }
  }
  lines.push(
    report.parcels.length === 0
      ? 'result: clear'
      : 'result: NOT clear. Nothing was changed by this check.',
  );
  return `${lines.join('\n')}\n`;
}
