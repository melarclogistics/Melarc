import type { Page, Route } from '@playwright/test';

import { answerQueueSummary } from './queue-summary';

/**
 * What the browser tests of the identity screens (S0.44) put in place of the API. It is a small, stateful stand-in for the ten operations the
 * six screens use: an act changes what the next read says (approving a profile makes it active and moves its version), so a test can follow
 * a person through a screen and see the page say what happened. Every request is recorded as the browser sent it (method, path, query, the
 * headers that matter, the body), and any other request to `/api` is a failure of the test: it is answered with a network error and listed in
 * `unexpected`, which a test asserts is empty.
 *
 * Everything in the answers is synthetic and says so. Where a test needs to prove that a credential cannot reach a screen, the stand-in plants
 * one in the answer (a token a real server never sends there), and the test looks for it.
 */
const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export const IDS = {
  me: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
  session: '3f4c6b0e-0d8a-4a6e-9f55-1b2f0c9d7e11',
  hub: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d',
  kofi: '11111111-2222-4333-8444-555555555555',
  ama: '66666666-7777-4888-9999-aaaaaaaaaaaa',
  maker: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  ops: 'b0000000-0000-4000-8000-000000000001',
  senior: 'b0000000-0000-4000-8000-000000000002',
  mine: 'c0000000-0000-4000-8000-000000000001',
  other: 'c0000000-0000-4000-8000-000000000002',
} as const;

/** A credential-shaped value that no real answer carries on these screens: if it is ever seen, a screen displayed what it must not. */
export const PLANTED = 'PLANTED-CREDENTIAL-a8f3d2c1b7e94056';

export const EVERYTHING = [
  'staff.read',
  'staff.identity.create',
  'staff.identity.approve',
  'staff.mfa.enrol',
  'staff.mfa.reset',
  'staff.session.revoke',
  'permission.assignable_bundle.read',
  'settings.reason.read',
];

/**
 * The three keys of a person's standing (SLICE-009, Milestone C; `staff.suspension.create`, `staff.suspension.lift` and `staff.identity.offboard`): a hub's Senior Ops holds them for an Ops Staff
 * member and a Platform Admin for everyone, and the stand-in's session holds them only where a test adds them to `permissions` (`[...EVERYTHING, ...STANDING]`), so that the older states of these
 * screens are the ones they were.
 */
export const STANDING = [
  'staff.suspension.create',
  'staff.suspension.lift',
  'staff.identity.offboard',
];

/**
 * The two keys of a change of a person's role (SLICE-009, Milestone D; `permission.bundle.assign` and `permission.bundle.approve`): a hub's Senior Ops and a Platform Admin hold both, and the
 * stand-in's session holds them only where a test adds them (`[...EVERYTHING, ...AUTHORITY]`), so that the older states of these screens are the ones they were.
 */
export const AUTHORITY = ['permission.bundle.assign', 'permission.bundle.approve'];

/** The roles the stand-in assigns, by name: the names a change of role carries (the contract names both bundles of a change). */
const ROLE_NAMES: Record<string, string> = {
  'b0000000-0000-4000-8000-000000000001': 'Ops Staff',
  'b0000000-0000-4000-8000-000000000002': 'Senior Ops',
};

/** A change of a person's role as `listStaffBundleChanges` answers it (SLICE-009, Milestone D). */
export interface BundleChangeRow {
  id: string;
  staff_identity_id: string;
  from_role_bundle_id: string;
  from_role_bundle_name: string;
  to_role_bundle_id: string;
  to_role_bundle_name: string;
  state: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposed_by: string;
  proposed_by_name: string;
  approved_by: string | null;
  approved_by_name: string | null;
  reason_code: string;
  reason_label: string;
  proposed_at: string;
  decided_at: string | null;
}

