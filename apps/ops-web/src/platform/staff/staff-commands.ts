import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import {
  parseBundleChange,
  parseMfaEnrolResult,
  parseMfaResetResult,
  parseRecoveryRequest,
  parseSessionRecord,
  parseSetupGrant,
  parseStaffIdentity,
  parseTrustedBrowsersRevoked,
  type BundleChangeView,
  type MfaEnrolOutcome,
  type MfaResetOutcome,
  type RecoveryRequestOutcome,
  type SessionRecordView,
  type SetupGrantOutcome,
  type StaffIdentityView,
  type StaffRecord,
} from './staff-shape';

/**
 * The commands of the identity screens. Each sends one request and answers with what the API answered, judged (`staff-shape.ts`): a
 * success status with a body that is not what the contract describes is an answer that is not the API's (`unexpected-response`), which a
 * confirmed command reads as an outcome that is not known, because the act may have been done.
 *
 * The version a command acts on (`If-Match`) is the `ETag` of the read, passed in exactly as it was kept. A command carries no
 * `Idempotency-Key` unless its operation declares one: only `createStaffIdentity` does. Nothing here reads a credential, and none of the
 * answers could hold one: the grant a reset or a re-issue issues is delivered to the person it is for and never returned.
 */
export type NewStaffProfile = components['schemas']['StaffIdentityCreate'];

/** The reason and note of an act that asks for them, as the dialog collected them. */
export interface ReasonFields {
  readonly reasonCode: string;
  readonly note?: string;
}

const reasonBody = (command: ReasonFields): { reason_code: string; note?: string } => ({
  reason_code: command.reasonCode,
  ...(command.note === undefined ? {} : { note: command.note }),
});

/** `createStaffIdentity`: the profile, created awaiting approval. */
export async function createStaffIdentity(
  client: ApiClient,
  body: NewStaffProfile,
  idempotencyKey: string,
): Promise<StaffIdentityView> {
  const answer = answerOf(
    await client.POST('/staff-identities', {
      params: { header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const identity = parseStaffIdentity(answer.data);
  if (identity === undefined) throw unexpectedResponse(answer.status);
  return identity;
}

export type StaffDecision =
  { readonly approved: true } | ({ readonly approved: false } & ReasonFields);

/** `approveStaffIdentity`: approve the profile, or reject it with a reason. */
export async function decideStaffIdentity(
  client: ApiClient,
  id: string,
  version: string,
  decision: StaffDecision,
): Promise<StaffIdentityView> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/approve', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: decision.approved ? { approved: true } : { approved: false, ...reasonBody(decision) },
    }),
  );
  const identity = parseStaffIdentity(answer.data);
  if (identity === undefined) throw unexpectedResponse(answer.status);
  return identity;
}

/**
 * What each act of a person's standing sends (SLICE-009, Milestone C, S9.24), held to the contract by `test/staff-contract.test.ts` as a rider's four are by `test/rider-contract.test.ts`: the fields of
 * its body and the headers it carries, **and no other**. Every one takes **the version read (`If-Match`) and no `Idempotency-Key`**: none makes a record that a second send could make twice, and the
 * contract declares none. The body names a reason, and a suspension its grounds; none can name a status, a session, a browser or a credential, because the act decides what it ends.
 */
export const STAFF_STANDING_REQUESTS = {
  suspendStaffIdentity: {
    schema: 'StaffIdentitySuspension',
    fields: ['grounds', 'reason'],
    headers: ['If-Match'],
  },
  reactivateStaffIdentity: {
    schema: 'StaffIdentityReactivation',
    fields: ['reason'],
    headers: ['If-Match'],
  },
  offboardStaffIdentity: {
    schema: 'StaffIdentityOffboarding',
    fields: ['reason'],
    headers: ['If-Match'],
  },
} as const;

/** What `suspendStaffIdentity` takes, the contract's body: the grounds of a suspension (one of four) and its reason, both required. */
export type StaffSuspensionRequest = components['schemas']['StaffIdentitySuspension'];

/**
 * The record a standing act answers with, as the person now stands, **and the version the next act takes** (the `ETag` of the answer, exactly as sent). An answer is the act's only if it is the
 * person asked for, comes with a version and says the status the act makes (`becomes`): one that is another person, or has no version, or says the person is as they were, is not believed, and the
 * act is told as one whose outcome is not known (`unexpected-response`), because it may have been done.
 */
function standingRecordOf(
  answer: { readonly data: unknown; readonly status: number; readonly etag: string | undefined },
  id: string,
  becomes: (identity: StaffIdentityView) => boolean,
): StaffRecord {
  const identity = parseStaffIdentity(answer.data);
  if (
    identity?.id.toLowerCase() !== id.toLowerCase() ||
    answer.etag === undefined ||
    !becomes(identity)
  ) {
    throw unexpectedResponse(answer.status);
  }
  return { identity, etag: answer.etag };
}

