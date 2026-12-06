import { describe, expect, it } from 'vitest';

import {
  BUNDLE_CHANGE_STATE_MAP,
  STAFF_AUTHORITY_ACTS,
  STAFF_AUTHORITY_WORDS,
} from '../src/app/pages/staff/staff-presentation';
import { BUNDLE_CHANGE_STATES } from '../src/platform/staff/staff-shape';
import { catalogueKeys } from './support/permission-catalogue';

/**
 * **The words of a change of a person's role (SLICE-009, Milestone D, S9.29) are one table, read here sentence by sentence** (`STAFF_AUTHORITY_WORDS`, and the states of a change in words): approved by
 * the Product Owner on 6 December 2026 (D-09-17). None names a key; **the one role named is the authority the contract makes decide a privileged change** (a Platform Admin), never the person's role by a fixed name (that
 * is the server's data); none says more than an act does (a proposal and a refusal change nothing, an approval signs the person out of every session); and none speaks of a note, which no read returns.
 */
const NAME = 'Kofi Boateng';
const ROLE = 'Role X';

/** Every sentence of the table: each string, and what each function says, each with the path that says where it is. */
function sentencesOf(
  value: unknown,
  path = 'STAFF_AUTHORITY_WORDS',
): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (typeof value === 'function') {
    const said: unknown = (value as (...words: string[]) => unknown)(NAME, ROLE);
    return typeof said === 'string' ? [{ path: `${path}(…)`, text: said }] : [];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, each]) => sentencesOf(each, `${path}.${key}`));
  }
  return [];
}

const SENTENCES = [
  ...sentencesOf(STAFF_AUTHORITY_WORDS),
  ...Object.entries(BUNDLE_CHANGE_STATE_MAP).map(([state, { label }]) => ({
    path: `BUNDLE_CHANGE_STATE_MAP.${state}`,
    text: label,
  })),
];

describe('the words of a change of role', () => {
  it('are read whole: every sentence of the table is looked at', () => {
    expect(SENTENCES.length).toBeGreaterThan(35);
    expect(SENTENCES.every((sentence) => sentence.text.trim() !== '')).toBe(true);
  });

  // Break caught (PRODUCT_DESIGN_DIRECTION section 6.5): a role named by a fixed name where a capability belongs, or a key drawn.
  it('name no key, and no role but the authority that decides a privileged change', () => {
    const keys = catalogueKeys();
    for (const { path, text } of SENTENCES) {
      expect(text, path).not.toMatch(/Ops Staff|Senior Ops|Finance|Auditor/);
      expect(text, path).not.toMatch(/\bpermission|\bkey\b|bundle/i);
      for (const key of keys) expect(text, `${path} ${key}`).not.toContain(key);
    }
    const naming = SENTENCES.filter(({ text }) => text.includes('Platform Admin'));
    expect(naming.map(({ path }) => path).toSorted()).toEqual(
      [
        'STAFF_AUTHORITY_WORDS.open.platformAdmin',
        'STAFF_AUTHORITY_WORDS.open.proposer',
        'STAFF_AUTHORITY_WORDS.propose.flagged(…)',
      ].toSorted(),
    );
  });

  it('do not apologise, blame or speak as the system’s builders do', () => {
    for (const { path, text } of SENTENCES) {
      expect(text, path).not.toMatch(
        /sorry|oops|unfortunately|your fault|you failed|server|token|hash|\bid\b/i,
      );
    }
  });

  // Break caught (the owner's rule: what was recorded and never more): a proposal told as a change made, a refusal as anything done, or an approval that does not say the person is signed out.
  it('say what each act does and never more', () => {
    expect(STAFF_AUTHORITY_WORDS.propose.consequence(NAME)).toMatch(
      /^Proposing changes nothing yet/,
    );
    expect(STAFF_AUTHORITY_WORDS.done.proposed(NAME, ROLE)).toMatch(
      /Nothing changes until it is approved/,
    );
    expect(STAFF_AUTHORITY_WORDS.approve.consequence(NAME, ROLE)).toMatch(
      /signed out of every session/,
    );
    expect(STAFF_AUTHORITY_WORDS.done.approved(NAME, ROLE)).toMatch(/signed out of every session/);
    expect(STAFF_AUTHORITY_WORDS.refuse.consequence(NAME, ROLE)).toMatch(
      /^Refusing changes nothing/,
    );
    expect(STAFF_AUTHORITY_WORDS.done.refused(NAME)).toMatch(/Nothing changed/);
    expect(STAFF_AUTHORITY_WORDS.open.consequence(NAME)).toBe(
      'Approving it signs Kofi Boateng out of every session, and they sign in again with the new role. Refusing it changes nothing.',
    );
    for (const { path, text } of sentencesOf(STAFF_AUTHORITY_WORDS.done, 'done')) {
      expect(text, path).toContain(NAME);
      expect(text, path).not.toMatch(/\btold\b|notif|message|reason|note/i);
    }
  });

  // Break caught: a state of the contract with no words (the types hold it at compile time; the contract's values are held here), or the history's states told in the API's words.
  it('have words for every state of a change, in plain words', () => {
    expect(Object.keys(BUNDLE_CHANGE_STATE_MAP).toSorted()).toEqual(
      [...BUNDLE_CHANGE_STATES].toSorted(),
    );
    expect(BUNDLE_CHANGE_STATE_MAP.PROPOSED.label).toBe('Awaiting a decision');
    expect(BUNDLE_CHANGE_STATE_MAP.APPROVED.label).toBe('Approved');
    expect(BUNDLE_CHANGE_STATE_MAP.REJECTED.label).toBe('Refused');
  });

  it('say each act, in the order the panel offers them', () => {
    expect([...STAFF_AUTHORITY_ACTS]).toEqual(['propose', 'approve', 'refuse']);
    expect(Object.keys(STAFF_AUTHORITY_WORDS.buttons)).toEqual([...STAFF_AUTHORITY_ACTS]);
  });

  it('say plainly, in one line each, why no act is offered on one’s own record and who decides the proposer’s own change', () => {
    expect(STAFF_AUTHORITY_WORDS.ownRecord).toBe(
      'You can’t propose or decide a change to your own role.',
    );
    expect(STAFF_AUTHORITY_WORDS.open.proposer).toBe(
      'You proposed this change. Another officer decides it, unless you are a Platform Admin.',
    );
  });
});
