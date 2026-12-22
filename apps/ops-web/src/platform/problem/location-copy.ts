import type { CopyRule } from './problem-copy';

/**
 * The words of the screen of an order's changed place (SLICE-002, E5, R7: `/orders/{id}/delivery-location-change`), **drafts for the Product Owner** to review with the composed screen. They name no role,
 * key or person the API did not name, say what a state means for the officer in plain words, and **never present a missing value as an acceptable one** (a route nobody said anything about is "not said",
 * never "yes"; a request nobody decided is not told as decided). A refusal says what to do next, because a dead end misrepresents the policy, and it says that nothing was changed where that is so.
 *
 * **The words are in one place**: `LOCATION_WORDS` is what the page draws, `LOCATION_COPY` the table of refusals keyed by operation, context and code like the rest of `problem-copy.ts` (a refusal that
 * declares a `details.rule` is worded by it: `problemOf` reads the rule as the context when the page gave none), and `LOCATION_NEXT_ACTS` says, for each rule that stops an acceptance, which pages carry the
 * next act (`OperationFailure` carries the rule and not the API's `next_action`, so the next act is derived from the rule, by this table, which the API's own table is read against: `NEXT_ACTION_OF_BLOCKER`).
 * A rule this table has no words for is told in sentence case by the page and never hidden.
 */
const NOTE_REFUSED =
  'Check the note marked below: it was not accepted as written. Keep it to one line, and leave out email addresses and telephone numbers.';
const NOTE_NEEDED = 'A decline needs a note. Write why the place is declined.';
const NOTHING_CHANGED = 'Nothing was changed.';

/**
 * A rule's words for the codes it can come with: a conflict is `STATE_CONFLICT`, a refusal of what was typed is `VALIDATION_FAILED` or `REASON_REQUIRED`, and any other refusal (the contract also has a
 * `422` for a rule that is broken) needs no code. The table keeps a conflict, a missing record and an invalid request from being worded as the operation's general failure.
 */
const CODES = ['STATE_CONFLICT', 'VALIDATION_FAILED', 'REASON_REQUIRED'] as const;
const ruled = (operation: string, context: string, text: string): readonly CopyRule[] => [
  { operation, context, text },
  ...CODES.map((code) => ({ operation, context, code, text })),
];

const DECIDE = 'decideDeliveryLocationChange';

