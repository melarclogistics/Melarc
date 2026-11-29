import { waitFor } from '@testing-library/react';
import type { UseQueryResult } from '@tanstack/react-query';
import { afterEach, describe, expect, it } from 'vitest';

import { errorResponse, installFakeApi, json, type FakeApi } from '../../test-support/fake-api';
import { blindRow, parcelRow, serverWorklist, VENDOR_ID } from '../../test-support/orders-fixture';
import { renderWithProviders } from '../../test-support/render-providers';
import {
  useItemizableIntakes,
  useLastOrders,
  useNextToOrder,
  useParcelRow,
  type NextToOrder,
} from './use-orders-queries';

/**
 * Run H, item 3 (the external review of Stage 7): a parcel's row, the next parcel to order and the last orders of a vendor were found by reading the worklist a hundred rows at a time for at most ten pages, so a
 * vendor of more than a thousand parcels was past what a screen could see. They are now asked of the server by the filters of 5.122.0, in at most three requests of one row each, **whatever the size of the
 * vendor**: a stand-in that applies the filters as the server does (`serverWorklist`) holds a vendor of 200, 1,000, 1,001 and 2,000 parcels, with what is asked for beyond the old cutoff.
 */
let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
});

type Row = ReturnType<typeof parcelRow>;
const LIST = `GET /hub-intakes/${VENDOR_ID}/orders`;

/** A vendor of `size` parcels, each with the state `stateOf` gives it, in the order of their places. */
function vendor(
  size: number,
  stateOf: (n: number) => Row['work_state'],
  waiting: ReadonlySet<number> = new Set(),
): Row[] {
  return Array.from({ length: size }, (_, index) => {
    const n = index + 1;
    return parcelRow(n, stateOf(n), {
      ...(waiting.has(n) ? { waiting: { since: '2026-11-24T10:30:00.000Z', note: null } } : {}),
    });
  });
}

function Probe<Result>({
  use,
  into,
}: {
  readonly use: () => Result;
  readonly into: (result: Result) => void;
}) {
  into(use());
  return null;
}

async function ask<Data>(
  rows: readonly Row[],
  use: () => UseQueryResult<Data>,
  answer: (request: Request) => Response = (request) => json(200, serverWorklist(rows, request)),
): Promise<UseQueryResult<Data>> {
  api = installFakeApi({ [LIST]: answer });
  let latest: UseQueryResult<Data> | undefined;
  renderWithProviders(
    <Probe
      use={use}
      into={(result) => {
        latest = result;
      }}
    />,
    { signedIn: true },
  );
  await waitFor(() => {
    expect(latest?.status).not.toBe('pending');
  });
  if (latest === undefined) throw new Error('no result');
  return latest;
}

const reads = () =>
  api.requests.filter(
    (request) => request.method === 'GET' && new URL(request.url).pathname.endsWith('/orders'),
  );
const askedOf = (request: Request | undefined) => new URL(request?.url ?? 'http://x/').searchParams;

/** A code of the shape the API makes (six characters of its alphabet) for the nth order. */
const codeOf = (n: number): string => {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let rest = n;
  let text = '';
  for (let place = 0; place < 6; place += 1) {
    text = alphabet.charAt(rest % alphabet.length) + text;
    rest = Math.floor(rest / alphabet.length);
  }
  return `ACC-OR-${text}`;
};

