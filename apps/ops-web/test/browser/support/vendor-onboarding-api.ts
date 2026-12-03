import type { Page, Route } from '@playwright/test';

import { SIGNED_IN_SESSION } from './api';
import { answerQueueSummary } from './queue-summary';

/**
 * What the browser tests of the vendor onboarding screens (SLICE-008, Milestone A) put in place of the API: a small, stateful stand-in for the four operations they use
 * (`listVendorOrganizations`, `getVendorOrganization`, `createVendorOrganization`, `decideVendorOrganization`). An act changes what the next read says (a decision moves the status and the
 * version), the world is **shared by every page that asks for a session** (so that a second browser, a second officer, reads what the first one made), and a decision is judged on the version
 * it was sent with, as the API judges it. The creation keeps the key it was sent under, so that the same key makes one vendor. Every request is recorded as the browser sent it, and any other
 * request to `/api` is a failure of the test: answered with a network error and listed in `unexpected`.
 *
 * Everything is synthetic and says so. **No answer carries an address of a recovery channel, a secret or a link**, as the contract has no place for one; the spec looks for the setup-link pair it
 * typed everywhere a browser could have left it.
 */
const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export const IDS = {
  hub: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d',
  maker: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  approver: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
  elsewhere: '9b2e3d4f-5a61-4b7c-8d8e-0f1a2b3c4d5e',
  waiting: 'd0000000-0000-4000-8000-000000000001',
} as const;

/** The two keys of the maker and the three of an approver, as a session lists them. */
export const MAKER_KEYS = ['vendor.read', 'vendor.organization.create'];
export const APPROVER_KEYS = ['vendor.read', 'vendor.organization.approve'];

const NAMES: Readonly<Record<string, string>> = {
  [IDS.maker]: 'Efua Mensah',
  [IDS.approver]: 'Kojo Appiah',
  [IDS.elsewhere]: 'Ama Owusu',
};

export type Status =
  'PENDING_SENIOR_OPS_REVIEW' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'TERMINATED';

export interface Organization {
  id: string;
  legal_name: string;
  trading_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  status: Status;
  created_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reason: string | null;
  has_recovery_phone: boolean;
  has_recovery_email: boolean;
  channel: 'PHONE' | 'EMAIL' | null;
  /** Not part of the wire: the stand-in's own count of changes, which becomes the `ETag`. */
  version: number;
}

export function waiting(overrides: Partial<Organization> = {}): Organization {
  return {
    id: IDS.waiting,
    legal_name: 'Waiting Traders Ltd',
    trading_name: null,
    contact_phone: '+233240000001',
    contact_email: null,
    status: 'PENDING_SENIOR_OPS_REVIEW',
    created_by: IDS.maker,
    created_at: '2026-11-27T08:00:00.000Z',
    decided_by: null,
    decided_at: null,
    reason: null,
    has_recovery_phone: true,
    has_recovery_email: false,
    channel: null,
    version: 1,
    ...overrides,
  };
}

export interface World {
  organizations: Organization[];
  /** The next decision is preceded by another officer's (as if two approvers had the application open): the version moves and the application is rejected. */
  decideElsewhereFirst?: boolean;
  /** The next creation is made and its answer is lost on the way back: the browser never hears of it. */
  loseNextCreateAnswer?: boolean;
  /** The keys of the creation already answered, by key: the same key makes one vendor. */
  readonly keys: Map<string, string>;
}

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly ifMatch: string | undefined;
  readonly idempotencyKey: string | undefined;
  readonly body: unknown;
}

export interface VendorOnboardingApi {
  readonly world: World;
  readonly calls: Call[];
  readonly unexpected: string[];
}

export function world(overrides: Partial<World> = {}): World {
  return { organizations: [], keys: new Map(), ...overrides };
}

const wire = (organization: Organization) => ({
  id: organization.id,
  responsible_hub_id: IDS.hub,
  vendor_account_id: `e${organization.id.slice(1)}`,
  legal_name: organization.legal_name,
  trading_name: organization.trading_name,
  contact_phone: organization.contact_phone,
  contact_email: organization.contact_email,
  operational_status: organization.status,
  created_by: organization.created_by,
  created_by_name: NAMES[organization.created_by] ?? null,
  created_at: organization.created_at,
  decided_by: organization.decided_by,
  decided_by_name:
    organization.decided_by === null ? null : (NAMES[organization.decided_by] ?? null),
  decided_at: organization.decided_at,
  decision_reason: organization.reason,
  has_recovery_phone: organization.has_recovery_phone,
  has_recovery_email: organization.has_recovery_email,
  delivery_channel: organization.channel,
});

const tag = (organization: Organization): string =>
  `"org-${organization.id}-v${String(organization.version)}"`;

const refuse = (route: Route, status: number, code: string, details?: unknown) =>
  route.fulfill({
    status,
    headers: JSON_HEADERS,
    json: {
      code,
      message: 'Diagnostic text that must never reach a screen.',
      request_id: 'req-browser-vendors',
      ...(details === undefined ? {} : { details }),
    },
  });

