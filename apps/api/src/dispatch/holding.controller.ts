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
import { isUuid } from '../platform/database/transaction-context.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { described } from '../platform/openapi/described-schema.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import {
  CONTACT_ASSISTANCE_BODY,
  CONTACT_EXCEPTION_SCHEMA,
  CONTACT_INSTRUCTION_BODY,
  ESCALATED_SCHEMA,
  ESCALATION_BODY,
  HELD_CATEGORIES,
  HELD_PARCEL_LIST_SCHEMA,
  HOLD_EXTENSION_BODY,
  HOLD_EXTENSION_SCHEMA,
  HOLD_FOLLOW_UP_BODY,
  HOLD_FOLLOW_UP_SCHEMA,
  INSTRUCTION_ID_SCHEMA,
  REINSTATEMENT_BODY,
  REINSTATEMENT_SCHEMA,
  VENDOR_HOLD_INSTRUCTION_BODY,
} from './holding-schemas.js';
import { HOLDING_AREA_SERVICE } from './holding-providers.js';
import type {
  AssistanceBody,
  Command,
  ContactInstructionBody,
  EscalationBody,
  ExtensionBody,
  FollowUpBody,
  HeldParcelList,
  HoldInstructionBody,
  HoldingArea,
  ReinstatementBody,
} from './holding.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;
const PAGE_SIZE_SCHEMA = {
  type: 'integer',
  minimum: 1,
  maximum: MAX_PAGE_SIZE,
  default: 25,
} as const;
const CATEGORY_SCHEMA = described({ type: 'string', enum: [...HELD_CATEGORIES] });

const invalidQuery = (pointer: string, rule: string): ApiException =>
  new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
    violations: [{ in: 'query', pointer, rule }],
  });

/**
 * The holding area and the senior queue for Ops (SLICE-002, tasks B9 and B2), and a sender's side of a held parcel (B3): the Vendor's submissions from its portal, Ops' record of what a sender said elsewhere,
 * the two-party way back from a refusal and the parcel's exception read by either. On the functions of migrations 0226 and 0227. A rider reaches none of them but the escalation, which refuses it.
 */
@Controller()
export class HoldingController {
  constructor(
    @Optional()
    @Inject(HOLDING_AREA_SERVICE)
    private readonly service: HoldingArea | undefined,
  ) {}

  @Get('held-parcels')
  @ContractOperation('listHeldParcels')
  @ApiQuery({ name: 'hub_id', required: false, schema: UUID_SCHEMA })
  @ApiQuery({ name: 'category', required: false, schema: CATEGORY_SCHEMA })
  @ApiQuery({ name: 'page_size', required: false, schema: PAGE_SIZE_SCHEMA })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: HELD_PARCEL_LIST_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('dispatch.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<HeldParcelList> {
    const service = this.#service('listHeldParcels');
    const hubId = query.hub_id;
    const category = query.category;
    const token = query.page_token;
    const size = query.page_size;
    if (hubId !== undefined && (typeof hubId !== 'string' || !isUuid(hubId))) {
      throw invalidQuery('/hub_id', 'format');
    }
    if (category !== undefined && !(HELD_CATEGORIES as readonly unknown[]).includes(category)) {
      throw invalidQuery('/category', 'enum');
    }
    if (token !== undefined && typeof token !== 'string') throw invalidQuery('/page_token', 'type');
    return service.list(authorized, correlation(), {
      hubId,
      category: category as string | undefined,
      pageSize: size === undefined ? undefined : Number(size),
      pageToken: token,
    });
  }

  @Post('orders/:id/hold-follow-up')
  @ContractOperation('recordHoldFollowUp')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: HOLD_FOLLOW_UP_BODY })
  @ApiResponse({ status: 201, schema: HOLD_FOLLOW_UP_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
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
  })
  followUp(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: FollowUpBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('recordHoldFollowUp').followUp(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'recordHoldFollowUp'),
    );
  }

  @Post('orders/:id/confirmation/escalate')
  @HttpCode(200)
  @ContractOperation('escalateRecipientConfirmation')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: ESCALATION_BODY })
  @ApiResponse({ status: 200, schema: ESCALATED_SCHEMA })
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
  escalate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: EscalationBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('escalateRecipientConfirmation').escalate(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'escalateRecipientConfirmation'),
    );
  }

  @Post('orders/:id/hold-extension')
  @ContractOperation('decideHoldExtension')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: HOLD_EXTENSION_BODY })
  @ApiResponse({ status: 201, schema: HOLD_EXTENSION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.InsufficientAuthority,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.SettingMissing,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('dispatch.recipient_confirmation.work', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  extend(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ExtensionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('decideHoldExtension').extend(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'decideHoldExtension'),
    );
  }

  @Post('orders/:id/confirmation/reinstate')
  @HttpCode(200)
  @ContractOperation('reinstateRefusedConfirmation')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: REINSTATEMENT_BODY })
  @ApiResponse({ status: 200, schema: REINSTATEMENT_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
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
  })
  reinstate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ReinstatementBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('reinstateRefusedConfirmation').reinstate(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'reinstateRefusedConfirmation'),
    );
  }

  @Post('orders/:id/contact-assistance')
  @HttpCode(202)
  @ContractOperation('submitVendorContactAssistance')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: CONTACT_ASSISTANCE_BODY })
  @ApiResponse({ status: 202, schema: INSTRUCTION_ID_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.contact_assistance.submit', {
    surfaces: ['VENDOR_PWA'],
    activity: 'qualifying',
  })
  assist(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: AssistanceBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('submitVendorContactAssistance').assist(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'submitVendorContactAssistance'),
    );
  }

  @Post('orders/:id/hold-instruction')
  @ContractOperation('recordVendorHoldInstruction')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: VENDOR_HOLD_INSTRUCTION_BODY })
  @ApiResponse({ status: 201, schema: INSTRUCTION_ID_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.contact_assistance.submit', {
    surfaces: ['VENDOR_PWA'],
    activity: 'qualifying',
  })
  holdInstruction(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: HoldInstructionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('recordVendorHoldInstruction').holdInstruction(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'recordVendorHoldInstruction'),
    );
  }

  @Post('orders/:id/contact-instructions')
  @ContractOperation('recordContactInstruction')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: CONTACT_INSTRUCTION_BODY })
  @ApiResponse({ status: 201, schema: INSTRUCTION_ID_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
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
  })
  contactInstruction(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: ContactInstructionBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ) {
    return this.#service('recordContactInstruction').contactInstruction(
      authorized,
      correlation(),
      id,
      command(body, idempotencyKey, request, 'recordContactInstruction'),
    );
  }

  @Get('orders/:id/contact-exceptions')
  @ContractOperation('getOrderContactException')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiResponse({ status: 200, schema: CONTACT_EXCEPTION_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('delivery.read', {
    surfaces: ['OPS_PORTAL', 'VENDOR_PWA'],
    activity: 'qualifying',
  })
  contactException(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.#service('getOrderContactException').contactException(
      authorized,
      correlation(),
      id,
    );
  }

  #service(operation: string): HoldingArea {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }
}

function command<Body>(
  body: Body,
  idempotencyKey: string,
  request: Request,
  operation: string,
): Command<Body> {
  return { body, idempotencyKey, fingerprint: fingerprintOfRequest(request, operation) };
}
