import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { serviceDaysInForce } from '../platform/settings/configuration-reader.js';
import { isBatchDay } from '../pricing/delivery-date.js';
import { priorityOf, type Priority, type RankFacts } from './ready-pool.js';

/**
 * The ready pool as the database holds it (`melarc.ready_pool`, migration 0203), each parcel ranked (ready-pool.ts). The batch day is the
 * pricing domain's rule over the service days of the hub in force now, never a copy of it (D-02-38).
 */
export interface PoolRow {
  readonly order_id: string;
  readonly responsible_hub_id: string;
  readonly commercial_state: string;
  readonly confirmation_state: string;
  readonly created_at: string;
  readonly zone_id: string | null;
  readonly service_area: string | null;
  readonly locality: string | null;
  readonly change_reason_code: string | null;
  readonly commitment_sequence: number;
  readonly off_day_premium: boolean;
}

export type RankedPoolRow = PoolRow & { readonly priority: Priority };

/** The service days of each hub asked about, by service area: read once for each hub. */
export async function batchDayOf(
  handle: TransactionHandle,
  hubIds: readonly string[],
  serviceDate: string,
): Promise<(hubId: string, serviceArea: string | null) => boolean> {
  const hubs = new Map<
    string,
    ReadonlyMap<string, readonly Parameters<typeof isBatchDay>[0][number][]>
  >();
  for (const hubId of new Set(hubIds)) hubs.set(hubId, await serviceDaysInForce(handle, hubId));
  return (hubId, serviceArea) => {
    const days = serviceArea === null ? undefined : hubs.get(hubId)?.get(serviceArea);
    return days !== undefined && isBatchDay(days, serviceDate);
  };
}

export const rankFactsOf = (
  row: Pick<PoolRow, 'change_reason_code' | 'commitment_sequence' | 'off_day_premium'>,
  batchDay: boolean,
): RankFacts => ({
  change_reason_code: row.change_reason_code,
  commitment_sequence: row.commitment_sequence,
  off_day_premium: row.off_day_premium,
  batch_day: batchDay,
});

/** The pool of a service date, at the hubs of the caller's grant or one of them, ranked. */
export async function rankedPoolOf(
  handle: TransactionHandle,
  serviceDate: string,
  hubId: string | undefined,
): Promise<readonly RankedPoolRow[]> {
  const read = await transactionOf(handle).execute(
    sql`select * from melarc.ready_pool(${serviceDate}::date, ${hubId ?? null}::uuid)`,
  );
  const rows = read.rows as unknown as PoolRow[];
  const batchDay = await batchDayOf(
    handle,
    rows.map((row) => row.responsible_hub_id),
    serviceDate,
  );
  return rows.map((row) => ({
    ...row,
    priority: priorityOf(rankFactsOf(row, batchDay(row.responsible_hub_id, row.service_area))),
  }));
}
