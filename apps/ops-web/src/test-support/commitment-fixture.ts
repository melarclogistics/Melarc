import { json, type Handler } from './fake-api';
import {
  COMMITMENT_HUB_ID,
  LIST_VERSION,
  NEXT_LIST_VERSION,
  listBody,
  revisedBody,
} from './commitment-data';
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
