import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DestinationStream, Logger } from 'pino';

import { SystemClock } from './platform/auth/clock/system.clock.adapter.js';
import { AesGcmSecretCipher } from './platform/auth/crypto/aes-gcm.secret-cipher.adapter.js';
import {
  SessionStandingCheck,
  sessionStandingGauges,
} from './platform/auth/identity-administration/session-standing-check.js';
import type { Clock } from './platform/auth/ports/clock.port.js';
import type { DeliveryProvider } from './platform/auth/ports/delivery-provider.port.js';
import type { DeliveryChannel } from './platform/auth/ports/delivery-queue.port.js';
import type { DeliveryAdapterConfig } from './platform/config/load-config.js';
import {
  NotificationSenderConfigurationError,
  composeCredentialSender,
  composeNotificationSender,
} from './notification-sender.js';
import { HandshakeCodes } from './platform/auth/crypto/handshake-codes.js';
import type { TextMessageSender } from './platform/auth/ports/text-message-sender.port.js';
import { createPool } from './platform/database/database.module.js';
import { DatabaseService } from './platform/database/database.service.js';
import { postgresConnectionSettings } from './platform/database/postgres-url.js';
import { PgStatementCanceller } from './platform/database/statement-canceller.js';
import {
  CAPTURE_CALL_TIMEOUT_MS,
  RETENTION_INTERVAL_MS,
  jobBudgetMsFor,
  leaseMsFor,
} from './platform/delivery/delivery-parameters.js';
import {
  FailureBackstop,
  failureBackstopTask,
} from './platform/delivery/backstop/failure-backstop.js';
import {
  DeliveryStateGauges,
  deliveryCaseGauges,
} from './platform/delivery/state-gauges/delivery-state-gauges.js';
import {
  DeliveryDayEnd,
  deliveryDayEndTask,
  textsUnjudgedGauges,
} from './platform/delivery/day-end/delivery-day-end.js';
import {
  unapprovedCredentialWordings,
  type CredentialWording,
} from './platform/delivery/credential-message-words.js';
import type {
  CeilingReached,
  DeliveryCeilingCounts,
} from './platform/delivery/delivery-ceiling.js';
import { PostgresDeliveryQueue } from './platform/delivery/postgres.delivery-queue.adapter.js';
import { RetentionCleanup } from './platform/delivery/retention/retention-cleanup.js';
import { retentionTask } from './platform/delivery/retention/retention-task.js';
import { AllowListedDeliveryProvider } from './platform/delivery/worker/allow-listed.delivery-provider.adapter.js';
import { CaptureDeliveryProvider } from './platform/delivery/worker/capture.delivery-provider.adapter.js';
import { CeilingDeliveryProvider } from './platform/delivery/worker/ceiling.delivery-provider.adapter.js';
import { CredentialDeliveryProvider } from './platform/delivery/worker/credential.delivery-provider.adapter.js';
import { FileCaptureSink } from './platform/delivery/worker/capture-sink.js';
import { parseAllowList } from './platform/delivery/worker/delivery-allow-list.js';
import {
  DeliveryWorker,
  workerNameFor,
  type StopReport,
} from './platform/delivery/worker/delivery-worker.js';
import {
  assertOutsideCheckout,
  assertPrivateDirectory,
  type PrivacyProbe,
} from './platform/delivery/worker/outside-checkout.js';
import {
  UNBUILT_REDEMPTION_READER,
  redemptionReaderOver,
  type RedemptionRecordReader,
} from './platform/delivery/worker/redemption-record-reader.js';
import { RecoveryRequestRedemptionReader } from './platform/delivery/worker/recovery-request-redemption-reader.js';
import { SetupGrantRedemptionReader } from './platform/delivery/worker/setup-grant-redemption-reader.js';
import { WorkerJobStore } from './platform/delivery/worker/worker-job-store.js';
import {
  assertWorkerConfigAccepted,
  type WorkerConfig,
} from './platform/delivery/worker/worker-config.js';
import { DISPOSAL_BOUND_MS } from './platform/execution/execution-parameters.js';
import { EvidenceSweep, evidenceSweepTask } from './platform/evidence/evidence-sweep.js';
import { ReadinessRegistry } from './platform/health/readiness.registry.js';
import {
  createLanePolicy,
  type NotificationSettings,
} from './platform/notifications/lane-policy.js';
import { NotificationLane } from './platform/notifications/notification-lane.js';
import {
  NOTIFICATION_LANE_INTERVAL_MS,
  notificationRunBudgetMs,
} from './platform/notifications/notification-parameters.js';
import {
  DatabaseNotificationSettings,
  DatabaseSettingsReader,
} from './platform/notifications/notification-settings.js';
import { NotificationStore } from './platform/notifications/notification-store.js';
import type { ShutdownOutcome } from './platform/lifecycle/graceful-shutdown.js';
import { ShutdownRegistry, type CloseReport } from './platform/lifecycle/shutdown.registry.js';
import { createServiceLogger } from './platform/logging/create-logger.js';
import { BoundedMetrics } from './platform/metrics/bounded.metrics.adapter.js';
import { labelPolicyFor } from './platform/metrics/metric-catalogue.js';
import { startProcessMetrics } from './platform/metrics/process-metrics.js';