/**
 * `suspendStaffIdentity`: a person suspended on one of four grounds and a reason, on the version read and with no key. The answer is the record as it now stands, `SUSPENDED`: it carries no grounds and
 * no reason, which the audit keeps and the record does not. Every session and trusted browser of the person ended in the same act; nothing here does or assumes it.
 */
export async function suspendStaffIdentity(
  client: ApiClient,
  id: string,
  version: string,
  suspension: StaffSuspensionRequest,
): Promise<StaffRecord> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/suspend', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { grounds: suspension.grounds, reason: suspension.reason },
    }),
  );
  return standingRecordOf(answer, id, (identity) => identity.status === 'SUSPENDED');
}

/** `reactivateStaffIdentity`: a suspension lifted, with a reason, on the version read and with no key. **No session and no trusted browser is restored**: the person signs in afresh. The answer is `ACTIVE`. */
export async function reactivateStaffIdentity(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<StaffRecord> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/reactivate', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  return standingRecordOf(answer, id, (identity) => identity.status === 'ACTIVE');
}

/** `offboardStaffIdentity`: a person offboarded, at once and for good, with a reason, on the version read and with no key. It is not maker-checker: nobody else decides it. The answer is `OFFBOARDED`. */
export async function offboardStaffIdentity(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
): Promise<StaffRecord> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/offboard', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  return standingRecordOf(answer, id, (identity) => identity.status === 'OFFBOARDED');
}

/**
 * What each act of a change of role sends (SLICE-009, Milestone D, S9.29), held to the contract by `test/staff-contract.test.ts` as the standing acts are: the fields of its body and the headers it
 * carries, **and no other**. Both take **the version read (`If-Match`) and no `Idempotency-Key`** (the contract declares none). **A proposal names no bundle it changes from** (the bundle in force is
 * the record's), and **a decision names the proposal and no bundle at all**: an approver who could alter what they approve would not be a checker.
 */
export const BUNDLE_CHANGE_REQUESTS = {
  proposeBundleChange: {
    schema: 'BundleChangeProposal',
    fields: ['to_role_bundle_id', 'reason_code', 'note'],
    headers: ['If-Match'],
  },
  approveBundleChange: {
    schema: 'BundleChangeApproval',
    fields: ['bundle_change_id', 'approved', 'note'],
    headers: ['If-Match'],
  },
} as const;

/** What `proposeBundleChange` takes, the contract's body: the bundle proposed, a reason code of the change's domain and an optional note. */
export type BundleChangeProposalRequest = components['schemas']['BundleChangeProposal'];
/** What `approveBundleChange` takes, the contract's body: the proposal decided, the decision and an optional note. */
export type BundleChangeDecisionRequest = components['schemas']['BundleChangeApproval'];

/**
 * The change an act answers with, **believed only if it is the change the act was about**: of the person asked for, in the state the act makes, and (for a proposal) to the bundle proposed or (for a
 * decision) the proposal named. Anything else is not the act's answer and is told as an outcome that is not known (`unexpected-response`), because the act may have been done.
 */
function changeOf(
  answer: { readonly data: unknown; readonly status: number },
  id: string,
  is: (change: BundleChangeView) => boolean,
): BundleChangeView {
  const change = parseBundleChange(answer.data);
  if (change?.staff_identity_id.toLowerCase() !== id.toLowerCase() || !is(change)) {
    throw unexpectedResponse(answer.status);
  }
  return change;
}

/**
 * `proposeBundleChange`: a change of the person's role proposed, on the version read and with no key. **It changes nothing yet**: the bundle in force, the person's sessions and their version are as
 * they were until the change is approved. The answer is the change, `PROPOSED`.
 */
export async function proposeBundleChange(
  client: ApiClient,
  id: string,
  version: string,
  proposal: BundleChangeProposalRequest,
): Promise<BundleChangeView> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/bundle', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: {
        to_role_bundle_id: proposal.to_role_bundle_id,
        reason_code: proposal.reason_code,
        ...(proposal.note === undefined ? {} : { note: proposal.note }),
      },
    }),
  );
  return changeOf(
    answer,
    id,
    (change) =>
      change.state === 'PROPOSED' &&
      change.to_role_bundle_id.toLowerCase() === proposal.to_role_bundle_id.toLowerCase(),
  );
}

/**
 * `approveBundleChange`: the proposal the officer read approved or refused, on the version of the record read and with no key. **The body names the proposal and no bundle.** An approval gives the person
 * the proposed role and ends every session they hold; a refusal changes nothing. The answer is the change, `APPROVED` or `REJECTED`.
 */
