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
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { BUNDLE_CHANGES } from './bundle-change-providers.js';
import {
  BUNDLE_CHANGE_APPROVAL_BODY,
  BUNDLE_CHANGE_LIST_SCHEMA,
  BUNDLE_CHANGE_PROPOSAL_BODY,
  BUNDLE_CHANGE_SCHEMA,
} from './bundle-change-schemas.js';
import type {
  BundleChangeApprovalRequest,
  BundleChangeProposalRequest,
  BundleChanges,
  BundleChangeView,
} from './bundle-change.service.js';
import { IF_MATCH_SCHEMA } from './staff-identity-administration-schemas.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * The three operations of a staff member's bundle change (SLICE-009, Milestone D, S9.28): `POST /staff-identities/{id}/bundle` (propose), `POST /staff-identities/{id}/bundle/approve` (decide) and `GET /staff-identities/{id}/bundle-changes` (the permission-review history). The two acts are Ops Portal operations of a
 * browser session with its synchronizer token, count as the person acting, name the identity in the path (the person's scope, `HUB_SCOPE_VIOLATION` or `NOT_FOUND`, and for a decision the tier the two bundles need, `INSUFFICIENT_AUTHORITY`, are decided before the body is validated) and take the `If-Match` of the
 * identity's read. The read is a safe read under `staff.read`. Where the application is composed without what the service needs, each fails closed (`503`).
 *
 * - **`proposeBundleChange`** (`permission.bundle.assign`: Senior Ops at their hub and Platform Admin at every hub; changes nothing);
 * - **`approveBundleChange`** (`permission.bundle.approve`: the same holders, **a Platform Admin where either bundle is privileged**; decides the exact proposal the checker reviewed, on the version they read, and carries no bundle);
 * - **`listStaffBundleChanges`** (`staff.read`: the person's changes, both bundles and both officers by name, never a free text).
 */
@Controller('staff-identities')
export class BundleChangeController {
  constructor(
    @Optional()
    @Inject(BUNDLE_CHANGES)
    private readonly service: BundleChanges | undefined,
  ) {}

  @Post(':id/bundle')
  @HttpCode(200)
  @ContractOperation('proposeBundleChange')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: BUNDLE_CHANGE_PROPOSAL_BODY })
  @ApiResponse({ status: 200, schema: BUNDLE_CHANGE_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotActive,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('permission.bundle.assign', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'staff_identity', param: 'id' },
  })
  propose(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: BundleChangeProposalRequest,
    @Headers('if-match') ifMatch: string | undefined,
  ): Promise<BundleChangeView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('proposeBundleChange'));
    }
    return this.service.propose(authorized, correlation(), id, ifMatch, body);
  }

  @Post(':id/bundle/approve')
  @HttpCode(200)
  @ContractOperation('approveBundleChange')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: BUNDLE_CHANGE_APPROVAL_BODY })
  @ApiResponse({ status: 200, schema: BUNDLE_CHANGE_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SelfApprovalForbidden,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('permission.bundle.approve', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'staff_identity', param: 'id' },
    tier: { rule: 'bundle_change_either_side' },
  })
  decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: BundleChangeApprovalRequest,
    @Headers('if-match') ifMatch: string | undefined,
  ): Promise<BundleChangeView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('approveBundleChange'));
    }
    return this.service.decide(authorized, correlation(), id, ifMatch, body);
  }

  @Get(':id/bundle-changes')
  @ContractOperation('listStaffBundleChanges')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: BUNDLE_CHANGE_LIST_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
  )
  @RequiresPermission('staff.read', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'staff_identity', param: 'id' },
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<{ readonly items: readonly BundleChangeView[] }> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('listStaffBundleChanges'));
    }
    return this.service.list(authorized, correlation(), id);
  }
}
