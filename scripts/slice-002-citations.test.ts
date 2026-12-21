import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

import { kindOf } from './slice-001-acceptance.ts';
import {
  SLICE_002_MODEL,
  buildInventory,
  definitionProblems,
  mentionsOfFile,
  numberOf,
  readDefinitions,
  readInventory002,
  sliceDocumentCounts,
  type Inventory002,
  type Mention,
  type SliceModel,
} from './slice-002-citations.ts';

const root = resolve(import.meta.dirname, '..');
const made: string[] = [];
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

/** A repository on disk, small enough to read: the files given, relative to its root. */
function repository(files: Readonly<Record<string, string>>): string {
  const base = mkdtempSync(join(tmpdir(), 'slice-002-'));
  made.push(base);
  for (const folder of ['apps', 'packages', 'e2e', 'scripts']) mkdirSync(join(base, folder));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), text);
  }
  return base;
}

const heading = (id: number, title = 'A criterion'): string =>
  `### \`AC-SLICE-002-${String(id).padStart(2, '0')}\` — ${title}\n\nGiven a, when b, then c.\n\n`;

const A = 'features/dispatch/a.md';
const SLICE_DOCUMENT = 'delivery/slices/SLICE-002.md';
/** A model over a small repository: one feature, nothing owed, nothing carried unless the test says so. */
const small = (changes: Partial<SliceModel> = {}): SliceModel => ({
  ...SLICE_002_MODEL,
  featureFiles: [A],
  carried: {},
  partlyOwed: {},
  fixtureOnly: {},
  metadataOnly: {},
  ...changes,
});
const sliceDocument = (count: number, total = count): string =>
  `| [a](../../${A})| ${String(count)} — x|\n| **Total**| **${String(total)}**|\n`;

const mention = (criterion: string, file: string, changes: Partial<Mention> = {}): Mention => ({
  criterion,
  file,
  line: 1,
  context: 'title',
  standing: 'RUNS',
  kind: kindOf(file),
  ...changes,
});

const codes = (inventory: Inventory002): string[] =>
  inventory.problems.map((problem) => `${problem.code} ${problem.subject}`);

