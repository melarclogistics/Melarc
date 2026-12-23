import type { ConfirmationAttemptBody } from '../../../../platform/dispatch/confirmation-commands';
import type {
  AttemptOutcome,
  ConfirmationRecordView,
} from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';
import type { SpeakerProblem } from './receiver-choices';

/**
 * How the officer says the call went: **the contract's four outcomes and, beside them, a call that reached the recipient and agreed nothing** (`no_arrangement`, Batch 11: the recipient answered, and no day,
 * place or receiver was agreed, which none of the four says). It is a choice of the form and not a fifth outcome of the contract: it goes to the API as the `reschedule` that names no day, which the API
 * holds for the office, with no day moved, no missed call and no refusal. None is first: a call that does not get through is a routine outcome of a routine call.
 */
export const CALL_CHOICES = [
  'confirmed',
  'reschedule',
  'address_correction',
  'no_arrangement',
  'unreachable',
] as const;
export type CallChoice = (typeof CALL_CHOICES)[number];

/** The outcome the contract takes for a choice: a call that agreed nothing is a reschedule that names no day, and every other choice is its own outcome. */
export const outcomeOf = (choice: CallChoice): AttemptOutcome =>
  choice === 'no_arrangement' ? 'reschedule' : choice;

/**
 * What the call form of the record holds and sends (SLICE-002, E2; R2). **A form model is the page's own and decides nothing**: the outcome, the reason, the day and the place are what the officer
 * said the recipient said, the contract's rules (a reason exactly where the call did not get through, a note where the reason asks for one, a corrected address only with an address correction or
 * a new day, an agreement on every outcome but a call that did not get through, no time slot) are the server's, and whether an agreement settles a change of place is the server's too. This only keeps
 * the fields apart and builds the one body the contract takes, **reading each outcome's own fields and no others**, so that what an officer typed under an outcome they then left is never sent.
 * **What the recipient settled is about the place, the day and the answer it was said for** (Batch 11): a change of any of them takes the route tick away and holds the amount and the receiver as typed,
 * and the tick of one place is never sent for another (`changeCallForm`).
 */
export interface CallForm {
  readonly outcome: CallChoice | null;
  readonly reason: string;
  readonly note: string;
  /** A day (`YYYY-MM-DD`) the recipient asked for: a reschedule's, never a time. */
  readonly requestedDate: string | null;
  readonly addressText: string;
  readonly landmark: string;
  /** Where the parcel may be left or who receives it, as agreed in a confirmed call: kept as the parcel's refined place. */
  readonly refinedPlace: string;
  /** Someone else will receive it, named on the call by the recipient: a name and a number, kept as a designated receiver and never as the recipient's own number. */
  readonly receiverName: string;
  readonly receiverPhone: string;
  /** The amount the recipient was told, in cedis as typed (`35.50`); sent in whole pesewas and never worked out. */
  readonly amountTold: string;
  /** The recipient said the place they gave can be reached on the day's route: asked only where a place was given, and sent only with it. */
  readonly routeWorkable: boolean;
  /** The tick was taken away because the place, the day or how the call went changed under it: only said, so that the officer knows to tick it again if the recipient said so of the new place. */
  readonly routeCleared: boolean;
  /** The amount was typed before such a change: kept as typed, and **not sent** until the officer says it still applies, changes it or clears it. */
  readonly amountUnreviewed: boolean;
  /** The same of the receiver, whose name and number go together. */
  readonly receiverUnreviewed: boolean;
  /**
   * Who agreed to the place (Batch 13, B1): nobody named, which is the recipient, or the id of **a receiver the recipient named earlier** (an active designated receiver of this parcel, chosen from the parcel's own
   * contacts). A helper, the sender and an unknown answerer are never chosen here: they agree to nothing.
   */
  readonly speakerId: string | null;
  /**
   * The receiver whose number the officer says they checked under "Other contacts" (decision 9 of 22 December 2026): asked only where the receiver chosen still reads like another of the same name after the most digits the form
   * may write. It is of that contact alone, so choosing another takes it away.
   */
  readonly receiverChecked: string | null;
  /**
   * What the recipient said to the amount they were told (Batch 13, B2): **a quote is not a consent**. A figure typed with no answer is not ready to send, and a figure that was not agreed to is not sent as an agreement.
   * An answer is about the figure, the place, the day and the speaker it was given for: a change of any of them takes it away.
   */
  readonly amountAnswer: AmountAnswer | null;
}

