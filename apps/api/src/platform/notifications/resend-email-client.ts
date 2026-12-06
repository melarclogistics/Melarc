import type { ReadableStreamReadResult } from 'node:stream/web';

import type { TextStatus } from '../auth/ports/text-message-sender.port.js';
import type { Secret } from '../config/secret.js';
import { parseRetryAfter } from './hubtel-sms-client.js';
import { isAddress, isSender } from './resend-settings.js';

/**
 * The HTTP client of Resend's e-mail API: the exchange, the contract and nothing of what a result means to the platform
 * (`resend.text-message-sender.adapter.ts` maps a result to the port's outcomes). Not an adapter.
 *
 * **THE CONTRACT THIS CLIENT BUILDS AGAINST** (Resend's public reference, read on 5 December 2026; the owner's first real send confirms it):
 *
 * - **Send**: `POST {endpoint}`, the endpoint being the emails resource (`https://api.resend.com/emails`), with `Authorization: Bearer <key>`,
 *   `Content-Type: application/json`, `Accept: application/json` and `Idempotency-Key: <the message's deduplication identity>`. The JSON body is
 *   `{ "from": "Name <address@domain>", "to": ["address"], "subject": "...", "text": "..." }`: **plain text and no HTML**, so that nothing in the
 *   message is rewritten on its way (a tracked link would hand a single-use credential link to a third party). Success is a 2xx with JSON
 *   `{ "id": "<message id>" }`. The key is remembered for 24 hours: a retry of the same key with the same body is answered as the first, which is
 *   how the worker's "same message, again" is made true (409 `concurrent_idempotent_requests` means the first call is still being handled, and 409
 *   `invalid_idempotent_request` that the body differs; neither is read here, both are 409).
 * - **Status**: `GET {endpoint}/{id}` answers JSON with `last_event`: `delivered` (and `opened`, `clicked`, which follow it) is delivered; `queued`,
 *   `scheduled`, `sent` and `delivery_delayed` are pending; `bounced`, `failed`, `suppressed` and `canceled` are failed, with the upper-cased word as
 *   the outcome class; `complained` follows a delivery and is delivered; any other word, a body that cannot be read and a status that is not 2xx
 *   are unknown.
 * - **Errors**: the status code decides, and the body of a refusal is never read (its shape is not a promise this client relies on): 400, 404, 405
 *   and 422 are a request that was wrong; 401 and 403 a key or a permission that was wrong; 409 and 429 and every 5xx may be put right by
 *   waiting (429 with `Retry-After` in seconds where it gave one). The default limit is ten requests a second for the whole account.
 *
 * What it keeps from leaving: the key is revealed only when a call is made, to build that call's `Authorization` header, which is never stored. A
 * result, an error and a callback name carry no address, no subject, no text, no key, no header and nothing the provider wrote: a result is built
 * from the status code, a closed word and an identifier of a message the provider took. An error thrown at construction has a fixed text. What a
 * failing transport said is never read.
 *
 * The endpoint is `https`, or `http` on this machine for a stand-in (the key is never sent in clear over a network), carries no sign-in details
 * of its own, and is stripped of its query and fragment. No redirect is followed. Every call is bounded by `timeoutMs`, which covers the answer's
 * body as well as its head, and is aborted when it ends: the answer to a call that gave up is "may or may not have been accepted".
 */

/** The closed list of names the client gives to `onEvent`: what happened to a call, and nothing about the message. */
export const RESEND_EVENTS = [
  'resend_send_accepted',
  'resend_send_refused',
  'resend_send_unusable_answer',
  'resend_send_invalid_request',
  'resend_send_timeout',
  'resend_send_network_error',
  'resend_status_answered',
  'resend_status_refused',
  'resend_status_unusable_answer',
  'resend_status_invalid_reference',
  'resend_status_timeout',
  'resend_status_network_error',
] as const;
export type ResendEvent = (typeof RESEND_EVENTS)[number];

export interface ResendEmailClientOptions {
  /** The emails resource: the send is `POST {endpoint}`, the status `GET {endpoint}/{id}`. */
  readonly endpoint: string;
  readonly apiKey: Secret;
  /** What the message shows as its sender: an address on a domain Resend has verified, alone or as `Name <address>`. */
  readonly from: string;
  /** The longest one call may take, head and body, in whole milliseconds. */
  readonly timeoutMs: number;
  /** The transport, for tests; the platform's `fetch` by default. */
  readonly fetch?: typeof fetch;
  /** The time `Retry-After` given as a date is measured from; now by default. */
  readonly now?: () => Date;
  /** Told, by closed name, what happened to each call. A callback that throws changes nothing. */
  readonly onEvent?: (name: ResendEvent) => void;
}

/** What one message is made of. Everything here is checked before anything is asked of the provider. */
export interface ResendMessage {
  /** The address, alone: `someone@example.com`. */
  readonly destination: string;
  readonly subject: string;
  /** The words, plain text; line breaks are allowed. */
  readonly text: string;
  /** The message's deduplication identity, stable across every attempt: it is sent as the `Idempotency-Key`. */
  readonly idempotencyKey: string;
}

