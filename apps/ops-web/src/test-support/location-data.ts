import type { components } from '@melarc/api-client';

/**
 * The answers the screen of an order's changed place (SLICE-002, E5, R7: `/orders/{id}/delivery-location-change`) is tested against, **as data**: no response, no test runner, so that the browser
 * tests build their stand-in on them as well (a module that imports `vitest` cannot be loaded by Playwright). **Each is typed by the contract's own schema** (`DeliveryLocationChange`,
 * `DeliveryLocationChangeList`, `DeliveryLocationDecided`): a member the contract adds as required is a compile error here until it is decided on, and a value outside an enumeration does not compile.
 * Synthetic, and a number in these words is a made-up one that no person holds.
 */
export type LocationChangeBody = components['schemas']['DeliveryLocationChange'];
export type LocationListBody = components['schemas']['DeliveryLocationChangeList'];
export type LocationDecidedBody = components['schemas']['DeliveryLocationDecided'];
export type LocationDecisionBody = components['schemas']['DeliveryLocationDecision'];

export const LOCATION_ORDER_ID = '2c3d4e5f-6071-4829-8a3b-4c5d6e7f8091';
export const REQUEST_A = '3d4e5f60-7182-4a39-9b4c-5d6e7f8091a2';
export const REQUEST_B = '4e5f6071-8293-4b4a-8c5d-6e7f8091a2b3';
export const REQUEST_C = '5f607182-93a4-4c5b-9d6e-7f8091a2b3c4';
export const LOCATION_ATTEMPT_ID = '60718293-a4b5-4d6c-8e7f-8091a2b3c4d5';
/** The version of the list as the API gives it in `ETag`, and a later one. */
export const LOCATION_ETAG = '"loc-list-v1"';
export const LOCATION_ETAG_LATER = '"loc-list-v2"';

/** A place as the contract has it: an address, and the landmark people find it by where there is one. */
export const place = (
  address: string,
  landmark?: string,
): { address: string; landmark?: string } =>
  landmark === undefined ? { address } : { address, landmark };

/** A request that waits for a decision: asked by the recipient, recorded by the rider, no call agreed anything, nothing decided. */
export function locationChange(overrides: Partial<LocationChangeBody> = {}): LocationChangeBody {
  return {
    id: REQUEST_A,
    requested_by: 'RECIPIENT',
    recorded_by_type: 'RIDER',
    recorded_at: '2026-12-19T08:30:00.000Z',
    original: place('12 Palm Road, Osu, Accra', 'Opposite the pharmacy'),
    requested: place('4 Cedar Lane, Labone, Accra', 'By the blue gate'),
    note: 'The recipient is at the shop from now on.',
    attempt_id: null,
    agreement: null,
    decision: null,
    decided_at: null,
    decided_by_type: null,
    decision_note: null,
    ...overrides,
  };
}

/** What a call recorded as agreed: the recipient, a route said to be workable, the same day, and applied by the call. */
export const exactSameDayAgreement = (
  overrides: Partial<NonNullable<LocationChangeBody['agreement']>> = {},
): NonNullable<LocationChangeBody['agreement']> => ({
  agreed_by: 'RECIPIENT',
  route_workable: true,
  service_date: '2026-12-19',
  applied: true,
  ...overrides,
});

/** A request the call applied by rule in its own transaction: the agreement was exact, so the call confirmed the new place. */
export const appliedByRule = (overrides: Partial<LocationChangeBody> = {}): LocationChangeBody =>
  locationChange({
    id: REQUEST_B,
    recorded_by_type: 'OPS',
    attempt_id: LOCATION_ATTEMPT_ID,
    agreement: exactSameDayAgreement(),
    decision: 'APPLIED_BY_RULE',
    decided_at: '2026-12-19T08:31:00.000Z',
    decided_by_type: 'SYSTEM',
    ...overrides,
  });

/** A request an officer declined, with the note that says why. */
export const declined = (overrides: Partial<LocationChangeBody> = {}): LocationChangeBody =>
  locationChange({
    id: REQUEST_C,
    decision: 'DECLINED',
    decided_at: '2026-12-18T14:05:00.000Z',
    decided_by_type: 'STAFF',
    decision_note: 'The recipient asked for the old place again.',
    ...overrides,
  });

/** A request an officer accepted. */
export const accepted = (overrides: Partial<LocationChangeBody> = {}): LocationChangeBody =>
  locationChange({
    id: REQUEST_C,
    decision: 'ACCEPTED',
    decided_at: '2026-12-18T14:05:00.000Z',
    decided_by_type: 'STAFF',
    ...overrides,
  });

export const locationList = (items: readonly LocationChangeBody[]): LocationListBody => ({
  items: [...items],
});

/** The answer of a decision: the request as it was decided and the state of the call after it. */
export const decidedAnswer = (
  request: LocationChangeBody,
  confirmationState: string | null = 'AWAITING_ATTEMPT',
): LocationDecidedBody => ({ confirmation_state: confirmationState, request });