describe('the definitions are read, never frozen (E9)', () => {
  // Break caught: a definition that is read from the wrong place, so that a duplicate, a definition outside the four features or a heading written otherwise goes unseen.
  it('reads every definition with its file and line, from every Markdown file, and finds a duplicate, a stranger and a malformed heading', () => {
    const base = repository({
      [A]: `${heading(1)}${heading(2)}`,
      'features/other/b.md': heading(2),
      'delivery/notes/c.md': `intro\n${heading(3)}`,
      'delivery/notes/d.md': '## AC-SLICE-002-04 not written as the others\n',
      'node_modules/x/e.md': heading(9),
      'tmp/f.md': heading(8),
    });
    const found = readDefinitions(base, small());
    assert.deepEqual(
      found.definitions.map((one) => `${one.id} ${one.file}:${String(one.line)}`),
      [
        'AC-SLICE-002-01 features/dispatch/a.md:1',
        'AC-SLICE-002-02 features/dispatch/a.md:5',
        'AC-SLICE-002-02 features/other/b.md:1',
        'AC-SLICE-002-03 delivery/notes/c.md:2',
      ],
    );
    assert.deepEqual(
      found.malformed.map((one) => `${one.file}:${String(one.line)}`),
      ['delivery/notes/d.md:1'],
    );
    assert.deepEqual(
      definitionProblems(found, small(), sliceDocument(2, 3)).map((one) => one.code),
      ['DUPLICATE_DEFINITION', 'DEFINED_OUTSIDE', 'DEFINED_OUTSIDE', 'MALFORMED_DEFINITION'],
    );
  });

  // Break caught: a missing number taken for a number that was never used, and a carried identifier that gains a heading taken for a criterion of the slice.
  it('finds a gap in the numbering, and stops when the carried identifier acquires a heading, as a change of ownership', () => {
    const base = repository({ [A]: `${heading(1)}${heading(3)}${heading(4)}` });
    const found = readDefinitions(base, small());
    const carried = {
      'AC-SLICE-002-03': { to: 'SLICE-003', title: 't', feature: A, statement: 's' },
    };
    assert.deepEqual(
      definitionProblems(found, small(), sliceDocument(3)).map(
        (one) => `${one.code} ${one.subject}`,
      ),
      ['NUMBERING_GAP AC-SLICE-002-02'],
    );
    const withCarried = definitionProblems(found, small({ carried }), sliceDocument(3));
    assert.deepEqual(withCarried.map((one) => one.code).toSorted(), [
      'CARRIED_DEFINED',
      'NUMBERING_GAP',
    ]);
    assert.match(
      withCarried.find((one) => one.code === 'CARRIED_DEFINED')?.message ?? '',
      /change of ownership/,
    );
  });

  // Break caught: a total written into the script as a constant, which would go on passing when a criterion is added to a feature or removed from it.
  it('takes the figures a feature must hold from the slice document, and fails when the document is missing', () => {
    const base = repository({ [A]: `${heading(1)}${heading(2)}` });
    const found = readDefinitions(base, small());
    assert.deepEqual(definitionProblems(found, small(), sliceDocument(2)), []);
    assert.deepEqual(
      definitionProblems(found, small(), sliceDocument(5, 5)).map(
        (one) => `${one.code} ${one.subject}`,
      ),
      ['COUNT_MISMATCH a', 'COUNT_MISMATCH total'],
    );
    assert.deepEqual(
      definitionProblems(found, small(), undefined).map((one) => one.code),
      ['COUNT_MISMATCH'],
    );
    const stated = sliceDocumentCounts(sliceDocument(2, 2));
    assert.deepEqual([...stated.perFeature], [['a', 2]]);
    assert.equal(stated.total, 2);
  });

  // The count of this slice, reconciled from the documents: the headings of the four features against the figures of the slice document, the carried one beside them, and the numbering whole.
  it('reconciles the repository: the headings equal the slice document, the carried identifier is stated by its feature and the numbering has no other gap', () => {
    const found = readDefinitions(root);
    const stated = sliceDocumentCounts(
      readFileSync(join(root, SLICE_002_MODEL.sliceDocument), 'utf8'),
    );
    const ids = new Set(found.definitions.map((one) => one.id));
    assert.equal(ids.size, found.definitions.length, 'a criterion is defined twice');
    assert.equal(
      ids.size,
      stated.total,
      'the headings and the slice document disagree on the total',
    );
    for (const [feature, expected] of stated.perFeature) {
      assert.equal(
        found.definitions.filter((one) => one.feature === feature).length,
        expected,
        feature,
      );
    }
    assert.deepEqual(Object.keys(SLICE_002_MODEL.carried), ['AC-SLICE-002-68']);
    assert.equal(
      ids.size + Object.keys(SLICE_002_MODEL.carried).length,
      Math.max(...[...ids].map(numberOf)),
    );
    assert.deepEqual(
      definitionProblems(
        found,
        SLICE_002_MODEL,
        readFileSync(join(root, SLICE_002_MODEL.sliceDocument), 'utf8'),
      ),
      [],
    );
    for (const carried of Object.values(SLICE_002_MODEL.carried)) {
      assert.ok(
        readFileSync(join(root, carried.feature), 'utf8').includes(carried.statement),
        carried.feature,
      );
    }
  });
});

