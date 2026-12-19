import { errorResponse, json, type Handler } from './fake-api';
import {
  CONFIRMATION_HUB_ID,
  contactsBody,
  heldPageBody,
  noRunsBody,
  oneRunBody,
  queuePageBody,
  reasonsBody,
} from './confirmation-data';
import { sessionWith, staffApi } from './staff-api';

/**
 * The answers the recipient-confirmation screens (SLICE-002, E2) are tested against: the data of `confirmation-data.ts`, and the responses and the API of a component test built on it.
 */
export * from './confirmation-data';

export const queuePage = (
  items: readonly unknown[],
  extras: Record<string, unknown> = {},
  next: string | null = null,
) => json(200, queuePageBody(items, extras, next));

export const heldPage = (items: readonly unknown[], next: string | null = null) =>
  json(200, heldPageBody(items, next));

export const contactsList = (items: readonly unknown[] = [], date = '2026-12-19') =>
  json(200, contactsBody(items, date));

export const reasonsAnswer = () => json(200, reasonsBody());

/** The empty list of runs of the day the queue's run filter reads. */
export const noRuns = () => json(200, noRunsBody());
export const oneRun = () => json(200, oneRunBody());

/** The API of a browser where an officer holding `keys` is signed in at one hub, with the handlers a test adds; the run filter's read is answered with no run unless a test gives its own. */
export function confirmationApi(keys: readonly string[], handlers: Record<string, Handler> = {}) {
  return staffApi(
    sessionWith(keys, {
      authorized_hubs: [{ id: CONFIRMATION_HUB_ID, display_name: 'Accra Central' }],
    }),
    {
      'GET /delivery-runs': noRuns,
      ...handlers,
    },
  );
}

export { errorResponse };
