import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  RECORD,
  REGION_SPECS,
  begin,
  compareLabels,
  end,
  foldRecord,
  linksOfCell,
  readFacts,
  reconcile,
  regenerateFrom,
  tablesOf,
  walkRowsOf,
  wordsOutsideLinks,
  type Facts,
} from './slice-002-acceptance.ts';
import {
  SLICE_002_MODEL,
  buildInventory,
  type Mention,
  type SliceModel,
} from './slice-002-citations.ts';

const root = resolve(import.meta.dirname, '..');
const FILES = SLICE_002_MODEL.featureFiles;
const DISPATCH = 'features/dispatch/atomic-dispatch.md';
const db = 'apps/api/test/database/x.db.test.ts';
const journey = 'e2e/harness/journeys/j.ts';
const spec = 'apps/ops-web/test/browser/x.spec.ts';

const model: SliceModel = {
  ...SLICE_002_MODEL,
  owed: {},
  carried: {
    'AC-SLICE-002-06': {
      to: 'SLICE-003',
      title: 'a carried criterion',
      feature: DISPATCH,
      statement: 's',
    },
  },
  partlyOwed: {
    'AC-SLICE-002-02': [{ clause: 'the arrival half', to: ['SLICE-003'], where: 'section 4' }],
  },
  fixtureOnly: { 'AC-SLICE-002-03': 'the state is arranged' },
  metadataOnly: {},
};

const mention = (criterion: string, file: string, changes: Partial<Mention> = {}): Mention => ({
  criterion,
  file,
  line: 1,
  context: 'title',
  standing: 'RUNS',
  kind: file.startsWith('e2e/')
    ? 'journey'
    : file.includes('/test/database/')
      ? 'database'
      : file.startsWith('apps/ops-web/test/')
        ? 'browser'
        : 'unit',
  ...changes,
});

