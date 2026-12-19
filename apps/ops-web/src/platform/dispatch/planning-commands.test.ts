import { createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, errorResponse, type FakeApi } from '../../test-support/fake-api';
import { createdRun, orderId } from '../../test-support/planning-fixture';
import { createDeliveryRun, RunCreationFailure } from './planning-commands';

/**
 * The wire shape of the one act of the planning screens (`createDeliveryRun`), read from the request the real client puts on the wire: the method, the path, the headers the operation declares and no
 * other (an `Idempotency-Key`, and no version: a run that does not exist has none), and the body in the contract's names, with **no rider, no sequence and no courier**.
 */
let api: FakeApi;
const client = () => createBrowserApiClient();
const KEY = 'key-0001';
const day = '2026-12-21';

beforeEach(() => {
  document.cookie = 'melarc_csrf=csrf-token; path=/';
});
afterEach(() => {
  api.restore();
  document.cookie = 'melarc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('createDeliveryRun', () => {
  it('posts the parcels in the order given and the day, under a key and no version, and answers the draft', async () => {
    const ids = [orderId('a'), orderId('b')];
    api = installFakeApi({
      'POST /delivery-runs': () => json(201, createdRun(ids), { ETag: '"v1"' }),
    });
    const made = await createDeliveryRun(client(), { order_ids: ids, service_date: day }, KEY);
    expect(made.run.state).toBe('DRAFT');
    expect(made.etag).toBe('"v1"');
    const request = api.requests.at(-1);
    expect(request?.method).toBe('POST');
    expect(request?.headers.get('Idempotency-Key')).toBe(KEY);
    expect(request?.headers.get('If-Match')).toBeNull();
    expect(await request?.clone().json()).toEqual({ order_ids: ids, service_date: day });
  });

  it('sends the reason for leaving a higher-priority parcel out only when there is one', async () => {
    api = installFakeApi({ 'POST /delivery-runs': () => json(201, createdRun([orderId('a')])) });
    await createDeliveryRun(
      client(),
      { order_ids: [orderId('a')], service_date: day, priority_reason: 'The road is shut' },
      KEY,
    );
    expect(await api.requests.at(-1)?.clone().json()).toEqual({
      order_ids: [orderId('a')],
      service_date: day,
      priority_reason: 'The road is shut',
    });
  });

  // Break caught: a success status for a body that is not the draft asked for taken as the run, so that a lost or wrong answer reserved nothing and said it did.
  it('refuses an answer that is not a draft of that day with a stop for each parcel', async () => {
    const ids = [orderId('a'), orderId('b')];
    for (const wrong of [
      { ...createdRun(ids), state: 'DISPATCHED' },
      { ...createdRun(ids), service_date: '2026-12-22' },
      createdRun([orderId('a')]),
      { id: 'x' },
    ]) {
      api = installFakeApi({ 'POST /delivery-runs': () => json(201, wrong) });
      await expect(
        createDeliveryRun(client(), { order_ids: ids, service_date: day }, KEY),
      ).rejects.toMatchObject({
        kind: 'unexpected-response',
      });
      api.restore();
    }
  });

  // Break caught: a refusal that lost the place of its parcels, so that the page could not say which to change.
  it('fails with every refused parcel at its place and the run that holds it', async () => {
    api = installFakeApi({
      'POST /delivery-runs': () =>
        errorResponse(409, 'STATE_CONFLICT', {
          violations: [
            {
              in: 'body',
              pointer: '/order_ids/1',
              rule: 'already_on_a_run',
              code: 'STATE_CONFLICT',
              delivery_run_id: orderId('r'),
            },
            { in: 'body', pointer: '/order_ids/0', rule: 'held', code: 'VALIDATION_FAILED' },
          ],
        }),
    });
    const failure = await createDeliveryRun(
      client(),
      { order_ids: [orderId('a'), orderId('b')], service_date: day },
      KEY,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RunCreationFailure);
    const refusal = (failure as RunCreationFailure).refusal;
    expect(
      refusal.parcels.map((parcel) => [parcel.position, parcel.rule, parcel.delivery_run_id]),
    ).toEqual([
      [1, 'already_on_a_run', orderId('r')],
      [0, 'held', null],
    ]);
    expect((failure as RunCreationFailure).code).toBe('STATE_CONFLICT');
    expect((failure as RunCreationFailure).violations).toHaveLength(2);
  });
});
