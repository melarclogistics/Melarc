import type { DeliveryOutcome } from '../auth/ports/delivery-queue.port.js';
import type {
  TextMessage,
  TextMessageSender,
  TextStatus,
} from '../auth/ports/text-message-sender.port.js';
import type { ResendEmailClient, ResendSendResult } from './resend-email-client.js';

/** The most of a wait the provider asks for that is heeded: a provider cannot hold a message for longer than ten minutes by asking. */
const LONGEST_PROVIDER_WAIT_MS = 600_000;

/** What the adapter needs of the client: the two calls. A test gives it a stand-in for the client when the mapping alone is in question. */
export type ResendSender = Pick<ResendEmailClient, 'send' | 'status'>;

/**
 * The `TextMessageSender` over Resend (`resend-email-client.ts`, whose header writes down the contract this is built on). It carries **e-mail
 * and nothing else**: a text message is refused before anything is asked of the provider, as Hubtel's adapter refuses an e-mail. It decides
 * what a result of the exchange means to the platform; the exchange itself is the client's.
 *
 * A send that was wrong, or that Resend refuses for what the message is, is `REJECTED` with a closed class and is not retried: an address, a
 * subject or a text Resend cannot take (`REQUEST_INVALID`, also the answer to a message that is checked before anything is sent), a key it does
 * not know (`PROVIDER_AUTHENTICATION`), any other refusal (`PROVIDER_REFUSED`: a key without permission, a domain that is not verified, a
 * recipient the account may not write to yet). Everything that may be put right by waiting, or that says nothing certain about whether the
 * message was taken, is `UNKNOWN`: a request still being handled under the same key (409), a provider that is busy or at fault (429, with its
 * own wait where it gave one, never more than ten minutes; any 5xx), no answer at all, and an answer that is not an acceptance though its status
 * is a success.
 *
 * The message's identity is its `Idempotency-Key`, so a retry of the same message is the same message to Resend for a day. No outcome, error or
 * log line holds an address, a subject, a text, a key, a header or a word of the provider: the only thing of the provider's that comes out is the
 * reference of a message it accepted. It is an adapter, imported only by the composition root.
 */
export class ResendTextMessageSender implements TextMessageSender {
  readonly #client: ResendSender;

  constructor(client: ResendSender) {
    this.#client = client;
  }

  async send(message: TextMessage): Promise<DeliveryOutcome> {
    // Resend carries e-mail. A text is not a message it can take: the lane routes a text elsewhere, and this is the second line.
    if (message.channel !== 'EMAIL' || message.subject === undefined) {
      return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    }
    return outcomeOf(
      await this.#client.send({
        destination: message.destination,
        subject: message.subject,
        text: message.text,
        idempotencyKey: message.dedupeId,
      }),
    );
  }

  status(providerMessageRef: string): Promise<TextStatus> {
    return this.#client.status(providerMessageRef);
  }
}

function outcomeOf(result: ResendSendResult): DeliveryOutcome {
  switch (result.kind) {
    case 'ACCEPTED':
      return { outcome: 'ACCEPTED', providerMessageRef: result.messageId };
    case 'INVALID_REQUEST':
      return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    case 'UNUSABLE_ANSWER':
    case 'NO_ANSWER':
      return { outcome: 'UNKNOWN' };
    case 'HTTP_REFUSED':
      return refusalOutcome(result.status, result.retryAfterMs);
  }
}

/** The outcome of an answer whose HTTP status is not a success. */
function refusalOutcome(status: number, retryAfterMs: number | undefined): DeliveryOutcome {
  switch (status) {
    case 400:
    case 404:
    case 405:
    case 422:
      return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    case 401:
      return { outcome: 'REJECTED', outcomeClass: 'PROVIDER_AUTHENTICATION' };
    case 403:
      return { outcome: 'REJECTED', outcomeClass: 'PROVIDER_REFUSED' };
    case 409:
      return { outcome: 'UNKNOWN' };
    case 429:
      return retryAfterMs !== undefined && retryAfterMs > 0
        ? { outcome: 'UNKNOWN', retryAfterMs: Math.min(retryAfterMs, LONGEST_PROVIDER_WAIT_MS) }
        : { outcome: 'UNKNOWN' };
    default:
      return status >= 500
        ? { outcome: 'UNKNOWN' }
        : { outcome: 'REJECTED', outcomeClass: 'PROVIDER_REFUSED' };
  }
}
