import type { components } from '@melarc/api-client';

import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';

/**
 * What the rider screens (S0.60) believe of an answer, judged field by field before anything is drawn, as the identity and vendor screens'
 * are (`staff-shape.ts`, `vendor-shape.ts`). The contract gives a rider's **identity and readiness only** (name, phone, status, hub, whether a
 * PIN is set and whether a device is `ACTIVE`) and a device's identity and status: never a PIN, a hash, a key or an attestation. The shapes
 * here read those fields and no other, so a field a server should never send has nowhere to go.
 *
 * The one exception to "a screen holds no credential" is the enrolment grant (`parseEnrolmentGrant`): the version-1 URI of a QR code is a
 * short-lived bearer credential that the officer's browser must hold to draw it. Its parser accepts the one exact form, and the page that
 * holds it keeps it in memory only (`useTransientSecret`).
 */
export type RiderView = components['schemas']['RiderSummary'];
export type RiderStatus = RiderView['status'];
export type RiderDeviceView = components['schemas']['RegisteredDevice'];
export type RiderDeviceStatus = RiderDeviceView['status'];

export interface RiderPageView {
  readonly items: readonly RiderView[];
  readonly nextPageToken: string | null;
}

/**
 * Who made a rider and who decided it (SLICE-009): **present only for a reader whose grant of the approve key reaches the rider's hub**, and absent for every other reader, so a page that
 * has none draws no officer. Each optional field of the contract is read as `null` when it is absent.
 */
export type RiderApplicationView = Required<components['schemas']['RiderApplication']>;
export type RiderApplicationOutcome = RiderApplicationView['outcome'];

/**
 * What a rider's standing adds to its record (SLICE-009, Milestone B): whether the rider holds the custody of a pickup run in progress, and the grounds of the suspension in force. **Present in
 * every answer for every reader**, so a record without it is refused whole (`parseRiderDetail`) and never read as a rider with no run: **a missing fact is not a false one.**
 */
export type RiderStandingView = components['schemas']['RiderStanding'];
/** A run the standing names (contract 5.136.0): a reference to a dispatched run that cannot start, or to a run whose goods the rider holds. The server names a run only to a reader who may read it. */
export type RiderStandingRunView = components['schemas']['RiderStandingRun'];
/** The four grounds of a suspension, and the set is closed. */
export type RiderGrounds = NonNullable<RiderStandingView['suspension_grounds']>;
/** The three statuses a rider's availability moves among. */
export type RiderAvailability = components['schemas']['RiderAvailabilityChange']['status'];

export interface RiderDetailView {
  readonly rider: RiderView;
  readonly devices: readonly RiderDeviceView[];
  readonly application?: RiderApplicationView;
  readonly standing: RiderStandingView;
}

/** A rider, the devices the rider has held and the version the next act on the rider takes: the `ETag` of the read (or of the act's answer), exactly as sent. */
export interface RiderRecord extends RiderDetailView {
  readonly etag: string;
}

/**
 * What a registration answers: the whole of the QR code and when it lapses. **The URI is a credential**: it is a transient secret, held in
 * memory by the one page that draws it, and written nowhere else (not a query, a storage, the address, a log or an attribute).
 */
export interface EnrolmentGrantView {
  readonly enrolmentUri: string;
  readonly expiresAt: string;
}

export const RIDER_STATUSES = [
  'PENDING_APPROVAL',
  'ACTIVE',
  'INACTIVE',
  'TEMPORARILY_UNAVAILABLE',
  'SUSPENDED',
  'OFFBOARDED',
  'REJECTED',
] as const;

const DEVICE_STATUSES = ['ACTIVE', 'REPLACED', 'REVOKED'] as const;

const APPLICATION_OUTCOMES = ['PENDING', 'APPROVED', 'REJECTED'] as const;

const RUN_STATES = ['DISPATCHED', 'IN_PROGRESS'] as const;
/** The most runs a record names (the contract's `maxItems`): a record that names more is not the API's. */
export const MAX_RUNS_NAMED = 10;
const CALENDAR_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** The four grounds of a suspension, in the contract's order (the order a field offers them in). Held to the contract by `test/rider-contract.test.ts`. */
export const RIDER_SUSPENSION_GROUNDS = [
  'SAFETY_VIOLATION',
  'POLICY_OR_CONDUCT_VIOLATION',
  'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
  'SECURITY_BREACH',
] as const satisfies readonly RiderGrounds[];