/** A change of Kofi's role awaiting a decision, from the ordinary role to the privileged one, proposed by another officer. */
export function openChange(overrides: Partial<BundleChangeRow> = {}): BundleChangeRow {
  return {
    id: 'e1000000-0000-4000-8000-000000000001',
    staff_identity_id: '11111111-2222-4333-8444-555555555555',
    from_role_bundle_id: 'b0000000-0000-4000-8000-000000000001',
    from_role_bundle_name: 'Ops Staff',
    to_role_bundle_id: 'b0000000-0000-4000-8000-000000000002',
    to_role_bundle_name: 'Senior Ops',
    state: 'PROPOSED',
    proposed_by: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    proposed_by_name: 'Abena Owusu',
    approved_by: null,
    approved_by_name: null,
    reason_code: 'ROLE_CHANGE',
    reason_label: 'Role change',
    proposed_at: '2026-12-01T09:30:00.000Z',
    decided_at: null,
    ...overrides,
  };
}

export interface Identity {
  id: string;
  work_email: string;
  full_name: string;
  phone: string | null;
  status: 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'OFFBOARDED';
  role_bundle_id: string;
  primary_hub_id: string | null;
  mfa_enrolled: boolean;
  mfa_reset_state: 'FACTOR_ACTIVE' | 'ENROLMENT_UNFINISHED' | 'NOT_ELIGIBLE';
  /** Whether the link to a first authenticator may be sent (D-09-22). */
  mfa_first_enrolment_state: 'ELIGIBLE' | 'NOT_ELIGIBLE';
  created_by: string;
  approved_by: string | null;
  /** Not part of the wire: the server's own count of changes, which the stand-in turns into the `ETag`. */
  version: number;
}

export function kofi(overrides: Partial<Identity> = {}): Identity {
  return {
    id: IDS.kofi,
    work_email: 'kofi.boateng@example.test',
    full_name: 'Kofi Boateng',
    phone: '+233240000000',
    status: 'PENDING_APPROVAL',
    role_bundle_id: IDS.ops,
    primary_hub_id: IDS.hub,
    mfa_enrolled: false,
    mfa_reset_state: 'NOT_ELIGIBLE',
    mfa_first_enrolment_state: 'NOT_ELIGIBLE',
    created_by: IDS.maker,
    approved_by: null,
    version: 1,
    ...overrides,
  };
}

export function ama(overrides: Partial<Identity> = {}): Identity {
  return kofi({
    id: IDS.ama,
    work_email: 'ama.mensah@example.test',
    full_name: 'Ama Mensah',
    phone: null,
    role_bundle_id: IDS.senior,
    ...overrides,
  });
}

/**
 * The signed-in person's own profile, active and enrolled: the one the session's `principal_id` names, which a standing act is never offered on and the server refuses (`act_on_oneself`), and
 * which a test adds to the stand-in's world (the default world has no profile for the person who is signed in).
 */
export function me(overrides: Partial<Identity> = {}): Identity {
  return kofi({
    id: IDS.me,
    work_email: 'synthetic.officer@example.test',
    full_name: 'Synthetic Officer',
    phone: null,
    status: 'ACTIVE',
    role_bundle_id: IDS.senior,
    mfa_enrolled: true,
    mfa_reset_state: 'FACTOR_ACTIVE',
    approved_by: IDS.maker,
    ...overrides,
  });
}

export interface SessionRow {
  id: string;
  issued_at: string;
  last_activity_at: string;
  expires_at: string;
}

export interface BrowserRow {
  id: string;
  label: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
}

export interface World {
  permissions: string[];
  identities: Identity[];
  sessions: SessionRow[];
  /** The trusted browsers of the signed-in person (the first is the browser asking) and of Ama, whom an administrator reads. */
  ownBrowsers: BrowserRow[];
  amaBrowsers: BrowserRow[];
  /**
   * How the next act on a profile is answered, once: a status and a code instead of the act being done, and the `rule` of the platform's own refusals of a person's standing (`details.rule`: the last
   * administrator, a bootstrap administrator's succession) where the code is a `STATE_CONFLICT`.
   */
  refuseNext?: { status: number; code: string; rule?: string };
  /** A lost connection on the way to the next act of a person's standing: nothing is done and the browser has no answer. */
  dropNext?: boolean;
  /** The version a profile has when the browser next asks to act on it, as if somebody else had changed it in between. */
  moveVersionBeforeNextAct?: boolean;
  /** Every change of a person's role (SLICE-009, Milestone D), newest first. */
  bundleChanges: BundleChangeRow[];
  /** The next read of a history of changes of role fails, once (a reload that does not mend). */
  failNextHistory?: boolean;
}

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly ifMatch: string | undefined;
  readonly idempotencyKey: string | undefined;
  readonly body: unknown;
}

