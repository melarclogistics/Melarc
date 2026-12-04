import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorAllowanceService } from './vendor-allowance.service.js';

/** The injection token of the service of the account allowance (SLICE-008, S8.18), which its controller asks for. */
export const VENDOR_ALLOWANCE_SERVICE = Symbol('VENDOR_ALLOWANCE_SERVICE');

/** The service, built on the operation runner and the audit writer, and `undefined` where either is missing: an application composed without a database fails closed (`503`). */
export const vendorAllowanceProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_ALLOWANCE_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      metrics: Metrics | undefined,
    ): VendorAllowanceService | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new VendorAllowanceService({
            runner,
            audit,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      { token: OPERATION_RUNNER, optional: true },
      { token: AUDIT_WRITER, optional: true },
      { token: METRICS, optional: true },
    ],
  },
];
