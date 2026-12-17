import type { NotificationAudience, NotificationChannel } from './notification-vocabulary.js';

/**
 * The list of messages the notification lane can raise (S1.12b; PROJECT_MASTER_SPECIFICATION.md §31.1 and §31.2; the Product Owner's
 * decisions of 29 October 2026, plan section 11): for each business event, who is told, over what channel, which wording, how long the
 * message stays worth sending and what must still be true when it is sent. **A test holds this list to the documents**: every event the
 * specification's table names is here, wired or planned, and a message that no document asks for is not.
 *
 * **Who is texted** (decided 29 October 2026): the ad-hoc sender (a pickup confirmed or declined, the handshake code, a pickup failure
 * without private details, the intake completed with its order reference, and never a link), the registered vendor's registered number
 * for the handshake fallback only, the rider (one text when a run is dispatched and one when it is reassigned) and the recipient of a
 * parcel (the heads-up, once per parcel, on). **A registered vendor's other milestones stay in the app feed**: a feed entry is written
 * for them and read by the Vendor's screens (SLICE-015). English only.
 *
 * **Wired and planned.** A message is *wired* when the operation that raises its event exists: the lane materialises it. A *planned*
 * message is documented here so that the task that builds its operation wires it in the same change; the lane does not know its event
 * and dead-letters an envelope that names one (`UNKNOWN_EVENT`), which a task cannot do by accident because the table's list of
 * aggregates grows with the migration that adds the aggregate.
 */

/**
 * What the lane knows of the collection handshake of a request's stop when it decides whether the text that carries a code is still worth sending
 * (S1.27): the handshake as the database shows it to the lane, and never the digest, the counters or the code. The code itself is made at the send.
 */
export interface HandshakeFacts {
  readonly id: string;
  readonly stopId: string;
  readonly direction: 'VENDOR_ENTERED_RIDER_DISPLAYED' | 'SENDER_SMS_RIDER_ENTERED';
  readonly state: string;
  /** The generation of the live code: the number of codes the handshake has made. */
  readonly generation: number;
  /** The version of the key the live code's digest was made under. */
  readonly keyVersion: number;
  /** The number of digits of the live code, as it was when the code was made: the setting may say another by now, and the code is made with this one. */
  readonly codeLength: number;
  /** Whether the code has not run out, on the database's clock. */
  readonly live: boolean;
}

/** The event of a request for a code to be texted, written in the transaction of the act that made the code. */
export const HANDSHAKE_REQUESTED = 'pickup.handshake.requested';

/** What the lane knows of a pickup request when it decides who is told and whether the message is still true. */
export interface PickupRequestFacts {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly responsibleHubId: string;
  readonly vendorOrganizationId: string | null;
  readonly adHocSenderId: string | null;
  /** `YYYY-MM-DD`, a date in the hub's calendar. */
  readonly scheduledServiceDate: string;
  readonly attemptNumber: number;
  /** The handshake of the request's stop, for the messages that carry a code; absent where it was not read or there is none. */
  readonly handshake?: HandshakeFacts | undefined;
}

/**
 * What the lane knows of a pickup manifest when it decides who is told and whether the message is still true (S1.21): the run, the day it is
 * to be worked and the rider it is given to. The rider's number is read apart, for one send, and held in memory only.
 */
export interface PickupManifestFacts {
  readonly id: string;
  readonly code: string;
  readonly state: string;
  readonly responsibleHubId: string;
  /** `YYYY-MM-DD`, a date in the hub's calendar: the day the run is to be worked. */
  readonly serviceDate: string;
  readonly assignedRiderId: string | null;
}

/** The four events whose messages tell a payer their own new amount (Run K): the lane reads the order's code and the amount of the envelope for the one send. */
export const PARTY_NOTICE_EVENTS: readonly string[] = [
  'order.terms.repriced',
  'order.terms.recipient_repriced',
  'order.payer.sender_changed',
  'order.payer.recipient_changed',
];

/**
 * The three events whose messages tell the vendor's business contact, and the recipient where a delivery attempt had already started, that a held parcel was escalated (SLICE-008, S8.23): the lane
 * reads the destination (the business phone, the business email or the recipient's number) and the order's code from the envelope for the one send (`melarc.notification_escalation_notice`), and holds neither.
 */
