import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import {
  ETAG_HEADERS,
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
} from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import {
  DescribeSecurity,
  DescribeServers,
  RIDER_SERVERS,
} from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import type {
  DeliveryRunPlanning,
  CreateDeliveryRunBody,
} from './delivery-run-planning.service.js';
import type {
  DeliveryRunListFilter,
  DeliveryRunPage,
  DeliveryRunReads,
  ReadyPoolFilter,
  ReadyPoolPage,
} from './delivery-run-reads.service.js';
import type {
  ApproveLoadBody,
  DeliveryRunApprovals,
  WithdrawApprovalBody,
} from './delivery-run-approval.service.js';
import type {
  AddStopsBody,
  CancelRunBody,
  DeliveryRunEdits,
  RemoveStopsBody,
  ReopenedRun,
  TransferStopsBody,
} from './delivery-run-edits.service.js';
import {
  DELIVERY_RIDER_ASSIGNMENT_BODY,
  DELIVERY_RUN_APPROVE_BODY,
  DELIVERY_RUN_CANCEL_BODY,
  DELIVERY_RUN_CREATE_BODY,
  DELIVERY_RUN_PAGE_SCHEMA,
  DELIVERY_RUN_REOPEN_BODY,
  DELIVERY_RUN_REOPENED_SCHEMA,
  DELIVERY_RUN_SCHEMA,
  DELIVERY_STOP_ORDER_BODY,
  DELIVERY_STOP_REMOVAL_BODY,
  DELIVERY_STOPS_ADD_BODY,
  DELIVERY_STOPS_TRANSFER_BODY,
  DELIVERY_RUN_WITHDRAW_BODY,
  READY_POOL_PAGE_SCHEMA,
} from './delivery-run-schemas.js';
import {
  DELIVERY_RUN_APPROVALS,
  DELIVERY_RUN_EDITS,
  DELIVERY_RUN_PLANNING,
  DELIVERY_RUN_READS,
} from './delivery-runs-providers.js';
import type { DeliveryRunView } from './delivery-run-view.js';
import { DELIVERY_RUN_STATES } from './delivery-run.schema.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/** The query parameters as sent: each one string or absent. The contract has validated them; the service judges what they mean. */
function takeOne(query: Record<string, unknown>, name: string): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
      violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
    });
  }
  return value;
}

const pageSizeOf = (size: string | undefined): number | undefined =>
  size === undefined ? undefined : /^\d+$/.test(size) ? Number(size) : Number.NaN;

const defined = <T extends object>(entries: T): T =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined)) as T;

const PAGE_SIZE_SCHEMA = {
  type: 'integer',
  minimum: 1,
  maximum: MAX_PAGE_SIZE,
  default: 25,
} as const;
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;

/**
 * The draft run (SLICE-002, task C1; openapi.yaml). The pool and the three changes serve the Ops Portal alone; the two reads of a run serve the
 * portal and a rider (which reads only a run dispatched to it; the draft's planning read is task C4's). A change of a run takes the `If-Match` of the
 * run's read; the creation and the sequence take an `Idempotency-Key`. The run the path names is found or refused (`HUB_SCOPE_VIOLATION` for a run
 * of another hub, `NOT_FOUND` for an id that matches nothing) before the request is validated.
 */
@Controller()
export class DeliveryRunsController {
  constructor(
    @Optional()
    @Inject(DELIVERY_RUN_READS)
    private readonly reads: DeliveryRunReads | undefined,
    @Optional()
    @Inject(DELIVERY_RUN_PLANNING)
    private readonly planning: DeliveryRunPlanning | undefined,
    @Optional()
    @Inject(DELIVERY_RUN_EDITS)
    private readonly edits: DeliveryRunEdits | undefined,
    @Optional()
    @Inject(DELIVERY_RUN_APPROVALS)
    private readonly approvals: DeliveryRunApprovals | undefined,
  ) {}