export interface StaffApi {
  readonly world: World;
  readonly calls: Call[];
  readonly unexpected: string[];
}

export function world(overrides: Partial<World> = {}): World {
  return {
    permissions: EVERYTHING,
    bundleChanges: [],
    identities: [
      kofi(),
      ama({
        status: 'ACTIVE',
        approved_by: IDS.me,
        mfa_reset_state: 'FACTOR_ACTIVE',
        mfa_enrolled: true,
      }),
    ],
    ownBrowsers: [
      {
        id: IDS.mine,
        label: 'Chrome on Windows',
        created_at: '2026-10-23T08:00:00.000Z',
        expires_at: '2026-10-30T08:00:00.000Z',
        last_used_at: '2026-10-24T07:30:00.000Z',
      },
      {
        id: IDS.other,
        label: 'Safari on macOS',
        created_at: '2026-10-22T09:00:00.000Z',
        expires_at: '2026-10-29T09:00:00.000Z',
        last_used_at: null,
      },
    ],
    amaBrowsers: [
      {
        id: IDS.mine,
        label: 'Firefox on Linux',
        created_at: '2026-10-23T08:00:00.000Z',
        expires_at: '2026-10-30T08:00:00.000Z',
        last_used_at: null,
      },
      {
        id: IDS.other,
        label: 'Edge on Windows',
        created_at: '2026-10-22T09:00:00.000Z',
        expires_at: '2026-10-29T09:00:00.000Z',
        last_used_at: '2026-10-23T10:00:00.000Z',
      },
    ],
    sessions: [
      {
        id: IDS.mine,
        issued_at: '2026-10-23T08:00:00.000Z',
        last_activity_at: '2026-10-23T09:15:00.000Z',
        expires_at: '2026-10-23T16:00:00.000Z',
      },
      {
        id: IDS.other,
        issued_at: '2026-10-22T07:05:00.000Z',
        last_activity_at: '2026-10-22T10:30:00.000Z',
        expires_at: '2026-10-22T15:05:00.000Z',
      },
    ],
    ...overrides,
  };
}

