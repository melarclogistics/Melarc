import { isAbsolute } from 'node:path';

import { z } from 'zod';

import {
  DELIVERY_ADAPTERS,
  EXPECTED,
  OPTIONAL_KEYS,
  envShape,
  integerBetween,
  isLoopbackAddress,
  type ConfigKey,
} from '../../config/config-settings.js';
import {
  deliveryAdapterProblems,
  endpointNeedsHttps,
} from '../../config/delivery-adapter-problems.js';
import {
  KEY_PURPOSES,
  keyEnvName,
  parseKeyMaterial,
  type KeyHolding,
  type PurposeKeys,
} from '../../config/key-material.js';
import type {
  ConfigProblem,
  DatabaseDeadlines,
  DeliveryAdapterConfig,
  MetricsEndpointConfig,
} from '../../config/load-config.js';
import { Secret } from '../../config/secret.js';
import { parsePostgresUrl } from '../../database/postgres-url.js';
import { WORKER_RUNTIME_ROLE } from '../../database/technical-roles.js';
import {
  SENDER_ID_PATTERN,
  UTC_INSTANT_PATTERN,
  windowEndRefusal,
  type HubtelSettings,
  type NotificationSmsConfig,
  type ProviderWindowConfig,
} from '../../notifications/notification-sms-config.js';
import {
  RESEND_API_KEY_PATTERN,
  isSender,
  type ResendSettings,
} from '../../notifications/resend-settings.js';
import type { DeliveryCeilingLimits } from '../delivery-ceiling.js';
import { parseAllowList } from './delivery-allow-list.js';

/**
 * The delivery worker's configuration (S0.18; DEPLOYMENT_AND_ENVIRONMENTS.md §12.3 and §12.5). The worker is its own process, so it
 * has its own loader: it reads the settings it shares with the API **by the same names, bounds and meaning** (the environment and
 * log level, the one shutdown budget, the database deadlines, the key material of the delivery purpose, the delivery adapters),
 * and the few that are its own. It does not read the API's other settings and does not need them.
 *
 * **What it holds, and what it does not.** The worker connects as `melarc_worker_runtime` (`DATABASE_WORKER_URL`; any other user is
 * refused) and holds the `credential_delivery` key and **no other** (each purpose has its own access policy, SECURITY_DESIGN.md §14.9):
 * the key material of the other purposes in its environment is not read, and in a deployed environment it is refused. Likewise the
 * API's connection (`DATABASE_URL`) and the verifier's caller secret: a deployed worker whose environment carried them would turn
 * the compromise of the worker into the compromise of more. A local run shares one settings file with the API, so the refusal
 * applies to Staging and Production only. The migration and provisioning URLs are refused everywhere, as in the API.
 *
 * **Refusals.** As the API: production refuses the capture adapter (on either channel) and the local key custody. **Staging refuses a real
 * provider, of the credential channels or of the notification lane, unless the whole controlled window is configured: the approval reference,
 * the recipient allow-list, the most messages and the moment it ends** (DEPLOYMENT_AND_ENVIRONMENTS.md §4.1). **A local run has no window
 * unless it sets one** (the owner's order of 5 December 2026: in development everything is open; any of the four set, all four are), and
 * production refuses the window's settings altogether (an allow-list in production would silently drop real recipients). A real credential
 * channel has the credentials it is built from and may be put under a ceiling on the credential messages (optional). The capture adapter
 * needs a directory for its sink, and so does the window, whose count of what it has sent lives beside it.
 *
 * Pure: it reads only the keys listed here, and a problem names a key and what a valid value looks like, never a value. The
 * defaults the process applies to a local run (the sink's directory, the worker's login) are the entry point's, not this
 * function's.
 */

/** The settings the worker shares with the API, by the same names. */
export const WORKER_SHARED_KEYS = [
  'NODE_ENV',
  'APP_ENV',
  'LOG_LEVEL',
  'SHUTDOWN_TIMEOUT_MS',
  'DATABASE_ACQUIRE_TIMEOUT_MS',
  'DATABASE_LOCK_TIMEOUT_MS',
  'DATABASE_STATEMENT_TIMEOUT_MS',
  'DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS',
  'DATABASE_TRANSACTION_TIMEOUT_MS',
  'DATABASE_POOL_MAX_WAITERS',
  'KEY_CUSTODY',
  'KEY_CREDENTIAL_DELIVERY_MATERIAL',
  'KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION',
  'DELIVERY_EMAIL_ADAPTER',
  'DELIVERY_EMAIL_ENDPOINT',
  'DELIVERY_EMAIL_TIMEOUT_MS',
  'DELIVERY_SMS_ADAPTER',
  'DELIVERY_SMS_ENDPOINT',
  'DELIVERY_SMS_TIMEOUT_MS',
] as const satisfies readonly ConfigKey[];

/** The settings only the worker reads. */
export const WORKER_ONLY_KEYS = [
  'DATABASE_WORKER_URL',
  'DELIVERY_WORKER_CONCURRENCY',
  'DELIVERY_WORKER_POLL_INTERVAL_MS',
  'DELIVERY_CAPTURE_DIRECTORY',
  'DELIVERY_PROVIDER_APPROVAL_REF',
  'DELIVERY_PROVIDER_ALLOWLIST',
  'DELIVERY_PROVIDER_MESSAGE_CAP',
  'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
  'NOTIFICATION_SMS_ADAPTER',
  'NOTIFICATION_SMS_ENDPOINT',
  'NOTIFICATION_SMS_TIMEOUT_MS',
  'HUBTEL_SMS_CLIENT_ID',
  'HUBTEL_SMS_CLIENT_SECRET',
  'HUBTEL_SMS_SENDER_ID',
  'RESEND_API_KEY',
  'RESEND_FROM_ADDRESS',
  'DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY',
  'DELIVERY_CREDENTIAL_MAX_PER_DAY',
  'DELIVERY_WORKER_METRICS_HOST',
  'DELIVERY_WORKER_METRICS_PORT',
  'DELIVERY_WORKER_METRICS_SECRET',
  'PICKUP_BACKSTOP_INTERVAL_MINUTES',
  'DELIVERY_DAY_END_INTERVAL_MINUTES',
] as const;

