import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import {
  parseEnrolmentGrant,
  parseRiderDetail,
  type EnrolmentGrantView,
  type RiderDetailView,
  type RiderRecord,
  type RiderView,
} from './rider-shape';

/** What `createRiderIdentity` takes: the contract's body, the name, the phone and the hub, and nothing else (SLICE-009). */
export type NewRider = components['schemas']['RiderIdentityCreate'];

/**
 * What each act of rider onboarding sends (SLICE-009, S9.9), held to the contract by `test/rider-contract.test.ts`: the fields of its body and the headers it carries, **and no other**.
 * The creation takes an `Idempotency-Key` (a retry under the same key makes one rider) and no version; the decision takes the version read (`If-Match`) and no key.
 */
export const RIDER_REQUESTS = {
  createRiderIdentity: {
    schema: 'RiderIdentityCreate',
    fields: ['full_name', 'phone', 'primary_hub_id'],
    headers: ['Idempotency-Key'],
  },
  approveRiderIdentity: {
    schema: 'RiderIdentityApproval',
    fields: ['approved', 'reason_code', 'note'],
    headers: ['If-Match'],
  },
} as const;

/**
 * What each act of a rider's standing sends (SLICE-009, Milestone B, S9.18), held to the contract by `test/rider-contract.test.ts` as the two above are: the fields of its body and the headers
 * it carries, **and no other**. Every one takes **the version read (`If-Match`) and no `Idempotency-Key`**: none makes a record that a second send could make twice. The availability is the one
 * request that names a status, and only among the three the contract lists; the others name a reason, and a suspension its grounds.
 */
export const RIDER_STANDING_REQUESTS = {
  setRiderAvailability: {
    schema: 'RiderAvailabilityChange',
    fields: ['status', 'note'],
    headers: ['If-Match'],
  },
  suspendRider: { schema: 'RiderSuspension', fields: ['grounds', 'reason'], headers: ['If-Match'] },
  reactivateRider: { schema: 'RiderReactivation', fields: ['reason'], headers: ['If-Match'] },
  offboardRider: { schema: 'RiderOffboarding', fields: ['reason'], headers: ['If-Match'] },
} as const;

/**
 * `createRiderIdentity`: a rider made by the officer, **waiting for approval**. The answer is the rider made; one that is not awaiting approval is not what the contract promises for a
 * creation, and is not believed.
 */
export async function createRider(
  client: ApiClient,
  body: NewRider,
  idempotencyKey: string,
): Promise<RiderView> {
  const answer = answerOf(
    await client.POST('/ops/riders', {
      params: { header: { 'Idempotency-Key': idempotencyKey } },
      body: { full_name: body.full_name, phone: body.phone, primary_hub_id: body.primary_hub_id },
    }),
  );
  const detail = parseRiderDetail(answer.data);
  if (detail?.rider.status !== 'PENDING_APPROVAL') throw unexpectedResponse(answer.status);
  return detail.rider;
}

/** The decision on a rider who waits: approve it, or reject it with a reason of the catalogue; either with the note the officer wrote, if any. Nothing else can be decided. */
export type RiderDecision =
  | { readonly approved: true; readonly note?: string }
  | { readonly approved: false; readonly reasonCode: string; readonly note?: string };

/**
 * `approveRiderIdentity`: the checker's decision, sent with the version of the record the officer read (`If-Match`, exactly as the read gave it) and no key. The answer is the rider as
 * decided: one that is another rider, or still waits, is not the decision's.
 */
export async function decideRider(
  client: ApiClient,
  riderId: string,
  version: string,
  decision: RiderDecision,
): Promise<RiderDetailView> {
  // A blank note is no note: the server keeps it as none, and it is not sent.
  const note =
    decision.note === undefined || decision.note.trim() === '' ? {} : { note: decision.note };
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/approve', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: decision.approved
        ? { approved: true, ...note }
        : { approved: false, reason_code: decision.reasonCode, ...note },
    }),
  );
  const detail = parseRiderDetail(answer.data);
  if (
    detail?.rider.id.toLowerCase() !== riderId.toLowerCase() ||
    detail.rider.status === 'PENDING_APPROVAL'
  ) {
    throw unexpectedResponse(answer.status);
  }
  return detail;
}

/**
 * The record a standing act answers with, as the rider now stands, **and the version the next act takes** (the `ETag` of the answer, exactly as sent). An answer is the act's only if it is the
 * rider asked for, comes with a version and says the status the act makes (`becomes`): one that is another rider, or has no version, or says the rider is as it was, is not believed, and the
 * act is told as one whose outcome is not known (`unexpected-response`), because it may have been done.
 */
function standingRecordOf(
  answer: { readonly data: unknown; readonly status: number; readonly etag: string | undefined },
  riderId: string,
  becomes: (detail: RiderDetailView) => boolean,
): RiderRecord {
  const detail = parseRiderDetail(answer.data);
  if (
    detail?.rider.id.toLowerCase() !== riderId.toLowerCase() ||
    answer.etag === undefined ||
    !becomes(detail)
  ) {
    throw unexpectedResponse(answer.status);
  }
  return { ...detail, etag: answer.etag };
}

/** What `setRiderAvailability` takes, the contract's body: the availability a rider is moved to and the note the officer wrote, if any (a blank note is no note: the server keeps it as none, and it is not sent). */
export type RiderAvailabilityRequest = components['schemas']['RiderAvailabilityChange'];

