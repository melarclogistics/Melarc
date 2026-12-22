/**
 * The closed sets of the delivery day's signals (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g). **A label is an outcome class from a closed set and never an identifier, a number, a
 * name, a note or free text**: which run, parcel, officer and rider is in the audit event of the act, and a count of any of them is not this file's to make. The sets live here, in the platform, because the catalogue
 * (`metric-catalogue.ts`) reads them and nothing in `src/platform/` may import from a domain; **the domain that records each one holds a test that compares the set with its own list** (`dispatch-signals.test.ts`, the
 * notice test of `notice-signals.test.ts`), so that a set cannot drift from what the code counts.
 */

/** What an approval of a load came to: made, refused (a refusal is committed with its attempt) or withdrawn by an officer. */
export const LOAD_APPROVAL_RESULTS = ['APPROVED', 'REFUSED', 'WITHDRAWN'] as const;
export type LoadApprovalResult = (typeof LOAD_APPROVAL_RESULTS)[number];

/**
 * The checks an approval is refused by: the families of the rules `melarc.load_violations` and `melarc.rider_readiness_rows` name (the label stays small and closed; the rule itself is in the refusal the officer was
 * given and in the audit event `dispatch.run.rollback`). `other` is a rule the table below does not name, counted and never dropped: `dispatch-signals.test.ts` reads the migrations and fails when a rule has no family, so
 * it is not expected to be seen.
 */
export const APPROVAL_CHECKS = [
  'run',
  'discrepancy',
  'day',
  'rider',
  'motorcycle',
  'payment',
  'parcel',
  'hold',
  'change',
  'call',
  'carry',
  'other',
] as const;
export type ApprovalCheck = (typeof APPROVAL_CHECKS)[number];

/** The check each rule of the database's judgement belongs to. A new rule is added here in the change that adds it to the function, and the test that reads the function's text says so. */
export const APPROVAL_CHECK_OF_RULE: Readonly<Record<string, ApprovalCheck>> = Object.freeze({
  // The run itself: not released for calls, or holding no stop.
  not_released: 'run',
  empty: 'run',
  // A report against the load still open.
  discrepancy_open: 'discrepancy',
  // The hub's operating day: its end unset, or already reached.
  operating_day_end: 'day',
  day_closed: 'day',
  // The rider's readiness.
  no_rider: 'rider',
  rider_not_active: 'rider',
  no_device: 'rider',
  not_checked_in: 'rider',
  // The motorcycle the rider holds.
  no_motorcycle: 'motorcycle',
  motorcycle_reported: 'motorcycle',
  motorcycle_not_checked: 'motorcycle',
  // What the parcel owes or was paid: the order's commercial clearance.
  reversed: 'payment',
  not_commercially_cleared: 'payment',
  outbound_unpaid: 'payment',
  // The parcel's day, its state and its intake.
  date_mismatch: 'parcel',
  not_awaiting_dispatch: 'parcel',
  held_to_next_day: 'parcel',
  intake_open: 'parcel',
  // A hold on the parcel.
  vendor_held: 'hold',
  parcel_held: 'hold',
  // A change of payer or of terms still to be decided.
  payer_change_pending: 'change',
  terms_change_pending: 'change',
  // The call before dispatch.
  not_called: 'call',
  unreached: 'call',
  rider_call_owed: 'call',
  held_for_ops: 'call',
  // The list of parcels Ops carries without a call.
  kept_not_eligible: 'carry',
  kept_unknown_stop: 'carry',
});

/** Who received the load: its rider, or an officer on the rider's direct word (the assisted receipt). */
export const RECEIPT_METHODS = ['RIDER', 'OPS_ASSISTED'] as const;
export type ReceiptMethod = (typeof RECEIPT_METHODS)[number];

/** What a receipt came to: the commit, or the refusal that found the approval no longer true (it is committed, and ends the approval). */
export const RECEIPT_RESULTS = ['RECEIVED', 'REFUSED'] as const;
export type ReceiptResult = (typeof RECEIPT_RESULTS)[number];

/** Why an officer recorded the receipt for the rider, and how the rider's own word reached the officer. */
export const ASSISTED_RECEIPT_REASONS = [
  'CONNECTIVITY_LOSS',
  'TEMPORARY_TECHNICAL_PROBLEM',
] as const;
export const ASSISTED_RECEIPT_CONFIRMATIONS = ['IN_PERSON', 'PHONE_CALL'] as const;
export type AssistedReceiptReason = (typeof ASSISTED_RECEIPT_REASONS)[number];
export type AssistedReceiptConfirmation = (typeof ASSISTED_RECEIPT_CONFIRMATIONS)[number];

/** What a call to the recall of a received load did: opened it, completed it, recorded the gap for Senior Ops, or held a parcel as not recovered. A call that records nothing new counts nothing. */
export const RECALL_EVENTS = ['OPENED', 'COMPLETED', 'ESCALATED', 'HELD_AS_NOT_RECOVERED'] as const;
export type RecallEvent = (typeof RECALL_EVENTS)[number];

/** A rider's report against the load: what it found, and whether it reported before it received the load or after. */
export const DISCREPANCY_REPORT_KINDS = ['MISSING', 'UNEXPECTED', 'DAMAGED', 'OTHER'] as const;
export const DISCREPANCY_REPORT_STAGES = ['BEFORE_RECEIPT', 'AFTER_RECEIPT'] as const;
export type DiscrepancyReportKind = (typeof DISCREPANCY_REPORT_KINDS)[number];
export type DiscrepancyReportStage = (typeof DISCREPANCY_REPORT_STAGES)[number];

