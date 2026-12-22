import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';

/**
 * Who may be named as the one who agreed to a place (SLICE-002, Batch 13, B1; Batch 14's repairs, D3 and D4; the owner's decision 9 of 22 December 2026, identical receiving contacts). **A receiver the recipient named earlier is
 * chosen by what the officer can read on the form**, so the form must tell the receivers apart reliably: no rule of words about names can do that (a name of two letters, a nickname and its name, two spellings, a title), so
 * **every receiver shows the last three digits of its number whenever there is more than one to choose from**, and one with no name always does. **Receivers of the same name that those digits do not separate show more of
 * their digits**, the fewest that do, up to six: this form is part of the authorised record, where the officer may read the contacts, and it never writes a number in full. **Receivers that still read alike after the most the form may
 * show are not guessed between and are not refused**: they are chosen only after the officer says they checked that receiver's number in the contacts, and the call is recorded as the contact chosen, by its identifier. Nobody is
 * asked to end a contact that is valid, and the recipient is a choice of its own that needs none of this.
 */

/** The most digits of a number the form may write: the officer reads the whole number in the contacts, and no list or choice here draws it. */
const MOST_DIGITS = 6;
const FEWEST_DIGITS = 3;

/** A receiver as the call form is given it: the name as it was recorded, the last digits the officer is authorised to read, and the digits of the number they are cut from (never drawn whole). */
export interface ReceiverOffer {
  readonly id: string;
  readonly name: string | null;
  readonly hint: string | null;
  readonly digits?: string | null;
}

/** A receiver as the form draws it. */
export interface ReceiverChoice {
  readonly id: string;
  readonly label: string;
  /**
   * Another receiver of the same name still reads like this one after the most digits the form may write: nothing on the form separates them, so the officer says they checked this receiver's number in the contacts before the
   * call is sent as theirs.
   */
  readonly unresolved: boolean;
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

/** The last `count` digits of the number, or the three the contact list gave where the digits were not given; nothing where the number has no more than that. */
function ending(offer: ReceiverOffer, count: number): string | null {
  const digits = offer.digits ?? null;
  if (digits !== null && digits.length > count) return digits.slice(-count);
  return count === FEWEST_DIGITS ? offer.hint : null;
}

/** The fewest digits, from three to six, that tell every receiver of the group apart, and whether they do. */
function digitsFor(group: readonly ReceiverOffer[]): {
  readonly count: number;
  readonly apart: boolean;
} {
  for (let count = FEWEST_DIGITS; count <= MOST_DIGITS; count += 1) {
    const endings = group.map((each) => ending(each, count));
    if (endings.every((each) => each !== null) && new Set(endings).size === group.length) {
      return { count, apart: true };
    }
  }
  return { count: MOST_DIGITS, apart: false };
}

/** The receivers as the speaker choice draws them, each with its label and whether it still reads like another. */
export function receiverChoicesOf(offers: readonly ReceiverOffer[]): readonly ReceiverChoice[] {
  const several = offers.length > 1;
  const groups = new Map<string, ReceiverOffer[]>();
  for (const offer of offers)
    groups.set(nameKey(offer), [...(groups.get(nameKey(offer)) ?? []), offer]);
  const decided = new Map<string, { count: number; apart: boolean }>();
  for (const [key, group] of groups) {
    decided.set(key, group.length > 1 ? digitsFor(group) : { count: FEWEST_DIGITS, apart: true });
  }
  return offers.map((offer) => {
    const name = recordedName(offer);
    const base =
      name === null ? CALL_WORDS.agreed.receiverUnnamed : CALL_WORDS.agreed.receiverNamed(name);
    const how = decided.get(nameKey(offer)) ?? { count: FEWEST_DIGITS, apart: true };
    const shown = ending(offer, how.count) ?? offer.hint;
    const label =
      shown !== null && (several || name === null)
        ? `${base} (${CALL_WORDS.agreed.receiverHint(shown)})`
        : base;
    return { id: offer.id, label, unresolved: !how.apart };
  });
}

/**
 * What is wrong with the receiver chosen as the speaker, as the receivers read now: it is no longer one of the parcel's; it reads like another and its number was not checked in the contacts; or **the receivers could not be
 * read again and the form cannot show who is chosen** (a choice hidden behind a failure is never sent). Nothing is wrong with nobody chosen (the recipient).
 */
export type SpeakerProblem = 'gone' | 'unchecked' | 'unread';

/**
 * Whether the receiver chosen to have spoken can be sent as the one who spoke. Judged on the receivers as they were read: a read that is still on its way says nothing of them yet (the server judges the receiver as well,
 * and refuses one that is not the parcel's), **a read that failed hides the choice, so what is chosen is not sent until they are read again**, and a receiver that reads like another is sent only once the officer has said they
 * checked this receiver's number (`checked` is the contact that was).
 */
export function speakerProblemOf(
  speakerId: string | null,
  status: 'pending' | 'error' | 'success',
  offers: readonly ReceiverOffer[],
  checked: string | null = null,
): SpeakerProblem | undefined {
  if (speakerId === null) return undefined;
  if (status === 'error') return 'unread';
  if (status !== 'success') return undefined;
  const chosen = receiverChoicesOf(offers).find((each) => each.id === speakerId);
  if (chosen === undefined) return 'gone';
  return chosen.unresolved && checked !== speakerId ? 'unchecked' : undefined;
}
