import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { randomKey } from '../src/test-support/config-env.js';
import {
  DEADLINES,
  freePort,
  killAll,
  requireBuild,
  start,
  WORKER_FIXTURE,
  WORKER_MAIN,
  type Finished,
} from './support/api-process.js';

beforeAll(requireBuild);
afterEach(killAll);

/** A valid worker login that nothing listens on: the worker's pool connects lazily, so a start is accepted and every claim fails. */
const UNREACHABLE = 'postgres://melarc_worker_runtime:ENV-SECRET-WORKER@127.0.0.1:1/melarc';
const API_ROOT = resolve(import.meta.dirname, '..');

/** The worker's environment for a local run with nothing behind it, with the key material fresh and the sink given. */
function env(over: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'local',
    DATABASE_WORKER_URL: UNREACHABLE,
    KEY_CUSTODY: 'local',
    KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${randomKey()}`,
    KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '1',
    DELIVERY_CAPTURE_DIRECTORY: join(tmpdir(), 'melarc-worker-process-test-sink'),
    DELIVERY_WORKER_POLL_INTERVAL_MS: '100',
    PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
    DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
    SHUTDOWN_TIMEOUT_MS: '4000',
    ...over,
  };
}

const lines = (finished: { readonly stdout: string }): Record<string, unknown>[] =>
  finished.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const messages = (finished: Finished): unknown[] => lines(finished).map((line) => line.msg);

/** A wait for something a process prints, as long as the wait for the API to be ready: the worker starts as slowly under load (the owner's decision of 27 October 2026). */
async function until(
  condition: () => boolean,
  what: string,
  ms: number = DEADLINES.ready,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

describe('the delivery worker refuses to start on settings it cannot accept (S0.18)', () => {
  // Break caught: a worker that starts on a bad configuration, or a refusal that names a value (a password in the URL, a key).
  it('exits 1 with one line that names the keys and no value', async () => {
    const running = start(
      WORKER_MAIN,
      env({
        DATABASE_WORKER_URL: 'postgres://melarc_api_runtime:ENV-SECRET-WRONG@127.0.0.1:1/melarc',
        KEY_CREDENTIAL_DELIVERY_MATERIAL: '1:SENTINEL-NOT-A-KEY',
      }),
    );

    const finished = await running.waitForExit(DEADLINES.finish, 'did not refuse by itself');

    expect(finished).toMatchObject({ code: 1, signal: null, stdout: '' });
    const record = JSON.parse(finished.stderr) as {
      service: string;
      msg: string;
      problems: { key: string }[];
    };
    expect(finished.stderr.trimEnd().split('\n')).toHaveLength(1);
    expect(record).toMatchObject({
      service: 'melarc-delivery-worker',
      msg: 'Invalid configuration: the delivery worker will not start',
    });
    expect(record.problems.map((problem) => problem.key).toSorted()).toEqual([
      'DATABASE_WORKER_URL',
      'KEY_CREDENTIAL_DELIVERY_MATERIAL',
    ]);
    expect(finished.stderr).not.toContain('ENV-SECRET-WRONG');
    expect(finished.stderr).not.toContain('SENTINEL-NOT-A-KEY');
  });

  // Break caught: a deployed worker that carries the API's connection, which turns the worker's compromise into the API's.
  it('refuses a Staging environment that carries the API’s database URL', async () => {
    const running = start(
      WORKER_MAIN,
      env({
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        DATABASE_URL: 'postgres://melarc_api_runtime:ENV-SECRET-API@127.0.0.1:1/melarc',
      }),
    );

    const finished = await running.waitForExit(DEADLINES.finish, 'did not refuse by itself');

    expect(finished.code).toBe(1);
    expect((JSON.parse(finished.stderr) as { problems: { key: string }[] }).problems).toEqual([
      expect.objectContaining({ key: 'DATABASE_URL', problem: 'invalid' }),
    ]);
    expect(finished.stderr).not.toContain('ENV-SECRET-API');
  });

  /** A real e-mail channel with everything it is built from (the endpoint, Resend's key and sender): the window and the ceiling are what each test decides. */
  const realEmail = {
    DELIVERY_EMAIL_ADAPTER: 'provider',
    DELIVERY_EMAIL_ENDPOINT: 'https://email.example.test/v1',
    DELIVERY_EMAIL_TIMEOUT_MS: '5000',
    RESEND_API_KEY: 'SENTINEL-RESEND-KEY-re-process',
    RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
  };
  const ceiling = {
    DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
    DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
  };
  const wholeWindow = (): Record<string, string> => ({
    DELIVERY_PROVIDER_APPROVAL_REF: 'G3-2026-001',
    DELIVERY_PROVIDER_ALLOWLIST: 'staff@example.test',
    DELIVERY_PROVIDER_MESSAGE_CAP: '20',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  });

  // Break caught (the owner's decisions of 5 December 2026, which replaced the rule of 11 October 2026): a Staging worker starting with a real provider and no
  // controlled window, which is how a pipeline would send to real people. The loader refuses before anything is composed, naming the four settings of the
  // window and no value. (A local run has no window unless it sets one: the next tests.)
  it('refuses a real provider in Staging that has no controlled window, naming the settings only', async () => {
    const running = start(
      WORKER_MAIN,
      env({ NODE_ENV: 'production', APP_ENV: 'staging', ...realEmail }),
    );

    const finished = await running.waitForExit(DEADLINES.finish, 'did not refuse by itself');

    expect(finished).toMatchObject({ code: 1, signal: null, stdout: '' });
    const record = JSON.parse(finished.stderr) as { msg: string; problems: { key: string }[] };
    expect(record.msg).toBe('Invalid configuration: the delivery worker will not start');
    expect(record.problems.map((problem) => problem.key).toSorted()).toEqual([
      'DELIVERY_PROVIDER_ALLOWLIST',
      'DELIVERY_PROVIDER_APPROVAL_REF',
      'DELIVERY_PROVIDER_MESSAGE_CAP',
      'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
    ]);
    expect(finished.stderr).not.toContain('email.example.test');
    expect(finished.stderr).not.toContain('SENTINEL-RESEND-KEY');
  });

  // Break caught: a real credential channel refused over words the owner approved on 5 December 2026 (the worker could never start with one), or started
  // with the window around it missing. The approval is in the code, bound to the digest of the exact words; a changed word is a draft again and the unit
  // tests of the composition hold the refusal over drafts. The worker starts, says so, and is stopped before it sends anything (its database is away).
  it('starts with a real credential channel over the approved words, once the whole window is configured', async () => {
    const running = start(
      WORKER_MAIN,
      env({
        NODE_ENV: 'production',
        APP_ENV: 'staging',
        ...realEmail,
        ...ceiling,
        ...wholeWindow(),
      }),
    );
    await until(() => running.stdout.includes('delivery worker started'), 'the worker to start');

    const finished = await running.stop('SIGKILL');

    expect(messages(finished)).toContain('delivery worker started');
    expect(finished.stdout).not.toContain('SENTINEL-RESEND-KEY');
    expect(finished.stdout).not.toContain('email.example.test');
    expect(finished.stderr).not.toContain('SENTINEL-RESEND-KEY');
  });

  // Break caught (the owner's order of 5 December 2026: in development everything is open): a local run refused for want of a window or a ceiling, which would
  // leave the owner unable to use any address or number from their own machine.
  it('starts a local run with a real credential channel and neither a window nor a ceiling', async () => {
    const running = start(WORKER_MAIN, env(realEmail));
    await until(() => running.stdout.includes('delivery worker started'), 'the worker to start');

    const finished = await running.stop('SIGKILL');

    expect(messages(finished)).toContain('delivery worker started');
    expect(finished.stdout).not.toContain('SENTINEL-RESEND-KEY');
    expect(finished.stderr).not.toContain('SENTINEL-RESEND-KEY');
  });

  // Break caught: the capture sink inside the checkout the worker runs from: the source package is built from it.
  it('refuses a capture sink inside the checkout, and creates nothing there', async () => {
    const inside = resolve(API_ROOT, 'melarc-sink-inside-the-checkout');
    const running = start(WORKER_MAIN, env({ DELIVERY_CAPTURE_DIRECTORY: inside }));

    const finished = await running.waitForExit(DEADLINES.finish, 'did not refuse by itself');

    expect(finished.code).toBe(1);
    expect((JSON.parse(finished.stderr) as { err: { type: string } }).err.type).toBe(
      'CaptureDirectoryInsideCheckoutError',
    );
    expect(existsSync(inside)).toBe(false);
  });
});

describe('the real worker’s private metrics endpoint (S0.68)', () => {
  // Break caught: a worker that starts claiming messages with its monitoring port taken, or one that fails to start and is then left alive
  // by the listener it did open.
  it('stops, with exit code 1 and one fatal line, when the port of its metrics endpoint is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolveListen) => blocker.listen(0, '127.0.0.1', resolveListen));
    const { port } = blocker.address() as { port: number };
    try {
      const running = start(WORKER_MAIN, env({ DELIVERY_WORKER_METRICS_PORT: String(port) }));

      const finished = await running.waitForExit(DEADLINES.finish, 'did not stop by itself');

      expect(finished.code).toBe(1);
      const said = messages(finished);
      expect(said).toContain('the metrics endpoint could not start');
      expect(said).not.toContain('delivery worker started');
    } finally {
      await new Promise((resolveClose) => blocker.close(resolveClose));
    }
  });

  // Break caught: an endpoint that answers 200 with the counters alone while the queue cannot be read, which an alert would read as a
  // backlog of nothing. With the database away the age of the oldest due message cannot be known, and the scrape says so.
  it('opens before it claims anything, and answers 503 while its database is away', async () => {
    const port = await freePort();
    const running = start(WORKER_MAIN, env({ DELIVERY_WORKER_METRICS_PORT: String(port) }));
    await until(() => running.stdout.includes('delivery worker started'), 'the worker to start');

    const response = await fetch(`http://127.0.0.1:${String(port)}/metrics`, {
      signal: AbortSignal.timeout(DEADLINES.ready),
    });

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('Service Unavailable');
    expect(messages(await running.stop('SIGKILL'))).toContain('metrics endpoint listening');
  });
});

