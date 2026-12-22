import { createHash } from 'node:crypto';

import { sql, type SQL } from 'drizzle-orm';

import { noteRefusal } from '../platform/audit/audit-record.js';
import { randomUUIDv7 } from '../platform/auth/crypto/uuid-v7.js';
import type { AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import type { Clock } from '../platform/auth/ports/clock.port.js';
import type { IdempotencyStore } from '../platform/auth/ports/idempotency-store.port.js';
import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import {
  authorizationForKey,
  hubOutsideStaffGrant,
  type AuthorizedRequest,
} from '../platform/authorization/authorized-request.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import {
  guardReasonIn,
  guardRuleIn,
  serverErrorIn,
} from '../platform/database/database-failures.js';
import { isUuid } from '../platform/database/transaction-context.js';
import { transactionOf } from '../platform/database/transaction-handle.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode, statusOf } from '../platform/http/error-codes.js';
import { decodePageToken, encodePageToken } from '../platform/http/page-token.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { isIdempotencyKey } from '../platform/idempotency/idempotency-scope.js';
import { normalRegistration } from './motorcycle-registration.js';
import type { READINESS_STATUSES } from './rider-readiness.schema.js';

const RECORD = 'recordRiderReadiness';
const REPORT = 'reportMotorcycleIssue';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ONE_SNAPSHOT = { isolation: 'REPEATABLE READ' } as const;

/** The body of `recordRiderReadiness`, as the contract has validated it. */
export interface RiderReadinessBody {
  readonly service_date: string;
  readonly status: (typeof READINESS_STATUSES)[number];
  /** Left out keeps the bike held; `null` gives it back (staff); a registration takes that bike. */
  readonly motorcycle_registration?: string | null;
  readonly motorcycle_serviceable?: boolean;
  readonly note?: string;
}

export interface MotorcycleReportBody {
  readonly motorcycle_registration: string;
  readonly reference: string;
  readonly description: string;
  /** Staff only: the hub of a bike nobody holds. */
  readonly hub_id?: string;
}

/** openapi.yaml `RiderReadiness`. */
export interface RiderReadinessView {
  readonly rider_id: string;
  readonly responsible_hub_id: string;
  readonly service_date: string;
  readonly status: string | null;
  readonly motorcycle: {
    readonly registration: string;
    readonly serviceable: boolean | null;
    readonly blocked: boolean;
  } | null;
  readonly ready: boolean;
  readonly failures: readonly string[];
  readonly recorded_at: string | null;
  readonly recorded_by_actor_type: string | null;
}

/** openapi.yaml `MotorcycleReport`. */
export interface MotorcycleReportView {
  readonly id: string;
  readonly registration: string;
  readonly responsible_hub_id: string;
  readonly reference: string;
  readonly description: string;
  readonly reported_by_actor_type: string;
  readonly reported_at: string;
  readonly cleared_at: string | null;
  readonly clear_reason: string | null;
}

export interface RiderReadinessPage {
  readonly items: readonly RiderReadinessView[];
  readonly next_page_token: string | null;
  readonly open_reports: readonly (MotorcycleReportView & { readonly etag: string })[];
}

export interface TaggedReport {
  readonly report: MotorcycleReportView;
  readonly etag: string;
}

export interface RiderReadinessOptions {
  readonly runner: Pick<OperationRunner, 'read' | 'mutate'>;
  readonly audit: AuditWriter;
  readonly idempotency: IdempotencyStore;
  readonly clock: Clock;
}

interface ReadinessRow {
  readonly rider_id: string;
  readonly responsible_hub_id: string;
  readonly created_at_text: string;
  readonly status: string | null;
  readonly checked_registration: string | null;
  readonly motorcycle_serviceable: boolean | null;
  readonly recorded_at: string | Date | null;
  readonly recorded_by_actor_type: string | null;
  readonly registration: string | null;
  readonly failures: readonly string[] | null;
}

interface ReportRow {
  readonly id: string;
  readonly registration: string;
  readonly responsible_hub_id: string;
  readonly reference: string;
  readonly description: string;
  readonly reported_by_actor_type: string;
  readonly reported_at: string | Date;
  readonly cleared_at: string | Date | null;
  readonly clear_reason: string | null;
  readonly version: number;
}

const instant = (value: string | Date | null): string | null =>
  value === null ? null : (value instanceof Date ? value : new Date(value)).toISOString();

const REPORT_COLUMNS = sql`id, registration, responsible_hub_id, reference, description, reported_by_actor_type, reported_at, cleared_at, clear_reason, version`;

