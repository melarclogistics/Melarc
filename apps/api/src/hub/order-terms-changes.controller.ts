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
import { HUB_ORDER_TERMS_CHANGES } from './hub-providers.js';
import {
  ORDER_TERMS_AGREEMENT_RECORD_BODY,
  ORDER_TERMS_CHANGE_DECISION_BODY,
  ORDER_TERMS_CHANGE_PAGE_SCHEMA,
  ORDER_TERMS_CHANGE_REQUEST_BODY,
  ORDER_TERMS_CHANGE_SCHEMA,
} from './order-schemas.js';
import type {
  OrderTermsChangeView,
  OrderTermsChanges,
  TermsAgreementBody,
  TermsChangeDecisionBody,
  TermsChangeListFilter,
  TermsChangePage,
  TermsChangeRequestBody,
} from './order-terms-changes.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/** A query parameter is one string or absent; the contract has validated it against its schema, and a repeated one is not one. */
function filterOf(query: Record<string, unknown>): TermsChangeListFilter {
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
  const kind = take('kind');
  const orderId = take('order_id');
  const hubId = take('hub_id');
  const size = take('page_size');
  const pageToken = take('page_token');
  return {
    ...(state === undefined ? {} : { state }),
    ...(kind === undefined ? {} : { kind }),
    ...(orderId === undefined ? {} : { orderId }),
    ...(hubId === undefined ? {} : { hubId }),
    ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

const ETAG_HEADERS = {
  ETag: {
    description: 'The opaque validator of the change as it now stands.',
    schema: { type: 'string' },
  },
} as const;

/**
 * The change of where a confirmed order goes and of what it costs (S1.39g, contract 5.123.0): `requestOrderTermsChange` (`hub.intake.itemize`, and `pricing.reprice.request` for a repricing, which the service
 * judges from the kind it classifies), the checker's queue and the detail (`pricing.correction.create`, a repricing shown to the holders of a reprice key alone) and `decideOrderTermsChange`
 * (`pricing.correction.approve`, and `pricing.reprice.approve` for a repricing), and, since contract 5.208.0, `recordOrderTermsAgreement` (`pricing.reprice.request`: an authorised officer records the recipient's agreement to a
 * dearer change). Staff of the Ops Portal alone, in the hubs of the session's grant.
 */
@Controller()
export class OrderTermsChangesController {
  constructor(
    @Optional()
    @Inject(HUB_ORDER_TERMS_CHANGES)
    private readonly changes: OrderTermsChanges | undefined,
  ) {}

  @Post('orders/:id/terms-change')
  @HttpCode(201)
  @ContractOperation('requestOrderTermsChange')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: ORDER_TERMS_CHANGE_REQUEST_BODY })
  @ApiResponse({ status: 201, schema: ORDER_TERMS_CHANGE_SCHEMA, headers: ETAG_HEADERS })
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
  @RequiresPermission('hub.intake.itemize', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'order', param: 'id' },
  })
  async request(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: TermsChangeRequestBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderTermsChangeView> {
    if (this.changes === undefined) throw new OperationUnavailableError('requestOrderTermsChange');
    const done = await this.changes.request(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'requestOrderTermsChange'),
    });
    response.setHeader('ETag', done.etag);
    return done.change;
  }

  @Get('order-terms-changes')
  @HttpCode(200)
  @ContractOperation('listOrderTermsChanges')
  @ApiQuery({
    name: 'state',
    required: false,
    schema: {
      type: 'string',
      enum: ['REQUESTED', 'APPROVED', 'REJECTED', 'all'],
      default: 'REQUESTED',
    },
  })
  @ApiQuery({
    name: 'kind',
    required: false,
    schema: { type: 'string', enum: ['ROUTE_ONLY', 'REPRICE'] },
  })
  @ApiQuery({ name: 'order_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({ name: 'hub_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: ORDER_TERMS_CHANGE_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('pricing.correction.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<TermsChangePage> {
    if (this.changes === undefined) {
      return Promise.reject(new OperationUnavailableError('listOrderTermsChanges'));
    }
    return this.changes.list(authorized, correlation(), filterOf(query));
  }

  @Get('order-terms-changes/:id')
  @HttpCode(200)
  @ContractOperation('getOrderTermsChange')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: ORDER_TERMS_CHANGE_SCHEMA, headers: ETAG_HEADERS })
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
    record: { entity: 'order_terms_change', param: 'id' },
  })
  async getOne(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderTermsChangeView> {
    if (this.changes === undefined) throw new OperationUnavailableError('getOrderTermsChange');
    const read = await this.changes.get(authorized, correlation(), id);
    response.setHeader('ETag', read.etag);
    return read.change;
  }

  @Post('order-terms-changes/:id/decision')
  @HttpCode(200)
  @ContractOperation('decideOrderTermsChange')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: ORDER_TERMS_CHANGE_DECISION_BODY })
  @ApiResponse({ status: 200, schema: ORDER_TERMS_CHANGE_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotificationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SelfApprovalForbidden,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.correction.approve', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'order_terms_change', param: 'id' },
    // The approval of a repricing writes the envelope of the notice (`order.terms.repriced`, migration 0129), so the route carries the sub-ceiling of the operations that can cause an outbound text.
    providerInitiating: true,
  })
  async decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: TermsChangeDecisionBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderTermsChangeView> {
    if (this.changes === undefined) throw new OperationUnavailableError('decideOrderTermsChange');
    const done = await this.changes.decide(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'decideOrderTermsChange'),
    });
    response.setHeader('ETag', done.etag);
    return done.change;
  }

  @Post('order-terms-changes/:id/recipient-agreement')
  @HttpCode(201)
  @ContractOperation('recordOrderTermsAgreement')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: ORDER_TERMS_AGREEMENT_RECORD_BODY })
  @ApiResponse({ status: 201, schema: ORDER_TERMS_CHANGE_SCHEMA, headers: ETAG_HEADERS })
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
  @RequiresPermission('pricing.reprice.request', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'order_terms_change', param: 'id' },
  })
  async recordAgreement(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: TermsAgreementBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderTermsChangeView> {
    if (this.changes === undefined) {
      throw new OperationUnavailableError('recordOrderTermsAgreement');
    }
    const done = await this.changes.recordAgreement(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordOrderTermsAgreement'),
    });
    response.setHeader('ETag', done.etag);
    return done.change;
  }
}
