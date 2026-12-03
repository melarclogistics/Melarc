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
} from './slice-008-acceptance.ts';
import { FIXTURE_VERIFIED, OWED_ELSEWHERE_008 } from './slice-008-citations.ts';

const root = resolve(import.meta.dirname, '..');
const record = (): string => readFileSync(resolve(root, RECORD), 'utf8');

describe('the acceptance record of SLICE-008 is what the repository gives (S8.31)', () => {
  // Break caught: a record whose tables were written once and went stale (a criterion added, a test moved, a citation removed) while its prose went on saying the slice was evidenced.
  it('holds the four scripts, the summary and the table of the criteria exactly as the repository writes them', () => {
    const text = record();
    assert.equal(regenerate(root, text), text, 'run: node scripts/slice-008-acceptance.ts --write');
  });

  // Break caught: a region deleted from the record, which a regeneration would then neither fill nor notice.
  it('has each of its marked regions, and fails when one is missing', () => {
    const text = record();
    for (const name of ['summary', 'script-a', 'script-b', 'script-c', 'script-d', 'criteria']) {
      assert.ok(
        text.includes(`<!-- ${name}:begin (written by scripts/slice-008-acceptance.ts) -->`),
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
    // The slice's §6: five, two, two and six steps; seven, two, two and seven rows of exceptions.
    assert.deepEqual(
      MILESTONES.map((milestone) => [
        milestone.id,
        milestone.steps.length,
        milestone.exceptions.length,
      ]),
      [
        ['A', 5, 7],
        ['B', 2, 2],
        ['C', 2, 2],
        ['D', 6, 7],
      ],
    );
    assert.equal(
      new Set(walkRows().map((row) => row.label)).size,
      walkRows().length,
      'a label is used twice',
    );
  });

  // Break caught: a criterion left out of the table, or a table that says an owed criterion has evidence.
  it('lists every criterion the slice defines, says the owed one is owed and the fixture verified ones are fixture verified', () => {
    const table = criteriaTable(root);
    const lines = table.split('\n');
    const rows = criteriaOf(root);
    assert.equal(rows.length, 44);
    for (const row of rows) {
      assert.ok(
        lines.some((each) => each.startsWith(`| \`${row.id}\`|`)),
        row.id,
      );
    }
    const lineOf = (id: string): string =>
      lines.find((each) => each.startsWith(`| \`${id}\`|`)) ?? '';
    for (const id of Object.keys(OWED_ELSEWHERE_008))
      assert.ok(lineOf(id).includes('**owed**'), id);
    for (const id of Object.keys(FIXTURE_VERIFIED)) {
      assert.ok(lineOf(id).includes('**fixture verified**'), id);
    }
    assert.ok(!table.includes('**not cited**'));
  });

  // The kinds are where a test lives, as for every slice (`slice-001-acceptance.ts` owns the rule); the journey this slice's record cites is the one kind a SLICE-001 reading could miss.
  it('reads the journey of this slice as a journey and a database test as a database test', () => {
    assert.equal(kindOf('e2e/harness/journeys/vendor-onboarding-journey.ts'), 'journey');
    assert.equal(kindOf('apps/api/test/database/vendor-suspension-routes.db.test.ts'), 'database');
    assert.equal(kindOf('apps/api/src/vendor/vendor-operational-eligibility.test.ts'), 'unit');
  });

  // The record's own statements about what is open are the ones the inventory gives.
  it('names what is owed and what is fixture verified in its prose', () => {
    const text = record();
    for (const id of [...Object.keys(OWED_ELSEWHERE_008), ...Object.keys(FIXTURE_VERIFIED)]) {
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

describe('the walk is the owner’s (S8.31)', () => {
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

  // Break caught: a regeneration that erases what the owner wrote while walking, or a record that fails its own test once it is walked.
  it('keeps a result the owner wrote, in a step and in an exception row', () => {
    const text = record();
    const walked = text
      .replace(/^(\| A1\|.*)\| \|$/m, '$1| Passed on the walk, 5 December|')
      .replace(/^(\| DE7\|.*)\| \|$/m, '$1| Failed: the vendor still read the hold|');
    assert.notEqual(walked, text);
    assert.equal(regenerate(root, walked), walked);
    const results = resultsOf(walked);
    assert.equal(results.get('A1'), 'Passed on the walk, 5 December');
    assert.equal(results.get('DE7'), 'Failed: the vendor still read the hold');
    assert.equal(results.size, 2);
  });

  // Break caught: the record's header claiming a signature, or Gate E passed, that only the owner can give.
  it('says it is not signed', () => {
    assert.match(record(), /It is not signed/);
    assert.match(record(), /signs nothing on the owner's behalf/);
  });
});
