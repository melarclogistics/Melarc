import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  errorResponse,
  installFakeApi,
  json,
  type FakeApi,
} from '../../../../test-support/fake-api';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import {
  dayInDays,
  OTHER_HUB_ID,
  PLANNING_HUB_ID,
  PLANNING_HUBS,
  orderId,
  runId,
  runItem,
  runsPage,
} from '../../../../test-support/planning-fixture';
import { openPlanning, queryOf } from '../../../../test-support/planning-world';
import { renderApp } from '../../../../test-support/render-app';
import { sessionWith, staffApi } from '../../../../test-support/staff-api';
import { todayText } from '../../../../platform/time/format-time';
import { RUN_STATE_MAP, reviewAddressOf, reviewTooManyWords } from '../run/run-presentation';

// The address of a review is asked of `reviewAddressOf`, which is the real function in every test but the one that says what the list does with a refusal: a hundred and one boxes are a hundred and one
// presses, and what a hundred and one runs are refused for is held by the unit test of the function itself (`run-presentation.test.ts`).
vi.mock('../run/run-presentation', async (importOriginal) => {
  const original = await importOriginal<typeof import('../run/run-presentation')>();
  return { ...original, reviewAddressOf: vi.fn(original.reviewAddressOf) };
});

/**
 * The day's delivery runs (`/delivery-runs`, R11; SLICE-002, E3): a list of summaries read for one day, narrowed by what the server filters, that **never asks for a run's detail** and says nothing of a run's
 * visits, approval or collection, with runs chosen across pages for the review of their loads. The words are the screens' drafts.
 */
const DRAFT_WITH_RIDER = runItem({
  letter: 'a',
  rider: orderId('r'),
  released: '2026-12-21T07:30:00.000Z',
  parcels: 4,
});
const DRAFT_NO_RIDER = runItem({ letter: 'b', parcels: 2 });
const RECEIVED = runItem({ letter: 'c', state: 'DISPATCHED', rider: orderId('r'), parcels: 5 });
const NO_COUNT = runItem({ letter: 'd', parcels: null });
const CANCELLED = runItem({ letter: 'e', state: 'CANCELLED', parcels: 1 });

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  restoreRoom();
});

const open = (
  handlers: Parameters<typeof openPlanning>[1] = {},
  path = '/delivery-runs',
  keys?: readonly string[],
) => {
  const world = openPlanning(path, {
    ...(keys === undefined ? {} : { keys }),
    ...handlers,
    handlers: {
      'GET /delivery-runs': () =>
        json(200, runsPage([DRAFT_WITH_RIDER, DRAFT_NO_RIDER, RECEIVED, NO_COUNT, CANCELLED])),
      ...handlers.handlers,
    },
  });
  api = world.api;
  return world.view;
};
const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Delivery runs' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const alertSaying = async (text: string | RegExp): Promise<HTMLElement> =>
  waitFor(() => {
    const said = screen
      .getAllByRole('alert')
      .find((alert) =>
        text instanceof RegExp ? text.test(alert.textContent) : alert.textContent.includes(text),
      );
    if (said === undefined) throw new Error('No alert says it yet');
    return said;
  });
const asked = () =>
  api.requests.filter((request) => new URL(request.url).pathname === '/api/v1/delivery-runs');

