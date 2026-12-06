import type { DeliveryProvider, ProviderMessage } from '../../auth/ports/delivery-provider.port.js';
import type { DeliveryOutcome } from '../../auth/ports/delivery-queue.port.js';
import type {
  AcceptedToday,
  CeilingReached,
  DeliveryCeilingCounts,
  DeliveryCeilingLimits,
} from '../delivery-ceiling.js';

export interface CeilingDeliveryProviderOptions {
  readonly inner: DeliveryProvider;
  readonly counts: DeliveryCeilingCounts;
  readonly limits: DeliveryCeilingLimits;
  /**
   * Told which ceiling a message met, by closed name, and nothing about the message. The composition gives the worker's log and counter: a
   * ceiling met is the signal that something is asking for more credential messages than the platform means to send.
   */
  readonly onReached?: (reached: CeilingReached) => void;
}

/** How long a message waits when the day's count could not be read: nothing was asked of the provider. */
const COUNT_RETRY_MS = 60_000;

/**
 * The ceiling on the credential messages (OB-S1-71; the Product Owner's order of 5 December 2026), in front of a real provider and behind the guards
 * of the controlled window. A credential message is sent by e-mail or text to a person on the strength of a request that anyone may make for a
 * known identifier (the recovery link) or that an administrator makes (the setup link): the producers are limited by their own buckets, and **this
 * is the one bound on what the providers are asked and paid for**, whatever the producers do.
 *
 * Before the provider is asked, the messages it took today are counted: if the person the message is for has had `perPersonPerDay` of them, or the
 * platform has sent `perDay` in all, nothing is sent and the job ends (`REJECTED`, a message that will not be sent however often it is tried: the
 * person asks again tomorrow). The day is the UTC day, as the business texts' is. **A count that cannot be read stops the sending**, as the window's
 * counter does (`UNKNOWN`: nothing was asked of the provider, and the message is tried again on its schedule), and a message that does not say whom
 * it is for is refused, because a ceiling that cannot count by person is not one.
 *
 * Two lanes of the worker may count together and both pass at the last place of the day: the ceiling is a bound on cost and on a flood, and may be
 * exceeded by at most the number of lanes less one, which is how the worker is configured to be at most 32.
 *
 * It is an adapter, imported only by the composition root.
 */
export class CeilingDeliveryProvider implements DeliveryProvider {
  readonly #inner: DeliveryProvider;
  readonly #counts: DeliveryCeilingCounts;
  readonly #limits: DeliveryCeilingLimits;
  readonly #onReached: ((reached: CeilingReached) => void) | undefined;

  constructor(options: CeilingDeliveryProviderOptions) {
    this.#inner = options.inner;
    this.#counts = options.counts;
    this.#limits = options.limits;
    this.#onReached = options.onReached;
  }

  async send(message: ProviderMessage): Promise<DeliveryOutcome> {
    const { principal } = message;
    if (principal === undefined) return { outcome: 'REJECTED', outcomeClass: 'REQUEST_INVALID' };
    let spent: AcceptedToday;
    try {
      spent = await this.#counts.acceptedToday(principal);
    } catch {
      // A count that cannot be read is the one failure in which the ceiling must hold: nothing is sent. What failed is the store's to log.
      return { outcome: 'UNKNOWN', retryAfterMs: COUNT_RETRY_MS };
    }
    const reached: CeilingReached | undefined =
      spent.person >= this.#limits.perPersonPerDay
        ? 'PERSON'
        : spent.overall >= this.#limits.perDay
          ? 'DAY'
          : undefined;
    if (reached !== undefined) {
      try {
        this.#onReached?.(reached);
      } catch {
        // A callback that fails must not change what is sent.
      }
      return { outcome: 'REJECTED', outcomeClass: 'CEILING_REACHED' };
    }
    return this.#inner.send(message);
  }

  status(dedupeId: string): Promise<DeliveryOutcome | null> {
    return this.#inner.status(dedupeId);
  }
}
