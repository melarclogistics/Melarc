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
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import type { RiderDetailView } from './rider-detail.js';
import { RIDER_ONBOARDING } from './rider-onboarding-providers.js';
import type {
  CreateRiderRequest,
  RiderApprovalRequest,
  RiderOnboarding,
} from './rider-onboarding.service.js';
import {
  RIDER_DETAIL_SCHEMA,
  RIDER_IDENTITY_APPROVAL_BODY,
  RIDER_IDENTITY_CREATE_BODY,
} from './rider-schemas.js';
import {
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
} from './staff-identity-administration-schemas.js';
import { ETAG_HEADERS } from './staff-identity-schemas.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * `POST /ops/riders` and `POST /ops/riders/{riderId}/approve` (SLICE-009, S9.6 and S9.7): the maker's act and the checker's, on the rider, under the **same two keys** a staff profile uses (`staff.identity.create`,
 * `staff.identity.approve`; permissions.md section 6 writes the extension). Both are Ops Portal operations of a browser session with its synchronizer token, and both count as the person acting.
 *
 * - **`createRiderIdentity`** (`staff.identity.create`) takes an `Idempotency-Key` and answers the new rider's record with its ETag. The rider is always `PENDING_APPROVAL`; the schema has no member for a status, a PIN, a device
 *   or an approver.
 * - **`approveRiderIdentity`** (`staff.identity.approve`) names the rider in the path (the scope, `HUB_SCOPE_VIOLATION` or `NOT_FOUND`, is decided before the body is validated) and takes the `If-Match` of the rider's read. It
 *   answers the settled record with its new ETag.
 *
 * Where the application is composed without what the service needs, both fail closed (`503`).
 */
@Controller('ops/riders')
export class RiderOnboardingController {
  constructor(
    @Optional()
    @Inject(RIDER_ONBOARDING)
    private readonly service: RiderOnboarding | undefined,
  ) {}

  @Post()
  @HttpCode(200)
  @ContractOperation('createRiderIdentity')
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: RIDER_IDENTITY_CREATE_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.identity.create', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  async create(
    @Authorized() authorized: AuthorizedRequest,
    @Body() body: CreateRiderRequest,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('createRiderIdentity');
    const made = await this.service.create(authorized, correlation(), {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'createRiderIdentity'),
    });
    response.setHeader('ETag', made.etag);
    return made.detail;
  }

  @Post(':riderId/approve')
  @HttpCode(200)
  @ContractOperation('approveRiderIdentity')
  @ApiParam({ name: 'riderId', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: RIDER_IDENTITY_APPROVAL_BODY })
  @ApiResponse({ status: 200, schema: RIDER_DETAIL_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotActive,
    ErrorCode.ReasonRequired,
    ErrorCode.SelfApprovalForbidden,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('staff.identity.approve', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'riderId' },
  })
  async approve(
    @Authorized() authorized: AuthorizedRequest,
    @Param('riderId') riderId: string,
    @Body() body: RiderApprovalRequest,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RiderDetailView> {
    if (this.service === undefined) throw new OperationUnavailableError('approveRiderIdentity');
    const decided = await this.service.decide(authorized, correlation(), riderId, ifMatch, body);
    response.setHeader('ETag', decided.etag);
    return decided.detail;
  }
}
