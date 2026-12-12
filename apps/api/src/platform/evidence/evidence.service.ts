import { randomBytes } from 'node:crypto';

import { sql } from 'drizzle-orm';

import { randomUUIDv7 } from '../auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../auth/ports/audit-writer.port.js';
import type { Clock } from '../auth/ports/clock.port.js';
import type { ContentScanner } from '../auth/ports/content-scanner.port.js';
import type { EvidenceStore, ObjectCapability } from '../auth/ports/evidence-store.port.js';
import type { IdempotencyStore } from '../auth/ports/idempotency-store.port.js';
import type { Metrics } from '../auth/ports/metrics.port.js';
import {
  authorizationForKey,
  type AuthorizedRequest,
} from '../authorization/authorized-request.js';
import type { OperationRunner } from '../authorization/operation-runner.js';
import { guardReasonIn, serverErrorIn } from '../database/database-failures.js';
import { createScopeProbe } from '../database/scope-probe.js';
import { timestampOf } from '../database/timestamps.js';
import { transactionOf } from '../database/transaction-handle.js';
import { isUuid } from '../database/transaction-context.js';
import { ApiException } from '../http/api-exception.js';
import { ErrorCode } from '../http/error-codes.js';
import { isIdempotencyKey } from '../idempotency/idempotency-scope.js';
import { primaryHubOfStaff } from '../lookup/primary-hub.js';
import { SettingMissingError, type SettingsReader } from '../settings/settings-reader.js';
import { contentTypeOf, judgeStoredObject } from './evidence-judgement.js';
import { actsReadBy, actsWrittenBy, ownerActsOf, type OwnerAct } from './evidence-owners.js';
import {
  EVIDENCE_COLUMNS,
  evidenceEtagOf,
  evidenceViewOf,
  type EvidenceRow,
  type EvidenceView,
} from './evidence-view.js';
import { CONTENT_TYPE_SIGNATURE, EVIDENCE_SETTINGS } from './evidence-vocabulary.js';

const CREATE = 'createEvidence';

export interface EvidenceServiceOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'read'>;
  readonly idempotency: IdempotencyStore;
  readonly store: EvidenceStore;
  /** The malicious-content check: a record is `STORED` only on its clean verdict (Run A2, D-A6). */
  readonly scanner: ContentScanner;
  readonly audit: AuditWriter;
  readonly settings: Pick<SettingsReader, 'integer' | 'list'>;
  readonly clock: Pick<Clock, 'now'>;
  /** Counts each scan and each removal of a flagged object (`evidence_scans_total`, `evidence_object_removals_total`). */
  readonly metrics: Metrics;
}

export interface EvidenceCreateBody {
  readonly owner_type: string;
  readonly owner_id: string;
  readonly purpose: string;
  readonly captured_at: string;
  readonly device_context?: Record<string, unknown>;
  readonly content_type: string;
  readonly byte_size: number;
  readonly checksum_sha256: string;
}

export interface EvidenceTicket {
  readonly evidence: EvidenceView;
  /** Absent for a record that is finished (`STORED` or `EXPIRED`): it needs no capability (contract 5.160.0, D-CL26, OB-S1-130). */
  readonly upload?: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly expires_at: string;
  };
}

export interface EvidenceRetrieval {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expires_at: string;
}

/** The device context is the client's own note of the handset (the contract's open object); it is bounded so that a record cannot carry a document. */
const MAX_DEVICE_CONTEXT_CHARACTERS = 4096;

/** The key of the setting a guard's refusal names ("the setting evidence_x is missing ..."), or nothing: the message never holds a value. */
function settingKeyIn(error: unknown): string | undefined {
  const message = serverErrorIn(error)?.message;
  return typeof message === 'string' ? /the setting ([a-z_]+) /.exec(message)?.[1] : undefined;
}

/** The unique violation of the ledger's one flagged-upload event for a record (Run D, finding F1; migration 0101), and no other failure. */
function isRepeatedFlaggedEvent(error: unknown): boolean {
  const failure = serverErrorIn(error);
  return failure?.code === '23505' && failure.constraint === 'audit_event_flagged_upload_once';
}

const denied = (): ApiException => ApiException.of(ErrorCode.PermissionDenied, 'Permission denied');
const notFound = (): ApiException => ApiException.of(ErrorCode.NotFound, 'Not found');
const invalid = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

