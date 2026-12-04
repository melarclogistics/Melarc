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
import { described } from '../platform/openapi/described-schema.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { ETAG_HEADERS } from '../staff/staff-identity-schemas.js';
import { IF_MATCH_SCHEMA } from './vendor-organization-schemas.js';
import { VENDOR_ALLOWANCE_SERVICE } from './vendor-allowance-providers.js';
import type {
  AllowanceDirection,
  VendorAllowanceService,
  VendorAllowanceView,
} from './vendor-allowance.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const ALLOWANCE_SCHEMA = described({
  type: 'object',
  required: ['id', 'vendor_organization_id', 'state', 'version'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    vendor_organization_id: { type: 'string', format: 'uuid' },
    state: { type: 'string', enum: ['DISABLED_PREPAYMENT_ONLY', 'ENABLED'] },
    decided_by: { type: ['string', 'null'], format: 'uuid' },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
    reason: { type: ['string', 'null'] },
    version: { type: 'string' },
  },
});

const DECISION_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string' } },
});

/**
 * The account allowance of a vendor (SLICE-008, Milestone C; contract 5.128.0): the read of where it stands and the two acts that move it, **Platform Admin at every hub**. It records a decision and
 * changes no order: every vendor portion is still paid before dispatch (D-08-10 option (b), D-12 retained). The record names itself by its path, so whether the caller can see it is told by the service
 * (`NOT_FOUND` for an organisation with no allowance; `PERMISSION_DENIED` for a reader of one hub).
 */
@Controller('vendor-organizations')
export class VendorAllowanceController {
  constructor(
    @Optional()
    @Inject(VENDOR_ALLOWANCE_SERVICE)
    private readonly service: VendorAllowanceService | undefined,
  ) {}

  private serving(operation: string): VendorAllowanceService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Get(':id/allowance')
  @ContractOperation('getVendorAllowance')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: ALLOWANCE_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.NotFound, ErrorCode.PermissionDenied, ErrorCode.SessionInvalid)
  @RequiresPermission('vendor.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  async read(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorAllowanceView> {
    const allowance = await this.serving('getVendorAllowance').get(authorized, correlation(), id);
    response.setHeader('ETag', allowance.version);
    return allowance;
  }

  @Post(':id/allowance/enable')
  @HttpCode(200)
  @ContractOperation('enableVendorAllowance')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DECISION_BODY })
  @ApiResponse({ status: 200, schema: ALLOWANCE_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.allowance.enable', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async enable(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { reason: string },
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorAllowanceView> {
    return this.decided('enableVendorAllowance', 'enable', authorized, id, ifMatch, body, response);
  }

  @Post(':id/allowance/disable')
  @HttpCode(200)
  @ContractOperation('disableVendorAllowance')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DECISION_BODY })
  @ApiResponse({ status: 200, schema: ALLOWANCE_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.allowance.disable', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async disable(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { reason: string },
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorAllowanceView> {
    return this.decided(
      'disableVendorAllowance',
      'disable',
      authorized,
      id,
      ifMatch,
      body,
      response,
    );
  }

  private async decided(
    operation: string,
    direction: AllowanceDirection,
    authorized: AuthorizedRequest,
    id: string,
    ifMatch: string | undefined,
    body: { reason: string },
    response: Response,
  ): Promise<VendorAllowanceView> {
    const allowance = await this.serving(operation).decide(
      authorized,
      correlation(),
      id,
      direction,
      ifMatch,
      body,
    );
    response.setHeader('ETag', allowance.version);
    return allowance;
  }
}
