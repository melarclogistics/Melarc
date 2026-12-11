import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { kindOf } from './slice-001-acceptance.ts';
import {
  criteriaOf,
  criteriaTable,
  MILESTONES,
  outsideTheWalk,
  RECORD,
  regenerate,
  resultsOf,
  scriptTables,
  summary,
  walkRows,
} from './slice-009-acceptance.ts';
import { OWED_ELSEWHERE_009 } from './slice-009-citations.ts';

const root = resolve(import.meta.dirname, '..');
const record = (): string => readFileSync(resolve(root, RECORD), 'utf8');

describe('the acceptance record of SLICE-009 is what the repository gives (S9.34)', () => {
  // Break caught: a record whose tables were written once and went stale (a criterion added, a test moved, a citation removed) while its prose went on saying the slice was evidenced.
  it('holds the four scripts, the summary and the table of the criteria exactly as the repository writes them', () => {
    const text = record();
    assert.equal(regenerate(root, text), text, 'run: node scripts/slice-009-acceptance.ts --write');
  });

  // Break caught: a region deleted from the record, which a regeneration would then neither fill nor notice.
  it('has each of its marked regions, and fails when one is missing', () => {
    const text = record();
    for (const name of ['summary', 'script-a', 'script-b', 'script-c', 'script-d', 'criteria']) {
      assert.ok(
        text.includes(`<!-- ${name}:begin (written by scripts/slice-009-acceptance.ts) -->`),
      );
      assert.ok(text.includes(`<!-- ${name}:end -->`));
    }
    assert.throws(() => regenerate(root, text.replace('<!-- criteria:end -->', '')), /criteria/);
  });

  // Break caught: a step or a row of a script made of a criterion the slice does not define, or one nothing cites and the record does not name as owed.
  it('makes every step and every exception row of defined criteria, each cited or named as owed', () => {
    const defined = new Set(criteriaOf(root).map((row) => row.id));
    const tables = MILESTONES.map((milestone) => scriptTables(root, milestone.id)).join('\n');
    assert.ok(!tables.includes('NOT CITED'), 'a criterion of a script is cited by no test');
    for (const id of walkRows().flatMap((row) => row.criteria)) {
      assert.ok(defined.has(id), `${id} is not a criterion of the slice`);
    }
    // The slice's §6: five, four, four and two steps; eight, seven, six and nine rows of exceptions.
    assert.deepEqual(
      MILESTONES.map((milestone) => [
        milestone.id,
        milestone.steps.length,
        milestone.exceptions.length,
      ]),
      [
        ['A', 5, 8],
        ['B', 4, 7],
        ['C', 4, 6],
        ['D', 2, 9],
      ],
    );
    assert.equal(
      new Set(walkRows().map((row) => row.label)).size,
      walkRows().length,
      'a label is used twice',
    );
  });

  // Break caught: a criterion left out of the table, or a table that says an owed criterion has evidence.
  it('lists every criterion the slice defines, and says the owed one is owed', () => {
    const table = criteriaTable(root);
    const lines = table.split('\n');
    const rows = criteriaOf(root);
    // 52, and since D-09-22 (8 December 2026) the three of a first authenticator, which no row of the walk names (an identifier written here would be read as a citation).
    assert.equal(rows.length, 55);
    for (const row of rows) {
      assert.ok(
        lines.some((each) => each.startsWith(`| \`${row.id}\`|`)),
        row.id,
      );
    }
    const lineOf = (id: string): string =>
      lines.find((each) => each.startsWith(`| \`${id}\`|`)) ?? '';
    for (const id of Object.keys(OWED_ELSEWHERE_009))
      assert.ok(lineOf(id).includes('**owed**'), id);
    assert.ok(!table.includes('**not cited**'));
  });

  // The kinds are where a test lives, as for every slice (`slice-001-acceptance.ts` owns the rule); the journeys this slice's record cites are the kind a SLICE-001 reading could miss.
  it('reads the journeys of this slice as journeys, a database test as a database test and a screen as a screen', () => {
    assert.equal(kindOf('e2e/harness/journeys/staff-bundle-change-journey.ts'), 'journey');
    assert.equal(kindOf('apps/api/test/database/bundle-change-routes.db.test.ts'), 'database');
    assert.equal(
      kindOf('apps/api/test/database/alone/bundle-change-concurrency.db.test.ts'),
      'database',
    );
    assert.equal(kindOf('apps/ops-web/src/app/pages/staff/StaffAuthorityPanel.test.tsx'), 'screen');
    assert.equal(kindOf('apps/ops-web/test/browser/staff.spec.ts'), 'browser');
    assert.equal(kindOf('apps/api/src/staff/rider-standing-adds-no-refusal.test.ts'), 'unit');
  });

  // The record's own statements about what is open are the ones the inventory gives.
  it('names what is owed in its prose', () => {
    const text = record();
    for (const id of Object.keys(OWED_ELSEWHERE_009)) {
      assert.ok(text.includes(`\`${id}\``), id);
    }
  });

  // The criteria no row of the walk names are said, so that the owner knows what the walk does not touch.
  it('says which criteria no row of the walk is made of, and they are criteria of the slice', () => {
    const outside = outsideTheWalk(root);
    const defined = new Set(criteriaOf(root).map((row) => row.id));
    for (const id of outside) assert.ok(defined.has(id), id);
    assert.ok(summary(root).includes(outside.map((id) => `\`${id}\``).join(', ')));
    // A criterion a row names is not in that list, and the table says in which row it is.
    const walked = walkRows()[0]?.criteria[0];
    assert.ok(walked !== undefined && !outside.includes(walked));
    assert.ok(
      criteriaTable(root)
        .split('\n')
        .some((line) => line.startsWith(`| \`${walked}\`|`) && line.includes('A1')),
    );
  });

  // Break caught: a record that names a test, a script or a document that was renamed or never written.
  it('names only repository paths that exist', () => {
    const missing = [
      ...record().matchAll(/`((?:[\w.-]+\/)+[\w.-]+\.(?:ts|tsx|md|yml|yaml|json))`/g),
    ]
      .map((match) => match[1] ?? '')
      .filter((path) => !existsSync(resolve(root, path)));
    assert.deepEqual(missing, []);
  });
});

