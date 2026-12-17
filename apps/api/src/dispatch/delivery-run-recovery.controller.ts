import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import {
  ETAG_HEADERS,
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
} from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeServers, RIDER_SERVERS } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  DELIVERY_RUN_DISCREPANCY_BODY,
  DELIVERY_RUN_DISCREPANCY_RESOLUTION_BODY,
  DELIVERY_RUN_RECALL_BODY,
  DELIVERY_RUN_SCHEMA,
} from './delivery-run-schemas.js';
import { DELIVERY_RUN_RECOVERY } from './delivery-runs-providers.js';
import type {
  DeliveryRunRecovery,
  RecallLoadBody,
  ReportDiscrepancyBody,
  ResolveDiscrepancyBody,
} from './delivery-run-recovery.service.js';
import type { DeliveryRunView } from './delivery-run-view.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;

/**
 * The recovery of a load (SLICE-002, task D2 part 2; openapi.yaml `reportLoadDiscrepancy`, `resolveLoadDiscrepancy`, `recallDeliveryRunLoad`): the rider reports a parcel
 * missing, unexpected or damaged (`dispatch.run.execute`, the Rider app at both hosts, an `Idempotency-Key`); Ops resolves the report (`dispatch.run.dispatch`, an
 * `Idempotency-Key`); Ops recalls a received load before its start, repeating the request as the hub verifies each parcel back (`dispatch.run.dispatch`, `If-Match`). The
 * key `dispatch.run.dispatch` is granted to no bundle: live dispatch stays disabled, and holding a parcel as not recovered also asks a Senior Ops's tier.
 */
@Controller()
export class DeliveryRunRecoveryController {
  constructor(
    @Optional()
    @Inject(DELIVERY_RUN_RECOVERY)
    private readonly recovery: DeliveryRunRecovery | undefined,
  ) {}

  @Post('delivery-runs/:id/load-discrepancies')
  @HttpCode(201)
  @ContractOperation('reportLoadDiscrepancy')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_DISCREPANCY_BODY })
  @ApiResponse({ status: 201, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotAssignedRider,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.execute', {
    surfaces: ['RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async report(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ReportDiscrepancyBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.recovery === undefined) throw new OperationUnavailableError('reportLoadDiscrepancy');
    const done = await this.recovery.report(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'reportLoadDiscrepancy'),
    });
    response.setHeader('ETag', done.etag);
    return done.run;
  }

  @Post('delivery-runs/:id/load-discrepancies/:discrepancy_id/resolve')
  @HttpCode(200)
  @ContractOperation('resolveLoadDiscrepancy')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiParam({ name: 'discrepancy_id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_DISCREPANCY_RESOLUTION_BODY })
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
  @RequiresPermission('dispatch.run.dispatch', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async resolve(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Param('discrepancy_id') discrepancyId: string,
    @Body() body: ResolveDiscrepancyBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.recovery === undefined) throw new OperationUnavailableError('resolveLoadDiscrepancy');
    const done = await this.recovery.resolve(authorized, correlation(), id, discrepancyId, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'resolveLoadDiscrepancy'),
    });
    response.setHeader('ETag', done.etag);
    return done.run;
  }

  @Post('delivery-runs/:id/recall-load')
  @HttpCode(200)
  @ContractOperation('recallDeliveryRunLoad')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_RECALL_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.dispatch', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async recall(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: RecallLoadBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.recovery === undefined) throw new OperationUnavailableError('recallDeliveryRunLoad');
    const done = await this.recovery.recall(authorized, correlation(), id, {
      body,
      ifMatch,
      fingerprint: fingerprintOfRequest(request, 'recallDeliveryRunLoad'),
    });
    response.setHeader('ETag', done.etag);
    return done.run;
  }
}