function parsed(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function answer(
  route: Route,
  state: VendorOnboardingApi,
  call: Call,
  who: { readonly permissions: readonly string[]; readonly principal: string },
): Promise<void> {
  const { world: held } = state;
  const find = (id: string) => held.organizations.find((item) => item.id === id);

  if (call.method === 'GET' && call.path === '/api/v1/auth/session') {
    await route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: {
        ...SIGNED_IN_SESSION,
        principal_id: who.principal,
        permissions: [...who.permissions],
        authorized_hubs: [{ id: IDS.hub, display_name: 'Synthetic Hub' }],
      },
    });
    return;
  }
  if (call.method === 'GET' && call.path === '/api/v1/vendor-organizations') {
    const query = new URLSearchParams(call.search);
    const status = query.get('operational_status');
    const q = (query.get('q') ?? '').toLowerCase();
    const items = held.organizations
      .filter((item) => (status === null ? true : item.status === status))
      .filter((item) => q === '' || item.legal_name.toLowerCase().includes(q))
      .map(wire);
    await route.fulfill({
      status: 200,
      headers: JSON_HEADERS,
      json: { items, next_page_token: null },
    });
    return;
  }
  const one = /^\/api\/v1\/vendor-organizations\/([0-9a-f-]{36})(\/decision)?$/.exec(call.path);
  if (one !== null && call.method === 'GET' && one[2] === undefined) {
    const found = find(one[1] ?? '');
    if (found === undefined) {
      await refuse(route, 404, 'NOT_FOUND');
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: tag(found) },
      json: wire(found),
    });
    return;
  }
  if (call.method === 'POST' && call.path === '/api/v1/vendor-organizations') {
    if (!who.permissions.includes('vendor.organization.create')) {
      await refuse(route, 403, 'PERMISSION_DENIED');
      return;
    }
    const key = call.idempotencyKey ?? '';
    const made = held.keys.get(key);
    const body = call.body as Record<string, string | undefined>;
    if (made !== undefined) {
      const again = find(made);
      if (again !== undefined) {
        await route.fulfill({
          status: 200,
          headers: { ...JSON_HEADERS, etag: tag(again) },
          json: wire(again),
        });
        return;
      }
    }
    const created: Organization = waiting({
      id: `d0000000-0000-4000-8000-${String(held.organizations.length + 2).padStart(12, '0')}`,
      legal_name: body.legal_name ?? '',
      trading_name: body.trading_name ?? null,
      contact_phone: body.contact_phone ?? null,
      contact_email: body.contact_email ?? null,
      created_by: who.principal,
      created_at: '2026-11-29T09:00:00.000Z',
      has_recovery_phone: body.recovery_phone !== undefined,
      has_recovery_email: body.recovery_email !== undefined,
    });
    held.organizations.push(created);
    held.keys.set(key, created.id);
    if (held.loseNextCreateAnswer === true) {
      held.loseNextCreateAnswer = false;
      await route.abort('connectionreset');
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: tag(created) },
      json: wire(created),
    });
    return;
  }
  if (one !== null && call.method === 'POST' && one[2] !== undefined) {
    const found = find(one[1] ?? '');
    if (found === undefined) {
      await refuse(route, 404, 'NOT_FOUND');
      return;
    }
    if (!who.permissions.includes('vendor.organization.approve')) {
      await refuse(route, 403, 'PERMISSION_DENIED');
      return;
    }
    if (held.decideElsewhereFirst === true) {
      held.decideElsewhereFirst = false;
      found.status = 'REJECTED';
      found.decided_by = IDS.elsewhere;
      found.decided_at = '2026-11-29T09:05:00.000Z';
      found.reason = 'Duplicate of another vendor';
      found.version += 1;
    }
    if (call.ifMatch !== tag(found) || found.status !== 'PENDING_SENIOR_OPS_REVIEW') {
      await refuse(route, 409, 'STATE_CONFLICT');
      return;
    }
    if (found.created_by === who.principal) {
      await refuse(route, 403, 'SELF_APPROVAL_FORBIDDEN');
      return;
    }
    const body = call.body as {
      approved: boolean;
      delivery_channel?: 'PHONE' | 'EMAIL';
      reason?: string;
    };
    found.status = body.approved ? 'ACTIVE' : 'REJECTED';
    found.decided_by = who.principal;
    found.decided_at = '2026-11-29T09:10:00.000Z';
    found.channel = body.approved ? (body.delivery_channel ?? null) : null;
    found.reason = body.approved ? null : (body.reason ?? null);
    found.version += 1;
    await route.fulfill({
      status: 200,
      headers: { ...JSON_HEADERS, etag: tag(found) },
      json: wire(found),
    });
    return;
  }
  state.unexpected.push(`${call.method} ${call.path}`);
  await route.abort('failed');
}

/**
 * Answers the API of one browser page, as the officer who holds `permissions` and is `principal`. Two pages given the same `shared` world are two browsers of two officers that read and act on the
 * same applications.
 */
export async function stubVendorOnboardingApi(
  page: Page,
  who: { readonly permissions: readonly string[]; readonly principal: string },
  shared: World = world(),
  sharedCalls: Call[] = [],
): Promise<VendorOnboardingApi> {
  const state: VendorOnboardingApi = { world: shared, calls: sharedCalls, unexpected: [] };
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
    await answer(route, state, call, who);
  });
  return state;
}