describe('a real worker process and its stop signal (S0.18; OB-24)', () => {
  // Break caught: a stop that does not stop the lanes, or leaves the process alive, or reports a clean end it did not make. The
  // fixture signals itself, so this runs on Windows as well: process.emit reaches the same handlers.
  it('stops by itself on a stop signal, with exit code 0, and says what it did', async () => {
    const running = start(WORKER_FIXTURE, env(), ['plain', '--signal-itself']);

    const finished = await running.waitForExit(DEADLINES.finish, 'did not end by itself');

    expect(finished).toMatchObject({ code: 0, signal: null, stderr: '' });
    const said = messages(finished);
    expect(said).toEqual(
      expect.arrayContaining([
        'delivery worker started',
        'signal received',
        'delivery worker stopping',
        'delivery worker stopped',
        'shutdown complete',
      ]),
    );
    expect(said.indexOf('signal received')).toBeLessThan(said.indexOf('delivery worker stopped'));
    expect(said).not.toContain('exiting now');
    // The worker as composed reads every kind of record it is given, and does not say a reader is missing (S0.69).
    expect(said.some((line) => String(line).includes('not built yet'))).toBe(false);
    expect(finished.stdout).not.toContain('ENV-SECRET-WORKER');
    expect(lines(finished).find((line) => line.msg === 'delivery worker started')).toMatchObject({
      service: 'melarc-delivery-worker',
    });
  });

  // Break caught: the same, through a real signal from the operating system. Windows cannot deliver a graceful SIGTERM to a child
  // process (it ends the child outright), so this runs on Linux and macOS (and CI) and is reported as skipped, not passed, on Windows.
  // THIS IS THE WORKER'S REAL-SIGTERM EVIDENCE (plan OB-24): Gate 2 stays pending until it has run on Linux, WSL2 or CI.
  it.skipIf(process.platform === 'win32')(
    'stops by itself after a real SIGTERM, with exit code 0',
    async () => {
      const running = start(WORKER_MAIN, env());
      await until(() => running.stdout.includes('delivery worker started'), 'the worker to start');

      running.signal('SIGTERM');
      const finished = await running.waitForExit(
        DEADLINES.stop,
        'did not exit by itself after SIGTERM',
      );

      expect(finished).toMatchObject({ code: 0, signal: null, stderr: '' });
      expect(messages(finished)).toEqual(
        expect.arrayContaining(['signal received', 'delivery worker stopped', 'shutdown complete']),
      );
    },
  );
});
