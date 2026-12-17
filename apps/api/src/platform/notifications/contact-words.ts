/**
 * The values of the notices of a held or changed parcel (SLICE-002, B3; the Batch 6 reviews): **bounded phrases and the parcel's own facts**, never a free note, a telephone number, a code, an address or the
 * pickup request's code in place of the order's. The words themselves, and every fixed phrase that may fill them, are in `templates.ts` (drafts until the Product Owner approves them, the phrases part of what
 * an approval is bound to); this file only fills them, the same way for a text the lane sends and for a portal entry a Vendor reads.
 */
import { spokenDate, TemplateError, type Template } from './templates.js';

/** What a notice keeps of the parcel (`vendor_contact_notice.facts`): the members the words may use. */
export interface ContactFacts {
  readonly order_code?: string;
  readonly recipient_name?: string;
  readonly date?: string;
  readonly previous_date?: string;
  /** Whether a change of an order's terms moved its place (its address or its landmark). */
  readonly place?: boolean;
  readonly address?: string;
  readonly issue?: string;
  /** What a reminder is about: a refusal, a dispute, an arrangement to decide or contact that failed. */
  readonly about?: string;
  readonly review_on?: string;
}

/** What is said for a recipient whose name is missing or cannot be said, where a wording binds no other phrase. */
export const UNNAMED_RECIPIENT = 'the recipient';
/** The most of a name a portal entry shows. */
const FEED_NAME_MAX = 40;
/** One text message of the GSM alphabet, in its units. */
export const SMS_MAX = 160;

/** The GSM 7-bit alphabet: one unit each, and the extension characters, two. Anything else would send the whole text in the 70-character form. */
const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM_EXTENSION = new Set('^{}\\[~]|€');

/** The units a text takes in one GSM message, or `undefined` where a character is outside the alphabet. */
export function smsUnits(text: string): number | undefined {
  let units = 0;
  for (const character of text) {
    if (GSM_BASIC.has(character)) units += 1;
    else if (GSM_EXTENSION.has(character)) units += 2;
    else return undefined;
  }
  return units;
}

