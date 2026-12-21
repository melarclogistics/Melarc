import { randomUUID } from 'node:crypto';

import { BUNDLE_IDS } from '../../../src/tools/seed/bundles.js';
import { HUB_A } from './staff-routes.js';
import type { Admin } from './admin.js';

/** What these helpers need of a test's routes: the administrator's connection. */
interface WithAdmin {
  readonly admin: Pick<Admin, 'query'>;
}

/**
 * What the tests of an order's promise arrange (SLICE-002, task B5): a fixture bundle that may revise and read it (a copy of Operations Staff's grants, which hold both keys since migration 0223), the hub's window of days for a routine reschedule (an OPEN setting that has no value until the owner sets one), and the dates a test names.
 */

/** A fixture bundle: a copy of Operations Staff's grants, the two keys of the promise among them. */
export async function bundleThatRevises(routes: WithAdmin): Promise<string> {
  const id = randomUUID();
  await routes.admin.query(
    `insert into role_bundle (id, name, audience, privileged)
     select $1::uuid, 'Reviser ' || $1::text, audience, privileged from role_bundle where id = $2`,
    [id, BUNDLE_IDS.opsStaff],
  );
  await routes.admin.query(
    `insert into role_bundle_grant (bundle_id, permission_key, hub_scope, ownership_scope, tier)
     select $1::uuid, permission_key, hub_scope, ownership_scope, tier from role_bundle_grant where bundle_id = $2`,
    [id, BUNDLE_IDS.opsStaff],
  );
  return id;
}

/** The hub's window of days from the original scheduled date, as the owner would set it (a new version each time, in force from now). */
export async function setRescheduleWindow(routes: WithAdmin, days: number): Promise<void> {
  await routes.admin.query(
    `insert into hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
     select $1, $2, 'delivery_reschedule_window_days', '', coalesce(max(version), 0) + 1, to_jsonb($3::integer), 'days', clock_timestamp(), $4
       from hub_setting where hub_id = $2 and setting_key = 'delivery_reschedule_window_days' and scope_ref = ''`,
    [randomUUID(), HUB_A, days, randomUUID()],
  );
}

/** A calendar day some days after another, as `YYYY-MM-DD`. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The ISO weekday of a calendar day: 1 for Monday to 7 for Sunday. */
export function weekdayOf(date: string): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * The days that probe a limit of the hub's window (Batch 14's repairs): the last operating day at or inside the limit, and the first operating day strictly after it. The hub does not work on a Sunday, so a probe that lands on one is
 * refused as `not_an_operating_day` (Sunday's own refusal) and never as `beyond_window`: with the limit on a Saturday the day after it is a Sunday, and the first operating day after it is the Monday.
 */
export function windowProbes(limit: string): { within: string; beyond: string } {
  let within = limit;
  while (weekdayOf(within) === 7) within = addDays(within, -1);
  let beyond = addDays(limit, 1);
  while (weekdayOf(beyond) === 7) beyond = addDays(beyond, 1);
  return { within, beyond };
}

/** The first day after `date` that falls on the weekday (1 Monday to 7 Sunday), at least `from` days on. */
export function nextWeekday(date: string, weekday: number, from = 1): string {
  let candidate = addDays(date, from);
  while (weekdayOf(candidate) !== weekday) candidate = addDays(candidate, 1);
  return candidate;
}
