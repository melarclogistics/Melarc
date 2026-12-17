import { describe, expect, it } from 'vitest';

import {
  contactParametersOf,
  contactValuesOf,
  safeRecipientName,
  smsUnits,
  UNNAMED_RECIPIENT,
  type ContactFacts,
} from './contact-words.js';
import { messageOfKind } from './message-list.js';
import {
  isApproved,
  render,
  TemplateError,
  TEMPLATES,
  templateFor,
  wordingDigest,
  type Template,
} from './templates.js';

/**
 * The words of the notices of a held or changed parcel (SLICE-002, B3; the Batch 6 review): every current wording filled from a notice's facts, the longest case within one text message, and nothing said
 * that a notice must not say.
 */
const CONTACT_KINDS = [
  'VENDOR_DELIVERY_CHANGED_FEED',
  'VENDOR_PARCEL_HELD_FEED',
  'VENDOR_ASSISTANCE_FEED',
  'VENDOR_ASSISTANCE_SMS',
  'VENDOR_PARCEL_ISSUE_FEED',
  'VENDOR_PARCEL_ISSUE_SMS',
  'SENDER_PARCEL_ISSUE_SMS',
  'VENDOR_HOLD_REMINDER_FEED',
  'VENDOR_HOLD_REMINDER_SMS',
  'SENDER_HOLD_REMINDER_SMS',
  'SENDER_HELP_REQUIRED_SMS',
] as const;
const ORDER = 'ACC-OR-7K2MPQ';
const LONG_NAME = 'Akosua Serwaa Boatemaa Ofosuhene-Agyemang Mensah Bonsu';

const facts = (over: Partial<ContactFacts> = {}): ContactFacts => ({
  order_code: ORDER,
  recipient_name: 'Ama Mensah',
  date: '2026-09-30',
  previous_date: '2026-09-29',
  place: true,
  issue: 'ORDER_DENIED',
  about: 'CONTACT',
  review_on: '2026-10-14',
  ...over,
});

const current = (kind: string, told: ContactFacts): Template => {
  const version = messageOfKind(kind)?.templateVersion ?? 0;
  const template = templateFor(kind, version, contactParametersOf(kind, told));
  if (template === undefined) throw new Error(`${kind} has no wording`);
  return template;
};
const said = (kind: string, told: ContactFacts): string => {
  const template = current(kind, told);
  return render(template, contactValuesOf(template, told));
};

describe('a recipient’s name as a message says it', () => {
  // Break caught: a name in letters a text message cannot carry that fails the whole message, or is said garbled.
  it('writes the letters of the recipients’ languages in the plain alphabet and drops what it cannot say', () => {
    expect(safeRecipientName('Ɔpanin Kwadwo Ɛnyonam', 40)).toBe('Opanin Kwadwo Enyonam');
    expect(safeRecipientName('  Ŋutifafa   Ayélé  ', 40)).toBe('Ngutifafa Ayele');
    expect(safeRecipientName('Kofi ☂ Boateng', 40)).toBe('Kofi Boateng');
  });

  // Break caught: a number or a link carried into a message inside a name.
  it('says no telephone number, no code and no link', () => {
    expect(safeRecipientName('Ama +233 24 000 0222', 40)).toBe('Ama');
    expect(safeRecipientName('Yaw 4321', 40)).toBe('Yaw');
    expect(safeRecipientName('www.example.com', 40)).toBe(UNNAMED_RECIPIENT);
    expect(safeRecipientName('0244123456', 40)).toBe(UNNAMED_RECIPIENT);
  });

  // Break caught: a long name cut inside a word, or a missing one said as nothing.
  it('cuts a long name to whole words and says “the recipient” where there is none', () => {
    expect(safeRecipientName(LONG_NAME, 40)).toBe('Akosua Serwaa Boatemaa');
    expect(safeRecipientName('Akosua-Serwaa-Boatemaa-Ofosuhene-Agyemang', 20)).toBe(
      UNNAMED_RECIPIENT,
    );
    for (const missing of [undefined, null, '', '   ', 42]) {
      expect(safeRecipientName(missing, 40)).toBe(UNNAMED_RECIPIENT);
    }
  });
});

