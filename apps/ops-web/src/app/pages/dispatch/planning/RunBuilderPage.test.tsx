import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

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
import {
  createdRun,
  dayInDays,
  FOREIGN_HUB_ID,
  orderId,
  OTHER_HUB_ID,
  PLANNING_HUB_ID,
  PLANNING_HUBS,
  poolItem,
  poolPage,
  reviewedOf,
  runId,
  ZONE_OSU,
} from '../../../../test-support/planning-fixture';
import { openPlanning } from '../../../../test-support/planning-world';
import { renderApp } from '../../../../test-support/render-app';
import { sessionWith, staffApi } from '../../../../test-support/staff-api';
import { todayText } from '../../../../platform/time/format-time';
import { clearPlanningDrafts } from './planning-drafts';

/**
 * Build a delivery run (`/delivery-runs/new`, R10; SLICE-002, E3): the visits chosen are saved as a draft with no rider, under a key and no version; **only a successful save reserves**, a refusal is
 * drawn on the parcel it names with the rest of the choice kept, and a lost answer is sent again under the same key. The words are the screens' drafts.
 */
const OSU = { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
const A = poolItem({ letter: 'a', zone: OSU });
const D = poolItem({ letter: 'd', zone: OSU });
const E = poolItem({ letter: 'e', zone: OSU });
const B = poolItem({ letter: 'b', zone: OSU, visit: 'b', visitSize: 2 });
const C = poolItem({ letter: 'c', zone: OSU, visit: 'b', visitSize: 2 });
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  clearPlanningDrafts();
});

const open = (
  handlers: Record<string, (request: Request) => Response | Promise<Response>> = {},
  keys?: readonly string[],
) => {
  const world = openPlanning('/delivery-runs/new', {
    ...(keys === undefined ? {} : { keys }),
    handlers: { 'GET /ready-pool': () => json(200, poolPage([A, D, E, B, C])), ...handlers },
  });
  api = world.api;
  return world.view;
};
const saves = () =>
  api.requests.filter(
    (request) => request.method === 'POST' && request.url.endsWith('/delivery-runs'),
  );
const bodyOf = async (index = -1): Promise<unknown> => saves().at(index)?.clone().json();
const choose = async (view: ReturnType<typeof renderApp>, name: string) => {
  await view.user.click(
    await screen.findByRole('checkbox', { name: `Choose the visit of ${name}` }),
  );
};
const chosenText = (text: string | RegExp) =>
  screen.findByText(text, { selector: 'p[role="status"]' });
const alertSaying = async (text: string | RegExp): Promise<HTMLElement> => {
  // The page keeps an announcer that is empty until it speaks: the alert that says something is the one asked for.
  return waitFor(() => {
    const said = screen
      .getAllByRole('alert')
      .find((alert) =>
        text instanceof RegExp ? text.test(alert.textContent) : alert.textContent.includes(text),
      );
    if (said === undefined) throw new Error('No alert says it yet');
    return said;
  });
};
const save = (view: ReturnType<typeof renderApp>) =>
  view.user.click(screen.getByRole('button', { name: 'Save as a draft run' }));

