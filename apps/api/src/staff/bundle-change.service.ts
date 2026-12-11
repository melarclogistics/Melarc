import { sql } from 'drizzle-orm';

import {
  countingFailedRemoval,
  staleDecisionOf,
} from '../platform/auth/identity-administration/identity-administration-metrics.js';
import {
  writesInBatches,
  type AuditEventInput,
  type AuditWriter,
} from '../platform/auth/ports/audit-writer.port.js';
import type { Metrics } from '../platform/auth/ports/metrics.port.js';
import type { SessionStore } from '../platform/auth/ports/session-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { meetsTier } from '../platform/authorization/tier-policy.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import type { ReasonValidator } from '../platform/settings/reason-validator.js';
import { validated } from './staff-identity-administration.service.js';
import { lockStaffIdentity, requireVersion, type LockedIdentity } from './staff-locked-identity.js';
import { checkedNote } from './staff-note.js';

/** What `proposeBundleChange` takes (`BundleChangeProposal`): the bundle proposed and a reason code of the `BUNDLE_CHANGE` domain, and an optional note. **No origin bundle**: the bundle in force is read from the record. */
export interface BundleChangeProposalRequest {
  readonly to_role_bundle_id: string;
  readonly reason_code: string;
  readonly note?: string;
}

/** What `approveBundleChange` takes (`BundleChangeApproval`): the proposal the checker reviewed, the decision and an optional note. **No bundle**: the bundle that takes effect is the one the proposal recorded. */
export interface BundleChangeApprovalRequest {
  readonly bundle_change_id: string;
  readonly approved: boolean;
  readonly note?: string;
}

/** `BundleChange` as the three operations answer it: both bundles and both officers by name, the reason by its code and label, no free text. */
export interface BundleChangeView {
  readonly id: string;
  readonly staff_identity_id: string;
  readonly from_role_bundle_id: string;
  readonly from_role_bundle_name: string;
  readonly to_role_bundle_id: string;
  readonly to_role_bundle_name: string;
  readonly state: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  readonly proposed_by: string;
  readonly proposed_by_name: string;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  readonly reason_code: string;
  readonly reason_label: string;
  readonly proposed_at: string;
  readonly decided_at: string | null;
}

export interface BundleChangeOptions {
  readonly runner: Pick<
    OperationRunner,
    'mutate' | 'read' | 'requireLiveSession' | 'requireTargetTier'
  >;
  readonly audit: AuditWriter;
  /** Ends the live sessions of the person in the transaction of the approval that changes their bundle (`AUTHORITY_CHANGED`). */
  readonly sessions: Pick<SessionStore, 'terminate'>;
  readonly reasons: Pick<ReasonValidator, 'validate'>;
  /**
   * Counts the proposals and decisions refused as stale and the approvals that fail (`identity_decision_conflicts_total`, `identity_access_removals_failed_total`, S9.33); an application composed with no registry counts
   * nothing.
   */
  readonly metrics?: Metrics;
}

/** What `melarc.staff_bundle_changes` (migration 0168) answers, one row for each change. */
interface ChangeRow {
  readonly id: string;
  readonly staff_identity_id: string;
  readonly from_role_bundle_id: string;
  readonly from_role_bundle_name: string;
  readonly to_role_bundle_id: string;
  readonly to_role_bundle_name: string;
  readonly state: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  readonly proposed_by: string;
  readonly proposed_by_name: string;
  readonly approved_by: string | null;
  readonly approved_by_name: string | null;
  readonly reason_code: string;
  readonly reason_label: string;
  readonly proposed_at: Date | string;
  readonly decided_at: Date | string | null;
}

/** What `melarc.staff_standing_facts` answers that the approval judges (migration 0165, restated by 0168 for the key of the approval). */
interface StandingFacts {
  readonly target_is_platform_admin: boolean;
  readonly other_active_platform_admins: number;
}

const isoOf = (moment: Date | string): string => new Date(moment).toISOString();

const viewOf = (row: ChangeRow): BundleChangeView => ({
  id: row.id,
  staff_identity_id: row.staff_identity_id,
  from_role_bundle_id: row.from_role_bundle_id,
  from_role_bundle_name: row.from_role_bundle_name,
  to_role_bundle_id: row.to_role_bundle_id,
  to_role_bundle_name: row.to_role_bundle_name,
  state: row.state,
  proposed_by: row.proposed_by,
  proposed_by_name: row.proposed_by_name,
  approved_by: row.approved_by,
  approved_by_name: row.approved_by_name,
  reason_code: row.reason_code,
  reason_label: row.reason_label,
  proposed_at: isoOf(row.proposed_at),
  decided_at: row.decided_at === null ? null : isoOf(row.decided_at),
});

