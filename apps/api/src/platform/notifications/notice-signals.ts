import type { Metrics } from '../auth/ports/metrics.port.js';
import type { NoticeKind, NoticeStage } from '../metrics/delivery-signals-vocabulary.js';
import { messageOfKind } from './message-list.js';
import type { NotificationChannel, SuppressionReason } from './notification-vocabulary.js';

/**
 * What the notification lane counts of the notices of the delivery day (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g): **the six notices of a held or changed parcel (B3) and the
 * recipient's morning text and heads-up (B8), by notice, channel and stage**, which the lane's older counters (`notification_sends_total`, `_suppressed_total`, `_receipts_total`) tell by result and never by kind. A
 * notice is known by **the event that raises it and whom it tells** (the arrays that route the lane, `CONTACT_NOTICE_EVENTS` and `RECIPIENT_NOTICE_EVENTS`, and `notice-signals.test.ts` fails when a message of either has
 * no notice here), so a new wording of a notice is counted without a change and a message of another family is counted by nothing here. **A label is a closed class** and never a number, a name, a text or an
 * identifier; every function takes the registry as the lane may not have composed one, and then counts nothing.
 */

/** Whom a message tells, by its audience: the Vendor (its feed, or its business contact), an individual sender, or the recipient. */
export const PARTY_OF_AUDIENCE: Readonly<Record<string, 'VENDOR' | 'SENDER' | 'RECIPIENT'>> =
  Object.freeze({
    VENDOR_FEED: 'VENDOR',
    VENDOR_CONTACT: 'VENDOR',
    AD_HOC_SENDER: 'SENDER',
    RECIPIENT: 'RECIPIENT',
  });

/** The notice an event raises for a party (`<event> <party>`): the one place a notice is named, so that a new event, or a new audience of one, has to be added here, and `notice-signals.test.ts` says so. */
export const NOTICE_OF_EVENT_AND_PARTY: Readonly<Record<string, NoticeKind>> = Object.freeze({
  'order.contact.order_changed VENDOR': 'ORDER_CHANGED',
  'order.contact.parcel_held VENDOR': 'PARCEL_HELD',
  'order.contact.assistance_requested VENDOR': 'ASSISTANCE',
  'order.contact.issue_raised VENDOR': 'ISSUE_VENDOR',
  'order.contact.issue_raised SENDER': 'ISSUE_SENDER',
  'order.contact.hold_reminder VENDOR': 'REMINDER_VENDOR',
  'order.contact.hold_reminder SENDER': 'REMINDER_SENDER',
  'order.contact.sender_help SENDER': 'SENDER_HELP',
  'delivery.pre_delivery_sms.due RECIPIENT': 'MORNING_TEXT',
  'delivery.heads_up.due RECIPIENT': 'HEADS_UP',
});

/** The labels of a notice: what it is and by which channel. */
export interface NoticeLabels {
  readonly notice: NoticeKind;
  readonly channel: NotificationChannel;
}

/** The labels of the message of a kind, or nothing for a message of another family (a pickup's text, a payer's, a handshake's, an escalation's). */
export function noticeOfKind(kind: string): NoticeLabels | undefined {
  const message = messageOfKind(kind);
  if (message === undefined) return undefined;
  const party = Object.hasOwn(PARTY_OF_AUDIENCE, message.audience)
    ? PARTY_OF_AUDIENCE[message.audience]
    : undefined;
  const key = `${message.event} ${party ?? ''}`;
  const notice = Object.hasOwn(NOTICE_OF_EVENT_AND_PARTY, key)
    ? NOTICE_OF_EVENT_AND_PARTY[key]
    : undefined;
  if (notice === undefined) return undefined;
  return { notice, channel: message.channel };
}

/** A notice that reached a stage (`delivery_notices_total{notice,channel,stage}`). */
export function countNotice(
  metrics: Pick<Metrics, 'increment'> | undefined,
  kind: string,
  stage: NoticeStage,
): void {
  const labels = noticeOfKind(kind);
  if (labels === undefined) return;
  metrics?.increment('delivery_notices_total', {
    notice: labels.notice,
    channel: labels.channel,
    stage,
  });
}

/** A notice held back and never sent (`delivery_notices_withheld_total{notice,reason}`). */
export function countNoticeWithheld(
  metrics: Pick<Metrics, 'increment'> | undefined,
  kind: string,
  reason: SuppressionReason,
): void {
  const labels = noticeOfKind(kind);
  if (labels === undefined) return;
  metrics?.increment('delivery_notices_withheld_total', { notice: labels.notice, reason });
}

/** The recipient's texts the day-end lane decided (`delivery_notices_total{stage="DECIDED"}`): the lane decides the notice and writes its envelope, and the notification lane writes and sends the message. */
export function countNoticeDecided(
  metrics: Pick<Metrics, 'increment'> | undefined,
  notice: 'MORNING_TEXT' | 'HEADS_UP',
): void {
  metrics?.increment('delivery_notices_total', { notice, channel: 'SMS', stage: 'DECIDED' });
}
