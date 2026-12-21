import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { committedOutcome } from '../platform/metrics/committed-outcome.js';
import { countApproval, countApprovalRefusal } from './dispatch-signals.js';
import { blockersOf, reviewTokenOf } from './delivery-run-approval-view.js';
import {
  beginCommand,
  completeCommand,
  invalid,
  lockedRunHead,
  refusalOfPlan,
  requireDraft,
  rereadRun,
  screenedText,
  staffActor,
  type PlannedRun,
} from './delivery-run-commands.js';
import type { RunCommand } from './delivery-run-edits.service.js';
import {
  refusalOfLoad,
  violationsOfLoad,
  type LoadRefusalCode,
  type LoadViolation,
  type LoadViolationRow,
} from './load-approval.js';

const APPROVE = 'approveDeliveryRunLoad';
const WITHDRAW = 'withdrawDeliveryRunApproval';

export interface ApproveLoadBody {
  /** The digest of the facts the officer was shown (`review_token` of the run's read): the approval judges those facts or none (the audit's H5). */
  readonly review_token: string;
  /** The live approval this one replaces; none where the run has none. */
  readonly replaces?: string | null;
  /** The parcels not confirmed that Ops carries, each with its reason. */
  readonly kept?: readonly { readonly stop_id: string; readonly reason: string }[];
}

export interface WithdrawApprovalBody {
  readonly reason: string;
}

/** A refused approval as its command answers it: kept, so that a repeat of the request is told it again and nothing is judged twice. */
interface Refused {
  readonly refused: {
    readonly code: LoadRefusalCode;
    readonly violations: readonly LoadViolation[];
  };
}

export interface DeliveryRunApprovalsOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  /** Counts what the acts came to, after they have committed (`dispatch-signals.ts`). Absent in a test of the act alone. */
  readonly metrics?: Metrics;
}

const refusalOf = ({ refused }: Refused): ApiException => {
  const code = refused.code as ErrorCode;
  return new ApiException(code, statusOf(code), 'The load cannot be approved', {
    violations: refused.violations,
  });
};

/** The kept parcels as the database takes them: each stop once, each with its reason written and screened. */
function keptOf(kept: NonNullable<ApproveLoadBody['kept']>): { stop_id: string; reason: string }[] {
  const seen = new Set<string>();
  return kept.map((entry, place) => {
    const stopId = entry.stop_id.toLowerCase();
    if (seen.has(stopId)) throw invalid('body', `/kept/${String(place)}/stop_id`, 'duplicate');
    seen.add(stopId);
    const reason = screenedText(entry.reason, `/kept/${String(place)}/reason`);
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'Carrying a parcel needs a reason', {
        violations: [{ in: 'body', pointer: `/kept/${String(place)}/reason`, rule: 'required' }],
      });
    }
    return { stop_id: stopId, reason };
  });
}

/**
 * The approval of a run's load and its withdrawal (openapi.yaml `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval`; SLICE-002, task D1;
 * R4 §§4.1 to 4.2.1). Staff of the hub under `dispatch.run.dispatch`, which no bundle holds until the receipt and the start are built. The
 * database judges and writes (`melarc.approve_delivery_run_load`); this answers, records and audits. An approval moves no state and sends
 * nothing; a refused one is committed with its attempt and its `dispatch.run.rollback` before it is answered.
 */
export class DeliveryRunApprovals {
  readonly #options: DeliveryRunApprovalsOptions;

  constructor(options: DeliveryRunApprovalsOptions) {
    this.#options = options;
  }

