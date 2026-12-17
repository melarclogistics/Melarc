import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { randomKey } from '../../../test-support/config-env.js';
import { KEY_PURPOSES, keyEnvName } from '../../config/key-material.js';
import {
  WORKER_CONFIG_KEYS,
  WORKER_DEFAULTS,
  WORKER_ONLY_KEYS,
  WORKER_SHARED_KEYS,
  WorkerConfigRefusedError,
  assertWorkerConfigAccepted,
  loadWorkerConfig,
  type WorkerConfig,
} from './worker-config.js';

/** An absolute path on whatever platform this runs: the loader judges the text, and nothing is created there. */
const CAPTURE_DIRECTORY = join(tmpdir(), 'melarc-capture');
const WORKER_URL = 'postgres://melarc_worker_runtime:CHANGE_ME@127.0.0.1:5432/melarc_dev';

/** A complete, valid worker environment for a local run, with fresh key material; a key mapped to undefined is removed. */
function workerEnv(
  overrides: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const base: Record<string, string> = {
    NODE_ENV: 'development',
    APP_ENV: 'local',
    DATABASE_WORKER_URL: WORKER_URL,
    KEY_CUSTODY: 'local',
    KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${randomKey()}`,
    KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '1',
    DELIVERY_CAPTURE_DIRECTORY: CAPTURE_DIRECTORY,
    PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
    DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
  };
  return Object.fromEntries(
    Object.entries({ ...base, ...overrides }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/** What a staging or production deployment sets beyond a local one: production mode. */
const deployed = (
  appEnv: 'staging' | 'production',
  overrides: Readonly<Record<string, string | undefined>> = {},
) => workerEnv({ NODE_ENV: 'production', APP_ENV: appEnv, ...overrides });

function loaded(env: Readonly<Record<string, string | undefined>>): WorkerConfig {
  const result = loadWorkerConfig(env);
  if (!result.ok) throw new Error(`refused: ${result.problems.map((p) => p.key).join(', ')}`);
  return result.config;
}

function problemsOf(env: Readonly<Record<string, string | undefined>>) {
  const result = loadWorkerConfig(env);
  return result.ok ? [] : result.problems;
}

const keysOf = (env: Readonly<Record<string, string | undefined>>): string[] =>
  problemsOf(env).map((problem) => problem.key);

const ALLOW_LIST = 'staff@example.test,+233201234567';

describe('the delivery worker’s configuration (S0.18)', () => {
  describe('a valid local environment', () => {
    // Break caught: a loader that refuses the minimal environment, or fills a default with something other than the documented one.
    it('is accepted, with the documented defaults', () => {
      const config = loaded(workerEnv());

      expect(config).toMatchObject({
        nodeEnv: 'development',
        appEnv: 'local',
        logLevel: 'info',
        shutdown: { timeoutMs: 15_000 },
        delivery: {
          email: { kind: 'capture' },
          sms: { kind: 'capture' },
          concurrency: Number(WORKER_DEFAULTS.DELIVERY_WORKER_CONCURRENCY),
          pollIntervalMs: Number(WORKER_DEFAULTS.DELIVERY_WORKER_POLL_INTERVAL_MS),
          captureDirectory: CAPTURE_DIRECTORY,
        },
        database: {
          deadlines: {
            acquireTimeoutMs: 5_000,
            lockTimeoutMs: 2_000,
            statementTimeoutMs: 5_000,
            idleInTransactionTimeoutMs: 5_000,
            transactionTimeoutMs: 10_000,
            maxWaiters: 50,
          },
        },
      });
      expect(config.delivery.providerWindow).toBeUndefined();
    });

    // Break caught: a pool that is not sized for the lanes (a lane would wait for a connection another holds, or the pool would be
    // far larger than the worker can use): one connection for each lane, one for the poll, one for the cleanup, one for the
    // notification lane (S1.12), one for the sweep of abandoned evidence captures (S1.11) and one for the failure backstop (S1.28).
    it('sizes the database pool from the lanes: one connection for each, one to poll, one to clean up, one for the notification lane, one for the evidence sweep and one for the failure backstop', () => {
      expect(loaded(workerEnv()).database.poolMax).toBe(4 + 5);
      expect(loaded(workerEnv({ DELIVERY_WORKER_CONCURRENCY: '1' })).database.poolMax).toBe(6);
      expect(loaded(workerEnv({ DELIVERY_WORKER_CONCURRENCY: '32' })).database.poolMax).toBe(37);
    });

    // Break caught (S1.28, D-A1): the cadence of the failure backstop a constant in code or a default of the loader, so that an environment that never set it runs a lane
    // nobody chose; or a value outside the bounds accepted, or read as something else than whole minutes.
    describe('the cadence of the failure backstop', () => {
      it('is configuration and required: the worker does not start without it', () => {
        expect(keysOf(workerEnv({ PICKUP_BACKSTOP_INTERVAL_MINUTES: undefined }))).toEqual([
          'PICKUP_BACKSTOP_INTERVAL_MINUTES',
        ]);
        const [problem] = problemsOf(workerEnv({ PICKUP_BACKSTOP_INTERVAL_MINUTES: undefined }));
        expect(problem).toMatchObject({
          key: 'PICKUP_BACKSTOP_INTERVAL_MINUTES',
          problem: 'missing',
        });
        expect(problem?.expected).toContain('an integer from 1 to 1440');
      });

      it('is read in whole minutes, from 1 to 1440, and nothing else', () => {
        expect(loaded(workerEnv()).pickupBackstop).toEqual({ intervalMinutes: 15 });
        expect(loaded(workerEnv({ PICKUP_BACKSTOP_INTERVAL_MINUTES: '1' })).pickupBackstop).toEqual(
          { intervalMinutes: 1 },
        );
        expect(
          loaded(workerEnv({ PICKUP_BACKSTOP_INTERVAL_MINUTES: '1440' })).pickupBackstop,
        ).toEqual({ intervalMinutes: 1440 });
        for (const value of ['0', '-15', '1441', '1.5', '15m', 'fifteen', '0x10', ' 15', '1e1']) {
          expect(keysOf(workerEnv({ PICKUP_BACKSTOP_INTERVAL_MINUTES: value })), value).toEqual([
            'PICKUP_BACKSTOP_INTERVAL_MINUTES',
          ]);
        }
      });
    });

    // Break caught (SLICE-002, task C5): the cadence of the day-end lane a constant in code or a default of the loader, so that an environment that never set it runs a lane nobody chose, or a value outside
    // the bounds accepted or read as something else than whole minutes.
    describe('the cadence of the day-end lane', () => {
      it('is configuration and required: the worker does not start without it', () => {
        expect(keysOf(workerEnv({ DELIVERY_DAY_END_INTERVAL_MINUTES: undefined }))).toEqual([
          'DELIVERY_DAY_END_INTERVAL_MINUTES',
        ]);
        const [problem] = problemsOf(workerEnv({ DELIVERY_DAY_END_INTERVAL_MINUTES: undefined }));
        expect(problem).toMatchObject({
          key: 'DELIVERY_DAY_END_INTERVAL_MINUTES',
          problem: 'missing',
        });
        expect(problem?.expected).toContain('an integer from 1 to 1440');
      });

      it('is read in whole minutes, from 1 to 1440, and nothing else', () => {
        expect(loaded(workerEnv()).deliveryDayEnd).toEqual({ intervalMinutes: 15 });
        expect(
          loaded(workerEnv({ DELIVERY_DAY_END_INTERVAL_MINUTES: '1440' })).deliveryDayEnd,
        ).toEqual({
          intervalMinutes: 1440,
        });
        for (const value of ['0', '-15', '1441', '1.5', '15m', 'fifteen', '0x10', ' 15', '1e1']) {
          expect(keysOf(workerEnv({ DELIVERY_DAY_END_INTERVAL_MINUTES: value })), value).toEqual([
            'DELIVERY_DAY_END_INTERVAL_MINUTES',
          ]);
        }
      });
    });

    // Break caught: the worker taking the keys of purposes it has no use for, because the file it shares with the API carries them.
    it('holds the credential_delivery key and no other, though the environment carries all five', () => {
      const env = workerEnv();
      for (const purpose of KEY_PURPOSES) {
        if (purpose === 'credential_delivery') continue;
        env[keyEnvName(purpose, 'MATERIAL')] = `1:${randomKey()}`;
        env[keyEnvName(purpose, 'ACTIVE_VERSION')] = '1';
      }

      const config = loaded(env);

      expect(config.keys.custody).toBe('local');
      if (config.keys.custody !== 'local') throw new Error('unreachable');
      expect(Object.keys(config.keys.purposes)).toEqual(['credential_delivery']);
      expect(config.keys.purposes.credential_delivery?.activeVersion).toBe(1);
    });

    // Break caught: key material printed by any ordinary route, which would put it in a log of the worker's start.
    it('prints no key and no connection password', () => {
      const env = workerEnv({
        DATABASE_WORKER_URL: 'postgres://melarc_worker_runtime:Zk3vQ9mT7xLp@127.0.0.1:5432/d',
      });
      const key = env.KEY_CREDENTIAL_DELIVERY_MATERIAL?.slice(2) ?? '';
      const config = loaded(env);

      expect(key).not.toBe('');
      for (const text of [
        JSON.stringify(config.keys),
        inspect(config.keys, { depth: 10, showHidden: true }),
        JSON.stringify(config),
      ]) {
        expect(text).not.toContain(key);
      }
    });

    it('is frozen, down to the lists it holds', () => {
      const config = loaded(
        deployed('staging', providerChannels({ ...providerWindow(), ...CEILING_SETTINGS })),
      );

      expect(Object.isFrozen(config)).toBe(true);
      expect(Object.isFrozen(config.delivery)).toBe(true);
      expect(Object.isFrozen(config.database)).toBe(true);
      expect(Object.isFrozen(config.delivery.providerWindow)).toBe(true);
      expect(Object.isFrozen(config.delivery.providerWindow?.allowList)).toBe(true);
      expect(Object.isFrozen(config.delivery.hubtel)).toBe(true);
      expect(Object.isFrozen(config.delivery.resend)).toBe(true);
      expect(Object.isFrozen(config.delivery.credentialCeiling)).toBe(true);
    });
  });

  describe('what it needs', () => {
    // Break caught: a start with a setting absent that the worker cannot do without, or the problem naming something else.
    it.each([
      'NODE_ENV',
      'APP_ENV',
      'DATABASE_WORKER_URL',
      'KEY_CUSTODY',
      'KEY_CREDENTIAL_DELIVERY_MATERIAL',
      'KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION',
    ])('refuses an environment without %s, naming it as missing', (key) => {
      const problems = problemsOf(workerEnv({ [key]: undefined }));

      expect(problems.map((problem) => [problem.key, problem.problem])).toContainEqual([
        key,
        'missing',
      ]);
    });

    // Break caught: the worker started with the capture adapter and nowhere to put the messages.
    it('refuses the capture adapter without a directory for its sink', () => {
      expect(problemsOf(workerEnv({ DELIVERY_CAPTURE_DIRECTORY: undefined }))).toEqual([
        expect.objectContaining({ key: 'DELIVERY_CAPTURE_DIRECTORY', problem: 'missing' }),
      ]);
      expect(problemsOf(workerEnv({ DELIVERY_CAPTURE_DIRECTORY: '' }))).toEqual([
        expect.objectContaining({ key: 'DELIVERY_CAPTURE_DIRECTORY', problem: 'missing' }),
      ]);
    });

    it.each([
      ['a relative path', 'melarc-capture'],
      ['a path with a NUL', `${CAPTURE_DIRECTORY}\0x`],
      ['a path that climbs', `${CAPTURE_DIRECTORY}/../elsewhere`],
      ['a path of more than 1024 characters', `${CAPTURE_DIRECTORY}/${'a'.repeat(1030)}`],
    ])('refuses a capture directory that is %s', (_label, directory) => {
      expect(keysOf(workerEnv({ DELIVERY_CAPTURE_DIRECTORY: directory }))).toEqual([
        'DELIVERY_CAPTURE_DIRECTORY',
      ]);
    });

    // Break caught: a directory demanded where nothing needs it (production with a real provider on every channel has no sink and no window), or
    // one not demanded where something writes into it: the lane's capture sink outside production, or the window’s count of what it has sent.
    it('needs a capture directory where something writes into it, and not in production with a real provider', () => {
      const without = { DELIVERY_CAPTURE_DIRECTORY: undefined, ...providerChannels() };
      const laneIsReal = {
        NOTIFICATION_SMS_ADAPTER: 'provider',
        NOTIFICATION_SMS_ENDPOINT: 'https://smsc.hubtel.com/v1/messages',
        NOTIFICATION_SMS_TIMEOUT_MS: '8000',
      };

      expect(keysOf(deployed('production', without))).not.toContain('DELIVERY_CAPTURE_DIRECTORY');
      expect(keysOf(deployed('staging', { ...without, ...providerWindow() })).toSorted()).toEqual([
        'DELIVERY_CAPTURE_DIRECTORY',
      ]);
      expect(keysOf(workerEnv({ ...without, ...providerWindow() }))).toEqual([
        'DELIVERY_CAPTURE_DIRECTORY',
      ]);
      // A local run with no window: the lane on capture writes there; with the lane real as well, nothing does.
      expect(keysOf(workerEnv(without))).toEqual(['DELIVERY_CAPTURE_DIRECTORY']);
      expect(keysOf(workerEnv({ ...without, ...laneIsReal }))).toEqual([]);
    });
  });

  describe('the database login', () => {
    // Break caught: the worker connecting as another identity (the API runtime's login would hand it the API's grants).
    it.each([
      ['the API runtime login', 'postgres://melarc_api_runtime:x@127.0.0.1:5432/melarc_dev'],
      ['the provisioning login', 'postgres://melarc_provisioning:x@127.0.0.1:5432/melarc_dev'],
      ['the owner', 'postgres://melarc_owner:x@127.0.0.1:5432/melarc_dev'],
      ['no user', 'postgres://127.0.0.1:5432/melarc_dev'],
      ['a query string', `${WORKER_URL}?options=-c%20role=melarc_owner`],
      ['a fragment', `${WORKER_URL}#x`],
      ['text that is not a URL', 'not a url'],
    ])('refuses %s', (_label, url) => {
      expect(problemsOf(workerEnv({ DATABASE_WORKER_URL: url }))).toEqual([
        expect.objectContaining({ key: 'DATABASE_WORKER_URL', problem: 'invalid' }),
      ]);
    });

    // Break caught: a connection URL, with its password, repeated in a problem report.
    it('never repeats a value it refuses', () => {
      const secret = 'Zk3vQ9mT7xLp2WnR8sBd4HcY';
      const problems = problemsOf(
        workerEnv({
          DATABASE_WORKER_URL: `postgres://melarc_api_runtime:${secret}@127.0.0.1:5432/melarc_dev`,
          KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${secret}`,
          DELIVERY_WORKER_CONCURRENCY: secret,
        }),
      );

      expect(problems.length).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(problems)).not.toContain(secret);
    });

    // Break caught: credentials that are not the worker's reaching it (the migration identity exists for the deployment window only;
    // the provisioning login is outside every runtime's configuration).
    it.each(['DATABASE_MIGRATION_URL', 'DATABASE_SEED_URL'])(
      'refuses an environment carrying %s',
      (key) => {
        expect(problemsOf(workerEnv({ [key]: 'postgres://x:y@127.0.0.1/d' }))).toEqual([
          expect.objectContaining({ key, problem: 'invalid' }),
        ]);
        // A copied template leaves it empty, which is absent.
        expect(problemsOf(workerEnv({ [key]: '' }))).toEqual([]);
      },
    );
  });

  describe('bounds and relations', () => {
    // Break caught: a bound moved or dropped. Each is the document's (DEPLOYMENT_AND_ENVIRONMENTS.md), and the first outside it fails.
    it.each([
      ['DELIVERY_WORKER_CONCURRENCY', '0'],
      ['DELIVERY_WORKER_CONCURRENCY', '33'],
      ['DELIVERY_WORKER_CONCURRENCY', '1.5'],
      ['DELIVERY_WORKER_CONCURRENCY', '-1'],
      ['DELIVERY_WORKER_POLL_INTERVAL_MS', '99'],
      ['DELIVERY_WORKER_POLL_INTERVAL_MS', '60001'],
      ['SHUTDOWN_TIMEOUT_MS', '999'],
      ['SHUTDOWN_TIMEOUT_MS', '300001'],
      ['LOG_LEVEL', 'verbose'],
    ])('refuses %s=%s', (key, value) => {
      expect(keysOf(workerEnv({ [key]: value }))).toEqual([key]);
    });

    it.each([
      ['DELIVERY_WORKER_CONCURRENCY', '1'],
      ['DELIVERY_WORKER_CONCURRENCY', '32'],
      ['DELIVERY_WORKER_POLL_INTERVAL_MS', '100'],
      ['DELIVERY_WORKER_POLL_INTERVAL_MS', '60000'],
      ['SHUTDOWN_TIMEOUT_MS', '1000'],
      ['SHUTDOWN_TIMEOUT_MS', '300000'],
    ])('accepts %s=%s, the edge of its bound', (key, value) => {
      expect(keysOf(workerEnv({ [key]: value }))).toEqual([]);
    });

    // Break caught: the nesting of the database deadlines (lock inside statement inside transaction), which the API holds and the
    // worker's own connections need as much.
    it('requires the lock wait to be shorter than the statement time, and that than the transaction time', () => {
      expect(keysOf(workerEnv({ DATABASE_LOCK_TIMEOUT_MS: '5000' }))).toEqual([
        'DATABASE_LOCK_TIMEOUT_MS',
      ]);
      expect(keysOf(workerEnv({ DATABASE_STATEMENT_TIMEOUT_MS: '10000' }))).toEqual([
        'DATABASE_STATEMENT_TIMEOUT_MS',
      ]);
      expect(
        keysOf(
          workerEnv({
            DATABASE_LOCK_TIMEOUT_MS: '100',
            DATABASE_STATEMENT_TIMEOUT_MS: '200',
            DATABASE_TRANSACTION_TIMEOUT_MS: '300',
          }),
        ),
      ).toEqual([]);
    });

    // Break caught: staging or production started in development mode, which the API refuses for the same reason, and a refusal that
    // tells the operator to choose among the three modes when the mode they chose is one of them.
    it('requires production mode when the environment is staging or production, and says so', () => {
      const problem = problemsOf(workerEnv({ APP_ENV: 'staging', NODE_ENV: 'development' })).find(
        (each) => each.key === 'NODE_ENV',
      );
      expect(problem?.expected).toBe('production when APP_ENV is staging or production');
      expect(keysOf(deployed('staging'))).toEqual([]);
    });

    // Break caught: a key set whose active version is not one it holds, which would seal under nothing; and a repeated key.
    it('requires the active key version to be one the material holds', () => {
      expect(keysOf(workerEnv({ KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '2' }))).toEqual([
        'KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION',
      ]);
      const key = randomKey();
      expect(keysOf(workerEnv({ KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${key},2:${key}` }))).toEqual([
        'KEY_CREDENTIAL_DELIVERY_MATERIAL',
      ]);
    });

    // Break caught: a key that is not 32 random bytes in its one canonical spelling.
    it.each([
      ['too short', '1:abc'],
      ['not base64url', `1:${'+'.repeat(43)}`],
      ['no version', randomKey()],
      ['a zero version', `0:${randomKey()}`],
    ])('refuses key material that is %s', (_label, material) => {
      expect(keysOf(workerEnv({ KEY_CREDENTIAL_DELIVERY_MATERIAL: material }))).toEqual([
        'KEY_CREDENTIAL_DELIVERY_MATERIAL',
      ]);
    });
  });

  describe('the delivery adapters (DEPLOYMENT_AND_ENVIRONMENTS.md sections 4.1 and 12.3)', () => {
    // Break caught: production sending through the capture adapter, which holds every message in clear, or starting on a local key.
    it('refuses, in production, the capture adapter on either channel, and the local key custody', () => {
      const smsCaptured = providerChannels({
        DELIVERY_SMS_ADAPTER: 'capture',
        DELIVERY_SMS_ENDPOINT: undefined,
        DELIVERY_SMS_TIMEOUT_MS: undefined,
        DELIVERY_CAPTURE_DIRECTORY: CAPTURE_DIRECTORY,
        // With no text channel real there is no use for Hubtel's credentials: the environment must be clean for the refusals to be reached.
        HUBTEL_SMS_CLIENT_ID: undefined,
        HUBTEL_SMS_CLIENT_SECRET: undefined,
        HUBTEL_SMS_SENDER_ID: undefined,
      });
      expect(keysOf(deployed('production', smsCaptured))).toEqual(
        expect.arrayContaining(['DELIVERY_SMS_ADAPTER', 'KEY_CUSTODY']),
      );
      expect(keysOf(deployed('production'))).toEqual(
        expect.arrayContaining(['DELIVERY_EMAIL_ADAPTER', 'DELIVERY_SMS_ADAPTER', 'KEY_CUSTODY']),
      );
    });

    // Break caught: the adapter's endpoint and timeout required or refused in the wrong place, as the API's loader does.
    it('requires an endpoint and a timeout with a real provider, and refuses them with capture', () => {
      expect(
        keysOf(
          deployed('staging', {
            DELIVERY_EMAIL_ADAPTER: 'provider',
            ...providerWindow(),
            ...RESEND_SETTINGS,
            ...CEILING_SETTINGS,
          }),
        ).toSorted(),
      ).toEqual(['DELIVERY_EMAIL_ENDPOINT', 'DELIVERY_EMAIL_TIMEOUT_MS']);
      expect(keysOf(workerEnv({ DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1' }))).toEqual([
        'DELIVERY_SMS_ENDPOINT',
      ]);
      expect(keysOf(workerEnv({ DELIVERY_SMS_TIMEOUT_MS: '5000' }))).toEqual([
        'DELIVERY_SMS_TIMEOUT_MS',
      ]);
    });

    it('accepts a real provider by https in staging, inside the window, and by no other address', () => {
      const provider = (endpoint: string) =>
        deployed(
          'staging',
          providerChannels({ ...providerWindow(), DELIVERY_EMAIL_ENDPOINT: endpoint }),
        );

      expect(keysOf(provider('https://email.example.test/v1'))).toEqual([]);
      expect(keysOf(provider('http://127.0.0.1:9000/send'))).toEqual(['DELIVERY_EMAIL_ENDPOINT']);
      expect(keysOf(provider('http://email.example.test/v1'))).toEqual(['DELIVERY_EMAIL_ENDPOINT']);
      expect(keysOf(provider('https://user:pw@email.example.test/v1'))).toEqual([
        'DELIVERY_EMAIL_ENDPOINT',
      ]);
    });

    // Break caught (the owner's orders of 5 December 2026, which replaced the rule of 11 October 2026 for the credential channels, and then opened development): a
    // local run refusing a real provider for want of a window (the owner could not use any address or number from their own machine), or taking half a window
    // for a fence (it would look closed and not be), on a good endpoint or on a loopback stand-in.
    it.each([
      ['https', 'https://email.example.test/v1'],
      ['a loopback stand-in', 'http://127.0.0.1:9000/send'],
    ])(
      'accepts a real provider in a local run with no window or a whole one, and refuses half of one (%s)',
      (_label, endpoint) => {
        const channels = providerChannels({ DELIVERY_EMAIL_ENDPOINT: endpoint });

        expect(keysOf(workerEnv(channels))).toEqual([]);
        expect(loaded(workerEnv(channels)).delivery.providerWindow).toBeUndefined();
        expect(keysOf(workerEnv({ ...channels, ...providerWindow() }))).toEqual([]);
        for (const key of WINDOW_KEYS) {
          const incomplete = { ...channels, ...providerWindow(), [key]: undefined };
          expect(keysOf(workerEnv(incomplete)), key).toEqual([key]);
        }
      },
    );

    // Break caught: the staging worker starting with a real provider and no approval, recipient list, cap or end: the window is explicit,
    // or the worker refuses to start.
    it('refuses, in staging, a real provider unless the whole window is configured', () => {
      const without = deployed('staging', providerChannels());

      expect(keysOf(without).toSorted()).toEqual([...WINDOW_KEYS]);
      expect(problemsOf(without).every((problem) => problem.problem === 'missing')).toBe(true);
      expect(
        keysOf(
          deployed('staging', providerChannels({ DELIVERY_PROVIDER_APPROVAL_REF: 'G3-2026-001' })),
        ).toSorted(),
      ).toEqual(WINDOW_KEYS.filter((key) => key !== 'DELIVERY_PROVIDER_APPROVAL_REF'));
      expect(
        keysOf(
          deployed('staging', providerChannels({ DELIVERY_PROVIDER_ALLOWLIST: ALLOW_LIST })),
        ).toSorted(),
      ).toEqual(WINDOW_KEYS.filter((key) => key !== 'DELIVERY_PROVIDER_ALLOWLIST'));
      expect(keysOf(deployed('staging', providerChannels(providerWindow())))).toEqual([]);
    });

    // Break caught: the window's settings read as something they are not: they belong to a real provider outside production, and they
    // are refused with capture and in production (the window is a control of the environments that are not live: an allow-list in
    // production would silently drop real recipients).
    it('refuses the window settings with capture, and in production', () => {
      expect(keysOf(deployed('staging', providerWindow())).toSorted()).toEqual([...WINDOW_KEYS]);
      expect(keysOf(workerEnv(providerWindow())).toSorted()).toEqual([...WINDOW_KEYS]);
      expect(keysOf(deployed('production', providerChannels(providerWindow())))).toEqual(
        expect.arrayContaining([...WINDOW_KEYS]),
      );
    });

    // Break caught: a staging worker with a real provider being unable to use the window, or the window taking effect on the capture
    // adapter.
    it('hands the window to a worker that selects a real provider, and to nobody else', () => {
      const staging = loaded(deployed('staging', providerChannels(providerWindow())));

      expect(staging.delivery.providerWindow).toEqual({
        approvalRef: 'G3-2026-001',
        allowList: ['staff@example.test', '+233201234567'],
        messageCap: 20,
        endsAt: expect.any(Date) as Date,
      });
      expect(loaded(workerEnv()).delivery.providerWindow).toBeUndefined();
    });

    it.each([
      ['an approval reference with a space', { DELIVERY_PROVIDER_APPROVAL_REF: 'G3 2026' }],
      ['a short approval reference', { DELIVERY_PROVIDER_APPROVAL_REF: 'G3' }],
      ['a long approval reference', { DELIVERY_PROVIDER_APPROVAL_REF: 'G'.repeat(65) }],
      ['an allow-list with a name', { DELIVERY_PROVIDER_ALLOWLIST: 'ama' }],
      [
        'an allow-list with a repeat',
        { DELIVERY_PROVIDER_ALLOWLIST: `${ALLOW_LIST},${ALLOW_LIST}` },
      ],
    ])('refuses %s', (_label, change) => {
      const key = Object.keys(change)[0];
      expect(
        keysOf(deployed('staging', providerChannels({ ...providerWindow(), ...change }))),
      ).toEqual([key]);
    });
  });

  describe('a deployed worker holds the worker’s credentials and nobody else’s', () => {
    // Break caught: a deployed worker carrying the API's login or the key material of another purpose, so that the compromise of
    // the worker is the compromise of more than the worker (SECURITY_DESIGN.md section 14.9: each purpose has its own access
    // policy). A local run shares one settings file with the API and is not judged by this.
    it.each([
      'DATABASE_URL',
      keyEnvName('totp_seed', 'MATERIAL'),
      keyEnvName('idempotent_replay', 'MATERIAL'),
      keyEnvName('limiter_digest', 'MATERIAL'),
      keyEnvName('password_pepper', 'MATERIAL'),
      'ATTESTATION_VERIFIER_CALLER_SECRET',
      'EVIDENCE_R2_SECRET_ACCESS_KEY',
      'METRICS_SECRET',
    ])('refuses, in staging, an environment that carries %s', (key) => {
      const env = deployed('staging', providerChannels(providerWindow()));

      expect(keysOf({ ...env, [key]: 'x' })).toEqual([key]);
      expect(keysOf({ ...env, [key]: '' })).toEqual([]);
      expect(keysOf({ ...workerEnv(), [key]: 'x' })).toEqual([]);
    });
  });

  describe('the list of keys', () => {
    // Break caught: a key the loader reads and the examples never mention (or the reverse), which is how a setting goes undocumented.
    it('is the shared keys and the worker’s own, each once, and the worker’s own are not the API’s', () => {
      expect(new Set(WORKER_CONFIG_KEYS).size).toBe(WORKER_CONFIG_KEYS.length);
      expect([...WORKER_CONFIG_KEYS].toSorted()).toEqual(
        [...WORKER_SHARED_KEYS, ...WORKER_ONLY_KEYS].toSorted(),
      );
      expect(WORKER_ONLY_KEYS).toEqual([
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
      ]);
    });
  });
});