/** The three availability statuses, in the order a field lists them. Held to the contract by `test/rider-contract.test.ts`. */
export const RIDER_AVAILABILITY_STATUSES = [
  'ACTIVE',
  'INACTIVE',
  'TEMPORARILY_UNAVAILABLE',
] as const satisfies readonly RiderAvailability[];

/** The fields each guard reads, held to the contract by `test/rider-contract.test.ts` (the way `STAFF_FIELDS` is for the identity screens). */
export const RIDER_FIELDS = {
  RiderSummary: {
    required: [
      'id',
      'full_name',
      'phone',
      'status',
      'primary_hub_id',
      'pin_established',
      'has_active_device',
    ],
    optional: [],
    enums: { status: RIDER_STATUSES },
  },
  RiderDetail: {
    required: ['rider', 'devices', 'standing'],
    optional: ['application'],
    enums: {},
  },
  RiderStanding: {
    required: ['holds_run_in_progress', 'suspension_grounds'],
    optional: ['runs'],
    enums: { suspension_grounds: RIDER_SUSPENSION_GROUNDS },
  },
  RiderStandingRun: {
    required: ['id', 'state', 'service_date', 'assigned_to_rider'],
    optional: [],
    enums: { state: RUN_STATES },
  },
  RiderApplication: {
    required: ['outcome', 'made_by', 'made_at'],
    optional: [
      'made_by_name',
      'decided_by',
      'decided_by_name',
      'decided_at',
      'rejection_reason_code',
    ],
    enums: { outcome: APPLICATION_OUTCOMES },
  },
  RegisteredDevice: {
    required: ['id', 'principal_type', 'principal_id', 'device_kind', 'status'],
    optional: ['registered_at', 'registered_by'],
    enums: { status: DEVICE_STATUSES },
  },
  DeviceEnrolmentGrant: {
    required: ['enrolment_uri', 'expires_at'],
    optional: ['rider_id'],
    enums: {},
  },
} as const;

/** A phone number as the rider's records hold it: E.164, nothing folded or completed. */
const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * The version-1 enrolment URI of the contract (`DeviceEnrolmentGrant.enrolment_uri`; SECURITY_DESIGN.md section 13.6): the exact scheme, host
 * and path, one token and one challenge in the fragment, each 32 random bytes as 43 unpadded base64url characters, so exactly 127 ASCII
 * characters. Anything else is not a code the Rider app will take, and is not drawn.
 */
export const ENROLMENT_URI =
  /^melarc-rider:\/\/enrol\/v1#token=[A-Za-z0-9_-]{43}&challenge=[A-Za-z0-9_-]{43}$/;
export const ENROLMENT_URI_LENGTH = 127;

const MAX_PAGE_ITEMS = 100;
/** A rider holds few devices over a career; a list far beyond what a business keeps is not the API's. */
const MAX_DEVICES = 200;
const MAX_TOKEN = 2048;

/** One rider of the roster or the record, or nothing when it is not one the screens may show. */
export function parseRider(body: unknown): RiderView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const name = lineOf(body.full_name);
  const hub = uuidOf(body.primary_hub_id);
  if (
    id === undefined ||
    name === undefined ||
    hub === undefined ||
    typeof body.phone !== 'string' ||
    !E164.test(body.phone) ||
    !isOneOf(RIDER_STATUSES, body.status) ||
    typeof body.pin_established !== 'boolean' ||
    typeof body.has_active_device !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id,
    full_name: name,
    phone: body.phone,
    status: body.status,
    primary_hub_id: hub,
    pin_established: body.pin_established,
    has_active_device: body.has_active_device,
  };
}

/** A page of `listRiders`. */
export function parseRiderPage(body: unknown): RiderPageView | undefined {
  if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_PAGE_ITEMS) {
    return undefined;
  }
  const items = body.items.map(parseRider);
  const token = body.next_page_token;
  if (items.some((item) => item === undefined)) return undefined;
  if (
    token !== null &&
    (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN)
  ) {
    return undefined;
  }
  return { items: items as RiderView[], nextPageToken: token };
}