/**
 * The three evidence operations (S1.11; domain-model.md 3.6; state-machines.md 17; SECURITY_DESIGN.md 14.10 and 14.18). **Evidence holds no authority of its own**
 * (`x-permission: owner`): a record is captured in the course of another act, so the permission each operation needs is the act's, found from the record's owner
 * (`evidence-owners.ts`) and asked of the session's own snapshot (`authorizationForKey`, as `getQueueSummary` does for each queue): the guard has authenticated and counted the
 * request and judged the surface, and **nothing runs before this service has found a grant of the act's key, or refused with `PERMISSION_DENIED`**; the transaction is then
 * opened under the context of that grant and no wider. An owner type with no act is denied, never defaulted.
 *
 * - **`create`** (step one of two): the owner's act decides who may declare a record; the record is judged (a type the settings allow, a size within the ceiling, a capture that
 *   is not in the future, a SHA-256), the owner is judged by the database (a stop the rider has arrived at, on a run in progress that is assigned to it) and the record is made
 *   `PENDING_UPLOAD` with the scope derived from its owner and the instants the database's own. The answer carries a **capability to upload that one object**: the store signs
 *   the type, the exact size and the hash, for the seconds the setting grants. A retry with the same `Idempotency-Key` is told the same, **made again from the row** (the
 *   capability is a pure function of the record, so none is kept anywhere).
 * - **`complete`** (step two): the platform looks at what the store holds at the key **outside any transaction** (a call to the store is never made inside one), and compares
 *   it with what was declared and with the signature of the declared type, judged on the bytes and never on a header the client chose. **It then streams the object to the content
 *   scanner** (Run A2, D-A6; the size and the SHA-256 are counted on the way, so the verdict is about the declared object) **and only a clean verdict lets the record move to `STORED`**,
 *   under its lock, with the version the caller read and the scanner's name and signature version recorded on it. A mismatch leaves it `PENDING_UPLOAD` and is `VALIDATION_FAILED`; a
 *   flagged file is `VALIDATION_FAILED` too (rule `malicious_content`) and its object is removed; a scanner that cannot answer, or none configured, leaves it `PENDING_UPLOAD` and is the
 *   platform's fixed retryable `503`. **The scan runs here, in this call, and not in the `evidence_validation` lane**: a lane would need a state between `PENDING_UPLOAD` and `STORED`
 *   (a contract change), the move to `STORED` would then be decided in two places, and the rider's count waits for its photos to be `STORED`, so a lane's delay would be the rider's.
 * - **`retrieve`**: for the staff who hold the read permission of the subject, within the hubs of the grant (a record in another hub is `HUB_SCOPE_VIOLATION`, one that does not
 *   exist `NOT_FOUND`); a record that is not `STORED` is `EVIDENCE_NOT_STORED`. It writes no state and **keeps nothing**: the capability is returned to the one caller for five minutes
 *   and is in no log, metric, event or record.
 */
export class EvidenceService {
  readonly #options: EvidenceServiceOptions;
  readonly #probe = createScopeProbe({ evidence: { schema: 'public', table: 'evidence' } });

  constructor(options: EvidenceServiceOptions) {
    this.#options = options;
  }

