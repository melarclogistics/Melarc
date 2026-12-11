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
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  AD_HOC_SENDER_BLOCK_CREATE_BODY,
  AD_HOC_SENDER_BLOCK_LIFT_BODY,
  AD_HOC_SENDER_BLOCK_PAGE_SCHEMA,
  AD_HOC_SENDER_BLOCK_SCHEMA,
  BLOCK_IDEMPOTENCY_KEY_SCHEMA,
} from './ad-hoc-sender-block-schemas.js';
import { AD_HOC_SENDER_BLOCKS_SERVICE } from './ad-hoc-sender-blocks-providers.js';
import type {
  AdHocSenderBlockView,
  AdHocSenderBlocksService,
  BlockAdHocSenderRequest,
} from './ad-hoc-sender-blocks.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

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
 * Blocking an ad-hoc sender, the blocks of one sender and the lift of a block (SLICE-008, D-08-09; contract 5.153.0). A hub's Senior Ops blocks the sender in its own hub and a Platform Admin everywhere
 * (`vendor.sender_block.create`), a hub's Senior Ops lifts a block of its hub and a Platform Admin any (`vendor.sender_block.lift`), and the blocks are read by the staff their reach reaches (`vendor.read`).
 * **The service judges the reach**: the other pairing of a tier and a reach is `PERMISSION_DENIED`, and a block the caller may not read is not found.
 */
@Controller()
export class AdHocSenderBlocksController {
  constructor(
    @Optional()
    @Inject(AD_HOC_SENDER_BLOCKS_SERVICE)
    private readonly service: AdHocSenderBlocksService | undefined,
  ) {}

  private serving(operation: string): AdHocSenderBlocksService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Get('ad-hoc-senders/:id/blocks')
  @ContractOperation('listAdHocSenderBlocks')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: AD_HOC_SENDER_BLOCK_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<{
    readonly items: readonly AdHocSenderBlockView[];
    readonly next_page_token: string | null;
  }> {
    const size = take(query, 'page_size');
    const token = take(query, 'page_token');
    return this.serving('listAdHocSenderBlocks').list(authorized, correlation(), id, {
      ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
      ...(token === undefined ? {} : { pageToken: token }),
    });
  }

  @Post('ad-hoc-senders/:id/blocks')
  @HttpCode(201)
  @ContractOperation('blockAdHocSender')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: BLOCK_IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: AD_HOC_SENDER_BLOCK_CREATE_BODY })
  @ApiResponse({ status: 201, schema: AD_HOC_SENDER_BLOCK_SCHEMA })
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
  @RequiresPermission('vendor.sender_block.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  block(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: BlockAdHocSenderRequest,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<AdHocSenderBlockView> {
    return this.serving('blockAdHocSender').block(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'blockAdHocSender'),
    });
  }

  @Post('ad-hoc-sender-blocks/:id/lift')
  @HttpCode(200)
  @ContractOperation('liftAdHocSenderBlock')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: BLOCK_IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: AD_HOC_SENDER_BLOCK_LIFT_BODY })
  @ApiResponse({ status: 200, schema: AD_HOC_SENDER_BLOCK_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.sender_block.lift', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  lift(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<AdHocSenderBlockView> {
    return this.serving('liftAdHocSenderBlock').lift(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'liftAdHocSenderBlock'),
    });
  }
}
