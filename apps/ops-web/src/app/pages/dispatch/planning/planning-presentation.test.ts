import { describe, expect, it } from 'vitest';

import type { FactChange, VisitChange } from './visit-changes';
import {
  creationRuleWords,
  factSentence,
  PARCEL_CHANGE_WORDS,
  PLANNING_WORDS,
  visitChangeText,
} from './planning-presentation';

/**
 * The words of a parcel corrected after its visit was chosen (SLICE-002, Batch 11, finding 05), drafts for the Product Owner. A sentence names the parcel by its reference and says **what the fact was beside
 * what it is now**, so that the officer who is asked to choose the visit again has seen what they are accepting. None names a key, a role, the server or a token, and a number is never in them: the words of
 * a person that a sentence quotes are the judge's, in which a number is masked.
 */
const CODE = 'ACC-OR-AAA222';

describe('the words of a parcel corrected since its visit was chosen', () => {
  const SENTENCES: readonly (readonly [FactChange, string])[] = [
    [
      { fact: 'recipient', was: 'Ama Mensah', now: 'Kofi Mensah' },
      'The recipient on ACC-OR-AAA222 changed: it was “Ama Mensah”, it is “Kofi Mensah” now.',
    ],
    [
      { fact: 'address', was: 'Office 4, Ring Road', now: 'House 12, Palm Street' },
      'The address of ACC-OR-AAA222 changed: it was “Office 4, Ring Road”, it is “House 12, Palm Street” now.',
    ],
    [
      { fact: 'landmark', was: null, now: 'Behind the clinic' },
      'The landmark of ACC-OR-AAA222 changed: it was not given, it is “Behind the clinic” now.',
    ],
    [
      { fact: 'note', was: 'Ring the bell', now: null },
      'The note about the place of ACC-OR-AAA222 changed: it was “Ring the bell”, it is not given now.',
    ],
    [
      { fact: 'zone', was: 'Osu', now: 'Labone' },
      'The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now.',
    ],
    [
      { fact: 'day', was: '2026-12-21', now: '2026-12-22' },
      'The delivery day of ACC-OR-AAA222 changed: it was Mon 21 Dec 2026, it is Tue 22 Dec 2026 now.',
    ],
    [
      { fact: 'size', was: 'SMALL', now: 'LARGE' },
      'The size of ACC-OR-AAA222 changed: it was Small, it is Large now.',
    ],
    [
      { fact: 'handling', was: [], now: ['HIGH_VALUE', 'SERIALIZED_GOODS'] },
      'The handling of ACC-OR-AAA222 changed: it was none, it is High value, Serialised goods now.',
    ],
  ];

  // Break caught: a fact told without what it was, or without what it is, so that the officer is asked to accept a change they have not been shown.
  it.each(SENTENCES)('says %j with what it was beside what it is now', (change, sentence) => {
    expect(factSentence(CODE, change)).toBe(sentence);
  });

  // Break caught: only the first fact or the first parcel told.
  it('tells every fact of every parcel of a visit in the visit’s own sentence', () => {
    const change: VisitChange = {
      kind: 'facts',
      parcels: [
        {
          orderId: 'a',
          code: 'ACC-OR-AAA222',
          changes: [
            { fact: 'zone', was: 'Osu', now: 'Labone' },
            { fact: 'size', was: 'SMALL', now: 'LARGE' },
          ],
        },
        {
          orderId: 'b',
          code: 'ACC-OR-BBB222',
          changes: [{ fact: 'landmark', was: null, now: 'Behind the clinic' }],
        },
      ],
    };
    expect(visitChangeText(change)).toBe(
      'The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now. The size of ACC-OR-AAA222 changed: it was Small, it is Large now. The landmark of ACC-OR-BBB222 changed: it was not given, it is “Behind the clinic” now.',
    );
  });

  // Break caught: the line under a parcel that says a fact changed without saying which, or says that what is drawn is the pool's as it is now.
  it('says under the parcel which facts changed, and that it is shown as the officer chose it', () => {
    expect(PARCEL_CHANGE_WORDS.facts(['address'])).toBe(
      'Changed since you chose it: the address. It is shown here as you chose it.',
    );
    expect(PARCEL_CHANGE_WORDS.facts(['address', 'landmark'])).toBe(
      'Changed since you chose it: the address and the landmark. It is shown here as you chose it.',
    );
    expect(PARCEL_CHANGE_WORDS.facts(['address', 'landmark', 'size'])).toBe(
      'Changed since you chose it: the address, the landmark and the size. It is shown here as you chose it.',
    );
  });

  // Break caught: the words that hold the save back saying only that something changed, so that the officer who is told nothing more must hunt for it.
  it('hold the save back with the name of the visit and what changed of it', () => {
    const first = {
      name: 'Recipient A',
      told: ['The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now.'],
    };
    expect(PLANNING_WORDS.build.blocked.changed(1, first)).toBe(
      'A visit you chose has changed since you chose it: the visit of Recipient A. The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now. Choose it again as it is now, or take it out of the run, then save.',
    );
    expect(PLANNING_WORDS.build.blocked.changed(3, first)).toBe(
      '3 visits you chose have changed since you chose them, the first the visit of Recipient A. The zone of ACC-OR-AAA222 changed: it was Osu, it is Labone now. Choose each again as it is now, or take it out of the run, then save.',
    );
  });

  // Break caught: a role, a key, an engineer's word or a delivery time in the words an officer reads.
  it('name no role, key, token, server or delivery time', () => {
    const words = [
      ...SENTENCES.map(([change]) => factSentence(CODE, change)),
      PARCEL_CHANGE_WORDS.facts(['address']),
      PLANNING_WORDS.changed.notShown,
      PLANNING_WORDS.build.blocked.changed(2, { name: 'Recipient A', told: [] }),
    ];
    for (const text of words) {
      expect(text, text).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff|administrator)\b/);
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match|visit_key)\b/i);
      expect(text, text).not.toMatch(/\d{1,2}:\d{2}/);
    }
  });
});

