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
import { IDEMPOTENCY_KEY_SCHEMA } from '../platform/http/contract-headers.js';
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
  CALL_CLAIM_BODY,
  CALL_CLAIM_SCHEMA,
  CONFIRMATION_ATTEMPT_BODY,
  MORNING_NOTICE_SCHEMA,
  RECIPIENT_CONFIRMATION_PAGE_SCHEMA,
  RECIPIENT_CONFIRMATION_SCHEMA,
} from './recipient-confirmation-schemas.js';
import { RECIPIENT_CONFIRMATION_STATES } from './recipient-confirmation.schema.js';
import { QUEUE_VIEWS } from './recipient-queue.js';
import { RECIPIENT_CONFIRMATIONS_SERVICE } from './recipient-confirmations-providers.js';
import type {
  CallClaimView,
  ConfirmationAttemptBody,
  RecipientConfirmationListFilter,
  RecipientConfirmationPage,
  RecipientConfirmationsService,
  RecipientConfirmationAnswer,
  MorningNoticeView,
  RecipientConfirmationView,
} from './recipient-confirmations.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const typeRefusal = (name: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer: `/${name}`, rule: 'type' }],
  });

/**
 * The filters as sent: each one string or absent, but `state`, which is repeated for each state asked for. The contract has validated them
 * against its schema; the service judges what they mean.
 */
function filterOf(query: Record<string, unknown>): RecipientConfirmationListFilter {
  const take = (name: string): string | undefined => {
    const value = query[name];
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw typeRefusal(name);
    return value;
  };
  const rawStates = query.state;
  let states: readonly string[] | undefined;
  if (rawStates !== undefined) {
    const list = Array.isArray(rawStates) ? rawStates : [rawStates];
    if (!list.every((state): state is string => typeof state === 'string')) {
      throw typeRefusal('state');
    }
    states = list;
  }
  const deliveryRunId = take('delivery_run_id');
  const escalated = take('escalated');
  const hubId = take('hub_id');
  const size = take('page_size');
  const pageToken = take('page_token');
  const view = take('view');
  const sameNumberAs = take('same_number_as');
  return {
    ...(view === undefined ? {} : { view }),
    ...(sameNumberAs === undefined ? {} : { sameNumberAs }),
    ...(states === undefined ? {} : { states }),
    ...(deliveryRunId === undefined ? {} : { deliveryRunId }),
    ...(escalated === undefined ? {} : { escalated }),
    ...(hubId === undefined ? {} : { hubId }),
    ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

/**
 * The recipient's call before dispatch (SLICE-002, task B1; openapi.yaml; the Product Owner's rulings of 6 December 2026: the rider makes the first
 * call, from the calls of a draft assigned to it, and Ops may call too). `GET /recipient-confirmations` (the Ops queue, the senior decision queue and a
 * rider's calls: one read of the one record), `GET /orders/{id}/confirmation` (one record and every attempt) and `POST
 * /orders/{id}/confirmation/attempts` (one call). The reads take a browser session or a rider's bearer credential and no synchronizer token; the
 * call takes the browser session and its token, or the rider's credential, at the dedicated non-browser host as well as same-origin, and an
 * `Idempotency-Key`. A vendor never reaches the service.
 */
@Controller()
export class RecipientConfirmationsController {
  constructor(
    @Optional()
    @Inject(RECIPIENT_CONFIRMATIONS_SERVICE)
    private readonly service: RecipientConfirmationsService | undefined,
  ) {}

  @Get('recipient-confirmations')
  @ContractOperation('listRecipientConfirmations')
  @ApiQuery({ name: 'hub_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'state',
    required: false,
    schema: {
      type: 'array',
      items: {
        type: 'string',
        enum: RECIPIENT_CONFIRMATION_STATES.filter((state) => state !== 'MAX_ATTEMPTS_REACHED'),
      },
    },
  })
  @ApiQuery({
    name: 'delivery_run_id',
    required: false,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiQuery({ name: 'escalated', required: false, schema: { type: 'boolean' } })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'view', required: false, schema: { type: 'string', enum: [...QUEUE_VIEWS] } })
  @ApiQuery({ name: 'same_number_as', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: RECIPIENT_CONFIRMATION_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('dispatch.read', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<RecipientConfirmationPage> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('listRecipientConfirmations'));
    }
    return this.service.list(authorized, correlation(), filterOf(query));
  }

  @Get('orders/:id/confirmation')
  @ContractOperation('getRecipientConfirmation')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: RECIPIENT_CONFIRMATION_SCHEMA })
  @DescribeSecurity(['browserSession'], ['riderSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.read', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  getOne(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<RecipientConfirmationView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('getRecipientConfirmation'));
    }
    return this.service.get(authorized, correlation(), id);
  }

  @Post('orders/:id/confirmation/attempts')
  @ContractOperation('recordConfirmationAttempt')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: CONFIRMATION_ATTEMPT_BODY })
  @ApiResponse({ status: 201, schema: RECIPIENT_CONFIRMATION_SCHEMA })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.DispatchNotCleared,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.OrderNotCommerciallyCleared,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonNotValidForCheckpoint,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.recipient_confirmation.work', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
    // A refusal or a dispute recorded here is told to the sender at once, by text where it must act (migration 0227): the sub-ceiling of the operations that can cause one.
    providerInitiating: true,
  })
  record(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ConfirmationAttemptBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<RecipientConfirmationAnswer> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('recordConfirmationAttempt'));
    }
    return this.service.record(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'recordConfirmationAttempt'),
    });
  }

  /** `claimRecipientCall` (task B6): who is calling, shown to the other party; an officer may take it over. */
  @Post('orders/:id/confirmation/claim')
  @HttpCode(200)
  @ContractOperation('claimRecipientCall')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiBody({ schema: CALL_CLAIM_BODY })
  @ApiResponse({ status: 200, schema: CALL_CLAIM_SCHEMA })
  @DescribeServers(RIDER_SERVERS)
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.recipient_confirmation.work', {
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  claim(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { takeover?: boolean },
  ): Promise<CallClaimView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('claimRecipientCall'));
    }
    return this.service.claim(authorized, correlation(), id, body);
  }

  /** `sendPreDeliverySms` (task B8): an officer sends the delivery-morning SMS before the hub's time; the lane then sends nothing more for the parcel and day. */
  @Post('orders/:id/pre-delivery-sms')
  @HttpCode(200)
  @ContractOperation('sendPreDeliverySms')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiResponse({ status: 200, schema: MORNING_NOTICE_SCHEMA })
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
  @RequiresPermission('dispatch.recipient_confirmation.work', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    // The text is the recipient's: the sub-ceiling of the operations that can cause a send.
    providerInitiating: true,
  })
  sendPreDelivery(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<MorningNoticeView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('sendPreDeliverySms'));
    }
    return this.service.sendPreDeliverySms(authorized, correlation(), id, {
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'sendPreDeliverySms'),
    });
  }
}
