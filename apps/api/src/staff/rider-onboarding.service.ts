import { sql } from 'drizzle-orm';

import { isWellFormedUnicode } from '../platform/auth/credentials/unicode.js';
import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import { staleDecisionOf } from '../platform/auth/identity-administration/identity-administration-metrics.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import { canonicalRiderPhone } from '../platform/auth/rider/rider-vocabulary.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { scopeIncludesHub } from '../platform/authorization/effective-scope.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import {
  guardReasonIn,
  guardRuleIn,
  serverErrorIn,
} from '../platform/database/database-failures.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import type { ReasonValidator } from '../platform/settings/reason-validator.js';
import { mayReadApplication, readRiderDetail, type RiderDetailView } from './rider-detail.js';
import { requireRiderVersion } from './rider-locked-identity.js';
import { CONTROL_CHARACTER, validated } from './staff-identity-administration.service.js';
import { checkedNote } from './staff-note.js';

/** What `createRiderIdentity` takes (`RiderIdentityCreate`): a name, a number and a hub, and nothing else. */
export interface CreateRiderRequest {
  readonly full_name: string;
  readonly phone: string;
  readonly primary_hub_id: string;
}

/** What `approveRiderIdentity` takes (`RiderIdentityApproval`): the decision, the reason a rejection must give and an optional note. */
export interface RiderApprovalRequest {
  readonly approved: boolean;
  readonly reason_code?: string;
  readonly note?: string;
}

/** What both operations answer: the record of the rider and its ETag (`RiderDetail`). */
export interface RiderAnswer {
  readonly detail: RiderDetailView;
  readonly etag: string;
}

export interface RiderOnboardingOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'requireLiveSession'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
  readonly reasons: Pick<ReasonValidator, 'validate'>;
  /** Counts the decisions refused as stale (`identity_decision_conflicts_total`, S9.33); an application composed with no registry counts nothing. */
  readonly metrics?: Metrics;
}

const OPERATION_CREATE = 'createRiderIdentity';
const OPERATION_APPROVE = 'approveRiderIdentity';

/** The range the fixtures use (the ITU-reserved +999 numbers, which no real person holds): the seed writes them and no officer does. */
const FIXTURE_PREFIX = '+999';

const violation = (
  pointer: string,
  rule: string,
  location: 'body' | 'header' = 'body',
): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

/**
 * The two operations that make and settle a rider (SLICE-009, Milestone A, S9.6 and S9.7; `createRiderIdentity`, `approveRiderIdentity`; state-machines.md section 27; rider-administration.md; migrations 0157 to 0159 state the
 * mechanism). The rider's onboarding is a staff profile's maker-checker (state-machines.md section 13.3) applied to the rider, under the **same two keys** (`staff.identity.create` and `staff.identity.approve`, with the
 * extension written in permissions.md section 6). Each runs through \`OperationRunner.mutate\` in the caller's own staff context under the key of the operation: the shared policy locks first, the session judged again
 * under them, and every row it touches admitted by a policy of that key and of the caller's scope.
 *
 * - **The order of refusal is the contract's** (permission-enforcement.md section 5.1): the guard has answered the key and the record's scope (\`HUB_SCOPE_VIOLATION\`, \`NOT_FOUND\`) and the schema before this runs. Here, in the
 *   transaction that acts: the idempotency of a command that has a key, then **the rider's lock** (the identity lock the sign-in and the enrolment take), and under it the version (\`If-Match\`), the state, the reason
 *   (the branch is derived from the recorded state), and **the maker-checker rule last**.
 * - **A rider that has just been made grants nothing**: it has no PIN, no device and no session, so it can be bound no handset, assigned no run and signed in by nobody; approving it issues **nothing either** (no grant, message
 *   or session), so *approved* and *able to sign in* are two conditions. The table holds the same rules for every writer (migrations 0158 and 0159).
 * - **The phone is one holder's** (domain-model.md section 6.8): the comparison is of the canonical E.164 form, and the refusal, for a number a rider that is not rejected or an ad-hoc sender holds, names the field and never
 *   says who holds it.
 * - **\`If-Match\` is compared under the lock**, against the ETag recomputed in this transaction from the whole record (the application included, whoever reads it), so that what the caller's token names is what the act
 *   acts on; a mismatch is \`STATE_CONFLICT\`.
 * - **A decision refused because the application is no longer as the checker read it** (the version has moved, or the rider is no longer awaiting approval) **is counted** (`identity_decision_conflicts_total{act="RIDER_DECISION"}`,
 *   S9.33, OBSERVABILITY_AND_RECOVERY.md section 4.3f); the maker-checker refusal is a rule and is not.
 */
