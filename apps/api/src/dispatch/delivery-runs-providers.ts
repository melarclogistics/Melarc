import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import { ReasonValidator } from '../platform/settings/reason-validator.js';
import { DeliveryRunApprovals } from './delivery-run-approval.service.js';
import { DeliveryRunEdits } from './delivery-run-edits.service.js';
import { DeliveryRunPlanning } from './delivery-run-planning.service.js';
import { DeliveryRunReceipts } from './delivery-run-receipts.service.js';
import { DeliveryRunRecovery } from './delivery-run-recovery.service.js';
import { DeliveryRunStarts } from './delivery-run-start.service.js';
import { DeliveryRunReads } from './delivery-run-reads.service.js';
import { RiderReadiness } from './rider-readiness.service.js';
import { NO_ROUTE_SUGGESTION } from './route-suggestion.port.js';

/** The injection tokens of the draft run's two services (SLICE-002, task C1), which their controller asks for. */
export const DELIVERY_RUN_READS = Symbol('DELIVERY_RUN_READS');
export const DELIVERY_RUN_PLANNING = Symbol('DELIVERY_RUN_PLANNING');
/** The service of a draft's changes (task C2). */
export const DELIVERY_RUN_EDITS = Symbol('DELIVERY_RUN_EDITS');
/** The service of the load’s approval and its withdrawal (task D1). */
export const DELIVERY_RUN_APPROVALS = Symbol('DELIVERY_RUN_APPROVALS');
/** The service of the receipt of an approved load, by its rider or on its behalf (task D2). */
export const DELIVERY_RUN_RECEIPTS = Symbol('DELIVERY_RUN_RECEIPTS');
/** The service of the recovery of a load: the rider's report, Ops's resolution and the recall (task D2 part 2). */
export const DELIVERY_RUN_RECOVERY = Symbol('DELIVERY_RUN_RECOVERY');
/** The service of the rider's start of a received run (task D3). */
export const DELIVERY_RUN_STARTS = Symbol('DELIVERY_RUN_STARTS');
/** The service of a rider's day (task C4): the check-in, the motorcycle and its reports. */
export const RIDER_READINESS = Symbol('RIDER_READINESS');

const optional = (token: symbol) => ({ token, optional: true });

/**
 * Each service on the platform's operation runner, audit writer and (for the changes) idempotency store and clock, and `undefined` where any is
 * missing: an application composed without a database has none, and the operations fail closed (`503`). The route suggestion is the inert adapter.
 */
export const deliveryRunsProviders: readonly FactoryProvider[] = [
  {
    provide: DELIVERY_RUN_READS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): DeliveryRunReads | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new DeliveryRunReads({ runner, audit, suggestions: NO_ROUTE_SUGGESTION }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: DELIVERY_RUN_PLANNING,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): DeliveryRunPlanning | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new DeliveryRunPlanning({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    provide: DELIVERY_RUN_APPROVALS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      metrics: Metrics | undefined,
    ): DeliveryRunApprovals | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new DeliveryRunApprovals({
            runner,
            audit,
            idempotency,
            clock,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(METRICS),
    ],
  },
  {
    provide: DELIVERY_RUN_RECEIPTS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      metrics: Metrics | undefined,
    ): DeliveryRunReceipts | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new DeliveryRunReceipts({
            runner,
            audit,
            idempotency,
            clock,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(METRICS),
    ],
  },
  {
    provide: DELIVERY_RUN_RECOVERY,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      metrics: Metrics | undefined,
    ): DeliveryRunRecovery | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new DeliveryRunRecovery({
            runner,
            audit,
            idempotency,
            clock,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(METRICS),
    ],
  },
  {
    provide: DELIVERY_RUN_STARTS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): DeliveryRunStarts | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new DeliveryRunStarts({ runner, audit }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: DELIVERY_RUN_EDITS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): DeliveryRunEdits | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new DeliveryRunEdits({
            runner,
            audit,
            idempotency,
            clock,
            reasons: new ReasonValidator(),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    provide: RIDER_READINESS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): RiderReadiness | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new RiderReadiness({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
];
