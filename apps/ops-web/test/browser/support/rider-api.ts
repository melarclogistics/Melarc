import type { Page, Route } from '@playwright/test';

import { answerQueueSummary } from './queue-summary';

/**
 * What the browser tests of the rider screens (S0.60) put in place of the API. A small, stateful stand-in for the operations the four screens
 * use: registering a first device makes a grant and nothing else (the rider's record changes only when the handset finishes, which a test says
 * with `finishEnrolment`), replacing needs the version read, and a revoke ends the device. Every request is recorded as the browser sent it
 * (method, path, query, the headers that matter, the body), and any other request to `/api` is a failure of the test: it is answered with a
 * network error and listed in `unexpected`, which a test asserts is empty.
 *
 * Rider onboarding (SLICE-009) adds the creation (a rider made waiting for approval, one per key, a phone already held refused at the phone) and the decision (on the version read,
 * for a rider who waits; approval makes the rider active and issues nothing); the application is sent only to a session that holds the approve key, with an officer's address planted in
 * it.
 *
 * Rider standing (SLICE-009, Milestone B) adds the four acts, answered as the API answers them: each takes the key of its own act (`PERMISSION_DENIED` otherwise), the version read
 * (`If-Match`, exactly as read) and **no `Idempotency-Key`**, judges its body before the record's version and status (`VALIDATION_FAILED` for a status or grounds outside the lists, a free
 * text of more than one line or with an address or a number in it; `REASON_REQUIRED` for a blank reason), and answers a stale version, or a status the act does not start from, with
 * `STATE_CONFLICT` and nothing written. What it does to the rider is what the table does: a move out of `ACTIVE` ends the rider's session (`sessionLive`) and a move back restores none;
 * a suspension keeps the device and carries its grounds; an offboarding revokes the `ACTIVE` device. **Every answer is the record as it now stands, with the standing** (the grounds in
 * force, and whether the rider holds a run in progress, which a test sets and which is no part of the version) **and the new `ETag`**.
 *
 * Everything in the answers is synthetic and says so. Where a test needs to prove that a credential cannot reach a screen, the stand-in plants
 * one in an answer that never carries it (a PIN hash, a key, an attestation), and the test looks for it. The enrolment codes are sentinels: each
 * is a well-formed version-1 code, so that the page draws it, and recognisable wherever it might turn up.
 */
const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export const IDS = {
  me: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
  session: '3f4c6b0e-0d8a-4a6e-9f55-1b2f0c9d7e11',
  hub: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d',
  otherHub: '9d0e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a',
  kwame: '4d5e6f7a-8b9c-4d0e-8f1a-2b3c4d5e6f7a',
  ama: '6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c',
  esi: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  farAway: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
  device: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
  officer: '8b9c0d1e-2f3a-4b4c-9d5e-6f7a8b9c0d1e',
  yaw: 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f',
} as const;

/** The runs a standing names (SLICE-009, contract 5.136.0): the run whose goods a rider holds, a dispatched run that cannot start, and the day they are worked. */
export const HELD_RUN = '11111111-2222-4333-8444-555555555555';
export const DISPATCHED_RUN = '66666666-7777-4888-8999-aaaaaaaaaaaa';
export const RUN_DAY = '2026-12-05';

/** A credential-shaped value that no real answer carries on these screens: if it is ever seen, a screen displayed what it must not. */
export const PLANTED = 'PLANTED-RIDER-CREDENTIAL-a8f3d2c1b7e94056';

const code = (token: string, challenge: string): string =>
  `melarc-rider://enrol/v1#token=${token.padEnd(43, 'x')}&challenge=${challenge.padEnd(43, 'y')}`;

/** The codes the stand-in hands out, in the order it is asked: a first binding, then a replacement, then each later one. */
export const CODES = {
  first: code('FirstEnrolmentToken', 'FirstEnrolmentChallenge'),
  second: code('SecondEnrolmentToken', 'SecondEnrolmentChallenge'),
  replacement: code('ReplacementEnrolmentToken', 'ReplacementEnrolmentChallenge'),
} as const;

