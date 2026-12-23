import { test } from '@playwright/test';

import {
  BLOCKED_ROWS,
  WALK_CLASSIFICATION,
  annotationTypeOf,
  blockedSummary,
  classificationLines,
  describeClassifiedWalk,
  walkStepTitle,
} from './delivery-blocked-rows.ts';

/**
 * **The walk IDs of SLICE-002's walk that E6 does not walk, declared by name and by class** (SLICE-002 task E6, the journey E6.6). The plan's E6 says "Where a step cannot be walked, the journey says so by name and the
 * acceptance record says why", and the owner's instruction for it "For a step that cannot be performed, name the missing operation or approved prerequisite and the precise row. Do not invent data or treat a
 * simulated action as integrated proof." Since Batch 12 (the owner's instruction to reclassify E6.6 by walk ID) this journey is **one step for each walk ID** (`delivery-blocked-rows.ts`: `WALK_CLASSIFICATION`, one class and one
 * sentence for each ID, and what can be walked of it on a day the hub does not work and on a day it does), **each skipped with its sentence as its reason**, and **the journey ends skipped, with one line that counts them**:
 * a skip is reported by the harness as blocked and never as passed, as the journeys that find the hub closed on a Sunday are.
 *
 * **The classes** (ten): `FEASIBLE_NOW` (nothing but the walk is missing: **a skipped step of this class is a walk to write, not a walk that is blocked**), `NEEDS_CHECKER_PATH`, `NEEDS_FIXTURE`, `NEEDS_DECISION`,
 * `NEEDS_SCHEDULER_OR_TIME`, `NEEDS_CALENDAR`, `NEEDS_FAILURE_MADE`, `NEEDS_LATER_SLICE`, `API_LEVEL_RACE` (**a race, proved at the API by the race tests of E7 and never walked in a browser: not a later slice's**) and
 * `NEEDS_OPERATION`. The step's annotation says which kind of skip it is (`blocked`, `not-yet-walked` or `proved-at-the-api`), and the classes are counted in one annotation.
 *
 * **What a journey walks is not here.** A walk that a journey of E6 walks leaves this list **in the change that walks it** (a unit test fails when a walk is classified and no declaration names it, or the other way round):
 * round 2 of Batch 12 took out X29 (E6.3b: a refusal and a disputed fee held and listed) and the ordinary-against-batch declaration (E6.3a: the pool and a draft of each, apart from the scheduler), and walks X79's refusal
 * after the receipt in E6.2b; **Batch 13 (B4) wrote E6.3c, the recipient-pays leg of X66 (a day that changes the price: asked, refused for want of the recipient's agreement, agreed on a call and approved by a second officer), which
 * passed once in the hosted run of 22 December 2026, and left the sender-paying leg of the row here, a fixture branch of its own**; the legs of an ID that stay behind are told in the ID's own two legs.
 *
 * **The criteria it asserts**: none. **No criterion is claimed by a step that is skipped**: each step names the criteria its walk would prove, and the database test that proves them at the API, so that what is blocked
 * is never read as proved by this file.
 *
 * **What is real and what stands in**: nothing runs. The journey makes no request, reads no database and no sink, and signs in nobody; it uses none of the stack. Its annotations say so.
 *
 * **What it does not walk, and why**: every walk ID it names, for the reasons each step gives. It does not name the rows that the journeys E6.1 to E6.5 walk, and it does not name every row of the acceptance record that
 * no journey of E6 walks: the plan's E6 and the owner's instruction name these, and the others are the database tests' (their records are in the acceptance record's sections 1 and 2).
 *
 * **The day and the evidence.** It needs no day of the hub: it is skipped on every day, Sundays included. It is registered in the one list and so runs in the three engines over HTTPS too, where it is skipped as well:
 * **a blocked row stays blocked in the hosted run, and the evidence of the rows that can be walked is owed to that run**. The unit test of the list (`delivery-blocked-rows.test.ts`) holds it to the documents it quotes.
 */
export async function rowsThatCannotBeWalked(): Promise<void> {
  test.info().annotations.push({
    type: 'evidence',
    description:
      'none: this journey runs nothing against the stack (no request, no database, no sink, no sign-in); it declares the walk IDs of the acceptance record that E6 does not walk, by class, and each is skipped, never passed',
  });
  test.info().annotations.push({
    type: 'classes',
    description: classificationLines(WALK_CLASSIFICATION).join('; '),
  });
  for (const entry of WALK_CLASSIFICATION) {
    await test.step(walkStepTitle(entry), (step) => {
      test.info().annotations.push({
        type: annotationTypeOf(entry),
        description: describeClassifiedWalk(entry, BLOCKED_ROWS),
      });
      step.skip(true, entry.sentence);
    });
  }
  test.skip(true, blockedSummary(BLOCKED_ROWS));
}
