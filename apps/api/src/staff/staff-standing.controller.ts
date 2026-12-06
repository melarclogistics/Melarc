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
import {
  IF_MATCH_SCHEMA,
  STAFF_IDENTITY_OFFBOARDING_BODY,
  STAFF_IDENTITY_REACTIVATION_BODY,
  STAFF_IDENTITY_SUSPENSION_BODY,
} from './staff-identity-administration-schemas.js';
import { ETAG_HEADERS, STAFF_IDENTITY_SCHEMA } from './staff-identity-schemas.js';
import type { StaffIdentityView } from './staff-identity-view.js';
import { STAFF_STANDING } from './staff-standing-providers.js';
import type {
  StaffReasonRequest,
  StaffStanding,
  StaffSuspensionRequest,
} from './staff-standing.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * The three acts of a staff member's standing (SLICE-009, Milestone C, S9.22 and S9.23): `POST /staff-identities/{id}/suspend`, `/reactivate` and `/offboard`, beside `/approve`. Each is an Ops Portal operation of a browser session with its synchronizer token,
 * counts as the person acting, names the identity in the path (the scope, `HUB_SCOPE_VIOLATION` or `NOT_FOUND`, and the tier the person's bundle needs, `INSUFFICIENT_AUTHORITY`, are decided before the body is validated), takes the `If-Match` of the identity's read and
 * answers the settled record with its new ETag. Where the application is composed without what the service needs, each fails closed (`503`).
 *
 * - **`suspendStaffIdentity`** (`staff.suspension.create`: Senior Ops at their hub for Ops Staff, Platform Admin at every hub and for a privileged target);
 * - **`reactivateStaffIdentity`** (`staff.suspension.lift`: the suspension's own authority, D-09-07);
 * - **`offboardStaffIdentity`** (`staff.identity.offboard`: not maker-checker; a bootstrap administrator only against two proven successors).
 */
@Controller('staff-identities')
export class StaffStandingController {
  constructor(
    @Optional()
    @Inject(STAFF_STANDING)
    private readonly service: StaffStanding | undefined,
  ) {}

  @Post(':id/suspend')
  @HttpCode(200)
  @ContractOperation('suspendStaffIdentity')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: STAFF_IDENTITY_SUSPENSION_BODY })
  @ApiResponse({ status: 200, schema: STAFF_IDENTITY_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.InsufficientAuthority,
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
    record: { entity: 'staff_identity', param: 'id' },
    tier: { rule: 'staff_identity_bundle' },
  })
  async suspend(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: StaffSuspensionRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StaffIdentityView> {
    if (this.service === undefined) throw new OperationUnavailableError('suspendStaffIdentity');
    const answered = await this.service.suspend(authorized, correlation(), id, ifMatch, body);
    response.setHeader('ETag', answered.etag);
    return answered.identity;
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @ContractOperation('reactivateStaffIdentity')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: STAFF_IDENTITY_REACTIVATION_BODY })
  @ApiResponse({ status: 200, schema: STAFF_IDENTITY_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.InsufficientAuthority,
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
    record: { entity: 'staff_identity', param: 'id' },
    tier: { rule: 'staff_identity_bundle' },
  })
  async reactivate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: StaffReasonRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StaffIdentityView> {
    if (this.service === undefined) throw new OperationUnavailableError('reactivateStaffIdentity');
    const answered = await this.service.reactivate(authorized, correlation(), id, ifMatch, body);
    response.setHeader('ETag', answered.etag);
    return answered.identity;
  }

  @Post(':id/offboard')
  @HttpCode(200)
  @ContractOperation('offboardStaffIdentity')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: STAFF_IDENTITY_OFFBOARDING_BODY })
  @ApiResponse({ status: 200, schema: STAFF_IDENTITY_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.InsufficientAuthority,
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
    record: { entity: 'staff_identity', param: 'id' },
    tier: { rule: 'staff_identity_bundle' },
  })
  async offboard(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: StaffReasonRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StaffIdentityView> {
    if (this.service === undefined) throw new OperationUnavailableError('offboardStaffIdentity');
    const answered = await this.service.offboard(authorized, correlation(), id, ifMatch, body);
    response.setHeader('ETag', answered.etag);
    return answered.identity;
  }
}
