import { sql } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { guardReasonIn, serverErrorIn } from '../platform/database/database-failures.js';
import { timestampOf } from '../platform/database/timestamps.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import type { RunCustody } from '../platform/domain-ports/run-custody.port.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import type { ReasonValidator } from '../platform/settings/reason-validator.js';
import {
  COLLECTION_RECORD_COLUMNS,
  collectionRecordViewOf,
  type CollectionRecordRow,
  type CollectionRecordView,
} from './collection-record-view.js';
import {
  attachParcelPhotos,
  checkedParcelPhotoIds,
  checkedStagedBatch,
  refuseStagedNames,
  releaseStagedParcelPhotos,
  requireStagedParcelPhotos,
  requireStoredParcelPhotos,
  stageParcelPhotos,
  stagedParcelPhotoCount,
  stopIsExcused,
} from './collection-parcel-photos.js';
import { momentOf } from '../platform/time/device-moment.js';
import { requireCustodyHolder } from './custody-only.js';
import { attachEvidence, requireStoredEvidence } from './pickup-failure-evidence.js';
import { stopViewOf, STOP_COLUMNS, type PickupStopRow } from './pickup-manifest-view.js';
import { reasonRefusedByGuard, validatedReason } from './pickup-reason-validation.js';
import { pickupStopEtagOf } from './pickup-stop-etag.js';
import { overCountReasonRequest, pickupReasonRequest } from './pickup-vocabulary.js';

const OPERATION = 'recordCollection';
const STAGE_OPERATION = 'stageParcelPhotos';
const RELEASE_OPERATION = 'releaseParcelPhotos';
const EXCEPTION_OPERATION = 'authoriseParcelPhotoException';
/** The most parcels a count can say: what the column of the record holds (a whole number of four bytes). A count above the booking is recorded (D-D5), so the database's range is the only bound. */
const MAX_COLLECTED_COUNT = 2_147_483_647;

export interface CollectionOptions {
  readonly runner: Pick<OperationRunner, 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  /** The identifiers of the records are time-ordered, from the clock it is given, no more. */
  readonly clock: Pick<Clock, 'now'>;
  readonly reasons: Pick<ReasonValidator, 'validate'>;
  /** Who holds the run's parcels now: a rider who has handed them away counts at no stop and stages no photo for one (D-CL3, `custody-only.ts`). */
  readonly custody: Pick<RunCustody, 'holderOf'>;
}

export interface CollectionBody {
  readonly collected_count: number;
  readonly variance_reason_code?: string;
  readonly variance_note?: string;
  /** The photo a short count's reason asks for (a failure-kind photo of the stop, `COLLECTION_PROOF`), attached to the stop as a failure's is. */
  readonly evidence_ids?: readonly string[];
  /**
   * The photo of each parcel counted (`PARCEL_PHOTO`, D-A10) **that was not staged beforehand** (`stageParcelPhotos`, D-E1): with the staged ones, exactly `collected_count` of them,
   * or none at all for a stop Ops let through without photos. A collection that staged all of its photos names none.
   */
  readonly parcel_photo_ids?: readonly string[];
  readonly captured_at?: string;
}

export interface RecordedCollection {
  readonly record: CollectionRecordView;
}

interface StoredCollection {
  readonly record: CollectionRecordView;
}

/** The body of `stageParcelPhotos` (D-E1): the photos of a count that is not yet made, one to 500 of them. */
export interface StageParcelPhotosBody {
  readonly parcel_photo_ids: readonly string[];
}

/** The body of `releaseParcelPhotos` (D-CL22): the photos the rider staged by mistake and takes back before the count is made, one to 500 of them. */
export interface ReleaseParcelPhotosBody {
  readonly parcel_photo_ids: readonly string[];
}

/**
 * The contract's `ParcelPhotosStaged`, the answer of `stageParcelPhotos` and of `releaseParcelPhotos`: the stop, and **how many** of its photos are staged now and not released (never a list:
 * the set is as large as the count; none when every staged photo was released).
 */
export interface StagedParcelPhotos {
  readonly pickup_stop_id: string;
  readonly staged_count: number;
}

export interface ParcelPhotoExceptionBody {
  readonly note: string;
}

/** The contract's `ParcelPhotoException`: Ops let a stop's count through without parcel photos. */
export interface ParcelPhotoExceptionView {
  readonly id: string;
  readonly pickup_stop_id: string;
  readonly authorised_by: string;
  readonly authorised_at: string;
  readonly note: string;
}

export interface AuthorisedParcelPhotoException {
  readonly exception: ParcelPhotoExceptionView;
}

/** What `melarc.authorise_parcel_photo_exception` answers. */
interface ExceptionRow {
  readonly out_id: string;
  readonly out_pickup_stop_id: string;
  readonly out_responsible_hub_id: string;
  readonly out_authorised_by: string;
  readonly out_authorised_at: string | Date;
  readonly out_note: string;
}

