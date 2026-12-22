import { sql } from 'drizzle-orm';

import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { notReady, refusalOfPlan, staleRun, type PlannedRun } from './delivery-run-commands.js';
import { readDeliveryRun, readRiderDraftRun, type ReadRun } from './delivery-run-view.js';

/** The nil identifier: the lock of a run asks for an approval and the start has none to name. */
const NO_APPROVAL = '00000000-0000-0000-0000-000000000000';

export interface DeliveryRunStartOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
}

/** A run that is not the rider's and one that does not exist are told the same, as for every act of the rider on its run. */
const notAssigned = (): ApiException =>
  ApiException.of(ErrorCode.NotAssignedRider, 'This run is not assigned to you');

/**
 * The rider's start of a received run (openapi.yaml `startDeliveryRun`; SLICE-002, task D3; R3 §3.2, R4 §4.2.1; D-02-14, D-02-16, D-02-33; AC-SLICE-002-16, -19). **Only the
 * assigned rider starts it**: no officer, no assisted start, no offline start and no automatic start exist. The database judges and writes it in one transaction
 * (`melarc.start_delivery_run`: the receipt, the recall and the disputes, the service date, the rider's readiness again, then the run in progress and the parcels of the current
 * receipt that were not recovered out for delivery); this authorises, compares the rider's `If-Match` after the run's lock, answers the run with its stops and their landmarks, and
 * audits once. It takes no `Idempotency-Key`: the start moves the run's `ETag`, so a second request with the token it was sent with is `STATE_CONFLICT` and writes nothing, and a
 * rider whose answer was lost reads the run again and sees that it started. It records no arrival, no attempt and no outcome (the door is `SLICE-003`'s).
 */
export class DeliveryRunStarts {
  readonly #options: DeliveryRunStartOptions;

  constructor(options: DeliveryRunStartOptions) {
    this.#options = options;
  }

  async start(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: { readonly ifMatch: string | undefined },
  ): Promise<PlannedRun> {
    const { runner, audit } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(id)) throw notAssigned();
    const runId = id.toLowerCase();
    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      // The run's lock first (the rider's own, whatever the run's state), then the token of the run as the rider reads it now.
      const locked = await tx.execute(
        sql`select held from melarc.lock_run_for_receipt(${runId}::uuid, ${NO_APPROVAL}::uuid)`,
      );
      if (!(locked.rows[0] as { held: boolean }).held) throw notAssigned();
      const current = await this.#riderRun(handle, runId);
      if (current === undefined) throw notAssigned();
      if (request.ifMatch !== current.etag) throw staleRun();
      // What would be told if the rider is found unfit, read before the start so that a refusal needs no further question of a transaction it has aborted.
      const fitness = await tx.execute(
        sql`select melarc.rider_readiness_failures(${authorized.session.principalId}::uuid, ${current.row.service_date}::date) as failures`,
      );
      const failures = (fitness.rows[0] as { failures: string[] | null }).failures ?? [];
      let departing: number;
      try {
        const written = await tx.execute(
          sql`select melarc.start_delivery_run(${runId}::uuid) as departing`,
        );
        departing = Number((written.rows[0] as { departing: number | string }).departing);
      } catch (error) {
        const refusal = refusalOfPlan(error);
        if (refusal instanceof ApiException && refusal.code === ErrorCode.NotFound)
          throw notAssigned();
        if (
          refusal instanceof ApiException &&
          (refusal.code === ErrorCode.RiderUnavailable ||
            refusal.code === ErrorCode.NoServiceableMotorcycle)
        ) {
          throw notReady(refusal.code, failures);
        }
        throw refusal;
      }
      const receipt = await tx.execute(
        sql`select id from delivery_run_receipt where delivery_run_id = ${runId}::uuid and state = 'ACTIVE'`,
      );
      const read = await readDeliveryRun(handle, runId, false);
      if (read === undefined) throw new Error('A run that was started could not be read');
      await audit.write(handle, {
        code: 'dispatch.run.started',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: runId },
        responsibleHubId: read.row.responsible_hub_id,
        previousState: 'DISPATCHED',
        resultingState: 'IN_PROGRESS',
        relatedIds: { delivery_run_receipt_id: (receipt.rows[0] as { id: string }).id },
        detail: { parcel_count: departing },
      });
      return { run: read.view, etag: read.etag };
    });
  }

  /** The run as its rider reads it: once dispatched through its own policy, a draft through the plan's reader. */
  async #riderRun(handle: TransactionHandle, id: string): Promise<ReadRun | undefined> {
    return (await readDeliveryRun(handle, id, false)) ?? (await readRiderDraftRun(handle, id));
  }
}
