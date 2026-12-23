import type { CopyRule } from './problem-copy';

/**
 * The words of the recipient-confirmation screens (SLICE-002, E2), keyed by operation, context and code like the rest of the table, and proposed for the Product Owner to review with the composed
 * screens. A refusal that declares a `details.rule` is worded by it (`problemOf` reads the rule as the context when the page gave none), and a rule with no words falls back to the operation's own.
 * No wording names a role, a key, the number of a recipient, a price or a count the page worked out; a refusal says what to do next, because a dead end misrepresents the policy.
 */
const CHANGED =
  'This parcel changed after you opened it: someone else may have acted on it. Read it again to see where it stands.';
const OTHER_HUB = 'This parcel belongs to a hub your account does not work in.';
const NOT_FOUND = 'This parcel could not be found.';
const NOTE_REFUSED =
  'Check the note marked below: it was not accepted as written. Keep it to one line, and leave out email addresses and telephone numbers.';
/** What a held parcel that waits for the office says, as a refusal of a call and as the section of the call says it before any call is tried: one sentence, in one place. */
const AWAITS_OPS =
  'This parcel is waiting for the office to settle what the recipient asked. Another call can be recorded once that is settled.';

/**
 * A rule's words for the codes it can come with: a conflict is `STATE_CONFLICT`, a refusal of what was typed is `VALIDATION_FAILED` or `REASON_REQUIRED`, and any other refusal needs no code. The table
 * keeps a conflict, a missing record and an invalid request from being worded as the operation's general failure, so each says which it is.
 */
const CODES = ['STATE_CONFLICT', 'VALIDATION_FAILED', 'REASON_REQUIRED'] as const;
const ruled = (operation: string, context: string, text: string): readonly CopyRule[] => [
  { operation, context, text },
  ...CODES.map((code) => ({ operation, context, code, text })),
];

