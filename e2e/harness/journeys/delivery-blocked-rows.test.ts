import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BLOCKED_ROWS,
  QUOTED_DOCUMENTS,
  blockedSummary,
  describeBlockedRow,
  type QuotedDocument,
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
