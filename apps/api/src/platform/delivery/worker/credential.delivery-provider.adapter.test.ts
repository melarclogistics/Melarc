import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import type { DeliveryOutcome } from '../../auth/ports/delivery-queue.port.js';
import type { ProviderMessage } from '../../auth/ports/delivery-provider.port.js';
import type { TextMessage, TextMessageSender } from '../../auth/ports/text-message-sender.port.js';
import {
  CREDENTIAL_WORDINGS,
  credentialWordingDigest,
  type CredentialWording,
} from '../credential-message-words.js';
import { CredentialDeliveryProvider } from './credential.delivery-provider.adapter.js';

const LINK = 'https://ops.example.test/setup/credential#token=SENTINEL_TOKEN_91c4';
const ADDRESS = 'person.one@example.test';
const NUMBER = '+233244000111';

/** Every wording as the owner might have approved it, so that the sender is reached and the mapping is what is looked at. */
const APPROVED: readonly CredentialWording[] = CREDENTIAL_WORDINGS.map((wording) => ({
  ...wording,
  approvedBy: 'Test Owner, Product Owner',
  approvedOn: '2026-12-05',
  approvedDigest: credentialWordingDigest(wording),
}));

function sender(outcome: DeliveryOutcome): { sender: TextMessageSender; sent: TextMessage[] } {
  const sent: TextMessage[] = [];
  return {
    sent,
    sender: {
      send: (message) => {
        sent.push(message);
        return Promise.resolve(outcome);
      },
      status: () => Promise.resolve({ state: 'UNKNOWN' }),
    },
  };
}

const message = (over: Partial<ProviderMessage> = {}): ProviderMessage => ({
  dedupeId: '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81',
  kind: 'SETUP_GRANT',
  channel: 'EMAIL',
  destination: ADDRESS,
  link: LINK,
  ...over,
});

describe('what the credential provider hands the sender', () => {
  // Break caught: an e-mail sent without its subject, with the wrong channel, or a text sent as an e-mail.
  it('hands an e-mail its subject, its words with the link, and its identity', async () => {
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' });
    const provider = new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: APPROVED,
    });

    const outcome = await provider.send(message());

    expect(outcome).toStrictEqual({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      dedupeId: '0194f7c2-7b1d-7c43-9a52-3f0e5d6a7b81',
      destination: ADDRESS,
      channel: 'EMAIL',
      subject: 'Set up your Melarc account',
    });
    expect(sent[0]?.text).toContain(`\n${LINK}\n`);
  });

  it('hands a text its words with the link, and no subject and no channel', async () => {
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-2' });
    const provider = new CredentialDeliveryProvider({
      channel: 'SMS',
      sender: stand,
      wordings: APPROVED,
    });

    await provider.send(message({ channel: 'SMS', destination: NUMBER, kind: 'RECOVERY_LINK' }));

    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0] ?? {}).toSorted()).toEqual(['dedupeId', 'destination', 'text']);
    expect(sent[0]?.text).toContain(LINK);
    expect(sent[0]?.destination).toBe(NUMBER);
  });

  // Break caught: a vendor's message sent with the words of a staff member's (no identifier beside the link), or the identifier lost.
  it('shows a vendor’s account identifier beside the link', async () => {
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: null });
    const provider = new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: APPROVED,
    });

    await provider.send(message({ accountIdentifier: 'AB234567', kind: 'RECOVERY_LINK' }));

    expect(sent[0]?.text).toContain('AB234567');
    expect(sent[0]?.text).toContain(LINK);
  });

  // Break caught: an outcome of the sender changed on its way back, which would turn a fault that waiting cures into a failure or the other way.
  it.each<DeliveryOutcome>([
    { outcome: 'ACCEPTED', providerMessageRef: 'email:MSG-3' },
    { outcome: 'REJECTED', outcomeClass: 'PROVIDER_AUTHENTICATION' },
    { outcome: 'REJECTED', outcomeClass: 'DESTINATION_NOT_ALLOWED' },
    { outcome: 'UNKNOWN', retryAfterMs: 7_000 },
    { outcome: 'UNKNOWN' },
  ])('answers what the sender answered: %j', async (outcome) => {
    const provider = new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: sender(outcome).sender,
      wordings: APPROVED,
    });

    expect(await provider.send(message())).toStrictEqual(outcome);
  });

  // Break caught: the status of a send asked of a provider that cannot answer by our identity, which would end a retry as a failure.
  it('says it does not know the status of an earlier send, so that the worker sends again', async () => {
    const provider = new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: sender({ outcome: 'UNKNOWN' }).sender,
    });

    expect(await provider.status()).toBeNull();
  });
});