describe('saving a draft run', () => {
  // Break caught: a rider, a courier or a sequence of the page's own sent with the run, a version sent for a run that does not exist, or a save that reserves before it is answered.
  it('saves the visits in the order chosen, whole, under a key and no version, with no rider, and goes to the run', async () => {
    const view = open({
      'POST /delivery-runs': () =>
        json(
          201,
          createdRun([orderId('d'), orderId('b'), orderId('c'), orderId('a')], 'n', todayText()),
          {
            ETag: '"v1"',
          },
        ),
    });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient B');
    await choose(view, 'Recipient D');
    // The order of the stops is the officer's: Recipient D is moved to the top, and the visit of B stays whole.
    await view.user.click(
      screen.getByRole('button', { name: 'Move the visit of Recipient D earlier' }),
    );
    await view.user.click(
      screen.getByRole('button', { name: 'Move the visit of Recipient D earlier' }),
    );
    await view.user.click(
      screen.getByRole('button', { name: 'Move the visit of Recipient A later' }),
    );
    expect(await chosenText('3 visits and 4 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(saves()).toHaveLength(0);

    await save(view);
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(`/delivery-runs/${runId('n')}`);
    });
    expect(await screen.findByText('A saved run’s page')).toBeVisible();
    expect(saves()).toHaveLength(1);
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('d'), orderId('b'), orderId('c'), orderId('a')],
      service_date: todayText(),
      reviewed: reviewedOf(['d', 'b', 'c', 'a']),
    });
    const sent = saves()[0];
    expect(sent?.headers.get('Idempotency-Key')).toMatch(KEY);
    expect(sent?.headers.get('If-Match')).toBeNull();
  });

  // Break caught: a refusal that drops the whole choice, or one drawn on the wrong parcel, or a run saved once and offered again as if nothing were reserved.
  it('draws a refusal on the parcel it names, keeps the rest of the choice, and sends the next save under a new key', async () => {
    let calls = 0;
    const view = open({
      'POST /delivery-runs': () => {
        calls += 1;
        return calls === 1
          ? errorResponse(409, 'STATE_CONFLICT', {
              violations: [
                {
                  in: 'body',
                  pointer: '/order_ids/1',
                  rule: 'already_on_a_run',
                  code: 'STATE_CONFLICT',
                  delivery_run_id: runId('r'),
                  delivery_stop_id: orderId('s'),
                },
              ],
            })
          : json(201, createdRun([orderId('a'), orderId('e')], 'n', todayText()));
      },
    });
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await choose(view, 'Recipient E');
    await save(view);

    await alertSaying(/Some parcels were put on another run while you chose/);
    const refused = screen.getByRole('list', { name: 'Parcels of the visit of Recipient D' });
    expect(within(refused).getByText('This parcel was put on another run.')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Open the run that holds ACC-OR-DDD222' }),
    ).toHaveAttribute('href', `/delivery-runs/${runId('r')}`);
    // The rest is kept, and nothing is reserved: the choice is as it was.
    expect(await chosenText('3 visits and 3 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(
      screen.queryByRole('list', { name: 'Parcels of the visit of Recipient A' })?.textContent ??
        '',
    ).not.toContain('another run');

    // The officer takes the refused visit out and saves what is left: a new command, so a new key.
    await view.user.click(
      screen.getByRole('button', { name: 'Take the visit of Recipient D out of the run' }),
    );
    expect(await chosenText('2 visits and 2 parcels chosen (proposed, not saved)')).toBeVisible();
    await save(view);
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(`/delivery-runs/${runId('n')}`);
    });
    expect(saves()).toHaveLength(2);
    expect(await bodyOf(1)).toEqual({
      order_ids: [orderId('a'), orderId('e')],
      service_date: todayText(),
      reviewed: reviewedOf(['a', 'e']),
    });
    expect(saves()[0]?.headers.get('Idempotency-Key')).not.toBe(
      saves()[1]?.headers.get('Idempotency-Key'),
    );
  });

  // Break caught: a lost answer offered as a new save (a second run), or a retry under another key.
  it('sends a save whose answer was lost again under the same key, and makes one run', async () => {
    let calls = 0;
    const view = open({
      'POST /delivery-runs': () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(json(201, createdRun([orderId('a')], 'n', todayText())));
      },
    });
    await choose(view, 'Recipient A');
    await save(view);
    await alertSaying(/We could not confirm whether this was done/);
    await view.user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(`/delivery-runs/${runId('n')}`);
    });
    expect(saves()).toHaveLength(2);
    expect(saves()[0]?.headers.get('Idempotency-Key')).toBe(
      saves()[1]?.headers.get('Idempotency-Key'),
    );
    expect(await bodyOf(0)).toEqual(await bodyOf(1));
  });

  // Break caught: a departure from the priority order saved with no reason, or a reason the server asked for that the officer cannot give.
  it('asks why a higher-priority parcel of a zone is left out, from the pool and from the server, and sends the reason', async () => {
    const urgent = poolItem({ letter: 'a', zone: OSU, level: 4, facts: ['premium'] });
    const view = open({
      'GET /ready-pool': () => json(200, poolPage([urgent, D])),
      'POST /delivery-runs': () => json(201, createdRun([orderId('d')], 'n', todayText())),
    });
    await choose(view, 'Recipient D');
    const reason = await screen.findByRole('textbox', {
      name: /Why is a higher-priority parcel of a zone left out/,
    });
    await save(view);
    // The reason is needed first: nothing is sent.
    expect(saves()).toHaveLength(0);
    await view.user.type(reason, 'The road to Osu is shut until noon');
    await save(view);
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(`/delivery-runs/${runId('n')}`);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('d')],
      service_date: todayText(),
      reviewed: reviewedOf(['d']),
      priority_reason: 'The road to Osu is shut until noon',
    });
  });

  it('shows the reason the server asks for when the pool read so far did not say, and keeps the choice', async () => {
    const view = open({
      'POST /delivery-runs': () =>
        errorResponse(400, 'REASON_REQUIRED', {
          violations: [{ in: 'body', pointer: '/priority_reason', rule: 'required' }],
        }),
    });
    await choose(view, 'Recipient A');
    await save(view);
    expect(
      await screen.findByRole('textbox', {
        name: /Why is a higher-priority parcel of a zone left out/,
      }),
    ).toBeVisible();
    await waitFor(() => {
      expect(
        screen.getByText('Say why a higher-priority parcel of a zone is left out of this run.'),
      ).toBeVisible();
    });
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
  });

  it('says the day is not permitted at the day, and keeps the choice', async () => {
    const view = open({
      'POST /delivery-runs': () => errorResponse(422, 'SERVICE_DATE_NOT_PERMITTED'),
    });
    await choose(view, 'Recipient A');
    await save(view);
    expect(
      await screen.findByText(
        /Melarc delivers from Monday to Saturday, and not on a day that has passed/,
      ),
    ).toBeVisible();
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
  });

  // Break caught: a run of more than 64 parcels that the page lets through, or a limit worded as a rider's capacity.
  it('holds a run to the 64 parcels the contract allows, as a technical limit and never a rider’s capacity', async () => {
    const big = Array.from({ length: 65 }, (_, index) =>
      poolItem({ letter: String.fromCharCode(0x30 + index), zone: OSU, visit: '0', visitSize: 65 }),
    );
    const view = open({ 'GET /ready-pool': () => json(200, poolPage(big)) });
    await view.user.click(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient 0' }),
    );
    expect(await chosenText('1 visit and 65 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(screen.getByText(/A run holds at most 64 parcels/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save as a draft run' })).toBeDisabled();
    expect(document.body.textContent).not.toMatch(/capacity|rider can carry/i);
  });
});

