import type { MfaEnrolService } from '../platform/auth/mfa/mfa-enrol.service.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { lockStaffIdentity, requireVersion } from './staff-locked-identity.js';
import { checkedNote } from './staff-note.js';

/** The answer of the act (`MfaEnrolResult`): whether a link was queued and when it ends, never the link, a seed or a QR. */
export interface MfaEnrolView {
  readonly enrolment_grant_issued: boolean;
  readonly coalesced: boolean;
  readonly grant_expires_at: string | null;
}

export interface StaffMfaEnrolOptions {
  readonly runner: Pick<OperationRunner, 'mutate' | 'requireLiveSession' | 'requireTargetTier'>;
  readonly enrol: Pick<MfaEnrolService, 'enrol'>;
}

/**
 * `enrolStaffMfa` (D-09-22; `staff.mfa.enrol`: a Senior Ops for a person of its own hub, a Platform Admin for any): the operation on the
 * staff side of the line. It runs through `OperationRunner.mutate` in the officer's own context, takes **the person's lock** and reads the
 * facts under it (`melarc.staff_locked_facts`), judges the officer's own session again and the tier the person's bundle needs on the
 * record as it now is (the newer acts' order: after the last lock, before anything of the person is acted on), compares the caller's
 * `If-Match` with the ETag recomputed from the facts, and hands the rest to the platform's service: one's own account, the eligibility,
 * the reason, the coalescing and the link. The person is named in the path; its scope and existence were answered before the body was read.
 */
export class StaffMfaEnrol {
  readonly #options: StaffMfaEnrolOptions;

  constructor(options: StaffMfaEnrolOptions) {
    this.#options = options;
  }

  async enrol(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: { readonly reason_code: string; readonly note?: string },
  ): Promise<MfaEnrolView> {
    const { runner, enrol } = this.#options;
    // The note is judged with the rest of the body, before the version and the state.
    const note = checkedNote(body.note);
    return runner.mutate(authorized, correlationId, async (handle) => {
      const locked = await lockStaffIdentity(handle, id);
      await runner.requireLiveSession(authorized, handle);
      await runner.requireTargetTier(authorized, handle);
      requireVersion(ifMatch, locked.etag);
      const outcome = await enrol.enrol(handle, {
        actor: authorized.session.principalId,
        target: {
          id: locked.row.id,
          workEmail: locked.row.work_email.trim(),
          hubId: locked.row.primary_hub_id,
        },
        facts: locked.facts,
        reasonCode: body.reason_code,
        ...(note === undefined ? {} : { note }),
      });
      return {
        enrolment_grant_issued: outcome.issued,
        coalesced: outcome.coalesced,
        grant_expires_at:
          outcome.grantExpiresAt === null ? null : outcome.grantExpiresAt.toISOString(),
      };
    });
  }
}