const HUBTEL_ID = 'SENTINEL_HUBTEL_ID_91c4';
const HUBTEL_SECRET = 'SENTINEL_HUBTEL_SECRET_77ab';
const RESEND_KEY = 'SENTINEL_RESEND_KEY_re_5d2e';

/** Hubtel's credentials, which a real text channel (the lane's or the credential channel's) is built from. */
const HUBTEL_SETTINGS = {
  HUBTEL_SMS_CLIENT_ID: HUBTEL_ID,
  HUBTEL_SMS_CLIENT_SECRET: HUBTEL_SECRET,
  HUBTEL_SMS_SENDER_ID: 'Melarc',
} as const;
/** Resend's key and sender, which a real e-mail channel is built from. */
const RESEND_SETTINGS = {
  RESEND_API_KEY: RESEND_KEY,
  RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
} as const;
/** The ceiling on the credential messages, which a real credential channel may be put under (optional; the pilot figures of the business texts). */
const CEILING_SETTINGS = {
  DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
  DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
} as const;

/** Both channels through a real provider, with what each needs: the endpoints, Hubtel's credentials and Resend's key and sender. No window and no ceiling: a test adds them. */
function providerChannels(
  overrides: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  return {
    DELIVERY_EMAIL_ADAPTER: 'provider',
    DELIVERY_EMAIL_ENDPOINT: 'https://email.example.test/v1',
    DELIVERY_EMAIL_TIMEOUT_MS: '5000',
    DELIVERY_SMS_ADAPTER: 'provider',
    DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
    DELIVERY_SMS_TIMEOUT_MS: '5000',
    ...HUBTEL_SETTINGS,
    ...RESEND_SETTINGS,
    ...overrides,
  };
}

