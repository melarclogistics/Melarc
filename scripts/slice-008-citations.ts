/**
 * The citation inventory of SLICE-008, vendor administration (S8.28): every one of the 44 acceptance criteria the slice owns (`AC-VENDOR-01` to `-14`, `AC-VLOC-01` to `-11` and `AC-VSUSP-01` to `-19`, the headings of
 * `features/vendor/`) is cited by at least one test that runs, or is named as owed. It is the inventory of `slice-001-citations.ts` (S1.52), generalised to a slice by its identifiers and the criteria it owes elsewhere: the
 * rules, and what a citation is and is not, are written there. **A citation is an inventory and not a proof**: whether a test proves what it cites is reviewed in each task's handoff.
 *
 * **What is owed, and why it is not passed.** `AC-VSUSP-17` (a suspension return charges the same fee as any other) needs the return record, which `SLICE-006` builds: the operation that would carry it refuses the outcome
 * and writes nothing until then (D-08-02, `return_not_available`), so no test of this slice can show the fee. It is **named, never passed**: the acceptance record lists it among what is not claimed, and a running
 * test that cites it fails the inventory (`OWED_BUT_CITED`), so the list cannot go out of date quietly.
 *
 * **`AC-VSUSP-04` and `-09` are fixture verified.** Both name an order out for delivery on a rider's run, which no delivery run makes before `SLICE-003`: the tests arrange the orders (in the states a run would leave them) and
 * prove the rule on those. The acceptance record says so beside the two criteria (`FIXTURE_VERIFIED`).
 */

import { join } from 'node:path';

import { conditionalOnly, readInventory, type SliceDefinition } from './slice-001-citations.ts';

/** The criteria the slice defines and cannot demonstrate, each with where it is owed and why. */
export const OWED_ELSEWHERE_008: Readonly<Record<string, string>> = {
  'AC-VSUSP-17':
    'SLICE-006 (D-08-02: the return record is that slice’s; until it exists the disposition refuses RETURN_TO_VENDOR with the rule return_not_available and writes nothing, so the fee cannot be shown here)',
};

/** The criteria whose evidence is arranged orders, and what that means: the tests are not made by a run that does not exist yet. */
export const FIXTURE_VERIFIED: Readonly<Record<string, string>> = {
  'AC-VSUSP-04':
    'on orders the test kit arranges, in the states a delivery run would leave them (no run makes one before SLICE-003)',
  'AC-VSUSP-09':
    'on orders the test kit arranges, including one with a rider (no run makes one before SLICE-003)',
};

export const SLICE_008: SliceDefinition = {
  family: { prefixes: ['AC-VENDOR-', 'AC-VLOC-', 'AC-VSUSP-'] },
  owed: OWED_ELSEWHERE_008,
};

if (import.meta.main) {
  const inventory = readInventory(join(import.meta.dirname, '..'), SLICE_008);
  const cited = new Set(
    inventory.citations.filter((c) => c.standing !== 'SKIPPED').map((c) => c.criterion),
  );
  console.log(
    `${String(inventory.criteria.length)} criteria; ${String(inventory.criteria.filter((c) => cited.has(c)).length)} cited by a test that runs; ${String(Object.keys(OWED_ELSEWHERE_008).length)} owed elsewhere and not claimed`,
  );
  for (const [criterion, where] of Object.entries(OWED_ELSEWHERE_008))
    console.log(`${criterion} is owed by ${where}`);
  for (const [criterion, where] of conditionalOnly(inventory.criteria, inventory.citations)) {
    console.log(`${criterion} runs only where a condition holds:\n  ${where.join('\n  ')}`);
  }
  for (const problem of inventory.problems) console.error(`${problem.code}: ${problem.message}`);
  process.exitCode = inventory.problems.length === 0 ? 0 : 1;
}
