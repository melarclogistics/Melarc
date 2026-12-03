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
  Res,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { VENDOR_ORGANIZATION_STATUSES } from '../platform/auth/vendor/vendor-vocabulary.js';
import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { ETAG_HEADERS, MAX_PAGE_SIZE, MAX_SEARCH_LENGTH } from '../staff/staff-identity-schemas.js';
import { VENDOR_ORGANIZATIONS } from './vendor-organizations-providers.js';
import type {
  CreateVendorOrganizationRequest,
  DecideVendorOrganizationRequest,
  VendorOrganizationFilter,
  VendorOrganizations,
} from './vendor-organizations.service.js';
import {
  IDEMPOTENCY_KEY_SCHEMA,
  IF_MATCH_SCHEMA,
  VENDOR_ORGANIZATION_CREATE_BODY,
  VENDOR_ORGANIZATION_DECISION_BODY,
  VENDOR_ORGANIZATION_PAGE_SCHEMA,
  VENDOR_ORGANIZATION_SCHEMA,
} from './vendor-organization-schemas.js';
import type { VendorOrganizationView } from './vendor-organization-view.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/** A query parameter is one string or absent; the contract has validated it against its schema, and a repeated one is not one. */
function filterOf(query: Record<string, unknown>): VendorOrganizationFilter {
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
  const status = take('operational_status');
  const hubId = take('hub_id');
  const q = take('q');
  const size = take('page_size');
  const pageToken = take('page_token');
  return {
    ...(status === undefined ? {} : { status }),
    ...(hubId === undefined ? {} : { hubId }),
    ...(q === undefined ? {} : { q }),
    ...(size === undefined ? {} : { pageSize: /^\d+$/.test(size) ? Number(size) : Number.NaN }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

/**
 * `POST /vendor-organizations`, `GET /vendor-organizations`, `GET /vendor-organizations/{id}` and `POST /vendor-organizations/{id}/decision` (SLICE-008 Milestone A,
 * S8.9 to S8.11).
 *
 * - **`createVendorOrganization`** (`vendor.organization.create`), the maker's act: an Ops Portal operation of a browser session with its synchronizer token, counted as the person
 *   acting. It takes an `Idempotency-Key` and answers the new application, which waits for an approver and grants nothing; the schema has no member for a secret, a status or a
 *   delivery channel, and says that each of the business contact and the setup-link channel needs a member.
 * - **`listVendorOrganizations` and `getVendorOrganization`** (`vendor.read`, at the caller's scope; no new key, and reading an application is not deciding it): safe reads of a
 *   browser session. The record names itself by its path: whether the caller can see it is decided before the request is validated, `HUB_SCOPE_VIOLATION` by the scope probe (the
 *   organisation's own hub) or `NOT_FOUND`. The record answers its own `ETag`, which the decision takes as `If-Match`.
 *
 * - **`decideVendorOrganization`** (`vendor.organization.approve`), the checker's act: it names the application in the path (the scope is told by the service, because the organisation's read policy names no hub: an
 *   application of a hub the grant does not reach is `PERMISSION_DENIED`, `AC-VENDOR-13`, and one that does not exist is `NOT_FOUND`), takes the `If-Match` of the record's read and answers the application as it now stands.
 *
 * Where the application is composed without what the service needs, each fails closed (`503`).
 */
@Controller('vendor-organizations')
export class VendorOrganizationsController {
  constructor(
    @Optional()
    @Inject(VENDOR_ORGANIZATIONS)
    private readonly service: VendorOrganizations | undefined,
  ) {}

  @Get()
  @ContractOperation('listVendorOrganizations')
  @ApiQuery({
    name: 'operational_status',
    required: false,
    schema: { type: 'string', enum: [...VENDOR_ORGANIZATION_STATUSES] },
  })
  @ApiQuery({ name: 'hub_id', required: false, schema: { type: 'string', format: 'uuid' } })
  @ApiQuery({
    name: 'q',
    required: false,
    schema: { type: 'string', maxLength: MAX_SEARCH_LENGTH },
  })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: 25 },
  })
  @ApiQuery({ name: 'page_token', required: false, schema: { type: 'string' } })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_PAGE_SCHEMA })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(ErrorCode.PermissionDenied, ErrorCode.SessionInvalid, ErrorCode.ValidationFailed)
  @RequiresPermission('vendor.read', { surfaces: ['OPS_PORTAL'], activity: 'qualifying' })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Query() query: Record<string, unknown>,
  ): Promise<{
    readonly items: readonly VendorOrganizationView[];
    readonly next_page_token: string | null;
  }> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('listVendorOrganizations'));
    }
    return this.service.list(authorized, correlation(), filterOf(query));
  }

  @Get(':id')
  @ContractOperation('getVendorOrganization')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
  )
  @RequiresPermission('vendor.read', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'vendor_organization', param: 'id' },
  })
  async getOne(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorOrganizationView> {
    if (this.service === undefined) throw new OperationUnavailableError('getVendorOrganization');
    const read = await this.service.get(authorized, correlation(), id);
    response.setHeader('ETag', read.etag);
    return read.organization;
  }

  @Post(':id/decision')
  @HttpCode(200)
  @ContractOperation('decideVendorOrganization')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: VENDOR_ORGANIZATION_DECISION_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CredentialDeliveryFailed,
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SelfApprovalForbidden,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.organization.approve', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
    record: { entity: 'vendor_organization', param: 'id' },
  })
  async decide(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: DecideVendorOrganizationRequest,
  ): Promise<VendorOrganizationView> {
    if (this.service === undefined) throw new OperationUnavailableError('decideVendorOrganization');
    const decided = await this.service.decide(authorized, correlation(), id, ifMatch, body);
    return decided.organization;
  }

  @Post()
  @HttpCode(200)
  @ContractOperation('createVendorOrganization')
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: VENDOR_ORGANIZATION_CREATE_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.HubScopeViolation,
    ErrorCode.IdempotencyKeyConflict,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.organization.create', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  async create(
    @Authorized() authorized: AuthorizedRequest,
    @Body() body: CreateVendorOrganizationRequest,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
  ): Promise<VendorOrganizationView> {
    if (this.service === undefined) throw new OperationUnavailableError('createVendorOrganization');
    const made = await this.service.create(authorized, correlation(), {
      body,
      idempotencyKey,
      fingerprint: fingerprintOfRequest(request, 'createVendorOrganization'),
    });
    return made.organization;
  }
}
