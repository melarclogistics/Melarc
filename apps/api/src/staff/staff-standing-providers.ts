import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { SESSION_STORE, type SessionStore } from '../platform/auth/ports/session-store.port.js';
import { TRUSTED_BROWSER_STORE } from '../platform/auth/trusted-browsers/trusted-browser-providers.js';
import type { TrustedBrowserStore } from '../platform/auth/trusted-browsers/trusted-browser-store.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { StaffStanding } from './staff-standing.service.js';

/** The injection token of the service of the three acts of a staff member's standing (SLICE-009, Milestone C, S9.22 and S9.23), which their controller asks for. */
export const STAFF_STANDING = Symbol('STAFF_STANDING');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the runner, the audit writer, the session store and the trusted browser store the platform provides, and `undefined` where any is missing: an application composed without a database has no runner, so it has no service, and the three operations
 * fail closed (`503`). Nothing falls back to a stand-in that pretends to have suspended or offboarded a person, or to have ended a session or a browser. It issues no grant and queues no message.
 * The metrics registry is optional (S9.33): an application composed with none counts nothing and decides as it always did.
 */
export const staffStandingProviders: readonly FactoryProvider[] = [
  {
    provide: STAFF_STANDING,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      sessions: SessionStore | undefined,
      browsers: TrustedBrowserStore | undefined,
      metrics: Metrics | undefined,
    ): StaffStanding | undefined =>
      runner === undefined ||
      audit === undefined ||
      sessions === undefined ||
      browsers === undefined
        ? undefined
        : new StaffStanding({
            runner,
            audit,
            sessions,
            browsers,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(SESSION_STORE),
      optional(TRUSTED_BROWSER_STORE),
      optional(METRICS),
    ],
  },
];