/** What a send came to, in the terms of the exchange. The platform's outcome is the adapter's to decide. */
export type ResendSendResult =
  /** Resend took the message and named it. */
  | { readonly kind: 'ACCEPTED'; readonly messageId: string }
  /** The answer was not a success: its HTTP status, and the wait it asked for where it asked for one. */
  | { readonly kind: 'HTTP_REFUSED'; readonly status: number; readonly retryAfterMs?: number }
  /** A success status whose body is not an acceptance: it cannot be read, or names no usable message. */
  | { readonly kind: 'UNUSABLE_ANSWER' }
  /** The address, the subject, the text or the identity is one Resend cannot take. Nothing was sent. */
  | { readonly kind: 'INVALID_REQUEST' }
  /** No answer: the call ran out of time, or the transport failed. The message may or may not have been taken. */
  | { readonly kind: 'NO_ANSWER'; readonly cause: 'TIMEOUT' | 'NETWORK' };

/** The options of the client are wrong. The text is fixed: it names no value, so that a key or an address cannot be in it. */
export class ResendEmailClientConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResendEmailClientConfigurationError';
  }
}

const ENDPOINT_RULE =
  'The Resend endpoint must be an https address, or an http address on this machine, and must carry no sign-in details.';
const FROM_RULE =
  'The Resend sender must be an address, alone or as a name and an address in angle brackets, with no line break.';
const TIMEOUT_RULE =
  'The Resend time-out must be a whole number of milliseconds, from 1 to 2147483647.';

/** A subject is one printable line. */
const SUBJECT = /^[\x20-\x7e]{1,200}$/;
/** A text is printable, with line breaks and tabs; the longest an e-mail of this platform is is a few lines. */
const TEXT = /^[\t\n\r\x20-\x7e]{1,10000}$/;
/** What the idempotency key may be: it is the job's random identifier. */
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,256}$/;
/** A message id that can be written into an address as one segment and cannot be a dot segment. */
const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._~:=+-]{0,127}$/;
/** What of an answer is read: the answers of the contract are a few dozen bytes. */
const MAX_ANSWER_BYTES = 16 * 1024;
const MAX_TIMER_MILLISECONDS = 2_147_483_647;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

const DELIVERED_WORDS: ReadonlySet<string> = new Set([
  'delivered',
  'opened',
  'clicked',
  'complained',
]);
const PENDING_WORDS: ReadonlySet<string> = new Set([
  'queued',
  'scheduled',
  'sent',
  'delivery_delayed',
]);
const FAILED_WORDS: ReadonlySet<string> = new Set(['bounced', 'failed', 'suppressed', 'canceled']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What a status body says of the message, by the table in the header of this file. The outcome class of a failure is the upper-cased word of the
 * table, never text of the provider's.
 */
export function emailStatusOf(body: unknown): TextStatus {
  const stated = isRecord(body) ? body.last_event : undefined;
  if (typeof stated !== 'string') return { state: 'UNKNOWN' };
  const word = stated.trim().toLowerCase();
  if (DELIVERED_WORDS.has(word)) return { state: 'DELIVERED' };
  if (PENDING_WORDS.has(word)) return { state: 'PENDING' };
  if (FAILED_WORDS.has(word)) return { state: 'FAILED', outcomeClass: word.toUpperCase() };
  return { state: 'UNKNOWN' };
}

type JsonBody = { readonly parsed: true; readonly value: unknown } | { readonly parsed: false };
const UNREAD: JsonBody = { parsed: false };

type Exchange =
  | {
      readonly kind: 'RESPONSE';
      readonly status: number;
      readonly retryAfterMs: number | undefined;
      readonly body: JsonBody;
    }
  | { readonly kind: 'NO_ANSWER'; readonly cause: 'TIMEOUT' | 'NETWORK' };

/** The id of the message a success body names, where it is a success and names a usable one. */
function acceptedMessageId(body: JsonBody): string | undefined {
  if (!body.parsed || !isRecord(body.value)) return undefined;
  const id = body.value.id;
  return typeof id === 'string' && MESSAGE_ID.test(id) ? id : undefined;
}

/** The body, read up to the cap and no further, as JSON; unread where it is empty, too large or not JSON. */
async function readJson(response: Response): Promise<JsonBody> {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > MAX_ANSWER_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return UNREAD;
  }
  const reader = response.body?.getReader();
  if (reader === undefined) return UNREAD;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    // The platform types the chunks of a response body as `any`: they are bytes.
    const { done, value } = (await reader.read()) as ReadableStreamReadResult<Uint8Array>;
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => undefined);
      return UNREAD;
    }
    chunks.push(value);
  }
  try {
    return { parsed: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown };
  } catch {
    return UNREAD;
  }
}

