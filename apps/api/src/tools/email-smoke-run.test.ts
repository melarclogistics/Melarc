import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { composeNotificationSender } from '../notification-sender.js';
import { SystemClock } from '../platform/auth/clock/system.clock.adapter.js';
import { parseEmailSmokeArguments, runEmailSmoke, type EmailSmokeIo } from './email-smoke-run.js';

/**
 * The owner's one real e-mail (the Product Owner's order of 5 December 2026), run against a transport of the test's own that stands in for Resend: the
 * command reads the settings as the worker does, is refused by the same guards, tells what happened in words, and never prints a key. Nothing here reaches
 * a real provider.
 */
const RESEND_KEY = 'SENTINEL-RESEND-KEY-re-1a2b';
const OWNER_ADDRESS = 'owner@example.test';
const clock = new SystemClock();

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'melarc-email-smoke-'));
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

const realEnv = (over: Record<string, string | undefined> = {}) =>
  baseEnv({
    DELIVERY_EMAIL_ADAPTER: 'provider',
    DELIVERY_EMAIL_ENDPOINT: 'https://api.resend.test/emails',
    DELIVERY_EMAIL_TIMEOUT_MS: '1500',
    RESEND_API_KEY: RESEND_KEY,
    RESEND_FROM_ADDRESS: 'Melarc <no-reply@mail.example.test>',
    DELIVERY_CREDENTIAL_MAX_PER_PERSON_PER_DAY: '10',
    DELIVERY_CREDENTIAL_MAX_PER_DAY: '500',
    DELIVERY_PROVIDER_APPROVAL_REF: 'OWNER-2026-12-05-EMAIL',
    DELIVERY_PROVIDER_ALLOWLIST: OWNER_ADDRESS,
    DELIVERY_PROVIDER_MESSAGE_CAP: '3',
    DELIVERY_PROVIDER_WINDOW_ENDS_AT: inDays(3),
    ...over,
  });

interface Reply {
  readonly status: number;
  readonly body?: unknown;
}

