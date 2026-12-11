import { ApiException } from '../../http/api-exception.js';
import { ErrorCode } from '../../http/error-codes.js';
import { runAdmitted } from '../../limiter/run-admitted.js';
import type { SecurityContext } from '../../database/transaction-context.js';
import type { SettingsReader } from '../../settings/settings-reader.js';
import { normalisePresentedCredential } from '../credentials/credential-rule.js';
import type { AuditWriter } from '../ports/audit-writer.port.js';
import type { HashAdmission } from '../ports/hash-admission.port.js';
import type { Hasher } from '../ports/hasher.port.js';
import type {
  IdentityDirectory,
  LockoutPolicy,
  PrincipalRef,
} from '../ports/identity-directory.port.js';
import type { TransactionHandle, UnitOfWork } from '../ports/unit-of-work.port.js';

/** The settings of the lockout, the sign-in's own: a wrong password here counts toward the same lock (SECURITY_DESIGN.md §13.4b). */
const MAX_ATTEMPTS_SETTING = 'signin_max_attempts';
const LOCKOUT_MINUTES_SETTING = 'signin_lockout_minutes';

/** The one answer to every refusal of the password, whatever the reason: nothing in it says which, and a lock is never announced. */
export const passwordNotAccepted = (): ApiException =>
  ApiException.of(ErrorCode.InvalidCredentials, 'The password is not correct');

/**
 * What one check of a known person's current password found, judged in one hash slot: the password is the person's (`CORRECT`, with the
 * credential generation it was proved against, and the replacement hash where the stored one may be upgraded); it is not (`WRONG`, with
 * the lockout policy the count needs); the credential is locked now (`LOCKED`, a dummy derivation run); it was never examined because it
 * is longer than any password can be (`OVERLONG`, nothing derived and nothing counted, as sign-in does); or the person can no longer be
 * proved at all (`UNREACHABLE`: not `ACTIVE`, or no credential), which the caller answers as its own refusal.
 */
export type PasswordVerdict =
  | {
      readonly kind: 'CORRECT';
      readonly generation: number;
      readonly verifiedHash: string;
      readonly rehashed: string | null;
    }
  | { readonly kind: 'WRONG'; readonly generation: number; readonly policy: LockoutPolicy }
  | { readonly kind: 'LOCKED' }
  | { readonly kind: 'OVERLONG' }
  | { readonly kind: 'UNREACHABLE' };

export interface StaffPasswordCheckOptions {
  readonly unitOfWork: UnitOfWork;
  readonly directory: IdentityDirectory;
  readonly hasher: Hasher;
  readonly hashAdmission: HashAdmission;
  readonly settings: Pick<SettingsReader, 'integer'>;
  readonly audit: AuditWriter;
}

/**
 * **The current password of a person an act already knows**, checked as the staff sign-in checks it (D-09-22: a first authenticator is begun
 * with the link and the person's password). It is made of the sign-in's parts and keeps its order of work (`staff-sign-in.service.ts`): the
 * bound of the presented password (an over-long one is never derived); **a hash slot before anything that depends on the person** (none free
 * is `RATE_LIMITED`, verified by nothing and counted nowhere); one short read under the `authentication` capability (the person, the two
 * settings of the lock, whether the credential is locked now, and the hash, only for a person it can reach); then **exactly one derivation**,
 * against the real hash, or against the dummy for a locked or vanished credential. **A wrong password counts toward the sign-in's lock** by
 * the directory's one atomic update, and the count commits before the refusal is answered (`commitThenRefuse`, the caller's). The sign-in
 * itself is not changed: this is a second caller of the same ports, kept apart on a security path.
 */
export class StaffPasswordCheck {
  readonly #options: StaffPasswordCheckOptions;

  constructor(options: StaffPasswordCheckOptions) {
    this.#options = options;
  }

  async examine(
    context: SecurityContext,
    ref: PrincipalRef,
    password: string,
  ): Promise<PasswordVerdict> {
    const presented = normalisePresentedCredential(password);
    if (!presented.ok) return { kind: 'OVERLONG' };
    const slot = await runAdmitted(this.#options.hashAdmission, () =>
      this.#examine(context, ref, presented.credential),
    );
    if (!slot.admitted) throw ApiException.of(ErrorCode.RateLimited, 'Too many requests');
    return slot.value;
  }

