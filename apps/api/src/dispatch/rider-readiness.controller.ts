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
  Put,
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
import {
  DescribeSecurity,
  DescribeServers,
  RIDER_SERVERS,
} from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  MOTORCYCLE_CLEARANCE_BODY,
  MOTORCYCLE_REPORT_BODY,
  MOTORCYCLE_REPORT_SCHEMA,
  RIDER_READINESS_BODY,
  RIDER_READINESS_PAGE_SCHEMA,
  RIDER_READINESS_SCHEMA,
} from './rider-readiness-schemas.js';
import { RIDER_READINESS } from './delivery-runs-providers.js';
import type {
  MotorcycleReportBody,
  MotorcycleReportView,
  RiderReadiness,
  RiderReadinessBody,
  RiderReadinessPage,
  RiderReadinessView,
} from './rider-readiness.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;

function takeOne(query: Record<string, unknown>, name: string): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
      violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
    });
  }
  return value;
}

/**
 * A rider's day (SLICE-002, task C4; openapi.yaml): the check-in and the bike of the day and a motorcycle's report serve the portal and the rider
 * (for itself); the list and the clearance serve the portal alone. A check-in and a report take an `Idempotency-Key`; a clearance takes the report's
 * `If-Match`.
 */
@Controller()
export class RiderReadinessController {
  constructor(
    @Optional()
    @Inject(RIDER_READINESS)
    private readonly readiness: RiderReadiness | undefined,
  ) {}

  @Put('riders/:id/readiness')
  @ContractOperation('recordRiderReadiness')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: RIDER_READINESS_BODY })
  @ApiResponse({ status: 200, schema: RIDER_READINESS_SCHEMA })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.readiness.record', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
    record: { entity: 'rider_identity', param: 'id', surfaces: ['OPS_PORTAL'] },
  })
  record(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: RiderReadinessBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<RiderReadinessView> {
    if (this.readiness === undefined) {
      return Promise.reject(new OperationUnavailableError('recordRiderReadiness'));
    }
    return this.readiness.record(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordRiderReadiness'),
    });
  }

  @Get('rider-readiness')
  @ContractOperation('listRiderReadiness')
  @ApiQuery({ name: 'hub_id', required: false, schema: UUID_SCHEMA })
  @ApiQuery({ name: 'service_date', required: true, schema: { type: 'string', format: 'date' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: RIDER_READINESS_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('dispatch.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<RiderReadinessPage> {
    if (this.readiness === undefined) {
      return Promise.reject(new OperationUnavailableError('listRiderReadiness'));
    }
    const size = takeOne(query, 'page_size');
    const serviceDate = takeOne(query, 'service_date');
    const hubId = takeOne(query, 'hub_id');
    const pageToken = takeOne(query, 'page_token');
    return this.readiness.list(authorized, correlation(), {
      ...(serviceDate === undefined ? {} : { serviceDate }),
      ...(hubId === undefined ? {} : { hubId }),
      ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
      ...(pageToken === undefined ? {} : { pageToken }),
    });
  }

  @Post('motorcycle-reports')
  @ContractOperation('reportMotorcycleIssue')
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: MOTORCYCLE_REPORT_BODY })
  @ApiResponse({ status: 201, schema: MOTORCYCLE_REPORT_SCHEMA, headers: ETAG_HEADERS })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.readiness.record', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async report(
    @Authorized() authorized: AuthorizedRequest,
    @Body() body: MotorcycleReportBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MotorcycleReportView> {
    if (this.readiness === undefined) throw new OperationUnavailableError('reportMotorcycleIssue');
    const { report, etag } = await this.readiness.report(authorized, correlation(), {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'reportMotorcycleIssue'),
    });
    response.setHeader('ETag', etag);
    return report;
  }

  @Post('motorcycle-reports/:id/clear')
  @HttpCode(200)
  @ContractOperation('clearMotorcycleForService')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: MOTORCYCLE_CLEARANCE_BODY })
  @ApiResponse({ status: 200, schema: MOTORCYCLE_REPORT_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.motorcycle.clear', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'motorcycle_report', param: 'id' },
  })
  async clear(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MotorcycleReportView> {
    if (this.readiness === undefined) {
      throw new OperationUnavailableError('clearMotorcycleForService');
    }
    const { report, etag } = await this.readiness.clear(authorized, correlation(), id, {
      body,
      ifMatch,
    });
    response.setHeader('ETag', etag);
    return report;
  }
}
