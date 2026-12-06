import { describe, expect, it } from 'vitest';

import { RIDER_GROUNDS_WORDS } from '../src/app/pages/riders/rider-presentation';
import {
  STAFF_STANDING_ACT_STARTS,
  STAFF_STANDING_ACTS,
  STAFF_STANDING_WORDS,
} from '../src/app/pages/staff/staff-presentation';
import { STAFF_STATUSES } from '../src/platform/staff/staff-shape';
import { catalogueKeys } from './support/permission-catalogue';

/**
 * **The words of a person's standing (SLICE-009, Milestone C, S9.24) are one table, read here sentence by sentence** (`STAFF_STANDING_WORDS`, and the four grounds in words, which are the rider's: the
 * same four, one table): they were approved by the Product Owner on 6 December 2026 (D-09-17), and this holds each to what these screens may say. None names a role or a key (a refusal names the capability in plain
 * words, PRODUCT_DESIGN_DIRECTION section 6.5), none says more than an act does (nobody is told, nobody is signed in by a reactivation, nothing is deleted by an offboarding), the offboarding names no
 * second approver (it has none), and every status of the contract has its words.
 */
const NAME = 'Kofi Boateng';

/** Every sentence of the table: each string, and what each function says of a person, each with the path that says where it is. */
function sentencesOf(
  value: unknown,
  path = 'STAFF_STANDING_WORDS',
): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (typeof value === 'function') {
    const said: unknown = (value as (name: string) => unknown)(NAME);
    return typeof said === 'string' ? [{ path: `${path}(…)`, text: said }] : [];
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, each]) => sentencesOf(each, `${path}.${key}`));
  }
  return [];
}

const SENTENCES = [
  ...sentencesOf(STAFF_STANDING_WORDS),
  ...sentencesOf(RIDER_GROUNDS_WORDS, 'RIDER_GROUNDS_WORDS'),
];