const UUID_TEXT = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const violation = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'body', pointer, rule }],
  });

/**
 * A refusal by a **rule of the act**: `STATE_CONFLICT` with the rule it names (`details.rule`: a change on one's own account, the last active Platform Admin). It is the platform's rule working and is **never a stale decision**: it is not counted by
 * `identity_decision_conflicts_total`. A refusal because the person or the proposal is no longer as the officer read it is made through `staleDecisionOf` and no other way, so that the refusal and its count are one.
 */
const ruleRefusal = (message: string, rule: string): ApiException =>
  ApiException.of(ErrorCode.StateConflict, message, { rule });

/** An identifier the body carries, in the one lower-case form the comparisons use (the contract accepts a UUID in either case, and the database reads them as one). */
function identifierOf(value: unknown, pointer: string): string {
  if (typeof value !== 'string' || !UUID_TEXT.test(value)) throw violation(pointer, 'format');
  return value.toLowerCase();
}

/** The words of the end of a session, as the audit snapshots them. */
const AUTHORITY_CHANGED_LABEL = 'Authority changed';

/**
 * The three operations of a staff member's bundle change (SLICE-009, Milestone D, S9.28; `proposeBundleChange`, `approveBundleChange`, `listStaffBundleChanges`; state-machines.md section 28; staff-administration.md section 5.2; permissions.md sections 6 and 7; the Product Owner's decision D-09-09
 * of 5 December 2026; migrations 0167 and 0168 state the mechanism). A proposal and a decision run through `OperationRunner.mutate` in the caller's own staff context under the key of the act (the shared policy locks first, the session judged again under them), **under the identity's lock** (the lock a
 * sign-in, a recovery and a standing act take) and **on the version the caller read** (`If-Match`); the history is a read.
 *
 * - **The order of refusal is the contract's** (permission-enforcement.md section 5.1): the guard has answered the key, the tier (for a decision: a Platform Admin where either bundle is privileged, `INSUFFICIENT_AUTHORITY`), the person's scope (`HUB_SCOPE_VIOLATION`, `NOT_FOUND`) and the schema before this
 *   runs. Here, for a proposal, before the person is read: the reason (`REASON_REQUIRED`, `REASON_NOT_ACTIVE`) and the bundle (`VALIDATION_FAILED`); then, under the person's lock, the live session, the version, the status, **the person is not the caller** (`act_on_oneself`, D-09-21, decided 6 December 2026), the one open proposal,
 *   the bundle in force, **and an authenticator where the role proposed needs one** (`authenticator_required`, D-09-22: a role that needs an authenticator is given only to a person who holds a proven one). For a decision, under both locks: the live session, the tier again, the version, the status, **the person is not the caller**, **the proposal named is the person's open one** and the bundle in force is still the one it recorded (`STATE_CONFLICT`, nothing written), **the authenticator the role needs, as the person is now** (`authenticator_required`), the last active
 *   administrator, and **the maker-checker rule last** (`SELF_APPROVAL_FORBIDDEN`, unless the approving grant is at tier P).
 * - **A decision takes the lock on the set of administrators first**, before the identity's lock, as a suspension and an offboarding do (migration 0168): a demotion of one administrator and the suspension or offboarding of another are decided one way, and the officer's own session is judged again after the
 *   last lock, so that a decision made on authority that has ended in the meantime changes nothing and writes no event.
 * - **An approval is atomic**: the decision, the person's new bundle, the end of their sessions (`AUTHORITY_CHANGED`) and every audit event commit together or not at all, and a retry cannot apply it twice (the proposal is decided and the person's version has moved). A refusal changes nothing else.
 *   The bundle that takes effect is the one the proposal recorded: **no bundle is accepted from the browser**.
 * - **Free text lives on the audit events, never on the row** (the notes of a proposal and of a decision); the history carries a code and a label.
 * - **What the acts count** (S9.33; OBSERVABILITY_AND_RECOVERY.md section 4.3f): **every `STATE_CONFLICT` without a rule is a stale decision** (the version has moved, the person is no longer active, a change is already open, the proposal is no longer the open one or the person no longer holds the bundle it was made
 *   against) and is counted under the act (`identity_decision_conflicts_total`, `BUNDLE_PROPOSAL`, `BUNDLE_DECISION`), because it is made through `staleDecisionOf` and no other way; **a refusal by a rule** (`ruleRefusal`: a change on one's own account, the last active administrator) and the maker-checker refusal
 *   are not; and **an approval that fails operationally** (an error that is not a refusal, so that the transaction rolled back and the person keeps the authority they were to lose) is counted once and rethrown unchanged (`identity_access_removals_failed_total`, `BUNDLE_DECISION`). A rejection ends nothing and counts no such failure.
 */
