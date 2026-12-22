import { describe, expect, it } from 'vitest';

import { recipientValuesOf, type RecipientNoticeFacts } from './recipient-words.js';
import { templateOf, TemplateError, type Template } from './templates.js';

/**
 * The content of the recipient's two texts before delivery, checked **by capture alone and against expectations written here from the facts, never from the code that fills them** (SLICE-002, Batch 13, C3 of the
 * second audit): nothing is sent, no provider is asked and no wording is approved by this file. A text that says one thing of a parcel while the parcel's facts say the other is a defect of the text, and the pairs
 * below are the contradictions a recipient could be told: a fee of nothing said of a charged parcel, a charge said of a parcel that owes none, an amount that is not known said as one, and a promise to deliver
 * contradicted in the same message. The facts of the parcel come from the database in the lane (`pre-delivery-sms.db.test.ts` holds the amount of a split, a prepaid parcel and an unsettled amount through it).
 */
const morning = (): Template => {
  const found = templateOf('DELIVERY_MORNING_RECIPIENT', 1);
  if (found === undefined) throw new Error('The morning text has no wording at version 1.');
  return found;
};
const headsUp = (): Template => {
  const found = templateOf('RECIPIENT_HEADS_UP', 1);
  if (found === undefined) throw new Error('The heads-up has no wording at version 1.');
  return found;
};
const facts = (more: Partial<RecipientNoticeFacts> = {}): RecipientNoticeFacts => ({
  orderCode: 'ORD-DCF6A7C',
  amountMinor: 2000,
  serviceDate: '2026-12-22',
  zoneName: 'Tema',
  ...more,
});
/** The message as the lane texts it: the wording with its values in. */
const textOf = (template: Template, more: Partial<RecipientNoticeFacts> = {}): string => {
  const values = recipientValuesOf(template, facts(more));
  return template.wording.replace(/\{([a-z_]+)\}/g, (_whole, key: string) => values[key] ?? '');
};
/** The amount as a recipient reads it, written here from the pesewas and not taken from the code under test. */
const cedis = (pesewas: number): string =>
  `GHS ${String(Math.floor(pesewas / 100))}.${String(pesewas % 100).padStart(2, '0')}`;

describe('the delivery-morning text says what the parcel owes, and only that', () => {
  // Break caught (C3): a charged parcel told that no fee is due, or the sum told as another.
  it.each([1, 5, 99, 100, 2000, 2050, 3500, 8000, 123_456])(
    'says the amount the recipient owes, %i pesewas, and never that none is due',
    (pesewas) => {
      const text = textOf(morning(), { amountMinor: pesewas });
      expect(text).toContain(`Delivery fee due from you is ${cedis(pesewas)}.`);
      expect(text).not.toContain('No delivery fee is due.');
    },
  );

  // Break caught (C3): a parcel that owes nothing told that a fee is due, or a zero taken for an amount not known.
  it('says that none is due only for a recipient who owes nothing, and never a figure with it', () => {
    const text = textOf(morning(), { amountMinor: 0 });
    expect(text).toContain('No delivery fee is due.');
    expect(text).not.toMatch(/Delivery fee due from you|GHS/);
  });

  // Break caught (C3): an amount that is not known said as nothing owed (zero) or as a guess: no text is made.
  it('makes no text when the amount is not known, which is not the same as none', () => {
    expect(() => textOf(morning(), { amountMinor: undefined })).toThrow(TemplateError);
    expect(() => textOf(morning(), { amountMinor: undefined })).toThrow(/not known/);
  });

  // Break caught (C3): a promise to deliver today contradicted in the same message, or the day or the order left out of it.
  it('promises the delivery and contradicts it nowhere, names the parcel, and sends no link, number or code', () => {
    for (const amountMinor of [0, 2000]) {
      const text = textOf(morning(), { amountMinor });
      expect(text).toContain('plans to deliver parcel ORD-DCF6A7C today.');
      expect(text).toContain('Please expect a call from your rider.');
      expect(text).not.toMatch(/will not deliver|won't deliver|cannot deliver|cancel/i);
      expect(text).not.toMatch(/https?:|www\.|\d{9,}|code|otp|pin/i);
    }
  });

  // Break caught (C3): a text that grows past one message, so that part of it is cut.
  it('is one text message for the longest amount and the longest reference the lane takes', () => {
    const text = textOf(morning(), { amountMinor: 999_999_999, orderCode: 'ORD-ABCDEFGHIJK' });
    expect(text.length).toBeLessThanOrEqual(160);
  });
});

describe('the heads-up says the day the delivery is scheduled for, as the parcel has it now', () => {
  // Break caught (C3): the day of an earlier promise told, or told in a form no one reads (the year, a time).
  it.each([
    ['2026-12-22', 'Tuesday 22 December'],
    ['2026-12-24', 'Thursday 24 December'],
    ['2027-01-04', 'Monday 4 January'],
  ])('names %s as %s, and a zone', (serviceDate, spoken) => {
    const text = textOf(headsUp(), { serviceDate, zoneName: 'Kasoa' });
    expect(text).toContain(`Delivery is scheduled for ${spoken}.`);
    expect(text).toContain('has received your parcel ORD-DCF6A7C for Kasoa.');
    expect(text).not.toMatch(/20\d\d|\d{1,2}:\d{2}/);
  });

  // Break caught (C3): a heads-up made for a day that is not a day, or for a parcel without a zone.
  it('is not made for a date that is not a real day or a parcel with no zone', () => {
    expect(() => textOf(headsUp(), { serviceDate: '2026-02-30' })).toThrow(TemplateError);
    expect(() => textOf(headsUp(), { zoneName: undefined })).toThrow(TemplateError);
  });

  // Break caught (C3): a heads-up that talks of money or contradicts the delivery it announces.
  it('says nothing of a fee and does not contradict the delivery', () => {
    const text = textOf(headsUp(), { amountMinor: 2000 });
    expect(text).not.toMatch(/fee|GHS|will not deliver|cancel/i);
  });
});
