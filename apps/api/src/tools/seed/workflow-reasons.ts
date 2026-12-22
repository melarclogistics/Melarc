import type {
  REASON_ATTRIBUTIONS,
  REASON_CHECKPOINTS,
  REASON_FAILURE_CATEGORIES,
  WORKFLOW_REASON_DOMAINS,
} from '../../platform/database/schema/reference-data.js';

/**
 * The workflow reasons that are specified and seeded (S1.7; domain-model.md section 3.9, "The `PICKUP_STOP_SKIP` contents are seeded",
 * `MSC-DEC-412`): the four reasons an authorised Ops skip of a pickup stop gives. The launch seed carried the twelve identity reasons
 * only, because "the workflow reasons are seeded by the slice that uses them" (MIGRATION_AND_SEEDING.md section 4); SLICE-001 uses this
 * one, so the reference seed writes it for a new database and migration 0044 writes it for one seeded earlier.
 *
 * **The three pickup catalogues** the Product Owner admitted on 29 October 2026 (D-05) and whose 25 codes he approved the same day:
 * `PICKUP_CANCELLATION` (each code's attribution decides the cancellation charge), `PICKUP_FAILURE` (within the four fixed failure
 * categories) and `PICKUP_SHORT_COUNT`. They are the three tables of the same section; a new database gets them from the seed and one
 * seeded earlier from migration 0054, and `seed-data.test.ts` holds this list to the document and to the list he approved.
 * `DELIVERY_FAILURE` and `HANDOFF_FAILURE` belong to later slices.
 *
 * **The eleven recipient-contact reasons** (`RECIPIENT_CONTACT`; five by `MSC-DEC-409`, 25 September 2026, SLICE-002 task A0, and three by the Product Owner's decisions of
 * 7 December 2026, task A3: `PHONE_SWITCHED_OFF`, `NOT_REACHABLE` and `WENT_TO_VOICEMAIL`, in his words, the customer's side, no note) are the reasons a contact with
 * a recipient that failed gives, at the checkpoint before dispatch, at the next stop and at the door. Unlike every other workflow domain they have
 * **checkpoints** (`valid_checkpoints` is mandatory and non-empty for this domain, and null for every other): seven are offered at all three, and
 * `RECIPIENT_NOT_AT_LOCATION` at the door alone, because it asserts presence at the authorised location. All eight are active, consume no delivery
 * attempt (the field is inert here: a contact failure is no physical attempt), escalate nothing by being selected (only Ops judging the avenues
 * exhausted escalates), and ask for no photo, contact attempt or approval; the table's "Routes to" cell gives the two requirements they carry, a note
 * and an Ops review. The label of `CONTACT_NOT_POSSIBLE_MELARC` is the Product Owner's ("Melarc could not make the call", 6 December 2026; the code is unchanged): the
 * officer chooses `NO_ANSWER` when the phone rang and nobody answered, and this reason when a problem on Melarc's side prevented the call (it goes to rider support and has no
 * customer consequence); the three of 7 December 2026 carry his words too, and the other four labels are the code's own words in sentence case, which he kept that day. Whether the
 * Vendor is told is not a column of the reason: the operation that records an attempt records whether that attempt requires a vendor notice and what became of it (a notice that fails
 * to send never hides the attempt), and it is built with that operation. A new database gets them from the seed and one seeded earlier from migrations 0171 and 0176, and
 * `seed-data.test.ts` holds this list to the document.
 *
 * **The label.** The document gives each code, the next action it routes to, its attribution and whether a note is required, and no
 * label. The label is the code's own words in sentence case and nothing added; the Product Owner may replace the copy (a finding of
 * S1.7), and `seed-data.test.ts` reads the document and fails when this list and its table differ.
 *
 * For all four (the document): active, no checkpoints (`valid_checkpoints` is null for this domain), `consumes_delivery_attempt` false
 * and inert, no `permitted_operations` (the identity domains only), and no photo, contact attempt, approval, Ops review or escalation
 * required. A skip consumes no pickup attempt either; the Vendor is always notified. The 25 codes of the three catalogues are active, with
 * no checkpoints, no permitted operations, no approval, no Ops review and no escalation, and consume no delivery attempt; the requirements
 * they carry are the document's tables'.
 *
 * **The eight carry-over reasons** (`PICKUP_CARRYOVER`; the decision of 2 November 2026, the reviewer's recommendation applied on the Product
 * Owner's instruction): the reason a manifest gives for each overdue request it carries over (`createPickupManifest`). They explain a
 * carry-over and do nothing else: the same flags as the three catalogues (no approval, no Ops review, no escalation, no delivery attempt),
 * so a carry-over reason never creates a charge, consumes an attempt or resets the promise it explains. **A code is the table's primary key,
 * so one code can belong to one domain only**: five of the eight approved names (`ROAD_OR_WEATHER_DISRUPTION`, `NO_RIDER_AVAILABLE`,
 * `OTHER_CUSTOMER_REASON`, `OTHER_MELARC_REASON`, `OTHER_EXTERNAL_REASON`) are already codes of `PICKUP_CANCELLATION`, with other
 * requirements for one of them, and cannot be written twice. Those five carry the prefix `CARRYOVER_`, and the names are approved as written
 * (the Product Owner, 2 November 2026; OB-S1-36); the label is the approved words without it. The document's table carries the label, since
 * the labels here are not the code in sentence case.
 */