export const DISPATCH_COPY: readonly CopyRule[] = [
  // The reads of the queue and the record.
  {
    operation: 'listRecipientConfirmations',
    text: 'The parcels waiting for a call could not be loaded.',
  },
  {
    operation: 'listRecipientConfirmations',
    code: 'VALIDATION_FAILED',
    text: 'That filter was not accepted. Choose one of the views and one of the runs listed.',
  },
  {
    operation: 'listRecipientConfirmations',
    context: 'cursor',
    code: 'VALIDATION_FAILED',
    text: 'That page of the list could not be opened: its place in the list was not accepted. Go back to the first page to start again.',
  },
  { operation: 'getRecipientConfirmation', text: 'The call of this parcel could not be loaded.' },
  { operation: 'getRecipientConfirmation', code: 'NOT_FOUND', text: NOT_FOUND },
  { operation: 'getRecipientConfirmation', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'lookupRecords',
    context: 'recipients',
    text: 'The search could not be finished. Try again.',
  },
  {
    operation: 'lookupRecords',
    context: 'recipients',
    code: 'VALIDATION_FAILED',
    text: 'Type at least two characters, and at most 64, to search.',
  },
  {
    operation: 'listOrderContacts',
    text: 'The other contacts of this parcel could not be loaded.',
  },
  {
    operation: 'getOrderContactException',
    text: 'What happened to the sender’s notices could not be loaded.',
  },
  { operation: 'listHeldParcels', text: 'The held parcels could not be loaded.' },
  {
    operation: 'listHeldParcels',
    code: 'VALIDATION_FAILED',
    text: 'That filter was not accepted. Choose one of the headings listed.',
  },
  ...ruled(
    'listReasonDefinitions',
    'call',
    'The reasons for a call that did not get through could not be loaded, so a call that did not get through cannot be recorded yet. Try again.',
  ),

  // The acts of a call.
  { operation: 'claimRecipientCall', text: 'The call could not be started. Try again.' },
  {
    operation: 'claimRecipientCall',
    code: 'STATE_CONFLICT',
    text: 'Someone else is calling this recipient. Take the call over only if that is what you mean.',
  },
  {
    operation: 'recordConfirmationAttempt',
    text: 'The call could not be recorded. Nothing was saved: try again.',
  },
  {
    operation: 'recordConfirmationAttempt',
    code: 'STATE_CONFLICT',
    text: 'The details changed while you were calling. Check them and call again.',
  },
  ...ruled(
    'recordConfirmationAttempt',
    'contact_superseded',
    'The details changed while you were calling. This call was kept as history. Check the new details and call again.',
  ),
  // The four refusals of a call that is not asked for: each says what is true of the parcel, never that the details changed.
  ...ruled('recordConfirmationAttempt', 'awaits_ops', AWAITS_OPS),
  ...ruled(
    'recordConfirmationAttempt',
    'already_confirmed',
    'The rider has already confirmed this parcel for its delivery day, so it needs no further call.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'checkpoint_closed',
    'The run this parcel is on has left, so a call can no longer be recorded here.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'order_not_awaiting',
    'This parcel no longer waits for a call from its recipient. Read it again to see where it stands.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'refusal_needs_reinstatement',
    'This parcel was refused. It needs the recipient’s agreement and the sender’s confirmation before it can be called again.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'reason_required',
    'Choose why the call did not get through.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'reason_checkpoint',
    'That reason is not one for a call before dispatch. Choose another.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'reason_not_carried',
    'A reason is only given when the call did not get through.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'note_required',
    'This reason needs a note. Write what was said.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'time_slot_not_offered',
    'Melarc offers no delivery time. Record the day, the place or the receiver that was agreed.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'corrected_address_required',
    'An address correction needs the address the recipient gave.',
  ),
  ...ruled(
    'recordConfirmationAttempt',
    'requested_date_past',
    'That day has passed. Choose a day from today.',
  ),
  {
    operation: 'recordConfirmationAttempt',
    code: 'VALIDATION_FAILED',
    text: 'Some of what was entered was not accepted. Check the fields marked below.',
  },
  {
    operation: 'escalateRecipientConfirmation',
    text: 'The parcel could not be sent for a senior decision. Nothing was saved: try again.',
  },
  { operation: 'escalateRecipientConfirmation', code: 'STATE_CONFLICT', text: CHANGED },
  {
    operation: 'reinstateRefusedConfirmation',
    text: 'That word could not be recorded. Nothing was saved: try again.',
  },
  { operation: 'reinstateRefusedConfirmation', code: 'STATE_CONFLICT', text: CHANGED },
  ...ruled(
    'reinstateRefusedConfirmation',
    'already_recorded',
    'That word is recorded already. The other one is still needed.',
  ),
  ...ruled('reinstateRefusedConfirmation', 'not_refused', 'This parcel has no refusal to answer.'),

  // The morning text sent early: each refusal says what comes next.
  {
    operation: 'sendPreDeliverySms',
    text: 'The delivery text could not be sent. Nothing was sent: it goes at the next check.',
  },
  ...ruled(
    'sendPreDeliverySms',
    'not_on_a_run',
    'The parcel is not on a run for today, so no text can go. Put it on a run first.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'not_promised_today',
    'This parcel is not promised for today, so no text can go.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'held',
    'This parcel is held, so no text can go. Resolve what holds it first.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'amount_unresolved',
    'The amount the recipient owes is not settled, so no text can go. Settle who pays first.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'no_number',
    'The parcel has no usable number for the recipient, so no text can go.',
  ),
  ...ruled('sendPreDeliverySms', 'day_ended', 'The delivery day has ended, so no text can go.'),
  // The scheduled decision of this parcel's text failed and nothing has decided it since (Batch 14's repairs, E): the record tells it as missed and does not offer the send, and the send is refused the same way.
  ...ruled(
    'sendPreDeliverySms',
    'text_missed',
    'The check that decides this text failed for this parcel, so no text can go from here. Tell the recipient yourself on the call.',
  ),
  // The three rules of the contract's nine that had no words (a hub that has set no time is asked for the early send like any other, and a rule with no words is told as "this record changed").
  ...ruled(
    'sendPreDeliverySms',
    'not_doorstep',
    'This parcel is not for a doorstep delivery, so no text can go.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'not_cleared',
    'The delivery is not paid for or reserved yet, so no text can go. Settle that first.',
  ),
  ...ruled(
    'sendPreDeliverySms',
    'awaits_ops',
    'The call needs the office, so no text can go. Settle what the recipient asked first.',
  ),

  // The other contacts of a parcel.
  {
    operation: 'addOrderContact',
    text: 'The contact could not be added. Nothing was saved: try again.',
  },
  {
    operation: 'addOrderContact',
    code: 'VALIDATION_FAILED',
    text: 'The contact was not accepted. Check the number and the name marked below.',
  },
  { operation: 'confirmOrderContact', text: 'The contact could not be confirmed. Try again.' },
  { operation: 'endOrderContact', text: 'The contact could not be ended. Try again.' },

  // The sender's answer and its application.
  {
    operation: 'recordContactInstruction',
    text: 'The sender’s answer could not be recorded. Nothing was saved: try again.',
  },
  {
    operation: 'recordContactInstruction',
    code: 'VALIDATION_FAILED',
    context: 'note',
    text: NOTE_REFUSED,
  },
  {
    operation: 'recordContactInstruction',
    code: 'VALIDATION_FAILED',
    text: 'The sender’s answer was not accepted. Check the fields marked below.',
  },
  ...ruled(
    'getOrder',
    'correction',
    'The order could not be read, so the corrected number cannot be applied yet. Try again.',
  ),
  // Applying the corrected number is `correctOrderRecipient`, which the order screens already word (orders-copy.ts): its refusals are theirs.

  // The holding area.
  {
    operation: 'recordHoldFollowUp',
    text: 'The follow-up could not be recorded. Nothing was saved: try again.',
  },
  {
    operation: 'recordHoldFollowUp',
    code: 'VALIDATION_FAILED',
    context: 'note',
    text: NOTE_REFUSED,
  },
  {
    operation: 'recordHoldFollowUp',
    code: 'VALIDATION_FAILED',
    text: 'The follow-up was not accepted. Check the date and the note marked below.',
  },
  {
    operation: 'decideHoldExtension',
    text: 'The extension could not be granted. Nothing was saved: try again.',
  },
  ...ruled(
    'decideHoldExtension',
    'extension_used',
    'This parcel has had its extension already. A parcel has one.',
  ),
  ...ruled(
    'decideHoldExtension',
    'extension_deadline_passed',
    'The time for an extension has passed for this parcel.',
  ),
  ...ruled(
    'decideHoldExtension',
    'extension_physical_hold',
    'There is no extension for a parcel that is missing, damaged or under a physical investigation. Waiting does not change that.',
  ),
  ...ruled(
    'decideHoldExtension',
    'extension_order_denied',
    'There is no extension for an order the recipient denied. Waiting does not answer a denial.',
  ),
  {
    operation: 'decideHoldExtension',
    code: 'VALIDATION_FAILED',
    text: 'The extension was not accepted. Check the reason and the sender’s agreement marked below.',
  },
];