  @Get('ready-pool')
  @ContractOperation('listReadyPool')
  @ApiQuery({ name: 'hub_id', required: false, schema: UUID_SCHEMA })
  @ApiQuery({ name: 'service_date', required: true, schema: { type: 'string', format: 'date' } })
  @ApiQuery({ name: 'zone', required: false, schema: UUID_SCHEMA })
  @ApiQuery({ name: 'locality', required: false, schema: { type: 'string', maxLength: 120 } })
  @ApiQuery({ name: 'page_size', required: false, schema: PAGE_SIZE_SCHEMA })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: READY_POOL_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('dispatch.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  pool(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<ReadyPoolPage> {
    if (this.reads === undefined)
      return Promise.reject(new OperationUnavailableError('listReadyPool'));
    const filter: ReadyPoolFilter = defined({
      serviceDate: takeOne(query, 'service_date'),
      hubId: takeOne(query, 'hub_id'),
      zoneId: takeOne(query, 'zone'),
      locality: takeOne(query, 'locality'),
      pageSize: pageSizeOf(takeOne(query, 'page_size')),
      pageToken: takeOne(query, 'page_token'),
    });
    return this.reads.pool(authorized, correlation(), filter);
  }

  @Get('delivery-runs')
  @ContractOperation('listDeliveryRuns')
  @ApiQuery({ name: 'hub_id', required: false, schema: UUID_SCHEMA })
  @ApiQuery({
    name: 'state',
    required: false,
    schema: { type: 'string', enum: [...DELIVERY_RUN_STATES] },
  })
  @ApiQuery({ name: 'service_date', required: false, schema: { type: 'string', format: 'date' } })
  @ApiQuery({ name: 'unassigned', required: false, schema: { type: 'boolean' } })
  @ApiQuery({ name: 'page_size', required: false, schema: PAGE_SIZE_SCHEMA })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('dispatch.read', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<DeliveryRunPage> {
    if (this.reads === undefined)
      return Promise.reject(new OperationUnavailableError('listDeliveryRuns'));
    const filter: DeliveryRunListFilter = defined({
      hubId: takeOne(query, 'hub_id'),
      state: takeOne(query, 'state'),
      serviceDate: takeOne(query, 'service_date'),
      unassigned: takeOne(query, 'unassigned'),
      pageSize: pageSizeOf(takeOne(query, 'page_size')),
      pageToken: takeOne(query, 'page_token'),
    });
    return this.reads.list(authorized, correlation(), filter);
  }

  @Get('delivery-runs/:id')
  @ContractOperation('getDeliveryRun')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiQuery({ name: 'discrepancies_page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.read', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
    // A rider's own draft is told by the service: the guard's existence rule would answer its draft as missing.
    record: { entity: 'delivery_run', param: 'id', surfaces: ['OPS_PORTAL'] },
  })
  async get(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.reads === undefined) throw new OperationUnavailableError('getDeliveryRun');
    const { run, etag } = await this.reads.get(
      authorized,
      correlation(),
      id,
      takeOne(query, 'discrepancies_page_token'),
    );
    response.setHeader('ETag', etag);
    return run;
  }

