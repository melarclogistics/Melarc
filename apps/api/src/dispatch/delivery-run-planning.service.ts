import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { hubCodeOf, operationalCode } from '../platform/records/operational-code.js';
import { isOperatingDay } from '../pricing/delivery-date.js';
import {
  assessOrders,
  judgePendingOrder,
  judgeStaffStopOrder,
  refusalOfAssessment,
} from './delivery-run-eligibility.js';
import {
  beginCommand,
  completeCommand,
  hubToday,
  invalid,
  lockedOrders,
  lockedRun,
  notFound,
  readsRun,
  refusalOfPlan,
  requirePriorityReason,
  rereadRun,
  screenedText,
  staffActor,
  staleRun,
  type PlannedRun,
} from './delivery-run-commands.js';
import {
  checkedReviewed,
  requireParcelsUnchanged,
  type ReviewedParcel,
} from './delivery-run-revision.js';
import { readDeliveryRun, readRiderDraftRun, type ReadRun } from './delivery-run-view.js';

const CREATE = 'createDeliveryRun';
const ORDER = 'setDeliveryStopOrder';
const RELEASE = 'releaseDeliveryRunForConfirmation';
const MY_ORDER = 'reorderMyDeliveryStops';
const CODE_ATTEMPTS = 8;

/** The body of `createDeliveryRun`, as the contract has validated it. */
export interface CreateDeliveryRunBody {
  readonly order_ids: readonly string[];
  readonly service_date: string;
  readonly courier_provider_id?: string;
  /** Why a parcel of a higher priority of the same zone is left behind. */
  readonly priority_reason?: string;
  /** The revision of each order as the planner reviewed it (the pool's `revision`); when sent it names every order once, and a parcel that changed refuses the whole save. */
  readonly reviewed?: readonly ReviewedParcel[];
}

export type { PlannedRun } from './delivery-run-commands.js';

export interface DeliveryRunPlanningOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

/** The failures of the day’s readiness, or none where the rider is not the caller’s to see. */
async function readinessFailures(
  handle: TransactionHandle,
  riderId: string,
  serviceDate: string,
): Promise<readonly string[]> {
  const read = await transactionOf(handle).execute(
    sql`select melarc.rider_readiness_failures(${riderId}::uuid, ${serviceDate}::date) as failures`,
  );
  return (read.rows[0] as { failures: string[] | null }).failures ?? [];
}

/**
 * `createDeliveryRun`, `setDeliveryStopOrder` and `assignDeliveryRider` (SLICE-002, task C1; openapi.yaml; state-machines.md section 12;
 * features/dispatch/delivery-run-build.md; the plan's §C1 items 3 to 7).
 *
 * - **A creation judges every order now, under its lock** (`melarc.lock_delivery_orders` then `delivery-run-eligibility.ts`): every refusal is told
 *   together and a refused list creates nothing. A parcel of a higher priority of the same zone left in the pool needs a recorded reason (R2 §2.6).
 *   **Planning changes no order's state.** The database writes the run and its stops (`melarc.create_delivery_run`), judging the orders again.
 * - **A change of a run takes its lock first** (`melarc.lock_delivery_run`), then compares the `ETag` of the run as it stands: a stale token is
 *   `STATE_CONFLICT`. The sequence is every stop once and is never enforced on the rider; assigning is its own moment and tells nobody.
 */
export class DeliveryRunPlanning {
  readonly #options: DeliveryRunPlanningOptions;

  constructor(options: DeliveryRunPlanningOptions) {
    this.#options = options;
  }

