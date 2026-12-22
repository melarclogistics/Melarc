import { createBrowserApiClient } from '@melarc/api-client/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installFakeApi, json, errorResponse, type FakeApi } from '../../test-support/fake-api';
import { createdRun, orderId, reviewedOf } from '../../test-support/planning-fixture';
import { createDeliveryRun, reviewedParcelsOf, RunCreationFailure } from './planning-commands';
import { changedPositionsOf } from './planning-shape';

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

/**
 * What a save says of what the planner reviewed (`reviewed`, contract 5.192.0; Batch 12, finding F): the revision each parcel had when it was chosen, **each order of the request exactly once, in the order of
 * the list**, and a refusal for a parcel that changed (`parcel_changed`) names each such parcel at its place in the list that was sent.
 */
describe('the reviewed list of a save', () => {
  // Break caught: a list that names an order twice or leaves one out, which the API refuses whole (`reviewed_duplicate`, `reviewed_incomplete`), or one in another order than the request's.
  it('names each order of the list once, in the order of the list, with the revision it was chosen with', () => {
    const parcels = [
      { order_id: orderId('b'), revision: 'rb' },
      { order_id: orderId('a'), revision: 'ra' },
      { order_id: orderId('b'), revision: 'rb-again' },
    ];
    expect(reviewedParcelsOf(parcels)).toEqual([
      { order_id: orderId('b'), revision: 'rb' },
      { order_id: orderId('a'), revision: 'ra' },
    ]);
    expect(reviewedParcelsOf([])).toEqual([]);
  });

  // Break caught: the field dropped on the way to the wire, so that the API judged the request as it did before the revision and a stale choice was saved.
  it('goes to the wire with the orders and the day, under the one key', async () => {
    const ids = [orderId('a'), orderId('d')];
    api = installFakeApi({
      'POST /delivery-runs': () => json(201, createdRun(ids), { ETag: '"v1"' }),
    });
    await createDeliveryRun(
      client(),
      { order_ids: ids, service_date: day, reviewed: reviewedOf(['a', 'd']) },
      KEY,
    );
    const request = api.requests.at(-1);
    expect(request?.headers.get('Idempotency-Key')).toBe(KEY);
    expect(await request?.clone().json()).toEqual({
      order_ids: ids,
      service_date: day,
      reviewed: [
        { order_id: orderId('a'), revision: 'revision-of-a' },
        { order_id: orderId('d'), revision: 'revision-of-d' },
      ],
    });
  });

  // Break caught: the places of the parcels that changed read from any refusal of a list, or from a rule that is another, so that the page marks a visit the API did not name.
  it('reads the places of the parcels the API named as changed, and of no other refusal', async () => {
    api = installFakeApi({
      'POST /delivery-runs': () =>
        errorResponse(409, 'STATE_CONFLICT', {
          rule: 'parcel_changed',
          violations: [
            { in: 'body', pointer: '/order_ids/2', rule: 'parcel_changed', code: 'STATE_CONFLICT' },
            { in: 'body', pointer: '/order_ids/0', rule: 'parcel_changed', code: 'STATE_CONFLICT' },
            { in: 'body', pointer: '/order_ids/1', rule: 'held', code: 'VALIDATION_FAILED' },
          ],
        }),
    });
    const failure = await createDeliveryRun(
      client(),
      { order_ids: [orderId('a'), orderId('b'), orderId('c')], service_date: day },
      KEY,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RunCreationFailure);
    expect((failure as RunCreationFailure).rule).toBe('parcel_changed');
    expect(changedPositionsOf((failure as RunCreationFailure).refusal)).toEqual([2, 0]);
  });
});