export const ESCALATION_NOTICE_EVENTS: readonly string[] = [
  'vendor.held_parcel.escalated_sms',
  'vendor.held_parcel.escalated_email',
  'vendor.held_parcel.escalated_recipient',
];

/**
 * The events of the notices decided for the sender of a held or changed parcel (SLICE-002, B3; migrations 0221 to 0227): one envelope for a notice, whose payload is the notice's identifier alone. The lane
 * reads the parcel's reference, its recipient's name, the Vendor's business phone and whether the notice is still worth sending for the one send (`melarc.notification_contact_notice`); an individual
 * sender's number is the request's own. **A routine missed call raises none.**
 */
export const CONTACT_NOTICE_EVENTS: readonly string[] = [
  'order.contact.order_changed',
  'order.contact.parcel_held',
  'order.contact.assistance_requested',
  'order.contact.issue_raised',
  'order.contact.hold_reminder',
  'order.contact.sender_help',
];

/**
 * The events of the recipient's texts before delivery (SLICE-002, B8; migration 0232): one envelope for a notice, whose payload is the notice's identifier alone. The lane reads the recipient's number, the
 * parcel's reference, their own amount, the date and the zone, and whether the text may still go, for the one send (`melarc.notification_recipient_notice`), and holds none of them.
 */
export const RECIPIENT_NOTICE_EVENTS: readonly string[] = [
  'delivery.pre_delivery_sms.due',
  'delivery.heads_up.due',
];

export interface MessageBase {
  /** The stable name of the message: what a notification row records and the Ops log shows. */
  readonly kind: string;
  /** The event of the envelope that raises it, spelled as the audit event code. */
  readonly event: string;
  readonly audience: NotificationAudience;
  readonly channel: NotificationChannel;
  /** The version of the wording (`templates.ts`): a later edit is a new version and never rewrites what was said. */
  readonly templateVersion: number;
  /** How long after it is raised the message is still worth sending; after that it expires unsent. A feed entry's is its retention. */
  readonly timeToLiveMs: number;
  /** Where the documents ask for it. */
  readonly source: string;
  /**
   * **Never sent twice** (SLICE-002, B8): a provider's answer that was lost, or an attempt cut short after the provider may have been asked, ends the message as uncertain and it is not sent again. Only a
   * refusal to take it yet (an answer that says when to ask again) is retried.
   */
  readonly atMostOnce?: boolean;
  /** A kind whose legal basis the owner has not cleared (OQ-028): held back from a real provider whatever its wording (`LEGAL_BASIS_PENDING`). */
  readonly awaitsLegalBasis?: boolean;
  /**
   * The members of the envelope's payload the message copies into the notification as its `parameters` (S1.23): closed tokens of the
   * act, such as the reason of a skipped stop, which the Vendor's feed entry names. A member the payload lacks, or whose value is not a
   * token, is left out and the message is still raised; no other member of the payload is ever copied.
   */
  readonly carries?: readonly string[];
}

/** A message about a pickup request. */
export interface RequestMessageDefinition extends MessageBase {
  readonly aggregateType: 'PICKUP_REQUEST';
  /** Who is told: false where the aggregate has nobody of this audience (a vendor's request has no ad-hoc sender to text). */
  readonly appliesTo: (facts: PickupRequestFacts) => boolean;
  /** What must still be true when the message is sent; a message that events overtook is held back and never sent. */
  readonly stillTrue: (facts: PickupRequestFacts) => boolean;
}

/** A message about a pickup manifest: the run-level text of a rider. */
export interface ManifestMessageDefinition extends MessageBase {
  readonly aggregateType: 'PICKUP_MANIFEST';
  /** Who is told: false where the run has nobody of this audience (a run with no rider has no rider to text). */
  readonly appliesTo: (facts: PickupManifestFacts) => boolean;
  /** What must still be true when the message is sent; a message that events overtook is held back and never sent. */
  readonly stillTrue: (facts: PickupManifestFacts) => boolean;
}

export type MessageDefinition = RequestMessageDefinition | ManifestMessageDefinition;

