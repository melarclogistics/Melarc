import { CONFIRMATION_HUB_ID } from './confirmation-data';
import { json, type Handler } from './fake-api';
import {
  decidedAnswer,
  LOCATION_ETAG,
  locationList,
  type LocationChangeBody,
} from './location-data';
import { sessionWith, staffApi } from './staff-api';

/**
 * The answers the screen of an order's changed place (SLICE-002, E5, R7) is tested against: the data of `location-data.ts`, and the responses and the API of a component test built on it.
 */
export * from './location-data';

/** An officer who reads the calls only; one who also decides what the calls decide; and one who may also open the order and the changes of its terms. */
export const LOCATION_READ_KEYS = ['dispatch.read'] as const;
export const LOCATION_WORK_KEYS = [
  ...LOCATION_READ_KEYS,
  'dispatch.recipient_confirmation.work',
] as const;
export const LOCATION_ORDER_KEYS = [
  ...LOCATION_WORK_KEYS,
  'pricing.read',
  'pricing.correction.create',
] as const;

/** The list of requests as the API gives it: the requests newest first, and the version of the list in `ETag`. */
export const locationRead = (items: readonly LocationChangeBody[], tag: string = LOCATION_ETAG) =>
  json(200, locationList(items), { ETag: tag });

/** The answer of a decision. */
export const locationDecided = (request: LocationChangeBody, confirmationState?: string | null) =>
  json(
    200,
    confirmationState === undefined
      ? decidedAnswer(request)
      : decidedAnswer(request, confirmationState),
  );

/** The API of a browser where an officer holding `keys` is signed in at one hub, with the handlers a test adds. */
export function locationApi(keys: readonly string[], handlers: Record<string, Handler> = {}) {
  return staffApi(
    sessionWith(keys, {
      authorized_hubs: [{ id: CONFIRMATION_HUB_ID, display_name: 'Accra Central' }],
    }),
    handlers,
  );
}
