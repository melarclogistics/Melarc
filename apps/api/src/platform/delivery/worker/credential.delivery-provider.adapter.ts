import type { DeliveryChannel, DeliveryOutcome } from '../../auth/ports/delivery-queue.port.js';
import type { DeliveryProvider, ProviderMessage } from '../../auth/ports/delivery-provider.port.js';
import type { TextMessageSender } from '../../auth/ports/text-message-sender.port.js';
import {
  CREDENTIAL_WORDINGS,
  credentialWordingOf,
  isCredentialWordingApproved,
  renderCredentialMessage,
  type CredentialWording,
} from '../credential-message-words.js';

export interface CredentialDeliveryProviderOptions {
  /** The channel this provider serves: a message of the other channel is refused. */
  readonly channel: DeliveryChannel;
  /** The real sender of that channel, already behind the guards of its window where it has one (`notification-sender.ts`). */
  readonly sender: TextMessageSender;
  /** The wordings it may use: the platform's own by default. A test gives its own, to see what a draft and an approval do. */
  readonly wordings?: readonly CredentialWording[];
}

/**
 * The credential channels' real provider (the Product Owner's order of 5 December 2026): a `DeliveryProvider` that makes the message of a setup
 * link, a recovery link or a new set-up of the sign-in code, from the words the owner approved (`credential-message-words.ts`) and the link the job
 * holds, and hands it to the sender of its channel: Hubtel for a text, Resend for an e-mail. It is the one place a credential message becomes a
 * text or an e-mail; the providers know nothing of credentials and the worker knows nothing of words.
 *
 * It **refuses before anything is asked of a provider** a message of the other channel, a kind that has no words on this channel, a link or an
 * account identifier that is not what it is said to be, and **words the owner has not approved** (`WORDING_NOT_APPROVED`): each is a deterministic
 * `REJECTED`, never retried. A refusal never carries the link, the destination or a word of the message. The status of an earlier send is not asked:
 * neither provider answers by the deduplication identity of the message (Resend takes it as an idempotency key and answers the retry as the first;
 * Hubtel has no place for it), so `status` says it does not know, and the worker sends again, as the schedule says.
 *
 * It is an adapter, imported only by the composition root.
 */
export class CredentialDeliveryProvider implements DeliveryProvider {
  readonly #channel: DeliveryChannel;
  readonly #sender: TextMessageSender;
  readonly #wordings: readonly CredentialWording[];

  constructor(options: CredentialDeliveryProviderOptions) {
    this.#channel = options.channel;
    this.#sender = options.sender;
    this.#wordings = options.wordings ?? CREDENTIAL_WORDINGS;
  }

  async send(message: ProviderMessage): Promise<DeliveryOutcome> {
    if (message.channel !== this.#channel) {
      return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    }
    const wording = credentialWordingOf(message.kind, this.#channel, this.#wordings);
    if (wording === undefined) return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    if (!isCredentialWordingApproved(wording)) {
      return { outcome: 'REJECTED', outcomeClass: 'WORDING_NOT_APPROVED' };
    }
    const rendered = renderCredentialMessage(wording, {
      link: message.link,
      accountIdentifier: message.accountIdentifier,
    });
    if (rendered === undefined) return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    return this.#sender.send({
      dedupeId: message.dedupeId,
      destination: message.destination,
      text: rendered.text,
      ...(this.#channel === 'EMAIL' && rendered.subject !== null
        ? { channel: 'EMAIL' as const, subject: rendered.subject }
        : {}),
    });
  }

  status(): Promise<null> {
    return Promise.resolve(null);
  }
}
