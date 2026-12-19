import type { CommitmentRevisionBody } from '../../../../platform/dispatch/commitment-commands';
import type { RevisionParty, RevisionReason } from '../../../../platform/dispatch/commitment-shape';
import { calendarDateOf } from '../../../../platform/pickup/pickup-shape';

/**
 * What the form that moves a day holds and sends (SLICE-002, E5, R8). **A form model is the page's own and decides nothing**: whether a day is served, inside the window, at the same price, held, on a
 * draft or past dispatch is the server's, and a refusal says which (`commitment-copy.ts`). This keeps the three fields apart, **never chooses for the officer** (no party, no reason and no day is
 * preselected, and a party with only one reason of its own still has it chosen), and builds the one body the contract takes: **a day, the party that asked and a reason that belongs to that party, and
 * nothing else.** The contract has no member for a time of day and Melarc offers none, so the form has no field for one.
 *
 * **The reason belongs to the party that asked** (the contract's own rule, `reviseDeliveryCommitment`: `VALIDATION_FAILED` with the rule `reason_party` otherwise): the recipient's is `CUSTOMER_DEFERRED`, the
 * sender's `SENDER_SCHEDULED`, Melarc's `CORRIDOR_SCHEDULE` and `MELARC_DELAY`. `CONTACT_UNSUCCESSFUL` is the system's alone (nobody was reached and the next day was queued) and is offered to no officer.
 * `test/dispatch-commitment-contract.test.ts` holds this pairing to the contract's words.
 */
export const REASONS_OF_PARTY: Readonly<Record<RevisionParty, readonly RevisionReason[]>> = {
  RECIPIENT: ['CUSTOMER_DEFERRED'],
  SENDER: ['SENDER_SCHEDULED'],
  MELARC: ['CORRIDOR_SCHEDULE', 'MELARC_DELAY'],
};

/** The parties an officer may say asked, in the order the form asks: the recipient, the sender, Melarc. **The system is never one**: it moves a day on its own. */
export const ASKING_PARTIES = [
  'RECIPIENT',
  'SENDER',
  'MELARC',
] as const satisfies readonly RevisionParty[];

export interface MoveForm {
  /** The new day (`YYYY-MM-DD`), never a time. */
  readonly day: string | null;
  readonly party: RevisionParty | '';
  readonly reason: RevisionReason | '';
}

export const EMPTY_MOVE_FORM: MoveForm = { day: null, party: '', reason: '' };

/** Whether nothing was chosen: a form with no move begun in it. */
export function isEmptyMoveForm(form: MoveForm): boolean {
  return form.day === null && form.party === '' && form.reason === '';
}

/** The fields a message may mark. */
export type MoveField = 'day' | 'party' | 'reason';
export type MoveErrors = Partial<Record<MoveField, string>>;

/** The words the officer reads when the form is not ready: each names the field it marks. */
export const MOVE_FORM_WORDS = {
  day: 'Choose the new day.',
  party: 'Choose who asked for the new day.',
  reason: 'Choose why the day is moved.',
  pair: 'That reason is not one of the party that asked. Choose another.',
} as const;

const owns = (party: RevisionParty, reason: string): boolean =>
  (REASONS_OF_PARTY[party] as readonly string[]).includes(reason);

/** A new party: **a reason that is not theirs is cleared**, so that a pair is never one the officer cannot see; one that is theirs stays. */
export function changeParty(form: MoveForm, party: RevisionParty): MoveForm {
  return {
    ...form,
    party,
    reason: form.reason !== '' && owns(party, form.reason) ? form.reason : '',
  };
}

/**
 * The body of the one request, or **where the form is not ready**: the day (a whole real day, as the date field gives one), the party, and a reason that belongs to the party. A form that is not ready sends
 * nothing; a missing field is marked by its own words, and a reason that is not the party's is marked on the reason.
 */
export function buildRevision(
  form: MoveForm,
): { readonly body: CommitmentRevisionBody } | { readonly errors: MoveErrors } {
  const errors: { day?: string; party?: string; reason?: string } = {};
  const day = form.day === null ? undefined : calendarDateOf(form.day);
  if (day === undefined) errors.day = MOVE_FORM_WORDS.day;
  if (form.party === '') errors.party = MOVE_FORM_WORDS.party;
  if (form.reason === '') errors.reason = MOVE_FORM_WORDS.reason;
  else if (form.party !== '' && !owns(form.party, form.reason))
    errors.reason = MOVE_FORM_WORDS.pair;
  if (
    Object.keys(errors).length > 0 ||
    day === undefined ||
    form.party === '' ||
    form.reason === ''
  ) {
    return { errors };
  }
  return {
    body: {
      committed_date: day,
      requested_by_party: form.party,
      change_reason_code: form.reason,
    },
  };
}
