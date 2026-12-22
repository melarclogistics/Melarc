import { describe, expect, it } from 'vitest';

import type { AttributedReason } from '../../../platform/pickup/pickup-shape';
import {
  carryoverBody,
  carryoverProblems,
  marksOf,
  type CarryoverEntry,
  type Chosen,
} from './pool-choice';

/**
 * What the builder and the draft that gains requests (R14) share and can say without a screen: where a refusal of a list lands (by the request it names, never by a position the page still holds), what
 * is wrong with a carry-over reason before anything is sent, and the entries a request carries.
 */
const IDS = ['one', 'two', 'three'];
const at = (pointer: string, rule: string) => ({ in: 'body', pointer, rule });

const chosen = (id: string): Chosen => ({
  id,
  code: `ACC-PR-${id}`,
  sender: 'Sender',
  address: 'Address',
  promised: '2026-11-02',
});
const reason = (code: string, requiresNote: boolean): AttributedReason => ({
  code,
  label: code,
  requiresNote,
  attribution: 'MELARC',
});

describe('where a refusal of a list lands', () => {
  // Break caught: a refusal drawn at the position of a request in the list the page holds now, which is not the list that was sent (a request taken out, or another added, meanwhile).
  it('tells each request refused at its own place, by what was sent, and the first refusal of a place', () => {
    const marks = marksOf(
      [
        at('/pickup_request_ids/2', 'not_confirmed'),
        at('/pickup_request_ids/0', 'already_manifested'),
        at('/pickup_request_ids/0', 'duplicate'),
        at('/pickup_request_ids/9', 'duplicate'),
      ],
      IDS,
      [],
    );

    expect([...marks.requests]).toEqual([
      ['three', 'Not confirmed any more.'],
      ['one', 'Already on a pickup run.'],
    ]);
    expect(marks.list).toEqual([]);
    expect(marks.date).toBeUndefined();
  });

  // Break caught: the refusal of a reason, of the request it was given for, or of its note dropped, so that the banner says "check what is marked" and nothing is.
  it('tells the three places of a carried-over request’s entry at that request', () => {
    const marks = marksOf(
      [
        at('/carryover/0', 'reason'),
        at('/carryover/1/pickup_request_id', 'not_carried_over'),
        at('/carryover/2/note', 'maxLength'),
        at('/carryover/7/note', 'maxLength'),
      ],
      IDS,
      ['two', 'three', 'one'],
    );

    expect(marks.carryover.get('two')).toBe('The carry-over reason was not accepted.');
    expect(marks.carryover.get('three')).toBe(
      'Not promised for an earlier day than this run’s, so it needs no reason.',
    );
    expect(marks.carryover.get('one')).toMatch(/^The note was not accepted\./);
    expect(marks.carryover.size).toBe(3);
    // The words of a note are never repeated, and no rule is drawn.
    expect([...marks.carryover.values()].join(' ')).not.toMatch(/maxLength|not_carried_over/);
  });

  // Break caught: the refusal of the whole list (the most a pickup run holds) drawn nowhere, or at a request that did nothing wrong.
  it('tells the list as a whole when no request is named, and the day at the day', () => {
    const marks = marksOf(
      [at('/pickup_request_ids', 'capacity'), at('/service_date', 'past_day')],
      IDS,
      [],
    );

    expect(marks.list).toEqual([
      'A pickup run holds at most 64 requests, and this choice would take it over. Take some out of the choice.',
    ]);
    expect(marks.requests.size).toBe(0);
    expect(marks.date).toBe('That day has passed. Choose today or a later day.');
  });

  it('tells a rule it has no words for as not accepted, and never as the rule', () => {
    const marks = marksOf([at('/pickup_request_ids/1', 'a_new_rule')], IDS, []);

    expect(marks.requests.get('two')).toBe('Not accepted.');
  });
});

describe('what is wrong with a carry-over reason before anything is sent', () => {
  const entries = (list: [string, CarryoverEntry][]) => new Map(list);
  const reasons = [reason('PLAIN', false), reason('NOTED', true)];

  // Break caught: a request carried over with no reason, or with a reason that asks for a note and has none, or a note of two lines, sent for the server to refuse.
  it('asks for a reason, for the note a reason asks for, and for a note of one line', () => {
    const found = carryoverProblems(
      [chosen('one'), chosen('two'), chosen('three'), chosen('four'), chosen('five')],
      entries([
        ['two', { reasonCode: 'NOTED', note: '   ' }],
        ['three', { reasonCode: 'PLAIN', note: 'one line' }],
        ['four', { reasonCode: 'PLAIN', note: 'two\nlines' }],
        ['five', { reasonCode: 'GONE', note: '' }],
      ]),
      reasons,
    );

    expect([...found]).toEqual([
      ['one', 'Choose why this request is carried over.'],
      ['two', 'This reason needs a note.'],
      ['four', 'The note must be one line.'],
      ['five', 'Choose why this request is carried over.'],
    ]);
  });

  it('asks for a reason when the catalogue could not be read', () => {
    expect(carryoverProblems([chosen('one')], entries([]), undefined).size).toBe(1);
  });

  it('sends the reason of each, and the note only where one was written', () => {
    expect(
      carryoverBody(
        [chosen('one'), chosen('two')],
        entries([
          ['one', { reasonCode: 'PLAIN', note: '  ' }],
          ['two', { reasonCode: 'NOTED', note: ' Gate locked ' }],
        ]),
      ),
    ).toEqual([
      { pickup_request_id: 'one', reason_code: 'PLAIN' },
      { pickup_request_id: 'two', reason_code: 'NOTED', note: 'Gate locked' },
    ]);
  });
});
