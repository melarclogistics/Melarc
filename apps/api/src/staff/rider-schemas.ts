import {
  ENROLMENT_URI_LENGTH,
  ENROLMENT_URI_PATTERN,
} from '../platform/auth/rider/enrolment-uri.js';
import { RIDER_STATUSES } from '../platform/auth/rider/rider-vocabulary.js';
import { REGISTERED_DEVICE_SCHEMA } from '../platform/auth/vendor/vendor-setup-schemas.js';
import { described } from '../platform/openapi/described-schema.js';
import { NOTE_MAX_LENGTH } from './staff-note.js';
import { SUSPENSION_GROUNDS } from './suspension-grounds.js';

/**
 * The shapes of the rider reads as the application describes them (`RiderSummary`, `RiderDetail` and the list's envelope of the contract);
 * the conformance check compares them with the contract. **No credential property, ever** (domain-model.md section 6.8; AC-SLICE-000-113):
 * not the PIN, its hash, its generation, the failed-attempt count, the lock, a device's key or an attestation. A rider is **identity and
 * readiness** (`pin_established`, `has_active_device`).
 */
export const RIDER_SUMMARY_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'full_name',
    'phone',
    'status',
    'primary_hub_id',
    'pin_established',
    'has_active_device',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    full_name: { type: 'string' },
    phone: { type: 'string' },
    status: { type: 'string', enum: [...RIDER_STATUSES] },
    primary_hub_id: { type: 'string', format: 'uuid' },
    pin_established: { type: 'boolean' },
    has_active_device: { type: 'boolean' },
  },
});

/**
 * `RiderApplication` (SLICE-009, contract 5.133.0): who made a rider and who decided it, returned only to a reader whose grant of `staff.identity.approve` reaches the rider's hub. `outcome` says what the decision was, so that a
 * rejection never reads as an approval; a screen's label is *decided by*, whatever the outcome. No address, number or credential of an officer is represented: a name and an identifier.
 */
export const RIDER_APPLICATION_SCHEMA = described({
  type: 'object',
  required: ['outcome', 'made_by', 'made_at'],
  properties: {
    outcome: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
    made_by: { type: 'string', format: 'uuid' },
    made_by_name: { type: ['string', 'null'] },
    made_at: { type: 'string', format: 'date-time' },
    decided_by: { type: ['string', 'null'], format: 'uuid' },
    decided_by_name: { type: ['string', 'null'] },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
    rejection_reason_code: { type: ['string', 'null'] },
  },
});

/**
 * `RiderStandingRun` (contract 5.136.0): a run that the standing of a rider leaves Ops to resolve, named only to a reader who holds the read of runs at the run's hub.
 */
export const RIDER_STANDING_RUN_SCHEMA = described({
  type: 'object',
  required: ['id', 'state', 'service_date', 'assigned_to_rider'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    state: { type: 'string', enum: ['DISPATCHED', 'IN_PROGRESS'] },
    service_date: { type: 'string', format: 'date' },
    assigned_to_rider: { type: 'boolean' },
  },
});

/**
 * `RiderStanding` (SLICE-009, Milestone B, contract 5.134.0): what a rider's standing adds to its record, **for every reader**: the grounds of the suspension in force (null unless the rider is `SUSPENDED`) and whether the rider holds the custody of a pickup run that is in
 * progress (D-09-06), **a derived fact that refuses nothing and is no part of the record's version**.
 */
export const RIDER_STANDING_SCHEMA = described({
  type: 'object',
  required: ['holds_run_in_progress', 'suspension_grounds'],
  properties: {
    holds_run_in_progress: { type: 'boolean' },
    suspension_grounds: { type: ['string', 'null'], enum: [...SUSPENSION_GROUNDS, null] },
    runs: { type: 'array', maxItems: 10, items: RIDER_STANDING_RUN_SCHEMA },
  },
});

