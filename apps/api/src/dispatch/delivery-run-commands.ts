import { sql } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import {
  guardReasonIn,
  guardRuleIn,
  serverErrorIn,
} from '../platform/database/database-failures.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { hubCalendarDate } from '../platform/time/hub-calendar.js';
import type { DeliveryOrderFacts } from './delivery-run-eligibility.js';
import {
  readDeliveryRun,
  readRunHead,
  staffAnswerOf,
  type DeliveryRunView,
  type ReadRun,
} from './delivery-run-view.js';
import { rankedPoolOf } from './ready-pool-reader.js';
import { departsFromPriority } from './ready-pool.js';

/**
 * What the acts that build and change a draft run share (SLICE-002, tasks C1 and C2): the refusals, the idempotency of a command and the run under
 * its lock. **A change of a run takes the run's lock first**, then compares the `ETag` of the run as it stands, so that two officers never write one
 * over the other, and then locks the orders it moves.
 */

/** A run and the `ETag` it is now at: what every change of a run answers. */
export interface PlannedRun {
  readonly run: DeliveryRunView;
  readonly etag: string;
}

export const invalid = (location: 'body' | 'header', pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

export const notFound = (): ApiException => ApiException.of(ErrorCode.NotFound, 'Not found');

export const staleRun = (): ApiException =>
  ApiException.of(ErrorCode.StateConflict, 'The run has changed: read it again', {
    rule: 'etag_mismatch',
  });

/** A refusal of the readiness verdict, naming every failure. */
export function notReady(code: ErrorCode, failures: readonly string[]): ApiException {
  return new ApiException(code, statusOf(code), 'The rider is not ready', {
    rule: 'rider_not_ready',
    failures,
  });
}

const coded = (code: ErrorCode, message: string, rule: string | undefined): ApiException =>
  ApiException.of(code, message, rule === undefined ? undefined : { rule });

/**
 * A refusal the database's own rules gave, told as the contract names it: each is one the service judged first, or a race it lost. `pointer` is the
 * list of the request a validation refusal is about.
 */
export function refusalOfPlan(
  error: unknown,
  failures: readonly string[] = [],
  pointer = '/order_ids',
): unknown {
  const server = serverErrorIn(error);
  if (server?.code === '23505' && server.constraint === 'delivery_stop_order_claim') {
    return ApiException.of(ErrorCode.StateConflict, 'An order is already on a run', {
      rule: 'already_on_a_run',
    });
  }
  const rule = guardRuleIn(error);
  switch (guardReasonIn(error)) {
    case 'NOT_FOUND':
      return notFound();
    case 'STATE_CONFLICT':
      return coded(ErrorCode.StateConflict, 'The run cannot be changed now', rule);
    case 'RIDER_UNAVAILABLE':
      return rule === 'rider_not_ready'
        ? notReady(ErrorCode.RiderUnavailable, failures)
        : coded(ErrorCode.RiderUnavailable, 'The rider is not available', rule);
    case 'NO_SERVICEABLE_MOTORCYCLE':
      return notReady(ErrorCode.NoServiceableMotorcycle, failures);
    case 'SERVICE_DATE_NOT_PERMITTED':
      return new ApiException(
        ErrorCode.ServiceDateNotPermitted,
        statusOf(ErrorCode.ServiceDateNotPermitted),
        'The run’s day is closed to this change',
        rule === undefined ? undefined : { rule },
      );
    case 'REASON_REQUIRED':
      return coded(ErrorCode.ReasonRequired, 'The reason asks for a note', rule);
    case 'REASON_NOT_ACTIVE':
      return coded(ErrorCode.ReasonNotActive, 'The reason is not one of the active list', rule);
    case 'VALIDATION_FAILED':
      return invalid('body', pointer, rule ?? 'invalid');
    default:
      return error;
  }
}

/** Text as the ledger keeps it, or none for a blank one; text the ledger would not keep is refused at its place. */
export function screenedText(value: string | undefined, pointer: string): string | undefined {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') return undefined;
  const rule = noteRefusal(trimmed);
  if (rule !== undefined) throw invalid('body', pointer, rule);
  return trimmed;
}

/** The hub’s calendar day, on the database’s clock. */
export async function hubToday(handle: TransactionHandle): Promise<string> {
  const today = await transactionOf(handle).execute(sql`select now() as now`);
  return hubCalendarDate(new Date(String((today.rows[0] as { now: unknown }).now)));
}

/** A uuid list as the database takes it in one parameter. */
export const uuidList = (ids: readonly string[]): string => `{${ids.join(',')}}`;

/** The staff member acting: the guard admits the Ops Portal alone, and this holds it again. */
export function staffActor(authorized: AuthorizedRequest): string {
  if (authorized.session.principalType !== 'STAFF') {
    throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
  }
  return authorized.session.principalId;
}

export type CommandScope = Parameters<IdempotencyStore['begin']>[1];

/**
 * The stored answer of a command already run under its key, or nothing for a new one; a reused key with another request is refused.
 *
 * **The door a retry comes through.** The stored answer is what the build that ran the command wrote, and a retry is given it back with the status it had and no second effect. A staff session is given it **in the staff
 * form of its day** (Batch 12, finding E): an answer an earlier build stored holds a run's cards whole (the number to dial, the words as typed) and the label's number, and is told to staff as a first answer is (`staffAnswerOf`,
 * the function the read that makes a first answer applies too). The stored row is not changed, and the rider's and every other principal's answer is as it was stored.
 */
export async function beginCommand<T>(
  idempotency: IdempotencyStore,
  handle: TransactionHandle,
  scope: CommandScope,
  fingerprint: string,
): Promise<T | undefined> {
  const begun = await idempotency.begin(handle, scope, fingerprint);
  if (begun.outcome === 'REPLAY') {
    const stored = JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as T;
    return scope.principalType === 'STAFF' ? staffAnswerOf(stored) : stored;
  }
  if (begun.outcome === 'CONFLICT') {
    throw ApiException.of(
      ErrorCode.IdempotencyKeyConflict,
      'That Idempotency-Key was used with a different request',
    );
  }
  if (begun.outcome !== 'NEW') {
    // A record that began and did not complete is a stranded one (OB-100): the command is not run again, and nothing is invented.
    throw new Error('An idempotency record of this command is stranded');
  }
  return undefined;
}

export async function completeCommand(
  idempotency: IdempotencyStore,
  handle: TransactionHandle,
  scope: CommandScope,
  status: number,
  answer: unknown,
): Promise<void> {
  await idempotency.complete(handle, scope, {
    status,
    body: new TextEncoder().encode(JSON.stringify(answer)),
  });
}

/**
 * Whether the caller reads the run now, under the hubs of its own grant. **A retry of a command that made a run is told the stored answer only while its officer still reaches that run** (the review of Batch 12,
 * Part D1): a session of the same officer that has since lost the hub is answered as a fresh key would be, never with the run it made.
 */
export async function readsRun(handle: TransactionHandle, id: string): Promise<boolean> {
  const found = await transactionOf(handle).execute(
    sql`select 1 as found from delivery_run where id = ${id}::uuid`,
  );
  return found.rows.length > 0;
}

/** The run as staff read it, which a run just locked or written is. */
export async function rereadRun(handle: TransactionHandle, id: string): Promise<ReadRun> {
  const read = await readDeliveryRun(handle, id, true);
  if (read === undefined) throw new Error('A run that was locked or written could not be read');
  return read;
}

/** The run under its lock, as it stands, once the caller's token is the one it is at. */
export async function lockedRun(
  handle: TransactionHandle,
  id: string,
  ifMatch: string | undefined,
): Promise<ReadRun> {
  if (!isUuid(id)) throw notFound();
  const locked = await transactionOf(handle).execute(
    sql`select melarc.lock_delivery_run(${id}::uuid) as found`,
  );
  if (!(locked.rows[0] as { found: boolean }).found) throw notFound();
  const read = await rereadRun(handle, id);
  if (ifMatch !== read.etag) throw staleRun();
  return read;
}

/** `lockedRun` without the cards, for a change that judges the parcels itself (the approval and its withdrawal). */
export async function lockedRunHead(
  handle: TransactionHandle,
  id: string,
  ifMatch: string | undefined,
): Promise<Pick<ReadRun, 'row' | 'etag'>> {
  if (!isUuid(id)) throw notFound();
  const locked = await transactionOf(handle).execute(
    sql`select melarc.lock_delivery_run(${id}::uuid) as found`,
  );
  if (!(locked.rows[0] as { found: boolean }).found) throw notFound();
  const head = await readRunHead(handle, id);
  if (head === undefined) throw new Error('A run that was locked could not be read');
  if (ifMatch !== head.etag) throw staleRun();
  return head;
}

/** Refuses a change of a run that is not a draft. */
export function requireDraft(run: Pick<ReadRun, 'row'>, message: string): void {
  if (run.row.state !== 'DRAFT') {
    throw ApiException.of(ErrorCode.StateConflict, message, { rule: 'not_draft' });
  }
}

/** The orders the caller’s hubs reach among those asked, locked in identifier order and keyed by id (`melarc.lock_delivery_orders`). */
export async function lockedOrders(
  handle: TransactionHandle,
  ids: readonly string[],
): Promise<ReadonlyMap<string, DeliveryOrderFacts>> {
  const found = await transactionOf(handle).execute(sql`
    select *, committed_date::text as committed_date, held_through::text as held_through from melarc.lock_delivery_orders(${`{${ids.join(',')}}`}::uuid[])`);
  return new Map(
    (found.rows as unknown as DeliveryOrderFacts[]).map((row) => [row.order_id, row] as const),
  );
}

/** R2 §2.6: a parcel of a higher priority of the same zone left in the pool needs a recorded reason. */
export async function requirePriorityReason(
  handle: TransactionHandle,
  ids: readonly string[],
  serviceDate: string,
  hubId: string,
  reason: string | undefined,
): Promise<void> {
  if (reason !== undefined) return;
  const pool = await rankedPoolOf(handle, serviceDate, hubId);
  const departs = departsFromPriority(
    ids,
    pool.map((row) => ({
      order_id: row.order_id,
      zone: row.zone_id ?? '',
      level: row.priority.level,
    })),
  );
  if (departs) {
    throw ApiException.of(
      ErrorCode.ReasonRequired,
      'A parcel of a higher priority in the same zone is left behind: say why',
      { rule: 'priority_departure' },
    );
  }
}

/** A date as the database means it: the driver may hand a `date` over as an instant at local midnight, and a driver set to text hands it as text. */
export const dayOf = (value: string | Date): string =>
  typeof value === 'string'
    ? value.slice(0, 10)
    : `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
