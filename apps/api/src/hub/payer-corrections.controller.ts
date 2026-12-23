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
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { IDEMPOTENCY_KEY_SCHEMA, IF_MATCH_SCHEMA } from '../platform/http/contract-headers.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { HUB_PAYER_CORRECTIONS } from './hub-providers.js';
import {
  ORDER_TERMS_AGREEMENT_RECORD_BODY,
  PAYER_CORRECTION_DECISION_BODY,
  PAYER_CORRECTION_PAGE_SCHEMA,
  PAYER_CORRECTION_REQUEST_BODY,
  PAYER_CORRECTION_SCHEMA,
} from './order-schemas.js';
import type {
  CorrectionListFilter,
  CorrectionPage,
  PayerCorrectionAgreementBody,
  PayerCorrectionDecisionBody,
  PayerCorrectionDetailView,
  PayerCorrectionRequestBody,
  PayerCorrections,
} from './payer-corrections.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/** A query parameter is one string or absent; the contract has validated it against its schema, and a repeated one is not one. */
function filterOf(query: Record<string, unknown>): CorrectionListFilter {
  const take = (name: string): string | undefined => {
    const value = query[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/' + name, rule: 'type' }],
      });
    }
    return value;
  };
  const state = take('state');
  const orderId = take('order_id');
  const hubId = take('hub_id');
  const size = take('page_size');
  const pageToken = take('page_token');
  return {
    ...(state === undefined ? {} : { state }),
    ...(orderId === undefined ? {} : { orderId }),
    ...(hubId === undefined ? {} : { hubId }),
    ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

const ETAG_HEADERS = {
  ETag: {
    description: 'The opaque validator of the correction as it now stands.',
    schema: { type: 'string' },
  },
} as const;

/**
 * The payer correction after the price froze (S1.39): `requestPayerCorrection` (`pricing.correction.create`, the maker) and `approvePayerCorrection` (`pricing.correction.approve`, the checker, who is not the
 * maker unless a Platform Admin), and, since contract 5.209.0, `recordPayerCorrectionAgreement` (`pricing.correction.create`: an authorised officer records the recipient's agreement to a correction that makes the
 * recipient pay more, which the approval asks for, and the checker is not the officer who recorded it, unless a Platform Admin). Staff of the Ops Portal alone, in the hubs of the session's grant; both take an `Idempotency-Key` and an `If-Match` (the order's `ETag` from `getOrder`, and the correction's).
 */
@Controller()
export class PayerCorrectionsController {
  constructor(
    @Optional()
    @Inject(HUB_PAYER_CORRECTIONS)
    private readonly corrections: PayerCorrections | undefined,
  ) {}

  @Get('payer-corrections')
  @HttpCode(200)
  @ContractOperation('listPayerCorrections')
  @ApiQuery({
    name: 'state',
    required: false,
    schema: {
      type: 'string',
      enum: ['REQUESTED', 'APPROVED', 'REJECTED', 'all'],
      default: 'REQUESTED',
    },
  })
  @ApiQuery({ name: 'order_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({ name: 'hub_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: PAYER_CORRECTION_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('pricing.correction.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<CorrectionPage> {
    if (this.corrections === undefined) {
      return Promise.reject(new OperationUnavailableError('listPayerCorrections'));
    }
    return this.corrections.list(authorized, correlation(), filterOf(query));
  }

  @Get('payer-corrections/:id')
  @HttpCode(200)
  @ContractOperation('getPayerCorrection')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: PAYER_CORRECTION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
  )
  @RequiresPermission('pricing.correction.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'payer_correction', param: 'id' },
  })
  async getOne(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PayerCorrectionDetailView> {
    if (this.corrections === undefined) {
      throw new OperationUnavailableError('getPayerCorrection');
    }
    const read = await this.corrections.get(authorized, correlation(), id);
    response.setHeader('ETag', read.etag);
    return read.correction;
  }

  @Post('orders/:id/payer-correction')
  @HttpCode(201)
  @ContractOperation('requestPayerCorrection')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: PAYER_CORRECTION_REQUEST_BODY })
  @ApiResponse({ status: 201, schema: PAYER_CORRECTION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.correction.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'order', param: 'id' },
  })
  async request(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: PayerCorrectionRequestBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PayerCorrectionDetailView> {
    if (this.corrections === undefined) {
      throw new OperationUnavailableError('requestPayerCorrection');
    }
    const done = await this.corrections.request(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'requestPayerCorrection'),
    });
    response.setHeader('ETag', done.etag);
    return done.correction;
  }

  @Post('payer-corrections/:id/decision')
  @HttpCode(200)
  @ContractOperation('approvePayerCorrection')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: PAYER_CORRECTION_DECISION_BODY })
  @ApiResponse({ status: 200, schema: PAYER_CORRECTION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SelfApprovalForbidden,
    ErrorCode.SessionInvalid,
    ErrorCode.NotificationFailed,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.correction.approve', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'payer_correction', param: 'id' },
    // The approval of a correction that moves the recipient's portion writes the envelope of the recipient's notice (`order.payer.recipient_changed`, migration 0131), so the route carries the sub-ceiling of the operations that can cause an outbound text.
    providerInitiating: true,
  })
  async decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: PayerCorrectionDecisionBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PayerCorrectionDetailView> {
    if (this.corrections === undefined) {
      throw new OperationUnavailableError('approvePayerCorrection');
    }
    const done = await this.corrections.decide(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'approvePayerCorrection'),
    });
    response.setHeader('ETag', done.etag);
    return done.correction;
  }

  @Post('payer-corrections/:id/recipient-agreement')
  @HttpCode(201)
  @ContractOperation('recordPayerCorrectionAgreement')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: ORDER_TERMS_AGREEMENT_RECORD_BODY })
  @ApiResponse({ status: 201, schema: PAYER_CORRECTION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.correction.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'payer_correction', param: 'id' },
  })
  async recordAgreement(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: PayerCorrectionAgreementBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PayerCorrectionDetailView> {
    if (this.corrections === undefined) {
      throw new OperationUnavailableError('recordPayerCorrectionAgreement');
    }
    const done = await this.corrections.recordAgreement(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordPayerCorrectionAgreement'),
    });
    response.setHeader('ETag', done.etag);
    return done.correction;
  }
}