/** What goes on the wire: the profile without the stand-in's own count of changes. */
function wire(identity: Identity): Omit<Identity, 'version'> {
  const {
    id,
    work_email,
    full_name,
    phone,
    status,
    role_bundle_id,
    primary_hub_id,
    mfa_enrolled,
    mfa_reset_state,
    mfa_first_enrolment_state,
    created_by,
    approved_by,
  } = identity;
  return {
    id,
    work_email,
    full_name,
    phone,
    status,
    role_bundle_id,
    primary_hub_id,
    mfa_enrolled,
    mfa_reset_state,
    mfa_first_enrolment_state,
    created_by,
    approved_by,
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

const REASONS: Record<string, { code: string; label: string; branch: string | null }[]> = {
  approveStaffIdentity: [
    { code: 'NOT_A_REAL_HIRE', label: 'Not a real hire', branch: 'APPROVAL_REJECTED' },
  ],
  reissueStaffCredentialSetup: [
    { code: 'EMAIL_LOST', label: 'The first email was lost', branch: null },
  ],
  resetStaffMfa: [{ code: 'PHONE_LOST', label: 'The phone was lost', branch: null }],
  // D-09-22: the one reason of the link to a first authenticator (approved by the Product Owner on 8 December 2026).
  enrolStaffMfa: [
    {
      code: 'MFA_ROLE_NEEDS_AUTHENTICATOR',
      label: 'A role that needs an authenticator is planned',
      branch: null,
    },
  ],
  revokeSession: [{ code: 'DEVICE_LOST', label: 'The device was lost', branch: null }],
  // The three reasons of a change of role (D-09-04): the `BUNDLE_CHANGE` domain's, permitted for the proposal alone.
  proposeBundleChange: [
    { code: 'ROLE_CHANGE', label: 'Role change', branch: null },
    { code: 'ASSIGNMENT_CORRECTION', label: 'Assignment correction', branch: null },
    { code: 'ACCESS_REDUCTION', label: 'Access reduction', branch: null },
  ],
};

function error(status: number, code: string, details?: unknown) {
  return {
    status,
    headers: JSON_HEADERS,
    json: {
      code,
      message: 'Diagnostic text that must never reach a screen.',
      request_id: 'req-browser-s044',
      ...(details === undefined ? {} : { details }),
    },
  };
}

/**
 * The three acts of a person's standing (SLICE-009, Milestone C, `suspendStaffIdentity`, `reactivateStaffIdentity`, `offboardStaffIdentity`): the key each takes, the statuses each starts from and the
 * one it ends in (state-machines.md section 13.3), and the fields of its body.
 */
const STANDING_ACTS: Record<
  string,
  {
    readonly key: string;
    readonly starts: readonly Identity['status'][];
    readonly becomes: Identity['status'];
    readonly fields: readonly string[];
  }
> = {
  suspend: {
    key: 'staff.suspension.create',
    starts: ['ACTIVE'],
    becomes: 'SUSPENDED',
    fields: ['grounds', 'reason'],
  },
  reactivate: {
    key: 'staff.suspension.lift',
    starts: ['SUSPENDED'],
    becomes: 'ACTIVE',
    fields: ['reason'],
  },
  offboard: {
    key: 'staff.identity.offboard',
    starts: ['ACTIVE', 'SUSPENDED'],
    becomes: 'OFFBOARDED',
    fields: ['reason'],
  },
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

async function answer(route: Route, state: StaffApi, call: Call): Promise<void> {
  const { world: w } = state;
  const { method, path } = call;
  const url = new URL(route.request().url());
  const find = (id: string): Identity | undefined =>
    w.identities.find((candidate) => candidate.id === id);

  if (method === 'GET' && path === '/api/v1/auth/session') {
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
    return route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
  }
  if (method === 'GET' && path === '/api/v1/staff-role-bundles/assignable') {
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        items: [
          { id: IDS.ops, name: 'Ops Staff', requires_platform_admin_approval: false },
          { id: IDS.senior, name: 'Senior Ops', requires_platform_admin_approval: true },
        ],
      },
    });
  }
  if (method === 'GET' && path === '/api/v1/reason-definitions') {
    const operation = url.searchParams.get('operation') ?? '';
    const branch = url.searchParams.get('branch');
    const reasons = (REASONS[operation] ?? []).filter(
      (reason) => reason.branch === null || branch === null || reason.branch === branch,
    );
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: reasons.map((reason) => ({
        code: reason.code,
        domain: 'IDENTITY',
        label: reason.label,
        attribution: 'MELARC',
        active: true,
        consumesDeliveryAttempt: false,
        requiresNote: false,
        permittedOperations: [{ operationId: operation, branch: reason.branch }],
      })),
    });
  }
  if (method === 'GET' && path === '/api/v1/staff-identities') {
    const status = url.searchParams.get('status');
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const items = w.identities
      .filter((candidate) => status === null || candidate.status === status)
      .filter(
        (candidate) =>
          q === '' ||
          candidate.full_name.toLowerCase().includes(q) ||
          candidate.work_email.toLowerCase().includes(q),
      )
      // A credential a real server never sends on this read either: the list, as a table or as cards, would show it if the screen could (the security review of run 5, Stage 5.1:
      // only the profile read was planted, so a look for it on the list could not have failed).
      .map((each) => ({ ...wire(each), password_hash: PLANTED }));
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: { items, next_page_token: null },
    });
  }
  if (method === 'POST' && path === '/api/v1/staff-identities') {
    const body = call.body as Record<string, string | undefined>;
    const made = kofi({
      id: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
      work_email: body.work_email ?? '',
      full_name: body.full_name ?? '',
      phone: body.phone ?? null,
      role_bundle_id: body.role_bundle_id ?? IDS.ops,
      primary_hub_id: body.primary_hub_id ?? null,
      created_by: IDS.me,
    });
    w.identities.push(made);
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(made.version)}"` },
      json: wire(made),
    });
  }

  const profile = /^\/api\/v1\/staff-identities\/([^/]+)$/.exec(path);
  if (method === 'GET' && profile) {
    const found = find(profile[1] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
      json: {
        ...wire(found),
        // A credential a real server never sends on this read: a screen that could show one would show this.
        password_hash: PLANTED,
      },
    });
  }

  // A change of a person's role (SLICE-009, Milestone D): the history, the proposal and the decision. The history plants a note in every change, which no real answer carries, so that a screen that
  // could draw one would. The acts judge the key, then the body (closed: a field the schema does not have is `VALIDATION_FAILED`), then the version, the status, the person's own account, the one open
  // proposal and the proposal named, as the API does; a test shapes the platform's other refusals with `refuseNext`. A proposal and a refusal move no version; an approval moves the role and the version.
  const history = /^\/api\/v1\/staff-identities\/([^/]+)\/bundle-changes$/.exec(path);
  if (method === 'GET' && history) {
    if (find(history[1] ?? '') === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (w.failNextHistory === true) {
      w.failNextHistory = false;
      return route.fulfill(error(500, 'INTERNAL'));
    }
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        items: w.bundleChanges
          .filter((change) => change.staff_identity_id === history[1])
          .map((change) => ({ ...change, note: PLANTED })),
      },
    });
  }
  const bundleAct = /^\/api\/v1\/staff-identities\/([^/]+)\/bundle(\/approve)?$/.exec(path);
  if (method === 'POST' && bundleAct) {
    if (w.dropNext === true) {
      w.dropNext = false;
      return route.abort('connectionreset');
    }
    const deciding = bundleAct[2] !== undefined;
    const found = find(bundleAct[1] ?? '');
    const key = deciding ? 'permission.bundle.approve' : 'permission.bundle.assign';
    if (!w.permissions.includes(key)) return route.fulfill(error(403, 'PERMISSION_DENIED'));
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (w.refuseNext !== undefined) {
      const { status, code, rule } = w.refuseNext;
      w.refuseNext = undefined;
      return route.fulfill(error(status, code, rule === undefined ? undefined : { rule }));
    }
    if (call.idempotencyKey !== undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    const body = (call.body ?? {}) as Record<string, unknown>;
    const fields = deciding
      ? ['bundle_change_id', 'approved', 'note']
      : ['to_role_bundle_id', 'reason_code', 'note'];
    if (Object.keys(body).some((field) => !fields.includes(field))) {
      return route.fulfill(error(400, 'VALIDATION_FAILED', { violations: [] }));
    }
    if (body.note !== undefined && !acceptedText(body.note)) {
      return route.fulfill(
        error(400, 'VALIDATION_FAILED', {
          violations: [{ in: 'body', pointer: '/note', rule: 'screening' }],
        }),
      );
    }
    const open = w.bundleChanges.find(
      (change) => change.staff_identity_id === found.id && change.state === 'PROPOSED',
    );
    if (!deciding) {
      const reason = (REASONS.proposeBundleChange ?? []).find(
        (each) => each.code === body.reason_code,
      );
      if (typeof body.reason_code !== 'string' || body.reason_code === '') {
        return route.fulfill(error(422, 'REASON_REQUIRED'));
      }
      if (reason === undefined) return route.fulfill(error(422, 'REASON_NOT_ACTIVE'));
      const to = String(body.to_role_bundle_id);
      const toName = ROLE_NAMES[to];
      if (call.ifMatch !== `"v${String(found.version)}"` || found.status !== 'ACTIVE') {
        return route.fulfill(error(409, 'STATE_CONFLICT'));
      }
      if (found.id === IDS.me) {
        return route.fulfill(error(409, 'STATE_CONFLICT', { rule: 'act_on_oneself' }));
      }
      if (open !== undefined) return route.fulfill(error(409, 'STATE_CONFLICT'));
      if (toName === undefined || to === found.role_bundle_id) {
        return route.fulfill(
          error(400, 'VALIDATION_FAILED', {
            violations: [{ in: 'body', pointer: '/to_role_bundle_id', rule: 'assignable' }],
          }),
        );
      }
      const made: BundleChangeRow = {
        id: `e2000000-0000-4000-8000-${String(w.bundleChanges.length + 1).padStart(12, '0')}`,
        staff_identity_id: found.id,
        from_role_bundle_id: found.role_bundle_id,
        from_role_bundle_name: ROLE_NAMES[found.role_bundle_id] ?? 'Unlisted role',
        to_role_bundle_id: to,
        to_role_bundle_name: toName,
        state: 'PROPOSED',
        proposed_by: IDS.me,
        proposed_by_name: 'Synthetic Officer',
        approved_by: null,
        approved_by_name: null,
        reason_code: reason.code,
        reason_label: reason.label,
        proposed_at: '2026-12-05T10:00:00.000Z',
        decided_at: null,
      };
      w.bundleChanges.unshift(made);
      return route.fulfill({
        status: 200,
        headers: JSON_HEADERS,
        json: { ...made, note: PLANTED },
      });
    }
    if (typeof body.approved !== 'boolean' || typeof body.bundle_change_id !== 'string') {
      return route.fulfill(error(400, 'VALIDATION_FAILED', { violations: [] }));
    }
    if (call.ifMatch !== `"v${String(found.version)}"` || found.status !== 'ACTIVE') {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    if (found.id === IDS.me) {
      return route.fulfill(error(409, 'STATE_CONFLICT', { rule: 'act_on_oneself' }));
    }
    if (open?.id !== body.bundle_change_id) {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    open.state = body.approved ? 'APPROVED' : 'REJECTED';
    open.approved_by = IDS.me;
    open.approved_by_name = 'Synthetic Officer';
    open.decided_at = '2026-12-05T11:00:00.000Z';
    if (body.approved) {
      found.role_bundle_id = open.to_role_bundle_id;
      found.version += 1;
    }
    return route.fulfill({ status: 200, headers: JSON_HEADERS, json: { ...open, note: PLANTED } });
  }

  // A person's standing (SLICE-009, Milestone C): suspension, reactivation and offboarding, on the version read and with no key. The key of the act is judged first, then the body (grounds outside the
  // four, a free text the audit refuses: `VALIDATION_FAILED`; a blank reason: `REASON_REQUIRED`), then the version and the status the act starts from (`STATE_CONFLICT`, and nothing is written), then
  // the person's own account (`act_on_oneself`). A test shapes the platform's other refusals with `refuseNext`. Every answer is the record as it now stands, with its new `ETag`, and carries a
  // credential no real answer carries.
  const standing = /^\/api\/v1\/staff-identities\/([^/]+)\/(suspend|reactivate|offboard)$/.exec(
    path,
  );
  if (method === 'POST' && standing) {
    if (w.dropNext === true) {
      w.dropNext = false;
      return route.abort('connectionreset');
    }
    const kind = STANDING_ACTS[standing[2] ?? ''];
    const found = find(standing[1] ?? '');
    if (kind === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (!w.permissions.includes(kind.key)) return route.fulfill(error(403, 'PERMISSION_DENIED'));
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (w.refuseNext !== undefined) {
      const { status, code, rule } = w.refuseNext;
      w.refuseNext = undefined;
      return route.fulfill(error(status, code, rule === undefined ? undefined : { rule }));
    }
    // None of the three takes a key: a request that carries one is not the operation's.
    if (call.idempotencyKey !== undefined) return route.fulfill(error(400, 'VALIDATION_FAILED'));
    const body = (call.body ?? {}) as Record<string, unknown>;
    const violation = (pointer: string, rule: string) =>
      route.fulfill(
        error(400, 'VALIDATION_FAILED', { violations: [{ in: 'body', pointer, rule }] }),
      );
    if (Object.keys(body).some((field) => !kind.fields.includes(field))) {
      return route.fulfill(error(400, 'VALIDATION_FAILED', { violations: [] }));
    }
    if (standing[2] === 'suspend' && !GROUNDS.includes(String(body.grounds))) {
      return violation('/grounds', 'enum');
    }
    if (typeof body.reason !== 'string' || body.reason.trim() === '') {
      return route.fulfill(error(422, 'REASON_REQUIRED'));
    }
    if (!acceptedText(body.reason)) return violation('/reason', 'screening');
    if (call.ifMatch !== `"v${String(found.version)}"` || !kind.starts.includes(found.status)) {
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    }
    if (found.id === IDS.me) {
      return route.fulfill(error(409, 'STATE_CONFLICT', { rule: 'act_on_oneself' }));
    }
    found.status = kind.becomes;
    found.version += 1;
    return route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
      json: { ...wire(found), password_hash: PLANTED },
    });
  }

  const act =
    /^\/api\/v1\/(?:staff-identities\/([^/]+)\/approve|ops\/staff\/([^/]+)\/credential\/setup\/reissue|ops\/staff\/([^/]+)\/mfa\/reset|ops\/staff\/([^/]+)\/mfa\/enrol)$/.exec(
      path,
    );
  if (method === 'POST' && act) {
    const found = find(act[1] ?? act[2] ?? act[3] ?? act[4] ?? '');
    if (found === undefined) return route.fulfill(error(404, 'NOT_FOUND'));
    if (w.moveVersionBeforeNextAct === true) {
      found.version += 1;
      found.status = 'ACTIVE';
      w.moveVersionBeforeNextAct = false;
    }
    if (w.refuseNext !== undefined) {
      const { status, code } = w.refuseNext;
      w.refuseNext = undefined;
      return route.fulfill(error(status, code));
    }
    if (call.ifMatch !== `"v${String(found.version)}"`)
      return route.fulfill(error(409, 'STATE_CONFLICT'));
    if (act[1] !== undefined) {
      const body = call.body as { approved?: boolean };
      found.status = body.approved === true ? 'ACTIVE' : 'REJECTED';
      found.approved_by = IDS.me;
      found.version += 1;
      return route.fulfill({
        status: 200,
        headers: { ...JSON_HEADERS, etag: `"v${String(found.version)}"` },
        json: wire(found),
      });
    }
    if (act[2] !== undefined) {
      return route.fulfill({
        status: 200,
        headers: JSON_HEADERS,
        json: {
          id: 'd0000000-0000-4000-8000-000000000001',
          principal_type: 'STAFF',
          principal_id: found.id,
          purpose: 'STAFF_CREDENTIAL_SETUP',
          state: 'PENDING',
          issued_at: '2026-10-23T08:00:00Z',
          expires_at: '2026-10-23T08:30:00Z',
          token: PLANTED,
        },
      });
    }
    if (act[4] !== undefined) {
      // The link to a first authenticator (D-09-22): sent to the person's work email, never in the answer. The stand-in plants one where a real server never puts it.
      return route.fulfill({
        status: 200,
        headers: JSON_HEADERS,
        json: {
          enrolment_grant_issued: true,
          coalesced: false,
          grant_expires_at: '2026-10-23T08:30:00Z',
          setup_token: PLANTED,
          link: `https://ops.example.test/setup/authenticator#token=${PLANTED}`,
        },
      });
    }
    found.mfa_reset_state = 'ENROLMENT_UNFINISHED';
    found.version += 1;
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        sessions_terminated: 2,
        reenrolment_grant_issued: true,
        grant_expires_at: '2026-10-23T08:30:00Z',
        setup_token: PLANTED,
        mfa_setup_token: PLANTED,
      },
    });
  }

  if (method === 'GET' && path === '/api/v1/auth/sessions') {
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        items: w.sessions.map((row) => ({
          ...row,
          principal_type: url.searchParams.get('principal_type'),
          principal_id: url.searchParams.get('principal_id'),
          state: 'ACTIVE',
          termination_reason: null,
          token_hash: PLANTED,
        })),
      },
    });
  }
  const revoke = /^\/api\/v1\/auth\/sessions\/([^/]+)\/revoke$/.exec(path);
  if (method === 'POST' && revoke) {
    const before = w.sessions.length;
    w.sessions = w.sessions.filter((row) => row.id !== revoke[1]);
    if (w.sessions.length === before) return route.fulfill(error(404, 'NOT_FOUND'));
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        id: revoke[1],
        principal_type: 'STAFF',
        state: 'TERMINATED',
        expires_at: '2026-10-23T16:00:00.000Z',
        termination_reason: 'ADMIN_REVOKED',
      },
    });
  }

  // The trusted browsers (staff-authentication.md section 5.8). A credential is planted in each answer, which no real one carries.
  if (method === 'GET' && path === '/api/v1/auth/staff/trusted-browsers') {
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        items: w.ownBrowsers.map((row, index) => ({
          ...row,
          current: index === 0,
          token: PLANTED,
          token_hash: PLANTED,
        })),
      },
    });
  }
  const removeOwn = /^\/api\/v1\/auth\/staff\/trusted-browsers\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && removeOwn) {
    const before = w.ownBrowsers.length;
    w.ownBrowsers = w.ownBrowsers.filter((row) => row.id !== removeOwn[1]);
    if (w.ownBrowsers.length === before) return route.fulfill(error(404, 'NOT_FOUND'));
    return route.fulfill({ status: 204, headers: { 'cache-control': 'no-store' } });
  }
  const listOf = /^\/api\/v1\/ops\/staff\/([^/]+)\/trusted-browsers$/.exec(path);
  if (method === 'GET' && listOf) {
    return route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        items: (listOf[1] === IDS.ama ? w.amaBrowsers : []).map((row) => ({
          ...row,
          current: false,
          token: PLANTED,
          token_hash: PLANTED,
        })),
      },
    });
  }
  const removeAll = /^\/api\/v1\/ops\/staff\/([^/]+)\/trusted-browsers\/revoke$/.exec(path);
  if (method === 'POST' && removeAll) {
    const revoked = removeAll[1] === IDS.ama ? w.amaBrowsers.length : 0;
    if (removeAll[1] === IDS.ama) w.amaBrowsers = [];
    return route.fulfill({ status: 200, headers: JSON_HEADERS, json: { revoked } });
  }

  state.unexpected.push(`${method} ${path}`);
  return route.abort('failed');
}

/**
 * The queues the staff stand-in's server would count for its session: the profiles waiting for approval, for a session that holds the key of the
 * staff list and the decision key (the only queue of the identity screens), counted from the same world the list reads.
 */
function summaryOf(w: World): Record<string, unknown>[] {
  if (!w.permissions.includes('staff.read') || !w.permissions.includes('staff.identity.approve')) {
    return [];
  }
  const waiting = w.identities.filter((identity) => identity.status === 'PENDING_APPROVAL');
  return [
    waiting.length === 0
      ? { queue: 'STAFF_AWAITING_APPROVAL', count: 0 }
      : {
          queue: 'STAFF_AWAITING_APPROVAL',
          count: waiting.length,
          oldest_at: '2026-10-30T09:00:00.000Z',
        },
  ];
}

/** Answers the identity operations from a small world and records every request to the API. */
export async function stubStaffApi(page: Page, initial: World = world()): Promise<StaffApi> {
  const state: StaffApi = { world: initial, calls: [], unexpected: [] };
  await page.route('**/api/v1/**', async (route) => {
    if (await answerQueueSummary(route, summaryOf(state.world))) return;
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
    await answer(route, state, call);
  });
  return state;
}