/** Letters of the languages of the recipients, written in the plain alphabet a text message carries. */
const LETTERS: Readonly<Record<string, string>> = {
  ɔ: 'o',
  Ɔ: 'O',
  ɛ: 'e',
  Ɛ: 'E',
  ŋ: 'ng',
  Ŋ: 'Ng',
  ɖ: 'd',
  Ɖ: 'D',
  ƒ: 'f',
  Ƒ: 'F',
  ɣ: 'g',
  Ɣ: 'G',
  ʋ: 'v',
  Ʋ: 'V',
  ø: 'o',
  Ø: 'O',
  æ: 'ae',
  Æ: 'AE',
  ß: 'ss',
  '‘': "'",
  '’': "'",
  '–': '-',
  '—': '-',
};
/** A word of a name: plain letters, with an apostrophe, a hyphen or the dot of an initial. Nothing else: no digit, no separator of digits, no symbol. */
const NAME_WORD = /^[A-Za-z]+(?:['.-][A-Za-z]+)*\.?$/;
/** Punctuation that may stand around a word of a name and is not part of it. */
const AROUND_WORD = /^[("',;:]+|[)"',;:]+$/g;
/** A number said in words: three of them in a name may be a telephone number, and the name is then not said. */
const NUMBER_WORD = /^(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple)$/i;
/** A word that looks like a link: never said. */
const LINK_LIKE = /(?:https?:|www\.|\.[a-z]{2,}(?:\/|\b))/i;

/** A word of a name in the plain alphabet; nothing where it holds a digit, a symbol that is no part of a name or a letter with no plain form. */
function plainWord(word: string): string | undefined {
  // A letter or a digit with no plain form is marked with a digit, which no word of a name may hold: the whole word is left out, never half of it.
  const written = word
    .replace(/[^ -~]/gu, (letter) => LETTERS[letter] ?? (/[\p{L}\p{N}]/u.test(letter) ? '0' : ''))
    .replace(AROUND_WORD, '');
  return NAME_WORD.test(written) ? written : undefined;
}

/**
 * A recipient's name as a message may say it: the words of it that are safe to say, cut to whole words within the bound; `unnamed` where nothing sayable is left, where what is left could be a number or a
 * link, or where not even its first word fits. **When in doubt it is not said.**
 */
export function safeRecipientName(raw: unknown, max: number, unnamed = UNNAMED_RECIPIENT): string {
  if (typeof raw !== 'string') return unnamed;
  const words = raw
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]+/gu, '')
    .split(/\s+/u)
    .map(plainWord)
    .filter((word): word is string => word !== undefined);
  if (
    words.filter((word) => NUMBER_WORD.test(word)).length >= 3 ||
    words.some((word) => LINK_LIKE.test(word))
  ) {
    return unnamed;
  }
  let kept = '';
  for (const word of words) {
    const next = kept === '' ? word : `${kept} ${word}`;
    if (next.length > max) break;
    kept = next;
  }
  return kept === '' ? unnamed : kept;
}

/** What a change of an order's terms changed, as the closed token that chooses the entry's words. */
const changeOf = (facts: ContactFacts): 'DATE' | 'PLACE' | 'BOTH' | 'NONE' => {
  const moved =
    facts.date !== undefined &&
    facts.previous_date !== undefined &&
    facts.date !== facts.previous_date;
  const placed = facts.place === true || facts.address !== undefined;
  if (moved) return placed ? 'BOTH' : 'DATE';
  return placed ? 'PLACE' : 'NONE';
};

/**
 * The closed tokens a notification of a notice records (`notification.parameters`), which choose the wording of a portal entry: what changed, and a date that is not known.
 */
export function contactParametersOf(kind: string, facts: ContactFacts): Record<string, string> {
  if (kind === 'VENDOR_DELIVERY_CHANGED_FEED') return { change: changeOf(facts) };
  if (kind === 'VENDOR_PARCEL_HELD_FEED' && facts.date === undefined) return { date: 'UNKNOWN' };
  if (kind === 'VENDOR_HOLD_REMINDER_FEED' && facts.review_on === undefined) {
    return { review: 'UNKNOWN' };
  }
  return {};
}

const needed = (value: string | undefined, name: string): string => {
  if (value === undefined || value === '') {
    throw new TemplateError(`The notice holds no ${name} for its words.`);
  }
  return value;
};

function valueOf(name: string, facts: ContactFacts, template: Template): string | undefined {
  /** A fixed phrase as this very wording binds it, so that what is said is what was approved. */
  const phrase = (key: string, what: string): string => needed(template.phrases?.[key], what);
  switch (name) {
    case 'order':
      return needed(facts.order_code, 'order reference');
    case 'change':
      return changeOf(facts) === 'PLACE'
        ? phrase('change.PLACE', 'change')
        : `${phrase('change.DATE', 'change')} ${spokenDate(needed(facts.date, 'delivery date'))}.`;
    case 'place':
      return phrase('place.MOVED', 'change');
    case 'next_date':
      return spokenDate(needed(facts.date, 'next delivery date'));
    case 'review_date':
      return spokenDate(needed(facts.review_on, 'review date'));
    case 'issue':
      return phrase(`issue.${facts.issue ?? ''}`, 'issue');
    case 'action':
      // What holds the parcel chooses what is asked: contact that failed or an arrangement their own, an issue the issue's.
      return needed(
        template.phrases?.[`action.${facts.about ?? ''}`] ??
          template.phrases?.[`action.${facts.issue ?? ''}`],
        'requested action',
      );
    default:
      return undefined;
  }
}

/** The wording with the values it has in, for measuring what is left for the name. */
const filled = (wording: string, values: Readonly<Record<string, string>>): string =>
  wording.replace(/\{([a-z_]+)\}/g, (_whole, key: string) => values[key] ?? '');

/**
 * The values of one wording from the notice's facts: exactly its placeholders, the name last, cut so that a text message stays one message. A fact the wording needs and the notice does not hold, and a
 * text that would not fit one message even so, refuse (`TemplateError`): nothing is said on a guess and no instruction is cut.
 */
export function contactValuesOf(template: Template, facts: ContactFacts): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of template.placeholders) {
    if (name === 'name') continue;
    const value = valueOf(name, facts, template);
    if (value === undefined) throw new TemplateError(`${template.kind} asks for ${name}.`);
    values[name] = value;
  }
  const isText = template.title === null;
  if (template.placeholders.includes('name')) {
    const rest = isText ? smsUnits(filled(template.wording, values)) : 0;
    if (rest === undefined) {
      throw new TemplateError(`${template.kind} holds a character a text message cannot carry.`);
    }
    values.name = safeRecipientName(
      facts.recipient_name,
      isText ? Math.min(Math.max(0, SMS_MAX - rest), FEED_NAME_MAX) : FEED_NAME_MAX,
      template.phrases?.['name.UNKNOWN'],
    );
  }
  if (isText) {
    const units = smsUnits(filled(template.wording, values));
    if (units === undefined || units > SMS_MAX) {
      throw new TemplateError(`${template.kind} does not fit one text message.`);
    }
  }
  return values;
}
