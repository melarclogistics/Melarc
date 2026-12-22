import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SystemClock } from './platform/auth/clock/system.clock.adapter.js';
import type { DeliveryProvider } from './platform/auth/ports/delivery-provider.port.js';
import {
  CREDENTIAL_WORDINGS,
  credentialWordingDigest,
  type CredentialWording,
} from './platform/delivery/credential-message-words.js';
import { CAPTURE_CALL_TIMEOUT_MS } from './platform/delivery/delivery-parameters.js';
import { FileWindowCounter } from './platform/notifications/window-counter.js';
import { UNBUILT_REDEMPTION_READER } from './platform/delivery/worker/redemption-record-reader.js';
import {
  CaptureDirectoryInsideCheckoutError,
  CaptureDirectoryNotPrivateError,
} from './platform/delivery/worker/outside-checkout.js';
import {
  WorkerConfigRefusedError,
  loadWorkerConfig,
  type WorkerConfig,
} from './platform/delivery/worker/worker-config.js';
import { randomKey } from './test-support/config-env.js';
import {
  CredentialWordingNotApprovedError,
  composeProviders,
  createDeliveryWorkerRuntime,
  defaultProviderFactory,
  leaseFor,
  providerTimeouts,
  shutdownOutcome,
  workerCipher,
} from './delivery-worker-runtime.js';

const clock = new SystemClock();

/** The address a call was made to, as text: a transport is given a string, an address or a request. */
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
/** The body a call carried, as text: the platform's bodies are text here. */
const bodyOf = (init: RequestInit | undefined): string =>
  typeof init?.body === 'string' ? init.body : '';
