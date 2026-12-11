import { createHash } from 'node:crypto';

import type { DeliveryChannel } from '../auth/ports/delivery-queue.port.js';
import type { DeliveryKind } from './delivery-vocabulary.js';

/**
 * The words of the credential messages: the setup link, the recovery link and the sign-in code's new set-up, by e-mail and by text
 * (SECURITY_DESIGN.md §13.9a; the Product Owner's order of 5 December 2026 that these messages are sent for real). The adapter that sends them
 * through a real provider composes the message from these words and the link, and **sends nothing whose words the owner has not approved**.
 *
 * **The words are the Product Owner's to approve**, as every wording of the platform is (`notifications/templates.ts`, OB-S1-06): each is a DRAFT
 * until its `approvedBy` names the owner, `approvedOn` the day and `approvedDigest` the digest of the very words approved
 * (`credentialWordingDigest`). An approval holds for exactly those words: a wording edited after its approval no longer matches its digest and is
 * a draft again. The capture adapter, which reaches nobody, composes no words and is not held to this. An approval is the owner's act and is
 * recorded here by the owner's word; nothing in the code approves a wording.
 *
 * **What a message holds.** The link, which carries the one secret of the message and is the only thing that does, and, for a vendor, the account
 * identifier it signs in with (not a secret, and the only message that has one is a vendor's). No password, no name, no word of the account and no
 * number of minutes: how long a link lives is the redemption record's, not a promise made here. A text is plain ASCII, so that it travels as the
 * GSM alphabet and not as the 70-character kind a single curly quote forces; an e-mail is **plain text and no HTML**, so that no link in it is
 * rewritten or tracked on its way.
 */

export interface CredentialWording {
  readonly kind: DeliveryKind;
  readonly channel: DeliveryChannel;
  readonly version: number;
  /** The subject line of an e-mail; null for a text. */
  readonly subject: string | null;
  /** The words of a message that has no account identifier (a staff member's), with `{link}` where the link goes. */
  readonly wording: string;
  /**
   * The words of a message that has one (a vendor's), with `{link}` and `{account}`; null where this kind is never a vendor's, and a message
   * that has an identifier is then not carried.
   */
  readonly accountWording: string | null;
  /** Who approved the words and when: all three set, or none. A draft has none. */
  readonly approvedBy: string | null;
  readonly approvedOn: string | null;
  /** The digest of the words that were approved (`credentialWordingDigest`): the approval holds for exactly those words and no others. */
  readonly approvedDigest: string | null;
}

const lines = (...parts: string[]): string => parts.join('\n');

const WORKS_ONCE = 'The link works once and expires soon.';

export const CREDENTIAL_WORDINGS: readonly CredentialWording[] = [
  {
    kind: 'SETUP_GRANT',
    channel: 'EMAIL',
    version: 1,
    subject: 'Set up your Melarc account',
    wording: lines(
      'Hello,',
      '',
      'Use the link below to finish setting up your Melarc account.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not expect this message, ignore it and do not share the link.`,
      '',
      'Melarc',
    ),
    accountWording: lines(
      'Hello,',
      '',
      'Use the link below to finish setting up your Melarc account. Your account identifier is {account}.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not expect this message, ignore it and do not share the link.`,
      '',
      'Melarc',
    ),
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: 'a803f2b96f32f1d60b74ed8f2d72957cabf065d2edf4f18ff201e586919c6ce9',
  },
  {
    kind: 'SETUP_GRANT',
    channel: 'SMS',
    version: 1,
    subject: null,
    wording:
      'Melarc: finish setting up your account here: {link} It works once and expires soon. Did not expect this? Ignore it.',
    accountWording:
      'Melarc: finish setting up your account {account} here: {link} It works once and expires soon. Did not expect this? Ignore it.',
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: 'd009d45c2107f366cdfe882b8b0ab67b319fa570a4df872aeb44c34c09f97533',
  },
  {
    kind: 'RECOVERY_LINK',
    channel: 'EMAIL',
    version: 1,
    subject: 'Reset your Melarc sign-in',
    wording: lines(
      'Hello,',
      '',
      'Use the link below to reset your Melarc sign-in.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not ask for this, ignore this message and do not share the link.`,
      '',
      'Melarc',
    ),
    accountWording: lines(
      'Hello,',
      '',
      'Use the link below to reset your Melarc sign-in. Your account identifier is {account}.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not ask for this, ignore this message and do not share the link.`,
      '',
      'Melarc',
    ),
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: '2d31931a31e1a942e15ddf159063055f94fd31dfc69d3d725bc97333bbce972b',
  },
  {
    kind: 'RECOVERY_LINK',
    channel: 'SMS',
    version: 1,
    subject: null,
    wording:
      'Melarc: reset your sign-in here: {link} It works once and expires soon. Did not ask for this? Ignore it.',
    accountWording:
      'Melarc: reset your sign-in for account {account} here: {link} It works once and expires soon. Did not ask for this? Ignore it.',
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: '9a173b25c64e3965b5857c0247ebe4820e41d65a191c73e879e4f1b1f7626c3c',
  },
  {
    kind: 'MFA_REENROLMENT',
    channel: 'EMAIL',
    version: 1,
    subject: 'Set up your Melarc sign-in code again',
    wording: lines(
      'Hello,',
      '',
      'Use the link below to set up your Melarc sign-in code again.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not ask for this, tell the person who manages your account and do not share the link.`,
      '',
      'Melarc',
    ),
    accountWording: null,
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: 'faca3cba1dfcfa78ec02775daa683a3acb5c340da7ccdb96918ec8ef57b0a561',
  },
  {
    kind: 'MFA_REENROLMENT',
    channel: 'SMS',
    version: 1,
    subject: null,
    wording:
      'Melarc: set up your sign-in code again here: {link} It works once and expires soon. Did not ask for this? Tell your manager.',
    accountWording: null,
    // Approved by the Product Owner on 5 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-05',
    approvedDigest: '6a694d34b4c503d9a783d0e13e3c688877a71cde001e27f3f9d790dcd3671b93',
  },
  {
    // D-09-22 (8 December 2026): the link to a first authenticator, to a staff member's verified work email only (no text: a staff member's
    // link never travels by SMS).
    kind: 'MFA_FIRST_ENROLMENT',
    channel: 'EMAIL',
    version: 1,
    subject: 'Set up your Melarc sign-in code',
    wording: lines(
      'Hello,',
      '',
      'Use the link below to set up a sign-in code for your Melarc account.',
      '',
      '{link}',
      '',
      `${WORKS_ONCE} If you did not ask for this, tell the person who manages your account and do not share the link.`,
      '',
      'Melarc',
    ),
    accountWording: null,
    // Approved by the Product Owner on 8 December 2026, for exactly these words.
    approvedBy: 'Mathias Elorm, Product Owner',
    approvedOn: '2026-12-08',
    approvedDigest: '1e490fd98e8f99a6949030c01c775ded622a5d8c092c24206b550ae3ee7abef2',
  },
];

