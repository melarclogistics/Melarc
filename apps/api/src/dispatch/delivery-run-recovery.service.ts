import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { requireTier } from '../platform/authorization/tier-policy.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { committedOutcome } from '../platform/metrics/committed-outcome.js';
import type {
  DiscrepancyOfficerResolution,
  DiscrepancyReportKind,
  DiscrepancyReportStage,
} from '../platform/metrics/delivery-signals-vocabulary.js';
import {
  countDiscrepancyReported,
  countDiscrepancyResolved,
  countRecall,
  type RecallVerdict,
} from './dispatch-signals.js';
import {
  beginCommand,
  completeCommand,
  invalid,
  lockedRunHead,
  notFound,
  refusalOfPlan,
  rereadRun,
  screenedText,
  staffActor,
  uuidList,
  type PlannedRun,
} from './delivery-run-commands.js';
import type { RunCommand } from './delivery-run-edits.service.js';
import { readDeliveryRun, readRiderDraftRun, type ReadRun } from './delivery-run-view.js';
import {
  MAX_DISCREPANCY_EVIDENCE,
  type DISCREPANCY_KINDS,
  type DISCREPANCY_RESOLUTIONS,
} from './delivery-run-recovery.schema.js';

const REPORT = 'reportLoadDiscrepancy';
const RESOLVE = 'resolveLoadDiscrepancy';

export interface ReportDiscrepancyBody {
  /** The load the rider reviewed: the approval it was shown before the receipt, or the receipt it holds after it. Exactly one. */
  readonly approval_id?: string;
  readonly receipt_id?: string;
  readonly kind: (typeof DISCREPANCY_KINDS)[number];
  readonly order_id?: string;
  readonly parcel_reference?: string;
  readonly note?: string;
  readonly evidence_ids?: readonly string[];
}

export interface ResolveDiscrepancyBody {
  readonly resolution: Exclude<(typeof DISCREPANCY_RESOLUTIONS)[number], 'RECALLED'>;
  readonly incident_reference?: string;
  readonly identified_order_id?: string;
  /** The reference of the verification that closes a dispute (the parcel found, the unexpected parcel's return). */
  readonly reference?: string;
  readonly note?: string;
}

export interface RecallLoadBody {
  /** Parcels the hub has verified back, each with the reference of its verification. */
  readonly verified?: readonly { readonly order_id: string; readonly reference: string }[];
  /** Parcels a Senior Ops holds as not recovered, each with its incident. */
  readonly held?: readonly { readonly order_id: string; readonly incident_reference: string }[];
  /** Records the gap for Senior Ops; clears nothing. */
  readonly escalate?: boolean;
}

export interface DeliveryRunRecoveryOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  /** Counts what the acts came to, after they have committed (`dispatch-signals.ts`). Absent in a test of the act alone. */
  readonly metrics?: Metrics;
}

/** A run that is not the rider's and one that does not exist are told the same, as for every act of the rider on its load. */
const notAssigned = (): ApiException =>
  ApiException.of(ErrorCode.NotAssignedRider, 'This run is not assigned to you');

/** What the database refused, told for a rider: a run that is not its own is `NOT_ASSIGNED_RIDER` and never `NOT_FOUND`. */
function riderRefusal(error: unknown, pointer: string): unknown {
  const refusal = refusalOfPlan(error, [], pointer);
  return refusal instanceof ApiException && refusal.code === ErrorCode.NotFound
    ? notAssigned()
    : refusal;
}

/** One id as the database takes it: lower case, or a refusal at its place. */
function idAt(value: string, pointer: string): string {
  if (!isUuid(value)) throw invalid('body', pointer, 'format');
  return value.toLowerCase();
}

/**
 * The recovery of an approved or received load (openapi.yaml `reportLoadDiscrepancy`, `resolveLoadDiscrepancy`, `recallDeliveryRunLoad`; SLICE-002, task D2 part 2;
 * R3 §3.2, R4 §4.1 Q5, §4.2.1 Q3; AC-SLICE-002-62 and -66). The database judges and writes each act in one transaction (migration 0214); this authorises, keeps the
 * request under its key where it has one, answers the run as the caller reads it, and audits.
 *
 * - **The rider's report** (`dispatch.run.execute`): before the receipt it ends the approval and is Ops's to resolve; after it, it is a dispute of the receipt that blocks
 *   the start. It cites the parcel of the load or what it read on one it did not expect, and **adds none**; a damaged parcel cites stored photographs.
 * - **Ops's resolution** (`dispatch.run.dispatch`): removes a missing parcel and holds it, isolates a damaged one for Senior Ops, identifies an unexpected one, notes another
 *   fault; a dispute after the receipt is closed by a verified outcome, never by a second acknowledgement.
 * - **The recall** (`dispatch.run.dispatch`, `If-Match`, repeated): freezes the received load, records each parcel the hub verifies back (the officer, the moment and the
 *   reference) and, for a Senior Ops, each parcel held as not recovered; **it completes only when every parcel is one or the other**, and then restores only what was verified.
 */