/**
 * The composition root of the delivery worker process (S0.18): the one file that binds the production clock, the database
 * service, the cipher, the queue, the metrics registry and the delivery providers for it, as `app.module.ts` does for the API. It
 * is on the architecture test's list of composition-root files, so the worker's own logic (`platform/delivery/worker/`) imports no
 * adapter.
 *
 * The worker is its own process, and its only inbound listener is the optional private metrics endpoint (S0.68, off unless its port is
 * set). It holds the `credential_delivery` key and no other, connects as
 * `melarc_worker_runtime` and nothing else, and sends through the capture adapter or, since the Product Owner's order of 5 December 2026,
 * through the real providers: Hubtel for a text and Resend for an e-mail, for the credential channels and for the notification lane. A real
 * credential channel stands behind the words the owner approved, and, where they are configured, the guards of the controlled window (required in
 * Staging, optional in a local run: the owner's order of 5 December 2026, in development everything is open) and the ceiling on the credential messages
 * (optional); a worker whose configuration selects one without the words or the credentials does not start, with the setting named.
 */

export const WORKER_APPLICATION_NAME = 'melarc-delivery-worker';

/**
 * A credential channel selects a real provider, and the Product Owner has not approved the words of every message it carries: the worker does not
 * start. The message names the channel and the kinds and never a word of them. A real provider carries only approved words; approving them is the
 * owner's act (`credential-message-words.ts`).
 */
export class CredentialWordingNotApprovedError extends Error {
  constructor(
    readonly channel: DeliveryChannel,
    readonly kinds: readonly string[],
  ) {
    super(
      `DELIVERY_${channel}_ADAPTER selects a real provider, and the words of ${kinds.join(', ')} are not approved: the Product Owner approves them first.`,
    );
    this.name = 'CredentialWordingNotApprovedError';
  }
}

export interface ProviderDependencies {
  readonly clock: Clock;
  readonly captureDirectory: string | undefined;
  /** What a real provider is built from: its credentials, endpoint, time-out and the controlled window. */
  readonly config: WorkerConfig;
  /** The transport of the providers' clients; the platform's `fetch` by default. A test points it at a stand-in. */
  readonly fetch?: typeof fetch;
  /** The wordings a real credential provider may use: the platform's own by default. A test gives wordings the owner has approved, to see a message sent. */
  readonly wordings?: readonly CredentialWording[];
}

/** Builds the provider of one channel from its configuration. */
export type ProviderFactory = (
  channel: DeliveryChannel,
  adapter: DeliveryAdapterConfig,
  dependencies: ProviderDependencies,
) => DeliveryProvider;

/**
 * The capture adapter over the configured sink, or the real provider of the channel, made into a credential provider: Hubtel for a text and
 * Resend for an e-mail, behind the guards of the controlled window outside production, that composes the message from the words the owner approved
 * and the link the job holds. **A real provider is refused here until every message the channel carries has approved words**: the worker does not
 * start, rather than sending nothing for ever or sending a draft.
 */