/** What the recipient said to an amount they were told: that they agree to pay it, or not (no, or not yet). */
export type AmountAnswer = 'AGREED' | 'NOT_AGREED';

export const EMPTY_CALL_FORM: CallForm = {
  outcome: null,
  reason: '',
  note: '',
  requestedDate: null,
  addressText: '',
  landmark: '',
  refinedPlace: '',
  receiverName: '',
  receiverPhone: '',
  amountTold: '',
  routeWorkable: false,
  routeCleared: false,
  amountUnreviewed: false,
  receiverUnreviewed: false,
  speakerId: null,
  receiverChecked: null,
  amountAnswer: null,
};

/**
 * Whether the call, as the officer says it went, asks who agreed (Batch 14's repairs, D4): a place was given or a day was asked for. **A call that did not get through, one where no arrangement was agreed and a
 * confirmed call carry no agreement of anyone**, so nobody is asked who agreed to them and nobody is named: a receiver chosen for another answer is never kept under them.
 */
export const outcomeAsksWhoAgreed = (outcome: CallChoice | null): boolean =>
  outcome === 'address_correction' || outcome === 'reschedule';

/**
 * Whether the call, as the officer says it went, asks **who answered** (the independent review of PR #158, finding 3): a call that reached someone and agreed nothing, *No arrangement agreed*. A receiver the recipient
 * named may be the one who answered; it is kept as history and agrees to nothing. Nobody else is asked, and nobody is named under another answer.
 */
export const outcomeAsksWhoAnswered = (outcome: CallChoice | null): boolean =>
  outcome === 'no_arrangement';

/** Whether the call asks about a receiver at all: who agreed to a place or a day, or who answered a call that agreed nothing. */
export const outcomeNamesAReceiver = (outcome: CallChoice | null): boolean =>
  outcomeAsksWhoAgreed(outcome) || outcomeAsksWhoAnswered(outcome);

/** Whether nothing was chosen and nothing typed: a form with no call begun in it. */
export function isEmptyCallForm(form: CallForm): boolean {
  return (Object.keys(EMPTY_CALL_FORM) as (keyof CallForm)[]).every(
    (key) => form[key] === EMPTY_CALL_FORM[key],
  );
}

/** A place as the officer typed it, for comparing: trimmed, and every run of spaces made one. A difference of spacing is no change of place; a difference of a letter, or the place taken out, is. */
const spaced = (text: string): string => text.trim().replaceAll(/\s+/gu, ' ');
const placeKey = (form: CallForm): string =>
  `${spaced(form.addressText)}\n${spaced(form.landmark)}`;

/**
 * The form after the officer changed a field. **The one place a field is changed**, so that what a recipient settled is never carried to another place, day or answer by what was typed for the first.
 * A material change (the place: its address or its landmark, compared as words; the day, the first day chosen included; or how the call went) **takes the route tick away** and **holds the amount and the
 * receiver**: their text stays, because it is the officer's own words, and is not sent until they say it still applies (`reviewCallEvidence`), change it or clear it. A held thing is never given back by
 * typing the old place again or choosing the old answer again, because nothing remembers what the tick was for: the officer ticks it again, for the place as it is now. An edit of the amount is the
 * officer's word for the amount (and an edit of the receiver for the receiver), and a field with nothing in it holds nothing. **Who agreed is let go when the answer carries no place and no day**
 * (`outcomeAsksWhoAgreed`: a call that was not reached, one where no arrangement was agreed and a confirmed one name nobody), so that a receiver chosen for one answer is never kept, hidden, under another.
 */
