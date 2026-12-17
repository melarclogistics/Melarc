/**
 * What the making of a manifest and the adding of requests to a draft share (S1.20; SLICE-002, task C3; `AC-SLICE-002-30`: a request added is judged exactly as `createPickupManifest` judges it): the requests the
 * caller sees, the reason kept for each one carried over, and the claim of the stops, which is the database's.
 */
import { sql } from 'drizzle-orm';

import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import type { ReasonValidator, ValidatedReason } from '../platform/settings/reason-validator.js';
import {
  carryoverSnapshotOf,
  judgeCarryover,
  noteOf,
  type CarryoverEntry,
  type CarryoverSnapshot,
} from './pickup-manifest-carryover.js';
import type { BodyViolation, RequestFacts } from './pickup-manifest-eligibility.js';
import { STOP_COLUMNS, type PickupStopRow } from './pickup-manifest-view.js';
import { validatedReason } from './pickup-reason-validation.js';
import { pickupReasonRequest } from './pickup-vocabulary.js';

export const refusedBody = (violations: readonly BodyViolation[]): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', { violations });

/** `ALREADY_MANIFESTED`, naming the places (in the list the client sent) of the requests that are claimed. */
export const alreadyManifested = (
  ids: readonly string[],
  taken: ReadonlySet<string>,
): ApiException =>
  ApiException.of(ErrorCode.AlreadyManifested, 'A request is already on a manifest', {
    violations: ids.flatMap((id, position) =>
      taken.has(id)
        ? [
            {
              in: 'body',
              pointer: `/pickup_request_ids/${String(position)}`,
              rule: 'already_manifested',
            },
          ]
        : [],
    ),
  });

/** The request ids as a PostgreSQL array literal: the schema has held each to a UUID, and this holds it again before it is text in a statement. */
export function uuidList(ids: readonly string[]): string {
  if (
    !ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))
  ) {
    throw new TypeError('A request id is a lower-case UUID');
  }
  return `{${ids.join(',')}}`;
}

/** What the caller can see of the requests it names, keyed by lower-case id (row-level security decides what that is). */
export async function requestsSeen(
  handle: TransactionHandle,
  ids: readonly string[],
): Promise<Map<string, RequestFacts>> {
  const found = await transactionOf(handle).execute(sql`
    select id, state, responsible_hub_id, scheduled_service_date::text as scheduled_service_date, cutoff_exception_state
      from pickup_request where id = any(${uuidList(ids)}::uuid[])`);
  return new Map(
    (found.rows as unknown as RequestFacts[]).map((row) => [row.id.toLowerCase(), row] as const),
  );
}

/**
 * What each carried-over request keeps of the reason it was carried over for, by lower-case request id; none for a request on its own
 * day. The entries are judged for their structure first (`VALIDATION_FAILED`), then a carried-over request with no entry is
 * `REASON_REQUIRED`, then each reason is put to the catalogue in the order the entries were written, and the first the catalogue
 * refuses is the answer, with the place of its entry. A reason is read once for every code and every kind of note it is given with.
 */