/** One device of the rider: its id, its status and when it was registered and by whom. Never a key, a hash or an attestation. */
export function parseRiderDevice(body: unknown, riderId: string): RiderDeviceView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const registeredAt = optional(body.registered_at, instantOf);
  const registeredBy = optional(body.registered_by, uuidOf);
  if (
    id === undefined ||
    body.principal_type !== 'RIDER' ||
    typeof body.principal_id !== 'string' ||
    body.principal_id.toLowerCase() !== riderId.toLowerCase() ||
    body.device_kind !== 'RIDER_ANDROID_KEYPAIR' ||
    !isOneOf(DEVICE_STATUSES, body.status) ||
    registeredAt === undefined ||
    registeredBy === undefined
  ) {
    return undefined;
  }
  return {
    id,
    principal_type: 'RIDER',
    principal_id: body.principal_id,
    device_kind: 'RIDER_ANDROID_KEYPAIR',
    status: body.status,
    ...(registeredAt === null ? {} : { registered_at: registeredAt }),
    registered_by: registeredBy,
  };
}

/** A code of the reason catalogue, as `listReasonDefinitions` gives one. */
const REASON_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const reasonCodeOf = (value: unknown): string | undefined =>
  typeof value === 'string' && REASON_CODE.test(value) ? value : undefined;

/** The outcome an application has while the rider is at this status (`RiderApplication.outcome`): pending while it waits, rejected when refused, approved for every other status. */
function outcomeOf(status: RiderStatus): RiderApplicationOutcome {
  if (status === 'PENDING_APPROVAL') return 'PENDING';
  if (status === 'REJECTED') return 'REJECTED';
  return 'APPROVED';
}

/**
 * Who made the rider and who decided it, or nothing when it is not one the screens may show. **An application that disagrees with the rider's status is refused**, so that a rejection
 * is never drawn as an approval nor a waiting rider as decided; a waiting rider has no decision, and only a rejection carries a reason.
 */
export function parseRiderApplication(
  body: unknown,
  status: RiderStatus,
): RiderApplicationView | undefined {
  if (!isRecord(body) || !isOneOf(APPLICATION_OUTCOMES, body.outcome)) return undefined;
  const madeBy = uuidOf(body.made_by);
  const madeAt = instantOf(body.made_at);
  const madeByName = optional(body.made_by_name, lineOf);
  const decidedBy = optional(body.decided_by, uuidOf);
  const decidedByName = optional(body.decided_by_name, lineOf);
  const decidedAt = optional(body.decided_at, instantOf);
  const reason = optional(body.rejection_reason_code, reasonCodeOf);
  if (
    madeBy === undefined ||
    madeAt === undefined ||
    madeByName === undefined ||
    decidedBy === undefined ||
    decidedByName === undefined ||
    decidedAt === undefined ||
    reason === undefined ||
    body.outcome !== outcomeOf(status) ||
    (body.outcome === 'PENDING' &&
      (decidedBy !== null || decidedByName !== null || decidedAt !== null)) ||
    (body.outcome !== 'REJECTED' && reason !== null)
  ) {
    return undefined;
  }
  return {
    outcome: body.outcome,
    made_by: madeBy,
    made_by_name: madeByName,
    made_at: madeAt,
    decided_by: decidedBy,
    decided_by_name: decidedByName,
    decided_at: decidedAt,
    rejection_reason_code: reason,
  };
}

/**
 * What a rider's standing adds to its record, or nothing when it is not one the screens may show (SLICE-009, Milestone B). **Both facts are required**: whether the rider holds a run in
 * progress is a boolean the answer gives, and the grounds are one of the four or `null`, never absent, so a record that leaves either out is refused and never read as a rider with no run.
 * **Grounds that disagree with the status are refused**: they are set exactly while the rider is `SUSPENDED` (the table holds the same rule), so a suspension is never drawn without its
 * grounds, nor grounds drawn for a rider who is not suspended.
 */