export const LOCATION_COPY: readonly CopyRule[] = [
  // The read of the requests.
  {
    operation: 'listDeliveryLocationChanges',
    text: 'The requests to change the place could not be loaded.',
  },
  {
    operation: 'listDeliveryLocationChanges',
    code: 'NOT_FOUND',
    text: 'This order could not be found.',
  },
  {
    operation: 'listDeliveryLocationChanges',
    code: 'HUB_SCOPE_VIOLATION',
    text: 'This parcel belongs to a hub your account does not work in.',
  },

  // The decision: what each refusal says, and what to do next.
  {
    operation: DECIDE,
    text: 'The decision could not be recorded. Nothing was changed: try again.',
  },
  { operation: DECIDE, code: 'NOT_FOUND', text: 'This request could not be found.' },
  {
    operation: DECIDE,
    code: 'STATE_CONFLICT',
    text: 'The requests changed after you opened them. They are read again: look at them, then decide.',
  },
  ...ruled(
    DECIDE,
    'etag_mismatch',
    'The requests changed while you were deciding. They are read again: look at them, then decide.',
  ),
  ...ruled(
    DECIDE,
    'already_decided',
    'This request has been decided already, by someone else. The requests are read again.',
  ),
  ...ruled(
    DECIDE,
    'needs_terms_change',
    `This place cannot be applied from here: the order’s terms would have to change. One officer asks for the change and another approves it, and both prices are kept. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'order_progressed',
    `This place cannot be applied: the order’s payment has moved on. Settle the payment first, then decide again. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'order_dispatched',
    `This place cannot be applied here: the parcel has been dispatched. Handle it at the next stop. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'held',
    `This place cannot be applied: the parcel is held. Resolve the hold first, then decide again. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'correction_open',
    `This place cannot be applied: a change to this order is still waiting for a decision. Decide that change first. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'order_not_confirmed',
    `This place cannot be applied: the order is not confirmed yet, so its place is changed by amending the order. ${NOTHING_CHANGED}`,
  ),
  ...ruled(
    DECIDE,
    'lane_not_supported',
    `A changed place cannot be decided here for this parcel, and there is nothing to do from this page. ${NOTHING_CHANGED}`,
  ),
  { operation: DECIDE, code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  { operation: DECIDE, context: 'note', code: 'REASON_REQUIRED', text: NOTE_NEEDED },
  { operation: DECIDE, context: 'note', code: 'VALIDATION_FAILED', text: NOTE_REFUSED },
  {
    operation: DECIDE,
    code: 'VALIDATION_FAILED',
    text: 'The decision was not accepted. Check the note if one is marked below. Otherwise read the requests again and decide again.',
  },
];

/** The pages an officer is sent to for the next act, by what each is for. The page draws a link only to a page the session may open. */
export type LocationNextPage = 'order' | 'terms-changes' | 'held-parcels';

export interface LocationNextAct {
  readonly page: LocationNextPage;
  readonly label: string;
}

/**
 * **The next act of each rule that stops an acceptance** (`NEXT_ACTION_OF_BLOCKER` of the API's `location-changes.service.ts`, read here by the rule and not by the API's own words, which `OperationFailure`
 * does not carry): the maker and checker of a change of terms (the order's page asks for it, the changes of terms decide it, and this page never decides it), the payment, the next stop, the hold, the open
 * change, the order that is not confirmed. A rule with no entry has no page to go to (the payment, the next stop, a parcel that is not for the doorstep) and its sentence says what to do.
 */
export const LOCATION_NEXT_ACTS: Readonly<Record<string, readonly LocationNextAct[]>> = {
  needs_terms_change: [
    { page: 'order', label: 'Open the order to ask for the change' },
    { page: 'terms-changes', label: 'See the changes of terms' },
  ],
  held: [{ page: 'held-parcels', label: 'See the held parcels' }],
  correction_open: [{ page: 'terms-changes', label: 'See the changes waiting for a decision' }],
  order_not_confirmed: [{ page: 'order', label: 'Open the order to amend it' }],
};

/** The rules whose refusal is a moment that has passed and not a rule of the order: the requests are read again and the officer looks at them. */
export const LOCATION_READ_AGAIN_RULES: readonly string[] = ['etag_mismatch', 'already_decided'];

/** The rules that this screen has words for, in the table above (a test holds the two together). */
export const LOCATION_RULES: readonly string[] = [
  'etag_mismatch',
  'already_decided',
  'needs_terms_change',
  'order_progressed',
  'order_dispatched',
  'held',
  'correction_open',
  'order_not_confirmed',
  'lane_not_supported',
];

/** Plain words of what the screen draws. Each is a draft, and none names a role, a key or the API's own words. */
export const LOCATION_WORDS = {
  title: 'Requests to change the place',
  loading: 'Loading the requests…',
  readAgain: 'Read again',
  backToCall: 'Back to the call',
  openOrder: 'Open the order',
  header: {
    none: 'Nobody has asked for this parcel to go to another place.',
    waiting: 'A new place was asked for. It waits for a decision.',
    latest: (outcome: string) => `The latest request was ${outcome}.`,
  },
  empty: {
    heading: 'No request to change the place',
    text: 'Nobody has asked for this parcel to go to another place.',
  },
  waitingTitle: 'Waiting for a decision',
  requestTitle: (when: string) => `Request of ${when}`,
  /** What each decision a request can have is, for the line at the top of its panel. */
  standing: {
    waiting: 'Nobody has decided this yet.',
    APPLIED_BY_RULE:
      'Applied by rule when the call was recorded: the recipient agreed and nothing stood in its way.',
    ACCEPTED: 'Accepted by an officer: the place was applied to the order.',
    DECLINED: 'Declined by an officer: the order kept its place.',
    APPLIED_BY_CHANGE:
      'Applied by a change of the order, which made exactly this place the one in force.',
  },
  /** The same, said short enough to finish a sentence. */
  outcome: {
    APPLIED_BY_RULE: 'applied by rule',
    ACCEPTED: 'accepted',
    DECLINED: 'declined',
    APPLIED_BY_CHANGE: 'applied by a change of the order',
  },
  places: {
    original: 'Original place',
    requested: 'Place asked for',
    address: 'Address',
    landmark: 'Landmark',
  },
  /** The party the request is for (`requested_by`): the business side of the order, **never the person who spoke** (that is `spoke`, from what the call recorded). */
  party: { RECIPIENT: 'The recipient', VENDOR: 'The sender' },
  /** Who spoke on the call, as the call recorded it (the agreement's speaker): what the call does not record is told as not recorded, and never as the recipient. */
  spoke: {
    RECIPIENT: 'The recipient',
    DESIGNATED_RECEIVER: 'A receiver the recipient named',
    notRecorded: 'Not recorded',
  },
  recordedBy: { RIDER: 'The rider', OPS: 'The office' },
  decidedBy: { SYSTEM: 'the system', STAFF: 'an officer' },
  facts: {
    party: 'On behalf of',
    spoke: 'Who spoke on the call',
    recorded: 'Recorded',
    note: 'Note',
    noNote: 'No note was given',
    decision: 'Decision',
    decided: 'Decided',
    decisionNote: 'Why',
    noDecisionNote: 'No note was recorded',
  },
  recordedAt: (who: string, when: string) => `${who}, ${when}`,
  decidedAt: (who: string, when: string) => `By ${who}, ${when}`,
  agreement: {
    heading: 'What the call agreed',
    none: 'No agreement was recorded for this request.',
    agreedBy: 'Agreed by',
    agreedFor: 'Agreed for',
    route: 'Route to the new place',
    applied: 'Agreement applied',
    by: {
      RECIPIENT: 'The recipient',
      DESIGNATED_RECEIVER: 'A receiver the recipient named',
    },
    routeSaid: {
      yes: 'Said to be reachable on the day’s route',
      no: 'Said not to be reachable on the day’s route',
      notSaid: 'Not said',
    },
    // The call that applied the place confirms THIS change and nothing else (B10-07): the rider's own call on the day of delivery is a separate requirement, which an Ops-only agreement leaves owing
    // (`place-agreement.db.test.ts`), so nothing here says that nobody is rung again, or that the rider's call is done or not needed.
    appliedSaid: {
      yes: 'The agreed place was applied. No repeat call is needed to confirm this change.',
      no: 'No: the call that was made has not confirmed this place',
    },
    /** The rider's own call on the day of delivery, which this page does not read: where it is seen is the parcel's call page. */
    riderCall: {
      label: 'The rider’s own call',
      text: 'A separate requirement: the rider’s own call on the day of delivery. This page does not show whether it is done.',
      link: 'See the call',
    },
  },
  acts: { accept: 'Accept this place', decline: 'Decline this place' },
  accept: {
    title: 'Accept this place?',
    consequence:
      'The place asked for is applied to the order only where it can be: in the same service area and at the same price, with nothing paid for, reserved, dispatched or held. Where it cannot, nothing is changed and you are told what to do next. The place the order had stays on record. If the recipient agreed to exactly this place on the call, that call confirms it and no repeat call is needed to confirm this change. The rider’s own call on the day of delivery is a separate requirement.',
    confirm: 'Accept this place',
  },
  decline: {
    title: 'Decline this place?',
    consequence:
      'The order keeps the place it had, and the parcel goes back to be called. Your note is kept with the request.',
    confirm: 'Decline this place',
    noteLabel: 'Why it is declined',
    noteHelp: 'One line, up to 500 characters. Leave out email addresses and telephone numbers.',
    empty: 'Write why the place is declined.',
    tooLong: 'The note is too long. Use at most 500 characters.',
    oneLine: 'Keep the note to one line.',
  },
  done: {
    ACCEPT: 'Accepted. The place that was asked for is now the place of this order.',
    DECLINE: 'Declined. The order keeps the place it had, and the parcel goes back to be called.',
    call: (sentence: string) => `Where the call stands now: ${sentence}`,
  },
  changed:
    'The requests changed while you were deciding. They are shown as they are now: look at them before you decide.',
  otherRule: (rule: string) => `The rule that stopped it: ${rule}.`,
  /** What this page shows and what it does not, in one note: the read carries no assessment, and the page builds none. */
  side: {
    heading: 'What this page shows',
    shows: 'This page shows what was recorded about each request.',
    doesNot:
      'It does not show the service area, the corridor day, the price or a check of the route. The system checks them when you accept, and says what stops it. The price is on the order’s page.',
  },
} as const;
