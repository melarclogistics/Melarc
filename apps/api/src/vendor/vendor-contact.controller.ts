import { randomUUID } from 'node:crypto';

import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Optional,
  Param,
  Patch,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiParam, ApiResponse } from '@nestjs/swagger';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { VENDOR_CONTACT_SERVICE } from './vendor-contact-providers.js';
import type {
  CorrectVendorContactRequest,
  VendorContactService,
} from './vendor-contact.service.js';
import {
  IF_MATCH_SCHEMA,
  VENDOR_CONTACT_CORRECTION_BODY,
  VENDOR_ORGANIZATION_SCHEMA,
} from './vendor-organization-schemas.js';
import type { VendorOrganizationView } from './vendor-organization-view.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

/**
 * The correction of a vendor's business contact (SLICE-008, D-08-15 (4); contract 5.152.0). It names the organisation in its path and takes its version (`If-Match`, from
 * `getVendorOrganization`); **the hub of the organisation is judged by the service**, so that an organisation of another hub is `PERMISSION_DENIED` and one that does not exist is
 * `NOT_FOUND`, as the suspension tells them.
 */
@Controller('vendor-organizations')
export class VendorContactController {
  constructor(
    @Optional()
    @Inject(VENDOR_CONTACT_SERVICE)
    private readonly service: VendorContactService | undefined,
  ) {}

  @Patch(':id/contact')
  @HttpCode(200)
  @ContractOperation('correctVendorContact')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiHeader({ name: 'If-Match', required: true, schema: IF_MATCH_SCHEMA })
  @ApiBody({ schema: VENDOR_CONTACT_CORRECTION_BODY })
  @ApiResponse({ status: 200, schema: VENDOR_ORGANIZATION_SCHEMA })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.NotFound,
    ErrorCode.PermissionDenied,
    ErrorCode.ReasonRequired,
    ErrorCode.SessionInvalid,
    ErrorCode.StateConflict,
    ErrorCode.ValidationFailed,
  )
  @RequiresPermission('vendor.contact.correct', {
    surfaces: ['OPS_PORTAL'],
    activity: 'qualifying',
  })
  correct(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: CorrectVendorContactRequest,
  ): Promise<VendorOrganizationView> {
    if (this.service === undefined) throw new OperationUnavailableError('correctVendorContact');
    return this.service.correct(authorized, correlation(), id, ifMatch, body);
  }
}
