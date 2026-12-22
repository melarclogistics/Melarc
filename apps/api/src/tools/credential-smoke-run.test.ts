import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { composeProviders, defaultProviderFactory } from '../delivery-worker-runtime.js';
import { SystemClock } from '../platform/auth/clock/system.clock.adapter.js';
import {
  CREDENTIAL_WORDINGS,
  credentialWordingDigest,
} from '../platform/delivery/credential-message-words.js';
import {
  parseCredentialSmokeArguments,
  runCredentialSmoke,
  type CredentialSmokeIo,
} from './credential-smoke-run.js';

/**
 * One credential message to the owner (the Product Owner's order of 5 December 2026), run against a transport of the test's own that stands in for the
 * providers: the command composes the credential channels as the worker does, is refused by the same guards and by the words the owner has not approved,
 * tells what happened in words, and never prints a key. Nothing here reaches a real provider.
 */
const RESEND_KEY = 'SENTINEL-RESEND-KEY-re-9f8e';
const HUBTEL_SECRET = 'SENTINEL-HUBTEL-SECRET-4d3c';
const OWNER_ADDRESS = 'owner@example.test';
const OWNER_NUMBER = '+233244000111';
const clock = new SystemClock();

/** The address a call was made to, as text: a transport is given a string, an address or a request. */
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
/** The body a call carried, as text: the platform's bodies are text here. */
const bodyOf = (init: RequestInit | undefined): string =>
  typeof init?.body === 'string' ? init.body : '';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'melarc-credential-smoke-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

function baseEnv(
  over: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'development',
    APP_ENV: 'local',
    DATABASE_WORKER_URL:
      'postgresql://melarc_worker_runtime:SENTINEL-DB-PASSWORD@127.0.0.1:5434/melarc_dev',
    KEY_CUSTODY: 'local',
    KEY_CREDENTIAL_DELIVERY_MATERIAL: `1:${randomBytes(32).toString('base64url')}`,
    KEY_CREDENTIAL_DELIVERY_ACTIVE_VERSION: '1',
    DELIVERY_CAPTURE_DIRECTORY: join(directory, 'sink'),
    PICKUP_BACKSTOP_INTERVAL_MINUTES: '15',
    DELIVERY_DAY_END_INTERVAL_MINUTES: '15',
    ...over,
  };
}

/** Both credential channels real, inside a complete window. */
const realEnv = (over: Record<string, string | undefined> = {}) =>
  baseEnv({
    DELIVERY_EMAIL_ADAPTER: 'provider',
    DELIVERY_EMAIL_ENDPOINT: 'https://api.resend.test/emails',
    DELIVERY_EMAIL_TIMEOUT_MS: '1500',
    DELIVERY_SMS_ADAPTER: 'provider',
    DELIVERY_SMS_ENDPOINT: 'https://sms.example.test/v1',
    DELIVERY_SMS_TIMEOUT_MS: '1500',
    RESEND_API_KEY: RESEND_KEY,
    RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
    HUBTEL_SMS_CLIENT_ID: 'SENTINEL-HUBTEL-ID-6b5a',
    HUBTEL_SMS_CLIENT_SECRET: HUBTEL_SECRET,
    HUBTEL_SMS_SENDER_ID: 'Melarc',
    DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
    DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
    DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-12-05-CRED',
    DELIVERY_PROVIDER_ALLOWLIST: `${OWNER_ADDRESS},${OWNER_NUMBER}`,
    DELIVERY_PROVIDER_MESSAGE_CAP: '5',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: inDays(3),
    ...over,
  });

const APPROVED = CREDENTIAL_WORDINGS.map((wording) => ({
  ...wording,
  approvedBy: 'Test Owner, Product Owner',
  approvedOn: '2026-12-05',
  approvedDigest: credentialWordingDigest(wording),
}));

