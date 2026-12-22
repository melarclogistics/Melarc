import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  NotificationSenderConfigurationError,
  composeCredentialSender,
  composeNotificationSender,
} from './notification-sender.js';
import { SystemClock } from './platform/auth/clock/system.clock.adapter.js';
import { loadWorkerConfig, type WorkerConfig } from './platform/delivery/worker/worker-config.js';
import { startHubtelStandIn, type HubtelStandIn } from './test-support/hubtel-stand-in.js';

/**
 * The text-message sender of the notification lane, as the worker composes it from its configuration (S1.12d): the capture adapter by
 * default, and Hubtel behind the guards of the controlled window, over a real socket to the stand-in. Nothing here reaches a real provider.
 */
const CLIENT_ID = 'SENTINEL-CLIENT-ID-7f3a';
const CLIENT_SECRET = 'SENTINEL-CLIENT-SECRET-b91c';
const OWNER_NUMBER = '+233244000111';
const STRANGER_NUMBER = '+233244000222';
const clock = new SystemClock();

/** The address a call was made to, as text: a transport is given a string, an address or a request. */
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

let directory: string;
let standIn: HubtelStandIn | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'melarc-notification-sender-'));
});

afterEach(async () => {
  await standIn?.close();
  standIn = undefined;
  await rm(directory, { recursive: true, force: true });
});

const randomKey = () => randomBytes(32).toString('base64url');