/**
 * A complete controlled window: the approval reference, the allow-list, the most messages and an end a week from now (the loader judges the end
 * against its own clock, and a window may stay open for a fortnight at most).
 */
function providerWindow(): Record<string, string> {
  return {
    DELIVERY_PROVIDER_APPROVAL_REF: 'G3-2026-001',
    DELIVERY_PROVIDER_ALLOWLIST: ALLOW_LIST,
    DELIVERY_PROVIDER_MESSAGE_CAP: '20',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  };
}

const WINDOW_KEYS = [
  'DELIVERY_PROVIDER_ALLOWLIST',
  'DELIVERY_PROVIDER_APPROVAL_REF',
  'DELIVERY_PROVIDER_MESSAGE_CAP',
  'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
] as const;

describe('the worker’s private metrics endpoint (S0.68)', () => {
  it('is off unless its own port is set, and then takes one more connection for its read of the queue', () => {
    const off = loaded(workerEnv());
    expect(off.metrics).toBeUndefined();
    const on = loaded(workerEnv({ DELIVERY_WORKER_METRICS_PORT: '9465' }));
    expect(on.metrics).toEqual({ host: '127.0.0.1', port: 9465 });
    expect(on.database.poolMax).toBe(off.database.poolMax + 1);
  });

  // Break caught: the worker reading the API's port setting (the two would claim one port), a secret with no endpoint, or an
  // endpoint off this host that anyone who reaches the address may read.
  it('reads its own keys only, and needs a secret off the loopback address', () => {
    expect(loaded(workerEnv({ METRICS_PORT: '9464' })).metrics).toBeUndefined();
    expect(keysOf(workerEnv({ DELIVERY_WORKER_METRICS_SECRET: randomKey() }))).toEqual([
      'DELIVERY_WORKER_METRICS_SECRET',
    ]);
    expect(
      keysOf(
        workerEnv({
          DELIVERY_WORKER_METRICS_PORT: '9465',
          DELIVERY_WORKER_METRICS_HOST: '0.0.0.0',
        }),
      ),
    ).toEqual(['DELIVERY_WORKER_METRICS_SECRET']);
    const secret = randomKey();
    const metrics = loaded(
      workerEnv({
        DELIVERY_WORKER_METRICS_PORT: '9465',
        DELIVERY_WORKER_METRICS_HOST: '0.0.0.0',
        DELIVERY_WORKER_METRICS_SECRET: secret,
      }),
    ).metrics;
    expect(metrics?.secret?.reveal()).toBe(secret);
    expect(inspect(metrics)).not.toContain(secret);
  });
});

