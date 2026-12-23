import type pg from 'pg';

import {
  dayEndSecondsOf,
  deferUnlessTheDayStaysOpen,
  type HubInstant,
  type OpenDayNeed,
} from '../../../src/test-support/hub-day.js';
import { manifestDays, type ManifestDays } from './manifest-days.js';
import { HUB_A } from './staff-routes.js';

/**
 * The hub's clock and the end of its operating day, **as the database holds them**, for the cases that arrange a live day (review of PR #158, 23 December 2026): the post-merge run on `main` crossed 23:59 and twelve
 * cases of three files failed on what a day that had ended refuses. The decision is `deferUnlessTheDayStaysOpen` (`src/test-support/hub-day.ts`, proved by instants it is given); this reads the two facts it judges.
 */

/** The hub's clock now, on the database's own time (Africa/Accra): the day and the seconds since the hub's midnight. */
export async function hubInstant(client: Pick<pg.Client, 'query'>): Promise<HubInstant> {
  const found = await client.query<{ day: string; seconds: number }>(
    `select to_char((clock_timestamp() at time zone 'Africa/Accra')::date, 'YYYY-MM-DD') as day,
            floor(extract(epoch from (clock_timestamp() at time zone 'Africa/Accra')::time))::int as seconds`,
  );
  const row = found.rows[0];
  if (row === undefined) throw new Error('the database gave no time');
  return { day: row.day, secondsOfDay: row.seconds };
}

/** The end of the hub's operating day in force now, the test's own cutoff, as the seconds since midnight: the hub's setting `delivery_operating_day_end`, which a file arranged (23:59 by the seed and the fixtures). */
export async function dayEndInForce(
  client: Pick<pg.Client, 'query'>,
  hub: string = HUB_A,
): Promise<number> {
  const found = await client.query<{ value: string }>(
    `select value #>> '{}' as value from hub_setting
      where hub_id = $1 and setting_key = 'delivery_operating_day_end' and scope_ref = '' and effective_from <= clock_timestamp()
      order by effective_from desc, version desc limit 1`,
    [hub],
  );
  const value = found.rows[0]?.value;
  if (value === undefined) {
    throw new Error(
      'the hub has no end of its operating day: a case that needs a live day cannot be judged',
    );
  }
  return dayEndSecondsOf(value);
}

/**
 * The first line of a case, or a hook that runs before each case, that needs the hub's operating day to stay open while it runs. **It defers the case**, visibly and with its reason, when what is left of the day, to the end
 * the hub has in force, is less than the case's budget: only that case, only for those seconds, and it takes part again by itself from midnight. **When the case begins it brings `days` to the database's day**: the date a file
 * cached in its `beforeAll` can have crossed midnight since, and the arrangements that hold `days` (they read `days.today` when a case calls them) then name the day the hub is in. It never reads what a case answers: a
 * case that begins in time and fails, fails.
 */
export async function theDayStaysOpenFor(
  client: Pick<pg.Client, 'query'>,
  days: ManifestDays,
  need: OpenDayNeed,
): Promise<void> {
  deferUnlessTheDayStaysOpen(await hubInstant(client), await dayEndInForce(client), need);
  Object.assign(days, await manifestDays(client));
}
