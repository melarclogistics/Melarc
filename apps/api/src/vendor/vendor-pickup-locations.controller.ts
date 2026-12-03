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
  Patch,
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
import { ErrorCode } from '../platform/http/error-codes.js';
import { fingerprintOfRequest } from '../platform/http/request-fingerprint-input.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { ETAG_HEADERS } from '../staff/staff-identity-schemas.js';
import { IDEMPOTENCY_KEY_SCHEMA, IF_MATCH_SCHEMA } from './vendor-organization-schemas.js';
import { VENDOR_PICKUP_LOCATIONS_SERVICE } from './vendor-pickup-locations-providers.js';
import {
  VENDOR_PICKUP_LOCATION_CREATE_BODY,
  VENDOR_PICKUP_LOCATION_LIST,
  VENDOR_PICKUP_LOCATION_SCHEMA,
  VENDOR_PICKUP_LOCATION_UPDATE_BODY,
} from './vendor-pickup-location-schemas.js';
import type {
  LocationBody,
  VendorPickupLocationsService,
  VendorPickupLocationView,
} from './vendor-pickup-locations.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const SURFACES = ['OPS_PORTAL', 'VENDOR_PWA'] as const;

/**
 * The saved pickup locations of a vendor organisation (S1.14 the list; SLICE-008 Milestone B the four acts). All five require `vendor.pickup_location.manage` (a vendor on its own record, Ops at the
 * organisation's hub) and serve the Ops Portal and the Vendor app. The list and the creation name the organisation in the path: whether the caller can see it is decided before the request is
 * validated (`HUB_SCOPE_VIOLATION` for Ops by the scope probe, `NOT_FOUND` for everyone else). The three acts that name a location in the path are judged by the service, which tells another hub's
 * location from one that does not exist (`PERMISSION_DENIED` for Ops, `AC-VLOC-10`; `NOT_FOUND` for a vendor, as an id that matches nothing). Every change answers the location's new `version` as its `ETag`.
 */
@Controller()
export class VendorPickupLocationsController {
  constructor(
    @Optional()
    @Inject(VENDOR_PICKUP_LOCATIONS_SERVICE)
    private readonly service: VendorPickupLocationsService | undefined,
  ) {}

  private serving(operation: string): VendorPickupLocationsService {
    if (this.service === undefined) throw new OperationUnavailableError(operation);
    return this.service;
  }

  @Get('vendor-organizations/:id/pickup-locations')
  @ContractOperation('listVendorPickupLocations')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: VENDOR_PICKUP_LOCATION_LIST })
  @DescribeSecurity(['browserSession'])
  @DescribeErrors(
    ErrorCode.HubScopeViolation,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.pickup_location.manage', {
    surfaces: [...SURFACES],
    activity: 'qualifying',
    record: { entity: 'vendor_organization', param: 'id' },
  })
  list(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<{ readonly items: readonly VendorPickupLocationView[] }> {
    return this.serving('listVendorPickupLocations').list(authorized, correlation(), id);
  }

  @Post('vendor-organizations/:id/pickup-locations')
  @HttpCode(200)
  @ContractOperation('createVendorPickupLocation')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, schema: IDEMPOTENCY_KEY_SCHEMA })
  @ApiBody({ schema: VENDOR_PICKUP_LOCATION_CREATE_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_PICKUP_LOCATION_SCHEMA, headers: ETAG_HEADERS })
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
  @RequiresPermission('vendor.pickup_location.manage', {
    surfaces: [...SURFACES],
    activity: 'qualifying',
    record: { entity: 'vendor_organization', param: 'id' },
  })
  async create(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: { label: string; location: VendorPickupLocationView['location'] },
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorPickupLocationView> {
    const made = await this.serving('createVendorPickupLocation').create(
      authorized,
      correlation(),
      id,
      {
        body,
        idempotencyKey,
        fingerprint: fingerprintOfRequest(request, 'createVendorPickupLocation'),
      },
    );
    response.setHeader('ETag', made.version);
    return made;
  }

  @Patch('vendor-pickup-locations/:id')
  @ContractOperation('updateVendorPickupLocation')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: VENDOR_PICKUP_LOCATION_UPDATE_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_PICKUP_LOCATION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.pickup_location.manage', {
    surfaces: [...SURFACES],
    activity: 'qualifying',
  })
  async update(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Body() body: LocationBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorPickupLocationView> {
    const changed = await this.serving('updateVendorPickupLocation').update(
      authorized,
      correlation(),
      id,
      ifMatch,
      body,
    );
    response.setHeader('ETag', changed.version);
    return changed;
  }

  @Post('vendor-pickup-locations/:id/default')
  @HttpCode(200)
  @ContractOperation('setDefaultVendorPickupLocation')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiResponse({ status: 200, schema: VENDOR_PICKUP_LOCATION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
  )
  @RequiresPermission('vendor.pickup_location.manage', {
    surfaces: [...SURFACES],
    activity: 'qualifying',
  })
  async setDefault(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorPickupLocationView> {
    const changed = await this.serving('setDefaultVendorPickupLocation').setDefault(
      authorized,
      correlation(),
      id,
      ifMatch,
    );
    response.setHeader('ETag', changed.version);
    return changed;
  }

  @Post('vendor-pickup-locations/:id/deactivate')
  @HttpCode(200)
  @ContractOperation('deactivateVendorPickupLocation')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiResponse({ status: 200, schema: VENDOR_PICKUP_LOCATION_SCHEMA, headers: ETAG_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
  )
  @RequiresPermission('vendor.pickup_location.manage', {
    surfaces: [...SURFACES],
    activity: 'qualifying',
  })
  async deactivate(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VendorPickupLocationView> {
    const changed = await this.serving('deactivateVendorPickupLocation').deactivate(
      authorized,
      correlation(),
      id,
      ifMatch,
    );
    response.setHeader('ETag', changed.version);
    return changed;
  }
}