/** The wordings as they were before the owner approved them: drafts. */
const DRAFTS = CREDENTIAL_WORDINGS.map((wording) => ({
  ...wording,
  approvedBy: null,
  approvedOn: null,
  approvedDigest: null,
}));

interface Call {
  readonly url: string;
  readonly body: string;
}
/** Resend for the e-mail endpoint, Hubtel for the text endpoint; it records what each was asked. */
function transport(status = 200): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const stand: typeof fetch = (input, init = {}) => {
    const url = urlOf(input);
    calls.push({ url, body: bodyOf(init) });
    const body = url.startsWith('https://api.resend.test')
      ? { id: 'RESEND-1' }
      : { Status: 0, MessageId: 'HUBTEL-1' };
    return Promise.resolve(
      new Response(status === 200 ? JSON.stringify(body) : '', {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch: stand, calls };
}

function io(lines: string[], stand?: typeof fetch, approved = true): CredentialSmokeIo {
  return {
    out: (line) => {
      lines.push(line);
    },
    now: () => new Date(),
    newId: () => randomUUID(),
    composeProviders: (config) =>
      composeProviders(config, clock, (channel, adapter, dependencies) =>
        defaultProviderFactory(channel, adapter, {
          ...dependencies,
          ...(stand === undefined ? {} : { fetch: stand }),
          wordings: approved ? APPROVED : DRAFTS,
        }),
      ),
  };
}

const ran = async (
  argv: string[],
  env: Record<string, string | undefined>,
  stand?: typeof fetch,
  approved = true,
) => {
  const lines: string[] = [];
  const code = await runCredentialSmoke(argv, env, io(lines, stand, approved));
  return { code, lines, text: lines.join('\n') };
};

describe('the command line', () => {
  it('needs a channel and a destination that fits it, and gives the kind a default', () => {
    for (const bad of [
      [],
      ['--channel', 'EMAIL'],
      ['--channel', 'FAX', '--to', OWNER_ADDRESS],
      ['--channel', 'EMAIL', '--to', OWNER_NUMBER],
      ['--channel', 'SMS', '--to', OWNER_ADDRESS],
      ['--channel', 'SMS', '--to', '0244000111'],
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS, '--kind', 'DEVICE_GRANT'],
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS, '--account', 'nope'],
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS, '--force', 'x'],
      ['--channel', 'EMAIL', '--to'],
    ]) {
      expect(typeof parseCredentialSmokeArguments(bad), String(bad)).toBe('string');
    }
    expect(parseCredentialSmokeArguments(['--channel', 'SMS', '--to', OWNER_NUMBER])).toEqual({
      channel: 'SMS',
      to: OWNER_NUMBER,
      kind: 'SETUP_GRANT',
      account: undefined,
    });
  });

  it('ends with status 2 and composes nothing when the command line is wrong', async () => {
    const result = await ran(['--channel', 'EMAIL'], baseEnv());

    expect(result.code).toBe(2);
    expect(result.lines).toHaveLength(1);
  });
});

