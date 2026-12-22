import { PlanningWorkspace } from './PlanningWorkspace';

/**
 * The ready pool (surfaces/ops-portal.md, `/ready-pool`, row R9; `listReadyPool`): the parcels of a day that are cleared, available and on no run, by zone, with their visits and their priority, and the
 * held work beside them, never selectable. The visits chosen here are the load being proposed, and the way on is *Review and save this run*. See `PlanningWorkspace`.
 */
export function ReadyPoolPage() {
  return <PlanningWorkspace mode="pool" />;
}