/** How an officer closed a report (the recall's own closing, `RECALLED`, is made by the recall and is not given). */
export const DISCREPANCY_OFFICER_RESOLUTIONS = [
  'REMOVED_AND_HELD',
  'ISOLATED_FOR_SENIOR',
  'IDENTIFIED_RETURNED',
  'IDENTIFIED_TO_ADD',
  'RETURN_VERIFIED',
  'ADDED',
  'NOTED',
  'VERIFIED',
] as const;
export type DiscrepancyOfficerResolution = (typeof DISCREPANCY_OFFICER_RESOLUTIONS)[number];

/** Who made a recipient's call (the record's `performed_by_actor_type`), and what the call recorded: the four outcomes of a call before dispatch, or that the facts it was made about had moved (kept, and told `409`). */
export const CALL_ACTORS = ['RIDER', 'OPS'] as const;
export const CALL_OUTCOMES = [
  'confirmed',
  'reschedule',
  'address_correction',
  'unreachable',
  'superseded',
] as const;
export type CallActor = (typeof CALL_ACTORS)[number];
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** The seven writes of the holding area and of the sender's side of a held parcel (one door, `HoldingArea.#command`). */
export const HOLD_ACTS = [
  'FOLLOW_UP',
  'ESCALATION',
  'EXTENSION',
  'REINSTATEMENT',
  'VENDOR_ASSISTANCE',
  'VENDOR_INSTRUCTION',
  'CONTACT_INSTRUCTION',
] as const;
export type HoldAct = (typeof HOLD_ACTS)[number];

/**
 * The notices of the delivery day, by the event that raises them and by whom they tell (not by the wording, which a version of the words may change): the six of a held or changed parcel (SLICE-002, B3), told to the
 * Vendor or to an individual sender, and the two texts to the recipient before delivery (B8). **The reminder of a hold is `REMINDER_VENDOR` or `REMINDER_SENDER`**; an issue raised on a parcel is `ISSUE_VENDOR` or `ISSUE_SENDER`.
 * The channel is a label of its own (`SMS`, `EMAIL`, `FEED`).
 */
export const NOTICE_KINDS = [
  'ORDER_CHANGED',
  'PARCEL_HELD',
  'ASSISTANCE',
  'ISSUE_VENDOR',
  'ISSUE_SENDER',
  'REMINDER_VENDOR',
  'REMINDER_SENDER',
  'SENDER_HELP',
  'MORNING_TEXT',
  'HEADS_UP',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * Where a notice is. **A draft is told apart from a message that left**: `DECIDED` (the day-end lane decided a recipient's text and wrote its envelope), `QUEUED` (the relay wrote the text or the e-mail for the lane to
 * send), `PUBLISHED` (the relay wrote a feed entry, which is visible at once); then what the send came to (`SENT`: the provider took it; `FAILED`: the provider refused it, or the schedule ended; `UNCERTAIN`: the answer
 * was lost and a message that is never sent twice is not sent again) and the network's word (`DELIVERED`, `NOT_DELIVERED`). A notice held back is `delivery_notices_withheld_total`, with its reason.
 */
export const NOTICE_STAGES = [
  'DECIDED',
  'QUEUED',
  'PUBLISHED',
  'SENT',
  'FAILED',
  'UNCERTAIN',
  'DELIVERED',
  'NOT_DELIVERED',
] as const;
export type NoticeStage = (typeof NOTICE_STAGES)[number];

/** The three parts of one run of the day-end lane, and what each came to in a run: it ran to its end, another worker held its place, it got no time (the run's budget was spent first), or it raised. */
export const DAY_END_PARTS = ['NOTICES', 'DRAFTS', 'CLOCK'] as const;
export const DAY_END_PART_OUTCOMES = ['DONE', 'BUSY', 'NO_TIME', 'FAILED'] as const;
export type DayEndPart = (typeof DAY_END_PARTS)[number];
export type DayEndPartOutcome = (typeof DAY_END_PART_OUTCOMES)[number];

/** What the holding area's clock did with the parcels of a page: moved to the next day's call, a sender's notice decided, a place in the senior review made, or a parcel it could not judge for want of a hold setting. */
export const HOLD_CLOCK_RESULTS = [
  'REQUEUED',
  'NOTICE_DECIDED',
  'REVIEW_PLACED',
  'UNJUDGED',
] as const;
export type HoldClockResult = (typeof HOLD_CLOCK_RESULTS)[number];

/**
 * What the latest check of the recipient's texts could not judge, by the cause: a hub with no morning time or no heads-up switch, a hub with a time, a switch or a zone value that is not usable, and a zone with a parcel
 * waiting for a heads-up that nobody has set a value for (the normal state until the owner sets one, and no alert).
 */
export const RECIPIENT_TEXTS_UNJUDGED_CAUSES = [
  'HUB_NOT_SET',
  'HUB_UNUSABLE',
  'ZONE_NOT_SET',
] as const;
export type RecipientTextsUnjudgedCause = (typeof RECIPIENT_TEXTS_UNJUDGED_CAUSES)[number];

/**
 * The four states the delivery state gauges count (SLICE-002, the owner's decision 6 of 22 December 2026; OBSERVABILITY_AND_RECOVERY.md section 4.3h): a parcel the holding area lists (`HELD`), a load approved and never
 * received (`APPROVED_NOT_RECEIVED`), a report of a load left open (`REPORT_OPEN`) and a parcel held as missing (`NOT_RECOVERED`). **A closed set, and the only label of the three series**: no hub, order, run or person is
 * one (the reading of one hub stays the officer's own lookup).
 */
export const DELIVERY_CASE_STATES = [
  'HELD',
  'APPROVED_NOT_RECEIVED',
  'REPORT_OPEN',
  'NOT_RECOVERED',
] as const;
export type DeliveryCaseState = (typeof DELIVERY_CASE_STATES)[number];
