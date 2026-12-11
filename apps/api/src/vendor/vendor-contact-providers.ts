import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { VendorContactService } from './vendor-contact.service.js';

/** The injection token of the service that corrects a vendor's business contact (SLICE-008, D-08-15 (4)), which its controller asks for. */
export const VENDOR_CONTACT_SERVICE = Symbol('VENDOR_CONTACT_SERVICE');

/** The service, built on the operation runner and the audit writer, and `undefined` where either is missing: an application composed without a database fails closed (`503`). */
export const vendorContactProviders: readonly FactoryProvider[] = [
  {
    provide: VENDOR_CONTACT_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): VendorContactService | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new VendorContactService({ runner, audit }),
    inject: [
      { token: OPERATION_RUNNER, optional: true },
      { token: AUDIT_WRITER, optional: true },
    ],
  },
];