/**
 * The answer a refusal of the exception's operation is, by the reason it states (`DETAIL reason=`, SQLSTATE 23514), by the SQLSTATE of a privilege or a stop in another hub that it
 * did not find (42501) or by the second exception of a stop (23505, the unique key of the table): `undefined` for anything else, which is a defect and goes up as one.
 */
function photoExceptionRefusalOf(error: unknown): ApiException | undefined {
  const state = serverErrorIn(error)?.code;
  if (state === '42501') return ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
  if (state === '23505') {
    return ApiException.of(
      ErrorCode.StateConflict,
      'This stop has already been let through without parcel photos',
      { rule: 'exception_exists' },
    );
  }
  if (state !== '23514') return undefined;
  switch (guardReasonIn(error)) {
    case 'REASON_REQUIRED':
      return ApiException.of(ErrorCode.ReasonRequired, 'A note is required', { rule: 'note' });
    case 'STOP_NOT_ARRIVED':
      return ApiException.of(
        ErrorCode.StateConflict,
        'The stop has not been arrived at, or has been closed',
        { rule: 'stop_not_arrived' },
      );
    case 'COLLECTION_RECORDED':
      return ApiException.of(
        ErrorCode.StateConflict,
        'A collection is already recorded for this stop',
        { rule: 'collection_recorded' },
      );
    default:
      return undefined;
  }
}

/** An officer's note: required (a blank one is `REASON_REQUIRED`), and no more than the ledger could keep. */
function officerNote(text: unknown): string {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '') {
    throw ApiException.of(ErrorCode.ReasonRequired, 'A note is required', { rule: 'note' });
  }
  const rule = noteRefusal(trimmed);
  if (rule !== undefined) throw invalid('note', rule);
  return trimmed;
}

/** The stop as the act reads it under its lock: the columns of its representation, its version, its hub, and the dispatch-time summary's count. */
interface LockedStop extends PickupStopRow {
  readonly version: number;
  readonly responsible_hub_id: string;
}

const invalid = (name: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer: `/${name}`, rule }],
  });

/** A stop that is not the rider's, and an id that matches nothing, are one answer: a rider who acts on work that is not its own is told so. */
const notTheRidersWork = (): ApiException =>
  ApiException.of(ErrorCode.NotAssignedRider, 'This is not work assigned to you');

