import { sql } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import { orderedUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import {
  RUN_CLOSE_OUTCOMES,
  type RunAccess,
  type RunCloseOutcome,
  type RunOfficeClose,
} from '../platform/domain-ports/run-access.port.js';
import type { RunCustody } from '../platform/domain-ports/run-custody.port.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { primaryHubOfStaff } from '../platform/lookup/primary-hub.js';
import { hubCodeOf, operationalCode } from '../platform/records/operational-code.js';
import {
  ReasonRefusedError,
  type ReasonValidator,
  type ValidatedReason,
} from '../platform/settings/reason-validator.js';
import {
  MAX_DECLARED_COUNT,
  rowViolations,
  type HubHandoverRowBody,
  type SubmittedHandover,
} from './hub-handover.service.js';
import {
  HUB_INTAKE_PRE_COUNT_COLUMNS,
  hubIntakePreCountOf,
  type HubIntakePreCountRow,
} from './hub-intake-view.js';

const OPERATION = 'recordHubHandover';

/** The reason domain of the close in the hub's name (D-CL2: the Product Owner chose a reason from a list over a free note, 8 December 2026). */
const REASON_DOMAIN = 'PICKUP_RUN_CLOSE';

/** The attempts at an operational code that no other intake holds (the table's unique index decides; a draw that collides is drawn again). */
const CODE_ATTEMPTS = 8;

/** The read opens one `REPEATABLE READ` transaction: the rows, and the audit of a crossing, are one picture of the data. */
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

export interface HubHandoverRecordOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  /** The identifiers of the intakes are time-ordered, from the clock it is given, no more. */
  readonly clock: Pick<Clock, 'now'>;
  /** The run, in the `pickup` domain's words: read, locked, versioned and its stops (`platform/domain-ports/run-access.port.ts`). */
  readonly runs: Pick<
    RunAccess,
    'peek' | 'lockWithVersion' | 'requireCurrentVersion' | 'handoverFacts'
  >;
  /** The run's close in the hub's name, the `pickup` domain's office half of the same port. */
  readonly offices: RunOfficeClose;
  /** The custody of the run's parcels, in the `fleet` domain's words (`platform/domain-ports/run-custody.port.ts`). */
  readonly custody: Pick<RunCustody, 'hasPendingHandover' | 'parcelsTaken' | 'hubGiverOf'>;
  /** The catalogue of reasons, read in the act's own transaction. */
  readonly reasons: Pick<ReasonValidator, 'validate'>;
}

/**
 * The body of `recordHubHandover` (the contract's `HubHandoverRecord`): the reason, a note where the reason asks for one, and **either** the rows of the office's declaration (a run that
 * collected something, its parcels held by the hub) **or** the outcome (a run that collected nothing while a custody handover took parcels). Which of the two is the run's to say.
 */
export interface HubHandoverRecordBody {
  readonly reason_code: string;
  readonly note?: string;
  readonly rows?: readonly HubHandoverRowBody[];
  readonly outcome?: RunCloseOutcome;
}

/** What a retry with the same key is answered with, byte for byte. */
type StoredRecord = SubmittedHandover;

/** The answer of `getHubHandoverForm` (the contract's `HubHandoverForm`): each collected request of the run with the count its collection recorded. */
export interface HubHandoverForm {
  readonly rows: readonly {
    readonly pickup_request_id: string;
    readonly collected_count: number;
  }[];
}

const invalid = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

const conflict = (message: string, rule: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message, { rule });