export async function decideBundleChange(
  client: ApiClient,
  id: string,
  version: string,
  decision: BundleChangeDecisionRequest,
): Promise<BundleChangeView> {
  const answer = answerOf(
    await client.POST('/staff-identities/{id}/bundle/approve', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: {
        bundle_change_id: decision.bundle_change_id,
        approved: decision.approved,
        ...(decision.note === undefined ? {} : { note: decision.note }),
      },
    }),
  );
  return changeOf(
    answer,
    id,
    (change) =>
      change.id.toLowerCase() === decision.bundle_change_id.toLowerCase() &&
      change.state === (decision.approved ? 'APPROVED' : 'REJECTED'),
  );
}

/** `reissueStaffCredentialSetup`: a fresh first-setup link, sent to the person's work email. The link is never in the answer. */
export async function reissueSetupLink(
  client: ApiClient,
  id: string,
  version: string,
  command: ReasonFields,
): Promise<SetupGrantOutcome> {
  const answer = answerOf(
    await client.POST('/ops/staff/{id}/credential/setup/reissue', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: reasonBody(command),
    }),
  );
  const outcome = parseSetupGrant(answer.data);
  if (outcome === undefined) throw unexpectedResponse(answer.status);
  return outcome;
}

/**
 * `recoverStaffCredential` (S0.52b): a recovery link sent to the person's work email for them to set a new password; their password and
 * authenticator stay as they are until they do. The link is never in the answer.
 */
export async function recoverStaffCredential(
  client: ApiClient,
  id: string,
  version: string,
  command: ReasonFields,
): Promise<RecoveryRequestOutcome> {
  const answer = answerOf(
    await client.POST('/ops/staff/{id}/credential/recover', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: reasonBody(command),
    }),
  );
  const outcome = parseRecoveryRequest(answer.data, 'STAFF');
  if (outcome === undefined) throw unexpectedResponse(answer.status);
  return outcome;
}

/** `resetStaffMfa`: the person's second factor revoked, their sessions ended, a new set-up link sent to them. The link is never in the answer. */
export async function resetStaffMfa(
  client: ApiClient,
  id: string,
  version: string,
  command: ReasonFields,
): Promise<MfaResetOutcome> {
  const answer = answerOf(
    await client.POST('/ops/staff/{id}/mfa/reset', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: reasonBody(command),
    }),
  );
  const outcome = parseMfaResetResult(answer.data);
  if (outcome === undefined) throw unexpectedResponse(answer.status);
  return outcome;
}

/**
 * `enrolStaffMfa` (D-09-22): the link to a first authenticator sent to a person in a role that signs in without one, who has a password and no
 * authenticator. Nothing else about them changes, and the link is never in the answer.
 */
export async function enrolStaffMfa(
  client: ApiClient,
  id: string,
  version: string,
  command: ReasonFields,
): Promise<MfaEnrolOutcome> {
  const answer = answerOf(
    await client.POST('/ops/staff/{id}/mfa/enrol', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: reasonBody(command),
    }),
  );
  const outcome = parseMfaEnrolResult(answer.data);
  if (outcome === undefined) throw unexpectedResponse(answer.status);
  return outcome;
}

/** `revokeSession`: one live session ended by an administrator. The operation takes no version and no key: ending an ended session is no harm. */
export async function revokeSession(
  client: ApiClient,
  id: string,
  command: ReasonFields,
): Promise<SessionRecordView> {
  const answer = answerOf(
    await client.POST('/auth/sessions/{id}/revoke', {
      params: { path: { id } },
      body: reasonBody(command),
    }),
  );
  const session = parseSessionRecord(answer.data);
  if (session === undefined) throw unexpectedResponse(answer.status);
  return session;
}

/**
 * `revokeTrustedBrowser`: one of the signed-in person's own trusted browsers removed. It takes no version and no key: removing a removed one is
 * `NOT_FOUND`, which the page reads as done. When the browser removed is the one asking, the answer clears its cookie (the browser does that).
 */
export async function revokeTrustedBrowser(client: ApiClient, id: string): Promise<void> {
  answerOf(await client.DELETE('/auth/staff/trusted-browsers/{id}', { params: { path: { id } } }));
}

/**
 * `revokeStaffTrustedBrowsers`: every valid trusted browser of another person removed by a Platform Admin, with a reason. Answers how many.
 * It takes an `Idempotency-Key` (the audit of 26 October 2026): "every valid browser" is not a fixed set, so a retry under a new key would
 * remove a browser the person was remembered on in between, while a retry under the same key replays the first count and removes nothing.
 */
export async function revokeStaffTrustedBrowsers(
  client: ApiClient,
  id: string,
  command: ReasonFields,
  idempotencyKey: string,
): Promise<number> {
  const answer = answerOf(
    await client.POST('/ops/staff/{id}/trusted-browsers/revoke', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey } },
      body: reasonBody(command),
    }),
  );
  const revoked = parseTrustedBrowsersRevoked(answer.data);
  if (revoked === undefined) throw unexpectedResponse(answer.status);
  return revoked;
}
