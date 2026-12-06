import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { writeAnswer } from '../query/write-answer';
import {
  createRider,
  decideRider,
  offboardRider,
  reactivateRider,
  setRiderAvailability,
  suspendRider,
  type NewRider,
  type RiderAvailabilityRequest,
  type RiderDecision,
  type RiderSuspensionRequest,
} from './rider-commands';
import {
  parseRiderDetail,
  parseRiderOfRecord,
  parseRiderPage,
  type RiderDetailView,
  type RiderPageView,
  type RiderRecord,
  type RiderStatus,
  type RiderView,
} from './rider-shape';

export type { RiderRecord };

/**
 * The reads of the rider screens (S0.60), judged before they are believed (`rider-shape.ts`). As the identity and vendor screens' reads, none
 * is read again on focus or reconnect (every accepted request is activity), and nothing is kept once the screen lets go (`gcTime: 0`), so the
 * version an act takes is always the one just read.
 */
const NOT_KEPT = {
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

export interface RiderListParams {
  readonly status?: RiderStatus;
  /** Only the riders of this hub (the manifest's, for an assignment: what the grant reaches is not who is eligible). */
  readonly hubId?: string;
  /** Matches the rider's name or phone. Blank is no search. */
  readonly q?: string;
  readonly pageToken?: string;
  readonly enabled?: boolean;
}

/** `listRiders`: a page of the riders the session's grant reaches (`dispatch.read`), scoped by the server through each rider's primary hub. */
export function useRiders(params: RiderListParams): UseQueryResult<RiderPageView> {
  const client = useApiClient();
  const { status, hubId, q, pageToken, enabled = true } = params;
  const search = q?.trim() ?? '';
  return useQuery({
    queryKey: ['riders', 'list', status ?? null, hubId ?? null, search, pageToken ?? null],
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/ops/riders', {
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
      const page = parseRiderPage(answer.data);
      if (page === undefined) throw unexpectedResponse(answer.status);
      return page;
    },
  });
}

/**
 * A rider's name, for the pages and the dialogs that name the rider (a pickup run's rider, the one a custody handover is to or from): **read once and kept while a page that names the rider is
 * mounted**. `useRider` is the rider's own screens' read, not kept (`gcTime: 0`) so that the version an act takes is the one just read, and every component that named the rider read it again,
 * with its devices (the review of f6cf02b: sixteen reads in the minute of a journey). A name carries no version and no act takes it, so it is never stale while it is wanted
 * (`staleTime: Infinity`) and every component that names the rider shares the one read; but it is let go of when the last of them goes (`gcTime: 0`), so that the next visit reads it again and a rider
 * renamed since is named as they are (the Product Owner's review of 198e5be: it was kept for the session, on a key shared by every page).
 */
export function useRiderName(id: string, enabled = true): UseQueryResult<string> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['riders', 'name', id],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/ops/riders/{riderId}', { params: { path: { riderId: id } } }),
      );
      // The rider and nothing else of the record (`parseRiderOfRecord`): a name depends on neither the devices nor the standing.
      const found = parseRiderOfRecord(answer.data);
      if (found?.id.toLowerCase() !== id.toLowerCase()) {
        throw unexpectedResponse(answer.status);
      }
      return found.full_name;
    },
  });
}

/** The two acts of rider onboarding (SLICE-009), for the pages that take them. */
export interface RiderOnboardingActs {
  /** `createRiderIdentity`, under the key of the form's command (`useConfirmedCommand`). */
  readonly create: (body: NewRider, idempotencyKey: string) => Promise<RiderView>;
  /** `approveRiderIdentity`, under the version the page read (`If-Match`). */
  readonly decide: (
    riderId: string,
    version: string,
    decision: RiderDecision,
  ) => Promise<RiderDetailView>;
}

/**
 * The acts of rider onboarding, each followed by **the roster marked out of date**, so that a roster read before a rider was made or decided is read again when it is next shown (its
 * awaiting-approval view above all), and the name a page keeps of the rider decided. The record the page shows is read again by the page itself, which knows when its dialog is done; it
 * is not read a second time here.
 */