/** The digest of a wording's words: the approval is bound to it, so a changed word is a draft again whether or not the version was raised. */
export function credentialWordingDigest(
  wording: Pick<
    CredentialWording,
    'kind' | 'channel' | 'version' | 'subject' | 'wording' | 'accountWording'
  >,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        wording.kind,
        wording.channel,
        wording.version,
        wording.subject,
        wording.wording,
        wording.accountWording,
      ]),
    )
    .digest('hex');
}

/** Whether the words were approved, all three facts set and the digest the words' own. */
export function isCredentialWordingApproved(wording: CredentialWording): boolean {
  return (
    wording.approvedBy !== null &&
    wording.approvedOn !== null &&
    wording.approvedDigest !== null &&
    wording.approvedDigest === credentialWordingDigest(wording)
  );
}

/** The words of a kind on a channel, the latest version; undefined where the kind is never sent on that channel. */
export function credentialWordingOf(
  kind: string,
  channel: DeliveryChannel,
  wordings: readonly CredentialWording[] = CREDENTIAL_WORDINGS,
): CredentialWording | undefined {
  let latest: CredentialWording | undefined;
  for (const wording of wordings) {
    if (wording.kind !== kind || wording.channel !== channel) continue;
    if (latest === undefined || wording.version > latest.version) latest = wording;
  }
  return latest;
}

/** The wordings of the given channels whose words the owner has not approved: what a real provider on those channels may not yet carry. */
export function unapprovedCredentialWordings(
  channels: readonly DeliveryChannel[],
  wordings: readonly CredentialWording[] = CREDENTIAL_WORDINGS,
): readonly CredentialWording[] {
  return wordings.filter(
    (wording) => channels.includes(wording.channel) && !isCredentialWordingApproved(wording),
  );
}

/** What a message is made of: the subject of an e-mail (null for a text) and its words. */
export interface RenderedCredentialMessage {
  readonly subject: string | null;
  readonly text: string;
}

/** A web address a person can open: http or https, no white space, no angle bracket and no quote. Its length is bounded by the payload's own rule. */
const LINK = /^https?:\/\/[^\s<>"'\\]{1,2000}$/;
/** The account identifier of a vendor, as the platform draws it (`vendor-vocabulary.ts`). */
const ACCOUNT = /^[2-9A-HJKMNP-Z]{8}$/;

/**
 * The message for a link: the words of the kind on the channel with the link (and the account identifier of a vendor) put in. Undefined where
 * there are no words for it: the kind is never sent on that channel, a vendor's account identifier arrives with a kind that has no words for one,
 * or a value is not what it is said to be. **It never throws and never puts a value into the words that is not a link or an identifier.** It does
 * not judge the approval: whether the words may be sent is the sender's to ask (`isCredentialWordingApproved`).
 */
export function renderCredentialMessage(
  wording: CredentialWording,
  values: { readonly link: string; readonly accountIdentifier?: string | undefined },
): RenderedCredentialMessage | undefined {
  if (!LINK.test(values.link)) return undefined;
  const { accountIdentifier } = values;
  let words: string;
  if (accountIdentifier === undefined) {
    words = wording.wording;
  } else {
    if (wording.accountWording === null || !ACCOUNT.test(accountIdentifier)) return undefined;
    words = wording.accountWording.replaceAll('{account}', accountIdentifier);
  }
  // `replaceAll` with a function, so that a `$` in a link is a character and never a pattern of the replacement.
  const text = words.replaceAll('{link}', () => values.link);
  return { subject: wording.subject, text };
}