export const RIDER_DETAIL_SCHEMA = described({
  type: 'object',
  required: ['rider', 'devices', 'standing'],
  properties: {
    rider: RIDER_SUMMARY_SCHEMA,
    devices: { type: 'array', items: REGISTERED_DEVICE_SCHEMA },
    application: RIDER_APPLICATION_SCHEMA,
    standing: RIDER_STANDING_SCHEMA,
  },
});

/**
 * `RiderIdentityCreate`: a name, a number and a hub, and **nothing else**. There is no `status` (a settable status would let a caller create a rider `ACTIVE` and bypass 30.8's independent approval), no PIN (the rider sets it
 * privately at enrolment), no device and no `created_by` or `approved_by` (the maker is the authenticated caller).
 */
export const RIDER_IDENTITY_CREATE_BODY = described({
  type: 'object',
  required: ['full_name', 'phone', 'primary_hub_id'],
  additionalProperties: false,
  properties: {
    full_name: { type: 'string' },
    phone: { type: 'string' },
    primary_hub_id: { type: 'string', format: 'uuid' },
  },
});

/** `RiderIdentityApproval`: the decision, the reason a rejection must give and an optional note. No status, field or approver: an approver who could alter what they approve would not be a checker. */
export const RIDER_IDENTITY_APPROVAL_BODY = described({
  type: 'object',
  required: ['approved'],
  additionalProperties: false,
  properties: {
    approved: { type: 'boolean' },
    reason_code: { type: 'string' },
    note: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

/**
 * `RiderAvailabilityChange`: a status among the three availability statuses and an optional note, **and nothing else** (no reason code, no session, no device, no grounds). A status outside the three is `VALIDATION_FAILED`.
 */
export const RIDER_AVAILABILITY_BODY = described({
  type: 'object',
  required: ['status'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'] },
    note: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

/** `RiderSuspension`: one of the four grounds and a reason, both required, and the enum closed (a fifth ground is a decision of the Product Owner). */
export const RIDER_SUSPENSION_BODY = described({
  type: 'object',
  required: ['grounds', 'reason'],
  additionalProperties: false,
  properties: {
    grounds: { type: 'string', enum: [...SUSPENSION_GROUNDS] },
    reason: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

/** `RiderReactivation`: a reason and nothing else. A reactivation restores no session and selects nothing. */
export const RIDER_REACTIVATION_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: {
    reason: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

/** `RiderOffboarding`: a reason and nothing else. An offboarding is not maker-checker and names no second approver. */
export const RIDER_OFFBOARDING_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: {
    reason: { type: 'string', maxLength: NOTE_MAX_LENGTH },
  },
});

export const RIDER_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: RIDER_SUMMARY_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

/**
 * `DeviceEnrolmentGrant`: what `registerRiderDevice` and `reregisterRiderDevice` answer. The URI is the one place the grant's token and the
 * attestation challenge appear (served `no-store`, never logged or audited); there is no PIN, no key and no session in it.
 */
export const DEVICE_ENROLMENT_GRANT_SCHEMA = described({
  type: 'object',
  required: ['enrolment_uri', 'expires_at'],
  additionalProperties: false,
  properties: {
    enrolment_uri: {
      type: 'string',
      pattern: ENROLMENT_URI_PATTERN,
      minLength: ENROLMENT_URI_LENGTH,
      maxLength: ENROLMENT_URI_LENGTH,
    },
    expires_at: { type: 'string', format: 'date-time' },
    rider_id: { type: 'string', format: 'uuid' },
  },
});

/** `DeviceRevocation`: a reason of the catalogue's revocation domain and nothing else; no identifier of a device, and no replacement. */
export const DEVICE_REVOCATION_BODY = described({
  type: 'object',
  required: ['reason_code'],
  additionalProperties: false,
  properties: {
    reason_code: { type: 'string' },
  },
});

/** `RiderDeviceReregistration`: a reason of the catalogue and how the rider's identity was verified in person; no identifier of a device. */
export const RIDER_DEVICE_REREGISTRATION_BODY = described({
  type: 'object',
  required: ['reason_code', 'verification_note'],
  additionalProperties: false,
  properties: {
    reason_code: { type: 'string' },
    verification_note: { type: 'string', minLength: 1 },
  },
});
