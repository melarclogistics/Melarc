import { ApiError, createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OperationFailure } from '../api/api-response';
import { errorResponse, installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  accepted,
  appliedByRule,
  declined,
  decidedAnswer,
  LOCATION_ETAG,
  LOCATION_ORDER_ID,
  locationChange,
  locationList,
  REQUEST_A,
  REQUEST_B,
} from '../../test-support/location-fixture';
import { decideDeliveryLocationChange, readLocationChanges } from './location-commands';

/**
 * The wire shape of the read and of the one act of the screen of an order's changed place (SLICE-002, E5, R7), read from the requests the real client puts on the wire: the method, the path, **the headers
 * the operation declares and no other**, and the body in the contract's names. The read sends no header of its own; the decision sends an `Idempotency-Key` and the `ETag` of the list as `If-Match`, and
 * nothing it worked out: not the place, not the day, not a state. `test/dispatch-location-contract.test.ts` holds the table of headers to the contract itself.
 */
const KEY = 'key-0001';
const PATH = `/orders/${LOCATION_ORDER_ID}/delivery-location-change`;

let api: FakeApi;
const client = () => createBrowserApiClient();

beforeEach(() => {
  document.cookie = 'melarc_csrf=csrf-token; path=/';
});
afterEach(() => {
  api.restore();
  document.cookie = 'melarc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

const last = () => {
  const request = api.requests.at(-1);
  if (request === undefined) throw new Error('nothing was sent');
  return request;
};
const bodyOf = async (): Promise<unknown> => last().clone().json();
/** The headers a request carries that this operation does not account for: what the platform's transport adds to every request is left out, and nothing else is. */
const TRANSPORT = new Set(['accept', 'content-type', 'x-csrf-token']);
const extraHeaders = (): string[] =>
  [...last().headers.keys()]
    .filter((name) => !TRANSPORT.has(name))
    .filter((name) => name !== 'idempotency-key' && name !== 'if-match')
    .toSorted();

describe('the read of the requests', () => {
  it('asks for the order’s requests with no header of its own and keeps the version of the list exactly as it was sent', async () => {
    api = installFakeApi({
      [`GET ${PATH}`]: () => json(200, locationList([locationChange()]), { ETag: LOCATION_ETAG }),
    });
    const read = await readLocationChanges(client(), LOCATION_ORDER_ID);
    expect(last().method).toBe('GET');
    expect(last().headers.get('If-Match')).toBeNull();
    expect(last().headers.get('Idempotency-Key')).toBeNull();
    expect(extraHeaders()).toEqual([]);
    expect(read.etag).toBe(LOCATION_ETAG);
    expect(read.items.map((item) => item.id)).toEqual([REQUEST_A]);
  });

  // Break caught: a list read without its version, so that a decision is sent with no `If-Match` or with one the page invented.
  it('refuses a list that has no version, and a list that is not the API’s', async () => {
    api = installFakeApi({ [`GET ${PATH}`]: () => json(200, locationList([locationChange()])) });
    await expect(readLocationChanges(client(), LOCATION_ORDER_ID)).rejects.toThrow();
    api.on(`GET ${PATH}`, () => json(200, { items: [{ id: 'x' }] }, { ETag: LOCATION_ETAG }));
    await expect(readLocationChanges(client(), LOCATION_ORDER_ID)).rejects.toThrow();
  });
});

describe('the decision', () => {
  // Break caught: a header the operation does not declare, or one it declares left out (the version of the list, or the key that makes a retry safe).
  it('sends the key and the version of the list, the request and the answer, and nothing else', async () => {
    api = installFakeApi({
      [`PUT ${PATH}`]: () => json(200, decidedAnswer(accepted({ id: REQUEST_A }))),
    });
    await decideDeliveryLocationChange(
      client(),
      LOCATION_ORDER_ID,
      LOCATION_ETAG,
      { request_id: REQUEST_A, decision: 'ACCEPT' },
      KEY,
    );
    expect(last().method).toBe('PUT');
    expect(new URL(last().url).pathname).toBe(`/api/v1${PATH}`);
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(last().headers.get('If-Match')).toBe(LOCATION_ETAG);
    expect(extraHeaders()).toEqual([]);
    expect(await bodyOf()).toEqual({ request_id: REQUEST_A, decision: 'ACCEPT' });
  });

  it('sends the note of a decline exactly as it was given', async () => {
    api = installFakeApi({
      [`PUT ${PATH}`]: () => json(200, decidedAnswer(declined({ id: REQUEST_A }))),
    });
    await decideDeliveryLocationChange(
      client(),
      LOCATION_ORDER_ID,
      LOCATION_ETAG,
      {
        request_id: REQUEST_A,
        decision: 'DECLINE',
        note: 'The recipient asked for the old place again.',
      },
      KEY,
    );
    expect(await bodyOf()).toEqual({
      request_id: REQUEST_A,
      decision: 'DECLINE',
      note: 'The recipient asked for the old place again.',
    });
  });

  it('answers with the request as it was decided and the state of the call', async () => {
    api = installFakeApi({
      [`PUT ${PATH}`]: () => json(200, decidedAnswer(accepted({ id: REQUEST_A }), 'CONFIRMED')),
    });
    const decided = await decideDeliveryLocationChange(
      client(),
      LOCATION_ORDER_ID,
      LOCATION_ETAG,
      { request_id: REQUEST_A, decision: 'ACCEPT' },
      KEY,
    );
    expect(decided.confirmation_state).toBe('CONFIRMED');
    expect(decided.request).toMatchObject({ id: REQUEST_A, decision: 'ACCEPTED' });
  });

  // Break caught: a success status with a body that is not the decision that was asked for, read as done: the act may have been done, and the page must say that it does not know.
  it.each([
    ['another request', () => decidedAnswer(accepted({ id: REQUEST_B }))],
    ['a request nobody decided', () => decidedAnswer(locationChange({ id: REQUEST_A }))],
    ['a decline of what was accepted', () => decidedAnswer(declined({ id: REQUEST_A }))],
    ['a body that is not an answer', () => ({ done: true })],
  ])('treats %s as an answer that is not the API’s', async (_name, answer) => {
    api = installFakeApi({ [`PUT ${PATH}`]: () => json(200, answer()) });
    await expect(
      decideDeliveryLocationChange(
        client(),
        LOCATION_ORDER_ID,
        LOCATION_ETAG,
        { request_id: REQUEST_A, decision: 'ACCEPT' },
        KEY,
      ),
    ).rejects.toThrow();
  });

  it('refuses an accepted request that the call applied by itself as the answer to an acceptance', async () => {
    api = installFakeApi({
      [`PUT ${PATH}`]: () => json(200, decidedAnswer(appliedByRule({ id: REQUEST_A }))),
    });
    await expect(
      decideDeliveryLocationChange(
        client(),
        LOCATION_ORDER_ID,
        LOCATION_ETAG,
        { request_id: REQUEST_A, decision: 'ACCEPT' },
        KEY,
      ),
    ).rejects.toThrow();
  });

  // Break caught: the rule a refusal declares lost on the way, so that the page words a refusal of the place as a failed request.
  it('carries the rule of a refusal and the code, and no text of the server’s', async () => {
    api = installFakeApi({
      [`PUT ${PATH}`]: () =>
        errorResponse(409, 'STATE_CONFLICT', {
          rule: 'needs_terms_change',
          next_action: 'REQUEST_TERMS_CHANGE',
        }),
    });
    const failure: unknown = await decideDeliveryLocationChange(
      client(),
      LOCATION_ORDER_ID,
      LOCATION_ETAG,
      { request_id: REQUEST_A, decision: 'ACCEPT' },
      KEY,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toBeInstanceOf(OperationFailure);
    expect((failure as OperationFailure).rule).toBe('needs_terms_change');
    expect((failure as OperationFailure).code).toBe('STATE_CONFLICT');
    expect((failure as Error).message).not.toContain('Diagnostic text');
  });
});