/**
 * `recordCollection` (S1.26; `pickup.collection.confirm`; `AC-SLICE-001-20`, `-21`, `-28` and `-29`; pickup-collection.md; state-machines.md section 5;
 * domain-model.md section 6.5): the rider says what it **counted** at the door. Written for the Product Owner's decision of 29 October 2026, "count,
 * then confirm" (D-04 option 1): the count makes the record, **the stop stays `ARRIVED`**, and the handshake (the next task) is what closes it.
 *
 * - **Judged in this order**, so that a caller learns of its own work first: the principal and the key's format; a count of zero, which is a failed
 *   pickup (`ZERO_COLLECTION_IS_FAILURE`: nothing is made, no sender is promoted, no handover is touched); then, in the transaction, the retry
 *   (`Idempotency-Key`); the stop under its lock (not the rider's: `NOT_ASSIGNED_RIDER`, one answer); the run (`MANIFEST_NOT_STARTED`,
 *   `STATE_CONFLICT`); the stop's `ETag`; that the stop was arrived at and has no record; the count against what the stop declared and the reason of a count that is not equal to it; and last
 *   the photos (D-A10, Run A2): **the photo of every parcel** (`parcel_photo_ids` and the photos staged beforehand: exactly `collected_count` stored photos of this rider and this stop, each
 *   attached once, or none for a stop Ops let through without them, `authoriseParcelPhotoException`; `VALIDATION_FAILED` for the wrong number or a photo named twice, `EVIDENCE_NOT_STORED`, one answer, for
 *   a photo that cannot be counted) and the photo a short count's reason asks for (`evidence_ids`, attached to the stop as a failure's photo is). The database holds the number of
 *   parcel photos for every writer, at the end of the transaction (migration 0088).
 * - **A collection of any size (D-E1, Run E).** The photos of a count that is not yet made may be put aside in batches of at most 500 (`stageParcelPhotos`), so that no request has to name
 *   them all: this act then attaches **the staged photos and the ones it names, together**, in its own transaction, and the number is the two together. It never reads the staged photos
 *   into memory and never answers with them (it states how many, `parcel_photo_count`). The stop's lock, taken first here and by every batch, orders the two: a batch that commits first is
 *   counted, one that meets the count is refused.
 * - **The actual count, never the declared one.** The declared count is what the stop's dispatch-time summary said (the rider was shown it, and it is
 *   the one request fact the rider's context reads as itself). Fewer is a `SHORT` count and needs a reason of the `PICKUP_SHORT_COUNT` catalogue
 *   with the note and the photo its metadata asks for (`REASON_REQUIRED`); equal is `MATCH`, which has no reason; **more than was declared is an `OVER` count**
 *   (D-D5, the Product Owner, 15 and 16 November 2026: the rider may count more parcels than were booked; before, it was refused, OB-S1-50) and needs a reason of the
 *   `PICKUP_OVER_COUNT` catalogue with the note its metadata asks for (`REASON_REQUIRED`; a reason of the other catalogue is `REASON_NOT_ACTIVE`, whichever way the count goes:
 *   the comparison is the server's). The only number refused is one the column cannot hold (`VALIDATION_FAILED`, rule `range`). `variance` is recorded on every collection.
 * - **A count that is not equal raises the office flag in the same transaction**: `office_notified_at` is the database's own instant, taken with `recorded_at` once the
 *   stop's lock is held (the record's guard, migrations 0069 and 0099, OB-S1-60: this act gives the database neither), and the count's event says that it was
 *   raised (`office_notified`). The reason of the record is held to the catalogue by the same guard, at the insert: a catalogue that changed after this
 *   act read it is `REASON_NOT_ACTIVE` (or `REASON_REQUIRED`), the act is undone and the same key is a retry. **The office is told in the system as well**
 *   (OB-S1-51, D-D5): the database writes one outbox envelope from the record just made (a short count's `pickup.collection.shortfall_flagged` by
 *   `melarc.shortfall_envelope`, an over count's `pickup.collection.over_count_flagged` by `melarc.over_count_envelope`, which also says how many parcels over the booking:
 *   the act gives the database the stop and nothing it says), in the same transaction, and the notification lane makes the Ops feed entry (`COLLECTION_SHORT_OPS_FEED`,
 *   `COLLECTION_OVER_OPS_FEED`), which the staff of the hub read under `notification.read`. A count that matches queues nothing. The entries carry no note.
 * - **The stop of an over count closes `COLLECTED`** when the handshake ends (the vendor confirms the counted number with the code as for any count): no hold, no inspection.
 * - **One event, the count's own** (`pickup.collection.recorded`, OB-S1-54), the same for a clean count, a short one and an over one: its object is the record, it
 *   names the stop, its run and request, the rider and the hub, carries the counts, the variance, the flag and the direction, and says the stop is
 *   still `ARRIVED`. It carries no note. `pickup.stop.collected` and `pickup.stop.partially_collected` are the handshake's, written when it closes
 *   the stop (S1.27), and the ledger admits neither to the counting key.
 * - **An individual sender is promoted** (`PROVISIONAL` to `REUSABLE`, `pickup.sender.promoted`) by the count, without waiting for the handshake. The
 *   direction of the handshake is fixed by the kind of sender and is kept on the record (and the record's guard holds that it is the direction the
 *   sender fixes, for every writer under this key); nothing of the handshake is run here. **This act reads no request and no sender, updates no sender
 *   and writes no event of the promotion**: the database answers the direction (`melarc.collection_handshake_type`) and makes the promotion
 *   (`melarc.promote_collected_sender`, which refuses a stop this rider has not counted and writes the promotion's event in the same change), the two
 *   narrow operations of migration 0068 (OB-S1-53). The ledger admits that event to the operation alone, so no marker or claim of this act could write it.
 * - **The locks**: the stop alone, as the arrival does, and nothing else is locked. A collection that commits first is kept: the cancellation of the
 *   request and Ops's skip lock the stop, look for a record and are refused (`STATE_CONFLICT`), and the database holds it for every writer
 *   (`pickup_stop_collection_kept`; the record's own guard takes the stop's lock before it judges the stop, so a direct insert and a skip meet in
 *   either order). A cancellation that commits first has skipped the stop, which is then not `ARRIVED`.
 * - **Idempotent**: a replay returns the original answer and makes no second record (the unique key of the stop is the backstop); another body under the
 *   same key is `IDEMPOTENCY_KEY_CONFLICT` (the fingerprint).
 * - **It does not seed anything**: the count is kept on the record and read by nothing that counts; the hub's declared count at intake is the
 *   hand-over's, captured separately (`MSC-DEC-194` part 3).
 */
export class Collections {
  readonly #options: CollectionOptions;

  constructor(options: CollectionOptions) {
    this.#options = options;
  }

