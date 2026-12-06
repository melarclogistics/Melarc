import { describe, expect, it } from 'vitest';

import {
  RIDER_GROUNDS_WORDS,
  RIDER_STANDING_WORDS,
  STANDING_ACT_STARTS,
  STANDING_ACTS,
} from '../src/app/pages/riders/rider-presentation';
import { RIDER_STATUSES, RIDER_SUSPENSION_GROUNDS } from '../src/platform/rider/rider-shape';
import { catalogueKeys } from './support/permission-catalogue';

/**
 * **The words of a rider's standing (SLICE-009, Milestone B, S9.18) are one table, read here sentence by sentence** (`RIDER_STANDING_WORDS` and the four grounds in words): they were approved by the
 * Product Owner on 6 December 2026 (D-09-17), and this holds each to what these screens may say. None names a role or a key (a refusal names the capability in plain words, PRODUCT_DESIGN_DIRECTION section 6.5),
 * none says more than an act does (the rider is not told, no run is moved, nobody is signed in by a move back), the offboarding names no second approver (it has none), and every status and every
 * ground of the contract has its words.
 */
const NAME = 'Kwame Mensah';

/** Every sentence of the table: each string, and what each function says of a rider, each with the path that says where it is. */
function sentencesOf(
  value: unknown,
  path = 'RIDER_STANDING_WORDS',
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
  ...sentencesOf(RIDER_STANDING_WORDS),
  ...sentencesOf(RIDER_GROUNDS_WORDS, 'RIDER_GROUNDS_WORDS'),
];

describe('the words of a rider’s standing', () => {
  it('are read whole: every sentence of the table is looked at', () => {
    expect(SENTENCES.length).toBeGreaterThan(40);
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

  // Break caught (AC-RIDER-21, surfaces/ops-portal.md): an offboarding that names a second approver, which it does not have, or a checker, or another officer's decision.
  it('offboard names no second approver, because there is none', () => {
    const offboard = sentencesOf(RIDER_STANDING_WORDS.offboard, 'offboard');
    expect(offboard.length).toBeGreaterThan(3);
    for (const { path, text } of offboard) {
      expect(text, path).not.toMatch(/approv|second|another officer|checker|maker|decid/i);
    }
  });

  // Break caught (D-09-06, AC-RIDER-19): a status or an act worded as moving the goods a rider holds, or as taking them back.
  it('say that a suspension keeps the handset and the PIN, moves no run and takes nothing back', () => {
    expect(RIDER_STANDING_WORDS.suspend.consequence).toBe(
      'A suspension signs the rider out and stops them signing in or being given a run. It keeps their handset and PIN, and it does not move a run or take back anything they hold.',
    );
    expect(RIDER_STANDING_WORDS.status.SUSPENDED).toBe(
      'A suspended rider cannot sign in and is given no run. Their handset and PIN are kept, and nothing they hold is taken back.',
    );
  });

  it('say that a move out of Active signs the rider out and a move back signs nobody in', () => {
    expect(RIDER_STANDING_WORDS.availability.consequence).toMatch(
      /A move out of Active signs the rider out, and a move back to Active signs nobody in: the rider signs in on their handset\./,
    );
    expect(RIDER_STANDING_WORDS.reactivate.consequence).toMatch(/It does not sign them in/);
    expect(RIDER_STANDING_WORDS.done.activeAgain(NAME)).toMatch(/This signs nobody in/);
  });

  it('say what cannot be undone by an offboarding, and that nothing is deleted', () => {
    const words = RIDER_STANDING_WORDS.offboard.consequence;
    expect(words).toMatch(/cannot be undone/);
    expect(words).toMatch(/any handset bound to them is revoked/);
    expect(words).toMatch(/any pending enrolment ends/);
    expect(words).toMatch(/cannot be bound to a handset again/);
    expect(words).toMatch(/Nothing is deleted/);
  });

  // Break caught: the run-in-progress notice worded as an act or as a refusal, so that it reads as something the page does or forbids. It says what is: a status does not move the run.
  it('tell the notice of a run in progress as a fact, naming the rider and the way to move the run', () => {
    expect(RIDER_STANDING_WORDS.run.inProgress(NAME)).toBe(
      'Kwame Mensah has a pickup run in progress. A status does not move it: to hand the run to another rider, open the custody handover of that run.',
    );
  });

  // Break caught (the Product Owner's rule: what was recorded and never more): an outcome told as a message to the rider, a run moved or a session restored.
  it('tell what an act recorded and never more: nobody was told, no run was moved, no session was restored', () => {
    const done = sentencesOf(RIDER_STANDING_WORDS.done, 'done');
    expect(done).toHaveLength(5);
    for (const { path, text } of done) {
      expect(text, path).toContain(NAME);
      expect(text, path).not.toMatch(
        /\btold\b|notif|message|sent\b|moved|transfer|handover|restor/i,
      );
    }
  });

  // Break caught: a status the contract has, or a ground, that the table has no words for (the types hold it at compile time; the contract's values are held here).
  it('have a sentence for every status and the words of every ground the contract has', () => {
    expect(Object.keys(RIDER_STANDING_WORDS.status).toSorted()).toEqual(
      [...RIDER_STATUSES].toSorted(),
    );
    expect(Object.keys(RIDER_GROUNDS_WORDS).toSorted()).toEqual(
      [...RIDER_SUSPENSION_GROUNDS].toSorted(),
    );
    expect(new Set(Object.values(RIDER_GROUNDS_WORDS)).size).toBe(4);
  });

  // Break caught (state-machines.md section 27): an act offered from a status it does not start from, which the server refuses.
  it('say each act, and offer it only from the statuses it starts from', () => {
    expect([...STANDING_ACTS]).toEqual(['availability', 'suspend', 'reactivate', 'offboard']);
    expect(Object.keys(RIDER_STANDING_WORDS.buttons)).toEqual([...STANDING_ACTS]);
    expect([...STANDING_ACT_STARTS.availability]).toEqual([
      'ACTIVE',
      'INACTIVE',
      'TEMPORARILY_UNAVAILABLE',
    ]);
    expect([...STANDING_ACT_STARTS.suspend]).toEqual([
      'ACTIVE',
      'INACTIVE',
      'TEMPORARILY_UNAVAILABLE',
    ]);
    expect([...STANDING_ACT_STARTS.reactivate]).toEqual(['SUSPENDED']);
    expect([...STANDING_ACT_STARTS.offboard]).toEqual([
      'ACTIVE',
      'INACTIVE',
      'TEMPORARILY_UNAVAILABLE',
      'SUSPENDED',
    ]);
    // A rider awaiting approval, rejected or offboarded is offered no act.
    for (const status of ['PENDING_APPROVAL', 'REJECTED', 'OFFBOARDED'] as const) {
      for (const act of STANDING_ACTS) {
        expect(STANDING_ACT_STARTS[act], `${act} ${status}`).not.toContain(status);
      }
    }
  });
});