// S1.12d. The notification lane sends text messages through Hubtel. A real provider belongs to Staging and production, and to a local
// run (the Product Owner's decision of 29 October 2026, which amends the decision of 11 October 2026 that a local run uses the capture adapter
// only). A controlled window (an approval reference, an allow-list of numbers the owner controls, the most messages and the moment it ends) is
// required in Staging; in a local run it is optional (the owner's order of 5 December 2026: in development everything is open), all four settings of
// it or none; production refuses it. The credential channels follow the same rules (the order of 5 December 2026).
describe('the notification SMS channel and its controlled window (S1.12d)', () => {
  const NOW = new Date('2026-10-29T12:00:00.000Z');
  const CLIENT_ID = 'SENTINEL_CLIENT_ID_91c4';
  const CLIENT_SECRET = 'SENTINEL_CLIENT_SECRET_77ab';
  const GUARDS = [
    'DELIVERY_PROVIDER_APPROVAL_REF',
    'DELIVERY_PROVIDER_ALLOWLIST',
    'DELIVERY_PROVIDER_MESSAGE_CAP',
    'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
  ] as const;
  const HUBTEL = [
    'NOTIFICATION_SMS_ENDPOINT',
    'NOTIFICATION_SMS_TIMEOUT_MS',
    'HUBTEL_SMS_CLIENT_ID',
    'HUBTEL_SMS_CLIENT_SECRET',
    'HUBTEL_SMS_SENDER_ID',
  ] as const;

  /** A local environment whose notification SMS goes through Hubtel, inside a complete window, unless a test says otherwise. */
  const inWindow = (
    overrides: Readonly<Record<string, string | undefined>> = {},
  ): Record<string, string> =>
    workerEnv({
      NOTIFICATION_SMS_ADAPTER: 'provider',
      NOTIFICATION_SMS_ENDPOINT: 'https://smsc.hubtel.com/v1/messages',
      NOTIFICATION_SMS_TIMEOUT_MS: '8000',
      HUBTEL_SMS_CLIENT_ID: CLIENT_ID,
      HUBTEL_SMS_CLIENT_SECRET: CLIENT_SECRET,
      HUBTEL_SMS_SENDER_ID: 'Melarc',
      DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-10-29-SMS',
      DELIVERY_PROVIDER_ALLOWLIST: '+233201234567',
      DELIVERY_PROVIDER_MESSAGE_CAP: '20',
      DELIVERY_PROVIDER_WINDOW_ENDS_AT: '2026-11-05T23:59:59Z',
      ...overrides,
    });
  const load = (env: Readonly<Record<string, string | undefined>>) =>
    loadWorkerConfig(env, { now: NOW });
  const acceptedAt = (env: Readonly<Record<string, string | undefined>>): WorkerConfig => {
    const result = load(env);
    if (!result.ok) throw new Error(`refused: ${result.problems.map((p) => p.key).join(', ')}`);
    return result.config;
  };
  const refusedKeys = (env: Readonly<Record<string, string | undefined>>): string[] => {
    const result = load(env);
    return result.ok ? [] : result.problems.map((problem) => problem.key).toSorted();
  };
  const problemKinds = (env: Readonly<Record<string, string | undefined>>): string[] => {
    const result = load(env);
    return result.ok ? [] : result.problems.map((problem) => problem.problem);
  };

  // Break caught: the lane selecting a provider by default, or holding provider detail when nothing was selected.
  it('selects capture when nothing is set, and holds no provider detail and no window', () => {
    const config = acceptedAt(workerEnv());
    expect(config.delivery.notificationSms).toEqual({ kind: 'capture' });
    expect(config.delivery.providerWindow).toBeUndefined();
  });

  // Break caught: the local window refused although it is complete, or accepted with the detail left out of what the lane is built from.
  it('accepts a real provider in a local run inside a complete window, and holds what the lane is built from', () => {
    const config = acceptedAt(inWindow());
    const { notificationSms } = config.delivery;
    expect(notificationSms.kind).toBe('provider');
    if (notificationSms.kind !== 'provider') throw new Error('unreachable');
    expect(notificationSms).toMatchObject({
      endpoint: 'https://smsc.hubtel.com/v1/messages',
      timeoutMs: 8000,
      hubtel: { senderId: 'Melarc' },
    });
    expect(notificationSms.hubtel.clientId.reveal()).toBe(CLIENT_ID);
    expect(notificationSms.hubtel.clientSecret.reveal()).toBe(CLIENT_SECRET);
    expect(config.delivery.providerWindow).toEqual({
      approvalRef: 'OWNER-2026-10-29-SMS',
      allowList: ['+233201234567'],
      messageCap: 20,
      endsAt: new Date('2026-11-05T23:59:59Z'),
    });
    expect(Object.isFrozen(config.delivery.providerWindow)).toBe(true);
    expect(Object.isFrozen(notificationSms)).toBe(true);
  });

  // Break caught (the owner's order of 5 December 2026): a local run refusing the lane's real provider for want of a window.
  it('accepts a real provider in a local run with no window at all, and holds none', () => {
    const none = Object.fromEntries(GUARDS.map((key) => [key, undefined]));
    const config = acceptedAt(inWindow(none));

    expect(config.delivery.notificationSms.kind).toBe('provider');
    expect(config.delivery.providerWindow).toBeUndefined();
  });

  // Break caught: a half window, which looks like a fence and is not one: any of the four set means all four are.
  it.each(GUARDS)('refuses a window without %s', (key) => {
    expect(refusedKeys(inWindow({ [key]: undefined }))).toEqual([key]);
    expect(problemKinds(inWindow({ [key]: undefined }))).toEqual(['missing']);
  });

  // Break caught: a provider selected without the detail it is built from, which would fail at the first send and not at the start.
  it.each(HUBTEL)('refuses a real provider without %s', (key) => {
    expect(refusedKeys(inWindow({ [key]: undefined }))).toEqual([key]);
    expect(problemKinds(inWindow({ [key]: undefined }))).toEqual(['missing']);
  });

  // Break caught: a window with no end, one that has ended, one that is open for longer than the controlled fortnight, or one whose end
  // is a local time (an instant that moves with the machine's zone).
  it.each([
    ['in the past', '2026-10-29T11:59:59Z'],
    ['now', '2026-10-29T12:00:00Z'],
    ['more than fourteen days away', '2026-11-12T12:00:01Z'],
    ['without the Z of UTC', '2026-11-05T23:59:59'],
    ['with an offset', '2026-11-05T23:59:59+01:00'],
    ['a date only', '2026-11-05'],
    ['not an instant', 'soon'],
  ])('refuses a window end that is %s', (_label, endsAt) => {
    expect(refusedKeys(inWindow({ DELIVERY_PROVIDER_WINDOW_ENDS_AT: endsAt }))).toEqual([
      'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
    ]);
  });

  it('accepts a window that ends within fourteen days, to the second', () => {
    expect(
      acceptedAt(inWindow({ DELIVERY_PROVIDER_WINDOW_ENDS_AT: '2026-11-12T12:00:00Z' })).delivery
        .providerWindow?.endsAt,
    ).toEqual(new Date('2026-11-12T12:00:00Z'));
    expect(
      acceptedAt(inWindow({ DELIVERY_PROVIDER_WINDOW_ENDS_AT: '2026-10-29T12:00:01Z' })).delivery
        .providerWindow?.endsAt,
    ).toEqual(new Date('2026-10-29T12:00:01Z'));
  });

  // Break caught: a cap that is not a whole number of messages from one to a thousand, or that reads text as a number.
  it.each([['0'], ['1001'], ['-1'], ['2.5'], ['many'], ['1e2'], [' 20']])(
    'refuses a message cap of %s',
    (cap) => {
      expect(refusedKeys(inWindow({ DELIVERY_PROVIDER_MESSAGE_CAP: cap }))).toEqual([
        'DELIVERY_PROVIDER_MESSAGE_CAP',
      ]);
    },
  );

  it.each([['1'], ['20'], ['1000']])('accepts a message cap of %s', (cap) => {
    expect(
      acceptedAt(inWindow({ DELIVERY_PROVIDER_MESSAGE_CAP: cap })).delivery.providerWindow
        ?.messageCap,
    ).toBe(Number(cap));
  });

  // Break caught: a sender ID Hubtel cannot show (3 to 11 letters or digits), found at the first send and not at the start.
  it.each([['Me'], ['Melarc Logistics'], ['Mel arc'], ['Melarc!'], ['Mélarc']])(
    'refuses the sender ID %j',
    (senderId) => {
      expect(refusedKeys(inWindow({ HUBTEL_SMS_SENDER_ID: senderId }))).toEqual([
        'HUBTEL_SMS_SENDER_ID',
      ]);
    },
  );

  it.each([['Melarc'], ['MELARC01'], ['A1B2C3'], ['Mel']])(
    'accepts the sender ID %j',
    (senderId) => {
      expect(acceptedAt(inWindow({ HUBTEL_SMS_SENDER_ID: senderId }))).toBeDefined();
    },
  );

  // Break caught: the provider's settings read with capture, where there is no provider to take them; and the window's guards read
  // where there is no real provider to guard.
  it.each([...HUBTEL, ...GUARDS])('refuses %s with capture', (key) => {
    // Only the key under test stays: every other setting of the provider and the window is taken away.
    const others: readonly string[] = [...HUBTEL, ...GUARDS].filter((other) => other !== key);
    const env = Object.fromEntries(
      Object.entries(inWindow({ NOTIFICATION_SMS_ADAPTER: 'capture' })).filter(
        ([name]) => !others.includes(name),
      ),
    );
    expect(refusedKeys(env)).toEqual([key]);
  });

  // Break caught: plain http reaching a host that is not this machine, which would put the credentials on a network.
  it('takes plain http to a loopback host in a local run only, and https anywhere', () => {
    expect(
      acceptedAt(inWindow({ NOTIFICATION_SMS_ENDPOINT: 'http://127.0.0.1:4010/v1/messages' })),
    ).toBeDefined();
    expect(
      refusedKeys(inWindow({ NOTIFICATION_SMS_ENDPOINT: 'http://smsc.hubtel.com/v1/messages' })),
    ).toEqual(['NOTIFICATION_SMS_ENDPOINT']);
    expect(refusedKeys(inWindow({ NOTIFICATION_SMS_ENDPOINT: 'not a url' }))).toEqual([
      'NOTIFICATION_SMS_ENDPOINT',
    ]);
  });

  // Break caught: Staging not held to the same window as a local run, or production asked for a window it must not have.
  it('holds Staging to the same window, and production to a real provider without one', () => {
    const staging = (over: Record<string, string | undefined> = {}) =>
      inWindow({ NODE_ENV: 'production', APP_ENV: 'staging', ...over });
    expect(acceptedAt(staging())).toBeDefined();
    for (const key of GUARDS) {
      expect(refusedKeys(staging({ [key]: undefined }))).toEqual([key]);
    }

    const production = (over: Record<string, string | undefined> = {}) =>
      workerEnv({
        NODE_ENV: 'production',
        APP_ENV: 'production',
        DELIVERY_CAPTURE_DIRECTORY: undefined,
        DELIVERY_EMAIL_ADAPTER: 'provider',
        DELIVERY_EMAIL_ENDPOINT: 'https://email.example.test/v1',
        DELIVERY_EMAIL_TIMEOUT_MS: '5000',
        DELIVERY_SMS_ADAPTER: 'provider',
        DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
        DELIVERY_SMS_TIMEOUT_MS: '5000',
        NOTIFICATION_SMS_ADAPTER: 'provider',
        NOTIFICATION_SMS_ENDPOINT: 'https://smsc.hubtel.com/v1/messages',
        NOTIFICATION_SMS_TIMEOUT_MS: '8000',
        HUBTEL_SMS_CLIENT_ID: CLIENT_ID,
        HUBTEL_SMS_CLIENT_SECRET: CLIENT_SECRET,
        HUBTEL_SMS_SENDER_ID: 'Melarc',
        ...over,
      });
    // The environment may still name what production refuses elsewhere (the local key custody): only the notification keys are asked about.
    const notificationKeys = (env: Record<string, string>): string[] =>
      refusedKeys(env).filter(
        (key) =>
          key.startsWith('NOTIFICATION_') ||
          key.startsWith('HUBTEL_') ||
          (GUARDS as readonly string[]).includes(key),
      );
    expect(notificationKeys(production())).toEqual([]);
    for (const key of GUARDS) {
      expect(notificationKeys(production({ [key]: inWindow()[key] }))).toContain(key);
    }
  });

  // Break caught: production selecting capture for its text messages, which would drop them quietly.
  it('refuses capture for the notification SMS in production', () => {
    const production = workerEnv({
      NODE_ENV: 'production',
      APP_ENV: 'production',
      DELIVERY_CAPTURE_DIRECTORY: undefined,
      DELIVERY_EMAIL_ADAPTER: 'provider',
      DELIVERY_EMAIL_ENDPOINT: 'https://email.example.test/v1',
      DELIVERY_EMAIL_TIMEOUT_MS: '5000',
      DELIVERY_SMS_ADAPTER: 'provider',
      DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
      DELIVERY_SMS_TIMEOUT_MS: '5000',
      ...HUBTEL_SETTINGS,
      ...RESEND_SETTINGS,
      ...CEILING_SETTINGS,
    });
    expect(refusedKeys(production)).toContain('NOTIFICATION_SMS_ADAPTER');
  });

  // Break caught (the owner's decisions of 5 December 2026): the credential channels left capture-only in a local run, a real credential channel refused for
  // want of a window (in development everything is open), or half of a window taken for a fence.
  it('lets the credential channels use a real provider in a local run, with no window or a whole one, and not half of one', () => {
    const sms = {
      DELIVERY_SMS_ADAPTER: 'provider',
      DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
      DELIVERY_SMS_TIMEOUT_MS: '5000',
      ...HUBTEL_SETTINGS,
    };
    const window = Object.fromEntries(GUARDS.map((key) => [key, inWindow()[key]]));

    expect(refusedKeys(workerEnv(sms))).toEqual([]);
    expect(refusedKeys(workerEnv({ ...sms, ...window }))).toEqual([]);
    for (const key of GUARDS) {
      expect(refusedKeys(workerEnv({ ...sms, ...window, [key]: undefined })), key).toEqual([key]);
    }
  });

  // Break caught: a credential, or the sender's secret, printed by a problem, by the config's JSON or by its inspected form.
  it('prints no credential: not in a problem, not in the configuration', () => {
    const config = acceptedAt(inWindow());
    for (const text of [
      JSON.stringify(config),
      inspect(config, { depth: 10, showHidden: true }),
      JSON.stringify(config.delivery.notificationSms),
    ]) {
      expect(text).not.toContain(CLIENT_ID);
      expect(text).not.toContain(CLIENT_SECRET);
    }
    const refused = load(
      inWindow({ DELIVERY_PROVIDER_MESSAGE_CAP: 'many', HUBTEL_SMS_SENDER_ID: 'x' }),
    );
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).not.toContain(CLIENT_ID);
    expect(JSON.stringify(refused)).not.toContain(CLIENT_SECRET);
  });

  // Break caught: a keys list that does not name the new settings, so that the example and the deployment document are not held to them.
  it('names its settings among the keys only the worker reads', () => {
    for (const key of [...HUBTEL, ...GUARDS, 'NOTIFICATION_SMS_ADAPTER']) {
      expect(WORKER_ONLY_KEYS as readonly string[], key).toContain(key);
      expect(WORKER_CONFIG_KEYS, key).toContain(key);
    }
  });

  // Break caught: the composition trusting the loader alone: a configuration made by hand is judged by the same rule.
  it('judges a configuration made by hand as it judges the environment', () => {
    const config = acceptedAt(inWindow());
    expect(() => {
      assertWorkerConfigAccepted(config);
    }).not.toThrow();
    const { providerWindow: window, ...delivery } = config.delivery;
    if (window === undefined) throw new Error('unreachable');
    // A local run needs no window (the owner's order of 5 December 2026), Staging does, and a window that exists is whole.
    expect(() => {
      assertWorkerConfigAccepted({ ...config, delivery });
    }).not.toThrow();
    expect(() => {
      assertWorkerConfigAccepted({ ...config, appEnv: 'staging', delivery });
    }).toThrow(WorkerConfigRefusedError);
    const { messageCap: _cap, ...half } = window;
    expect(_cap).toBeDefined();
    expect(() => {
      assertWorkerConfigAccepted({ ...config, delivery: { ...delivery, providerWindow: half } });
    }).toThrow(WorkerConfigRefusedError);
    expect(() => {
      assertWorkerConfigAccepted({ ...config, appEnv: 'production' });
    }).toThrow(WorkerConfigRefusedError);
  });
});

