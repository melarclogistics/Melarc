import type { FactoryProvider } from '@nestjs/common';

import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorOperationalEligibilityService } from './vendor-operational-eligibility.service.js';

/** The injection token of the service of the vendor's operational eligibility (SLICE-008, S8.17), which its controller asks for. */
export const VENDOR_OPERATIONAL_ELIGIBILITY_SERVICE = Symbol(
  'VENDOR_OPERATIONAL_ELIGIBILITY_SERVICE',
);

/** The service, built on the operation runner, and `undefined` where it is missing: an application composed without a database fails closed (`503`). */
export const vendorOperationalEligibilityProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_OPERATIONAL_ELIGIBILITY_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
    ): VendorOperationalEligibilityService | undefined =>
      runner === undefined ? undefined : new VendorOperationalEligibilityService({ runner }),
    inject: [{ token: OPERATION_RUNNER, optional: true }],
  },
];
