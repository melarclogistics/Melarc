import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { OperationFailure, answerOf, unexpectedResponse } from '../api/api-response';
import {
  creationRefusalOf,
  parseCreatedRun,
  type CreatedRunView,
  type CreationRefusal,
} from './planning-shape';

/**
 * The acts of the planning screens (SLICE-002, E3). Today there is one: **saving a draft run** (`createDeliveryRun`, `dispatch.run.create`), which reserves the parcels it names and nothing else. It
 * sends one request under an `Idempotency-Key` (the contract's: a lost answer is sent again under the same key and makes one run) and no version: a run that does not exist has none. **It sends no rider and
 * no sequence**: both are separately permissioned steps (`assignDeliveryRider`, `setDeliveryStopOrder`), and an unassigned draft is a valid run. Releasing a run for calls is the run page's act, never this one's.
 */
export type NewDeliveryRun = components['schemas']['DeliveryRunCreate'];

/**
 * **What the planner reviewed, to send back** (`reviewed`, contract 5.192.0; Batch 12, finding F): for each parcel of the list, in the order of the list, the opaque revision the pool gave it **when it was chosen**
 * (never the latest read's), each order once (the API refuses a list that is not the request's: `reviewed_incomplete`, `reviewed_foreign`, `reviewed_duplicate`). It is used by both saves, `createDeliveryRun`
 * and `addDeliveryStops`; the page never reads a revision or compares one.
 */
export function reviewedParcelsOf(
  parcels: readonly { readonly order_id: string; readonly revision: string }[],
): components['schemas']['ReviewedParcel'][] {
  const seen = new Set<string>();
  const reviewed: components['schemas']['ReviewedParcel'][] = [];
  for (const parcel of parcels) {
    if (seen.has(parcel.order_id)) continue;
    seen.add(parcel.order_id);
    reviewed.push({ order_id: parcel.order_id, revision: parcel.revision });
  }
  return reviewed;
}

/**
 * A refused creation, with **every** parcel the server refused at the place it named it (`creationRefusalOf`) and the run and stop that already hold one, which the generic failure leaves out (it keeps
 * the place and the rule of each violation, and not which run holds the parcel). It is an `OperationFailure` all the same, so that the confirmed command words it by its code and its rule.
 */
export class RunCreationFailure extends OperationFailure {
  override name = 'RunCreationFailure';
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
 * `createDeliveryRun`: a draft of the parcels named, in the order they are listed (the stops take it), for the day given. The answer is the run as the server made it; a success status with a body that is
 * not a draft of that day with a stop for each parcel is an answer that is not the API's (`unexpected-response`), which a confirmed command reads as an outcome that is not known, because the run may
 * have been made.
 */
export async function createDeliveryRun(
  client: ApiClient,
  body: NewDeliveryRun,
  idempotencyKey: string,
): Promise<CreatedRunView> {
  const result = await client.POST('/delivery-runs', {
    params: { header: { 'Idempotency-Key': idempotencyKey } },
    body,
  });
  let answer: ReturnType<typeof answerOf<unknown>>;
  try {
    answer = answerOf<unknown>(result);
  } catch (error) {
    if (error instanceof OperationFailure && !result.response.ok) {
      throw new RunCreationFailure(error, creationRefusalOf(result.error));
    }
    throw error;
  }
  const created = parseCreatedRun(answer.data, answer.etag);
  if (
    created?.run.state !== 'DRAFT' ||
    created.run.service_date !== body.service_date ||
    (created.stop_count !== null && created.stop_count !== body.order_ids.length)
  ) {
    throw unexpectedResponse(answer.status);
  }
  return created;
}