describe('the delivery runs: what the list shows', () => {
  // Break caught: a run's detail read for each row, a figure the list does not have made up, or an approval taken from a draft.
  it('lists the day’s runs from the list alone, with no detail read, and says what the list does not hold', async () => {
    open();
    const rows = within(await table()).getAllByRole('rowheader');
    expect(rows).toHaveLength(5);
    const first = within(rows[0]?.closest('tr') as HTMLElement);
    expect(first.getByRole('link', { name: 'ACC-DR-AAA333' })).toHaveAttribute(
      'href',
      `/delivery-runs/${runId('a')}`,
    );
    expect(first.getByText(RUN_STATE_MAP.DRAFT.label)).toBeVisible();
    expect(first.getByText('4 parcels')).toBeVisible();
    expect(first.getByText('Rider assigned')).toBeVisible();
    const second = within(rows[1]?.closest('tr') as HTMLElement);
    expect(second.getByText('No rider yet')).toBeVisible();
    expect(second.getByText('Not released for calls')).toBeVisible();
    expect(
      within(rows[2]?.closest('tr') as HTMLElement).getByText(RUN_STATE_MAP.DISPATCHED.label),
    ).toBeVisible();
    expect(
      within(rows[3]?.closest('tr') as HTMLElement).getByText('Not stated by this list'),
    ).toBeVisible();
    expect(screen.getByText(/never taken from its being a draft/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/Approved|collection:|visits:/);
    // Read once: no run's own page was read for a row, and the day and hub of the list are asked.
    expect(
      api.requests.filter((request) =>
        /\/delivery-runs\/[0-9a-f-]{36}$/.test(new URL(request.url).pathname),
      ),
    ).toEqual([]);
    expect(asked()).toHaveLength(1);
    expect(queryOf(api, '/delivery-runs').get('service_date')).toBe(todayText());
    // A session of one hub has nothing to narrow: the list asks for no hub, and the server gives the hubs of the grant.
    expect(queryOf(api, '/delivery-runs').has('hub_id')).toBe(false);
    expect(queryOf(api, '/delivery-runs').has('unassigned')).toBe(false);
  });

  // Break caught: a rider's readiness asked for each run, or drawn for a run that is not a draft.
  it('reads the riders’ readiness once for the page and tells a draft’s rider’s state', async () => {
    open({
      handlers: {
        'GET /rider-readiness': () =>
          json(200, {
            items: [
              {
                rider_id: orderId('r'),
                responsible_hub_id: PLANNING_HUB_ID,
                service_date: todayText(),
                status: 'CHECKED_IN',
                motorcycle: { registration: 'GR-1234-26', serviceable: true, blocked: false },
                ready: true,
                failures: [],
                recorded_at: null,
                recorded_by_actor_type: null,
              },
            ],
            next_page_token: null,
            open_reports: [],
          }),
      },
    });
    await table();
    expect(await screen.findByText(/Ready for the release/)).toBeVisible();
    expect(api.requests.filter((request) => request.url.includes('/rider-readiness'))).toHaveLength(
      1,
    );
    expect(queryOf(api, '/rider-readiness').get('service_date')).toBe(todayText());
  });
});

describe('the delivery runs: the filters', () => {
  // Break caught: a filter done in the browser on what a page happens to hold, or one the address cannot carry.
  it('asks the server for the state, the day and the runs without a rider, and keeps them in the address', async () => {
    const view = open();
    await table();
    await view.user.click(screen.getByRole('tab', { name: RUN_STATE_MAP.DRAFT.label }));
    await waitFor(() => {
      expect(queryOf(api, '/delivery-runs').get('state')).toBe('DRAFT');
    });
    expect(view.router.state.location.search).toBe('?state=DRAFT');

    await view.user.click(screen.getByRole('button', { name: /Filter/ }));
    await view.user.click(
      await screen.findByRole('checkbox', { name: 'Only runs without a rider' }),
    );
    await waitFor(() => {
      expect(queryOf(api, '/delivery-runs').get('unassigned')).toBe('true');
    });
    expect(queryOf(api, '/delivery-runs').get('state')).toBe('DRAFT');
    expect(view.router.state.location.search).toBe('?state=DRAFT&unassigned=true');
    expect(await screen.findByText('Without a rider')).toBeVisible();

    await view.user.click(await screen.findByRole('checkbox', { name: 'Every day' }));
    await waitFor(() => {
      expect(queryOf(api, '/delivery-runs').has('service_date')).toBe(false);
    });
    expect(view.router.state.location.search).toBe('?state=DRAFT&date=any&unassigned=true');
  });

  it('treats a value in the address that is not a filter as no filter', async () => {
    open({}, '/delivery-runs?state=APPROVED&date=tomorrow&unassigned=maybe');
    await table();
    const query = queryOf(api, '/delivery-runs');
    expect(query.has('state')).toBe(false);
    expect(query.get('service_date')).toBe(todayText());
    expect(query.has('unassigned')).toBe(false);
  });
});

describe('the delivery runs: choosing runs to review', () => {
  // Break caught: a run chosen that cannot be reviewed, a choice lost when the page turns, or a bulk act that approves from the list.
  it('chooses draft and received runs across pages and opens the review of them, and approves nothing', async () => {
    const view = open({
      handlers: {
        'GET /delivery-runs': (request) =>
          new URL(request.url).searchParams.get('page_token') === 'p2'
            ? json(200, runsPage([RECEIVED]))
            : json(200, runsPage([DRAFT_WITH_RIDER, CANCELLED], 'p2')),
      },
    });
    await table();
    // A cancelled run has no box: there is no load to review.
    expect(
      screen.getByRole('checkbox', { name: 'Choose ACC-DR-EEE333 for review' }),
    ).toBeDisabled();
    await view.user.click(
      screen.getByRole('checkbox', { name: 'Choose ACC-DR-AAA333 for review' }),
    );
    await view.user.click(await screen.findByRole('button', { name: 'Next page' }));
    await view.user.click(
      await screen.findByRole('checkbox', { name: 'Choose ACC-DR-CCC333 for review' }),
    );
    await view.user.click(await screen.findByRole('button', { name: 'Review 2 runs' }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe('/delivery-runs/review');
    });
    expect(new URLSearchParams(view.router.state.location.search).getAll('run')).toEqual([
      runId('a'),
      runId('c'),
    ]);
    expect(await screen.findByText('The review of several runs')).toBeVisible();
    expect(api.requests.some((request) => request.method !== 'GET')).toBe(false);
  });
});

describe('the delivery runs: more runs chosen than a review holds', () => {
  // Break caught: a review opened for more runs than it holds with the address cut to fit (the rest of the choice lost without a word), or a refusal that clears the choice, or words that stay once the choice has changed.
  it('says in words that the choice is too long, opens nothing, keeps the choice, and takes the words away when the choice changes', async () => {
    const view = open();
    await table();
    const box = screen.getByRole('checkbox', { name: 'Choose ACC-DR-AAA333 for review' });
    await view.user.click(box);
    vi.mocked(reviewAddressOf).mockReturnValueOnce({ refused: reviewTooManyWords(101) });
    await view.user.click(await screen.findByRole('button', { name: 'Review 1 run' }));

    expect(
      await screen.findByText(/You chose 101 runs\. A review holds at most 100/),
    ).toBeVisible();
    expect(view.router.state.location.pathname).toBe('/delivery-runs');
    expect(screen.getByRole('checkbox', { name: 'Choose ACC-DR-AAA333 for review' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Review 1 run' })).toBeVisible();

    // The choice changes: the words are gone, and the review opens with the runs chosen.
    await view.user.click(
      screen.getByRole('checkbox', { name: 'Choose ACC-DR-BBB333 for review' }),
    );
    expect(screen.queryByText(/You chose 101 runs/)).toBeNull();
    await view.user.click(await screen.findByRole('button', { name: 'Review 2 runs' }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe('/delivery-runs/review');
    });
    expect(new URLSearchParams(view.router.state.location.search).getAll('run')).toEqual([
      runId('a'),
      runId('b'),
    ]);
    expect(api.requests.some((request) => request.method !== 'GET')).toBe(false);
  });
});

describe('the delivery runs: coming back', () => {
  // Break caught: a place lost when an officer opens a run and comes back, or one given back to another filter.
  it('brings the officer back to the page and the filters they left when they open a run and return', async () => {
    const view = open(
      {
        handlers: {
          'GET /delivery-runs': (request) =>
            new URL(request.url).searchParams.get('page_token') === 'p2'
              ? json(200, runsPage([RECEIVED]))
              : json(200, runsPage([DRAFT_WITH_RIDER], 'p2')),
        },
      },
      '/delivery-runs?state=DRAFT',
    );
    await table();
    await view.user.click(await screen.findByRole('button', { name: 'Next page' }));
    const second = await screen.findByRole('link', { name: 'ACC-DR-CCC333' });
    await view.user.click(second);
    expect(await screen.findByText('A saved run’s page')).toBeVisible();
    await view.router.navigate(-1);
    expect(await screen.findByRole('link', { name: 'ACC-DR-CCC333' })).toBeVisible();
    expect(view.router.state.location.search).toBe('?state=DRAFT');
    expect(queryOf(api, '/delivery-runs').get('page_token')).toBe('p2');
  });
});

describe('the delivery runs: who may do what', () => {
  it('offers the builder to an officer who may build a run', async () => {
    open();
    expect(await screen.findByRole('link', { name: 'Build a delivery run' })).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${todayText()}`,
    );
  });

  it('offers none to an officer who may only read', async () => {
    open({}, '/delivery-runs', ['dispatch.read']);
    await table();
    expect(screen.queryByRole('link', { name: 'Build a delivery run' })).toBeNull();
  });
});

/**
 * **The ways on to the pool and the builder name the day and the hub the list is showing** (SLICE-002, Batch 12, finding F): a list of another day that leads to a builder which opens on today is the same
 * lost context as the pool's own link. A list of every day names no day, and the page that opens decides its own.
 */
describe('the delivery runs: the ways on to the pool and the builder carry the list’s day and hub', () => {
  const ANOTHER_DAY = dayInDays(2);

  // Break caught: the builder reached from the list of another day opening on today.
  it('name the day the list shows, and no hub for a session that has one hub and no choice', async () => {
    open({}, `/delivery-runs?date=${ANOTHER_DAY}`);
    await table();
    expect(screen.getByRole('link', { name: 'Build a delivery run' })).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${ANOTHER_DAY}`,
    );
    expect(screen.getByRole('link', { name: 'Open the ready pool' })).toHaveAttribute(
      'href',
      `/ready-pool?date=${ANOTHER_DAY}`,
    );
  });

  // Break caught: the hub the switcher chose left out of the way on, so that the builder asks again for a hub the officer had already narrowed the screens to.
  it('name the hub the switcher chose', async () => {
    const view = open({ hubs: PLANNING_HUBS }, `/delivery-runs?date=${ANOTHER_DAY}`);
    await table();
    expect(screen.getByRole('link', { name: 'Build a delivery run' })).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${ANOTHER_DAY}`,
    );
    await view.user.click(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Hub: All hubs' }),
    );
    await view.user.click(await screen.findByRole('menuitemradio', { name: 'Kumasi Hub' }));
    await table();

    expect(screen.getByRole('link', { name: 'Build a delivery run' })).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${ANOTHER_DAY}&hub=${OTHER_HUB_ID}`,
    );
    expect(screen.getByRole('link', { name: 'Open the ready pool' })).toHaveAttribute(
      'href',
      `/ready-pool?date=${ANOTHER_DAY}&hub=${OTHER_HUB_ID}`,
    );
  });

  // Break caught: a day made up for a list of every day, so that the builder opens on a day nobody chose.
  it('name no day for a list of every day', async () => {
    open({}, '/delivery-runs?date=any');
    await table();
    expect(screen.getByRole('link', { name: 'Build a delivery run' })).toHaveAttribute(
      'href',
      '/delivery-runs/new',
    );
    expect(screen.getByRole('link', { name: 'Open the ready pool' })).toHaveAttribute(
      'href',
      '/ready-pool',
    );
  });
});

describe('the delivery runs: a narrow room', () => {
  // Break caught: the cards missing a fact of the table, or the box and the link out of reach.
  it('draws each run as a card with its facts, its link and its box', async () => {
    narrowRoom();
    open();
    const link = await screen.findByRole('link', { name: 'ACC-DR-AAA333' });
    expect(link).toHaveAttribute('href', `/delivery-runs/${runId('a')}`);
    expect(screen.queryByRole('table', { name: 'Delivery runs' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Choose ACC-DR-AAA333 for review' })).toBeVisible();
    expect(screen.getAllByText('Rider assigned').length).toBeGreaterThan(0);
  });
});

describeInterfaceStates('the delivery runs', {
  loading: {
    test: async () => {
      open({ handlers: { 'GET /delivery-runs': () => new Promise<Response>(() => undefined) } });
      expect(await screen.findByText('Loading delivery runs')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open({ handlers: { 'GET /delivery-runs': () => json(200, runsPage([])) } });
      expect(await screen.findByRole('heading', { name: 'No delivery runs yet' })).toBeVisible();
      expect(screen.getByText(/A delivery run is saved from the ready pool/)).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      open({
        handlers: {
          'GET /delivery-runs': () =>
            errorResponse(400, 'VALIDATION_FAILED', {
              violations: [{ in: 'query', pointer: '/service_date', rule: 'format' }],
            }),
        },
      });
      await alertSaying(/That filter was not accepted/);
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open({ handlers: { 'GET /delivery-runs': () => errorResponse(500, 'INTERNAL_ERROR') } });
      await alertSaying(/The delivery runs could not be loaded/);
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let first = true;
      const view = open({
        handlers: {
          'GET /delivery-runs': () => {
            if (first) {
              first = false;
              return errorResponse(500, 'INTERNAL_ERROR');
            }
            return json(200, runsPage([DRAFT_NO_RIDER]));
          },
        },
      });
      await view.user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(await screen.findByRole('link', { name: 'ACC-DR-BBB333' })).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      // A saved place in the list that the server will not open any more: told as that, with the way out that works.
      const view = open({
        handlers: {
          'GET /delivery-runs': (request) =>
            new URL(request.url).searchParams.has('page_token')
              ? errorResponse(400, 'VALIDATION_FAILED', {
                  violations: [{ in: 'query', pointer: '/page_token', rule: 'format' }],
                })
              : json(200, runsPage([DRAFT_NO_RIDER], 'old')),
        },
      });
      await table();
      await view.user.click(await screen.findByRole('button', { name: 'Next page' }));
      await alertSaying(/That page of the runs could not be opened/);
      await view.user.click(screen.getByRole('button', { name: 'Back to first page' }));
      expect(await screen.findByRole('link', { name: 'ACC-DR-BBB333' })).toBeVisible();
    },
  },
  success: {
    test: async () => {
      open();
      expect(await screen.findByRole('link', { name: 'ACC-DR-AAA333' })).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      api = installFakeApi(staffApi(sessionWith([])));
      renderApp('/delivery-runs');
      expect(await screen.findByText(/Your account can’t see delivery runs/)).toBeVisible();
    },
  },
});