describe('what counts and what is listed apart (E9)', () => {
  const file = 'apps/api/test/database/x.db.test.ts';
  const mentions = (text: string, name = file, journeyRuns = true): string[] =>
    mentionsOfFile(name, text, { journeyRuns }, small()).map(
      (one) => `${one.criterion.slice(-2)} ${one.context} ${one.apart ?? 'counts'}`,
    );

  // Break caught: a skipped test, a test written in a comment, a string that is data and a journey no spec registers counted as evidence, which reads as a guarantee and proves nothing.
  it('counts a title and the comment of a test, and lists apart what is skipped, commented out, data or unregistered', () => {
    const text = [
      "it('runs (AC-SLICE-002-01)', () => {});",
      '// Break caught (AC-SLICE-002-02).',
      "it('has a comment above', () => {});",
      "it.skip('is skipped (AC-SLICE-002-03)', () => {});",
      "// it('was a test (AC-SLICE-002-04)', () => {",
      '//   expect(1).toBe(1);',
      '// });',
      "const row = { criteria: ['AC-SLICE-002-05'] };",
      "describe.each([1])('each %i (AC-SLICE-002-06)', () => { it('x', () => {}); });",
      '',
    ].join('\n');
    assert.deepEqual(mentions(text), [
      '01 title counts',
      '02 comment counts',
      '03 title skipped',
      '04 comment commented-out test',
      '05 data data',
      '06 title counts',
    ]);
    const journey = 'e2e/harness/journeys/idle.ts';
    assert.deepEqual(mentions('// (AC-SLICE-002-07)\nexport const a = 1;\n', journey, false), [
      '07 comment unregistered journey',
    ]);
    assert.deepEqual(mentions('// (AC-SLICE-002-07)\nexport const a = 1;\n', journey, true), [
      '07 comment counts',
    ]);
  });

  // Break caught (Batch 13, F6): a comment that says a journey does NOT walk a criterion, or that another slice owes it, counted as evidence of the criterion (AC-SLICE-002-18 was counted by two journeys that said so).
  it('lists apart a narrative exclusion: what a journey says it does not walk, or that another slice owes, and counts the positive citation beside it', () => {
    const journey = 'e2e/harness/journeys/walks.ts';
    const text = [
      '/**',
      ' * A journey that walks the approval (AC-SLICE-002-01).',
      ' *',
      " * **What it does not walk, and why.** The Rider app's notice and push (none exists: `SLICE-016`, `AC-SLICE-002-18` is owed there); the door (`SLICE-003`).",
      ' */',
      'export const walk = 1;',
    ].join('\n');
    assert.deepEqual(mentions(text, journey, true), [
      '01 comment counts',
      '18 comment narrative exclusion',
    ]);
    // A list of numbers that one clause says are owed is excluded as one clause.
    const list =
      "// What it covers: (`AC-SLICE-002-15` and `-18` are owed there).\nit('x', () => {});\n";
    assert.deepEqual(mentions(list), [
      '15 comment narrative exclusion',
      '18 comment narrative exclusion',
    ]);
  });

  // Break caught (Batch 13, F6): a positive citation lost because another sentence of its comment says that a different half is owed, or a title excluded for the words it contains.
  it('counts a positive citation whose comment says in another sentence that something else is owed, and never reads a title as an exclusion', () => {
    const mixed = [
      '// AC-SLICE-002-10: clause: stop one before stop three. The arrival half is owed to SLICE-003.',
      "it('x', () => {});",
    ].join('\n');
    assert.deepEqual(mentions(mixed), ['10 comment counts']);
    assert.deepEqual(mentions("it('is not walked (AC-SLICE-002-01)', () => {});"), [
      '01 title counts',
    ]);
  });

  // Break caught: a comment that merely says "it" or "test" read as a commented-out test, which would hide a citation that is real.
  it('does not read an ordinary comment as a commented-out test', () => {
    const text =
      "// Break caught (AC-SLICE-002-01): it fails when a test runs.\nit('a', () => {});\n";
    assert.deepEqual(mentions(text), ['01 comment counts']);
  });

  // Break caught: the metadata of the walk (the rows that cannot be walked, and the unit test of that list) counted as proof of the criteria it names.
  it('lists a metadata file apart whatever it holds, and keeps it traceable', () => {
    const named = small({ metadataOnly: { [file]: 'a declaration' } });
    const found = mentionsOfFile(
      file,
      "it('declares (AC-SLICE-002-01)', () => {});\n",
      { journeyRuns: true },
      named,
    );
    assert.deepEqual(
      found.map((one) => [one.criterion, one.file, one.line, one.apart]),
      [['AC-SLICE-002-01', file, 1, 'metadata']],
    );
  });

  // Break caught: a condition that never holds taken for evidence that runs, or a conditional test taken for a plain one.
  it('counts a test that runs only where a condition holds, and fails a criterion that has nothing else', () => {
    const base = repository({
      [A]: heading(1),
      'apps/api/test/database/c.db.test.ts':
        "it.skipIf(process.platform === 'win32')('x (AC-SLICE-002-01)', () => {});\n",
    });
    const inventory = readInventory002(base, small());
    assert.deepEqual(inventory.apart, []);
    assert.equal(inventory.evidence['AC-SLICE-002-01']?.conditionalOnly, true);
    assert.ok(codes(inventory).includes('CONDITIONAL_ONLY AC-SLICE-002-01'));
  });
});

