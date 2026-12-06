import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../../..');
const read = (path: string): string =>
  readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r', '');
const SERVICE = read('apps/api/src/staff/staff-standing.service.ts');
const CONTRACT = read('contracts/openapi.yaml');
const ERRORS = read('contracts/errors-and-enums.md');

/** The text of one operation: from its `operationId` to the next one, or the end. */
function operationText(operationId: string): string {
  const start = CONTRACT.indexOf(`operationId: ${operationId}\n`);
  expect(start, `${operationId} is in the contract`).toBeGreaterThan(-1);
  const next = CONTRACT.indexOf('operationId: ', start + 1);
  return CONTRACT.slice(start, next === -1 ? undefined : next);
}

const SUCCESSOR_RULES = [
  'bootstrap_successor_not_approved',
  'bootstrap_successor_no_credential',
  'bootstrap_successor_no_active_factor',
  'bootstrap_successor_not_ready',
  'bootstrap_successor_no_sign_in',
] as const;

/**
 * The `details.rule` names of a staff member's standing (SLICE-009, Milestone C; D-09-08 and the succession of a bootstrap administrator). A client tells one `STATE_CONFLICT` from another by them, so each is named in the contract, in the operation that emits it, and
 * in the list of the errors document. The set the service refuses with is pinned here as well, so that a rule added in the code alone is a failure to decide, and not a word a client has to guess.
 */
describe('the rules a staff member’s standing refuses with are named in the contract', () => {
  // Break caught: a rule added to, or dropped from, the service without the contract and this list being changed with it.
  it('are exactly the seven the service emits', () => {
    const literal = [...SERVICE.matchAll(/'((?:act_on_oneself|last_platform_admin))'/g)].map(
      (match) => match[1] ?? '',
    );
    const successors = [...SERVICE.matchAll(/'(bootstrap_successor_[a-z_]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect([...new Set([...literal, ...successors])].toSorted()).toEqual(
      ['act_on_oneself', 'last_platform_admin', ...SUCCESSOR_RULES].toSorted(),
    );
    // And the service raises no other rule: every `stateConflict(…, '<rule>')` or `rule:` of the file is one of them.
    const raised = [...SERVICE.matchAll(/\brule: '([a-z_]+)'/g)].map((match) => match[1] ?? '');
    expect(raised).toEqual([]);
  });

  // Break caught: a rule a client would have to guess, because the contract of the act that emits it does not say it.
  it.each([
    ['suspendStaffIdentity', ['act_on_oneself', 'last_platform_admin']],
    ['offboardStaffIdentity', ['act_on_oneself', 'last_platform_admin', ...SUCCESSOR_RULES]],
  ])('%s names its rules', (operationId, rules) => {
    const text = operationText(operationId);
    for (const rule of rules) {
      expect(text, `${operationId} names ${rule}`).toContain(`\`${rule}\``);
    }
  });

  // Break caught: a rule named in the operation of an act that does not emit it, which would promise a client an answer it never gets.
  it('does not name the rules of the offboarding in the suspension, or any of them in the reactivation', () => {
    for (const rule of SUCCESSOR_RULES) {
      expect(operationText('suspendStaffIdentity'), rule).not.toContain(`\`${rule}\``);
    }
    for (const rule of ['act_on_oneself', 'last_platform_admin', ...SUCCESSOR_RULES]) {
      expect(operationText('reactivateStaffIdentity'), rule).not.toContain(`\`${rule}\``);
    }
  });

  // Break caught: a rule the contract says and the errors document does not list, so a screen has no row to word it from.
  it('lists every rule once in the errors document', () => {
    for (const rule of ['act_on_oneself', 'last_platform_admin', ...SUCCESSOR_RULES]) {
      const rows = ERRORS.split('\n').filter((line) => line.startsWith(`| \`${rule}\``));
      expect(rows, rule).toHaveLength(1);
    }
  });

  // Break caught: the succession's conditions answered in another order than the document says, or one dropped (the refusal names the first that fewer than two meet).
  it('answers the five conditions of a successor in the order the contract gives them', () => {
    const text = operationText('offboardStaffIdentity');
    const positions = SUCCESSOR_RULES.map((rule) => text.indexOf(`\`${rule}\``));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    const inService = [...SERVICE.matchAll(/'(bootstrap_successor_[a-z_]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect(inService).toEqual([...SUCCESSOR_RULES]);
  });
});