describe('the builder: who may save, and what it says', () => {
  it('offers no save to an officer who may not build a run, and says so in words', async () => {
    api = installFakeApi(staffApi(sessionWith(['dispatch.read'])));
    renderApp('/delivery-runs/new');
    expect(
      await screen.findByText(/Your account can’t build and change delivery runs/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save as a draft run' })).toBeNull();
  });

  it('says that saving makes a draft with no rider and sends no message, and that no pickups are read before it is saved', async () => {
    open();
    expect(await screen.findByText(/Saving makes a draft with no rider/)).toBeVisible();
    expect(screen.getByText(/nothing reads them before the run is saved/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/preferred time|strict window|time slot/i);
  });

  it('asks for a hub when the session reaches several and the switcher is on all hubs', async () => {
    const world = openPlanning('/delivery-runs/new', {
      hubs: [
        { id: '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d', display_name: 'Accra Central' },
        { id: '6c7d8e9f-0a12-4b3c-8d4e-5f6a7b8c9d0e', display_name: 'Kumasi Hub' },
      ],
    });
    api = world.api;
    expect(await screen.findByText(/Planning is for one hub at a time/)).toBeVisible();
    await world.view.user.selectOptions(
      screen.getByRole('combobox', { name: /Hub of the run/ }),
      'Kumasi Hub',
    );
    await screen.findByRole('table', { name: 'Visits in the ready pool' });
    const requests = api.requests.filter((request) => request.url.includes('/ready-pool'));
    expect(new URL(requests.at(-1)?.url ?? 'http://x/').searchParams.get('hub_id')).toBe(
      '6c7d8e9f-0a12-4b3c-8d4e-5f6a7b8c9d0e',
    );
  });
});

describe('the builder: what is kept apart', () => {
  // Break caught: a parcel chosen for one hub carried into another's run, or lost when the officer looks at the other hub and comes back.
  it('keeps the choice made for one hub out of another hub’s run, and gives it back with the hub', async () => {
    const accra = '5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d';
    const kumasi = '6c7d8e9f-0a12-4b3c-8d4e-5f6a7b8c9d0e';
    const world = openPlanning('/delivery-runs/new', {
      hubs: [
        { id: accra, display_name: 'Accra Central' },
        { id: kumasi, display_name: 'Kumasi Hub' },
      ],
      handlers: {
        'GET /ready-pool': (request) =>
          json(
            200,
            poolPage(new URL(request.url).searchParams.get('hub_id') === kumasi ? [D] : [A]),
          ),
      },
    });
    api = world.api;
    const view = world.view;
    const hub = await screen.findByRole('combobox', { name: /Hub of the run/ });
    await view.user.selectOptions(hub, 'Accra Central');
    await choose(view, 'Recipient A');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: /Hub of the run/ }),
      'Kumasi Hub',
    );
    expect(await chosenText('Nothing chosen yet')).toBeVisible();
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient D' }),
    ).not.toBeChecked();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: /Hub of the run/ }),
      'Accra Central',
    );
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeChecked();
  });

  // Break caught: the browser's own warning missing while a choice that was not saved is held, or left on when nothing is.
  it('warns before a reload or a closed tab only while something chosen is not saved', async () => {
    const view = open();
    await screen.findByRole('table', { name: 'Visits in the ready pool' });
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    await choose(view, 'Recipient A');
    expect(closing()).toBe(true);
  });

  // Break caught: Enter in the search field sending the builder's form, which would save the run.
  it('applies a search on Enter and never saves the run', async () => {
    const view = open({
      'POST /ops/lookup': () => json(200, { items: [] }),
    });
    await choose(view, 'Recipient A');
    await view.user.type(
      screen.getByRole('searchbox', { name: /Search the pool/ }),
      'Recipient{Enter}',
    );
    expect(await screen.findByText('Nothing was found for that search.')).toBeVisible();
    expect(saves()).toHaveLength(0);
  });
});