describe('the problems of an inventory (E9)', () => {
  const db = 'apps/api/test/database/x.db.test.ts';
  const facts = (ids: number[], mentions: Mention[], model: SliceModel = small()): Inventory002 =>
    buildInventory(
      {
        definitions: {
          definitions: ids.map((id) => ({
            id: `AC-SLICE-002-${String(id).padStart(2, '0')}`,
            file: A,
            line: id,
            feature: 'a',
            title: `t${String(id)}`,
          })),
          malformed: [],
        },
        mentions,
        unregisteredJourneys: [],
        metadataMentions: {},
        sliceDocument: sliceDocument(ids.length),
      },
      model,
    );

  // Break caught: an unknown identifier read as a typo that harms nobody, a criterion nobody cites passing, and a criterion named only where it counts for nothing passing.
  it('fails a criterion no test names, one named only apart, and a test that names a criterion the slice does not define', () => {
    const inventory = facts(
      [1, 2, 3],
      [
        mention('AC-SLICE-002-02', db, { apart: 'skipped' }),
        mention('AC-SLICE-002-03', db),
        mention('AC-SLICE-002-12', db),
      ],
    );
    assert.deepEqual(codes(inventory), [
      'UNKNOWN AC-SLICE-002-12',
      'UNCITED AC-SLICE-002-01',
      'ONLY_APART AC-SLICE-002-02',
    ]);
  });

  // Break caught: a running test that names a wholly owed criterion, or the carried one, tolerated: the list would be out of date and the claim wrong.
  it('fails a running test that names a wholly owed criterion or the carried one, and does not count a skipped one', () => {
    const model = small({
      owed: { 'AC-SLICE-002-02': 'SLICE-009' },
      carried: { 'AC-SLICE-002-03': { to: 'SLICE-003', title: 't', feature: A, statement: 's' } },
    });
    const running = facts(
      [1, 2],
      [
        mention('AC-SLICE-002-01', db),
        mention('AC-SLICE-002-02', db),
        mention('AC-SLICE-002-03', db),
      ],
      model,
    );
    assert.deepEqual(
      running.problems.filter((one) => one.code === 'OWED_BUT_CITED').map((one) => one.subject),
      ['AC-SLICE-002-02', 'AC-SLICE-002-03'],
    );
    const skipped = facts(
      [1, 2],
      [mention('AC-SLICE-002-01', db), mention('AC-SLICE-002-02', db, { apart: 'skipped' })],
      model,
    );
    assert.deepEqual(skipped.problems, []);
    assert.equal(skipped.standing['AC-SLICE-002-02'], 'owed');
    assert.equal(skipped.standing['AC-SLICE-002-03'], 'carried');
  });

  // Break caught: a criterion with a clause owed elsewhere that is either counted as wholly demonstrated, or, once the one test that proves its other half is gone, still passing.
  it('keeps a criterion with a clause owed elsewhere apart: cited for what is demonstrated, and failing when nothing of it is cited', () => {
    const model = small({
      partlyOwed: {
        'AC-SLICE-002-01': [{ clause: 'the arrival half', to: ['SLICE-003'], where: 'section 4' }],
      },
    });
    const cited = facts(
      [1, 2],
      [mention('AC-SLICE-002-01', db), mention('AC-SLICE-002-02', db)],
      model,
    );
    assert.deepEqual(cited.problems, []);
    assert.deepEqual(
      [cited.standing['AC-SLICE-002-01'], cited.standing['AC-SLICE-002-02']],
      ['cited-partly-owed', 'cited'],
    );
    const without = facts([1, 2], [mention('AC-SLICE-002-02', db)], model);
    assert.deepEqual(codes(without), ['UNCITED AC-SLICE-002-01']);
    assert.deepEqual(
      facts([1], [], small({ partlyOwed: { 'AC-SLICE-002-09': [] } })).problems.map(
        (one) => one.code,
      ),
      ['OWED_UNKNOWN', 'UNCITED'],
    );
  });

  // Break caught: an inventory whose order or content depends on the order the files were read in, so that two runs of the same tree give two records.
  it('gives the same inventory whatever order the mentions come in', () => {
    const list = [
      mention('AC-SLICE-002-02', db, { line: 9 }),
      mention('AC-SLICE-002-01', 'a.test.ts'),
      mention('AC-SLICE-002-01', db),
    ];
    const one = facts([1, 2], list);
    const other = facts([1, 2], list.toReversed());
    assert.equal(JSON.stringify(one), JSON.stringify(other));
    assert.deepEqual(
      one.mentions.map((each) => `${each.criterion.slice(-2)} ${each.file}`),
      ['01 a.test.ts', `01 ${db}`, `02 ${db}`],
    );
  });

  // Break caught: a journey module that names criteria and that nothing registers, which runs nothing and still reads as evidence.
  it('fails a journey module that names a criterion and that no spec registers, and counts only the one a spec reaches', () => {
    const base = repository({
      [A]: `${heading(1)}${heading(2)}`,
      [SLICE_DOCUMENT]: sliceDocument(2),
      'e2e/tests/a.spec.ts': "import { one } from '../harness/journeys/one.ts';\n",
      'e2e/harness/journeys/one.ts': '// walks (AC-SLICE-002-01)\nexport const one = 1;\n',
      'e2e/harness/journeys/idle.ts': '// walks (AC-SLICE-002-02)\nexport const idle = 2;\n',
      // A unit test of the helper imports it, and that is not a spec registering a journey.
      'e2e/harness/journeys/idle.test.ts': "import { idle } from './idle.ts';\n\nvoid idle;\n",
    });
    const inventory = readInventory002(base, small());
    assert.deepEqual(
      inventory.mentions.map((one) => `${one.criterion.slice(-2)} ${one.apart ?? 'counts'}`),
      ['01 counts', '02 unregistered journey'],
    );
    assert.deepEqual(codes(inventory), [
      'ONLY_APART AC-SLICE-002-02',
      'JOURNEY_NOT_REGISTERED e2e/harness/journeys/idle.ts',
    ]);
  });

  // Break caught: a metadata entry that outlives its file, or a file that no longer names a criterion, which would leave the list claiming something nobody can see.
  it('fails a metadata entry whose file is gone or names no criterion', () => {
    const model = small({
      metadataOnly: { 'e2e/harness/journeys/gone.ts': 'x', 'e2e/harness/journeys/empty.ts': 'y' },
    });
    const base = repository({
      [A]: heading(1),
      'e2e/harness/journeys/empty.ts': 'export const a = 1;\n',
    });
    assert.deepEqual(
      readInventory002(base, model)
        .problems.filter((one) => one.code === 'METADATA_STALE')
        .map((one) => one.message),
      [
        'e2e/harness/journeys/empty.ts is listed as metadata and names no criterion: take it off the list',
        'e2e/harness/journeys/gone.ts is listed as metadata and is not there: take it off the list',
      ],
    );
  });
});