  async create(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: CreateDeliveryRunBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency, clock } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    const { body } = request;
    if (body.courier_provider_id !== undefined) {
      // No courier register exists (D-02-15): a courier is refused, never stored unchecked.
      throw invalid('body', '/courier_provider_id', 'courier_register_unavailable');
    }
    const reason = screenedText(body.priority_reason, '/priority_reason');
    const ids = body.order_ids.map((id) => id.toLowerCase());
    // A list that is not the request's is refused before any work; one that is, is compared with the parcels once they are locked and judged.
    const reviewed = checkedReviewed(ids, body.reviewed);

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: CREATE,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) {
        // A retry is told the run it made only while its officer reaches it: a session that has since lost the hub is told what a fresh key would be told, that the parcels are not available to it.
        if (await readsRun(handle, replay.run.id)) return replay;
        const refused = assessOrders({
          ids,
          serviceDate: body.service_date,
          found: await lockedOrders(handle, ids),
        });
        if (refused.violations.length === 0) throw notFound();
        const code = refusalOfAssessment(refused.violations) as ErrorCode;
        throw new ApiException(code, statusOf(code), 'An order cannot go on this run', {
          violations: refused.violations,
        });
      }

      const day = await hubToday(handle);
      if (body.service_date < day || !isOperatingDay(body.service_date)) {
        throw new ApiException(
          ErrorCode.ServiceDateNotPermitted,
          statusOf(ErrorCode.ServiceDateNotPermitted),
          'A delivery run is dated on a day Melarc delivers that has not passed',
          { rule: body.service_date < day ? 'past' : 'not_operating' },
        );
      }

      const assessed = assessOrders({
        ids,
        serviceDate: body.service_date,
        found: await lockedOrders(handle, ids),
      });
      if (assessed.violations.length > 0) {
        const code = refusalOfAssessment(assessed.violations) as ErrorCode;
        throw new ApiException(code, statusOf(code), 'An order cannot go on this run', {
          violations: assessed.violations,
        });
      }
      // What the planner reviewed is what the parcels are now, or nothing is saved (F1 of the review of Batch 11): the orders are locked, so no writer of a fact moves one under this read.
      if (reviewed !== undefined) await requireParcelsUnchanged(handle, ids, reviewed);
      const hubId = assessed.hubId;
      if (hubId === undefined) throw new Error('A run was assessed without a hub');
      await requirePriorityReason(handle, ids, body.service_date, hubId, reason);

      const hub = await tx.execute(sql`select name from hub where id = ${hubId}::uuid`);
      const hubName = (hub.rows[0] as { name: string } | undefined)?.name;
      if (hubName === undefined) throw new Error('The hub of a run could not be read');
      const runId = randomUUIDv7(clock);
      const stopIds = ids.map(() => randomUUIDv7(clock));
      let made = false;
      for (let attempt = 0; attempt < CODE_ATTEMPTS && !made; attempt += 1) {
        try {
          const written = await tx.execute(sql`
            select melarc.create_delivery_run(${runId}::uuid, ${operationalCode(hubCodeOf(hubName), 'DR')}, ${hubId}::uuid,
              ${body.service_date}::date, ${`{${stopIds.join(',')}}`}::uuid[], ${`{${ids.join(',')}}`}::uuid[]) as made`);
          made = (written.rows[0] as { made: boolean }).made;
        } catch (error) {
          throw refusalOfPlan(error);
        }
      }
      if (!made) throw new Error('No unused operational code could be drawn');

      const read = await rereadRun(handle, runId);
      await audit.write(handle, {
        code: 'dispatch.run.created',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: runId },
        responsibleHubId: hubId,
        resultingState: 'DRAFT',
        relatedIds: { order_ids: ids, stop_ids: stopIds },
        detail: { stop_count: ids.length },
        ...(reason === undefined ? {} : { note: reason }),
      });
      const answer = { run: read.view, etag: read.etag };
      await completeCommand(idempotency, handle, scope, 201, answer);
      return answer;
    });
  }

  async setStopOrder(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: { readonly ordered_stop_ids: readonly string[] };
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    const ordered = request.body.ordered_stop_ids.map((each) => each.toLowerCase());

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: ORDER,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) return replay;

      const current = await lockedRun(handle, id, request.ifMatch);
      if (current.row.state !== 'DRAFT') {
        throw ApiException.of(ErrorCode.StateConflict, 'Only a draft run is ordered', {
          rule: 'not_draft',
        });
      }
      const violations = judgeStaffStopOrder({
        ordered,
        stops: (current.view.stops ?? []).map((stop) => ({
          id: stop.id,
          sequence: stop.sequence,
          state: stop.state,
        })),
      });
      if (violations.length > 0) {
        throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
          violations,
        });
      }
      try {
        await tx.execute(
          sql`select melarc.set_delivery_stop_order(${current.row.id}::uuid, ${`{${ordered.join(',')}}`}::uuid[])`,
        );
      } catch (error) {
        throw refusalOfPlan(error);
      }
      const read = await rereadRun(handle, current.row.id);
      await audit.write(handle, {
        code: 'dispatch.run.stops_ordered',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: current.row.id },
        responsibleHubId: current.row.responsible_hub_id,
        relatedIds: { ordered_stop_ids: ordered },
        detail: { stop_count: ordered.length },
      });
      const answer = { run: read.view, etag: read.etag };
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }

  async assignRider(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: { readonly body: { readonly rider_id: string }; readonly ifMatch: string | undefined },
  ): Promise<PlannedRun> {
    const { runner, audit } = this.#options;
    staffActor(authorized);
    const riderId = request.body.rider_id.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const current = await lockedRun(handle, id, request.ifMatch);
      // On a released run the new rider's calls begin at once, so it must be ready (C4): the failures are told with the refusal.
      const failures =
        current.view.released_for_confirmation_at === null
          ? []
          : await readinessFailures(handle, riderId, current.row.service_date);
      let assigned: boolean;
      try {
        const written = await tx.execute(
          sql`select melarc.assign_delivery_rider(${current.row.id}::uuid, ${riderId}::uuid) as assigned`,
        );
        assigned = (written.rows[0] as { assigned: boolean }).assigned;
      } catch (error) {
        throw refusalOfPlan(error, failures);
      }
      if (!assigned) return { run: current.view, etag: current.etag };
      const read = await rereadRun(handle, current.row.id);
      await audit.write(handle, {
        code: 'dispatch.run.rider_assigned',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: current.row.id },
        responsibleHubId: current.row.responsible_hub_id,
        relatedIds: { rider_id: riderId },
      });
      return { run: read.view, etag: read.etag };
    });
  }

  /**
   * Releases the saved, assigned run of today for the rider's calls (`releaseDeliveryRunForConfirmation`; R3 §3.1, §3.2): the database judges the
   * draft, the work left and the rider's readiness, and writes the release once. A release of a released run changes nothing. No customer is told
   * anything: the rider's workload shows the run and its calls.
   */
  async release(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: RELEASE,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) return replay;
      const current = await lockedRun(handle, id, request.ifMatch);
      const rider = current.row.assigned_rider_id;
      const failures =
        rider === null ? [] : await readinessFailures(handle, rider, current.row.service_date);
      let done: boolean;
      try {
        const written = await tx.execute(
          sql`select melarc.release_delivery_run(${current.row.id}::uuid) as released`,
        );
        done = (written.rows[0] as { released: boolean }).released;
      } catch (error) {
        throw refusalOfPlan(error, failures);
      }
      let answer: PlannedRun = { run: current.view, etag: current.etag };
      if (done) {
        const read = await rereadRun(handle, current.row.id);
        await audit.write(handle, {
          code: 'dispatch.run.released',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'DeliveryRun', id: current.row.id },
          responsibleHubId: current.row.responsible_hub_id,
          ...(rider === null ? {} : { relatedIds: { rider_id: rider } }),
          detail: { stop_count: read.view.stops?.length ?? 0 },
        });
        answer = { run: read.view, etag: read.etag };
      }
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }

  /**
   * The assigned rider's reorder of its pending stops (`reorderMyDeliveryStops`; R3 §3.4·8): before its departure, every pending stop once; a
   * completed or skipped stop keeps its place. It withdraws no approval and carries no authority over anything else.
   */
  async reorderMine(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: { readonly ordered_stop_ids: readonly string[] };
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const rider = authorized.session.principalId.toLowerCase();
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    if (!isUuid(id)) throw notFound();
    const ordered = request.body.ordered_stop_ids.map((each) => each.toLowerCase());

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'RIDER',
        principalId: rider,
        operationId: MY_ORDER,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) {
        // A retry is told that its command was done, and the run as its rider reads it now (the audit's H7): the stored answer holds the cards of the
        // parcels the run had then, and a parcel that has since left the run, or a run that has since been released or reassigned, is none of its
        // rider's now. The command is not run again. Only the rider who still has the run is answered.
        const now = await this.#riderRun(handle, id);
        if (now === undefined) throw notFound();
        return { run: now.view, etag: now.etag };
      }
      const locked = await tx.execute(
        sql`select melarc.lock_my_delivery_run(${id}::uuid) as found`,
      );
      if (!(locked.rows[0] as { found: boolean }).found) throw notFound();
      const current = await this.#riderRun(handle, id);
      if (current === undefined) throw notFound();
      if (request.ifMatch !== current.etag) throw staleRun();
      const violations = judgePendingOrder({
        ordered,
        pending: (current.view.stops ?? [])
          .filter((stop) => stop.state === 'PENDING')
          .map((stop) => stop.id),
      });
      if (violations.length > 0) {
        throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
          violations,
        });
      }
      try {
        await tx.execute(
          sql`select melarc.reorder_my_delivery_stops(${id}::uuid, ${`{${ordered.join(',')}}`}::uuid[])`,
        );
      } catch (error) {
        throw refusalOfPlan(error);
      }
      const read = await this.#riderRun(handle, id);
      if (read === undefined) throw new Error('A run that was reordered could not be read');
      await audit.write(handle, {
        code: 'dispatch.run.stops_reordered',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: read.row.id },
        responsibleHubId: read.row.responsible_hub_id,
        relatedIds: { ordered_stop_ids: ordered },
        detail: { stop_count: ordered.length },
      });
      const answer = { run: read.view, etag: read.etag };
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }

  /** The run as its rider reads it: once dispatched through its own policy, a draft through the plan's reader. */
  async #riderRun(handle: TransactionHandle, id: string): Promise<ReadRun | undefined> {
    return (await readDeliveryRun(handle, id, false)) ?? (await readRiderDraftRun(handle, id));
  }
}