/** Every part of the codes that could turn up on a page, in storage or in an address: the whole of each, encoded, and each half. */
export const CODE_FORMS: readonly string[] = Object.values(CODES).flatMap((uri) => {
  const [, fragment = ''] = uri.split('#');
  return [
    uri,
    encodeURIComponent(uri),
    ...fragment.split('&').map((part) => part.split('=')[1] ?? ''),
  ];
});

export const EVERYTHING = [
  'dispatch.read',
  'staff.device.register',
  'staff.device.reregister',
  'staff.device.revoke',
  'settings.reason.read',
];

/**
 * The keys of a rider's standing (SLICE-009, Milestone B): of an Ops Staff, who sets availability and nothing else of it, and of a Senior Ops, who holds all four and may read the runs. Beside
 * the read of the roster, as the officer of each holds it.
 */
export const OPS_STAFF = ['dispatch.read', 'staff.rider_availability.set'];
export const SENIOR_OPS = [
  'dispatch.read',
  'staff.rider_availability.set',
  'staff.suspension.create',
  'staff.suspension.lift',
  'staff.identity.offboard',
  'pickup.read',
];

export type RiderStatus =
  | 'PENDING_APPROVAL'
  | 'ACTIVE'
  | 'INACTIVE'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'SUSPENDED'
  | 'OFFBOARDED'
  | 'REJECTED';

/** Who made a rider and who decided it (SLICE-009): sent only to a session that holds the approve key, as the API sends it only where that grant reaches the rider's hub. */
export interface Application {
  outcome: 'PENDING' | 'APPROVED' | 'REJECTED';
  made_by: string;
  made_by_name: string | null;
  made_at: string;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  rejection_reason_code: string | null;
}

export interface Rider {
  id: string;
  full_name: string;
  phone: string;
  status: RiderStatus;
  primary_hub_id: string;
  pin_established: boolean;
  has_active_device: boolean;
  /** Not part of the wire: the server's own count of changes, which the stand-in turns into the `ETag`. */
  version: number;
  /** The application of a rider made through onboarding (SLICE-009). */
  application?: Application;
  /** The grounds of the suspension in force (SLICE-009, Milestone B): set exactly while the rider is `SUSPENDED`, as the table holds it. */
  suspension_grounds?: string | null;
  /**
   * Whether the rider holds the custody of a pickup run in progress (SLICE-009, Milestone B): a derived fact that a test sets, **no part of the version** (a run that starts changes no row of the
   * rider), and one that refuses no act.
   */
  holdsRun?: boolean;
  /** Whether a run was dispatched to the rider and has not started (SLICE-009, 5.136.0): named, to a reader of runs, only while the rider is not active. */
  dispatchedRun?: boolean;
  /**
   * Not part of the wire: whether the rider has a live session, which a move out of `ACTIVE` ends in the same act and a move back does not restore. A test that wants to see a session end
   * gives the rider one (`sessionLive: true`) and reads it after the act; the stand-in models no sign-in.
   */
  sessionLive?: boolean;
}

/** A rider who waits for approval, made by another officer (SLICE-009). */
export function waiting(overrides: Partial<Rider> = {}): Rider {
  return rider({
    id: IDS.yaw,
    full_name: 'Yaw Darko',
    phone: '+233247778888',
    status: 'PENDING_APPROVAL',
    pin_established: false,
    has_active_device: false,
    application: {
      outcome: 'PENDING',
      made_by: IDS.officer,
      made_by_name: 'Ama Owusu',
      made_at: '2026-12-01T09:00:00.000Z',
      decided_by: null,
      decided_by_name: null,
      decided_at: null,
      rejection_reason_code: null,
    },
    ...overrides,
  });
}