function reportViewOf(row: ReportRow): MotorcycleReportView {
  return {
    id: row.id,
    registration: row.registration,
    responsible_hub_id: row.responsible_hub_id,
    reference: row.reference,
    description: row.description,
    reported_by_actor_type: row.reported_by_actor_type,
    reported_at: instant(row.reported_at) ?? '',
    cleared_at: instant(row.cleared_at),
    clear_reason: row.clear_reason,
  };
}

export function motorcycleReportEtagOf(row: ReportRow): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(['melarc.motorcycle-report-etag.v1', row.id, row.version]), 'utf8')
    .digest('base64url');
  return `"${digest}"`;
}

function readinessViewOf(row: ReadinessRow, serviceDate: string): RiderReadinessView {
  const failures = row.failures ?? [];
  return {
    rider_id: row.rider_id,
    responsible_hub_id: row.responsible_hub_id,
    service_date: serviceDate,
    status: row.status,
    motorcycle:
      row.registration === null
        ? null
        : {
            registration: row.registration,
            // A check of another bike says nothing of this one.
            serviceable:
              row.checked_registration === row.registration ? row.motorcycle_serviceable : null,
            blocked: failures.includes('motorcycle_reported'),
          },
    ready: failures.length === 0,
    failures,
    recorded_at: instant(row.recorded_at),
    recorded_by_actor_type: row.recorded_by_actor_type,
  };
}

/** The readiness of riders for a date, each with its verdict: the database's, read with the check-in and the bike held. */
async function readinessRows(
  handle: TransactionHandle,
  serviceDate: string,
  where: SQL,
  limit: number,
): Promise<readonly ReadinessRow[]> {
  const read = await transactionOf(handle).execute(sql`
    select i.id as rider_id, i.primary_hub_id as responsible_hub_id, i.created_at::text as created_at_text, c.status,
           c.motorcycle_registration as checked_registration, c.motorcycle_serviceable, c.recorded_at, c.recorded_by_actor_type,
           a.registration, melarc.rider_readiness_failures(i.id, ${serviceDate}::date) as failures
      from rider_identity as i
      left join rider_day_readiness as c on c.rider_id = i.id and c.service_date = ${serviceDate}::date
      left join motorcycle_allocation as a on a.rider_id = i.id and a.released_at is null
     where ${where}
     order by i.created_at, i.id
     limit ${limit}`);
  return read.rows as unknown as ReadinessRow[];
}

const invalid = (
  location: 'body' | 'query' | 'header',
  pointer: string,
  rule: string,
): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: location, pointer, rule }],
  });

const notFound = (): ApiException => ApiException.of(ErrorCode.NotFound, 'Not found');

const coded = (code: ErrorCode, message: string, rule: string | undefined): ApiException =>
  new ApiException(code, statusOf(code), message, rule === undefined ? undefined : { rule });

/** A refusal of the database's own acts, told as the contract names it. */
function refusalOfReadiness(error: unknown): unknown {
  const server = serverErrorIn(error);
  if (server?.code === '23505') {
    if (server.constraint === 'motorcycle_allocation_one_rider_per_bike') {
      return coded(
        ErrorCode.StateConflict,
        'Another rider holds that motorcycle',
        'motorcycle_held',
      );
    }
    if (server.constraint === 'motorcycle_allocation_one_bike_per_rider') {
      return coded(ErrorCode.StateConflict, 'The rider’s motorcycle changed', 'motorcycle_changed');
    }
  }
  const rule = guardRuleIn(error);
  switch (guardReasonIn(error)) {
    case 'NOT_FOUND':
      return notFound();
    case 'PERMISSION_DENIED':
      return coded(ErrorCode.PermissionDenied, 'Not permitted', rule);
    case 'INSUFFICIENT_AUTHORITY':
      return coded(
        ErrorCode.InsufficientAuthority,
        'This needs an officer who may substitute',
        rule,
      );
    case 'HUB_SCOPE_VIOLATION':
      return coded(ErrorCode.HubScopeViolation, 'The record is outside your hubs', rule);
    case 'STATE_CONFLICT':
      return coded(ErrorCode.StateConflict, 'That cannot be done now', rule);
    case 'NO_SERVICEABLE_MOTORCYCLE':
      return coded(ErrorCode.NoServiceableMotorcycle, 'That motorcycle is reported', rule);
    case 'SERVICE_DATE_NOT_PERMITTED':
      return coded(ErrorCode.ServiceDateNotPermitted, 'A check-in is of today', rule);
    case 'VALIDATION_FAILED':
      return invalid(
        'body',
        rule === 'hub_required' ? '/hub_id' : '/motorcycle_registration',
        rule ?? 'invalid',
      );
    default:
      return error;
  }
}

