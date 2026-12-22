import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Headers,
  Inject,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import {
  ETAG_HEADERS,
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
} from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  DELIVERY_COMMITMENT_BULK_BODY,
  DELIVERY_COMMITMENT_BULK_SCHEMA,
  DELIVERY_COMMITMENT_LIST_SCHEMA,
  DELIVERY_COMMITMENT_REVISED_SCHEMA,
  DELIVERY_COMMITMENT_REVISION_BODY,
} from './delivery-commitment-schemas.js';
import { DELIVERY_COMMITMENTS_SERVICE } from './delivery-commitments-providers.js';
import type {
  BulkRevisionBody,
  BulkRevisionResult,
  DeliveryCommitmentList,
  DeliveryCommitmentRevised,
  DeliveryCommitmentRevisionBody,
  DeliveryCommitments,
} from './delivery-commitments.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;
const PAGE_SIZE_SCHEMA = {
  type: 'integer',
  minimum: 1,
  maximum: MAX_PAGE_SIZE,
  default: 25,
} as const;
const REVISE = 'reviseDeliveryCommitment';

/**
 * The promise of an order (SLICE-002, task B5): `reviseDeliveryCommitment` for an officer of the order's hub and `listDeliveryCommitments` for an officer, the rider that holds the order's call or the
 * Vendor of the order (its own history, without the officer who approved a change). On the functions of migrations 0219 to 0221.
 */
@Controller()
export class DeliveryCommitmentsController {
  constructor(
    @Optional()
    @Inject(DELIVERY_COMMITMENTS_SERVICE)
    private readonly service: DeliveryCommitments | undefined,
  ) {}

  @Post('orders/:id/delivery-commitment')
  @ContractOperation('reviseDeliveryCommitment')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_COMMITMENT_REVISION_BODY })
  @ApiResponse({ status: 201, schema: DELIVERY_COMMITMENT_REVISED_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CommitmentReasonRequired,
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('delivery.commitment.revise', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async revise(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: DeliveryCommitmentRevisionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryCommitmentRevised> {
    if (this.service === undefined) throw new OperationUnavailableError(REVISE);
    const done = await this.service.revise(authorized, correlation(), id, {
      body,
      idempotencyKey,
      ifMatch,
      fingerprint: fingerprintOfRequest(request, REVISE),
    });
    response.setHeader('ETag', done.etag);
    return done.body;
  }

  @Post('delivery-commitment-revisions')
  @HttpCode(200)
  @ContractOperation('reviseDeliveryCommitments')
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: DELIVERY_COMMITMENT_BULK_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_COMMITMENT_BULK_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('delivery.commitment.revise', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  reviseMany(
    @Authorized() authorized: AuthorizedRequest,
    @Body() body: BulkRevisionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<{ readonly results: readonly BulkRevisionResult[] }> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('reviseDeliveryCommitments'));
    }
    return this.service.reviseMany(authorized, correlation(), {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'reviseDeliveryCommitments'),
    });
  }

  @Get('orders/:id/delivery-commitments')
  @ContractOperation('listDeliveryCommitments')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiQuery({ name: 'page_size', required: false, schema: PAGE_SIZE_SCHEMA })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: DELIVERY_COMMITMENT_LIST_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('delivery.read', {
    surfaces: ['OPS_PORTAL', 'VENDOR_PWA', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryCommitmentList> {
    if (this.service === undefined) throw new OperationUnavailableError('listDeliveryCommitments');
    const token = query.page_token;
    if (token !== undefined && typeof token !== 'string') {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/page_token', rule: 'type' }],
      });
    }
    const done = await this.service.list(authorized, correlation(), id, token);
    response.setHeader('ETag', done.etag);
    return done.body;
  }
}