type WorkerOnlyKey = (typeof WORKER_ONLY_KEYS)[number];

/** Every environment variable the worker reads. `.env.example` and the deployment document must account for each. */
export const WORKER_CONFIG_KEYS: readonly string[] = [...WORKER_SHARED_KEYS, ...WORKER_ONLY_KEYS];

/**
 * The defaults of the worker's own settings: **development-qualified, not production-qualified** (plan section 3, "Engineering
 * parameters"; DEPLOYMENT_AND_ENVIRONMENTS.md §12.5, "What S0.18 applied"). Four lanes keep a worker busy under a burst of
 * credential issue without taking more than a handful of database connections; two seconds is how long a person waits for a
 * link that has just been queued, at most, when the worker is idle. S0.65 calibrates both.
 */
export const WORKER_DEFAULTS = {
  DELIVERY_WORKER_CONCURRENCY: '4',
  DELIVERY_WORKER_POLL_INTERVAL_MS: '2000',
} as const;

/** What a valid value of the worker's own settings looks like. Static text: never built from what was supplied. */
export const WORKER_EXPECTED: Readonly<Record<WorkerOnlyKey, string>> = {
  DATABASE_WORKER_URL: `a postgres:// or postgresql:// URL naming a host, one database and the user ${WORKER_RUNTIME_ROLE}, with no query string or fragment`,
  DELIVERY_WORKER_CONCURRENCY:
    'an integer from 1 to 32: the most messages the worker has in flight at once',
  DELIVERY_WORKER_POLL_INTERVAL_MS:
    'an integer from 100 to 60000: how long an idle lane waits before it looks for a due message again',
  DELIVERY_CAPTURE_DIRECTORY:
    'an absolute path, outside the checkout, to a directory only this user can read, without a ".." segment; required when a channel uses the capture adapter',
  DELIVERY_PROVIDER_APPROVAL_REF:
    'a reference of 4 to 64 letters, digits and . _ : - to the written approval of the controlled window; required in Staging with a real provider (a credential channel, the notification lane, or both), optional in a local run (all four settings of the window or none), absent with capture and in production',
  DELIVERY_PROVIDER_ALLOWLIST:
    'one to 50 comma-separated email addresses or numbers in the form of E.164, none repeated; required in Staging with a real provider (a credential channel, the notification lane, or both), optional in a local run (all four settings of the window or none), absent with capture and in production',
  DELIVERY_PROVIDER_MESSAGE_CAP:
    'an integer from 1 to 1000: the most messages the controlled window may send in total, every real channel together; required in Staging with a real provider, optional in a local run (all four settings of the window or none), absent otherwise',
  DELIVERY_PROVIDER_WINDOW_ENDS_AT:
    'an instant in UTC, written with a Z (for example 2026-11-05T23:59:59Z), after the moment the worker starts and at most 14 days after it; required in Staging with a real provider, optional in a local run (all four settings of the window or none), absent otherwise',
  NOTIFICATION_SMS_ADAPTER:
    'one of: capture, provider; the lane that sends text messages (default capture); capture is refused when APP_ENV is production',
  NOTIFICATION_SMS_ENDPOINT:
    'an https URL of the messages resource of the provider (plain http only to a loopback host in a local run), without user information, query or fragment; required with the provider, absent with capture',
  NOTIFICATION_SMS_TIMEOUT_MS:
    'an integer from 100 to 60000: how long a send to the provider may take; required with the provider, absent with capture',
  HUBTEL_SMS_CLIENT_ID:
    "Hubtel's SMS client id: 1 to 200 printable characters without spaces; a secret, held only by the worker; required while a text channel (the notification lane's, or the credential channel's) uses the provider, absent with capture",
  HUBTEL_SMS_CLIENT_SECRET:
    "Hubtel's SMS client secret: 1 to 200 printable characters without spaces; a secret, held only by the worker; required while a text channel (the notification lane's, or the credential channel's) uses the provider, absent with capture",
  HUBTEL_SMS_SENDER_ID:
    "the sender ID registered with Hubtel: 3 to 11 letters or digits; required while a text channel (the notification lane's, or the credential channel's) uses the provider, absent with capture",
  RESEND_API_KEY:
    "Resend's API key: 1 to 200 printable characters without spaces; a secret, held only by the worker, best a sending-only key limited to the one domain; required when DELIVERY_EMAIL_ADAPTER is provider, absent with capture",
  RESEND_FROM_ADDRESS:
    'what an e-mail shows as its sender: an address on a domain Resend has verified, alone or as Name <address> (for example Melarc <no-reply@example.com>); required when DELIVERY_EMAIL_ADAPTER is provider, absent with capture',
  DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY:
    'an integer from 1 to 1000: the most credential messages (setup, recovery and re-enrolment links) one person is sent in a UTC day, by e-mail and by text together; optional (none set, none applies), both limits or neither, only while a credential channel uses the provider, and not above DELIVERY_CREDENTIAL_MAX_PER_DAY',
  DELIVERY_CREDENTIAL_MAX_PER_DAY:
    'an integer from 1 to 100000: the most credential messages the platform sends in a UTC day, to everyone; optional (none set, none applies), both limits or neither, only while a credential channel uses the provider',
  DELIVERY_WORKER_METRICS_HOST:
    'a host name or IP address without spaces; a loopback address unless DELIVERY_WORKER_METRICS_SECRET is set',
  DELIVERY_WORKER_METRICS_PORT:
    "an integer from 1 to 65535; absent: the worker's private metrics endpoint is off",
  DELIVERY_WORKER_METRICS_SECRET:
    'a 32-byte key as 43 unpadded base64url characters; required when DELIVERY_WORKER_METRICS_HOST is not a loopback address, absent without DELIVERY_WORKER_METRICS_PORT',
  PICKUP_BACKSTOP_INTERVAL_MINUTES:
    'an integer from 1 to 1440: how many minutes the failure backstop waits between its checks of the failures left undecided; required, with no default (15 in every environment, D-A1)',
  DELIVERY_DAY_END_INTERVAL_MINUTES:
    'an integer from 1 to 1440: how many minutes the day-end lane waits between its checks of the drafts whose operating day has ended (SLICE-002, task C5); required, with no default',
};

