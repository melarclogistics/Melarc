import { json, type Handler } from './fake-api';
import {
  COMMITMENT_HUB_ID,
  COMMITMENT_ORDER,
  LIST_VERSION,
  NEXT_LIST_VERSION,
  listBody,
  revisedBody,
} from './commitment-data';
import { captured } from './orders-fixture';
import { etag, sessionWith, staffApi } from './staff-api';

/**
 * The answers the screen of an order's promised days (SLICE-002, E5, R8) is tested against: the data of `commitment-data.ts`, and the responses and the API of a component test built on it.
 */
export * from './commitment-data';

/** The history as the API answers it: every promise, whole, with the version a revision takes as `If-Match`. */
export const commitmentList = (items: readonly unknown[], version: string = LIST_VERSION) =>
  json(200, listBody(items), etag(version));

/** What a revision answers (`201`), with the version of the list after it. */
export const revisedAnswer = (
  overrides: Record<string, unknown> = {},
  version: string = NEXT_LIST_VERSION,
) => json(201, revisedBody(overrides), etag(version));

/** The API of a browser where an officer holding `keys` is signed in at one hub, with the handlers a test adds. */
export function commitmentApi(keys: readonly string[], handlers: Record<string, Handler> = {}) {
  return staffApi(
    sessionWith(keys, {
      authorized_hubs: [{ id: COMMITMENT_HUB_ID, display_name: 'Accra Central' }],
    }),
    handlers,
  );
}

/** The code of the order the tests of the two order screens are about, and the version its read gives. A code differs from the next in one character on purpose: see `SIMILAR_ORDER`. */
export const ORDER_CODE_OF_THE_TESTS = 'ACC-OR-8483BN';
export const ORDER_VERSION = 'o1';
export const NEXT_ORDER_VERSION = 'o2';
/** Another order whose code differs in one character and whose recipient has the same name: **two orders an officer can mistake for each other** (B10-08). */
export const SIMILAR_ORDER = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8e';
export const SIMILAR_ORDER_CODE = 'ACC-OR-8483BM';

/**
 * An order as the API reads it (`getOrder`), captured from the API and given this identifier and this code: **the one authoritative place a page of these screens takes the order's code from**. The recipient is
 * the same person whatever the order, so that no name tells two orders apart.
 */
export const orderBody = (
  orderId: string = COMMITMENT_ORDER,
  code: string = ORDER_CODE_OF_THE_TESTS,
  overrides: Record<string, unknown> = {},
) => ({ ...captured('order'), id: orderId, code, ...overrides });

/** The read of an order, with its version in `ETag`. */
export const orderRead = (
  orderId: string = COMMITMENT_ORDER,
  code: string = ORDER_CODE_OF_THE_TESTS,
  version: string = ORDER_VERSION,
) => json(200, orderBody(orderId, code), etag(version));

/**
 * The answer of a request for a day that changes the price (`requestOrderTermsChange`, `201`), **captured from the API** (`terms-change-reprice-moves-day`: a Kasoa order at its corridor's flat fee, asked for the
 * off-day Monday) and given this order and the day asked for. Its prices, who pays and the notice are the server's: the tests of the page change none of them, and the page works none out.
 */
export function termsChangeBody(
  orderId: string = COMMITMENT_ORDER,
  day = '2026-12-22',
  overrides: Record<string, unknown> = {},
) {
  return {
    ...captured('terms-change-reprice-moves-day'),
    order_id: orderId,
    new_committed_date: day,
    ...overrides,
  };
}

/** The same, as the response with the version of the request in `ETag`. */
export const termsChangeAnswer = (
  day = '2026-12-22',
  overrides: Record<string, unknown> = {},
  version = 't1',
) => json(201, termsChangeBody(COMMITMENT_ORDER, day, overrides), etag(version));

/** A move back to the batch day: the prices of the same request, the other way (a credit), as the server would give them. */
export function creditBody(orderId: string = COMMITMENT_ORDER, day = '2026-12-18') {
  const captures = captured('terms-change-reprice-moves-day') as {
    previous: Record<string, unknown>;
    proposed: Record<string, unknown>;
  };
  const asPrevious = Object.fromEntries(
    Object.entries(captures.proposed).filter(([member]) => member !== 'price_delta'),
  );
  return termsChangeBody(orderId, day, {
    previous: asPrevious,
    proposed: { ...captures.previous, price_delta: { amount_minor: -4500, currency: 'GHS' } },
  });
}
