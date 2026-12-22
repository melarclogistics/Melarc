import { createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  COMMITMENT_ORDER,
  LIST_VERSION,
  MOVED_ONCE,
  listBody,
  replayOfA,
  revisedBody,
} from '../../test-support/commitment-data';
import { errorResponse, installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import { etag } from '../../test-support/staff-api';
import { OperationFailure } from '../api/api-response';
import { readCommitments, reviseDeliveryCommitment } from './commitment-commands';

/**
 * The wire shape of the page of an order's promised days (SLICE-002, E5, R8), read from the requests the real client puts on the wire: the method, the path, **the headers the contract declares for each
 * operation and no other** and the body in the contract's names. The list takes none (a read); the revision takes an `Idempotency-Key` and the **`If-Match` of the list's `ETag`**, exactly as the list
 * gave it, and a body of a day, the party that asked and the reason, and **nothing else: no time of day**.
 */
const KEY = 'key-0001';
const VERSION = `"${LIST_VERSION}"`;
const PATH = `/orders/${COMMITMENT_ORDER}/delivery-commitment`;
const LIST = `/orders/${COMMITMENT_ORDER}/delivery-commitments`;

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

describe('the read of the history', () => {
  // Break caught: a read that sends a version or a key (a read changes nothing), or that asks for a page the API does not have, or that loses the version the revision takes.
  it('asks for the whole history with nothing else, and keeps the version exactly as the API sent it', async () => {
    api = installFakeApi({
      [`GET ${LIST}`]: () => json(200, listBody(MOVED_ONCE), etag(LIST_VERSION)),
    });
    const read = await readCommitments(client(), COMMITMENT_ORDER);
    expect(read.etag).toBe(VERSION);
    expect(read.items.map((each) => each.sequence)).toEqual([1, 2]);
    expect(last().method).toBe('GET');
    expect(new URL(last().url).pathname).toBe(`/api/v1${LIST}`);
    expect(new URL(last().url).search).toBe('');
    expect(last().headers.get('If-Match')).toBeNull();
    expect(last().headers.get('Idempotency-Key')).toBeNull();
  });

  // Break caught: a history read with no version taken as one that can be revised, so that an act is offered with nothing to send as its `If-Match`.
  it('refuses a history that came with no version, for there is nothing to send as If-Match', async () => {
    api = installFakeApi({ [`GET ${LIST}`]: () => json(200, listBody(MOVED_ONCE)) });
    await expect(readCommitments(client(), COMMITMENT_ORDER)).rejects.toThrow();
  });

  it('keeps the version of an order that holds no promise, which is a version like any other', async () => {
    api = installFakeApi({ [`GET ${LIST}`]: () => json(200, listBody([]), etag('none')) });
    const read = await readCommitments(client(), COMMITMENT_ORDER);
    expect(read).toEqual({ items: [], etag: '"none"' });
  });

  it('refuses an answer that is not the history of promises', async () => {
    api = installFakeApi({
      [`GET ${LIST}`]: () =>
        json(200, { items: [{ sequence: 1 }], next_page_token: null }, etag(LIST_VERSION)),
    });
    await expect(readCommitments(client(), COMMITMENT_ORDER)).rejects.toThrow();
  });
});

describe('the revision of a promise', () => {
  const send = () =>
    reviseDeliveryCommitment(
      client(),
      COMMITMENT_ORDER,
      VERSION,
      {
        committed_date: '2026-12-22',
        requested_by_party: 'SENDER',
        change_reason_code: 'SENDER_SCHEDULED',
      },
      KEY,
    );

  // Break caught: a header the operation does not declare, or one it needs left out (the version of the list), or a member the contract has no place for (a time of day).
  it('posts a day, who asked and why, under a key and the version of the list, and nothing else', async () => {
    api = installFakeApi({ [`POST ${PATH}`]: () => json(201, revisedBody(), etag('c2')) });
    await send();
    expect(last().method).toBe('POST');
    expect(new URL(last().url).pathname).toBe(`/api/v1${PATH}`);
    expect(last().headers.get('Idempotency-Key')).toBe(KEY);
    expect(last().headers.get('If-Match')).toBe(VERSION);
    expect(await bodyOf()).toEqual({
      committed_date: '2026-12-22',
      requested_by_party: 'SENDER',
      change_reason_code: 'SENDER_SCHEDULED',
    });
  });

  it('answers with the new promise, the day before it, the first day and whether the confirmation was reset', async () => {
    api = installFakeApi({ [`POST ${PATH}`]: () => json(201, revisedBody(), etag('c2')) });
    const revised = await send();
    expect(revised.commitment.committed_date).toBe('2026-12-22');
    expect(revised.previous_committed_date).toBe('2026-12-21');
    expect(revised.original_committed_date).toBe('2026-12-18');
    expect(revised.confirmation_reset).toBe(true);
  });

  // Break caught (B10-04): the answer to a retry of a move that a later move has replaced (the API answers a retry with the promise as it stands now) refused as an answer that is not the API's, which leaves the
  // outcome of a move that was done in doubt for ever. It is the move that was done, and it says it is no longer in force.
  it('answers a retry that a later move has replaced as the move that was done, no longer in force, with the days as they were recorded', async () => {
    api = installFakeApi({ [`POST ${PATH}`]: () => json(201, replayOfA(), etag('c3')) });
    const revised = await send();
    expect(revised.in_force).toBe(false);
    expect(revised.commitment).toMatchObject({ sequence: 2, committed_date: '2026-12-22' });
    expect(revised.commitment.superseded_at).toBe('2026-12-19T10:00:00.000Z');
    expect(revised.previous_committed_date).toBe('2026-12-21');
    expect(revised.original_committed_date).toBe('2026-12-21');
    expect(revised.confirmation_reset).toBe(true);
  });

  // Break caught: a success status with a body that is not a revision taken as done, which the screen would then report as done though the act may not have been.
  it('refuses a success that is not the answer of a revision, so that the outcome is not told as known', async () => {
    api = installFakeApi({ [`POST ${PATH}`]: () => json(201, { done: true }, etag('c2')) });
    await expect(send()).rejects.toThrow();
  });

  // Break caught: a refusal read as a thing that happened, or its rule lost, so that the screen cannot tell the next act.
  it('lets a refusal through with its code and its rule, as the failure the API gave', async () => {
    api = installFakeApi({
      [`POST ${PATH}`]: () =>
        errorResponse(409, 'STATE_CONFLICT', {
          rule: 'price_would_change',
          next_action: 'REQUEST_REPRICING',
        }),
    });
    const failure = await send().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(OperationFailure);
    expect(failure).toMatchObject({ code: 'STATE_CONFLICT', rule: 'price_would_change' });
  });

  // Break caught: a retry that is not the same request (a fresh key makes a second revision; another version or body is a different act).
  it('is sent again unchanged: the same version, the same body and the same key', async () => {
    api = installFakeApi({ [`POST ${PATH}`]: () => json(201, revisedBody(), etag('c2')) });
    await send();
    await send();
    expect(api.requests).toHaveLength(2);
    const [first, second] = api.requests;
    expect(first?.headers.get('Idempotency-Key')).toBe(KEY);
    expect(second?.headers.get('Idempotency-Key')).toBe(KEY);
    expect(second?.headers.get('If-Match')).toBe(VERSION);
    expect(await second?.clone().json()).toEqual(await first?.clone().json());
  });
});
