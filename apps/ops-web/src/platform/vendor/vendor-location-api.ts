import type { ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { parseVendorPickupLocations, type VendorPickupLocationView } from '../pickup/pickup-shape';

/**
 * The four acts on a vendor's saved pickup locations (SLICE-008, Milestone B), each judged before it is believed: the answer is a location of the organisation the act was for, with the
 * version the next act is sent on (`pickup-shape.ts`). The version read is sent exactly as it came (`If-Match`); the creation takes an `Idempotency-Key`, so a lost answer is sent again
 * under the same key and cannot save a place twice. **A location has no default flag and no standing to send**: the default and the retirement are acts of their own.
 */
export interface LocationFields {
  readonly label: string;
  readonly address: string;
  readonly landmark: string;
}

const bodyOf = (fields: LocationFields) => ({
  label: fields.label,
  location: {
    address: fields.address,
    ...(fields.landmark === '' ? {} : { landmark: fields.landmark }),
  },
});

function oneOf(data: unknown, organisationId: string, status: number): VendorPickupLocationView {
  const parsed = parseVendorPickupLocations({ items: [data] }, organisationId);
  const location = parsed?.[0];
  if (location === undefined) throw unexpectedResponse(status);
  return location;
}

/** `createVendorPickupLocation`: a new location, the default if the vendor has none. */
export async function createVendorLocation(
  client: ApiClient,
  organisationId: string,
  fields: LocationFields,
  idempotencyKey: string,
): Promise<VendorPickupLocationView> {
  const answer = answerOf(
    await client.POST('/vendor-organizations/{id}/pickup-locations', {
      params: { path: { id: organisationId }, header: { 'Idempotency-Key': idempotencyKey } },
      body: bodyOf(fields),
    }),
  );
  return oneOf(answer.data, organisationId, answer.status);
}

/** `updateVendorPickupLocation`: the label and the place, on the version read. */
export async function updateVendorLocation(
  client: ApiClient,
  organisationId: string,
  id: string,
  version: string,
  fields: LocationFields,
): Promise<VendorPickupLocationView> {
  const answer = answerOf(
    await client.PATCH('/vendor-pickup-locations/{id}', {
      params: { path: { id }, header: { 'If-Match': version } },
      body: bodyOf(fields),
    }),
  );
  return oneOf(answer.data, organisationId, answer.status);
}

/** `setDefaultVendorPickupLocation`: this one becomes the vendor's default, and the previous one stops being it, in one act. */
export async function setDefaultVendorLocation(
  client: ApiClient,
  organisationId: string,
  id: string,
  version: string,
): Promise<VendorPickupLocationView> {
  const answer = answerOf(
    await client.POST('/vendor-pickup-locations/{id}/default', {
      params: { path: { id }, header: { 'If-Match': version } },
    }),
  );
  return oneOf(answer.data, organisationId, answer.status);
}

/** `deactivateVendorPickupLocation`: retired and kept; a booking already made is not changed. */
export async function deactivateVendorLocation(
  client: ApiClient,
  organisationId: string,
  id: string,
  version: string,
): Promise<VendorPickupLocationView> {
  const answer = answerOf(
    await client.POST('/vendor-pickup-locations/{id}/deactivate', {
      params: { path: { id }, header: { 'If-Match': version } },
    }),
  );
  return oneOf(answer.data, organisationId, answer.status);
}
