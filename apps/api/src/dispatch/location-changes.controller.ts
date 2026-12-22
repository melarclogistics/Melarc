import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Optional,
  Param,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import {
  ETAG_HEADERS,
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
} from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  DELIVERY_LOCATION_CHANGE_LIST_SCHEMA,
  DELIVERY_LOCATION_DECIDED_SCHEMA,
  DELIVERY_LOCATION_DECISION_BODY,
} from './location-change-schemas.js';
import { LOCATION_CHANGES_SERVICE } from './location-changes-providers.js';
import type {
  LocationChangeView,
  LocationChanges,
  LocationDecisionBody,
} from './location-changes.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;
const DECIDE = 'decideDeliveryLocationChange';

/**
 * The requests of a different place for a parcel (SLICE-002, task B5 and the Batch 5 correction): their history for an officer of the parcel's hub or the rider that holds its call, and an officer's
 * decision (a rider is refused `INSUFFICIENT_AUTHORITY`). On the functions of migration 0221.
 */
@Controller()
export class LocationChangesController {
  constructor(
    @Optional()
    @Inject(LOCATION_CHANGES_SERVICE)
    private readonly service: LocationChanges | undefined,
  ) {}

  @Get('orders/:id/delivery-location-change')
  @ContractOperation('listDeliveryLocationChanges')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiResponse({ status: 200, schema: DELIVERY_LOCATION_CHANGE_LIST_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.read', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ readonly items: readonly LocationChangeView[] }> {
    if (this.service === undefined)
      throw new OperationUnavailableError('listDeliveryLocationChanges');
    const done = await this.service.list(authorized, correlation(), id);
    response.setHeader('ETag', done.etag);
    return done.body;
  }

  @Put('orders/:id/delivery-location-change')
  @ContractOperation(DECIDE)
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_LOCATION_DECISION_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_LOCATION_DECIDED_SCHEMA })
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
  @RequiresPermission('dispatch.recipient_confirmation.work', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: LocationDecisionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() request: Request,
  ): Promise<{ readonly confirmation_state: string | null; readonly request: LocationChangeView }> {
    if (this.service === undefined) return Promise.reject(new OperationUnavailableError(DECIDE));
    return this.service.decide(authorized, correlation(), id, {
      body,
      idempotencyKey,
      ifMatch,
      fingerprint: fingerprintOfRequest(request, DECIDE),
    });
  }
}