/** What `suspendRider` takes, the contract's body: the grounds of a suspension and its reason, both required. */
export type RiderSuspensionRequest = components['schemas']['RiderSuspension'];

/**
 * `setRiderAvailability`: a rider moved among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`, on the version read (`If-Match`, exactly as the read gave it) and with no key. A move out of
 * `ACTIVE` ends the rider's session in the same act and a move back restores none: that is the server's, and nothing here does or assumes it. The answer is the record as it now stands.
 */
export async function setRiderAvailability(
  client: ApiClient,
  riderId: string,
  version: string,
  change: RiderAvailabilityRequest,
): Promise<RiderRecord> {
  const note = change.note === undefined || change.note.trim() === '' ? {} : { note: change.note };
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/availability', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: { status: change.status, ...note },
    }),
  );
  return standingRecordOf(answer, riderId, (detail) => detail.rider.status === change.status);
}

/**
 * `suspendRider`: a rider suspended on one of four grounds and a reason, on the version read and with no key. The answer is the record as it now stands: `SUSPENDED`, with the grounds sent on
 * it. A rider that holds a run in progress is suspended all the same, and the answer says so (`standing.holds_run_in_progress`): nothing here moves the run.
 */
export async function suspendRider(
  client: ApiClient,
  riderId: string,
  version: string,
  suspension: RiderSuspensionRequest,
): Promise<RiderRecord> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/suspend', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: { grounds: suspension.grounds, reason: suspension.reason },
    }),
  );
  return standingRecordOf(
    answer,
    riderId,
    (detail) =>
      detail.rider.status === 'SUSPENDED' &&
      detail.standing.suspension_grounds === suspension.grounds,
  );
}

/** `reactivateRider`: a suspension lifted, with a reason, on the version read and with no key. **No session is restored**: the rider signs in afresh. The answer is `ACTIVE`. */
export async function reactivateRider(
  client: ApiClient,
  riderId: string,
  version: string,
  reason: string,
): Promise<RiderRecord> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/reactivate', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  return standingRecordOf(answer, riderId, (detail) => detail.rider.status === 'ACTIVE');
}

/** `offboardRider`: a rider offboarded, at once and for good, with a reason, on the version read and with no key. It is not maker-checker: nobody else decides it. The answer is `OFFBOARDED`. */
export async function offboardRider(
  client: ApiClient,
  riderId: string,
  version: string,
  reason: string,
): Promise<RiderRecord> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/offboard', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  return standingRecordOf(answer, riderId, (detail) => detail.rider.status === 'OFFBOARDED');
}

/**
 * The three acts of the rider screens (S0.60) on a rider's device (the two of rider onboarding, SLICE-009, are above). Each sends one request and answers with what the API answered, judged
 * (`rider-shape.ts`): a success status with a body that is not what the contract describes is an answer that is not the API's
 * (`unexpected-response`), which a confirmed command reads as an outcome that is not known, because the act may have been done.
 *
 * - `registerRiderDevice` carries an `Idempotency-Key` and **no version**: the first binding of a rider creates one grant and nothing else, and a
 *   retry under the same key replays the grant while it stands. Its answer holds the QR code's credential, which the caller keeps in memory.
 * - `reregisterRiderDevice` carries the version of the roster read (`If-Match`), a reason of the catalogue and the note on how the rider's identity
 *   was verified in person. It takes no `Idempotency-Key` (a new grant ends the earlier one). Its answer holds a credential too.
 * - `revokeRiderDevice` carries a reason and **no version and no verification**: it is the report of a loss, and it is not made slower.
 */

/** `registerRiderDevice`: the first binding of a rider, in person. The signal ends the request when the screen lets go of the answer. */
export async function registerRiderDevice(
  client: ApiClient,
  riderId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<EnrolmentGrantView> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/device/register', {
      params: { path: { riderId }, header: { 'Idempotency-Key': idempotencyKey } },
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  const grant = parseEnrolmentGrant(answer.data, riderId);
  if (grant === undefined) throw unexpectedResponse(answer.status);
  return grant;
}

/** What `reregisterRiderDevice` takes of the person: a reason of the catalogue and how the rider's identity was verified in person. */
export interface ReregistrationFields {
  readonly reasonCode: string;
  readonly verificationNote: string;
}

/** `reregisterRiderDevice`: a replacement handset, bound by an officer who has verified the rider in person. */
export async function reregisterRiderDevice(
  client: ApiClient,
  riderId: string,
  version: string,
  command: ReregistrationFields,
  signal?: AbortSignal,
): Promise<EnrolmentGrantView> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/device/reregister', {
      params: { path: { riderId }, header: { 'If-Match': version } },
      body: { reason_code: command.reasonCode, verification_note: command.verificationNote },
      ...(signal === undefined ? {} : { signal }),
    }),
  );
  const grant = parseEnrolmentGrant(answer.data, riderId);
  if (grant === undefined) throw unexpectedResponse(answer.status);
  return grant;
}

/** `revokeRiderDevice`: the rider's `ACTIVE` device is ended on report, and the rider's live session with it. Answers when it is done. */
export async function revokeRiderDevice(
  client: ApiClient,
  riderId: string,
  reasonCode: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/ops/riders/{riderId}/device/revoke', {
      params: { path: { riderId } },
      body: { reason_code: reasonCode },
    }),
  );
  if (answer.status !== 204) throw unexpectedResponse(answer.status);
}