export function changeCallForm(form: CallForm, patch: Partial<CallForm>): CallForm {
  const merged: CallForm = { ...form, ...patch };
  // Who agreed is about the place or the day: an answer that carries neither leaves nobody named, and the choice is made again by the officer when a place or a day comes back.
  // The question differs between the two kinds of answer (who agreed to a place or a day, who answered a call that agreed nothing), so a receiver chosen for one is let go when the answer becomes the other: it is never
  // kept, unasked, under another meaning. A receiver chosen in the same turn as the answer (a patch that names one) is the officer's choice for this answer.
  const kindOf = (outcome: CallChoice | null): 'agreed' | 'answered' | null =>
    outcomeAsksWhoAgreed(outcome) ? 'agreed' : outcomeAsksWhoAnswered(outcome) ? 'answered' : null;
  const kind = kindOf(merged.outcome);
  const asked: CallForm =
    kind !== null && (kind === kindOf(form.outcome) || patch.speakerId !== undefined)
      ? merged
      : { ...merged, speakerId: null };
  // The check is of one contact: another speaker, or nobody, takes it away.
  const next: CallForm =
    patch.receiverChecked === undefined && asked.speakerId !== form.speakerId
      ? { ...asked, receiverChecked: null }
      : asked;
  const changed =
    next.outcome !== form.outcome ||
    next.requestedDate !== form.requestedDate ||
    next.speakerId !== form.speakerId ||
    placeKey(next) !== placeKey(form);
  const ticked = patch.routeWorkable === true;
  const holdsAmount = next.amountTold.trim() !== '';
  const holdsReceiver = next.receiverName.trim() !== '' || next.receiverPhone.trim() !== '';
  const amountEdited = next.amountTold !== form.amountTold;
  const receiverEdited =
    next.receiverName !== form.receiverName || next.receiverPhone !== form.receiverPhone;
  return {
    ...next,
    // The answer to an amount is about that figure, for that place, day, outcome and speaker: any change of them takes it away, and only the officer's own choice of an answer sets it.
    amountAnswer:
      patch.amountAnswer !== undefined
        ? next.amountAnswer
        : changed || amountEdited
          ? null
          : next.amountAnswer,
    routeWorkable: changed && !ticked ? false : next.routeWorkable,
    routeCleared: ticked ? false : changed && form.routeWorkable ? true : next.routeCleared,
    amountUnreviewed: holdsAmount && !amountEdited && (form.amountUnreviewed || changed),
    receiverUnreviewed: holdsReceiver && !receiverEdited && (form.receiverUnreviewed || changed),
  };
}

/** The officer says the amount and the receiver they entered still apply to the place, the day and the answer as they are now: both are sent again. The tick is never given back: it is ticked again. */
export function reviewCallEvidence(form: CallForm): CallForm {
  return { ...form, amountUnreviewed: false, receiverUnreviewed: false };
}

/** The fields a message may mark: the same names the contract's violations use (`/reason_code`, `/note`, `/requested_date`, `/corrected_address/address`). */
export type CallField =
  | 'outcome'
  | 'reason'
  | 'note'
  | 'requestedDate'
  | 'address'
  | 'receiverName'
  | 'receiverPhone'
  | 'amountTold'
  | 'amountAnswer'
  | 'speaker';

export type CallErrors = Partial<Record<CallField, string>>;

