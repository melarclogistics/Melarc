import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  criteriaOf,
  criteriaTable,
  EXCEPTIONS,
  kindOf,
  RECORD,
  regenerate,
  scriptTables,
  STEPS,
} from './slice-001-acceptance.ts';
import { OWED_ELSEWHERE } from './slice-001-citations.ts';

const root = resolve(import.meta.dirname, '..');

describe('the kind of a test is where it lives (S1.56)', () => {
  it('names the six kinds', () => {
    assert.equal(kindOf('apps/api/test/database/hub-itemization.db.test.ts'), 'database');
    assert.equal(kindOf('apps/api/src/pricing/order-pricing.test.ts'), 'unit');
    assert.equal(kindOf('apps/ops-web/src/app/pages/orders/OrderRecordPage.test.tsx'), 'screen');
    assert.equal(kindOf('apps/ops-web/test/browser/orders.spec.ts'), 'browser');
    assert.equal(kindOf('e2e/harness/journeys/order-journeys.ts'), 'journey');
    assert.equal(kindOf('scripts/slice-001-citations.test.ts'), 'root');
  });
});

describe('the acceptance record is what the repository gives (S1.56)', () => {
  // Break caught: a record whose tables were written once and went stale (a criterion added, a test moved, a citation removed) while its prose went on saying the slice was evidenced.
  it('holds the two tables of the script and the table of the criteria exactly as the repository writes them', () => {
    const text = readFileSync(resolve(root, RECORD), 'utf8');
    assert.equal(regenerate(root, text), text, 'run: node scripts/slice-001-acceptance.ts --write');
  });

  // Break caught: a step or a path of the script made of a criterion the slice does not define, or one nothing cites and the record does not name as owed.
  it('makes every step and every exception row of defined criteria, each cited or named as owed', () => {
    const defined = new Set(criteriaOf(root).map((row) => row.id));
    const tables = scriptTables(root);
    assert.ok(!tables.includes('NOT CITED'), 'a criterion of the script is cited by no test');
    for (const number of [...STEPS, ...EXCEPTIONS].flatMap((row) => row.criteria)) {
      assert.ok(
        defined.has(`AC-SLICE-001-${String(number).padStart(2, '0')}`),
        `AC-${String(number)}`,
      );
    }
    assert.equal(STEPS.length, 12, 'the twelve steps of the normal path');
    assert.equal(EXCEPTIONS.length, 17, 'the seventeen rows of the exception table');
  });

  // Break caught: a criterion left out of the table, or a table that says an owed criterion has evidence.
  it('lists every criterion the slice defines, and says the owed ones are owed', () => {
    const table = criteriaTable(root);
    for (const row of criteriaOf(root)) {
      assert.ok(table.includes(`\`${row.id.slice('AC-SLICE-001-'.length)}\``), row.id);
    }
    for (const id of Object.keys(OWED_ELSEWHERE)) {
      const line = table.split('\n').find((each) => each.startsWith(`| \`${id.slice(-2)}\``));
      assert.ok(line?.includes('**owed**'), id);
    }
    assert.ok(!table.includes('**not cited**'));
  });

  // The record's own statements about what is open are the ones the inventory gives.
  it('names the two owed criteria in its prose', () => {
    const text = readFileSync(resolve(root, RECORD), 'utf8');
    for (const id of Object.keys(OWED_ELSEWHERE)) {
      assert.ok(text.includes(`\`${id.slice(-2)}\``), id);
    }
  });
});