export function parseRiderStanding(
  body: unknown,
  status: RiderStatus,
): RiderStandingView | undefined {
  if (!isRecord(body) || typeof body.holds_run_in_progress !== 'boolean') return undefined;
  const grounds = body.suspension_grounds;
  if (grounds !== null && !isOneOf(RIDER_SUSPENSION_GROUNDS, grounds)) return undefined;
  if ((grounds !== null) !== (status === 'SUSPENDED')) return undefined;
  const runs = parseRiderStandingRuns(body.runs);
  if (runs === undefined) return undefined;
  const standing = {
    holds_run_in_progress: body.holds_run_in_progress,
    suspension_grounds: grounds,
  };
  return runs.length === 0 ? standing : { ...standing, runs: [...runs] };
}

/** One run the standing names, or nothing when it is not one the screen may link to: an identifier, a state of the two, a calendar date and whether the run is the rider's own. */
function parseRiderStandingRun(body: unknown): RiderStandingRunView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  if (
    id === undefined ||
    !isOneOf(RUN_STATES, body.state) ||
    typeof body.service_date !== 'string' ||
    !CALENDAR_DATE.test(body.service_date) ||
    typeof body.assigned_to_rider !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id,
    state: body.state,
    service_date: body.service_date,
    assigned_to_rider: body.assigned_to_rider,
  };
}

/**
 * The runs of a standing: absent is none (the server names a run only to a reader of it, and says nothing to the others), and anything that is not a list of at most ten well-formed runs is a standing that is refused whole, so that a link is never drawn to
 * what is not a run.
 */
function parseRiderStandingRuns(body: unknown): readonly RiderStandingRunView[] | undefined {
  if (body === undefined) return [];
  if (!Array.isArray(body) || body.length > MAX_RUNS_NAMED) return undefined;
  const runs = body.map(parseRiderStandingRun);
  return runs.some((each) => each === undefined) ? undefined : (runs as RiderStandingRunView[]);
}

/**
 * `getRider`: the rider, every device the rider has held, the standing and, for a reader who may see it, the application. **The standing is required** (`parseRiderStanding`): a record without
 * it is refused whole, so that the page says the rider could not be read and offers *Try again*, and never draws a rider with no run.
 */
export function parseRiderDetail(body: unknown): RiderDetailView | undefined {
  if (!isRecord(body) || !Array.isArray(body.devices) || body.devices.length > MAX_DEVICES) {
    return undefined;
  }
  const rider = parseRider(body.rider);
  if (rider === undefined) return undefined;
  const devices = body.devices.map((device) => parseRiderDevice(device, rider.id));
  if (devices.some((device) => device === undefined)) return undefined;
  const standing = parseRiderStanding(body.standing, rider.status);
  if (standing === undefined) return undefined;
  if (body.application === undefined) {
    return { rider, devices: devices as RiderDeviceView[], standing };
  }
  const application = parseRiderApplication(body.application, rider.status);
  if (application === undefined) return undefined;
  return { rider, devices: devices as RiderDeviceView[], application, standing };
}

/**
 * The rider of a record, judged as the roster's riders are and **nothing else of the record**: for a read that wants the rider's name and no more (`useRiderName`), so that it depends on
 * neither the devices nor the standing, which no name needs.
 */
export function parseRiderOfRecord(body: unknown): RiderView | undefined {
  return isRecord(body) ? parseRider(body.rider) : undefined;
}

/**
 * The answer of `registerRiderDevice` and `reregisterRiderDevice` for the rider asked for, or nothing when it is not one: the exact version-1
 * URI and the moment it lapses. A grant that names another rider is not the one asked for. The result holds the credential and nothing else.
 */
export function parseEnrolmentGrant(
  body: unknown,
  riderId: string,
): EnrolmentGrantView | undefined {
  if (!isRecord(body)) return undefined;
  const expiresAt = instantOf(body.expires_at);
  const named = optional(body.rider_id, uuidOf);
  if (
    typeof body.enrolment_uri !== 'string' ||
    body.enrolment_uri.length !== ENROLMENT_URI_LENGTH ||
    !ENROLMENT_URI.test(body.enrolment_uri) ||
    expiresAt === undefined ||
    named === undefined ||
    (named !== null && named.toLowerCase() !== riderId.toLowerCase())
  ) {
    return undefined;
  }
  return { enrolmentUri: body.enrolment_uri, expiresAt };
}