/** The aggregate an envelope names, as the lane loaded it: the facts, and the kind of record they are of. */
export type AggregateFacts =
  | { readonly type: 'PICKUP_REQUEST'; readonly facts: PickupRequestFacts }
  | { readonly type: 'PICKUP_MANIFEST'; readonly facts: PickupManifestFacts };

/** Whether the message is for this aggregate's audience; false for facts of another kind of record. */
export function messageApplies(message: MessageDefinition, loaded: AggregateFacts): boolean {
  if (message.aggregateType === 'PICKUP_REQUEST') {
    return loaded.type === 'PICKUP_REQUEST' && message.appliesTo(loaded.facts);
  }
  return loaded.type === 'PICKUP_MANIFEST' && message.appliesTo(loaded.facts);
}

/** Whether the message is still true of this aggregate; false for facts of another kind of record. */
export function messageStillTrue(message: MessageDefinition, loaded: AggregateFacts): boolean {
  if (message.aggregateType === 'PICKUP_REQUEST') {
    return loaded.type === 'PICKUP_REQUEST' && message.stillTrue(loaded.facts);
  }
  return loaded.type === 'PICKUP_MANIFEST' && message.stillTrue(loaded.facts);
}

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const SPEC_31_2 = 'PROJECT_MASTER_SPECIFICATION.md §31.2';
/** The one parameter of a notification that is a whole number and not a closed token: the count over the booking in the office's entry for an over count (D-D5). */
const COUNT_PARAMETER = 'n';

