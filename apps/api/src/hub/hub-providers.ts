import type { FactoryProvider } from '@nestjs/common';

import { AUDIT_WRITER, type AuditWriter } from '../platform/auth/ports/audit-writer.port.js';
import { CLOCK, type Clock } from '../platform/auth/ports/clock.port.js';
import { METRICS, type Metrics } from '../platform/auth/ports/metrics.port.js';
import {
  IDEMPOTENCY_STORE,
  type IdempotencyStore,
} from '../platform/auth/ports/idempotency-store.port.js';
import { OPERATION_RUNNER } from '../platform/authorization/authorization-providers.js';
import { DatabaseService } from '../platform/database/database.service.js';
import type { OperationRunner } from '../platform/authorization/operation-runner.js';
import {
  RUN_ACCESS,
  RUN_OFFICE_CLOSE,
  type RunAccess,
  type RunOfficeClose,
} from '../platform/domain-ports/run-access.port.js';
import { RUN_CUSTODY, type RunCustody } from '../platform/domain-ports/run-custody.port.js';
import { ConfigurationReader } from '../platform/settings/configuration-reader.js';
import { ReasonValidator } from '../platform/settings/reason-validator.js';
import { HubBlindCounts } from './blind-count.service.js';
import { HubHandoverRecords } from './hub-handover-record.service.js';
import { HubHandovers } from './hub-handover.service.js';
import { HubCheckIns } from './check-in.service.js';
import { HubIntakes } from './hub-intakes.service.js';
import { HubIntakeFindings } from './intake-findings.service.js';
import { HubItemization } from './itemization.service.js';
import { IntakeWorklist } from './intake-worklist.service.js';
import { HubOrderReads } from './order-reads.service.js';
import { OrderReversals } from './order-reversals.service.js';
import { OrderTermsChanges } from './order-terms-changes.service.js';
import { ParcelVendorWaits } from './parcel-vendor-wait.service.js';
import { PayerCorrections } from './payer-corrections.service.js';
import { ReceivingReads } from './receiving-reads.service.js';

/** The injection token of the service of the hub handover (S1.31), which its controller asks for. */
export const HUB_HANDOVERS = Symbol('HUB_HANDOVERS');

/** The injection token of the service of the close of a run in the hub's name (Stage 5, 1c; D-CL2), which its controller asks for. */
export const HUB_HANDOVER_RECORDS = Symbol('HUB_HANDOVER_RECORDS');

/** The injection token of the service of the receiving side's reads and lock (S1.32), which its controller asks for. */
export const HUB_INTAKES = Symbol('HUB_INTAKES');

/** The injection token of the service of the blind count (S1.33), which its controller asks for. */
export const HUB_BLIND_COUNTS = Symbol('HUB_BLIND_COUNTS');

/** The injection token of the service of the condition and the adjudication (S1.34), which its controller asks for. */
export const HUB_INTAKE_FINDINGS = Symbol('HUB_INTAKE_FINDINGS');

/** The injection token of the service of the receiving side's reads by run (Run D, S1.35b), which its controller asks for. */
export const HUB_RECEIVING_READS = Symbol('HUB_RECEIVING_READS');

/** The injection token of the service of the acts of the check-in (Run D, S1.35b), which its controller asks for. */
export const HUB_CHECK_INS = Symbol('HUB_CHECK_INS');

/** The injection token of the service of `itemizeOrder` (S1.36), which its controller asks for. */
export const HUB_ITEMIZATION = Symbol('HUB_ITEMIZATION');
export const HUB_ORDER_READS = Symbol('HUB_ORDER_READS');
export const HUB_PAYER_CORRECTIONS = Symbol('HUB_PAYER_CORRECTIONS');
/** The injection token of the change of where a confirmed order goes and of what it costs (S1.39g), which its controller asks for. */
export const HUB_ORDER_TERMS_CHANGES = Symbol('HUB_ORDER_TERMS_CHANGES');
/** The injection token of the parcel worklist and the closure assessment (Stage 7), which its controller asks for. */
export const HUB_INTAKE_WORKLIST = Symbol('HUB_INTAKE_WORKLIST');
/** The injection token of the reversal of an arrival (Stage 7), which its controller asks for. */
export const HUB_ORDER_REVERSALS = Symbol('HUB_ORDER_REVERSALS');
/** The injection token of the mark of a parcel the officer is waiting on the vendor's details for (Run G1, D-S7-12), which its controller asks for. */
export const HUB_PARCEL_VENDOR_WAITS = Symbol('HUB_PARCEL_VENDOR_WAITS');

const optional = (token: symbol | typeof DatabaseService) => ({ token, optional: true });

/**
 * The service of the hub handover, `undefined` where what it needs is missing: an application composed without a database has none, so it has no service, and the operation fails closed
 * (`503`). It needs the runner, the audit, the idempotency store of the retry, the clock for the identifiers of the intakes, and the two ports through which the `hub` domain reaches the
 * run (the `pickup` domain's answer: its stops, its version, its completion) and the custody of its parcels (the `fleet` domain's answer): `platform/domain-ports/`. **The `hub` domain
 * imports nothing of either.**
 */
