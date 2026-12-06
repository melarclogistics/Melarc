import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { ReasonValidator } from '../platform/settings/reason-validator.js';
import { RiderOnboarding } from './rider-onboarding.service.js';

/** The injection token of the service of the two operations that make and settle a rider (SLICE-009, S9.6 and S9.7), which their controller asks for. */
export const RIDER_ONBOARDING = Symbol('RIDER_ONBOARDING');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the runner, the idempotency store, the clock and the audit writer the platform provides, and `undefined` where any is missing: an application composed without a database has no runner, so it has no
 * service, and the two operations fail closed (`503`). Nothing falls back to a stand-in that pretends to have made or approved a rider. It issues no grant and queues no message, so it needs no store of grants and no delivery queue.
 * The metrics registry is optional (S9.33): an application composed with none counts nothing and decides as it always did.
 */
export const riderOnboardingProviders: readonly FactoryProvider[] = [
  {
    provide: RIDER_ONBOARDING,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      metrics: Metrics | undefined,
    ): RiderOnboarding | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new RiderOnboarding({
            runner,
            audit,
            idempotency,
            clock,
            reasons: new ReasonValidator(),
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(METRICS),
    ],
  },
];