/** The messages whose events exist now. */
export const MESSAGES: readonly MessageDefinition[] = [
  {
    kind: 'PICKUP_CONFIRMED_SENDER',
    event: 'pickup.request.confirmed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    // A confirmation that arrives the next day, after an outage, is noise: the sender has already been told by Ops or has called.
    timeToLiveMs: 6 * HOUR_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    // Said while the request stands confirmed: cancelled or declined since, the text would say what is no longer so.
    stillTrue: (facts) => facts.state === 'CONFIRMED',
    source: `${SPEC_31_2}: "Pickup request confirmed/declined" (ad-hoc: SMS)`,
  },
  {
    kind: 'PICKUP_CONFIRMED_VENDOR_FEED',
    event: 'pickup.request.confirmed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Pickup request confirmed/declined" (registered vendor: in-app); §31.1`,
  },
  {
    // S1.21: raised by `dispatchManifest`, in the transaction of the act. The rider is texted once for a run, and the text says nothing of any
    // stop: the stops are in the app, where the summary of each is, and a text holds no address, no name, no amount and no note.
    kind: 'RUN_DISPATCHED_RIDER',
    event: 'pickup.manifest.dispatched',
    aggregateType: 'PICKUP_MANIFEST',
    audience: 'RIDER',
    channel: 'SMS',
    templateVersion: 1,
    // A run dispatched in the morning and texted in the evening is noise: the rider has opened the list by then.
    timeToLiveMs: 6 * HOUR_MS,
    appliesTo: (facts) => facts.assignedRiderId !== null,
    // Said while the run stands dispatched: started, cancelled or completed since, the text would say what is no longer so.
    stillTrue: (facts) => facts.state === 'DISPATCHED',
    source: `${SPEC_31_2}: "Pickup run dispatched" (rider run-level notification); decided 29 October 2026 (D-11)`,
  },
  {
    // S1.27: raised by `initiateHandshake` for an individual sender's pickup, in the transaction of the act. The sender is texted the code the rider
    // will ask for; it goes nowhere else, with no link. It is worth sending while the code is the live one and has not been delivered: a code made
    // since (the fallback does not apply to a sender, but a later generation would supersede this) or one that has run out is not sent.
    kind: 'HANDSHAKE_CODE_SENDER',
    event: HANDSHAKE_REQUESTED,
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: HOUR_MS / 2,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: (facts) =>
      facts.handshake?.direction === 'SENDER_SMS_RIDER_ENTERED' &&
      facts.handshake.state === 'CODE_GENERATED' &&
      facts.handshake.live,
    source: `${SPEC_31_2}: "Collection completion/handshake" (ad-hoc SMS path); pickup-collection.md`,
  },
  {
    // S1.27: raised by `requestSmsHandshakeFallback`, in the transaction of the act, for a registered vendor's pickup. The code goes to the vendor
    // organisation's registered number only (F-23: the phone of its credential whose delivery channel is PHONE, which the database gives the lane for this request alone; the business contact number is
    // not an authentication channel and is never used), which the vendor reads out to the rider.
    kind: 'HANDSHAKE_CODE_VENDOR_NUMBER',
    event: HANDSHAKE_REQUESTED,
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_NUMBER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: HOUR_MS / 2,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: (facts) =>
      facts.handshake?.direction === 'VENDOR_ENTERED_RIDER_DISPLAYED' &&
      facts.handshake.state === 'CODE_GENERATED' &&
      facts.handshake.live,
    source: `${SPEC_31_2}: "Collection completion/handshake" (registered vendor: in-app or approved flow); decided 29 October 2026`,
  },
  {
    // S1.23: raised by `skipPickupStop`, in the transaction of the act, for a registered vendor (MSC-DEC-412: "the Vendor is notified, always").
    // The feed entry names the request, the reason and what would unblock the pickup, as tokens; it holds none of Ops's note.
    kind: 'PICKUP_SKIPPED_VENDOR_FEED',
    event: 'pickup.stop.skipped',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    // A skip is a fact of the day, whatever became of the request since (rescheduled, cancelled): the vendor is told what happened.
    stillTrue: () => true,
    carries: ['reason', 'action'],
    source: `${SPEC_31_2}: "Pickup stop skipped by Ops" (registered vendor: in-app); contracts/openapi.yaml skipPickupStop; MSC-DEC-412`,
  },
  {
    // S1.28: the three messages of `reportPickupFailure`, raised by the one envelope `pickup.failure.reported`, which the database writes in the transaction of the act from the
    // stop the rider has just failed (`melarc.failure_envelope`). Each is a DRAFT (OQ-037; OB-S1-06): no real provider is asked to send the words before the Product Owner approves them.
    // This one texts an individual sender, with no reason, no note and no address: the pickup that was planned could not be completed. A failure is a fact of the day whatever became
    // of the request since (rescheduled, cancelled), so nothing overtakes it; it is worth sending for a day.
    kind: 'PICKUP_FAILED_SENDER',
    event: 'pickup.failure.reported',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Pickup failure" (ad-hoc: PII-safe SMS); decided 29 October 2026 (D-11)`,
  },
  {
    // D-CL11 (OB-S1-41): raised by `skipPickupStop`, in the transaction of the act, for an individual sender, who is no Vendor and had no notice. The text mirrors the failure's and says nothing of
    // why (no reason, no note, no address). A skip is a fact of the day whatever became of the request since (rescheduled, cancelled), so nothing overtakes it; it is worth sending for a day. A DRAFT: no
    // real provider is given the words before the Product Owner approves them.
    kind: 'PICKUP_SKIPPED_SENDER',
    event: 'pickup.stop.skipped',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Pickup stop skipped by Ops" (ad-hoc: PII-safe SMS); decided 5 December 2026 (D-CL11)`,
  },
  {
    // S1.28: the registered vendor's feed entry for a failure: the category and the reason, as closed tokens that the Vendor's screens turn into words (SLICE-015), and none of the
    // rider's note.
    kind: 'PICKUP_FAILED_VENDOR_FEED',
    event: 'pickup.failure.reported',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    carries: ['category', 'reason'],
    source: `${SPEC_31_2}: "Pickup failure" (registered vendor: in-app)`,
  },
  {
    // S1.28: the "Ops event" of §31.2: every failure, whoever the sender is, is written to the Ops feed of the request's hub, where the staff of that hub read it under
    // `notification.read`. The decision queue itself is the failure read (`listPickupFailures`); this is the entry that says a failure has come in.
    kind: 'PICKUP_FAILED_OPS_FEED',
    event: 'pickup.failure.reported',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'OPS_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    carries: ['category', 'reason'],
    source: `${SPEC_31_2}: "Pickup failure" (Ops event)`,
  },
  {
    // OB-S1-51: the office is told in the system of a short count, in the transaction of `recordCollection` (the envelope `pickup.collection.shortfall_flagged`, written by the
    // database from the record the rider has just made), and not only by the timestamp `office_notified_at`. The entry names the request and the reason as a closed token; the
    // counts are the record's, which the staff read in the shortfall list, and a feed entry holds no number. Whoever the sender is, the office is told.
    kind: 'COLLECTION_SHORT_OPS_FEED',
    event: 'pickup.collection.shortfall_flagged',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'OPS_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    carries: ['reason'],
    source: `${SPEC_31_2}: "Pickup counted short (MSC-DEC-194)" (Ops feed); pickup-collection.md AC-SLICE-001-21; OB-S1-51`,
  },
  {
    // D-D5: the mirror of the entry above, for a count above the booking (the Product Owner, 15 and 16 November 2026), in the transaction of `recordCollection` (the envelope
    // `pickup.collection.over_count_flagged`, written by the database from the record the rider has just made). The entry names the request, the reason as a closed token and how many parcels
    // over the booking were counted, the one number a feed entry holds. Whoever the sender is, the office is told.
    kind: 'COLLECTION_OVER_OPS_FEED',
    event: 'pickup.collection.over_count_flagged',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'OPS_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    carries: ['reason', COUNT_PARAMETER],
    source: `${SPEC_31_2}: "Pickup counted over (D-D5)" (Ops feed); pickup-collection.md; D-D5`,
  },
  {
    // Stage 7 (OB-S1-143, OB-S1-153): `closeHubIntake` writes the envelope `intake.completed` in its own transaction (migration 0116), so that the close and the message are atomic and a provider's outage never
    // reopens an intake. **The same envelope is written by a close with every order and by a close with the approved exception**, so the words say only that the hub has finished checking in the pickup: no
    // order, no count, no amount and no link, and nothing that says that anything is cleared or paid. A DRAFT until the Product Owner approves its words (OQ-037): a real provider is never asked to send an
    // unapproved wording (version 2, the review of 20 November 2026).
    kind: 'INTAKE_COMPLETED_SENDER',
    event: 'intake.completed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Intake completed" (ad-hoc tracking SMS); itemization.md section 5.2; OB-S1-143`,
  },
  {
    // Stage 7: the registered vendor's feed entry, in the same words and for the same reason. The summary of a closed intake is `getIntakeSummary`, keyed by the intake: the entry's subject is the pickup
    // request and its parameters are closed tokens, so the intake's identifier is not on it, and **the words promise no link** until the vendor can reach its summary from the entry (OB-S1-153). A feed entry is
    // shown only when its wording is approved, as a text is sent only then (the review of 20 November 2026).
    kind: 'INTAKE_COMPLETED_VENDOR_FEED',
    event: 'intake.completed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Intake completed" (registered vendor in-app order summary); itemization.md section 5.2; OB-S1-143`,
  },
  {
    // S1.39g (the Product Owner's brief of 27 November 2026): `decideOrderTermsChange` writes the envelope `order.terms.repriced` in the transaction of the approval of a repricing whose price changes, so that the
    // decision and the notice are atomic. The words were approved by the Product Owner on 28 November 2026 (a wording that is not approved is held back by the lane), and say only that the price of a parcel of the pickup has changed:
    // no address and no link, and (Run K) it names the order and the sender's own new amount, and is written only where the sender's own portion changed. The recipient's notice is the next entry.
    kind: 'ORDER_REPRICED_SENDER',
    event: 'order.terms.repriced',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Repricing" (affected party, MSC-DEC-207: the notification is part of the rule); the Product Owner's brief of 27 November 2026`,
  },
  {
    // Run K (28 November 2026): the recipient's notice, written by the same decision in the same transaction (envelope `order.terms.recipient_repriced`) only when the recipient's own portion changes. The words were approved
    // by the Product Owner on 28 November 2026 (the lane holds an unapproved wording back). They name the order and the recipient's own new amount and nothing else: no address, no name, no link and no word of the other payer.
    // The lane reads the order's code and that amount from the envelope, with the number, for the one send (`melarc.notification_party_notice`).
    kind: 'ORDER_REPRICED_RECIPIENT',
    event: 'order.terms.recipient_repriced',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'RECIPIENT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Repricing" (affected party, MSC-DEC-207: the notification is part of the rule); the Product Owner's go-ahead of 28 November 2026 on the review of 27 November 2026 (OB-S1-172)`,
  },
  {
    // Run K: the same notice for the other fact that moves the recipient's portion, an approved payer correction (`melarc.decide_payer_correction` writes the envelope `order.payer.recipient_changed` in the transaction of the
    // approval, only where the recipient's own portion changed). The words were approved on 28 November 2026 (OB-S1-173).
    kind: 'ORDER_PAYER_CHANGED_RECIPIENT',
    event: 'order.payer.recipient_changed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'RECIPIENT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Payer correction" (the recipient's portion changed); the Product Owner's approval of 28 November 2026 of the review of 27 November 2026 (OB-S1-172)`,
  },
  {
    // Run K: the sender's notice for the other fact that moves a payer's portion, an approved payer correction (`melarc.decide_payer_correction` writes `order.payer.sender_changed` in the transaction of the approval, only
    // where the sender's own portion changed). It names the order and the sender's own new amount. The words were approved on 28 November 2026 (OB-S1-173).
    kind: 'ORDER_PAYER_CHANGED_SENDER',
    event: 'order.payer.sender_changed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Payer correction" (the sender's portion changed); the Product Owner's approval of 28 November 2026 of the review of 27 November 2026 (OB-S1-172)`,
  },
  {
    // The registered vendor's entry in the app for the same fact, in the approved words: an entry holds no amount, and names the pickup to open (version 2, D-CL10).
    kind: 'ORDER_PAYER_CHANGED_VENDOR_FEED',
    event: 'order.payer.sender_changed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Payer correction" (the sender's portion changed); the Product Owner's approval of 28 November 2026 of the review of 27 November 2026 (OB-S1-172)`,
  },
  {
    // The registered vendor's feed entry for the same fact, in the approved words.
    kind: 'ORDER_REPRICED_VENDOR_FEED',
    event: 'order.terms.repriced',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 1,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Repricing" (affected party, MSC-DEC-207: the notification is part of the rule); the Product Owner's brief of 27 November 2026`,
  },
  {
    // SLICE-008, S8.23 (`escalateHeldParcel`; the Product Owner's decision of 3 December 2026: the notice goes to the vendor's BUSINESS CONTACT, by phone or by email, whichever the vendor registered).
    // `melarc.record_escalation_notices` writes this envelope in the transaction of the escalation, for a vendor that registered a business phone (a text); a vendor that registered only an email is sent the next
    // entry instead, and one that registered neither refuses the escalation (`NOTIFICATION_FAILED`, rule `vendor_no_contact`). **It names the order and nothing else**: no reason, no grounds, no word of the
    // suspension, no name of who decided and no link (the vendor reads nothing of its own suspension, D-08-07). The words were approved by the Product Owner on 6 December 2026 (D-08-04; `templates.ts`).
    // The business contact is a place for a business notice and never for a code: the number of a fallback handshake code is still the credential's own (`HANDSHAKE_CODE_VENDOR_NUMBER`).
    kind: 'HELD_PARCEL_ESCALATED_VENDOR_SMS',
    event: 'vendor.held_parcel.escalated_sms',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_CONTACT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Held-parcel escalation" (the vendor/sender contact is always notified of an escalation, section 29.6); the Product Owner's decision of 3 December 2026`,
  },
  {
    // The same notice by email, for a vendor whose only business contact is an email. **An email reaches a real inbox where the worker has a real email provider (Resend)**; where the worker sends real texts and
    // has no email provider the lane holds it back (`CHANNEL_NOT_AVAILABLE`), and where the worker captures, the capture adapter writes it to the capture folder, where the harness reads it. The title is the subject line.
    kind: 'HELD_PARCEL_ESCALATED_VENDOR_EMAIL',
    event: 'vendor.held_parcel.escalated_email',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_CONTACT',
    channel: 'EMAIL',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Held-parcel escalation" (the vendor/sender contact is always notified of an escalation, section 29.6); the Product Owner's decision of 3 December 2026`,
  },
  {
    // The recipient's text, written in the same transaction **only where a delivery attempt had already started** (section 29.6: "the recipient is also notified if a delivery attempt had already started"): the order's
    // state is past its assignment to a rider, or a doorstep was reached. It names the order and says it will not be delivered for now, and nothing of the vendor, the suspension or why. Approved by the Product
    // Owner on 6 December 2026 (D-08-04). The lane reads the recipient's number from the order for the one send (`melarc.notification_escalation_notice`).
    kind: 'HELD_PARCEL_ESCALATED_RECIPIENT',
    event: 'vendor.held_parcel.escalated_recipient',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'RECIPIENT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Held-parcel escalation" (the recipient is also notified if a delivery attempt had already started, section 29.6)`,
  },
  // SLICE-002, B3: the notices of a held or changed parcel. The words are DRAFTS until the Product Owner approves them (held back from a real provider).
  {
    kind: 'VENDOR_DELIVERY_CHANGED_FEED',
    event: 'order.contact.order_changed',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    // The token that chooses the entry's words, from the notice's own facts (`contactParametersOf`).
    carries: ['change'],
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery date or place changed" (registered vendor: in-app); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_PARCEL_HELD_FEED',
    event: 'order.contact.parcel_held',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    // The token that chooses the entry's words, from the notice's own facts (`contactParametersOf`).
    carries: ['date'],
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (registered vendor: in-app); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_ASSISTANCE_FEED',
    event: 'order.contact.assistance_requested',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (registered vendor: in-app); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_ASSISTANCE_SMS',
    event: 'order.contact.assistance_requested',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_CONTACT',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an SMS when the sender must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_FEED',
    event: 'order.contact.issue_raised',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (registered vendor: in-app); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_SMS',
    event: 'order.contact.issue_raised',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_CONTACT',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an SMS when the sender must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'SENDER_PARCEL_ISSUE_SMS',
    event: 'order.contact.issue_raised',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an individual sender: SMS when it must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_FEED',
    event: 'order.contact.hold_reminder',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    templateVersion: 2,
    // The token that chooses the entry's words, from the notice's own facts (`contactParametersOf`).
    carries: ['review'],
    timeToLiveMs: 90 * DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (registered vendor: in-app); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_SMS',
    event: 'order.contact.hold_reminder',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'VENDOR_CONTACT',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.vendorOrganizationId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an SMS when the sender must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'SENDER_HOLD_REMINDER_SMS',
    event: 'order.contact.hold_reminder',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an individual sender: SMS when it must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    kind: 'SENDER_HELP_REQUIRED_SMS',
    event: 'order.contact.sender_help',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    templateVersion: 2,
    timeToLiveMs: DAY_MS,
    appliesTo: (facts) => facts.adHocSenderId !== null,
    stillTrue: () => true,
    source: `${SPEC_31_2}: "Delivery contact exception" (an individual sender: SMS when it must act); the Product Owner's rounds of 13 and 14 December 2026`,
  },
  {
    // SLICE-002, B8 (R5 section 5.3): the delivery-morning SMS, mandatory and the only routine text before delivery. The words are the owner's illustration as a draft. Sent once for a parcel and a day.
    kind: 'DELIVERY_MORNING_RECIPIENT',
    event: 'delivery.pre_delivery_sms.due',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'RECIPIENT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: 6 * HOUR_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    atMostOnce: true,
    source: `${SPEC_31_2}: "Delivery morning" (SLICE-002, B8; the Product Owner's rounds of 13 and 14 December 2026, R5 section 5.3)`,
  },
  {
    // SLICE-002, B8 (D-02-52): the optional heads-up of a batch day, once for a parcel, in a zone management enabled. Its legal basis (OQ-028) is a go-live gate besides its words' approval.
    kind: 'RECIPIENT_HEADS_UP',
    event: 'delivery.heads_up.due',
    aggregateType: 'PICKUP_REQUEST',
    audience: 'RECIPIENT',
    channel: 'SMS',
    templateVersion: 1,
    timeToLiveMs: DAY_MS,
    appliesTo: () => true,
    stillTrue: () => true,
    atMostOnce: true,
    awaitsLegalBasis: true,
    source: `${SPEC_31_2}: "Recipient heads-up" (recipient SMS, once per parcel, for an eligible parcel with a confirmed future batch delivery date in a zone management has enabled)`,
  },
];