// The owner's order of 5 December 2026: the credential messages (setup, recovery and re-enrolment links) and the lane's e-mails are sent for real, through
// Hubtel for a text and Resend for an e-mail, and in development everything is open (the order of that evening): a local run needs no window and no ceiling
// and may use any address or number; a ceiling on the credential messages is there to be set (both limits or neither), never demanded.
describe('the real credential channels, their credentials and their ceiling (5 December 2026)', () => {
  /** A local run with both credential channels real, the window complete and the ceiling set, unless a test says otherwise. */
  const local = (over: Readonly<Record<string, string | undefined>> = {}): Record<string, string> =>
    workerEnv({ ...providerChannels(), ...providerWindow(), ...CEILING_SETTINGS, ...over });
  /** A local run with both credential channels real and nothing fenced: no window and no ceiling. */
  const open = (over: Readonly<Record<string, string | undefined>> = {}): Record<string, string> =>
    workerEnv({ ...providerChannels(), ...over });
  const CEILING_KEYS = [
    'DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY',
    'DELIVERY_CREDENTIAL_MAX_PER_DAY',
  ] as const;
  const email = {
    DELIVERY_EMAIL_ADAPTER: 'capture',
    DELIVERY_EMAIL_ENDPOINT: undefined,
    DELIVERY_EMAIL_TIMEOUT_MS: undefined,
  };
  const sms = {
    DELIVERY_SMS_ADAPTER: 'capture',
    DELIVERY_SMS_ENDPOINT: undefined,
    DELIVERY_SMS_TIMEOUT_MS: undefined,
  };

  // Break caught: a channel built without what it is sent through, which would fail at the first message and not at the start.
  it('holds what the channels are built from: Hubtel’s credentials, Resend’s key and sender, and the ceiling', () => {
    const { delivery } = loaded(local());

    expect(delivery.email).toMatchObject({
      kind: 'provider',
      endpoint: 'https://email.example.test/v1',
    });
    expect(delivery.sms).toMatchObject({
      kind: 'provider',
      endpoint: 'https://sms.example.test/v1',
    });
    expect(delivery.hubtel?.senderId).toBe('Melarc');
    expect(delivery.hubtel?.clientId.reveal()).toBe(HUBTEL_ID);
    expect(delivery.hubtel?.clientSecret.reveal()).toBe(HUBTEL_SECRET);
    expect(delivery.resend?.from).toBe('Melarc <no-reply@mail.example.test>');
    expect(delivery.resend?.apiKey.reveal()).toBe(RESEND_KEY);
    expect(delivery.credentialCeiling).toEqual({ perPersonPerDay: 10, perDay: 500 });
  });

  // Break caught (the owner's order of 5 December 2026: in development everything is open): a local run refused, or fenced, for want of a window or a ceiling.
  it('starts a local run with no window and no ceiling, and holds neither', () => {
    const { delivery } = loaded(open());

    expect(delivery.email.kind).toBe('provider');
    expect(delivery.sms.kind).toBe('provider');
    expect(delivery.providerWindow).toBeUndefined();
    expect(delivery.credentialCeiling).toBeUndefined();
  });

  // Break caught: a provider's detail held, or a ceiling demanded, where every credential channel is on capture.
  it('holds none of them with the credential channels on capture', () => {
    const { delivery } = loaded(workerEnv());

    expect(delivery.hubtel).toBeUndefined();
    expect(delivery.resend).toBeUndefined();
    expect(delivery.credentialCeiling).toBeUndefined();
  });

  // Break caught: a real e-mail channel with no key or no sender: the first message would be refused by the provider.
  it.each(['RESEND_API_KEY', 'RESEND_FROM_ADDRESS'])(
    'requires %s with a real e-mail channel',
    (key) => {
      expect(keysOf(local({ [key]: undefined }))).toEqual([key]);
      expect(problemsOf(local({ [key]: undefined }))[0]?.problem).toBe('missing');
    },
  );

  // Break caught: Resend's settings read where the e-mail channel is on capture and there is no provider to take them.
  it.each(['RESEND_API_KEY', 'RESEND_FROM_ADDRESS'] as const)(
    'refuses %s with the e-mail channel on capture',
    (key) => {
      const env = local({
        ...email,
        RESEND_API_KEY: undefined,
        RESEND_FROM_ADDRESS: undefined,
        [key]: RESEND_SETTINGS[key],
      });

      expect(keysOf(env)).toEqual([key]);
    },
  );

  // Break caught: a sender that no provider can show: a name with no address, an address with a line break (a header hidden in it).
  it.each([
    ['no address', 'Melarc'],
    ['a name alone in brackets', '<no-reply@mail.example.test>'],
    ['a line break', 'Melarc <no-reply@mail.example.test>\nBcc: x@example.test'],
    ['an address with no dotted domain', 'no-reply@localhost'],
    ['a name with a quote', 'Mel"arc <no-reply@mail.example.test>'],
  ])('refuses %s as the sender of an e-mail', (_label, from) => {
    expect(keysOf(local({ RESEND_FROM_ADDRESS: from }))).toEqual(['RESEND_FROM_ADDRESS']);
  });

  it.each(['no-reply@mail.example.test', 'Melarc <no-reply@mail.example.test>'])(
    'accepts %s as the sender of an e-mail',
    (from) => {
      expect(loaded(local({ RESEND_FROM_ADDRESS: from })).delivery.resend?.from).toBe(from);
    },
  );

  // Break caught: Hubtel's credentials required only for the lane, so that a real credential text channel starts with none; or kept where no text channel is real.
  it.each(['HUBTEL_SMS_CLIENT_ID', 'HUBTEL_SMS_CLIENT_SECRET', 'HUBTEL_SMS_SENDER_ID'])(
    'requires %s while the credential text channel is real, though the lane is on capture',
    (key) => {
      expect(keysOf(local({ [key]: undefined }))).toEqual([key]);
    },
  );

  it('refuses Hubtel’s credentials while no text channel is real', () => {
    expect(keysOf(local(sms)).toSorted()).toEqual([
      'HUBTEL_SMS_CLIENT_ID',
      'HUBTEL_SMS_CLIENT_SECRET',
      'HUBTEL_SMS_SENDER_ID',
    ]);
  });

  // Break caught: a real e-mail channel whose text channel is on capture being refused, or its window; the channels are chosen one by one.
  it('lets the e-mail channel be real while the text channel is on capture, and the reverse', () => {
    const emailOnly = {
      ...sms,
      ...Object.fromEntries(Object.keys(HUBTEL_SETTINGS).map((key) => [key, undefined])),
    };
    const smsOnly = { ...email, RESEND_API_KEY: undefined, RESEND_FROM_ADDRESS: undefined };

    expect(loaded(local(emailOnly)).delivery).toMatchObject({
      email: { kind: 'provider' },
      sms: { kind: 'capture' },
    });
    expect(loaded(local(emailOnly)).delivery.hubtel).toBeUndefined();
    expect(loaded(local(smsOnly)).delivery).toMatchObject({
      email: { kind: 'capture' },
      sms: { kind: 'provider' },
    });
    expect(loaded(local(smsOnly)).delivery.resend).toBeUndefined();
  });

  // Break caught: a ceiling demanded (the owner's order: everything open in development), or half of one taken for the whole: a limit left out would read as none.
  it.each([
    ['DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY', 'DELIVERY_CREDENTIAL_MAX_PER_DAY'],
    ['DELIVERY_CREDENTIAL_MAX_PER_DAY', 'DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY'],
  ] as const)('takes %s only together with %s', (given, other) => {
    // Either channel alone is enough: the other is on capture, with nothing of its provider's left in the environment.
    const emailCaptured = { ...email, RESEND_API_KEY: undefined, RESEND_FROM_ADDRESS: undefined };
    const smsCaptured = {
      ...sms,
      ...Object.fromEntries(Object.keys(HUBTEL_SETTINGS).map((k) => [k, undefined])),
    };

    for (const channels of [{}, emailCaptured, smsCaptured]) {
      const half = open({ ...channels, [given]: CEILING_SETTINGS[given] });
      expect(keysOf(half)).toEqual([other]);
      expect(problemsOf(half)[0]?.problem).toBe('missing');
    }
  });

  it('holds a ceiling that is set, and none that is not', () => {
    expect(loaded(open(CEILING_SETTINGS)).delivery.credentialCeiling).toEqual({
      perPersonPerDay: 10,
      perDay: 500,
    });
    expect(loaded(open()).delivery.credentialCeiling).toBeUndefined();
  });

  it.each(CEILING_KEYS)('refuses %s with both credential channels on capture', (key) => {
    const env = workerEnv({ [key]: CEILING_SETTINGS[key] });

    expect(keysOf(env)).toEqual([key]);
  });

  // Break caught: a ceiling that is not a whole number within its bounds, which would read text as a number or let a day be unbounded.
  it.each([['0'], ['1001'], ['-1'], ['2.5'], ['many'], ['1e2'], [' 10']])(
    'refuses a person’s ceiling of %j',
    (value) => {
      expect(keysOf(local({ DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: value }))).toEqual([
        'DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY',
      ]);
    },
  );

  it.each([['0'], ['100001'], ['-1'], ['2.5'], ['many']])(
    'refuses a day’s ceiling of %j',
    (value) => {
      expect(keysOf(local({ DELIVERY_CREDENTIAL_MAX_PER_DAY: value }))).toEqual([
        'DELIVERY_CREDENTIAL_MAX_PER_DAY',
      ]);
    },
  );

  // Break caught: a person allowed more in a day than the platform sends in all, which no day could reach.
  it('refuses a person’s ceiling above the day’s, and accepts them equal', () => {
    expect(
      keysOf(
        local({
          DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '600',
          DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
        }),
      ),
    ).toEqual(['DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY']);
    expect(
      loaded(
        local({
          DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '500',
          DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
        }),
      ).delivery.credentialCeiling,
    ).toEqual({ perPersonPerDay: 500, perDay: 500 });
  });

  // Break caught: a key, a secret or a sender turning up in a problem, in the configuration's JSON or in its inspected form.
  it('prints no key and no secret: not in a problem, not in the configuration', () => {
    const config = loaded(local());
    for (const text of [JSON.stringify(config), inspect(config, { depth: 10, showHidden: true })]) {
      for (const secret of [RESEND_KEY, HUBTEL_ID, HUBTEL_SECRET])
        expect(text).not.toContain(secret);
    }
    const refused = loadWorkerConfig(
      local({ DELIVERY_CREDENTIAL_MAX_PER_DAY: 'many', RESEND_FROM_ADDRESS: 'x' }),
    );
    expect(refused.ok).toBe(false);
    for (const secret of [RESEND_KEY, HUBTEL_ID, HUBTEL_SECRET]) {
      expect(JSON.stringify(refused)).not.toContain(secret);
    }
  });

  // Break caught: the composition trusting the loader alone: a configuration made by hand is judged by the same rules.
  it('judges a configuration made by hand: a real credential channel without its key or its credentials is refused, and without a ceiling is not', () => {
    const config = loaded(local());
    expect(() => {
      assertWorkerConfigAccepted(config);
    }).not.toThrow();

    const { credentialCeiling: ceiling, ...withoutCeiling } = config.delivery;
    const { resend, ...withoutResend } = config.delivery;
    const { hubtel, ...withoutHubtel } = config.delivery;
    expect([ceiling, resend, hubtel].every((held) => held !== undefined)).toBe(true);
    expect(() => {
      assertWorkerConfigAccepted({ ...config, delivery: withoutCeiling });
    }).not.toThrow();
    for (const delivery of [withoutResend, withoutHubtel]) {
      expect(() => {
        assertWorkerConfigAccepted({ ...config, delivery });
      }).toThrow(WorkerConfigRefusedError);
    }
  });
});
