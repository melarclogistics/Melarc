import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { committedOutcome } from '../platform/metrics/committed-outcome.js';
import type { ReceiptResult } from '../platform/metrics/delivery-signals-vocabulary.js';
import { countAssistedReceipt, countReceipt } from './dispatch-signals.js';
import {
  beginCommand,
  completeCommand,
  invalid,
  notFound,
  refusalOfPlan,
  staffActor,
  staleRun,
  type PlannedRun,
} from './delivery-run-commands.js';
import type { RunCommand } from './delivery-run-edits.service.js';
import { receiptOf } from './delivery-run-receipt-view.js';
import {
  readDeliveryRun,
  readRiderDraftRun,
  readRunHead,
  type ReadRun,
} from './delivery-run-view.js';
import {
  refusalOfLoad,
  violationsOfLoad,
  type LoadRefusalCode,
  type LoadViolation,
  type LoadViolationRow,
} from './load-approval.js';
import { ASSISTED_CONFIRMATION_METHODS, ASSISTED_REASONS } from './delivery-run-receipt.schema.js';

const RECORD = 'recordDeliveryRunLoadReceipt';

/** What a rider acknowledges: the approval it was shown and the digest of the facts it was shown with. */
export interface AcknowledgeLoadBody {
  readonly approval_id: string;
  readonly review_token: string;
}

/** What an officer records on the rider's behalf: the same, and how the rider's own word reached the officer, and why the rider could not act. */
export interface RecordReceiptBody extends AcknowledgeLoadBody {
  readonly confirmation_method: (typeof ASSISTED_CONFIRMATION_METHODS)[number];
  readonly reason: (typeof ASSISTED_REASONS)[number];
}

/** A refused receipt as its command answers it, kept so that a repeat of the request is told it again. */
interface Refused {
  readonly refused: {
    readonly code: LoadRefusalCode;
    readonly violations: readonly LoadViolation[];
  };
}

/** What the database's receipt answers (`melarc.receive_delivery_run_load`). */
interface ReceiptVerdict {
  readonly outcome: 'RECEIVED' | 'REPLAY' | 'REFUSED';
  readonly receipt_id: string | null;
  readonly violations: readonly (Omit<LoadViolationRow, 'carry_paths'> & {
    readonly carry_paths?: readonly string[] | null;
  })[];
}

/** What an officer's command keeps under its `Idempotency-Key`: that it was done (the run is read again, as the caller reads it now), or that it was refused. */
type StoredCommand = { readonly receipt_id: string } | Refused;

export interface DeliveryRunReceiptsOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  /** Counts what the receipts came to, after they have committed (`dispatch-signals.ts`). Absent in a test of the act alone. */
  readonly metrics?: Metrics;
}

type Mode = 'RIDER' | 'STAFF';

interface ReceiveInput {
  readonly mode: Mode;
  readonly id: string;
  readonly body: AcknowledgeLoadBody;
  readonly ifMatch: string | undefined;
  readonly assisted?: Pick<RecordReceiptBody, 'confirmation_method' | 'reason'>;
}

const refusalOf = ({ refused }: Refused): ApiException => {
  const code = refused.code as ErrorCode;
  return new ApiException(code, statusOf(code), 'The load cannot be received', {
    violations: refused.violations,
  });
};

/** A run that is not the rider's and a run that does not exist are told the same (the plan's D3 for the rider's acts). */
const notAssigned = (): ApiException =>
  ApiException.of(ErrorCode.NotAssignedRider, 'This run is not assigned to you');

/**
 * The receipt of an approved load (openapi.yaml `acknowledgeDeliveryRunLoad` and `recordDeliveryRunLoadReceipt`; SLICE-002, task D2 part 1; R3 §3.2,
 * R4 §§4.1 to 4.3.1; decisions D-02-33 and D-02-43): **the commit**. The assigned rider acknowledges the exact list Ops approved, or an officer
 * records the rider's own direct word for a connectivity loss or a temporary technical problem. The database judges and writes it all in one
 * transaction (`melarc.receive_delivery_run_load`: the approval consumed, the receipt and its parcels, the run dispatched, its orders assigned, the
 * amounts expected); this authorises, **looks for the receipt of the named approval before it judges anything else**, answers and audits. Neither
 * act starts the run. A refusal that found the approval no longer true has ended it, and **is committed before it is answered**.
 *
 * **Retries.** After the caller is admitted and holds the run, a receipt that already exists for the approval named is answered whatever request key
 * came with it, with its actual recorder, and is never refused as stale: a lost response is resolved before another handover is thought of.
 */
export class DeliveryRunReceipts {
  readonly #options: DeliveryRunReceiptsOptions;

  constructor(options: DeliveryRunReceiptsOptions) {
    this.#options = options;
  }

