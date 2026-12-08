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
  Req,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { IDEMPOTENCY_KEY_SCHEMA, IF_MATCH_SCHEMA } from '../platform/http/contract-headers.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  HUB_HANDOVER_ANSWER_SCHEMA,
  HUB_HANDOVER_FORM_SCHEMA,
  HUB_HANDOVER_RECORD_BODY,
} from './hub-handover-schemas.js';
import type {
  HubHandoverForm,
  HubHandoverRecordBody,
  HubHandoverRecords,
} from './hub-handover-record.service.js';
import type { HubIntakePreCountView } from './hub-intake-view.js';
import { HUB_HANDOVER_RECORDS } from './hub-providers.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * `POST /pickup-manifests/{id}/hub-handover/record` (SLICE-001, Stage 5, 1c; D-CL2): an officer closes, in the hub's name, a run no rider can close: the hub handover of a run whose parcels
 * the hub holds, or the close with an outcome of a run that collected nothing while a custody handover took parcels. It serves the Ops Portal alone, requires `hub.handover.record` (Senior
 * Ops at their own hub, the Platform Admin at every hub), takes the `If-Match` of the run's read, an `Idempotency-Key` and the closed body, and answers `201` with the intakes it opened, in
 * the order of the rows (none where nothing was collected), as `HubIntakePreCount`: no declaration. A run of another hub is `HUB_SCOPE_VIOLATION` and one that does not exist `NOT_FOUND`,
 * told by the route's guard before the service runs. `GET` of the same path (`getHubHandoverForm`), under the same key, reads what the officer's form is pre-filled with.
 */
@Controller('pickup-manifests')
export class HubHandoverRecordController {
  constructor(
    @Optional()
    @Inject(HUB_HANDOVER_RECORDS)
    private readonly records: HubHandoverRecords | undefined,
  ) {}

  @Get(':id/hub-handover/record')
  @ContractOperation('getHubHandoverForm')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: HUB_HANDOVER_FORM_SCHEMA })
  // A read of the Ops Portal alone: the browser session's cookie, and no CSRF token, which a read never carries.
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('hub.handover.record', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'pickup_manifest', param: 'id' },
  })
  form(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<HubHandoverForm> {
    if (this.records === undefined) {
      return Promise.reject(new OperationUnavailableError('getHubHandoverForm'));
    }
    return this.records.form(authorized, correlation(), id);
  }

  @Post(':id/hub-handover/record')
  @HttpCode(201)
  @ContractOperation('recordHubHandover')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: HUB_HANDOVER_RECORD_BODY })
  @ApiResponse({ status: 201, schema: HUB_HANDOVER_ANSWER_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotActive,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.StopsUnresolved,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('hub.handover.record', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'pickup_manifest', param: 'id' },
  })
  async record(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: HubHandoverRecordBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<readonly HubIntakePreCountView[]> {
    if (this.records === undefined) throw new OperationUnavailableError('recordHubHandover');
    const recorded = await this.records.record(authorized, correlation(), id, {
      body,
      ifMatch,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordHubHandover'),
    });
    return recorded.intakes;
  }
}