/**
 * The words of a parcel the API refused as changed since it was chosen (SLICE-002, Batch 12, finding F), drafts for the Product Owner. **They say that it changed and not what**: the page cannot tell (the
 * revision is opaque, and a number corrected on a parcel shows nothing), and they say what to do, which is to choose the visit again, or take it out. None names a key, a role, a revision or the server.
 */
describe('the words of a parcel the API refused as changed', () => {
  const one: VisitChange = { kind: 'revised', orderIds: ['o1'] };
  const three: VisitChange = { kind: 'revised', orderIds: ['o1', 'o2', 'o3'] };

  // Break caught: a visit told as changed with the words of a parcel that left it, or as a change of an address the officer cannot see.
  it('tell the visit that a parcel of it changed after it was chosen, once or for several', () => {
    expect(visitChangeText(one)).toBe('A parcel of this visit changed after you chose it.');
    expect(visitChangeText(three)).toBe('3 parcels of this visit changed after you chose it.');
  });

  it('say under the parcel that it changed, and that it is shown as the officer chose it', () => {
    expect(PARCEL_CHANGE_WORDS.revised).toBe(
      'Changed since you chose it. It is shown here as you chose it.',
    );
    expect(creationRuleWords('parcel_changed')).toBe('This parcel changed after you chose it.');
  });

  // Break caught: a role, a key, a revision, an engineer's word or a delivery time in the words an officer reads.
  it('name no role, key, revision, server or delivery time', () => {
    for (const text of [
      visitChangeText(one),
      visitChangeText(three),
      PARCEL_CHANGE_WORDS.revised,
      creationRuleWords('parcel_changed'),
    ]) {
      expect(text, text).not.toMatch(/\b(Platform Admin|Senior Ops|Ops Staff|administrator)\b/);
      expect(text, text).not.toMatch(/\b(dispatch|delivery|pricing|hub|settings)\.[a-z_]+/);
      expect(text, text).not.toMatch(/\b(the server|token|idempotency|etag|If-Match|revision)\b/i);
      expect(text, text).not.toMatch(/\d{1,2}:\d{2}/);
    }
  });
});