/**
 * The record as it is before anyone has walked it, made **from a copy in memory**: the live record with the result of every row of the four scripts taken out. What the tests below judge is the generator's keeping of what a person writes, and they must keep holding whatever the owner has written in the
 * committed record since (a result, a refusal, a signature): **none of them takes a result or a status from the live file as a fixture of its own** (the review of 6 December 2026, finding 5: a test that wrote its own A1 and DE7 into the live record and expected exactly two results failed on the first walk
 * the owner recorded, and one that required the live record to say it was unsigned failed on the first signature).
 */
const blank = (text: string): string =>
  text
    .split('\n')
    .map((line) => (/^\| [A-D]E?\d+\|/.test(line) ? line.replace(/\|[^|]*\|$/, '| |') : line))
    .join('\n');

/** The label of every row of the four scripts (a step, or an exception row), in the order of the record. */
const labels = (): string[] =>
  MILESTONES.flatMap((milestone) => [
    ...milestone.steps.map((each) => each.step),
    ...milestone.exceptions.map((_each, index) => `${milestone.id}E${String(index + 1)}`),
  ]);

/** The record as the generator writes it for nobody who has walked it: the live record with every result taken out and every region written afresh, so that what a test judges of it does not depend on the live regions being current (that the record is current is the first test’s own). */
const template = (): string => regenerate(root, blank(record()));

/** A synthetic walk: the results a person writes in the rows named (one cell each), in the record as the owner would edit it. */
const walkedWith = (text: string, results: ReadonlyMap<string, string>): string =>
  text
    .split('\n')
    .map((line) => {
      const label = /^\| ([A-D]E?\d+)\|/.exec(line)?.[1];
      const result = label === undefined ? undefined : results.get(label);
      return result === undefined ? line : line.replace(/\|[^|]*\|$/, `| ${result}|`);
    })
    .join('\n');

/** The line of the record that states its standing, which only the owner writes. */
const STATUS = /^\*\*Status:.*$/m;
const statusOf = (text: string): string => STATUS.exec(text)?.[0] ?? '';
const SIGNED =
  '**Status: walked and signed by the Product Owner on 8 December 2026. Gates A to E are passed.**';
const DECLINED =
  '**Status: walked on 7 December 2026. Gate B is not passed (see B2 and BE3), and the record is not signed.**';

