import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, OperationFailure, unexpectedResponse } from '../api/api-response';
import { creationRefusalOf, type CreationRefusal } from './planning-shape';
import {
  parseMotorcycleReport,
  parseNotRestored,
  parseReportFields,
  parseRefusedChecks,
  parseRiderReadiness,
  parseRun,
  type NotRestoredView,
  type RefusedCheckView,
  type RiderReadinessView,
  type RunRecord,
} from './run-shape';

/**
 * The acts of the run's page (SLICE-002, E3 R12 and E4 R13). Each sends one request and answers with what the API answered, judged (`run-shape.ts`): a success status with a body that is not the run
 * asked about, or has no version, is an answer that is not the API's (`unexpected-response`), which a confirmed command reads as an outcome that is not known, because the act may have been done.
 *
 * **The headers are the contract's, operation by operation, and no other** (`test/dispatch-run-contract.test.ts` holds this file's account of them to it): the version an act takes (`If-Match`) is the
 * `ETag` of the read, passed exactly as it was kept, and an `Idempotency-Key` goes only where the operation declares one.
 *
 * | act | key | `If-Match` | `Idempotency-Key` |
 * |---|---|---|---|
 * | `setDeliveryStopOrder` | `dispatch.run.sequence` | the run | yes |
 * | `addDeliveryStops`, `removeDeliveryStop`, `transferDeliveryStops`, `cancelDeliveryRun`, `reopenDeliveryRun` | `dispatch.run.create` | the run | yes |
 * | `assignDeliveryRider` | `dispatch.run.assign` | the run | **no** |
 * | `releaseDeliveryRunForConfirmation` | `dispatch.run.assign` | the run | yes |
 * | `recordRiderReadiness`, `reportMotorcycleIssue` | `dispatch.readiness.record` | none | yes |
 * | `clearMotorcycleForService` | `dispatch.motorcycle.clear` | **the report's own** | no |
 * | `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval`, `recordDeliveryRunLoadReceipt` | `dispatch.run.dispatch` | the run | yes |
 * | `resolveLoadDiscrepancy` | `dispatch.run.dispatch` | **none** | yes |
 * | `recallDeliveryRunLoad` | `dispatch.run.dispatch` | the run | **no** |
 *
 * `dispatchDeliveryRun` is **never called**: only the rider starts a run, and no act here moves a run to the road. No act sends a state, a count, a total or a sequence number it worked out: the server
 * decides, and the only text sent is what the officer wrote.
 *
 * **Which answers carry the checks** (B9-03; the API's `delivery-run-reads.service.ts`, `delivery-run-approval.service.ts`, `delivery-run-receipts.service.ts` and the contract's `DeliveryRun.blockers`): what
 * blocks an approval (`blockers`) and the token it is asked with (`review_token`) are in the run's own read and in the answers of `approveDeliveryRunLoad`, `withdrawDeliveryRunApproval` and
 * `recordDeliveryRunLoadReceipt` (whose run has nothing to approve: `blockers: []`, no token). **The answer of every other act here is the run without them** (`parseRun` reads that as unknown, never as
 * "nothing blocks"): the page writes such an answer for its stops and its version, and reads the run again before it offers a decision that rests on the checks.
 */
export type StopOrderBody = components['schemas']['DeliveryStopOrder'];
export type StopsAddBody = components['schemas']['DeliveryStopsAdd'];
export type StopRemovalBody = components['schemas']['DeliveryStopRemoval'];
export type StopsTransferBody = components['schemas']['DeliveryStopsTransfer'];
export type RunCancelBody = components['schemas']['DeliveryRunCancel'];
export type ReadinessBody = components['schemas']['RiderReadinessRecord'];
export type MotorcycleReportBody = components['schemas']['MotorcycleIssueReport'];
export type LoadApprovalBody = components['schemas']['DeliveryRunLoadApproval'];
export type LoadReceiptBody = components['schemas']['DeliveryRunLoadReceiptRecord'];
export type DiscrepancyResolutionBody = components['schemas']['DeliveryLoadDiscrepancyResolution'];
export type RecallBody = components['schemas']['DeliveryRunRecallRequest'];

/** The run an act answered, with the version the next act on it takes: the answer's `ETag`, exactly as the server sent it. */
export function runRecordOf(
  data: unknown,
  etag: string | undefined,
  status: number,
  id: string,
): RunRecord {
  const run = parseRun(data);
  if (run?.id !== id || etag === undefined) throw unexpectedResponse(status);
  return { run, etag };
}

/**
 * A refused approval or receipt with **the whole of its answer**: every check that failed, each with the parcel it is of and the carry its facts meet. It is an `OperationFailure` in every other way
 * (`problemOf` words it by its code and rule), so a screen that only wants the code needs nothing else.
 */
export class LoadRefusal extends OperationFailure {
  override name = 'LoadRefusal';
  readonly checks: readonly RefusedCheckView[];

