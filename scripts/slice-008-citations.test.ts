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
import {
  FIXTURE_CLAUSES,
  FIXTURE_VERIFIED,
  OWED_ELSEWHERE_008,
  SLICE_008,
} from './slice-008-citations.ts';

const root = resolve(import.meta.dirname, '..');
const family = SLICE_008.family;
const cited = (text: string): string[] => [
  ...new Set(citationsIn(text, family).map((found) => found.criterion)),
];

describe('what a citation of SLICE-008 is (S8.28)', () => {
  // Break caught: an identifier of one of the three families not read, or an abbreviated one continued with the wrong prefix.
  it('reads the three families, and an abbreviated identifier continues the prefix of the full one before it', () => {
    assert.deepEqual(cited("it('suspends (AC-VSUSP-01)', () => {})"), ['AC-VSUSP-01']);
    assert.deepEqual(cited('// AC-VENDOR-03: a creator below the tier'), ['AC-VENDOR-03']);
    assert.deepEqual(cited('AC-VLOC-03, -05 and -08'), ['AC-VLOC-03', 'AC-VLOC-05', 'AC-VLOC-08']);
    assert.deepEqual(cited('`AC-VSUSP-04`, `-09` and AC-VENDOR-12'), [
      'AC-VSUSP-04',
      'AC-VSUSP-09',
      'AC-VENDOR-12',
    ]);
    // A range names its two ends and nothing between them, as it does for every slice.
    assert.deepEqual(cited('AC-VSUSP-11 to -13'), ['AC-VSUSP-11', 'AC-VSUSP-13']);
  });

  // Break caught: the identifiers of another slice, or text that only looks like an identifier, read as evidence of this one.
  it('reads nothing of another slice’s identifiers and nothing that is not an identifier', () => {
    assert.deepEqual(cited('AC-SLICE-001-04 and AC-SLICE-001-92, -94'), []);
    assert.deepEqual(cited('AC-VENDOR-ONBOARDING-01 and AC-VSUSP-X'), []);
    assert.deepEqual(cited('AC-VSUSP-'), []);
    assert.deepEqual(citationsIn('AC-VSUSP-04', { prefixes: ['AC-SLICE-001-'] }), []);
  });

  // Break caught: a citation in a skipped test counted as evidence, which the generalisation must not change.
  it('gives a citation the standing of the test that holds it', () => {
    const standing = (text: string): string[] =>
      citationsOfFile('fixture.test.ts', text, {}, family).map((one) => one.standing);
    assert.deepEqual(standing("it('a (AC-VLOC-01)', () => {});"), ['RUNS']);
    assert.deepEqual(standing("it.skip('a (AC-VLOC-01)', () => {});"), ['SKIPPED']);
    assert.deepEqual(
      standing("it.skipIf(process.platform === 'win32')('a (AC-VLOC-01)', () => {});"),
      ['CONDITIONAL'],
    );
  });
});

describe('the repository (S8.28)', () => {
  const inventory = readInventory(root, SLICE_008);

  // Break caught: a criterion of the slice that no running test cites, or a test that cites a criterion the slice does not define.
  it('cites every one of the 44 criteria by a test that runs, but the one that is owed, and cites nothing the slice does not define', () => {
    assert.equal(
      inventory.criteria.length,
      new Set(inventory.criteria).size,
      'a criterion is defined twice',
    );
    assert.equal(inventory.criteria.length, 44);
    assert.deepEqual(inventory.problems, []);
  });

  // The three features state 14, 11 and 19: a family that read none would be a slice with fewer criteria and the same green.
  it('reads 14 criteria of onboarding and the allowance, 11 of the pickup locations and 19 of suspension', () => {
    const count = (prefix: string): number =>
      inventory.criteria.filter((criterion) => criterion.startsWith(prefix)).length;
    assert.deepEqual([count('AC-VENDOR-'), count('AC-VLOC-'), count('AC-VSUSP-')], [14, 11, 19]);
    assert.equal(
      readCriteria(['### `AC-VSUSP-01` — one\n### `AC-SLICE-001-01` — not this slice\n'], family)
        .length,
      1,
    );
  });

  // `AC-VSUSP-17` is the criterion of the return, and the return record is SLICE-006's (D-08-02): it is named as owed and never passed.
  it('names what is owed, and fails when a running test cites it or the list names a criterion nothing defines', () => {
    assert.deepEqual(Object.keys(OWED_ELSEWHERE_008), ['AC-VSUSP-17']);
    const owed: Citation = { criterion: 'AC-VSUSP-17', file: 'x.test.ts', standing: 'RUNS' };
    assert.deepEqual(
      findCitationProblems(inventory.criteria, [...inventory.citations, owed], SLICE_008.owed).map(
        (problem) => problem.code,
      ),
      ['OWED_BUT_CITED'],
    );
    assert.deepEqual(
      findCitationProblems(inventory.criteria, inventory.citations, {
        ...SLICE_008.owed,
        'AC-VSUSP-99': 'nowhere',
      }).map((problem) => problem.code),
      ['UNKNOWN'],
    );
    // The criterion is cited by no running test today, which is what owing it means.
    assert.deepEqual(
      inventory.citations
        .filter(
          (citation) => citation.criterion === 'AC-VSUSP-17' && citation.standing !== 'SKIPPED',
        )
        .map((citation) => citation.file),
      [],
    );
  });

  // The delivered order of `AC-VSUSP-04` is arranged by the test kit (no doorstep completion exists), and the record says so beside the criterion and for which clause; `AC-VSUSP-09` was re-proved on orders the routes made (21 December 2026) and is not named.
  it('names the criteria that are fixture verified, and they are criteria of the slice that tests cite', () => {
    // A clause that stays arranged belongs to a criterion that is fixture verified, and a criterion fixture verified for a clause only is named with it.
    for (const criterion of Object.keys(FIXTURE_CLAUSES)) {
      assert.ok(
        criterion in FIXTURE_VERIFIED,
        `${criterion} has a clause and is not fixture verified`,
      );
    }
    for (const criterion of Object.keys(FIXTURE_VERIFIED)) {
      assert.ok(
        criterion in FIXTURE_CLAUSES,
        `${criterion} is fixture verified for no named clause`,
      );
      assert.ok(inventory.criteria.includes(criterion), `${criterion} is not a criterion`);
      assert.ok(
        inventory.citations.some(
          (citation) => citation.criterion === criterion && citation.standing !== 'SKIPPED',
        ),
        `${criterion} is cited by no running test`,
      );
    }
  });

  // The check is live: removing every citation of one criterion is what makes it fail.
  it('fails when the citations of a criterion are removed', () => {
    const [first] = inventory.criteria;
    assert.ok(first !== undefined);
    const without = inventory.citations.filter((citation) => citation.criterion !== first);
    assert.deepEqual(
      findCitationProblems(inventory.criteria, without, SLICE_008.owed).map(
        (problem) => problem.code,
      ),
      ['UNCITED'],
    );
  });
});