export interface WorkflowReasonSeed {
  readonly code: string;
  readonly domain: (typeof WORKFLOW_REASON_DOMAINS)[number];
  readonly label: string;
  /** The recipient-contact checkpoints a reason is offered at: mandatory and non-empty for `RECIPIENT_CONTACT`, and null for every other domain. */
  readonly validCheckpoints: readonly Checkpoint[] | null;
  readonly requiresNote: boolean;
  readonly requiresPhoto: boolean;
  readonly requiresContactAttempt: boolean;
  readonly requiresApproval: boolean;
  readonly attribution: (typeof REASON_ATTRIBUTIONS)[number];
  readonly consumesDeliveryAttempt: boolean;
  readonly requiresOpsReview: boolean;
  readonly requiresEscalation: boolean;
  readonly active: boolean;
  readonly permittedOperations: null;
  /** The one failure category a `PICKUP_FAILURE` reason belongs to (D-A4; migration 0083), and null for every other reason. */
  readonly failureCategory: FailureCategory | null;
}

/** The code's own words in sentence case and nothing added: the label until the Product Owner rewords it. */
const sentenceCase = (code: string): string => {
  const words = code.toLowerCase().split('_').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

type Attribution = WorkflowReasonSeed['attribution'];
type FailureCategory = (typeof REASON_FAILURE_CATEGORIES)[number];
type Checkpoint = (typeof REASON_CHECKPOINTS)[number];
/** The three checkpoints of a recipient contact, in the order the document gives them. */
const EVERY_CHECKPOINT: readonly Checkpoint[] = ['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP'];

/** What a reason of the three pickup catalogues may make mandatory beyond its code: a note, a contact attempt, a photo. */
interface Requirements {
  readonly note?: true;
  readonly contactAttempt?: true;
  readonly photo?: true;
}

const workflowReason = (
  domain: WorkflowReasonSeed['domain'],
  code: string,
  attribution: Attribution,
  requirements: Requirements,
): WorkflowReasonSeed => ({
  code,
  domain,
  label: sentenceCase(code),
  validCheckpoints: null,
  requiresNote: requirements.note === true,
  requiresPhoto: requirements.photo === true,
  requiresContactAttempt: requirements.contactAttempt === true,
  requiresApproval: false,
  attribution,
  consumesDeliveryAttempt: false,
  requiresOpsReview: false,
  requiresEscalation: false,
  active: true,
  permittedOperations: null,
  failureCategory: null,
});

const stopSkip = (
  code: string,
  attribution: Attribution,
  requiresNote: boolean,
): WorkflowReasonSeed =>
  workflowReason('PICKUP_STOP_SKIP', code, attribution, requiresNote ? { note: true } : {});

/** A cancellation reason: the attribution decides the charge (MSC-DEC-388), and a note is asked for only where the table says. */
const cancellation = (code: string, attribution: Attribution, note = false): WorkflowReasonSeed =>
  workflowReason('PICKUP_CANCELLATION', code, attribution, note ? { note: true } : {});

/**
 * A pickup failure reason: every one needs a note, and the table says which need a contact attempt or a photo as well. **Every one belongs to one of the four fixed failure
 * categories** (D-A4): the table gives it, and the server refuses a reason reported under another category.
 */
const failure = (
  code: string,
  category: FailureCategory,
  attribution: Attribution,
  more: Omit<Requirements, 'note'> = {},
): WorkflowReasonSeed => ({
  ...workflowReason('PICKUP_FAILURE', code, attribution, { note: true, ...more }),
  failureCategory: category,
});

/**
 * A carry-over reason: attributed as the catalogue attributes (who the delay is owed to), and it asks for a note wherever the reason is a
 * judgement or a statement someone made. The label is given, because five codes carry a prefix their words do not.
 */
const carryover = (
  code: string,
  attribution: Attribution,
  label: string,
  requiresNote: boolean,
): WorkflowReasonSeed => ({
  ...workflowReason('PICKUP_CARRYOVER', code, attribution, requiresNote ? { note: true } : {}),
  label,
});

/** A short-count reason: always the customer's side of the count, and the table says which need a note or a photo. */
const shortCount = (code: string, requirements: Requirements = {}): WorkflowReasonSeed =>
  workflowReason('PICKUP_SHORT_COUNT', code, 'CUSTOMER', requirements);

/**
 * An over-count reason (D-D5: the reason of a count above the booking): the customer's side of the count, as a short count's is, with the drafted words as the label (the Product Owner's
 * drafts of 15 and 16 November 2026; the code of "Booked number was wrong" carries the prefix `OVER_` because the short count's `BOOKED_COUNT_WRONG` holds the other name and a code is
 * the table's primary key). It asks for a note where the table says; no photo, contact attempt, approval, review or escalation.
 */
const overCount = (code: string, label: string, requiresNote: boolean): WorkflowReasonSeed => ({
  ...workflowReason('PICKUP_OVER_COUNT', code, 'CUSTOMER', requiresNote ? { note: true } : {}),
  label,
});

/**
 * A reason an officer gives for closing a run in the hub's name (D-CL2: the Product Owner chose, on 8 December 2026, a reason from a list over a free note). The codes and their words were drafted
 * with the build of Stage 5, 1c and approved by the Product Owner on 9 December 2026, whose words they are; each is Melarc's to answer for, and only the last asks for a note. Migration 0183 writes the same rows to a
 * database seeded before them (0182 admits the domain).
 */
const runClose = (code: string, requiresNote = false): WorkflowReasonSeed =>
  workflowReason('PICKUP_RUN_CLOSE', code, 'MELARC', requiresNote ? { note: true } : {});

/**
 * A recipient-contact reason (`MSC-DEC-409`): the checkpoints the table offers it at and its attribution, with the one or two requirements the table's "Routes to" cell
 * names (a note, an Ops review). Escalation is never one of them: only Ops judging the avenues exhausted escalates, never the selection of a reason. The label is the code's
 * own words in sentence case unless the Product Owner has worded it (`CONTACT_NOT_POSSIBLE_MELARC`, 6 December 2026; the three of 7 December 2026).
 */
const recipientContact = (
  code: string,
  checkpoints: readonly Checkpoint[],
  attribution: Attribution,
  requirements: { readonly note?: true; readonly opsReview?: true } = {},
  label?: string,
): WorkflowReasonSeed => ({
  ...workflowReason(
    'RECIPIENT_CONTACT',
    code,
    attribution,
    requirements.note === true ? { note: true } : {},
  ),
  validCheckpoints: checkpoints,
  requiresOpsReview: requirements.opsReview === true,
  ...(label === undefined ? {} : { label }),
});

export const WORKFLOW_REASONS: readonly WorkflowReasonSeed[] = [
  stopSkip('RUN_CUT_SHORT', 'MELARC', false),
  stopSkip('VENDOR_REQUESTED_SKIP', 'CUSTOMER', false),
  stopSkip('LOCATION_INACCESSIBLE', 'EXTERNAL', true),
  stopSkip('STOP_RAISED_IN_ERROR', 'MELARC', true),

  cancellation('VENDOR_NO_LONGER_NEEDS_PICKUP', 'CUSTOMER'),
  cancellation('VENDOR_PARCELS_NOT_READY', 'CUSTOMER'),
  cancellation('VENDOR_WRONG_DETAILS', 'CUSTOMER'),
  cancellation('DUPLICATE_REQUEST', 'CUSTOMER'),
  cancellation('OTHER_CUSTOMER_REASON', 'CUSTOMER', true),
  cancellation('NO_RIDER_AVAILABLE', 'MELARC'),
  cancellation('HUB_SYSTEM_FAULT', 'MELARC'),
  cancellation('INTERNAL_ROUTING_ERROR', 'MELARC'),
  cancellation('OTHER_MELARC_REASON', 'MELARC', true),
  cancellation('ROAD_OR_WEATHER_DISRUPTION', 'EXTERNAL'),
  cancellation('GENUINE_EMERGENCY', 'EXTERNAL', true),
  cancellation('OTHER_EXTERNAL_REASON', 'EXTERNAL', true),

  failure('VENDOR_NOT_AT_LOCATION', 'VENDOR_UNAVAILABLE', 'CUSTOMER', { contactAttempt: true }),
  failure('VENDOR_UNREACHABLE_BY_PHONE', 'VENDOR_UNAVAILABLE', 'CUSTOMER', {
    contactAttempt: true,
  }),
  failure('ENTRY_REFUSED_BY_SECURITY', 'ACCESS_DENIED', 'EXTERNAL', { photo: true }),
  failure('LOCATION_CLOSED', 'ACCESS_DENIED', 'EXTERNAL', { photo: true }),
  failure('PARCELS_NOT_PACKED', 'PARCEL_NOT_READY', 'CUSTOMER'),
  failure('VENDOR_ASKED_TO_COME_BACK_LATER', 'PARCEL_NOT_READY', 'CUSTOMER'),
  failure('VENDOR_REFUSED_HANDOVER', 'REFUSED_COLLECTION', 'CUSTOMER'),
  failure('PARCEL_NOT_ACCEPTABLE', 'REFUSED_COLLECTION', 'CUSTOMER'),

  shortCount('SOME_PARCELS_NOT_READY'),
  shortCount('VENDOR_HELD_BACK_PARCELS', { note: true }),
  shortCount('PARCEL_DAMAGED_OR_UNSAFE', { photo: true }),
  shortCount('BOOKED_COUNT_WRONG'),
  shortCount('VENDOR_DISPUTES_COUNT', { note: true }),

  carryover('CARRYOVER_ROAD_OR_WEATHER_DISRUPTION', 'EXTERNAL', 'Road or weather disruption', true),
  carryover('CARRYOVER_NO_RIDER_AVAILABLE', 'MELARC', 'No rider available', false),
  carryover('RUN_FULL_OR_OUT_OF_TIME', 'MELARC', 'Run full or out of time', true),
  carryover('VENDOR_ASKED_FOR_LATER_PICKUP', 'CUSTOMER', 'Vendor asked for a later pickup', true),
  carryover('HUB_OR_SYSTEM_FAULT', 'MELARC', 'Hub or system fault', true),
  carryover('CARRYOVER_OTHER_CUSTOMER_REASON', 'CUSTOMER', 'Other customer reason', true),
  carryover('CARRYOVER_OTHER_MELARC_REASON', 'MELARC', 'Other Melarc reason', true),
  carryover('CARRYOVER_OTHER_EXTERNAL_REASON', 'EXTERNAL', 'Other external reason', true),

  overCount('VENDOR_ADDED_PARCELS', 'Vendor added parcels after booking', false),
  overCount('OVER_BOOKED_NUMBER_WRONG', 'Booked number was wrong', false),
  overCount('OVER_OTHER', 'Other', true),

  runClose('RIDER_VEHICLE_BREAKDOWN'),
  runClose('RIDER_UNWELL_OR_INJURED'),
  runClose('RIDER_UNREACHABLE'),
  runClose('PARCELS_BROUGHT_TO_HUB_BY_STAFF'),
  runClose('CUSTODY_COUNT_WRONG'),
  runClose('RUN_CLOSED_FOR_ANOTHER_REASON', true),

  recipientContact('NO_ANSWER', EVERY_CHECKPOINT, 'CUSTOMER'),
  recipientContact('NUMBER_INCORRECT', EVERY_CHECKPOINT, 'EXTERNAL'),
  recipientContact('RECIPIENT_DECLINED', EVERY_CHECKPOINT, 'CUSTOMER', {
    note: true,
    opsReview: true,
  }),
  recipientContact('RECIPIENT_NOT_AT_LOCATION', ['DOORSTEP'], 'CUSTOMER'),
  recipientContact(
    'CONTACT_NOT_POSSIBLE_MELARC',
    EVERY_CHECKPOINT,
    'MELARC',
    { note: true },
    'Melarc could not make the call',
  ),
  // The Product Owner's decisions of 7 December 2026: what the call gave when it did not get through, each held at the hub until Ops resolves it, the Vendor told.
  recipientContact('PHONE_SWITCHED_OFF', EVERY_CHECKPOINT, 'CUSTOMER', {}, 'Phone switched off'),
  recipientContact('NOT_REACHABLE', EVERY_CHECKPOINT, 'CUSTOMER', {}, 'Not reachable'),
  recipientContact('WENT_TO_VOICEMAIL', EVERY_CHECKPOINT, 'CUSTOMER', {}, 'Went to voicemail'),
  // SLICE-002, task B6 (R1 §1.2, §1.6): the three the delivery-day call adds, before dispatch alone; their words and attribution are proposed, not
  // yet the Product Owner's (domain-model.md §3.9). A third party's answer says who in a note; a fee dispute and an order denied ask Ops's review.
  recipientContact(
    'THIRD_PARTY_ANSWERED',
    ['PRE_DISPATCH'],
    'CUSTOMER',
    { note: true },
    'Someone else answered',
  ),
  recipientContact(
    'FEE_DISPUTED',
    ['PRE_DISPATCH'],
    'CUSTOMER',
    { opsReview: true },
    'Fee disputed',
  ),
  recipientContact(
    'ORDER_DENIED',
    ['PRE_DISPATCH'],
    'EXTERNAL',
    { opsReview: true },
    'Order denied',
  ),
];

/** A workflow reason as the reference seed's database function takes it: the columns of `reason_code` by name. */
export function workflowReasonRow(reason: WorkflowReasonSeed): Readonly<Record<string, unknown>> {
  return {
    code: reason.code,
    domain: reason.domain,
    valid_checkpoints: reason.validCheckpoints,
    label: reason.label,
    requires_note: reason.requiresNote,
    requires_photo: reason.requiresPhoto,
    requires_contact_attempt: reason.requiresContactAttempt,
    requires_approval: reason.requiresApproval,
    attribution: reason.attribution,
    consumes_delivery_attempt: reason.consumesDeliveryAttempt,
    requires_ops_review: reason.requiresOpsReview,
    requires_escalation: reason.requiresEscalation,
    active: reason.active,
    permitted_operations: reason.permittedOperations,
    failure_category: reason.failureCategory,
  };
}