describe('the walk is the owner’s (S9.34), and what the owner writes is kept (the review of 6 December 2026, finding 5)', () => {
  // Break caught: a generator that fills in a result, which would sign a row for the owner.
  it('writes no result of its own', () => {
    for (const milestone of MILESTONES) {
      const rows = scriptTables(root, milestone.id)
        .split('\n')
        .filter((line) => /^\| [A-D]E?\d+\|/.test(line));
      assert.equal(rows.length, milestone.steps.length + milestone.exceptions.length);
      for (const row of rows) assert.ok(row.endsWith('| |'), row.slice(0, 40));
    }
  });

  // Break caught: a record whose tables were written once and went stale, tested on a file that the owner's walk edits: the template is judged on a copy that nobody has walked.
  it('writes no result and no status into a record nobody has walked, and a regeneration of it is a fixed point', () => {
    const fresh = template();
    const regenerated = regenerate(root, fresh);
    assert.equal(regenerated, fresh);
    assert.equal(resultsOf(regenerated).size, 0);
    assert.equal(statusOf(regenerated), statusOf(record()));
    // The slice's §6: fifteen steps and thirty rows of exceptions, each a row of the template.
    assert.equal(labels().length, 15 + 30);
  });

  // Break caught: a regeneration that erases what the owner wrote while walking, in a step or in an exception row of any script, or that loses the last of them.
  it('keeps the result of every row, in every step and every exception row of the four scripts', () => {
    const results = new Map(labels().map((label) => [label, `Passed on the walk: ${label}`]));
    const walked = walkedWith(template(), results);
    assert.notEqual(walked, template());
    assert.equal(regenerate(root, walked), walked);
    assert.deepEqual(resultsOf(walked), results);
    assert.equal(resultsOf(walked).size, labels().length);
  });

  // Break caught: a regeneration that fills the rows the owner has not walked yet, or drops the ones they have, or is not stable when it is run again.
  it('keeps a walk in part: the rows written keep their words, the rest stay empty, and a second regeneration changes nothing', () => {
    const some = new Map(
      labels()
        .filter((_label, index) => index % 3 === 0)
        .map((label) => [label, `Passed, ${label}`]),
    );
    const walked = walkedWith(template(), some);
    const once = regenerate(root, walked);
    assert.equal(once, walked);
    assert.equal(regenerate(root, once), once);
    assert.deepEqual(resultsOf(once), some);
    for (const label of labels().filter((each) => !some.has(each))) {
      const row = once.split('\n').find((line) => line.startsWith(`| ${label}|`));
      assert.ok(row?.endsWith('| |'), `${label} is not empty`);
    }
  });

  // Break caught: a result that declines a row, or one that says more than "passed", worn away by the regeneration (punctuation, quotes, a backtick, a long sentence).
  it('keeps a result that declines a row, in the owner’s own words, whatever punctuation they use', () => {
    const words = new Map([
      ['A1', 'Failed: the screen offered "Approve" to the maker; see the note (6 Dec) – decide'],
      [
        'B2',
        'Declined; the suspension’s reason read `SAFETY_VIOLATION` twice, and the roster did not change',
      ],
      ['CE3', 'Not walked: the second successor has no authenticator yet.'],
      ['DE7', 'Failed – the panel offered the act on the officer’s own record, £0 and 100%'],
    ]);
    const walked = walkedWith(template(), words);
    assert.equal(regenerate(root, walked), walked);
    assert.deepEqual(resultsOf(walked), words);
  });

  // Break caught: a record whose standing or whose results the generator rewrites, so that unsigned, partly walked, declined and signed records are not each left exactly as the owner wrote them (and one that is regenerated into an unsigned record, or into a signed one).
  const STATES: readonly (readonly [string, (text: string) => string])[] = [
    ['unsigned and not walked', (text) => text],
    [
      'walked in part and unsigned',
      (text) =>
        walkedWith(
          text,
          new Map(
            labels()
              .slice(0, 6)
              .map((label) => [label, 'Passed']),
          ),
        ),
    ],
    [
      'walked and declined at a gate',
      (text) =>
        walkedWith(
          text,
          new Map([
            ['B2', 'Failed: the session stayed live'],
            ...labels()
              .filter((label) => label !== 'B2')
              .map((label): [string, string] => [label, 'Passed']),
          ]),
        ).replace(STATUS, DECLINED),
    ],
    [
      'walked and signed',
      (text) =>
        walkedWith(text, new Map(labels().map((label) => [label, 'Passed']))).replace(
          STATUS,
          SIGNED,
        ),
    ],
  ];
  for (const [name, state] of STATES) {
    it(`keeps a record that is ${name}: its status and its results are the owner’s, and a regeneration changes neither`, () => {
      const text = state(template());
      const regenerated = regenerate(root, text);
      assert.equal(regenerated, text);
      assert.equal(statusOf(regenerated), statusOf(text));
      assert.deepEqual(resultsOf(regenerated), resultsOf(text));
    });
  }

  // Break caught: a record in which a result was written against a row the scripts do not have (a label renamed or removed since), which no regeneration would ever show again.
  it('has no result for a row the four scripts do not have, in the record as it stands', () => {
    const known = new Set(labels());
    for (const label of resultsOf(record()).keys()) assert.ok(known.has(label), label);
  });

  // The record states its standing on one line, which only the owner writes: the tests never ask what it says.
  it('states its standing on one line', () => {
    assert.equal(record().match(/^\*\*Status:/gm)?.length, 1);
  });
});
