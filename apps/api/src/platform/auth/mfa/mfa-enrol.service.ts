import { ApiException } from '../../http/api-exception.js';
import { ErrorCode } from '../../http/error-codes.js';
import { DeliveryNotQueueableError } from '../../delivery/delivery-errors.js';
import {
  ReasonRefusedError,
  type ReasonValidator,
  type ValidatedReason,
} from '../../settings/reason-validator.js';
import type { AuditWriter } from '../ports/audit-writer.port.js';
import type { TransactionHandle } from '../ports/unit-of-work.port.js';
import type { IssuedGrant, SetupGrantStore } from '../setup-grants/setup-grant-store.js';
import {
  decideMfaFirstEnrolmentState,
  loadFirstEnrolmentLinkFacts,
  type FirstEnrolmentLinkFacts,
} from './mfa-first-enrolment-state.js';
import type { ResetFacts } from './mfa-reset-state.js';

/** The person the link is sent to: the identity, the address it goes to (the work email, never anything a request says) and its hub. */
export interface MfaEnrolTarget {
  readonly id: string;
  /** The verified work email as the approval accepted it, trimmed. The link is delivered here and nowhere else. */
  readonly workEmail: string;
  readonly hubId: string | null;
}

export interface MfaEnrolInput {
  /** The officer who acts: the transaction's own principal (a Senior Ops or a Platform Admin). */
  readonly actor: string;
  readonly target: MfaEnrolTarget;
  /** The facts read under the identity's lock, in this transaction (`melarc.staff_locked_facts`). */
  readonly facts: ResetFacts;
  /** What the client sent as the reason. */
  readonly reasonCode: unknown;
  /** The note the client sent, already checked by the operation: judged against the reason, and kept on `auth.mfa.enrolment_sent`. */
  readonly note?: string;
}

export interface MfaEnrolOutcome {
  readonly issued: boolean;
  readonly coalesced: boolean;
  /** The expiry of the link that is usable now, new or existing; null where none is known. Never the link itself. */
  readonly grantExpiresAt: Date | null;
}

export interface MfaEnrolServiceOptions {
  readonly grants: Pick<SetupGrantStore, 'issue' | 'findPendingOf'>;
  readonly audit: AuditWriter;
  readonly reasons: Pick<ReasonValidator, 'validate'>;
  /** The Ops origin's link for the first authenticator's page, with the token in the fragment (`linkTemplates`, `/setup/authenticator`). */
  readonly enrolmentLink: (token: string) => string;
  /** The fact of coalescing, read under the act's key after the lock; the default reads it (`loadFirstEnrolmentLinkFacts`). */
  readonly linkFacts?: (handle: TransactionHandle, id: string) => Promise<FirstEnrolmentLinkFacts>;
}

const PURPOSE = 'MFA_FIRST_ENROLMENT';

/**
 * The effects of `enrolStaffMfa` (D-09-22, the Product Owner's decision of 6 December 2026 and his approval of the design on 8 December
 * 2026; state-machines.md sections 18 and 19), run in the transaction of the operation, under the person's lock, in the officer's own
 * staff context under the key `staff.mfa.enrol` (migration 0185 admits exactly these writes to that key). The operation (`src/staff`) has
 * locked the person, read the facts and compared the caller's `If-Match`; this decides and acts:
 *
 * 1. **One's own account** is `STATE_CONFLICT` with the rule `act_on_oneself` (an officer holds an authenticator already, so the rule
 *    below would refuse it too; the rule says why).
 * 2. **Eligibility by the one rule the read projects** (`decideMfaFirstEnrolmentState`): a person who is not `ACTIVE`, whose role needs an
 *    authenticator, who has no password, or who holds an `ACTIVE` factor is `STATE_CONFLICT`.
 * 3. **The reason** of the act's own domain: an empty one is `REASON_REQUIRED`, an unknown, retired or foreign one `REASON_NOT_ACTIVE`.
 * 4. **Coalescing**: while the person's link is usable (`PENDING`, not past its end), nothing is issued; the call returns that link's
 *    expiry and writes `auth.mfa.enrolment_sent` with `COALESCED` and no diff. A link that has run out is ended `EXPIRED` by the next issue.
 * 5. **Otherwise** one `MFA_FIRST_ENROLMENT` grant is queued to the work email, superseding a pending link of the same purpose, which it
 *    names. **It creates no factor, ends no session and changes no role**; the link, a seed or a QR is never returned.
 *
 * A message that cannot be queued rolls the whole act back (`CREDENTIAL_DELIVERY_FAILED`); a write the ledger cannot take does too.
 */
export class MfaEnrolService {
  readonly #options: MfaEnrolServiceOptions;

  constructor(options: MfaEnrolServiceOptions) {
    this.#options = options;
  }

