import type { CopyRule } from './problem-copy';

/**
 * The words of the acts on a vendor's saved pickup locations (SLICE-008, Milestone B), keyed by operation, context and code like the rest of the table, and **drafts for the Product Owner to
 * approve**. Each says what happened and what the person can do, in the interface's voice: no apology, no blame, no value the person typed, and nothing about a role or a key.
 */
const OTHER_HUB = 'This vendor belongs to a hub your account does not work in.';
const NO_LOCATION =
  'This location could not be found. It may have been removed, or the list may have changed: read it again.';
const REFUSED_FIELDS = 'The location was not saved. Check the fields marked and try again.';

const FIELD_WORDS = (operation: string): CopyRule[] => [
  {
    operation,
    code: 'VALIDATION_FAILED',
    context: 'label',
    text: 'Give the location a short name on one line, for example Main shop.',
  },
  {
    operation,
    code: 'VALIDATION_FAILED',
    context: 'address',
    text: 'Enter the address to collect from, on one line.',
  },
  {
    operation,
    code: 'VALIDATION_FAILED',
    context: 'landmark',
    text: 'Enter what people find it by on one line, or leave it empty.',
  },
  { operation, code: 'VALIDATION_FAILED', text: REFUSED_FIELDS },
];

export const VENDOR_LOCATION_COPY: readonly CopyRule[] = [
  // Saving a location.
  {
    operation: 'createVendorPickupLocation',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t save a location for this vendor. Ask an administrator for access.',
  },
  { operation: 'createVendorPickupLocation', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'createVendorPickupLocation',
    code: 'NOT_FOUND',
    text: 'This vendor could not be found.',
  },
  {
    operation: 'createVendorPickupLocation',
    code: 'STATE_CONFLICT',
    // A location is added for an approved vendor alone, so this is a vendor suspended while the form was open, or a list that changed (the Product Owner's ruling and words of 7 December 2026).
    text: 'Nothing was saved. The vendor is no longer active, or the list changed while you were saving: read the record again.',
  },
  {
    operation: 'createVendorPickupLocation',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Read the list, then start again if the location is not there.',
  },
  ...FIELD_WORDS('createVendorPickupLocation'),

  // Changing one.
  {
    operation: 'updateVendorPickupLocation',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t change this vendor’s saved locations, or this one belongs to a hub it does not work in.',
  },
  { operation: 'updateVendorPickupLocation', code: 'NOT_FOUND', text: NO_LOCATION },
  {
    operation: 'updateVendorPickupLocation',
    code: 'STATE_CONFLICT',
    text: 'This location changed after you opened it, so nothing was changed. Read the list again, then try again.',
  },
  ...FIELD_WORDS('updateVendorPickupLocation'),

  // The default.
  {
    operation: 'setDefaultVendorPickupLocation',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t change this vendor’s saved locations, or this one belongs to a hub it does not work in.',
  },
  { operation: 'setDefaultVendorPickupLocation', code: 'NOT_FOUND', text: NO_LOCATION },
  {
    operation: 'setDefaultVendorPickupLocation',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this location changed after you opened it, is retired, or already is the default. Read the list again.',
  },

  // Retiring one.
  {
    operation: 'deactivateVendorPickupLocation',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t change this vendor’s saved locations, or this one belongs to a hub it does not work in.',
  },
  { operation: 'deactivateVendorPickupLocation', code: 'NOT_FOUND', text: NO_LOCATION },
  {
    operation: 'deactivateVendorPickupLocation',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this location changed after you opened it, is already retired, or is the default while another is in use. Read the list again.',
  },
];