describe('a dry run and the settings', () => {
  // Break caught: a dry run that reaches a provider, or one that writes nowhere.
  it('writes the message to the capture folder and sends nothing when the channel is on capture', async () => {
    const result = await ran(['--channel', 'EMAIL', '--to', OWNER_ADDRESS], baseEnv());

    expect(result.code).toBe(0);
    expect(result.text).toContain('Mode: DRY RUN');
    const files = (await readdir(join(directory, 'sink'))).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(1);
    const written = JSON.parse(await readFile(join(directory, 'sink', files[0] ?? ''), 'utf8')) as {
      link: string;
    };
    expect(written.link).toBe('https://example.com/melarc-smoke#token=NOT-A-CREDENTIAL');
  });

  // Break caught: the command running on settings the worker would refuse: no ceiling, an incomplete window.
  it('is refused as the worker is, naming the keys and never a value', async () => {
    const missing = await ran(
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS],
      realEnv({ DELIVERY_CREDENTIAL_MAX_PER_DAY: undefined, RESEND_API_KEY: undefined }),
    );
    expect(missing.code).toBe(2);
    expect(missing.text).toContain('DELIVERY_CREDENTIAL_MAX_PER_DAY');
    expect(missing.text).toContain('RESEND_API_KEY');

    const unreadable = await ran(
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS],
      realEnv({ DELIVERY_PROVIDER_MESSAGE_CAP: 'SENTINEL-NOT-A-NUMBER' }),
    );
    expect(unreadable.code).toBe(2);
    expect(unreadable.text).toContain('DELIVERY_PROVIDER_MESSAGE_CAP');
    for (const text of [missing.text, unreadable.text]) {
      expect(text).not.toContain('SENTINEL-NOT-A-NUMBER');
      expect(text).not.toContain('SENTINEL-DB-PASSWORD');
      expect(text).not.toContain(RESEND_KEY);
    }
  });

  // Break caught: the words the owner has not approved being sent for real by a command the worker would refuse to run as: the same gate.
  it('does not send, and says why, while the words of the messages are drafts', async () => {
    const { fetch: stand, calls } = transport();

    const result = await ran(
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS],
      realEnv(),
      stand,
      false,
    );

    expect(result.code).toBe(2);
    expect(result.text).toContain('are not approved yet');
    expect(result.text).toContain('SETUP_GRANT');
    expect(calls).toHaveLength(0);
    expect(result.text).not.toContain(RESEND_KEY);
  });
});

describe('a local run is given its login and its folder as the worker is', () => {
  const defaults = (asked: { count: number }) => ({
    localUrl: () => {
      asked.count += 1;
      return 'postgresql://melarc_worker_runtime:SENTINEL-LOCAL-PASSWORD@127.0.0.1:5434/melarc_dev';
    },
    homeDirectory: () => directory,
  });

  // Break caught: a smoke command that loads the settings without the defaults the worker is given. A developer's own `.env` must not name the worker's login (the API
  // refuses to start with it set), so the command was refused for the one key it was told to leave out, and the owner's first real credential message never left.
  it('is not refused for the worker login a local run leaves out, and writes its dry run to the default capture folder', async () => {
    const asked = { count: 0 };
    const lines: string[] = [];
    const code = await runCredentialSmoke(
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS],
      baseEnv({ DATABASE_WORKER_URL: undefined, DELIVERY_CAPTURE_DIRECTORY: undefined }),
      { ...io(lines), localDefaults: defaults(asked) },
    );

    expect(lines.join('\n')).not.toContain('DATABASE_WORKER_URL');
    expect(code).toBe(0);
    expect(asked.count).toBe(1);
    expect(
      (await readdir(join(directory, '.melarc', 'capture'))).filter((name) =>
        name.endsWith('.json'),
      ),
    ).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('SENTINEL-LOCAL-PASSWORD');
  });

  // Break caught: an environment that is not local being given a login the worker would not give it.
  it('gives nothing to an environment that is not local, and still names the key', async () => {
    const asked = { count: 0 };
    const lines: string[] = [];
    const code = await runCredentialSmoke(
      ['--channel', 'EMAIL', '--to', OWNER_ADDRESS],
      baseEnv({ APP_ENV: 'staging', DATABASE_WORKER_URL: undefined }),
      { ...io(lines), localDefaults: defaults(asked) },
    );

    expect(code).toBe(2);
    expect(lines.join('\n')).toContain('DATABASE_WORKER_URL');
    expect(asked.count).toBe(0);
  });
});

