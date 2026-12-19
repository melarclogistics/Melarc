import type { ConfirmationAttemptBody } from '../../../../platform/dispatch/confirmation-commands';
import type { AttemptOutcome } from '../../../../platform/dispatch/confirmation-shape';
import type { ReasonChoice } from '../../../../platform/reasons/reason-definitions';

/**
 * What the call form of the record holds and sends (SLICE-002, E2; R2). **A form model is the page's own and decides nothing**: the outcome, the reason, the day and the place are what the officer
 * said the recipient said, the contract's rules (a reason exactly where the call did not get through, a note where the reason asks for one, a corrected address only with an address correction or
 * a new day, no time slot) are the server's, and this only keeps the fields apart and builds the one body the contract takes. Four outcomes, none first: a call that does not get through is a routine
 * outcome of a routine call.
 */
export interface CallForm {
  readonly outcome: AttemptOutcome | null;
  readonly reason: string;
  readonly note: string;
  /** A day (`YYYY-MM-DD`) the recipient asked for: a reschedule's, never a time. */
  readonly requestedDate: string | null;
  readonly addressText: string;
  readonly landmark: string;
  /** Where the parcel may be left or who receives it, as agreed in this call: kept as the parcel's refined place. */
  readonly refinedPlace: string;
  /** Someone else will receive it, named on the call: a name and a number. */
  readonly receiverName: string;
  readonly receiverPhone: string;
  /** The amount the recipient was told, in cedis as typed (`35.50`); sent in whole pesewas and never worked out. */
  readonly amountTold: string;
  /** The recipient said the agreed place can be reached on the day's route. */
  readonly routeWorkable: boolean;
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
};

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

/**
 * The body of the call, or what is wrong with the form. `contactVersion` is the version of the facts **as the page read them**: a call names it, and a call about facts that have since changed is
 * kept by the server as history and refused, so this never sends a version the officer did not see. Nothing here sends a time window: Melarc offers none.
 */
export function buildAttempt(
  form: CallForm,
  contactVersion: string,
  reasons: readonly ReasonChoice[],
): { readonly body: ConfirmationAttemptBody } | { readonly errors: CallErrors } {
  const errors: CallErrors = {};
  const outcome = form.outcome;
  if (outcome === null) return { errors: { outcome: CALL_FORM_WORDS.outcome } };
  const note = form.note.trim();
  const body: { -readonly [K in keyof ConfirmationAttemptBody]: ConfirmationAttemptBody[K] } = {
    contact_version: contactVersion,
    outcome,
  };
  if (note !== '') body.note = note;

  if (outcome === 'unreachable') {
    const reason = reasons.find((each) => each.code === form.reason);
    if (reason === undefined) errors.reason = CALL_FORM_WORDS.reason;
    else {
      body.reason_code = reason.code;
      if (reason.requiresNote && note === '') errors.note = CALL_FORM_WORDS.note;
    }
  }

  if (outcome === 'reschedule') {
    if (form.requestedDate === null) errors.requestedDate = CALL_FORM_WORDS.requestedDate;
    else body.requested_date = form.requestedDate;
  }

  const address = form.addressText.trim();
  if (outcome === 'address_correction' && address === '') errors.address = CALL_FORM_WORDS.address;
  // A new day may come with a new place; an address correction must.
  if ((outcome === 'address_correction' || outcome === 'reschedule') && address !== '') {
    const landmark = form.landmark.trim();
    body.corrected_address = { address, ...(landmark === '' ? {} : { landmark }) };
  }

  if (outcome === 'confirmed') {
    const place = form.refinedPlace.trim();
    if (place !== '') body.refined_location_note = place;
    const name = form.receiverName.trim();
    const phone = form.receiverPhone.trim();
    const told = form.amountTold.trim();
    const amount = told === '' ? undefined : pesewasOf(told);
    if (told !== '' && amount === undefined) errors.amountTold = CALL_FORM_WORDS.amountTold;
    if (name !== '' || phone !== '') {
      if (name === '') errors.receiverName = CALL_FORM_WORDS.receiverName;
      if (phone === '' || !PHONE.test(phone)) errors.receiverPhone = CALL_FORM_WORDS.receiverPhone;
    }
    if (name !== '' || phone !== '' || amount !== undefined || form.routeWorkable) {
      body.agreement = {
        agreed_by: 'RECIPIENT',
        ...(name !== '' && phone !== '' ? { receiver: { name, phone } } : {}),
        ...(form.routeWorkable ? { route_workable: true } : {}),
        ...(amount === undefined ? {} : { amount_due_minor: amount }),
      };
    }
  }

  return Object.keys(errors).length > 0 ? { errors } : { body };
}
