import { sql } from 'drizzle-orm';

import { isUuid } from '../../database/transaction-context.js';
import { transactionOf } from '../../database/transaction-handle.js';
import type { TransactionHandle } from '../ports/unit-of-work.port.js';
import type { ResetFacts } from './mfa-reset-state.js';

/**
 * The one rule that says whether a staff identity may be sent the link to a first authenticator (D-09-22, `enrolStaffMfa`;
 * state-machines.md section 18; domain-model.md section 6.8). It is the projection `StaffIdentity.mfa_first_enrolment_state` and, by the
 * same function, the decision the operation makes under the identity's lock, so the screen and the act cannot disagree except by time or
 * a concurrent change. The facts are the ones the reset rule reads (`melarc.staff_reset_facts` for a read, `melarc.staff_locked_facts`
 * under the lock): the person is `ACTIVE`, in a role that signs in without an authenticator (a bundle that is not privileged), has an
 * established password and holds no `ACTIVE` factor. A `PENDING` factor does not stand in the way: it is not MFA, and beginning a first
 * enrolment supersedes it. A suspended person is never sent one: the link could not be used, and the suspension's authority decides
 * when they come back.
 */
export const MFA_FIRST_ENROLMENT_STATES = ['ELIGIBLE', 'NOT_ELIGIBLE'] as const;
export type MfaFirstEnrolmentState = (typeof MFA_FIRST_ENROLMENT_STATES)[number];

export function decideMfaFirstEnrolmentState(
  facts: Pick<ResetFacts, 'status' | 'privileged' | 'hasCredential' | 'hasActiveFactor'>,
): MfaFirstEnrolmentState {
  return facts.status === 'ACTIVE' &&
    !facts.privileged &&
    facts.hasCredential &&
    !facts.hasActiveFactor
    ? 'ELIGIBLE'
    : 'NOT_ELIGIBLE';
}

/** Whether the locked person's own link is still usable: the act then coalesces. */
export interface FirstEnrolmentLinkFacts {
  readonly hasUsableLink: boolean;
}

/**
 * The fact of coalescing, read by `enrolStaffMfa` **after it holds the person's lock**, in its own context under its key: the arms of
 * migration 0185 show it the locked person's `MFA_FIRST_ENROLMENT` grants and nothing else, judged on the database's clock. A usable link
 * is `PENDING` and not past its end. A link's message is issued with the link's own lifetime and serves no link that has ended, so a
 * message cannot outlast its link and needs no fact of its own (the reset's second fact, a pending delivery, is read through its definer
 * function, `melarc.staff_locked_facts`, and stays the reset's: the API's login reads no job's kind or deadline).
 */
export async function loadFirstEnrolmentLinkFacts(
  handle: TransactionHandle,
  id: string,
): Promise<FirstEnrolmentLinkFacts> {
  if (!isUuid(id)) throw new TypeError('A staff identity is named by its id (a UUID)');
  const result = await transactionOf(handle).execute(sql`
    select exists (select 1 from setup_grant as g
                    where g.principal_type = 'STAFF' and g.principal_id = ${id.toLowerCase()}::uuid
                      and g.purpose = 'MFA_FIRST_ENROLMENT' and g.state = 'PENDING' and g.expires_at > clock_timestamp())
             as has_usable_link`);
  const row = result.rows[0] as { readonly has_usable_link: boolean } | undefined;
  return { hasUsableLink: row?.has_usable_link === true };
}