const FORBIDDEN_EVERYWHERE = {
  DATABASE_MIGRATION_URL:
    'absent: migration credentials must never be present in the worker environment',
  DATABASE_SEED_URL:
    'absent: provisioning credentials must never be present in the worker environment',
} as const;

const FORBIDDEN_WHEN_DEPLOYED_TEXT =
  "absent in Staging and Production: the delivery worker holds its own login and the credential_delivery key and nothing of the API's";
/** What a deployed worker's environment may not carry: the API's connection, and every key but its own. */
const FORBIDDEN_WHEN_DEPLOYED: readonly string[] = [
  'DATABASE_URL',
  ...KEY_PURPOSES.filter((purpose) => purpose !== 'credential_delivery').map((purpose) =>
    keyEnvName(purpose, 'MATERIAL'),
  ),
  'ATTESTATION_VERIFIER_CALLER_SECRET',
  // The evidence store's credential is the API's alone (S1.11): the evidence validation lane of the worker reads and writes the database and never the bucket.
  'EVIDENCE_R2_SECRET_ACCESS_KEY',
  // The API's private metrics endpoint has a key of its own, and the worker has `DELIVERY_WORKER_METRICS_SECRET`: it holds nothing of the API's.
  'METRICS_SECRET',
];

const expectedText = (key: string): string =>
  key in WORKER_EXPECTED ? WORKER_EXPECTED[key as WorkerOnlyKey] : EXPECTED[key as ConfigKey];

const OPTIONAL_WORKER_KEYS: readonly string[] = [
  'DELIVERY_CAPTURE_DIRECTORY',
  'DELIVERY_PROVIDER_APPROVAL_REF',
  'DELIVERY_PROVIDER_ALLOWLIST',
  'DELIVERY_PROVIDER_MESSAGE_CAP',
  'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
  'NOTIFICATION_SMS_ADAPTER',
  'NOTIFICATION_SMS_ENDPOINT',
  'NOTIFICATION_SMS_TIMEOUT_MS',
  'HUBTEL_SMS_CLIENT_ID',
  'HUBTEL_SMS_CLIENT_SECRET',
  'HUBTEL_SMS_SENDER_ID',
  'RESEND_API_KEY',
  'RESEND_FROM_ADDRESS',
  'DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY',
  'DELIVERY_CREDENTIAL_MAX_PER_DAY',
  'DELIVERY_WORKER_METRICS_PORT',
  'DELIVERY_WORKER_METRICS_SECRET',
  ...OPTIONAL_KEYS.filter((key) => (WORKER_SHARED_KEYS as readonly string[]).includes(key)),
];

const pickShape = <K extends ConfigKey>(keys: readonly K[]): Pick<typeof envShape, K> =>
  Object.fromEntries(keys.map((key) => [key, envShape[key]])) as Pick<typeof envShape, K>;

const WORKER_NAME = /^[A-Za-z0-9._:-]{4,64}$/;

