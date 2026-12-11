import { sql } from 'drizzle-orm';

import { requiredNote } from '../platform/audit/required-note.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { guardReasonIn, guardRuleIn } from '../platform/database/database-failures.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import {
  STOP_COLUMNS,
  stopViewOf,
  type PickupStopRow,
  type PickupStopView,
} from './pickup-manifest-view.js';
import { pickupStopEtagOf } from './pickup-stop-etag.js';

export interface PickupStopReleaseOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
}

/** The body of `returnPickupStopToPool`: the note, in words (D-CL5). */
export interface ReleaseBody {
  readonly note: string;
}

export interface ReleasedStop {
  readonly stop: PickupStopView;
  readonly etag: string;
}

/** A stop as the release locks and returns it: the columns of a read, the version its token is made of, and the hub its event is about. */
interface LockedStop extends PickupStopRow {
  readonly version: number;
  readonly responsible_hub_id: string;
}

/** What the release reads of the request of the stop. */
interface RequestFacts {
  readonly id: string;
  readonly state: string;
  readonly rider_assigned: boolean;
}

/** What is kept of a release so that a retry with the same key is answered with it, byte for byte. */
interface StoredRelease {
  readonly etag: string;
  readonly stop: PickupStopView;
}

const OPERATION = 'returnPickupStopToPool';

/** What the database refused (the guards of the stop and of the request, held for every writer), as the answer the contract names; anything else is rethrown. */
function releaseRefusalOf(error: unknown): ApiException | undefined {
  if (guardReasonIn(error) !== 'STATE_CONFLICT') return undefined;
  const rule = guardRuleIn(error);
  return ApiException.of(
    ErrorCode.StateConflict,
    'The request cannot be returned to the pool',
    rule === undefined ? undefined : { rule },
  );
}

/**
 * `returnPickupStopToPool` (SLICE-001, Stage 5, item 5; `pickup.stop.skip`; D-CL5, OB-S1-22; the Product Owner's decision of 5 December 2026; state-machines.md section 5): **Ops returns the request of
 * a stop that was skipped because the run was cut short to the pool.** The skip itself never releases the claim a stop holds on its request (the ruling of 1 November 2026), so until Ops
 * says so the request cannot go on another run. This is that explicit release: **once, never undone, with a note and an audit event**, under the key of the skip (no new key). It is allowed
 * at any time after the skip, the run's closing included, and never for any other reason of a skip (a request whose stop was skipped for another reason is rescheduled by its replacement or cancelled, as
 * before), nor for a stop whose claim is released already (the cancellation of its run released it), nor for a request that is no longer `CONFIRMED`.
 *
 * - **What it judges, in order.** The guard has answered the key, the surface, the CSRF token and the existence of the stop (a stop of another hub is `HUB_SCOPE_VIOLATION`, one that matches nothing
 *   `NOT_FOUND`). Then, here: the principal and the key's format; the note, which is required in words and which the ledger must be able to keep (`REASON_REQUIRED`, `VALIDATION_FAILED`); then, in the
 *   transaction, the retry (`Idempotency-Key`); the stop's `ETag` (`STATE_CONFLICT`, rule `stale`); that the stop is skipped (`not_skipped`), that the reason of the skip is `RUN_CUT_SHORT`
 *   (`not_run_cut_short`), that its claim is not released already (`already_released`) and that its request is confirmed (`request_not_confirmed`).
 * - **What it writes**, in one transaction: the moment of the release on the stop (the database's), and the mark of a rider lowered on the request, which goes with the claim that gave it, as when a
 *   manifest is cancelled. The request keeps its state, its promise and its attempt number: it is on the pool of confirmed requests no run holds, and goes on the next run as a carry-over (the
 *   reason `PICKUP_CARRYOVER` is asked there). One event, `pickup.stop.released`; **nobody is told** (the vendor was told of the skip).
 * - **Locks.** The request is locked first and the stop after it, the order the cancellation of a request takes, so that the two never wait for each other both ways.
 */
export class PickupStopRelease {
  readonly #options: PickupStopReleaseOptions;

  constructor(options: PickupStopReleaseOptions) {
    this.#options = options;
  }

