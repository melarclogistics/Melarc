/**
 * The wording of the messages (S1.12b; `message-list.ts`), versioned and in English only (decided 29 October 2026). A template is a
 * version of one kind's words with the placeholders it may use; **editing the words is a new version**, so a notification that records
 * the version it used can always be read back as it was said. The administration of templates (an editor, per-vendor preferences) is
 * SLICE-010's; what is here is the mechanism and the first words. A kind may have a second wording for one closed value of one of its parameters (`whenParameters`), as a
 * feed entry that asks nothing of its reader need not say so: each wording is approved, and bound to its digest, on its own.
 *
 * **The words are the Product Owner's to approve (OQ-037; OB-S1-06).** Every template below is a DRAFT until its `approvedBy` names the
 * owner, `approvedOn` the day and `approvedDigest` the digest of the very words approved (`wordingDigest`): the lane puts a real provider
 * in front of approved words only, and holds an unapproved message back (`WORDING_NOT_APPROVED`). **An approval holds for exactly those
 * words**: a wording edited after its approval no longer matches the digest and is a draft again, whether or not the version was raised.
 * The capture adapter, which reaches nobody, sends any. An approval is the owner's act and is recorded here by the owner's word; nothing
 * in the code approves a template.
 *
 * **What a text may hold.** No link (a credential or tracking link would not be a business text), nothing private (no address, no
 * note, no reason, and no amount but one: the recipient's own new portion, in the two notices of a price that moved it, `spokenAmount`), and only the placeholders the kind names: each is checked on the way in, so a value that would carry a
 * link, a control character or a second line is refused, and a template that uses a placeholder it does not name cannot be rendered.
 * A text is plain ASCII, so that it travels as one message of the GSM alphabet (160 characters) and not as the 70-character kind that a
 * single curly quote forces.
 */

import { createHash } from 'node:crypto';

export interface Template {
  readonly kind: string;
  readonly version: number;
  /** The title of a feed entry; null for a text message. */
  readonly title: string | null;
  /** The words, with `{placeholder}` where a value goes. */
  readonly wording: string;
  /** The placeholders the wording may use, and the only values `render` accepts. */
  readonly placeholders: readonly string[];
  /**
   * Where a kind has a second wording for a closed value of one of its parameters (the feed entry of a skip that asks nothing of the vendor says so in fewer words), the
   * parameters of the notification this wording is for: every member must equal the notification's own (`templateFor`). The wording of the kind that has none is its ordinary
   * one, `templateOf`'s, and is used when no other fits. It is part of what an approval is bound to: the same words approved for another case are not approved.
   */
  readonly whenParameters?: Readonly<Record<string, string>>;
  /**
   * The fixed phrases this wording may be filled with (`contact-words.ts`), by `placeholder.KEY`: part of what an approval is bound to, so that a phrase edited after an approval makes the words a
   * draft again. Names, dates and references are the parcel's own values and stay out of it.
   */
  readonly phrases?: Readonly<Record<string, string>>;
  /** Who approved the words and when: all three set, or none. A draft has none. */
  readonly approvedBy: string | null;
  readonly approvedOn: string | null;
  /** The digest of the words that were approved (`wordingDigest`): the approval holds for exactly those words and no others. */
  readonly approvedDigest: string | null;
}

/** The fixed phrases of the contact notices by the placeholder they fill: each contact wording binds those of its own placeholders, and no other. */
const CONTACT_PHRASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  name: { UNKNOWN: 'the recipient' },
  change: { DATE: 'New delivery date:', PLACE: 'The delivery location changed.' },
  place: { MOVED: 'The delivery location changed.' },
  issue: {
    RECIPIENT_DECLINED: 'The recipient declined delivery.',
    ORDER_DENIED: 'The recipient does not recognise this order.',
    FEE_DISPUTED: 'The recipient disputes the delivery fee.',
  },
  action: {
    CONTACT: 'Please send a working number or another contact.',
    ARRANGEMENT: 'Please tell us how to proceed.',
    RECIPIENT_DECLINED: 'Please check with the recipient and tell us how to proceed.',
    ORDER_DENIED: 'Please verify the order and recipient details with Melarc.',
    FEE_DISPUTED: 'Please check the agreed fee and tell us who should pay.',
  },
};
const boundPhrases = (...placeholders: string[]): Readonly<Record<string, string>> =>
  Object.fromEntries(
    placeholders.flatMap((placeholder) =>
      Object.entries(CONTACT_PHRASES[placeholder] ?? {}).map(
        ([key, phrase]) => [`${placeholder}.${key}`, phrase] as const,
      ),
    ),
  );

