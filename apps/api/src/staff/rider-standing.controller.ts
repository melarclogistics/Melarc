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
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import type { RiderDetailView } from './rider-detail.js';
import {
  RIDER_AVAILABILITY_BODY,
  RIDER_DETAIL_SCHEMA,
  RIDER_OFFBOARDING_BODY,
  RIDER_REACTIVATION_BODY,
  RIDER_SUSPENSION_BODY,
} from './rider-schemas.js';
import { RIDER_STANDING } from './rider-standing-providers.js';
import type {
  RiderAvailabilityRequest,
  RiderReasonRequest,
  RiderStanding,
  RiderSuspensionRequest,
} from './rider-standing.service.js';
import { IF_MATCH_SCHEMA } from './staff-identity-administration-schemas.js';
import { ETAG_HEADERS } from './staff-identity-schemas.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * The four acts of a rider's standing (SLICE-009, Milestone B, S9.15 to S9.17): `POST /ops/riders/{riderId}/availability`, `/suspend`, `/reactivate` and `/offboard`. Each is an Ops Portal operation of a browser session with its synchronizer token, counts as
 * the person acting, names the rider in the path (the scope, `HUB_SCOPE_VIOLATION` or `NOT_FOUND`, is decided before the body is validated), takes the `If-Match` of the rider's read and answers the settled record with its new ETag. Where the application is
 * composed without what the service needs, each fails closed (`503`).
 *
 * - **`setRiderAvailability`** (`staff.rider_availability.set`: Ops Staff and Senior Ops at their hub, Platform Admin at every hub);
 * - **`suspendRider`** (`staff.suspension.create`) and **`reactivateRider`** (`staff.suspension.lift`: the suspension's own authority, D-09-07);
 * - **`offboardRider`** (`staff.identity.offboard`): not maker-checker.
 */
@Controller('ops/riders')
export class RiderStandingController {
  constructor(
    @Optional()
    @Inject(RIDER_STANDING)
    private readonly service: RiderStanding | undefined,
  ) {}

  @Post(':riderId/availability')
  @HttpCode(200)
  @ContractOperation('setRiderAvailability')
  @ApiParam({ name: 'riderId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: RIDER_AVAILABILITY_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.rider_availability.set', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'riderId' },
  })
  async setAvailability(
    @Authorized() authorized: AuthorizedRequest,
    @Param('riderId') riderId: string,
    @Body() body: RiderAvailabilityRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('setRiderAvailability');
    const answered = await this.service.setAvailability(
      authorized,
      correlation(),
      riderId,
      ifMatch,
      body,
    );
    response.setHeader('ETag', answered.etag);
    return answered.detail;
  }

  @Post(':riderId/suspend')
  @HttpCode(200)
  @ContractOperation('suspendRider')
  @ApiParam({ name: 'riderId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: RIDER_SUSPENSION_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.suspension.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'riderId' },
  })
  async suspend(
    @Authorized() authorized: AuthorizedRequest,
    @Param('riderId') riderId: string,
    @Body() body: RiderSuspensionRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('suspendRider');
    const answered = await this.service.suspend(authorized, correlation(), riderId, ifMatch, body);
    response.setHeader('ETag', answered.etag);
    return answered.detail;
  }

  @Post(':riderId/reactivate')
  @HttpCode(200)
  @ContractOperation('reactivateRider')
  @ApiParam({ name: 'riderId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: RIDER_REACTIVATION_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.suspension.lift', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'riderId' },
  })
  async reactivate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('riderId') riderId: string,
    @Body() body: RiderReasonRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('reactivateRider');
    const answered = await this.service.reactivate(
      authorized,
      correlation(),
      riderId,
      ifMatch,
      body,
    );
    response.setHeader('ETag', answered.etag);
    return answered.detail;
  }

  @Post(':riderId/offboard')
  @HttpCode(200)
  @ContractOperation('offboardRider')
  @ApiParam({ name: 'riderId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: RIDER_OFFBOARDING_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.identity.offboard', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'riderId' },
  })
  async offboard(
    @Authorized() authorized: AuthorizedRequest,
    @Param('riderId') riderId: string,
    @Body() body: RiderReasonRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('offboardRider');
    const answered = await this.service.offboard(authorized, correlation(), riderId, ifMatch, body);
    response.setHeader('ETag', answered.etag);
    return answered.detail;
  }
}