const workerSchema = z.object({
  ...pickShape(WORKER_SHARED_KEYS),
  DATABASE_WORKER_URL: z
    .string()
    .refine((url) => parsePostgresUrl(url)?.user === WORKER_RUNTIME_ROLE),
  DELIVERY_WORKER_CONCURRENCY: integerBetween(1, 32).default(
    Number(WORKER_DEFAULTS.DELIVERY_WORKER_CONCURRENCY),
  ),
  DELIVERY_WORKER_POLL_INTERVAL_MS: integerBetween(100, 60_000).default(
    Number(WORKER_DEFAULTS.DELIVERY_WORKER_POLL_INTERVAL_MS),
  ),
  DELIVERY_CAPTURE_DIRECTORY: z
    .string()
    .refine(
      (text) =>
        text.length <= 1024 &&
        !text.includes('\0') &&
        isAbsolute(text) &&
        !text.split(/[\\/]+/).includes('..'),
    )
    .optional(),
  DELIVERY_PROVIDER_APPROVAL_REF: z.string().regex(WORKER_NAME).optional(),
  DELIVERY_PROVIDER_ALLOWLIST: z
    .string()
    .refine((text) => parseAllowList(text) !== undefined)
    .optional(),
  DELIVERY_PROVIDER_MESSAGE_CAP: integerBetween(1, 1000).optional(),
  DELIVERY_PROVIDER_WINDOW_ENDS_AT: z
    .string()
    .regex(UTC_INSTANT_PATTERN)
    .refine((text) => !Number.isNaN(new Date(text).getTime()))
    .optional(),
  // The lane that sends text messages: capture unless Hubtel is selected. Its endpoint and timeout are the delivery channels' shapes.
  NOTIFICATION_SMS_ADAPTER: z.enum(DELIVERY_ADAPTERS).default('capture'),
  NOTIFICATION_SMS_ENDPOINT: envShape.DELIVERY_SMS_ENDPOINT,
  NOTIFICATION_SMS_TIMEOUT_MS: envShape.DELIVERY_SMS_TIMEOUT_MS,
  // Hubtel's credentials are printable characters without a space; the sender ID is what Hubtel shows beside a message.
  HUBTEL_SMS_CLIENT_ID: z
    .string()
    .regex(/^[\x21-\x7e]{1,200}$/)
    .optional(),
  HUBTEL_SMS_CLIENT_SECRET: z
    .string()
    .regex(/^[\x21-\x7e]{1,200}$/)
    .optional(),
  HUBTEL_SMS_SENDER_ID: z.string().regex(SENDER_ID_PATTERN).optional(),
  // Resend's key (the e-mail provider, the Product Owner's choice of 5 December 2026) and what an e-mail shows as its sender: they belong to the e-mail channel.
  RESEND_API_KEY: z.string().regex(RESEND_API_KEY_PATTERN).optional(),
  RESEND_FROM_ADDRESS: z.string().refine(isSender).optional(),
  // The ceiling on the credential messages (OB-S1-71): what the providers may be asked for in a UTC day, to one person and in all.
  DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: integerBetween(1, 1000).optional(),
  DELIVERY_CREDENTIAL_MAX_PER_DAY: integerBetween(1, 100_000).optional(),
  // The worker's own private metrics endpoint (S0.68), by the rules of the API's (`METRICS_*`) and on a port of its own.
  DELIVERY_WORKER_METRICS_HOST: envShape.METRICS_HOST,
  DELIVERY_WORKER_METRICS_PORT: envShape.METRICS_PORT,
  DELIVERY_WORKER_METRICS_SECRET: envShape.METRICS_SECRET,
  // How often the failure backstop looks for a failure left undecided (S1.28, D-A1): configuration and required, with no default in code.
  PICKUP_BACKSTOP_INTERVAL_MINUTES: integerBetween(1, 1440),
  // How often the day-end lane looks for a draft whose operating day has ended (SLICE-002, task C5; D-02-38): configuration and required, with no default in code.
  DELIVERY_DAY_END_INTERVAL_MINUTES: integerBetween(1, 1440),
});

type ParsedEnv = z.infer<typeof workerSchema>;

export interface WorkerDeliveryConfig {
  readonly email: DeliveryAdapterConfig;
  readonly sms: DeliveryAdapterConfig;
  /** The most messages in flight at once: the number of lanes the worker runs. */
  readonly concurrency: number;
  /** How long an idle lane waits before it looks for a due message again. */
  readonly pollIntervalMs: number;
  /** Where the capture adapter's sink is, when a channel uses it. */
  readonly captureDirectory?: string;
  /** How the notification lane sends its text messages: into the capture sink, or through Hubtel. */
  readonly notificationSms: NotificationSmsConfig;
  /** Hubtel's credentials and sender ID: present while a text channel (the lane's, or the credential channel's) uses the provider. */
  readonly hubtel?: HubtelSettings;
  /** Resend's key and sender: present while the e-mail channel (the credential channel's, and with it the lane's e-mails) uses the provider. */
  readonly resend?: ResendSettings;
  /** The ceiling on the credential messages: present while a credential channel uses a provider (OB-S1-71). */
  readonly credentialCeiling?: DeliveryCeilingLimits;
  /** The controlled real-provider window, when a real provider is selected and the window is configured. */
  readonly providerWindow?: ProviderWindowConfig;
}

export interface WorkerConfig {
  readonly nodeEnv: ParsedEnv['NODE_ENV'];
  readonly appEnv: ParsedEnv['APP_ENV'];
  readonly logLevel: ParsedEnv['LOG_LEVEL'];
  /** The one budget for the whole shutdown: stop claiming, finish or relinquish what is in flight, close the pool. */
  readonly shutdown: { readonly timeoutMs: number };
  /** Connects as `melarc_worker_runtime`. Carries the password, so it is never logged or echoed. */
  readonly database: {
    readonly url: string;
    readonly poolMax: number;
    readonly deadlines: DatabaseDeadlines;
  };
  /** The key material the worker holds: the `credential_delivery` purpose and no other. */
  readonly keys: KeyHolding;
  readonly delivery: WorkerDeliveryConfig;
  /** The worker's private metrics endpoint; absent when it is off. */
  readonly metrics?: MetricsEndpointConfig;
  /** The failure backstop lane (S1.28, D-A1): how many minutes between its checks. Configuration; the Product Owner decided 15 for every environment. */
  readonly pickupBackstop: { readonly intervalMinutes: number };
  /** The day-end lane (SLICE-002, task C5): how many minutes between its checks. Configuration, with no default. */
  readonly deliveryDayEnd: { readonly intervalMinutes: number };
}

export type LoadWorkerConfigResult =
  | { readonly ok: true; readonly config: WorkerConfig }
  | { readonly ok: false; readonly problems: readonly ConfigProblem[] };

const deliveryAdapter = (
  adapter: 'capture' | 'provider',
  endpoint: string | undefined,
  timeoutMs: number | undefined,
): DeliveryAdapterConfig =>
  adapter === 'provider' && endpoint !== undefined && timeoutMs !== undefined
    ? Object.freeze({ kind: 'provider', endpoint, timeoutMs })
    : Object.freeze({ kind: 'capture' });

