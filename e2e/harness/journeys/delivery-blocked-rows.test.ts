import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BLOCKED_ROWS,
  QUOTED_DOCUMENTS,
  WALK_CLASSES,
  WALK_CLASSIFICATION,
  annotationTypeOf,
  blockedSummary,
  classOf,
  classificationLines,
  classificationProblems,
  declaredWalks,
  describeBlockedRow,
  describeClassifiedWalk,
  isOneSentence,
  walkStepTitle,
  type QuotedDocument,
  type WalkClassification,
} from './delivery-blocked-rows.ts';

/** The repository's root, from this file (`e2e/harness/journeys/`). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (document: QuotedDocument): string =>
  readFileSync(`${ROOT}${QUOTED_DOCUMENTS[document]}`, 'utf8');

/** Words as a reader meets them: the emphasis marks of the markdown left out, and every run of blanks one space. */
const plain = (text: string): string => text.replaceAll('**', '').replaceAll(/\s+/g, ' ').trim();

/**
 * The row `id` of the acceptance record **in its own lines**: the line of the table that is the row (`| X80 |`, `| N3c **(new)** |`, `| X1 **(amended)** |`), the first one (the walk's own table comes before the sections that
 * refer to it), and the line of the list of the rows' first criteria, proof and walkability that begins with the row (`- **X80** — …`, `- **N3c (new)** — …`), which holds what the record says is walkable today: **the table's lines were rewritten by the
 * generator of the record (Batch 12, E9) and no longer carry that text, so the quotations of `BLOCKED_ROWS` are looked for in both of the row's lines, never in the whole record.** Undefined when the table has no such row.
 */