/** A message the documents ask for whose event no operation raises yet: the task that builds the operation wires it. */
export interface PlannedMessage {
  readonly kind: string;
  readonly event: string;
  readonly audience: NotificationAudience;
  readonly channel: NotificationChannel;
  /** The operation or area that raises the event, and so the task that wires the message. */
  readonly raisedBy: string;
  readonly source: string;
}

export const PLANNED_MESSAGES: readonly PlannedMessage[] = [
  {
    kind: 'PICKUP_DECLINED_SENDER',
    event: 'pickup.request.declined',
    audience: 'AD_HOC_SENDER',
    channel: 'SMS',
    raisedBy:
      'a decline of a pickup request, which no operation of the contract performs yet (cancelPickupRequest cancels)',
    source: `${SPEC_31_2}: "Pickup request confirmed/declined" (ad-hoc: SMS)`,
  },
  {
    kind: 'PICKUP_DECLINED_VENDOR_FEED',
    event: 'pickup.request.declined',
    audience: 'VENDOR_FEED',
    channel: 'FEED',
    raisedBy: 'a decline of a pickup request, which no operation of the contract performs yet',
    source: `${SPEC_31_2}: "Pickup request confirmed/declined" (registered vendor: in-app)`,
  },
  {
    kind: 'PICKUP_FAILURE_ESCALATED_OPS_FEED',
    event: 'pickup.failure.escalated',
    audience: 'OPS_FEED',
    channel: 'FEED',
    raisedBy: 'the failure escalation (Stage 4): the Senior Ops internal queue',
    source: `${SPEC_31_2}: "Failure escalation" (Senior Ops internal queue/notification)`,
  },
  {
    kind: 'DELIVERY_RUN_DISPATCHED_RIDER',
    event: 'dispatch.run.dispatched',
    audience: 'RIDER',
    channel: 'SMS',
    raisedBy:
      'dispatchDeliveryRun (the dispatch slice): one text when a delivery run is dispatched',
    source: `${SPEC_31_2}: "Delivery run dispatched" (rider run-level notification)`,
  },
  {
    kind: 'RUN_REASSIGNED_RIDER',
    event: 'dispatch.run.reassigned',
    audience: 'RIDER',
    channel: 'SMS',
    raisedBy:
      'a reassignment of a run that has gone out (not built: the assignment of a pickup manifest is of a draft only, and the reassignment before the start belongs to the pre-run breakdown of SLICE-011): one text when a run is reassigned',
    source: `${SPEC_31_2}: "Pickup run dispatched" (rider run-level notification); decided 29 October 2026`,
  },
];

