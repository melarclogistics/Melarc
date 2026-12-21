import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { json, type FakeApi } from '../../../../test-support/fake-api';
import { extensionOffer } from '../../../../test-support/confirmation-fixture';
import {
  describeInterfaceStates,
  OFFLINE_NOT_APPLICABLE,
} from '../../../../test-support/interface-states';
import { narrowRoom, restoreRoom } from '../../../../test-support/narrow-room';
import {
  dayInDays,
  digitsOfDay,
  HINT_IN_THE_ANSWER,
  NUMBER_IN_THE_ANSWER,
  orderId,
  OTHER_HUB_ID,
  PLANNING_HUB_ID,
  PLANNING_HUBS,
  poolItem,
  poolPage,
  ZONE_LABONE,
  ZONE_OSU,
} from '../../../../test-support/planning-fixture';
import { openPlanning, queryOf, ROUTES } from '../../../../test-support/planning-world';
import { renderApp } from '../../../../test-support/render-app';
import { installFakeApi } from '../../../../test-support/fake-api';
import { sessionWith, staffApi, refusal } from '../../../../test-support/staff-api';
import { todayText } from '../../../../platform/time/format-time';
import { clearPlanningDrafts } from './planning-drafts';

/**
 * The ready pool (`/ready-pool`, R9; SLICE-002, E3) and the workspace it shares with the run builder: the pool of one hub for one day grouped into the server's visits, chosen whole across pages and zones,
 * with the held work apart and never selectable, the search that confirms membership in the pool, and the drafts kept apart from one another. The words are the screens' drafts.
 */
const OSU = { id: ZONE_OSU, name: 'Osu', locality: 'Osu' };
const LABONE = { id: ZONE_LABONE, name: 'Labone', locality: 'Labone' };

/** The synthetic pool: three single parcels in Osu, a two-parcel visit whose second parcel is on the second page, and one in Labone. */
const A = poolItem({ letter: 'a', zone: OSU });
const D = poolItem({ letter: 'd', zone: OSU });
const E = poolItem({ letter: 'e', zone: OSU });
const B = poolItem({
  letter: 'b',
  zone: OSU,
  visit: 'b',
  visitSize: 2,
  level: 4,
  facts: ['premium'],
});
const C = poolItem({ letter: 'c', zone: OSU, visit: 'b', visitSize: 2, level: 7 });
const F = poolItem({ letter: 'f', zone: LABONE });

/** The pool as the server pages it, narrowed by the zone it is asked for. */
const pool = (request: Request): Response => {
  const url = new URL(request.url);
  const zone = url.searchParams.get('zone');
  if (zone === ZONE_LABONE) return json(200, poolPage([F]));
  if (url.searchParams.get('page_token') === 'second') return json(200, poolPage([C]));
  return json(200, poolPage([A, D, E, B, F], 'second'));
};

let api: FakeApi;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  api.restore();
  clearPlanningDrafts();
  restoreRoom();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'scrollY');
});

const open = (handlers: Parameters<typeof openPlanning>[1] = {}, path = '/ready-pool') => {
  const world = openPlanning(path, {
    ...handlers,
    handlers: { 'GET /ready-pool': pool, ...handlers.handlers },
  });
  api = world.api;
  return world.view;
};

const table = async (): Promise<HTMLElement> => {
  const found = await screen.findByRole('table', { name: 'Visits in the ready pool' });
  await waitFor(() => {
    expect(found).not.toHaveAttribute('aria-busy', 'true');
  });
  return found;
};
const choose = async (view: ReturnType<typeof renderApp>, name: string) => {
  await view.user.click(
    await screen.findByRole('checkbox', { name: `Choose the visit of ${name}` }),
  );
};
const alertSaying = async (text: string | RegExp): Promise<HTMLElement> => {
  await waitFor(() => {
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });
  return screen.getByRole('alert');
};
const chosenText = (text: string | RegExp) =>
  screen.findByText(text, { selector: 'p[role="status"]' });

