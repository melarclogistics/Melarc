import { test } from '@playwright/test';

import { BLOCKED_ROWS, blockedSummary, describeBlockedRow } from './delivery-blocked-rows.ts';

/**
 * **The rows of SLICE-002's walk that cannot be walked in this slice, declared by name** (SLICE-002 task E6, the journey E6.6). The plan's E6 says "Where a step cannot be walked, the journey says so by name and the
 * acceptance record says why", and the owner's instruction for it "For a step that cannot be performed, name the missing operation or approved prerequisite and the precise row. Do not invent data or treat a
 * simulated action as integrated proof." This journey is that declaration, **one step for each walk** (`delivery-blocked-rows.ts`: the rows of the acceptance record, what is missing, the record's own words for why,
 * the criteria the walk would prove and the database test that proves it at the API today), **each step skipped with what is missing as its reason**, and **the journey ends skipped, with one line that counts them**:
 * a skip is reported by the harness as blocked and never as passed, as the journeys that find the hub closed on a Sunday are.
 *
 * **The walk's ids**: the rows named in the steps (the scheduled morning text, the early send followed by the scheduler, one enabled and one disabled zone, a split fee, a failed first day, the assistance request of the
 * second day, a successful retry of a notice, an individual sender with no portal account, a day that changes the price, a vendor-paid or an outbound order cleared for dispatch, the rider's door, a real provider and the
 * races), and the three the other journeys of E6 found blocked as they walked (a parcel taken off a run for a predefined reason, the carry on two attempts a quarter of an hour apart, a parcel held as not recovered by a
 * recall).
 *
 * **The criteria it asserts**: none. **No criterion is claimed by a step that is skipped**: each step names the criteria its walk would prove, and the database test that proves them at the API, so that what is blocked
 * is never read as proved by this file.
 *
 * **What is real and what stands in**: nothing runs. The journey makes no request, reads no database and no sink, and signs in nobody; it uses none of the stack. Its annotations say so.
 *
 * **What it does not walk, and why**: every row it names, for the reasons each step gives. It does not name the rows that the journeys E6.1 to E6.5 walk, and it does not name every row of the acceptance record that no
 * journey of E6 walks: the plan's E6 and the owner's instruction name these, and the others are the database tests' (their records are in the acceptance record's sections 1 and 2).
 *
 * **The day and the evidence.** It needs no day of the hub: it is skipped on every day, Sundays included. It is registered in the one list and so runs in the three engines over HTTPS too, where it is skipped as well:
 * **a blocked row stays blocked in the hosted run, and the evidence of the rows that can be walked is owed to that run**. The unit test of the list (`delivery-blocked-rows.test.ts`) holds it to the documents it quotes.
 */
export async function rowsThatCannotBeWalked(): Promise<void> {
  test.info().annotations.push({
    type: 'evidence',
    description:
      'none: this journey runs nothing against the stack (no request, no database, no sink, no sign-in); it declares the rows of the acceptance record that E6 cannot walk, and each is skipped, never passed',
  });
  for (const row of BLOCKED_ROWS) {
    await test.step(`${row.rows.join(', ')}: ${row.walk}`, (step) => {
      test.info().annotations.push({ type: 'blocked', description: describeBlockedRow(row) });
      step.skip(true, row.missing);
    });
  }
  test.skip(true, blockedSummary(BLOCKED_ROWS));
}