/** The facts of a small repository: six criteria in the four features, one carried, one partly owed, one fixture verified, one named only by a journey no spec registers. */
function facts(mentions: readonly Mention[] = [], registry: readonly string[] = ['E6.0']): Facts {
  const define = (
    n: number,
    file: string,
  ): { id: string; file: string; line: number; feature: string; title: string } => ({
    id: `AC-SLICE-002-0${String(n)}`,
    file,
    line: n,
    feature: file.replace(/^.*\//, '').replace(/\.md$/, ''),
    title: `title ${String(n)}`,
  });
  const inventory = buildInventory(
    {
      definitions: {
        definitions: [
          define(1, FILES[0] ?? ''),
          define(2, FILES[0] ?? ''),
          define(3, FILES[0] ?? ''),
          define(4, FILES[1] ?? ''),
          define(5, FILES[2] ?? ''),
          define(7, FILES[3] ?? ''),
        ],
        malformed: [],
      },
      mentions,
      unregisteredJourneys: [],
      metadataMentions: {},
      sliceDocument: undefined,
    },
    model,
  );
  return { inventory, registry };
}

const MENTIONS = [
  mention('AC-SLICE-002-01', db),
  mention('AC-SLICE-002-02', db),
  mention('AC-SLICE-002-02', journey),
  mention('AC-SLICE-002-03', journey, { standing: 'SKIPPED', apart: 'unregistered journey' }),
  mention('AC-SLICE-002-05', spec),
];

const WALK_HEADER =
  '| Row| The path| Criteria, and where each runs| Result (the owner writes it)|\n|---|---|---|---|';
const CRITERIA_HEAD =
  '| AC| Feature| Criterion| Standing| In the walk| Evidence that runs (files)| Fixture only| Listed apart| Hosted CI|\n|---|---|---|---|---|---|---|---|---|';
const JOURNEY_HEADER =
  '| Journey| What it asserts| Written| Executed| Result|\n|---|---|---|---|---|';
const STATUS = '**Status: walked in part on 20 December 2026 and not signed.**';
const SIGNATURE = '**Signature of the record:** *not signed.* Name and date are the owner’s.';

/** A record with every region of the generator, each holding the body given or an empty table. */
function record(
  bodies: Readonly<Record<string, string>> = {},
  section4 = 'AC-SLICE-002-06 and -02 are owed elsewhere.',
): string {
  const parts = REGION_SPECS.flatMap((one) => {
    const fallback =
      one.kind === 'walk'
        ? WALK_HEADER
        : one.kind === 'journeys'
          ? JOURNEY_HEADER
          : one.kind === 'criteria'
            ? CRITERIA_HEAD
            : 'old summary';
    return [
      `## ${one.name}`,
      '',
      begin(one.name),
      '',
      bodies[one.name] ?? fallback,
      '',
      end(one.name),
      '',
    ];
  });
  return [
    '# A record',
    '',
    STATUS,
    '',
    ...parts,
    '## 4. What is not claimed',
    '',
    section4,
    '',
    SIGNATURE,
    '',
  ].join('\n');
}

/** The text of a record outside its regions: what the generator must never touch. */
function outside(text: string): string {
  let result = text;
  for (const one of REGION_SPECS) {
    const from = result.indexOf(begin(one.name));
    const to = result.indexOf(end(one.name)) + end(one.name).length;
    result = `${result.slice(0, from)}${result.slice(to)}`;
  }
  return result;
}

const regionOf = (text: string, name: string): string => {
  const from = text.indexOf(begin(name)) + begin(name).length;
  return text.slice(from, text.indexOf(end(name)));
};
const rowsOf = (text: string, name: string): string[][] =>
  tablesOf(regionOf(text, name))[0]?.rows ?? [];

const WALK_ROWS = [
  '| X10| ten| `AC-SLICE-002-01`, `-05`| |',
  '| S1| one| `AC-SLICE-002-04`| owner: walked, passed|',
  '| N3b **(new)**| three b| `AC-SLICE-002-02`; `AC-SLICE-002-99`| |',
  '| N3| three| `AC-SLICE-002-06`| |',
  '| X2| two| | |',
].join('\n');

describe('the walk is made from the repository (E9)', () => {
  // Break caught: a row whose criteria are written once and go stale, or whose place in the table follows the order a person happened to type it in.
  it('makes the criteria of each row and where each runs, in the stable order of the rows', () => {
    const made = regenerateFrom(
      facts(MENTIONS),
      record({ 'walk-smoke': `${WALK_HEADER}\n${WALK_ROWS}` }),
    );
    assert.deepEqual(
      rowsOf(made, 'walk-smoke').map((cells) => [cells[0], cells[2]]),
      [
        ['S1', '`AC-SLICE-002-04` (NOT CITED)'],
        ['N3', '`AC-SLICE-002-06` (carried to SLICE-003)'],
        [
          'N3b **(new)**',
          '`AC-SLICE-002-02` (database, journey (registered); partly owed); `AC-SLICE-002-99` (UNKNOWN)',
        ],
        ['X2', '—'],
        ['X10', '`AC-SLICE-002-01` (database); `AC-SLICE-002-05` (stand-in browser)'],
      ],
    );
  });

  // Break caught: a generator that writes a result of its own, which would sign a row for the owner, or says that something passed because a test is registered.
  it('writes no result and no word of success, and says that no hosted run has been recorded', () => {
    const made = regenerateFrom(
      facts(MENTIONS),
      record({
        'walk-smoke': `${WALK_HEADER}\n| S1| one| \`AC-SLICE-002-01\`| |\n| S2| two| \`AC-SLICE-002-02\`| |`,
      }),
    );
    const regions = REGION_SPECS.map((one) => regionOf(made, one.name)).join('\n');
    assert.equal(
      /.{0,30}(?:pass|succe).{0,30}/i.exec(regions)?.[0],
      undefined,
      'a made region says that something passed',
    );
    assert.deepEqual(
      rowsOf(made, 'walk-smoke').map((cells) => cells[3]),
      ['', ''],
    );
    for (const name of [
      'criteria-confirmation',
      'criteria-run-build',
      'criteria-dispatch',
      'criteria-pickup',
    ]) {
      for (const cells of rowsOf(made, name))
        assert.equal(cells.at(-1), 'not run', `${name}: ${cells[0] ?? ''}`);
    }
    assert.match(regionOf(made, 'summary'), /Hosted CI: not run\*\* for any criterion/);
  });

  // Break caught: a regeneration that erases what the owner wrote: a result, the executed and the result of a journey, the hosted run of a criterion, the status line and the signature.
  it('keeps what the owner wrote, byte for byte: a result, a journey’s run, a hosted run, the status and the signature', () => {
    const bodies = {
      'walk-smoke': `${WALK_HEADER}\n| S1| one| \`AC-SLICE-002-01\`| Walked on 21 December: exactly as written, “quoted” and signed.|`,
      journeys: `${JOURNEY_HEADER}\n| E6.0| asserts it| yes| yes, 26 s| **Passed**|\n| E6.4a, E6.4b| asserts them| yes| skipped| Not run|`,
      'criteria-confirmation': `${CRITERIA_HEAD}\n| \`AC-SLICE-002-01\`| a| b| c| d| e| f| g| run 12345 recorded by the owner|`,
    };
    const text = record(bodies);
    const made = regenerateFrom(facts(MENTIONS), text);
    assert.equal(outside(made), outside(text));
    assert.ok(made.includes(STATUS) && made.includes(SIGNATURE));
    assert.deepEqual(
      rowsOf(made, 'walk-smoke').map((cells) => cells[3]),
      ['Walked on 21 December: exactly as written, “quoted” and signed.'],
    );
    assert.deepEqual(
      rowsOf(made, 'journeys').map((cells) => [cells[0], cells[3], cells[4]]),
      [
        ['E6.0', 'yes, 26 s', '**Passed**'],
        ['E6.4a, E6.4b', 'skipped', 'Not run'],
      ],
    );
    const confirmation = rowsOf(made, 'criteria-confirmation');
    assert.deepEqual(
      confirmation.map((cells) => [cells[0], cells.at(-1)]),
      [
        ['`AC-SLICE-002-01`', 'run 12345 recorded by the owner'],
        ['`AC-SLICE-002-02`', 'not run'],
        ['`AC-SLICE-002-03`', 'not run'],
      ],
    );
  });

  // Break caught: a regeneration that is not a fixed point, so that every run of it changes the record and a check of it can never pass.
  it('is deterministic and a second regeneration changes nothing', () => {
    const text = record({ 'walk-smoke': `${WALK_HEADER}\n${WALK_ROWS}` });
    const once = regenerateFrom(facts(MENTIONS), text);
    assert.equal(regenerateFrom(facts(MENTIONS), once), once);
    assert.equal(regenerateFrom(facts([...MENTIONS].reverse()), text), once);
  });

  // Break caught: a marker missing, repeated or out of order, which a regeneration would neither fill nor notice.
  it('refuses a record whose marker is missing, repeated, out of order or overlapping, and names the region', () => {
    const text = record();
    const f = facts(MENTIONS);
    assert.throws(() => regenerateFrom(f, text.replace(end('journeys'), '')), /"journeys"/);
    assert.throws(() => regenerateFrom(f, text.replace(begin('summary'), '')), /"summary"/);
    assert.throws(
      () => regenerateFrom(f, `${text}\n${begin('summary')}\n`),
      /"summary" more than once/,
    );
    assert.throws(
      () => regenerateFrom(f, `${text}\n${end('walk-audit')}\n`),
      /"walk-audit" more than once/,
    );
    const swapped = text
      .replace(begin('walk-normal'), '#B#')
      .replace(end('walk-normal'), begin('walk-normal'))
      .replace('#B#', end('walk-normal'));
    assert.throws(() => regenerateFrom(f, swapped), /"walk-normal" ends before it begins/);
    const overlapping = text
      .replace(end('walk-smoke'), '')
      .replace(begin('walk-normal'), `${begin('walk-normal')}\n${end('walk-smoke')}`);
    assert.throws(() => regenerateFrom(f, overlapping), /overlap/);
  });

  // Break caught: a made cell that silently drops the words a person put in it, or a table of the old kind that is rewritten with its columns cut.
  it('refuses a cell that holds words it would erase, and a table that still has the columns of the hand-kept record', () => {
    const f = facts(MENTIONS);
    assert.throws(
      () =>
        regenerateFrom(
          f,
          record({
            'walk-smoke': `${WALK_HEADER}\n| X2| two| a note about \`AC-SLICE-002-01\`| |`,
          }),
        ),
      /X2 of "walk-smoke".*would be erased/,
    );
    assert.throws(
      () =>
        regenerateFrom(
          f,
          record({
            'walk-smoke':
              '| Row| The path| Criteria| Needs| Task| Result|\n|---|---|---|---|---|---|\n| X2| two| `AC-SLICE-002-01`| a| b| |',
          }),
        ),
      /run --fold first/,
    );
    assert.throws(
      () =>
        regenerateFrom(
          f,
          record({ 'walk-smoke': `${WALK_HEADER}\n| X2| a| \`AC-SLICE-002-01\`| |\n| X2| b| | |` }),
        ),
      /X2 twice/,
    );
    assert.throws(
      () => regenerateFrom(f, record({ 'walk-smoke': 'no table at all' })),
      /holds no table/,
    );
  });

  it('reads the criteria a cell names, in full or abbreviated, once each, and orders the rows of the walk', () => {
    assert.deepEqual(
      linksOfCell(
        '`AC-SLICE-002-49`, `-50`; `-01` (that no call is needed to plan); `AC-SLICE-002-49`',
      ),
      ['AC-SLICE-002-49', 'AC-SLICE-002-50', 'AC-SLICE-002-01'],
    );
    assert.deepEqual(linksOfCell('*carried to `SLICE-003`* and AC-SLICE-003-24'), []);
    assert.equal(
      wordsOutsideLinks('`AC-SLICE-002-01` (database, journey (registered)); `-02` (owed); —'),
      '',
    );
    assert.notEqual(wordsOutsideLinks('`AC-SLICE-002-01` and more'), '');
    assert.deepEqual(['X10', 'N3c', 'X2', 'S2', 'N3', 'N3b', 'S1', 'N10'].toSorted(compareLabels), [
      'S1',
      'S2',
      'N3',
      'N3b',
      'N3c',
      'N10',
      'X2',
      'X10',
    ]);
  });
});

describe('the criteria, the journeys and the summary are made from the repository (E9)', () => {
  const made = (
    mentions: readonly Mention[],
    bodies: Readonly<Record<string, string>> = {},
    registry?: readonly string[],
  ): string =>
    regenerateFrom(
      facts(mentions, registry),
      record({ 'walk-smoke': `${WALK_HEADER}\n${WALK_ROWS}`, ...bodies }),
    );
  const row = (text: string, region: string, id: string): string[] =>
    rowsOf(text, region).find((cells) => cells[0] === `\`${id}\``) ?? [];

  // Break caught: a criterion with a clause owed to another slice counted as wholly cited, or as wholly owed, or the carried one counted among the 73.
  it('keeps the standings apart: cited, cited with a clause owed elsewhere, not cited, carried, and each row in its feature in the order of the numbers', () => {
    const text = made(MENTIONS);
    assert.deepEqual(row(text, 'criteria-confirmation', 'AC-SLICE-002-01').slice(0, 6), [
      '`AC-SLICE-002-01`',
      'recipient-confirmation',
      'title 1',
      'cited',
      'X10',
      'database 1',
    ]);
    assert.deepEqual(row(text, 'criteria-confirmation', 'AC-SLICE-002-02').slice(3, 6), [
      'cited; partly owed: the arrival half (SLICE-003)',
      'N3b',
      'database 1, journey (registered) 1',
    ]);
    assert.equal(row(text, 'criteria-run-build', 'AC-SLICE-002-04')[3], '**NOT CITED**');
    assert.deepEqual(
      rowsOf(text, 'criteria-dispatch').map((cells) => [cells[0], cells[2], cells[3]]),
      [
        ['`AC-SLICE-002-05`', 'title 5', 'cited'],
        ['`AC-SLICE-002-06`', 'a carried criterion', 'carried to SLICE-003'],
      ],
    );
    assert.equal(row(text, 'criteria-pickup', 'AC-SLICE-002-07')[3], '**NOT CITED**');
  });

  // Break caught: a criterion left cited after the only test that names it is gone, or one named only by a journey no spec registers counted as evidence.
  it('shows a criterion as not cited once its only citation is gone, and a journey that no spec registers as listed apart and never as evidence', () => {
    const cited = row(made(MENTIONS), 'criteria-confirmation', 'AC-SLICE-002-01');
    assert.equal(cited[3], 'cited');
    const without = row(
      made(MENTIONS.filter((one) => one.criterion !== 'AC-SLICE-002-01')),
      'criteria-confirmation',
      'AC-SLICE-002-01',
    );
    assert.deepEqual([without[3], without[5]], ['**NOT CITED**', '—']);
    const partly = row(
      made(MENTIONS.filter((one) => one.criterion !== 'AC-SLICE-002-02')),
      'criteria-confirmation',
      'AC-SLICE-002-02',
    );
    assert.equal(partly[3], '**NOT CITED**; partly owed: the arrival half (SLICE-003)');
    const skipped = row(made(MENTIONS), 'criteria-confirmation', 'AC-SLICE-002-03');
    assert.deepEqual(
      [skipped[3], skipped[5], skipped[6], skipped[7]],
      ['**NOT CITED**', '—', 'the state is arranged', 'unregistered journey 1'],
    );
  });

  // Break caught: a journey that the record lists and the harness does not, or the other way round, passed over; and a column of results that the generator fills.
  it('marks a journey written from the harness’s list, and writes neither a run nor a result', () => {
    const body = `${JOURNEY_HEADER}\n| E6.0| a| old| | |\n| E6.1a, E6.1b| b| old| | |\n| E6.9| c| old| | |`;
    const text = made(MENTIONS, { journeys: body }, ['E6.0', 'E6.1a']);
    assert.deepEqual(
      rowsOf(text, 'journeys').map((cells) => [cells[0], cells[2], cells[3], cells[4]]),
      [
        ['E6.0', 'yes (registered)', '', ''],
        ['E6.1a, E6.1b', 'partly (not all in the list)', '', ''],
        ['E6.9', 'no (not in the list)', '', ''],
      ],
    );
  });

  it('counts what the repository gives, and does not state the old figures', () => {
    const summary = regionOf(made(MENTIONS), 'summary');
    assert.match(
      summary,
      /^\n\n\*\*7 identifiers: 6 defined by the headings of the four features \(recipient-confirmation 3, delivery-run-build 1, atomic-dispatch 1, pickup-manifest 1\) and 1 carried/,
    );
    assert.match(
      summary,
      /\*\*3 are cited by a test that runs\*\*, 1 of them with a clause owed to another slice \(`-02`\); \*\*0 are wholly owed\*\*; \*\*3 are cited by no test that counts\*\* \(`-03`, `-04`, `-07`\)/,
    );
    assert.match(
      summary,
      /Listed apart, counted for nothing\*\* \(1 mentions\): unregistered journey 1/,
    );
    assert.ok(!/36|37|built/i.test(summary));
  });

  // Break caught: a walk row that names a criterion no feature defines, a journey missing from either list, or an owed criterion that section 4 does not name.
  it('reports a row that names an unknown criterion, a journey missing from either list and an owed criterion section 4 leaves out', () => {
    const text = record(
      {
        'walk-smoke': `${WALK_HEADER}\n${WALK_ROWS}`,
        journeys: `${JOURNEY_HEADER}\n| E6.0| a| yes| | |\n| E6.9| b| yes| | |`,
      },
      'Nothing here names the owed ones.',
    );
    assert.deepEqual(reconcile(facts(MENTIONS, ['E6.0', 'E6.7']), text), [
      'N3b names AC-SLICE-002-99, which no feature defines and no list carries',
      "the journey E6.7 is in the harness's list and in no row of the record's journeys",
      "the record lists the journey E6.9 and the harness's list does not hold it",
      'section 4 does not name AC-SLICE-002-06, which is carried or owed in part elsewhere',
      'section 4 does not name AC-SLICE-002-02, which is carried or owed in part elsewhere',
    ]);
    assert.deepEqual(
      reconcile(
        facts(MENTIONS, ['E6.0']),
        record({ journeys: `${JOURNEY_HEADER}\n| E6.0| a| yes| | |` }),
      ),
      [],
    );
  });
});

/** The legacy tables of the hand-kept record, one row each, in the headings the generator finds them under. */
function legacy(): string {
  const walkHeader =
    '| Row| The path| What must be seen| Criteria, and the proof the plan commits to| Needs| Task| Walkable today| Result (the owner writes it)|\n|---|---|---|---|---|---|---|---|';
  const criteriaHeader =
    '| AC| Criterion| Surface · level| Task| Planned proof| Status today| What exists today, and what is owed or limited|\n|---|---|---|---|---|---|---|---|';
  const sections: string[] = [];
  const walk = ['1.0', '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.8', '1.9'];
  walk.forEach((number, index) => {
    sections.push(
      `### ${number} A section of the walk\n\nA paragraph the fold must not touch (${number}).\n\n${walkHeader}\n| X${String(index + 1)} **(amended)**| the path ${String(index)}| **must be seen** ${String(index)}| \`AC-SLICE-002-01\` (database, journey); \`-02\` (that note, ${String(index)})| \`needsOp\`, \`other\`| C${String(index)}| Partly: words of history ${String(index)}| owner wrote this ${String(index)}|\n`,
    );
  });
  sections.push(
    `### 1.12 The journeys\n\n${JOURNEY_HEADER}\n| E6.0| asserts it| yes| yes, 26 s| **Passed**|\n`,
  );
  sections.push(`## 2. The criteria\n\nIntro of section 2.\n`);
  [
    ['2.1', ['01', '02', '03']],
    ['2.2', ['04']],
    ['2.3', ['05', '06']],
    ['2.4', ['07']],
  ].forEach(([number, ids]) => {
    const rows = (ids as string[])
      .map(
        (id) =>
          `| \`AC-SLICE-002-${id}\`| **Amended.** words of ${id}| Melarc Ops · integration| B${id}| database, screen| **Partly built**| what exists for ${id}, owed: x|`,
      )
      .join('\n');
    sections.push(`### ${String(number)} A feature\n\n${criteriaHeader}\n${rows}\n`);
  });
  return `# The record\n\n${STATUS}\n\n${sections.join('\n')}\n## 4. What is not claimed\n\nAC-SLICE-002-06 and -02 are owed.\n\n${SIGNATURE}\n`;
}

/** Every cell of the hand-kept tables of a record, but the ones that the made tables write anew. */
function keptCells(text: string): string[] {
  return tablesOf(text)
    .filter((table) => ['Row', 'AC', 'Step', 'Journey'].includes(table.header[0] ?? ''))
    .flatMap((table) =>
      table.rows.flatMap((cells) =>
        cells.filter((cell, index) => cell !== '' && table.header[index] !== 'Written'),
      ),
    );
}

describe('the fold of the hand-kept record (E9)', () => {
  // Break caught: a fold that drops a cell of the hand-kept record (a path, a history, a planned proof, a status, an owner's result) instead of keeping it in the table or in the notes.
  it('keeps every cell, makes the criteria cells and the tables, and folding twice is folding once', () => {
    const f = facts(MENTIONS);
    const text = legacy();
    const folded = foldRecord(f, text);
    for (const cell of keptCells(text)) assert.ok(folded.includes(cell), `lost: ${cell}`);
    assert.equal(foldRecord(f, folded), folded);
    assert.equal(regenerateFrom(f, folded), folded);
    for (const one of REGION_SPECS)
      assert.ok(folded.includes(begin(one.name)) && folded.includes(end(one.name)), one.name);
    assert.ok(
      folded.includes('A paragraph the fold must not touch (1.0).') &&
        folded.includes('Intro of section 2.'),
    );
    assert.ok(folded.includes(STATUS) && folded.includes(SIGNATURE));
    assert.deepEqual(
      rowsOf(folded, 'walk-slice').map((cells) => cells.length),
      [5],
    );
    assert.equal(rowsOf(folded, 'walk-slice')[0]?.[4], 'owner wrote this 2');
    assert.equal(
      rowsOf(folded, 'walk-slice')[0]?.[3],
      '`AC-SLICE-002-01` (database); `AC-SLICE-002-02` (database, journey (registered); partly owed)',
    );
  });

  // Break caught: the notes of the hand-kept record written below the end marker by the generator, which would be erased by the next run.
  it('moves what the made table does not hold into notes after the end marker, which a regeneration leaves alone', () => {
    const f = facts(MENTIONS);
    const folded = foldRecord(f, legacy());
    const after = folded.slice(folded.indexOf(end('walk-slice')) + end('walk-slice').length);
    assert.match(after, /^\n\n\*\*Kept by hand for each row above\*\*/);
    assert.ok(
      after.includes(
        '- **X3 (amended)** — *Criteria as first written (with the proof the plan commits to):* `AC-SLICE-002-01` (database, journey); `-02` (that note, 2); *Needs:* `needsOp`, `other`; *Task:* C2; *Walkable today:* Partly: words of history 2',
      ),
    );
    const edited = folded.replace(
      'Partly: words of history 2',
      'Partly: words a person changed later',
    );
    assert.ok(regenerateFrom(f, edited).includes('words a person changed later'));
  });
});

describe('the record (E9)', () => {
  let cached: Facts | undefined;
  const live = (): Facts => (cached ??= readFacts(root));
  const text = (): string => readFileSync(resolve(root, RECORD), 'utf8');

  // Break caught: a walk row naming a criterion that moved out of the slice, a journey of the harness that the record does not list, or an owed criterion that section 4 forgot.
  it('agrees with the repository on the criteria its walk names, the journeys it lists and what its section 4 owes', () => {
    assert.deepEqual(reconcile(live(), text()), []);
    assert.ok(live().registry.length > 0, 'the harness lists the journeys of the slice');
  });

  // The fold, run on the record as it stands: nothing is lost, every row of the walk and every criterion has its place, and the result is a fixed point (what round 2 will do, proved without writing the record).
  it('folds as it stands: every cell kept, the 139-row walk and every criterion in place, and a fixed point', () => {
    const f = live();
    const before = text();
    const folded = foldRecord(f, before);
    for (const cell of keptCells(before))
      assert.ok(folded.includes(cell), `lost: ${cell.slice(0, 80)}`);
    assert.equal(walkRowsOf(folded).length, walkRowsOf(before).length);
    const listed = REGION_SPECS.filter((one) => one.kind === 'criteria').flatMap((one) =>
      rowsOf(folded, one.name).map((cells) => cells[0]),
    );
    assert.equal(new Set(listed).size, f.inventory.criteria.length + f.inventory.carried.length);
    assert.equal(regenerateFrom(f, folded), folded);
    assert.equal(foldRecord(f, folded), folded);
    assert.equal(outside(folded).includes('**Signature of the record:**'), true);
  });

  // Break caught: a record whose tables were written once and went stale (a criterion added, a test moved, a citation removed) while its prose went on saying the slice was evidenced.
  it('holds its regions exactly as the repository writes them', () => {
    assert.equal(
      regenerateFrom(live(), text()),
      text(),
      'run: node scripts/slice-002-acceptance.ts --fold --write (the first time), then --write',
    );
  });
});
