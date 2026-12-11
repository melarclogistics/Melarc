import { describe, expect, it } from 'vitest';

import type { DeliveryChannel } from '../auth/ports/delivery-queue.port.js';
import { DELIVERY_CHANNELS, DELIVERY_KINDS } from './delivery-vocabulary.js';
import {
  CREDENTIAL_WORDINGS,
  credentialWordingDigest,
  credentialWordingOf,
  isCredentialWordingApproved,
  renderCredentialMessage,
  unapprovedCredentialWordings,
  type CredentialWording,
} from './credential-message-words.js';

const LINK = 'https://ops.example.test/setup/credential#token=SENTINEL_TOKEN_91c4';

/** The words of every kind and channel, each as written: `{link}` and `{account}` are the only placeholders there are. */
const everyText = (wording: CredentialWording): string[] =>
  [wording.subject, wording.wording, wording.accountWording].filter(
    (text): text is string => text !== null,
  );

function approved(wording: CredentialWording): CredentialWording {
  return {
    ...wording,
    approvedBy: 'Test Owner, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: credentialWordingDigest(wording),
  };
}

/** The words of a kind on a channel, which the platform has: a test of them has no use for one that is missing. */
function wordingOf(kind: string, channel: DeliveryChannel): CredentialWording {
  const found = credentialWordingOf(kind, channel);
  if (found === undefined) throw new Error(`no words for ${kind} on ${channel}`);
  return found;
}

const SETUP_EMAIL = wordingOf('SETUP_GRANT', 'EMAIL');
const SETUP_SMS = wordingOf('SETUP_GRANT', 'SMS');

describe('the credential wordings', () => {
  // Break caught: a kind with no words on a channel (its message would never be sent) or two versions of the same words at the same number.
  it('has words for the three kinds that travel, on both channels, once each', () => {
    const seen = CREDENTIAL_WORDINGS.map(
      (wording) => `${wording.kind}/${wording.channel}/${String(wording.version)}`,
    );
    expect(new Set(seen).size).toBe(seen.length);
    for (const kind of ['SETUP_GRANT', 'RECOVERY_LINK', 'MFA_REENROLMENT'] as const) {
      for (const channel of DELIVERY_CHANNELS) {
        expect(credentialWordingOf(kind, channel), `${kind} ${channel}`).toBeDefined();
      }
    }
    // The rider's device grant never travels as a message (SECURITY_DESIGN.md §13.9a): no words, and so no message.
    expect(credentialWordingOf('DEVICE_GRANT', 'EMAIL')).toBeUndefined();
    expect(credentialWordingOf('DEVICE_GRANT', 'SMS')).toBeUndefined();
    // D-09-22: the link to a first authenticator goes to a staff member's verified work email only, never by text.
    expect(credentialWordingOf('MFA_FIRST_ENROLMENT', 'EMAIL')).toBeDefined();
    expect(credentialWordingOf('MFA_FIRST_ENROLMENT', 'SMS')).toBeUndefined();
    for (const wording of CREDENTIAL_WORDINGS) expect(DELIVERY_KINDS).toContain(wording.kind);
  });

  // Break caught: a text with a subject or an e-mail without one, which no provider takes.
  it('gives an e-mail a subject and a text none', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      expect(wording.subject !== null, `${wording.kind} ${wording.channel}`).toBe(
        wording.channel === 'EMAIL',
      );
    }
  });

  // Break caught: a link written into the words (it would be sent as it stands, whatever the job holds), or a placeholder that is not filled.
  it('writes the link only as {link}, once, and the account only as {account} where a vendor’s words have it', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      for (const text of [wording.wording, wording.accountWording]) {
        if (text === null) continue;
        expect(text.split('{link}').length - 1, `${wording.kind} ${wording.channel}`).toBe(1);
        expect(text).not.toMatch(/https?:|www\.|\/\//i);
        const rest = text.replaceAll('{link}', '').replaceAll('{account}', '');
        expect(rest).not.toMatch(/[{}]/);
      }
      expect(wording.wording).not.toContain('{account}');
      if (wording.accountWording !== null) {
        expect(wording.accountWording.split('{account}').length - 1).toBe(1);
      }
    }
  });

  // Break caught: a character a text message cannot carry as the GSM alphabet (a curly quote makes it a 70-character message), or a control character.
  it('is plain ASCII, with line breaks only in an e-mail', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      for (const text of everyText(wording)) {
        expect(text).toMatch(/^[\n\x20-\x7e]+$/);
        if (wording.channel === 'SMS') expect(text).not.toContain('\n');
      }
    }
  });

  // Break caught: a wording that names a number of minutes or a secret it does not hold, which would be a promise the platform does not make.
  it('promises no time and names no password', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      for (const text of everyText(wording)) {
        expect(text).not.toMatch(/\b\d+\s*(minute|hour|day)s?\b/i);
        expect(text).not.toMatch(/password|passcode|pin\b/i);
      }
    }
  });

  // Break caught: a text so long that it is sent as many messages for the price of each.
  it('keeps a text short enough for a few segments once a link is put in', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      if (wording.channel !== 'SMS') continue;
      for (const text of [wording.wording, wording.accountWording]) {
        if (text !== null) expect(text.length).toBeLessThan(160);
      }
    }
  });

  // Break caught: a vendor's words where the kind is never a vendor's: an identifier would then be put into words nobody approved for it.
  it('has words for a vendor’s message only where the kind is ever a vendor’s', () => {
    expect(credentialWordingOf('SETUP_GRANT', 'SMS')?.accountWording).not.toBeNull();
    expect(credentialWordingOf('RECOVERY_LINK', 'EMAIL')?.accountWording).not.toBeNull();
    expect(credentialWordingOf('MFA_REENROLMENT', 'EMAIL')?.accountWording).toBeNull();
    expect(credentialWordingOf('MFA_REENROLMENT', 'SMS')?.accountWording).toBeNull();
  });
});

