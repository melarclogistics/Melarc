import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { HoldingArea } from './holding.service.js';

/** The injection token of the service of the holding area (SLICE-002, tasks B9, B2 and B3), which its controller asks for. */
export const HOLDING_AREA_SERVICE = Symbol('HOLDING_AREA_SERVICE');

const optional = (token: symbol) => ({ token, optional: true });

/** The service, built on the runner, the audit writer and the idempotency store: any missing and the operations fail closed (`503`). */
export const holdingProviders: readonly FactoryProvider[] = [
  {
    provide: HOLDING_AREA_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      metrics: Metrics | undefined,
    ): HoldingArea | undefined =>
      runner === undefined || audit === undefined || idempotency === undefined
        ? undefined
        : new HoldingArea({
            runner,
            audit,
            idempotency,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(METRICS),
    ],
  },
];
