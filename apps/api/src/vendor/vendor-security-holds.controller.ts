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
  Query,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { described } from '../platform/openapi/described-schema.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { IDEMPOTENCY_KEY_SCHEMA } from './vendor-organization-schemas.js';
import { VENDOR_SECURITY_HOLDS_SERVICE } from './vendor-security-holds-providers.js';
import type {
  SecurityHoldView,
  VendorSecurityHoldsService,
} from './vendor-security-holds.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const HOLD_SCHEMA = described({
  type: 'object',
  required: ['id', 'vendor_organization_id', 'state', 'opened_by', 'opened_at', 'open_reason'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    vendor_organization_id: { type: 'string', format: 'uuid', readOnly: true },
    state: { type: 'string', enum: ['OPEN', 'CLEARED'], readOnly: true },
    opened_by: { type: 'string', format: 'uuid', readOnly: true },
    opened_at: { type: 'string', format: 'date-time', readOnly: true },
    open_reason: { type: 'string', readOnly: true },
    cleared_by: { type: ['string', 'null'], format: 'uuid', readOnly: true },
    cleared_at: { type: ['string', 'null'], format: 'date-time', readOnly: true },
    clear_reason: { type: ['string', 'null'], readOnly: true },
  },
});

const HOLD_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: HOLD_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

const REASON_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: { type: 'string', minLength: 1 } },
});

const take = (query: Record<string, unknown>, name: string): string | undefined => {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
      violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
    });
  }
  return value;
};

/**
 * The vendor-level security and risk holds (SLICE-008, Milestone D, S8.26; `MSC-DEC-414`): **a Platform Admin opens and clears them** (`vendor.security_hold.manage`, all hubs) and an all-hub reader of vendors lists
 * them. The vendor never reads one, and no hub's officer does: they are told the effect through the derived eligibility, which never says a hold exists.
 */
@Controller()
export class VendorSecurityHoldsController {
  constructor(
    @Optional()
    @Inject(VENDOR_SECURITY_HOLDS_SERVICE)
    private readonly service: VendorSecurityHoldsService | undefined,
  ) {}

  private serving(operation: string): VendorSecurityHoldsService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Get('vendor-organizations/:id/security-holds')
  @ContractOperation('listSecurityRiskHolds')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: HOLD_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.NotFound, ErrorCode.PermissionDenied, ErrorCode.SessionInvalid)
  @RequiresPermission('vendor.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{
    readonly items: readonly SecurityHoldView[];
    readonly next_page_token: string | null;
  }> {
    const size = take(query, 'page_size');
    const token = take(query, 'page_token');
    return this.serving('listSecurityRiskHolds').list(authorized, correlation(), id, {
      ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
      ...(token === undefined ? {} : { pageToken: token }),
    });
  }

  @Post('vendor-organizations/:id/security-holds')
  @HttpCode(201)
  @ContractOperation('openSecurityRiskHold')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: REASON_BODY })
  @ApiResponse({ status: 201, schema: HOLD_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.security_hold.manage', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  open(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<SecurityHoldView> {
    return this.serving('openSecurityRiskHold').open(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'openSecurityRiskHold'),
    });
  }

  @Post('security-holds/:id/clear')
  @HttpCode(200)
  @ContractOperation('clearSecurityRiskHold')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: REASON_BODY })
  @ApiResponse({ status: 200, schema: HOLD_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.security_hold.manage', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  clear(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<SecurityHoldView> {
    return this.serving('clearSecurityRiskHold').clear(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'clearSecurityRiskHold'),
    });
  }
}
