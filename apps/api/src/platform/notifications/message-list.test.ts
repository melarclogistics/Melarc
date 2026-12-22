import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ESCALATION_NOTICE_EVENTS,
  MESSAGES,
  PARTY_NOTICE_EVENTS,
  PLANNED_MESSAGES,
  messageApplies,
  messageOfKind,
  messageStillTrue,
  messagesFor,
  parametersOf,
  type MessageDefinition,
  type PickupManifestFacts,
  type PickupRequestFacts,
} from './message-list.js';
import { NOTIFICATION_AUDIENCES, OUTBOX_AGGREGATE_TYPES } from './notification-vocabulary.js';
import {
  TEMPLATES,
  TemplateError,
  isApproved,
  render,
  spokenDate,
  templateFor,
  templateOf,
  wordingDigest,
  type Template,
} from './templates.js';

/** A wording's name: its kind, its version and, for a second wording, the case it is for. */
const keyOfTemplate = (template: Template): string =>
  `${template.kind}@${String(template.version)}${
    template.whenParameters === undefined
      ? ''
      : `[${Object.entries(template.whenParameters)
          .map(([name, value]) => `${name}=${value}`)
          .join(',')}]`
  }`;

const SPECIFICATION = resolve(
  import.meta.dirname,
  '../../../../../PROJECT_MASTER_SPECIFICATION.md',
);

/** The rows of §31.2 "Source-identified notification events", read from the document that owns them. */
function specificationRows(): string[] {
  const text = readFileSync(SPECIFICATION, 'utf8');
  const start = text.indexOf('## 31.2 ');
  const end = text.indexOf('## 31.3 ', start);
  if (start === -1 || end === -1)
    throw new Error('PROJECT_MASTER_SPECIFICATION.md §31.2 was not found');
  return text
    .slice(start, end)
    .split('\n')
    .filter(
      (line) => line.startsWith('| ') && !line.startsWith('| Event') && !line.startsWith('|---'),
    )
    .map((line) => (line.split('|')[1] ?? '').trim());
}

/**
 * What each row of §31.2 comes to in this build: the kinds that answer it, or why none does. A row of the document with no entry here
 * fails the test, and so does an entry for a row the document no longer has.
 */
const COVERAGE: Readonly<Record<string, readonly string[] | 'a later slice'>> = {
  'Pickup request confirmed/declined': [
    'PICKUP_CONFIRMED_SENDER',
    'PICKUP_CONFIRMED_VENDOR_FEED',
    'PICKUP_DECLINED_SENDER',
    'PICKUP_DECLINED_VENDOR_FEED',
  ],
  'Pickup run dispatched': ['RUN_DISPATCHED_RIDER', 'RUN_REASSIGNED_RIDER'],
  'Collection completion/handshake': ['HANDSHAKE_CODE_SENDER', 'HANDSHAKE_CODE_VENDOR_NUMBER'],
  'Pickup failure': ['PICKUP_FAILED_SENDER', 'PICKUP_FAILED_VENDOR_FEED', 'PICKUP_FAILED_OPS_FEED'],
  // Added to §31.2 on 12 November 2026 (OB-S1-51) for an event the acceptance criterion already signed: AC-SLICE-001-21, "an office notification is raised at that moment".
  'Pickup counted short (MSC-DEC-194)': ['COLLECTION_SHORT_OPS_FEED'],
  // Added to §31.2 on 16 November 2026 (D-D5): the mirror of a short count, a count above the booking, which the office is told of in the system in the same transaction.
  'Pickup counted over (D-D5)': ['COLLECTION_OVER_OPS_FEED'],
  // Added to §31.2 on 2 November 2026 (S1.23) for an event the contract already signed: MSC-DEC-412, "the Vendor is notified, always".
  // The individual sender's text was added on 12 December 2026 (D-CL11, OB-S1-41): a skipped pickup of an individual sender is no longer left without a word.
  'Pickup stop skipped by Ops (MSC-DEC-412)': [
    'PICKUP_SKIPPED_VENDOR_FEED',
    'PICKUP_SKIPPED_SENDER',
  ],
  'Failure escalation': ['PICKUP_FAILURE_ESCALATED_OPS_FEED'],
  // No message (D-CL18, 5 December 2026): the receiving queue (`listReceivingRuns`, with its counter `HUB_RECEIVING_RUNS_WAITING`) is the notice of a hub handover, as the row says.
  'Hub handover submitted': [],
  'Intake completed': ['INTAKE_COMPLETED_SENDER', 'INTAKE_COMPLETED_VENDOR_FEED'],
  // Added to §31.2 on 27 November 2026 (S1.39g): the notice of a repricing, whose wording is held until the Product Owner approves it.
  'Repricing (S1.39g, `MSC-DEC-207`)': [
    'ORDER_REPRICED_SENDER',
    'ORDER_REPRICED_RECIPIENT',
    'ORDER_REPRICED_VENDOR_FEED',
  ],
  // Added to §31.2 on 28 November 2026 (Run K): the recipient is told when an approved payer correction moves what the recipient pays.
  'Payer correction (S1.39, Run K)': [
    'ORDER_PAYER_CHANGED_SENDER',
    'ORDER_PAYER_CHANGED_VENDOR_FEED',
    'ORDER_PAYER_CHANGED_RECIPIENT',
  ],
  // Added to §31.2 on 16 December 2026 (SLICE-002, B3 and the Batch 5 corrections): the sender of a held parcel, and of a changed date or place.
  'Delivery contact exception': [
    'VENDOR_PARCEL_HELD_FEED',
    'VENDOR_ASSISTANCE_FEED',
    'VENDOR_ASSISTANCE_SMS',
    'VENDOR_PARCEL_ISSUE_FEED',
    'VENDOR_PARCEL_ISSUE_SMS',
    'SENDER_PARCEL_ISSUE_SMS',
    'VENDOR_HOLD_REMINDER_FEED',
    'VENDOR_HOLD_REMINDER_SMS',
    'SENDER_HOLD_REMINDER_SMS',
    'SENDER_HELP_REQUIRED_SMS',
  ],
  'Delivery date or place changed': ['VENDOR_DELIVERY_CHANGED_FEED'],
  // Added to §31.2 on 3 December 2026 (SLICE-008, S8.23): the vendor's business contact (by text, or by email where no phone is registered) and, where a delivery attempt had already started, the recipient, are told of an escalation.
  'Held-parcel escalation (SLICE-008, S8.23)': [
    'HELD_PARCEL_ESCALATED_VENDOR_SMS',
    'HELD_PARCEL_ESCALATED_VENDOR_EMAIL',
    'HELD_PARCEL_ESCALATED_RECIPIENT',
  ],
  'Recipient heads-up': ['RECIPIENT_HEADS_UP'],
  // Added to §31.2 on 17 December 2026 (SLICE-002, B8).
  'Delivery morning (SLICE-002)': ['DELIVERY_MORNING_RECIPIENT'],
  'Delivery run dispatched': ['DELIVERY_RUN_DISPATCHED_RIDER'],
  // The delivery journey is not SLICE-001's: its messages are designed with the slices that build the journey.
  'Courier handoff': 'a later slice',
  'Pickup confirmation; received/itemized; out for delivery; delivered; failed attempt; return started/completed':
    ['PICKUP_CONFIRMED_SENDER'],
};

const facts = (over: Partial<PickupRequestFacts> = {}): PickupRequestFacts => ({
  id: '5d1c8c1e-0000-4000-8000-000000000001',
  code: 'ACC-PR-ABC123',
  state: 'CONFIRMED',
  responsibleHubId: '5eed0100-0000-4000-8000-000000000001',
  vendorOrganizationId: null,
  adHocSenderId: '5d1c8c1e-0000-4000-8000-0000000000aa',
  scheduledServiceDate: '2026-11-03',
  attemptNumber: 1,
  ...over,
});

const manifestFacts = (over: Partial<PickupManifestFacts> = {}): PickupManifestFacts => ({
  id: '5d1c8c1e-0000-4000-8000-000000000002',
  code: 'ACC-MF-ABC123',
  state: 'DISPATCHED',
  responsibleHubId: '5eed0100-0000-4000-8000-000000000001',
  serviceDate: '2026-11-03',
  assignedRiderId: '5d1c8c1e-0000-4000-8000-0000000000bb',
  ...over,
});