/** The query each read of the pool carried. */
const poolReads = () =>
  api.requests
    .filter((request) => new URL(request.url).pathname === '/api/v1/ready-pool')
    .map((request) => new URL(request.url).searchParams);
/** A day as the date field draws it. */
const shown = (day: string) => `${day.slice(8)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
const dayField = () =>
  within(screen.getByRole('group', { name: /Service date/ })).getByRole('textbox');

/**
 * **The builder opens on what the pool was read for** (SLICE-002, Batch 12, finding F). The pool's day and hub were the pool page's own state, so the link that led to the builder carried neither and the
 * builder opened on today: an officer who had planned another day saw an empty builder until they chose it again. The address now carries them (`planning-address.ts`), the builder reads them strictly on its
 * first render, and a value that is not exactly a whole, real day or a hub the session may use is no value: the page's own default stands, and the page says nothing about it.
 */
describe('the builder opens on the day and the hub it was sent for', () => {
  const DAY = dayInDays(3);
  const pool = () => json(200, poolPage([A, D]));

  // Break caught: the builder opened on today for an officer who planned another day: the pool of today was read first and the day had to be chosen again.
  it('reads the pool of the day in the address from its first read, and never the pool of today', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}`, {
      handlers: { 'GET /ready-pool': pool },
    });
    api = world.api;
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeVisible();

    expect(dayField()).toHaveValue(shown(DAY));
    expect(poolReads().length).toBeGreaterThan(0);
    for (const read of poolReads()) expect(read.get('service_date')).toBe(DAY);
    expect(screen.queryByText('Choose a whole day.')).toBeNull();
  });

  // Break caught: the day of the pool lost between the pool and the save, so that a run chosen for another day was saved for today.
  it('saves the run for the day it opened on', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}`, {
      handlers: {
        'GET /ready-pool': pool,
        'POST /delivery-runs': () => json(201, createdRun([orderId('a')], 'n', DAY)),
      },
    });
    api = world.api;
    await choose(world.view, 'Recipient A');
    await save(world.view);
    await waitFor(() => {
      expect(saves()).toHaveLength(1);
    });
    expect(await bodyOf()).toEqual({
      order_ids: [orderId('a')],
      service_date: DAY,
      reviewed: reviewedOf(['a']),
    });
  });

  // Break caught: the hub the officer named in the pool page lost on the way (it is the page's own state when the switcher is on all hubs), so that the builder asked for a hub again and read nothing.
  it('opens on the hub in the address when the switcher is on all hubs, with no read for another', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}&hub=${OTHER_HUB_ID}`, {
      hubs: PLANNING_HUBS,
      handlers: { 'GET /ready-pool': pool },
    });
    api = world.api;
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeVisible();

    expect(screen.getByRole('combobox', { name: /Hub of the run/ })).toHaveValue(OTHER_HUB_ID);
    expect(screen.queryByText(/Planning is for one hub at a time/)).toBeNull();
    expect(poolReads().length).toBeGreaterThan(0);
    for (const read of poolReads()) {
      expect(read.get('hub_id')).toBe(OTHER_HUB_ID);
      expect(read.get('service_date')).toBe(DAY);
    }
  });

  // Break caught: a day that only looks like one taken for the day, so that the page says it shows a day it does not (or reads a pool for text the server must refuse).
  it.each([
    ['a day its month does not have', '2026-02-30'],
    ['a month that does not exist', '2026-13-01'],
    ['a word', 'tomorrow'],
    ['a day with one digit', '2026-12-2'],
    ['the form the field is typed in', '22/12/2026'],
    ['nothing', ''],
    ['a date with a time', '2026-12-22T00:00:00Z'],
  ])(
    'takes %s for no day: it opens on today and says nothing about the address',
    async (_label, bad) => {
      const world = openPlanning(`/delivery-runs/new?date=${encodeURIComponent(bad)}`, {
        handlers: { 'GET /ready-pool': pool },
      });
      api = world.api;
      expect(
        await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
      ).toBeVisible();

      expect(dayField()).toHaveValue(shown(todayText()));
      for (const read of poolReads()) expect(read.get('service_date')).toBe(todayText());
      expect(screen.queryByText('Choose a whole day.')).toBeNull();
      if (bad !== '') expect(document.body.textContent).not.toContain(bad);
    },
  );

  // Break caught: a hub the session may not use, or text that is no identifier, taken for the hub of the pool: it would be sent to the server as a hub, and the page would say it is that hub's pool.
  it.each([
    ['a hub the session does not list', FOREIGN_HUB_ID],
    ['a word', 'all'],
    ['a wildcard', '*'],
    ['an identifier with a character too many', `${OTHER_HUB_ID}0`],
    ['nothing', ''],
  ])(
    'takes %s for no hub when the switcher is on all hubs: the officer is asked for one and nothing is read',
    async (_label, bad) => {
      const world = openPlanning(`/delivery-runs/new?date=${DAY}&hub=${encodeURIComponent(bad)}`, {
        hubs: PLANNING_HUBS,
        handlers: { 'GET /ready-pool': pool },
      });
      api = world.api;

      expect(await screen.findByText(/Planning is for one hub at a time/)).toBeVisible();
      expect(screen.getByRole('combobox', { name: /Hub of the run/ })).toHaveValue('');
      expect(poolReads()).toEqual([]);
      // Nothing of the address is drawn as if it were the page's own: a hub the session does not list is named nowhere.
      expect(document.body.innerHTML).not.toContain(FOREIGN_HUB_ID);
      if (bad.length > 8) expect(document.body.innerHTML).not.toContain(bad);
    },
  );

  // Break caught: a hub of the address that is not the session's sent as the hub of the pool by a session that has only one hub.
  it('uses the one hub of a session that has one, whatever hub the address names', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}&hub=${FOREIGN_HUB_ID}`, {
      handlers: { 'GET /ready-pool': pool },
    });
    api = world.api;
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeVisible();

    expect(poolReads().length).toBeGreaterThan(0);
    for (const read of poolReads()) expect(read.get('hub_id')).toBe(PLANNING_HUB_ID);
    expect(api.requests.map((request) => request.url).join(' ')).not.toContain(FOREIGN_HUB_ID);
  });

  // Break caught: the way back to the pool that forgets what the builder shows, so that the officer comes back to today's pool with the hub to name again.
  it('gives the way back to the pool the day and the hub it shows', async () => {
    const world = openPlanning(`/delivery-runs/new?date=${DAY}&hub=${OTHER_HUB_ID}`, {
      hubs: PLANNING_HUBS,
      handlers: { 'GET /ready-pool': pool },
    });
    api = world.api;
    const back = await screen.findByRole('link', { name: 'Back to the ready pool' });
    expect(back).toHaveAttribute('href', `/ready-pool?date=${DAY}&hub=${OTHER_HUB_ID}`);
  });
});

describe('the keyboard in the load', () => {
  // Break caught: a press on a control of the load that leaves the focus on nothing (the control went with its visit, or its visit was moved in the page), so that the officer's next key starts from the top of the page.
  it('keeps the focus on the visit that moved, and gives it to a neighbour when a visit is taken out', async () => {
    const view = open();
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await choose(view, 'Recipient E');
    const control = (name: string) => screen.getByRole('button', { name });

    await view.user.click(control('Move the visit of Recipient A later'));
    expect(control('Move the visit of Recipient A later')).toHaveFocus();
    // The last place has no "later": the focus goes to the other move of the same visit.
    await view.user.click(control('Move the visit of Recipient A later'));
    expect(control('Move the visit of Recipient A earlier')).toHaveFocus();
    await view.user.click(control('Move the visit of Recipient A earlier'));
    expect(control('Move the visit of Recipient A earlier')).toHaveFocus();

    // The order is now D, A, E. A visit taken out gives the focus to the one that took its place, or to the one before it when it was the last ...
    await view.user.click(control('Take the visit of Recipient D out of the run'));
    expect(control('Take the visit of Recipient A out of the run')).toHaveFocus();
    await view.user.click(control('Take the visit of Recipient E out of the run'));
    expect(control('Take the visit of Recipient A out of the run')).toHaveFocus();
    // ... and the last one left gives it to the line that says nothing is chosen.
    await view.user.click(control('Take the visit of Recipient A out of the run'));
    expect(screen.getByText(/Nothing is chosen yet/, { selector: 'p' })).toHaveFocus();
  });
});

describeInterfaceStates('the run builder', {
  loading: {
    test: async () => {
      open({ 'GET /ready-pool': () => new Promise<Response>(() => undefined) });
      expect(await screen.findByText('Loading the ready pool')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open({ 'GET /ready-pool': () => json(200, poolPage([])) });
      expect(await screen.findByRole('heading', { name: 'The pool is empty' })).toBeVisible();
      expect(
        screen.getByText(
          'Nothing is chosen yet. Choose a visit in the pool: its parcels come with it.',
        ),
      ).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      const view = open({
        'POST /delivery-runs': () =>
          errorResponse(400, 'VALIDATION_FAILED', {
            violations: [
              {
                in: 'body',
                pointer: '/order_ids/0',
                rule: 'not_available',
                code: 'VALIDATION_FAILED',
              },
            ],
          }),
      });
      await choose(view, 'Recipient A');
      await save(view);
      await alertSaying(/Some parcels were not accepted/);
      expect(screen.getByText(/can no longer be planned/)).toBeVisible();
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open({ 'GET /ready-pool': () => errorResponse(500, 'INTERNAL_ERROR') });
      await alertSaying(/The ready pool could not be loaded/);
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let calls = 0;
      const view = open({
        'POST /delivery-runs': () => {
          calls += 1;
          return calls === 1
            ? errorResponse(500, 'INTERNAL_ERROR')
            : json(201, createdRun([orderId('a')], 'n', todayText()));
        },
      });
      await choose(view, 'Recipient A');
      await save(view);
      // A fault is an outcome nobody knows: the same save is offered again, under the same key, and the form cannot be changed meanwhile.
      await alertSaying(/We could not confirm whether this was done/);
      expect(screen.getByRole('button', { name: 'Save as a draft run' })).toBeDisabled();
      await view.user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe(`/delivery-runs/${runId('n')}`);
      });
      expect(saves()[0]?.headers.get('Idempotency-Key')).toBe(
        saves()[1]?.headers.get('Idempotency-Key'),
      );
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      const view = open({
        'POST /delivery-runs': () =>
          errorResponse(409, 'STATE_CONFLICT', {
            violations: [
              {
                in: 'body',
                pointer: '/order_ids/0',
                rule: 'already_on_a_run',
                code: 'STATE_CONFLICT',
                delivery_run_id: runId('r'),
              },
            ],
          }),
      });
      await choose(view, 'Recipient A');
      await save(view);
      await alertSaying(/put on another run while you chose/);
      expect(screen.getByText('This parcel was put on another run.')).toBeVisible();
      expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const view = open({
        'POST /delivery-runs': () => json(201, createdRun([orderId('a')], 'n', todayText())),
      });
      await choose(view, 'Recipient A');
      await save(view);
      expect(await screen.findByText('A saved run’s page')).toBeVisible();
    },
  },
  'permission-restricted': {
    test: async () => {
      api = installFakeApi(staffApi(sessionWith(['dispatch.read'])));
      renderApp('/delivery-runs/new');
      expect(
        await screen.findByText(/Your account can’t build and change delivery runs/),
      ).toBeVisible();
    },
  },
});