describe('a name that may hide a number (the second review, section C)', () => {
  // Break caught: digits kept apart by strokes, dots or spaces, a number said in words, or a mark that costs two units.
  it('keeps the safe words of a name and leaves out anything that could be a number or a code', () => {
    for (const [raw, said_] of [
      ['Ama 024/123/45/67', 'Ama'],
      ['Ama (0244) 123-456', 'Ama'],
      ['Kofi 0244.123.456', 'Kofi'],
      ['Ama ^ {x} |', 'Ama'],
      ['\u2018Yaw\u2019 N\u2019Krumah', "Yaw N'Krumah"],
      ['J.K. Mensah, Jr.', 'J.K. Mensah Jr.'],
      ['\u0410ma Mensah', 'Mensah'],
    ] as const) {
      expect(safeRecipientName(raw, 40), raw).toBe(said_);
    }
    for (const raw of [
      'Ama024/123',
      'zero two four four one two three',
      'ama@mail.com',
      'call-me.io/now',
      '\u2602 \u2602',
    ]) {
      expect(safeRecipientName(raw, 40), raw).toBe(UNNAMED_RECIPIENT);
    }
  });

  // Break caught: a text counted in characters that is longer in the units a network charges, or one that would be sent in the 70-character form.
  it('measures a text in the units of the GSM alphabet', () => {
    expect(smsUnits('Ama')).toBe(3);
    expect(smsUnits('^{}[]~|\\')).toBe(16);
    expect(smsUnits('\u2019')).toBeUndefined();
    const longest = [
      LONG_NAME,
      '\u0186panin Kwadwo \u0190nyonam Ofosuhene-Agyemang Mensah',
      'Ama 024/123/45/67',
      '',
    ];
    for (const kind of CONTACT_KINDS.filter((each) => messageOfKind(each)?.channel === 'SMS')) {
      for (const issue of ['RECIPIENT_DECLINED', 'ORDER_DENIED', 'FEE_DISPUTED']) {
        for (const name of longest) {
          const text = said(kind, facts({ issue, recipient_name: name }));
          expect(smsUnits(text), `${kind}: ${text}`).toBeLessThanOrEqual(160);
          expect(text).not.toMatch(/024/);
        }
      }
    }
  });

  // Break caught: an instruction cut to fit, or a wording too long sent as two messages.
  it('refuses a text that would not fit one message, and cuts no instruction', () => {
    const tooLong: Template = {
      ...current('SENDER_HELP_REQUIRED_SMS', facts()),
      wording: `Melarc could not reach {name} for order {order}. ${'Please contact our team about it. '.repeat(4)}`,
    };
    expect(() => contactValuesOf(tooLong, facts())).toThrow(TemplateError);
  });
});

describe('the approval covers the phrases a wording may be filled with (section C)', () => {
  // Break caught: a phrase edited after the Product Owner approved the words, and sent under the approval of the old one.
  it('makes approved words a draft again when a bound phrase changes', () => {
    for (const template of TEMPLATES.filter(
      (each) =>
        each.version === 2 &&
        (CONTACT_KINDS as readonly string[]).includes(each.kind) &&
        each.placeholders.some((name) =>
          ['name', 'issue', 'action', 'change', 'place'].includes(name),
        ),
    )) {
      expect(template.phrases, template.kind).toBeDefined();
      const approved: Template = {
        ...template,
        approvedBy: 'Test fixture',
        approvedOn: '2026-01-01',
        approvedDigest: wordingDigest(template),
      };
      expect(isApproved(approved), template.kind).toBe(true);
      const [key] = Object.keys(approved.phrases ?? {});
      const edited: Template = {
        ...approved,
        phrases: { ...approved.phrases, [key ?? '']: 'Something nobody approved.' },
      };
      expect(isApproved(edited), template.kind).toBe(false);
    }
  });

  // Break caught: a phrase said from somewhere other than the approved wording.
  it('says the phrase the wording binds, and no other', () => {
    const bound = current('VENDOR_PARCEL_ISSUE_FEED', facts({ issue: 'FEE_DISPUTED' }));
    const other: Template = {
      ...bound,
      phrases: { ...bound.phrases, 'issue.FEE_DISPUTED': 'The fee is in question.' },
    };
    expect(contactValuesOf(other, facts({ issue: 'FEE_DISPUTED' })).issue).toBe(
      'The fee is in question.',
    );
  });
});

