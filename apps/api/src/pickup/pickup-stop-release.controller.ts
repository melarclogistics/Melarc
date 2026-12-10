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
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { PICKUP_STOP_SCHEMA } from './pickup-manifest-schemas.js';
import type { PickupStopView } from './pickup-manifest-view.js';
import { PICKUP_STOP_RELEASE } from './pickup-manifests-providers.js';
import { STOP_RELEASE_BODY } from './pickup-stop-release-schemas.js';
import type { PickupStopRelease, ReleaseBody } from './pickup-stop-release.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * `POST /pickup-stops/{id}/return-to-pool` (SLICE-001, Stage 5, item 5; D-CL5): Ops returns the request of a stop that was skipped because the run was cut short to the pool. It requires
 * `pickup.stop.skip` (Ops Staff, Senior Ops and Platform Admin at their hubs; in no rider bundle: it is the key of the skip, which this widens by this one act), serves the Ops Portal alone, takes a
 * browser session with its synchronizer token, the `If-Match` of the stop's read (`getPickupStop`), an `Idempotency-Key` and the note, and answers `200` with the stop and its new `ETag`. A rider, a
 * vendor and a caller without the key are `PERMISSION_DENIED` at the guard; the stop the path names is found or refused (`HUB_SCOPE_VIOLATION`, `NOT_FOUND`) before the request is validated.
 */
@Controller('pickup-stops')
export class PickupStopReleaseController {
  constructor(
    @Optional()
    @Inject(PICKUP_STOP_RELEASE)
    private readonly releasing: PickupStopRelease | undefined,
  ) {}

  @Post(':id/return-to-pool')
  @HttpCode(200)
  @ContractOperation('returnPickupStopToPool')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: STOP_RELEASE_BODY })
  @ApiResponse({ status: 200, schema: PICKUP_STOP_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.RateLimited,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('pickup.stop.skip', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'pickup_stop', param: 'id' },
  })
  async release(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ReleaseBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PickupStopView> {
    if (this.releasing === undefined) throw new OperationUnavailableError('returnPickupStopToPool');
    const released = await this.releasing.release(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'returnPickupStopToPool'),
    });
    response.setHeader('ETag', released.etag);
    return released.stop;
  }
}
