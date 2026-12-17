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
  ORDER_CONTACT_CREATE_BODY,
  ORDER_CONTACT_CREATED_SCHEMA,
  ORDER_CONTACT_LIST_SCHEMA,
  ORDER_CONTACT_SCHEMA,
} from './order-contact-schemas.js';
import { ORDER_CONTACTS_SERVICE } from './order-contacts-providers.js';
import type {
  OrderContactBody,
  OrderContactCreated,
  OrderContactList,
  OrderContacts,
  OrderContactView,
} from './order-contacts.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();
const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;

/**
 * The contacts of a parcel (SLICE-002, task B7; D-02-47): `addOrderContact` and `listOrderContacts` for an officer of the parcel's hub or the rider that holds its call, and `endOrderContact` for an
 * officer. On the table and the functions of migration 0218. **A contact redirects nothing**: the delivery code goes to the recorded recipient number alone.
 */
@Controller()
export class OrderContactsController {
  constructor(
    @Optional() @Inject(ORDER_CONTACTS_SERVICE) private readonly service: OrderContacts | undefined,
  ) {}

  @Post('orders/:id/contacts')
  @ContractOperation('addOrderContact')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: ORDER_CONTACT_CREATE_BODY })
  @ApiResponse({ status: 201, schema: ORDER_CONTACT_CREATED_SCHEMA })
  @DescribeServers(RIDER_SERVERS)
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
    surfaces: ['OPS_PORTAL', 'RIDER_ANDROID'],
    activity: 'qualifying',
  })
  add(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: OrderContactBody,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<OrderContactCreated> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('addOrderContact'));
    }
    return this.service.add(authorized, correlation(), id, {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'addOrderContact'),
    });
  }

  @Get('orders/:id/contacts')
  @ContractOperation('listOrderContacts')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiQuery({ name: 'delivery_date', required: false, schema: { type: 'string', format: 'date' } })
  @ApiResponse({ status: 200, schema: ORDER_CONTACT_LIST_SCHEMA })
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
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<OrderContactList> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('listOrderContacts'));
    }
    const date = query.delivery_date;
    if (date !== undefined && typeof date !== 'string') {
      throw new ApiException(ErrorCode.ValidationFailed, 400, 'The request is not valid', {
        violations: [{ in: 'query', pointer: '/delivery_date', rule: 'type' }],
      });
    }
    return this.service.list(authorized, correlation(), id, date);
  }

  @Post('orders/:id/contacts/:contact_id/confirm')
  @HttpCode(200)
  @ContractOperation('confirmOrderContact')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiParam({ name: 'contact_id', schema: UUID_SCHEMA })
  @ApiResponse({ status: 200, schema: ORDER_CONTACT_SCHEMA })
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
  confirm(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Param('contact_id') contactId: string,
  ): Promise<OrderContactView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('confirmOrderContact'));
    }
    return this.service.confirm(authorized, correlation(), id, contactId);
  }

  @Post('orders/:id/contacts/:contact_id/end')
  @HttpCode(200)
  @ContractOperation('endOrderContact')
  @ApiParam({ name: 'id', schema: UUID_SCHEMA })
  @ApiParam({ name: 'contact_id', schema: UUID_SCHEMA })
  @ApiResponse({ status: 200, schema: ORDER_CONTACT_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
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
  end(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Param('contact_id') contactId: string,
  ): Promise<OrderContactView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('endOrderContact'));
    }
    return this.service.end(authorized, correlation(), id, contactId);
  }
}
