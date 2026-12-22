import type { FactoryProvider } from '@nestjs/common';

import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { OrderContacts } from './order-contacts.service.js';

/** The injection token of the service of a parcel's contacts (SLICE-002, task B7), which its controller asks for. */
export const ORDER_CONTACTS_SERVICE = Symbol('ORDER_CONTACTS_SERVICE');

const optional = (token: symbol) => ({ token, optional: true });

/** The service, built on the operation runner, the idempotency store and the clock the platform provides, and `undefined` where any is missing: the operations fail closed (`503`). */
export const orderContactsProviders: readonly FactoryProvider[] = [
  {
    provide: ORDER_CONTACTS_SERVICE,
    useFactory: (
      runner: OperationRunner | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): OrderContacts | undefined =>
      runner === undefined || idempotency === undefined || clock === undefined
        ? undefined
        : new OrderContacts({ runner, idempotency, clock }),
    inject: [optional(OPERATION_RUNNER), optional(IDEMPOTENCY_STORE), optional(CLOCK)],
  },
];
