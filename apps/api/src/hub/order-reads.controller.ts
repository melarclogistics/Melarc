import { randomUUID } from 'node:crypto';

import { Controller, Get, HttpCode, Inject, Optional, Param, Query, Res } from '@nestjs/common';
import { ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../platform/http/pagination.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { HUB_ORDER_READS } from './hub-providers.js';
import type {
  AmendmentPage,
  HubOrderReads,
  IntakeSummaryView,
  ReadOrder,
  TermsAdjustmentPage,
} from './order-reads.service.js';
import {
  AMENDMENT_PAGE_SCHEMA,
  INTAKE_SUMMARY_SCHEMA,
  ORDER_SCHEMA,
  ORDER_TERMS_ADJUSTMENT_PAGE_SCHEMA,
} from './order-schemas.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const ETAG_HEADERS = {
  ETag: {
    description: 'The opaque validator of what this read returned.',
    schema: { type: 'string' },
  },
} as const;

/**
 * The two reads of Stage 7's close (S1.38): `getOrder` (`pricing.read`, for the staff of the order's hub and for the vendor whose order it is, the vendor without the recipient, the serial and IMEI, the
 * officer who judged the size and the carrier's cost) and `getIntakeSummary` (`pickup.read`, the vendor-facing summary of a **closed** intake, field-filtered by construction). The summary is a safe read:
 * a vendor reads its own and staff read the hubs of their grant; anything else is one that does not exist.
 */
@Controller()
export class OrderReadsController {
  constructor(
    @Optional()
    @Inject(HUB_ORDER_READS)
    private readonly reads: HubOrderReads | undefined,
  ) {}

  @Get('orders/:id')
  @HttpCode(200)
  @ContractOperation('getOrder')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: ORDER_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
  )
  @RequiresPermission('pricing.read', {
    surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
    activity: 'background',
    record: { entity: 'order', param: 'id' },
  })
  async getOrder(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReadOrder['order']> {
    if (this.reads === undefined) throw new OperationUnavailableError('getOrder');
    const read = await this.reads.getOrder(authorized, correlation(), id);
    response.setHeader('ETag', read.etag);
    return read.order;
  }

  @Get('orders/:id/amendments')
  @HttpCode(200)
  @ContractOperation('listOrderAmendments')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: AMENDMENT_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.read', {
    surfaces: ['OPS_PORTAL'],
    activity: 'background',
    record: { entity: 'order', param: 'id' },
  })
  listAmendments(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<AmendmentPage> {
    if (this.reads === undefined) {
      return Promise.reject(new OperationUnavailableError('listOrderAmendments'));
    }
    const take = (name: string): string | undefined => {
      const value = query[name];
      if (value === undefined) return undefined;
      if (typeof value !== 'string') {
        throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
          violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
        });
      }
      return value;
    };
    const size = take('page_size');
    const token = take('page_token');
    return this.reads.listAmendments(authorized, correlation(), id, {
      ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
      ...(token === undefined ? {} : { pageToken: token }),
    });
  }

  @Get('orders/:id/terms-adjustments')
  @HttpCode(200)
  @ContractOperation('listOrderTermsAdjustments')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: ORDER_TERMS_ADJUSTMENT_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pricing.read', {
    surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
    activity: 'background',
    record: { entity: 'order', param: 'id' },
  })
  listTermsAdjustments(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<TermsAdjustmentPage> {
    if (this.reads === undefined) {
      return Promise.reject(new OperationUnavailableError('listOrderTermsAdjustments'));
    }
    const take = (name: string): string | undefined => {
      const value = query[name];
      if (value === undefined) return undefined;
      if (typeof value !== 'string') {
        throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
          violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
        });
      }
      return value;
    };
    const size = take('page_size');
    const token = take('page_token');
    return this.reads.listTermsAdjustments(authorized, correlation(), id, {
      ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
      ...(token === undefined ? {} : { pageToken: token }),
    });
  }

  @Get('hub-intakes/:id/summary')
  @HttpCode(200)
  @ContractOperation('getIntakeSummary')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: INTAKE_SUMMARY_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
  )
  @RequiresPermission('pickup.read', {
    surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
    activity: 'background',
    record: { entity: 'pickup_intake', param: 'id', surfaces: ['OPS_PORTAL'] },
  })
  getSummary(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<IntakeSummaryView> {
    if (this.reads === undefined) {
      return Promise.reject(new OperationUnavailableError('getIntakeSummary'));
    }
    return this.reads.getSummary(authorized, correlation(), id);
  }
}