describe('the words of a person’s standing', () => {
  it('are read whole: every sentence of the table is looked at', () => {
    expect(SENTENCES.length).toBeGreaterThan(25);
    expect(SENTENCES.every((sentence) => sentence.text.trim() !== '')).toBe(true);
  });

  // Break caught (PRODUCT_DESIGN_DIRECTION section 6.5): a role named where a capability belongs, or a key drawn as a reason.
  it('name no role and no key', () => {
    const keys = catalogueKeys();
    for (const { path, text } of SENTENCES) {
      expect(text, path).not.toMatch(
        /Ops Staff|Senior Ops|Platform Admin|Finance|Auditor|\brole\b/i,
      );
      expect(text, path).not.toMatch(/\bpermission|\bkey\b/i);
      for (const key of keys) expect(text, `${path} ${key}`).not.toContain(key);
    }
  });

  // Break caught: wording in the voice of the system's builders, an apology or a blame.
  it('do not apologise, blame or speak as the system’s builders do', () => {
    for (const { path, text } of SENTENCES) {
      expect(text, path).not.toMatch(
        /sorry|oops|unfortunately|your fault|you failed|server|token|hash/i,
      );
    }
  });

  // Break caught (surfaces/ops-portal.md, Staff standing): an offboarding that names a second approver, which it does not have, or a checker, or another officer's decision.
  it('offboard names no second approver, because there is none', () => {
    const offboard = sentencesOf(STAFF_STANDING_WORDS.offboard, 'offboard');
    expect(offboard.length).toBeGreaterThan(3);
    for (const { path, text } of offboard) {
      expect(text, path).not.toMatch(/approv|second|another officer|checker|maker|decid/i);
    }
    expect(sentencesOf(STAFF_STANDING_WORDS.done.offboarded, 'offboarded')[0]?.text).not.toMatch(
      /approv|second|another officer|checker|maker|decid/i,
    );
  });

  // Break caught: a suspension worded as deleting what the person made or as taking their password, or a reactivation as signing them in.
  it('say what a suspension ends and keeps, and that a reactivation restores nothing', () => {
    expect(STAFF_STANDING_WORDS.suspend.consequence).toBe(
      'A suspension signs the person out everywhere and ends the browsers they trust. It keeps their password and authenticator, and they cannot sign in until it is lifted.',
    );
    expect(STAFF_STANDING_WORDS.status.SUSPENDED).toBe(
      'A suspended person is signed out and cannot sign in until someone with authority reactivates them. Their password and authenticator are kept, and what they made stays.',
    );
    expect(STAFF_STANDING_WORDS.reactivate.consequence).toMatch(/It does not sign them in/);
    expect(STAFF_STANDING_WORDS.reactivate.consequence).toMatch(/no trusted browser comes back/);
    expect(STAFF_STANDING_WORDS.done.reactivated(NAME)).toMatch(/This signs nobody in/);
  });

  it('say what cannot be undone by an offboarding, and that nothing is deleted', () => {
    const words = STAFF_STANDING_WORDS.offboard.consequence;
    expect(words).toMatch(/cannot be undone/);
    expect(words).toMatch(/Every session and trusted browser of the person ends/);
    expect(words).toMatch(/every recovery link and setup link they were sent stops working/);
    expect(words).toMatch(/cannot sign in or be recovered/);
    expect(words).toMatch(/Nothing is deleted/);
    expect(STAFF_STANDING_WORDS.status.OFFBOARDED).toMatch(
      /Every recovery link and setup link they held is dead, and nothing is deleted/,
    );
  });

  // Break caught (the Product Owner's rule: what was recorded and never more): an outcome told as a message to the person, or a session restored, or a reason or grounds drawn that the record does not carry.
  it('tell what an act recorded and never more: nobody was told, no session was restored', () => {
    const done = sentencesOf(STAFF_STANDING_WORDS.done, 'done');
    expect(done).toHaveLength(3);
    for (const { path, text } of done) {
      expect(text, path).toContain(NAME);
      expect(text, path).not.toMatch(/\btold\b|notif|message|sent\b|moved|restor|grounds|reason/i);
    }
  });

  // Break caught: a status the contract has that the table has no words for (the types hold it at compile time; the contract's values are held here).
  it('have a sentence for every status the contract has', () => {
    expect(Object.keys(STAFF_STANDING_WORDS.status).toSorted()).toEqual(
      [...STAFF_STATUSES].toSorted(),
    );
    // The four grounds are the rider's, and the staff table has no words of its own for them: one table, so that a word is changed once.
    expect(Object.keys(STAFF_STANDING_WORDS)).not.toContain('grounds');
    expect(new Set(Object.values(RIDER_GROUNDS_WORDS)).size).toBe(4);
  });

  // Break caught (state-machines.md section 13.3): an act offered from a status it does not start from, which the server refuses.
  it('say each act, and offer it only from the statuses it starts from', () => {
    expect([...STAFF_STANDING_ACTS]).toEqual(['suspend', 'reactivate', 'offboard']);
    expect(Object.keys(STAFF_STANDING_WORDS.buttons)).toEqual([...STAFF_STANDING_ACTS]);
    expect([...STAFF_STANDING_ACT_STARTS.suspend]).toEqual(['ACTIVE']);
    expect([...STAFF_STANDING_ACT_STARTS.reactivate]).toEqual(['SUSPENDED']);
    expect([...STAFF_STANDING_ACT_STARTS.offboard]).toEqual(['ACTIVE', 'SUSPENDED']);
    // A profile awaiting approval, rejected or offboarded is offered no act.
    for (const status of ['PENDING_APPROVAL', 'REJECTED', 'OFFBOARDED'] as const) {
      for (const act of STAFF_STANDING_ACTS) {
        expect(STAFF_STANDING_ACT_STARTS[act], `${act} ${status}`).not.toContain(status);
      }
    }
  });

  // Break caught: the line of the own account naming an act the person could never have been offered there, or a role, or a key.
  it('say plainly, in one line, why no act is offered on one’s own account', () => {
    expect(STAFF_STANDING_WORDS.ownRecord).toBe('You can’t suspend or offboard your own account.');
  });
});
