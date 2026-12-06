import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { SESSION_STORE, type SessionStore } from '../platform/auth/ports/session-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { ReasonValidator } from '../platform/settings/reason-validator.js';
import { BundleChanges } from './bundle-change.service.js';

/** The injection token of the service of a staff member's bundle change (SLICE-009, Milestone D, S9.28), which its controller asks for. */
export const BUNDLE_CHANGES = Symbol('BUNDLE_CHANGES');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the runner, the audit writer and the session store the platform provides, and `undefined` where any is missing: an application composed without a database or an audit writer fails closed (`503`). Nothing falls back to a stand-in that pretends to have proposed, decided
 * or read a change, or to have ended a session. It issues no grant, sends no message and edits no bundle's contents (D-09-10, held). The metrics registry is optional (S9.33): an application composed with none counts nothing
 * and decides as it always did.
 */
export const bundleChangeProviders: readonly FactoryProvider[] = [
  {
    provide: BUNDLE_CHANGES,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      sessions: SessionStore | undefined,
      metrics: Metrics | undefined,
    ): BundleChanges | undefined =>
      runner === undefined || audit === undefined || sessions === undefined
        ? undefined
        : new BundleChanges({
            runner,
            audit,
            sessions,
            reasons: new ReasonValidator(),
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
