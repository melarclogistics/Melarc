import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { DatabaseService } from '../platform/database/database.service.js';
import { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import { LocationChanges } from './location-changes.service.js';

/** The injection token of the service of a parcel's requested places (SLICE-002, task B5), which its controller asks for. */
export const LOCATION_CHANGES_SERVICE = Symbol('LOCATION_CHANGES_SERVICE');

const optional = (token: symbol | typeof DatabaseService) => ({ token, optional: true });

/** The service, built on the runner, the audit writer, the idempotency store and the database (for the hub's configuration): any missing and the operations fail closed (`503`). */
export const locationChangesProviders: readonly FactoryProvider[] = [
  {
    provide: LOCATION_CHANGES_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      database: DatabaseService | undefined,
    ): LocationChanges | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      database === undefined
        ? undefined
        : new LocationChanges({
            runner,
            audit,
            idempotency,
            configuration: new ConfigurationReader(database),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(DatabaseService),
    ],
  },
];
