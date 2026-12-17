/**
 * The values of the recipient's texts before delivery (SLICE-002, B8): the parcel's own facts and the fixed phrases their wording binds, never a number, a code, an address or a note. The words and phrases are in
 * `templates.ts` (drafts until the Product Owner approves them); this file only fills them.
 */
import { smsUnits, SMS_MAX } from './contact-words.js';
import { spokenAmount, spokenDate, TemplateError, type Template } from './templates.js';

/** What the database answers for one of these texts at the moment of sending. */
export interface RecipientNoticeFacts {
  readonly orderCode: string;
  /** The recipient's own portion in force, in whole pesewas; absent where it is not known. */
  readonly amountMinor: number | undefined;
  /** The delivery day of the morning text, or the date the heads-up announces (`YYYY-MM-DD`). */
  readonly serviceDate: string;
  readonly zoneName: string | undefined;
}

const needed = (value: string | undefined, name: string): string => {
  if (value === undefined || value === '') {
    throw new TemplateError(`The parcel holds no ${name} for its words.`);
  }
  return value;
};

/** The fee sentence as this wording binds it: the exact amount, or that none is due. An amount that is not known is never said. */
function feeSentence(template: Template, amountMinor: number | undefined): string {
  if (amountMinor === undefined) throw new TemplateError('The amount due is not known.');
  if (amountMinor === 0) return needed(template.phrases?.['fee.NONE'], 'fee');
  return `${needed(template.phrases?.['fee.DUE'], 'fee')} ${spokenAmount(amountMinor)}.`;
}

/** Exactly the values of one wording, which must still be one text message once filled: nothing is cut to make it fit. */
export function recipientValuesOf(
  template: Template,
  facts: RecipientNoticeFacts,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of template.placeholders) {
    switch (name) {
      case 'order':
        values.order = needed(facts.orderCode, 'order reference');
        break;
      case 'fee':
        values.fee = feeSentence(template, facts.amountMinor);
        break;
      case 'date':
        values.date = spokenDate(needed(facts.serviceDate, 'delivery date'));
        break;
      case 'zone':
        values.zone = needed(facts.zoneName, 'zone');
        break;
      default:
        throw new TemplateError(`${template.kind} asks for ${name}.`);
    }
  }
  const text = template.wording.replace(
    /\{([a-z_]+)\}/g,
    (_whole, key: string) => values[key] ?? '',
  );
  const units = smsUnits(text);
  if (units === undefined || units > SMS_MAX) {
    throw new TemplateError(`${template.kind} does not fit one text message.`);
  }
  return values;
}