describe('a real credential message through the window', () => {
  // Break caught: a credential e-mail that does not reach Resend, made of other words, sent with another key, or reported as not sent.
  it('sends an e-mail through Resend with the approved words and a link that opens nothing, and prints no key', async () => {
    const { fetch: stand, calls } = transport();

    const result = await ran(['--channel', 'EMAIL', '--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(0);
    expect(result.text).toContain('Mode: REAL. Resend');
    expect(result.text).toContain('is not counted by this command');
    expect(result.text).toContain('The provider took the message. Its reference: RESEND-1');
    expect(calls).toHaveLength(1);
    const sent = JSON.parse(calls[0]?.body ?? '{}') as {
      subject: string;
      text: string;
      to: string[];
    };
    expect(sent.subject).toBe('Set up your Melarc account');
    expect(sent.text).toContain('https://example.com/melarc-smoke#token=NOT-A-CREDENTIAL');
    expect(sent.to).toEqual([OWNER_ADDRESS]);
    expect(result.text).not.toContain(RESEND_KEY);
  });

  // Break caught: a vendor's account identifier lost on the way, or a text sent through the e-mail provider.
  it('sends a text through Hubtel, and a vendor’s recovery message with the account beside the link', async () => {
    const { fetch: stand, calls } = transport();

    const result = await ran(
      [
        '--channel',
        'SMS',
        '--to',
        OWNER_NUMBER,
        '--kind',
        'RECOVERY_LINK',
        '--account',
        'AB234567',
      ],
      realEnv(),
      stand,
    );

    expect(result.code).toBe(0);
    expect(result.text).toContain('Mode: REAL. Hubtel');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://sms.example.test/v1/send');
    const body = JSON.parse(calls[0]?.body ?? '{}') as { Content: string; To: string };
    expect(body.To).toBe('233244000111');
    expect(body.Content).toContain('AB234567');
    expect(body.Content).toContain('https://example.com/melarc-smoke');
    expect(result.text).not.toContain(HUBTEL_SECRET);
  });

  // Break caught: a message to someone the owner did not name reaching a real provider.
  it('refuses a destination that is not on the allow-list before anything is asked of a provider', async () => {
    const { fetch: stand, calls } = transport();

    const result = await ran(
      ['--channel', 'EMAIL', '--to', 'someone.else@example.test'],
      realEnv(),
      stand,
    );

    expect(result.code).toBe(1);
    expect(result.text).toContain('Refused: DESTINATION_NOT_ALLOWED');
    expect(calls).toHaveLength(0);
  });

  // Break caught (the owner's order of 5 December 2026: in development everything is open): a destination refused, or a window or a ceiling demanded, where
  // none is set.
  it('sends to any destination when no window and no ceiling is set, and says so', async () => {
    const { fetch: stand, calls } = transport();
    const open = realEnv({
      DELIVERY_PROVIDER_APPROVAL_REF: undefined,
      DELIVERY_PROVIDER_ALLOWLIST: undefined,
      DELIVERY_PROVIDER_MESSAGE_CAP: undefined,
      DELIVERY_PROVIDER_WINDOW_ENDS_AT: undefined,
      DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: undefined,
      DELIVERY_CREDENTIAL_MAX_PER_DAY: undefined,
    });

    const result = await ran(
      ['--channel', 'EMAIL', '--to', 'someone.else@example.test'],
      open,
      stand,
    );

    expect(result.code).toBe(0);
    expect(result.text).toContain('with no controlled window');
    expect(result.text).not.toContain('is not counted by this command');
    expect(calls).toHaveLength(1);
  });

  it('says what to fix when the provider refuses the key or the sender, and ends with status 1', async () => {
    const { fetch: stand } = transport(401);

    const result = await ran(['--channel', 'EMAIL', '--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain('Refused: PROVIDER_AUTHENTICATION');
    expect(result.text).toContain('RESEND_API_KEY');
  });

  // Break caught: a provider fault reported as a refusal or as a success.
  it('says it cannot tell, and not to send again blindly, when the provider does not answer well', async () => {
    const { fetch: stand } = transport(503);

    const result = await ran(['--channel', 'SMS', '--to', OWNER_NUMBER], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain('do not send it again blindly');
  });
});