/** Whether a message is for a request's audience, asked as the lane asks it (by the kind of record the facts are of). */
const appliesToRequest = (
  message: MessageDefinition | undefined,
  over: Partial<PickupRequestFacts>,
) =>
  message !== undefined && messageApplies(message, { type: 'PICKUP_REQUEST', facts: facts(over) });
const stillTrueOfRequest = (
  message: MessageDefinition | undefined,
  over: Partial<PickupRequestFacts>,
) =>
  message !== undefined &&
  messageStillTrue(message, { type: 'PICKUP_REQUEST', facts: facts(over) });
const appliesToRun = (message: MessageDefinition | undefined, over: Partial<PickupManifestFacts>) =>
  message !== undefined &&
  messageApplies(message, { type: 'PICKUP_MANIFEST', facts: manifestFacts(over) });
const stillTrueOfRun = (
  message: MessageDefinition | undefined,
  over: Partial<PickupManifestFacts>,
) =>
  message !== undefined &&
  messageStillTrue(message, { type: 'PICKUP_MANIFEST', facts: manifestFacts(over) });

describe('the list of messages, against the specification (§31.1 and §31.2)', () => {
  // Break caught: a row of the specification's table that nobody answered, or an answer to a row that is gone.
  it('answers every row of §31.2 and no row the document does not have', () => {
    const rows = specificationRows();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.toSorted()).toEqual(Object.keys(COVERAGE).toSorted());
  });

  // Break caught: a kind named in the coverage that the list does not hold, which the specification's row would then lack.
  it('holds every kind the coverage names, wired or planned', () => {
    const known = new Set([...MESSAGES, ...PLANNED_MESSAGES].map((message) => message.kind));
    for (const [row, answer] of Object.entries(COVERAGE)) {
      if (answer === 'a later slice') continue;
      for (const kind of answer) expect(known.has(kind), `${row}: ${kind}`).toBe(true);
    }
  });

  // Break caught: a message that no row of the specification asks for, which the owner never decided to send.
  it('holds no message that the coverage does not name', () => {
    const named = new Set(
      Object.values(COVERAGE).flatMap((answer) => (answer === 'a later slice' ? [] : answer)),
    );
    for (const message of [...MESSAGES, ...PLANNED_MESSAGES]) {
      expect(named.has(message.kind), message.kind).toBe(true);
    }
  });

  it('cites the specification for every message', () => {
    for (const message of [...MESSAGES, ...PLANNED_MESSAGES]) {
      expect(message.source, message.kind).toMatch(/PROJECT_MASTER_SPECIFICATION\.md §31/);
    }
  });

  // Break caught: two messages with one name, which the notification table's key could not tell apart.
  it('names each message once, in capitals, and a planned one is not a wired one', () => {
    const kinds = [...MESSAGES, ...PLANNED_MESSAGES].map((message) => message.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const kind of kinds) expect(kind).toMatch(/^[A-Z][A-Z0-9_]{2,63}$/);
  });

  // Break caught: an audience the table would refuse, found only when the first message of it is written.
  it('uses audiences and aggregates the table allows', () => {
    for (const message of [...MESSAGES, ...PLANNED_MESSAGES]) {
      expect(NOTIFICATION_AUDIENCES, message.kind).toContain(message.audience);
    }
    for (const message of MESSAGES) expect(OUTBOX_AGGREGATE_TYPES).toContain(message.aggregateType);
  });

  // Break caught: a feed audience over the text channel, or a person over the feed, which no screen or provider could serve. The vendor's business contact is the one audience that may be reached by a text or by an
  // email (SLICE-008, S8.23), whichever the vendor registered.
  it('sends a person a text (a vendor’s business contact, a text or an email) and puts the rest in a feed', () => {
    for (const message of [...MESSAGES, ...PLANNED_MESSAGES]) {
      const feed = message.audience === 'VENDOR_FEED' || message.audience === 'OPS_FEED';
      if (message.audience === 'VENDOR_CONTACT') {
        expect(['SMS', 'EMAIL'], message.kind).toContain(message.channel);
      } else {
        expect(message.channel, message.kind).toBe(feed ? 'FEED' : 'SMS');
      }
    }
  });
});