describe.each([200, 1000, 1001, 2000])('a vendor of %i parcels', (size) => {
  const ids = (rows: readonly Row[]) => rows.map((row) => row.parcel.id);

  // Break caught: a lookup that walks the list in pages and gives up past the tenth, which is the defect.
  it('finds the row of a parcel at the very end in one request of one row', async () => {
    const rows = vendor(size, () => 'NEEDS_ORDER');
    const last = rows[rows.length - 1] ?? parcelRow(size, 'NEEDS_ORDER');
    const result = await ask(rows, () =>
      useParcelRow(VENDOR_ID, { id: last.parcel.id, ordinal: size }),
    );
    expect(result.data?.parcel?.ordinal).toBe(size);
    expect(reads()).toHaveLength(1);
    expect(askedOf(reads()[0]).get('parcel_id')).toBe(last.parcel.id);
    expect(askedOf(reads()[0]).get('page_size')).toBe('1');
  });

  it('finds that the parcel has an order, when the order is beyond the old cutoff', async () => {
    const rows = vendor(size, (n) => (n === size ? 'PREPARED' : 'NEEDS_ORDER'));
    const last = rows[rows.length - 1] ?? parcelRow(size, 'NEEDS_ORDER');
    const result = await ask(rows, () =>
      useParcelRow(VENDOR_ID, { id: last.parcel.id, ordinal: size }),
    );
    expect(result.data?.order?.code).toBeTruthy();
  });

  it('finds the next eligible parcel past a long run of parcels that have an order, in at most two requests', async () => {
    // Every parcel up to the last twelve has its order: the next to order is far beyond the first thousand.
    const first = size - 12;
    const rows = vendor(size, (n) => (n <= first ? 'PREPARED' : 'NEEDS_ORDER'));
    const result = await ask(rows, () => useNextToOrder(VENDOR_ID, 3, true, 'needs_order'));
    expect(result.data).toEqual<NextToOrder>({ kind: 'parcel', parcelId: ids(rows)[first] ?? '' });
    expect(reads().length).toBeLessThanOrEqual(2);
    expect(reads().every((request) => askedOf(request).get('page_size') === '1')).toBe(true);
  });

  it('wraps round to the lowest parcel when none is left after the place, passing a parcel that is waited on', async () => {
    const rows = vendor(
      size,
      (n) => (n === 2 || n === 5 ? 'NEEDS_ORDER' : 'PREPARED'),
      new Set([2]),
    );
    const result = await ask(rows, () => useNextToOrder(VENDOR_ID, size, true, 'needs_order'));
    expect(result.data).toEqual<NextToOrder>({ kind: 'parcel', parcelId: ids(rows)[4] ?? '' });
    expect(reads().length).toBeLessThanOrEqual(2);
  });

  it('says every parcel that is left is waited on, and says there is none left, as two different answers', async () => {
    const waitedOn = vendor(
      size,
      (n) => (n > size - 3 ? 'NEEDS_ORDER' : 'PREPARED'),
      new Set([size - 2, size - 1, size]),
    );
    expect((await ask(waitedOn, () => useNextToOrder(VENDOR_ID, undefined, true))).data).toEqual({
      kind: 'all-waiting',
    });
    api.restore();
    const none = vendor(size, () => 'PREPARED');
    expect((await ask(none, () => useNextToOrder(VENDOR_ID, undefined, true))).data).toEqual({
      kind: 'none',
    });
    expect(reads().length).toBeLessThanOrEqual(3);
  });

  it('keeps the five latest orders of a vendor counted without photos, oldest first, in one request', async () => {
    const orders = Array.from({ length: size }, (_, index) => {
      const base = blindRow(1);
      return {
        ...base,
        order: {
          ...base.order,
          id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          code: codeOf(index + 1),
        },
      };
    });
    const result = await ask(
      [],
      () => useLastOrders(VENDOR_ID, 5),
      (request) =>
        json(200, serverWorklist(orders, request, {}, { receiving_mode: 'BLIND_COUNT' })),
    );
    expect(result.data?.map((order) => order.code)).toEqual(
      [size - 4, size - 3, size - 2, size - 1, size].map(codeOf),
    );
    expect(reads()).toHaveLength(1);
  });
});

describe('a lookup that failed is not an absence', () => {
  // Break caught: a read that failed taken for "no such parcel" (the form shown as if nothing were known), or for "no parcel is left" (the loop ended as if the vendor were done).
  it('is an error for a parcel and for the next parcel, and a verified absence only when the server says none', async () => {
    const rows = vendor(5, () => 'NEEDS_ORDER');
    const row = await ask(
      rows,
      () => useParcelRow(VENDOR_ID, { id: rows[0]?.parcel.id ?? '', ordinal: 1 }),
      () => errorResponse(503, 'SERVICE_UNAVAILABLE'),
    );
    expect(row.status).toBe('error');
    api.restore();
    const next = await ask(
      rows,
      () => useNextToOrder(VENDOR_ID, undefined, true),
      () => errorResponse(503, 'SERVICE_UNAVAILABLE'),
    );
    expect(next.status).toBe('error');
    api.restore();
    const absent = await ask([], () =>
      useParcelRow(VENDOR_ID, { id: '00000000-0000-4000-8000-000000000001', ordinal: 1 }),
    );
    expect(absent.status).toBe('success');
    expect(absent.data).toBeNull();
  });
});

describe('the vendors whose check-in is open (Run H, item 4)', () => {
  // Break caught: the mode left to the screen, which thins a page the server has already cut: twenty-five vendors counted blind in front of a photo vendor would leave the first page without it.
  it('asks the server for the vendors checked in against photos, with the state, before any page', async () => {
    api = installFakeApi({
      'GET /hub-intakes': () => json(200, { items: [], next_page_token: null }),
    });
    let latest: UseQueryResult | undefined;
    renderWithProviders(
      <Probe
        use={() => useItemizableIntakes({ state: 'AWAITING_COUNT' })}
        into={(result) => {
          latest = result;
        }}
      />,
      { signedIn: true },
    );
    await waitFor(() => {
      expect(latest?.status).toBe('success');
    });
    const asked = new URL(
      api.requests.find((request) => new URL(request.url).pathname.endsWith('/hub-intakes'))?.url ??
        'http://x/',
    ).searchParams;
    expect(asked.get('state')).toBe('AWAITING_COUNT');
    expect(asked.get('receiving_mode')).toBe('PHOTO_CHECK_IN');
  });

  it('asks for no mode when it asks for the vendors cleared for orders', async () => {
    api = installFakeApi({
      'GET /hub-intakes': () => json(200, { items: [], next_page_token: null }),
    });
    let latest: UseQueryResult | undefined;
    renderWithProviders(
      <Probe
        use={() => useItemizableIntakes({ state: 'READY_FOR_ITEMIZATION' })}
        into={(result) => {
          latest = result;
        }}
      />,
      { signedIn: true },
    );
    await waitFor(() => {
      expect(latest?.status).toBe('success');
    });
    const asked = new URL(
      api.requests.find((request) => new URL(request.url).pathname.endsWith('/hub-intakes'))?.url ??
        'http://x/',
    ).searchParams;
    expect(asked.get('receiving_mode')).toBeNull();
  });
});