/** The keys of the officer who makes riders and of the one who decides them (SLICE-009), beside the reads of the roster. */
export const MAKER = ['dispatch.read', 'staff.identity.create'];
export const APPROVER = [
  'dispatch.read',
  'staff.identity.approve',
  'settings.reason.read',
  'staff.device.register',
];

export interface Device {
  id: string;
  status: 'ACTIVE' | 'REPLACED' | 'REVOKED';
  registered_at: string;
  registered_by: string | null;
}

export function rider(overrides: Partial<Rider> = {}): Rider {
  const row: Rider = {
    id: IDS.kwame,
    full_name: 'Kwame Mensah',
    phone: '+233201234567',
    status: 'ACTIVE',
    primary_hub_id: IDS.hub,
    pin_established: true,
    has_active_device: true,
    version: 1,
    ...overrides,
  };
  // The table holds the grounds exactly while the rider is suspended: a suspended rider the test made without them has one of the four.
  return row.status === 'SUSPENDED' && row.suspension_grounds == null
    ? { ...row, suspension_grounds: 'POLICY_OR_CONDUCT_VIOLATION' }
    : row;
}

/** A rider who has never held a device: no PIN yet either, as a rider is before the first binding. */
export function newcomer(overrides: Partial<Rider> = {}): Rider {
  return rider({
    id: IDS.esi,
    full_name: 'Esi Owusu',
    phone: '+233245556666',
    pin_established: false,
    has_active_device: false,
    ...overrides,
  });
}

export function device(overrides: Partial<Device> = {}): Device {
  return {
    id: IDS.device,
    status: 'ACTIVE',
    registered_at: '2026-10-20T09:00:00.000Z',
    registered_by: IDS.officer,
    ...overrides,
  };
}

export interface World {
  permissions: string[];
  riders: Rider[];
  /** The devices each rider has held, by the rider's id. */
  devices: Record<string, Device[]>;
  /** How long a code made now lasts, in milliseconds. */
  codeLifetimeMs: number;
  /** The largest page of the roster; a longer roster is paged with a token. */
  pageSize: number;
  /** How the next act is answered, once: a status and a code instead of the act being done. */
  refuseNext?: { status: number; code: string };
  /** The connection fails once on the way to the next act, so that the page never has an answer: the act is not done, and nobody knows it. */
  dropNext?: boolean;
  /** The person has signed out: the session is gone. */
  signedOut: boolean;
}

export function world(overrides: Partial<World> = {}): World {
  const kwame = rider();
  const ama = rider({
    id: IDS.ama,
    full_name: 'Ama Boateng',
    phone: '+233241112222',
    status: 'SUSPENDED',
    has_active_device: false,
    pin_established: false,
  });
  return {
    permissions: EVERYTHING,
    riders: [kwame, newcomer(), ama],
    devices: { [kwame.id]: [device()], [ama.id]: [] },
    codeLifetimeMs: 5 * 60 * 1000,
    pageSize: 100,
    signedOut: false,
    ...overrides,
  };
}

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly ifMatch: string | undefined;
  readonly idempotencyKey: string | undefined;
  readonly body: unknown;
}

export interface RiderApi {
  readonly world: World;
  readonly calls: Call[];
  readonly unexpected: string[];
  /** The handset has scanned the code and finished: the rider has a PIN and an `ACTIVE` device, and the record has moved. */
  finishEnrolment(riderId: string): void;
}

/** What goes on the wire: the rider without the stand-in's own count of changes, and with what a real server never sends planted in it. */
function wire(row: Rider): Record<string, unknown> {
  return {
    id: row.id,
    full_name: row.full_name,
    phone: row.phone,
    status: row.status,
    primary_hub_id: row.primary_hub_id,
    pin_established: row.pin_established,
    has_active_device: row.has_active_device,
    pin_hash: PLANTED,
    public_key: PLANTED,
  };
}

function deviceWire(row: Device, riderId: string): Record<string, unknown> {
  return {
    id: row.id,
    principal_type: 'RIDER',
    principal_id: riderId,
    device_kind: 'RIDER_ANDROID_KEYPAIR',
    status: row.status,
    registered_at: row.registered_at,
    registered_by: row.registered_by,
    public_key: PLANTED,
    attestation: { chain: [PLANTED] },
  };
}

