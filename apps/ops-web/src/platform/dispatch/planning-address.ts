import { calendarDateOf } from '../pickup/pickup-shape';
import { uuidOf } from '../staff/staff-shape';

/**
 * **The day and the hub that the pool and the builder hand each other in the address** (SLICE-002, Batch 12, finding F). The ready pool and the run builder are one workspace drawn at two addresses, and what
 * the officer chose in the pool (the day, and the hub when the switcher is on *All hubs* and they named one in the page) was the pool page's own state: the link to the builder carried neither, so the
 * builder opened on today and an officer who had planned another day saw an empty builder until they chose it again. The link now names both, and the page that opens reads them on its first render.
 *
 * **What is read is read strictly.** A day is exactly `YYYY-MM-DD` and a day that exists (the date field's own rule: a year of four figures from 1000); a hub is exactly an identifier. A value that is not
 * one is *no value*: the page's own default stands (today; the switcher's hub, the session's only hub, or the officer's choice), and the page says nothing about what the address held. **Whether a hub
 * may be used is the session's** (`authorized_hubs`, which the page judges: a hub the session does not list is no hub either), and **what the day permits is the server's** (the date field's earliest day is
 * a hint and never a rule). A day and a hub's identifier are no secret: they are what the officer is looking at, and nothing else goes in the address (no choice of visits, no reason, no name).
 */
export const PLANNING_DAY_PARAM = 'date';
export const PLANNING_HUB_PARAM = 'hub';

/** What the address of a planning page carries: the day and the hub it was sent for, each only when it is a whole one. */
export interface PlanningAddress {
  readonly day: string | undefined;
  readonly hubId: string | undefined;
}

/**
 * Whether a day is one a person has finished typing, and is whole. The date field gives each whole date on the way to the one meant (the year 2, then 20, then 202, then 2026); a year of fewer than four
 * figures is one still being typed, and is not asked of the server. The planning page and the address judge it by this one rule.
 */
export const isWholeDay = (day: string | null | undefined): day is string =>
  typeof day === 'string' && calendarDateOf(day) !== undefined && Number(day.slice(0, 4)) >= 1000;

/** What an address says of the day and the hub, read strictly: a value that is not exactly a day, or exactly an identifier, is no value. */
export function planningAddressOf(params: URLSearchParams): PlanningAddress {
  const day = params.get(PLANNING_DAY_PARAM);
  return {
    day: isWholeDay(day) ? day : undefined,
    hubId: uuidOf(params.get(PLANNING_HUB_PARAM)),
  };
}

/**
 * The path of a planning page with the day and the hub the officer is looking at: **only a day and a hub that would be read back are written** (what was typed is never put in an address as it was), and a page
 * with neither is its plain path. The day comes first, so that the same pool is always the same address.
 */
export function planningPathOf(
  path: '/ready-pool' | '/delivery-runs/new',
  carried: { readonly day: string | undefined; readonly hubId: string | undefined },
): string {
  const params = new URLSearchParams();
  if (isWholeDay(carried.day)) params.set(PLANNING_DAY_PARAM, carried.day);
  const hub = uuidOf(carried.hubId);
  if (hub !== undefined) params.set(PLANNING_HUB_PARAM, hub);
  const search = params.toString();
  return search === '' ? path : `${path}?${search}`;
}
