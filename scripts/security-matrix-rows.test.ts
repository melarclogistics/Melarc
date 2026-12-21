import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * The rule of standards/security-test-matrix.md section 31.2a: "a row is listed here when a test that runs cites it by its identifier".
 * The rows it lists are read from the table, and each must be cited as `GBT-<row>` in a test file of the repository. A row the section
 * says is owed, and every remark, is written in parentheses: outside them the cell names only the rows that run, comma or semicolon
 * apart, and a range as `B4 to B6`. Anything else outside parentheses is refused, so that prose cannot hide a row from the check.
 */
const root = resolve(import.meta.dirname, '..');

/** The rows the status table lists as running, expanded from their ranges. */
export function rowsThatRun(matrix: string): string[] {
  const rows: string[] = [];
  for (const [heading, closing] of [
    ['### 31.2a', '**Not run here, and why.**'],
    ['### 31.2b', '**Not run, and why (S1.50).**'],
    ['### 31.2c', '**Not run, and why (S8.29).**'],
    ['### 31.2d', '**Not run, and why (S9.32).**'],
    ['### 31.2e', '**Not run, and why (E7).**'],
    ['### 31.2f', '**Not run, and why (E7-2).**'],
  ] as const) {
    const start = matrix.indexOf(heading);
    const end = matrix.indexOf(closing, start);
    // Section 31.2a is the rule's own; 31.2b to 31.2f are the slices' (the repository's matrix is held to having them below).
    if (start < 0 && heading !== '### 31.2a') continue;
    if (start < 0 || end < 0) throw new Error(`section ${heading.slice(4)} is not where it was`);
    rows.push(...rowsOfSection(matrix.slice(start, end)));
  }
  return rows;
}

/** The rows one status table lists (see the rule above). */
function rowsOfSection(section: string): string[] {
  const rows: string[] = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('| ') || line.startsWith('| Family') || line.startsWith('|---')) continue;
    const cell = (line.split('|')[2] ?? '').trim().replace(/\([^)]*\)/g, '');
    for (const part of cell.split(/[,;]/)) {
      const token = part.trim();
      const range = /^([A-Z]+)(\d+) to [A-Z]*(\d+)$/.exec(token);
      if (range !== null) {
        for (let number = Number(range[2]); number <= Number(range[3]); number += 1) {
          rows.push(`${range[1] ?? ''}${String(number)}`);
        }
      } else if (/^[A-Z]+\d+$/.test(token)) {
        rows.push(token);
      } else if (token !== '') {
        throw new Error(
          `section 31.2a: "${token}" is neither a row nor a range; put a remark in parentheses`,
        );
      }
    }
  }
  return rows;
}

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SKIPPED = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'tmp',
  'test-results',
]);

function testText(): string {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (TEST_FILE.test(entry.name) || path.includes(join('e2e', 'harness', 'journeys'))) {
        found.push(readFileSync(path, 'utf8'));
      }
    }
  };
  for (const folder of ['apps', 'e2e', 'scripts', 'packages']) walk(join(root, folder));
  return found.join('\n');
}

describe('the rows the security matrix lists as running (section 31.2a)', () => {
  it('reads ranges, commas and semicolons, and leaves what is in parentheses alone', () => {
    const table = [
      '### 31.2a',
      '| Family| Rows that run| Where| Run|',
      '|---|---|---|---|',
      '| A — x| A1 to A3, A7 (a note, B9)| `a.test.ts`| D|',
      '| C — y| C4, C5 (x); C6 to C8 (y) (C9, a row carrying nothing, is owed)| `b.test.ts`| D|',
      '',
      '**Not run here, and why.**',
    ].join('\n');
    assert.deepEqual(rowsThatRun(table), ['A1', 'A2', 'A3', 'A7', 'C4', 'C5', 'C6', 'C7', 'C8']);
  });

  // Break caught: prose outside parentheses that swallows a row ("D12 . D11" read as one token, so as no row), which the check would not see.
  it('refuses prose outside parentheses', () => {
    const table = [
      '### 31.2a',
      '| A — x| A1, A2 are the rows and A3 is owed| `a.test.ts`| D|',
      '**Not run here, and why.**',
    ].join('\n');
    assert.throws(() => rowsThatRun(table), /neither a row nor a range/);
  });

  // Break caught: a row listed as running that no test cites by its identifier, which reads as a guarantee and proves nothing.
  it('are each cited by a test of the repository by their identifier', () => {
    const rows = rowsThatRun(
      readFileSync(join(root, 'standards', 'security-test-matrix.md'), 'utf8'),
    );
    assert.ok(rows.length > 60, `the table lists ${String(rows.length)} rows`);
    // The slice's table (S1.50) is there and lists the evidence rows 31.2a does not.
    assert.ok(rows.includes('M2') && rows.includes('N5') && rows.includes('N15'), 'section 31.2b');
    // The table of SLICE-008 (S8.29) is there and lists the three control records' rows that 31.2a and 31.2b do not.
    assert.ok(
      rows.includes('C10') && rows.includes('L11') && rows.includes('L17'),
      'section 31.2c',
    );
    // The table of the recipient's side of SLICE-002 (E7) is there and lists the envelope, idempotency and worker rows it cites.
    assert.ok(rows.includes('H1') && rows.includes('I6') && rows.includes('Y8'), 'section 31.2e');
    // The table of the run's side of SLICE-002 (E7-2) is there and lists the rider-assignment and scope-mutation rows the recipient's side does not.
    assert.ok(rows.includes('D4') && rows.includes('D7') && rows.includes('F6'), 'section 31.2f');
    const text = testText();
    const missing = rows.filter((row) => !new RegExp(`GBT-${row}(?![0-9])`).test(text));
    assert.deepEqual(missing, []);
  });
});

