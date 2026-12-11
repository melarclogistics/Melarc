import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  citationsIn,
  citationsOfFile,
  findCitationProblems,
  readCriteria,
  readInventory,
  type Citation,
} from './slice-001-citations.ts';
import { OWED_ELSEWHERE_009, SLICE_009 } from './slice-009-citations.ts';

const root = resolve(import.meta.dirname, '..');
const family = SLICE_009.family;
const cited = (text: string): string[] => [
  ...new Set(citationsIn(text, family).map((found) => found.criterion)),
];
const sequence = (prefix: string, last: number): string[] =>
  Array.from({ length: last }, (_, index) => `${prefix}${String(index + 1).padStart(2, '0')}`);

describe('what a citation of SLICE-009 is (S9.31)', () => {
  // Break caught: an identifier of one of the two families not read, or an abbreviated one continued with the wrong prefix.
  it('reads the two families, and an abbreviated identifier continues the prefix of the full one before it', () => {
    assert.deepEqual(cited("it('ends the session (AC-RIDER-14)', () => {})"), ['AC-RIDER-14']);
    assert.deepEqual(cited('// AC-STAFFADM-19: the approval ends the sessions'), [
      'AC-STAFFADM-19',
    ]);
    assert.deepEqual(cited('AC-RIDER-14, -22 and -26'), [
      'AC-RIDER-14',
      'AC-RIDER-22',
      'AC-RIDER-26',
    ]);
    assert.deepEqual(cited('`AC-STAFFADM-03`, `-08` and AC-RIDER-22'), [
      'AC-STAFFADM-03',
      'AC-STAFFADM-08',
      'AC-RIDER-22',
    ]);
    // A range names its two ends and nothing between them, as it does for every slice.
    assert.deepEqual(cited('AC-STAFFADM-16 to -18'), ['AC-STAFFADM-16', 'AC-STAFFADM-18']);
  });

  // Break caught: the identifiers of another slice, or text that only looks like an identifier, read as evidence of this one.
  it('reads nothing of another slice’s identifiers and nothing that is not an identifier', () => {
    assert.deepEqual(cited('AC-SLICE-001-04 and AC-VENDOR-01 and AC-VSUSP-02, -03'), []);
    assert.deepEqual(cited('AC-RIDERAPP-01 and AC-RIDER-ONBOARDING-01 and AC-STAFFADM-X'), []);
    assert.deepEqual(cited('AC-RIDER- and AC-STAFFADM-'), []);
    assert.deepEqual(citationsIn('AC-RIDER-04', { prefixes: ['AC-SLICE-001-'] }), []);
  });

  // Break caught: a citation in a skipped test counted as evidence, which the generalisation must not change.
  it('gives a citation the standing of the test that holds it', () => {
    const standing = (text: string): string[] =>
      citationsOfFile('fixture.test.ts', text, {}, family).map((one) => one.standing);
    assert.deepEqual(standing("it('a (AC-RIDER-01)', () => {});"), ['RUNS']);
    assert.deepEqual(standing("it.skip('a (AC-RIDER-01)', () => {});"), ['SKIPPED']);
    assert.deepEqual(
      standing("it.skipIf(process.platform === 'win32')('a (AC-STAFFADM-01)', () => {});"),
      ['CONDITIONAL'],
    );
  });
});

describe('the repository (S9.31)', () => {
  const inventory = readInventory(root, SLICE_009);

  // Break caught: a criterion of the slice that no running test cites, or a test that cites a criterion the slice does not define.
  it('cites every one of the 55 criteria by a test that runs, but the one that is owed, and cites nothing the slice does not define', () => {
    assert.equal(
      inventory.criteria.length,
      new Set(inventory.criteria).size,
      'a criterion is defined twice',
    );
    assert.equal(inventory.criteria.length, 55);
    assert.deepEqual(inventory.problems, []);
  });

  // The two features state 27 and 28 (25, and three since D-09-22): a family that read none would be a slice with fewer criteria and the same green, and a criterion deleted from a feature would leave a gap in the numbers.
  it('reads the 27 criteria of rider administration and the 28 of staff administration, with no number missing', () => {
    const of = (prefix: string): string[] =>
      inventory.criteria.filter((criterion) => criterion.startsWith(prefix)).toSorted();
    assert.deepEqual(of('AC-RIDER-'), sequence('AC-RIDER-', 27));
    // D-09-22 (8 December 2026) added AC-STAFFADM-26 to -28.
    assert.deepEqual(of('AC-STAFFADM-'), sequence('AC-STAFFADM-', 28));
    assert.equal(
      readCriteria(['### `AC-RIDER-01` — one\n### `AC-VSUSP-01` — not this slice\n'], family)
        .length,
      1,
    );
  });

  // `AC-STAFFADM-25` is the criterion of editing a bundle's contents, which the owner holds (D-09-10): it is named as owed and never passed.
  it('names what is owed, and fails when a running test cites it or the list names a criterion nothing defines', () => {
    assert.deepEqual(Object.keys(OWED_ELSEWHERE_009), ['AC-STAFFADM-25']);
    const owed: Citation = { criterion: 'AC-STAFFADM-25', file: 'x.test.ts', standing: 'RUNS' };
    assert.deepEqual(
      findCitationProblems(inventory.criteria, [...inventory.citations, owed], SLICE_009.owed).map(
        (problem) => problem.code,
      ),
      ['OWED_BUT_CITED'],
    );
    assert.deepEqual(
      findCitationProblems(inventory.criteria, inventory.citations, {
        ...SLICE_009.owed,
        'AC-RIDER-99': 'nowhere',
      }).map((problem) => problem.code),
      ['UNKNOWN'],
    );
    // The criterion is cited by no running test today, which is what owing it means.
    assert.deepEqual(
      inventory.citations
        .filter(
          (citation) => citation.criterion === 'AC-STAFFADM-25' && citation.standing !== 'SKIPPED',
        )
        .map((citation) => citation.file),
      [],
    );
  });

  // The check is live: removing every citation of one criterion is what makes it fail, for a rider's criterion and for a staff member's.
  it('fails when the citations of a criterion are removed', () => {
    for (const criterion of ['AC-RIDER-01', 'AC-STAFFADM-19']) {
      const without = inventory.citations.filter((citation) => citation.criterion !== criterion);
      assert.deepEqual(
        findCitationProblems(inventory.criteria, without, SLICE_009.owed).map(
          (problem) => problem.code,
        ),
        ['UNCITED'],
        criterion,
      );
    }
  });
});
