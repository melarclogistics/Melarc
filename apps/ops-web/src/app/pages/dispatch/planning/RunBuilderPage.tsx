import { PlanningWorkspace } from './PlanningWorkspace';

/**
 * Build a delivery run (surfaces/ops-portal.md, `/delivery-runs/new`, row R10; `createDeliveryRun`): the same workspace as the ready pool, with the save. Saving reserves the parcels in a draft with no rider
 * and nothing else; the rider and the release for calls are the run's page's. See `PlanningWorkspace`.
 */
export function RunBuilderPage() {
  return <PlanningWorkspace mode="build" />;
}
