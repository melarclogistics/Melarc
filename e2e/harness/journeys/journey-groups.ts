/**
 * **The two groups of the staff journeys, so that no job of CI has more to walk than its step may last** (the hosted run on 74c3f195 of 22 December 2026: with the delivery walk of SLICE-002 (E6) in the list the plain-HTTP job
 * ran out of its 26 minutes with the walk unfinished, and the HTTPS shard of Chromium was at 25 of 26 minutes with seven journeys to go; a job may last 30 minutes at most, `scripts/ci-workflow.ts`).
 *
 * - **`staff`**: every journey but the delivery walk (S0.46 to SLICE-009). It is the evidence of `AC-SLICE-000-127` and of the other rows in each engine, so the HTTPS jobs walk it in Chromium, Firefox and WebKit.
 * - **`delivery`**: the two bootstrap administrators' journeys (rows 4 and 5, and 4a) and the delivery walk (`SLICE-002 E6.n`). The walk's prelude stands on those two journeys and on nothing else (`makeOfficers`), and
 *   the walk is not evidence of an engine, so it is walked once, in the plain-HTTP Chromium run of the `integrated` job (the run that is a diagnostic of the staff journeys and whose staff journeys the three HTTPS jobs
 *   walk as evidence).
 * - **`all`**: the whole list, which is what a developer's `pnpm run test:e2e` walks (nothing else sets the variable, and a run on CI without it takes the group of its spec).
 *
 * A group is chosen by `MELARC_JOURNEY_GROUP`; a value that is not a group is refused, never read as "all" (a typo in a job would then walk the whole list and no longer fit its limit). This file holds data and the
 * reading of one value, and imports nothing, so that its test can read it without a browser.
 */
export const JOURNEY_GROUPS = ['all', 'staff', 'delivery'] as const;
export type JourneyGroup = (typeof JOURNEY_GROUPS)[number];

/** The variable that carries a run's group. */
export const JOURNEY_GROUP_VARIABLE = 'MELARC_JOURNEY_GROUP';

/** A journey of the delivery walk: its title begins with the slice and the walk's number (`SLICE-002 E6.2b the normal path...`). */
export const isDeliveryWalk = (title: string): boolean => /^SLICE-002 E6\.\d/.test(title);

/** The two journeys the delivery walk stands on: the first bootstrap administrator's setup (rows 4 and 5) and the lapsed continuation of the second (row 4a). */
export const isAdministratorSetup = (title: string): boolean =>
  /^row 4 and 5:|^row 4a:/.test(title);

/** Whether a journey, by its title, belongs to a group. The list's order is kept by whoever filters it. */
export function inGroup(title: string, group: JourneyGroup): boolean {
  switch (group) {
    case 'all':
      return true;
    case 'staff':
      return !isDeliveryWalk(title);
    case 'delivery':
      return isDeliveryWalk(title) || isAdministratorSetup(title);
  }
}

/**
 * Reads the value of `MELARC_JOURNEY_GROUP`: the group it names, the `fallback` when it is unset or blank, and a refusal (a thrown error) for anything else, so that a mistake in a workflow is a failed step and not a
 * run of the wrong list.
 */
export function journeyGroupFrom(value: string | undefined, fallback: JourneyGroup): JourneyGroup {
  if (value === undefined || value.trim() === '') return fallback;
  const group = JOURNEY_GROUPS.find((each) => each === value.trim());
  if (group === undefined) {
    throw new Error(
      `${JOURNEY_GROUP_VARIABLE} is "${value}", which is not a group of the journeys. Use one of: ${JOURNEY_GROUPS.join(', ')}.`,
    );
  }
  return group;
}