/** The address calls are made to: the endpoint without its query, its fragment and its trailing slashes. */
function resourceOf(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    // What the parser said holds the address it was given: it is not carried.
    throw new ResendEmailClientConfigurationError(ENDPOINT_RULE);
  }
  const secure = url.protocol === 'https:';
  const onThisMachine = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
  if ((!secure && !onThisMachine) || url.username !== '' || url.password !== '') {
    throw new ResendEmailClientConfigurationError(ENDPOINT_RULE);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export class ResendEmailClient {
  readonly #resource: string;
  readonly #apiKey: Secret;
  readonly #from: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  readonly #onEvent: ((name: ResendEvent) => void) | undefined;

  constructor(options: ResendEmailClientOptions) {
    this.#resource = resourceOf(options.endpoint);
    if (!isSender(options.from)) throw new ResendEmailClientConfigurationError(FROM_RULE);
    if (
      !Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > MAX_TIMER_MILLISECONDS
    ) {
      throw new ResendEmailClientConfigurationError(TIMEOUT_RULE);
    }
    this.#apiKey = options.apiKey;
    this.#from = options.from;
    this.#timeoutMs = options.timeoutMs;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
    this.#onEvent = options.onEvent;
  }

  /** Sends one message. Nothing is sent for an address, a subject, a text or an identity Resend cannot take. It does not throw for anything a provider can do. */
  async send(message: ResendMessage): Promise<ResendSendResult> {
    const { destination, subject, text, idempotencyKey } = message;
    if (
      !isAddress(destination) ||
      !SUBJECT.test(subject) ||
      !TEXT.test(text) ||
      !IDEMPOTENCY_KEY.test(idempotencyKey)
    ) {
      this.#emit('resend_send_invalid_request');
      return { kind: 'INVALID_REQUEST' };
    }
    const exchange = await this.#exchange(
      'POST',
      this.#resource,
      JSON.stringify({ from: this.#from, to: [destination], subject, text }),
      idempotencyKey,
    );
    if (exchange.kind === 'NO_ANSWER') {
      this.#emit(
        exchange.cause === 'TIMEOUT' ? 'resend_send_timeout' : 'resend_send_network_error',
      );
      return exchange;
    }
    if (exchange.status < 200 || exchange.status > 299) {
      this.#emit('resend_send_refused');
      return {
        kind: 'HTTP_REFUSED',
        status: exchange.status,
        ...(exchange.retryAfterMs === undefined ? {} : { retryAfterMs: exchange.retryAfterMs }),
      };
    }
    const messageId = acceptedMessageId(exchange.body);
    if (messageId === undefined) {
      this.#emit('resend_send_unusable_answer');
      return { kind: 'UNUSABLE_ANSWER' };
    }
    this.#emit('resend_send_accepted');
    return { kind: 'ACCEPTED', messageId };
  }

  /** What the provider says of an accepted message. Unknown for anything that cannot be read, and for a reference that cannot name one. */
  async status(messageId: string): Promise<TextStatus> {
    if (!MESSAGE_ID.test(messageId)) {
      this.#emit('resend_status_invalid_reference');
      return { state: 'UNKNOWN' };
    }
    const exchange = await this.#exchange(
      'GET',
      `${this.#resource}/${encodeURIComponent(messageId)}`,
      undefined,
      undefined,
    );
    if (exchange.kind === 'NO_ANSWER') {
      this.#emit(
        exchange.cause === 'TIMEOUT' ? 'resend_status_timeout' : 'resend_status_network_error',
      );
      return { state: 'UNKNOWN' };
    }
    if (exchange.status < 200 || exchange.status > 299) {
      this.#emit('resend_status_refused');
      return { state: 'UNKNOWN' };
    }
    const status: TextStatus = exchange.body.parsed
      ? emailStatusOf(exchange.body.value)
      : { state: 'UNKNOWN' };
    this.#emit(
      status.state === 'UNKNOWN' ? 'resend_status_unusable_answer' : 'resend_status_answered',
    );
    return status;
  }

  /**
   * One call under the time-out. A refusal is not read past its head; a success is read up to the cap. Whatever the transport throws is
   * only classified (time-out or not), never read. The key is put in the header of this call and handed to nothing but the request.
   */
  async #exchange(
    method: 'GET' | 'POST',
    address: string,
    body: string | undefined,
    idempotencyKey: string | undefined,
  ): Promise<Exchange> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.#timeoutMs);
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.#apiKey.reveal()}`,
        Accept: 'application/json',
      };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;
      const transport = this.#fetch;
      const response = await transport(address, {
        method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
        ...(body === undefined ? {} : { body }),
      });
      const { status } = response;
      if (status < 200 || status > 299) {
        const asked = response.headers.get('retry-after');
        const retryAfterMs = asked === null ? undefined : parseRetryAfter(asked, this.#now());
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'RESPONSE', status, retryAfterMs, body: UNREAD };
      }
      return { kind: 'RESPONSE', status, retryAfterMs: undefined, body: await readJson(response) };
    } catch {
      return { kind: 'NO_ANSWER', cause: controller.signal.aborted ? 'TIMEOUT' : 'NETWORK' };
    } finally {
      clearTimeout(timer);
    }
  }

  #emit(name: ResendEvent): void {
    try {
      this.#onEvent?.(name);
    } catch {
      // A callback that fails must not change what was sent or what the caller is told.
    }
  }
}