/** The splitting an allow-list was validated by: the entries as written, trimmed, in order. */
const allowListEntries = (text: string): string[] => text.split(',').map((entry) => entry.trim());

function relationProblems(env: ParsedEnv, now: Date): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const invalid = (key: string, expected?: string): void => {
    problems.push({ key, problem: 'invalid', expected: expected ?? expectedText(key) });
  };
  const missing = (key: string): void => {
    problems.push({ key, problem: 'missing', expected: expectedText(key) });
  };

  // DEPLOYMENT_AND_ENVIRONMENTS.md §12.3: production permits no development-mode bypass.
  if (env.APP_ENV !== 'local' && env.NODE_ENV !== 'production') {
    invalid('NODE_ENV', 'production when APP_ENV is staging or production');
  }

  // SECURITY_DESIGN.md §14.6: lock wait inside statement time inside transaction time.
  if (env.DATABASE_LOCK_TIMEOUT_MS >= env.DATABASE_STATEMENT_TIMEOUT_MS) {
    invalid('DATABASE_LOCK_TIMEOUT_MS');
  }
  if (env.DATABASE_STATEMENT_TIMEOUT_MS >= env.DATABASE_TRANSACTION_TIMEOUT_MS) {
    invalid('DATABASE_STATEMENT_TIMEOUT_MS');
  }

  // SECURITY_DESIGN.md §14.9: the active version is one the purpose holds, and no key is used twice.
  const versions = parseKeyMaterial(String(env.KEY_CREDENTIAL_DELIVERY_MATERIAL)) ?? [];
  const active = Number(env.KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION);
  if (!versions.some(([version]) => version === active)) {
    invalid('KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION');
  }
  const seen = new Set(versions.map(([, key]) => key.reveal()));
  if (seen.size !== versions.length) invalid('KEY_CREDENTIAL_DELIVERY_MATERIAL');

  deliveryAdapterProblems(env, invalid, missing);

  const channels = [env.DELIVERY_EMAIL_ADAPTER, env.DELIVERY_SMS_ADAPTER];
  // The credential channels' own provider and the notification lane's, together: a real provider anywhere is what the window guards.
  const credentialProvider = channels.includes('provider');
  const notificationProvider = env.NOTIFICATION_SMS_ADAPTER === 'provider';
  const provider = credentialProvider || notificationProvider;
  // The capture adapter writes into the capture folder, and so does the window's count of what it has sent: the folder is needed where a channel (the
  // credential channels', or the lane's texts outside production, which refuses them) captures, or a window is configured (a local run is given a default
  // by the entry point).
  const windowGiven = [
    env.DELIVERY_PROVIDER_APPROVAL_REF,
    env.DELIVERY_PROVIDER_ALLOWLIST,
    env.DELIVERY_PROVIDER_MESSAGE_CAP,
    env.DELIVERY_PROVIDER_WINDOW_ENDS_AT,
  ].some((value) => value !== undefined);
  if (
    (channels.includes('capture') ||
      windowGiven ||
      (!notificationProvider && env.APP_ENV !== 'production')) &&
    env.DELIVERY_CAPTURE_DIRECTORY === undefined
  ) {
    missing('DELIVERY_CAPTURE_DIRECTORY');
  }

  // The notification lane's text messages (S1.12): capture, or Hubtel. The provider needs its endpoint (https, or plain http to a
  // loopback host in a local run) and its timeout; capture has neither.
  const lane = [
    ['NOTIFICATION_SMS_ENDPOINT', env.NOTIFICATION_SMS_ENDPOINT],
    ['NOTIFICATION_SMS_TIMEOUT_MS', env.NOTIFICATION_SMS_TIMEOUT_MS],
  ] as const;
  for (const [key, value] of lane) {
    if (notificationProvider && value === undefined) missing(key);
    else if (!notificationProvider && value !== undefined) invalid(key);
  }
  if (
    notificationProvider &&
    env.NOTIFICATION_SMS_ENDPOINT !== undefined &&
    endpointNeedsHttps(env.NOTIFICATION_SMS_ENDPOINT, env.APP_ENV)
  ) {
    invalid('NOTIFICATION_SMS_ENDPOINT');
  }

  // Hubtel's credentials and sender ID belong to every text channel that is real: the lane's and the credential channel's share one account,
  // so they are required while either is, and refused while neither is.
  const hubtelInUse = notificationProvider || env.DELIVERY_SMS_ADAPTER === 'provider';
  const hubtel = [
    ['HUBTEL_SMS_CLIENT_ID', env.HUBTEL_SMS_CLIENT_ID],
    ['HUBTEL_SMS_CLIENT_SECRET', env.HUBTEL_SMS_CLIENT_SECRET],
    ['HUBTEL_SMS_SENDER_ID', env.HUBTEL_SMS_SENDER_ID],
  ] as const;
  for (const [key, value] of hubtel) {
    if (hubtelInUse && value === undefined) missing(key);
    else if (!hubtelInUse && value !== undefined) invalid(key);
  }

  // Resend's key and sender belong to the e-mail channel when it is real: the credential channel's, and with it the lane's e-mails.
  const resendInUse = env.DELIVERY_EMAIL_ADAPTER === 'provider';
  const resend = [
    ['RESEND_API_KEY', env.RESEND_API_KEY],
    ['RESEND_FROM_ADDRESS', env.RESEND_FROM_ADDRESS],
  ] as const;
  for (const [key, value] of resend) {
    if (resendInUse && value === undefined) missing(key);
    else if (!resendInUse && value !== undefined) invalid(key);
  }

  // The ceiling on the credential messages (OB-S1-71) is OPTIONAL (the owner's order of 5 December 2026: in development everything is open): none set, none
  // applies. It takes both limits or neither, only while a credential channel is real, and a person's limit is never above the day's.
  const ceiling = [
    ['DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY', env.DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY],
    ['DELIVERY_CREDENTIAL_MAX_PER_DAY', env.DELIVERY_CREDENTIAL_MAX_PER_DAY],
  ] as const;
  const ceilingGiven = ceiling.filter(([, value]) => value !== undefined).length;
  for (const [key, value] of ceiling) {
    if (!credentialProvider && value !== undefined) invalid(key);
    else if (credentialProvider && value === undefined && ceilingGiven === 1) missing(key);
  }
  if (
    env.DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY !== undefined &&
    env.DELIVERY_CREDENTIAL_MAX_PER_DAY !== undefined &&
    env.DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY > env.DELIVERY_CREDENTIAL_MAX_PER_DAY
  ) {
    invalid('DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY');
  }

  // DEPLOYMENT_AND_ENVIRONMENTS.md §4.1: the controlled window is a fence for a real provider outside production. **In Staging it is required** (a real provider
  // without it is refused). **In a local run it is OPTIONAL** (the owner's order of 5 December 2026: in development everything is open, and a local run works as
  // production will): none of the four set, a real provider writes to any address or number; any of them set, all four are, so that a half window is never a
  // fence that looks closed. In production the four are refused (an allow-list there would silently drop real recipients), and with capture there is nothing to fence.
  const windowSettings = [
    ['DELIVERY_PROVIDER_APPROVAL_REF', env.DELIVERY_PROVIDER_APPROVAL_REF],
    ['DELIVERY_PROVIDER_ALLOWLIST', env.DELIVERY_PROVIDER_ALLOWLIST],
    ['DELIVERY_PROVIDER_MESSAGE_CAP', env.DELIVERY_PROVIDER_MESSAGE_CAP],
    ['DELIVERY_PROVIDER_WINDOW_ENDS_AT', env.DELIVERY_PROVIDER_WINDOW_ENDS_AT],
  ] as const;
  const windowAllowed = provider && env.APP_ENV !== 'production';
  const windowRequired = provider && env.APP_ENV === 'staging';
  for (const [key, value] of windowSettings) {
    if (!windowAllowed) {
      if (value !== undefined) invalid(key);
    } else if (value === undefined && (windowRequired || windowGiven)) {
      missing(key);
    }
  }
  if (
    windowAllowed &&
    env.DELIVERY_PROVIDER_WINDOW_ENDS_AT !== undefined &&
    windowEndRefusal(new Date(env.DELIVERY_PROVIDER_WINDOW_ENDS_AT), now) !== undefined
  ) {
    invalid('DELIVERY_PROVIDER_WINDOW_ENDS_AT');
  }

  if (env.DELIVERY_WORKER_METRICS_PORT === undefined) {
    if (env.DELIVERY_WORKER_METRICS_SECRET !== undefined) invalid('DELIVERY_WORKER_METRICS_SECRET');
  } else if (
    env.DELIVERY_WORKER_METRICS_SECRET === undefined &&
    !isLoopbackAddress(env.DELIVERY_WORKER_METRICS_HOST)
  ) {
    missing('DELIVERY_WORKER_METRICS_SECRET');
  }
  return problems;
}