export const defaultProviderFactory: ProviderFactory = (channel, adapter, dependencies) => {
  if (adapter.kind === 'provider') {
    const drafts = unapprovedCredentialWordings([channel], dependencies.wordings);
    if (drafts.length > 0) {
      throw new CredentialWordingNotApprovedError(channel, [
        ...new Set(drafts.map((wording) => wording.kind)),
      ]);
    }
    return new CredentialDeliveryProvider({
      channel,
      sender: composeCredentialSender(
        dependencies.config,
        dependencies.clock,
        channel,
        dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch },
      ),
      ...(dependencies.wordings === undefined ? {} : { wordings: dependencies.wordings }),
    });
  }
  if (dependencies.captureDirectory === undefined) {
    throw new NotificationSenderConfigurationError('DELIVERY_CAPTURE_DIRECTORY');
  }
  return new CaptureDeliveryProvider({
    sink: new FileCaptureSink(dependencies.captureDirectory),
    clock: dependencies.clock,
  });
};

/** What counts the credential messages of the day, and what is told when a message meets a ceiling. */
export interface ProviderCeiling {
  readonly counts: DeliveryCeilingCounts;
  readonly onReached?: (reached: CeilingReached) => void;
}

/**
 * One provider for each channel. A real provider is put behind the ceiling on the credential messages (OB-S1-71; the Product Owner's order of
 * 5 December 2026) when one is given, and behind the recipient allow-list when the controlled window is configured (DEPLOYMENT_AND_ENVIRONMENTS.md
 * §4.1: "enforced by the delivery adapter before any provider call"), the allow-list first: it is the cheaper refusal. The capture adapter reaches
 * nobody and is never put behind either. A caller that gives no ceiling (the smoke commands, which touch no database) sends through no ceiling.
 */
export function composeProviders(
  config: WorkerConfig,
  clock: Clock,
  factory: ProviderFactory = defaultProviderFactory,
  ceiling?: ProviderCeiling,
): Record<DeliveryChannel, DeliveryProvider> {
  const window = config.delivery.providerWindow;
  const allowed = window === undefined ? undefined : parseAllowList(window.allowList.join(','));
  const limits = config.delivery.credentialCeiling;
  const build = (channel: DeliveryChannel, adapter: DeliveryAdapterConfig): DeliveryProvider => {
    const provider = factory(channel, adapter, {
      clock,
      captureDirectory: config.delivery.captureDirectory,
      config,
    });
    if (adapter.kind !== 'provider') return provider;
    const counted =
      ceiling === undefined || limits === undefined
        ? provider
        : new CeilingDeliveryProvider({
            inner: provider,
            counts: ceiling.counts,
            limits,
            ...(ceiling.onReached === undefined ? {} : { onReached: ceiling.onReached }),
          });
    return allowed === undefined ? counted : new AllowListedDeliveryProvider(counted, allowed);
  };
  return { EMAIL: build('EMAIL', config.delivery.email), SMS: build('SMS', config.delivery.sms) };
}

/** The longest one call to each channel's provider may take: its setting, or the capture adapter's own bound. */
export function providerTimeouts(config: WorkerConfig): Record<DeliveryChannel, number> {
  const of = (adapter: DeliveryAdapterConfig): number =>
    adapter.kind === 'provider' ? adapter.timeoutMs : CAPTURE_CALL_TIMEOUT_MS;
  return { EMAIL: of(config.delivery.email), SMS: of(config.delivery.sms) };
}

/** The lease a claim asks for, from the longest call it must outlast, and the budget of the work under it. */
export function leaseFor(timeouts: Record<DeliveryChannel, number>): {
  readonly leaseMs: number;
  readonly jobBudgetMs: number;
} {
  const leaseMs = leaseMsFor(Math.max(timeouts.EMAIL, timeouts.SMS));
  return { leaseMs, jobBudgetMs: jobBudgetMsFor(leaseMs) };
}

/**
 * The worker's cipher: the `credential_delivery` key and no other, because each purpose has its own access policy (SECURITY_DESIGN.md
 * §14.9) and a worker that could open a TOTP seed or a saved answer would hold a power it has no use for, whatever its environment carried.
 */
export function workerCipher(config: WorkerConfig): AesGcmSecretCipher {
  return new AesGcmSecretCipher(config.keys, { serves: ['DELIVERY_PAYLOAD'] });
}