describe('the ready pool: what it shows', () => {
  // Break caught: a pool of another day or hub, a vendor filter, a number on a staff list, or a visit made from anything but the server's key.
  it('reads one hub’s pool for today, by visit, with every reference, and draws no number', async () => {
    open();
    const rows = within(await table()).getAllByRole('rowheader');
    // Five parcels on the first page make four visits (the visit B has only its first parcel read so far).
    expect(rows).toHaveLength(5);
    const visitB = rows.at(3);
    if (visitB === undefined) throw new Error('The visit of Recipient B is not drawn.');
    expect(within(visitB).getByText('Recipient B')).toBeVisible();
    expect(within(visitB).getByText(/2 parcels, 1 read so far/)).toBeVisible();
    const query = queryOf(api, '/ready-pool', 0);
    expect(query.get('service_date')).toBe(todayText());
    expect(query.get('hub_id')).toBe(PLANNING_HUB_ID);
    expect(query.get('page_size')).toBe('100');
    expect([...query.keys()].join(' ')).not.toMatch(/vendor/);
    expect(document.body.textContent).not.toContain(NUMBER_IN_THE_ANSWER.slice(-7));
    expect(screen.getByRole('heading', { level: 1, name: 'Ready pool' })).toBeVisible();
    expect(document.title).toBe('Ready pool · Melarc Ops Portal');
  });

  // Break caught: a pool whose cards are the masked form the contract allows (5.193.0: the number as a hint, none in full) refused whole or drawn otherwise, or the hint drawn in place of the number: the page draws what it drew from the full card, and neither.
  it('draws the same pool from the masked card as from the full card, and draws neither the number nor its hint', async () => {
    const parcels = (masked: boolean) => [
      poolItem({ letter: 'a', zone: OSU, masked }),
      poolItem({
        letter: 'b',
        zone: OSU,
        visit: 'b',
        visitSize: 2,
        level: 4,
        facts: ['premium'],
        masked,
      }),
      poolItem({ letter: 'c', zone: OSU, visit: 'b', visitSize: 2, level: 7, masked }),
      poolItem({ letter: 'f', zone: LABONE, size: 'LARGE', handling: ['HIGH_VALUE'], masked }),
    ];
    let served = false;
    const first = open({
      handlers: { 'GET /ready-pool': () => json(200, poolPage(parcels(served))) },
    });
    const full = await table();
    // Three visits: the parcels of Recipient B and Recipient C are one visit, whichever card they carry.
    expect(within(full).getAllByRole('rowheader')).toHaveLength(3);
    expect(within(full).getByText('Recipient B')).toBeVisible();
    const drawnFromFull = full.textContent;
    expect(drawnFromFull).toContain('Large');
    first.unmount();

    // The same pool again, as a staff read may carry it from the contract 5.193.0: every card masked.
    served = true;
    renderApp('/ready-pool', [], ROUTES);
    const drawn = await table();
    expect(within(drawn).getAllByRole('rowheader')).toHaveLength(3);
    expect(drawn.textContent).toBe(drawnFromFull);
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeVisible();
    for (const text of [document.body.textContent, document.body.innerHTML]) {
      expect(text).not.toContain(NUMBER_IN_THE_ANSWER.slice(-7));
      expect(text).not.toContain(HINT_IN_THE_ANSWER);
      expect(text).not.toContain('******233');
    }
  });

  // Break caught: a further page read without being asked, a button that asked made to look gone while it reads, or the keyboard left on nothing when the page read is the last and the button goes away.
  it('reads a further page only when asked, keeps the button in place while it reads, and puts the focus on the rows when there is no more', async () => {
    let release: (response: Response) => void = () => undefined;
    const view = open({
      handlers: {
        'GET /ready-pool': (request) =>
          new URL(request.url).searchParams.get('page_token') === 'second'
            ? new Promise<Response>((resolve) => {
                release = resolve;
              })
            : pool(request),
      },
    });
    await table();
    expect(api.requests.filter((request) => request.url.includes('/ready-pool'))).toHaveLength(1);

    await view.user.click(screen.getByRole('button', { name: 'Show more of the pool' }));
    const reading = await screen.findByRole('button', { name: 'Reading more of the pool…' });
    expect(reading).toHaveAttribute('aria-busy', 'true');
    expect(reading).toHaveFocus();

    release(json(200, poolPage([C])));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /more of the pool/ })).toBeNull();
    });
    expect(queryOf(api, '/ready-pool').get('page_token')).toBe('second');
    // The parcel that came completes the visit of Recipient B, and the officer's place is the rows.
    expect(screen.queryByText(/read so far/)).toBeNull();
    expect(screen.getByRole('region', { name: 'Visits in the ready pool' })).toHaveFocus();
  });

  // Break caught: a held parcel offered for choice, or hidden because it is not in the pool.
  it('shows the held work apart, with its reason and next step, and never lets one be chosen', async () => {
    open({
      handlers: {
        'GET /held-parcels': () =>
          json(200, {
            items: [
              {
                order_id: orderId('h'),
                order_code: 'ACC-OR-HHH222',
                hub_id: PLANNING_HUB_ID,
                recipient_name: 'Held Person',
                category: 'PHYSICAL',
                confirmation_state: 'CONFIRMED',
                fulfilment_state: 'READY_FOR_DISPATCH',
                held_since: '2026-12-19T09:00:00.000Z',
                age_days: 2,
                failed_days: 0,
                contact_owner: null,
                committed_date: '2026-12-21',
                last_reason: null,
                follow_up: null,
                extension_expires_on: null,
                extension_date_limit: null,
                extension_offer: extensionOffer(),
                review_on: null,
                issue: null,
                senior_review: null,
                next_step: 'RESOLVE_PHYSICAL_HOLD',
                custody: 'HUB',
                instruction: null,
              },
            ],
            next_page_token: null,
          }),
      },
    });
    await table();
    const held = await screen.findByRole('list', { name: /Held parcels/ });
    expect(within(held).getByText('ACC-OR-HHH222')).toBeVisible();
    expect(within(held).getByText(/Next: Resolve the physical hold/)).toBeVisible();
    expect(within(held).queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('checkbox', { name: /Held Person/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the held parcels' })).toHaveAttribute(
      'href',
      '/held-parcels',
    );
  });
});

