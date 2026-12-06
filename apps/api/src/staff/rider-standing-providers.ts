import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { SESSION_STORE, type SessionStore } from '../platform/auth/ports/session-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { RiderStanding } from './rider-standing.service.js';

/** The injection token of the service of the four acts of a rider's standing (SLICE-009, Milestone B, S9.15 to S9.17), which their controller asks for. */
export const RIDER_STANDING = Symbol('RIDER_STANDING');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the runner, the audit writer and the session store the platform provides, and `undefined` where any is missing: an application composed without a database has no runner, so it has no service, and the four operations fail
 * closed (`503`). Nothing falls back to a stand-in that pretends to have suspended or offboarded a rider, or to have ended a session. It issues no grant and queues no message.
 * The metrics registry is optional (S9.33): an application composed with none counts nothing and decides as it always did.
 */
export const riderStandingProviders: readonly FactoryProvider[] = [
  {
    provide: RIDER_STANDING,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      sessions: SessionStore | undefined,
      metrics: Metrics | undefined,
    ): RiderStanding | undefined =>
      runner === undefined || audit === undefined || sessions === undefined
        ? undefined
        : new RiderStanding({
            runner,
            audit,
            sessions,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(SESSION_STORE),
      optional(METRICS),
    ],
  },
];