  async approve(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<ApproveLoadBody>,
  ): Promise<PlannedRun> {
    const kept = keptOf(request.body.kept ?? []);
    const replaces = request.body.replaces?.toLowerCase() ?? null;
    const { answer, fresh } = await this.#command<PlannedRun | Refused>(
      authorized,
      correlationId,
      APPROVE,
      request,
      async (handle) => {
        const current = await lockedRunHead(handle, id, request.ifMatch);
        requireDraft(current, 'An approval is of a draft run');
        const { id: runId, responsible_hub_id: hubId } = current.row;
        const approvalId = randomUUIDv7(this.#options.clock);
        const attemptId = randomUUIDv7(this.#options.clock);
        let verdict: { approved: boolean; violations: LoadViolationRow[] } | undefined;
        try {
          const judged = await transactionOf(handle).execute(sql`
            select approved, violations from melarc.approve_delivery_run_load(
              ${runId}::uuid, ${JSON.stringify(kept)}::jsonb, ${replaces}::uuid, ${approvalId}::uuid, ${attemptId}::uuid, ${request.body.review_token})`);
          verdict = judged.rows[0] as unknown as typeof verdict;
        } catch (error) {
          throw refusalOfPlan(error, [], '/replaces');
        }
        if (verdict === undefined) throw new Error('The approval gave no verdict');
        if (!verdict.approved) {
          const refused = {
            code: refusalOfLoad(verdict.violations),
            violations: violationsOfLoad(verdict.violations),
          };
          await this.#options.audit.write(handle, {
            code: 'dispatch.run.rollback',
            enhanced: true,
            outcome: 'REJECTED',
            object: { type: 'DeliveryRun', id: runId },
            responsibleHubId: hubId,
            previousState: 'DRAFT',
            resultingState: 'DRAFT',
            detail: {
              attempt_id: attemptId,
              violation_count: refused.violations.length,
              violation_codes: [
                ...new Set(refused.violations.map((violation) => violation.code)),
              ].join(' '),
            },
          });
          return { refused };
        }
        const read = await rereadRun(handle, runId);
        const parcels = read.view.approval?.parcels ?? [];
        await this.#options.audit.write(handle, {
          code: 'dispatch.run.approved',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'DeliveryRun', id: runId },
          responsibleHubId: hubId,
          previousState: 'DRAFT',
          resultingState: 'DRAFT',
          relatedIds: {
            delivery_run_approval_id: approvalId,
            ...(replaces === null ? {} : { replaced_approval_id: replaces }),
          },
          detail: {
            parcel_count: parcels.length,
            carried_count: parcels.filter((parcel) => parcel.clearance === 'CARRIED').length,
          },
        });
        // Judged under the same locks a moment ago: nothing blocks what was just approved, which is what the run's next read says too (the audit's M4).
        return {
          run: { ...read.view, blockers: [], review_token: await reviewTokenOf(handle, runId) },
          etag: read.etag,
        };
      },
    );
    // Counted once, after the commit, for an answer this request made: a repeat of a stored one (a refusal included) counts nothing.
    if ('refused' in answer) {
      if (fresh) countApprovalRefusal(this.#options.metrics, answer.refused.violations);
      throw refusalOf(answer);
    }
    if (fresh) countApproval(this.#options.metrics, 'APPROVED');
    return answer;
  }

  async withdraw(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<WithdrawApprovalBody>,
  ): Promise<PlannedRun> {
    const reason = screenedText(request.body.reason, '/reason');
    if (reason === undefined) {
      throw ApiException.of(ErrorCode.ReasonRequired, 'A withdrawal needs a reason');
    }
    const { answer, fresh } = await this.#command<PlannedRun>(
      authorized,
      correlationId,
      WITHDRAW,
      request,
      async (handle) => {
        const current = await lockedRunHead(handle, id, request.ifMatch);
        requireDraft(current, 'An approval of a draft run is withdrawn');
        const { id: runId, responsible_hub_id: hubId } = current.row;
        let approvalId: string;
        try {
          const ended = await transactionOf(handle).execute(
            sql`select melarc.withdraw_load_approval(${runId}::uuid, ${reason}) as id`,
          );
          approvalId = (ended.rows[0] as { id: string }).id;
        } catch (error) {
          throw refusalOfPlan(error);
        }
        const read = await rereadRun(handle, runId);
        await this.#options.audit.write(handle, {
          code: 'dispatch.run.approval_withdrawn',
          enhanced: false,
          outcome: 'SUCCEEDED',
          object: { type: 'DeliveryRun', id: runId },
          responsibleHubId: hubId,
          previousState: 'DRAFT',
          resultingState: 'DRAFT',
          relatedIds: { delivery_run_approval_id: approvalId },
          detail: { cause: 'OFFICER' },
          note: reason,
        });
        return {
          run: {
            ...read.view,
            blockers: await blockersOf(handle, runId),
            review_token: await reviewTokenOf(handle, runId),
          },
          etag: read.etag,
        };
      },
    );
    if (fresh) countApproval(this.#options.metrics, 'WITHDRAWN');
    return answer;
  }

  /**
   * One command of the staff under its idempotency key: run once, and a repeat answered with what it answered, a refusal included. **`fresh` says that this request made the answer** and that the transaction has committed
   * (a stored answer, a throw and a rollback are never fresh): it is what the caller counts on.
   */
  async #command<R extends PlannedRun | Refused>(
    authorized: AuthorizedRequest,
    correlationId: string,
    operationId: string,
    request: { readonly idempotencyKey: string; readonly fingerprint: string },
    work: (handle: TransactionHandle) => Promise<R>,
  ): Promise<{ readonly answer: R; readonly fresh: boolean }> {
    const { runner, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    const made = committedOutcome<true>();
    const answer = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<R>(idempotency, handle, scope, request.fingerprint);
      if (replay !== undefined) return replay;
      const answer = await work(handle);
      const status = 'refused' in answer ? statusOf(answer.refused.code) : 200;
      await completeCommand(idempotency, handle, scope, status, answer);
      made.made(true);
      return answer;
    });
    return { answer, fresh: made.committed() === true };
  }
}