/** Clean only when everything was confirmed: no lease left that could not be given back, and every resource closed. */
export function shutdownOutcome(report: StopReport, closed: CloseReport): ShutdownOutcome {
  return report.unconfirmed === 0 &&
    closed.failed.length === 0 &&
    closed.stalled.length === 0 &&
    closed.unreached.length === 0
    ? 'clean'
    : 'forced';
}

export interface RuntimeOptions {
  /** Where the log goes: stdout by default. */
  readonly destination?: DestinationStream;
  /** Builds a provider; the capture adapter by default. A test gives one, to see what stands in front of it. */
  readonly providerFactory?: ProviderFactory;
  /**
   * How the worker reads a redemption record before it sends. By default the reader of setup grants (S0.29) and of recovery requests
   * (S0.50), over the worker's own database; a record of a kind it cannot read is not confirmed and its message is not sent. A test
   * gives one that answers, to see a message sent, or `UNBUILT_REDEMPTION_READER`, which confirms nothing: the worker then claims no
   * message at all.
   */
  readonly redemptionReader?: RedemptionRecordReader;
  /** The text-message sender of the notification lane; built from the configuration by default (`composeNotificationSender`). */
  readonly notificationSender?: TextMessageSender;
  /** What the notification lane reads of the settings (the switch and the day's limits); the platform settings of the database by default. */
  readonly notificationSettings?: NotificationSettings;
  /** How often the retention cleanup runs: `RETENTION_INTERVAL_MS` by default. A test gives a short one. */
  readonly retentionIntervalMs?: number;
  /** How often the sweep of abandoned evidence captures runs (S1.11): `EVIDENCE_SWEEP_INTERVAL_MS` by default. A test gives a short one. */
  readonly evidenceSweepIntervalMs?: number;
  /** How often the failure backstop looks for a failure left undecided: the configuration's `PICKUP_BACKSTOP_INTERVAL_MINUTES` by default. A test gives a short one. */
  readonly backstopIntervalMs?: number;
  /** How often the day-end lane looks for a draft whose day has ended: the configuration's `DELIVERY_DAY_END_INTERVAL_MINUTES` by default. A test gives a short one. */
  readonly dayEndIntervalMs?: number;
  /** Where to look for the checkout the sink must stay out of: the working directory and the application's own folder by default. */
  readonly startingPoints?: readonly string[];
  /** What the check that the sink's folder is private reads of the file system: the real one by default. A test gives its own. */
  readonly privacyProbe?: PrivacyProbe;
}

export interface DeliveryWorkerRuntime {
  readonly worker: DeliveryWorker;
  readonly logger: Logger;
  readonly metrics: BoundedMetrics;
  /**
   * Starts the private metrics endpoint when it is configured (S0.68), and nothing when it is not: the delivery counters, and the age of
   * the oldest due message read from the queue at each read. Closed with the other resources on shutdown.
   */
  startMetrics(): Promise<void>;
  /** Begins the lanes. */
  start(): void;
  /** Stops claiming, finishes or gives back what is in flight, and closes the pool, all inside the shutdown budget. */
  shutdown(): Promise<ShutdownOutcome>;
}