const WORKER_URL = 'postgres://melarc_worker_runtime:SENTINEL-DB-PASSWORD@127.0.0.1:1/melarc_dev';
const MESSAGE = {
  dedupeId: 'c2d3e4f5-0617-4829-8a3b-4c5d6e7f8091',
  kind: 'SETUP_GRANT',
  channel: 'EMAIL',
  destination: 'staff@example.test',
  link: 'https://ops.example.test/setup/credential#token=SENTINEL-RUNTIME-TOKEN',
  principal: { type: 'STAFF', id: '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81' },
} as const;

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'melarc-runtime-test-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function configFor(over: Record<string, string | undefined> = {}): WorkerConfig {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'development',
    APP_ENV: 'local',
    DATABASE_WORKER_URL: WORKER_URL,
    KEY_CUSTODY: 'local',
    KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${randomKey()}`,
    KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '1',
    DELIVERY_CAPTURE_DIRECTORY: join(directory, 'sink'),
    PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
    DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
    ...over,
  };
  const loaded = loadWorkerConfig(env);
  if (!loaded.ok) throw new Error(`refused: ${loaded.problems.map((p) => p.key).join(', ')}`);
  return loaded.config;
}

const providerEnv = {
  DELIVERY_EMAIL_ADAPTER: 'provider',
  DELIVERY_EMAIL_ENDPOINT: 'https://email.example.test/v1',
  DELIVERY_EMAIL_TIMEOUT_MS: '7000',
  DELIVERY_SMS_ADAPTER: 'provider',
  DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
  DELIVERY_SMS_TIMEOUT_MS: '9000',
  HUBTEL_SMS_CLIENT_ID: 'SENTINEL_HUBTEL_ID_91c4',
  HUBTEL_SMS_CLIENT_SECRET: 'SENTINEL_HUBTEL_SECRET_77ab',
  HUBTEL_SMS_SENDER_ID: 'Melarc',
  RESEND_API_KEY: 'SENTINEL_RESEND_KEY_re_5d2e',
  RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
  DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
  DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
};
/** Only the e-mail channel real, or only the text channel: the other is on capture, with nothing of its provider in the environment. */
const emailOnlyEnv = {
  ...providerEnv,
  DELIVERY_SMS_ADAPTER: 'capture',
  DELIVERY_SMS_ENDPOINT: undefined,
  DELIVERY_SMS_TIMEOUT_MS: undefined,
  HUBTEL_SMS_CLIENT_ID: undefined,
  HUBTEL_SMS_CLIENT_SECRET: undefined,
  HUBTEL_SMS_SENDER_ID: undefined,
};
const smsOnlyEnv = {
  ...providerEnv,
  DELIVERY_EMAIL_ADAPTER: 'capture',
  DELIVERY_EMAIL_ENDPOINT: undefined,
  DELIVERY_EMAIL_TIMEOUT_MS: undefined,
  RESEND_API_KEY: undefined,
  RESEND_FROM_ADDRESS: undefined,
};

/**
 * A real provider belongs to staging, and to a local run, only inside the complete controlled window (DEPLOYMENT_AND_ENVIRONMENTS.md section
 * 4.1; the owner's decision of 5 December 2026 extended it to the credential channels), and to production. The tests of what is composed for a
 * real provider therefore run as staging, with the whole window: its end is a week from now, which the loader judges against its own clock.
 */
const stagingEnv = (
  over: Record<string, string | undefined> = {},
): Record<string, string | undefined> => ({
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  DELIVERY_PROVIDER_APPROVAL_REF: 'G3-2026-001',
  DELIVERY_PROVIDER_ALLOWLIST: 'staff@example.test,+233201234567',
  DELIVERY_PROVIDER_MESSAGE_CAP: '20',
  DELIVERY_PROVIDER_WINDOW_ENDS_AT: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  ...over,
});
/** The same configuration with the window taken off it, as a configuration made by hand can be. */
/** The wordings as they were before the owner approved them: drafts, which a real credential channel must refuse. */
const DRAFTS: readonly CredentialWording[] = CREDENTIAL_WORDINGS.map((wording) => ({
  ...wording,
  approvedBy: null,
  approvedOn: null,
  approvedDigest: null,
}));
const overDrafts: typeof defaultProviderFactory = (channel, adapter, dependencies) =>
  defaultProviderFactory(channel, adapter, { ...dependencies, wordings: DRAFTS });
const withoutWindow = (config: WorkerConfig): WorkerConfig => ({
  ...config,
  delivery: { ...config.delivery, providerWindow: undefined },
});

describe('the delivery worker’s composition (S0.18)', () => {
  // Break caught: the capture adapter not writing where the settings say, or writing inside the process's own folders.
  it('composes the capture adapter over the configured directory, for either channel', async () => {
    const providers = composeProviders(configFor(), clock);

    expect(await providers.EMAIL.send(MESSAGE)).toMatchObject({ outcome: 'ACCEPTED' });
    expect(
      await providers.SMS.send({
        ...MESSAGE,
        channel: 'SMS',
        destination: '+233201234567',
        dedupeId: 'd3e4f506-1728-493a-8b4c-5d6e7f8091a2',
      }),
    ).toMatchObject({ outcome: 'ACCEPTED' });
    expect((await readdir(join(directory, 'sink'))).toSorted()).toEqual([
      'c2d3e4f5-0617-4829-8a3b-4c5d6e7f8091.json',
      'd3e4f506-1728-493a-8b4c-5d6e7f8091a2.json',
    ]);
  });

  // Break caught: a real provider selected and silently replaced by the capture adapter (a message that reaches nobody, reported as a
  // delivery), or composed over words nobody approved (a draft sent to a real person). The words are the Product Owner's to approve, so the worker
  // does not start with a real credential channel until every kind it carries has approved words, and it names the channel and the kinds.
  // The link to a first authenticator (D-09-22) travels by e-mail alone, so it is among the e-mail's kinds and not among the text's.
  it.each([
    [
      'EMAIL',
      emailOnlyEnv,
      ['MFA_FIRST_ENROLMENT', 'MFA_REENROLMENT', 'RECOVERY_LINK', 'SETUP_GRANT'],
    ],
    ['SMS', smsOnlyEnv, ['MFA_REENROLMENT', 'RECOVERY_LINK', 'SETUP_GRANT']],
  ] as const)(
    'refuses to compose a real provider for the %s channel over drafts, naming the channel and the kinds',
    (channel, env, kinds) => {
      const attempt = () => composeProviders(configFor(stagingEnv(env)), clock, overDrafts);

      expect(attempt).toThrow(CredentialWordingNotApprovedError);
      try {
        attempt();
      } catch (error) {
        const refused = error as CredentialWordingNotApprovedError;
        expect(refused.channel).toBe(channel);
        expect(refused.kinds.toSorted()).toEqual(kinds);
        expect(refused.message).toContain(`DELIVERY_${channel}_ADAPTER`);
        for (const secret of ['example.test', 'SENTINEL', 'Melarc <']) {
          expect(refused.message).not.toContain(secret);
        }
      }
    },
  );

  // Break caught: the owner's approval of 5 December 2026 not reaching the composition (a real channel refused over words that are approved), or a real
  // provider composed over the platform's own words without the window and the ceiling around it.
  it('composes a real provider over the platform’s own approved words', () => {
    const providers = composeProviders(configFor(stagingEnv(providerEnv)), clock);

    expect(Object.keys(providers).toSorted()).toEqual(['EMAIL', 'SMS']);
  });

  // Break caught: the capture adapter composed with nowhere to write, which would fail at the first message and not at the start.
  it('names the capture folder when a channel on capture has none', () => {
    const config = {
      ...configFor(),
      delivery: { ...configFor().delivery, captureDirectory: undefined },
    };

    expect(() => composeProviders(config, clock)).toThrow(/DELIVERY_CAPTURE_DIRECTORY/);
  });

  describe('a real provider over approved words, through the guards of the window and the ceiling', () => {
    /** Every wording as the owner might have approved it, so that a message is sent and the guards are what is looked at. */
    const APPROVED: readonly CredentialWording[] = CREDENTIAL_WORDINGS.map((wording) => ({
      ...wording,
      approvedBy: 'Test Owner, Product Owner',
      approvedOn: '2026-12-05',
      approvedDigest: credentialWordingDigest(wording),
    }));
    interface Call {
      readonly url: string;
      readonly init: RequestInit;
    }
    /** A transport that is Resend for the e-mail endpoint and Hubtel for the text endpoint, and records every call it is asked for. */
    function standIn(): { fetch: typeof fetch; calls: Call[] } {
      const calls: Call[] = [];
      const stand: typeof fetch = (input, init = {}) => {
        const url = urlOf(input);
        calls.push({ url, init });
        const body = url.startsWith('https://email.example.test')
          ? { id: 'RESEND-1' }
          : { Status: 0, MessageId: 'HUBTEL-1' };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      };
      return { fetch: stand, calls };
    }
    const real = (stand: typeof fetch, ceiling?: Parameters<typeof composeProviders>[3]) =>
      composeProviders(
        configFor(stagingEnv(providerEnv)),
        clock,
        (channel, adapter, dependencies) =>
          defaultProviderFactory(channel, adapter, {
            ...dependencies,
            fetch: stand,
            wordings: APPROVED,
          }),
        ceiling,
      );
    const SMS = {
      ...MESSAGE,
      channel: 'SMS',
      destination: '+233201234567',
      dedupeId: 'd3e4f506-1728-493a-8b4c-5d6e7f8091a2',
    } as const;

    // Break caught: a credential message that does not reach the provider of its channel, made of the wrong words, with the wrong key, or without
    // its identity (a retry would be a second message to Resend).
    it('sends an e-mail through Resend and a text through Hubtel, made of the approved words and the link', async () => {
      const { fetch: stand, calls } = standIn();
      const providers = real(stand);

      expect(await providers.EMAIL.send(MESSAGE)).toStrictEqual({
        outcome: 'ACCEPTED',
        providerMessageRef: 'RESEND-1',
      });
      expect(await providers.SMS.send(SMS)).toStrictEqual({
        outcome: 'ACCEPTED',
        providerMessageRef: 'HUBTEL-1',
      });

      const [email, text] = calls;
      expect(email?.url).toBe('https://email.example.test/v1');
      const headers = email?.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer SENTINEL_RESEND_KEY_re_5d2e');
      expect(headers['Idempotency-Key']).toBe(MESSAGE.dedupeId);
      const sent = JSON.parse(bodyOf(email?.init)) as Record<string, string | string[]>;
      expect(sent).toMatchObject({
        from: 'Melarc <no-reply@mail.example.test>',
        to: ['staff@example.test'],
        subject: 'Set up your Melarc account',
      });
      expect(String(sent.text)).toContain(MESSAGE.link);
      expect(Object.keys(sent).toSorted()).toEqual(['from', 'subject', 'text', 'to']);

      expect(text?.url).toBe('https://sms.example.test/v1/send');
      const body = JSON.parse(bodyOf(text?.init)) as Record<string, unknown>;
      expect(body).toMatchObject({ From: 'Melarc', To: '233201234567' });
      expect(String(body.Content)).toContain(MESSAGE.link);
    });

    // Break caught: a message to someone the owner did not name reaching a real provider: the whole of what the window is for.
    it('stops a destination outside the window’s allow-list before any provider is asked, and counts every real channel in one count', async () => {
      const { fetch: stand, calls } = standIn();
      const providers = real(stand);

      for (const refused of [
        await providers.EMAIL.send({ ...MESSAGE, destination: 'someone.else@example.test' }),
        await providers.SMS.send({ ...SMS, destination: '+233209999999' }),
      ]) {
        expect(refused).toStrictEqual({
          outcome: 'REJECTED',
          outcomeClass: 'DESTINATION_NOT_ALLOWED',
        });
      }
      expect(calls).toHaveLength(0);

      await providers.EMAIL.send(MESSAGE);
      await providers.SMS.send(SMS);
      const counter = new FileWindowCounter({
        directory: join(directory, 'sink'),
        approvalRef: 'G3-2026-001',
        cap: 20,
      });
      expect(await counter.taken()).toBe(2);
    });

    // Break caught: the ceiling not standing in front of the real providers (a flood of messages sent and paid for), or standing in front of the capture adapter.
    it('puts the ceiling in front of a real provider, behind the allow-list, and nowhere else', async () => {
      const { fetch: stand, calls } = standIn();
      const reached: string[] = [];
      const counts = (person: number, overall: number) => ({
        acceptedToday: () => Promise.resolve({ person, overall }),
      });

      const spent = real(stand, {
        counts: counts(10, 10),
        onReached: (which) => reached.push(which),
      });
      expect(await spent.EMAIL.send(MESSAGE)).toStrictEqual({
        outcome: 'REJECTED',
        outcomeClass: 'CEILING_REACHED',
      });
      expect(await spent.SMS.send(SMS)).toStrictEqual({
        outcome: 'REJECTED',
        outcomeClass: 'CEILING_REACHED',
      });
      expect(reached).toEqual(['PERSON', 'PERSON']);
      expect(calls).toHaveLength(0);

      // The allow-list is asked first: a destination outside it is refused for that, and the ceiling is not consulted.
      reached.length = 0;
      expect(
        await spent.EMAIL.send({ ...MESSAGE, destination: 'someone.else@example.test' }),
      ).toStrictEqual({ outcome: 'REJECTED', outcomeClass: 'DESTINATION_NOT_ALLOWED' });
      expect(reached).toEqual([]);

      // Below the ceiling the message goes; the capture adapter is never put behind it.
      const open = real(stand, { counts: counts(0, 0) });
      expect((await open.EMAIL.send(MESSAGE)).outcome).toBe('ACCEPTED');
      const captured = composeProviders(configFor(), clock, undefined, {
        counts: counts(10, 10),
      });
      expect((await captured.EMAIL.send(MESSAGE)).outcome).toBe('ACCEPTED');
    });
  });

  // Break caught: the controlled window's allow-list not standing in front of a real provider, or standing in front of the capture
  // adapter (which reaches nobody and needs none).
  it('puts the allow-list in front of a real provider when the window is configured, and nowhere else', async () => {
    const sent: string[] = [];
    const inner: DeliveryProvider = {
      send: (message) => {
        sent.push(message.destination);
        return Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: 'r' });
      },
      status: () => Promise.resolve(null),
    };
    const windowed = configFor(stagingEnv(providerEnv));
    const guarded = composeProviders(windowed, clock, () => inner);

    expect(await guarded.EMAIL.send({ ...MESSAGE, destination: 'someone@example.test' })).toEqual({
      outcome: 'REJECTED',
      outcomeClass: 'DESTINATION_NOT_ALLOWED',
    });
    expect(await guarded.EMAIL.send(MESSAGE)).toMatchObject({ outcome: 'ACCEPTED' });
    expect(sent).toEqual(['staff@example.test']);

    // No window configured: the provider is reached directly.
    const open = composeProviders(withoutWindow(windowed), clock, () => inner);
    await open.EMAIL.send({ ...MESSAGE, destination: 'anyone@example.test' });
    expect(sent).toEqual(['staff@example.test', 'anyone@example.test']);

    // One channel through a real provider and the other captured, with the window configured: the window is for the real one only.
    const mixed = configFor(
      stagingEnv({
        ...emailOnlyEnv,
        DELIVERY_CAPTURE_DIRECTORY: join(directory, 'sink'),
        DELIVERY_PROVIDER_ALLOWLIST: 'staff@example.test',
      }),
    );
    const composed = composeProviders(mixed, clock, () => inner);
    await composed.SMS.send({ ...MESSAGE, channel: 'SMS', destination: '+233209999999' });
    expect(sent.at(-1)).toBe('+233209999999');
    expect(
      await composed.EMAIL.send({ ...MESSAGE, destination: 'someone-else@example.test' }),
    ).toMatchObject({ outcome: 'REJECTED' });
    expect(sent.at(-1)).toBe('+233209999999');
  });

  // Break caught: a provider call given another time than its channel's setting, or the capture adapter given none at all.
  it('gives each channel the time its setting says, and the capture adapter its own bound', () => {
    expect(providerTimeouts(configFor())).toEqual({
      EMAIL: CAPTURE_CALL_TIMEOUT_MS,
      SMS: CAPTURE_CALL_TIMEOUT_MS,
    });
    expect(providerTimeouts(configFor(stagingEnv(providerEnv)))).toEqual({
      EMAIL: 7_000,
      SMS: 9_000,
    });
  });

  // Break caught: a lease shorter than the longest call it must outlast, or a job budget that does not leave the time to record. The
  // figures are written out: thirty seconds and the longest call for the lease, and five seconds less for the work under it.
  it('asks for a lease of the base and the longest call, and a job budget that ends before it', () => {
    expect(leaseFor({ EMAIL: 7_000, SMS: 9_000 })).toEqual({
      leaseMs: 39_000,
      jobBudgetMs: 34_000,
    });
    expect(leaseFor({ EMAIL: 12_000, SMS: 4_000 })).toEqual({
      leaseMs: 42_000,
      jobBudgetMs: 37_000,
    });
    expect(leaseFor({ EMAIL: 5_000, SMS: 5_000 })).toEqual({
      leaseMs: 35_000,
      jobBudgetMs: 30_000,
    });
  });
});

describe('what the worker holds and how it judges its own shutdown (S0.18)', () => {
  const context = new TextEncoder().encode('worker-test-context');

  // Break caught: a cipher built for every purpose (it would refuse to be built on the one key the worker holds), or one that can open
  // the other purposes: the worker seals and opens the delivery payload and nothing else.
  it('builds a cipher from the delivery key alone, which serves the delivery payload and no other purpose', async () => {
    const cipher = workerCipher(configFor());

    const sealed = await cipher.seal('DELIVERY_PAYLOAD', new Uint8Array([1, 2, 3]), context);
    expect([...(await cipher.open('DELIVERY_PAYLOAD', sealed, context))]).toEqual([1, 2, 3]);
    await expect(cipher.seal('TOTP_SEED', new Uint8Array([1]), context)).rejects.toMatchObject({
      condition: 'PURPOSE_KEY_ABSENT',
    });
    await expect(cipher.open('REPLAY_SECRET', sealed, context)).rejects.toMatchObject({
      condition: 'PURPOSE_KEY_ABSENT',
    });
  });

  // Break caught: a shutdown reported clean that left a lease it could not give back, a resource that failed to close, or one that
  // stalled or was not reached: only a shutdown that confirmed everything is clean.
  it.each([
    ['everything confirmed', { unconfirmed: 0 }, {}, 'clean'],
    ['a lease it could not give back', { unconfirmed: 1 }, {}, 'forced'],
    [
      'a resource that failed to close',
      { unconfirmed: 0 },
      { failed: [{ name: 'pool', error: 1 }] },
      'forced',
    ],
    ['a resource that stalled', { unconfirmed: 0 }, { stalled: ['pool'] }, 'forced'],
    ['a resource it did not reach', { unconfirmed: 0 }, { unreached: ['pool'] }, 'forced'],
  ])('judges a shutdown with %s as %s', (_label, report, closed, expected) => {
    expect(
      shutdownOutcome(
        { drained: 0, relinquished: 0, ...report },
        { closed: [], failed: [], stalled: [], unreached: [], ...closed },
      ),
    ).toBe(expected);
  });
});

describe('the delivery worker’s runtime (S0.18)', () => {
  // Break caught: the refusals that hold for the loader's output not holding for a configuration made by hand (a test, a later
  // composition), which would start a production worker on the capture adapter and the local key substitute.
  it('refuses a configuration made by hand that its environment would refuse, naming the settings and no value', () => {
    const handmade: WorkerConfig = { ...configFor(), appEnv: 'production' };

    let refused: unknown;
    try {
      createDeliveryWorkerRuntime(handmade, { destination: { write: () => undefined } });
    } catch (error) {
      refused = error;
    }

    expect(refused).toBeInstanceOf(WorkerConfigRefusedError);
    // Production refuses the capture adapter on every channel, the notification lane's included (S1.12: its texts would be dropped quietly).
    expect((refused as WorkerConfigRefusedError).keys).toEqual([
      'KEY_CUSTODY',
      'DELIVERY_EMAIL_ADAPTER',
      'DELIVERY_SMS_ADAPTER',
      'NOTIFICATION_SMS_ADAPTER',
    ]);
    expect((refused as Error).message).not.toContain('SENTINEL-DB-PASSWORD');
  });

  // Break caught: a real provider reachable in Staging without the window (approval and allow-list), or the window's settings accepted in
  // production, in a configuration made by hand: the same two rules the environment's loader has.
  it('judges the controlled window on a configuration made by hand as the loader does', () => {
    const real = configFor(stagingEnv(providerEnv));
    const withoutTheWindow: WorkerConfig = withoutWindow(real);
    const withWindow: WorkerConfig = {
      ...real,
      appEnv: 'production',
      delivery: {
        ...real.delivery,
        providerWindow: { approvalRef: 'G3-2026-001', allowList: ['staff@example.test'] },
      },
    };
    const refusedBy = (config: WorkerConfig): string[] => {
      try {
        createDeliveryWorkerRuntime(config, { destination: { write: () => undefined } });
      } catch (error) {
        return error instanceof WorkerConfigRefusedError ? [...error.keys] : ['other'];
      }
      return [];
    };

    expect(refusedBy(withoutTheWindow)).toEqual([
      'DELIVERY_PROVIDER_APPROVAL_REF',
      'DELIVERY_PROVIDER_ALLOWLIST',
      'DELIVERY_PROVIDER_MESSAGE_CAP',
      'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
    ]);
    // Production also refuses the local key substitute and the notification lane's capture adapter, which is why those are on the list with
    // the four settings of the window (the two of the credential channels, and the lane's cap and end).
    expect(refusedBy(withWindow)).toEqual([
      'KEY_CUSTODY',
      'NOTIFICATION_SMS_ADAPTER',
      'DELIVERY_PROVIDER_APPROVAL_REF',
      'DELIVERY_PROVIDER_ALLOWLIST',
      'DELIVERY_PROVIDER_MESSAGE_CAP',
      'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
    ]);
  });

  // Break caught (the owner's decisions of 5 December 2026: the credential channels in a local run, and development open, so that no window is demanded
  // there): a local configuration made by hand refused for want of a window, or taking half of one for a fence; or a local run over words nobody approved
  // starting. The composition judges the built configuration, as the loader judges the environment.
  it('lets a local configuration made by hand that selects a real provider go without a window, refuses half of one, and holds it to the words', () => {
    const staging = configFor(stagingEnv(providerEnv));
    const local: WorkerConfig = { ...staging, appEnv: 'local' };
    const half: WorkerConfig = {
      ...local,
      delivery: {
        ...local.delivery,
        providerWindow: { approvalRef: 'G3-2026-001', allowList: ['staff@example.test'] },
      },
    };
    const refusedBy = (config: WorkerConfig): string[] => {
      try {
        createDeliveryWorkerRuntime(config, { destination: { write: () => undefined } });
      } catch (error) {
        return error instanceof WorkerConfigRefusedError ? [...error.keys] : ['other'];
      }
      return [];
    };

    expect(refusedBy(half)).toEqual([
      'DELIVERY_PROVIDER_MESSAGE_CAP',
      'DELIVERY_PROVIDER_WINDOW_ENDS_AT',
    ]);
    // No window, or a whole one: the configuration is accepted, and the worker goes on to the words: over drafts it does not start.
    for (const config of [withoutWindow(local), local]) {
      expect(() =>
        createDeliveryWorkerRuntime(config, {
          destination: { write: () => undefined },
          providerFactory: overDrafts,
        }),
      ).toThrow(CredentialWordingNotApprovedError);
    }
  });

  // Break caught: a sink inside the checkout the worker runs from (the source package is built from it).
  it('refuses to start with a capture directory inside the checkout', async () => {
    const repo = join(directory, 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    const config = configFor({ DELIVERY_CAPTURE_DIRECTORY: join(repo, 'tmp', 'capture') });

    expect(() => createDeliveryWorkerRuntime(config, { startingPoints: [repo] })).toThrow(
      CaptureDirectoryInsideCheckoutError,
    );
    expect(await readdir(repo)).toEqual(['.git']);
  });

  // Break caught: a capture folder that other users can enter accepted at start: the messages in it hold live links in clear. The probe
  // stands in for the file system, so that this holds on a platform whose files have no permission bits.
  it('refuses to start with a capture folder that other users can enter', () => {
    const open = {
      platform: 'linux',
      userId: 1000,
      stat: () => ({ isDirectory: () => true, mode: 0o040755, uid: 1000 }),
    } as const;
    const private700 = {
      ...open,
      stat: () => ({ isDirectory: () => true, mode: 0o040700, uid: 1000 }),
    };

    expect(() =>
      createDeliveryWorkerRuntime(configFor(), {
        destination: { write: () => undefined },
        privacyProbe: open,
      }),
    ).toThrow(CaptureDirectoryNotPrivateError);
    expect(() =>
      createDeliveryWorkerRuntime(configFor(), {
        destination: { write: () => undefined },
        privacyProbe: private700,
      }),
    ).not.toThrow();
  });

  // Break caught (S0.19): the retention cleanup not running inside the worker, or running on another schedule than the one given,
  // or failing in a way that stops the lanes or names what it was working on. The database is unreachable here, so every run fails;
  // the worker says so by the task's name and the failure's class, and carries on.
  it('runs the retention cleanup on its schedule, and a cleanup that fails does not stop the worker', async () => {
    const lines: string[] = [];
    const runtime = createDeliveryWorkerRuntime(configFor(), {
      destination: { write: (line: string) => void lines.push(line) },
      retentionIntervalMs: 100,
    });

    const periodicFailures = (): Record<string, unknown>[] =>
      lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.msg === 'delivery periodic task failed');
    // The worker runs other tasks beside the retention cleanup (the notification lane, the sweep of abandoned evidence captures, the failure backstop of S1.28), and each of
    // them fails at once against this unreachable database: this test is about the retention task's schedule, so it counts that task's failures.
    const retentionFailures = (): Record<string, unknown>[] =>
      periodicFailures().filter((line) => line.task === 'retention');

    runtime.start();
    // Wait for the second failure to be logged and not for a time to pass: a run is a refused connection, whose duration is the
    // machine's (in the full run of 21 October 2026 that took 339 seconds, one failure had been logged after the 450 ms this test
    // used to sleep, and two were expected). The bound is only for a worker that does not run it again, and it separates the interval
    // that was given (100 ms) from the default (60 s): a worker that ignored it would log no second failure within the bound.
    const deadline = Date.now() + 10_000;
    while (retentionFailures().length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const outcome = await runtime.shutdown();

    const failed = retentionFailures();
    expect(failed.length).toBeGreaterThanOrEqual(2);
    expect(failed[0]).toMatchObject({ task: 'retention', level: 'error' });
    expect(Object.keys(failed[0] ?? {})).not.toContain('err');
    // The sweep of abandoned evidence captures (S1.11) is composed beside it: it ran at the start, and failed the same way against this database.
    expect(periodicFailures().some((line) => line.task === 'evidence')).toBe(true);
    expect(lines.join('')).not.toContain('SENTINEL-DB-PASSWORD');
    expect(outcome).toBe('clean');
  });

  // Break caught: a worker that starts without saying that it cannot yet confirm any record (it claims nothing, and an operator who
  // sees messages queue up must be able to find out why), or whose log names a password; or (G2-03) one that claims anyway: every
  // claim it made would be given back, and each would be an attempt counted against a message it could not send. Since S0.29 this is
  // the worker given the reader that confirms nothing; as composed it reads setup grants (the test after the next).
  it('says at start that no record can be confirmed yet, claims nothing, and logs no credential', async () => {
    const lines: string[] = [];
    const runtime = createDeliveryWorkerRuntime(
      configFor({ DELIVERY_WORKER_POLL_INTERVAL_MS: '100' }),
      {
        destination: { write: (line: string) => void lines.push(line) },
        redemptionReader: UNBUILT_REDEMPTION_READER,
      },
    );

    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 350));
    const outcome = await runtime.shutdown();

    const text = lines.join('');
    expect(outcome).toBe('clean');
    expect(text).toContain('delivery worker started');
    expect(text).toContain('redemption record readers are not built');
    // the database in this test is not reachable: a worker that claimed would say so, and this one does not ask
    expect(text).not.toContain('delivery claim failed');
    expect(text).toContain('delivery periodic task failed');
    expect(text).toContain('delivery worker stopped');
    expect(text).not.toContain('SENTINEL-DB-PASSWORD');
    expect(text).toContain('melarc-delivery-worker');
  });

  // Break caught (S0.29, OB-119; S0.69): the worker as composed still unable to confirm a setup grant, so that no message is ever sent;
  // or telling an operator that a kind of record it does read (a recovery request's, since S0.50) is not built, which sends them looking
  // for a fault in mail that is going out. The database in this test is not reachable, so a worker that claims says so ("delivery claim
  // failed").
  it('as composed reads setup grants and recovery requests, claims, and says no reader is missing', async () => {
    const lines: string[] = [];
    const runtime = createDeliveryWorkerRuntime(
      configFor({ DELIVERY_WORKER_POLL_INTERVAL_MS: '100' }),
      { destination: { write: (line: string) => void lines.push(line) } },
    );

    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 350));
    const outcome = await runtime.shutdown();

    const text = lines.join('');
    expect(outcome).toBe('clean');
    expect(text).toContain('delivery claim failed');
    expect(text).not.toContain('redemption record readers are not built');
    expect(text).not.toContain('not built yet');
    expect(text).not.toContain('SENTINEL-DB-PASSWORD');
  });

  // Break caught (G2-03): the other half of the one above, so that the first cannot pass because nothing ever claims: with a reader
  // that can confirm a record, the same composition does claim.
  it('claims when a reader that can confirm a record is given', async () => {
    const lines: string[] = [];
    const runtime = createDeliveryWorkerRuntime(
      configFor({ DELIVERY_WORKER_POLL_INTERVAL_MS: '100' }),
      {
        destination: { write: (line: string) => void lines.push(line) },
        redemptionReader: { standing: () => Promise.resolve('PENDING') },
      },
    );

    runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 350));
    const outcome = await runtime.shutdown();

    const text = lines.join('');
    expect(outcome).toBe('clean');
    expect(text).not.toContain('redemption record readers are not built');
    expect(text).toContain('delivery claim failed');
  });

  // Break caught: a shutdown that returns before the lanes have stopped, or that waits for the budget when nothing is in flight.
  it('shuts down at once when nothing is in flight, and a second shutdown agrees with the first', async () => {
    const runtime = createDeliveryWorkerRuntime(configFor(), {
      destination: { write: () => undefined },
    });
    runtime.start();
    const started = Date.now();

    const first = await runtime.shutdown();
    const second = await runtime.shutdown();

    expect(first).toBe('clean');
    expect(second).toBe('clean');
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

/** A port that nothing listens on now: one is asked for and given back. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const scrape = (port: number): Promise<Response> =>
  fetch(`http://127.0.0.1:${String(port)}/metrics`, { signal: AbortSignal.timeout(5_000) });