/**
 * What a configuration selects that its environment refuses (DEPLOYMENT_AND_ENVIRONMENTS.md §12.3), as the API refuses it. It judges
 * the built configuration, so it holds for one made by hand as for one made from the environment: the controlled window is judged
 * here too (a real provider in Staging without it, its settings in production), as well as on the environment, where the loader
 * names the key that is missing.
 */
function refusals(config: WorkerConfig): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const refuse = (key: string): void => {
    problems.push({ key, problem: 'invalid', expected: expectedText(key) });
  };
  const notificationProvider = config.delivery.notificationSms.kind === 'provider';
  const provider =
    config.delivery.email.kind === 'provider' ||
    config.delivery.sms.kind === 'provider' ||
    notificationProvider;
  const guards = (): void => {
    refuse('DELIVERY_PROVIDER_APPROVAL_REF');
    refuse('DELIVERY_PROVIDER_ALLOWLIST');
    refuse('DELIVERY_PROVIDER_MESSAGE_CAP');
    refuse('DELIVERY_PROVIDER_WINDOW_ENDS_AT');
  };
  if (config.appEnv === 'production') {
    // There is no production key custody yet, so a production start is refused until a task builds one (OB-36).
    if (config.keys.custody === 'local') refuse('KEY_CUSTODY');
    if (config.delivery.email.kind === 'capture') refuse('DELIVERY_EMAIL_ADAPTER');
    if (config.delivery.sms.kind === 'capture') refuse('DELIVERY_SMS_ADAPTER');
    // The text messages of the lane are sent for real in production: capture would drop them quietly.
    if (!notificationProvider) refuse('NOTIFICATION_SMS_ADAPTER');
    if (config.delivery.providerWindow !== undefined) guards();
  }
  // In Staging a real provider, of the credential channels, of the notification lane or of both, has the whole window (the approval reference, the allow-list, the
  // most messages and the moment it ends); in a local run it may have none (the owner's order of 5 December 2026), and a window that exists is whole. A
  // configuration made by hand is refused as the environment is. The ceiling on the credential messages is optional everywhere.
  if (config.appEnv === 'staging' && provider && config.delivery.providerWindow === undefined)
    guards();
  if (config.appEnv !== 'production' && provider && config.delivery.providerWindow !== undefined) {
    const window = config.delivery.providerWindow;
    if (window.messageCap === undefined) refuse('DELIVERY_PROVIDER_MESSAGE_CAP');
    if (window.endsAt === undefined) refuse('DELIVERY_PROVIDER_WINDOW_ENDS_AT');
  }
  if (config.delivery.email.kind === 'provider' && config.delivery.resend === undefined) {
    refuse('RESEND_API_KEY');
    refuse('RESEND_FROM_ADDRESS');
  }
  if (
    (config.delivery.sms.kind === 'provider' || notificationProvider) &&
    config.delivery.hubtel === undefined
  ) {
    refuse('HUBTEL_SMS_CLIENT_ID');
    refuse('HUBTEL_SMS_CLIENT_SECRET');
    refuse('HUBTEL_SMS_SENDER_ID');
  }
  return problems;
}