  /** The acts the session could be acting for, each with the decision of its key: the session's, in the order of the acts. */
  #decisionsOf(
    authorized: AuthorizedRequest,
    side: 'write' | 'read',
  ): readonly { readonly act: OwnerAct; readonly decision: AuthorizedRequest }[] {
    const acts =
      side === 'write'
        ? actsWrittenBy(authorized.session.principalType)
        : actsReadBy(authorized.session.principalType);
    const found: { act: OwnerAct; decision: AuthorizedRequest }[] = [];
    for (const act of acts) {
      const decision = authorizationForKey(authorized, act[side].key);
      if (decision !== undefined) found.push({ act, decision });
    }
    if (found.length === 0) throw denied();
    return found;
  }

  /** The capability to upload one record's object, made from the row alone, so that a retry makes the same one. */
  #uploadTicketOf(row: EvidenceRow): EvidenceTicket {
    const capability: ObjectCapability = this.#options.store.presignUpload({
      key: row.storage_ref,
      contentType: row.content_type,
      byteSize: row.byte_size,
      checksumSha256: row.checksum_sha256,
      issuedAt: timestampOf(row.created_at),
      ttlSeconds: row.upload_ttl_seconds,
    });
    return {
      evidence: evidenceViewOf(row),
      upload: {
        method: capability.method,
        url: capability.url,
        headers: capability.headers,
        expires_at: capability.expiresAt.toISOString(),
      },
    };
  }

  async create(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: EvidenceCreateBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<{ readonly ticket: EvidenceTicket; readonly etag: string }> {
    const { body } = request;
    // The permission comes first and costs the database nothing: a caller without the key of any act the purpose has learns nothing of the schema. A purpose has one act, or two when two keys write it (an
    // intake's `OSD`: the adjudication's evidence and the photo of an extra parcel): the session is judged by the first act whose key it holds.
    let act: OwnerAct | undefined;
    let decision: AuthorizedRequest | undefined;
    for (const candidate of ownerActsOf(body.owner_type, body.purpose)) {
      if (authorized.session.principalType !== candidate.write.principal) continue;
      const held = authorizationForKey(authorized, candidate.write.key);
      if (held !== undefined) {
        act = candidate;
        decision = held;
        break;
      }
    }
    if (act === undefined || decision === undefined) throw denied();
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'header', pointer: 'Idempotency-Key', rule: 'format' }],
      });
    }
    if (!(act.purposes as readonly string[]).includes(body.purpose)) {
      throw invalid('/purpose', 'enum');
    }
    // A capture in the future is refused by the evidence guard, on the database's clock, which is the one authority for it.
    const capturedAt = new Date(body.captured_at);
    if (Number.isNaN(capturedAt.getTime())) throw invalid('/captured_at', 'format');
    const checksum = body.checksum_sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(checksum)) throw invalid('/checksum_sha256', 'pattern');
    const contentType = contentTypeOf(body.content_type);
    if (!/^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/.test(contentType)) {
      throw invalid('/content_type', 'format');
    }
    if (!Number.isSafeInteger(body.byte_size) || body.byte_size < 1) {
      throw invalid('/byte_size', 'minimum');
    }
    const deviceContext = body.device_context ?? null;
    const deviceText = deviceContext === null ? null : JSON.stringify(deviceContext);
    if (deviceText !== null && deviceText.length > MAX_DEVICE_CONTEXT_CHARACTERS) {
      throw invalid('/device_context', 'maxLength');
    }
    const principalId = authorized.session.principalId.toLowerCase();

    return this.#options.runner.mutate(decision, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: authorized.session.principalType,
        principalId,
        operationId: CREATE,
        key: request.idempotencyKey,
      } as const;
      const begun = await this.#options.idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        // Only the record's identifier was kept; the capability is made again from the row.
        const kept = JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as {
          evidence_id: string;
        };
        const again = await tx.execute(
          sql`select ${EVIDENCE_COLUMNS} from evidence where id = ${kept.evidence_id}::uuid`,
        );
        const row = again.rows[0] as unknown as EvidenceRow | undefined;
        if (row === undefined) throw notFound();
        const view = evidenceViewOf(row);
        // A finished record is answered as it is and with no capability (D-CL26): the bytes of a STORED one have landed, and the window of an EXPIRED one is over. The record's owner is not judged again, as before.
        if (row.state === 'STORED' || row.state === 'EXPIRED') {
          return { ticket: { evidence: view }, etag: evidenceEtagOf(view, row.version) };
        }
        return { ticket: this.#uploadTicketOf(row), etag: evidenceEtagOf(view, row.version) };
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

      // The platform's limits are settings with no default: a missing one is the platform's failure, and never an assumed value.
      const { settings } = this.#options;
      const maxBytes = await settings.integer(handle, EVIDENCE_SETTINGS.maxBytes);
      const allowed = await settings.list(handle, EVIDENCE_SETTINGS.allowedMimeTypes);
      const ttlMinutes = await settings.integer(handle, EVIDENCE_SETTINGS.uploadTtlMinutes);
      if (!allowed.includes(contentType) || !(contentType in CONTENT_TYPE_SIGNATURE)) {
        throw invalid('/content_type', 'enum');
      }
      if (body.byte_size > maxBytes) throw invalid('/byte_size', 'maximum');

      const ownerHub = await this.#requireOwnerReady(tx, act, body.owner_id);

      const id = randomUUIDv7(this.#options.clock);
      const storageRef = `ev/${randomBytes(16).toString('hex')}`;
      let inserted;
      try {
        inserted = await tx.execute(sql`
          insert into evidence (
            id, owner_type, owner_id, purpose, captured_at, captured_by_actor, captured_by_principal_type, device_context, storage_ref,
            access_rule, retention_policy, content_type, byte_size, checksum_sha256, upload_ttl_seconds, upload_expires_at, responsible_hub_id
          ) values (
            ${id}::uuid, ${body.owner_type}, ${body.owner_id}::uuid, ${body.purpose}, ${capturedAt.toISOString()}::timestamptz,
            ${principalId}::uuid, ${authorized.session.principalType}, ${deviceText}::jsonb, ${storageRef},
            ${act.accessRule}, ${act.retentionPolicy}, ${contentType}, ${body.byte_size}, ${checksum}, ${ttlMinutes * 60}, now(), ${ownerHub}::uuid
          ) returning ${EVIDENCE_COLUMNS}`);
      } catch (error) {
        // The guard repeats what the application judged (the moment of a capture, the size, the owner) and holds the lifetime for every writer; the statement is aborted, so
        // nothing more is asked of the database.
        const reason = guardReasonIn(error);
        if (reason === 'VALIDATION_FAILED') throw invalid('/captured_at', 'future');
        if (reason === 'UPLOAD_SIZE_EXCEEDED') throw invalid('/byte_size', 'maximum');
        // The owner changed a limit between this act's reading of the settings and the guard's: nothing was written, and the same request is a retry that reads them again.
        if (reason === 'UPLOAD_LIFETIME_EXCEEDED') {
          throw ApiException.of(ErrorCode.StateConflict, 'The upload limits have changed', {
            rule: 'upload_limits_changed',
          });
        }
        // A limit the guard could not use is the platform's failure, in the same fixed `503` as a setting the service could not read; the key is named, never a value.
        if (reason === 'SETTING_MISSING') {
          throw new SettingMissingError(settingKeyIn(error) ?? 'an evidence limit');
        }
        throw error;
      }
      const row = inserted.rows[0] as unknown as EvidenceRow | undefined;
      if (row === undefined) throw new Error('A declared evidence record was not returned');
      const ticket = this.#uploadTicketOf(row);
      await this.#options.idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify({ evidence_id: row.id })),
      });
      return { ticket, etag: evidenceEtagOf(ticket.evidence, row.version) };
    });
  }

  /**
   * Whether the record the evidence is about is one the caller may declare evidence for **now**, told apart as the contract's `createEvidence` does: no such record (or one that is not the
   * caller's) is `NOT_FOUND`, the same for both, and a record in the wrong state is `STATE_CONFLICT`. The database repeats the rule for every writer (the evidence guard).
   */
  async #requireOwnerReady(
    tx: ReturnType<typeof transactionOf>,
    act: OwnerAct,
    ownerId: string,
  ): Promise<string | null> {
    if (act.ownerType === 'PICKUP_INTAKE') return this.#requireIntakeReady(tx, act, ownerId);
    if (act.ownerType !== 'PICKUP_STOP') throw denied();
    if (!isUuid(ownerId)) throw notFound();
    const found = await tx.execute(sql`
      select s.state as stop_state, m.state as run_state
        from pickup_stop as s join pickup_manifest as m on m.id = s.pickup_manifest_id
       where s.id = ${ownerId}::uuid`);
    const row = found.rows[0] as unknown as { stop_state: string; run_state: string } | undefined;
    if (row === undefined) throw notFound();
    if (row.run_state !== 'IN_PROGRESS') {
      throw ApiException.of(ErrorCode.StateConflict, 'The run is not in progress', {
        rule: 'run_not_in_progress',
      });
    }
    if (row.stop_state !== 'ARRIVED') {
      throw ApiException.of(ErrorCode.StateConflict, 'The rider has not arrived at this stop', {
        rule: 'stop_not_arrived',
      });
    }
    // The scope of a stop's record is derived from the stop by the guard of the table, not given by the declarer.
    return null;
  }

  /**
   * The intake a receiving officer declares a record for (S1.34): one **in the hubs of the officer's grant** (the policy of the key shows it nothing else, so another hub's intake and one
   * that does not exist are one answer, `NOT_FOUND`) and **that has been counted**: the condition the record is for is recorded only after the blind count has committed (`STATE_CONFLICT`,
   * rule `intake_not_counted`). It gives back the intake's hub, which is the record's scope: the declarer does not choose it, and the policy of the table holds that the record's hub is the
   * intake's. The database repeats the rule for every writer.
   */
  async #requireIntakeReady(
    tx: ReturnType<typeof transactionOf>,
    act: OwnerAct,
    ownerId: string,
  ): Promise<string> {
    if (!isUuid(ownerId)) throw notFound();
    const found = await tx.execute(
      sql`select state, responsible_hub_id, receiving_mode from pickup_intake where id = ${ownerId}::uuid`,
    );
    const row = found.rows[0] as unknown as
      { state: string; responsible_hub_id: string; receiving_mode: string } | undefined;
    if (row === undefined) throw notFound();
    // The photo of an extra parcel is for an intake that is checked in against door photos: for a blind-count intake the receiver has no such act (as a session without the key has none), and it is
    // declared while the vendor or the case is open, as `addExtraParcel` takes the parcel (the database holds the same for every writer): a photo that no parcel could take is not declared.
    if (act.photoIntakeOnly === true) {
      if (row.receiving_mode !== 'PHOTO_CHECK_IN') throw denied();
      if (row.state === 'ITEMIZING' || row.state === 'CLOSED') {
        throw ApiException.of(ErrorCode.StateConflict, 'Itemizing has started', {
          rule: 'itemization_started',
        });
      }
      if (row.state !== 'AWAITING_COUNT' && row.state !== 'RECONCILIATION_REQUIRED') {
        throw ApiException.of(ErrorCode.StateConflict, 'The vendor’s case was resolved', {
          rule: 'check_in_finished',
        });
      }
    }
    // The evidence of an itemization is declared while the intake is open to itemizing: a photo intake whose vendor is being checked in (an order for a parcel not yet checked in waits for it), an intake cleared for
    // itemization or being itemized (the database holds the same for every writer, migration 0110). One that waits for its count is told as it is below.
    if (
      act.write.key === 'hub.intake.itemize' &&
      row.state !== 'AWAITING_COUNT' &&
      row.state !== 'READY_FOR_ITEMIZATION' &&
      row.state !== 'ITEMIZING'
    ) {
      throw ApiException.of(ErrorCode.StateConflict, 'The intake is not open to itemizing', {
        rule: 'itemization_not_open',
      });
    }
    // A blind-count intake takes its evidence after its count. A PHOTO intake's receiver takes the photos of a damaged parcel while the vendor's check-in is open and the photo of an extra while the
    // vendor or the case is open (Run D, D-D2; migration 0104 holds the purpose and the state for every writer), so such an intake is not refused here for waiting.
    if (row.state === 'AWAITING_COUNT' && row.receiving_mode !== 'PHOTO_CHECK_IN') {
      throw ApiException.of(ErrorCode.StateConflict, 'The intake has not been counted', {
        rule: 'intake_not_counted',
      });
    }
    return row.responsible_hub_id;
  }

  async complete(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: { readonly ifMatch: string | undefined },
  ): Promise<{ readonly evidence: EvidenceView; readonly etag: string }> {
    const writers = this.#decisionsOf(authorized, 'write');
    if (!isUuid(id)) throw notFound();

    // 1. Look at the record (a short transaction), under the key of each act the session could be completing for.
    let looked:
      | {
          readonly row: EvidenceRow;
          readonly decision: AuthorizedRequest;
          readonly closed: boolean;
        }
      | undefined;
    for (const { act, decision } of writers) {
      const found = await this.#options.runner.mutate(decision, correlationId, async (handle) => {
        const result = await transactionOf(handle).execute(sql`
          select ${EVIDENCE_COLUMNS}, clock_timestamp() >= upload_expires_at as window_closed
            from evidence where id = ${id}::uuid and owner_type = ${act.ownerType} and purpose = any(${`{${act.purposes.join(',')}}`}::text[])`);
        return result.rows[0] as unknown as (EvidenceRow & { window_closed: boolean }) | undefined;
      });
      if (found !== undefined) {
        looked = { row: found, decision, closed: found.window_closed };
        break;
      }
    }
    // The record of another rider, of another act and one that does not exist are one answer.
    if (looked === undefined) throw notFound();
    const { row, decision } = looked;
    const view = evidenceViewOf(row);
    if (request.ifMatch !== evidenceEtagOf(view, row.version)) {
      throw ApiException.of(ErrorCode.StateConflict, 'The evidence has changed since it was read');
    }
    if (row.state === 'STORED') return { evidence: view, etag: evidenceEtagOf(view, row.version) };
    if (row.state === 'EXPIRED' || looked.closed) {
      throw ApiException.of(ErrorCode.EvidenceUploadExpired, 'The upload window has passed');
    }

    // 2. Judge the object the store holds, outside any transaction (`judgeStoredObject`, the one place that decides it: what the store says of it against what was declared, then
    // the bytes themselves streamed to the content scanner with their size and hash verified on the way, then the file signature; Run A2, D-A6). A record is stored only on a clean
    // verdict; a scanner that cannot answer raises (the fixed retryable `503`) and leaves the record `PENDING_UPLOAD`; a flagged file is refused and its object removed.
    const { store, scanner, metrics } = this.#options;
    const judged = await judgeStoredObject(
      { store, scanner, metrics },
      {
        storageRef: row.storage_ref,
        contentType: row.content_type,
        byteSize: row.byte_size,
        checksumSha256: row.checksum_sha256,
      },
    );
    if (!judged.accepted) {
      const refusal = new ApiException(
        ErrorCode.ValidationFailed,
        400,
        'The uploaded object is not the one declared',
        { violations: [{ in: 'body', pointer: '/object', rule: judged.rule }] },
      );
      // A flagged upload is a security fact (D-B3, 13 November 2026): its enhanced event is written in a transaction of its own that **commits**, and the refusal is answered after the commit,
      // in the shape of `commitThenRefuse` (the work gives back the error to answer, the transaction commits, and only then is it raised). The record stays `PENDING_UPLOAD`; the event
      // names the record, the rider, the stop and the signature, and never the object's key.
      if (judged.flagged !== undefined) {
        const flagged = judged.flagged;
        const raised = await this.#options.runner
          .mutate(decision, correlationId, async (handle) => {
            await this.#options.audit.write(handle, {
              code: 'pickup.evidence.flagged',
              enhanced: true,
              outcome: 'REJECTED',
              object: { type: 'Evidence', id: row.id },
              ...(row.responsible_hub_id === null
                ? {}
                : { responsibleHubId: row.responsible_hub_id }),
              previousState: 'PENDING_UPLOAD',
              resultingState: 'PENDING_UPLOAD',
              // The event names what the record is about and who uploaded it: a stop and the rider who reported it, or an intake and the officer who attached the photo (S1.34).
              relatedIds:
                row.owner_type === 'PICKUP_INTAKE'
                  ? {
                      pickup_intake_id: row.owner_id,
                      staff_id: authorized.session.principalId.toLowerCase(),
                    }
                  : {
                      pickup_stop_id: row.owner_id,
                      rider_id: authorized.session.principalId.toLowerCase(),
                    },
              detail: { threat: flagged.signature, object_removed: flagged.removed },
            });
            return refusal;
          })
          .catch((error: unknown) => {
            // The ledger holds one such event for a record (finding F1, migration 0101): this record's was written by an earlier completion, or by one at the same time, and nothing is written
            // twice (the transaction is undone as a whole). The refusal is answered all the same; any other failure is not hidden.
            if (isRepeatedFlaggedEvent(error)) return refusal;
            throw error;
          });
        throw raised;
      }
      throw refusal;
    }
    const { signature: kind, verdict } = judged;

    // 3. Store the record under its lock, as the version the caller read, with the clean verdict recorded on it (the scanner and the version of its signatures; the instant is the
    // database's). The one place a record moves to `STORED`.
    return this.#options.runner.mutate(decision, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      let moved;
      try {
        moved = await tx.execute(sql`
          update evidence
             set state = 'STORED', validated_signature = ${kind},
                 scanner = ${verdict.scanner}, scanner_signature_version = ${verdict.signatureVersion}
           where id = ${id}::uuid and state = 'PENDING_UPLOAD' and version = ${row.version}
          returning ${EVIDENCE_COLUMNS}`);
      } catch (error) {
        const reason = guardReasonIn(error);
        if (reason === 'EVIDENCE_UPLOAD_EXPIRED') {
          throw ApiException.of(ErrorCode.EvidenceUploadExpired, 'The upload window has passed');
        }
        if (reason === 'STATE_CONFLICT') {
          throw ApiException.of(
            ErrorCode.StateConflict,
            'The evidence has changed since it was read',
          );
        }
        throw error;
      }
      const stored = moved.rows[0] as unknown as EvidenceRow | undefined;
      if (stored === undefined) {
        throw ApiException.of(
          ErrorCode.StateConflict,
          'The evidence has changed since it was read',
        );
      }
      const storedView = evidenceViewOf(stored);
      return { evidence: storedView, etag: evidenceEtagOf(storedView, stored.version) };
    });
  }

  /**
   * `getEvidenceLimits` (Run D, OB-S1-110): the two platform settings a file of evidence is judged by, as `createEvidence` reads them (`evidence_upload_allowed_mime_types`, `evidence_upload_max_bytes`), so
   * that a screen refuses a file above the size limit before it reads it whole. **Never defaulted**: a setting that is missing or unusable ends the read as the platform's failed read. Configuration only: no
   * record, no secret, no address. For the Ops Portal's staff alone.
   */
  async limits(
    authorized: AuthorizedRequest,
    correlationId: string,
  ): Promise<{
    readonly allowed_content_types: readonly string[];
    readonly max_byte_size: number;
  }> {
    if (authorized.session.principalType !== 'STAFF') throw denied();
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const { settings } = this.#options;
      const maxBytes = await settings.integer(handle, EVIDENCE_SETTINGS.maxBytes);
      const allowed = await settings.list(handle, EVIDENCE_SETTINGS.allowedMimeTypes);
      // A list that holds anything but types is not a usable setting: the read fails as the platform's own, and nothing is defaulted.
      const types = allowed.filter(
        (type): type is string => typeof type === 'string' && type !== '',
      );
      if (types.length === 0 || types.length !== allowed.length) {
        throw new SettingMissingError(EVIDENCE_SETTINGS.allowedMimeTypes);
      }
      return { allowed_content_types: types, max_byte_size: maxBytes };
    });
  }

  async retrieve(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<EvidenceRetrieval> {
    const readers = this.#decisionsOf(authorized, 'read');
    if (!isUuid(id)) throw notFound();
    // A staff member holds the read key of each act it could be reading for (the key of a pickup stop's evidence and the key of an intake's): the record is looked for under the key of
    // each act in turn, and the answer is the first act that has it. The way to read it is asked under the key of the act that has the record, and it is the last act's miss that is the answer.
    for (const [at, { act, decision }] of readers.entries()) {
      const lastAct = at === readers.length - 1;
      const way = await this.#options.runner.mutate(
        decision,
        correlationId,
        async (handle): Promise<EvidenceRetrieval | undefined> => {
          const tx = transactionOf(handle);
          const result = await tx.execute(sql`
            select ${EVIDENCE_COLUMNS}, (select pg_catalog.date_trunc('second', pg_catalog.clock_timestamp())) as issued_at
              from evidence where id = ${id}::uuid and owner_type = ${act.ownerType}`);
          const row = result.rows[0] as unknown as
            (EvidenceRow & { issued_at: string }) | undefined;
          if (row === undefined) {
            if (!lastAct) return undefined;
            // Row-level security hides a record outside the grant exactly as it hides one that does not exist; staff are told which (SECURITY_DESIGN.md 14.4b).
            const hub = await this.#probe(tx, 'evidence', id);
            throw hub === undefined
              ? notFound()
              : ApiException.of(
                  ErrorCode.HubScopeViolation,
                  'That record is in a hub you do not reach',
                );
          }
          if (row.state !== 'STORED') {
            throw ApiException.of(ErrorCode.EvidenceNotStored, 'The evidence is not stored');
          }
          const ttlMinutes = await this.#options.settings.integer(
            handle,
            EVIDENCE_SETTINGS.retrievalTtlMinutes,
          );
          // A look at a record in a hub that is not the actor's own is a crossing, audited as every staff read is (audit.md 5.4). The capability itself is in no event.
          const baseline = await primaryHubOfStaff(handle, authorized.session.principalId);
          if (row.responsible_hub_id !== null && row.responsible_hub_id !== baseline) {
            await this.#options.audit.write(handle, {
              code: 'auth.hub_boundary.crossed',
              enhanced: true,
              outcome: 'SUCCEEDED',
              object: { type: 'Evidence', id: row.id },
              responsibleHubId: row.responsible_hub_id,
            });
          }
          const capability = this.#options.store.presignRetrieval({
            key: row.storage_ref,
            issuedAt: timestampOf(row.issued_at),
            ttlSeconds: ttlMinutes * 60,
          });
          return {
            method: capability.method,
            url: capability.url,
            headers: capability.headers,
            expires_at: capability.expiresAt.toISOString(),
          };
        },
      );
      if (way !== undefined) return way;
    }
    throw notFound();
  }
}
