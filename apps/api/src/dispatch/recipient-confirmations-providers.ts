import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import { DatabaseService } from '../platform/database/database.service.js';
import { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { RecipientConfirmationsService } from './recipient-confirmations.service.js';

/** The injection token of the service of the recipient's call (SLICE-002, task B1), which its controller asks for. */
export const RECIPIENT_CONFIRMATIONS_SERVICE = Symbol('RECIPIENT_CONFIRMATIONS_SERVICE');

const optional = (token: symbol | typeof DatabaseService) => ({ token, optional: true });

/**
 * The service, built on the operation runner, the audit writer and the idempotency store the platform provides, and `undefined` where any is
 * missing: an application composed without a database has none, and the operations fail closed (`503`).
 */
export const recipientConfirmationsProviders: readonly FactoryProvider[] = [
  {
    provide: RECIPIENT_CONFIRMATIONS_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      database: DatabaseService | undefined,
      metrics: Metrics | undefined,
    ): RecipientConfirmationsService | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      database === undefined
        ? undefined
        : new RecipientConfirmationsService({
            runner,
            audit,
            idempotency,
            configuration: new ConfigurationReader(database),
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(DatabaseService),
      optional(METRICS),
    ],
  },
];