  async release(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: {
      readonly body: ReleaseBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<ReleasedStop> {
    const { runner, audit, idempotency } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    // A blank note explains nothing and is REASON_REQUIRED, not a malformed body; then the ledger's own screening of what a person wrote.
    const note = requiredNote(request.body.note, '/note').trim();
    const officerId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: officerId,
        operationId: OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        const stored = JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as StoredRelease;
        return { stop: stored.stop, etag: stored.etag };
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

      // The request first and the stop after it: the order the cancellation of a request takes. The guard has found the stop in a hub of the grant, so one that does not come back is gone.
      const named = await tx.execute(
        sql`select pickup_request_id from pickup_stop where id = ${id}::uuid`,
      );
      const requestId = (named.rows[0] as { pickup_request_id: string } | undefined)
        ?.pickup_request_id;
      if (requestId === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // The key may update a confirmed request alone, so a request in any other state is not locked here, and is told below.
      const lockedRequest = await tx.execute(sql`
        select id, state, rider_assigned from pickup_request where id = ${requestId}::uuid for update`);
      let owner = lockedRequest.rows[0] as unknown as RequestFacts | undefined;
      if (owner === undefined) {
        const read = await tx.execute(sql`
          select id, state, rider_assigned from pickup_request where id = ${requestId}::uuid`);
        owner = read.rows[0] as unknown as RequestFacts | undefined;
        if (owner === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      }

      const found = await tx.execute(sql`
        select ${STOP_COLUMNS}, version, responsible_hub_id from pickup_stop where id = ${id}::uuid for update`);
      const stop = found.rows[0] as unknown as LockedStop | undefined;
      if (stop === undefined) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      const current = pickupStopEtagOf(stopViewOf(stop), stop.version);
      if (request.ifMatch !== current) {
        throw ApiException.of(ErrorCode.StateConflict, 'The stop has changed since it was read', {
          rule: 'stale',
        });
      }
      if (stop.state !== 'SKIPPED') {
        throw ApiException.of(ErrorCode.StateConflict, 'The stop was not skipped', {
          rule: 'not_skipped',
        });
      }
      if (stop.skip_snapshot?.reason_code !== 'RUN_CUT_SHORT') {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'Only a stop skipped because the run was cut short returns its request to the pool',
          { rule: 'not_run_cut_short' },
        );
      }
      if (stop.claim_released === true) {
        throw ApiException.of(ErrorCode.StateConflict, 'The request was returned already', {
          rule: 'already_released',
        });
      }
      if (owner.state !== 'CONFIRMED') {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'Only a confirmed request is returned to the pool',
          { rule: 'request_not_confirmed' },
        );
      }

      let row: LockedStop | undefined;
      let ended: boolean;
      try {
        const released = await tx.execute(sql`
          update pickup_stop set released_at = clock_timestamp()
           where id = ${stop.id}::uuid and released_at is null
          returning ${STOP_COLUMNS}, version, responsible_hub_id`);
        row = released.rows[0] as unknown as LockedStop | undefined;
        // The mark of a rider goes with the claim that gave it (as when a manifest is cancelled); a request with no mark has nothing to lower.
        const lowered = await tx.execute(sql`
          update pickup_request set rider_assigned = false
           where id = ${requestId}::uuid and state = 'CONFIRMED' and rider_assigned
          returning id`);
        ended = lowered.rows.length > 0;
      } catch (error) {
        throw releaseRefusalOf(error) ?? error;
      }
      // Under the locks and having read the stop in that state, the update cannot miss it.
      if (row === undefined) throw new Error('A locked stop was not released');

      await audit.write(handle, {
        code: 'pickup.stop.released',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'PickupStop', id: row.id },
        responsibleHubId: row.responsible_hub_id,
        previousState: 'SKIPPED',
        resultingState: 'SKIPPED',
        note,
        relatedIds: {
          pickup_request_id: row.pickup_request_id,
          pickup_manifest_id: row.pickup_manifest_id,
        },
        detail: { cause: 'RETURN_TO_POOL', rider_commitment_ended: ended },
      });

      const view = stopViewOf(row);
      const etag = pickupStopEtagOf(view, row.version);
      const answer: StoredRelease = { etag, stop: view };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return { stop: view, etag };
    });
  }
}