function parsed(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

const REASONS: Record<string, { code: string; label: string }[]> = {
  revokeRiderDevice: [{ code: 'DEVICE_LOST', label: 'The device was lost or stolen' }],
  reregisterRiderDevice: [{ code: 'HANDSET_REPLACED', label: 'The handset was replaced' }],
  // The rider-profile-rejection domain (SLICE-009), as the seed has it.
  approveRiderIdentity: [
    { code: 'RIDER_DETAILS_INCORRECT', label: 'Rider details require correction' },
    { code: 'RIDER_CREATION_NOT_AUTHORISED', label: 'Rider creation not authorised' },
  ],
};

/** The application on the wire, with an officer's address planted in it that a real answer never carries. */
function applicationWire(application: Application): Record<string, unknown> {
  return { ...application, made_by_email: PLANTED };
}

/**
 * A record as `getRider`, `createRiderIdentity`, `approveRiderIdentity` and the four acts of the standing answer it: the application only for a session that holds the approve key, and **the standing
 * for every reader** (the grounds of the suspension in force, null unless the rider is `SUSPENDED`, and whether the rider holds a run in progress).
 */
function recordWire(w: World, found: Rider, devices: Device[]): Record<string, unknown> {
  const mayDecide = w.permissions.includes('staff.identity.approve');
  // The runs are named only to a session that holds the read of runs (the server decides it, from the reader's own grant): the run the rider holds goods of, and a dispatched run that cannot start (a rider who is not active).
  const mayReadRuns = w.permissions.includes('pickup.read');
  const runs = [
    ...(found.holdsRun === true
      ? [{ id: HELD_RUN, state: 'IN_PROGRESS', service_date: RUN_DAY, assigned_to_rider: true }]
      : []),
    ...(found.dispatchedRun === true
      ? [
          {
            id: DISPATCHED_RUN,
            state: 'DISPATCHED',
            service_date: RUN_DAY,
            assigned_to_rider: true,
          },
        ]
      : []),
  ];
  return {
    rider: wire(found),
    devices: devices.map((held) => deviceWire(held, found.id)),
    standing: {
      holds_run_in_progress: found.holdsRun === true,
      suspension_grounds: found.status === 'SUSPENDED' ? (found.suspension_grounds ?? null) : null,
      ...(mayReadRuns && runs.length > 0 ? { runs } : {}),
    },
    ...(mayDecide && found.application !== undefined
      ? { application: applicationWire(found.application) }
      : {}),
  };
}

/** The four acts of a rider's standing: the key each takes, and the statuses each starts from (state-machines.md section 27). */
const THREE = ['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'] as const;
const STANDING: Record<
  string,
  { readonly key: string; readonly starts: readonly RiderStatus[]; readonly fields: string[] }
> = {
  availability: { key: 'staff.rider_availability.set', starts: THREE, fields: ['status', 'note'] },
  suspend: { key: 'staff.suspension.create', starts: THREE, fields: ['grounds', 'reason'] },
  reactivate: { key: 'staff.suspension.lift', starts: ['SUSPENDED'], fields: ['reason'] },
  offboard: { key: 'staff.identity.offboard', starts: [...THREE, 'SUSPENDED'], fields: ['reason'] },
};

const GROUNDS = [
  'SAFETY_VIOLATION',
  'POLICY_OR_CONDUCT_VIOLATION',
  'REPEATED_PERFORMANCE_OR_ATTENDANCE_FAILURE',
  'SECURITY_BREACH',
];

/**
 * A free text as the API takes it: one line of at most 1000 characters, with no control character, no email address and no international telephone number (the audit screening of free text,
 * applied before the act).
 */
function acceptedText(text: unknown): boolean {
  if (typeof text !== 'string' || text.length > 1000) return false;
  if (Array.from(text).some((character) => (character.codePointAt(0) ?? 0) < 0x20)) return false;
  return !/\S+@\S+/.test(text) && !/\+\d[\d\s-]{6,}/.test(text);
}

const PHONE = /^\+[1-9]\d{7,14}$/;

function error(status: number, errorCode: string, details?: unknown) {
  return {
    status,
    headers: JSON_HEADERS,
    json: {
      code: errorCode,
      message: 'Diagnostic text that must never reach a screen.',
      request_id: 'req-browser-s060',
      ...(details === undefined ? {} : { details }),
    },
  };
}

/** The grants made so far by key: a request sent again under the same key is answered with the same grant, as the real one does. */
type Issued = Map<string, Record<string, unknown>>;

async function answer(
  route: Route,
  state: RiderApi,
  call: Call,
  issued: Issued,
  made: Map<string, string>,
  now: () => Promise<number>,
): Promise<void> {
  const { world: w } = state;
  const { method, path } = call;
  const url = new URL(route.request().url());
  const find = (id: string): Rider | undefined => w.riders.find((candidate) => candidate.id === id);
  const heldBy = (id: string): Device[] => (w.devices[id] ??= []);
  const refusedNow = () => {
    if (w.refuseNext === undefined) return undefined;
    const { status, code: refusal } = w.refuseNext;
    w.refuseNext = undefined;
    return error(status, refusal);
  };
  // A lost connection on the way to an act: nothing was done and the browser has no answer.
  if (
    method === 'POST' &&
    w.dropNext === true &&
    /(\/device\/(register|reregister|revoke)|\/ops\/riders|\/approve|\/availability|\/suspend|\/reactivate|\/offboard)$/.test(
      path,
    )
  ) {
    w.dropNext = false;
    return route.abort('connectionreset');
  }

  if (method === 'GET' && path === '/api/v1/auth/session') {
    if (w.signedOut) return route.fulfill(error(401, 'SESSION_INVALID'));
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        id: IDS.session,
        principal_type: 'STAFF',
        principal_id: IDS.me,
        state: 'ACTIVE',
        permissions: w.permissions,
        issued_at: '2026-10-23T08:00:00.000Z',
        expires_at: '2026-10-23T16:00:00.000Z',
        last_activity_at: '2026-10-23T08:00:00.000Z',
        termination_reason: null,
        principal_display_name: 'Synthetic Officer',
        authorized_hubs: [{ id: IDS.hub, display_name: 'Accra Central' }],
      },
    });
  }
  if (method === 'DELETE' && path === '/api/v1/auth/session') {
    w.signedOut = true;
    return route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
  }
  if (method === 'GET' && path === '/api/v1/reason-definitions') {
    const operation = url.searchParams.get('operation') ?? '';
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: (REASONS[operation] ?? []).map((reason) => ({
        code: reason.code,
        domain: 'IDENTITY',
        label: reason.label,
        attribution: 'MELARC',
        active: true,
        consumesDeliveryAttempt: false,
        requiresNote: false,
        permittedOperations: [{ operationId: operation, branch: null }],
      })),
    });
  }
  if (method === 'GET' && path === '/api/v1/ops/riders') {
    const status = url.searchParams.get('status');
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const start = Number(url.searchParams.get('page_token') ?? '0');
    const all = w.riders
      .filter((candidate) => candidate.primary_hub_id === IDS.hub)
      .filter((candidate) => status === null || candidate.status === status)
      .filter(
        (candidate) =>
          q === '' || candidate.full_name.toLowerCase().includes(q) || candidate.phone.includes(q),
      );
    const items = all.slice(start, start + w.pageSize).map(wire);
    const next = start + w.pageSize < all.length ? String(start + w.pageSize) : null;
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: { items, next_page_token: next },
    });
  }

  const one = /^\/api\/v1\/ops\/riders\/([^/]+)$/.exec(path);
  if (method === 'GET' && one) {
    const found = find(one[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (found.primary_hub_id !== IDS.hub) return route.fulfill(error(403, 'HUB_SCOPE_VIOLATION'));
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
      json: recordWire(w, found, heldBy(found.id)),
    });
  }

  // Rider onboarding (SLICE-009): a rider is made waiting for approval, under a key that makes one rider however many times it is sent; a phone a rider that is not
  // rejected holds is refused at the phone, and never by whom.
  if (method === 'POST' && path === '/api/v1/ops/riders') {
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    if (call.idempotencyKey === undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    const body = call.body as Record<string, unknown> | undefined;
    const fields = Object.keys(body ?? {}).toSorted();
    const phone = typeof body?.phone === 'string' ? body.phone : '';
    const name = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
    if (fields.join(',') !== 'full_name,phone,primary_hub_id') {
      return route.fulfill(error(400, 'VALIDATION_FAILED', { violations: [] }));
    }
    if (body?.primary_hub_id !== IDS.hub) return route.fulfill(error(403, 'HUB_SCOPE_VIOLATION'));
    const replay = made.get(call.idempotencyKey);
    const again = replay === undefined ? undefined : find(replay);
    if (again !== undefined) {
      return route.fulfill({
        status: 200,
        headers: { ...JSON_HEADERS, etag: `"v${String(again.version)}"` },
        json: recordWire(w, again, heldBy(again.id)),
      });
    }
    const violation = (pointer: string, rule: string) =>
      route.fulfill(
        error(400, 'VALIDATION_FAILED', { violations: [{ in: 'body', pointer, rule }] }),
      );
    if (name === '') return violation('/full_name', 'format');
    if (!PHONE.test(phone)) return violation('/phone', 'format');
    if (w.riders.some((held) => held.phone === phone && held.status !== 'REJECTED')) {
      return violation('/phone', 'duplicate');
    }
    const fresh: Rider = {
      id: crypto.randomUUID(),
      full_name: name,
      phone,
      status: 'PENDING_APPROVAL',
      primary_hub_id: IDS.hub,
      pin_established: false,
      has_active_device: false,
      version: 1,
      application: {
        outcome: 'PENDING',
        made_by: IDS.me,
        made_by_name: 'Synthetic Officer',
        made_at: new Date(await now()).toISOString(),
        decided_by: null,
        decided_by_name: null,
        decided_at: null,
        rejection_reason_code: null,
      },
    };
    w.riders.push(fresh);
    made.set(call.idempotencyKey, fresh.id);
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: '"v1"' },
      json: recordWire(w, fresh, []),
    });
  }

  // The decision (SLICE-009): on the version read, for a rider who waits; an approval makes the rider active and issues nothing, and a rejection takes a reason of its domain.
  const decide = /^\/api\/v1\/ops\/riders\/([^/]+)\/approve$/.exec(path);
  if (method === 'POST' && decide) {
    const found = find(decide[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (!w.permissions.includes('staff.identity.approve')) {
      return route.fulfill(error(403, 'PERMISSION_DENIED'));
    }
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    if (call.idempotencyKey !== undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    const body = call.body as { approved?: boolean; reason_code?: string } | undefined;
    if (body?.approved === false && (body.reason_code ?? '') === '') {
      return route.fulfill(error(422, 'REASON_REQUIRED'));
    }
    if (
      body?.approved === false &&
      !(REASONS.approveRiderIdentity ?? []).some((reason) => reason.code === body.reason_code)
    ) {
      return route.fulfill(error(422, 'REASON_NOT_ACTIVE'));
    }
    if (call.ifMatch !== `"v${String(found.version)}"` || found.status !== 'PENDING_APPROVAL') {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    const approved = body?.approved === true;
    found.status = approved ? 'ACTIVE' : 'REJECTED';
    found.version += 1;
    if (found.application !== undefined) {
      found.application = {
        ...found.application,
        outcome: approved ? 'APPROVED' : 'REJECTED',
        decided_by: IDS.me,
        decided_by_name: 'Synthetic Officer',
        decided_at: new Date(await now()).toISOString(),
        rejection_reason_code: approved ? null : (body?.reason_code ?? null),
      };
    }
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
      json: recordWire(w, found, heldBy(found.id)),
    });
  }

  // A rider's standing (SLICE-009, Milestone B): availability, suspension, reactivation and offboarding, on the version read and with no key. The key of the act and the hub of the rider are
  // judged first, then the body (a status or grounds outside the lists, a free text the audit refuses: `VALIDATION_FAILED`; a blank reason: `REASON_REQUIRED`), then the version and the status the
  // act starts from (`STATE_CONFLICT`, and nothing is written). Every answer is the record as it now stands, with its new `ETag`.
  const standing =
    /^\/api\/v1\/ops\/riders\/([^/]+)\/(availability|suspend|reactivate|offboard)$/.exec(path);
  if (method === 'POST' && standing) {
    const act = STANDING[standing[2] ?? ''];
    const found = find(standing[1] ?? '');
    if (act === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (!w.permissions.includes(act.key)) return route.fulfill(error(403, 'PERMISSION_DENIED'));
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (found.primary_hub_id !== IDS.hub) return route.fulfill(error(403, 'HUB_SCOPE_VIOLATION'));
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    // None of the four takes a key: a request that carries one is not the operation's.
    if (call.idempotencyKey !== undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    const body = (call.body ?? {}) as Record<string, unknown>;
    const violation = (pointer: string, rule: string) =>
      route.fulfill(
        error(400, 'VALIDATION_FAILED', { violations: [{ in: 'body', pointer, rule }] }),
      );
    if (Object.keys(body).some((field) => !act.fields.includes(field))) {
      return route.fulfill(error(400, 'VALIDATION_FAILED', { violations: [] }));
    }
    const kind = standing[2];
    if (kind === 'availability') {
      if (!THREE.some((status) => status === body.status)) return violation('/status', 'enum');
      if (body.note !== undefined && !acceptedText(body.note))
        return violation('/note', 'screening');
    }
    if (kind === 'suspend' && !GROUNDS.includes(String(body.grounds))) {
      return violation('/grounds', 'enum');
    }
    if (kind !== 'availability') {
      if (typeof body.reason !== 'string' || body.reason.trim() === '') {
        return route.fulfill(error(422, 'REASON_REQUIRED'));
      }
      if (!acceptedText(body.reason)) return violation('/reason', 'screening');
    }
    if (
      call.ifMatch !== `"v${String(found.version)}"` ||
      !act.starts.includes(found.status) ||
      (kind === 'availability' && found.status === body.status)
    ) {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    const from = found.status;
    if (kind === 'availability') found.status = body.status as RiderStatus;
    if (kind === 'suspend') {
      found.status = 'SUSPENDED';
      found.suspension_grounds = String(body.grounds);
    }
    if (kind === 'reactivate') found.status = 'ACTIVE';
    if (kind === 'offboard') found.status = 'OFFBOARDED';
    if (found.status !== 'SUSPENDED') found.suspension_grounds = null;
    // A move out of ACTIVE ends the rider's session in the same act, and a move back restores none; an offboarding also revokes the ACTIVE device and keeps the record and its history.
    if (from === 'ACTIVE' && found.status !== 'ACTIVE') found.sessionLive = false;
    if (found.status === 'OFFBOARDED') {
      found.sessionLive = false;
      for (const held of heldBy(found.id)) if (held.status === 'ACTIVE') held.status = 'REVOKED';
      found.has_active_device = false;
    }
    found.version += 1;
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
      json: recordWire(w, found, heldBy(found.id)),
    });
  }

  const register = /^\/api\/v1\/ops\/riders\/([^/]+)\/device\/register$/.exec(path);
  if (method === 'POST' && register) {
    const found = find(register[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    if (call.idempotencyKey === undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    if (
      heldBy(found.id).length > 0 ||
      found.status === 'SUSPENDED' ||
      found.status === 'OFFBOARDED'
    ) {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    const replay = issued.get(call.idempotencyKey);
    // The first grant is the first code and every later one the second: a request the connection lost makes none.
    const grant = replay ?? {
      enrolment_uri: issued.size === 0 ? CODES.first : CODES.second,
      expires_at: new Date((await now()) + w.codeLifetimeMs).toISOString(),
      rider_id: found.id,
    };
    issued.set(call.idempotencyKey, grant);
    return route.fulfill({ status: 200, headers: JSON_HEADERS, json: grant });
  }

  const reregister = /^\/api\/v1\/ops\/riders\/([^/]+)\/device\/reregister$/.exec(path);
  if (method === 'POST' && reregister) {
    const found = find(reregister[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    const body = call.body as { reason_code?: string; verification_note?: string } | undefined;
    const note = body?.verification_note ?? '';
    // One line, as the contract's note is: a control character (a line break among them) is refused.
    const hasControl = Array.from(note).some((character) => (character.codePointAt(0) ?? 0) < 0x20);
    if (body?.reason_code === undefined || note.trim() === '' || hasControl) {
      return route.fulfill(
        error(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/verification_note', rule: 'format' }],
        }),
      );
    }
    if (call.ifMatch !== `"v${String(found.version)}"`)
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    if (heldBy(found.id).length === 0) return route.fulfill(error(409, 'STATE_CONFLICT'));
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        enrolment_uri: CODES.replacement,
        expires_at: new Date((await now()) + w.codeLifetimeMs).toISOString(),
        rider_id: found.id,
      },
    });
  }

  const revoke = /^\/api\/v1\/ops\/riders\/([^/]+)\/device\/revoke$/.exec(path);
  if (method === 'POST' && revoke) {
    const found = find(revoke[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    const refusal = refusedNow();
    if (refusal !== undefined) return route.fulfill(refusal);
    const active = heldBy(found.id).find((held) => held.status === 'ACTIVE');
    if (active !== undefined) {
      active.status = 'REVOKED';
      found.has_active_device = false;
      found.version += 1;
    }
    return route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
  }

  state.unexpected.push(`${method} ${path}`);
  return route.abort('failed');
}

/** Answers the rider operations from a small world and records every request to the API. */
export async function stubRiderApi(page: Page, initial: World = world()): Promise<RiderApi> {
  const issued: Issued = new Map();
  // The riders made so far by key (SLICE-009): a creation sent again under the same key is answered with the same rider.
  const made = new Map<string, string>();
  // A real server's clock is near the browser's: a code lasts from the browser's now, so that a test which moves the browser's clock
  // (`page.clock`) gets a code that is good for as long as the server says, whatever the clock of this process is.
  const browserNow = async (): Promise<number> => {
    try {
      return await page.evaluate(() => Date.now());
    } catch {
      return Date.now();
    }
  };
  const state: RiderApi = {
    world: initial,
    calls: [],
    unexpected: [],
    finishEnrolment: (riderId) => {
      const found = initial.riders.find((candidate) => candidate.id === riderId);
      if (found === undefined) throw new Error(`The stand-in has no rider ${riderId}`);
      const held = (initial.devices[riderId] ??= []);
      for (const each of held) if (each.status === 'ACTIVE') each.status = 'REPLACED';
      held.unshift(device({ id: crypto.randomUUID() }));
      found.has_active_device = true;
      found.pin_established = true;
      found.version += 1;
    },
  };
  await page.route('**/api/v1/**', async (route) => {
    if (await answerQueueSummary(route)) return;
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    const call: Call = {
      method: request.method(),
      path: url.pathname,
      search: url.search,
      ifMatch: headers['if-match'],
      idempotencyKey: headers['idempotency-key'],
      body: parsed(request.postData()),
    };
    state.calls.push(call);
    await answer(route, state, call, issued, made, browserNow);
  });
  return state;
}