/** A note or a description screened as the audit screens a note: no number and no secret. */
function screened(pointer: string, text: string): string {
  const trimmed = text.trim();
  const rule = noteRefusal(trimmed);
  if (rule !== undefined) throw invalid('body', pointer, rule);
  return trimmed;
}

/**
 * `recordRiderReadiness`, `listRiderReadiness`, `reportMotorcycleIssue` and `clearMotorcycleForService` (SLICE-002, task C4; openapi.yaml; the owner's
 * rounds R3 §3.2 and R4 §4.4.1; features/dispatch/delivery-run-build.md).
 *
 * - **The database judges and writes** (`melarc.record_rider_readiness`, `report_motorcycle`, `clear_motorcycle_report`): one live bike for a rider and
 *   one rider for a bike, a substitution only under `dispatch.motorcycle.substitute` (an officer who holds it acts under it), a reported bike blocked
 *   at once and cleared only under `dispatch.motorcycle.clear`. A rider records its own check-in and report and nothing else.
 * - **The verdict** is the database's one list of failures, the same the release asks.
 * - **Audited** in the actor's name: the check-in (a correction too), the report and the clearance.
 */
export class RiderReadiness {
  readonly #options: RiderReadinessOptions;

  constructor(options: RiderReadinessOptions) {
    this.#options = options;
  }