/**
 * `recordHubHandover` (SLICE-001, Stage 5, 1c; `hub.handover.record`; D-CL2, the Product Owner's decisions of 5 and 8 December 2026, closing OB-S1-48 and OB-S1-59): **an officer closes,
 * in the hub's name, a run no rider can close.** Two cases, which the run decides and the body must match:
 *
 * - **Something was collected and the hub holds the parcels** (a custody handover to the hub was accepted): the hub handover the rider could not submit. One intake for each row, the
 *   rows exactly the run's collected requests, each once, as for the rider's own (`VALIDATION_FAILED`, naming the row); each count is **the office's declaration**, the collection's count
 *   its pre-fill, and the intake names the officer as its declarant and the rider who gave the parcels to the hub as the one who handed them over. A declaration is read by no one before
 *   the blind count, as the rider's is. An outcome is `VALIDATION_FAILED`.
 * - **Nothing was collected and a custody handover took parcels**: the system no longer completes such a run as empty, and the officer closes it with what became of them (`outcome`:
 *   no parcels, at the hub, or missing), a record and nothing else. Rows are `VALIDATION_FAILED`; a missing outcome is too.
 *
 * Either way the run is completed with the officer as its closer and the reason as it was given (a code of `PICKUP_RUN_CLOSE`: `REASON_REQUIRED`, `REASON_NOT_ACTIVE`), and the act
 * writes one enhanced event (`hub.handover.recorded`) and the run's completion (`pickup.manifest.completed`, by the officer). **Judged in this order**: the principal and the key's format;
 * the body (a note the ledger can keep, the counts); then, in the transaction, the retry (`Idempotency-Key`), the reason, the run under its lock (one the officer cannot see never reaches
 * here: the route's guard answers it), its `ETag` (`STATE_CONFLICT`), that it is in progress (`STATE_CONFLICT`, rule `run_not_in_progress`), that no custody handover of it is pending
 * (rule `custody_handover_pending`), that every stop is terminal (`STOPS_UNRESOLVED`), and then the case: a run that collected something and whose parcels a rider holds is the rider's to
 * hand over (rule `rider_holds_parcels`), and one that collected nothing and whose custody took no parcels is the system's to complete (rule `nothing_to_close`).
 */
export class HubHandoverRecords {
  readonly #options: HubHandoverRecordOptions;

  constructor(options: HubHandoverRecordOptions) {
    this.#options = options;
  }