/** A transport that answers the sends and the status checks it is told to, and counts what it was asked. */
function transport(
  sends: Reply[],
  statuses: Reply[] = [{ status: 200, body: { last_event: 'delivered' } }],
) {
  const calls = { sends: 0, statuses: 0 };
  const stand: typeof fetch = (_input, init = {}) => {
    const queue = init.method === 'POST' ? sends : statuses;
    if (init.method === 'POST') calls.sends += 1;
    else calls.statuses += 1;
    const reply = queue.shift() ?? queue.at(-1) ?? { status: 500 };
    return Promise.resolve(
      new Response(reply.body === undefined ? '' : JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch: stand, calls };
}

function io(lines: string[], stand?: typeof fetch): EmailSmokeIo {
  return {
    out: (line) => {
      lines.push(line);
    },
    sleep: () => Promise.resolve(),
    now: () => new Date(),
    newId: () => randomUUID(),
    composeSender: (config) =>
      composeNotificationSender(config, clock, stand === undefined ? {} : { fetch: stand }),
  };
}

const ran = async (
  argv: string[],
  env: Record<string, string | undefined>,
  stand?: typeof fetch,
) => {
  const lines: string[] = [];
  const code = await runEmailSmoke(argv, env, io(lines, stand));
  return { code, lines, text: lines.join('\n') };
};

describe('the command line', () => {
  it('needs an e-mail address, and gives the other options their defaults', () => {
    for (const bad of [
      [],
      ['--to'],
      ['--to', 'nobody'],
      ['--to', 'a b@example.test'],
      ['--to', '+233244000111'],
    ]) {
      expect(typeof parseEmailSmokeArguments(bad), String(bad)).toBe('string');
    }
    expect(parseEmailSmokeArguments(['--to', OWNER_ADDRESS])).toEqual({
      to: OWNER_ADDRESS,
      subject: 'Melarc test e-mail',
      text: 'This is a test e-mail from Melarc. No reply is needed.',
      waitSeconds: 60,
    });
  });

  // Break caught: a link in a test message (it could be mistaken for a phishing one), a subject on two lines, or an option that is not known.
  it.each([
    ['a link in the text', ['--text', 'see https://x.test/a']],
    ['a host in the text', ['--text', 'visit www.example']],
    ['a link in the subject', ['--subject', 'see https://x.test/a']],
    ['a subject on two lines', ['--subject', 'one\ntwo']],
    ['an empty text', ['--text', '']],
    ['a wait that is not a count of seconds', ['--wait', '1.5']],
    ['a wait that is too long', ['--wait', '601']],
    ['an option it does not know', ['--force', 'yes']],
    ['a flag without its value', ['--text']],
  ])('refuses %s', (_what, extra) => {
    expect(typeof parseEmailSmokeArguments(['--to', OWNER_ADDRESS, ...extra])).toBe('string');
  });

  it('ends with status 2 and builds no sender when the command line is wrong', async () => {
    const result = await ran(['--to', 'nope'], baseEnv());

    expect(result.code).toBe(2);
    expect(result.lines).toHaveLength(1);
  });
});

describe('a dry run, and the settings', () => {
  // Break caught: a dry run that reaches a provider, or one that writes nowhere.
  it('writes the message to the capture folder and sends nothing when the e-mail channel is on capture', async () => {
    const result = await ran(['--to', OWNER_ADDRESS], baseEnv());

    expect(result.code).toBe(0);
    expect(result.text).toContain('Mode: DRY RUN');
    expect(
      (await readdir(join(directory, 'sink'))).filter((name) => name.endsWith('.json')),
    ).toHaveLength(1);
  });

  // Break caught: the command running on settings the worker would refuse: an incomplete window, a key missing, a value that says too much.
  it('is refused as the worker is, naming the keys and never a value', async () => {
    const missing = await ran(
      ['--to', OWNER_ADDRESS],
      realEnv({ RESEND_API_KEY: undefined, DELIVERY_PROVIDER_ALLOWLIST: undefined }),
    );
    expect(missing.code).toBe(2);
    expect(missing.text).toContain('RESEND_API_KEY');
    expect(missing.text).toContain('DELIVERY_PROVIDER_ALLOWLIST');

    const unreadable = await ran(
      ['--to', OWNER_ADDRESS],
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
  // refuses to start with it set), so the command was refused for the one key it was told to leave out, and the owner's first real e-mail never left.
  it('is not refused for the worker login a local run leaves out, and writes its dry run to the default capture folder', async () => {
    const asked = { count: 0 };
    const lines: string[] = [];
    const code = await runEmailSmoke(
      ['--to', OWNER_ADDRESS],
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
    const code = await runEmailSmoke(
      ['--to', OWNER_ADDRESS],
      baseEnv({ APP_ENV: 'staging', DATABASE_WORKER_URL: undefined }),
      { ...io(lines), localDefaults: defaults(asked) },
    );

    expect(code).toBe(2);
    expect(lines.join('\n')).toContain('DATABASE_WORKER_URL');
    expect(asked.count).toBe(0);
  });
});

describe('a real e-mail through the window', () => {
  // Break caught: an e-mail that the provider took being reported as not sent, a status never asked for, or the key printed.
  it('sends the owner one e-mail through Resend, reads what the provider says of it, and prints no key', async () => {
    const { fetch: stand, calls } = transport([{ status: 200, body: { id: 'RESEND-1' } }]);

    const result = await ran(['--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(0);
    expect(result.text).toContain('Mode: REAL. Resend');
    expect(result.text).toContain('The provider took the message. Its reference: email:RESEND-1');
    expect(result.text).toContain('Provider: DELIVERED');
    expect(calls).toEqual({ sends: 1, statuses: 1 });
    expect(result.text).not.toContain(RESEND_KEY);
    expect(result.text).not.toContain(OWNER_ADDRESS);
  });

  // Break caught: an address that is not the owner's reaching the provider, which is the whole of what the window is for.
  it('refuses an address that is not on the allow-list before anything is asked of the provider', async () => {
    const { fetch: stand, calls } = transport([{ status: 200, body: { id: 'RESEND-1' } }]);

    const result = await ran(['--to', 'someone.else@example.test'], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain('Refused: DESTINATION_NOT_ALLOWED');
    expect(result.text).toContain('DELIVERY_PROVIDER_ALLOWLIST');
    expect(calls.sends).toBe(0);
  });

  // Break caught (the owner's order of 5 December 2026: in development everything is open): an address refused, or a window demanded, where none is set.
  it('sends to any address when no window is set, and says so', async () => {
    const { fetch: stand, calls } = transport([{ status: 200, body: { id: 'RESEND-1' } }]);
    const open = realEnv({
      DELIVERY_PROVIDER_APPROVAL_REF: undefined,
      DELIVERY_PROVIDER_ALLOWLIST: undefined,
      DELIVERY_PROVIDER_MESSAGE_CAP: undefined,
      DELIVERY_PROVIDER_WINDOW_ENDS_AT: undefined,
    });

    const result = await ran(['--to', 'someone.else@example.test'], open, stand);

    expect(result.code).toBe(0);
    expect(result.text).toContain('with no controlled window');
    expect(calls.sends).toBe(1);
  });

  it.each([
    [401, 'PROVIDER_AUTHENTICATION', 'RESEND_API_KEY'],
    [422, 'REQUEST_INVALID', 'RESEND_FROM_ADDRESS'],
    [403, 'PROVIDER_REFUSED', 'verified'],
  ])('tells a %i in words that name what to fix', async (status, word, hint) => {
    const { fetch: stand } = transport([{ status }]);

    const result = await ran(['--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain(`Refused: ${word}`);
    expect(result.text).toContain(hint);
  });

  // Break caught: a provider fault reported as a refusal (the owner would send again blindly) or as a success.
  it('says that it cannot tell, and not to send again blindly, when the provider does not answer well', async () => {
    const { fetch: stand } = transport([{ status: 503 }]);

    const result = await ran(['--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain('do not send it again blindly');
  });

  // Break caught: a failure the provider reports later (a bounce) ending with success.
  it('ends with status 1 when the provider later says the e-mail failed', async () => {
    const { fetch: stand } = transport(
      [{ status: 200, body: { id: 'RESEND-1' } }],
      [{ status: 200, body: { last_event: 'bounced' } }],
    );

    const result = await ran(['--to', OWNER_ADDRESS], realEnv(), stand);

    expect(result.code).toBe(1);
    expect(result.text).toContain('Provider: FAILED (BOUNCED)');
  });
});