/**
 * The words of the call form that are not a refusal (SLICE-002, Batch 11): **drafts for the Product Owner**, in the one file the call's words are in, held by `dispatch-copy.test.ts`.
 *
 * `noArrangement` is the choice of a call that **reached the recipient and agreed nothing** (the recipient leaves the office at 2 pm, which the route cannot do; no other place, person or day), and how
 * the record tells it. It is told as a reached call that left the parcel held for the office, **never as a missed call, a refusal, a charge, a delivery time or an arrangement nobody made**.
 * `review` is what the form says when the place, the day or how the call went changed under what the officer had entered: the tick for the route is taken away, and the amount and the receiver are
 * kept as typed but held, never sent for the new place by what was said about the old. `begun` is the warning of a call that was begun and has nothing typed yet when the details change.
 */
export const CALL_WORDS = {
  noArrangement: {
    /** The choice, as the officer reads it among how the call went. */
    label: 'No arrangement agreed',
    help: 'The recipient answered, but nothing workable was agreed: no other day, place or receiver. The parcel stays held for the office.',
    /** The note is required for this choice: it is the only explanation the held parcel will have. */
    noteNeeded: 'Write what was said. It is what the office reads about this parcel.',
    /** How a call that named no day is told in the calls so far. */
    history: 'No arrangement agreed',
    historyDetail: 'The recipient was reached. No day, place or receiver was agreed.',
    /** Said of a call that counts: a call kept as history held nothing. */
    historyHeld: 'The parcel stays held for the office.',
    /** The sentence under the code of a held parcel whose last call that counts was this one. */
    sentence:
      'The recipient was reached and nothing workable was agreed. The parcel is held for the office.',
  },
  review: {
    title: 'The place, the day or how the call went changed',
    routeRemoved:
      'The tick for the route was removed. Tick it again only if the recipient said this place can be reached on the day’s route.',
    amountHeld:
      'The amount was entered before the change. It is kept here and is not sent until you say it still applies, change it or clear it.',
    receiverHeld:
      'The receiver was entered before the change. It is kept here and is not sent until you say it still applies, change it or clear it.',
    stillApplies: 'This still applies',
    amountNeedsCheck:
      'Check the amount: it was entered before the change. Say it still applies, change it or clear it.',
    receiverNeedsCheck:
      'Check the receiver: it was entered before the change. Say it still applies, change it or clear it.',
  },
  /**
   * Who agreed, and whether the amount was agreed (Batch 13, B1 and B2 of the second audit): drafts for the Product Owner. **A quote is not a consent**: a figure is sent as agreed only with the recipient's yes, and
   * a receiver the recipient named earlier agrees to where the parcel goes and to nothing else (the recipient names another receiver and agrees to an amount, and no helper, sender or unknown answerer agrees to a change).
   */
  agreed: {
    speakerLegend: 'Who agreed to the place?',
    /** The choice on a call that agreed nothing: who answered it, kept as history and never as an agreement. */
    answererLegend: 'Who answered the call?',
    answererHelp:
      'Say it only if a receiver the recipient named answered. It is kept as history for the office and agrees to nothing: the parcel stays held, with no day, and the recipient has still not been reached.',
    recipient: 'The recipient',
    receiverNamed: (name: string): string => `${name}, a receiver the recipient named`,
    receiverUnnamed: 'A receiver the recipient named',
    /** Said beside a receiver wherever there is more than one to choose from, or the name is missing, from the last digits of the number the officer is authorised to read: never the number. */
    receiverHint: (digits: string): string => `number ends ${digits}`,
    /**
     * Said when two receivers have the same name and still read alike after the most digits the form may write (decision 9 of 22 December 2026; the independent review of PR #158, finding 2): **a label that two receivers share
     * chooses nobody**, so such a receiver is chosen where its number is read, by the action beside it under “Other contacts”, and the call is recorded as that contact, by its identifier.
     */
    receiversCheck:
      'Two receivers the recipient named have the same name and the same number ending, so this list cannot tell them apart. Under “Other contacts”, read each number and press “Select this receiver” beside the one who spoke: the call is recorded as that contact.',
    /** The reason said beside a receiver that cannot be chosen by its label. */
    receiverChooseInContacts: 'Choose it under “Other contacts”',
    /** The action beside a receiver's number under “Other contacts”, and what it says once it is the one chosen. */
    selectReceiver: 'Select this receiver',
    selectReceiverFor: (who: string, phone: string): string =>
      `Select this receiver: ${who}, ${phone}`,
    receiverSelected: 'Chosen as the one who agreed',
    receiverHelp:
      'A receiver the recipient named can agree to where the parcel goes and to a new day. Only the recipient can name another receiver or agree to an amount.',
    /** Said while a receiver speaks for a new day (the owner's decision 2 of 22 December 2026): the receiver may give a day the ordinary rule accepts, as the recipient may, and the call is recorded as the receiver's. */
    receiverDayHelp:
      'A receiver the recipient named can agree to where the parcel goes and to a new day the ordinary rule accepts, as the recipient can: the call is recorded as the receiver’s. A day the rule does not accept, or one that changes the price, is held and Ops decides it. Only the recipient can agree to an amount.',
    someoneElse:
      'Someone else who answered cannot agree to a change. Record that call as one that did not get through, with the reason “Someone else answered”, and say who in the note.',
    receiversLoading: 'Reading the receivers the recipient named…',
    receiversFailed:
      'The receivers the recipient named could not be read. The call can be recorded as the recipient’s.',
    tryAgain: 'Try again',
    amountLegend: (amount: string): string => `Did the recipient agree to pay ${amount}?`,
    amountYes: 'Yes, they agreed to pay it',
    amountNo: 'No, or not yet. It is not recorded as agreed',
    amountNeedsAnswer: (amount: string): string =>
      `Say whether the recipient agreed to pay ${amount}.`,
    amountNotAgreedNote:
      'Write what the recipient said about the amount. It is not recorded as agreed.',
  },
  begun: {
    about: 'You began this call about the earlier details, not the ones on the record now.',
    newCall: 'A new call is about the details as they are now.',
  },
  /**
   * A held parcel, as the call section tells it (Batch 12, finding A of the review of Batch 11; contract 5.191.0). `followUp` is said above the form of **a hold that names nothing** (`held_for_arrangement`: a call
   * reached the recipient and agreed nothing, and nothing waits for Ops), where an officer's call is taken again; it claims nothing but what happened. `awaitsOffice` is said instead of the form for every other held
   * parcel, which waits for the office: the words of the refusal the server gives a call there (`awaits_ops`), so that the officer is not led to a form that would be refused.
   */
  /**
   * **The one call a held parcel takes while a change waits for the recipient's agreement** (Batch 14's repairs, C2). The amount, the place and the day are the API's own; the officer says only that the recipient agreed to
   * exactly that. **Drafts for the Product Owner.**
   */
  agreementFollowUp: {
    title: 'A change is waiting for the recipient\u2019s agreement',
    askPlace: (amount: string, place: string, day: string): string =>
      `The recipient is to agree to pay ${amount} for the delivery to ${place} on ${day}. The change that raises what they pay cannot be approved without it.`,
    askDay: (amount: string, day: string): string =>
      `The recipient is to agree to pay ${amount} for the delivery on ${day}. The change that raises what they pay cannot be approved without it.`,
    only: 'If the recipient has just agreed to exactly this on a call, record it here. Nothing else of the parcel changes: the request that is waiting stays as it is, and a senior officer decides the change. Any other call on this parcel waits for the office.',
    act: (amount: string): string => `The recipient agreed to pay ${amount}`,
  },
  held: {
    followUp:
      'A call reached the recipient and nothing was agreed. Record what is agreed on this call.',
    awaitsOffice: AWAITS_OPS,
  },
  /**
   * **A day a receiver asked for that the ordinary rule did not accept** (Batch 14's repairs, D2; contract 5.204.0; since the owner's decision 2 of 22 December 2026 a receiver's routine day is applied as the recipient's, so this is the day it is not): kept as the receiver's and held for the office, told to the next officer from the record alone: who
   * asked for it, which day, and the promise that still stands. **Drafts for the Product Owner.** A receiver is named only where the contacts name it, and what the call did not record is told as not recorded,
   * never as the recipient.
   */
  receiverDay: {
    title: 'A receiver asked for another day',
    /** The receiver, as the contacts name it: the name beside the part it plays, or the part alone. */
    who: (name: string | null): string =>
      name === null ? 'A receiver the recipient named' : `A receiver the recipient named (${name})`,
    asked: (who: string, day: string): string => `${who} asked for ${day}.`,
    standing: (promised: string): string =>
      `The ordinary rule does not accept this day (or it changes the price), so nothing was moved: the parcel is still promised for ${promised}. The office decides the day.`,
  },
  /** What the calls so far say of who asked for the day a call named (Batch 14's repairs, D2): as the call recorded it, and never the recipient for a call that recorded nobody. */
  history: {
    askedByRecipient: 'The recipient asked for it.',
    askedBy: (who: string): string => `${who} asked for it.`,
    askedByNobodyRecorded: 'Who asked for it was not recorded.',
    /** Who answered a call that agreed nothing (the independent review of PR #158, finding 3): told only where the call recorded it, and never as the recipient where it did not. **Drafts for the Product Owner.** */
    answeredBy: (who: string): string =>
      `${who} answered. Nothing was agreed, so nothing is agreed in the recipient’s name.`,
  },
  /**
   * How the queue tells a reschedule as the last call of a parcel (Batch 12): **a queue item carries the outcome and no day**, so the last call may have asked for another day or reached the recipient and
   * agreed nothing. The words are true of both; the record, which carries each call's day, tells which.
   */
  lastCall: {
    reschedule: 'Arrangement discussed',
  },
} as const;