export function useRiderOnboardingActs(): RiderOnboardingActs {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMemo(
    () => ({
      create: async (body, idempotencyKey) => {
        const rider = await createRider(client, body, idempotencyKey);
        void queries.invalidateQueries({ queryKey: ['riders', 'list'] });
        return rider;
      },
      decide: async (riderId, version, decision) => {
        const detail = await decideRider(client, riderId, version, decision);
        void queries.invalidateQueries({ queryKey: ['riders', 'list'] });
        void queries.invalidateQueries({ queryKey: ['riders', 'name', riderId] });
        return detail;
      },
    }),
    [client, queries],
  );
}

/**
 * The key of a rider's record in the cache: read by `useRider`, and written by the acts of the rider's standing with the record each answers. The identifier is compared without regard to case,
 * as the answer is judged against the one asked for, so that an address typed in capitals and the identifier the API answers with name one record.
 */
const recordKey = (id: string) => ['riders', 'rider', id.toLowerCase()] as const;

/**
 * The four acts of a rider's standing (SLICE-009, Milestone B), for the page that takes them. Each is sent on the version the page read and answers with **the record as it now stands, and its
 * version**: the answer is **written into the rider's record** (what the page shows and the next act takes are then what the server said, and no second read can fail and leave a page that is
 * out of date), and **the roster is marked out of date**, so that a roster read before the act (its status filter, a rider picker of a run) is read again when it is next shown.
 */
export interface RiderStandingActs {
  /** `setRiderAvailability`. */
  readonly setAvailability: (
    riderId: string,
    version: string,
    change: RiderAvailabilityRequest,
  ) => Promise<RiderRecord>;
  /** `suspendRider`. */
  readonly suspend: (
    riderId: string,
    version: string,
    suspension: RiderSuspensionRequest,
  ) => Promise<RiderRecord>;
  /** `reactivateRider`. */
  readonly reactivate: (riderId: string, version: string, reason: string) => Promise<RiderRecord>;
  /** `offboardRider`. */
  readonly offboard: (riderId: string, version: string, reason: string) => Promise<RiderRecord>;
}

export function useRiderStandingActs(): RiderStandingActs {
  const client = useApiClient();
  const queries = useQueryClient();
  return useMemo(() => {
    /**
     * What follows an act that was done: its answer is the rider's record now, written through the one door that lets go of a read of it already on its way first (`writeAnswer`, held by
     * `test/answer-written-through-one-door.test.ts`), and the roster is read again when it is next shown.
     */
    const done = async (record: RiderRecord): Promise<RiderRecord> => {
      await writeAnswer(queries, recordKey(record.rider.id), record);
      void queries.invalidateQueries({ queryKey: ['riders', 'list'] });
      return record;
    };
    return {
      setAvailability: async (riderId, version, change) =>
        done(await setRiderAvailability(client, riderId, version, change)),
      suspend: async (riderId, version, suspension) =>
        done(await suspendRider(client, riderId, version, suspension)),
      reactivate: async (riderId, version, reason) =>
        done(await reactivateRider(client, riderId, version, reason)),
      offboard: async (riderId, version, reason) =>
        done(await offboardRider(client, riderId, version, reason)),
    };
  }, [client, queries]);
}

/** `getRider`. A rider with no version cannot be acted on, and another rider than the one asked for is not the answer. */
export function useRider(id: string, enabled = true): UseQueryResult<RiderRecord> {
  const client = useApiClient();
  return useQuery({
    queryKey: recordKey(id),
    enabled,
    ...NOT_KEPT,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/ops/riders/{riderId}', { params: { path: { riderId: id } } }),
      );
      const detail = parseRiderDetail(answer.data);
      const isTheOneAskedFor = detail?.rider.id.toLowerCase() === id.toLowerCase();
      if (detail === undefined || !isTheOneAskedFor || answer.etag === undefined) {
        throw unexpectedResponse(answer.status);
      }
      return { ...detail, etag: answer.etag };
    },
  });
}
