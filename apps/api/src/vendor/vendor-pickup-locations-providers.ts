import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorPickupLocationsService } from './vendor-pickup-locations.service.js';

/** The injection token of the service of the saved locations (the read of S1.14 and the four acts of SLICE-008 Milestone B), which its controller asks for. */
export const VENDOR_PICKUP_LOCATIONS_SERVICE = Symbol('VENDOR_PICKUP_LOCATIONS_SERVICE');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the operation runner, the audit writer, the idempotency store and the clock the platform provides, and `undefined` where any is missing: an application composed without a
 * database has none, and the five operations then fail closed (`503`).
 */
export const vendorPickupLocationsProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_PICKUP_LOCATIONS_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): VendorPickupLocationsService | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new VendorPickupLocationsService({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
];
