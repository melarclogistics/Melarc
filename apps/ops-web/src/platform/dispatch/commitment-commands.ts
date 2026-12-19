import type { components } from '@melarc/api-client';

import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import {
  parseCommitmentList,
  parseRevised,
  type CommitmentHistoryView,
  type RevisedView,
} from './commitment-shape';

/**
 * The read and the one act of the screen of an order's promised days (SLICE-002, E5, R8). Each sends one request and answers with what the API answered, judged (`commitment-shape.ts`): a success status
 * with a body that is not the history, or that came with no version, or a revision whose answer is not a revision, is an answer that is not the API's (`unexpected-response`), which a confirmed command
 * reads as an outcome that is not known, because the act may have been done.
 *
 * **The headers are the contract's, operation by operation, and no other** (`test/dispatch-commitment-contract.test.ts` holds this file's account of them to it). `listDeliveryCommitments` takes none and
 * is asked for the whole history (it has no page: the API refuses a `page_token`). `reviseDeliveryCommitment` takes an `Idempotency-Key` **and the `If-Match` of the list's `ETag`, passed exactly as it
 * was kept**, and a body of the day, the party that asked and the reason, **and no time of day**: the contract has no member for one, and Melarc offers none. No act sends a state, a price, a window or
 * a day it worked out: the server decides, and the only things sent are what the officer chose.
 *
 * `reviseDeliveryCommitments` (the bulk operation) is **never called**: no selection of orders that carries each one's version exists in the portal to fill it (`test/dispatch-commitment-contract.test.ts`
 * reads the code for it).
 */
export type CommitmentRevisionBody = components['schemas']['DeliveryCommitmentRevision'];

/** The history of an order's promises with the version the revision takes (the `ETag` of the read, exactly as sent). */
export interface CommitmentsRead extends CommitmentHistoryView {
  readonly etag: string;
}

/** `listDeliveryCommitments` (`delivery.read`): every promise the order has carried, oldest first, and **the version a revision takes as `If-Match`**. A history with no version is not one a revision can follow. */
export async function readCommitments(
  client: ApiClient,
  orderId: string,
): Promise<CommitmentsRead> {
  const answer = answerOf(
    await client.GET('/orders/{id}/delivery-commitments', { params: { path: { id: orderId } } }),
  );
  const history = parseCommitmentList(answer.data);
  if (history === undefined || answer.etag === undefined) throw unexpectedResponse(answer.status);
  return { ...history, etag: answer.etag };
}

/**
 * `reviseDeliveryCommitment` (`delivery.commitment.revise`): the order is promised for another day, on a request, **under the version of the list the officer read and a key**. The answer is the new
 * promise, the day it replaced, the first day and whether the call that confirmed the old day was reset; the promise it replaced is kept, unchanged.
 */
export async function reviseDeliveryCommitment(
  client: ApiClient,
  orderId: string,
  version: string,
  body: CommitmentRevisionBody,
  idempotencyKey: string,
): Promise<RevisedView> {
  const answer = answerOf(
    await client.POST('/orders/{id}/delivery-commitment', {
      params: {
        path: { id: orderId },
        header: { 'Idempotency-Key': idempotencyKey, 'If-Match': version },
      },
      body,
    }),
  );
  const revised = parseRevised(answer.data);
  if (revised === undefined) throw unexpectedResponse(answer.status);
  return revised;
}
