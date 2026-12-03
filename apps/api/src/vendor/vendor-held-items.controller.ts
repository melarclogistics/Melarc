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
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';

import { VENDOR_HOLD_STATES } from '../platform/auth/vendor/vendor-vocabulary.js';
import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { described } from '../platform/openapi/described-schema.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { ETAG_HEADERS } from '../staff/staff-identity-schemas.js';
import { IF_MATCH_SCHEMA } from './vendor-organization-schemas.js';
import { VENDOR_HELD_ITEMS_SERVICE } from './vendor-held-items-providers.js';
import type {
  HeldItemFilter,
  HeldItemView,
  VendorHeldItemsService,
} from './vendor-held-items.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const HELD_ITEM_SCHEMA = described({
  type: 'object',
  required: [
    'id',
    'vendor_organization_id',
    'vendor_name',
    'order_id',
    'order_code',
    'responsible_hub_id',
    'state',
    'grounds',
    'held_since',
    'version',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    vendor_organization_id: { type: 'string', format: 'uuid' },
    vendor_name: { type: 'string' },
    order_id: { type: 'string', format: 'uuid' },
    order_code: { type: 'string' },
    responsible_hub_id: { type: 'string', format: 'uuid' },
    custody_location: { type: ['string', 'null'] },
    state: { type: 'string', enum: ['HELD', 'RESUMED', 'AUTHORIZED_EXCEPTION_DISPOSITION'] },
    grounds: {
      type: 'string',
      enum: [
        'NON_PAYMENT_OVERDUE',
        'SUSPECTED_FRAUD_OR_ABUSE',
        'SAFETY_OR_LEGAL_VIOLATION',
        'REPEATED_SERVICE_QUALITY_FAILURE',
      ],
    },
    held_since: { type: 'string', format: 'date-time' },
    decided_at: { type: ['string', 'null'], format: 'date-time' },
    decision_reason: { type: ['string', 'null'] },
    version: { type: 'string' },
  },
});

const HELD_PAGE_SCHEMA = described({
  type: 'object',
  required: ['items', 'next_page_token'],
  properties: {
    items: { type: 'array', items: HELD_ITEM_SCHEMA },
    next_page_token: { type: ['string', 'null'] },
  },
});

const DISPOSITION_BODY = described({
  type: 'object',
  required: ['outcome', 'reason'],
  additionalProperties: false,
  properties: {
    outcome: { type: 'string', enum: ['CONTINUE_HOLD', 'RETURN_TO_VENDOR'] },
    reason: { type: 'string' },
  },
});

const ESCALATION_BODY = described({
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: {
    reason: { type: 'string' },
  },
});

const MAX_PAGE_SIZE_TEXT = /^\d+$/;

/** A query parameter is one string or absent; the contract has validated it against its schema, and a repeated one is not one. */
function filterOf(query: Record<string, unknown>): HeldItemFilter {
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
  const state = take('state');
  const size = take('page_size');
  const pageToken = take('page_token');
  return {
    ...(state === undefined ? {} : { state }),
    ...(size === undefined
      ? {}
      : { pageSize: MAX_PAGE_SIZE_TEXT.test(size) ? Number(size) : Number.NaN }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

/**
 * The held items of a hub and the decision on one (SLICE-008, Milestone D, S8.22; contract 5.130.0; D-08-11). Under `vendor.held_parcel.decide` at the item's **accountable hub**: the service tells an item of another hub
 * (`PERMISSION_DENIED`, `AC-VSUSP-09`) from one that does not exist (`NOT_FOUND`), because the hold is visible to a hub's officer only for its own hub. **The escalation of an item** (S8.23, contract 5.132.0) is
 * Platform Admin's alone, under `vendor.held_parcel.escalate` (`AC-VSUSP-10`): hub Senior Ops, who holds the decision and not the escalation, is `PERMISSION_DENIED`.
 */
@Controller('vendor-suspension-holds')
export class VendorHeldItemsController {
  constructor(
    @Optional()
    @Inject(VENDOR_HELD_ITEMS_SERVICE)
    private readonly service: VendorHeldItemsService | undefined,
  ) {}

  private serving(operation: string): VendorHeldItemsService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Get()
  @ContractOperation('listVendorSuspensionHolds')
  @ApiQuery({
    name: 'state',
    required: false,
    schema: { type: 'string', enum: [...VENDOR_HOLD_STATES], default: 'HELD' },
  })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: HELD_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('vendor.held_parcel.decide', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<{ readonly items: readonly HeldItemView[]; readonly next_page_token: string | null }> {
    return this.serving('listVendorSuspensionHolds').list(
      authorized,
      correlation(),
      filterOf(query),
    );
  }

  @Get(':id')
  @ContractOperation('getVendorSuspensionHold')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: HELD_ITEM_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.NotFound, ErrorCode.PermissionDenied, ErrorCode.SessionInvalid)
  @RequiresPermission('vendor.held_parcel.decide', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async read(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<HeldItemView> {
    const item = await this.serving('getVendorSuspensionHold').get(authorized, correlation(), id);
    response.setHeader('ETag', item.version);
    return item;
  }

  @Post(':id/disposition')
  @HttpCode(200)
  @ContractOperation('decideHeldParcelDisposition')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: DISPOSITION_BODY })
  @ApiResponse({ status: 200, schema: HELD_ITEM_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.held_parcel.decide', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { outcome: string; reason: string },
    @Res({ passthrough: true }) response: Response,
  ): Promise<HeldItemView> {
    const item = await this.serving('decideHeldParcelDisposition').decide(
      authorized,
      correlation(),
      id,
      ifMatch,
      body,
    );
    response.setHeader('ETag', item.version);
    return item;
  }

  @Post(':id/escalate')
  @HttpCode(200)
  @ContractOperation('escalateHeldParcel')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: ESCALATION_BODY })
  @ApiResponse({ status: 200, schema: HELD_ITEM_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotificationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.held_parcel.escalate', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    // The escalation writes the envelopes of the vendor's and the recipient's notices (`vendor.held_parcel.escalated_*`, migration 0155), so the route carries the sub-ceiling of the operations that can cause an outbound text.
    providerInitiating: true,
  })
  async escalate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: { reason: string },
    @Res({ passthrough: true }) response: Response,
  ): Promise<HeldItemView> {
    const item = await this.serving('escalateHeldParcel').escalate(
      authorized,
      correlation(),
      id,
      ifMatch,
      body,
    );
    response.setHeader('ETag', item.version);
    return item;
  }
}
