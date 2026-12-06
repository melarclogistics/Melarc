import type { Clock } from './platform/auth/ports/clock.port.js';
import type { DeliveryChannel } from './platform/auth/ports/delivery-queue.port.js';
import type { TextMessageSender } from './platform/auth/ports/text-message-sender.port.js';
import type { WorkerConfig } from './platform/delivery/worker/worker-config.js';
import type { PrivacyProbe } from './platform/delivery/worker/outside-checkout.js';
import { ChannelRoutingTextMessageSender } from './platform/notifications/channel-routing.text-message-sender.adapter.js';
import {
  CaptureTextMessageSender,
  FileTextCaptureSink,
} from './platform/notifications/capture.text-message-sender.adapter.js';
import { GuardedTextMessageSender } from './platform/notifications/guarded.text-message-sender.adapter.js';
import { HubtelSmsClient } from './platform/notifications/hubtel-sms-client.js';
import { HubtelTextMessageSender } from './platform/notifications/hubtel.text-message-sender.adapter.js';
import { ResendEmailClient } from './platform/notifications/resend-email-client.js';
import { ResendTextMessageSender } from './platform/notifications/resend.text-message-sender.adapter.js';
import { FileWindowCounter } from './platform/notifications/window-counter.js';

/**
 * The composition of the text-message and e-mail senders (S1.12; the Product Owner's order of 5 December 2026): the one file that binds the capture
 * adapter, Hubtel, Resend and the guards of the controlled window to the port, for the processes that send (the delivery worker and the smoke
 * commands `sms:smoke`, `email:smoke` and `credential:smoke`), so that a command the owner runs by hand is composed exactly as the worker is. It
 * is on the architecture test's list of composition-root files.
 *
 * Two kinds of sender are composed here. **The notification lane's** carries the business texts and the lane's e-mails (`composeNotificationSender`).
 * **A credential channel's** carries a setup link, a recovery link or a new set-up of the sign-in code, behind the words the owner approved
 * (`composeCredentialSender`, handed to `CredentialDeliveryProvider`). They share Hubtel's credentials and Resend's key, and **the window**: every
 * real sender outside production stands behind the guards of §4.1 of DEPLOYMENT_AND_ENVIRONMENTS.md, and all of them take their slots from one count,
 * so that the cap is the most the window sends in total.
 */

/** A sender cannot be built from this configuration. The message names the setting and never a value. */
export class NotificationSenderConfigurationError extends Error {
  constructor(readonly key: string) {
    super(
      `${key} is required to build the sender of the notification lane or of a credential channel.`,
    );
    this.name = 'NotificationSenderConfigurationError';
  }
}

export interface NotificationSenderOptions {
  /** Where to look for the checkout the capture folder must stay out of: the working directory and the application's folder by default. */
  readonly startingPoints?: readonly string[];
  /** What the check that the capture folder is private reads of the file system: the real one by default. A test gives its own. */
  readonly privacyProbe?: PrivacyProbe;
  /** The transport of the providers' clients; the platform's `fetch` by default. A test points it at the stand-in. */
  readonly fetch?: typeof fetch;
}

const withFetch = (options: NotificationSenderOptions): { fetch?: typeof fetch } =>
  options.fetch === undefined ? {} : { fetch: options.fetch };

/**
 * A real sender behind the guards of the controlled window: the end, the allow-list and the cap, enforced before any provider call
 * (DEPLOYMENT_AND_ENVIRONMENTS.md §4.1). In production there is no window and no guard to stand behind: the configuration refuses one
 * (`refusals` of the worker configuration), and the sender is the provider itself.
 */
function behindTheWindow(
  config: WorkerConfig,
  clock: Clock,
  inner: TextMessageSender,
): TextMessageSender {
  const window = config.delivery.providerWindow;
  if (window === undefined) return inner;
  if (window.endsAt === undefined)
    throw new NotificationSenderConfigurationError('DELIVERY_PROVIDER_WINDOW_ENDS_AT');
  if (window.messageCap === undefined)
    throw new NotificationSenderConfigurationError('DELIVERY_PROVIDER_MESSAGE_CAP');
  const directory = config.delivery.captureDirectory;
  if (directory === undefined)
    throw new NotificationSenderConfigurationError('DELIVERY_CAPTURE_DIRECTORY');
  return new GuardedTextMessageSender({
    inner,
    clock,
    // An address is compared without regard to case, a number exactly: the guard lower-cases the address of an e-mail before it looks.
    allowList: new Set(
      window.allowList.map((entry) => (entry.includes('@') ? entry.toLowerCase() : entry)),
    ),
    endsAt: window.endsAt,
    counter: new FileWindowCounter({
      directory,
      approvalRef: window.approvalRef,
      cap: window.messageCap,
    }),
  });
}