describe('the repository (E9)', () => {
  let cached: Inventory002 | undefined;
  const live = (): Inventory002 => (cached ??= readInventory002(root));

  // Break caught: the metadata of the blocked rows counted as the proof of what it says a blocked walk would prove: the only mention of the carried criterion in the tests is there.
  it('lists the mention of the carried criterion in the blocked rows, traceably, and counts nothing for it', () => {
    const inventory = live();
    const carried = inventory.mentions.filter((one) => one.criterion === 'AC-SLICE-002-68');
    assert.ok(
      carried.length > 0,
      'the declaration of the blocked rows names the carried criterion',
    );
    for (const one of carried) {
      assert.equal(one.file, 'e2e/harness/journeys/delivery-blocked-rows.ts');
      assert.equal(one.apart, 'metadata');
      assert.ok(one.line > 0);
    }
    assert.equal(inventory.evidence['AC-SLICE-002-68'], undefined);
    assert.equal(inventory.standing['AC-SLICE-002-68'], 'carried');
    assert.ok(!codes(inventory).some((one) => one.endsWith('AC-SLICE-002-68')));
    for (const file of Object.keys(SLICE_002_MODEL.metadataOnly)) {
      assert.ok(
        inventory.apart.some((one) => one.file === file),
        `${file} is listed apart`,
      );
    }
  });

  // The definitions, the numbering and the totals, as the documents give them: none of the problems of the definitions stands on the tree.
  it('has no problem of definition: no duplicate, no stranger, no gap and every figure the slice document states', () => {
    const definitional = new Set([
      'DUPLICATE_DEFINITION',
      'DEFINED_OUTSIDE',
      'MALFORMED_DEFINITION',
      'NUMBERING_GAP',
      'CARRIED_DEFINED',
      'COUNT_MISMATCH',
      'OWED_UNKNOWN',
      'UNKNOWN',
      'OWED_BUT_CITED',
      'METADATA_STALE',
    ]);
    assert.deepEqual(
      live().problems.filter((one) => definitional.has(one.code)),
      [],
    );
  });

  // The check is live: removing every citation of one criterion is what makes it fail.
  it('fails when the only citation of a criterion is removed', () => {
    const inventory = live();
    const [id] = Object.keys(inventory.evidence);
    assert.ok(id !== undefined);
    const without = buildInventory(
      {
        definitions: readDefinitions(root),
        mentions: inventory.mentions.filter((one) => one.criterion !== id),
        unregisteredJourneys: [],
        metadataMentions: {
          'e2e/harness/journeys/delivery-blocked-rows.ts': 1,
          'e2e/harness/journeys/delivery-blocked-rows.test.ts': 1,
        },
        sliceDocument: readFileSync(join(root, SLICE_002_MODEL.sliceDocument), 'utf8'),
      },
      SLICE_002_MODEL,
    );
    assert.ok(codes(without).includes(`UNCITED ${id}`), `${id} must fail once nothing names it`);
  });

  // Every criterion of the slice that is not owed is cited by a test that counts, or the inventory fails. This is the guard that the record's old paragraph named: it is red while a criterion has no test that names it.
  it('cites every criterion of the slice by a test that counts, or names it as owed', () => {
    assert.deepEqual(
      live().problems.map((one) => `${one.code}: ${one.message}`),
      [],
    );
  });

  // The same tree read twice gives the same inventory, to the byte.
  it('reads the tree twice and gives the same inventory', () => {
    assert.equal(JSON.stringify(readInventory002(root)), JSON.stringify(live()));
  });
});
