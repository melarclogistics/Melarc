import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BLOCKED_ROWS,
  QUOTED_DOCUMENTS,
  WALK_CLASSES,
  WALK_CLASSIFICATION,
  blockedSummary,
  classOf,
  classificationLines,
  classificationProblems,
  declaredWalks,
  describeBlockedRow,
  isOneSentence,
  type QuotedDocument,
  type WalkClassification,
} from './delivery-blocked-rows.ts';

/** The repository's root, from this file (`e2e/harness/journeys/`). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (document: QuotedDocument): string =>
  readFileSync(`${ROOT}${QUOTED_DOCUMENTS[document]}`, 'utf8');

/** Words as a reader meets them: the emphasis marks of the markdown left out, and every run of blanks one space. */
const plain = (text: string): string => text.replaceAll('**', '').replaceAll(/\s+/g, ' ').trim();

/** The line of the acceptance record's table that is the row `id` (`| X80 |`, `| N3c **(new)** |`, `| X1 **(amended)** |`), the first one: the walk's own table comes before the sections that refer to a row again. */
function rowLine(id: string): string | undefined {
  const start = new RegExp(`^\\| ${id}(?![0-9A-Za-z])`);
  return read('acceptance')
    .split('\n')
    .find((line) => start.test(line));
}

describe('the rows E6 declares blocked', () => {
  // Break caught: a row named that the acceptance record does not have (a typo, or a row that was renumbered), so that a journey would declare blocked a walk nobody can find.
  it('names only rows of the acceptance record', () => {
    for (const row of BLOCKED_ROWS) {
      expect(row.rows.length, `${row.walk} names no row`).toBeGreaterThan(0);
      for (const id of row.rows) {
        expect(rowLine(id), `${id} is a row of the acceptance record`).toBeDefined();
      }
    }
  });

  // Break caught: a criterion that does not exist (the slice has `AC-SLICE-002-01` to `-74`), cited as what a blocked walk would prove.
  it('cites only criteria the acceptance record defines', () => {
    const record = read('acceptance');
    for (const row of BLOCKED_ROWS) {
      expect(row.criteria.length, `${row.walk} cites no criterion`).toBeGreaterThan(0);
      for (const criterion of row.criteria) {
        expect(criterion, `${criterion} has its identifier's shape`).toMatch(
          /^AC-SLICE-002-\d{2}$/,
        );
        expect(
          record.includes(`\`${criterion}\``),
          `${criterion} is a criterion of the acceptance record`,
        ).toBe(true);
      }
    }
  });

  // Break caught: a database test named that does not exist (renamed, or never written), so that "proved at the API by" would be a sentence and not a fact; a row with no proof and no one it is owed to.
  it('names database tests that exist, or says who the proof is owed to', () => {
    for (const row of BLOCKED_ROWS) {
      if (row.proof.length === 0) {
        expect(row.owedTo, `${row.walk}: no proof, so it is owed to someone`).toBeDefined();
      }
      for (const file of row.proof) {
        expect(
          existsSync(`${ROOT}apps/api/test/database/${file}`),
          `apps/api/test/database/${file} is a test of the API`,
        ).toBe(true);
      }
    }
  });

  // Break caught: a quotation that is not the record's words (the reason a walk is blocked, put in the record's mouth), or one the record has since changed: the walk's reason is the record's, and when the record is
  // rewritten the quotation is read again, never left standing.
  it('quotes the record’s own words, in the row it names', () => {
    for (const row of BLOCKED_ROWS) {
      expect(row.quotations.length, `${row.walk} quotes nothing`).toBeGreaterThan(0);
      for (const quotation of row.quotations) {
        const words = plain(quotation.text);
        const where =
          quotation.row === undefined
            ? plain(read(quotation.in))
            : plain(rowLine(quotation.row) ?? '');
        expect(
          where.includes(words),
          `"${words}" is in ${quotation.row === undefined ? QUOTED_DOCUMENTS[quotation.in] : `row ${quotation.row} of the acceptance record`}`,
        ).toBe(true);
      }
    }
  });

  // Break caught: a step with no title or no reason (a skipped step that says nothing is no declaration), and a list that is the same row twice.
  it('says for each walk what it would be and what is missing, and declares no walk twice', () => {
    const walks = new Set<string>();
    for (const row of BLOCKED_ROWS) {
      expect(row.walk.trim().length, 'a walk is described').toBeGreaterThan(20);
      expect(row.missing.trim().length, `${row.walk}: what is missing is said`).toBeGreaterThan(60);
      expect(walks.has(row.walk), `${row.walk} is declared once`).toBe(false);
      walks.add(row.walk);
    }
  });

  it('describes a row for the report of its step, and sums the list up in one line', () => {
    const [first] = BLOCKED_ROWS;
    if (first === undefined) throw new Error('the list is not empty');
    expect(describeBlockedRow(first)).toContain(first.rows.join(', '));
    expect(describeBlockedRow(first)).toContain(first.criteria.join(', '));
    expect(describeBlockedRow(first)).toContain(first.proof.join(', '));
    expect(
      describeBlockedRow({ ...first, proof: [], owedTo: 'SLICE-003' }),
      'a row with no database test says who it is owed to',
    ).toContain('owed to SLICE-003');
    const summary = blockedSummary(BLOCKED_ROWS);
    expect(summary).toMatch(/^\d+ walks of \d+ rows of the acceptance record are blocked/);
    expect(summary).toContain('none is passed');
    expect(summary).toContain('X80');
  });
});