function rowLine(id: string): string | undefined {
  const lines = read('acceptance').split('\n');
  const row = lines.find((line) => new RegExp(`^\\| ${id}(?![0-9A-Za-z])`).test(line));
  if (row === undefined) return undefined;
  const detail = lines.find((line) => new RegExp(`^- \\*\\*${id}(?![0-9A-Za-z])`).test(line));
  return detail === undefined ? row : `${row}\n${detail}`;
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

  // Break caught: the count the review made (19 declarations, 49 references and 42 distinct walk IDs) and what round 2 took out of it: the ordinary-against-batch declaration (walked by E6.3a: two references) and X29
  // (walked by E6.3b: one), so that a walk that is built leaves the list in the change that builds it and a count that moves without a walk is seen.
  it('counts 18 declarations, 46 references and 41 distinct walk IDs, the review’s counts less the walks round 2 built', () => {
    expect(BLOCKED_ROWS).toHaveLength(18);
    expect(BLOCKED_ROWS.flatMap((row) => row.rows)).toHaveLength(46);
    expect(declared).toHaveLength(41);
    expect(WALK_CLASSIFICATION).toHaveLength(41);
  });

  // Break caught: a walk that is built and still declared (it would be skipped by name in E6.6 while a journey walks it), or one removed from one list and left in the other.
  it('no longer declares or classifies a walk that a journey walks: X29 (E6.3b) and the ordinary-against-batch declaration (E6.3a)', () => {
    expect(declared).not.toContain('X29');
    expect(WALK_CLASSIFICATION.map((each) => each.walk)).not.toContain('X29');
    expect(
      BLOCKED_ROWS.map((row) => row.walk).filter((walk) =>
        walk.startsWith('an ordinary parcel and a future'),
      ),
    ).toEqual([]);
  });

  // Break caught: a walk ID with no class, with two, a class that is none of the classes, no sentence or a sentence of two, and an ID no declaration names.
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
      classificationProblems([one, { ...one, class: 'NEEDS_DECISION' }, entry('X105')], ids),
    ).toEqual(['X66 has 2 classes: NEEDS_FIXTURE, NEEDS_DECISION']);
    expect(
      classificationProblems(
        [
          { ...one, class: 'NEEDS_NOTHING' as unknown as WalkClassification['class'] },
          entry('X105'),
        ],
        ids,
      ),
    ).toEqual(['X66 has the class "NEEDS_NOTHING", which is none of the classes']);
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
    expect(
      classificationProblems(
        [one, entry('X105'), { ...one, walk: 'X999', class: 'NEEDS_FIXTURE' }],
        ids,
      ),
    ).toEqual(['X999 is classified and no walk declares it']);
  });

  it('knows a plain sentence: one full stop, at its end, whatever a code span or a bracket holds', () => {
    expect(isOneSentence('A rule `E6.2b` (D-02-42) is missing.')).toBe(true);
    expect(isOneSentence('A rule is missing. Another is too.')).toBe(false);
    expect(isOneSentence('A rule is missing')).toBe(false);
  });

  // Break caught: the review's examples classified another way: the Senior fixture, the two reason catalogues, the funded cases that wait for the payment slices, the scheduler's legs and the failure the capture provider cannot make;
  // and, since round 2, the checker path (X66: the checker's page carries the sender's consent entry since Batch 12, so nothing but the walk is missing) and the races (proved at the API, never a later slice).
  it('classifies the review’s examples as it named them, and the two classes round 2 changed', () => {
    expect(classOf('X66')).toBe('NEEDS_FIXTURE');
    expect(classOf('X29')).toBeUndefined();
    expect(classOf('X105')).toBe('NEEDS_FIXTURE');
    for (const walk of ['X2', 'X6', 'X44', 'X96'])
      expect(classOf(walk), walk).toBe('NEEDS_DECISION');
    for (const walk of ['X1', 'X20', 'X112', 'X113', 'X62', 'X63', 'X101', 'X102', 'X37', 'X79']) {
      expect(classOf(walk), walk).toBe('NEEDS_LATER_SLICE');
    }
    for (const walk of ['X27', 'X39', 'X43', 'X54', 'X58', 'X100', 'X108']) {
      expect(classOf(walk), walk).toBe('API_LEVEL_RACE');
    }
    for (const walk of ['N3c', 'X80', 'X81', 'X82', 'X70', 'X71', 'X72', 'X31']) {
      expect(classOf(walk), walk).toBe('NEEDS_SCHEDULER_OR_TIME');
    }
    for (const walk of ['X74', 'X111']) expect(classOf(walk), walk).toBe('NEEDS_FAILURE_MADE');
    expect(classOf('X999')).toBeUndefined();
  });

  // Break caught: a walk said to be feasible with no leg, or a leg that is no leg: the one feasible walk names what it is made of, and the legs of X80, X82 and X79 that a journey now walks say which.
  it('names the legs of the walk that can be walked now, and says which journey walks the legs round 2 built', () => {
    const feasible = WALK_CLASSIFICATION.filter((each) => each.class === 'FEASIBLE_NOW');
    // Batch 13, B4: the one walk that was feasible is walked by E6.3c (passed once in the hosted run of 22 December 2026), and what stays of its row is its sender-paying leg, a fixture branch of its own.
    expect(feasible.map((each) => each.walk)).toEqual([]);
    expect(entry('X66').nonWorkingDay).toContain('E6.3a');
    expect(entry('X66').nonWorkingDay).toContain(
      'E6.3c (passed once in the hosted run of 22 December 2026)',
    );
    expect(entry('X66').nonWorkingDay).toContain('recipient’s');
    expect(entry('X66').sentence).toContain('sender pays');
    for (const walk of ['X80', 'X82']) {
      expect(entry(walk).nonWorkingDay, walk).toContain('E6.3a');
    }
    expect(entry('X79').workingDay).toContain('E6.2b');
    expect(entry('X30').workingDay).toContain('E6.3b');
  });

  // Break caught: a race classed as a later slice's (it is proved at the API by the race tests, and no browser walks it), or told in words that do not say so.
  it('says of each race that it is proved at the API by the race tests of E7, not walked in a browser', () => {
    const races = WALK_CLASSIFICATION.filter((each) => each.class === 'API_LEVEL_RACE');
    expect(races.map((each) => each.walk)).toEqual([
      'X27',
      'X39',
      'X43',
      'X54',
      'X58',
      'X100',
      'X108',
    ]);
    for (const race of races) {
      expect(race.sentence, race.walk).toContain(
        'proved at the API by the race tests of E7 (acceptance §3), not walked in a browser',
      );
      expect(race.sentence, race.walk).not.toMatch(/later slice|SLICE-0/i);
    }
  });

  // Break caught: a step of E6.6 that says nothing of its class, or two steps with one title (a report that cannot tell them apart), or a description that leaves out the legs, the criteria or the proof.
  it('titles a skipped step by the ID and its class, and describes it with its sentence, its two legs, its criteria and its proof', () => {
    const titles = WALK_CLASSIFICATION.map(walkStepTitle);
    expect(new Set(titles).size).toBe(titles.length);
    expect(walkStepTitle(entry('X66'))).toBe('X66 (NEEDS_FIXTURE)');
    const described = describeClassifiedWalk(entry('X1'), BLOCKED_ROWS);
    expect(described).toContain('X1 (NEEDS_LATER_SLICE): ');
    expect(described).toContain(entry('X1').sentence);
    expect(described).toContain(`On a day the hub does not work: ${entry('X1').nonWorkingDay}`);
    expect(described).toContain(`On a working day: ${entry('X1').workingDay}`);
    expect(described).toContain('AC-SLICE-002-01');
    expect(described).toContain('proved at the API by delivery-run-approval.db.test.ts');
    // A walk owed to a later slice with no database test says to whom.
    expect(describeClassifiedWalk(entry('X62'), BLOCKED_ROWS)).toContain(
      'owed to SLICE-003 and SLICE-004',
    );
    // A walk in two declarations (X80 is in three) is described from all of them, each criterion once.
    const twice = describeClassifiedWalk(entry('X80'), BLOCKED_ROWS);
    expect(twice.split('AC-SLICE-002-48').length).toBe(2);
  });

  // Break caught: a feasible walk and a race reported as "blocked", which the harness counts apart from passed and from not yet walked.
  it('types the annotation of a skipped step by what stops it: not yet walked, proved at the API, or blocked', () => {
    expect(annotationTypeOf(entry('X66'))).toBe('blocked');
    // No walk is left that nothing but a walk is missing: the class stays, and its step would be a walk to write.
    expect(WALK_CLASSIFICATION.some((each) => annotationTypeOf(each) === 'not-yet-walked')).toBe(
      false,
    );
    expect(annotationTypeOf(entry('X27'))).toBe('proved-at-the-api');
    expect(annotationTypeOf(entry('X2'))).toBe('blocked');
  });

  // Break caught: a class list that is not the nine the owner's instruction names and the one round 2 adds for the races, or a report that leaves one out or counts an ID twice.
  it('has the ten classes, and a line of the report for each', () => {
    expect([...WALK_CLASSES]).toEqual([
      'FEASIBLE_NOW',
      'NEEDS_CHECKER_PATH',
      'NEEDS_FIXTURE',
      'NEEDS_DECISION',
      'NEEDS_SCHEDULER_OR_TIME',
      'NEEDS_CALENDAR',
      'NEEDS_FAILURE_MADE',
      'NEEDS_LATER_SLICE',
      'API_LEVEL_RACE',
      'NEEDS_OPERATION',
    ]);
    const lines = classificationLines(WALK_CLASSIFICATION);
    expect(lines).toHaveLength(10);
    expect(
      lines.map((line) => Number(line.split(': ')[1])).reduce((sum, count) => sum + count, 0),
    ).toBe(41);
    expect(lines).toEqual([
      'FEASIBLE_NOW: 0',
      'NEEDS_CHECKER_PATH: 0',
      'NEEDS_FIXTURE: 9',
      'NEEDS_DECISION: 4',
      'NEEDS_SCHEDULER_OR_TIME: 9',
      'NEEDS_CALENDAR: 0',
      'NEEDS_FAILURE_MADE: 2',
      'NEEDS_LATER_SLICE: 10',
      'API_LEVEL_RACE: 7',
      'NEEDS_OPERATION: 0',
    ]);
  });
});