  @Post('delivery-runs')
  @ContractOperation('createDeliveryRun')
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_CREATE_BODY })
  @ApiResponse({ status: 201, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  async create(
    @Authorized() authorized: AuthorizedRequest,
    @Body() body: CreateDeliveryRunBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.planning === undefined) throw new OperationUnavailableError('createDeliveryRun');
    return this.#tagged(
      response,
      this.planning.create(authorized, correlation(), {
        body,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'createDeliveryRun'),
      }),
    );
  }

  @Put('delivery-runs/:id/stops')
  @ContractOperation('setDeliveryStopOrder')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_STOP_ORDER_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.sequence', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async setStopOrder(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { ordered_stop_ids: string[] },
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.planning === undefined) throw new OperationUnavailableError('setDeliveryStopOrder');
    return this.#tagged(
      response,
      this.planning.setStopOrder(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'setDeliveryStopOrder'),
      }),
    );
  }

  @Post('delivery-runs/:id/assign-rider')
  @HttpCode(200)
  @ContractOperation('assignDeliveryRider')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RIDER_ASSIGNMENT_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.RiderUnavailable,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.assign', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async assignRider(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { rider_id: string },
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.planning === undefined) throw new OperationUnavailableError('assignDeliveryRider');
    return this.#tagged(
      response,
      this.planning.assignRider(authorized, correlation(), id, { body, ifMatch }),
    );
  }

  @Post('delivery-runs/:id/release')
  @HttpCode(200)
  @ContractOperation('releaseDeliveryRunForConfirmation')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.RiderUnavailable,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.assign', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async release(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.planning === undefined) {
      throw new OperationUnavailableError('releaseDeliveryRunForConfirmation');
    }
    return this.#tagged(
      response,
      this.planning.release(authorized, correlation(), id, {
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'releaseDeliveryRunForConfirmation'),
      }),
    );
  }

  @Put('delivery-runs/:id/my-stops')
  @ContractOperation('reorderMyDeliveryStops')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_STOP_ORDER_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.execute', {
    surfaces: ['RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async reorderMine(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { ordered_stop_ids: string[] },
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.planning === undefined) throw new OperationUnavailableError('reorderMyDeliveryStops');
    return this.#tagged(
      response,
      this.planning.reorderMine(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'reorderMyDeliveryStops'),
      }),
    );
  }

  @Post('delivery-runs/:id/add-stops')
  @HttpCode(200)
  @ContractOperation('addDeliveryStops')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_STOPS_ADD_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async addStops(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: AddStopsBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.edits === undefined) throw new OperationUnavailableError('addDeliveryStops');
    return this.#tagged(
      response,
      this.edits.addStops(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'addDeliveryStops'),
      }),
    );
  }

  @Post('delivery-runs/:id/remove-stop')
  @HttpCode(200)
  @ContractOperation('removeDeliveryStop')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_STOP_REMOVAL_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotActive,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async removeStops(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: RemoveStopsBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.edits === undefined) throw new OperationUnavailableError('removeDeliveryStop');
    return this.#tagged(
      response,
      this.edits.removeStops(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'removeDeliveryStop'),
      }),
    );
  }

  @Post('delivery-runs/:id/transfer-stops')
  @HttpCode(200)
  @ContractOperation('transferDeliveryStops')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_STOPS_TRANSFER_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.PermissionDenied,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async transferStops(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: TransferStopsBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.edits === undefined) throw new OperationUnavailableError('transferDeliveryStops');
    return this.#tagged(
      response,
      this.edits.transferStops(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'transferDeliveryStops'),
      }),
    );
  }

  @Post('delivery-runs/:id/cancel')
  @HttpCode(200)
  @ContractOperation('cancelDeliveryRun')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_CANCEL_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotActive,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async cancel(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: CancelRunBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.edits === undefined) throw new OperationUnavailableError('cancelDeliveryRun');
    return this.#tagged(
      response,
      this.edits.cancel(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'cancelDeliveryRun'),
      }),
    );
  }

  @Post('delivery-runs/:id/reopen')
  @HttpCode(200)
  @ContractOperation('reopenDeliveryRun')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_REOPEN_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_REOPENED_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async reopen(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { note: string },
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReopenedRun['run']> {
    if (this.edits === undefined) throw new OperationUnavailableError('reopenDeliveryRun');
    return this.#tagged(
      response,
      this.edits.reopen(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'reopenDeliveryRun'),
      }),
    );
  }

  @Post('delivery-runs/:id/approve-load')
  @HttpCode(200)
  @ContractOperation('approveDeliveryRunLoad')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_APPROVE_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.DispatchNotCleared,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.ManifestEmpty,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.OutboundChargeUnpaid,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.RiderUnavailable,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.SettingMissing,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.dispatch', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async approveLoad(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ApproveLoadBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.approvals === undefined) throw new OperationUnavailableError('approveDeliveryRunLoad');
    return this.#tagged(
      response,
      this.approvals.approve(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'approveDeliveryRunLoad'),
      }),
    );
  }

  @Post('delivery-runs/:id/withdraw-approval')
  @HttpCode(200)
  @ContractOperation('withdrawDeliveryRunApproval')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_WITHDRAW_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.dispatch', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async withdrawApproval(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: WithdrawApprovalBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.approvals === undefined) {
      throw new OperationUnavailableError('withdrawDeliveryRunApproval');
    }
    return this.#tagged(
      response,
      this.approvals.withdraw(authorized, correlation(), id, {
        body,
        ifMatch,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'withdrawDeliveryRunApproval'),
      }),
    );
  }

  async #tagged<R extends DeliveryRunView>(
    response: Response,
    planned: Promise<{ readonly run: R; readonly etag: string }>,
  ): Promise<R> {
    const { run, etag } = await planned;
    response.setHeader('ETag', etag);
    return run;
  }
}