describe('the walk IDs, each with one class (the review of Batch 11, finding H: E6.6 by walk ID)', () => {
  const declared = declaredWalks(BLOCKED_ROWS);
  const entry = (walk: string): WalkClassification => {
    const found = WALK_CLASSIFICATION.find((each) => each.walk === walk);
    if (found === undefined) throw new Error(`${walk} is not classified`);
    return found;
  };

  // Break caught: the count the review made, read from the data and not repeated from it (19 declarations, 49 references and 42 distinct walk IDs).
  it('counts 19 declarations, 49 references and 42 distinct walk IDs, as the review did', () => {
    expect(BLOCKED_ROWS).toHaveLength(19);
    expect(BLOCKED_ROWS.flatMap((row) => row.rows)).toHaveLength(49);
    expect(declared).toHaveLength(42);
    expect(WALK_CLASSIFICATION).toHaveLength(42);
  });

  // Break caught: a walk ID with no class, with two, a class that is none of the nine, no sentence or a sentence of two, and an ID no declaration names.
  it('gives every walk ID one class and one plain sentence, and classifies no ID that no declaration names', () => {
    expect(classificationProblems(WALK_CLASSIFICATION, declared)).toEqual([]);
    expect([...new Set(WALK_CLASSIFICATION.map((each) => each.walk))]).toHaveLength(
      WALK_CLASSIFICATION.length,
    );
  });

  // Break caught: the guard above passing for data it should refuse (each failure it names is made here, and each is found).
  it('finds an ID with no class, with two, with an unknown class, no sentence, two sentences, no legs, a feasible walk with no leg and an ID nobody declares', () => {
    const one = entry('X66');
    const ids = ['X66', 'X105'];
    expect(classificationProblems([one], ids)).toEqual(['X105 has no class']);
    expect(
      classificationProblems([one, { ...one, class: 'NEEDS_FIXTURE' }, entry('X105')], ids),
    ).toEqual(['X66 has 2 classes: NEEDS_CHECKER_PATH, NEEDS_FIXTURE']);
    expect(
      classificationProblems(
        [
          { ...one, class: 'NEEDS_NOTHING' as unknown as WalkClassification['class'] },
          entry('X105'),
        ],
        ids,
      ),
    ).toEqual(['X66 has the class "NEEDS_NOTHING", which is none of the nine']);
    expect(classificationProblems([{ ...one, sentence: '' }, entry('X105')], ids)).toEqual([
      'X66 has no sentence of its own that says what is missing in one plain sentence',
    ]);
    expect(
      classificationProblems(
        [
          { ...one, sentence: 'The checker is missing. The consent is missing too.' },
          entry('X105'),
        ],
        ids,
      ),
    ).toEqual(['X66 has no sentence of its own that says what is missing in one plain sentence']);
    expect(classificationProblems([{ ...one, workingDay: ' ' }, entry('X105')], ids)).toEqual([
      'X66 does not say its legs (`none` where it has none)',
    ]);
    expect(
      classificationProblems(
        [
          { ...one, class: 'FEASIBLE_NOW', nonWorkingDay: 'none', workingDay: 'none: nothing' },
          entry('X105'),
        ],
        ids,
      ),
    ).toEqual(['X66 is feasible now and names no leg that can be walked']);
    expect(classificationProblems([one, entry('X105'), entry('X29')], ids)).toEqual([
      'X29 is classified and no walk declares it',
    ]);
  });

  it('knows a plain sentence: one full stop, at its end, whatever a code span or a bracket holds', () => {
    expect(isOneSentence('A rule `E6.2b` (D-02-42) is missing.')).toBe(true);
    expect(isOneSentence('A rule is missing. Another is too.')).toBe(false);
    expect(isOneSentence('A rule is missing')).toBe(false);
  });

  // Break caught: the review's examples classified another way: the checker path, the Senior fixture, the two reason catalogues, the funded cases that wait for the payment slices, the scheduler's legs and the failure the capture provider cannot make.
  it('classifies the review’s examples as it named them', () => {
    expect(classOf('X66')).toBe('NEEDS_CHECKER_PATH');
    expect(classOf('X105')).toBe('NEEDS_FIXTURE');
    for (const walk of ['X2', 'X6', 'X44', 'X96'])
      expect(classOf(walk), walk).toBe('NEEDS_DECISION');
    for (const walk of ['X1', 'X20', 'X112', 'X113']) {
      expect(classOf(walk), walk).toBe('NEEDS_LATER_SLICE');
    }
    for (const walk of ['N3c', 'X80', 'X81', 'X82', 'X70', 'X71', 'X72', 'X31']) {
      expect(classOf(walk), walk).toBe('NEEDS_SCHEDULER_OR_TIME');
    }
    for (const walk of ['X74', 'X111']) expect(classOf(walk), walk).toBe('NEEDS_FAILURE_MADE');
    expect(classOf('X999')).toBeUndefined();
  });

  // Break caught: a walk said to be feasible with no leg, or a leg that is no leg: the one feasible walk names what it is made of on a day the hub does not work and on one it does, and the future corridor parcel's step is told apart from its scheduler.
  it('names the legs of the walk that can be walked now, and the future corridor parcel’s step apart from its scheduler', () => {
    const feasible = WALK_CLASSIFICATION.filter((each) => each.class === 'FEASIBLE_NOW');
    expect(feasible.map((each) => each.walk)).toEqual(['X29']);
    expect(entry('X29').nonWorkingDay).toContain('held parcels page');
    expect(entry('X29').workingDay).toContain('rider’s own calls');
    for (const walk of ['X80', 'X82']) {
      expect(entry(walk).nonWorkingDay, walk).toContain('batch');
      expect(entry(walk).nonWorkingDay, walk).toContain('no rider');
    }
  });

  // Break caught: a class list that is not the nine the owner's instruction names, or a report that leaves one out.
  it('has the nine classes, and a line of the report for each', () => {
    expect([...WALK_CLASSES]).toEqual([
      'FEASIBLE_NOW',
      'NEEDS_CHECKER_PATH',
      'NEEDS_FIXTURE',
      'NEEDS_DECISION',
      'NEEDS_SCHEDULER_OR_TIME',
      'NEEDS_CALENDAR',
      'NEEDS_FAILURE_MADE',
      'NEEDS_LATER_SLICE',
      'NEEDS_OPERATION',
    ]);
    const lines = classificationLines(WALK_CLASSIFICATION);
    expect(lines).toHaveLength(9);
    expect(
      lines.map((line) => Number(line.split(': ')[1])).reduce((sum, count) => sum + count, 0),
    ).toBe(42);
    expect(lines).toContain('NEEDS_CALENDAR: 0');
  });
});
