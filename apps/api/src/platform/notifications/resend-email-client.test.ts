import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { Secret } from '../config/secret.js';
import {
  RESEND_EVENTS,
  ResendEmailClient,
  ResendEmailClientConfigurationError,
  emailStatusOf,
  type ResendEmailClientOptions,
  type ResendMessage,
} from './resend-email-client.js';
import { isSender } from './resend-settings.js';

const KEY = 'SENTINEL_RESEND_KEY_re_91c4';
const ADDRESS = 'person.one@example.test';
const SUBJECT = 'SENTINEL_SUBJECT_5d2e';
const TEXT = 'SENTINEL_TEXT_77ab\nsecond line';
const IDEMPOTENCY = '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81';
const FROM = 'Melarc <no-reply@mail.example.test>';

/** The address a call was made to, as text: a transport is given a string, an address or a request. */
const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
/** The body a call carried, as text: the platform's bodies are text here. */
const bodyOf = (init: RequestInit | undefined): string =>
  typeof init?.body === 'string' ? init.body : '';
const ENDPOINT = 'https://api.example.test/emails';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

type Reply = Response | Error | 'STALL';

/** A transport that answers what it is told and records what it was asked. A stall answers only when the call is aborted. */
function transport(...replies: Reply[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...replies];
  const stand: typeof fetch = (input, init = {}) => {
    calls.push({ url: urlOf(input), init });
    const reply = queue.shift() ?? new Response('{}', { status: 200 });
    if (reply === 'STALL') {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    }
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(reply);
  };
  return { fetch: stand, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function clientWith(
  replies: Reply[],
  over: Partial<ResendEmailClientOptions> = {},
): { client: ResendEmailClient; calls: Call[]; events: string[] } {
  const { fetch: stand, calls } = transport(...replies);
  const events: string[] = [];
  const client = new ResendEmailClient({
    endpoint: ENDPOINT,
    apiKey: new Secret(KEY),
    from: FROM,
    timeoutMs: 1_000,
    fetch: stand,
    onEvent: (name) => events.push(name),
    ...over,
  });
  return { client, calls, events };
}

const message: ResendMessage = {
  destination: ADDRESS,
  subject: SUBJECT,
  text: TEXT,
  idempotencyKey: IDEMPOTENCY,
};

function headersOf(call: Call | undefined): Record<string, string> {
  return (call?.init.headers ?? {}) as Record<string, string>;
}

describe('what the Resend client sends', () => {
  // Break caught: a request that breaks the contract the header of the client writes down, in any of its parts.
  it('posts the message to the emails resource as the four members of the contract, with the Bearer key and the idempotency key', async () => {
    const { client, calls } = clientWith([json({ id: 'MSG-0001' })]);

    const result = await client.send(message);

    expect(result).toStrictEqual({ kind: 'ACCEPTED', messageId: 'MSG-0001' });
    expect(calls).toHaveLength(1);
    const [seen] = calls;
    expect(seen?.url).toBe(ENDPOINT);
    expect(seen?.init.method).toBe('POST');
    expect(headersOf(seen)).toStrictEqual({
      Authorization: `Bearer ${KEY}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Idempotency-Key': IDEMPOTENCY,
    });
    expect(JSON.parse(bodyOf(seen?.init))).toStrictEqual({
      from: FROM,
      to: [ADDRESS],
      subject: SUBJECT,
      text: TEXT,
    });
    // Plain text only: no HTML member that a provider could track or rewrite.
    expect(Object.keys(JSON.parse(bodyOf(seen?.init)) as object)).not.toContain('html');
  });

  // Break caught: a redirect followed (the key would go to wherever an answer pointed), or a call with no bound.
  it('follows no redirect and gives every call a signal to stop it by', async () => {
    const { client, calls } = clientWith([json({ id: 'MSG-0001' })]);

    await client.send(message);

    expect(calls[0]?.init.redirect).toBe('manual');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  // Break caught: a secret, an address or the words in the address, where proxies and logs keep them.
  it('puts nothing of the key, the address, the subject or the text in the address', async () => {
    const { client, calls } = clientWith([json({ id: 'MSG-0001' })]);

    await client.send(message);

    const url = calls[0]?.url ?? '';
    expect(url).toBe(ENDPOINT);
    for (const secret of [KEY, ADDRESS, SUBJECT, 'SENTINEL_TEXT', IDEMPOTENCY]) {
      expect(url).not.toContain(secret);
    }
  });

  // Break caught: the key built once and kept in a field, or read at construction: it is read when a call is made, once per call.
  it('reads the key when a call is made and not before, and keeps no header', async () => {
    class Counting extends Secret {
      reads = 0;
      override reveal(): string {
        this.reads += 1;
        return super.reveal();
      }
    }
    const key = new Counting(KEY);
    const { client } = clientWith([json({ id: 'MSG-0001' }), json({ id: 'MSG-0002' })], {
      apiKey: key,
    });
    expect(key.reads).toBe(0);

    await client.send(message);
    expect(key.reads).toBe(1);
    await client.send(message);
    expect(key.reads).toBe(2);
  });

  // Break caught: a retry sent under another identity, which the provider would deliver twice.
  it('sends the same message under the same idempotency key every time it is asked', async () => {
    const { client, calls } = clientWith([new Error('lost'), json({ id: 'MSG-0001' })]);

    await client.send(message);
    await client.send(message);

    expect(headersOf(calls[0])['Idempotency-Key']).toBe(IDEMPOTENCY);
    expect(headersOf(calls[1])['Idempotency-Key']).toBe(IDEMPOTENCY);
  });
});

describe('what the Resend client refuses to send', () => {
  const bad: readonly (readonly [string, Partial<ResendMessage>])[] = [
    ['an address with a space', { destination: 'a b@example.test' }],
    ['an address with an angle bracket', { destination: 'Name <a@example.test>' }],
    ['an address with no domain dot', { destination: 'a@localhost' }],
    ['an address with no at sign', { destination: 'person.example.test' }],
    ['an address with a line break', { destination: 'a@example.test\r\nBcc: x@example.test' }],
    [
      'an address longer than 254 characters',
      { destination: `${'a'.repeat(60)}@${'b'.repeat(190)}.test` },
    ],
    ['an empty subject', { subject: '' }],
    ['a subject with a line break', { subject: 'one\ntwo' }],
    ['a subject of 201 characters', { subject: 'a'.repeat(201) }],
    ['a subject that is not ASCII', { subject: 'café' }],
    ['an empty text', { text: '' }],
    ['a text with a control character', { text: 'a\u0000b' }],
    ['a text of 10001 characters', { text: 'a'.repeat(10_001) }],
    ['an empty idempotency key', { idempotencyKey: '' }],
    ['an idempotency key with a space', { idempotencyKey: 'a b' }],
    ['an idempotency key of 257 characters', { idempotencyKey: 'a'.repeat(257) }],
  ];

  // Break caught: a message the provider cannot take, or one that smuggles a header or a recipient, being sent at all.
  it.each(bad)('asks nothing of the provider for %s', async (_label, change) => {
    const { client, calls, events } = clientWith([json({ id: 'MSG-0001' })]);

    expect(await client.send({ ...message, ...change })).toStrictEqual({
      kind: 'INVALID_REQUEST',
    });
    expect(calls).toHaveLength(0);
    expect(events).toEqual(['resend_send_invalid_request']);
  });
});

describe('what the Resend client makes of an answer', () => {
  // Break caught: a refusal read for its words, or its status lost: the answer is the status, and the wait it asked for.
  it.each([400, 401, 403, 404, 409, 422, 500, 503])(
    'reports a %i as a refusal with its status, without reading the answer',
    async (status) => {
      const { client, events } = clientWith([new Response('SENTINEL_PROVIDER_WORDS', { status })]);

      const result = await client.send(message);

      expect(result).toStrictEqual({ kind: 'HTTP_REFUSED', status });
      expect(inspect(result)).not.toContain('SENTINEL_PROVIDER_WORDS');
      expect(events).toEqual(['resend_send_refused']);
    },
  );

  // Break caught: a rate limit that loses the wait it asked for, or reads a wait it did not ask for.
  it('reports the wait of a 429 given in seconds, and none where none was given', async () => {
    const { client } = clientWith([
      new Response('{}', { status: 429, headers: { 'retry-after': '7' } }),
      new Response('{}', { status: 429 }),
      new Response('{}', { status: 429, headers: { 'retry-after': 'soon' } }),
    ]);

    expect(await client.send(message)).toStrictEqual({
      kind: 'HTTP_REFUSED',
      status: 429,
      retryAfterMs: 7_000,
    });
    expect(await client.send(message)).toStrictEqual({ kind: 'HTTP_REFUSED', status: 429 });
    expect(await client.send(message)).toStrictEqual({ kind: 'HTTP_REFUSED', status: 429 });
  });

  // Break caught: a success status taken for an acceptance when the answer names no message, or a name that cannot be kept.
  it.each([
    ['a body that is not JSON', new Response('plain', { status: 200 })],
    ['an empty body', new Response('', { status: 200 })],
    ['a body with no id', json({})],
    ['an id that is not text', json({ id: 5 })],
    ['an empty id', json({ id: '' })],
    ['an id with a slash', json({ id: 'a/b' })],
    ['an id beginning with a dot', json({ id: '.hidden' })],
    ['an array', json(['MSG-0001'])],
    ['a body over the cap', new Response(`{"id":"${'a'.repeat(20_000)}"}`, { status: 200 })],
  ])('does not take %s for an acceptance', async (_label, reply) => {
    const { client, events } = clientWith([reply]);

    expect(await client.send(message)).toStrictEqual({ kind: 'UNUSABLE_ANSWER' });
    expect(events).toEqual(['resend_send_unusable_answer']);
  });

  // Break caught: a call with no answer reported as a refusal (the message may have been taken) or as nothing at all.
  it('reports a call that ran out of time, and a transport that failed, as no answer', async () => {
    const stalled = clientWith(['STALL'], { timeoutMs: 20 });
    expect(await stalled.client.send(message)).toStrictEqual({
      kind: 'NO_ANSWER',
      cause: 'TIMEOUT',
    });
    expect(stalled.events).toEqual(['resend_send_timeout']);

    const broken = clientWith([new Error('SENTINEL_TRANSPORT_WORDS')]);
    const result = await broken.client.send(message);
    expect(result).toStrictEqual({ kind: 'NO_ANSWER', cause: 'NETWORK' });
    expect(inspect(result)).not.toContain('SENTINEL_TRANSPORT_WORDS');
    expect(broken.events).toEqual(['resend_send_network_error']);
  });

  // Break caught: a callback that throws changing what the caller is told.
  it('is not changed by a callback that throws', async () => {
    const { client } = clientWith([json({ id: 'MSG-0001' })], {
      onEvent: () => {
        throw new Error('callback');
      },
    });

    expect(await client.send(message)).toStrictEqual({ kind: 'ACCEPTED', messageId: 'MSG-0001' });
  });

  // Break caught: a key, an address or the words of a message turning up in what comes out of the client.
  it('lets nothing of the key, the address, the subject or the text out in a result', async () => {
    const results = [
      await clientWith([json({ id: 'MSG-0001' })]).client.send(message),
      await clientWith([new Response('', { status: 401 })]).client.send(message),
      await clientWith([new Error('x')]).client.send(message),
      await clientWith([json({})]).client.send(message),
    ];

    for (const result of results) {
      const shown = inspect(result);
      for (const secret of [KEY, ADDRESS, SUBJECT, 'SENTINEL_TEXT', IDEMPOTENCY]) {
        expect(shown).not.toContain(secret);
      }
    }
  });
});

describe('the status of a message', () => {
  // Break caught: the words of the contract table read as another state, or a status asked of the wrong address.
  it.each([
    ['delivered', { state: 'DELIVERED' }],
    ['opened', { state: 'DELIVERED' }],
    ['clicked', { state: 'DELIVERED' }],
    ['complained', { state: 'DELIVERED' }],
    ['queued', { state: 'PENDING' }],
    ['scheduled', { state: 'PENDING' }],
    ['sent', { state: 'PENDING' }],
    ['delivery_delayed', { state: 'PENDING' }],
    ['bounced', { state: 'FAILED', outcomeClass: 'BOUNCED' }],
    ['failed', { state: 'FAILED', outcomeClass: 'FAILED' }],
    ['suppressed', { state: 'FAILED', outcomeClass: 'SUPPRESSED' }],
    ['canceled', { state: 'FAILED', outcomeClass: 'CANCELED' }],
    ['Delivered ', { state: 'DELIVERED' }],
    ['something_new', { state: 'UNKNOWN' }],
  ] as const)('reads last_event %j as %j', async (word, expected) => {
    const { client, calls } = clientWith([json({ last_event: word, to: ['SENTINEL_TO'] })]);

    const status = await client.status('MSG-0001');

    expect(status).toStrictEqual(expected);
    expect(calls[0]?.url).toBe(`${ENDPOINT}/MSG-0001`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).not.toHaveProperty('Content-Type');
    expect(headersOf(calls[0])).not.toHaveProperty('Idempotency-Key');
  });

  // Break caught: a body that cannot be read, or a refusal, taken for a state it does not state.
  it.each([
    ['a body that is not JSON', new Response('plain', { status: 200 })],
    ['a body with no last_event', json({})],
    ['a last_event that is not text', json({ last_event: 3 })],
    ['a refusal', new Response('', { status: 404 })],
  ])('says unknown for %s', async (_label, reply) => {
    const { client } = clientWith([reply]);

    expect(await client.status('MSG-0001')).toStrictEqual({ state: 'UNKNOWN' });
  });

  // Break caught: a reference that is not a message's name (a path, a dot segment) being put into an address.
  it.each(['', 'a/b', '../x', '.hidden', 'a b', 'a'.repeat(129)])(
    'asks nothing of the provider for the reference %j',
    async (reference) => {
      const { client, calls, events } = clientWith([json({ last_event: 'delivered' })]);

      expect(await client.status(reference)).toStrictEqual({ state: 'UNKNOWN' });
      expect(calls).toHaveLength(0);
      expect(events).toEqual(['resend_status_invalid_reference']);
    },
  );

  it('says unknown when the call ran out of time or the transport failed', async () => {
    const stalled = clientWith(['STALL'], { timeoutMs: 20 });
    expect(await stalled.client.status('MSG-0001')).toStrictEqual({ state: 'UNKNOWN' });
    expect(stalled.events).toEqual(['resend_status_timeout']);

    const broken = clientWith([new Error('x')]);
    expect(await broken.client.status('MSG-0001')).toStrictEqual({ state: 'UNKNOWN' });
    expect(broken.events).toEqual(['resend_status_network_error']);
  });

  it('is a pure reading of the table', () => {
    expect(emailStatusOf(undefined)).toStrictEqual({ state: 'UNKNOWN' });
    expect(emailStatusOf(null)).toStrictEqual({ state: 'UNKNOWN' });
    expect(emailStatusOf([])).toStrictEqual({ state: 'UNKNOWN' });
    expect(emailStatusOf({ last_event: 'bounced' })).toStrictEqual({
      state: 'FAILED',
      outcomeClass: 'BOUNCED',
    });
  });
});

describe('how the Resend client is built', () => {
  // Break caught: a key sent in clear over a network, or to an address with sign-in details of its own.
  it.each([
    ['plain http to a host that is not this machine', 'http://api.example.test/emails'],
    ['an address with a user name', 'https://user@api.example.test/emails'],
    ['an address with a password', 'https://user:pw@api.example.test/emails'],
    ['text that is not an address', 'not an address'],
    ['another scheme', 'ftp://api.example.test/emails'],
  ])('refuses an endpoint that is %s, naming no value', (_label, endpoint) => {
    expect(() => clientWith([], { endpoint })).toThrow(ResendEmailClientConfigurationError);
    try {
      clientWith([], { endpoint });
    } catch (error) {
      expect((error as Error).message).not.toContain('example.test');
    }
  });

  it('accepts https, and plain http on this machine for a stand-in, and strips what is not the resource', async () => {
    const local = clientWith([json({ id: 'MSG-0001' })], {
      endpoint: 'http://127.0.0.1:9000/emails/?token=SENTINEL#fragment',
    });
    await local.client.send(message);
    expect(local.calls[0]?.url).toBe('http://127.0.0.1:9000/emails');

    const secure = clientWith([json({ id: 'MSG-0001' })], {
      endpoint: 'https://api.example.test/v1/emails///',
    });
    await secure.client.send(message);
    expect(secure.calls[0]?.url).toBe('https://api.example.test/v1/emails');
  });

  it.each([
    ['no sender', ''],
    ['a sender with no at sign', 'Melarc'],
    ['a sender with a line break', 'Melarc <a@example.test>\nBcc: b@example.test'],
    ['a name with a quote', 'Mel"arc <a@example.test>'],
    ['an address with an angle bracket inside', 'Melarc <<a@example.test>>'],
  ])('refuses %s as the sender', (_label, from) => {
    expect(() => clientWith([], { from })).toThrow(ResendEmailClientConfigurationError);
  });

  it('accepts an address alone, and a name with an address, as the sender', () => {
    expect(isSender('no-reply@mail.example.test')).toBe(true);
    expect(isSender('Melarc <no-reply@mail.example.test>')).toBe(true);
    expect(isSender('Melarc Logistics <no-reply@mail.example.test>')).toBe(true);
    expect(isSender('<no-reply@mail.example.test>')).toBe(false);
  });

  it.each([0, -1, 1.5, 2_147_483_648, Number.NaN])('refuses the time-out %s', (timeoutMs) => {
    expect(() => clientWith([], { timeoutMs })).toThrow(ResendEmailClientConfigurationError);
  });

  it('names its events by a closed list', () => {
    expect(new Set(RESEND_EVENTS).size).toBe(RESEND_EVENTS.length);
    for (const name of RESEND_EVENTS) expect(name).toMatch(/^resend_(send|status)_[a-z_]+$/);
  });
});