export class DeliveryRunRecovery {
  readonly #options: DeliveryRunRecoveryOptions;

  constructor(options: DeliveryRunRecoveryOptions) {
    this.#options = options;
  }

  async report(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: ReportDiscrepancyBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency, clock } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    const rider = authorized.session.principalId.toLowerCase();
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (!isUuid(id)) throw notAssigned();
    const { body } = request;
    if ((body.approval_id === undefined) === (body.receipt_id === undefined)) {
      throw invalid('body', '/approval_id', 'names_the_load');
    }
    const approval = body.approval_id === undefined ? null : idAt(body.approval_id, '/approval_id');
    const receipt = body.receipt_id === undefined ? null : idAt(body.receipt_id, '/receipt_id');
    const order = body.order_id === undefined ? null : idAt(body.order_id, '/order_id');
    const reference = screenedText(body.parcel_reference, '/parcel_reference') ?? null;
    const note = screenedText(body.note, '/note') ?? null;
    const evidence = (body.evidence_ids ?? []).map((each, place) =>
      idAt(each, `/evidence_ids/${String(place)}`),
    );
    if (evidence.length > MAX_DISCREPANCY_EVIDENCE || new Set(evidence).size !== evidence.length) {
      throw invalid('body', '/evidence_ids', 'photographs');
    }
    const made = committedOutcome<{
      readonly kind: DiscrepancyReportKind;
      readonly stage: DiscrepancyReportStage;
    }>();
    const answer = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'RIDER',
        principalId: rider,
        operationId: REPORT,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) {
        // A retry is told that its report was made, and the run as its rider reads it now (never the stored answer, which a later act has made untrue).
        const now = await this.#riderRun(handle, id);
        if (now === undefined) throw notAssigned();
        return { run: now.view, etag: now.etag };
      }
      const discrepancy = randomUUIDv7(clock);
      try {
        await tx.execute(sql`
          select melarc.report_load_discrepancy(
            ${id}::uuid, ${discrepancy}::uuid, ${body.kind}, ${order}::uuid, ${reference}, ${note}, ${uuidList(evidence)}::uuid[], ${approval}::uuid, ${receipt}::uuid)`);
      } catch (error) {
        throw riderRefusal(error, '/kind');
      }
      const read = await this.#riderRun(handle, id);
      if (read === undefined) throw new Error('A run that was reported against could not be read');
      await audit.write(handle, {
        code: 'dispatch.run.load_discrepancy_reported',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: read.row.id },
        responsibleHubId: read.row.responsible_hub_id,
        relatedIds: {
          delivery_load_discrepancy_id: discrepancy,
          ...(approval === null ? { receipt_id: receipt } : { approval_id: approval }),
          ...(order === null ? {} : { order_id: order }),
        },
        detail: {
          kind: body.kind,
          stage: approval === null ? 'AFTER_RECEIPT' : 'BEFORE_RECEIPT',
        },
      });
      const answer = { run: read.view, etag: read.etag };
      await completeCommand(idempotency, handle, scope, 201, answer);
      made.made({ kind: body.kind, stage: approval === null ? 'AFTER_RECEIPT' : 'BEFORE_RECEIPT' });
      return answer;
    });
    // Counted after the commit, once: a retry told its report was made counts nothing.
    const reported = made.committed();
    if (reported !== undefined) {
      countDiscrepancyReported(this.#options.metrics, reported.kind, reported.stage);
    }
    return answer;
  }

  async resolve(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    discrepancyId: string,
    request: Pick<RunCommand<ResolveDiscrepancyBody>, 'body' | 'idempotencyKey' | 'fingerprint'>,
  ): Promise<PlannedRun> {
    const { runner, audit, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (!isUuid(id) || !isUuid(discrepancyId)) throw notFound();
    const { body } = request;
    const incident = screenedText(body.incident_reference, '/incident_reference') ?? null;
    const note = screenedText(body.note, '/note') ?? null;
    const reference = screenedText(body.reference, '/reference') ?? null;
    const identified =
      body.identified_order_id === undefined
        ? null
        : idAt(body.identified_order_id, '/identified_order_id');
    const made = committedOutcome<DiscrepancyOfficerResolution>();
    const answer = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: RESOLVE,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<PlannedRun>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) {
        const now = await readDeliveryRun(handle, id, true);
        if (now === undefined) throw notFound();
        return { run: now.view, etag: now.etag };
      }
      // The run's lock, and the report's own state, decide: no `ETag` of the run is asked, because a report is closed once whoever reads what.
      const runId = id.toLowerCase();
      try {
        await transactionOf(handle).execute(sql`
          select melarc.resolve_load_discrepancy(
            ${runId}::uuid, ${discrepancyId.toLowerCase()}::uuid, ${body.resolution}, ${incident}, ${identified}::uuid, ${note}, ${reference})`);
      } catch (error) {
        throw refusalOfPlan(error, [], '/resolution');
      }
      const read = await rereadRun(handle, runId);
      await audit.write(handle, {
        code: 'dispatch.run.load_discrepancy_resolved',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: read.row.id },
        responsibleHubId: read.row.responsible_hub_id,
        relatedIds: { delivery_load_discrepancy_id: discrepancyId.toLowerCase() },
        detail: { resolution: body.resolution },
        ...(note === null ? {} : { note }),
      });
      const answer = { run: read.view, etag: read.etag };
      await completeCommand(idempotency, handle, scope, 200, answer);
      made.made(body.resolution);
      return answer;
    });
    const resolution = made.committed();
    if (resolution !== undefined) countDiscrepancyResolved(this.#options.metrics, resolution);
    return answer;
  }

  async recall(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: RecallLoadBody;
      readonly ifMatch: string | undefined;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    const { runner, audit, clock } = this.#options;
    staffActor(authorized);
    if (!isUuid(id)) throw notFound();
    const { body } = request;
    const verified = (body.verified ?? []).map((entry, place) => ({
      order_id: idAt(entry.order_id, `/verified/${String(place)}/order_id`),
      reference: screenedText(entry.reference, `/verified/${String(place)}/reference`) ?? '',
    }));
    const held = (body.held ?? []).map((entry, place) => ({
      order_id: idAt(entry.order_id, `/held/${String(place)}/order_id`),
      incident_reference:
        screenedText(entry.incident_reference, `/held/${String(place)}/incident_reference`) ?? '',
    }));
    // Holding a parcel as not recovered is a Senior Ops's: the key is held, the tier is judged here (INSUFFICIENT_AUTHORITY).
    if (held.length > 0) requireTier(authorized.grant?.tier ?? null, 'S');
    const made = committedOutcome<RecallVerdict>();
    const answer = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const current = await lockedRunHead(handle, id, request.ifMatch);
      const recallId = randomUUIDv7(clock);
      let verdict:
        | {
            recall_id: string;
            completed: boolean;
            verified_new: number;
            held_new: number;
            escalated: boolean;
            opened: boolean;
          }
        | undefined;
      try {
        const written = await transactionOf(handle).execute(sql`
          select recall_id, completed, verified_new, held_new, escalated, opened from melarc.recall_delivery_run_load(
            ${current.row.id}::uuid, ${recallId}::uuid, ${JSON.stringify(verified)}::jsonb, ${JSON.stringify(held)}::jsonb, ${body.escalate === true})`);
        verdict = written.rows[0] as unknown as typeof verdict;
      } catch (error) {
        throw refusalOfPlan(error, [], '/verified');
      }
      if (verdict === undefined) throw new Error('The recall gave no verdict');
      const read = await rereadRun(handle, current.row.id);
      // A request that records nothing new (the repeat of what stands) changes nothing and leaves no event.
      const recordedSomething =
        verdict.completed ||
        verdict.opened ||
        verdict.escalated ||
        verdict.verified_new > 0 ||
        verdict.held_new > 0;
      if (!recordedSomething) return { run: read.view, etag: read.etag };
      await audit.write(handle, {
        code: 'dispatch.run.recalled',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'DeliveryRun', id: read.row.id },
        responsibleHubId: read.row.responsible_hub_id,
        previousState: 'DISPATCHED',
        resultingState: read.row.state,
        relatedIds: { delivery_run_recall_id: verdict.recall_id },
        detail: {
          verified_count: verdict.verified_new,
          held_count: verdict.held_new,
          escalated: verdict.escalated,
          completed: verdict.completed,
        },
      });
      made.made(verdict);
      return { run: read.view, etag: read.etag };
    });
    // What this call recorded, once and after the commit: a repeat that recorded nothing returned above and counts nothing.
    const recalled = made.committed();
    if (recalled !== undefined) countRecall(this.#options.metrics, recalled);
    return answer;
  }

  /** The run as its rider reads it: once dispatched through its own policy, a draft through the plan's reader. */
  async #riderRun(handle: TransactionHandle, id: string): Promise<ReadRun | undefined> {
    return (await readDeliveryRun(handle, id, false)) ?? (await readRiderDraftRun(handle, id));
  }
}
