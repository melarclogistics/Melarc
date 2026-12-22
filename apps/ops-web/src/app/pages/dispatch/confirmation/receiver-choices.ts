import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';

/**
 * Who may be named as the one who agreed to a place (SLICE-002, Batch 13, B1; Batch 14's repairs, D3 and D4). **A receiver the recipient named earlier is chosen by what the officer can read on the form**, so the
 * form must tell the receivers apart reliably or not offer them: no rule of words about names can do the first (a name of two letters, a nickname and its name, two spellings, a title), so **every receiver
 * shows the last three digits of its number whenever there is more than one to choose from**, and one with no name always does (never the number: the full number is in the contacts, for the officer who may read it).
 * **Two receivers that still read alike, the same name and the same last digits, cannot be chosen**: nothing on the form says which of them spoke, and an agreement recorded as the wrong one's is a wrong
 * record of who consented. The way to settle it is in the contacts, where the numbers are, and the recipient can still be chosen.
 */

/** A receiver as the call form is given it: the name as it was recorded and the last digits of the number the officer is authorised to read (never the number). */
export interface ReceiverOffer {
  readonly id: string;
  readonly name: string | null;
  readonly hint: string | null;
}

/** A receiver as the form draws it. */
export interface ReceiverChoice {
  readonly id: string;
  readonly label: string;
  /** Another receiver has the same name and the same last digits: this one cannot be told from it on the form, so it cannot be chosen as the one who spoke. */
  readonly alike: boolean;
}

const recordedName = (offer: ReceiverOffer): string | null =>
  offer.name !== null && offer.name.trim() !== '' ? offer.name.trim() : null;

/** A name as it is compared: without capitals, accents or the spaces and marks between its words. A name that is the same is the same however it was typed. */
const nameKey = (offer: ReceiverOffer): string =>
  (recordedName(offer) ?? '')
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .join(' ');

const readAlike = (a: ReceiverOffer, b: ReceiverOffer): boolean =>
  a.id !== b.id && nameKey(a) === nameKey(b) && a.hint === b.hint;

/** The receivers as the speaker choice draws them, each with its label and whether it can be chosen. */
export function receiverChoicesOf(offers: readonly ReceiverOffer[]): readonly ReceiverChoice[] {
  const several = offers.length > 1;
  return offers.map((offer) => {
    const name = recordedName(offer);
    const base =
      name === null ? CALL_WORDS.agreed.receiverUnnamed : CALL_WORDS.agreed.receiverNamed(name);
    const ending =
      offer.hint !== null && (several || name === null)
        ? ` (${CALL_WORDS.agreed.receiverHint(offer.hint)})`
        : '';
    return {
      id: offer.id,
      label: `${base}${ending}`,
      alike: offers.some((other) => readAlike(offer, other)),
    };
  });
}

/**
 * What is wrong with the receiver chosen as the speaker, as the receivers read now: it is no longer one of the parcel's, it now reads like another, or **the receivers could not be read again and the form cannot show
 * who is chosen** (a choice hidden behind a failure is never sent). Nothing is wrong with nobody chosen (the recipient).
 */
export type SpeakerProblem = 'gone' | 'alike' | 'unread';

/**
 * Whether the receiver chosen to have spoken can still be sent as the one who spoke. Judged on the receivers as they were read: a read that is still on its way says nothing of them yet (the server judges the
 * receiver as well, and refuses one that is not the parcel's), and **a read that failed hides the choice, so what is chosen is not sent until they are read again**.
 */
export function speakerProblemOf(
  speakerId: string | null,
  status: 'pending' | 'error' | 'success',
  offers: readonly ReceiverOffer[],
): SpeakerProblem | undefined {
  if (speakerId === null) return undefined;
  if (status === 'error') return 'unread';
  if (status !== 'success') return undefined;
  const chosen = receiverChoicesOf(offers).find((each) => each.id === speakerId);
  if (chosen === undefined) return 'gone';
  return chosen.alike ? 'alike' : undefined;
}