export const hubProviders: readonly FactoryProvider[] = [
  {
    provide: HUB_HANDOVERS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      runs: RunAccess | undefined,
      custody: RunCustody,
      metrics: Metrics | undefined,
    ): HubHandovers | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined ||
      runs === undefined
        ? undefined
        : new HubHandovers({
            runner,
            audit,
            idempotency,
            clock,
            runs,
            custody,
            ...(metrics === undefined ? {} : { metrics }),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(RUN_ACCESS),
      RUN_CUSTODY,
      optional(METRICS),
    ],
  },
  {
    // The close of a run in the hub's name (Stage 5, 1c; D-CL2): what the hub handover needs, the office half of the run port and the catalogue of reasons.
    provide: HUB_HANDOVER_RECORDS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      runs: RunAccess | undefined,
      offices: RunOfficeClose | undefined,
      custody: RunCustody,
    ): HubHandoverRecords | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined ||
      runs === undefined ||
      offices === undefined
        ? undefined
        : new HubHandoverRecords({
            runner,
            audit,
            idempotency,
            clock,
            runs,
            offices,
            custody,
            reasons: new ReasonValidator(),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(RUN_ACCESS),
      optional(RUN_OFFICE_CLOSE),
      RUN_CUSTODY,
    ],
  },
  {
    provide: HUB_INTAKES,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): HubIntakes | undefined =>
      runner === undefined || audit === undefined ? undefined : new HubIntakes({ runner, audit }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: HUB_BLIND_COUNTS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
    ): HubBlindCounts | undefined =>
      runner === undefined || audit === undefined || idempotency === undefined
        ? undefined
        : new HubBlindCounts({ runner, audit, idempotency }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER), optional(IDEMPOTENCY_STORE)],
  },
  {
    provide: HUB_INTAKE_FINDINGS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): HubIntakeFindings | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new HubIntakeFindings({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    provide: HUB_RECEIVING_READS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): ReceivingReads | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new ReceivingReads({ runner, audit }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: HUB_ORDER_READS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): HubOrderReads | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new HubOrderReads({ runner, audit }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: HUB_INTAKE_WORKLIST,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
    ): IntakeWorklist | undefined =>
      runner === undefined || audit === undefined
        ? undefined
        : new IntakeWorklist({ runner, audit }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER)],
  },
  {
    provide: HUB_ORDER_REVERSALS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): OrderReversals | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new OrderReversals({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    provide: HUB_PARCEL_VENDOR_WAITS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      clock: Clock | undefined,
    ): ParcelVendorWaits | undefined =>
      runner === undefined || audit === undefined || clock === undefined
        ? undefined
        : new ParcelVendorWaits({ runner, audit, clock }),
    inject: [optional(OPERATION_RUNNER), optional(AUDIT_WRITER), optional(CLOCK)],
  },
  {
    provide: HUB_PAYER_CORRECTIONS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): PayerCorrections | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new PayerCorrections({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    // The change of the terms of a confirmed order needs the runner, the audit, the idempotency store, the clock (for the identifier) and the database (for the configuration read under the `configuration`
    // capability, as the itemization's is); any one missing and the operations fail closed (`503`).
    provide: HUB_ORDER_TERMS_CHANGES,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      database: DatabaseService | undefined,
    ): OrderTermsChanges | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined ||
      database === undefined
        ? undefined
        : new OrderTermsChanges({
            runner,
            audit,
            idempotency,
            clock,
            configuration: new ConfigurationReader(database),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(DatabaseService),
    ],
  },
  {
    provide: HUB_CHECK_INS,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
    ): HubCheckIns | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined
        ? undefined
        : new HubCheckIns({ runner, audit, idempotency, clock }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
    ],
  },
  {
    // The itemization needs the runner, the audit, the idempotency store, the clock (for the identifiers of the order and of its first commitment) and the database (for the configuration reader, which opens its own
    // read transaction under the `configuration` capability, as the booking's does); any one missing and the operation fails closed (`503`).
    provide: HUB_ITEMIZATION,
    useFactory: (
      runner: OperationRunner | undefined,
      audit: AuditWriter | undefined,
      idempotency: IdempotencyStore | undefined,
      clock: Clock | undefined,
      database: DatabaseService | undefined,
    ): HubItemization | undefined =>
      runner === undefined ||
      audit === undefined ||
      idempotency === undefined ||
      clock === undefined ||
      database === undefined
        ? undefined
        : new HubItemization({
            runner,
            audit,
            idempotency,
            clock,
            configuration: new ConfigurationReader(database),
          }),
    inject: [
      optional(OPERATION_RUNNER),
      optional(AUDIT_WRITER),
      optional(IDEMPOTENCY_STORE),
      optional(CLOCK),
      optional(DatabaseService),
    ],
  },
];