export const TEMPLATES: readonly Template[] = [
  {
    // SUPERSEDED by version 2 (the review of 20 November 2026, finding 1): these words said that each parcel was listed for delivery, which a close with an exception does not say. They were never approved
    // and never sent to a real provider; they stay so that a notification recorded under version 1 reads back as it was said.
    kind: 'INTAKE_COMPLETED_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: we have received the parcels of your pickup {code} at our hub and listed each one for delivery.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    // SUPERSEDED by version 2, as the text above: these words said the same of each parcel and promised a summary that the vendor could not yet reach from the entry.
    kind: 'INTAKE_COMPLETED_VENDOR_FEED',
    version: 1,
    title: 'Parcels received',
    wording:
      'The hub has received the parcels of your pickup request {code} and listed each one for delivery. The order summary is ready to read.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    // Stage 7 (OB-S1-143, OB-S1-153; the review of 20 November 2026): the text to an individual sender when the hub has finished checking in the pickup. **It says that and nothing more**, so that it is
    // true of a close with every order and of a close with the approved exception: it does not say that each parcel has an order, that anything is paid or cleared, or that delivery has begun, and it holds
    // no order, no count, no amount and no link. **Approved by the Product Owner on 22 November 2026, for exactly these words (OB-S1-153).** The approval is of the wording only, and holds for it as it stands. It sends
    // nothing and waives nothing: a real provider still needs the controlled window, its allow-list of numbers, its cap and its credentials (`lane-policy.ts`), and a notice that the lane suppressed while the words
    // were drafts stays suppressed (approving later does not send what was held).
    kind: 'INTAKE_COMPLETED_SENDER',
    version: 2,
    title: null,
    wording: 'Melarc: our hub has finished checking in pickup {code}.',
    placeholders: ['code'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-22',
    approvedDigest: '1729bee0dab85c55d527c17b6caf141d7a17e72a74f4f30e2398a965af7e5b3f',
  },
  {
    // The registered vendor's feed entry for the same fact, in the same words, **approved by the Product Owner on 22 November 2026, for exactly these words (OB-S1-153)**. It promises no link to a summary: the vendor
    // reaches the summary of its closed intake by the intake's identifier, which the entry (whose subject is the pickup request) does not carry. "View pickup summary" is built with the vendor's screens in SLICE-015
    // and checks ownership again when the vendor opens it (OB-S1-160); the words change when that link works, as a new version.
    kind: 'INTAKE_COMPLETED_VENDOR_FEED',
    version: 2,
    title: 'Hub check-in complete',
    wording: 'Our hub has finished checking in pickup {code}.',
    placeholders: ['code'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-22',
    approvedDigest: '930ab9ac820171dd78ffea2906ed0c402c91e4fbc9b09d953ac231a608699cd6',
  },
  {
    // S1.39g: DRAFT. The text to an individual sender when the price of a parcel of the pickup has changed because its delivery address moved to another service area. It names no amount, no address and no link.
    // Not approved: the lane holds it back until the Product Owner approves exactly these words (the Product Owner's brief of 27 November 2026: the wording is held).
    kind: 'ORDER_REPRICED_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
    placeholders: ['order', 'code', 'amount'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: '3b6a067cf304f14fef5b5a1fa625e6184b74ad0a72b302ff6899e9473e4ed647',
  },
  {
    // Run K: DRAFT. The text to the recipient of a parcel when what the recipient pays for its delivery has changed because the address moved to another service area. It names no amount, no address and no link, and
    // does not name the sender's side of the price. Approved on 28 November 2026 (OB-S1-173).
    kind: 'ORDER_REPRICED_RECIPIENT',
    version: 1,
    title: null,
    wording:
      'Melarc: the delivery charge for order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
    placeholders: ['order', 'code', 'amount'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: '64e8baeaa2e8ed8a3bda560aa0ace78b9619cd7f64c9705d4b86ee6617ffaf3c',
  },
  {
    // Run K: the text to the recipient of a parcel when a change of who pays moved what the recipient pays for its delivery. It names the order and the recipient's own new amount, and nothing of the sender's
    // side, the address or a link. Not approved: the lane holds it back until the Product Owner approves exactly these words (OB-S1-173).
    kind: 'ORDER_PAYER_CHANGED_RECIPIENT',
    version: 1,
    title: null,
    wording:
      'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
    placeholders: ['order', 'code', 'amount'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: '2541e089ccc82bb5047acb5ef951b1f140875edde7a6a721ad83e8f4cc57439d',
  },
  {
    // Run K: the text to the individual sender when a change of who pays moved what the sender pays for a parcel's delivery. It names the order and the sender's own new amount. Approved on 28 November 2026 (OB-S1-173).
    kind: 'ORDER_PAYER_CHANGED_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
    placeholders: ['order', 'code', 'amount'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: '764b6ad4ec4c45d1c4b37880c3d4eb232ec200e75a96afd197c94d4ad8b98f87',
  },
  {
    // Run K: the registered vendor's entry in the app for the same fact. An entry names no amount: the vendor opens the order.
    // SUPERSEDED by version 2 (D-CL10, OB-S1-181): the entry's subject is the pickup and it carries no order's reference, so it cannot say which order to open. It stays so that
    // a notification recorded under version 1 reads back as it was said.
    kind: 'ORDER_PAYER_CHANGED_VENDOR_FEED',
    version: 1,
    title: 'What you pay has changed',
    wording:
      'What you pay for a parcel of your pickup {code} has changed. Open the order to see the amount.',
    placeholders: ['code'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: '4d5ff5cf25f517659dd2cc5e3db409acccd9632c6d9bf4268de4955f637db009',
  },
  {
    // The same entry naming the pickup and not an order (D-CL10, OB-S1-181): the order's reference as a closed parameter comes with the Vendor's screens (SLICE-015), where
    // the clickable entry belongs. Approved by the Product Owner on 5 December 2026, for exactly these words.
    kind: 'ORDER_PAYER_CHANGED_VENDOR_FEED',
    version: 2,
    title: 'What you pay has changed',
    wording:
      'What you pay for a parcel of your pickup {code} has changed. Open the pickup to see the amount.',
    placeholders: ['code'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: '008ff1ecf5cbc5efbc8f80bed2b00b3065a7dc711089ed897b3aca8a117ef563',
  },
  {
    // The registered vendor's feed entry for the same fact.
    kind: 'ORDER_REPRICED_VENDOR_FEED',
    version: 1,
    title: 'A price has changed',
    wording:
      'The price of a parcel of your pickup {code} has changed because its delivery address moved to another service area.',
    placeholders: ['code'],
    // Approved by the Product Owner on 28 November 2026, for exactly these words (OB-S1-173).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-28',
    approvedDigest: 'ff766897d5923bb537819d1cc287d812dcb94abb88a39e9713e75086085b73e4',
  },
  {
    kind: 'PICKUP_CONFIRMED_SENDER',
    version: 1,
    title: null,
    wording: 'Melarc: your pickup {code} is confirmed for {date}. Please have your parcels ready.',
    placeholders: ['code', 'date'],
    // Approved by the Product Owner on 30 October 2026, for exactly these words (OQ-037).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-10-30',
    approvedDigest: '649f6799e75097c57350915c178b2f5fa4ec61d17412670ed8bc41aac7e8bd0e',
  },
  {
    kind: 'PICKUP_CONFIRMED_VENDOR_FEED',
    version: 1,
    title: 'Pickup confirmed',
    wording: 'Your pickup request {code} is confirmed for {date}.',
    placeholders: ['code', 'date'],
    // Approved by the Product Owner on 30 October 2026, for exactly these words (OQ-037).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-10-30',
    approvedDigest: 'b39cd4dd78d83e7509819ad9d8c431d25bc281312b933e5a6ae23458b822b499',
  },
  {
    kind: 'RUN_DISPATCHED_RIDER',
    version: 1,
    title: null,
    wording:
      'Melarc: your pickup run {code} for {date} is ready. Open the Melarc app to see your stops.',
    placeholders: ['code', 'date'],
    // Approved by the Product Owner on 2 November 2026, for exactly these words (OB-S1-06): the approval of wording only. It sends nothing and
    // waives nothing: a real provider still needs the controlled window, its allow-list of numbers, its cap and its credentials
    // (lane-policy.ts), and a text that the provider has not delivered is not a dispatch that failed (the dispatch commits with its envelope).
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-02',
    approvedDigest: '1846cc8b7b2e3354dbb3088d54023af692e977dd4dbae1fd2f3df92a81346b89',
  },
  {
    // S1.23: the feed entry of a skipped stop, for a registered vendor (MSC-DEC-412). The reason and the action are closed tokens that the Vendor's screens turn into words
    // (SLICE-015), and the words here are what the entry says until they do. It holds none of Ops's note. This is the entry of a skip that asks something of the vendor (the
    // action is not `NONE`); the one that asks nothing is the wording below.
    // Approved by the Product Owner on 12 November 2026 (D-A5), for exactly these words (OB-S1-06): the approval of wording only. It sends nothing and waives nothing.
    kind: 'PICKUP_SKIPPED_VENDOR_FEED',
    version: 1,
    title: 'Pickup not collected',
    wording:
      'Your pickup request {code} for {date} was not collected on this run ({reason}). What we need from you: {action}.',
    placeholders: ['code', 'date', 'reason', 'action'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: 'a1fc7435060180a064f1146d79c30bf917c495c0828fc301adab69c15c09c93f',
  },
  {
    // The same entry when the skip asks nothing of the vendor (the run was cut short, the vendor asked for it, the stop was raised in error): the first sentence of the wording
    // above, alone, so that the entry does not say "What we need from you: NONE". Chosen by the notification's own recorded action (`templateFor`); the kind, and so what Ops
    // sees in the log, is the same. Approved by the Product Owner on 12 November 2026 (D-A5) as its own wording, with its own digest.
    kind: 'PICKUP_SKIPPED_VENDOR_FEED',
    version: 1,
    title: 'Pickup not collected',
    wording: 'Your pickup request {code} for {date} was not collected on this run ({reason}).',
    placeholders: ['code', 'date', 'reason'],
    whenParameters: { action: 'NONE' },
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: 'edcb98d628ec6ad33691a7e7e55b716ebbc3f8b4168d77126bb0ab7564bad709',
  },
  {
    // S1.27: the code of the collection handshake, texted to an individual sender (pickup-collection.md): the code and the pickup it is for, nothing else, no link.
    // Approved by the Product Owner on 12 November 2026 (D-A5), for exactly these words (OB-S1-06): the approval of wording only. It sends nothing and waives nothing: a real
    // provider still needs the controlled window, its allow-list of numbers, its cap and its credentials (lane-policy.ts).
    kind: 'HANDSHAKE_CODE_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: your pickup code is {handshake_code}. Give it to the rider only when the rider asks, to complete pickup {code}.',
    placeholders: ['code', 'handshake_code'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: '4bf0cf05ebc2f2d9758f8592e17fe37bf527780b0ee3b4cd7950ba7dec69752e',
  },
  {
    // S1.27: the code of the SMS fallback, texted to the registered number of a vendor (MSC-DEC-198 fallback 1). Approved by the Product Owner on 12 November 2026 (D-A5), for
    // exactly these words (OB-S1-06): wording only, as the one above.
    kind: 'HANDSHAKE_CODE_VENDOR_NUMBER',
    version: 1,
    title: null,
    wording:
      'Melarc: the pickup code for {code} is {handshake_code}. Read it to the Melarc rider only, to complete the pickup.',
    placeholders: ['code', 'handshake_code'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: '065060cd5018c37d0bd5d50a77dd0828a1e2232405792fac1763f83259bf55fa',
  },
  {
    // S1.28: the text to an individual sender whose pickup failed (PII-safe): the request and the day it was planned for, and nothing of why, no note, no address and no link.
    // Approved by the Product Owner on 12 November 2026 (D-A5), for exactly these words (OQ-037; OB-S1-06): wording only, as the ones above.
    kind: 'PICKUP_FAILED_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: we could not complete your pickup {code} planned for {date}. We will be in touch about the next step.',
    placeholders: ['code', 'date'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: 'ce1e9e98e1ca9dc36fb6e4b523e96b4851fab4882ccf1bd3d2eca326a3f68ef4',
  },
  {
    // D-CL11 (the Product Owner's decision of 5 December 2026, OB-S1-41): the text to an individual sender whose pickup stop Ops skips. It mirrors the failure text above: the request and the day it was
    // planned for, and nothing of why (no reason, no note, no address, no link). **A DRAFT**: no real provider is given these words until the Product Owner approves exactly them (the lane holds an unapproved
    // wording back, `WORDING_NOT_APPROVED`); the capture adapter, which reaches nobody, is given them freely.
    kind: 'PICKUP_SKIPPED_SENDER',
    version: 1,
    title: null,
    wording:
      'Melarc: your pickup {code} planned for {date} will not take place as planned. We will be in touch about the next step.',
    placeholders: ['code', 'date'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    // S1.28: the registered vendor's feed entry for a failure. The category and the reason are closed tokens that the Vendor's screens turn into words (SLICE-015); the words here
    // are what the entry says until they do. It holds none of the rider's note. Approved by the Product Owner on 12 November 2026 (D-A5), for exactly these words: wording only.
    kind: 'PICKUP_FAILED_VENDOR_FEED',
    version: 1,
    title: 'Pickup not completed',
    wording:
      'Your pickup request {code} for {date} could not be completed ({category}: {reason}). Melarc will be in touch about the next step.',
    placeholders: ['code', 'date', 'category', 'reason'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: 'f43ed602028f9ee5983f5b4b3349dae8bb115bebcf57cbcac4dc1d3b7ca63d38',
  },
  {
    // S1.28: the Ops feed entry for a failure, the "Ops event" of §31.2. It holds none of the rider's note. Approved by the Product Owner on 12 November 2026 (D-A5), for exactly
    // these words: wording only.
    kind: 'PICKUP_FAILED_OPS_FEED',
    version: 1,
    title: 'Pickup failed',
    wording:
      'Pickup request {code} for {date} failed ({category}: {reason}). It waits in the decision queue.',
    placeholders: ['code', 'date', 'category', 'reason'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: '43c99a3e389d3209a12874fc174063c69c18a26dbf767264f2586f625054be14',
  },
  {
    // OB-S1-51: the Ops feed entry for a short count, so that the office is told in the system and not only by a timestamp. It holds no count (a feed entry carries tokens, and
    // the counts are on the record the shortfall list shows) and none of the rider's note. Approved by the Product Owner on 12 November 2026 (D-A5), for exactly these words:
    // wording only.
    kind: 'COLLECTION_SHORT_OPS_FEED',
    version: 1,
    title: 'Pickup counted short',
    wording:
      'Pickup request {code} for {date} was counted short at the door ({reason}). The office is asked to follow it up.',
    placeholders: ['code', 'date', 'reason'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-12',
    approvedDigest: '07b770c030f3a0a5bf45ba5eefcbcd911182d9095f57320aab04b6c085f82568',
  },
  {
    // D-D5 (Run D, Part 2): the Ops feed entry for a count ABOVE the booking, the mirror of a short count, written in the same transaction as the count. The one number it holds is how many
    // parcels over the booking were counted (`{n}`, a whole number above zero: `parametersOf` and the table's check hold the shape); it holds none of the rider's note. Approved by the
    // Product Owner on 16 November 2026, for exactly these words and this title: wording only.
    kind: 'COLLECTION_OVER_OPS_FEED',
    version: 1,
    title: 'Pickup counted over',
    wording: 'Pickup request {code} for {date} was counted {n} over the booking ({reason}).',
    placeholders: ['code', 'date', 'n', 'reason'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-11-16',
    approvedDigest: 'c1bfcb12d2a9112df7354269441253bd57b90b095c3ff7ba18087f18b3a86185',
  },
  {
    // SLICE-008, S8.23: the text to the vendor's business phone when a held parcel of its is escalated to a manual claims and security hold (the Product Owner's decision of 3 December 2026). It names the order and
    // says only that the office has approved an exception for it: no reason, no grounds, no word of a suspension, no name and no link. Approved by the Product Owner on 6 December 2026, as written (D-08-04).
    kind: 'HELD_PARCEL_ESCALATED_VENDOR_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: our office has approved an exception for order {order}, which is held at our hub. Please contact us about it.',
    placeholders: ['order'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-06',
    approvedDigest: 'a3a19fcf4f2457539fc84b7525fe686744a05f825e53b5bc12d612dd3c9212b1',
  },
  {
    // SLICE-008, S8.23: the same notice by email, to the vendor's business email where no business phone is registered. The title is the subject line and carries no placeholder. Approved by the Product Owner on
    // 6 December 2026, as written (D-08-04). An email reaches a real inbox where the worker has a real email provider (Resend), the capture folder where the worker captures, and is held back
    // (`CHANNEL_NOT_AVAILABLE`) where the worker sends real texts and has no email provider (`delivery-worker-runtime.ts`).
    kind: 'HELD_PARCEL_ESCALATED_VENDOR_EMAIL',
    version: 1,
    title: 'A held parcel: exception approved',
    wording:
      'Melarc: our office has approved an exception for order {order}, which is held at our hub. Please contact us about it.',
    placeholders: ['order'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-06',
    approvedDigest: '4cd9d35e2abc2c3e176aab45d0e57da432ee91fe9ffeffa13a144df3f447d23b',
  },
  {
    // SLICE-008, S8.23: the text to the recipient of the parcel, written only where a delivery attempt had already started. It names the order and says it will not be delivered for now and that the sender has been told:
    // nothing of the vendor's account, the reason or a link. Approved by the Product Owner on 6 December 2026, as written (D-08-04).
    kind: 'HELD_PARCEL_ESCALATED_RECIPIENT',
    version: 1,
    title: null,
    wording:
      'Melarc: order {order} will not be delivered for now. It is held at our hub and the sender has been told.',
    placeholders: ['order'],
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-06',
    approvedDigest: '239d11e010a9c19b1c26a1a839a2c00857ae38352bca010b8bea1707fed19558',
  },
  // SLICE-002, B3: DRAFT words for the notices of a held or changed parcel, for the Product Owner to approve. None carries a telephone number, a code or an internal note.
  {
    kind: 'VENDOR_DELIVERY_CHANGED_FEED',
    version: 1,
    title: 'Delivery changed',
    wording:
      'The delivery of a parcel from your pickup {code} has changed. Open it to see the new date or place.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_HELD_FEED',
    version: 1,
    title: 'Parcel held',
    wording:
      'A parcel from your pickup {code} is held at our hub because we could not reach the recipient.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_ASSISTANCE_FEED',
    version: 1,
    title: 'Help needed with a parcel',
    wording:
      'We could not reach the recipient of a parcel from your pickup {code}. Please send us another number or contact.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_ASSISTANCE_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: we cannot reach {name} about order {order}. Please send us another number or contact in your Melarc account.',
    placeholders: ['name', 'order'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_FEED',
    version: 1,
    title: 'Problem with a parcel',
    wording:
      'The recipient of a parcel from your pickup {code} raised a problem. It is held until it is resolved.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: {name} raised a problem with order {order}. It is held at our hub. Please open your Melarc account.',
    placeholders: ['name', 'order'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_PARCEL_ISSUE_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: {name} raised a problem with order {order}. It is held at our hub. Please contact us.',
    placeholders: ['name', 'order'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_FEED',
    version: 1,
    title: 'Parcel still held',
    wording:
      'A parcel from your pickup {code} is still held at our hub. Please tell us what to do.',
    placeholders: ['code'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: you have parcels still held at our hub. Please tell us what to do for each in your Melarc account.',
    placeholders: [],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_HOLD_REMINDER_SMS',
    version: 1,
    title: null,
    wording: 'Melarc: order {order} for {name} is still held at our hub. Please contact us.',
    placeholders: ['order', 'name'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_HELP_REQUIRED_SMS',
    version: 1,
    title: null,
    wording:
      'Melarc: we cannot reach {name} about order {order}. Please contact us with another number.',
    placeholders: ['name', 'order'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  // SLICE-002, B3, version 2 (the Batch 6 review's proposed words, 16 December 2026): DRAFTS. Each names the order's reference and a safe form of the recipient's name, says one issue and asks one thing, from
  // the parcel's own facts (`contact-words.ts`). Version 1 is superseded; none of either version is approved.
  {
    kind: 'VENDOR_DELIVERY_CHANGED_FEED',
    version: 2,
    title: 'Delivery changed',
    wording:
      'Order {order} for {name} has been updated. {change} Open the order to see the latest delivery details.',
    placeholders: ['order', 'name', 'change'],
    phrases: boundPhrases('name', 'change'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_DELIVERY_CHANGED_FEED',
    version: 2,
    title: 'Delivery changed',
    wording:
      'Order {order} for {name} has been updated. {change} {place} Open the order to see the latest delivery details.',
    placeholders: ['order', 'name', 'change', 'place'],
    phrases: boundPhrases('name', 'change', 'place'),
    whenParameters: { change: 'BOTH' },
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_DELIVERY_CHANGED_FEED',
    version: 2,
    title: 'Delivery changed',
    wording:
      'Order {order} for {name} has been updated. Open the order to see the latest delivery details.',
    placeholders: ['order', 'name'],
    phrases: boundPhrases('name'),
    whenParameters: { change: 'NONE' },
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_HELD_FEED',
    version: 2,
    title: 'Parcel held',
    wording:
      "We could not reach {name}, so order {order} stayed at the hub. We'll try calling again on {next_date}.",
    placeholders: ['name', 'order', 'next_date'],
    phrases: boundPhrases('name'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_HELD_FEED',
    version: 2,
    title: 'Parcel held',
    wording: 'We could not reach {name}, so order {order} stayed at the hub.',
    placeholders: ['name', 'order'],
    phrases: boundPhrases('name'),
    whenParameters: { date: 'UNKNOWN' },
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_ASSISTANCE_FEED',
    version: 2,
    title: 'Help needed with a parcel',
    wording:
      'We could not reach {name} on two delivery days. Please open order {order} and send a working number or another contact.',
    placeholders: ['name', 'order'],
    phrases: boundPhrases('name'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_ASSISTANCE_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc could not reach {name} for order {order}. Please send another contact through your Melarc account or contact our team.',
    placeholders: ['name', 'order'],
    phrases: boundPhrases('name'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_FEED',
    version: 2,
    title: 'Problem with a parcel',
    wording: 'Order {order} for {name} is on hold. {issue} {action}',
    placeholders: ['order', 'name', 'issue', 'action'],
    phrases: boundPhrases('name', 'issue', 'action'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_PARCEL_ISSUE_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc has put order {order} for {name} on hold. {issue} Please open the order in your Melarc account.',
    placeholders: ['order', 'name', 'issue'],
    phrases: boundPhrases('name', 'issue'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_PARCEL_ISSUE_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc has put order {order} for {name} on hold. {issue} Please call or WhatsApp Melarc about this order.',
    placeholders: ['order', 'name', 'issue'],
    phrases: boundPhrases('name', 'issue'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_FEED',
    version: 2,
    title: 'Parcel still held',
    wording:
      'Order {order} for {name} is still on hold. {action} Our team will review it on {review_date}.',
    placeholders: ['order', 'name', 'action', 'review_date'],
    phrases: boundPhrases('name', 'action'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_FEED',
    version: 2,
    title: 'Parcel still held',
    wording: 'Order {order} for {name} is still on hold. {action}',
    placeholders: ['order', 'name', 'action'],
    phrases: boundPhrases('name', 'action'),
    whenParameters: { review: 'UNKNOWN' },
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'VENDOR_HOLD_REMINDER_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc is waiting for your instructions. Please open your Melarc account and review the orders on hold.',
    placeholders: [],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_HOLD_REMINDER_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc is still holding order {order} for {name}. Please call or WhatsApp Melarc with your instructions.',
    placeholders: ['order', 'name'],
    phrases: boundPhrases('name'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    kind: 'SENDER_HELP_REQUIRED_SMS',
    version: 2,
    title: null,
    wording:
      'Melarc could not reach {name} for order {order}. Please call or WhatsApp Melarc with another contact.',
    placeholders: ['name', 'order'],
    phrases: boundPhrases('name'),
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    // SLICE-002, B8 (R5 section 5.3): the delivery-morning SMS. A DRAFT on the owner's illustration: no real provider is asked until these exact words and phrases are approved. No payment method, number,
    // code or link; the amount is the recipient's own, or the words say none is due.
    kind: 'DELIVERY_MORNING_RECIPIENT',
    version: 1,
    title: null,
    wording:
      'Melarc Logistics plans to deliver parcel {order} today. {fee} Please expect a call from your rider.',
    placeholders: ['order', 'fee'],
    phrases: {
      'fee.DUE': 'Delivery fee due from you is',
      'fee.NONE': 'No delivery fee is due.',
    },
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
  {
    // SLICE-002, B8 (D-02-52): the optional heads-up of a batch day. A DRAFT; its legal basis (OQ-028) is a go-live gate besides its approval.
    kind: 'RECIPIENT_HEADS_UP',
    version: 1,
    title: null,
    wording:
      'Melarc Logistics has received your parcel {order} for {zone}. Delivery is scheduled for {date}.',
    placeholders: ['order', 'zone', 'date'],
    approvedBy: null,
    approvedOn: null,
    approvedDigest: null,
  },
];

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

/** The ordinary wording of a kind at a version: the one that is not for a particular value of a parameter. */
export function templateOf(kind: string, version: number): Template | undefined {
  return TEMPLATES.find(
    (template) =>
      template.kind === kind &&
      template.version === version &&
      template.whenParameters === undefined,
  );
}

/**
 * The words of one notification: its kind's second wording if the parameters the notification recorded are the ones that wording is for, else the ordinary one. The notification
 * records its kind, its version and its parameters (and nothing of the words), so this is what reads back what it said. The lane renders a text message with `templateOf` alone, so
 * no text message has a second wording (`message-list.test.ts` holds that); a feed entry is rendered by whoever shows it (the Vendor's feed, SLICE-015), and chooses with this.
 */
export function templateFor(
  kind: string,
  version: number,
  parameters: Readonly<Record<string, string>>,
): Template | undefined {
  const second = TEMPLATES.find(
    (template) =>
      template.kind === kind &&
      template.version === version &&
      template.whenParameters !== undefined &&
      Object.entries(template.whenParameters).every(([name, value]) => parameters[name] === value),
  );
  return second ?? templateOf(kind, version);
}

/**
 * The digest of the words of a template (kind, version, title, wording and placeholders, the case a second wording is for and the fixed phrases it may be filled with): what an approval is bound to. A wording
 * that is for no particular case and binds no phrase adds nothing to the digest, so the digests of the approvals made before still hold.
 */
export function wordingDigest(
  template: Pick<
    Template,
    'kind' | 'version' | 'title' | 'wording' | 'placeholders' | 'whenParameters' | 'phrases'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        template.kind,
        template.version,
        template.title,
        template.wording,
        template.placeholders,
        ...(template.whenParameters === undefined
          ? []
          : [Object.entries(template.whenParameters).toSorted()]),
        ...(template.phrases === undefined
          ? []
          : [['phrases', Object.entries(template.phrases).toSorted()]]),
      ]),
    )
    .digest('hex');
}

/**
 * Whether the Product Owner has approved these very words: the approver, the day and the digest are recorded, and the digest is that of
 * the wording as it is now. Words edited after their approval are a draft again.
 */
export function isApproved(template: Template): boolean {
  return (
    template.approvedBy !== null &&
    template.approvedOn !== null &&
    template.approvedDigest === wordingDigest(template)
  );
}

const MAX_VALUE_LENGTH = 64;
/** Printable ASCII, no line break and no control character. */
const PLAIN_VALUE = /^[\x20-\x7e]+$/;
/** A value that could turn into a link or a lookalike: a scheme, a host-like word, a path. */
const LINK_LIKE = /(?:https?:|www\.|\/\/|\.[a-z]{2,}\/)/i;

/**
 * The words with their values in. Every placeholder of the wording must be named by the template and given a value, and a value that is
 * long, is not plain text, or looks like a link is refused: a template is rendered into a message that is texted to a person.
 */
export function render(template: Template, values: Readonly<Record<string, string>>): string {
  const used = [...template.wording.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1] ?? '');
  for (const name of used) {
    if (!template.placeholders.includes(name)) {
      throw new TemplateError(
        `The wording of ${template.kind} uses a placeholder it does not name.`,
      );
    }
  }
  for (const name of Object.keys(values)) {
    if (!template.placeholders.includes(name)) {
      throw new TemplateError(`${template.kind} has no placeholder called ${name}.`);
    }
  }
  return template.wording.replace(/\{([a-z_]+)\}/g, (_whole, name: string) => {
    const value = values[name];
    if (value === undefined) {
      throw new TemplateError(`${template.kind} needs a value for ${name}.`);
    }
    if (value.length > MAX_VALUE_LENGTH || !PLAIN_VALUE.test(value) || LINK_LIKE.test(value)) {
      throw new TemplateError(`The value for ${name} cannot go into a message.`);
    }
    return value;
  });
}

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * A whole number of pesewas as the cedis a text says, in plain ASCII (`GHS 45.00`, never the cedi sign, which would turn a text of the GSM alphabet into the 70-character kind). **The one amount a text may say**: the
 * recipient's own portion in the recipient's own notice of a price that changed (Run K, the Product Owner's approval of 28 November 2026); no other kind names an amount, and the placeholder `amount` is offered to none.
 */
export function spokenAmount(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0 || minor > 999_999_999) {
    throw new TemplateError('An amount that cannot be said is not put into a message.');
  }
  return `GHS ${String(Math.trunc(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;
}

/** `2026-11-03` as `Tuesday 3 November`: a date of the hub's calendar, written without a time zone or the year of the current one. */
export function spokenDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) throw new TemplateError('A service date is YYYY-MM-DD.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) {
    throw new TemplateError('A service date must be a real date.');
  }
  return `${WEEKDAYS[at.getUTCDay()] ?? ''} ${String(day)} ${MONTHS[month - 1] ?? ''}`;
}