  constructor(base: OperationFailure, checks: readonly RefusedCheckView[]) {
    super(
      base,
      base.violations,
      {
        ...(base.rule === undefined ? {} : { rule: base.rule }),
        ...(base.stops.length === 0 ? {} : { stops: base.stops }),
      },
      base.retryAfterSeconds,
    );
    this.checks = checks;
  }
}

/** Reads an answer that may be a refusal listing checks: a refusal is told whole, and anything else is `answerOf`'s. */
function answerWithChecks<D>(result: {
  readonly data?: D;
  readonly error?: unknown;
  readonly response: Response;
}) {
  try {
    return answerOf(result);
  } catch (failure) {
    if (failure instanceof OperationFailure) {
      const checks = parseRefusedChecks(result.error);
      if (checks.length > 0) throw new LoadRefusal(failure, checks);
    }
    throw failure;
  }
}

/* ------------------------------------------------------------------------------------------ the planning */

/** `setDeliveryStopOrder`: the complete sequence of a draft, every stop once, under the run's version and a key. */
export async function setDeliveryStopOrder(
  client: ApiClient,
  id: string,
  version: string,
  orderedStopIds: readonly string[],
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.PUT('/delivery-runs/{id}/stops', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body: { ordered_stop_ids: [...orderedStopIds] },
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/**
 * A refused addition, with **every** parcel the API refused at the place it named it in the list that was sent (`creationRefusalOf`): the generic failure keeps the place and the rule of at most 32 violations, and
 * a list of 64 parcels may have more that changed (`parcel_changed`, the whole addition refused for a parcel that is no longer as the planner reviewed it). It is an `OperationFailure` all the same, so that the
 * dialog words it by its code and its rule.
 */
export class StopsAddFailure extends OperationFailure {
  override name = 'StopsAddFailure';
  readonly refusal: CreationRefusal;

  constructor(base: OperationFailure, refusal: CreationRefusal) {
    super(
      base,
      base.violations,
      {
        ...(base.rule === undefined ? {} : { rule: base.rule }),
        ...(base.stops.length === 0 ? {} : { stops: base.stops }),
      },
      base.retryAfterSeconds,
    );
    this.refusal = refusal;
  }
}

/**
 * `addDeliveryStops`: orders added after the last stop, each judged again by the server; a higher priority of the zone left in the pool needs its reason. **It sends the revision each parcel had when the planner
 * chose it (`reviewed`, one entry for each order of the list)**: the whole addition is refused for a parcel that is no longer as it was (`parcel_changed`), and it fails as a `StopsAddFailure`.
 */
export async function addDeliveryStops(
  client: ApiClient,
  id: string,
  version: string,
  body: StopsAddBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const result = await client.POST('/delivery-runs/{id}/add-stops', {
    params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
    body,
  });
  let answer: ReturnType<typeof answerOf<unknown>>;
  try {
    answer = answerOf<unknown>(result);
  } catch (error) {
    if (error instanceof OperationFailure && !result.response.ok) {
      throw new StopsAddFailure(error, creationRefusalOf(result.error));
    }
    throw error;
  }
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `removeDeliveryStop`: the stops named (a whole visit by default, chosen by the page from the server's `visit_key`) taken off together or not at all, for a reason of the catalogue. */
export async function removeDeliveryStops(
  client: ApiClient,
  id: string,
  version: string,
  body: StopRemovalBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/remove-stop', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `transferDeliveryStops`: the stops named move to another draft of the hub **all or none**, under **both runs' versions** (this one's `If-Match`, the other's `target_etag`). The answer is the run they left. */
export async function transferDeliveryStops(
  client: ApiClient,
  id: string,
  version: string,
  body: StopsTransferBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/transfer-stops', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `cancelDeliveryRun`: a draft cancelled for a reason of the catalogue; where the load was approved, every pending parcel is accounted for by the reference of the hub's count. */
export async function cancelDeliveryRun(
  client: ApiClient,
  id: string,
  version: string,
  body: RunCancelBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/cancel', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** A reopened run and the parcels its cancellation released that could **not** come back, each with the rules that kept it out. */
export interface ReopenedRun {
  readonly record: RunRecord;
  readonly notRestored: readonly NotRestoredView[];
}

/** `reopenDeliveryRun`: the same run returns from cancelled to a draft, with a note saying why; no new date is taken. */
export async function reopenDeliveryRun(
  client: ApiClient,
  id: string,
  version: string,
  note: string,
  idempotencyKey: string,
): Promise<ReopenedRun> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/reopen', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body: { note },
    }),
  );
  const notRestored = parseNotRestored(answer.data);
  if (notRestored === undefined) throw unexpectedResponse(answer.status);
  return { record: runRecordOf(answer.data, answer.etag, answer.status, id), notRestored };
}

/** `assignDeliveryRider`: the rider of a draft. **No `Idempotency-Key`**: naming the rider the run already has changes nothing. */
export async function assignDeliveryRider(
  client: ApiClient,
  id: string,
  version: string,
  riderId: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/assign-rider', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: { rider_id: riderId },
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `releaseDeliveryRunForConfirmation`: the rider's calls begin. **No customer message, no custody moved.** Releasing a released run changes nothing. */
export async function releaseDeliveryRunForConfirmation(
  client: ApiClient,
  id: string,
  version: string,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/release', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `recordRiderReadiness`: the check-in of a rider for the day, and the bike it holds. The answer is the verdict. */
export async function recordRiderReadiness(
  client: ApiClient,
  riderId: string,
  body: ReadinessBody,
  idempotencyKey: string,
): Promise<RiderReadinessView> {
  const answer = answerOf(
    await client.PUT('/riders/{id}/readiness', {
      params: { path: { id: riderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const verdict = parseRiderReadiness(answer.data);
  if (verdict?.rider_id !== riderId) throw unexpectedResponse(answer.status);
  return verdict;
}

/** `reportMotorcycleIssue`: a bike blocked from every new release, approval and start until it is cleared. */
export async function reportMotorcycleIssue(
  client: ApiClient,
  body: MotorcycleReportBody,
  idempotencyKey: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/motorcycle-reports', {
      params: { header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  if (parseReportFields(answer.data) === undefined) throw unexpectedResponse(answer.status);
}

/** `clearMotorcycleForService`: the one way back for a reported bike, with a reason, **on the version of the report** (the `etag` the list of open reports gave). */
export async function clearMotorcycleForService(
  client: ApiClient,
  reportId: string,
  version: string,
  reason: string,
): Promise<void> {
  const answer = answerOf(
    await client.POST('/motorcycle-reports/{id}/clear', {
      params: { path: { id: reportId }, header: { 'If-Match': version } },
      body: { reason },
    }),
  );
  const cleared = parseMotorcycleReport(answer.data, answer.etag ?? 'none');
  if (cleared?.id !== reportId) throw unexpectedResponse(answer.status);
}

/* ------------------------------------------------------------------------------- the load: R13 (E4) */

/**
 * `approveDeliveryRunLoad`: the approval of the load, on the version of the run and the `review_token` the officer was shown, with the carry the officer chose for each parcel the server offered one for
 * (`kept`: nothing is preselected, and a parcel the server offered no path is not here). A refusal is a {@link LoadRefusal}: every check that failed, told at once.
 */
export async function approveDeliveryRunLoad(
  client: ApiClient,
  id: string,
  version: string,
  body: LoadApprovalBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerWithChecks(
    await client.POST('/delivery-runs/{id}/approve-load', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `withdrawDeliveryRunApproval`: the live approval of a draft ends, with the officer's reason. */
export async function withdrawDeliveryRunApproval(
  client: ApiClient,
  id: string,
  version: string,
  reason: string,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/withdraw-approval', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body: { reason },
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/**
 * `recordDeliveryRunLoadReceipt`: the receipt **for the rider**, on the rider's own direct word that the exact approved parcels are in hand, with how that word reached the officer and why the rider could
 * not acknowledge it itself. The officer is the session's and no field of the body. **A receipt that already stands is the answer** (the actual recorder, method and reason), whatever key and version were sent.
 */
export async function recordDeliveryRunLoadReceipt(
  client: ApiClient,
  id: string,
  version: string,
  body: LoadReceiptBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerWithChecks(
    await client.POST('/delivery-runs/{id}/record-receipt', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/** `resolveLoadDiscrepancy`: a report against the load closed with one of the resolutions the server allows for its kind and moment. **No version**: the run's lock and the report's own state decide. */
export async function resolveLoadDiscrepancy(
  client: ApiClient,
  id: string,
  discrepancyId: string,
  body: DiscrepancyResolutionBody,
  idempotencyKey: string,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/load-discrepancies/{discrepancy_id}/resolve', {
      params: {
        path: { id, discrepancy_id: discrepancyId },
        header: { 'Idempotency-Key': idempotencyKey },
      },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}

/**
 * `recallDeliveryRunLoad`: the recall of a received load **before the start only**: the first request opens it and freezes the load, and each later one repeats on the run's new version as the hub verifies
 * parcels back. **No `Idempotency-Key`**: the run's version moves with the recall, so a request that was already applied is told as a conflict and the page reads the run.
 */
export async function recallDeliveryRunLoad(
  client: ApiClient,
  id: string,
  version: string,
  body: RecallBody,
): Promise<RunRecord> {
  const answer = answerOf(
    await client.POST('/delivery-runs/{id}/recall-load', {
      params: { path: { id }, header: { 'If-Match': version } },
      body,
    }),
  );
  return runRecordOf(answer.data, answer.etag, answer.status, id);
}
