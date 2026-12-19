import { installFakeApi, json, type FakeApi, type Handler } from './fake-api';
import { PLANNING_HUB_ID, poolPage, runsPage } from './planning-fixture';
import { renderApp } from './render-app';
import { sessionWith, staffApi } from './staff-api';
import { DeliveryRunsPage } from '../app/pages/dispatch/planning/DeliveryRunsPage';
import { ReadyPoolPage } from '../app/pages/dispatch/planning/ReadyPoolPage';
import { RunBuilderPage } from '../app/pages/dispatch/planning/RunBuilderPage';
import type { SignedInRoute } from '../app/navigation/route-registry';

/**
 * The planning screens' world for a page test (SLICE-002, E3): the application's own tree and client with **a registry of its own**, holding the three planning routes and a stand-in for the pages they
 * lead to (a saved run's page, the held parcels), so that a test of a planning page neither depends on nor reads another page's reads. The stand-in answers the reads a planning page makes with nothing
 * (an empty pool, no run, no held parcel) unless the test gives its own, and the test asserts that no request went unanswered.
 */
export const OFFICER_KEYS = ['dispatch.read', 'dispatch.run.create'] as const;

export const ROUTES: readonly SignedInRoute[] = [
  {
    path: '/ready-pool',
    element: <ReadyPoolPage />,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
  {
    path: '/delivery-runs/new',
    element: <RunBuilderPage />,
    access: { permission: 'dispatch.run.create' },
    menu: null,
  },
  {
    path: '/delivery-runs',
    element: <DeliveryRunsPage />,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
  {
    path: '/delivery-runs/review',
    element: <p>The review of several runs</p>,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
  {
    path: '/delivery-runs/:id',
    element: <p>A saved run’s page</p>,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
  {
    path: '/held-parcels',
    element: <p>The held parcels</p>,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
];

export interface World {
  readonly keys?: readonly string[];
  readonly hubs?: readonly { readonly id: string; readonly display_name: string }[];
  readonly handlers?: Record<string, Handler>;
}

/** The pool, the runs and the held parcels answered as nothing, and what a test adds. */
export function openPlanning(
  path: string,
  world: World = {},
): { api: FakeApi; view: ReturnType<typeof renderApp> } {
  const api = installFakeApi(
    staffApi(
      sessionWith(world.keys ?? OFFICER_KEYS, {
        authorized_hubs: [
          ...(world.hubs ?? [{ id: PLANNING_HUB_ID, display_name: 'Accra Central' }]),
        ],
      }),
      {
        'GET /ready-pool': () => json(200, poolPage([])),
        'GET /delivery-runs': () => json(200, runsPage([])),
        'GET /held-parcels': () => json(200, { items: [], next_page_token: null }),
        'GET /rider-readiness': () =>
          json(200, { items: [], next_page_token: null, open_reports: [] }),
        ...world.handlers,
      },
    ),
  );
  return { api, view: renderApp(path, [], ROUTES) };
}

/** The query of the last request a test's pool read sent. */
export const queryOf = (
  api: Pick<FakeApi, 'requests'>,
  route: string,
  index = -1,
): URLSearchParams => {
  const found = api.requests.filter(
    (request) => new URL(request.url).pathname === `/api/v1${route}`,
  );
  return new URL(found.at(index)?.url ?? 'http://x/').searchParams;
};