describe('the ready pool: a parcel held for arrangement (Batch 13, A1)', () => {
  // Break caught: the latest call worded as why the parcel is held, so that a missed follow-up reads as "no answer" and the arrangement that was never agreed is gone from the planner's sight.
  it('tells why it is held and its latest call apart, and says nothing about a call where there is none', async () => {
    const arrangement = (order: string, code: string, reason: string | null) => ({
      order_id: orderId(order),
      order_code: code,
      hub_id: PLANNING_HUB_ID,
      recipient_name: 'Held Person',
      category: 'ARRANGEMENT',
      confirmation_state: 'DETAILS_CORRECTION_REQUIRED',
      fulfilment_state: 'AWAITING_RECIPIENT_CONFIRMATION',
      held_since: '2026-12-19T09:00:00.000Z',
      age_days: 2,
      failed_days: 0,
      contact_owner: 'OPS',
      committed_date: '2026-12-21',
      last_reason: reason,
      follow_up: null,
      extension_expires_on: null,
      extension_date_limit: null,
      extension_offer: extensionOffer(),
      review_on: null,
      issue: null,
      senior_review: null,
      next_step: 'DECIDE_ARRANGEMENT',
      custody: 'HUB',
      instruction: null,
    });
    open({
      handlers: {
        'GET /held-parcels': () =>
          json(200, {
            items: [
              arrangement('h', 'ACC-OR-HHH222', 'NO_ANSWER'),
              arrangement('i', 'ACC-OR-III333', null),
            ],
            next_page_token: null,
          }),
      },
    });
    await table();
    const held = await screen.findByRole('list', { name: /Held parcels/ });
    expect(
      within(held).getByText(
        /Why: The recipient was reached and no arrangement was agreed\. Latest call: No answer\./,
      ),
    ).toBeVisible();
    expect(
      within(held).getByText(
        /Why: The recipient was reached and no arrangement was agreed\. Next:/,
      ),
    ).toBeVisible();
    expect(within(held).queryByText(/Why: No answer/)).toBeNull();
  });
});