describe('what the credential provider refuses before anything is asked of a provider', () => {
  const refusals: readonly (readonly [string, Partial<ProviderMessage>, string])[] = [
    ['a message of the other channel', { channel: 'SMS', destination: NUMBER }, 'REQUEST_INVALID'],
    ['a kind with no words (a rider’s device grant)', { kind: 'DEVICE_GRANT' }, 'REQUEST_INVALID'],
    ['a kind that does not exist', { kind: 'SOMETHING_ELSE' }, 'REQUEST_INVALID'],
    ['a link that is not a link', { link: 'not a link' }, 'REQUEST_INVALID'],
    ['a script as the link', { link: 'javascript:alert(1)' }, 'REQUEST_INVALID'],
    [
      'a vendor’s identifier on words that have no place for one',
      { kind: 'MFA_REENROLMENT', accountIdentifier: 'AB234567' },
      'REQUEST_INVALID',
    ],
    ['an identifier that is not one', { accountIdentifier: 'nope' }, 'REQUEST_INVALID'],
  ];

  // Break caught: a message that cannot be made properly being sent anyway, to a real person, with whatever the job held.
  it.each(refusals)('refuses %s', async (_label, change, outcomeClass) => {
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' });
    const provider = new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: APPROVED,
    });

    const outcome = await provider.send(message(change));

    expect(outcome).toStrictEqual({ outcome: 'REJECTED', outcomeClass });
    expect(sent).toHaveLength(0);
    expect(inspect(outcome)).not.toContain('SENTINEL_TOKEN');
  });

  // Break caught: words the owner has not approved being sent for real: the gate of every wording of the platform.
  it('refuses words the owner has not approved, and sends them once they are', async () => {
    const drafts = CREDENTIAL_WORDINGS.map((wording) => ({
      ...wording,
      approvedBy: null,
      approvedOn: null,
      approvedDigest: null,
    }));
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' });

    const refused = await new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: drafts,
    }).send(message());
    expect(refused).toStrictEqual({ outcome: 'REJECTED', outcomeClass: 'WORDING_NOT_APPROVED' });
    expect(sent).toHaveLength(0);

    // A word edited after the approval is a draft again.
    const edited = APPROVED.map((wording) => ({
      ...wording,
      wording: `${wording.wording} Edited.`,
    }));
    const stale = await new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: edited,
    }).send(message());
    expect(stale).toStrictEqual({ outcome: 'REJECTED', outcomeClass: 'WORDING_NOT_APPROVED' });
    expect(sent).toHaveLength(0);

    const accepted = await new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: APPROVED,
    }).send(message());
    expect(accepted.outcome).toBe('ACCEPTED');
    expect(sent).toHaveLength(1);
  });

  // Break caught: the platform's own words being refused after the owner approved them (5 December 2026), or sent if one is edited afterwards.
  it('sends the platform’s own approved wordings, and refuses one that was edited after the approval', async () => {
    const { sender: stand, sent } = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MSG-1' });
    const provider = new CredentialDeliveryProvider({ channel: 'EMAIL', sender: stand });

    expect((await provider.send(message())).outcome).toBe('ACCEPTED');
    expect(sent).toHaveLength(1);

    const edited = CREDENTIAL_WORDINGS.map((wording) => ({
      ...wording,
      wording: `${wording.wording} Edited.`,
    }));
    const refused = await new CredentialDeliveryProvider({
      channel: 'EMAIL',
      sender: stand,
      wordings: edited,
    }).send(message());
    expect(refused).toStrictEqual({ outcome: 'REJECTED', outcomeClass: 'WORDING_NOT_APPROVED' });
    expect(sent).toHaveLength(1);
  });
});
