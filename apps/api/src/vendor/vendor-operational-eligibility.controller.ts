import { randomUUID } from 'node:crypto';

import { Controller, Get, Inject, Optional, Param } from '@nestjs/common';
import { ApiParam, ApiResponse } from '@nestjs/swagger';

import { Authorized } from '../platform/authorization/authorized-operation.decorator.js';
import type { AuthorizedRequest } from '../platform/authorization/authorized-request.js';
import { OperationUnavailableError } from '../platform/authorization/operation-unavailable-error.js';
import { ContractOperation } from '../platform/contract/contract-operation.js';
import { ErrorCode } from '../platform/http/error-codes.js';
import { currentRequestContext } from '../platform/logging/request-context.js';
import { DescribeErrors } from '../platform/openapi/described-errors.js';
import { described } from '../platform/openapi/described-schema.js';
import { DescribeSecurity } from '../platform/openapi/operation-statements.js';
import { RequiresPermission } from '../platform/routes/access-declaration.js';
import { VENDOR_OPERATIONAL_ELIGIBILITY_SERVICE } from './vendor-operational-eligibility-providers.js';
import type { VendorOperationalEligibilityView } from './vendor-operational-eligibility.js';
import type { VendorOperationalEligibilityService } from './vendor-operational-eligibility.service.js';

const correlation = (): string => currentRequestContext()?.requestId ?? randomUUID();

const ELIGIBILITY_SCHEMA = described({
  type: 'object',
  required: ['vendorOrganizationId', 'mayCreatePickup', 'requiresPrepayment', 'effectiveAt'],
  properties: {
    vendorOrganizationId: { type: 'string', format: 'uuid' },
    mayCreatePickup: { type: 'boolean' },
    // The three optional members of the contract are not answered yet: they have no source until the suspension milestone (a security or risk hold is the fourth condition).
    mayConfirmVendorPaidOrder: { type: 'boolean' },
    requiresPrepayment: { type: 'boolean' },
    recipientPaidOrdersAllowed: { type: 'boolean' },
    restrictionCategory: { type: ['string', 'null'] },
    effectiveAt: { type: 'string', format: 'date-time' },
  },
});

/**
 * `getVendorOperationalEligibility` (SLICE-008, S8.17): the safe operational yes/no for a vendor, **derived at read time and kept nowhere**. It names the organisation in the path; whether the
 * caller's hubs reach it is told before the request is validated (`HUB_SCOPE_VIOLATION` by the scope probe) or by the service (`NOT_FOUND`).
 */
@Controller('vendors')
export class VendorOperationalEligibilityController {
  constructor(
    @Optional()
    @Inject(VENDOR_OPERATIONAL_ELIGIBILITY_SERVICE)
    private readonly service: VendorOperationalEligibilityService | undefined,
  ) {}

  @Get(':id/operational-eligibility')
  @ContractOperation('getVendorOperationalEligibility')
  @ApiParam({ name: 'id', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, schema: ELIGIBILITY_SCHEMA })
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
  get(
    @Authorized() authorized: AuthorizedRequest,
    @Param('id') id: string,
  ): Promise<VendorOperationalEligibilityView> {
    if (this.service === undefined) {
      return Promise.reject(new OperationUnavailableError('getVendorOperationalEligibility'));
    }
    return this.service.get(authorized, correlation(), id);
  }
}
