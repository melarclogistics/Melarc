import type { DeliveryOutcome } from '../auth/ports/delivery-queue.port.js';
import type {
  TextMessage,
  TextMessageSender,
  TextStatus,
} from '../auth/ports/text-message-sender.port.js';

/** What the reference of an e-mail starts with, so that the status of a message is asked of the sender that took it. */
export const EMAIL_REFERENCE_PREFIX = 'email:';

export interface ChannelRoutingTextMessageSenderOptions {
  /** Takes a text (the default channel of a message). */
  readonly sms: TextMessageSender;
  /** Takes an e-mail. */
  readonly email: TextMessageSender;
}

/**
 * One `TextMessageSender` over the two senders of the two channels (S8.23 gave the port its e-mail; this is where an e-mail meets the sender that
 * carries it): a text goes to the text sender, an e-mail to the e-mail sender, and nothing else is decided here. **The reference of an e-mail a
 * sender took is returned with `email:` in front of it**, and `status` asks the sender the reference belongs to: a provider's references are its
 * own, and two providers' may look alike. A reference without the prefix is a text's, as every reference was before there was an e-mail sender.
 *
 * Composed only when a real sender stands on at least one channel; where both are the capture adapter the capture sender alone is the sender, as it
 * always was. It is an adapter, imported only by the composition root.
 */
export class ChannelRoutingTextMessageSender implements TextMessageSender {
  readonly #sms: TextMessageSender;
  readonly #email: TextMessageSender;

  constructor(options: ChannelRoutingTextMessageSenderOptions) {
    this.#sms = options.sms;
    this.#email = options.email;
  }

  async send(message: TextMessage): Promise<DeliveryOutcome> {
    if (message.channel !== 'EMAIL') return this.#sms.send(message);
    const outcome = await this.#email.send(message);
    if (outcome.outcome !== 'ACCEPTED' || outcome.providerMessageRef === null) return outcome;
    return {
      outcome: 'ACCEPTED',
      providerMessageRef: `${EMAIL_REFERENCE_PREFIX}${outcome.providerMessageRef}`,
    };
  }

  status(providerMessageRef: string): Promise<TextStatus> {
    return providerMessageRef.startsWith(EMAIL_REFERENCE_PREFIX)
      ? this.#email.status(providerMessageRef.slice(EMAIL_REFERENCE_PREFIX.length))
      : this.#sms.status(providerMessageRef);
  }
}
