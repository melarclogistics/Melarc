import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { SETUP_GRANT_STORE } from '../platform/auth/setup-grants/setup-grant-providers.js';
import type { SetupGrantStore } from '../platform/auth/setup-grants/setup-grant-store.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import type { AppConfig } from '../platform/config/load-config.js';
import { renderLink } from '../platform/config/origins.js';
import { APP_CONFIG } from '../platform/platform.tokens.js';
import { VendorOrganizations } from './vendor-organizations.service.js';

/** The injection token of the service of a vendor's application (SLICE-008 Milestone A), which its controller asks for. */
export const VENDOR_ORGANIZATIONS = Symbol('VENDOR_ORGANIZATIONS');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * The service, built on the operation runner, the idempotency store, the clock and the audit writer the platform provides, and `undefined` where any is missing: an
 * application composed without a database has none, and the operations fail closed (`503`). Nothing falls back to a stand-in that pretends to have made a vendor.
 * **The store of grants** (which queues the setup message) is optional: an application without key material reads and creates, and an approval fails closed (`503`). The link is
 * the Vendor origin's credential-setup route, with the token in the fragment.
 */
export const vendorOrganizationsProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_ORGANIZATIONS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      grants: SetupGrantStore | undefined,
      config: AppConfig,
      metrics: Metrics | undefined,
    ): VendorOrganizations | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new VendorOrganizations({
            runner,
            audit,
            idempotency,
            clock,
            ...(metrics === undefined ? {} : { metrics }),
            ...(grants === undefined
              ? {}
              : {
                  grants,
                  setupLink: (token: string) =>
                    renderLink(config.links.vendor.setupCredential, token),
                }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(SETUP_GRANT_STORE),
      APP_CONFIG,
      optional(METRICS),
    ],
  },
];
