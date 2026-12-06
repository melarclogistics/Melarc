import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { writeAnswer } from '../query/write-answer';
import {
  decideBundleChange,
  offboardStaffIdentity,
  proposeBundleChange,
  reactivateStaffIdentity,
  suspendStaffIdentity,
  type BundleChangeDecisionRequest,
  type BundleChangeProposalRequest,
  type StaffSuspensionRequest,
} from './staff-commands';
import {
  parseAssignableBundles,
  parseBundleChangeList,
  parseSessionRecords,
  parseStaffIdentity,
  parseTrustedBrowsers,
  parseStaffIdentityPage,
  type AssignableBundleView,
  type BundleChangeView,
  type PrincipalType,
  type SessionRecordView,
  type StaffIdentityPageView,
  type StaffRecord,
  type StaffStatus,
  type TrustedBrowserView,
} from './staff-shape';

export type { StaffRecord };

/**
 * The reads of the identity screens. Each one is judged before it is believed (`staff-shape.ts`), and an answer that is not what the
 * contract describes fails as `unexpected-response`, like any answer the API did not give.
 *
 * None of them is read again when the window is focused or the connection returns: every request the API accepts counts as activity, so a
 * page that polled would keep a session alive that its owner had walked away from. And the people, the profiles and the sessions are not
 * kept once the screen lets go of them (`gcTime: 0`): a page opened again starts from nothing, so the version it acts on (`If-Match`) is
 * always the one just read, never one from the cache.
 */
const READ_ONCE = {
  // A failed read is tried again by the person (the screen offers it), not by the page: the answer is a few lines and a silent retry only delays the words.
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

const NOT_KEPT = { ...READ_ONCE, gcTime: 0 } as const;

export interface StaffListParams {
  readonly status?: StaffStatus;
  /** Only the people of this hub: the one the person narrowed the screens to in the switcher of the top bar (none for All hubs). */
  readonly hubId?: string;
  /** Matches name or work email. Blank is no search. */
  readonly q?: string;
  /** The token of the page asked for; none is the first page. */
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

/** `listStaffIdentities`: a page of the people the session may see, scoped to its hubs by the server. */
export function useStaffList(params: StaffListParams): UseQueryResult<StaffIdentityPageView> {
  const client = useApiClient();
  const { status, hubId, q, pageToken, enabled = true } = params;
  const search = q?.trim() ?? '';
  return useQuery({
    queryKey: ['staff', 'list', status ?? null, hubId ?? null, search, pageToken ?? null],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/staff-identities', {
          params: {
            query: {
              ...(status === undefined ? {} : { status }),
              ...(hubId === undefined ? {} : { hub_id: hubId }),
              ...(search === '' ? {} : { q: search }),
              ...(pageToken === undefined ? {} : { page_token: pageToken }),
            },
          },
        }),
      );
      const page = parseStaffIdentityPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/**
 * The key of a profile in the cache: read by `useStaffIdentity` under the identifier the address gave, and written by the acts of the person's standing with the record each answers
 * (`useStaffStandingActs`), under the same identifier, so that what the page shows and what the next act takes are the answer's.
 */
const identityKey = (id: string) => ['staff', 'identity', id] as const;

/**
 * `getStaffIdentity`. A profile with no version cannot be acted on, and the profile of another person than the one asked for is not
 * the answer; both are answers that are not the API's.
 */
export function useStaffIdentity(id: string, enabled = true): UseQueryResult<StaffRecord> {
  const client = useApiClient();
  return useQuery({
    queryKey: identityKey(id),
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/staff-identities/{id}', { params: { path: { id } } }),
      );
      const identity = parseStaffIdentity(answer.data);
      const isTheOneAskedFor = identity?.id.toLowerCase() === id.toLowerCase();
      if (identity === undefined || !isTheOneAskedFor || answer.etag === undefined) {
        throw unexpectedResponse(answer.status);
      }
      return { identity, etag: answer.etag };
    },
  });
}

/**
 * The three acts of a person's standing (SLICE-009, Milestone C, S9.24), for the page that takes them. Each is sent on the version the page read and answers with **the record as it now stands, and
 * its version**: the answer is **written into the profile's record** (what the page shows and the next act takes are then what the server said, and no second read can fail and leave a page that is
 * out of date), and **the staff list is marked out of date**, so that a list read before the act (its status views, *Suspended* and *Offboarded* among them) is read again when it is next shown.
 */
export interface StaffStandingActs {
  /** `suspendStaffIdentity`. */
  readonly suspend: (
    id: string,
    version: string,
    suspension: StaffSuspensionRequest,
  ) => Promise<StaffRecord>;
  /** `reactivateStaffIdentity`. */
  readonly reactivate: (id: string, version: string, reason: string) => Promise<StaffRecord>;
  /** `offboardStaffIdentity`. */
  readonly offboard: (id: string, version: string, reason: string) => Promise<StaffRecord>;
}

