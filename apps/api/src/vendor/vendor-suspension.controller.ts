import { randomUUID } from 'node:crypto';

import { Body, Controller, Headers, HttpCode, Inject, Optional, Param, Post } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';

import { VENDOR_SUSPENSION_GROUNDS } from '../platform/auth/vendor/vendor-vocabulary.js';
import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { described } from '../platform/openapi/described-schema.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { IF_MATCH_SCHEMA, VENDOR_ORGANIZATION_SCHEMA } from './vendor-organization-schemas.js';
import { VENDOR_SUSPENSION_SERVICE } from './vendor-suspension-providers.js';
import type { SuspendVendorRequest, VendorSuspensionService } from './vendor-suspension.service.js';
import type { VendorOrganizationView } from './vendor-organization-view.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const SUSPENSION_BODY = described({
  type: 'object',
  required: ['grounds', 'reason'],
  additionalProperties: false,
  properties: {
    grounds: { type: 'string', enum: [...VENDOR_SUSPENSION_GROUNDS] },
    reason: { type: 'string' },
  },
});

const REASON_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string' } },
});

/**
 * Suspending a vendor and lifting the suspension (SLICE-008, Milestone D; contract 5.129.0). Each names the organisation in its path and takes its version (`If-Match`, from `getVendorOrganization`); **the hub of the
 * organisation is judged by the service**, so that an organisation of another hub is `PERMISSION_DENIED` (`AC-VSUSP-06`) and one that does not exist is `NOT_FOUND`.
 */
@Controller('vendor-organizations')
export class VendorSuspensionController {
  constructor(
    @Optional()
    @Inject(VENDOR_SUSPENSION_SERVICE)
    private readonly service: VendorSuspensionService | undefined,
  ) {}

  private serving(operation: string): VendorSuspensionService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Post(':id/suspension')
  @HttpCode(200)
  @ContractOperation('suspendVendor')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: SUSPENSION_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.suspension.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  suspend(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: SuspendVendorRequest,
  ): Promise<VendorOrganizationView> {
    return this.serving('suspendVendor').suspend(authorized, correlation(), id, ifMatch, body);
  }

  @Post(':id/termination')
  @HttpCode(200)
  @ContractOperation('terminateVendor')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: REASON_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.organization.terminate', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  terminate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { reason: string },
  ): Promise<VendorOrganizationView> {
    return this.serving('terminateVendor').terminate(authorized, correlation(), id, ifMatch, body);
  }

  @Post(':id/suspension/lift')
  @HttpCode(200)
  @ContractOperation('reactivateVendor')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: REASON_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.suspension.lift', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  reactivate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { reason: string },
  ): Promise<VendorOrganizationView> {
    return this.serving('reactivateVendor').reactivate(
      authorized,
      correlation(),
      id,
      ifMatch,
      body,
    );
  }
}