export class BundleChanges {
  readonly #options: BundleChangeOptions;

  constructor(options: BundleChangeOptions) {
    this.#options = options;
  }

  async propose(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: BundleChangeProposalRequest,
  ): Promise<BundleChangeView> {
    const to = identifierOf(body.to_role_bundle_id, '/to_role_bundle_id');
    const note = checkedNote(body.note);
    const { runner, audit, reasons, metrics } = this.#options;
    const actor = authorized.session.principalId;
    const stale = staleDecisionOf(metrics, 'BUNDLE_PROPOSAL');

    return runner.mutate(authorized, correlationId, async (handle) => {
      // Before the person is read: the reason (a missing one reads nothing) and the bundle named, which must be one the maker's form lists.
      const reason = await validated(reasons, handle, {
        reasonCode: body.reason_code,
        operationId: 'proposeBundleChange',
        ...(note === undefined ? {} : { note }),
      });
      await this.#requireAssignable(handle, to);

      const locked = await lockStaffIdentity(handle, id);
      await runner.requireLiveSession(authorized, handle);
      requireVersion(ifMatch, locked.etag, stale);
      if (locked.row.status !== 'ACTIVE') {
        throw stale('Only a person who is active has a bundle change proposed');
      }
      if (locked.row.role_bundle_id.toLowerCase() === to) {
        throw violation('/to_role_bundle_id', 'not_the_bundle_in_force');
      }
      this.#refuseOneself(authorized, locked);
      if (await this.#openProposalOf(handle, locked.row.id)) {
        throw stale('A bundle change is already proposed for this person');
      }
      await this.#requireAuthenticatorForRole(handle, locked, to);

      const written = await transactionOf(handle).execute(sql`
        insert into bundle_change (staff_identity_id, from_role_bundle_id, to_role_bundle_id, proposed_by, reason_code)
        values (${locked.row.id}::uuid, ${locked.row.role_bundle_id}::uuid, ${to}::uuid, ${actor}::uuid, ${reason.code})
        returning id`);
      const changeId = (written.rows[0] as { id: string } | undefined)?.id;
      if (changeId === undefined) throw new Error('The bundle change was not written');
      const change = await this.#changeOf(handle, locked.row.id, changeId);

      await audit.write(handle, {
        code: 'permission.bundle.assign_requested',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'BundleChange', id: change.id },
        ...(locked.row.primary_hub_id === null
          ? {}
          : { responsibleHubId: locked.row.primary_hub_id }),
        resultingState: 'PROPOSED',
        reason: { code: reason.code, label: reason.label },
        ...(note === undefined ? {} : { note }),
        relatedIds: { staff_identity_id: locked.row.id },
        detail: {
          from_role_bundle: change.from_role_bundle_name,
          to_role_bundle: change.to_role_bundle_name,
        },
      });
      return viewOf(change);
    });
  }

  async decide(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    ifMatch: string | undefined,
    body: BundleChangeApprovalRequest,
  ): Promise<BundleChangeView> {
    const changeId = identifierOf(body.bundle_change_id, '/bundle_change_id');
    if (typeof body.approved !== 'boolean') throw violation('/approved', 'type');
    const note = checkedNote(body.note);
    const { runner, audit, metrics } = this.#options;
    const actor = authorized.session.principalId;
    const stale = staleDecisionOf(metrics, 'BUNDLE_DECISION');

    // An approval ends every session of the person, and its failure is counted; a rejection ends nothing.
    return countingFailedRemoval(metrics, 'BUNDLE_DECISION', body.approved, () =>
      runner.mutate(authorized, correlationId, async (handle) => {
        // The lock on the set of administrators first, before the identity's lock: the order of every act that can reduce the set (migration 0168).
        await this.#holdAdministrators(handle);
        const locked = await lockStaffIdentity(handle, id);
        // The officer's own session and the tier the bundles need are judged again on what is true now, after the last lock and before anything of the person's change is read or written.
        await runner.requireLiveSession(authorized, handle);
        await runner.requireTargetTier(authorized, handle);
        requireVersion(ifMatch, locked.etag, stale);
        if (locked.row.status !== 'ACTIVE') {
          throw stale('Only a person who is active has a bundle change decided');
        }
        this.#refuseOneself(authorized, locked);

        const open = await this.#openProposalOf(handle, locked.row.id);
        if (open?.id.toLowerCase() !== changeId) {
          throw stale('That proposal is no longer the open one of this person');
        }
        if (open.from_role_bundle_id.toLowerCase() !== locked.row.role_bundle_id.toLowerCase()) {
          throw stale('The person no longer holds the bundle the proposal was made against');
        }

        // A role that needs an authenticator is assigned only to a person who holds one **now**: the proposal may be old, and the authenticator it was made with may be gone. A rejection assigns nothing and needs none.
        if (body.approved) {
          await this.#requireAuthenticatorForRole(handle, locked, open.to_role_bundle_id);
          await this.#refuseLastAdministrator(handle, locked, open.to_role_bundle_id);
        }
        // The maker-checker rule is the last refusal (step 12). The exemption is the tier of the grant that authorizes this act, read from the session's snapshot, and never a role's name; the table holds the same rule for every other writer.
        if (
          open.proposed_by.toLowerCase() === actor.toLowerCase() &&
          !meetsTier(authorized.grant?.tier ?? null, 'P')
        ) {
          throw ApiException.of(
            ErrorCode.SelfApprovalForbidden,
            'Only a Platform Admin decides a bundle change they proposed; any other proposer needs someone else to decide it',
          );
        }

        const state = body.approved ? 'APPROVED' : 'REJECTED';
        const decided = await transactionOf(handle).execute(sql`
          update bundle_change set state = ${state}, approved_by = ${actor}::uuid
           where id = ${open.id}::uuid and state = 'PROPOSED'`);
        if (decided.rowCount !== 1) {
          throw stale('That proposal is no longer the open one of this person');
        }

        let ended: readonly string[] = [];
        if (body.approved) {
          const moved = await transactionOf(handle).execute(sql`
            update staff_identity set role_bundle_id = ${open.to_role_bundle_id}::uuid
             where id = ${locked.row.id}::uuid and role_bundle_id = ${open.from_role_bundle_id}::uuid and status = 'ACTIVE'`);
          if (moved.rowCount !== 1) {
            throw stale('The person no longer holds the bundle the proposal was made against');
          }
          ended = await this.#endSessions(handle, locked, open.id, open.from_role_bundle_id);
        }
        const change = await this.#changeOf(handle, locked.row.id, open.id);

        if (body.approved) {
          await audit.write(handle, {
            code: 'permission.bundle.assigned',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'BundleChange', id: change.id },
            ...(locked.row.primary_hub_id === null
              ? {}
              : { responsibleHubId: locked.row.primary_hub_id }),
            previousState: 'PROPOSED',
            resultingState: 'APPROVED',
            reason: { code: change.reason_code, label: change.reason_label },
            ...(note === undefined ? {} : { note }),
            // The moment authority changes hands: both bundles by name (audit.md section 5.6), and both actors (the two are one identity where a Platform Admin decided what they proposed).
            beforeAfter: {
              role_bundle: {
                before: change.from_role_bundle_name,
                after: change.to_role_bundle_name,
              },
            },
            relatedIds: {
              staff_identity_id: locked.row.id,
              proposed_by: change.proposed_by,
              approved_by: actor,
            },
            // What ended is counted, never listed (a staff member's sessions have no cap): each session has an event of its own.
            detail: { ended_sessions: ended.length },
          });
        } else {
          await audit.write(handle, {
            code: 'permission.bundle.change_refused',
            enhanced: true,
            outcome: 'SUCCEEDED',
            object: { type: 'BundleChange', id: change.id },
            ...(locked.row.primary_hub_id === null
              ? {}
              : { responsibleHubId: locked.row.primary_hub_id }),
            previousState: 'PROPOSED',
            resultingState: 'REJECTED',
            reason: { code: change.reason_code, label: change.reason_label },
            ...(note === undefined ? {} : { note }),
            beforeAfter: { state: { before: 'PROPOSED', after: 'REJECTED' } },
            relatedIds: {
              staff_identity_id: locked.row.id,
              proposed_by: change.proposed_by,
              approved_by: actor,
            },
          });
        }
        return viewOf(change);
      }),
    );
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
  ): Promise<{ readonly items: readonly BundleChangeView[] }> {
    return this.#options.runner.read(authorized, correlationId, async (handle) => {
      const answered = await transactionOf(handle).execute(
        sql`select * from melarc.staff_bundle_changes(${id}::uuid)`,
      );
      return { items: (answered.rows as unknown as ChangeRow[]).map(viewOf) };
    });
  }

  /** The lock on the set of administrators, taken before the identity's lock by the three acts that can reduce it (migration 0168). */
  async #holdAdministrators(handle: TransactionHandle): Promise<void> {
    await transactionOf(handle).execute(sql`select melarc.hold_administrator_set()`);
  }

  /**
   * Nobody proposes or decides a change on their own account (D-09-21, decided 6 December 2026: the specifications say nothing of a self-promotion, and the Product Owner kept it refused). **The record is the one the identity's lock returned, so its identifier is the database's own** whatever spelling the route used; the signed-in
   * person's is put in the same form, so that the rule is about the account and never about the text of the address. The table holds the same refusal for every other writer.
   */
  #refuseOneself(authorized: AuthorizedRequest, locked: LockedIdentity): void {
    if (locked.row.id.toLowerCase() === authorized.session.principalId.toLowerCase()) {
      throw ruleRefusal(
        'Nobody proposes or decides a bundle change on their own account',
        'act_on_oneself',
      );
    }
  }

  /**
   * **A role that needs an authenticator is given only to a person who already holds a proven one** (the review of 6 December 2026, finding 1; D-09-22, decided 6 December 2026: a later task enrols the first authenticator). A privileged bundle is signed in to with a second step, and the only ways a person comes to hold the factor of that step are the first
   * setup of their credential (which a person who has set a password in an ordinary role has passed), a reset of a factor they hold or were holding (the absence of one is never eligible, GBT-B14) and nothing else: a recovery leaves factors alone. A promotion of a person with no factor would assign the
   * role, end their sessions and leave them with a password that leads to a challenge they cannot complete, and **no administrator able to fix it**. Until the Product Owner decides how an already-credentialed person enrols one, the promotion is refused **before the role changes or a session ends**: at the proposal,
   * so that nobody is asked to decide it, and again at the decision, on the facts read under the identity's lock (the factor may have gone since the proposal). The factor is the one the identity's facts report as `ACTIVE`: a factor created and never proved is no proof. The flag is the bundle's own (never its name),
   * and what the person holds now does not matter: a person who holds a role that needs one and has none cannot be given another that needs one either.
   * The table holds the same rule for the one login that writes the decision (migration 0170).
   */
  async #requireAuthenticatorForRole(
    handle: TransactionHandle,
    locked: LockedIdentity,
    bundleId: string,
  ): Promise<void> {
    if (locked.facts.hasActiveFactor) return;
    const found = await transactionOf(handle).execute(
      sql`select privileged from role_bundle where id = ${bundleId}::uuid`,
    );
    if ((found.rows[0] as { privileged: boolean } | undefined)?.privileged !== true) return;
    throw ruleRefusal(
      'This person has no authenticator set up, and a role that needs one is given only to a person who already has one',
      'authenticator_required',
    );
  }

  /** The bundle proposed is one the maker's form lists: of the `STAFF` audience (never a fixed Rider or Vendor bundle, never one that does not exist). */
  async #requireAssignable(handle: TransactionHandle, bundleId: string): Promise<void> {
    const found = await transactionOf(handle).execute(
      sql`select id from role_bundle where id = ${bundleId}::uuid and audience = 'STAFF'`,
    );
    if (found.rows.length === 0) throw violation('/to_role_bundle_id', 'assignable');
  }

  /** The person's one change in `PROPOSED`, as the key of the act sees it (the person is locked, so none is added or decided while this reads). */
  async #openProposalOf(
    handle: TransactionHandle,
    personId: string,
  ): Promise<
    | {
        readonly id: string;
        readonly from_role_bundle_id: string;
        readonly to_role_bundle_id: string;
        readonly proposed_by: string;
      }
    | undefined
  > {
    const found = await transactionOf(handle).execute(sql`
      select id, from_role_bundle_id, to_role_bundle_id, proposed_by
        from bundle_change where staff_identity_id = ${personId}::uuid and state = 'PROPOSED'`);
    return found.rows[0] as
      | {
          id: string;
          from_role_bundle_id: string;
          to_role_bundle_id: string;
          proposed_by: string;
        }
      | undefined;
  }

  /** One change with its names, as the history reads it, for the answer and the audit event. */
  async #changeOf(
    handle: TransactionHandle,
    personId: string,
    changeId: string,
  ): Promise<ChangeRow> {
    const answered = await transactionOf(handle).execute(
      sql`select * from melarc.staff_bundle_changes(${personId}::uuid, ${changeId}::uuid)`,
    );
    const row = answered.rows[0] as unknown as ChangeRow | undefined;
    if (row === undefined) throw new Error('The bundle change was not found after it was written');
    return row;
  }

  /**
   * **A demotion that removes administrator authority is refused as an offboarding of the last administrator is** (D-09-09 (g)): the person holds a bundle that makes an administrator, the bundle proposed does not, and no other identity is an `ACTIVE` administrator. The definition is the one function
   * (`melarc.is_administrator_bundle`, both authorities of recovery, each at tier P for all hubs) that the standing facts call for the person and the others, asked here for the bundle proposed. The lock on the set was taken first, so the answer is the one for the moment this decision commits.
   */
  async #refuseLastAdministrator(
    handle: TransactionHandle,
    locked: LockedIdentity,
    toBundleId: string,
  ): Promise<void> {
    const facts = await transactionOf(handle).execute(
      sql`select * from melarc.staff_standing_facts(${locked.row.id}::uuid)`,
    );
    const standing = facts.rows[0] as unknown as StandingFacts | undefined;
    if (standing === undefined)
      throw new Error('The standing facts of a locked identity were not answered');
    if (!standing.target_is_platform_admin) return;
    const keeps = await transactionOf(handle).execute(
      sql`select melarc.is_administrator_bundle(${toBundleId}::uuid) as keeps`,
    );
    if ((keeps.rows[0] as { keeps: boolean } | undefined)?.keeps === true) return;
    if (standing.other_active_platform_admins === 0) {
      throw ruleRefusal(
        'This is the last Platform Admin who can sign in: another must be able to sign in before this account is changed to a bundle without it',
        'last_platform_admin',
      );
    }
  }

  /**
   * Ends every live session of the person with `AUTHORITY_CHANGED` and records each as the authority change it is (the existing enhanced event `auth.session.authority_revoked`), one event for each in as few statements as the writer allows. **The event names the bundle the session was issued from** (the
   * bundle in force until this approval) with its revision and reduction floor as they stand, which is the shape the writer holds that event to (audit.md section 5.4: a reduction names the new ones; an approval changes the person's assignment and no bundle's content, so they are unchanged), and the change
   * that ended it.
   */
  async #endSessions(
    handle: TransactionHandle,
    locked: LockedIdentity,
    changeId: string,
    fromBundleId: string,
  ): Promise<readonly string[]> {
    const { sessions, audit } = this.#options;
    const held = await transactionOf(handle).execute(
      sql`select revision, reduction_floor from role_bundle where id = ${fromBundleId}::uuid`,
    );
    const bundle = held.rows[0] as { revision: number; reduction_floor: number } | undefined;
    if (bundle === undefined)
      throw new Error('The bundle a person was changed from does not exist');
    const ended = await sessions.terminate(
      handle,
      { by: 'principal', principalType: 'STAFF', principalId: locked.row.id },
      'AUTHORITY_CHANGED',
    );
    const events = ended.map((sessionId): AuditEventInput => ({
      code: 'auth.session.authority_revoked',
      enhanced: true,
      outcome: 'SUCCEEDED',
      object: { type: 'Session', id: sessionId },
      ...(locked.row.primary_hub_id === null
        ? {}
        : { responsibleHubId: locked.row.primary_hub_id }),
      reason: { code: 'AUTHORITY_CHANGED', label: AUTHORITY_CHANGED_LABEL },
      relatedIds: {
        principal_id: locked.row.id,
        bundle_change_id: changeId,
        bundle_id: fromBundleId,
        revision: bundle.revision,
        reduction_floor: bundle.reduction_floor,
      },
      beforeAfter: { session: 'ACTIVE_TO_TERMINATED' },
    }));
    if (writesInBatches(audit)) {
      await audit.writeAll(handle, events);
    } else {
      for (const event of events) await audit.write(handle, event);
    }
    return ended;
  }
}
