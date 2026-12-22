import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { DeliveryCommitments } from './delivery-commitments.service.js';

/** The injection token of the service of an order's promise (SLICE-002, task B5), which its controller asks for. */
export const DELIVERY_COMMITMENTS_SERVICE = Symbol('DELIVERY_COMMITMENTS_SERVICE');

const optional = (token: symbol) => ({ token, optional: true });

/** The service, built on the operation runner, the audit writer and the idempotency store the platform provides, and `undefined` where any is missing: the operations fail closed (`503`). */
export const deliveryCommitmentsProviders: readonly FactoryProvider[] = [
  {
    provide: DELIVERY_COMMITMENTS_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
    ): DeliveryCommitments | undefined =>
      runner === undefined || audit === undefined || idempotency === undefined
        ? undefined
        : new DeliveryCommitments({ runner, audit, idempotency }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER), optional(IDEMPOTENCY_STORE)],
  },
];