/**
 * The words of the delivery text on the record that are not a refusal (SLICE-002, Batch 12, finding F3): **drafts for the Product Owner**, held by `dispatch-copy.test.ts`.
 *
 * `notConfigured` is a hub that has set no time (settings: `delivery_morning_sms_time`, unset: nothing is sent by the schedule, and an officer may still send the text). **Since Batch 13 (C3) the record judges the
 * parcel whether or not the hub has a time** (migration 0250): a parcel something holds back is told as blocked, with its reason, and `NOT_CONFIGURED` is a parcel nothing holds back. The words say that nothing goes
 * by itself and that the officer may send it now, and that it is checked again when they do (the request judges the parcel again at the send); **they never promise a scheduled send**. `consequence` is what the
 * question of the early send says of it: the text goes once, and nothing else sends it.
 */
export const MORNING_WORDS = {
  /** Said of a text that reads "not due yet" for a parcel of a draft of a later day (Batch 14, item 05): it goes on its own day, so no early send is offered. */
  laterDay: 'This text is for a later day. It goes on its own day: nothing sends it early.',
  notConfigured: {
    nothingByItself: 'No time is set for this hub, so nothing is sent by itself.',
    maySend:
      'Nothing holds this parcel back: you can send it now. It is checked again when you do.',
    consequence:
      'The recipient is told the parcel comes today and what they owe. It goes once, and nothing else sends it.',
  },
} as const;