describe('the ready pool: choosing visits', () => {
  // Break caught: a visit chosen in part when its other parcel is on a page not read yet, a count worked out wrongly, or a zone filter that loses what was chosen.
  it('chooses whole visits across pages and zones: three visits, then five parcels in four, then six in five, all proposed', async () => {
    const view = open();
    await table();
    await choose(view, 'Recipient A');
    await choose(view, 'Recipient D');
    await choose(view, 'Recipient E');
    expect(await chosenText('3 visits and 3 parcels chosen (proposed, not saved)')).toBeVisible();

    // A two-parcel visit whose second parcel is on the next page: it is read, and the visit is chosen whole.
    await choose(view, 'Recipient B');
    expect(await chosenText('4 visits and 5 parcels chosen (proposed, not saved)')).toBeVisible();
    expect(queryOf(api, '/ready-pool').get('page_token')).toBe('second');
    const load = screen.getByRole('list', { name: 'The visits chosen, in the order of the stops' });
    expect(
      within(load).getByRole('list', { name: 'Parcels of the visit of Recipient B' }),
    ).toHaveTextContent(/ACC-OR-BBB222/);
    expect(
      within(load).getByRole('list', { name: 'Parcels of the visit of Recipient B' }),
    ).toHaveTextContent(/ACC-OR-CCC222/);

    // Another visit across a zone filter: what was chosen stays chosen.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Labone');
    await waitFor(() => {
      expect(queryOf(api, '/ready-pool').get('zone')).toBe(ZONE_LABONE);
    });
    await choose(view, 'Recipient F');
    expect(await chosenText('5 visits and 6 parcels chosen (proposed, not saved)')).toBeVisible();
    // Taking the filter off brings the others back with their boxes ticked.
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'All zones');
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeChecked();
  });

  // Break caught: a choice lost when another run is opened, or carried into it.
  it('keeps each run’s choice, filters and reason apart when the officer switches runs and back', async () => {
    const view = open();
    await table();
    await choose(view, 'Recipient A');
    await view.user.selectOptions(screen.getByRole('combobox', { name: 'Zone' }), 'Osu');
    // The officer is part way down the page when they start another run: the place is theirs to come back to.
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });
    await view.user.click(screen.getByRole('button', { name: 'Start another run' }));
    expect(await chosenText('Nothing chosen yet')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Zone' })).toHaveValue('');
    await choose(view, 'Recipient D');
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    // Back to the first run: its visit, and the filter it was left with.
    await view.user.click(screen.getByRole('tab', { name: /Run 1/ }));
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    await waitFor(() => {
      expect(scrolled).toHaveBeenLastCalledWith(0, 240);
    });
    expect(
      within(
        screen.getByRole('list', { name: 'The visits chosen, in the order of the stops' }),
      ).getByRole('heading', { name: /Recipient A/ }),
    ).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Zone' })).toHaveValue(ZONE_OSU);
    // Nothing of Run 2 is in it, and it was never saved: the pool was read and nothing else was sent.
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  // Break caught: a draft thrown away without asking.
  it('asks before a run with a choice is discarded, and keeps it if the officer says so', async () => {
    const view = open();
    await table();
    await choose(view, 'Recipient A');
    await view.user.click(screen.getByRole('button', { name: 'Discard Run 1' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Discard Run 1?' });
    await view.user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Discard Run 1' }));
    await view.user.click(await screen.findByRole('button', { name: 'Discard the choice' }));
    expect(await chosenText('Nothing chosen yet')).toBeVisible();
    // The button that asked went with the run: the focus is on the run now in view, and not on nothing.
    expect(screen.queryByRole('button', { name: /^Discard / })).toBeNull();
    expect(screen.getByRole('tab', { selected: true })).toHaveFocus();
  });
});

describe('the ready pool: the search', () => {
  const found = (id: string, title: string) => ({
    kind: 'RECIPIENT_CONFIRMATION',
    id,
    code: 'ACC-OR-AAA222',
    title,
    state: 'AWAITING_ATTEMPT',
    phone_hint: '+233******233',
    service_date: todayText(),
  });

  // Break caught: a result chosen on the strength of being found, or the text of the search put into an address.
  it('finds a parcel by what the officer typed, sends the text in the body only, and chooses only one that is in the pool', async () => {
    const view = open({
      handlers: {
        'POST /ops/lookup': () =>
          json(200, {
            items: [
              found(orderId('a'), 'Recipient A'),
              { ...found(orderId('x'), 'Recipient X'), code: 'ACC-OR-XXX222' },
            ],
          }),
      },
    });
    await table();
    await view.user.type(
      screen.getByRole('searchbox', { name: /Search the pool/ }),
      'Recipient{Enter}',
    );
    // The pool has a second page: the page looks for the result in it before it says it is not there.
    const results = await screen.findByRole('list', { name: 'Search results' });
    expect(await within(results).findByText(/Not in this day’s pool/)).toBeVisible();
    const chosen = within(results).getByRole('button', {
      name: 'Choose the visit of ACC-OR-AAA222',
    });
    await view.user.click(chosen);
    expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
    const lookup = api.requests.find((request) => request.url.endsWith('/ops/lookup'));
    expect(await lookup?.clone().json()).toEqual({ q: 'Recipient', hub_id: PLANNING_HUB_ID });
    // Enter applied the search and sent no form: nothing was saved, and the text is in no address.
    expect(api.requests.some((request) => request.url.endsWith('/delivery-runs'))).toBe(false);
    expect(view.router.state.location.search).toBe('');
    expect(api.requests.map((request) => request.url).join(' ')).not.toContain('Recipient');
  });
});

describe('the ready pool: who may do what', () => {
  // Break caught: a box to tick, or a save, for an officer who may not build a run.
  it('shows an officer who may only read the pool the pool and no way to choose from it', async () => {
    open({ keys: ['dispatch.read'] });
    await table();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Review and save this run' })).toBeNull();
    expect(
      screen.getAllByText(/Your account can’t build and change delivery runs/).length,
    ).toBeGreaterThan(0);
  });

  it('says what the account cannot do, in words and never by a key, when it may not read the pool', async () => {
    api = installFakeApi(staffApi(sessionWith([])));
    renderApp('/ready-pool');
    expect(await screen.findByText(/Your account can’t see the ready pool/)).toBeVisible();
  });
});

/** The officer types another day into the service date field, whole and day first, as the field's own keyboard takes it. */
async function typeDay(view: ReturnType<typeof renderApp>, day: string): Promise<void> {
  const field = within(screen.getByRole('group', { name: /Service date/ })).getByRole('textbox');
  await view.user.clear(field);
  await view.user.type(field, digitsOfDay(day));
}
const reviewLink = () => screen.findByRole('link', { name: 'Review and save this run' });
const poolReads = () =>
  api.requests
    .filter((request) => new URL(request.url).pathname === '/api/v1/ready-pool')
    .map((request) => new URL(request.url).searchParams);

describe('the ready pool: the way on to the builder carries the pool’s day and hub', () => {
  const ANOTHER_DAY = dayInDays(3);

  // Break caught (the first contact with the real API, 20 December 2026): the link carried nothing, so the builder opened on today and an officer who had planned another day saw an empty builder until they chose the day again.
  it('names the day the pool was read for, so that the builder opens on it', async () => {
    const view = open();
    await table();
    await typeDay(view, ANOTHER_DAY);
    await choose(view, 'Recipient A');

    expect(await reviewLink()).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${ANOTHER_DAY}&hub=${PLANNING_HUB_ID}`,
    );
    // What the link names is what the pool was read for: the last read was of that day.
    expect(poolReads().at(-1)?.get('service_date')).toBe(ANOTHER_DAY);
  });

  // Break caught: a day left out when it is today's, so that a pool read before midnight opened a builder after it on another day.
  it('names today when the pool is today’s, so that the builder opens on the day the pool showed', async () => {
    const view = open();
    await table();
    await choose(view, 'Recipient A');

    expect(await reviewLink()).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${todayText()}&hub=${PLANNING_HUB_ID}`,
    );
  });

  // Break caught: the hub the officer named in the page lost on the way (it is the page's own state when the switcher is on all hubs), so that the builder asked for a hub again.
  it('names the hub the officer named when the switcher is on all hubs', async () => {
    const view = open({ hubs: PLANNING_HUBS });
    expect(await screen.findByText(/Planning is for one hub at a time/)).toBeVisible();
    await view.user.selectOptions(
      screen.getByRole('combobox', { name: /Hub of the run/ }),
      'Kumasi Hub',
    );
    await table();
    await choose(view, 'Recipient A');

    expect(await reviewLink()).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${todayText()}&hub=${OTHER_HUB_ID}`,
    );
  });

  // Break caught: the hub of the switcher left out of the link, so that a builder reached by it depends on the switcher alone.
  it('names the hub the switcher chose', async () => {
    const view = open({ hubs: PLANNING_HUBS });
    await screen.findByText(/Planning is for one hub at a time/);
    await view.user.click(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Hub: All hubs' }),
    );
    await view.user.click(await screen.findByRole('menuitemradio', { name: 'Kumasi Hub' }));
    await table();
    await choose(view, 'Recipient A');

    expect(await reviewLink()).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${todayText()}&hub=${OTHER_HUB_ID}`,
    );
  });

  // Break caught: the pool that reads its own address for nothing, so that the way back from the builder (which names the day and hub) opened on today with no hub.
  it('opens on the day and the hub of its own address, with no read for any other', async () => {
    const view = open(
      { hubs: PLANNING_HUBS },
      `/ready-pool?date=${ANOTHER_DAY}&hub=${OTHER_HUB_ID}`,
    );
    await table();
    await choose(view, 'Recipient A');

    const field = within(screen.getByRole('group', { name: /Service date/ })).getByRole('textbox');
    expect(field).toHaveValue(
      `${ANOTHER_DAY.slice(8)}/${ANOTHER_DAY.slice(5, 7)}/${ANOTHER_DAY.slice(0, 4)}`,
    );
    expect(screen.getByRole('combobox', { name: /Hub of the run/ })).toHaveValue(OTHER_HUB_ID);
    expect(poolReads().length).toBeGreaterThan(0);
    for (const read of poolReads()) {
      expect(read.get('service_date')).toBe(ANOTHER_DAY);
      expect(read.get('hub_id')).toBe(OTHER_HUB_ID);
    }
    expect(await reviewLink()).toHaveAttribute(
      'href',
      `/delivery-runs/new?date=${ANOTHER_DAY}&hub=${OTHER_HUB_ID}`,
    );
  });
});

describe('the ready pool: a narrow room', () => {
  // Break caught: a load that cannot be reached from the pool on a phone, or a choice lost when the panes stack.
  it('draws each visit as a card with its box, and gives a way to the load', async () => {
    narrowRoom();
    const view = open();
    expect(
      await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
    ).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Visits in the ready pool' })).toBeNull();
    await choose(view, 'Recipient A');
    const toLoad = await screen.findByRole('button', {
      name: /Go to the run: 1 visit and 1 parcel chosen/,
    });
    await view.user.click(toLoad);
    expect(screen.getByRole('heading', { level: 2, name: 'Your choice' })).toHaveFocus();
  });
});

describeInterfaceStates('the ready pool', {
  loading: {
    test: async () => {
      open({ handlers: { 'GET /ready-pool': () => new Promise<Response>(() => undefined) } });
      expect(await screen.findByText('Loading the ready pool')).toBeVisible();
    },
  },
  empty: {
    test: async () => {
      open({ handlers: { 'GET /ready-pool': () => json(200, poolPage([])) } });
      expect(await screen.findByRole('heading', { name: 'The pool is empty' })).toBeVisible();
      expect(screen.getByText(/No parcel of this day is waiting/)).toBeVisible();
    },
  },
  'validation error': {
    test: async () => {
      open({
        handlers: {
          'GET /ready-pool': () =>
            refusal(400, 'VALIDATION_FAILED', {
              violations: [{ in: 'query', pointer: '/zone', rule: 'format' }],
            }),
        },
      });
      await alertSaying(/That day, zone or place was not accepted/);
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  error: {
    test: async () => {
      open({ handlers: { 'GET /ready-pool': () => refusal(500, 'INTERNAL_ERROR') } });
      await alertSaying(/The ready pool could not be loaded/);
      expect(screen.queryByText(/Diagnostic text that must never reach a screen/)).toBeNull();
    },
  },
  retry: {
    test: async () => {
      let first = true;
      const view = open({
        handlers: {
          'GET /ready-pool': () => {
            if (first) {
              first = false;
              return refusal(500, 'INTERNAL_ERROR');
            }
            return json(200, poolPage([A]));
          },
        },
      });
      await view.user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('checkbox', { name: 'Choose the visit of Recipient A' }),
      ).toBeVisible();
    },
  },
  offline: { inapplicable: OFFLINE_NOT_APPLICABLE },
  'stale / conflict': {
    test: async () => {
      // The pool is a view and not a promise: a parcel chosen that the pool no longer holds is flagged on the load, and kept.
      let reads = 0;
      const view = open({
        handlers: {
          'GET /ready-pool': () => {
            reads += 1;
            return json(200, poolPage(reads === 1 ? [A, D] : [D]));
          },
        },
      });
      await table();
      await choose(view, 'Recipient A');
      await view.user.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText(/No longer in the pool/)).toBeVisible();
      expect(
        screen.getByRole('list', { name: 'Parcels of the visit of Recipient A' }),
      ).toBeVisible();
    },
  },
  success: {
    test: async () => {
      const view = open({ handlers: { 'GET /ready-pool': () => json(200, poolPage([A])) } });
      await table();
      await choose(view, 'Recipient A');
      expect(await chosenText('1 visit and 1 parcel chosen (proposed, not saved)')).toBeVisible();
      expect(screen.getByRole('link', { name: 'Review and save this run' })).toHaveAttribute(
        'href',
        `/delivery-runs/new?date=${todayText()}&hub=${PLANNING_HUB_ID}`,
      );
    },
  },
  'permission-restricted': {
    test: async () => {
      api = installFakeApi(staffApi(sessionWith([])));
      renderApp('/ready-pool');
      expect(await screen.findByText(/Your account can’t see the ready pool/)).toBeVisible();
    },
  },
});