describe('what the wired messages decide', () => {
  it('finds the messages of an event, in order, and none for an event it does not know', () => {
    expect(messagesFor('pickup.request.confirmed').map((message) => message.kind)).toEqual([
      'PICKUP_CONFIRMED_SENDER',
      'PICKUP_CONFIRMED_VENDOR_FEED',
    ]);
    expect(messagesFor('pickup.request.declined')).toEqual([]);
    expect(messagesFor('something.else')).toEqual([]);
    expect(messageOfKind('PICKUP_CONFIRMED_SENDER')?.audience).toBe('AD_HOC_SENDER');
    expect(messageOfKind('NOT_A_KIND')).toBeUndefined();
  });

  // Break caught: a text sent to a vendor's request, which has no ad-hoc sender, or a feed entry written for a walk-in.
  it('texts the ad-hoc sender of a request and writes the feed of a registered vendor, and neither for the other', () => {
    const sender = messageOfKind('PICKUP_CONFIRMED_SENDER');
    const feed = messageOfKind('PICKUP_CONFIRMED_VENDOR_FEED');
    expect(appliesToRequest(sender, {})).toBe(true);
    expect(appliesToRequest(sender, { adHocSenderId: null, vendorOrganizationId: 'v' })).toBe(
      false,
    );
    expect(appliesToRequest(feed, {})).toBe(false);
    expect(appliesToRequest(feed, { adHocSenderId: null, vendorOrganizationId: 'v' })).toBe(true);
  });

  // Break caught: a confirmation texted after the request was cancelled or declined, which says what is no longer so.
  it('says "confirmed" only while the request stands confirmed', () => {
    const sender = messageOfKind('PICKUP_CONFIRMED_SENDER');
    expect(stillTrueOfRequest(sender, { state: 'CONFIRMED' })).toBe(true);
    for (const state of ['PENDING', 'CANCELLED', 'DECLINED']) {
      expect(stillTrueOfRequest(sender, { state }), state).toBe(false);
    }
  });

  // Break caught (S1.21): the rider's text raised from the wrong event or the wrong record, sent to a run nobody was given, or sent to a
  // person for facts of another kind of record (a message about a run asked of a request's facts would be true of everything).
  it('texts the rider of a dispatched run, once, and nobody for a run that has none', () => {
    const run = messageOfKind('RUN_DISPATCHED_RIDER');
    expect(messagesFor('pickup.manifest.dispatched').map((message) => message.kind)).toEqual([
      'RUN_DISPATCHED_RIDER',
    ]);
    expect(run).toMatchObject({
      event: 'pickup.manifest.dispatched',
      aggregateType: 'PICKUP_MANIFEST',
      audience: 'RIDER',
      channel: 'SMS',
    });
    expect(appliesToRun(run, {})).toBe(true);
    expect(appliesToRun(run, { assignedRiderId: null })).toBe(false);
    // Facts of a request are not a run's: the same message asked of them is never true.
    expect(
      run !== undefined && messageApplies(run, { type: 'PICKUP_REQUEST', facts: facts() }),
    ).toBe(false);
    expect(
      run !== undefined && messageStillTrue(run, { type: 'PICKUP_REQUEST', facts: facts() }),
    ).toBe(false);
  });

  // Break caught: a text that says "your run is ready" after the run was started, cancelled or completed.
  it('says a run is ready only while it stands dispatched', () => {
    const run = messageOfKind('RUN_DISPATCHED_RIDER');
    expect(stillTrueOfRun(run, { state: 'DISPATCHED' })).toBe(true);
    for (const state of ['DRAFT', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']) {
      expect(stillTrueOfRun(run, { state }), state).toBe(false);
    }
  });

  it('lets a text go stale in hours and a feed entry stay for months', () => {
    for (const message of MESSAGES) {
      expect(message.timeToLiveMs, message.kind).toBeGreaterThan(0);
      if (message.channel === 'SMS')
        expect(message.timeToLiveMs, message.kind).toBeLessThanOrEqual(24 * 60 * 60_000);
    }
  });
});

describe('the wording', () => {
  it('has the words of every wired message, at the version the list names, and no words for a message the list lacks', () => {
    for (const message of MESSAGES) {
      expect(templateOf(message.kind, message.templateVersion), message.kind).toBeDefined();
    }
    for (const template of TEMPLATES) {
      const message = messageOfKind(template.kind);
      expect(message, template.kind).toBeDefined();
      expect(template.version).toBeLessThanOrEqual(message?.templateVersion ?? 0);
    }
  });

  // Break caught: a title on a text or none on a feed entry or an email (the title of an email is its subject line).
  it('titles a feed entry and an email, and no text message', () => {
    for (const template of TEMPLATES) {
      const channel = messageOfKind(template.kind)?.channel;
      expect(template.title !== null, template.kind).toBe(
        channel === 'FEED' || channel === 'EMAIL',
      );
    }
  });

  // Break caught: an approval half recorded, which the real-provider gate would read as either answer.
  it('records an approval as who, when and which words, or as none of them', () => {
    for (const template of TEMPLATES) {
      expect(template.approvedBy === null, template.kind).toBe(template.approvedOn === null);
      expect(template.approvedBy === null, template.kind).toBe(template.approvedDigest === null);
      expect(isApproved(template), template.kind).toBe(template.approvedBy !== null);
    }
  });

  // Break caught (the review of 20 November 2026, finding 1): words that say more than the act that raises them. The same envelope is written by a close with every order and by a close with the
  // approved exception, so the words say that the hub has finished checking in the pickup and nothing that the second makes untrue (that each parcel has an order, that anything is paid or cleared, that
  // delivery has begun) and promise no link or summary that the entry cannot lead to.
  it('says of the completion of an intake that the hub has finished checking in the pickup, and nothing that a close with an exception makes untrue', () => {
    for (const kind of ['INTAKE_COMPLETED_SENDER', 'INTAKE_COMPLETED_VENDOR_FEED']) {
      const template = templateOf(kind, messageOfKind(kind)?.templateVersion ?? 0);
      expect(template, kind).toBeDefined();
      const words = `${template?.title ?? ''} ${template?.wording ?? ''}`;
      expect(words, kind).toMatch(/finished checking in pickup \{code\}\./);
      expect(words, kind).not.toMatch(
        /\b(orders?|parcels?|listed|delivery|delivered|paid|payment|cleared|summary|link)\b/i,
      );
      expect(template?.placeholders, kind).toEqual(['code']);
    }
  });

  // Break caught: a wording approved in code without the owner's word, or approved words that were edited. The Product Owner approved the first
  // two, exactly as they stand, on 30 October 2026 (OQ-037), the rider's run text on 2 November 2026 (OB-S1-06), and on 12 November 2026 (D-A5) the seven drafts that stood in
  // this file (the skipped stop's feed entry, the two texts of the handshake code, the three entries and the text of a failure, the office's entry for a short count) and, as
  // its own wording, the skipped stop's entry for an action of NONE; another approval is a decision of theirs, and is recorded with its date in the same change as this list.
  // Each approval is pinned to the words and to the digest of the words, so that an edit that kept the approval would fail here as well as in `isApproved`.
  it('holds approved exactly the wording the Product Owner approved, on the days they approved it', () => {
    const APPROVED: Record<string, { on: string; digest: string; wording: string }> = {
      'PICKUP_CONFIRMED_SENDER@1': {
        on: '2026-10-30',
        digest: '649f6799e75097c57350915c178b2f5fa4ec61d17412670ed8bc41aac7e8bd0e',
        wording:
          'Melarc: your pickup {code} is confirmed for {date}. Please have your parcels ready.',
      },
      'PICKUP_CONFIRMED_VENDOR_FEED@1': {
        on: '2026-10-30',
        digest: 'b39cd4dd78d83e7509819ad9d8c431d25bc281312b933e5a6ae23458b822b499',
        wording: 'Your pickup request {code} is confirmed for {date}.',
      },
      'RUN_DISPATCHED_RIDER@1': {
        on: '2026-11-02',
        digest: '1846cc8b7b2e3354dbb3088d54023af692e977dd4dbae1fd2f3df92a81346b89',
        wording:
          'Melarc: your pickup run {code} for {date} is ready. Open the Melarc app to see your stops.',
      },
      'PICKUP_SKIPPED_VENDOR_FEED@1': {
        on: '2026-11-12',
        digest: 'a1fc7435060180a064f1146d79c30bf917c495c0828fc301adab69c15c09c93f',
        wording:
          'Your pickup request {code} for {date} was not collected on this run ({reason}). What we need from you: {action}.',
      },
      'PICKUP_SKIPPED_VENDOR_FEED@1[action=NONE]': {
        on: '2026-11-12',
        digest: 'edcb98d628ec6ad33691a7e7e55b716ebbc3f8b4168d77126bb0ab7564bad709',
        wording: 'Your pickup request {code} for {date} was not collected on this run ({reason}).',
      },
      'HANDSHAKE_CODE_SENDER@1': {
        on: '2026-11-12',
        digest: '4bf0cf05ebc2f2d9758f8592e17fe37bf527780b0ee3b4cd7950ba7dec69752e',
        wording:
          'Melarc: your pickup code is {handshake_code}. Give it to the rider only when the rider asks, to complete pickup {code}.',
      },
      'HANDSHAKE_CODE_VENDOR_NUMBER@1': {
        on: '2026-11-12',
        digest: '065060cd5018c37d0bd5d50a77dd0828a1e2232405792fac1763f83259bf55fa',
        wording:
          'Melarc: the pickup code for {code} is {handshake_code}. Read it to the Melarc rider only, to complete the pickup.',
      },
      'PICKUP_FAILED_SENDER@1': {
        on: '2026-11-12',
        digest: 'ce1e9e98e1ca9dc36fb6e4b523e96b4851fab4882ccf1bd3d2eca326a3f68ef4',
        wording:
          'Melarc: we could not complete your pickup {code} planned for {date}. We will be in touch about the next step.',
      },
      'PICKUP_FAILED_VENDOR_FEED@1': {
        on: '2026-11-12',
        digest: 'f43ed602028f9ee5983f5b4b3349dae8bb115bebcf57cbcac4dc1d3b7ca63d38',
        wording:
          'Your pickup request {code} for {date} could not be completed ({category}: {reason}). Melarc will be in touch about the next step.',
      },
      'PICKUP_FAILED_OPS_FEED@1': {
        on: '2026-11-12',
        digest: '43c99a3e389d3209a12874fc174063c69c18a26dbf767264f2586f625054be14',
        wording:
          'Pickup request {code} for {date} failed ({category}: {reason}). It waits in the decision queue.',
      },
      'COLLECTION_SHORT_OPS_FEED@1': {
        on: '2026-11-12',
        digest: '07b770c030f3a0a5bf45ba5eefcbcd911182d9095f57320aab04b6c085f82568',
        wording:
          'Pickup request {code} for {date} was counted short at the door ({reason}). The office is asked to follow it up.',
      },
      // D-D5, approved by the Product Owner on 16 November 2026 for exactly these words and this title (the digest is that of kind, version, title, wording and placeholders).
      'COLLECTION_OVER_OPS_FEED@1': {
        on: '2026-11-16',
        digest: 'c1bfcb12d2a9112df7354269441253bd57b90b095c3ff7ba18087f18b3a86185',
        wording: 'Pickup request {code} for {date} was counted {n} over the booking ({reason}).',
      },
      // OB-S1-153, approved by the Product Owner on 22 November 2026 for exactly these words and this title: the completion of an intake, which says that the hub has finished checking in the pickup and nothing a
      // close with the exception makes untrue (the digest is that of kind, version, title, wording and placeholders).
      'INTAKE_COMPLETED_SENDER@2': {
        on: '2026-11-22',
        digest: '1729bee0dab85c55d527c17b6caf141d7a17e72a74f4f30e2398a965af7e5b3f',
        wording: 'Melarc: our hub has finished checking in pickup {code}.',
      },
      'INTAKE_COMPLETED_VENDOR_FEED@2': {
        on: '2026-11-22',
        digest: '930ab9ac820171dd78ffea2906ed0c402c91e4fbc9b09d953ac231a608699cd6',
        wording: 'Our hub has finished checking in pickup {code}.',
      },
      // The notices to the payers of a price that changed (Run K): approved on 28 November 2026 by the Product Owner, for exactly these words (OB-S1-173).
      'ORDER_REPRICED_SENDER@1': {
        on: '2026-11-28',
        digest: '3b6a067cf304f14fef5b5a1fa625e6184b74ad0a72b302ff6899e9473e4ed647',
        wording:
          'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
      },
      'ORDER_REPRICED_VENDOR_FEED@1': {
        on: '2026-11-28',
        digest: 'ff766897d5923bb537819d1cc287d812dcb94abb88a39e9713e75086085b73e4',
        wording:
          'The price of a parcel of your pickup {code} has changed because its delivery address moved to another service area.',
      },
      'ORDER_REPRICED_RECIPIENT@1': {
        on: '2026-11-28',
        digest: '64e8baeaa2e8ed8a3bda560aa0ace78b9619cd7f64c9705d4b86ee6617ffaf3c',
        wording:
          'Melarc: the delivery charge for order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
      },
      'ORDER_PAYER_CHANGED_SENDER@1': {
        on: '2026-11-28',
        digest: '764b6ad4ec4c45d1c4b37880c3d4eb232ec200e75a96afd197c94d4ad8b98f87',
        wording:
          'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
      },
      'ORDER_PAYER_CHANGED_VENDOR_FEED@1': {
        on: '2026-11-28',
        digest: '4d5ff5cf25f517659dd2cc5e3db409acccd9632c6d9bf4268de4955f637db009',
        wording:
          'What you pay for a parcel of your pickup {code} has changed. Open the order to see the amount.',
      },
      // D-CL10 (OB-S1-181), approved by the Product Owner on 5 December 2026 for exactly these words: the entry names the pickup it opens, not an order.
      'ORDER_PAYER_CHANGED_VENDOR_FEED@2': {
        on: '2026-12-05',
        digest: '008ff1ecf5cbc5efbc8f80bed2b00b3065a7dc711089ed897b3aca8a117ef563',
        wording:
          'What you pay for a parcel of your pickup {code} has changed. Open the pickup to see the amount.',
      },
      'ORDER_PAYER_CHANGED_RECIPIENT@1': {
        on: '2026-11-28',
        digest: '2541e089ccc82bb5047acb5ef951b1f140875edde7a6a721ad83e8f4cc57439d',
        wording:
          'Melarc: what you pay for delivery of order {order} (pickup {code}) is now {amount}. Please contact us if you have a question.',
      },
      // The three notices of an escalated held parcel (SLICE-008, S8.23), approved by the Product Owner on 6 December 2026 as written (D-08-04).
      'HELD_PARCEL_ESCALATED_VENDOR_SMS@1': {
        on: '2026-12-06',
        digest: 'a3a19fcf4f2457539fc84b7525fe686744a05f825e53b5bc12d612dd3c9212b1',
        wording:
          'Melarc: our office has approved an exception for order {order}, which is held at our hub. Please contact us about it.',
      },
      'HELD_PARCEL_ESCALATED_VENDOR_EMAIL@1': {
        on: '2026-12-06',
        digest: '4cd9d35e2abc2c3e176aab45d0e57da432ee91fe9ffeffa13a144df3f447d23b',
        wording:
          'Melarc: our office has approved an exception for order {order}, which is held at our hub. Please contact us about it.',
      },
      'HELD_PARCEL_ESCALATED_RECIPIENT@1': {
        on: '2026-12-06',
        digest: '239d11e010a9c19b1c26a1a839a2c00857ae38352bca010b8bea1707fed19558',
        wording:
          'Melarc: order {order} will not be delivered for now. It is held at our hub and the sender has been told.',
      },
    };
    const approved = TEMPLATES.filter(isApproved);
    expect(approved.map(keyOfTemplate).toSorted()).toEqual(Object.keys(APPROVED).toSorted());
    // The drafts are the first words of the completion of an intake (version 1, superseded by the words of 20 November 2026 and never approved: they said that each parcel was listed for delivery, which a close
    // with the exception does not say), which stay so that a notification recorded under version 1 reads back as it was said, and the text to an individual sender whose pickup Ops skips (D-CL11, 5 December
    // 2026: the owner approves its exact words before any real send). The lane holds an unapproved wording back, a text and a feed entry alike. Every other wording of the list is one the Product Owner has
    // approved (the three notices of an escalated held parcel on 6 December 2026, D-08-04). The notices of a held or changed parcel (SLICE-002, B3) are drafts awaiting that approval: version 2 (the Batch 6
    // review's proposed words) and the version 1 it supersedes.
    expect(
      TEMPLATES.filter((template) => !isApproved(template))
        .map(keyOfTemplate)
        .toSorted(),
    ).toEqual(
      [
        'INTAKE_COMPLETED_SENDER@1',
        'INTAKE_COMPLETED_VENDOR_FEED@1',
        'PICKUP_SKIPPED_SENDER@1',
        'SENDER_HELP_REQUIRED_SMS@1',
        'SENDER_HOLD_REMINDER_SMS@1',
        'SENDER_PARCEL_ISSUE_SMS@1',
        'VENDOR_ASSISTANCE_FEED@1',
        'VENDOR_ASSISTANCE_SMS@1',
        'VENDOR_DELIVERY_CHANGED_FEED@1',
        'VENDOR_HOLD_REMINDER_FEED@1',
        'VENDOR_HOLD_REMINDER_SMS@1',
        'VENDOR_PARCEL_HELD_FEED@1',
        'VENDOR_PARCEL_ISSUE_FEED@1',
        'VENDOR_PARCEL_ISSUE_SMS@1',
        'SENDER_HELP_REQUIRED_SMS@2',
        'SENDER_HOLD_REMINDER_SMS@2',
        'SENDER_PARCEL_ISSUE_SMS@2',
        'VENDOR_ASSISTANCE_FEED@2',
        'VENDOR_ASSISTANCE_SMS@2',
        'VENDOR_DELIVERY_CHANGED_FEED@2',
        'VENDOR_DELIVERY_CHANGED_FEED@2[change=BOTH]',
        'VENDOR_DELIVERY_CHANGED_FEED@2[change=NONE]',
        'VENDOR_HOLD_REMINDER_FEED@2',
        'VENDOR_HOLD_REMINDER_FEED@2[review=UNKNOWN]',
        'VENDOR_HOLD_REMINDER_SMS@2',
        'VENDOR_PARCEL_HELD_FEED@2',
        'VENDOR_PARCEL_HELD_FEED@2[date=UNKNOWN]',
        'VENDOR_PARCEL_ISSUE_FEED@2',
        'VENDOR_PARCEL_ISSUE_SMS@2',
        // SLICE-002, B8: the recipient's texts before delivery, drafts on the owner's illustrations.
        'DELIVERY_MORNING_RECIPIENT@1',
        'RECIPIENT_HEADS_UP@1',
      ].toSorted(),
    );
    for (const template of approved) {
      const held = APPROVED[keyOfTemplate(template)];
      expect(template.approvedBy, template.kind).toBe('Mathias Elorm, Product Owner');
      expect(template.approvedOn, template.kind).toBe(held?.on);
      expect(template.approvedDigest, template.kind).toBe(held?.digest);
      expect(template.wording, template.kind).toBe(held?.wording);
    }
  });

  // Break caught (D-A5): a second wording approved for one case and used for another, or approved by the digest of the ordinary wording. What a wording is for is part of what is
  // approved; a case changed after the approval is a draft again.
  it('binds the approval of a second wording to the case it is for', () => {
    const none = templateFor('PICKUP_SKIPPED_VENDOR_FEED', 1, { action: 'NONE' });
    const ordinary = templateOf('PICKUP_SKIPPED_VENDOR_FEED', 1);
    expect(none).toBeDefined();
    expect(ordinary).toBeDefined();
    if (none === undefined || ordinary === undefined) return;
    expect(none).not.toBe(ordinary);
    expect(none.approvedDigest).not.toBe(ordinary.approvedDigest);
    expect(isApproved(none)).toBe(true);
    expect(isApproved({ ...none, whenParameters: { action: 'CORRECT_PICKUP_LOCATION' } })).toBe(
      false,
    );
    expect(isApproved({ ...none, whenParameters: undefined })).toBe(false);
    expect(
      isApproved({ ...none, whenParameters: { action: 'NONE', reason: 'RUN_CUT_SHORT' } }),
    ).toBe(false);
    // A wording that is for no case adds nothing to the digest, so the approvals made before the second wording existed hold.
    const confirmed = templateOf('PICKUP_CONFIRMED_SENDER', 1);
    expect(confirmed === undefined ? false : isApproved(confirmed)).toBe(true);
  });

  // Break caught: a text message with a second wording, which the lane (it renders a text with `templateOf` alone) would never use; and a second wording of a kind the list lacks,
  // or one that is for nothing (an empty case would match every notification and replace the ordinary wording).
  it('gives a second wording to a feed entry only, for a case that names a parameter the kind carries', () => {
    const seconds = TEMPLATES.filter((template) => template.whenParameters !== undefined);
    expect(seconds.map(keyOfTemplate).toSorted()).toEqual([
      'PICKUP_SKIPPED_VENDOR_FEED@1[action=NONE]',
      'VENDOR_DELIVERY_CHANGED_FEED@2[change=BOTH]',
      'VENDOR_DELIVERY_CHANGED_FEED@2[change=NONE]',
      'VENDOR_HOLD_REMINDER_FEED@2[review=UNKNOWN]',
      'VENDOR_PARCEL_HELD_FEED@2[date=UNKNOWN]',
    ]);
    for (const second of seconds) {
      const message = messageOfKind(second.kind);
      expect(message?.channel, second.kind).toBe('FEED');
      const cases = Object.keys(second.whenParameters ?? {});
      expect(cases.length, second.kind).toBeGreaterThan(0);
      for (const name of cases) expect(message?.carries, second.kind).toContain(name);
      // Its kind still has an ordinary wording, which is what a notification of any other case reads.
      expect(templateOf(second.kind, second.version), second.kind).toBeDefined();
    }
    for (const template of TEMPLATES.filter(
      (each) => messageOfKind(each.kind)?.channel === 'SMS',
    )) {
      expect(template.whenParameters, template.kind).toBeUndefined();
    }
  });

  // Break caught (OB-S1-06): the rider's run text approved with other words, a changed placeholder, or a digest that is not of these words. The
  // words are the Product Owner's of 2 November 2026, and the approval is wording only: it sends nothing, and the real provider still needs the
  // controlled window, its allow-list and its credentials (lane-policy.ts).
  it('approves the rider’s run text for exactly the words the Product Owner gave', () => {
    const template = templateOf('RUN_DISPATCHED_RIDER', 1);
    expect(template).toBeDefined();
    if (template === undefined) return;
    expect(isApproved(template)).toBe(true);
    expect(wordingDigest(template)).toBe(template.approvedDigest);
    expect(template.placeholders).toEqual(['code', 'date']);
    expect(template.title).toBeNull();
    expect(render(template, { code: 'ACC-MF-Q92422', date: 'Wednesday 4 November' })).toBe(
      'Melarc: your pickup run ACC-MF-Q92422 for Wednesday 4 November is ready. Open the Melarc app to see your stops.',
    );
    // One word of the approved text changed is a draft again, whatever the version says.
    expect(isApproved({ ...template, wording: template.wording.replace('ready', 'waiting') })).toBe(
      false,
    );
  });

  // Break caught: a text that is not plain, carries a link, or runs past one message: each costs the owner money or trust.
  it('writes every text in plain ASCII, with no link and within one message, whatever the values', () => {
    const longest: Record<string, string> = {
      code: 'ACC-PR-ABC123',
      date: 'Wednesday 30 September',
    };
    for (const template of TEMPLATES) {
      expect(template.wording, template.kind).toMatch(/^[\x20-\x7e]+$/);
      expect(template.wording.toLowerCase(), template.kind).not.toMatch(
        /https?:|www\.|\.com|\.org|\.net/,
      );
      if (messageOfKind(template.kind)?.channel === 'SMS') {
        const values = Object.fromEntries(
          template.placeholders.map((name) => [name, longest[name] ?? 'x'.repeat(20)]),
        );
        expect(render(template, values).length, template.kind).toBeLessThanOrEqual(160);
      }
    }
  });

  it('puts the values in', () => {
    const template = templateOf('PICKUP_CONFIRMED_SENDER', 1);
    expect(template).toBeDefined();
    if (template === undefined) return;
    expect(render(template, { code: 'ACC-PR-ABC123', date: 'Tuesday 3 November' })).toBe(
      'Melarc: your pickup ACC-PR-ABC123 is confirmed for Tuesday 3 November. Please have your parcels ready.',
    );
  });

  // Break caught: a value that turns the text into something it was never approved to say.
  it.each([
    ['a link', 'see https://x.test/a'],
    ['a host', 'www.example'],
    ['a second line', 'a\nb'],
    ['a curly quote', 'it’s'],
    ['a value that is too long', 'x'.repeat(65)],
    ['nothing', ''],
  ])('refuses a value that is %s', (_what, value) => {
    const template = templateOf('PICKUP_CONFIRMED_SENDER', 1);
    if (template === undefined) throw new Error('no template');
    expect(() => render(template, { code: value, date: 'Tuesday 3 November' })).toThrow(
      TemplateError,
    );
  });

  it('refuses a value that is missing and a value nothing asked for', () => {
    const template = templateOf('PICKUP_CONFIRMED_SENDER', 1);
    if (template === undefined) throw new Error('no template');
    expect(() => render(template, { code: 'ACC-PR-ABC123' })).toThrow(TemplateError);
    expect(() => render(template, { code: 'a', date: 'b', extra: 'c' })).toThrow(TemplateError);
  });

  it('refuses a wording that uses a placeholder it does not name', () => {
    expect(() =>
      render(
        {
          kind: 'X',
          version: 1,
          title: null,
          wording: 'Hello {name}',
          placeholders: [],
          approvedBy: null,
          approvedOn: null,
          approvedDigest: null,
        },
        {},
      ),
    ).toThrow(/does not name/);
  });

  // Break caught: a half-recorded approval read as an approval, which lets a real provider send words nobody approved.
  it('counts as approved only when the approver, the day and the digest of these very words are recorded', () => {
    const base = TEMPLATES[0];
    if (base === undefined) throw new Error('no template');
    const digest = wordingDigest(base);
    const by = 'Product Owner';
    const on = '2026-10-30';
    expect(isApproved({ ...base, approvedBy: by, approvedOn: null, approvedDigest: digest })).toBe(
      false,
    );
    expect(isApproved({ ...base, approvedBy: null, approvedOn: on, approvedDigest: digest })).toBe(
      false,
    );
    expect(isApproved({ ...base, approvedBy: by, approvedOn: on, approvedDigest: null })).toBe(
      false,
    );
    expect(isApproved({ ...base, approvedBy: null, approvedOn: null, approvedDigest: null })).toBe(
      false,
    );
    expect(isApproved({ ...base, approvedBy: by, approvedOn: on, approvedDigest: digest })).toBe(
      true,
    );
  });

  // Break caught: an approval that survives an edit of the words, so that words the owner never saw go out under the owner's name.
  it('stops counting as approved when the words, the version, the title or the placeholders are edited', () => {
    const base = TEMPLATES[0];
    if (base === undefined) throw new Error('no template');
    const approved: Template = {
      ...base,
      approvedBy: 'Product Owner',
      approvedOn: '2026-10-30',
      approvedDigest: wordingDigest(base),
    };
    expect(isApproved(approved)).toBe(true);
    expect(isApproved({ ...approved, wording: `${base.wording} Thanks.` })).toBe(false);
    expect(isApproved({ ...approved, version: base.version + 1 })).toBe(false);
    expect(isApproved({ ...approved, title: 'A title' })).toBe(false);
    expect(isApproved({ ...approved, placeholders: [...base.placeholders, 'extra'] })).toBe(false);
    expect(isApproved({ ...approved, kind: 'PICKUP_CONFIRMED_OTHER' })).toBe(false);
    // The digest is of the words only: who approved them, and when, are not part of what is approved.
    const reapproved: Template = {
      ...approved,
      approvedBy: 'Someone else',
      approvedOn: '2026-11-01',
    };
    expect(wordingDigest(reapproved)).toBe(wordingDigest(base));
    expect(wordingDigest(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('writes a service date as a day, a number and a month', () => {
    expect(spokenDate('2026-11-03')).toBe('Tuesday 3 November');
    expect(spokenDate('2026-12-31')).toBe('Thursday 31 December');
    expect(spokenDate('2027-01-01')).toBe('Friday 1 January');
  });

  it.each(['2026-02-30', '2026-13-01', '03/11/2026', '', '2026-11-3'])(
    'refuses %s as a service date',
    (value) => {
      expect(() => spokenDate(value)).toThrow(TemplateError);
    },
  );
});

describe('the notice of a skipped stop (S1.23; MSC-DEC-412)', () => {
  const notice = messageOfKind('PICKUP_SKIPPED_VENDOR_FEED');

  it('is a feed entry for a registered vendor, raised by the skip and never texted', () => {
    expect(notice).toMatchObject({
      event: 'pickup.stop.skipped',
      aggregateType: 'PICKUP_REQUEST',
      audience: 'VENDOR_FEED',
      channel: 'FEED',
      carries: ['reason', 'action'],
    });
    // And the text to an individual sender (D-CL11), which the next block holds: a registered vendor's skip raises the first and an individual sender's the second, never both.
    expect(messagesFor('pickup.stop.skipped').map((each) => each.kind)).toEqual([
      'PICKUP_SKIPPED_VENDOR_FEED',
      'PICKUP_SKIPPED_SENDER',
    ]);
  });

  // Break caught: a notice for a pickup that has no vendor, or one that is withheld because the request moved on (a skip is a fact of the day,
  // whatever Ops did with the request afterwards).
  it('applies to a request with a vendor and stays true whatever became of the request', () => {
    expect(appliesToRequest(notice, { vendorOrganizationId: null })).toBe(false);
    expect(appliesToRequest(notice, { vendorOrganizationId: 'v-1', adHocSenderId: null })).toBe(
      true,
    );
    for (const state of ['CONFIRMED', 'CANCELLED', 'DECLINED']) {
      expect(stillTrueOfRequest(notice, { state }), state).toBe(true);
    }
  });

  // Break caught: a payload member copied that the message did not declare, a value that is not a token (free text, a number, an address) reaching
  // the table's check, or a declared member the payload lacks making the message fail.
  it('copies only the declared members of the payload, and only when each is a token', () => {
    const copy = (payload: Record<string, unknown>) =>
      parametersOf(notice ?? { carries: [] }, payload);
    expect(copy({ reason: 'LOCATION_INACCESSIBLE', action: 'CORRECT_PICKUP_LOCATION' })).toEqual({
      reason: 'LOCATION_INACCESSIBLE',
      action: 'CORRECT_PICKUP_LOCATION',
    });
    expect(copy({ reason: 'RUN_CUT_SHORT', note: 'The gate was welded shut', extra: 'X' })).toEqual(
      {
        reason: 'RUN_CUT_SHORT',
      },
    );
    expect(copy({ reason: 'run cut short', action: 7 })).toEqual({});
    expect(copy({ reason: 'A'.repeat(65) })).toEqual({});
    expect(copy({ reason: '+233201234567', action: 'NONE NONE' })).toEqual({});
    expect(copy({})).toEqual({});
    // A message that declares nothing copies nothing.
    expect(parametersOf({}, { reason: 'RUN_CUT_SHORT' })).toEqual({});
  });

  // Break caught: wording that carries Ops's note or a private detail, or a template whose approval is not the owner's (`isApproved` binds it to the very words).
  it('has approved wording that names the request, the day, the reason and the action, and none of Ops’s note', () => {
    const template = templateOf('PICKUP_SKIPPED_VENDOR_FEED', 1);
    expect(template?.placeholders).toEqual(['code', 'date', 'reason', 'action']);
    expect(template === undefined ? undefined : isApproved(template)).toBe(true);
    expect(template?.wording).not.toMatch(/note|address|phone/i);
    expect(
      template === undefined
        ? ''
        : render(template, {
            code: 'ACC-PR-ABC123',
            date: 'Tuesday 3 November',
            reason: 'LOCATION_INACCESSIBLE',
            action: 'CORRECT_PICKUP_LOCATION',
          }),
    ).toBe(
      'Your pickup request ACC-PR-ABC123 for Tuesday 3 November was not collected on this run (LOCATION_INACCESSIBLE). What we need from you: CORRECT_PICKUP_LOCATION.',
    );
  });

  // Break caught (D-A5; fails on ac9f613, where a skip that asks nothing says "What we need from you: NONE."): an entry that asks the vendor for nothing and says so, or the
  // second wording used for a skip that does ask something.
  it('says nothing of what is needed from the vendor when the skip asks nothing: the first sentence alone', () => {
    const values = { code: 'ACC-PR-ABC123', date: 'Tuesday 3 November', reason: 'RUN_CUT_SHORT' };
    const none = templateFor('PICKUP_SKIPPED_VENDOR_FEED', 1, {
      reason: 'RUN_CUT_SHORT',
      action: 'NONE',
    });
    expect(none?.placeholders).toEqual(['code', 'date', 'reason']);
    expect(none === undefined ? undefined : isApproved(none)).toBe(true);
    const text = none === undefined ? '' : render(none, values);
    expect(text).toBe(
      'Your pickup request ACC-PR-ABC123 for Tuesday 3 November was not collected on this run (RUN_CUT_SHORT).',
    );
    expect(text).not.toContain('What we need from you');
    expect(text).not.toContain('NONE');
    // A skip that asks something, and a notification that recorded no action, read the ordinary wording (which cannot be said without an action: the error stays).
    const others: Record<string, string>[] = [
      { reason: 'LOCATION_INACCESSIBLE', action: 'CORRECT_PICKUP_LOCATION' },
      { reason: 'LOCATION_INACCESSIBLE' },
      {},
    ];
    for (const parameters of others) {
      expect(
        templateFor('PICKUP_SKIPPED_VENDOR_FEED', 1, parameters),
        JSON.stringify(parameters),
      ).toBe(templateOf('PICKUP_SKIPPED_VENDOR_FEED', 1));
    }
    // The values of the second wording do not offer the action: the text of an entry that asks nothing cannot be handed one.
    expect(() => (none === undefined ? '' : render(none, { ...values, action: 'NONE' }))).toThrow(
      TemplateError,
    );
    // The choice by kind and version alone, which is the lane's, is the ordinary wording.
    expect(templateOf('PICKUP_SKIPPED_VENDOR_FEED', 1)?.wording).toContain('What we need from you');
  });
});

describe('the text to an individual sender whose pickup Ops skipped (D-CL11, OB-S1-41)', () => {
  const text = messageOfKind('PICKUP_SKIPPED_SENDER');
  const vendorRequest = { vendorOrganizationId: 'v-1', adHocSenderId: null };

  // Break caught: a text to a registered vendor's request (it has no sender to text), a vendor's notice written for a walk-in, a text that carries the reason or the note, a feed entry instead of a text.
  it('is a text to an individual sender, raised by the skip, carrying nothing of why', () => {
    expect(text).toMatchObject({
      event: 'pickup.stop.skipped',
      aggregateType: 'PICKUP_REQUEST',
      audience: 'AD_HOC_SENDER',
      channel: 'SMS',
    });
    expect(text).not.toHaveProperty('carries');
    expect(appliesToRequest(text, {})).toBe(true);
    expect(appliesToRequest(text, vendorRequest)).toBe(false);
    expect(appliesToRequest(messageOfKind('PICKUP_SKIPPED_VENDOR_FEED'), {})).toBe(false);
  });

  // Break caught: a text withheld because the request moved on: a skip is a fact of the day, whatever Ops did with the request afterwards (it is worth sending for a day).
  it('stays true whatever became of the request, and is worth sending for a day', () => {
    for (const state of ['CONFIRMED', 'CANCELLED', 'DECLINED']) {
      expect(stillTrueOfRequest(text, { state }), state).toBe(true);
    }
    expect(text?.timeToLiveMs).toBe(24 * 60 * 60_000);
  });

  // Break caught: the words changed without the owner (they are a draft: the real-provider gate holds them back), or words that say why, where, or how to follow a link.
  it('says, in draft words that mirror the failure text, that the pickup will not take place as planned', () => {
    const words = templateOf('PICKUP_SKIPPED_SENDER', 1);
    expect(words).toBeDefined();
    expect(words === undefined ? true : isApproved(words)).toBe(false);
    expect(words?.placeholders).toEqual(['code', 'date']);
    expect(words?.title).toBeNull();
    expect(words?.wording).not.toMatch(/reason|note|address|phone|number|http/i);
    expect(
      words === undefined
        ? ''
        : render(words, { code: 'ACC-PR-ABC123', date: 'Tuesday 3 November' }),
    ).toBe(
      'Melarc: your pickup ACC-PR-ABC123 planned for Tuesday 3 November will not take place as planned. We will be in touch about the next step.',
    );
  });
});

describe('the messages of a failure (S1.28) and the office entries for a short count (OB-S1-51) and an over count (D-D5)', () => {
  const sender = messageOfKind('PICKUP_FAILED_SENDER');
  const vendorFeed = messageOfKind('PICKUP_FAILED_VENDOR_FEED');
  const opsFeed = messageOfKind('PICKUP_FAILED_OPS_FEED');
  const shortFeed = messageOfKind('COLLECTION_SHORT_OPS_FEED');
  const overFeed = messageOfKind('COLLECTION_OVER_OPS_FEED');
  const vendorRequest = { vendorOrganizationId: 'v-1', adHocSenderId: null };

  // Break caught: a message raised from the wrong event (the lane dead-letters an envelope no message answers), a short count that raises the failure's messages, or an over count
  // that raises the short count's entry (the office would read "counted short" for a count above the booking).
  it('are raised by the three events the database writes, in the order of the list', () => {
    expect(messagesFor('pickup.failure.reported').map((each) => each.kind)).toEqual([
      'PICKUP_FAILED_SENDER',
      'PICKUP_FAILED_VENDOR_FEED',
      'PICKUP_FAILED_OPS_FEED',
    ]);
    expect(messagesFor('pickup.collection.shortfall_flagged').map((each) => each.kind)).toEqual([
      'COLLECTION_SHORT_OPS_FEED',
    ]);
    expect(messagesFor('pickup.collection.over_count_flagged').map((each) => each.kind)).toEqual([
      'COLLECTION_OVER_OPS_FEED',
    ]);
    for (const message of [sender, vendorFeed, opsFeed, shortFeed, overFeed]) {
      expect(message?.aggregateType, message?.kind).toBe('PICKUP_REQUEST');
    }
  });

  // Break caught: a text to a registered vendor's request (it has no sender to text), a feed entry written for a walk-in, or an Ops entry that a kind of sender can switch off.
  it('text an individual sender only, write the vendor’s entry for a registered vendor only, and tell the office of every failure and short count', () => {
    expect(sender).toMatchObject({ audience: 'AD_HOC_SENDER', channel: 'SMS' });
    expect(appliesToRequest(sender, {})).toBe(true);
    expect(appliesToRequest(sender, vendorRequest)).toBe(false);

    expect(vendorFeed).toMatchObject({ audience: 'VENDOR_FEED', channel: 'FEED' });
    expect(appliesToRequest(vendorFeed, {})).toBe(false);
    expect(appliesToRequest(vendorFeed, vendorRequest)).toBe(true);

    for (const entry of [opsFeed, shortFeed, overFeed]) {
      expect(entry, entry?.kind).toMatchObject({ audience: 'OPS_FEED', channel: 'FEED' });
      expect(appliesToRequest(entry, {}), entry?.kind).toBe(true);
      expect(appliesToRequest(entry, vendorRequest), entry?.kind).toBe(true);
    }
  });

  // Break caught: a failure withheld because the office decided first (cancelled, rescheduled), which would leave the sender and the vendor not told of what happened.
  it('stay true whatever became of the request: a failure and a count are facts of the day', () => {
    for (const message of [sender, vendorFeed, opsFeed, shortFeed, overFeed]) {
      for (const state of ['CONFIRMED', 'CANCELLED', 'DECLINED', 'PENDING']) {
        expect(stillTrueOfRequest(message, { state }), `${message?.kind ?? ''} ${state}`).toBe(
          true,
        );
      }
    }
  });

  // Break caught: a payload member copied that the message did not declare (the stop, the rider's note), a value that is not a token reaching the table's check, or a text that
  // carries the reason (the text to a sender says nothing of why).
  it('copy the category and the reason as tokens and nothing else; the text to the sender copies nothing', () => {
    const payload = {
      stop: '8f1c8c1e-0000-4000-8000-000000000003',
      category: 'VENDOR_UNAVAILABLE',
      reason: 'VENDOR_NOT_AT_LOCATION',
      note: 'The gate was welded shut',
    };
    for (const message of [vendorFeed, opsFeed]) {
      expect(message?.carries, message?.kind).toEqual(['category', 'reason']);
      expect(parametersOf(message ?? {}, payload), message?.kind).toEqual({
        category: 'VENDOR_UNAVAILABLE',
        reason: 'VENDOR_NOT_AT_LOCATION',
      });
    }
    expect(shortFeed?.carries).toEqual(['reason']);
    expect(parametersOf(shortFeed ?? {}, { ...payload, reason: 'SOME_PARCELS_NOT_READY' })).toEqual(
      { reason: 'SOME_PARCELS_NOT_READY' },
    );
    expect(sender?.carries).toBeUndefined();
    expect(parametersOf(sender ?? {}, payload)).toEqual({});
    // A reason that is not a token (free text, a number) is left out and the message is still raised.
    expect(parametersOf(opsFeed ?? {}, { category: 'ACCESS_DENIED', reason: 'the gate' })).toEqual({
      category: 'ACCESS_DENIED',
    });
  });

  // Break caught (D-D5): the one member that is a number, `n`, copied as anything but a whole number above zero (a text, a zero, a leading zero, a number the table's check would
  // refuse), and the rule for a number widened to every member (a reason that is a number is not a token and is left out, as before).
  it('carry the reason as a token and the count over the booking as a whole number, and no other member as a number', () => {
    const payload = {
      stop: '8f1c8c1e-0000-4000-8000-000000000003',
      reason: 'VENDOR_ADDED_PARCELS',
      note: 'Two more boxes',
    };
    expect(overFeed?.carries).toEqual(['reason', 'n']);
    expect(parametersOf(overFeed ?? {}, { ...payload, n: '2' })).toEqual({
      reason: 'VENDOR_ADDED_PARCELS',
      n: '2',
    });
    expect(parametersOf(overFeed ?? {}, { ...payload, n: '123456789' })).toEqual({
      reason: 'VENDOR_ADDED_PARCELS',
      n: '123456789',
    });
    // Refused, so left out: a count that is not a plain whole number above zero. The message is still raised (the lane then cannot render it and says so).
    for (const refused of ['0', '02', '-1', '2.5', '1234567890', 'two', '2 ', ' 2', '', 'N2', 2]) {
      expect(
        parametersOf(overFeed ?? {}, { ...payload, n: refused }),
        JSON.stringify(refused),
      ).toEqual({ reason: 'VENDOR_ADDED_PARCELS' });
    }
    // The number belongs to `n` alone: a member that is not `n` is a token or nothing, and `n` is carried only by the message that declares it.
    expect(parametersOf(overFeed ?? {}, { ...payload, reason: '12' })).toEqual({});
    expect(parametersOf(shortFeed ?? {}, { ...payload, n: '2' })).toEqual({
      reason: 'VENDOR_ADDED_PARCELS',
    });
  });

  // Break caught: wording whose approval is not the owner's for these very words (D-A5, D-D5), a text that says why, or a word of the rider's note, a phone number or an address in
  // any of the five. (The over entry's `{n}` is the one count a feed entry holds: the approved words of 16 November 2026 say how many parcels over the booking.)
  it('are approved as they stand, and none of the words carries a note, a phone number or an address', () => {
    for (const message of [sender, vendorFeed, opsFeed, shortFeed, overFeed]) {
      const template = templateOf(message?.kind ?? '', 1);
      expect(template, message?.kind).toBeDefined();
      expect(template === undefined ? false : isApproved(template), message?.kind).toBe(true);
      expect(template?.placeholders, message?.kind).not.toContain('note');
      expect(template?.wording, message?.kind).not.toMatch(/note|address|phone|number|http/i);
    }
    expect(templateOf('PICKUP_FAILED_SENDER', 1)?.placeholders).toEqual(['code', 'date']);
    expect(templateOf('PICKUP_FAILED_VENDOR_FEED', 1)?.placeholders).toEqual([
      'code',
      'date',
      'category',
      'reason',
    ]);
    expect(templateOf('PICKUP_FAILED_OPS_FEED', 1)?.placeholders).toEqual([
      'code',
      'date',
      'category',
      'reason',
    ]);
    expect(templateOf('COLLECTION_SHORT_OPS_FEED', 1)?.placeholders).toEqual([
      'code',
      'date',
      'reason',
    ]);
    expect(templateOf('COLLECTION_OVER_OPS_FEED', 1)?.placeholders).toEqual([
      'code',
      'date',
      'n',
      'reason',
    ]);
    expect(templateOf('COLLECTION_OVER_OPS_FEED', 1)?.title).toBe('Pickup counted over');
  });

  it('say, in draft words, what happened to the request and the day it was for', () => {
    const text = templateOf('PICKUP_FAILED_SENDER', 1);
    expect(
      text === undefined ? '' : render(text, { code: 'ACC-PR-ABC123', date: 'Tuesday 3 November' }),
    ).toBe(
      'Melarc: we could not complete your pickup ACC-PR-ABC123 planned for Tuesday 3 November. We will be in touch about the next step.',
    );
    const entry = templateOf('COLLECTION_SHORT_OPS_FEED', 1);
    expect(
      entry === undefined
        ? ''
        : render(entry, {
            code: 'ACC-PR-ABC123',
            date: 'Tuesday 3 November',
            reason: 'SOME_PARCELS_NOT_READY',
          }),
    ).toBe(
      'Pickup request ACC-PR-ABC123 for Tuesday 3 November was counted short at the door (SOME_PARCELS_NOT_READY). The office is asked to follow it up.',
    );
    const over = templateOf('COLLECTION_OVER_OPS_FEED', 1);
    expect(
      over === undefined
        ? ''
        : render(over, {
            code: 'ACC-PR-ABC123',
            date: 'Tuesday 3 November',
            n: '2',
            reason: 'VENDOR_ADDED_PARCELS',
          }),
    ).toBe(
      'Pickup request ACC-PR-ABC123 for Tuesday 3 November was counted 2 over the booking (VENDOR_ADDED_PARCELS).',
    );
  });
});

describe('the notices of an escalated held parcel (SLICE-008, S8.23)', () => {
  const kinds = [
    'HELD_PARCEL_ESCALATED_VENDOR_SMS',
    'HELD_PARCEL_ESCALATED_VENDOR_EMAIL',
    'HELD_PARCEL_ESCALATED_RECIPIENT',
  ] as const;

  // Break caught: an escalation whose notice goes to the wrong person or over the wrong channel: the vendor's BUSINESS contact (a text, or an email where no phone is registered) and the recipient (a text), and never the
  // vendor's feed or a handshake number.
  it('tells the vendor’s business contact by a text or an email and the recipient by a text, one event for each', () => {
    expect(messageOfKind(kinds[0])).toMatchObject({
      event: 'vendor.held_parcel.escalated_sms',
      aggregateType: 'PICKUP_REQUEST',
      audience: 'VENDOR_CONTACT',
      channel: 'SMS',
    });
    expect(messageOfKind(kinds[1])).toMatchObject({
      event: 'vendor.held_parcel.escalated_email',
      aggregateType: 'PICKUP_REQUEST',
      audience: 'VENDOR_CONTACT',
      channel: 'EMAIL',
    });
    expect(messageOfKind(kinds[2])).toMatchObject({
      event: 'vendor.held_parcel.escalated_recipient',
      aggregateType: 'PICKUP_REQUEST',
      audience: 'RECIPIENT',
      channel: 'SMS',
    });
    for (const kind of kinds) {
      const message = messageOfKind(kind);
      expect(
        messagesFor(message?.event ?? '').map((each) => each.kind),
        kind,
      ).toEqual([kind]);
    }
  });

  // Break caught: an event the lane reads a destination for that no message answers, or a message whose event the lane would read nothing for (it would find no number and hold the notice back).
  it('names exactly the three events the lane reads a destination for', () => {
    expect(ESCALATION_NOTICE_EVENTS.toSorted()).toEqual(
      kinds.map((kind) => messageOfKind(kind)?.event ?? '').toSorted(),
    );
    for (const event of ESCALATION_NOTICE_EVENTS) {
      expect(PARTY_NOTICE_EVENTS, event).not.toContain(event);
    }
  });

  // Break caught: a notice written for a walk-in's request, which has no vendor organisation to tell.
  it('tells the vendor of a request that has a vendor, and nobody for a request that has none', () => {
    for (const kind of [kinds[0], kinds[1]]) {
      const message = messageOfKind(kind);
      expect(
        appliesToRequest(message, { vendorOrganizationId: 'v', adHocSenderId: null }),
        kind,
      ).toBe(true);
      expect(appliesToRequest(message, { vendorOrganizationId: null }), kind).toBe(false);
    }
    expect(appliesToRequest(messageOfKind(kinds[2]), { vendorOrganizationId: 'v' })).toBe(true);
  });

  // Break caught: words that give a vendor, or a recipient, what the notice must not: the reason, the grounds, a word of the suspension, who decided, an address or a link (D-08-07: the vendor reads nothing of its own
  // suspension). The words name the order and nothing else, and are the ones the Product Owner approved on 6 December 2026 (D-08-04): an edit of them is a draft again.
  it('names the order and nothing of the suspension, in the words the Product Owner approved', () => {
    for (const kind of kinds) {
      const template = templateOf(kind, messageOfKind(kind)?.templateVersion ?? 0);
      expect(template, kind).toBeDefined();
      if (template === undefined) continue;
      expect(template.placeholders, kind).toEqual(['order']);
      expect(isApproved(template), kind).toBe(true);
      expect(isApproved({ ...template, wording: `${template.wording} ` }), kind).toBe(false);
      const words = `${template.title ?? ''} ${template.wording}`.toLowerCase();
      expect(words, kind).not.toMatch(
        /suspen|reason|ground|fraud|abuse|decided|platform admin|senior ops|security|claim|http|www/,
      );
      expect(render(template, { order: 'ACC-ORD-ABC123' }), kind).toContain('ACC-ORD-ABC123');
    }
  });

  // Break caught: a text that runs past one message with the longest order code the lane accepts (forty characters), which costs two messages and is not what was approved.
  it('says each text in one message with the longest order code the lane accepts', () => {
    for (const kind of kinds) {
      const template = templateOf(kind, messageOfKind(kind)?.templateVersion ?? 0);
      if (template === undefined) continue;
      expect(render(template, { order: 'A'.repeat(40) }).length, kind).toBeLessThanOrEqual(160);
    }
  });

  // Break caught: an email with no subject line, or a text with one.
  it('gives the email a subject line and the texts none', () => {
    expect(templateOf(kinds[1], 1)?.title).toBe('A held parcel: exception approved');
    expect(templateOf(kinds[0], 1)?.title).toBeNull();
    expect(templateOf(kinds[2], 1)?.title).toBeNull();
  });
});
