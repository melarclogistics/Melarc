import { described } from '../platform/openapi/described-schema.js';

/**
 * The shapes of `listVendorPickupLocations` as the application describes them (S1.14): the contract's `VendorPickupLocation` with its
 * references followed, and the envelope the operation answers. The conformance check compares both with the contract.
 */
export const VENDOR_PICKUP_LOCATION_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'vendor_organization_id',
    'label',
    'location',
    'is_default',
    'active',
    'version',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    vendor_organization_id: { type: 'string', format: 'uuid' },
    label: { type: 'string' },
    location: {
      type: 'object',
      required: ['address'],
      properties: {
        address: { type: 'string' },
        landmark: { type: 'string' },
        map_link: { type: 'string', format: 'uri' },
        latitude: { type: 'number' },
        longitude: { type: 'number' },
      },
    },
    is_default: { type: 'boolean' },
    active: { type: 'boolean' },
    created_by: { type: 'string', format: 'uuid' },
    created_at: { type: 'string', format: 'date-time' },
    updated_by: { type: ['string', 'null'], format: 'uuid' },
    updated_at: { type: ['string', 'null'], format: 'date-time' },
    version: { type: 'string' },
  },
});

export const VENDOR_PICKUP_LOCATION_LIST = described({
  type: 'object',
  required: ['items'],
  properties: { items: { type: 'array', items: VENDOR_PICKUP_LOCATION_SCHEMA } },
});

const PLACE = {
  type: 'object',
  required: ['address'],
  properties: {
    address: { type: 'string' },
    landmark: { type: 'string' },
    map_link: { type: 'string', format: 'uri' },
    latitude: { type: 'number' },
    longitude: { type: 'number' },
  },
} as const;

/** `VendorPickupLocationCreate`: a label and a place, and **no default flag, no standing and no organisation** (the first location is the default by the rule, never by a member). */
export const VENDOR_PICKUP_LOCATION_CREATE_BODY = described({
  type: 'object',
  required: ['label', 'location'],
  additionalProperties: false,
  properties: { label: { type: 'string' }, location: PLACE },
});

/** `VendorPickupLocationUpdate`: the label, the place or both; neither the default nor the standing, each of which has an act of its own. */
export const VENDOR_PICKUP_LOCATION_UPDATE_BODY = described({
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: { label: { type: 'string' }, location: PLACE },
});