/** A cedis amount as typed (`35`, `35.5`, `35.50`) in whole pesewas, or nothing when it is not a figure: no float is ever made of it. */
export function pesewasOf(text: string): number | undefined {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/u.exec(text.trim());
  if (match === null) return undefined;
  const [, whole, fraction = ''] = match;
  if (whole === undefined) return undefined;
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

const PHONE = /^\+?[0-9][0-9 ()-]{5,30}$/u;

/** The words the officer reads when the form is not ready: each names the field it marks. */
export const CALL_FORM_WORDS = {
  outcome: 'Choose how the call went.',
  reason: 'Choose why the call did not get through.',
  note: 'This reason needs a note. Write what was said.',
  requestedDate: 'Enter the day the recipient asked for.',
  address: 'Enter the address the recipient gave.',
  receiverName: 'Enter the receiver’s name.',
  receiverPhone: 'Enter the receiver’s number.',
  amountTold: 'Enter the amount as a figure, for example 35.50.',
  /** Said of the amount, with its figure, by `CALL_WORDS.agreed.amountNeedsAnswer`: this is the form's fallback. */
  amountAnswer: 'Say whether the recipient agreed to pay the amount.',
  speaker: 'Choose who agreed. The receiver you chose is no longer one of this parcel’s receivers.',
} as const satisfies Record<CallField, string>;

/** What is wrong with a receiver chosen as the one who agreed, as `speakerProblemOf` says it: it is no longer one of the parcel's, or it now reads like another (the same name and the same last digits). */
export const SPEAKER_PROBLEM_WORDS = {
  gone: CALL_FORM_WORDS.speaker,
  unchecked:
    'This receiver now reads like another one, so choose them again: press “Select this receiver” beside their number under “Other contacts”. The call is recorded as the contact you chose.',
  unread:
    'The receiver you chose cannot be shown until the receivers are read again, so the call is not sent. Read them again.',
} as const satisfies Record<SpeakerProblem, string>;

type Agreement = NonNullable<ConfirmationAttemptBody['agreement']>;
type Place = NonNullable<ConfirmationAttemptBody['corrected_address']>;

/** The place the recipient gave, when an address was typed: the address with its landmark. Nothing else of a place is asked for or sent. */
function placeOf(form: CallForm): Place | undefined {
  const address = form.addressText.trim();
  if (address === '') return undefined;
  const landmark = form.landmark.trim();
  return { address, ...(landmark === '' ? {} : { landmark }) };
}

/** A figure in whole pesewas as the officer reads it back, `GHS 45.00`: integer arithmetic only, no float is ever made of money. */
export const cedisText = (pesewas: number): string =>
  `GHS ${String(Math.floor(pesewas / 100))}.${String(pesewas % 100).padStart(2, '0')}`;

/**
 * What was settled on the call: **who agreed**, a receiver named on the call (a name and a number, both or neither), whether the place they gave can be reached on the day's route (only where a place was given,
 * and only when the officer ticks it) and the amount they agreed to pay. **Nothing is inferred**: an address alone is no agreement, so none is sent unless the officer filled one of the three.
 *
 * **Who spoke is the recipient unless the officer chose a receiver the recipient named earlier** (Batch 13, B1), for a place that was given or a day that was asked (Batch 14, item 02): that receiver agrees to where the
 * parcel goes, and the agreement is theirs (`DESIGNATED_RECEIVER` and that contact's id, never a name or a number the officer typed). **The speaker is kept whether or not the route has been ticked**: an unchecked route
 * is a decision still to be made, never a reason to forget who spoke (the route is sent only when it is ticked, and the request then waits for Ops, not accepted). A day a receiver asked for is recorded as the receiver's and
 * goes to Ops; the server never applies it as the recipient's. **A receiver agrees to nothing else**: it never names another receiver and never agrees to an amount, so what was typed for those is not sent while it speaks. The recipient's own agreement is as it was, with one rule more (B2): **a quote is not a consent**. A figure is sent as agreed only when the officer says the recipient agreed
 * to pay it; a figure with no answer is not ready, and a figure that was not agreed to is not an agreement (the note says what was said). The receiver is the parcel's designated receiver, never the recipient's
 * number, which no call replaces. It names no time. **An amount or a receiver entered before the place, the day, the answer or the speaker changed is held** (`changeCallForm`): it is not sent, and the call
 * is not made until the officer has looked at it.
 */
function agreementOf(
  form: CallForm,
  withPlace: boolean,
  errors: CallErrors,
  note: string,
  speakerApplies: boolean,
): Agreement | undefined {
  const route = withPlace && form.routeWorkable;
  // A receiver the recipient named earlier speaks for the place or the day: it agrees to where the parcel goes and to nothing else, and who spoke is kept whether or not the route has been judged.
  if (speakerApplies && form.speakerId !== null) {
    return {
      agreed_by: 'DESIGNATED_RECEIVER',
      receiver_contact_id: form.speakerId,
      ...(route ? { route_workable: true } : {}),
    };
  }
  const name = form.receiverName.trim();
  const phone = form.receiverPhone.trim();
  const told = form.amountTold.trim();
  const amountHeld = told !== '' && form.amountUnreviewed;
  const receiverHeld = (name !== '' || phone !== '') && form.receiverUnreviewed;
  if (amountHeld) errors.amountTold = CALL_WORDS.review.amountNeedsCheck;
  if (receiverHeld) errors.receiverName = CALL_WORDS.review.receiverNeedsCheck;
  const figure = told === '' || amountHeld ? undefined : pesewasOf(told);
  if (told !== '' && !amountHeld && figure === undefined) {
    errors.amountTold = CALL_FORM_WORDS.amountTold;
  }
  // A quote is not a consent: the figure is the agreement's only if the recipient said yes to it.
  let amount: number | undefined;
  if (figure !== undefined) {
    if (form.amountAnswer === null) {
      errors.amountAnswer = CALL_WORDS.agreed.amountNeedsAnswer(cedisText(figure));
    } else if (form.amountAnswer === 'AGREED') {
      amount = figure;
    } else if (note === '') {
      errors.note = CALL_WORDS.agreed.amountNotAgreedNote;
    }
  }
  if ((name !== '' || phone !== '') && !receiverHeld) {
    if (name === '') errors.receiverName = CALL_FORM_WORDS.receiverName;
    if (phone === '' || !PHONE.test(phone)) errors.receiverPhone = CALL_FORM_WORDS.receiverPhone;
  }
  const receiver = name !== '' && phone !== '' && !receiverHeld ? { name, phone } : undefined;
  if (receiver === undefined && amount === undefined && !route) return undefined;
  return {
    agreed_by: 'RECIPIENT',
    ...(receiver === undefined ? {} : { receiver }),
    ...(route ? { route_workable: true } : {}),
    ...(amount === undefined ? {} : { amount_due_minor: amount }),
  };
}

/**
 * The body of the call, or what is wrong with the form. `contactVersion` is the version of the facts **the call began about**, never the newest one the page has read since: a call names it, and a call
 * about facts that have since changed is kept by the server as history and refused, so a draft is never relabelled with a version the officer did not call about (`CallSection` binds a draft to it).
 * Each outcome reads its own fields: a reason only where the call did not get through; the day only with a new day; the place with an address correction and, if one was given, with a new day, **with the
 * agreement about it**; the place it may be left only with a confirmed call. **A call that reached the recipient and agreed nothing sends the version, the outcome and the note, and nothing else**: no
 * day, no place, no agreement. Nothing here sends a time window: Melarc offers none.
 */
export function buildAttempt(
  form: CallForm,
  contactVersion: string,
  reasons: readonly ReasonChoice[],
): { readonly body: ConfirmationAttemptBody } | { readonly errors: CallErrors } {
  const errors: CallErrors = {};
  const choice = form.outcome;
  if (choice === null) return { errors: { outcome: CALL_FORM_WORDS.outcome } };
  const note = form.note.trim();
  const body: { -readonly [K in keyof ConfirmationAttemptBody]: ConfirmationAttemptBody[K] } = {
    contact_version: contactVersion,
    outcome: outcomeOf(choice),
  };
  if (note !== '') body.note = note;

  if (choice === 'unreachable') {
    const reason = reasons.find((each) => each.code === form.reason);
    if (reason === undefined) errors.reason = CALL_FORM_WORDS.reason;
    else {
      body.reason_code = reason.code;
      if (reason.requiresNote && note === '') errors.note = CALL_FORM_WORDS.note;
    }
  }

  if (choice === 'confirmed') {
    const place = form.refinedPlace.trim();
    if (place !== '') body.refined_location_note = place;
    // A confirmed call has no changed place: whatever a different place was typed under another outcome stays there.
    const agreement = agreementOf(form, false, errors, note, false);
    if (agreement !== undefined) body.agreement = agreement;
  }

  if (choice === 'reschedule') {
    if (form.requestedDate === null) errors.requestedDate = CALL_FORM_WORDS.requestedDate;
    else body.requested_date = form.requestedDate;
  }

  if (choice === 'address_correction' || choice === 'reschedule') {
    // An address correction must give the place; a new day may come with one, and then the agreement is about it.
    const place = placeOf(form);
    if (place === undefined && choice === 'address_correction') {
      errors.address = CALL_FORM_WORDS.address;
    }
    if (place !== undefined) body.corrected_address = place;
    const agreement = agreementOf(form, place !== undefined, errors, note, true);
    if (agreement !== undefined) body.agreement = agreement;
  }

  // Who answered the call (finding 3): a receiver the recipient named, kept as history; never an agreement, so the body carries no agreement, day or place beside it.
  if (choice === 'no_arrangement' && form.speakerId !== null) {
    body.answered_by = { receiver_contact_id: form.speakerId };
  }
  // The recipient answered and nothing workable was agreed: no day, no place, no agreement. The note is all the held parcel will say of the call, so it is asked for (the form's rule; the server takes none).
  if (choice === 'no_arrangement' && note === '') errors.note = CALL_WORDS.noArrangement.noteNeeded;

  return Object.keys(errors).length > 0 ? { errors } : { body };
}

/** What a call was about, as the officer could see it: the number as the authorised record shows it, the place the parcel goes to and the day it is promised for. */
export interface CallAbout {
  readonly phone: string;
  /** The place as the officer read it: the address and its landmark. */
  readonly place: string;
  /** The address alone, and the landmark alone: **a landmark at the same address is not another place** (Batch 13, B1), and a change of either is told as what it is. */
  readonly address: string;
  readonly landmark: string;
  readonly day: string;
}

/**
 * What a call was begun about: **the version of the facts** the call is sent under, and what the officer could see of them then. A call is bound to it when it is started or taken over (a call with
 * nothing typed yet is still a call that began), and, for a call nobody started, from its first change, so that an answer about one number is never sent as an answer about another that the record has
 * taken since.
 */
export interface CallBasis {
  readonly version: string;
  readonly about: CallAbout;
}

const aboutOf = (record: ConfirmationRecordView): CallAbout => ({
  phone: record.card.recipient_phone,
  place: [record.card.destination.address, record.card.destination.landmark]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(', '),
  address: record.card.destination.address,
  landmark: record.card.destination.landmark ?? '',
  day: record.card.committed_date,
});

export const callBasisOf = (record: ConfirmationRecordView): CallBasis => ({
  version: record.contact_version,
  about: aboutOf(record),
});

/** Whether the record has moved to another version of the facts since the draft began: the draft is then about details that are no longer the parcel's. */
export const draftIsStale = (
  basis: CallBasis | undefined,
  record: ConfirmationRecordView,
): boolean => basis !== undefined && basis.version !== record.contact_version;

export interface DetailChange {
  readonly what: 'number' | 'place' | 'landmark' | 'day';
  readonly then: string;
  readonly now: string;
}

/** What changed between the details a call began about and the record as it reads now: the number, the place and the day, each only if it differs. A version can move for another reason (who pays), and then this is empty. */
export function detailsChangedSince(
  basis: CallBasis,
  record: ConfirmationRecordView,
): readonly DetailChange[] {
  const now = aboutOf(record);
  const changes: DetailChange[] = [];
  if (basis.about.phone !== now.phone) {
    changes.push({ what: 'number', then: basis.about.phone, now: now.phone });
  }
  if (basis.about.address !== now.address) {
    changes.push({ what: 'place', then: basis.about.place, now: now.place });
  } else if (basis.about.landmark !== now.landmark) {
    // The same address with another landmark is a refinement of the same destination, told apart from a change of address.
    changes.push({ what: 'landmark', then: basis.about.landmark, now: now.landmark });
  }
  if (basis.about.day !== now.day) {
    changes.push({ what: 'day', then: basis.about.day, now: now.day });
  }
  return changes;
}
