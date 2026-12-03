import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { SESSION_STORE, type SessionStore } from '../platform/auth/ports/session-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorSuspensionService } from './vendor-suspension.service.js';

/** The injection token of the service of a vendor's suspension (SLICE-008, Milestone D), which its controller asks for. */
export const VENDOR_SUSPENSION_SERVICE = Symbol('VENDOR_SUSPENSION_SERVICE');

/** The service, built on the operation runner, the audit writer and the session store, and `undefined` where any is missing: an application composed without a database fails closed (`503`). */
export const vendorSuspensionProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_SUSPENSION_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      sessions: SessionStore | undefined,
      clock: Clock | undefined,
      metrics: Metrics | undefined,
    ): VendorSuspensionService | undefined =>
      runner === undefined || audit === undefined || sessions === undefined || clock === undefined
        ? undefined
        : new VendorSuspensionService({
            runner,
            audit,
            sessions,
            clock,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      { token: OPERATION_RUNNER, optional: true },
      { token: AUDIT_WRITER, optional: true },
      { token: SESSION_STORE, optional: true },
      { token: CLOCK, optional: true },
      { token: METRICS, optional: true },
    ],
  },
];