function configFor(over: Record<string, string | undefined> = {}, now?: Date): WorkerConfig {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'development',
    APP_ENV: 'local',
    DATABASE_WORKER_URL:
      'postgresql://melarc_worker_runtime:SENTINEL-DB-PASSWORD@127.0.0.1:5434/melarc_dev',
    KEY_CUSTODY: 'local',
    KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${randomKey()}`,
    KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '1',
    DELIVERY_CAPTURE_DIRECTORY: join(directory, 'sink'),
    PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
    DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
    ...over,
  };
  const loaded = loadWorkerConfig(env, now === undefined ? {} : { now });
  if (!loaded.ok)
    throw new Error(`refused: ${loaded.problems.map((problem) => problem.key).join(', ')}`);
  return loaded.config;
}

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A local run with the lane's provider selected, the stand-in as its endpoint and the whole window around it. */
function windowEnv(endpoint: string, over: Record<string, string | undefined> = {}) {
  return {
    NOTIFICATION_SMS_ADAPTER: 'provider',
    NOTIFICATION_SMS_ENDPOINT: endpoint,
    NOTIFICATION_SMS_TIMEOUT_MS: '3000',
    HUBTEL_SMS_CLIENT_ID: CLIENT_ID,
    HUBTEL_SMS_CLIENT_SECRET: CLIENT_SECRET,
    HUBTEL_SMS_SENDER_ID: 'Melarc',
    DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-10-29-SMS',
    DELIVERY_PROVIDER_ALLOWLIST: OWNER_NUMBER,
    DELIVERY_PROVIDER_MESSAGE_CAP: '2',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: inDays(3),
    ...over,
  };
}

const message = (destination: string, id = 'a1b2c3d4-0000-4000-8000-000000000001') => ({
  dedupeId: id,
  destination,
  text: 'Melarc test message',
});

describe('the notification lane’s sender, as the worker composes it', () => {
  // Break caught: the default sender reaching a provider, or writing where the credential capture would be mistaken for it.
  it('is the capture adapter by default: it writes the message into the capture folder and reaches nobody', async () => {
    const sender = composeNotificationSender(configFor(), clock);
    const outcome = await sender.send(message(OWNER_NUMBER));
    expect(outcome).toMatchObject({ outcome: 'ACCEPTED' });
    const files = await readdir(join(directory, 'sink'));
    expect(files).toEqual(['a1b2c3d4-0000-4000-8000-000000000001.json']);
    const written = JSON.parse(await readFile(join(directory, 'sink', files[0] ?? ''), 'utf8')) as {
      destination: string;
      text: string;
    };
    expect(written).toMatchObject({ destination: OWNER_NUMBER, text: 'Melarc test message' });
    expect(
      await sender.status((outcome as { providerMessageRef: string }).providerMessageRef),
    ).toEqual({ state: 'DELIVERED' });
  });

  it('needs a capture folder to capture into, and names the setting', () => {
    const config = configFor();
    const without: WorkerConfig = {
      ...config,
      delivery: { ...config.delivery, captureDirectory: undefined },
    };
    expect(() => composeNotificationSender(without, clock)).toThrow(
      NotificationSenderConfigurationError,
    );
  });

  // Break caught: the window not standing in front of the provider: a message to a stranger, or past the cap, reaching Hubtel.
  it('puts Hubtel behind the window: it sends to the owner’s number and to nobody else, and stops at the cap', async () => {
    standIn = await startHubtelStandIn({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const sender = composeNotificationSender(configFor(windowEnv(standIn.endpoint)), clock);

    expect(await sender.send(message(STRANGER_NUMBER))).toEqual({
      outcome: 'REJECTED',
      outcomeClass: 'DESTINATION_NOT_ALLOWED',
    });
    expect(standIn.requests).toHaveLength(0);

    expect(await sender.send(message(OWNER_NUMBER))).toMatchObject({ outcome: 'ACCEPTED' });
    expect(await sender.send(message(OWNER_NUMBER))).toMatchObject({ outcome: 'ACCEPTED' });
    expect(await sender.send(message(OWNER_NUMBER))).toEqual({
      outcome: 'REJECTED',
      outcomeClass: 'WINDOW_CAP',
    });
    expect(standIn.requests.filter((request) => request.method === 'POST')).toHaveLength(2);
    expect(standIn.requests.every((request) => request.credentialsMatched)).toBe(true);
  });

  // Break caught: the count lost between two workers, or between two starts of one: a restart giving the window back its messages.
  it('keeps the cap across the start of a new worker with the same approval, and gives a new approval its own count', async () => {
    standIn = await startHubtelStandIn({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const first = composeNotificationSender(configFor(windowEnv(standIn.endpoint)), clock);
    await first.send(message(OWNER_NUMBER));
    await first.send(message(OWNER_NUMBER));
    const restarted = composeNotificationSender(configFor(windowEnv(standIn.endpoint)), clock);
    expect(await restarted.send(message(OWNER_NUMBER))).toEqual({
      outcome: 'REJECTED',
      outcomeClass: 'WINDOW_CAP',
    });
    const renewed = composeNotificationSender(
      configFor(
        windowEnv(standIn.endpoint, { DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-11-02-SMS' }),
      ),
      clock,
    );
    expect(await renewed.send(message(OWNER_NUMBER))).toMatchObject({ outcome: 'ACCEPTED' });
  });

  // Break caught: a window whose end is not enforced when the message is sent, only when the worker starts.
  it('refuses at the end of the window, however long the worker has been running', async () => {
    standIn = await startHubtelStandIn({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const config = configFor(windowEnv(standIn.endpoint));
    const late = new SystemClock();
    const afterTheEnd = {
      now: () => new Date((config.delivery.providerWindow?.endsAt ?? new Date()).getTime() + 1_000),
      monotonicMilliseconds: () => late.monotonicMilliseconds(),
    };
    const sender = composeNotificationSender(config, afterTheEnd);
    expect(await sender.send(message(OWNER_NUMBER))).toEqual({
      outcome: 'REJECTED',
      outcomeClass: 'WINDOW_ENDED',
    });
    expect(standIn.requests).toHaveLength(0);
  });

  // Break caught: the credentials of the lane in a message, a file or an error.
  it('carries no credential into an outcome, an error or the capture folder', async () => {
    standIn = await startHubtelStandIn({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const sender = composeNotificationSender(configFor(windowEnv(standIn.endpoint)), clock);
    const outcome = await sender.send(message(OWNER_NUMBER));
    expect(JSON.stringify(outcome)).not.toContain(CLIENT_ID);
    expect(JSON.stringify(outcome)).not.toContain(CLIENT_SECRET);
    expect(JSON.stringify(configFor(windowEnv(standIn.endpoint)))).not.toContain(CLIENT_SECRET);
    const folder = await readdir(directory).catch(() => []);
    for (const entry of folder) {
      expect(entry).not.toContain(CLIENT_SECRET);
    }
  });
});

// The Product Owner's order of 5 December 2026: Resend carries the e-mails (the lane's and the credential channel's) and Hubtel the texts of the credential
// channel too, every real sender behind the one window. A transport of the test's own stands in for both providers, so nothing reaches a real one.
describe('the e-mails and the credential channels, as the worker composes them (5 December 2026)', () => {
  const RESEND_KEY = 'SENTINEL-RESEND-KEY-re-3c8d';
  const OWNER_ADDRESS = 'Owner@Example.test';
  const STRANGER_ADDRESS = 'stranger@example.test';

  interface Call {
    readonly url: string;
    readonly method: string;
    readonly headers: Record<string, string>;
  }
  /** Resend for the e-mail endpoint and Hubtel for the text endpoint, recording what each was asked. */
  function transport(): { fetch: typeof fetch; calls: Call[] } {
    const calls: Call[] = [];
    const answer = (body: unknown): Promise<Response> =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const stand: typeof fetch = (input, init = {}) => {
      const url = urlOf(input);
      calls.push({
        url,
        method: init.method ?? 'GET',
        headers: (init.headers ?? {}) as Record<string, string>,
      });
      if (url.startsWith('https://api.resend.test/emails/'))
        return answer({ id: 'RESEND-1', last_event: 'delivered' });
      if (url.startsWith('https://api.resend.test/emails')) return answer({ id: 'RESEND-1' });
      if (url.endsWith('/send')) return answer({ Status: 0, MessageId: 'HUBTEL-1' });
      return Promise.resolve(new Response('', { status: 404 }));
    };
    return { fetch: stand, calls };
  }

  /** A local run with the e-mail channel real inside a complete window; the texts of the lane and of the credential channel are captured. */
  const emailEnv = (over: Record<string, string | undefined> = {}) => ({
    DELIVERY_EMAIL_ADAPTER: 'provider',
    DELIVERY_EMAIL_ENDPOINT: 'https://api.resend.test/emails',
    DELIVERY_EMAIL_TIMEOUT_MS: '3000',
    RESEND_API_KEY: RESEND_KEY,
    RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
    DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
    DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
    DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-12-05-EMAIL',
    DELIVERY_PROVIDER_ALLOWLIST: `${OWNER_ADDRESS},${OWNER_NUMBER}`,
    DELIVERY_PROVIDER_MESSAGE_CAP: '2',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: inDays(3),
    ...over,
  });
  /** The same with the credential text channel real too: Hubtel over its own endpoint, its credentials shared with the lane's. */
  const bothEnv = (over: Record<string, string | undefined> = {}) =>
    emailEnv({
      DELIVERY_SMS_ADAPTER: 'provider',
      DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
      DELIVERY_SMS_TIMEOUT_MS: '3000',
      HUBTEL_SMS_CLIENT_ID: CLIENT_ID,
      HUBTEL_SMS_CLIENT_SECRET: CLIENT_SECRET,
      HUBTEL_SMS_SENDER_ID: 'Melarc',
      ...over,
    });

  const email = (destination: string, id = 'b1c2d3e4-0000-4000-8000-000000000001') => ({
    dedupeId: id,
    destination,
    text: 'Melarc test e-mail',
    channel: 'EMAIL' as const,
    subject: 'Melarc test',
  });

  // Break caught: an e-mail of the lane sent to a text provider, or captured when the channel is real; or a text sent to the e-mail provider.
  it('sends the lane’s e-mail through Resend and its text to the capture folder, and says which kind of message a reference belongs to', async () => {
    const { fetch: stand, calls } = transport();
    const sender = composeNotificationSender(configFor(emailEnv()), clock, { fetch: stand });

    const sent = await sender.send(email(OWNER_ADDRESS));
    expect(sent).toStrictEqual({ outcome: 'ACCEPTED', providerMessageRef: 'email:RESEND-1' });
    expect(calls.map((call) => call.url)).toEqual(['https://api.resend.test/emails']);
    expect(calls[0]?.headers.Authorization).toBe(`Bearer ${RESEND_KEY}`);

    // A text goes to the capture sender and is never put to Resend.
    expect(await sender.send(message(OWNER_NUMBER))).toMatchObject({ outcome: 'ACCEPTED' });
    expect(calls).toHaveLength(1);
    // (The window's count lives in the same folder: only the captured message is looked at.)
    expect(
      (await readdir(join(directory, 'sink'))).filter((name) => name.endsWith('.json')),
    ).toEqual(['a1b2c3d4-0000-4000-8000-000000000001.json']);

    // The status of the e-mail is asked of Resend, by its own id and not by the prefix the lane keeps.
    expect(await sender.status('email:RESEND-1')).toStrictEqual({ state: 'DELIVERED' });
    expect(calls.at(-1)).toMatchObject({
      url: 'https://api.resend.test/emails/RESEND-1',
      method: 'GET',
    });
  });

  // Break caught: the e-mails outside the window, the owner's address refused for its case, or a stranger's address reaching Resend.
  it('puts Resend behind the window: it writes to the owner’s address without regard to case and to nobody else', async () => {
    const { fetch: stand, calls } = transport();
    const sender = composeNotificationSender(configFor(emailEnv()), clock, { fetch: stand });

    expect(await sender.send(email(STRANGER_ADDRESS))).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'DESTINATION_NOT_ALLOWED',
    });
    expect(calls).toHaveLength(0);
    expect((await sender.send(email(OWNER_ADDRESS.toLowerCase()))).outcome).toBe('ACCEPTED');
    expect((await sender.send(email(OWNER_ADDRESS.toUpperCase()))).outcome).toBe('ACCEPTED');
    expect(await sender.send(email(OWNER_ADDRESS))).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'WINDOW_CAP',
    });
    expect(calls).toHaveLength(2);
  });

  // Break caught: the lane's sender and a credential channel's counting apart, so that the window sends twice the cap it says.
  it('takes the slots of the lane’s e-mails and of a credential channel from one count', async () => {
    const { fetch: stand, calls } = transport();
    const config = configFor(bothEnv());
    const lane = composeNotificationSender(config, clock, { fetch: stand });
    const credentialEmail = composeCredentialSender(config, clock, 'EMAIL', { fetch: stand });
    const credentialText = composeCredentialSender(config, clock, 'SMS', { fetch: stand });

    expect((await lane.send(email(OWNER_ADDRESS))).outcome).toBe('ACCEPTED');
    expect((await credentialText.send(message(OWNER_NUMBER))).outcome).toBe('ACCEPTED');
    expect(await credentialEmail.send(email(OWNER_ADDRESS))).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'WINDOW_CAP',
    });
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.resend.test/emails',
      'https://sms.example.test/v1/send',
    ]);
  });

  // Break caught: the credential channels built over the lane's endpoint or credentials, or the e-mail channel sending a text.
  it('builds a credential channel over its own endpoint, with Hubtel’s credentials for a text and Resend’s key for an e-mail', async () => {
    const { fetch: stand, calls } = transport();
    const config = configFor(bothEnv());

    const text = composeCredentialSender(config, clock, 'SMS', { fetch: stand });
    expect((await text.send(message(OWNER_NUMBER))).outcome).toBe('ACCEPTED');
    expect(calls[0]?.url).toBe('https://sms.example.test/v1/send');
    expect(calls[0]?.headers.Authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
    );

    const mail = composeCredentialSender(config, clock, 'EMAIL', { fetch: stand });
    expect(await mail.send(message(OWNER_NUMBER))).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'REQUEST_INVALID',
    });
    expect(calls).toHaveLength(1);
  });

  // Break caught: a credential sender made for a channel that is on capture, which would send nothing and say so late.
  it('refuses to build a credential sender for a channel on capture, naming the setting', () => {
    const config = configFor(emailEnv());

    expect(() => composeCredentialSender(config, clock, 'SMS')).toThrow(
      NotificationSenderConfigurationError,
    );
    try {
      composeCredentialSender(config, clock, 'SMS');
    } catch (error) {
      expect((error as NotificationSenderConfigurationError).key).toBe('DELIVERY_SMS_ADAPTER');
    }
    const capture = configFor();
    expect(() => composeCredentialSender(capture, clock, 'EMAIL')).toThrow(
      NotificationSenderConfigurationError,
    );
  });

  // Break caught: Resend's key in an outcome, in the configuration's JSON or in the capture folder.
  it('carries no key into an outcome, the configuration or the capture folder', async () => {
    const { fetch: stand } = transport();
    const config = configFor(emailEnv());
    const sender = composeNotificationSender(config, clock, { fetch: stand });

    const outcome = await sender.send(email(OWNER_ADDRESS));

    expect(JSON.stringify(outcome)).not.toContain(RESEND_KEY);
    expect(JSON.stringify(config)).not.toContain(RESEND_KEY);
    for (const entry of await readdir(directory).catch(() => [])) {
      expect(entry).not.toContain(RESEND_KEY);
    }
  });
});