export function createDeliveryWorkerRuntime(
  config: WorkerConfig,
  options: RuntimeOptions = {},
): DeliveryWorkerRuntime {
  const clock = new SystemClock();
  // The environment's refusals hold for a configuration made by hand, as for the loader's: nothing is opened before they are judged.
  assertWorkerConfigAccepted(config);
  if (config.delivery.captureDirectory !== undefined) {
    assertOutsideCheckout(
      config.delivery.captureDirectory,
      options.startingPoints ?? [process.cwd(), dirname(fileURLToPath(import.meta.url))],
    );
    assertPrivateDirectory(config.delivery.captureDirectory, options.privacyProbe);
  }

  const logger = createServiceLogger({
    service: WORKER_APPLICATION_NAME,
    level: config.logLevel,
    appEnv: config.appEnv,
    ...(options.destination === undefined ? {} : { destination: options.destination }),
  });
  const timeouts = providerTimeouts(config);
  const { leaseMs, jobBudgetMs } = leaseFor(timeouts);

  const registry = new ShutdownRegistry();
  const { url, poolMax, deadlines } = config.database;
  const database = new DatabaseService(
    createPool({ url, poolMax, deadlines, applicationName: WORKER_APPLICATION_NAME }),
    logger,
    registry,
    new ReadinessRegistry(),
    {
      clock,
      poolMax,
      deadlines,
      canceller: new PgStatementCanceller(postgresConnectionSettings(url), {
        timeoutMilliseconds: DISPOSAL_BOUND_MS,
        clock,
      }),
    },
  );
  // The providers of the two credential channels: the capture adapter, or the real provider under the allow-list of the controlled window and the
  // ceiling on the credential messages (OB-S1-71), which counts what the providers took today in the job table, through the worker's own login. The
  // log says which ceiling was met and nothing else: no person, no address, no link.
  const providers = composeProviders(config, clock, options.providerFactory, {
    counts: new WorkerJobStore({ database, cipher: workerCipher(config), clock }),
    onReached: (reached) => {
      logger.warn(
        { ceiling: reached },
        'a credential message was not sent: a ceiling on the credential messages was reached',
      );
    },
  });
  // The worker reads a setup grant's standing (S0.29) and a recovery request's (S0.50) through its own database and its own capability.
  // A kind of record it does not know is not confirmed, so nothing is sent for it.
  const redemptionReader =
    options.redemptionReader ??
    redemptionReaderOver({
      SETUP_GRANT: new SetupGrantRedemptionReader({ database, clock }),
      RECOVERY_REQUEST: new RecoveryRequestRedemptionReader({ database, clock }),
    });
  const queue = new PostgresDeliveryQueue({ cipher: workerCipher(config), clock, work: database });
  const metrics = new BoundedMetrics({
    policy: labelPolicyFor(config.nodeEnv),
    clock,
    onDiagnostic: (diagnostic) => {
      logger.warn({ ...diagnostic }, 'metrics sample dropped');
    },
  });

  // The notification lane (S1.12): the relay of the outbox, the sending of the business texts and the network's word on them, in this
  // process and under the worker's own login, as one periodic task beside the lanes. Its sender reaches nobody (capture) or Hubtel behind
  // the guards of the controlled window; the wording a real provider may send is the approved wording only (`createLanePolicy`).
  const workerId = workerNameFor(hostname(), process.pid, randomBytes(4).toString('hex'));
  const notificationSms = config.delivery.notificationSms;
  // One answer for the two uses: a real provider is put behind the wording gate (only wording the owner approved is sent to it), and the
  // worker says so when it starts, so that an operator can read which mode the lane is in and a test can see the gate was composed.
  const smsReal = notificationSms.kind === 'provider';
  const emailReal = config.delivery.email.kind === 'provider';
  // The wording gate stands in front of a real provider on either of the lane's channels: the texts' (Hubtel) and the e-mails' (Resend).
  const realProvider = smsReal || emailReal;
  const notificationTimeoutMs = Math.max(
    notificationSms.kind === 'provider' ? notificationSms.timeoutMs : CAPTURE_CALL_TIMEOUT_MS,
    config.delivery.email.kind === 'provider'
      ? config.delivery.email.timeoutMs
      : CAPTURE_CALL_TIMEOUT_MS,
  );
  const notificationStore = new NotificationStore({ database, clock, workerId });
  // The same store answers the gauge of the metrics endpoint: the age of the oldest work that is due and not done.
  const notificationBacklog = notificationStore;
  const notificationLane = new NotificationLane({
    store: notificationStore,
    sender:
      options.notificationSender ??
      composeNotificationSender(config, clock, {
        ...(options.startingPoints === undefined ? {} : { startingPoints: options.startingPoints }),
        ...(options.privacyProbe === undefined ? {} : { privacyProbe: options.privacyProbe }),
      }),
    // An e-mail (SLICE-008, S8.23) is carried by the sender of its channel: the capture sender that reaches nobody, or Resend when the e-mail channel is
    // real. It is held back only where the lane's texts are real and no e-mail provider stands beside them.
    emailAvailable: !smsReal || emailReal,
    metrics,
    policy: createLanePolicy({
      realProvider,
      // The switch and the day's limits are the platform's settings, read through the lane's capability and kept for a few seconds. A
      // setting that is missing or unusable holds the texts back, and the log names the key.
      settings:
        options.notificationSettings ??
        new DatabaseNotificationSettings({
          reader: new DatabaseSettingsReader({ database, clock }),
          clock,
          onUnusable: (key) => {
            logger.error(
              { setting: key },
              'a text-message setting is missing or unusable: texts are held back',
            );
          },
        }),
    }),
    logger,
    leaseMs: leaseMsFor(notificationTimeoutMs),
    providerTimeoutMs: notificationTimeoutMs,
    // The collection handshake's codes (S1.27): the lane makes the code it texts from the same `credential_delivery` key the API makes the rider's from,
    // in memory and at the send, so that no code is stored anywhere.
    handshakeCodes: new HandshakeCodes(config.keys),
  });

  // The failure backstop (S1.28, D-A1): a lane of this process under its own capability, which escalates the failures left undecided beyond their hub's threshold and does nothing
  // else. How often it looks is the worker's configuration. What its latest check could not judge is the worker's health, read from here by the metrics endpoint.
  const failureBackstop = new FailureBackstop({ database, clock });
  // The day-end lane (SLICE-002, task C5): a lane of this process under its own capability, which cancels the undispatched drafts whose operating day has ended and moves their ordinary parcels to the
  // next day they are served, and does nothing else. How often it looks is the worker's configuration; the hubs it could not judge are the worker's health.
  const deliveryDayEnd = new DeliveryDayEnd({ database, clock });

  const worker = new DeliveryWorker({
    queue,
    providers,
    providerTimeoutMs: timeouts,
    redemption: redemptionReader,
    clock,
    logger,
    metrics,
    workerId,
    concurrency: config.delivery.concurrency,
    pollIntervalMs: config.delivery.pollIntervalMs,
    leaseMs,
    jobBudgetMs,
    // With no reader that can confirm a redemption record, every claim would end without a send: the worker claims nothing, so no queued
    // message is spent. Since S0.29 the worker as composed has the reader of setup grants, so its lanes run; a worker given the reader that
    // confirms nothing (a test, and no deployment) still claims nothing. The periodic tasks run either way.
    consume: redemptionReader !== UNBUILT_REDEMPTION_READER,
    // Credential material whose time has passed is erased on a schedule, in the worker (S0.19).
    periodic: [
      retentionTask({
        cleanup: new RetentionCleanup({ database, clock }),
        logger,
        metrics,
        intervalMs: options.retentionIntervalMs ?? RETENTION_INTERVAL_MS,
      }),
      // An evidence capture nobody completed is marked expired once its upload window has passed, and kept (S1.11, the `evidence_validation` capability).
      evidenceSweepTask({
        sweep: new EvidenceSweep({ database, clock }),
        logger,
        metrics,
        ...(options.evidenceSweepIntervalMs === undefined
          ? {}
          : { intervalMs: options.evidenceSweepIntervalMs }),
      }),
      {
        name: 'notifications',
        intervalMs: NOTIFICATION_LANE_INTERVAL_MS,
        budgetMs: notificationRunBudgetMs(notificationTimeoutMs),
        run: (stop) => notificationLane.runOnce(stop),
      },
      failureBackstopTask({
        backstop: failureBackstop,
        logger,
        metrics,
        intervalMs: options.backstopIntervalMs ?? config.pickupBackstop.intervalMinutes * 60_000,
      }),
      deliveryDayEndTask({
        lane: deliveryDayEnd,
        logger,
        metrics,
        clock,
        intervalMs: options.dayEndIntervalMs ?? config.deliveryDayEnd.intervalMinutes * 60_000,
      }),
    ],
  });

  let stopped: Promise<ShutdownOutcome> | undefined;
  return {
    worker,
    logger,
    metrics,
    startMetrics: async () => {
      // A reader of the queue over the worker's own login and capability, for the backlog gauge; it reads two timestamps and no payload.
      const backlog = new WorkerJobStore({ database, cipher: workerCipher(config), clock });
      // The session standing check (D-09-23) over the worker's own login and its own capability: four counts and nothing of a person, read at every read.
      const sessionStanding = new SessionStandingCheck({ database, clock });
      // The four state gauges of the delivery day (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h) over the worker's own login and its own capability: a count, the age of the
      // oldest and the cases that cannot be dated, for each of four states and nothing of a case, read at every read in a read-only transaction bounded by a timeout.
      const deliveryCases = new DeliveryStateGauges({ database, clock });
      const listener = await startProcessMetrics({
        endpoint: config.metrics,
        source: metrics,
        gauges: async () => [
          {
            name: 'credential_delivery_oldest_due_age_seconds',
            value: await backlog.oldestDueAgeSeconds(),
          },
          {
            name: 'notification_oldest_due_age_seconds',
            value: await notificationBacklog.oldestDueAgeSeconds(),
          },
          {
            name: 'notification_dead_envelopes',
            value: await notificationBacklog.deadEnvelopeCount(),
          },
          // The hubs the failure backstop could not judge at its latest check; absent until a check has run to its end.
          ...(failureBackstop.unusableHubs === undefined
            ? []
            : [{ name: 'pickup_backstop_unusable_hubs', value: failureBackstop.unusableHubs }]),
          // The hubs the day-end lane could not judge at its latest check; absent until a check has run to its end.
          ...(deliveryDayEnd.unjudgedHubs === undefined
            ? []
            : [{ name: 'delivery_day_end_unjudged_hubs', value: deliveryDayEnd.unjudgedHubs }]),
          // What the latest check of the recipient's texts could not judge (a hub with no morning time, a value that is not usable, a zone with no value); absent until a check has looked.
          ...(deliveryDayEnd.textsUnjudged === undefined
            ? []
            : textsUnjudgedGauges(deliveryDayEnd.textsUnjudged)),
          // The sessions that outlived their person's standing or bundle (D-09-23): zero in a working platform, served at every read; a read that fails makes the whole read 503, never a zero.
          ...sessionStandingGauges(await sessionStanding.read()),
          // The cases still outstanding (parcels held, loads approved and never received, reports left open, parcels held as not recovered): states, which no alert window or restart of a process takes away. Served at every read
          // for all four states (a zero is a read that found nothing); a read that fails makes the whole read `503` and is never a zero or the last value.
          ...deliveryCaseGauges(await deliveryCases.read()),
        ],
        logger,
      });
      if (listener === undefined) return;
      // A shutdown that began while the endpoint was opening has already closed what was registered by then, and would never close this
      // one: it holds the event loop open, and a clean shutdown becomes a process that does not end.
      if (stopped !== undefined) {
        await listener.close();
        return;
      }
      registry.register({ name: 'metrics endpoint', close: () => listener.close() });
    },
    start: () => {
      // A worker told to stop while its endpoint was opening does not begin: the shutdown ran first.
      if (stopped !== undefined) return;
      logger.info(
        { notification_sms: notificationSms.kind, wording_gate: realProvider },
        'notification lane composed',
      );
      // An operator who sees messages queue up must find out why: the worker does not claim them, and does not spend them.
      if (redemptionReader === UNBUILT_REDEMPTION_READER) {
        logger.warn(
          'redemption record readers are not built yet: the worker claims no message, and every queued message waits unspent until they are',
        );
      }
      // As composed, the worker reads both kinds of redemption record, a setup grant's (S0.29) and a recovery request's (S0.50), and says
      // nothing; it said that the second was "not built yet" until S0.69 found the line out of date. A record of a kind it cannot read is
      // still not confirmed and its message waits unspent (`redemptionReaderOver`).
      worker.start();
    },
    shutdown: () => {
      stopped ??= (async (): Promise<ShutdownOutcome> => {
        const startedAt = performance.now();
        const budgetMs = config.shutdown.timeoutMs;
        const report = await worker.stop(budgetMs);
        const closed = await registry.closeAll(
          Math.max(0, budgetMs - (performance.now() - startedAt)),
        );
        const outcome = shutdownOutcome(report, closed);
        if (outcome === 'clean') logger.info('shutdown complete');
        else {
          logger.error(
            {
              unconfirmed_leases: report.unconfirmed,
              failed_resources: closed.failed.map((failure) => failure.name),
              stalled_resources: closed.stalled,
              unreached_resources: closed.unreached,
            },
            'shutdown forced',
          );
        }
        return outcome;
      })();
      return stopped;
    },
  };
}
