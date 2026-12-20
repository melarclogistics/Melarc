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
import {
  ReasonRefusedError,
  type ReasonValidator,
  type ValidatedReason,
} from '../platform/settings/reason-validator.js';
import {
  beginCommand,
  completeCommand,
  hubToday,
  invalid,
  lockedOrders,
  lockedRun,
  notFound,
  refusalOfPlan,
  requireDraft,
  requirePriorityReason,
  rereadRun,
  screenedText,
  staffActor,
  uuidList,
  type PlannedRun,
} from './delivery-run-commands.js';
import {
  assessOrders,
  judgeNamedStops,
  refusalOfAssessment,
  type OrderViolation,
} from './delivery-run-eligibility.js';
import {
  checkedReviewed,
  requireParcelsUnchanged,
  type ReviewedParcel,
} from './delivery-run-revision.js';
import { MAX_RUN_ORDERS } from './delivery-run-schemas.js';
import type { DeliveryRunView, DeliveryStopView } from './delivery-run-view.js';

const ADD = 'addDeliveryStops';
const REMOVE = 'removeDeliveryStop';
const TRANSFER = 'transferDeliveryStops';
const CANCEL = 'cancelDeliveryRun';
const REOPEN = 'reopenDeliveryRun';
/** The reason domains of the two acts that take a catalogue reason; their words are the Product Owner's (D-02-42). */
export const REMOVAL_REASONS = 'DELIVERY_STOP_REMOVAL';
export const CANCELLATION_REASONS = 'DELIVERY_RUN_CANCELLATION';

export interface AddStopsBody {
  readonly order_ids: readonly string[];
  readonly priority_reason?: string;
  /** The revision of each order as the planner reviewed it (the pool's `revision`); when sent it names every order once, and a parcel that changed refuses the whole addition. */
  readonly reviewed?: readonly ReviewedParcel[];
}
export interface RemoveStopsBody {
  readonly stop_ids: readonly string[];
  readonly reason_code: string;
  readonly note?: string;
}
export interface TransferStopsBody {
  readonly stop_ids: readonly string[];
  readonly target_run_id: string;
  readonly target_etag: string;
}
/** A parcel of a load awaiting its receipt that the hub has counted back, with the reference of the count (D-02, Round 3 §3.7 decision 6). */
export interface AccountedParcel {
  readonly order_id: string;
  readonly reference: string;
}
export interface CancelRunBody {
  readonly reason_code: string;
  readonly note?: string;
  readonly accounted_for?: readonly AccountedParcel[];
}

/** A parcel of the run's cancellation that the reopened run did not take back, and why. */
export interface NotRestored {
  readonly order_id: string;
  readonly rules: readonly string[];
}

export interface ReopenedRun {
  readonly run: DeliveryRunView & { readonly not_restored: readonly NotRestored[] };
  readonly etag: string;
}

/** A change of a run as its client sends it: the token of the run, and the key of the command. */
export interface RunCommand<T> {
  readonly body: T;
  readonly ifMatch: string | undefined;
  readonly idempotencyKey: string;
  readonly fingerprint: string;
}

export interface DeliveryRunEditsOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly reasons: Pick<ReasonValidator, 'validate'>;
}

const stopsOf = (run: DeliveryRunView): readonly DeliveryStopView[] => run.stops ?? [];

/** The orders of the named stops, in the order the stops were named. */
function ordersOf(run: DeliveryRunView, stopIds: readonly string[]): string[] {
  const byStop = new Map(stopsOf(run).map((stop) => [stop.id, stop.order_id] as const));
  return stopIds.map((id) => {
    const order = byStop.get(id);
    if (order === undefined) throw new Error('A stop judged as of the run is not on it');
    return order;
  });
}

const namedRefusal = (violations: readonly { readonly pointer: string }[]): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', { violations });

function refusedOrders(violations: readonly OrderViolation[]): ApiException {
  const code = refusalOfAssessment(violations) as ErrorCode;
  return new ApiException(code, statusOf(code), 'An order cannot go on this run', { violations });
}