export class RiderOnboarding {
  readonly #options: RiderOnboardingOptions;

  constructor(options: RiderOnboardingOptions) {
    this.#options = options;
  }

  async create(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: CreateRiderRequest;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<RiderAnswer> {
    const { runner, audit, idempotency, clock } = this.#options;
    const { body } = request;
    const actor = authorized.session.principalId;
    // The scope before the validation, as the order has it: a rider may be placed only in a hub the caller acts in, whatever else is wrong with the request.
    this.#requireHubInScope(authorized, body.primary_hub_id);
    // A name is text a person reads: well-formed, not blank, and with no control character (a NUL byte is one PostgreSQL cannot store, and a line break or an escape in a name would reach the log, the message and the screen
    // as something other than a name).
    if (
      !isWellFormedUnicode(body.full_name) ||
      CONTROL_CHARACTER.test(body.full_name) ||
      body.full_name.trim() === ''
    ) {
      throw violation('/full_name', 'format');
    }
    // The number is compared in its one canonical form, which is the form it is stored in: a number that is not E.164 is not folded, trimmed or completed into one.
    const phone = canonicalRiderPhone(body.phone);
    if (phone === undefined) throw violation('/phone', 'format');
    if (phone.startsWith(FIXTURE_PREFIX)) throw violation('/phone', 'reserved');
    // The key is the store's to keep: one it would refuse is a request that is not valid, not a defect of the server.
    if (!isIdempotencyKey(request.idempotencyKey)) {
      throw violation('Idempotency-Key', 'format', 'header');
    }

    return runner.mutate(authorized, correlationId, async (handle) => {
      const scope = {
        principalType: 'STAFF',
        principalId: actor,
        operationId: OPERATION_CREATE,
        key: request.idempotencyKey,
      } as const;
      const begun = await idempotency.begin(handle, scope, request.fingerprint);
      if (begun.outcome === 'REPLAY') {
        // The stored answer, with the ETag it had: the record as the caller was first shown it, **as far as the caller may be shown it now**.
        return this.#asShownNow(
          authorized,
          JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as RiderAnswer,
        );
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
      try {
        await transactionOf(handle).execute(sql`
          insert into rider_identity (id, phone, full_name, status, primary_hub_id, created_by)
          values (${id}::uuid, ${phone}, ${body.full_name}, 'PENDING_APPROVAL', ${body.primary_hub_id}::uuid, ${actor}::uuid)`);
      } catch (error) {
        throw translated(error) ?? error;
      }

      const { detail, etag } = await readRiderDetail(handle, authorized, id);
      await audit.write(handle, {
        code: 'staff.rider.created',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'RiderIdentity', id },
        responsibleHubId: body.primary_hub_id,
        resultingState: 'PENDING_APPROVAL',
        relatedIds: { created_by: actor },
      });
      const answer: RiderAnswer = { detail, etag };
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return answer;
    });
  }

  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: RiderApprovalRequest,
  ): Promise<RiderAnswer> {
    const { runner, audit, reasons, clock, metrics } = this.#options;
    const actor = authorized.session.principalId;
    // The note is judged with the rest of the body, before the version and the state.
    const note = checkedNote(body.note);
    // A refusal for an application that is no longer as the checker read it is counted as it is made (S9.33); the maker-checker refusal below is a rule and is not.
    const stale = staleDecisionOf(metrics, 'RIDER_DECISION');
    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      // The rider's lock, taken in the caller's own context: the approver's policies admit the riders of its hubs, so a rider that is not shown is no row and no lock, as one that does not exist.
      const locked = await tx.execute(
        sql`select id from rider_identity where id = ${id}::uuid for no key update`,
      );
      if (locked.rows.length === 0) throw ApiException.of(ErrorCode.NotFound, 'Not found');
      // The officer's own session, judged again now that the last lock is held and before anything of the application is read or decided (review of 6 December 2026, finding 2): `mutate` judged it once, before the wait for this lock, and the
      // wait can be made by the very act that ends it (another officer's suspension of this one commits meanwhile and ends their sessions in the same transaction). A decision on the authority of a session that had ended is refused as the session it is.
      await runner.requireLiveSession(authorized, handle);
      // The record as it stands under the lock: a statement of its own, whose snapshot is taken after any wait for the lock.
      const before = await readRiderDetail(handle, authorized, id);
      requireRiderVersion(ifMatch, before.etag, stale);
      if (before.row.status !== 'PENDING_APPROVAL') {
        throw stale('Only a rider awaiting approval can be approved or rejected');
      }
      const reason = body.approved
        ? undefined
        : await validated(reasons, handle, {
            reasonCode: body.reason_code,
            operationId: OPERATION_APPROVE,
            branch: 'APPROVAL_REJECTED',
            ...(note === undefined ? {} : { note }),
          });
      // The maker-checker rule is the last refusal (permission-enforcement.md section 5.1). A Platform Admin needs no second person (the Product Owner's decision of 25 October 2026): the exemption is the tier of the grant
      // that authorizes this act, read from the session's snapshot, and never a role's name. Migration 0158 holds the same rule in the table for every other writer.
      if (before.row.created_by === actor && !meetsTier(authorized.grant?.tier ?? null, 'P')) {
        throw ApiException.of(
          ErrorCode.SelfApprovalForbidden,
          'Only a Platform Admin approves or rejects a rider they made; any other maker needs someone else to decide it',
        );
      }

      const next = body.approved ? 'ACTIVE' : 'REJECTED';
      const decided = await tx.execute(sql`
        update rider_identity
           set status = ${next}, approved_by = ${actor}::uuid, decided_at = ${clock.now().toISOString()}::timestamptz,
               decision_reason_code = ${reason?.code ?? null}
         where id = ${id}::uuid and status = 'PENDING_APPROVAL'`);
      if (decided.rowCount !== 1) throw stale('The rider is no longer awaiting approval');

      await audit.write(handle, {
        code: body.approved ? 'staff.rider.approved' : 'staff.rider.rejected',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'RiderIdentity', id },
        responsibleHubId: before.row.primary_hub_id,
        previousState: 'PENDING_APPROVAL',
        resultingState: next,
        ...(reason === undefined ? {} : { reason: { code: reason.code, label: reason.label } }),
        // The note is kept once, on the event of the decision itself (a rejection's explanation, an approval's optional one).
        ...(note === undefined ? {} : { note }),
        beforeAfter: {
          status: { before: 'PENDING_APPROVAL', after: next },
          approved_by: { before: null, after: actor },
        },
        relatedIds: { created_by: before.row.created_by, approved_by: actor },
      });
      // Nothing is issued: no PIN, device, session, grant or message. The answer is the record as it now stands.
      const after = await readRiderDetail(handle, authorized, id);
      return { detail: after.detail, etag: after.etag };
    });
  }

  /**
   * A stored answer as the caller may be shown it now. **A retry is a read of the record as well as a creation**: the first answer was built for the authority the caller held then, and it is stored whole so that a retry gets the same record (and the same ETag, which is the digest of the whole
   * record and says nothing of what it hides). The application is the checker's to read (`mayReadApplication`: the grant of the approval, reaching the rider's hub), so a caller who still makes riders at the hub and no longer decides them is not shown it by a retry, as no read would show it
   * them. A caller whose authority is unchanged is answered exactly as before. Nothing is made and nothing is written either way.
   */
  #asShownNow(authorized: AuthorizedRequest, stored: RiderAnswer): RiderAnswer {
    const { application, ...visible } = stored.detail;
    if (application === undefined) return stored;
    if (mayReadApplication(authorized, stored.detail.rider.primary_hub_id)) return stored;
    return { detail: visible, etag: stored.etag };
  }

  #requireHubInScope(authorized: AuthorizedRequest, hub: string): void {
    if (!scopeIncludesHub(authorized.scope, hub)) {
      throw ApiException.of(ErrorCode.HubScopeViolation, 'The hub is outside your hubs');
    }
  }
}

/**
 * What the table said about a creation, as the contract says it: a number held (by a rider that is not rejected, which the unique index refuses, or by an ad-hoc sender, which the trigger of migration 0159 refuses with the reason and
 * the rule it gives) is `VALIDATION_FAILED` on the phone, **the same answer for both, so that the refusal never says who holds it**; a hub that does not exist is one on the hub. Anything else is not this function's, and `undefined`
 * says so.
 */
function translated(error: unknown): ApiException | undefined {
  const server = serverErrorIn(error);
  if (server?.code === '23505' && server.constraint === 'rider_identity_phone_key') {
    return violation('/phone', 'duplicate');
  }
  if (guardReasonIn(error) === 'VALIDATION_FAILED' && guardRuleIn(error) === 'phone_is_a_sender') {
    return violation('/phone', 'duplicate');
  }
  if (server?.code === '23503' && server.constraint === 'rider_identity_primary_hub_fkey') {
    return violation('/primary_hub_id', 'enum');
  }
  return undefined;
}