/** A configuration was refused when it was judged again at composition. The message names the settings and never a value. */
export class WorkerConfigRefusedError extends Error {
  constructor(readonly keys: readonly string[]) {
    super(`The delivery worker's configuration is refused: ${keys.join(', ')}`);
    this.name = 'WorkerConfigRefusedError';
  }
}

/**
 * Judges a built configuration again, as the loader does, and refuses what its environment refuses. The loader judges the
 * environment; a configuration made by hand (a test, a later composition) comes here, so the rules hold for it as well.
 */
export function assertWorkerConfigAccepted(config: WorkerConfig): void {
  const refused = refusals(config);
  if (refused.length > 0) throw new WorkerConfigRefusedError(refused.map((problem) => problem.key));
}

function keysFrom(env: ParsedEnv): KeyHolding {
  const versions = Object.fromEntries(
    parseKeyMaterial(String(env.KEY_CREDENTIAL_DELIVERY_MATERIAL)) ?? [],
  ) as Record<number, Secret>;
  const delivery: PurposeKeys = Object.freeze({
    activeVersion: Number(env.KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION),
    versions: Object.freeze(versions),
  });
  return Object.freeze({
    custody: 'local',
    purposes: Object.freeze({ credential_delivery: delivery }),
  });
}

/** One problem per forbidden variable that is set. An empty value, as a copied template leaves, is absent. */
function forbiddenProblems(env: Readonly<Record<string, string | undefined>>): ConfigProblem[] {
  const set = (key: string): boolean => (env[key] ?? '') !== '';
  const everywhere = Object.entries(FORBIDDEN_EVERYWHERE).filter(([key]) => set(key));
  const deployed = env.APP_ENV === 'local' ? [] : FORBIDDEN_WHEN_DEPLOYED.filter(set);
  return [
    ...everywhere.map(([key, expected]) => ({ key, problem: 'invalid' as const, expected })),
    ...deployed.map((key) => ({
      key,
      problem: 'invalid' as const,
      expected: FORBIDDEN_WHEN_DEPLOYED_TEXT,
    })),
  ];
}