  async enrol(handle: TransactionHandle, input: MfaEnrolInput): Promise<MfaEnrolOutcome> {
    const { grants, audit, reasons, linkFacts = loadFirstEnrolmentLinkFacts } = this.#options;
    const { actor, target, facts } = input;
    const principal = { type: 'STAFF', id: target.id } as const;

    if (target.id.toLowerCase() === actor.toLowerCase()) {
      throw ApiException.of(
        ErrorCode.StateConflict,
        'Nobody sends the link to a first authenticator to their own account',
        { rule: 'act_on_oneself' },
      );
    }
    if (decideMfaFirstEnrolmentState(facts) === 'NOT_ELIGIBLE') {
      throw ApiException.of(
        ErrorCode.StateConflict,
        'That person cannot be sent the link to a first authenticator as they stand',
      );
    }
    const reason = await this.#reason(reasons, handle, input.reasonCode, input.note);

    const link = await linkFacts(handle, target.id);
    if (link.hasUsableLink) {
      const existing = (await grants.findPendingOf(handle, principal, [PURPOSE])).at(-1);
      await audit.write(handle, {
        code: 'auth.mfa.enrolment_sent',
        enhanced: true,
        outcome: 'SUCCEEDED',
        object: { type: 'StaffIdentity', id: target.id },
        ...(target.hubId === null ? {} : { responsibleHubId: target.hubId }),
        resultingState: 'COALESCED',
        reason: { code: reason.code, label: reason.label },
        ...(input.note === undefined ? {} : { note: input.note }),
        relatedIds: {
          ...(existing === undefined ? {} : { existing_grant_id: existing.id }),
          superseded_grant_ids: [],
        },
      });
      return { issued: false, coalesced: true, grantExpiresAt: existing?.expiresAt ?? null };
    }

    const issued = await this.#issue(handle, actor, target);
    const superseded = issued.supersededGrantId === null ? [] : [issued.supersededGrantId];
    for (const id of superseded) {
      await audit.write(handle, {
        code: 'auth.setup_grant.superseded',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'SetupGrant', id },
        previousState: 'PENDING',
        resultingState: 'SUPERSEDED',
        relatedIds: { principal_id: target.id, superseded_by: issued.grant.id },
        detail: { principal_type: 'STAFF' },
      });
    }
    await audit.write(handle, {
      code: 'auth.mfa.enrolment_sent',
      enhanced: true,
      outcome: 'SUCCEEDED',
      object: { type: 'StaffIdentity', id: target.id },
      ...(target.hubId === null ? {} : { responsibleHubId: target.hubId }),
      resultingState: 'ISSUED',
      reason: { code: reason.code, label: reason.label },
      ...(input.note === undefined ? {} : { note: input.note }),
      relatedIds: { new_grant_id: issued.grant.id, superseded_grant_ids: superseded },
      beforeAfter: {
        enrolment_grant: { before: 'NONE', after: 'PENDING' },
        ...(superseded.length === 0
          ? {}
          : { superseded_grants: { before: 'PENDING', after: 'SUPERSEDED' } }),
      },
    });
    return { issued: true, coalesced: false, grantExpiresAt: issued.grant.expiresAt };
  }

  async #reason(
    reasons: Pick<ReasonValidator, 'validate'>,
    handle: TransactionHandle,
    reasonCode: unknown,
    note?: string,
  ): Promise<ValidatedReason> {
    try {
      return await reasons.validate(handle, {
        reasonCode,
        operationId: 'enrolStaffMfa',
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

  /** Issues the `MFA_FIRST_ENROLMENT` grant and queues its message to the work email; a message that cannot be queued fails the act. */
  async #issue(
    handle: TransactionHandle,
    actor: string,
    target: MfaEnrolTarget,
  ): Promise<IssuedGrant> {
    const { grants, audit, enrolmentLink } = this.#options;
    let issued: IssuedGrant;
    try {
      issued = await grants.issue(handle, {
        principal: { type: 'STAFF', id: target.id },
        purpose: PURPOSE,
        issuedBy: actor,
        delivery: {
          kind: 'MFA_FIRST_ENROLMENT',
          channel: 'EMAIL',
          destination: target.workEmail,
          link: enrolmentLink,
        },
      });
    } catch (error) {
      if (error instanceof DeliveryNotQueueableError) {
        throw ApiException.of(
          ErrorCode.CredentialDeliveryFailed,
          'The link to a first authenticator could not be queued for delivery',
        );
      }
      throw error;
    }
    await audit.write(handle, {
      code: 'auth.setup_grant.issued',
      enhanced: false,
      outcome: 'SUCCEEDED',
      object: { type: 'SetupGrant', id: issued.grant.id },
      relatedIds: { principal_id: target.id, issued_by: actor },
      detail: { purpose: PURPOSE, channel: 'EMAIL', principal_type: 'STAFF' },
    });
    return issued;
  }
}