/** Refuses a change that would put work on a day that has passed. */
async function requireDayNotPassed(handle: TransactionHandle, serviceDate: string): Promise<void> {
  if (serviceDate >= (await hubToday(handle))) return;
  throw new ApiException(
    ErrorCode.ServiceDateNotPermitted,
    statusOf(ErrorCode.ServiceDateNotPermitted),
    'The run’s day has passed',
    { rule: 'past' },
  );
}

/**
 * The changes of a draft run (SLICE-002, task C2; openapi.yaml `addDeliveryStops`, `removeDeliveryStop`, `transferDeliveryStops`,
 * `cancelDeliveryRun`, `reopenDeliveryRun`; features/dispatch/delivery-run-build.md `AC-SLICE-002-26` to `-28`, `-54`, `-58`).
 *
 * - **Every act locks the run first** (both runs of a transfer, in identifier order) and compares its `ETag`, then locks the orders it moves and judges
 *   each now; the database judges them again and writes (migration `0207`), so a change is whole or not at all.
 * - **Nothing is deleted and no order's state changes:** a parcel that leaves a run leaves a skipped, released stop behind it; its call and its
 *   instructions stay with it, and the rider's calls of it end with the claim.
 * - **The reasons of a removal and of a cancellation come from the catalogue** and are judged before the run is read; the Product Owner has not
 *   given their words (D-02-42), so until then every code is refused.
 */
export class DeliveryRunEdits {
  readonly #options: DeliveryRunEditsOptions;

  constructor(options: DeliveryRunEditsOptions) {
    this.#options = options;
  }