/** Validates the process environment for the delivery worker. Pure: reads only the keys the worker owns or shares. */
export function loadWorkerConfig(
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly now?: Date } = {},
): LoadWorkerConfigResult {
  // A blank optional setting is an absent one: a copied template leaves its optional lines empty.
  const input = Object.fromEntries(
    WORKER_CONFIG_KEYS.map((key) => [
      key,
      OPTIONAL_WORKER_KEYS.includes(key) && env[key] === '' ? undefined : env[key],
    ]),
  );
  const forbidden = forbiddenProblems(env);
  const parsed = workerSchema.safeParse(input);
  if (!parsed.success) {
    const failing = new Set(parsed.error.issues.map((issue) => issue.path[0]));
    const problems: ConfigProblem[] = WORKER_CONFIG_KEYS.filter((key) => failing.has(key)).map(
      (key) => ({
        key,
        problem: input[key] === undefined ? 'missing' : 'invalid',
        expected: expectedText(key),
      }),
    );
    return { ok: false, problems: [...problems, ...forbidden] };
  }

  const values = parsed.data;
  const problems = [...relationProblems(values, options.now ?? new Date()), ...forbidden];
  if (problems.length > 0) return { ok: false, problems };

  const window: ProviderWindowConfig | undefined =
    values.DELIVERY_PROVIDER_APPROVAL_REF !== undefined &&
    values.DELIVERY_PROVIDER_ALLOWLIST !== undefined
      ? Object.freeze({
          approvalRef: values.DELIVERY_PROVIDER_APPROVAL_REF,
          allowList: Object.freeze(allowListEntries(values.DELIVERY_PROVIDER_ALLOWLIST)),
          ...(values.DELIVERY_PROVIDER_MESSAGE_CAP === undefined
            ? {}
            : { messageCap: values.DELIVERY_PROVIDER_MESSAGE_CAP }),
          ...(values.DELIVERY_PROVIDER_WINDOW_ENDS_AT === undefined
            ? {}
            : { endsAt: new Date(values.DELIVERY_PROVIDER_WINDOW_ENDS_AT) }),
        })
      : undefined;
  const notificationSms: NotificationSmsConfig =
    values.NOTIFICATION_SMS_ADAPTER === 'provider' &&
    values.NOTIFICATION_SMS_ENDPOINT !== undefined &&
    values.NOTIFICATION_SMS_TIMEOUT_MS !== undefined &&
    values.HUBTEL_SMS_CLIENT_ID !== undefined &&
    values.HUBTEL_SMS_CLIENT_SECRET !== undefined &&
    values.HUBTEL_SMS_SENDER_ID !== undefined
      ? Object.freeze({
          kind: 'provider',
          endpoint: values.NOTIFICATION_SMS_ENDPOINT,
          timeoutMs: values.NOTIFICATION_SMS_TIMEOUT_MS,
          hubtel: Object.freeze({
            clientId: new Secret(values.HUBTEL_SMS_CLIENT_ID),
            clientSecret: new Secret(values.HUBTEL_SMS_CLIENT_SECRET),
            senderId: values.HUBTEL_SMS_SENDER_ID,
          }),
        })
      : Object.freeze({ kind: 'capture' });
  // Hubtel's credentials, once for every text channel that is real, and Resend's key and sender, and the ceiling: each exactly when the relations
  // above required it (the environment judged them present, and the built configuration is judged again by `refusals`).
  const hubtel: HubtelSettings | undefined =
    values.HUBTEL_SMS_CLIENT_ID !== undefined &&
    values.HUBTEL_SMS_CLIENT_SECRET !== undefined &&
    values.HUBTEL_SMS_SENDER_ID !== undefined
      ? Object.freeze({
          clientId: new Secret(values.HUBTEL_SMS_CLIENT_ID),
          clientSecret: new Secret(values.HUBTEL_SMS_CLIENT_SECRET),
          senderId: values.HUBTEL_SMS_SENDER_ID,
        })
      : undefined;
  const resend: ResendSettings | undefined =
    values.RESEND_API_KEY !== undefined && values.RESEND_FROM_ADDRESS !== undefined
      ? Object.freeze({
          apiKey: new Secret(values.RESEND_API_KEY),
          from: values.RESEND_FROM_ADDRESS,
        })
      : undefined;
  const credentialCeiling: DeliveryCeilingLimits | undefined =
    values.DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY !== undefined &&
    values.DELIVERY_CREDENTIAL_MAX_PER_DAY !== undefined
      ? Object.freeze({
          perPersonPerDay: values.DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY,
          perDay: values.DELIVERY_CREDENTIAL_MAX_PER_DAY,
        })
      : undefined;
  const metricsPort = values.DELIVERY_WORKER_METRICS_PORT;
  const metricsSecret = values.DELIVERY_WORKER_METRICS_SECRET;
  const config: WorkerConfig = {
    nodeEnv: values.NODE_ENV,
    appEnv: values.APP_ENV,
    logLevel: values.LOG_LEVEL,
    shutdown: Object.freeze({ timeoutMs: values.SHUTDOWN_TIMEOUT_MS }),
    database: Object.freeze({
      url: values.DATABASE_WORKER_URL,
      // One connection for each lane, one to poll, one for the cleanup, one for the notification lane (S1.12), one for the sweep of abandoned
      // evidence captures (S1.11) and one for the failure backstop (S1.28), and one for the metrics endpoint's read of the queue when it is on:
      // nothing is held across a send.
      poolMax: values.DELIVERY_WORKER_CONCURRENCY + 5 + (metricsPort === undefined ? 0 : 1),
      deadlines: Object.freeze({
        acquireTimeoutMs: values.DATABASE_ACQUIRE_TIMEOUT_MS,
        lockTimeoutMs: values.DATABASE_LOCK_TIMEOUT_MS,
        statementTimeoutMs: values.DATABASE_STATEMENT_TIMEOUT_MS,
        idleInTransactionTimeoutMs: values.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
        transactionTimeoutMs: values.DATABASE_TRANSACTION_TIMEOUT_MS,
        maxWaiters: values.DATABASE_POOL_MAX_WAITERS,
      }),
    }),
    keys: keysFrom(values),
    delivery: Object.freeze({
      email: deliveryAdapter(
        values.DELIVERY_EMAIL_ADAPTER,
        values.DELIVERY_EMAIL_ENDPOINT,
        values.DELIVERY_EMAIL_TIMEOUT_MS,
      ),
      sms: deliveryAdapter(
        values.DELIVERY_SMS_ADAPTER,
        values.DELIVERY_SMS_ENDPOINT,
        values.DELIVERY_SMS_TIMEOUT_MS,
      ),
      notificationSms,
      ...(hubtel === undefined ? {} : { hubtel }),
      ...(resend === undefined ? {} : { resend }),
      ...(credentialCeiling === undefined ? {} : { credentialCeiling }),
      concurrency: values.DELIVERY_WORKER_CONCURRENCY,
      pollIntervalMs: values.DELIVERY_WORKER_POLL_INTERVAL_MS,
      ...(values.DELIVERY_CAPTURE_DIRECTORY === undefined
        ? {}
        : { captureDirectory: values.DELIVERY_CAPTURE_DIRECTORY }),
      ...(window === undefined ? {} : { providerWindow: window }),
    }),
    ...(metricsPort === undefined
      ? {}
      : {
          metrics: Object.freeze({
            host: values.DELIVERY_WORKER_METRICS_HOST,
            port: metricsPort,
            ...(metricsSecret === undefined ? {} : { secret: new Secret(metricsSecret) }),
          }),
        }),
    pickupBackstop: Object.freeze({ intervalMinutes: values.PICKUP_BACKSTOP_INTERVAL_MINUTES }),
    deliveryDayEnd: Object.freeze({ intervalMinutes: values.DELIVERY_DAY_END_INTERVAL_MINUTES }),
  };

  const refused = refusals(config);
  if (refused.length > 0) return { ok: false, problems: refused };
  return { ok: true, config: Object.freeze(config) };
}