  /** The assigned rider's acknowledgement of the load it was shown. No `Idempotency-Key`: the approval named is the key of the act. */
  async acknowledge(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: AcknowledgeLoadBody;
      readonly ifMatch: string | undefined;
      readonly fingerprint: string;
    },
  ): Promise<PlannedRun> {
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(id)) throw notAssigned();
    const made = committedOutcome<ReceiptResult>();
    const answer = await this.#options.runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const done = await this.#receive(handle, {
        mode: 'RIDER',
        id,
        body: request.body,
        ifMatch: request.ifMatch,
      });
      // A receipt that already stands, answered again, made nothing; a refusal is committed and counted once.
      if ('refused' in done) made.made('REFUSED');
      else if (done.fresh) made.made('RECEIVED');
      return done;
    });
    const result = made.committed();
    if (result !== undefined) countReceipt(this.#options.metrics, 'RIDER', result);
    if ('refused' in answer) throw refusalOf(answer);
    return answer.planned;
  }

  /** An officer's receipt on the rider's direct word, under an `Idempotency-Key`. */
  async record(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: RunCommand<RecordReceiptBody>,
  ): Promise<PlannedRun> {
    const { runner, idempotency } = this.#options;
    const actor = staffActor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw invalid('header', 'Idempotency-Key', 'format');
    }
    if (!isUuid(id)) throw notFound();
    const made = committedOutcome<ReceiptResult>();
    const stored = await runner.mutate(authorized, correlationId, async (handle) => {
      made.begin();
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: RECORD,
        key: request.idempotencyKey,
      } as const;
      const replay = await beginCommand<StoredCommand>(
        idempotency,
        handle,
        scope,
        request.fingerprint,
      );
      if (replay !== undefined) {
        // The same key again: the refusal it was told, or the run as this officer reads it now (never the old answer, which the hubs of a grant,
        // a parcel taken off or a later act have since made untrue). The officer must still hold the run.
        // A stored refusal is told only to an officer who still reads the run, as the stored success is: a grant or a hub that has changed is not told what the run held.
        if ('refused' in replay) {
          if ((await readRunHead(handle, id)) === undefined) throw notFound();
          return replay;
        }
        return { planned: await this.#current(handle, 'STAFF', id, replay.receipt_id) };
      }
      const done = await this.#receive(handle, {
        mode: 'STAFF',
        id,
        body: request.body,
        ifMatch: request.ifMatch,
        assisted: {
          confirmation_method: request.body.confirmation_method,
          reason: request.body.reason,
        },
      });
      if ('refused' in done) {
        await completeCommand(idempotency, handle, scope, statusOf(done.refused.code), done);
        made.made('REFUSED');
        return done;
      }
      await completeCommand(idempotency, handle, scope, 200, {
        receipt_id: done.receiptId,
      } satisfies StoredCommand);
      // The approval's own receipt, made by the rider first and answered here under another key, is not a receipt this request made.
      if (done.fresh) made.made('RECEIVED');
      return done;
    });
    const result = made.committed();
    if (result !== undefined) {
      countReceipt(this.#options.metrics, 'OPS_ASSISTED', result);
      if (result === 'RECEIVED') {
        countAssistedReceipt(
          this.#options.metrics,
          request.body.reason,
          request.body.confirmation_method,
        );
      }
    }
    if ('refused' in stored) throw refusalOf(stored);
    return stored.planned;
  }

  /**
   * One receipt, by its rider or on its behalf. Authorises through the database's lock (the run must be the caller's), looks for the receipt of the
   * approval named, then compares the caller's `ETag` and asks the database to judge and write.
   */
  async #receive(
    handle: TransactionHandle,
    input: ReceiveInput,
  ): Promise<
    Refused | { readonly planned: PlannedRun; readonly receiptId: string; readonly fresh: boolean }
  > {
    const tx = transactionOf(handle);
    const approvalId = input.body.approval_id.toLowerCase();
    const absent = (): ApiException => (input.mode === 'RIDER' ? notAssigned() : notFound());
    const locked = await tx.execute(
      sql`select held, receipt_id from melarc.lock_run_for_receipt(${input.id}::uuid, ${approvalId}::uuid)`,
    );
    const { held, receipt_id: standing } = locked.rows[0] as {
      held: boolean;
      receipt_id: string | null;
    };
    if (!held) throw absent();
    // A receipt of the approval already stands: answered first, whatever the key and whatever the run's `ETag` has become, with the recorder it has.
    if (standing !== null) {
      return {
        planned: await this.#current(handle, input.mode, input.id, standing),
        receiptId: standing,
        fresh: false,
      };
    }
    const current = await this.#head(handle, input.mode, input.id);
    if (current === undefined) throw absent();
    if (input.ifMatch !== current.etag) throw staleRun();
    const receiptId = randomUUIDv7(this.#options.clock);
    let verdict: ReceiptVerdict | undefined;
    try {
      const written = await tx.execute(sql`
        select outcome, receipt_id, violations from melarc.receive_delivery_run_load(
          ${input.id}::uuid, ${approvalId}::uuid, ${input.body.review_token}, ${receiptId}::uuid,
          ${input.assisted?.confirmation_method ?? null}, ${input.assisted?.reason ?? null})`);
      verdict = written.rows[0] as unknown as ReceiptVerdict | undefined;
    } catch (error) {
      throw refusalOfPlan(error, [], '/approval_id');
    }
    if (verdict === undefined) throw new Error('The receipt gave no verdict');
    const { row } = current;
    if (verdict.outcome === 'REFUSED') {
      const rows = verdict.violations.map((violation) => ({
        ...violation,
        carry_paths: violation.carry_paths ?? [],
      }));
      const refused = { code: refusalOfLoad(rows), violations: violationsOfLoad(rows) };
      // A refused act leaves its mark where the actor may write one: an officer's, in the officer's name. The rider's refusal leaves the withdrawal
      // it caused, which the database wrote beside it, and nothing else.
      if (input.mode === 'STAFF') {
        await this.#options.audit.write(handle, {
          code: 'dispatch.run.rollback',
          enhanced: true,
          outcome: 'REJECTED',
          object: { type: 'DeliveryRun', id: row.id },
          responsibleHubId: row.responsible_hub_id,
          previousState: 'DRAFT',
          resultingState: 'DRAFT',
          relatedIds: { delivery_run_approval_id: approvalId },
          detail: {
            act: 'RECEIPT',
            violation_count: refused.violations.length,
            violation_codes: [...new Set(refused.violations.map((each) => each.code))].join(' '),
          },
        });
      }
      return { refused };
    }
    if (verdict.outcome === 'REPLAY' || verdict.receipt_id === null) {
      // The database found the receipt after the lock looked and did not: answered as a standing one (it cannot happen under the one lock).
      return {
        planned: await this.#current(handle, input.mode, input.id, verdict.receipt_id ?? receiptId),
        receiptId: verdict.receipt_id ?? receiptId,
        fresh: false,
      };
    }
    await this.#options.audit.write(handle, {
      code: 'dispatch.run.dispatched',
      enhanced: true,
      outcome: 'SUCCEEDED',
      object: { type: 'DeliveryRun', id: row.id },
      responsibleHubId: row.responsible_hub_id,
      previousState: 'DRAFT',
      resultingState: 'DISPATCHED',
      beforeAfter: { state: { before: 'DRAFT', after: 'DISPATCHED' } },
      relatedIds: {
        delivery_run_receipt_id: verdict.receipt_id,
        delivery_run_approval_id: approvalId,
        ...(row.assigned_rider_id === null ? {} : { rider_id: row.assigned_rider_id }),
      },
      detail: {
        method: input.mode === 'RIDER' ? 'RIDER' : 'OPS_ASSISTED',
        ...(input.assisted === undefined
          ? {}
          : {
              confirmation_method: input.assisted.confirmation_method,
              assisted_reason: input.assisted.reason,
            }),
      },
    });
    return {
      planned: await this.#current(handle, input.mode, input.id, verdict.receipt_id),
      receiptId: verdict.receipt_id,
      fresh: true,
    };
  }

  /**
   * The run as the caller reads it now, with the answer of a staff act carrying what a dispatched run has no blockers of, and **the receipt the request was about** (`requested_receipt`): it is the
   * run that is current, and the receipt asked for is named in it whether it is the latest, an earlier one or one beyond the twenty the run's history carries.
   */
  async #current(
    handle: TransactionHandle,
    mode: Mode,
    id: string,
    receiptId?: string,
  ): Promise<PlannedRun> {
    const read = await this.#read(handle, mode, id);
    if (read === undefined) throw mode === 'RIDER' ? notAssigned() : notFound();
    const requested =
      receiptId === undefined
        ? undefined
        : await receiptOf(handle, read.row.id, receiptId, mode === 'STAFF');
    const view = mode === 'STAFF' ? { ...read.view, blockers: [], review_token: null } : read.view;
    return {
      run: requested === undefined ? view : { ...view, requested_receipt: requested },
      etag: read.etag,
    };
  }

  /** The run as its caller reads it: staff in full, a rider once dispatched through its own policy and a draft through the plan's reader. */
  async #read(handle: TransactionHandle, mode: Mode, id: string): Promise<ReadRun | undefined> {
    if (mode === 'STAFF') return readDeliveryRun(handle, id, true);
    return (await readDeliveryRun(handle, id, false)) ?? (await readRiderDraftRun(handle, id));
  }

  /** What the caller's `If-Match` is compared with, and the run's hub: for staff the run's head, for a rider the run as it reads it. */
  async #head(
    handle: TransactionHandle,
    mode: Mode,
    id: string,
  ): Promise<Pick<ReadRun, 'row' | 'etag'> | undefined> {
    return mode === 'STAFF' ? readRunHead(handle, id) : this.#read(handle, mode, id);
  }
}