  async addStops(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<AddStopsBody>,
  ): Promise<PlannedRun> {
    const reason = screenedText(request.body.priority_reason, '/priority_reason');
    const ids = request.body.order_ids.map((each) => each.toLowerCase());
    // A list that is not the request's is refused before any work; one that is, is compared with the parcels once they are locked and judged.
    const reviewed = checkedReviewed(ids, request.body.reviewed);
    return this.#command(authorized, correlationId, ADD, request, async (handle) => {
      const current = await lockedRun(handle, id, request.ifMatch);
      requireDraft(current, 'Parcels are added to a draft run');
      const { id: runId, service_date: day, responsible_hub_id: hubId } = current.row;
      await requireDayNotPassed(handle, day);
      const holding = stopsOf(current.view).filter((stop) => stop.state !== 'SKIPPED').length;
      if (holding + ids.length > MAX_RUN_ORDERS) throw invalid('body', '/order_ids', 'too_many');
      const assessed = assessOrders({
        ids,
        serviceDate: day,
        hubId,
        found: await lockedOrders(handle, ids),
      });
      if (assessed.violations.length > 0) throw refusedOrders(assessed.violations);
      // What the planner reviewed is what the parcels are now, or nothing is added (F1 of the review of Batch 11).
      if (reviewed !== undefined) await requireParcelsUnchanged(handle, ids, reviewed);
      await requirePriorityReason(handle, ids, day, hubId, reason);
      const stopIds = ids.map(() => randomUUIDv7(this.#options.clock));
      try {
        await transactionOf(handle).execute(sql`
          select melarc.add_delivery_stops(${runId}::uuid, ${uuidList(stopIds)}::uuid[], ${uuidList(ids)}::uuid[])`);
      } catch (error) {
        throw refusalOfPlan(error);
      }
      const read = await rereadRun(handle, runId);
      await this.#options.audit.write(handle, {
        code: 'dispatch.run.stops_added',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: runId },
        responsibleHubId: hubId,
        relatedIds: { order_ids: ids, stop_ids: stopIds },
        detail: { stop_count: ids.length },
        ...(reason === undefined ? {} : { note: reason }),
      });
      return { run: read.view, etag: read.etag };
    });
  }

  async removeStops(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<RemoveStopsBody>,
  ): Promise<PlannedRun> {
    const note = screenedText(request.body.note, '/note');
    const stopIds = request.body.stop_ids.map((each) => each.toLowerCase());
    return this.#command(authorized, correlationId, REMOVE, request, async (handle) => {
      // The reason before the run is read (C2 item 2).
      const reason = await this.#reason(
        handle,
        REMOVAL_REASONS,
        REMOVE,
        request.body.reason_code,
        note,
      );
      const current = await lockedRun(handle, id, request.ifMatch);
      requireDraft(current, 'Parcels are taken off a draft run');
      const violations = judgeNamedStops(stopIds, stopsOf(current.view));
      if (violations.length > 0) throw namedRefusal(violations);
      const orderIds = ordersOf(current.view, stopIds);
      // A reason that rests on a failed contact gives the parcel its rider's callback (task B6): the database keeps that with the skip.
      const removal = JSON.stringify({
        reason_code: reason.code,
        label: reason.label,
        attribution: reason.attribution,
        requires_contact_attempt: reason.requiresContactAttempt,
      });
      try {
        await transactionOf(handle).execute(sql`
          select melarc.remove_delivery_stops(${current.row.id}::uuid, ${uuidList(stopIds)}::uuid[], ${removal}::jsonb, ${note ?? null})`);
      } catch (error) {
        throw refusalOfPlan(error, [], '/stop_ids');
      }
      const read = await rereadRun(handle, current.row.id);
      await this.#options.audit.write(handle, {
        code: 'dispatch.run.stop_removed',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: current.row.id },
        responsibleHubId: current.row.responsible_hub_id,
        relatedIds: { stop_ids: stopIds, order_ids: orderIds },
        detail: { stop_count: stopIds.length },
        reason: { code: reason.code, label: reason.label },
        ...(note === undefined ? {} : { note }),
      });
      return { run: read.view, etag: read.etag };
    });
  }

  async transferStops(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<TransferStopsBody>,
  ): Promise<PlannedRun> {
    const stopIds = request.body.stop_ids.map((each) => each.toLowerCase());
    const targetId = request.body.target_run_id.toLowerCase();
    return this.#command(authorized, correlationId, TRANSFER, request, async (handle) => {
      if (!isUuid(id)) throw notFound();
      const sourceId = id.toLowerCase();
      if (targetId === sourceId) throw invalid('body', '/target_run_id', 'same_run');
      const tx = transactionOf(handle);
      // Both runs locked in identifier order, so that two officers moving parcels between the same two never wait on each other.
      for (const each of [sourceId, targetId].toSorted()) {
        await tx.execute(sql`select melarc.lock_delivery_run(${each}::uuid)`);
      }
      const source = await lockedRun(handle, id, request.ifMatch);
      const target = await this.#targetOf(handle, targetId);
      if (target.row.responsible_hub_id !== source.row.responsible_hub_id) {
        throw invalid('body', '/target_run_id', 'hub_mismatch');
      }
      if (target.etag !== request.body.target_etag) {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'The run to move to has changed: read it again',
          { rule: 'target_etag_mismatch' },
        );
      }
      requireDraft(source, 'Parcels are moved off a draft run');
      requireDraft(target, 'Parcels are moved to a draft run');
      const { service_date: day, responsible_hub_id: hubId } = target.row;
      await requireDayNotPassed(handle, day);
      const violations = judgeNamedStops(stopIds, stopsOf(source.view));
      if (violations.length > 0) throw namedRefusal(violations);
      const holding = stopsOf(target.view).filter((stop) => stop.state !== 'SKIPPED').length;
      if (holding + stopIds.length > MAX_RUN_ORDERS) {
        throw invalid('body', '/stop_ids', 'too_many');
      }
      const orderIds = ordersOf(source.view, stopIds);
      // Each parcel judged as an addition to the other run: its own claim on the run it leaves does not count against it.
      const found = new Map(
        [...(await lockedOrders(handle, orderIds))].map(
          ([order, facts]) =>
            [
              order,
              facts.claim_run_id === source.row.id
                ? { ...facts, claim_run_id: null, claim_stop_id: null }
                : facts,
            ] as const,
        ),
      );
      const assessed = assessOrders({ ids: orderIds, serviceDate: day, hubId, found });
      if (assessed.violations.length > 0) {
        // Told at the stop the client named, with its order: the parcel that needs attention.
        throw refusedOrders(
          assessed.violations.map((violation) => {
            const position = Number(violation.pointer.split('/').at(-1));
            return {
              ...violation,
              pointer: `/stop_ids/${String(position)}`,
              order_id: orderIds[position],
            };
          }),
        );
      }
      const targetStopIds = stopIds.map(() => randomUUIDv7(this.#options.clock));
      try {
        await tx.execute(sql`
          select melarc.transfer_delivery_stops(${source.row.id}::uuid, ${target.row.id}::uuid, ${uuidList(stopIds)}::uuid[],
                                                ${uuidList(targetStopIds)}::uuid[])`);
      } catch (error) {
        throw refusalOfPlan(error, [], '/stop_ids');
      }
      const read = await rereadRun(handle, source.row.id);
      await this.#options.audit.write(handle, {
        code: 'dispatch.run.stops_transferred',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: source.row.id },
        responsibleHubId: hubId,
        relatedIds: {
          target_run_id: target.row.id,
          stop_ids: stopIds,
          order_ids: orderIds,
          target_stop_ids: targetStopIds,
        },
        detail: { stop_count: stopIds.length },
      });
      return { run: read.view, etag: read.etag };
    });
  }

  async cancel(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<CancelRunBody>,
  ): Promise<PlannedRun> {
    const note = screenedText(request.body.note, '/note');
    return this.#command(authorized, correlationId, CANCEL, request, async (handle) => {
      const reason = await this.#reason(
        handle,
        CANCELLATION_REASONS,
        CANCEL,
        request.body.reason_code,
        note,
      );
      const current = await lockedRun(handle, id, request.ifMatch);
      // The database judges the run's state (a received load is recalled, not cancelled; anything but a draft is not cancelled).
      const orderIds = stopsOf(current.view)
        .filter((stop) => stop.state === 'PENDING')
        .map((stop) => stop.order_id);
      const snapshot = JSON.stringify({
        reason_code: reason.code,
        label: reason.label,
        attribution: reason.attribution,
      });
      const accounted = JSON.stringify(
        (request.body.accounted_for ?? []).map((entry, index) => ({
          order_id: entry.order_id,
          reference:
            screenedText(entry.reference, `/accounted_for/${String(index)}/reference`) ?? '',
        })),
      );
      let released: number;
      try {
        const written = await transactionOf(handle).execute(sql`
          select melarc.cancel_delivery_run(${current.row.id}::uuid, ${snapshot}::jsonb, ${note ?? null}, ${accounted}::jsonb) as released`);
        released = (written.rows[0] as { released: number }).released;
      } catch (error) {
        throw refusalOfPlan(error);
      }
      const read = await rereadRun(handle, current.row.id);
      await this.#options.audit.write(handle, {
        code: 'dispatch.run.cancelled',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: current.row.id },
        responsibleHubId: current.row.responsible_hub_id,
        previousState: 'DRAFT',
        resultingState: 'CANCELLED',
        relatedIds: { order_ids: orderIds },
        detail: { stop_count: released },
        reason: { code: reason.code, label: reason.label },
        ...(note === undefined ? {} : { note }),
      });
      return { run: read.view, etag: read.etag };
    });
  }

  async reopen(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<{ readonly note: string }>,
  ): Promise<ReopenedRun> {
    const note = screenedText(request.body.note, '/note');
    if (note === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Say why the run is reopened');
    }
    return this.#command(authorized, correlationId, REOPEN, request, async (handle) => {
      const tx = transactionOf(handle);
      const current = await lockedRun(handle, id, request.ifMatch);
      if (current.row.state !== 'CANCELLED') {
        throw ApiException.of(ErrorCode.StateConflict, 'Only a cancelled run is reopened', {
          rule: 'not_cancelled',
        });
      }
      const { id: runId, service_date: day, responsible_hub_id: hubId } = current.row;
      await requireDayNotPassed(handle, day);
      // The parcels its cancellation released, in their former order; each judged now as an addition.
      const released = await tx.execute(sql`
        select s.order_id
          from delivery_stop as s join delivery_run as r on r.id = s.delivery_run_id
         where r.id = ${runId}::uuid and s.released_at = r.cancelled_at and s.skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED'
         order by s.sequence, s.id`);
      const candidates = (released.rows as unknown as { order_id: string }[]).map(
        (row) => row.order_id,
      );
      const found = await lockedOrders(handle, candidates);
      const judged = candidates.map((order) => ({
        order,
        violations: assessOrders({ ids: [order], serviceDate: day, hubId, found }).violations,
      }));
      const restored = judged
        .filter((each) => each.violations.length === 0)
        .map((each) => each.order);
      const notRestored: NotRestored[] = judged
        .filter((each) => each.violations.length > 0)
        .map((each) => ({
          order_id: each.order,
          rules: each.violations.map((violation) => violation.rule),
        }));
      const stopIds = restored.map(() => randomUUIDv7(this.#options.clock));
      let riderKept: boolean;
      try {
        const written = await tx.execute(sql`
          select melarc.reopen_delivery_run(${runId}::uuid, ${uuidList(stopIds)}::uuid[], ${uuidList(restored)}::uuid[]) as kept`);
        riderKept = (written.rows[0] as { kept: boolean }).kept;
      } catch (error) {
        throw refusalOfPlan(error);
      }
      const read = await rereadRun(handle, runId);
      await this.#options.audit.write(handle, {
        code: 'dispatch.run.reopened',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: runId },
        responsibleHubId: hubId,
        previousState: 'CANCELLED',
        resultingState: 'DRAFT',
        relatedIds: {
          restored_order_ids: restored,
          not_restored_order_ids: notRestored.map((each) => each.order_id),
        },
        detail: {
          restored_count: restored.length,
          not_restored_count: notRestored.length,
          rider_kept: riderKept,
        },
        note,
      });
      return { run: { ...read.view, not_restored: notRestored }, etag: read.etag };
    });
  }

  /** The other run of a transfer, under its lock: one the caller cannot see is not a run it may name. */
  async #targetOf(handle: TransactionHandle, id: string) {
    const found = await transactionOf(handle).execute(
      sql`select 1 from delivery_run where id = ${id}::uuid`,
    );
    if (found.rows.length === 0) throw invalid('body', '/target_run_id', 'no_target');
    return rereadRun(handle, id);
  }

  /** A reason of the catalogue, or the contract's refusal of it. */
  async #reason(
    handle: TransactionHandle,
    domain: string,
    operationId: string,
    reasonCode: string,
    note: string | undefined,
  ): Promise<ValidatedReason> {
    try {
      return await this.#options.reasons.validate(handle, {
        domain,
        reasonCode,
        operationId,
        ...(note === undefined ? {} : { note }),
      });
    } catch (error) {
      if (!(error instanceof ReasonRefusedError)) throw error;
      throw ApiException.of(
        error.code === 'REASON_REQUIRED' ? ErrorCode.ReasonRequired : ErrorCode.ReasonNotActive,
        error.message,
      );
    }
  }

  /** One command of the staff under its idempotency key: run once, and a repeat answered with what it answered. */
  async #command<R extends PlannedRun>(
    authorized: AuthorizedRequest,
    correlationId: string,
    operationId: string,
    request: { readonly idempotencyKey: string; readonly fingerprint: string },
    work: (handle: TransactionHandle) => Promise<R>,
  ): Promise<R> {
    const { runner, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    return runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<R>(idempotency, handle, scope, request.fingerprint);
      if (replay !== undefined) return replay;
      const answer = await work(handle);
      await completeCommand(idempotency, handle, scope, 200, answer);
      return answer;
    });
  }
}
