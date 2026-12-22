import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Post,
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
import { DescribeServers, RIDER_SERVERS } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import type { DeliveryRunView } from './delivery-run-view.js';
import {
  DELIVERY_RUN_ACKNOWLEDGE_BODY,
  DELIVERY_RUN_RECEIPT_BODY,
  DELIVERY_RUN_SCHEMA,
} from './delivery-run-schemas.js';
import { DELIVERY_RUN_RECEIPTS } from './delivery-runs-providers.js';
import type {
  AcknowledgeLoadBody,
  DeliveryRunReceipts,
  RecordReceiptBody,
} from './delivery-run-receipts.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;

/**
 * The receipt of an approved load (SLICE-002, task D2 part 1; openapi.yaml `acknowledgeDeliveryRunLoad`, `recordDeliveryRunLoadReceipt`): **the commit**
 * that dispatches the run. The assigned rider acknowledges the exact list Ops approved (`dispatch.run.execute`, the Rider app alone, at both its hosts,
 * `If-Match` and no `Idempotency-Key`: the approval named is the key of the act), or an officer records it on the rider's own direct word
 * (`dispatch.run.dispatch`, which no bundle holds until the whole path is accepted; `If-Match` and an `Idempotency-Key`). Neither starts the run.
 */
@Controller()
export class DeliveryRunReceiptsController {
  constructor(
    @Optional()
    @Inject(DELIVERY_RUN_RECEIPTS)
    private readonly receipts: DeliveryRunReceipts | undefined,
  ) {}

  @Post('delivery-runs/:id/acknowledge-load')
  @HttpCode(200)
  @ContractOperation('acknowledgeDeliveryRunLoad')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_ACKNOWLEDGE_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.DispatchNotCleared,
    ErrorCode.ManifestEmpty,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotAssignedRider,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.OutboundChargeUnpaid,
    ErrorCode.PermissionDenied,
    ErrorCode.RiderUnavailable,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.SettingMissing,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.execute', {
    surfaces: ['RIDER_ANDROID'],
    activity: 'qualifying',
  })
  async acknowledge(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: AcknowledgeLoadBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.receipts === undefined)
      throw new OperationUnavailableError('acknowledgeDeliveryRunLoad');
    const done = await this.receipts.acknowledge(authorized, correlation(), id, {
      body,
      ifMatch,
      fingerprint: fingerprintOfRequest(request, 'acknowledgeDeliveryRunLoad'),
    });
    response.setHeader('ETag', done.etag);
    return done.run;
  }

  @Post('delivery-runs/:id/record-receipt')
  @HttpCode(200)
  @ContractOperation('recordDeliveryRunLoadReceipt')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DELIVERY_RUN_RECEIPT_BODY })
  @ApiResponse({ status: 200, schema: DELIVERY_RUN_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.DispatchNotCleared,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.ManifestEmpty,
    ErrorCode.NoServiceableMotorcycle,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.OutboundChargeUnpaid,
    ErrorCode.PermissionDenied,
    ErrorCode.RiderUnavailable,
    ErrorCode.ServiceDateNotPermitted,
    ErrorCode.SessionInvalid,
    ErrorCode.SettingMissing,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.run.dispatch', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'delivery_run', param: 'id' },
  })
  async record(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: RecordReceiptBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DeliveryRunView> {
    if (this.receipts === undefined) {
      throw new OperationUnavailableError('recordDeliveryRunLoadReceipt');
    }
    const done = await this.receipts.record(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordDeliveryRunLoadReceipt'),
    });
    response.setHeader('ETag', done.etag);
    return done.run;
  }
}
