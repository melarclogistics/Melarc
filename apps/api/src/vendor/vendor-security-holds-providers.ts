import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorSecurityHoldsService } from './vendor-security-holds.service.js';

/** The injection token of the service of the vendor-level security holds (SLICE-008, Milestone D, S8.26), which its controller asks for. */
export const VENDOR_SECURITY_HOLDS_SERVICE = Symbol('VENDOR_SECURITY_HOLDS_SERVICE');

/** The service, built on the operation runner, the audit writer, the idempotency store and the clock, and `undefined` where any is missing: an application composed without a database fails closed (`503`). */
export const vendorSecurityHoldsProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_SECURITY_HOLDS_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): VendorSecurityHoldsService | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new VendorSecurityHoldsService({ runner, audit, idempotency, clock }),
    inject: [
      { token: OPERATION_RUNNER, optional: true },
      { token: AUDIT_WRITER, optional: true },
      { token: IDEMPOTENCY_STORE, optional: true },
      { token: CLOCK, optional: true },
    ],
  },
];
