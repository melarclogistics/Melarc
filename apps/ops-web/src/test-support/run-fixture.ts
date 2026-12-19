import { json, type Handler } from './fake-api';
import { riderDetailFixture, riderFixture } from './rider-fixture';
import { RIDER_ID, RUN_HUB_ID, RUN_ID, readinessPage } from './run-data';
import { etag, sessionWith, staffApi } from './staff-api';

/**
 * The answers of the run operations for the tests of the run's page: the data of `run-data.ts`, and the API of a component test built on it.
 */
export * from './run-data';

/**
 * The API of a signed-in officer who holds `keys`, reading the run that `read` answers (and the rider's name and a ready check-in, which the run's page asks for beside it); a test adds its own
 * handlers, which win.
 */
export function runApi(
  keys: readonly string[],
  read: Handler,
  handlers: Record<string, Handler> = {},
  runId: string = RUN_ID,
): Record<string, Handler> {
  return staffApi(
    sessionWith(keys, { authorized_hubs: [{ id: RUN_HUB_ID, display_name: 'Accra Central' }] }),
    {
      [`GET /delivery-runs/${runId}`]: read,
      [`GET /ops/riders/${RIDER_ID}`]: () =>
        json(
          200,
          riderDetailFixture(riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' }), []),
          etag('rd1'),
        ),
      'GET /rider-readiness': () => json(200, readinessPage()),
      ...handlers,
    },
  );
}