export function useStaffStandingActs(): StaffStandingActs {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMemo(() => {
    /**
     * What follows an act that was done: its answer is the profile's record now, written through the one door that lets go of a read of it already on its way first (`writeAnswer`: a read sent before
     * the act and answered after it would put the version before the act back, and the next act would be refused), and the list is read again when it is next shown.
     */
    const done = async (id: string, record: StaffRecord): Promise<StaffRecord> => {
      await writeAnswer(queries, identityKey(id), record);
      void queries.invalidateQueries({ queryKey: ['staff', 'list'] });
      return record;
    };
    return {
      suspend: async (id, version, suspension) =>
        done(id, await suspendStaffIdentity(client, id, version, suspension)),
      reactivate: async (id, version, reason) =>
        done(id, await reactivateStaffIdentity(client, id, version, reason)),
      offboard: async (id, version, reason) =>
        done(id, await offboardStaffIdentity(client, id, version, reason)),
    };
  }, [client, queries]);
}

/** The key of a person's history of changes of role in the cache: read by `useStaffBundleChanges` under the identifier the address gave. */
const bundleChangesKey = (id: string) => ['staff', 'bundle-changes', id] as const;

/**
 * `listStaffBundleChanges` (SLICE-009, Milestone D): every change of the person's role, newest first, the one awaiting a decision among them. It is the read a decision names its proposal from, so it is
 * judged as the record is (`parseBundleChangeList`: every change of the person asked for, at most one open) and kept no longer than the screen holds it.
 */
export function useStaffBundleChanges(
  id: string,
  enabled = true,
): UseQueryResult<BundleChangeView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: bundleChangesKey(id),
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/staff-identities/{id}/bundle-changes', { params: { path: { id } } }),
      );
      const changes = parseBundleChangeList(answer.data, id);
      if (changes === undefined) throw unexpectedResponse(answer.status);
      return changes;
    },
  });
}

/**
 * The two acts of a change of role (SLICE-009, Milestone D, S9.29), for the page that takes them. Each is sent on the version the page read and answers with **the change**, not the record: the page
 * reads the record and the history again once one is done (an approval moves the person's role and version, which only a read can give), and **the staff list is marked out of date**.
 */
export interface BundleChangeActs {
  /** `proposeBundleChange`. */
  readonly propose: (
    id: string,
    version: string,
    proposal: BundleChangeProposalRequest,
  ) => Promise<BundleChangeView>;
  /** `approveBundleChange`, for an approval and for a refusal. */
  readonly decide: (
    id: string,
    version: string,
    decision: BundleChangeDecisionRequest,
  ) => Promise<BundleChangeView>;
}

export function useBundleChangeActs(): BundleChangeActs {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMemo(() => {
    const done = (change: BundleChangeView): BundleChangeView => {
      void queries.invalidateQueries({ queryKey: ['staff', 'list'] });
      return change;
    };
    return {
      propose: async (id, version, proposal) =>
        done(await proposeBundleChange(client, id, version, proposal)),
      decide: async (id, version, decision) =>
        done(await decideBundleChange(client, id, version, decision)),
    };
  }, [client, queries]);
}

/**
 * `listAssignableStaffRoleBundles`: the roles a maker may name, and the names the screens give a role. It needs its own key
 * (`permission.assignable_bundle.read`), so a screen turns it on only for a session that holds it.
 */
export function useAssignableBundles(enabled = true): UseQueryResult<AssignableBundleView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['staff', 'assignable-bundles'],
    enabled,
    ...READ_ONCE,
    queryFn: async () => {
      const answer = answerOf(await client.GET('/staff-role-bundles/assignable'));
      const bundles = parseAssignableBundles(answer.data);
      if (bundles === undefined) throw unexpectedResponse(answer.status);
      return bundles;
    },
  });
}

/** `listSessions`: the live sessions of one principal, newest first. The server decides whether the session may see them. */
export function useSessionRecords(
  principalType: PrincipalType,
  principalId: string,
  enabled = true,
): UseQueryResult<SessionRecordView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['sessions', principalType, principalId],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/auth/sessions', {
          params: { query: { principal_type: principalType, principal_id: principalId } },
        }),
      );
      const sessions = parseSessionRecords(answer.data);
      if (sessions === undefined) throw unexpectedResponse(answer.status);
      return sessions;
    },
  });
}

/** `listTrustedBrowsers`: the signed-in person's own valid trusted browsers, newest first. The browser asking is marked `current`. */
export function useOwnTrustedBrowsers(enabled = true): UseQueryResult<TrustedBrowserView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['trusted-browsers', 'own'],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(await client.GET('/auth/staff/trusted-browsers'));
      const browsers = parseTrustedBrowsers(answer.data);
      if (browsers === undefined) throw unexpectedResponse(answer.status);
      return browsers;
    },
  });
}

/** `listStaffTrustedBrowsers`: one person's valid trusted browsers, for a Platform Admin. None of them is ever `current`. */
export function useStaffTrustedBrowsers(
  id: string,
  enabled = true,
): UseQueryResult<TrustedBrowserView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['trusted-browsers', 'staff', id],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/ops/staff/{id}/trusted-browsers', { params: { path: { id } } }),
      );
      const browsers = parseTrustedBrowsers(answer.data);
      if (browsers === undefined || browsers.some((browser) => browser.current)) {
        throw unexpectedResponse(answer.status);
      }
      return browsers;
    },
  });
}
