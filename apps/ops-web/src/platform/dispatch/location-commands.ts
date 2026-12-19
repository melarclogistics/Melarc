import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import {
  parseLocationChangeList,
  parseLocationDecided,
  type LocationChangeView,
  type LocationDecidedView,
} from './location-shape';

/**
 * The read and the one act of the screen of an order's changed place (SLICE-002, E5, R7). Each sends one request and answers with what the API answered, judged (`location-shape.ts`): a success status with
 * a body that is not what was asked about is an answer that is not the API's (`unexpected-response`), which a confirmed command reads as an outcome that is not known, because the act may have been done.
 *
 * **The headers are the contract's, and no other.** The list is read with none of its own. The decision takes an `Idempotency-Key` and **the `ETag` of the list as `If-Match`** (`decideDeliveryLocationChange`);
 * it sends the request, the answer and the note of a decline as they were given, and nothing it worked out: not the place, not a day, not a state.
 */
export type LocationDecisionBody = components['schemas']['DeliveryLocationDecision'];

/** The requests of an order, newest first, with the version of the list that a decision takes as `If-Match`. */
export interface LocationChangesRead {
  readonly items: readonly LocationChangeView[];
  readonly etag: string;
}

/** `listDeliveryLocationChanges`: the requests and their history, and **the `ETag` of the list, exactly as it was sent**: a list without one is not what a decision can be made on. */
export async function readLocationChanges(
  client: ApiClient,
  orderId: string,
): Promise<LocationChangesRead> {
  const answer = answerOf(
    await client.GET('/orders/{id}/delivery-location-change', {
      params: { path: { id: orderId } },
    }),
  );
  const list = parseLocationChangeList(answer.data);
  if (list === undefined || answer.etag === undefined) throw unexpectedResponse(answer.status);
  return { items: list.items, etag: answer.etag };
}

/** What each answer an officer gives leaves a request as. */
const DECIDED_AS = { ACCEPT: 'ACCEPTED', DECLINE: 'DECLINED' } as const;

/**
 * `decideDeliveryLocationChange`: an officer accepts the place asked for or declines it (a decline says why). Sent under a key, about the version of the list the officer read. The answer is the request as
 * it was decided: **one that is another request, or that was decided otherwise than it was asked, is not the API's**, and is told as an outcome nobody knows.
 */
export async function decideDeliveryLocationChange(
  client: ApiClient,
  orderId: string,
  version: string,
  body: LocationDecisionBody,
  idempotencyKey: string,
): Promise<LocationDecidedView> {
  const answer = answerOf(
    await client.PUT('/orders/{id}/delivery-location-change', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body,
    }),
  );
  const decided = parseLocationDecided(answer.data);
  if (
    decided?.request.id.toLowerCase() !== body.request_id.toLowerCase() ||
    decided.request.decision !== DECIDED_AS[body.decision]
  ) {
    throw unexpectedResponse(answer.status);
  }
  return decided;
}
