import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { TextMessage } from '../auth/ports/text-message-sender.port.js';
import type { ResendMessage, ResendSendResult } from './resend-email-client.js';
import {
  ResendTextMessageSender,
  type ResendSender,
} from './resend.text-message-sender.adapter.js';

const EMAIL: TextMessage = {
  dedupeId: '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81',
  destination: 'person.one@example.test',
  text: 'SENTINEL_BODY',
  channel: 'EMAIL',
  subject: 'SENTINEL_SUBJECT',
};

/** A stand-in for the client that answers a result and records what it was asked. */
function client(result: ResendSendResult): { sender: ResendSender; asked: ResendMessage[] } {
  const asked: ResendMessage[] = [];
  return {
    asked,
    sender: {
      send: (message) => {
        asked.push(message);
        return Promise.resolve(result);
      },
      status: () => Promise.resolve({ state: 'PENDING' }),
    },
  };
}

describe('what the Resend adapter hands the client', () => {
  // Break caught: the message's identity not being the idempotency key (a retry would be a second e-mail), or a member lost on the way.
  it('hands over the address, the subject, the text and the identity, and nothing else', async () => {
    const { sender, asked } = client({ kind: 'ACCEPTED', messageId: 'MSG-1' });

    await new ResendTextMessageSender(sender).send(EMAIL);

    expect(asked).toStrictEqual([
      {
        destination: EMAIL.destination,
        subject: 'SENTINEL_SUBJECT',
        text: 'SENTINEL_BODY',
        idempotencyKey: EMAIL.dedupeId,
      },
    ]);
  });

  // Break caught: a text message sent through an e-mail provider, or an e-mail with no subject, which no provider takes.
  it.each([
    ['a text message', { ...EMAIL, channel: 'SMS' as const }],
    ['a message with no channel (a text, by default)', { ...EMAIL, channel: undefined }],
    ['an e-mail with no subject', { ...EMAIL, subject: undefined }],
  ])('refuses %s before anything is asked of the provider', async (_label, message) => {
    const { sender, asked } = client({ kind: 'ACCEPTED', messageId: 'MSG-1' });

    const outcome = await new ResendTextMessageSender(sender).send(message);

    expect(outcome).toStrictEqual({ outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' });
    expect(asked).toHaveLength(0);
  });
});

describe('what the Resend adapter makes of a result', () => {
  const cases: readonly (readonly [string, ResendSendResult, unknown])[] = [
    [
      'an acceptance',
      { kind: 'ACCEPTED', messageId: 'MSG-1' },
      { outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' },
    ],
    [
      'a message the client would not send',
      { kind: 'INVALID_REQUEST' },
      { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' },
    ],
    ['an answer that is not an acceptance', { kind: 'UNUSABLE_ANSWER' }, { outcome: 'UNKNOWN' }],
    ['no answer (a time-out)', { kind: 'NO_ANSWER', cause: 'TIMEOUT' }, { outcome: 'UNKNOWN' }],
    [
      'no answer (a transport fault)',
      { kind: 'NO_ANSWER', cause: 'NETWORK' },
      { outcome: 'UNKNOWN' },
    ],
    ...([400, 404, 405, 422] as const).map(
      (status) =>
        [
          `a ${String(status)}`,
          { kind: 'HTTP_REFUSED', status },
          { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' },
        ] as const,
    ),
    [
      'a 401 (a key Resend does not know)',
      { kind: 'HTTP_REFUSED', status: 401 },
      { outcome: 'REJECTED', outcomeClass: 'PROVIDER_AUTHENTICATION' },
    ],
    [
      'a 403 (a permission, a domain not verified, a recipient not yet allowed)',
      { kind: 'HTTP_REFUSED', status: 403 },
      { outcome: 'REJECTED', outcomeClass: 'PROVIDER_REFUSED' },
    ],
    [
      'a 418 (any other refusal)',
      { kind: 'HTTP_REFUSED', status: 418 },
      { outcome: 'REJECTED', outcomeClass: 'PROVIDER_REFUSED' },
    ],
    [
      'a 409 (the same key still being handled)',
      { kind: 'HTTP_REFUSED', status: 409 },
      { outcome: 'UNKNOWN' },
    ],
    ...([500, 502, 503] as const).map(
      (status) =>
        [`a ${String(status)}`, { kind: 'HTTP_REFUSED', status }, { outcome: 'UNKNOWN' }] as const,
    ),
    [
      'a 429 with a wait',
      { kind: 'HTTP_REFUSED', status: 429, retryAfterMs: 7_000 },
      { outcome: 'UNKNOWN', retryAfterMs: 7_000 },
    ],
    [
      'a 429 asking for more than ten minutes',
      { kind: 'HTTP_REFUSED', status: 429, retryAfterMs: 3_600_000 },
      { outcome: 'UNKNOWN', retryAfterMs: 600_000 },
    ],
    ['a 429 with no wait', { kind: 'HTTP_REFUSED', status: 429 }, { outcome: 'UNKNOWN' }],
  ];

  // Break caught: a refusal the provider will always give being retried, or a fault that waiting would cure being given up on.
  it.each(cases)('maps %s', async (_label, result, expected) => {
    const { sender } = client(result);

    expect(await new ResendTextMessageSender(sender).send(EMAIL)).toStrictEqual(expected);
  });

  // Break caught: the subject, the address or the words of the message coming out of an outcome.
  it('lets nothing of the message out in an outcome', async () => {
    for (const [, result] of cases) {
      const { sender } = client(result);
      const outcome = await new ResendTextMessageSender(sender).send(EMAIL);
      const shown = inspect(outcome);
      for (const secret of [
        EMAIL.destination,
        'SENTINEL_SUBJECT',
        'SENTINEL_BODY',
        EMAIL.dedupeId,
      ]) {
        expect(shown).not.toContain(secret);
      }
    }
  });

  it('asks the client for the status of a message by its reference', async () => {
    const asked: string[] = [];
    const sender = new ResendTextMessageSender({
      send: () => Promise.resolve({ kind: 'INVALID_REQUEST' }),
      status: (reference) => {
        asked.push(reference);
        return Promise.resolve({ state: 'DELIVERED' });
      },
    });

    expect(await sender.status('MSG-1')).toStrictEqual({ state: 'DELIVERED' });
    expect(asked).toEqual(['MSG-1']);
  });
});