describe('every current wording of the contact notices', () => {
  // Break caught: a kind left on a superseded wording, or a wording the facts of its notice cannot fill.
  it('is version 2 and is filled from a notice’s facts, with the order’s reference and no pickup code', () => {
    for (const kind of CONTACT_KINDS) {
      expect(messageOfKind(kind)?.templateVersion, kind).toBe(2);
      const text = said(kind, facts({ about: kind.includes('REMINDER') ? 'DISPUTE' : 'CONTACT' }));
      expect(text, kind).not.toMatch(/\{|\}|code/i);
      if (current(kind, facts()).placeholders.includes('order'))
        expect(text, kind).toContain(ORDER);
    }
    // Every draft of version 2 is a draft: nothing of them has been approved.
    for (const template of TEMPLATES.filter(
      (each) => each.version === 2 && (CONTACT_KINDS as readonly string[]).includes(each.kind),
    )) {
      expect([template.approvedBy, template.approvedOn, template.approvedDigest]).toEqual([
        null,
        null,
        null,
      ]);
    }
  });

  // Break caught: a text message that becomes two (or the 70-character kind) with a long name and the longest issue, or one that says a name it cut inside a word.
  it('is one plain text message at its longest', () => {
    const longest = facts({ recipient_name: LONG_NAME, issue: 'ORDER_DENIED' });
    for (const kind of CONTACT_KINDS.filter((each) => messageOfKind(each)?.channel === 'SMS')) {
      const text = said(kind, longest);
      expect(text.length, `${kind}: ${text}`).toBeLessThanOrEqual(160);
      expect(text, kind).toMatch(/^[\x20-\x7e]+$/);
    }
    for (const issue of ['RECIPIENT_DECLINED', 'ORDER_DENIED', 'FEE_DISPUTED']) {
      expect(
        said('SENDER_PARCEL_ISSUE_SMS', facts({ issue, recipient_name: LONG_NAME })).length,
      ).toBeLessThanOrEqual(160);
    }
  });

  // Break caught: a change of a date or a place said as the other, or a sentence about a date that is not known.
  it('chooses the entry of what changed, and leaves out a date it does not know', () => {
    const changed = (over: Partial<ContactFacts>) =>
      said('VENDOR_DELIVERY_CHANGED_FEED', facts(over));
    expect(changed({ place: undefined })).toBe(
      `Order ${ORDER} for Ama Mensah has been updated. New delivery date: Wednesday 30 September. Open the order to see the latest delivery details.`,
    );
    expect(changed({ previous_date: '2026-09-30' })).toBe(
      `Order ${ORDER} for Ama Mensah has been updated. The delivery location changed. Open the order to see the latest delivery details.`,
    );
    expect(changed({})).toContain(
      'New delivery date: Wednesday 30 September. The delivery location changed.',
    );
    expect(changed({ place: undefined, previous_date: '2026-09-30' })).toBe(
      `Order ${ORDER} for Ama Mensah has been updated. Open the order to see the latest delivery details.`,
    );
    expect(said('VENDOR_PARCEL_HELD_FEED', facts({ date: undefined }))).toBe(
      `We could not reach Ama Mensah, so order ${ORDER} stayed at the hub.`,
    );
    expect(said('VENDOR_HOLD_REMINDER_FEED', facts({ review_on: undefined }))).toBe(
      `Order ${ORDER} for Ama Mensah is still on hold. Please send a working number or another contact.`,
    );
  });

  // Break caught: a reminder that asks the wrong thing for what holds the parcel.
  it('says one issue and asks its own action', () => {
    expect(
      said('VENDOR_PARCEL_ISSUE_FEED', facts({ issue: 'FEE_DISPUTED', about: 'DISPUTE' })),
    ).toBe(
      `Order ${ORDER} for Ama Mensah is on hold. The recipient disputes the delivery fee. Please check the agreed fee and tell us who should pay.`,
    );
    expect(said('VENDOR_HOLD_REMINDER_FEED', facts({ about: 'ARRANGEMENT' }))).toContain(
      'Please tell us how to proceed.',
    );
  });

  // Break caught: a message sent with a hole, or a guess put where a fact is missing.
  it('refuses a wording whose fact the notice does not hold', () => {
    expect(() => said('SENDER_HELP_REQUIRED_SMS', facts({ order_code: undefined }))).toThrow(
      TemplateError,
    );
    expect(() => said('VENDOR_PARCEL_ISSUE_SMS', facts({ issue: undefined }))).toThrow(
      TemplateError,
    );
  });
});
