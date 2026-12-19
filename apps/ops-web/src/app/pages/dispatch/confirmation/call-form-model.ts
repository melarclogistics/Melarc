import type { ConfirmationAttemptBody } from '../../../../platform/dispatch/confirmation-commands';
import type {
  AttemptOutcome,
  ConfirmationRecordView,
} from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';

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
}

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
};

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
 * officer's word for the amount (and an edit of the receiver for the receiver), and a field with nothing in it holds nothing.
 */
export function changeCallForm(form: CallForm, patch: Partial<CallForm>): CallForm {
  const next: CallForm = { ...form, ...patch };
  const changed =
    next.outcome !== form.outcome ||
    next.requestedDate !== form.requestedDate ||
    placeKey(next) !== placeKey(form);
  const ticked = patch.routeWorkable === true;
  const holdsAmount = next.amountTold.trim() !== '';
  const holdsReceiver = next.receiverName.trim() !== '' || next.receiverPhone.trim() !== '';
  const amountEdited = next.amountTold !== form.amountTold;
  const receiverEdited =
    next.receiverName !== form.receiverName || next.receiverPhone !== form.receiverPhone;
  return {
    ...next,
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
  | 'amountTold';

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
} as const satisfies Record<CallField, string>;

type Agreement = NonNullable<ConfirmationAttemptBody['agreement']>;
type Place = NonNullable<ConfirmationAttemptBody['corrected_address']>;

/** The place the recipient gave, when an address was typed: the address with its landmark. Nothing else of a place is asked for or sent. */
function placeOf(form: CallForm): Place | undefined {
  const address = form.addressText.trim();
  if (address === '') return undefined;
  const landmark = form.landmark.trim();
  return { address, ...(landmark === '' ? {} : { landmark }) };
}

/**
 * What the recipient settled on the call: **who agreed is always the recipient** on this form, a receiver they named (a name and a number, both or neither), whether the place they gave can be reached
 * on the day's route (only where a place was given, and only when the officer ticks it) and the amount they were told. **Nothing is inferred**: an address alone is no agreement, so none is sent unless
 * the officer filled one of the three. The receiver is the parcel's designated receiver, never the recipient's number, which no call replaces. It names no time. **An amount or a receiver entered before
 * the place, the day or the answer changed is held** (`changeCallForm`): it is not sent, and the call is not made until the officer has looked at it.
 */
function agreementOf(
  form: CallForm,
  withPlace: boolean,
  errors: CallErrors,
): Agreement | undefined {
  const name = form.receiverName.trim();
  const phone = form.receiverPhone.trim();
  const told = form.amountTold.trim();
  const amountHeld = told !== '' && form.amountUnreviewed;
  const receiverHeld = (name !== '' || phone !== '') && form.receiverUnreviewed;
  if (amountHeld) errors.amountTold = CALL_WORDS.review.amountNeedsCheck;
  if (receiverHeld) errors.receiverName = CALL_WORDS.review.receiverNeedsCheck;
  const amount = told === '' || amountHeld ? undefined : pesewasOf(told);
  if (told !== '' && !amountHeld && amount === undefined) {
    errors.amountTold = CALL_FORM_WORDS.amountTold;
  }
  if ((name !== '' || phone !== '') && !receiverHeld) {
    if (name === '') errors.receiverName = CALL_FORM_WORDS.receiverName;
    if (phone === '' || !PHONE.test(phone)) errors.receiverPhone = CALL_FORM_WORDS.receiverPhone;
  }
  const receiver = name !== '' && phone !== '' && !receiverHeld ? { name, phone } : undefined;
  const route = withPlace && form.routeWorkable;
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
    const agreement = agreementOf(form, false, errors);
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
    const agreement = agreementOf(form, place !== undefined, errors);
    if (agreement !== undefined) body.agreement = agreement;
  }

  // The recipient answered and nothing workable was agreed: no day, no place, no agreement. The note is all the held parcel will say of the call, so it is asked for (the form's rule; the server takes none).
  if (choice === 'no_arrangement' && note === '') errors.note = CALL_WORDS.noArrangement.noteNeeded;

  return Object.keys(errors).length > 0 ? { errors } : { body };
}

/** What a call was about, as the officer could see it: the number as the authorised record shows it, the place the parcel goes to and the day it is promised for. */
export interface CallAbout {
  readonly phone: string;
  readonly place: string;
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
  readonly what: 'number' | 'place' | 'day';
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
  if (basis.about.place !== now.place) {
    changes.push({ what: 'place', then: basis.about.place, now: now.place });
  }
  if (basis.about.day !== now.day) {
    changes.push({ what: 'day', then: basis.about.day, now: now.day });
  }
  return changes;
}