describe('the approval of the words', () => {
  // Break caught: an approval that holds for words it was not given for (a word edited after the owner said yes), or one that needs no owner.
  it('holds for exactly those words, and for nobody who did not approve them', () => {
    const draft = SETUP_SMS;
    expect(isCredentialWordingApproved(draft) || draft.approvedBy !== null).toBe(
      draft.approvedBy !== null,
    );

    const yes = approved(draft);
    expect(isCredentialWordingApproved(yes)).toBe(true);
    expect(isCredentialWordingApproved({ ...yes, wording: `${yes.wording} More.` })).toBe(false);
    expect(isCredentialWordingApproved({ ...yes, version: yes.version + 1 })).toBe(false);
    expect(isCredentialWordingApproved({ ...yes, accountWording: 'Other {link} {account}' })).toBe(
      false,
    );
    expect(isCredentialWordingApproved({ ...yes, approvedBy: null })).toBe(false);
    expect(isCredentialWordingApproved({ ...yes, approvedOn: null })).toBe(false);
    expect(isCredentialWordingApproved({ ...yes, approvedDigest: null })).toBe(false);
    expect(isCredentialWordingApproved({ ...yes, approvedDigest: 'a'.repeat(64) })).toBe(false);
  });

  // Break caught: a wording that says it is approved by a digest that is not its own, which would let a real provider send words nobody read.
  it('records only approvals whose digest is the words’ own', () => {
    for (const wording of CREDENTIAL_WORDINGS) {
      const recorded = [wording.approvedBy, wording.approvedOn, wording.approvedDigest];
      expect(
        recorded.every((fact) => fact === null) || recorded.every((fact) => fact !== null),
        `${wording.kind} ${wording.channel}: all three facts of an approval, or none`,
      ).toBe(true);
      if (wording.approvedDigest !== null) {
        expect(wording.approvedDigest, `${wording.kind} ${wording.channel}`).toBe(
          credentialWordingDigest(wording),
        );
      }
    }
  });

  // Break caught: a wording of the platform sent for real that the owner never approved, or one edited after the approval (it is a draft again, and the
  // worker does not start). The six were approved by the Product Owner on 5 December 2026, and the e-mail of the link to a first authenticator on
  // 8 December 2026 (D-09-22), each for exactly these words.
  it('has every wording of the platform approved by the Product Owner, for exactly its words', () => {
    expect(unapprovedCredentialWordings(['EMAIL', 'SMS'])).toEqual([]);
    for (const wording of CREDENTIAL_WORDINGS) {
      expect(wording.approvedBy).toBe('Mathias Elorm, Product Owner');
      expect(wording.approvedOn).toBe(
        wording.kind === 'MFA_FIRST_ENROLMENT' ? '2026-12-08' : '2026-12-05',
      );
      expect(isCredentialWordingApproved(wording), `${wording.kind} ${wording.channel}`).toBe(true);
    }
  });

  it('lists the wordings of the given channels that are still drafts', () => {
    const yes = approved(SETUP_SMS);
    const draft = { ...SETUP_EMAIL, approvedBy: null, approvedOn: null, approvedDigest: null };
    const wordings = [yes, draft];
    expect(unapprovedCredentialWordings(['SMS'], wordings)).toEqual([]);
    expect(unapprovedCredentialWordings(['EMAIL'], wordings).map((w) => w.kind)).toEqual([
      'SETUP_GRANT',
    ]);
    expect(unapprovedCredentialWordings(['EMAIL', 'SMS'], wordings)).toHaveLength(
      wordings.filter((wording) => !isCredentialWordingApproved(wording)).length,
    );
  });

  // Break caught: the later version of a wording not being the one used, or an older one being used after it is superseded.
  it('uses the latest version of a kind’s words', () => {
    const older = { ...SETUP_SMS, version: 1, wording: 'Old {link}' };
    const newer = { ...SETUP_SMS, version: 2, wording: 'New {link}' };
    expect(credentialWordingOf('SETUP_GRANT', 'SMS', [newer, older])?.wording).toBe('New {link}');
    expect(credentialWordingOf('SETUP_GRANT', 'SMS', [older, newer])?.wording).toBe('New {link}');
  });
});

