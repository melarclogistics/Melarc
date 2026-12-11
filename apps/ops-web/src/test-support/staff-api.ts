import type { components } from '@melarc/api-client';

import { sessionFixture } from './session-fixture';
import { errorResponse, json, signedInApi, type Handler } from './fake-api';
import { BUNDLES, MAKER_ID, OTHER_STAFF_ID, STAFF_ID } from './staff-fixture';
import type { SessionView } from '../platform/session/session-store';

/** The sort of person the staff screens are tested as. Each lists the keys that kind of person's session holds (a hint; the fake server decides nothing). */
export const KEYS = {
  /** Holds every key of the identity screens (a Platform Admin). */
  everything: [
    'staff.read',
    'staff.identity.create',
    'staff.identity.approve',
    'staff.mfa.enrol',
    'staff.mfa.reset',
    'staff.session.revoke',
    'permission.assignable_bundle.read',
    'settings.reason.read',
  ],
  /** Reads staff and decides on profiles (a Senior Ops): sends the link to a first authenticator (D-09-22), and resets none. */
  approver: [
    'staff.read',
    'staff.identity.create',
    'staff.identity.approve',
    'staff.mfa.enrol',
    'staff.session.revoke',
    'permission.assignable_bundle.read',
    'settings.reason.read',
  ],
  /** Makes profiles and cannot read the staff list (an Ops Staff). */
  maker: ['staff.identity.create', 'permission.assignable_bundle.read', 'settings.reason.read'],
  /** Reads staff and nothing else. */
  reader: ['staff.read'],
} as const;

export function sessionWith(
  keys: readonly string[],
  overrides: Partial<SessionView> = {},
): SessionView {
  return sessionFixture({ permissions: [...keys], ...overrides });
}

type StaffIdentityBody = components['schemas']['StaffIdentity'];

export const staffPage = (items: StaffIdentityBody[], next: string | null = null): Response =>
  json(200, { items, next_page_token: next });

export const bundlesAnswer = (): Response => json(200, { items: BUNDLES });

/** The history of a person's changes of role (`listStaffBundleChanges`, SLICE-009, Milestone D), as the API answers it: the changes given, newest first. */
export const bundleChangesAnswer = (items: readonly unknown[] = []): Response =>
  json(200, { items });

/**
 * The people the staff screens' tests open a record of, in either case: the record of each reads its history of changes of role beside it (SLICE-009, Milestone D), and a test that is not about it is
 * answered with **no change at all** unless it gives its own handler.
 */
const PEOPLE_WITH_A_HISTORY = [
  STAFF_ID,
  OTHER_STAFF_ID,
  MAKER_ID,
  sessionFixture().principal_id ?? '',
].flatMap((id) => [id, id.toUpperCase()]);

/** The API of a browser where this session is signed in, with the handlers a test adds. */
export function staffApi(
  session: SessionView,
  handlers: Record<string, Handler> = {},
): Record<string, Handler> {
  const histories = Object.fromEntries(
    PEOPLE_WITH_A_HISTORY.map((id): [string, Handler] => [
      `GET /staff-identities/${id}/bundle-changes`,
      () => bundleChangesAnswer(),
    ]),
  );
  return { ...signedInApi(session), ...histories, ...handlers };
}

export const refusal = (status: number, code: string, details?: unknown): Response =>
  errorResponse(status, code, details);

/** The entity tag of a version, as the API sends it. */
export const etag = (version: string): Record<string, string> => ({ ETag: `"${version}"` });
