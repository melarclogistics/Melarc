import { randomUUID } from 'node:crypto';

import { Controller, Headers, HttpCode, Inject, Optional, Param, Post, Res } from '@nestjs/common';
import { ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ETAG_HEADERS, IF_MATCH_SCHEMA } from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeServers, RIDER_SERVERS } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { DELIVERY_RUN_SCHEMA } from './delivery-run-schemas.js';
import { DELIVERY_RUN_STARTS } from './delivery-runs-providers.js';
import type { DeliveryRunStarts } from './delivery-run-start.service.js';
import type { DeliveryRunView } from './delivery-run-view.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * `POST /delivery-runs/{id}/start` (SLICE-002, task D3; openapi.yaml `startDeliveryRun`): the assigned rider starts the run it received. It serves the Rider app alone (a bearer
 * credential, reachable at the dedicated non-browser host as well as same-origin) under `dispatch.run.execute`, takes the `If-Match` of the run's read, **no body and no
 * `Idempotency-Key`**, and answers `200` with the run, its stops with their landmarks and the new `ETag`. An officer, a vendor and a caller with no session never reach the
 * service: the guard refuses them (`PERMISSION_DENIED` for an officer, as the pickup's own start does, decision D-02-14).
 */
@Controller()
export class DeliveryRunStartController {
  constructor(
    @Optional()
    @Inject(DELIVERY_RUN_STARTS)
    private readonly starts: DeliveryRunStarts | undefined,
  ) {}

  @Post('delivery-runs/:id/start')
  @HttpCode(200)
  @ContractOperation('startDeliveryRun')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotAssignedRider,
    ErrorCode.PermissionDenied,
    ErrorCode.RiderUnavailable,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.execute', {
    surfaces: ['RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async start(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.starts === undefined) throw new OperationUnavailableError('startDeliveryRun');
    const started = await this.starts.start(authorized, correlation(), id, { ifMatch });
    response.setHeader('ETag', started.etag);
    return started.run;
  }
}
