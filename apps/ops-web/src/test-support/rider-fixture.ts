import type { components } from '@melarc/api-client';

/**
 * Real-shaped answers of the rider reads and acts, for tests (S0.60). Every field the contract requires is present and each value is synthetic.
 * The types are the contract's: nothing here describes the wire a second time.
 */
type RiderBody = components['schemas']['RiderSummary'];
type RiderDeviceBody = components['schemas']['RegisteredDevice'];
type EnrolmentGrantBody = components['schemas']['DeviceEnrolmentGrant'];
type RiderApplicationBody = components['schemas']['RiderApplication'];
type RiderStandingBody = components['schemas']['RiderStanding'];
type RiderDetailBody = components['schemas']['RiderDetail'];
type ReasonBody = components['schemas']['ReasonDefinition'];

export const RIDER_ID = '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a';
export const OTHER_RIDER_ID = '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c';
/** The hub of `sessionFixture`, so that a session's hubs name it. */
export const RIDER_HUB_ID = '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d';
export const RIDER_DEVICE_ID = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
export const RIDER_OFFICER_ID = '8b9c0d1e-2f3a-4b4c-9d5e-6f7a8b9c0d1e';

/** The two halves of a sentinel enrolment code: 43 base64url characters each, as the contract has them, and recognisable wherever they turn up. */
export const ENROLMENT_TOKEN = 'SentinelEnrolmentToken'.padEnd(43, 'x');
export const ENROLMENT_CHALLENGE = 'SentinelEnrolmentChallenge'.padEnd(43, 'y');
/** The whole of a version-1 code: 127 ASCII characters. */
export const ENROLMENT_URI = `melarc-rider://enrol/v1#token=${ENROLMENT_TOKEN}&challenge=${ENROLMENT_CHALLENGE}`;

/** Every form in which the code can turn up on a page, in a cache or in a request: whole, encoded, and each half alone. */
export const ENROLMENT_FORMS = [
  ENROLMENT_URI,
  encodeURIComponent(ENROLMENT_URI),
  ENROLMENT_TOKEN,
  ENROLMENT_CHALLENGE,
] as const;

export function riderFixture(overrides: Partial<RiderBody> = {}): RiderBody {
  return {
    id: RIDER_ID,
    full_name: 'Kwame Mensah',
    phone: '+233201234567',
    status: 'ACTIVE',
    primary_hub_id: RIDER_HUB_ID,
    pin_established: true,
    has_active_device: true,
    ...overrides,
  };
}

export function riderDeviceFixture(overrides: Partial<RiderDeviceBody> = {}): RiderDeviceBody {
  return {
    id: RIDER_DEVICE_ID,
    principal_type: 'RIDER',
    principal_id: RIDER_ID,
    device_kind: 'RIDER_ANDROID_KEYPAIR',
    status: 'ACTIVE',
    registered_at: '2026-10-20T09:00:00Z',
    registered_by: RIDER_OFFICER_ID,
    ...overrides,
  };
}

/** A rider with no device at all: neither a PIN nor a device, as a rider is before the first binding. */
export const unboundRider = (overrides: Partial<RiderBody> = {}): RiderBody =>
  riderFixture({ pin_established: false, has_active_device: false, ...overrides });

/** The officer who made a rider (SLICE-009), and another who decides it. */
export const RIDER_MAKER_ID = '9d0e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a';
export const RIDER_DECIDER_ID = 'a0b1c2d3-e4f5-4a6b-9c7d-8e9f0a1b2c3d';

/**
 * Who made a rider and who decided it (`RiderApplication`, SLICE-009 5.133.0): returned only to a reader whose grant of the approve key reaches the rider's hub. Pending by default:
 * made, and not decided.
 */
export function riderApplicationFixture(
  overrides: Partial<RiderApplicationBody> = {},
): RiderApplicationBody {
  return {
    outcome: 'PENDING',
    made_by: RIDER_MAKER_ID,
    made_by_name: 'Ama Owusu',
    made_at: '2026-12-01T09:00:00Z',
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    rejection_reason_code: null,
    ...overrides,
  };
}

/** A rider that waits for approval: made, with no PIN and no device, as `createRiderIdentity` answers. */
export const pendingRider = (overrides: Partial<RiderBody> = {}): RiderBody =>
  unboundRider({ status: 'PENDING_APPROVAL', ...overrides });

/**
 * What a rider's standing adds to its record (`RiderStanding`, SLICE-009 5.134.0), for every reader: no run in progress and no grounds, as an active rider has them. The grounds are set exactly
 * while the rider is suspended, so a test of a suspended rider says which (`riderDetailFixture` gives a suspended rider one of the four when it is not told).
 */
export function riderStandingFixture(
  overrides: Partial<RiderStandingBody> = {},
): RiderStandingBody {
  return { holds_run_in_progress: false, suspension_grounds: null, ...overrides };
}

/**
 * `getRider` answers: the rider, the devices the rider has held, the standing (required of every answer) and, for a reader who may see it, the application. The standing is that of the rider's
 * status unless it is given: grounds for a suspended rider, none for any other, and no run in progress.
 */
export function riderDetailFixture(
  rider: RiderBody = riderFixture(),
  devices: RiderDeviceBody[] = [riderDeviceFixture({ principal_id: rider.id })],
  application?: RiderApplicationBody,
  standing: RiderStandingBody = riderStandingFixture({
    suspension_grounds: rider.status === 'SUSPENDED' ? 'POLICY_OR_CONDUCT_VIOLATION' : null,
  }),
): RiderDetailBody {
  return { rider, devices, standing, ...(application === undefined ? {} : { application }) };
}

/** The reasons of the rider-profile-rejection domain, as `listReasonDefinitions` answers them for `approveRiderIdentity` on its rejecting branch (SLICE-009). */
export function riderRejectionReasons(): ReasonBody[] {
  const reason = (code: string, label: string): ReasonBody => ({
    code,
    domain: 'RIDER_PROFILE_REJECTION',
    label,
    attribution: 'MELARC',
    active: true,
    consumesDeliveryAttempt: false,
    requiresNote: false,
    permittedOperations: [{ operationId: 'approveRiderIdentity', branch: 'APPROVAL_REJECTED' }],
  });
  return [
    reason('RIDER_DETAILS_INCORRECT', 'Rider details require correction'),
    reason('RIDER_CREATION_NOT_AUTHORISED', 'Rider creation not authorised'),
  ];
}

/** The answer to a registration. It lapses `lifetimeMs` after it is made, as the server's does. */
export function enrolmentGrantFixture(
  overrides: Partial<EnrolmentGrantBody> = {},
  lifetimeMs = 5 * 60 * 1000,
): EnrolmentGrantBody {
  return {
    enrolment_uri: ENROLMENT_URI,
    expires_at: new Date(Date.now() + lifetimeMs).toISOString(),
    rider_id: RIDER_ID,
    ...overrides,
  };
}
