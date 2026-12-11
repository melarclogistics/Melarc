/**
 * The citation inventory of SLICE-009, rider and staff administration (S9.31): every one of the 55 acceptance criteria the slice owns (`AC-RIDER-01` to `-27` and `AC-STAFFADM-01` to `-28`, the last three since D-09-22, the headings of
 * `features/identity/rider-administration.md` and `features/identity/staff-administration.md`) is cited by at least one test that runs, or is named as owed. It is the inventory of `slice-001-citations.ts` (S1.52),
 * generalised to a slice by its identifiers and the criteria it owes elsewhere, as `slice-008-citations.ts` takes it: the rules, and what a citation is and is not, are written there. **A citation is an inventory and not
 * a proof**: whether a test proves what it cites is reviewed in each task's handoff.
 *
 * **What is owed, and why it is not passed.** `AC-STAFFADM-25` (removing a permission from a bundle takes effect with no code change) is the second criterion that `IMPLEMENTATION_PLAN.md` §4c records against this slice, and it is
 * **held** (D-09-10): the one function that edits a bundle's contents is executable by the migration login alone, and how the API may reach it is a security decision nobody has taken (`SECURITY_DESIGN.md` §13.10a), so no test
 * of this slice can show it. It is **named, never passed**: the acceptance record lists it among what is not claimed, and a running test that cites it fails the inventory (`OWED_BUT_CITED`), so the list cannot go out of
 * date quietly.
 */

import { join } from 'node:path';

import { conditionalOnly, readInventory, type SliceDefinition } from './slice-001-citations.ts';

/** The criteria the slice defines and cannot demonstrate, each with where it is owed and why. */
export const OWED_ELSEWHERE_009: Readonly<Record<string, string>> = {
  'AC-STAFFADM-25':
    'a decision of the Product Owner that is held (D-09-10: the function that edits a bundle’s contents is executable by the migration login alone, and how the API may reach it is a security decision nobody has taken, SECURITY_DESIGN.md §13.10a; until then no test of this slice can show a permission removed with no code change)',
};

export const SLICE_009: SliceDefinition = {
  family: { prefixes: ['AC-RIDER-', 'AC-STAFFADM-'] },
  owed: OWED_ELSEWHERE_009,
};

if (import.meta.main) {
  const inventory = readInventory(join(import.meta.dirname, '..'), SLICE_009);
  const cited = new Set(
    inventory.citations.filter((c) => c.standing !== 'SKIPPED').map((c) => c.criterion),
  );
  console.log(
    `${String(inventory.criteria.length)} criteria; ${String(inventory.criteria.filter((c) => cited.has(c)).length)} cited by a test that runs; ${String(Object.keys(OWED_ELSEWHERE_009).length)} owed elsewhere and not claimed`,
  );
  for (const [criterion, where] of Object.entries(OWED_ELSEWHERE_009))
    console.log(`${criterion} is owed by ${where}`);
  for (const [criterion, where] of conditionalOnly(inventory.criteria, inventory.citations)) {
    console.log(`${criterion} runs only where a condition holds:\n  ${where.join('\n  ')}`);
  }
  for (const problem of inventory.problems) console.error(`${problem.code}: ${problem.message}`);
  process.exitCode = inventory.problems.length === 0 ? 0 : 1;
}
