import type { UseQueryResult } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { byHand } from '../../test-support/by-hand';
import { installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import {
  REQUEST_ONE_ID,
  REQUEST_THREE_ID,
  REQUEST_TWO_ID,
  STOP_ONE_ID,
  STOP_THREE_ID,
  STOP_TWO_ID,
  stopFixture,
} from '../../test-support/manifest-fixture';
import { pickupRequestFixture } from '../../test-support/pickup-fixture';
import { renderWithProviders } from '../../test-support/render-providers';
import { parseStop, type StopView } from './manifest-shape';
import type { PickupRequestView } from '../pickup/pickup-shape';
import { useManifests, useStopRequests, type ManifestListParams } from './use-manifest-queries';

/**
 * The read of the manifest list (`listPickupManifests`, OB-S1-25) is the one place a request for it is made, so it is where a value the contract
 * would refuse is kept off the wire whoever asked: a state that is not one of the five, a day that does not exist, an empty text. The screen's own
 * reading of the address is tried in its page tests; this holds the read alone.
 */
const LIST = 'GET /pickup-manifests';
let api: FakeApi;

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

function Probe(params: ManifestListParams) {
  useManifests(params);
  return null;
}

async function ask(params: ManifestListParams): Promise<URLSearchParams> {
  api = installFakeApi({ [LIST]: () => json(200, { items: [], next_page_token: null }) });
  renderWithProviders(<Probe {...params} />, { signedIn: true });
  await waitFor(() => {
    expect(api.requests).toHaveLength(1);
  });
  return new URL(api.requests[0]?.url ?? 'http://x/').searchParams;
}

describe('the read of the manifest list', () => {
  it('asks for no filter when none is given', async () => {
    expect([...(await ask({})).keys()]).toEqual([]);
  });

  it('asks for the state and the day it is given, and the page token with them', async () => {
    const query = await ask({
      state: 'IN_PROGRESS',
      serviceDate: '2026-11-04',
      pageToken: 'next-1',
    });

    expect(query.get('state')).toBe('IN_PROGRESS');
    expect(query.get('service_date')).toBe('2026-11-04');
    expect(query.get('page_token')).toBe('next-1');
  });

  // Break caught: a state the contract would refuse sent as it was given (another case, an empty text, a word it does not have).
  it.each(['draft', 'Draft', '', ' DRAFT', 'ASSIGNED'])(
    'leaves out the state %j',
    async (state) => {
      expect((await ask({ state: state as never })).has('state')).toBe(false);
    },
  );

  // Break caught: a day the contract would refuse sent as it was given.
  it.each(['2026-02-30', '', '2026-11-4', 'tomorrow', '2026-11-04T00:00:00Z', '0000-01-01'])(
    'leaves out the day %j',
    async (serviceDate) => {
      expect((await ask({ serviceDate })).has('service_date')).toBe(false);
    },
  );

  it('keeps the filter that is sound when the other is not', async () => {
    const query = await ask({ state: 'DRAFT', serviceDate: '2026-02-30' });

    expect(query.get('state')).toBe('DRAFT');
    expect(query.has('service_date')).toBe(false);
  });
});

/**
 * The requests behind the stops of a draft name them (`useStopRequests`): read a few at a time, once. A draft that gains a stop (R14) asks for the request of that stop alone, and keeps the names it has while
 * that is read, so that adding a request does not read the whole run again (a session has 120 requests a minute) or take the names off the stops that were there.
 */
describe('the requests behind the stops of a draft', () => {
  const stopOf = (id: string, request: string, sequence: number): StopView => {
    const stop = parseStop(stopFixture({ id, pickup_request_id: request, sequence }));
    if (stop === undefined) throw new Error('the fixture is a stop');
    return stop;
  };
  const ONE = stopOf(STOP_ONE_ID, REQUEST_ONE_ID, 1);
  const TWO = stopOf(STOP_TWO_ID, REQUEST_TWO_ID, 2);
  const THREE = stopOf(STOP_THREE_ID, REQUEST_THREE_ID, 3);
  const read = (id: string, code: string) => () =>
    json(200, pickupRequestFixture({ id, code, state: 'CONFIRMED' }), { ETag: '"r1"' });

  function Names({
    stops,
    onRead,
  }: {
    readonly stops: readonly StopView[];
    readonly onRead: (
      result: UseQueryResult<ReadonlyMap<string, PickupRequestView | null>>,
    ) => void;
  }) {
    const result = useStopRequests(stops);
    useEffect(() => {
      onRead(result);
    });
    return null;
  }
  const readsOf = () =>
    api.requests.filter((request) => /\/pickup-requests\/[0-9a-f-]+$/.test(request.url)).length;

  // Break caught: every request of the run read again when a stop is added (64 reads for a full run, for each addition), or the names of the stops that were there taken off while it is read.
  it('asks for the request of a stop added later alone, and keeps the names it has while it is read', async () => {
    const held = byHand();
    api = installFakeApi({
      [`GET /pickup-requests/${REQUEST_ONE_ID}`]: read(REQUEST_ONE_ID, 'ACC-PR-7KQ2MZ'),
      [`GET /pickup-requests/${REQUEST_TWO_ID}`]: read(REQUEST_TWO_ID, 'ACC-PR-9WXH4T'),
      [`GET /pickup-requests/${REQUEST_THREE_ID}`]: held.handler,
    });
    let latest: UseQueryResult<ReadonlyMap<string, PickupRequestView | null>> | undefined;
    const view = renderWithProviders(
      <Names
        stops={[ONE, TWO]}
        onRead={(result) => {
          latest = result;
        }}
      />,
      { signedIn: true },
    );
    await waitFor(() => {
      expect(latest?.data?.size).toBe(2);
    });
    expect(readsOf()).toBe(2);

    view.rerenderUi(
      <Names
        stops={[ONE, TWO, THREE]}
        onRead={(result) => {
          latest = result;
        }}
      />,
    );

    await waitFor(() => {
      expect(held.waiting()).toBe(1);
    });
    // Only the new stop's request is asked for, and the names of the stops that were there stay.
    expect(readsOf()).toBe(3);
    expect(latest?.data?.get(REQUEST_ONE_ID)?.code).toBe('ACC-PR-7KQ2MZ');
    expect(latest?.data?.get(REQUEST_THREE_ID)).toBeUndefined();
    await held.answer(
      json(
        200,
        pickupRequestFixture({ id: REQUEST_THREE_ID, code: 'ACC-PR-ZYU26H', state: 'CONFIRMED' }),
        {
          ETag: '"r1"',
        },
      ),
    );
    await waitFor(() => {
      expect(latest?.data?.get(REQUEST_THREE_ID)?.code).toBe('ACC-PR-ZYU26H');
    });
    expect(readsOf()).toBe(3);
  });
});