  async record(
    authorized: AuthorizedRequest,
    correlationId: string,
    stopId: string,
    request: {
      readonly body: CollectionBody;
      readonly ifMatch: string | undefined;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<RecordedCollection> {
    const { runner, audit, idempotency, clock, reasons } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    const { body } = request;
    if (!Number.isSafeInteger(body.collected_count) || body.collected_count < 0) {
      throw invalid('collected_count', 'integer');
    }
    // A count of zero is a failed pickup, whatever else is true: nothing is made.
    if (body.collected_count === 0) {
      throw ApiException.of(
        ErrorCode.ZeroCollectionIsFailure,
        'A count of zero is a failed pickup: report the failure',
      );
    }
    // A count above the booking is an OVER count (D-D5), so nothing above the declared count refuses it any more; what the column cannot hold is a malformed body, and is told so
    // before anything is read (the database would answer a server error, and a record it could never keep).
    if (body.collected_count > MAX_COLLECTED_COUNT) throw invalid('collected_count', 'range');
    // What the ledger could not keep, and a moment the database could not hold, are malformed bodies, before anything is read.
    if (body.variance_note !== undefined && body.variance_note.trim() !== '') {
      const rule = noteRefusal(body.variance_note);
      if (rule !== undefined) throw invalid('variance_note', rule);
    }
    let capturedAt: string | undefined;
    if (body.captured_at !== undefined) {
      capturedAt = momentOf(body.captured_at);
      if (capturedAt === undefined) throw invalid('captured_at', 'format');
    }
    const riderId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'RIDER',
        principalId: riderId,
        operationId: OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        const stored = JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as StoredCollection;
        return { record: stored.record };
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

      // The stop, under its lock and nothing else. A rider is shown the stops of its own dispatched runs and no other, so one that comes back is its own.
      const found = await tx.execute(sql`
        select ${STOP_COLUMNS}, version, responsible_hub_id from pickup_stop where id = ${stopId}::uuid for update`);
      const stop = found.rows[0] as unknown as LockedStop | undefined;
      if (stop === undefined) throw notTheRidersWork();

      const runs = await tx.execute(
        sql`select state from pickup_manifest where id = ${stop.pickup_manifest_id}::uuid`,
      );
      const run = runs.rows[0] as unknown as { state: string } | undefined;
      if (run === undefined) throw notTheRidersWork();
      if (run.state === 'DISPATCHED') {
        throw ApiException.of(ErrorCode.ManifestNotStarted, 'The run has not been started');
      }
      if (run.state !== 'IN_PROGRESS') {
        throw ApiException.of(ErrorCode.StateConflict, 'The run is over', {
          rule: 'run_not_in_progress',
        });
      }
      // Custody only (D-CL3): a rider who has handed the run's parcels away, or whose run the hub holds, counts at no stop of it.
      await requireCustodyHolder(this.#options.custody, handle, stop.pickup_manifest_id, riderId);
      if (request.ifMatch !== pickupStopEtagOf(stopViewOf(stop), stop.version)) {
        throw ApiException.of(ErrorCode.StateConflict, 'The stop has changed since it was read');
      }
      if (stop.state === 'PENDING') {
        throw ApiException.of(ErrorCode.StateConflict, 'The rider has not arrived at this stop', {
          rule: 'stop_not_arrived',
        });
      }
      if (stop.state !== 'ARRIVED') {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'The stop has been worked or skipped and is not counted',
          { rule: 'stop_resolved' },
        );
      }
      const earlier = await tx.execute(
        sql`select id from collection_record where pickup_stop_id = ${stop.id}::uuid`,
      );
      if (earlier.rows.length > 0) {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'A collection is already recorded for this stop',
          {
            rule: 'collection_recorded',
          },
        );
      }

      const declared = Number(stop.pickup_summary?.declared_package_count);
      if (!Number.isSafeInteger(declared) || declared < 1) {
        throw new Error('A dispatched stop carries no declared count');
      }
      // The comparison is the server's: equal is MATCH, fewer is SHORT and more is OVER (D-D5). The client never says which.
      const variance: 'MATCH' | 'SHORT' | 'OVER' =
        body.collected_count === declared
          ? 'MATCH'
          : body.collected_count < declared
            ? 'SHORT'
            : 'OVER';
      if (
        variance === 'MATCH' &&
        (body.variance_reason_code !== undefined || body.variance_note !== undefined)
      ) {
        // A count that matches has no variance, so it has no reason: one sent with it would be kept nowhere, and a record must say what was sent.
        throw invalid(
          body.variance_reason_code !== undefined ? 'variance_reason_code' : 'variance_note',
          'count_matches',
        );
      }
      // The reason of a count that is not equal is read from the catalogue of its variance: a short count's from PICKUP_SHORT_COUNT, an over count's from PICKUP_OVER_COUNT.
      const reason =
        variance === 'MATCH'
          ? undefined
          : await validatedReason(
              reasons,
              handle,
              variance === 'SHORT'
                ? pickupReasonRequest(OPERATION, body.variance_reason_code, body.variance_note)
                : overCountReasonRequest(body.variance_reason_code, body.variance_note),
            );
      // The photo a reason demands (`reason_code.requires_photo`) is a stored record of this stop named in `evidence_ids`, attached to the stop below as a failure's is.
      const reasonPhotos = body.evidence_ids ?? [];
      if (reason?.requiresPhoto === true && reasonPhotos.length === 0) {
        throw ApiException.of(ErrorCode.ReasonRequired, 'This reason needs a photo', {
          rule: 'photo',
        });
      }

      // The kind of sender fixes the direction of the handshake. The rider's context reads no request: the database answers the one word for a stop
      // this rider has arrived at (`melarc.collection_handshake_type`, migration 0068), and the request's rows are not read by this act.
      const directions = await tx.execute(
        sql`select melarc.collection_handshake_type(${stop.id}::uuid) as handshake_type`,
      );
      const handshakeType = (directions.rows[0] as { handshake_type: string } | undefined)
        ?.handshake_type;
      if (
        handshakeType !== 'VENDOR_ENTERED_RIDER_DISPLAYED' &&
        handshakeType !== 'SENDER_SMS_RIDER_ENTERED'
      ) {
        throw new Error('The database gave no direction for the handshake of a locked stop');
      }

      // The photos (D-A10), judged after every other refusal so that a count refused for another reason is told so, and before anything is written: one photo of each parcel counted,
      // or none for a stop Ops let through without them, each a stored photo of this rider and this stop, attached once. The database holds the number for every writer.
      // The number is the staged photos' and the named ones' together (D-E1): a stop that is let through takes none, so what was staged for it is left as it is, attached to nothing. The
      // stop's lock is held, so no photo is staged between this reading and the attachment below (the guard of the staged table takes the lock first, and finds the count made).
      const excused = await stopIsExcused(tx, stop.id);
      const staged = excused ? 0 : await stagedParcelPhotoCount(tx, stop.id);
      // A photo that is staged and also named is `duplicate` whatever the numbers are (the likeliest mistake of a retry), so it is judged before the number is.
      if (!excused) {
        await refuseStagedNames(
          tx,
          (body.parcel_photo_ids ?? []).map((id) => id.toLowerCase()),
        );
      }
      const parcelPhotos = checkedParcelPhotoIds(
        body.parcel_photo_ids,
        body.collected_count,
        excused,
        staged,
      );
      await requireStoredParcelPhotos(tx, stop.id, riderId, parcelPhotos);
      await requireStoredEvidence(tx, stop.id, riderId, reasonPhotos);

      const note =
        body.variance_note === undefined || body.variance_note.trim() === ''
          ? undefined
          : body.variance_note;
      const snapshot =
        reason === undefined
          ? null
          : {
              reason_code: reason.code,
              label: reason.label,
              attribution: reason.attribution,
              ...(note === undefined ? {} : { note }),
            };
      const id = randomUUIDv7(clock);
      // The act gives the record **no instant**: the recording and the office flag are the database's own, taken once the stop's lock is held (the guard
      // of migration 0069, OB-S1-60), and the device's own moment is `captured_at`. The guard also holds the snapshot to the catalogue as it stands at
      // the insert, so a catalogue that changed after this act read the reason (its label, its attribution, its being active) is refused there, as the
      // reason it is, and not as a server error: the act is undone with the refusal and the same key and body are a retry that reads the catalogue again.
      const written = await (async () => {
        try {
          return await tx.execute(sql`
            insert into collection_record (id, pickup_stop_id, responsible_hub_id, declared_count, collected_count, variance, variance_reason_snapshot,
                                           handshake_type, recorded_by, captured_at)
            values (${id}::uuid, ${stop.id}::uuid, ${stop.responsible_hub_id}::uuid, ${declared}, ${body.collected_count},
                    ${variance}, ${snapshot === null ? null : JSON.stringify(snapshot)}::jsonb,
                    ${handshakeType}, ${riderId}::uuid, ${capturedAt ?? null}::timestamptz)
            returning ${COLLECTION_RECORD_COLUMNS}`);
        } catch (error) {
          throw reasonRefusedByGuard(error) ?? error;
        }
      })();
      const row = written.rows[0] as unknown as CollectionRecordRow | undefined;
      if (row === undefined) throw new Error('A collection record was not made');
      // The photos are attached to the count in the same transaction, the staged ones first and then the ones it names; the database refuses at its end a count whose photos are not its number.
      await attachParcelPhotos(tx, row.id, parcelPhotos, staged > 0 ? stop.id : undefined);
      await attachEvidence(tx, stop.id, reasonPhotos);

      // The count's own event (OB-S1-54), the same for a clean count and a short one: it says that a count was recorded and that the stop is still
      // `ARRIVED`. It is built from **the stored record**, not from what this act read before the insert, and the ledger admits it only when every member
      // agrees with that record and its stop. The two events of the close of a stop (`pickup.stop.collected`, `pickup.stop.partially_collected`) are the
      // handshake's (S1.27): an abandoned handshake never reads as a completed collection. The rider's note is on the record and not in the event.
      const kept = row.variance_reason_snapshot;
      await audit.write(handle, {
        code: 'pickup.collection.recorded',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'CollectionRecord', id: row.id },
        responsibleHubId: row.responsible_hub_id,
        previousState: 'ARRIVED',
        resultingState: 'ARRIVED',
        ...(kept === null ? {} : { reason: { code: kept.reason_code, label: kept.label } }),
        relatedIds: {
          pickup_stop_id: row.pickup_stop_id,
          pickup_manifest_id: stop.pickup_manifest_id,
          pickup_request_id: stop.pickup_request_id,
          rider_id: row.recorded_by,
        },
        detail: {
          declared_count: row.declared_count,
          collected_count: row.collected_count,
          variance: row.variance,
          office_notified: row.office_notified_at !== null,
          handshake_type: row.handshake_type,
        },
      });

      // A count that is not equal tells the office in the system (OB-S1-51, D-D5), beside the flag: the envelope of the notification lane, written by the database from the record just made
      // and in this transaction, so it is kept or undone with the count. The act chooses nothing the envelope says (a short count's is `shortfall_flagged`, an over count's
      // `over_count_flagged` with how many parcels over the booking); a count that matches writes none.
      if (row.variance === 'SHORT') {
        await tx.execute(sql`select melarc.shortfall_envelope(${stop.id}::uuid)`);
      } else if (row.variance === 'OVER') {
        await tx.execute(sql`select melarc.over_count_envelope(${stop.id}::uuid)`);
      }

      // An individual sender becomes reusable when a count is recorded for it, without waiting for the handshake. The database makes the one change
      // and writes its event in the same change (`pickup.sender.promoted`: this act has no right to update a sender and none to write that event); a
      // vendor's request and a sender already reusable promote nobody and write nothing. The operation refuses a stop that has no count of this rider,
      // and an event the ledger cannot take undoes the promotion with the rest of the act.
      await tx.execute(sql`select melarc.promote_collected_sender(${stop.id}::uuid)`);

      // The answer states the photos the request named, in the order the rider named them, and how many photos the count attached in all, staged and named together; the stored answer that a
      // replay returns is this one (Run B, Part 1, item 5). The photos that were staged are not listed: the answer of a collection of any size is the size of a small one (D-E1).
      // (Run D, Part 2, finding F2: the evidence the count attached beside its reason is in the answer, and so in the replay that returns this stored answer.)
      const view = collectionRecordViewOf(
        row,
        parcelPhotos,
        reasonPhotos,
        parcelPhotos.length + staged,
      );
      const answer: StoredCollection = { record: view };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return { record: view };
    });
  }

  /**
   * `stageParcelPhotos` (D-E1, 17 November 2026; `pickup.collection.confirm`; pickup-collection.md section 5.5; the plan's Stage 6b): the rider puts the parcel photos of a count that is not
   * yet made aside, in a batch of **1 to 500** identifiers, so that a collection of any size reaches the server in requests the transport admits. The limit is a request's and never a pickup's:
   * a collection of 20,000 parcels is 40 batches and one small count.
   *
   * - **The same judgement as the count's own, for each photo**: a stored `PARCEL_PHOTO` of this stop, captured by this rider and not attached to a count (`EVIDENCE_NOT_STORED`, one answer for
   *   any that cannot be used). The stop is judged as the count judges it, under its lock: the rider's own (`NOT_ASSIGNED_RIDER`), on a run in progress (`MANIFEST_NOT_STARTED`, `STATE_CONFLICT`), arrived
   *   at and not worked (`stop_not_arrived`, `stop_resolved`), **with no count** (`collection_recorded`: the staged set is closed by the count) and no exception that let it through without
   *   photos (`parcel_photo_exception`). The database holds all of it for every writer (migration 0108).
   * - **Idempotent twice over**: by its key (a replay returns the stored answer) and by its rows (a photo already staged is a no-op, so a batch sent again under another key is the same set).
   * - **It changes nothing but its rows**: no count, no stop, no event (the count's own event is the record of what was counted), no envelope. A batch that is refused leaves nothing, and
   *   a set that is never counted stays staged evidence of the stop, as a photo that was declared and never named does today. Staged photos are never removed: **stage only the photos of the
   *   parcels the count will take** (a count refused for the wrong number of photos leaves the staged set as it was).
   * - **The answer is how many photos are staged for the stop now, never a list.**
   */
  async stage(
    authorized: AuthorizedRequest,
    correlationId: string,
    stopId: string,
    request: {
      readonly body: StageParcelPhotosBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<StagedParcelPhotos> {
    const { runner, idempotency } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    const photos = checkedStagedBatch(request.body.parcel_photo_ids);
    const riderId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'RIDER',
        principalId: riderId,
        operationId: STAGE_OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as StagedParcelPhotos;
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

      const stop = await this.#stopOfPhotoSet(handle, tx, stopId, riderId, 'staged');

      await stageParcelPhotos(tx, stop.id, riderId, photos);
      const answer: StagedParcelPhotos = {
        pickup_stop_id: stop.id,
        staged_count: await stagedParcelPhotoCount(tx, stop.id),
      };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return answer;
    });
  }

  /**
   * `releaseParcelPhotos` (D-CL22, the Product Owner's decision of 6 December 2026, OB-S1-126; `pickup.collection.confirm`; pickup-collection.md section 5.5): the assigned rider takes back the
   * parcel photos it staged by mistake (a parcel photographed twice), in a batch of **1 to 500** identifiers, **before the count is made**. The photos are left out of the count, which reads the
   * staged photos that are not released; nothing is changed or removed, so a released photo stays evidence of the stop that no count attached.
   *
   * - **The same judgement of the stop as the staging's**, in the same order and under the same lock (`#stopOfPhotoSet`): the rider's own, a run in progress, custody, arrived at and not worked,
   *   **with no count** (`collection_recorded`) and no exception that let it through without photos (`parcel_photo_exception`). The database holds all of it for every writer (migration 0198).
   * - **Each photo is one the rider staged for this stop** (`EVIDENCE_NOT_STORED`, one answer for any that is not, and one such photo refuses the whole batch).
   * - **Idempotent twice over**: by its key (a replay returns the stored answer) and by its rows (a photo already released is a no-op: it is released once, and never undone).
   * - **It changes nothing but its rows**: no count, no stop, no event of its own (the row is the record of who released the photo and when), no envelope. A batch that is refused changes nothing.
   * - **The answer is how many photos are staged for the stop now, not counting the released ones, never a list.**
   */
  async release(
    authorized: AuthorizedRequest,
    correlationId: string,
    stopId: string,
    request: {
      readonly body: ReleaseParcelPhotosBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<StagedParcelPhotos> {
    const { runner, idempotency } = this.#options;
    if (authorized.session.principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    const photos = checkedStagedBatch(request.body.parcel_photo_ids);
    const riderId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'RIDER',
        principalId: riderId,
        operationId: RELEASE_OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as StagedParcelPhotos;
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

      const stop = await this.#stopOfPhotoSet(handle, tx, stopId, riderId, 'released');

      await requireStagedParcelPhotos(tx, stop.id, photos);
      await releaseStagedParcelPhotos(tx, photos);
      const answer: StagedParcelPhotos = {
        pickup_stop_id: stop.id,
        staged_count: await stagedParcelPhotoCount(tx, stop.id),
      };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return answer;
    });
  }

  /**
   * The stop of a batch that puts photos aside (`stageParcelPhotos`) or takes them back (`releaseParcelPhotos`), **judged as the count judges it and under its lock**, in this order, so that a
   * batch and the count meet in either order (one commits first and the other finds the stop as it then is): the stop is the rider's own (a rider is shown the stops of its own dispatched runs
   * and no other, so one that comes back is its own: `NOT_ASSIGNED_RIDER`), its run is in progress (`MANIFEST_NOT_STARTED`, `STATE_CONFLICT`), the rider holds the run's parcels (custody
   * only, D-CL3: `NOT_CUSTODY_HOLDER`), the stop is arrived at and not worked (`stop_not_arrived`, `stop_resolved`), has **no count** (`collection_recorded`: the set is closed by the count) and no
   * exception that let it through without parcel photos (`parcel_photo_exception`). `what` says which of the two the refusal is worded for.
   */
  async #stopOfPhotoSet(
    handle: TransactionHandle,
    tx: ReturnType<typeof transactionOf>,
    stopId: string,
    riderId: string,
    what: 'staged' | 'released',
  ): Promise<{ readonly id: string }> {
    const found = await tx.execute(
      sql`select id, state, pickup_manifest_id from pickup_stop where id = ${stopId}::uuid for update`,
    );
    const stop = found.rows[0] as
      { id: string; state: string; pickup_manifest_id: string } | undefined;
    if (stop === undefined) throw notTheRidersWork();
    const runs = await tx.execute(
      sql`select state from pickup_manifest where id = ${stop.pickup_manifest_id}::uuid`,
    );
    const run = runs.rows[0] as unknown as { state: string } | undefined;
    if (run === undefined) throw notTheRidersWork();
    if (run.state === 'DISPATCHED') {
      throw ApiException.of(ErrorCode.ManifestNotStarted, 'The run has not been started');
    }
    if (run.state !== 'IN_PROGRESS') {
      throw ApiException.of(ErrorCode.StateConflict, 'The run is over', {
        rule: 'run_not_in_progress',
      });
    }
    // Custody only (D-CL3): the staging of a stop's photos is the first half of its count, and a rider who no longer holds the run stages and releases none.
    await requireCustodyHolder(this.#options.custody, handle, stop.pickup_manifest_id, riderId);
    if (stop.state === 'PENDING') {
      throw ApiException.of(ErrorCode.StateConflict, 'The rider has not arrived at this stop', {
        rule: 'stop_not_arrived',
      });
    }
    if (stop.state !== 'ARRIVED') {
      throw ApiException.of(
        ErrorCode.StateConflict,
        'The stop has been worked or skipped and is not counted',
        { rule: 'stop_resolved' },
      );
    }
    const earlier = await tx.execute(
      sql`select id from collection_record where pickup_stop_id = ${stop.id}::uuid`,
    );
    if (earlier.rows.length > 0) {
      throw ApiException.of(
        ErrorCode.StateConflict,
        'A collection is already recorded for this stop',
        { rule: 'collection_recorded' },
      );
    }
    if (await stopIsExcused(tx, stop.id)) {
      throw ApiException.of(
        ErrorCode.StateConflict,
        `Ops let this stop through without parcel photos, so none is ${what} for it`,
        { rule: 'parcel_photo_exception' },
      );
    }
    return stop;
  }

  /**
   * `authoriseParcelPhotoException` (D-A10, 12 November 2026; `pickup.handshake.override`; `AC-SLICE-001-88`; pickup-collection.md section 5.5): an officer of the stop's hub lets a
   * stop's count through without parcel photos, for the day the camera fails or the photos cannot be sent. **One operation of the database**
   * (`melarc.authorise_parcel_photo_exception`, migration 0088), which takes the stop's lock first, as the count does, so that the exception and the count meet in either order, and
   * writes the exception once, for a stop that was arrived at and has no count yet: the officer, the moment and the hub are the database's, the note is the officer's and is
   * required. The enhanced event of the exception is written beside it, in the same transaction, with the note. Once it exists the stop's count takes no parcel photos, and a
   * count that names some is refused; it is never changed or removed, and a second one for the stop is `STATE_CONFLICT`. Idempotent: the same key replays the answer.
   */
  async authorisePhotoException(
    authorized: AuthorizedRequest,
    correlationId: string,
    stopId: string,
    request: {
      readonly body: ParcelPhotoExceptionBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<AuthorisedParcelPhotoException> {
    const { runner, audit, idempotency, clock } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    const note = officerNote(request.body.note);
    const officerId = authorized.session.principalId.toLowerCase();

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: 'STAFF',
        principalId: officerId,
        operationId: EXCEPTION_OPERATION,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        return JSON.parse(
          Buffer.from(begun.response.body).toString('utf8'),
        ) as AuthorisedParcelPhotoException;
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

      const id = randomUUIDv7(clock);
      let made: ExceptionRow | undefined;
      try {
        const rows = await tx.execute(
          sql`select * from melarc.authorise_parcel_photo_exception(${id}::uuid, ${stopId}::uuid, ${note})`,
        );
        made = rows.rows[0] as unknown as ExceptionRow | undefined;
      } catch (error) {
        throw photoExceptionRefusalOf(error) ?? error;
      }
      if (made === undefined) throw new Error('The exception was not made');

      // The enhanced event of the exception, the officer's (the database wrote the exception; the ledger's actor is the staff member). The event is about the stop, which is the
      // thing that was excused; the exception's own identifier is among the related ones.
      const stops = await tx.execute(
        sql`select pickup_manifest_id, pickup_request_id from pickup_stop where id = ${stopId}::uuid`,
      );
      const stop = stops.rows[0] as
        { pickup_manifest_id: string; pickup_request_id: string } | undefined;
      if (stop === undefined) throw new Error('A stop an officer let through cannot be read');
      await audit.write(handle, {
        code: 'pickup.collection.photo_exception_authorised',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'PickupStop', id: stopId },
        responsibleHubId: made.out_responsible_hub_id,
        previousState: 'ARRIVED',
        resultingState: 'ARRIVED',
        note,
        // An enhanced event states the change it records: the stop's count owed one photo for each parcel, and now owes none.
        beforeAfter: { parcel_photos: { before: 'REQUIRED', after: 'EXCUSED' } },
        relatedIds: {
          parcel_photo_exception_id: made.out_id,
          pickup_manifest_id: stop.pickup_manifest_id,
          pickup_request_id: stop.pickup_request_id,
        },
        detail: { parcel_photos: 'EXCUSED' },
      });

      const kept: AuthorisedParcelPhotoException = {
        exception: {
          id: made.out_id,
          pickup_stop_id: made.out_pickup_stop_id,
          authorised_by: made.out_authorised_by,
          authorised_at: timestampOf(made.out_authorised_at).toISOString(),
          note: made.out_note,
        },
      };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(kept)),
      });
      return kept;
    });
  }
}
