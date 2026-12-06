import { describe, expect, it } from 'vitest';

import type { DeliveryOutcome } from '../auth/ports/delivery-queue.port.js';
import type {
  TextMessage,
  TextMessageSender,
  TextStatus,
} from '../auth/ports/text-message-sender.port.js';
import {
  ChannelRoutingTextMessageSender,
  EMAIL_REFERENCE_PREFIX,
} from './channel-routing.text-message-sender.adapter.js';

/** A sender that answers what it is told, and records what it was asked. */
function sender(
  outcome: DeliveryOutcome,
  status: TextStatus = { state: 'PENDING' },
): { sender: TextMessageSender; sent: TextMessage[]; asked: string[] } {
  const sent: TextMessage[] = [];
  const asked: string[] = [];
  return {
    sent,
    asked,
    sender: {
      send: (message) => {
        sent.push(message);
        return Promise.resolve(outcome);
      },
      status: (reference) => {
        asked.push(reference);
        return Promise.resolve(status);
      },
    },
  };
}

const TEXT: TextMessage = { dedupeId: 'id-1', destination: '+233244000111', text: 'words' };
const EMAIL: TextMessage = {
  dedupeId: 'id-2',
  destination: 'a@example.test',
  text: 'words',
  channel: 'EMAIL',
  subject: 'subject',
};

describe('the channel a message goes to', () => {
  // Break caught: an e-mail handed to the text provider, or a text to the e-mail provider.
  it('sends a text to the text sender and an e-mail to the e-mail sender, and each only its own', async () => {
    const sms = sender({ outcome: 'ACCEPTED', providerMessageRef: 'SMS-1' });
    const email = sender({ outcome: 'ACCEPTED', providerMessageRef: 'MAIL-1' });
    const routing = new ChannelRoutingTextMessageSender({ sms: sms.sender, email: email.sender });

    await routing.send(TEXT);
    await routing.send(EMAIL);
    await routing.send({ ...TEXT, channel: 'SMS' });

    expect(sms.sent).toStrictEqual([TEXT, { ...TEXT, channel: 'SMS' }]);
    expect(email.sent).toStrictEqual([EMAIL]);
  });
});

describe('the reference of a message', () => {
  // Break caught: two providers' references looking alike and the status of one being asked of the other.
  it('puts email: before the reference of an e-mail, and leaves a text’s as it is', async () => {
    const routing = new ChannelRoutingTextMessageSender({
      sms: sender({ outcome: 'ACCEPTED', providerMessageRef: 'SMS-1' }).sender,
      email: sender({ outcome: 'ACCEPTED', providerMessageRef: 'MAIL-1' }).sender,
    });

    expect(await routing.send(TEXT)).toStrictEqual({
      outcome: 'ACCEPTED',
      providerMessageRef: 'SMS-1',
    });
    expect(await routing.send(EMAIL)).toStrictEqual({
      outcome: 'ACCEPTED',
      providerMessageRef: `${EMAIL_REFERENCE_PREFIX}MAIL-1`,
    });
  });

  // Break caught: an outcome that is not an acceptance being changed, or an acceptance that named nothing being given a name.
  it('changes nothing of an outcome that is not an acceptance that named a message', async () => {
    const outcomes: DeliveryOutcome[] = [
      { outcome: 'ACCEPTED', providerMessageRef: null },
      { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' },
      { outcome: 'UNKNOWN', retryAfterMs: 5_000 },
      { outcome: 'UNKNOWN' },
    ];
    for (const outcome of outcomes) {
      const routing = new ChannelRoutingTextMessageSender({
        sms: sender(outcome).sender,
        email: sender(outcome).sender,
      });
      expect(await routing.send(EMAIL)).toStrictEqual(outcome);
    }
  });

  // Break caught: the status of an e-mail asked of the text provider (it would say unknown for ever), or of a text asked of the e-mail provider.
  it('asks the status of an e-mail of the e-mail sender without the prefix, and of anything else of the text sender', async () => {
    const sms = sender({ outcome: 'UNKNOWN' }, { state: 'DELIVERED' });
    const email = sender({ outcome: 'UNKNOWN' }, { state: 'FAILED', outcomeClass: 'BOUNCED' });
    const routing = new ChannelRoutingTextMessageSender({ sms: sms.sender, email: email.sender });

    expect(await routing.status(`${EMAIL_REFERENCE_PREFIX}MAIL-1`)).toStrictEqual({
      state: 'FAILED',
      outcomeClass: 'BOUNCED',
    });
    expect(await routing.status('SMS-1')).toStrictEqual({ state: 'DELIVERED' });
    expect(email.asked).toEqual(['MAIL-1']);
    expect(sms.asked).toEqual(['SMS-1']);
  });
});
