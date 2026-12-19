import type { Page, Route } from '@playwright/test';

import { COMMITMENT_ORDER, MOVED_ONCE, listBody } from '../../../src/test-support/commitment-data';
import {
  CONFIRMATION_HUB_ID,
  ORDER_A,
  ORDER_B,
  contactsBody,
  heldPageBody,
  heldParcel,
  maskedCard,
  queueItem,
  queuePageBody,
  reasonsBody,
  record,
} from '../../../src/test-support/confirmation-data';
import {
  LOCATION_ETAG,
  LOCATION_ORDER_ID,
  appliedByRule,
  locationChange,
  locationList,
} from '../../../src/test-support/location-data';
import {
  PLANNING_HUB_ID,
  ZONE_LABONE,
  poolItem,
  poolPage,
  runItem,
  runsPage,
} from '../../../src/test-support/planning-fixture';
import { riderDetailFixture, riderFixture } from '../../../src/test-support/rider-fixture';
import {
  RIDER_ID,
  RUN_HUB_ID,
  RUN_ID,
  readinessPage,
  runFixture,
} from '../../../src/test-support/run-data';
import { answerQueueSummary } from './queue-summary';

/**
 * What the browser tests of the dispatch screens (SLICE-002, E2 to E4) put in place of the API: a small stand-in for **the reads** those screens make (the session, the queue of the calls and
 * one parcel's call, the held parcels, the ready pool, the day's runs, one run, the riders' readiness), answered from the same synthetic data as the component tests (`src/test-support/*-data.ts`,
 * typed to the contract, so that the stand-in cannot drift from it). **It answers no write**: an act of these screens is a request no test of this file makes, and any request it does not know is
 * a failure of the test, answered with a network error and listed in `unexpected`, which a test asserts is empty.
 *
 * The answers carry what a staff read carries and a screen must not draw: a run's parcels come with each recipient's number in full, so a test looks for it on the page.
 */
const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

export const IDS = {
  session: '3f4c6b0e-0d8a-4a6e-9f55-1b2f0c9d7e11',
  me: '8a1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
} as const;

/** A hub of each family of the sample answers: the calls' and the pool's share one, and the run's has its own. */
export const HUBS = { calls: CONFIRMATION_HUB_ID, pool: PLANNING_HUB_ID, run: RUN_HUB_ID } as const;

/** The keys of an officer who works the calls, who builds a run, and who also plans and approves one (the approval's key is held by no real bundle; the stand-in gives it to prove no start is offered even then). */
export const KEYS = {
  calls: ['dispatch.read', 'dispatch.recipient_confirmation.work', 'settings.reason.read'],
  planner: ['dispatch.read', 'dispatch.run.create'],
  /** The officer of the two screens of an order's place and day (E5): reads both, decides a changed place and moves a day. */
  orderDay: [
    'dispatch.read',
    'dispatch.recipient_confirmation.work',
    'delivery.read',
    'delivery.commitment.revise',
    'pricing.read',
  ],
  /** An officer who only reads them. */
  orderDayReader: ['dispatch.read', 'delivery.read', 'pricing.read'],
  dispatcher: [
    'dispatch.read',
    'dispatch.run.create',
    'dispatch.run.sequence',
    'dispatch.run.assign',
    'dispatch.run.dispatch',
    'dispatch.readiness.record',
  ],
} as const satisfies Record<string, readonly string[]>;

export interface DispatchWorld {
  readonly hub: string;
  readonly permissions: readonly string[];
}

export interface DispatchApi {
  readonly world: DispatchWorld;
  /** Every request to the API as `METHOD path`, and the ones no answer exists for. */
  readonly calls: string[];
  readonly unexpected: string[];
}

const ok = (route: Route, json: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status: 200, headers: { ...JSON_HEADERS, ...headers }, json });

async function answer(route: Route, api: DispatchApi, method: string, path: string) {
  const { world } = api;
  if (method === 'GET') {
    switch (path) {
      case '/api/v1/auth/session':
        return ok(route, {
          id: IDS.session,
          principal_type: 'STAFF',
          principal_id: IDS.me,
          state: 'ACTIVE',
          permissions: world.permissions,
          issued_at: '2026-12-19T06:00:00.000Z',
          expires_at: '2026-12-19T16:00:00.000Z',
          last_activity_at: '2026-12-19T08:00:00.000Z',
          termination_reason: null,
          principal_display_name: 'Synthetic Officer',
          authorized_hubs: [{ id: world.hub, display_name: 'Accra Central' }],
        });
      case '/api/v1/recipient-confirmations':
        return ok(
          route,
          queuePageBody([
            queueItem(),
            queueItem({
              order_id: ORDER_B,
              card: maskedCard({
                order_id: ORDER_B,
                order_code: 'ACC-OR-9XM4TQ',
                recipient_name: 'Kofi Boateng',
              }),
            }),
          ]),
        );
      case `/api/v1/orders/${ORDER_A}/confirmation`:
        return ok(route, record());
      case `/api/v1/orders/${ORDER_A}/contacts`:
        return ok(route, contactsBody());
      case '/api/v1/reason-definitions':
        return ok(route, reasonsBody());
      case '/api/v1/held-parcels':
        return ok(route, heldPageBody([heldParcel()]));
      case '/api/v1/ready-pool':
        return ok(
          route,
          poolPage([
            poolItem({ letter: 'a', visit: 'a', visitSize: 2, name: 'Ama Mensah' }),
            poolItem({ letter: 'b', visit: 'a', visitSize: 2, name: 'Ama Mensah' }),
            poolItem({
              letter: 'c',
              name: 'Kojo Antwi',
              zone: { id: ZONE_LABONE, name: 'Labone', locality: 'Labone' },
            }),
          ]),
        );
      case '/api/v1/delivery-runs':
        return ok(
          route,
          world.hub === HUBS.run
            ? runsPage([runItem({ letter: 'a', rider: RIDER_ID, parcels: 2 })])
            : runsPage([
                runItem({ letter: 'a', parcels: 2 }),
                runItem({ letter: 'b', state: 'DISPATCHED', rider: RIDER_ID, parcels: 4 }),
              ]),
        );
      case `/api/v1/delivery-runs/${RUN_ID}`:
        return ok(route, runFixture(), { etag: '"run-1"' });
      case `/api/v1/orders/${LOCATION_ORDER_ID}/delivery-location-change`:
        return ok(route, locationList([locationChange(), appliedByRule()]), {
          etag: LOCATION_ETAG,
        });
      case `/api/v1/orders/${COMMITMENT_ORDER}/delivery-commitments`:
        return ok(route, listBody(MOVED_ONCE), { etag: '"com-list-v1"' });
      case '/api/v1/rider-readiness':
        return ok(route, readinessPage());
      case `/api/v1/ops/riders/${RIDER_ID}`:
        return ok(
          route,
          riderDetailFixture(riderFixture({ id: RIDER_ID, full_name: 'Kofi Rider' }), []),
          { etag: '"rd1"' },
        );
      default:
        break;
    }
  }
  api.unexpected.push(`${method} ${path}`);
  return route.abort('failed');
}

/** Answers the reads of the dispatch screens from a small world and records every request to the API. */
export async function stubDispatchApi(page: Page, world: DispatchWorld): Promise<DispatchApi> {
  const api: DispatchApi = { world, calls: [], unexpected: [] };
  await page.route('**/api/v1/**', async (route) => {
    if (await answerQueueSummary(route)) return;
    const method = route.request().method();
    const { pathname } = new URL(route.request().url());
    api.calls.push(`${method} ${pathname}`);
    await answer(route, api, method, pathname);
  });
  return api;
}