describe('the message made from the words', () => {
  // Break caught: the link not put where the words say, or the subject lost on the way.
  it('puts the link into the words and keeps the subject of an e-mail', () => {
    const rendered = renderCredentialMessage(SETUP_EMAIL, { link: LINK });

    expect(rendered?.subject).toBe(SETUP_EMAIL.subject);
    expect(rendered?.text).toContain(`\n${LINK}\n`);
    expect(rendered?.text).not.toContain('{');
    expect(renderCredentialMessage(SETUP_SMS, { link: LINK })).toStrictEqual({
      subject: null,
      text: SETUP_SMS.wording.replace('{link}', LINK),
    });
  });

  // Break caught: a dollar sign in a link read as the pattern of a replacement, which would put the words into the link.
  it('puts a link in as it is, whatever characters it holds', () => {
    const link = 'https://ops.example.test/x#token=a$&b$1$`c$$d';
    const rendered = renderCredentialMessage(SETUP_SMS, { link });

    expect(rendered?.text).toBe(SETUP_SMS.wording.replace('{link}', () => link));
  });

  // Break caught: a link that holds a placeholder being filled in a second time.
  it('does not fill a placeholder that a value holds', () => {
    const rendered = renderCredentialMessage(SETUP_SMS, {
      link: 'https://ops.example.test/x#a={account}&b={link}',
      accountIdentifier: undefined,
    });

    expect(rendered?.text).toContain('a={account}&b={link}');
  });

  // Break caught: a vendor’s identifier put into words that have no place for it, or a vendor's message sent with the words of a staff member's.
  it('puts the identifier of a vendor into the words that have a place for it, and refuses it elsewhere', () => {
    const rendered = renderCredentialMessage(SETUP_SMS, {
      link: LINK,
      accountIdentifier: 'AB234567',
    });
    expect(rendered?.text).toContain('AB234567');
    expect(rendered?.text).toContain(LINK);

    const mfa = wordingOf('MFA_REENROLMENT', 'SMS');
    expect(
      renderCredentialMessage(mfa, { link: LINK, accountIdentifier: 'AB234567' }),
    ).toBeUndefined();
    expect(renderCredentialMessage(mfa, { link: LINK })).toBeDefined();
  });

  // Break caught: a value that is not a link or an identifier going into a message: a script, a second link, a header, a lookalike.
  it.each([
    ['text that is not an address', 'not a link'],
    ['a script', 'javascript:alert(1)'],
    ['a link with a space', 'https://ops.example.test/a b'],
    ['a link with a line break', 'https://ops.example.test/a\nb'],
    ['a link with an angle bracket', 'https://ops.example.test/<a>'],
    ['a link with a quote', 'https://ops.example.test/"a'],
    ['an empty link', ''],
    ['another scheme', 'ftp://ops.example.test/a'],
  ])('refuses %s as the link', (_label, link) => {
    expect(renderCredentialMessage(SETUP_SMS, { link })).toBeUndefined();
  });

  it.each(['ab234567', 'AB23456', 'AB2345678', 'AB23456O', 'AB23456 ', '{account}', ''])(
    'refuses %j as an account identifier',
    (accountIdentifier) => {
      expect(renderCredentialMessage(SETUP_SMS, { link: LINK, accountIdentifier })).toBeUndefined();
    },
  );
});
