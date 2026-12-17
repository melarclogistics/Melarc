import { sql } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { transactionOf } from '../platform/database/transaction-handle.js';

/**
 * A staff read outside the actor's own hub is audited, without contents (`auth.hub_boundary.crossed`), as the other reads of the platform are: once
 * for a run that is read by id, and once for each foreign hub a list shows.
 */
export async function auditForeignHubs(
  audit: AuditWriter,
  handle: TransactionHandle,
  authorized: AuthorizedRequest,
  hubs: readonly string[],
  listOperation: string | undefined,
  runId?: string,
): Promise<void> {
  if (authorized.session.principalType !== 'STAFF' || hubs.length === 0) return;
  const own = await transactionOf(handle).execute(
    sql`select primary_hub_id from staff_identity where id = ${authorized.session.principalId}::uuid`,
  );
  const baseline =
    (own.rows[0] as { primary_hub_id: string | null } | undefined)?.primary_hub_id ?? null;
  const foreign = [...new Set(hubs.filter((hub) => hub !== baseline))].toSorted();
  for (const hubId of foreign) {
    await audit.write(handle, {
      code: 'auth.hub_boundary.crossed',
      enhanced: true,
      outcome: 'SUCCEEDED',
      object:
        listOperation === undefined && runId !== undefined
          ? { type: 'DeliveryRun', id: runId }
          : { type: 'HUB', id: hubId },
      responsibleHubId: hubId,
      ...(listOperation === undefined ? {} : { relatedIds: { operation_id: listOperation } }),
    });
  }
}