/** The test files of the repository by their file name, relative to the root: where a table's cell names a file, this finds it. */
function testFilesNamed(name: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name === name) found.push(path);
    }
  };
  for (const folder of ['apps', 'e2e', 'scripts', 'packages']) walk(join(root, folder));
  return found;
}

describe('the rows of section 31.2d are cited by the files that carry them (S9.32)', () => {
  const matrix = readFileSync(join(root, 'standards', 'security-test-matrix.md'), 'utf8');
  const start = matrix.indexOf('### 31.2d');
  const end = matrix.indexOf('**Not run, and why (S9.32).**', start);
  const section = start < 0 || end < 0 ? '' : matrix.slice(start, end);
  /** Each table line of the section: its rows, and the files its cell names. */
  const lines = section
    .split('\n')
    .filter(
      (line) => line.startsWith('| ') && !line.startsWith('| Family') && !line.startsWith('|---'),
    )
    .map((line) => ({
      rows: rowsOfSection(line),
      files: [...(line.split('|')[3] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''),
    }));

  /** What is wrong with a line of the table: a file that is not one file of the repository, or that does not cite one of the line's rows by its identifier. */
  const problemsOf = (line: { readonly rows: string[]; readonly files: string[] }): string[] => {
    const problems: string[] = [];
    if (line.files.length === 0)
      problems.push(`a row of 31.2d names no file: ${line.rows.join(', ')}`);
    for (const name of line.files) {
      const paths = testFilesNamed(name);
      if (paths.length !== 1) {
        problems.push(`${name} is not one file of the repository`);
        continue;
      }
      const text = readFileSync(paths[0] ?? '', 'utf8');
      for (const row of line.rows) {
        if (!new RegExp(`GBT-${row}(?![0-9])`).test(text)) {
          problems.push(`${name} does not cite GBT-${row}`);
        }
      }
    }
    return problems;
  };

  // Break caught: a section that is not there, or lists a row for the slice that no file of its cell cites: the rule of 31.2a asks that some test cite a row, and this asks that the test named for the slice be the one.
  it('lists the slice’s rows, and each file named for a row cites that row by its identifier', () => {
    assert.ok(section !== '', 'section 31.2d is not where it was');
    assert.deepEqual(
      lines.flatMap((line) => line.rows).toSorted(),
      ['B15', 'U3', 'U5'],
      'the rows the slice claims',
    );
    assert.deepEqual(
      lines.flatMap((line) => problemsOf(line)),
      [],
    );
  });

  // Break caught: a check that reads nothing and so passes (a table whose files cannot be found, a row nobody cites), which the test above would then call green.
  it('fails for a file that does not cite a row, and for a file that is not in the repository', () => {
    assert.deepEqual(
      problemsOf({ rows: ['U9'], files: ['staff-standing-negative-access.db.test.ts'] }),
      ['staff-standing-negative-access.db.test.ts does not cite GBT-U9'],
    );
    assert.deepEqual(problemsOf({ rows: ['U3'], files: ['no-such-file.db.test.ts'] }), [
      'no-such-file.db.test.ts is not one file of the repository',
    ]);
    assert.deepEqual(problemsOf({ rows: ['U3'], files: [] }), ['a row of 31.2d names no file: U3']);
  });
});

describe('the rows of section 31.2e are cited by the files that carry them (E7)', () => {
  const matrix = readFileSync(join(root, 'standards', 'security-test-matrix.md'), 'utf8');
  const start = matrix.indexOf('### 31.2e');
  const end = matrix.indexOf('**Not run, and why (E7).**', start);
  const section = start < 0 || end < 0 ? '' : matrix.slice(start, end);
  const lines = section
    .split('\n')
    .filter(
      (line) => line.startsWith('| ') && !line.startsWith('| Family') && !line.startsWith('|---'),
    )
    .map((line) => ({
      rows: rowsOfSection(line),
      files: [...(line.split('|')[3] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''),
    }));

  /** What is wrong with a line of the table: a file that is not one file of the repository, or that does not cite one of the line's rows by its identifier. */
  const problemsOf = (line: { readonly rows: string[]; readonly files: string[] }): string[] => {
    const problems: string[] = [];
    if (line.files.length === 0)
      problems.push(`a row of 31.2e names no file: ${line.rows.join(', ')}`);
    for (const name of line.files) {
      const paths = testFilesNamed(name);
      if (paths.length !== 1) {
        problems.push(`${name} is not one file of the repository`);
        continue;
      }
      const text = readFileSync(paths[0] ?? '', 'utf8');
      for (const row of line.rows) {
        if (!new RegExp(`GBT-${row}(?![0-9])`).test(text)) {
          problems.push(`${name} does not cite GBT-${row}`);
        }
      }
    }
    return problems;
  };

  // Break caught: a section that is not there, or lists a row for the recipient's side that no file of its cell cites.
  it('lists the recipient’s side rows, and each file named for a row cites that row by its identifier', () => {
    assert.ok(section !== '', 'section 31.2e is not where it was');
    assert.deepEqual(
      [...new Set(lines.flatMap((line) => line.rows))].toSorted(),
      ['GS14', 'H1', 'H2', 'I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'Y5', 'Y8'],
      'the rows the slice claims',
    );
    assert.deepEqual(
      lines.flatMap((line) => problemsOf(line)),
      [],
    );
  });

  // Break caught: a check that reads nothing and so passes (a file that is not there, a row nobody cites).
  it('fails for a file that does not cite a row, and for a file that is not in the repository', () => {
    assert.deepEqual(
      problemsOf({ rows: ['Y9'], files: ['pre-delivery-sms-negative-access.db.test.ts'] }),
      ['pre-delivery-sms-negative-access.db.test.ts does not cite GBT-Y9'],
    );
    assert.deepEqual(problemsOf({ rows: ['H1'], files: ['no-such-file.db.test.ts'] }), [
      'no-such-file.db.test.ts is not one file of the repository',
    ]);
    assert.deepEqual(problemsOf({ rows: ['H1'], files: [] }), ['a row of 31.2e names no file: H1']);
  });
});

describe('the rows of section 31.2f are cited by the files that carry them (E7-2)', () => {
  const matrix = readFileSync(join(root, 'standards', 'security-test-matrix.md'), 'utf8');
  const start = matrix.indexOf('### 31.2f');
  const end = matrix.indexOf('**Not run, and why (E7-2).**', start);
  const section = start < 0 || end < 0 ? '' : matrix.slice(start, end);
  const lines = section
    .split('\n')
    .filter(
      (line) => line.startsWith('| ') && !line.startsWith('| Family') && !line.startsWith('|---'),
    )
    .map((line) => ({
      rows: rowsOfSection(line),
      files: [...(line.split('|')[3] ?? '').matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''),
    }));

  /** What is wrong with a line of the table: a file that is not one file of the repository, or that does not cite one of the line's rows by its identifier. */
  const problemsOf = (line: { readonly rows: string[]; readonly files: string[] }): string[] => {
    const problems: string[] = [];
    if (line.files.length === 0)
      problems.push(`a row of 31.2f names no file: ${line.rows.join(', ')}`);
    for (const name of line.files) {
      const paths = testFilesNamed(name);
      if (paths.length !== 1) {
        problems.push(`${name} is not one file of the repository`);
        continue;
      }
      const text = readFileSync(paths[0] ?? '', 'utf8');
      for (const row of line.rows) {
        if (!new RegExp(`GBT-${row}(?![0-9])`).test(text)) {
          problems.push(`${name} does not cite GBT-${row}`);
        }
      }
    }
    return problems;
  };

  // Break caught: a section that is not there, or lists a row for the run's side that no file of its cell cites.
  it('lists the run’s side rows, and each file named for a row cites that row by its identifier', () => {
    assert.ok(section !== '', 'section 31.2f is not where it was');
    assert.deepEqual(
      [...new Set(lines.flatMap((line) => line.rows))].toSorted(),
      [
        'D4',
        'D5',
        'D7',
        'D8',
        'F4',
        'F6',
        'GS14',
        'H1',
        'H2',
        'I1',
        'I3',
        'I4',
        'I5',
        'I6',
        'Y5',
        'Y8',
      ],
      'the rows the slice claims',
    );
    assert.deepEqual(
      lines.flatMap((line) => problemsOf(line)),
      [],
    );
  });

  // Break caught: a check that reads nothing and so passes (a file that is not there, a row nobody cites).
  it('fails for a file that does not cite a row, and for a file that is not in the repository', () => {
    assert.deepEqual(
      problemsOf({ rows: ['D6'], files: ['delivery-planning-negative-access.db.test.ts'] }),
      ['delivery-planning-negative-access.db.test.ts does not cite GBT-D6'],
    );
    assert.deepEqual(problemsOf({ rows: ['D4'], files: ['no-such-file.db.test.ts'] }), [
      'no-such-file.db.test.ts is not one file of the repository',
    ]);
    assert.deepEqual(problemsOf({ rows: ['D4'], files: [] }), ['a row of 31.2f names no file: D4']);
  });
});