/** The capture sender over the configured folder, which writes each message to it and reaches nobody. */
function captureSender(config: WorkerConfig, clock: Clock, options: NotificationSenderOptions) {
  const directory = config.delivery.captureDirectory;
  if (directory === undefined)
    throw new NotificationSenderConfigurationError('DELIVERY_CAPTURE_DIRECTORY');
  return new CaptureTextMessageSender({
    sink: new FileTextCaptureSink(directory, {
      ...(options.startingPoints === undefined ? {} : { startingPoints: options.startingPoints }),
      ...(options.privacyProbe === undefined ? {} : { privacyProbe: options.privacyProbe }),
    }),
    clock,
  });
}

/** Resend, behind the window outside production, over the e-mail channel's endpoint and time-out and Resend's key and sender. */
function resendSender(
  config: WorkerConfig,
  clock: Clock,
  options: NotificationSenderOptions,
): TextMessageSender {
  const adapter = config.delivery.email;
  const resend = config.delivery.resend;
  if (adapter.kind !== 'provider')
    throw new NotificationSenderConfigurationError('DELIVERY_EMAIL_ADAPTER');
  if (resend === undefined) throw new NotificationSenderConfigurationError('RESEND_API_KEY');
  return behindTheWindow(
    config,
    clock,
    new ResendTextMessageSender(
      new ResendEmailClient({
        endpoint: adapter.endpoint,
        apiKey: resend.apiKey,
        from: resend.from,
        timeoutMs: adapter.timeoutMs,
        ...withFetch(options),
      }),
    ),
  );
}

/**
 * The text-message sender of the notification lane (S1.12), and with it the lane's e-mails. A text goes into the capture folder, or through
 * Hubtel (`NOTIFICATION_SMS_ADAPTER`), and an e-mail through Resend (`DELIVERY_EMAIL_ADAPTER=provider`); every real sender **outside production
 * stands behind the guards of the controlled window**. Where the e-mail channel is on capture the sender is the one sender of the lane's texts, as it
 * always was (an e-mail is then captured with them, or held back by the lane while the texts are real); where it is real, a text and an e-mail go to
 * the sender of their own channel (`ChannelRoutingTextMessageSender`).
 */
export function composeNotificationSender(
  config: WorkerConfig,
  clock: Clock,
  options: NotificationSenderOptions = {},
): TextMessageSender {
  const sms = config.delivery.notificationSms;
  const texts =
    sms.kind === 'capture'
      ? captureSender(config, clock, options)
      : behindTheWindow(
          config,
          clock,
          new HubtelTextMessageSender(
            new HubtelSmsClient({
              endpoint: sms.endpoint,
              clientId: sms.hubtel.clientId,
              clientSecret: sms.hubtel.clientSecret,
              senderId: sms.hubtel.senderId,
              timeoutMs: sms.timeoutMs,
              ...withFetch(options),
            }),
          ),
        );
  if (config.delivery.email.kind === 'capture') return texts;
  return new ChannelRoutingTextMessageSender({
    sms: texts,
    email: resendSender(config, clock, options),
  });
}

/**
 * The sender of a credential channel when it is real (the Product Owner's order of 5 December 2026): Hubtel over the credential channel's own
 * endpoint and time-out for a text, Resend for an e-mail, each behind the guards of the controlled window outside production. It is handed to
 * `CredentialDeliveryProvider`, which makes the message from the words the owner approved; it holds no words of its own.
 */
export function composeCredentialSender(
  config: WorkerConfig,
  clock: Clock,
  channel: DeliveryChannel,
  options: NotificationSenderOptions = {},
): TextMessageSender {
  if (channel === 'EMAIL') return resendSender(config, clock, options);
  const adapter = config.delivery.sms;
  const hubtel = config.delivery.hubtel;
  if (adapter.kind !== 'provider')
    throw new NotificationSenderConfigurationError('DELIVERY_SMS_ADAPTER');
  if (hubtel === undefined) throw new NotificationSenderConfigurationError('HUBTEL_SMS_CLIENT_ID');
  return behindTheWindow(
    config,
    clock,
    new HubtelTextMessageSender(
      new HubtelSmsClient({
        endpoint: adapter.endpoint,
        clientId: hubtel.clientId,
        clientSecret: hubtel.clientSecret,
        senderId: hubtel.senderId,
        timeoutMs: adapter.timeoutMs,
        ...withFetch(options),
      }),
    ),
  );
}