  async #examine(
    context: SecurityContext,
    ref: PrincipalRef,
    credential: string,
  ): Promise<PasswordVerdict> {
    const { unitOfWork, directory, hasher, settings } = this.#options;
    const found = await unitOfWork.run(context, async (transaction) => {
      const identity = await directory.readIdentity(transaction, ref);
      const policy: LockoutPolicy = {
        maxAttempts: await settings.integer(transaction, MAX_ATTEMPTS_SETTING),
        lockoutMinutes: await settings.integer(transaction, LOCKOUT_MINUTES_SETTING),
      };
      const reachable =
        identity !== null && identity.status === 'ACTIVE' && identity.credentialGeneration > 0;
      const locked = reachable && (await directory.isCredentialLocked(transaction, ref));
      const hash =
        reachable && !locked ? await directory.readCredentialHash(transaction, ref) : null;
      return { generation: identity?.credentialGeneration ?? 0, policy, reachable, locked, hash };
    });

    if (!found.reachable) {
      await hasher.verifyAgainstDummy('STAFF_PASSWORD', credential);
      return { kind: 'UNREACHABLE' };
    }
    if (found.locked) {
      await hasher.verifyAgainstDummy('STAFF_PASSWORD', credential);
      return { kind: 'LOCKED' };
    }
    if (found.hash === null) {
      // The credential went between the two reads: there is nothing it could be proved against.
      await hasher.verifyAgainstDummy('STAFF_PASSWORD', credential);
      return { kind: 'UNREACHABLE' };
    }
    const verdict = await hasher.verify('STAFF_PASSWORD', credential, found.hash);
    if (!verdict.matches)
      return { kind: 'WRONG', generation: found.generation, policy: found.policy };
    // The hasher alone says whether the stored hash may be replaced, and it only ever moves forward.
    const rehashed = verdict.needsRehash ? await hasher.hash('STAFF_PASSWORD', credential) : null;
    return { kind: 'CORRECT', generation: found.generation, verifiedHash: found.hash, rehashed };
  }

  /**
   * The bookkeeping of a refusal, in a transaction the caller commits before it answers: a wrong password is counted (and the lock it may set
   * is written once, by the update that set it); a locked credential, or a password of a credential replaced meanwhile, counts nothing. Each
   * writes `auth.mfa.first_enrolment_refused` with its cause, never the password.
   */
  async recordRefusal(
    transaction: TransactionHandle,
    ref: PrincipalRef,
    verdict: Extract<PasswordVerdict, { kind: 'WRONG' | 'LOCKED' | 'OVERLONG' }>,
  ): Promise<void> {
    const { directory, audit } = this.#options;
    const refused = (cause: string): Promise<void> =>
      audit.write(transaction, {
        code: 'auth.mfa.first_enrolment_refused',
        enhanced: false,
        outcome: 'REJECTED',
        // No actor: whoever presented the link has proved nothing (as `auth.session.failed` names none); the person is the object.
        object: { type: 'StaffIdentity', id: ref.id },
        detail: { cause, factor: 'PASSWORD' },
      });
    if (verdict.kind === 'LOCKED') return refused('LOCKED_OUT');
    // Never examined, so nothing is counted: it is a password that cannot be right.
    if (verdict.kind === 'OVERLONG') return refused('WRONG_PASSWORD');

    const result = await directory.recordFailedAttempt(
      transaction,
      ref,
      verdict.generation,
      verdict.policy,
    );
    if (!result.counted) {
      return refused(result.reason === 'STALE' ? 'INELIGIBLE_PRINCIPAL' : 'LOCKED_OUT');
    }
    await refused('WRONG_PASSWORD');
    if (result.tipped) {
      await audit.write(transaction, {
        code: 'auth.lockout.applied',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'StaffIdentity', id: ref.id },
        detail: { factor: 'PASSWORD', locked_until: result.lockedUntil.toISOString() },
      });
    }
  }
}
