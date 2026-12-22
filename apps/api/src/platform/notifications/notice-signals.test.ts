import { describe, expect, it } from 'vitest';

import { parseExposition } from '../metrics/alert-rules.js';
import { BoundedMetrics } from '../metrics/bounded.metrics.adapter.js';
import { NOTICE_KINDS } from '../metrics/delivery-signals-vocabulary.js';
import { renderExposition } from '../metrics/exposition.js';
import {
  CONTACT_NOTICE_EVENTS,
  MESSAGES,
  RECIPIENT_NOTICE_EVENTS,
  messageOfKind,
} from './message-list.js';
import {
  NOTICE_OF_EVENT_AND_PARTY,
  PARTY_OF_AUDIENCE,
  countNotice,
  countNoticeDecided,
  countNoticeWithheld,
  noticeOfKind,
} from './notice-signals.js';
import { SUPPRESSION_REASONS } from './notification-vocabulary.js';

/**
 * What the notification lane counts of the notices of the delivery day (SLICE-002, Batch 12, Part E), on the real registry and the real catalogue under the throwing policy. The stages are reached on the real
 * lane by `delivery-notice-signals.db.test.ts`; this holds the table that names each message's notice, so that a message added to the list cannot go uncounted.
 */
function registry() {
  const metrics = new BoundedMetrics({
    policy: 'throw',
    clock: { monotonicMilliseconds: () => 0 },
  });
  const counted = (): Record<string, number> =>
    Object.fromEntries(
      [...parseExposition(renderExposition(metrics.snapshot(), [])).entries()].filter(
        ([, value]) => value !== 0,
      ),
    );
  return { metrics, counted };
}

/** The messages of the notices of the delivery day: those the lane routes by the two lists of events. */
const NOTICE_EVENTS = [...CONTACT_NOTICE_EVENTS, ...RECIPIENT_NOTICE_EVENTS];
const MESSAGES_OF_NOTICES = MESSAGES.filter((message) => NOTICE_EVENTS.includes(message.event));

describe('the notice a message is (notice-signals.ts)', () => {
  // Break caught: a message of the notices of the delivery day that no notice names (counted by nothing, so that a reminder could fail unseen), or a notice that names no message.
  it('names a notice for every message of the two lists of events, and no notice that no message is', () => {
    expect(MESSAGES_OF_NOTICES.length).toBeGreaterThanOrEqual(13);
    const named = new Set<string>();
    for (const message of MESSAGES_OF_NOTICES) {
      const labels = noticeOfKind(message.kind);
      expect(labels, message.kind).toBeDefined();
      expect(labels?.channel, message.kind).toBe(message.channel);
      named.add(labels?.notice ?? '');
    }
    // Every notice of the closed set is some message's, and every message's is one of the closed set.
    expect([...named].toSorted()).toEqual([...NOTICE_KINDS].toSorted());
    // Every row of the table is the event and the party of a message: no stale row.
    const rows = new Set(
      MESSAGES_OF_NOTICES.map(
        (message) => `${message.event} ${PARTY_OF_AUDIENCE[message.audience] ?? ''}`,
      ),
    );
    expect([...rows].toSorted()).toEqual(Object.keys(NOTICE_OF_EVENT_AND_PARTY).toSorted());
  });

  // Break caught: every event of the two lists routed to a notice by name, and a new audience of one (a business contact's e-mail of a reminder) falling out of the table.
  it('tells the Vendor’s reminder from the sender’s, and an issue raised for the one from the other', () => {
    expect(noticeOfKind('VENDOR_HOLD_REMINDER_FEED')).toEqual({
      notice: 'REMINDER_VENDOR',
      channel: 'FEED',
    });
    expect(noticeOfKind('VENDOR_HOLD_REMINDER_SMS')).toEqual({
      notice: 'REMINDER_VENDOR',
      channel: 'SMS',
    });
    expect(noticeOfKind('SENDER_HOLD_REMINDER_SMS')).toEqual({
      notice: 'REMINDER_SENDER',
      channel: 'SMS',
    });
    expect(noticeOfKind('VENDOR_PARCEL_ISSUE_SMS')?.notice).toBe('ISSUE_VENDOR');
    expect(noticeOfKind('SENDER_PARCEL_ISSUE_SMS')?.notice).toBe('ISSUE_SENDER');
    expect(noticeOfKind('DELIVERY_MORNING_RECIPIENT')).toEqual({
      notice: 'MORNING_TEXT',
      channel: 'SMS',
    });
    expect(noticeOfKind('RECIPIENT_HEADS_UP')).toEqual({ notice: 'HEADS_UP', channel: 'SMS' });
  });

  // Break caught: the lane's other messages (a pickup's text, a payer's notice, the escalation of a held parcel, the handshake's code) counted as notices of the delivery day.
  it('is nothing for a message of another family, and for a kind that is not on the list', () => {
    for (const message of MESSAGES.filter((each) => !NOTICE_EVENTS.includes(each.event))) {
      expect(noticeOfKind(message.kind), message.kind).toBeUndefined();
    }
    expect(messageOfKind('A_KIND_NOBODY_MADE')).toBeUndefined();
    expect(noticeOfKind('A_KIND_NOBODY_MADE')).toBeUndefined();
  });
});

