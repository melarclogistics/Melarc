import { describe, expect, it } from 'vitest';

import type { DeliveryProvider, ProviderMessage } from '../../auth/ports/delivery-provider.port.js';
import type { DeliveryOutcome } from '../../auth/ports/delivery-queue.port.js';
import type { PrincipalRef } from '../../auth/ports/identity-directory.port.js';
import type { AcceptedToday, CeilingReached } from '../delivery-ceiling.js';
import { CeilingDeliveryProvider } from './ceiling.delivery-provider.adapter.js';

const PERSON: PrincipalRef = { type: 'STAFF', id: '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81' };
const LIMITS = { perPersonPerDay: 10, perDay: 500 };

const message = (over: Partial<ProviderMessage> = {}): ProviderMessage => ({
  dedupeId: 'id-1',
  kind: 'SETUP_GRANT',
  channel: 'EMAIL',
  destination: 'a@example.test',
  link: 'https://ops.example.test/x#token=SENTINEL',
  principal: PERSON,
  ...over,
});

function setup(
  counts: AcceptedToday | Error,
  inner: DeliveryOutcome = { outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' },
) {
  const sent: ProviderMessage[] = [];
  const asked: PrincipalRef[] = [];
  const reached: CeilingReached[] = [];
  const provider = new CeilingDeliveryProvider({
    inner: {
      send: (m) => {
        sent.push(m);
        return Promise.resolve(inner);
      },
      status: () => Promise.resolve({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-0' }),
    } satisfies DeliveryProvider,
    counts: {
      acceptedToday: (principal) => {
        asked.push(principal);
        return counts instanceof Error ? Promise.reject(counts) : Promise.resolve(counts);
      },
    },
    limits: LIMITS,
    onReached: (which) => reached.push(which),
  });
  return { provider, sent, asked, reached };
}

describe('the ceiling on the credential messages', () => {
  // Break caught: a ceiling that stops nothing, or one that stops a message that is within it.
  it('sends a message when the person and the day are both below their limits, and says what the provider said', async () => {
    const { provider, sent, asked, reached } = setup({ person: 9, overall: 499 });

    expect(await provider.send(message())).toStrictEqual({
      outcome: 'ACCEPTED',
      providerMessageRef: 'MSG-1',
    });
    expect(sent).toHaveLength(1);
    expect(asked).toStrictEqual([PERSON]);
    expect(reached).toEqual([]);
  });

  // Break caught: a ceiling counted as "more than" where it is "as many as": the eleventh message of a day to one person going out.
  it.each([
    ['the person has had as many as the limit', { person: 10, overall: 10 }, 'PERSON'],
    ['the person has had more than the limit', { person: 11, overall: 11 }, 'PERSON'],
    ['the day has sent as many as the limit', { person: 0, overall: 500 }, 'DAY'],
    ['the day has sent more than the limit', { person: 0, overall: 501 }, 'DAY'],
    ['both are spent (the person’s is said first)', { person: 10, overall: 500 }, 'PERSON'],
  ] as const)('refuses a message when %s', async (_label, counts, which) => {
    const { provider, sent, reached } = setup(counts);

    expect(await provider.send(message())).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'CEILING_REACHED',
    });
    expect(sent).toHaveLength(0);
    expect(reached).toEqual([which]);
  });

  // Break caught: the count read for the wrong person, which would let one person’s day be spent by another’s.
  it('counts for the person the message is for', async () => {
    const other: PrincipalRef = { type: 'VENDOR', id: '0194f7c2-7b1d-7c43-9a52-000000000002' };
    const { provider, asked } = setup({ person: 0, overall: 0 });

    await provider.send(message({ principal: other }));

    expect(asked).toStrictEqual([other]);
  });

  // Break caught: a count that cannot be read letting the message through: the one failure in which the ceiling must hold.
  it('sends nothing when the count cannot be read, and tries again in a minute', async () => {
    const { provider, sent, reached } = setup(new Error('database down'));

    expect(await provider.send(message())).toStrictEqual({
      outcome: 'UNKNOWN',
      retryAfterMs: 60_000,
    });
    expect(sent).toHaveLength(0);
    expect(reached).toEqual([]);
  });

  // Break caught: a message that does not say whom it is for being sent, which no per-person count could then bound.
  it('refuses a message that does not say whom it is for, and counts nothing', async () => {
    const { provider, sent, asked } = setup({ person: 0, overall: 0 });

    expect(await provider.send(message({ principal: undefined }))).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'REQUEST_INVALID',
    });
    expect(sent).toHaveLength(0);
    expect(asked).toHaveLength(0);
  });

  // Break caught: a callback that throws changing whether the message is sent.
  it('refuses all the same when the callback that is told throws', async () => {
    const provider = new CeilingDeliveryProvider({
      inner: {
        send: () => Promise.reject(new Error('never')),
        status: () => Promise.resolve(null),
      },
      counts: { acceptedToday: () => Promise.resolve({ person: 10, overall: 10 }) },
      limits: LIMITS,
      onReached: () => {
        throw new Error('callback');
      },
    });

    expect(await provider.send(message())).toStrictEqual({
      outcome: 'REJECTED',
      outcomeClass: 'CEILING_REACHED',
    });
  });

  it('asks the provider for the status of an earlier send as it is', async () => {
    const { provider } = setup({ person: 10, overall: 10 });

    expect(await provider.status('id-1')).toStrictEqual({
      outcome: 'ACCEPTED',
      providerMessageRef: 'MSG-0',
    });
  });
});