  async record(
    authorized: AuthorizedRequest,
    correlationId: string,
    riderId: string,
    request: {
      readonly body: RiderReadinessBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<RiderReadinessView> {
    const { runner, audit, idempotency, clock } = this.#options;
    const actor = this.#actor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    if (!isUuid(riderId)) throw notFound();
    const rider = riderId.toLowerCase();
    // A rider's own record and no other: told as one that does not exist.
    if (actor.type === 'RIDER' && rider !== actor.id) throw notFound();
    const { body } = request;
    const named = body.motorcycle_registration;
    const registration = typeof named === 'string' ? normalRegistration(named) : undefined;
    if (typeof named === 'string' && registration === undefined) {
      throw invalid('body', '/motorcycle_registration', 'format');
    }
    const change = named === undefined ? 'KEEP' : named === null ? 'RETURN' : 'SET';
    const note =
      body.note === undefined || body.note.trim() === '' ? null : screened('/note', body.note);
    // An officer who may substitute acts under that key, so that the database admits the substitution its act may be.
    const acting =
      actor.type === 'STAFF'
        ? (authorizationForKey(authorized, 'dispatch.motorcycle.substitute') ?? authorized)
        : authorized;

    return runner.mutate(acting, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: actor.type,
        principalId: actor.id,
        operationId: RECORD,
        key: request.idempotencyKey,
      } as const;
      const replay = await this.#begin<RiderReadinessView>(handle, scope, request.fingerprint);
      if (replay !== undefined) return replay;
      let written: {
        hub_id: string;
        registration: string | null;
        previous_registration: string | null;
        corrected: boolean;
      };
      try {
        const done = await tx.execute(sql`
          select * from melarc.record_rider_readiness(${randomUUIDv7(clock)}::uuid, ${randomUUIDv7(clock)}::uuid, ${rider}::uuid,
            ${body.service_date}::date, ${body.status}, ${change}, ${registration ?? null}, ${body.motorcycle_serviceable ?? null}::boolean, ${note})`);
        written = done.rows[0] as unknown as typeof written;
      } catch (error) {
        throw refusalOfReadiness(error);
      }
      const view = await this.#readinessOf(handle, rider, written.hub_id, body.service_date);
      await audit.write(handle, {
        code: 'dispatch.readiness.recorded',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'RiderIdentity', id: rider },
        responsibleHubId: written.hub_id,
        detail: {
          status: body.status,
          motorcycle_change: change,
          corrected: written.corrected,
          ...(written.registration === null ? {} : { motorcycle: written.registration }),
          ...(written.previous_registration === null
            ? {}
            : { previous_motorcycle: written.previous_registration }),
        },
      });
      await idempotency.complete(handle, scope, {
        status: 200,
        body: new TextEncoder().encode(JSON.stringify(view)),
      });
      return view;
    });
  }

  async list(
    authorized: AuthorizedRequest,
    correlationId: string,
    filter: {
      readonly serviceDate?: string;
      readonly hubId?: string;
      readonly pageSize?: number;
      readonly pageToken?: string;
    },
  ): Promise<RiderReadinessPage> {
    const size = filter.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE_SIZE)
      throw invalid('query', '/page_size', 'range');
    const serviceDate = filter.serviceDate;
    if (serviceDate === undefined || !DATE.test(serviceDate))
      throw invalid('query', '/service_date', 'required');
    if (filter.hubId !== undefined && !isUuid(filter.hubId))
      throw invalid('query', '/hub_id', 'format');
    const after = filter.pageToken === undefined ? undefined : decodePageToken(filter.pageToken);
    if (filter.pageToken !== undefined && after === undefined)
      throw invalid('query', '/page_token', 'format');
    if (filter.hubId !== undefined && hubOutsideStaffGrant(authorized, filter.hubId)) {
      return { items: [], next_page_token: null, open_reports: [] };
    }
    const hub = filter.hubId ?? null;
    return this.#options.runner.read(
      authorized,
      correlationId,
      async (handle) => {
        const rows = await readinessRows(
          handle,
          serviceDate,
          sql`i.status in ('ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED')
              and (${hub}::uuid is null or i.primary_hub_id = ${hub}::uuid)
              and (${after?.createdAt ?? null}::timestamptz is null or (i.created_at, i.id) > (${after?.createdAt ?? null}::timestamptz, ${after?.id ?? null}::uuid))`,
          size + 1,
        );
        const page = rows.slice(0, size);
        const reports = await transactionOf(handle).execute(sql`
          select ${REPORT_COLUMNS} from motorcycle_report
           where cleared_at is null and (${hub}::uuid is null or responsible_hub_id = ${hub}::uuid)
           order by reported_at, id
           limit ${MAX_PAGE_SIZE}`);
        const last = page.at(-1);
        return {
          items: page.map((row) => readinessViewOf(row, serviceDate)),
          next_page_token:
            rows.length > size && last !== undefined
              ? encodePageToken({ createdAt: last.created_at_text, id: last.rider_id })
              : null,
          open_reports: (reports.rows as unknown as ReportRow[]).map((row) => ({
            ...reportViewOf(row),
            etag: motorcycleReportEtagOf(row),
          })),
        };
      },
      ONE_SNAPSHOT,
    );
  }

  async report(
    authorized: AuthorizedRequest,
    correlationId: string,
    request: {
      readonly body: MotorcycleReportBody;
      readonly idempotencyKey: string;
      readonly fingerprint: string;
    },
  ): Promise<TaggedReport> {
    const { runner, audit, idempotency, clock } = this.#options;
    const actor = this.#actor(authorized);
    if (!isIdempotencyKey(request.idempotencyKey))
      throw invalid('header', 'Idempotency-Key', 'format');
    const { body } = request;
    const registration = normalRegistration(body.motorcycle_registration);
    if (registration === undefined) throw invalid('body', '/motorcycle_registration', 'format');
    const reference = screened('/reference', body.reference);
    const description = screened('/description', body.description);

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const scope = {
        principalType: actor.type,
        principalId: actor.id,
        operationId: REPORT,
        key: request.idempotencyKey,
      } as const;
      const replay = await this.#begin<TaggedReport>(handle, scope, request.fingerprint);
      if (replay !== undefined) {
        // A retry is told the report it made only while its officer reaches the hub of it: a session that has since lost the hub is told what a fresh key would be told (the review of Batch 12, Part D1).
        if (actor.type === 'STAFF' && !(await this.#readsReport(handle, replay.report.id))) {
          throw coded(ErrorCode.HubScopeViolation, 'The record is outside your hubs', undefined);
        }
        return replay;
      }
      const id = randomUUIDv7(clock);
      try {
        await tx.execute(sql`
          select melarc.report_motorcycle(${id}::uuid, ${registration}, ${body.hub_id ?? null}::uuid, ${reference}, ${description})`);
      } catch (error) {
        throw refusalOfReadiness(error);
      }
      const row = await this.#reportRow(handle, id);
      await audit.write(handle, {
        code: 'dispatch.motorcycle.reported',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'MotorcycleReport', id },
        responsibleHubId: row.responsible_hub_id,
        detail: { motorcycle: registration },
      });
      const answer = { report: reportViewOf(row), etag: motorcycleReportEtagOf(row) };
      await idempotency.complete(handle, scope, {
        status: 201,
        body: new TextEncoder().encode(JSON.stringify(answer)),
      });
      return answer;
    });
  }

  async clear(
    authorized: AuthorizedRequest,
    correlationId: string,
    id: string,
    request: { readonly body: { readonly reason: string }; readonly ifMatch: string | undefined },
  ): Promise<TaggedReport> {
    const { runner, audit } = this.#options;
    if (authorized.session.principalType !== 'STAFF') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    if (!isUuid(id)) throw notFound();
    const reason = screened('/reason', request.body.reason);

    return runner.mutate(authorized, correlationId, async (handle) => {
      const tx = transactionOf(handle);
      const current = await this.#reportRow(handle, id);
      if (request.ifMatch !== motorcycleReportEtagOf(current)) {
        throw coded(
          ErrorCode.StateConflict,
          'The report has changed: read it again',
          'etag_mismatch',
        );
      }
      try {
        await tx.execute(
          sql`select melarc.clear_motorcycle_report(${id}::uuid, ${current.version}::integer, ${reason})`,
        );
      } catch (error) {
        throw refusalOfReadiness(error);
      }
      const row = await this.#reportRow(handle, id);
      await audit.write(handle, {
        code: 'dispatch.motorcycle.cleared',
        enhanced: false,
        outcome: 'SUCCEEDED',
        object: { type: 'MotorcycleReport', id },
        responsibleHubId: row.responsible_hub_id,
        detail: { motorcycle: row.registration },
        note: reason,
      });
      return { report: reportViewOf(row), etag: motorcycleReportEtagOf(row) };
    });
  }

  #actor(authorized: AuthorizedRequest): { readonly type: 'STAFF' | 'RIDER'; readonly id: string } {
    const { principalType, principalId } = authorized.session;
    if (principalType !== 'STAFF' && principalType !== 'RIDER') {
      throw ApiException.of(ErrorCode.PermissionDenied, 'Not permitted');
    }
    return { type: principalType, id: principalId.toLowerCase() };
  }

  async #begin<T>(
    handle: TransactionHandle,
    scope: Parameters<IdempotencyStore['begin']>[1],
    fingerprint: string,
  ): Promise<T | undefined> {
    const begun = await this.#options.idempotency.begin(handle, scope, fingerprint);
    if (begun.outcome === 'REPLAY') {
      return JSON.parse(Buffer.from(begun.response.body).toString('utf8')) as T;
    }
    if (begun.outcome === 'CONFLICT') {
      throw ApiException.of(
        ErrorCode.IdempotencyKeyConflict,
        'That Idempotency-Key was used with a different request',
      );
    }
    if (begun.outcome !== 'NEW') {
      throw new Error('An idempotency record of this command is stranded');
    }
    return undefined;
  }

  /** The rider's readiness as the caller reads it, with the hub the database named for it. */
  async #readinessOf(
    handle: TransactionHandle,
    riderId: string,
    hubId: string,
    serviceDate: string,
  ): Promise<RiderReadinessView> {
    const read = await transactionOf(handle).execute(sql`
      select c.status, c.motorcycle_registration as checked_registration, c.motorcycle_serviceable, c.recorded_at, c.recorded_by_actor_type,
             a.registration, melarc.rider_readiness_failures(${riderId}::uuid, ${serviceDate}::date) as failures
        from rider_day_readiness as c
        left join motorcycle_allocation as a on a.rider_id = c.rider_id and a.released_at is null
       where c.rider_id = ${riderId}::uuid and c.service_date = ${serviceDate}::date`);
    const row = read.rows[0] as unknown as
      Omit<ReadinessRow, 'rider_id' | 'responsible_hub_id' | 'created_at_text'> | undefined;
    if (row === undefined) throw new Error('A check-in that was written could not be read');
    return readinessViewOf(
      { ...row, rider_id: riderId, responsible_hub_id: hubId, created_at_text: '' },
      serviceDate,
    );
  }

  /** Whether the caller reads the report now, under the hubs of its own grant. */
  async #readsReport(handle: TransactionHandle, id: string): Promise<boolean> {
    const read = await transactionOf(handle).execute(
      sql`select 1 as found from motorcycle_report where id = ${id}::uuid`,
    );
    return read.rows.length > 0;
  }

  async #reportRow(handle: TransactionHandle, id: string): Promise<ReportRow> {
    const read = await transactionOf(handle).execute(
      sql`select ${REPORT_COLUMNS} from motorcycle_report where id = ${id}::uuid`,
    );
    const row = read.rows[0] as unknown as ReportRow | undefined;
    if (row === undefined) throw notFound();
    return row;
  }
}