describe('what the lane counts of a notice (on the real registry)', () => {
  // Break caught: a stage counted under another notice, a draft told as a message that left, or a label that identifies a message.
  it('counts a notice by its notice, channel and stage, and nothing for a message of another family', () => {
    const { metrics, counted } = registry();
    countNotice(metrics, 'VENDOR_HOLD_REMINDER_SMS', 'QUEUED');
    countNotice(metrics, 'VENDOR_HOLD_REMINDER_SMS', 'SENT');
    countNotice(metrics, 'VENDOR_HOLD_REMINDER_FEED', 'PUBLISHED');
    countNotice(metrics, 'DELIVERY_MORNING_RECIPIENT', 'UNCERTAIN');
    countNotice(metrics, 'PICKUP_CONFIRMED_SENDER', 'SENT');
    countNotice(metrics, 'A_KIND_NOBODY_MADE', 'FAILED');
    expect(counted()).toEqual({
      'delivery_notices_total{channel="SMS",notice="REMINDER_VENDOR",stage="QUEUED"}': 1,
      'delivery_notices_total{channel="SMS",notice="REMINDER_VENDOR",stage="SENT"}': 1,
      'delivery_notices_total{channel="FEED",notice="REMINDER_VENDOR",stage="PUBLISHED"}': 1,
      'delivery_notices_total{channel="SMS",notice="MORNING_TEXT",stage="UNCERTAIN"}': 1,
    });
  });

  // Break caught: a notice withheld for want of its amount counted as one withheld for another reason, or without the notice it was.
  it('counts a notice held back by the reason, `AMOUNT_UNRESOLVED` of a morning text among them', () => {
    const { metrics, counted } = registry();
    countNoticeWithheld(metrics, 'DELIVERY_MORNING_RECIPIENT', 'AMOUNT_UNRESOLVED');
    countNoticeWithheld(metrics, 'SENDER_HOLD_REMINDER_SMS', 'OVERTAKEN');
    countNoticeWithheld(metrics, 'PICKUP_CONFIRMED_SENDER', 'KILL_SWITCH');
    expect(counted()).toEqual({
      'delivery_notices_withheld_total{notice="MORNING_TEXT",reason="AMOUNT_UNRESOLVED"}': 1,
      'delivery_notices_withheld_total{notice="REMINDER_SENDER",reason="OVERTAKEN"}': 1,
    });
    // Every reason the lane gives is one the label holds.
    for (const reason of SUPPRESSION_REASONS) {
      expect(() => {
        countNoticeWithheld(metrics, 'RECIPIENT_HEADS_UP', reason);
      }, reason).not.toThrow();
    }
  });

  // Break caught: the lane's decision of a recipient's text counted as one sent.
  it("counts the lane's decision of a recipient's text as a draft", () => {
    const { metrics, counted } = registry();
    countNoticeDecided(metrics, 'MORNING_TEXT');
    countNoticeDecided(metrics, 'HEADS_UP');
    expect(counted()).toEqual({
      'delivery_notices_total{channel="SMS",notice="MORNING_TEXT",stage="DECIDED"}': 1,
      'delivery_notices_total{channel="SMS",notice="HEADS_UP",stage="DECIDED"}': 1,
    });
  });

  // Break caught: a lane composed with no registry (a test of the lane alone) failing on what it is only counting.
  it('counts nothing, and throws nothing, where no registry was composed', () => {
    expect(() => {
      countNotice(undefined, 'DELIVERY_MORNING_RECIPIENT', 'SENT');
      countNoticeWithheld(undefined, 'DELIVERY_MORNING_RECIPIENT', 'AMOUNT_UNRESOLVED');
      countNoticeDecided(undefined, 'MORNING_TEXT');
    }).not.toThrow();
  });
});