const PARAMETER_TOKEN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** The one member of a notification's parameters that is a number, and the one shape a number may have: a whole number above zero, with no leading zero and at most nine digits (D-D5). */
const COUNT_VALUE = /^[1-9][0-9]{0,8}$/;

/**
 * The parameters a message copies from the payload of its envelope (`MessageBase.carries`): the declared members whose value is a closed
 * token, under the same names, and nothing else. The notification table holds them under a check of the same shape, so a value that is
 * not a token can only be left out here and never reach the table. **One member is a number instead of a token: `n`**, the count over
 * the booking that the office's entry for an over count says (D-D5); it is carried only as a whole number above zero (`COUNT_VALUE`), which the table's check holds the same way
 * (migration `0099`), and no other member may be a number.
 */
export function parametersOf(
  message: Pick<MessageBase, 'carries'>,
  payload: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const parameters: Record<string, string> = {};
  for (const key of message.carries ?? []) {
    const value = payload[key];
    if (typeof value !== 'string') continue;
    if (key === COUNT_PARAMETER ? COUNT_VALUE.test(value) : PARAMETER_TOKEN.test(value)) {
      parameters[key] = value;
    }
  }
  return parameters;
}

/** The messages one event raises, in the order of the list. None for an event the list does not know. */
export function messagesFor(event: string): readonly MessageDefinition[] {
  return MESSAGES.filter((message) => message.event === event);
}

/** The definition of a kind, wired or not. */
export function messageOfKind(kind: string): MessageDefinition | undefined {
  return MESSAGES.find((message) => message.kind === kind);
}