  /**
   * `getHubHandoverForm`: what the officer's form is pre-filled with (D-CL2: the counts are pre-filled and confirmed), one row for each collected request of the run with the count its
   * collection recorded, in the order of the requests' identifiers; none for a run that collected nothing. Read under the act's own key, so the rows are the ones the act holds a body to; it
   * says nothing of whether the run may be closed now, which the act judges. A reader of a run of another hub than their own primary hub (a Platform Admin has none) is recorded crossing
   * into it, as a read of the run is; nothing else is written. The route's guard has found the run in a hub of the grant, so one that does not come back is gone.
   */
  async form(
    authorized: AuthorizedRequest,
    correlationId: string,
    runId: string,
  ): Promise<HubHandoverForm> {
    const { runner, audit, runs } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    return runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const run = await runs.peek(handle, runId);
        if (run === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
        const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
        if (run.responsibleHubId !== baseline) {
          await audit.write(handle, {
            code: 'auth.hub_boundary.crossed',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'PickupManifest', id: run.id },
            responsibleHubId: run.responsibleHubId,
          });
        }
        const facts = await runs.handoverFacts(handle, run.id);
        return {
          rows: facts.collected
            .map((collected) => ({
              pickup_request_id: collected.pickupRequestId.toLowerCase(),
              collected_count: collected.collectedCount,
            }))
            .toSorted((left, right) => (left.pickup_request_id < right.pickup_request_id ? -1 : 1)),
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async record(
    authorized: AuthorizedRequest,
    correlationId: string,
    runId: string,
    request: {
      readonly body: HubHandoverRecordBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<SubmittedHandover> {
    const { runner, audit, idempotency, clock, runs, offices, custody } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    const { body } = request;
    for (const [at, row] of (body.rows ?? []).entries()) {
      if (!Number.isSafeInteger(row.declared_count) || row.declared_count < 0) {
        throw invalid(`/rows/${String(at)}/declared_count`, 'integer');
      }
      if (row.declared_count > MAX_DECLARED_COUNT) {
        throw invalid(`/rows/${String(at)}/declared_count`, 'range');
      }
    }
    if (
      body.outcome !== undefined &&
      !(RUN_CLOSE_OUTCOMES as readonly string[]).includes(body.outcome)
    ) {
      throw invalid('/outcome', 'enum');
    }
    let note: string | undefined;
    if (body.note !== undefined && body.note.trim() !== '') {
      const rule = noteRefusal(body.note);
      if (rule !== undefined) throw invalid('/note', rule);
      note = body.note.trim();
    }
    const staffId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: staffId,
        operationId: OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as StoredRecord;
      }
      if (begun.outcome === 'CONFLICT') {
        throw ApiException.of(
          ErrorCode.IdempotencyKeyConflict,
          'That Idempotency-Key was used with a different request',
        );
      }
      if (begun.outcome !== 'NEW') {
        // A record that began and did not complete is a stranded one (OB-100): the command is not run again, and nothing is invented.
        throw new Error('An idempotency record of this command is stranded');
      }

      const reason = await this.#reasonOf(handle, body.reason_code, note);

      // The run, under its lock. The route's guard has found it in a hub of the grant, so one that does not come back is gone.
      const run = await runs.lockWithVersion(handle, runId);
      if (run === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      runs.requireCurrentVersion(request.ifMatch, run);
      if (run.state !== 'IN_PROGRESS') {
        throw conflict(
          'The run is not in progress: only a run in progress is closed in the hub’s name',
          'run_not_in_progress',
        );
      }
      if (await custody.hasPendingHandover(handle, run.id)) {
        throw conflict(
          'A custody handover of this run is pending: the run is not closed until it is resolved',
          'custody_handover_pending',
        );
      }
      const facts = await runs.handoverFacts(handle, run.id);
      if (facts.stopsToWork > 0) {
        throw ApiException.of(
          ErrorCode.StopsUnresolved,
          'A stop of this run is still to be worked',
          {
            stops_to_work: facts.stopsToWork,
          },
        );
      }

      const opened: HubIntakePreCountRow[] = [];
      if (facts.collected.length > 0) {
        // Something was collected: the office hands it over in the hub's name, where the hub holds the parcels. Where a rider holds them, the rider hands them over.
        const giver = await custody.hubGiverOf(handle, run.id);
        if (giver === null) {
          throw conflict(
            'A rider holds the parcels of this run: the rider hands them over to the hub',
            'rider_holds_parcels',
          );
        }
        if (body.outcome !== undefined) throw invalid('/outcome', 'something_collected');
        const violations = rowViolations(body.rows ?? [], facts.collected);
        if (violations.length > 0) {
          throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
            violations,
          });
        }

        // The run completes first, which gives the intakes the receipt they carry; the database holds at the end of the transaction that the intakes are exactly the collected requests.
        await offices.completeByOffice(handle, run.id, {
          staffId,
          reason: { code: reason.code, label: reason.label, attribution: reason.attribution },
          ...(note === undefined ? {} : { note }),
        });

        const hubs = await tx.execute(
          sql`select name from hub where id = ${run.responsibleHubId}::uuid`,
        );
        const hubName = (hubs.rows[0] as { name: string } | undefined)?.name;
        if (hubName === undefined) throw new Error('The hub of a run could not be read');
        const hubCode = hubCodeOf(hubName);
        const prefilled = new Map(
          facts.collected.map((collected) => [
            collected.pickupRequestId.toLowerCase(),
            collected.collectedCount,
          ]),
        );
        const nextIntakeId = orderedUUIDv7(clock);
        for (const row of body.rows ?? []) {
          const requestId = row.pickup_request_id.toLowerCase();
          let made: HubIntakePreCountRow | undefined;
          for (let attempt = 0; attempt < CODE_ATTEMPTS && made === undefined; attempt += 1) {
            const inserted = await tx.execute(sql`
              insert into pickup_intake (id, code, responsible_hub_id, pickup_request_id, pickup_manifest_id, handed_over_by, declared_by_staff_id,
                                         declaration_captured_at, rider_declared_count, prefilled_count)
              values (${nextIntakeId()}::uuid, ${operationalCode(hubCode, 'IN')}, ${run.responsibleHubId}::uuid, ${requestId}::uuid, ${run.id}::uuid,
                      ${giver}::uuid, ${staffId}::uuid, clock_timestamp(), ${row.declared_count}, ${prefilled.get(requestId) ?? 0})
              on conflict (code) do nothing
              returning ${HUB_INTAKE_PRE_COUNT_COLUMNS}`);
            made = inserted.rows[0] as unknown as HubIntakePreCountRow | undefined;
          }
          if (made === undefined) throw new Error('No unused operational code could be drawn');
          // A photo intake's parcels are opened with it, in this transaction, as the rider's handover opens them (migration 0103, the office's path of 0182).
          await tx.execute(sql`select melarc.open_intake_parcels(${made.id}::uuid)`);
          opened.push(made);
        }
      } else {
        // Nothing was collected: a run the system did not complete, because a custody handover took parcels, is closed with what became of them.
        if (!(await custody.parcelsTaken(handle, run.id))) {
          throw conflict(
            'Nothing was collected on this run and its custody took no parcels: the system completes it',
            'nothing_to_close',
          );
        }
        if (body.rows !== undefined && body.rows.length > 0) {
          throw invalid('/rows', 'nothing_collected');
        }
        if (body.outcome === undefined) throw invalid('/outcome', 'required');
        await offices.completeByOffice(handle, run.id, {
          staffId,
          reason: { code: reason.code, label: reason.label, attribution: reason.attribution },
          outcome: body.outcome,
          ...(note === undefined ? {} : { note }),
        });
      }

      // The event of the close (one, naming the intakes the office declared), then the completion it caused. Neither carries a count.
      // The change it records is the run's (audit.md section 6): its state, its closer and, where nothing was collected, the outcome.
      const outcome = facts.collected.length > 0 ? undefined : body.outcome;
      await audit.write(handle, {
        code: 'hub.handover.recorded',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'PickupManifest', id: run.id },
        responsibleHubId: run.responsibleHubId,
        reason: { code: reason.code, label: reason.label },
        ...(note === undefined ? {} : { note }),
        beforeAfter: {
          state: { before: 'IN_PROGRESS', after: 'COMPLETED' },
          closed_by: { before: null, after: 'OFFICER' },
          ...(outcome === undefined ? {} : { close_outcome: { before: null, after: outcome } }),
        },
        relatedIds: {
          pickup_manifest_id: run.id,
          intake_ids: opened.map((intake) => intake.id).toSorted(),
        },
        detail: {
          intakes_opened: opened.length,
          ...(outcome === undefined ? {} : { outcome }),
        },
      });
      await offices.recordOfficeCompletion(handle, run, staffId);

      const answer: StoredRecord = { intakes: opened.map(hubIntakePreCountOf) };
      await idempotency.complete(handle, scope, {
        status: 201,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return answer;
    });
  }

  /** The reason as the catalogue holds it now: a code of `PICKUP_RUN_CLOSE`, active, with its note where it asks for one (`REASON_REQUIRED`, `REASON_NOT_ACTIVE`). */
  async #reasonOf(
    handle: TransactionHandle,
    reasonCode: unknown,
    note: string | undefined,
  ): Promise<ValidatedReason> {
    try {
      return await this.#options.reasons.validate(handle, {
        reasonCode,
        operationId: OPERATION,
        domain: REASON_DOMAIN,
        ...(note === undefined ? {} : { note }),
      });
    } catch (error) {
      if (error instanceof ReasonRefusedError) {
        throw ApiException.of(
          error.code === 'REASON_REQUIRED' ? ErrorCode.ReasonRequired : ErrorCode.ReasonNotActive,
          error.message,
        );
      }
      throw error;
    }
  }
}