describe('the delivery worker’s private metrics endpoint (S0.68)', () => {
  // Break caught: an endpoint composed with no gauge, which would serve a backlog of nothing as healthy: with the database away the age of
  // the oldest due message cannot be read, so a scrape must say so (503) and not answer 200 with the counters alone.
  it('serves the port it was given, reads the backlog gauge at each scrape, and is closed by the shutdown', async () => {
    const port = await freePort();
    const runtime = createDeliveryWorkerRuntime(
      configFor({ DELIVERY_WORKER_METRICS_PORT: String(port) }),
      { destination: { write: () => undefined } },
    );
    await runtime.startMetrics();

    expect((await scrape(port)).status).toBe(503);
    expect(await runtime.shutdown()).toBe('clean');
    await expect(scrape(port)).rejects.toThrow();
  });

  it('opens no port when none is configured', async () => {
    const runtime = createDeliveryWorkerRuntime(configFor(), {
      destination: { write: () => undefined },
    });

    await runtime.startMetrics();

    expect(await runtime.shutdown()).toBe('clean');
  });

  // Break caught: a shutdown that began while the endpoint was opening, after which the endpoint registers on a registry that has already
  // been emptied and is never closed (a process that does not end after a clean shutdown), and a worker that begins its lanes after it
  // was told to stop.
  it('closes an endpoint that opened while the worker was being told to stop, and begins no lane after it', async () => {
    const port = await freePort();
    const runtime = createDeliveryWorkerRuntime(
      configFor({ DELIVERY_WORKER_METRICS_PORT: String(port) }),
      { destination: { write: () => undefined } },
    );
    const lanes = vi.spyOn(runtime.worker, 'start');

    const opening = runtime.startMetrics();
    const stopping = runtime.shutdown();
    await opening;
    runtime.start();
    await stopping;

    expect(lanes).not.toHaveBeenCalled();
    await expect(scrape(port)).rejects.toThrow();
  });
});