export async function carryoverSnapshots(
  handle: TransactionHandle,
  input: {
    readonly reasons: Pick<ReasonValidator, 'validate'>;
    readonly operationId: string;
    readonly ids: readonly string[];
    readonly carriedOver: readonly string[];
    readonly entries: readonly CarryoverEntry[] | undefined;
  },
): Promise<ReadonlyMap<string, CarryoverSnapshot>> {
  const judged = judgeCarryover({
    ids: input.ids,
    carriedOver: input.carriedOver,
    entries: input.entries,
  });
  if (judged.violations.length > 0) throw refusedBody(judged.violations);
  if (judged.missing.length > 0) {
    throw ApiException.of(
      ErrorCode.ReasonRequired,
      'A reason is required for each request carried over to a later day',
      {
        violations: judged.missing.map((position) => ({
          in: 'body',
          pointer: `/pickup_request_ids/${String(position)}`,
          rule: 'carryover_reason_required',
        })),
      },
    );
  }

  const snapshots = new Map<string, CarryoverSnapshot>();
  const decided = new Map<string, ValidatedReason>();
  for (const [id, { position, entry }] of judged.entries) {
    const note = noteOf(entry);
    const kind = `${entry.reason_code}\u0000${note === undefined ? 'bare' : 'noted'}`;
    let reason = decided.get(kind);
    if (reason === undefined) {
      reason = await validatedReason(
        input.reasons,
        handle,
        pickupReasonRequest(input.operationId, entry.reason_code, note),
        {
          violations: [{ in: 'body', pointer: `/carryover/${String(position)}`, rule: 'reason' }],
        },
      );
      decided.set(kind, reason);
    }
    snapshots.set(id, carryoverSnapshotOf(reason, note));
  }
  return snapshots;
}

/** A stop to be made: its identifier, its request and its place. */
export interface NewStop {
  readonly id: string;
  readonly requestId: string;
  readonly sequence: number;
}

/**
 * The stops, and with them the claim (the partial unique index lets one claim win): inserted **in the order of the request ids**, whatever order they are placed in, so that two overlapping acts queue on the same
 * request first and never wait for each other. A request whose claim is held gets no stop: the caller refuses the whole act (`ALREADY_MANIFESTED`, at the places of the requests that got none).
 */
export async function insertStops(
  handle: TransactionHandle,
  manifest: { readonly id: string; readonly hubId: string },
  stops: readonly NewStop[],
  carryover: ReadonlyMap<string, CarryoverSnapshot>,
): Promise<PickupStopRow[]> {
  const inOrderOfIds = stops.toSorted((a, b) => (a.requestId < b.requestId ? -1 : 1));
  const placed = await transactionOf(handle).execute(sql`
    insert into pickup_stop (id, pickup_manifest_id, pickup_request_id, responsible_hub_id, sequence, carryover_snapshot)
    values ${sql.join(
      inOrderOfIds.map((stop) => {
        const snapshot = carryover.get(stop.requestId);
        return sql`(${stop.id}::uuid, ${manifest.id}::uuid, ${stop.requestId}::uuid, ${manifest.hubId}::uuid, ${stop.sequence}, ${snapshot === undefined ? null : JSON.stringify(snapshot)}::jsonb)`;
      }),
      sql`, `,
    )}
    on conflict (pickup_request_id) where released_at is null do nothing
    returning ${STOP_COLUMNS}`);
  return placed.rows as unknown as PickupStopRow[];
}

/** The requests of `ids` that got no stop of `placed`: their claim is held. */
export function claimsLost(
  ids: readonly string[],
  placed: readonly PickupStopRow[],
): ReadonlySet<string> {
  const stopped = new Set(placed.map((stop) => stop.pickup_request_id.toLowerCase()));
  return new Set(ids.filter((id) => !stopped.has(id)));
}

/**
 * The requests are judged again once their stops hold them (an act that locks a request to change it has either finished, and is seen here, or waits for this one). The reasons were asked for the requests that
 * were overdue a moment ago; a request keeps its promise, so the same requests are carried over now; where a promise was changed in the window, the act is refused at the places whose standing changed.
 */
export function judgedAgain(
  ids: readonly string[],
  before: { readonly carriedOver: readonly string[] },
  again: { readonly violations: readonly BodyViolation[]; readonly carriedOver: readonly string[] },
): void {
  if (again.violations.length > 0) throw refusedBody(again.violations);
  const changed = ids.flatMap((id, position) =>
    before.carriedOver.includes(id) === again.carriedOver.includes(id)
      ? []
      : [
          {
            in: 'body' as const,
            pointer: `/pickup_request_ids/${String(position)}`,
            rule: 'promise_changed',
          },
        ],
  );
  if (changed.length > 0) throw refusedBody(changed);
}
