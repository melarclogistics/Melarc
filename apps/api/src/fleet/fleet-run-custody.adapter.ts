import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import type { RunCustody, RunCustodyHolding } from '../platform/domain-ports/run-custody.port.js';

/**
 * The `fleet` domain's side of the custody port (`platform/domain-ports/run-custody.port.ts`, S1.24): what the run may know of its parcels' custody.
 * It reads the custody table, which this domain owns, on the handle it is given, so the answer is the one the caller's own key may see, and a
 * handover that the same transaction opened and has not committed is seen. It opens no transaction and writes nothing.
 */
export class FleetRunCustody implements RunCustody {
  async hasPendingHandover(handle: TransactionHandle, runId: string): Promise<boolean> {
    const found = await transactionOf(handle).execute(
      sql`select 1 from run_custody_handover where manifest_id = ${runId}::uuid and state = 'PENDING' limit 1`,
    );
    return found.rows.length > 0;
  }

  async holderOf(handle: TransactionHandle, runId: string): Promise<string | null> {
    // `melarc.run_custody_holder` reads the custody table and the run under the caller's own row-level security. The caller of the hub handover sees the handovers it is a party to
    // (the key is given that read), and a transfer out of a holder is always one it is a party to, so what it reads is enough to know whether it is the holder.
    const found = await transactionOf(handle).execute(
      sql`select melarc.run_custody_holder(${runId}::uuid) as holder`,
    );
    const holder = (found.rows[0] as { holder: string | null } | undefined)?.holder;
    return holder ?? null;
  }

  async holdingsOf(
    handle: TransactionHandle,
    runIds: readonly string[],
  ): Promise<ReadonlyMap<string, RunCustodyHolding>> {
    const holdings = new Map<string, RunCustodyHolding>();
    if (runIds.length === 0) return holdings;
    // Both functions read the custody table and the run under the caller's own row-level security: staff who read a run under `pickup.read` read the handovers of
    // its hub (migration 0178). The hub holds the parcels where the latest completed handover was to it, and then no rider does.
    const found = await transactionOf(handle).execute(sql`
      select run.id,
             melarc.run_custody_with_hub(run.id) as with_hub,
             melarc.run_custody_holder(run.id) as holder
        from unnest(${`{${runIds.join(',')}}`}::uuid[]) as run(id)`);
    for (const row of found.rows as { id: string; with_hub: boolean; holder: string | null }[]) {
      if (row.with_hub) holdings.set(row.id, { held_by: 'HUB' });
      else if (row.holder !== null)
        holdings.set(row.id, { held_by: 'RIDER', rider_id: row.holder });
    }
    return holdings;
  }

  async heldByCaller(handle: TransactionHandle): Promise<readonly string[]> {
    // The handovers the calling rider received, from the receiver's index, and of those the ones it still holds (`melarc.custody_holder_stands`, migration 0180: its
    // handover is the latest completed one of the run). Both read through the caller's own row-level security, which shows a rider the handovers it is a party to; for a
    // caller that is not a rider `melarc.current_rider_id()` is null and nothing matches.
    const found = await transactionOf(handle).execute(sql`
      select distinct h.manifest_id
        from run_custody_handover h
       where h.to_rider_id = melarc.current_rider_id()
         and h.state = 'COMPLETED'
         and melarc.custody_holder_stands(h.manifest_id)
       order by h.manifest_id`);
    return (found.rows as { manifest_id: string }[]).map((row) => row.manifest_id);
  }

  async parcelsTaken(handle: TransactionHandle, runId: string): Promise<boolean> {
    // An accepted handover of the run with a positive count, whichever party took it (migration 0182): answered by the database for a caller whose own read shows the run, under the capability
    // `run_custody_check`, so that a later receiver is held to an earlier handover it is no party to.
    const found = await transactionOf(handle).execute(
      sql`select melarc.run_custody_parcels_taken(${runId}::uuid) as taken`,
    );
    return (found.rows[0] as { taken: boolean } | undefined)?.taken === true;
  }

  async hubGiverOf(handle: TransactionHandle, runId: string): Promise<string | null> {
    // The giver of the latest completed handover where that one was to the hub (migration 0182), and null otherwise.
    const found = await transactionOf(handle).execute(
      sql`select melarc.run_custody_hub_giver(${runId}::uuid) as giver`,
    );
    return (found.rows[0] as { giver: string | null } | undefined)?.giver ?? null;
  }
}
